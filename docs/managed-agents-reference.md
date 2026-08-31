# Claude Managed Agents — Technical Reference

> Verified against Anthropic's current Managed Agents documentation (beta `managed-agents-2026-04-01`), August 2026.
> This replaces the community "Full Technical Reference" doc (April 2026) — see the
> [Corrections](#appendix-b--corrections-vs-the-april-2026-community-doc) appendix for what changed.

Managed Agents is Anthropic's hosted platform for persistent, long-running AI agents via API.
Anthropic runs the agent loop **and** hosts a per-session sandbox where the agent's tools execute.
You get persisted/versioned agent configs, stateful sessions with an event stream, an isolated
container workspace, multi-agent coordination, credential injection via Vaults, MCP integration,
outcome (rubric) evaluation, scheduled deployments, and cross-session memory stores.

- **Access:** API only. Beta header `anthropic-beta: managed-agents-2026-04-01` (the official SDKs
  set it automatically for all `client.beta.{agents,environments,sessions,vaults,memory_stores,deployments,deployment_runs}.*` calls).
- **Billing:** per token at the model's rates. Session budgets additionally price web searches at
  $10/1,000 and session running time at $0.08/hour when computing list cost.
- **Default model:** use `claude-opus-5` unless you have a reason not to. All Claude 4.5+ models are supported.

---

## 1. Architecture

Four core concepts:

| Concept | Endpoint | What it is |
|---|---|---|
| **Agent** | `/v1/agents` | Persisted, versioned config: model, system prompt, tools, MCP servers, skills, multiagent roster. **Must exist before any session.** |
| **Session** | `/v1/sessions` | A stateful run of an agent in an environment. Produces an event stream. |
| **Environment** | `/v1/environments` | Reusable template for container provisioning (networking, packages; `cloud` or `self_hosted`). |
| **Container** | — | Isolated workspace where the agent's *tools* execute (bash, file ops). The agent loop itself runs on Anthropic's orchestration layer and acts on the container via tool calls. |

```
                       +-------------------------------------+
                       |  Anthropic orchestration layer      |
Agent (config) ------->|  (agent loop: Claude + tool calls)  |
                       +--------------+----------------------+
                                      | tool calls
                                      v
Environment (template) --> Container (tool execution workspace)
                                 |
                         Session -+
                                 +-- Resources (files, repos, memory stores)
                                 +-- Vault IDs (credential references)
                                 +-- Conversation (event stream in/out)
```

### The mandatory flow: Agent (once) → Session (every run)

`model`, `system`, `tools`, `mcp_servers`, `skills` live **on the agent object, never on the
session**. The session takes only a pointer:

| Step | Call | Frequency |
|---|---|---|
| 1 | `POST /v1/agents` | **Once.** Store `agent.id` and `agent.version`. |
| 2 | `POST /v1/sessions` with `agent: "agent_abc123"` | **Every run.** |

Calling `agents.create()` on every run is an anti-pattern: it accumulates orphaned agents, pays
create latency for nothing, and defeats versioning. Recommended split: **CLI for the control
plane, SDK for the data plane** — define agents/environments as version-controlled YAML applied
with `ant beta:agents create < agent.yaml`, persist the returned ID, and have application code
only call `sessions.create()` with the stored ID.

### Session lifecycle

```
rescheduling -> running <-> idle -> terminated
```

| Status | Meaning |
|---|---|
| `idle` | Finished current task and awaiting input; or blocked on a `user.custom_tool_result` / `user.tool_confirmation`; or paused at the session budget. Check the attached `stop_reason`. |
| `running` | Actively working. |
| `rescheduling` | Re-queuing after a retryable error. |
| `terminated` | Ended irreversibly — **on completion or unrecoverable error**; terminated ≠ failure by itself. |

Errors surface as `session.error` events in the stream, not as a status value. Every session has a
live Console trace at `https://platform.claude.com/workspaces/{workspace}/sessions/{session_id}`.

Built-in per-session features: automatic **context compaction**, automatic **prompt caching**, and
extended thinking (on by default; `agent.thinking` events are progress signals and carry **no**
thinking content).

---

## 2. API surface (endpoint reference)

Base URL `https://api.anthropic.com/v1`. Required headers: `x-api-key`, `anthropic-version:
2023-06-01`, and `anthropic-beta: managed-agents-2026-04-01` (SDK adds it). The Files and Skills
APIs are out of beta in current SDKs (`client.files.*` / `client.skills.*` — no beta header),
though the beta-namespace forms still appear in Managed Agents flows; a session-scoped file
listing (`files.list({scope_id})`) needs the managed-agents beta passed explicitly.

### Agents

```
POST   /v1/agents                        Create
GET    /v1/agents                        List
GET    /v1/agents/{id}                   Get
POST   /v1/agents/{id}                   Update — creates a new immutable version; `version` field is
                                         OPTIONAL (supply for optimistic concurrency → 409 on mismatch,
                                         omit for unconditional last-write-wins)
POST   /v1/agents/{id}/archive           Archive — PERMANENT: read-only, no unarchive, new sessions
                                         cannot reference it. No delete exists for agents.
GET    /v1/agents/{id}/versions          List versions
```

### Sessions

```
POST   /v1/sessions                      Create
GET    /v1/sessions                      List (paginated; the only endpoint with backward pagination)
GET    /v1/sessions/{id}                 Get
POST   /v1/sessions/{id}                 Update (title, metadata, agent.tools/agent.mcp_servers
                                         session-local override, budget change/removal)
DELETE /v1/sessions/{id}                 Delete (permanent: events, container, checkpoints)
POST   /v1/sessions/{id}/archive         Archive (read-only; routine cleanup for sessions is fine)
GET    /v1/sessions/{id}/events          List events (paginated poll — returns immediately)
POST   /v1/sessions/{id}/events          Send events
GET    /v1/sessions/{id}/events/stream   SSE stream (long-lived, heartbeats;
                                         optional event_deltas[] for live previews)
GET    /v1/sessions/{id}/threads                       List threads (multiagent)
GET    /v1/sessions/{id}/threads/{tid}                 Get thread
POST   /v1/sessions/{id}/threads/{tid}/archive         Archive thread
GET    /v1/sessions/{id}/threads/{tid}/events          List thread events
GET    /v1/sessions/{id}/threads/{tid}/stream          Stream thread events (NOT /events/stream)
GET    /v1/sessions/{id}/resources                     List resources
POST   /v1/sessions/{id}/resources                     Add resource (SDK method: add, not create)
GET/POST/DELETE /v1/sessions/{id}/resources/{rid}      Get / update / remove
```

### Environments

```
POST   /v1/environments                  Create        GET  /v1/environments        List
GET    /v1/environments/{id}             Get           POST /v1/environments/{id}   Update (new containers only)
DELETE /v1/environments/{id}             Delete        POST /v1/environments/{id}/archive  Archive (PERMANENT)
```

### Scheduled Deployments (first-class cron — no external scheduler needed)

```
POST   /v1/deployments                   Create        POST /v1/deployments/{id}          Update
POST   /v1/deployments/{id}/pause        Pause (reversible; manual runs still allowed)
POST   /v1/deployments/{id}/unpause      Resume from next occurrence (no backfill)
POST   /v1/deployments/{id}/archive      TERMINAL
POST   /v1/deployments/{id}/run          Manual run now (works while paused)
GET    /v1/deployment_runs?deployment_id=...           List runs (filter has_error=true)
GET    /v1/deployment_runs/{id}          Get one run
```

### Vaults & Credentials

```
POST/GET        /v1/vaults                             Create / list
GET/POST/DELETE /v1/vaults/{id}                        Get / update / delete
POST            /v1/vaults/{id}/archive                Archive
POST/GET        /v1/vaults/{id}/credentials            Create / list
GET/POST/DELETE /v1/vaults/{id}/credentials/{cid}      Get / update / delete
POST            /v1/vaults/{id}/credentials/{cid}/archive
POST            /v1/vaults/{id}/credentials/{cid}/mcp_oauth_validate
```

### Memory Stores (cross-session persistent memory)

```
POST/GET        /v1/memory_stores                       Create / list
GET/POST/DELETE /v1/memory_stores/{id}                  Get / update / delete
POST            /v1/memory_stores/{id}/archive          Archive (PERMANENT)
GET/POST        /v1/memory_stores/{id}/memories         List / create (409 on path conflict)
GET/PATCH/DELETE /v1/memory_stores/{id}/memories/{mid}  Get / update (optional sha256 precondition) / delete
GET             /v1/memory_stores/{id}/memory_versions  Audit trail (immutable snapshots)
GET             /v1/memory_stores/{id}/memory_versions/{vid}
POST            /v1/memory_stores/{id}/memory_versions/{vid}/redact
```

Attach to a session via `resources: [{type: "memory_store", memory_store_id: ...}]` —
**session-create time only**, max 8 per session.

### Files / Skills

```
POST /v1/files    GET /v1/files    GET /v1/files/{id}    GET /v1/files/{id}/content    DELETE /v1/files/{id}
POST /v1/skills   GET /v1/skills   GET/DELETE /v1/skills/{id}
POST/GET /v1/skills/{id}/versions  GET/DELETE /v1/skills/{id}/versions/{version}
```

### ID prefixes

`agent_` agents · `sesn_` sessions · `env_` environments · `vlt_` vaults · `depl_` deployments ·
`drun_` deployment runs · `sevt_` events · `mem_`/`memver_` memories/versions · `skill_` skills · `file_` files.

---

## 3. Creating agents and sessions

### Agent config (all on `agents.create()`, never on the session)

| Field | Required | Notes |
|---|---|---|
| `name` | yes | 1–256 chars |
| `model` | yes | Bare string, or object `{id, speed?, effort?, inference_geo?}`. `effort` (`low`…`max`) is agent-config only — ignored in per-session overrides. `speed: "fast"` supported on Opus 5 / Opus 4.8. |
| `system` | no | Up to 100K chars |
| `tools` | no | Agent toolset / MCP toolset / custom tools. Max 128. |
| `mcp_servers` | no | Max 20, unique names. `{type: "url", name, url}` — **no auth here**; auth lives in vaults. |
| `skills` | no | Max 20. `{type: "anthropic"\|"custom", skill_id, version?}` (`version` defaults to `"latest"` on both kinds). |
| `multiagent` | no | `{type: "coordinator", agents: [...]}` roster — see §7. |
| `description`, `metadata` | no | metadata: max 16 pairs |

**Versioning:** each update creates a new immutable version (sequential int from 1). Sessions pin
to a version at create; string-shorthand `agent: "agent_..."` means "latest at create time".
Update when it's the same agent with tweaked behavior; create new when it's a different persona.

### Session create parameters

| Field | Required | Notes |
|---|---|---|
| `agent` | yes | `"agent_abc123"` (latest), `{type: "agent", id, version}` (pinned), or `{type: "agent_with_overrides", id, version?, model?, system?, tools?, mcp_servers?, skills?}` — session-local, full-replacement overrides (never merged). |
| `environment_id` | yes | |
| `title`, `metadata` | no | |
| `resources` | no | `file`, `github_repository`, `memory_store` entries — see §6. |
| `initial_events` | no | Max 50; only `user.message` and `user.define_outcome` (at most one outcome). Starts the session directly in `running`. Validation is all-or-nothing. |
| `vault_ids` | no | **Create-only** — rejected on session update. |
| `budget` | no | `{type: "limit", max_list_cost: {amount, currency}}`. Amount is an **integer string in cents** (`"2500"` = $25.00), USD only. Create-only; can later be changed or removed (`null`), never added. Removal is one-way. |

A session created **without** `initial_events` registers in `idle` and starts no work; with a
non-empty `initial_events` it is created **directly in `running`** (never passes through idle —
don't wait for an idle→running transition).

### Mid-session updates

`sessions.update()` can replace `agent.tools` / `agent.mcp_servers` (full replacement,
session-local, session must be `idle`). `model`, `system`, `skills` are fixed for the session's
lifetime — use `agent_with_overrides` at create, or append system context between turns with a
`system.message` event (§4).

### Session budgets in brief

Pre-request gate: the platform pauses threads once consumed **list cost** reaches the cap —
session goes `idle` with `stop_reason: budget_reached` (not terminated). While paused, only
"settle" events are accepted (`user.tool_confirmation`, `user.tool_result`,
`user.custom_tool_result`, `user.interrupt` — the interrupt is accepted and ignored); a
`user.message` is a 400. **No event resumes it** — change the budget (must exceed consumed cost)
or remove it (`budget: null`) and paused work resumes automatically. One shared cap across all
threads in multiagent sessions.

---

## 4. Event system

### Client → session (send)

| Event | When |
|---|---|
| `user.message` | Send a user message. Queued and processed in order — you can send while `running` or `idle` without waiting. |
| `user.interrupt` | Jumps the queue, forces `idle`. The agent does not "see" it as a message. Interrupted turns end with `stop_reason: end_turn` (no interrupt-specific stop reason — track it yourself). In multiagent, omitting `session_thread_id` interrupts **every** thread. |
| `user.tool_confirmation` | Answer an `always_ask` tool: `{type, tool_use_id, result: "allow"\|"deny", message?}` — the optional `message` on a deny is delivered to the agent. |
| `user.custom_tool_result` | `{type, custom_tool_use_id, content: [...], is_error?}` |
| `user.define_outcome` | Start a rubric-graded iterate loop — see §8. |
| `system.message` | Append privileged system context for this and later turns (does not replace the agent's `system`). Model-gated: Opus 5 / Opus 4.8 / Sonnet 5 / Fable 5 / Mythos 5 (primary model only). |

### Session → client (receive)

| Event | Notes |
|---|---|
| `agent.message` | Assistant text (buffered — emitted when the model request finishes). |
| `agent.thinking` | Progress signal only — **carries no thinking content**. |
| `agent.tool_use` / `agent.tool_result` | Built-in toolset calls. |
| `agent.mcp_tool_use` / `agent.mcp_tool_result` | MCP calls. |
| `agent.custom_tool_use` | Your tool was invoked — session goes idle (`stop_reason: requires_action`), respond with `user.custom_tool_result`. |
| `agent.thread_context_compacted` | History was summarized to fit context. |
| `agent.thread_message_sent` / `_received` | Cross-thread messages (multiagent; direction is relative to the thread whose stream you read). |
| `session.status_running` / `_idle` / `_rescheduled` / `_terminated` | Idle carries `stop_reason` (`end_turn`, `requires_action` with `event_ids`, `budget_reached`). |
| `session.thread_created`, `session.thread_status_*` | Thread lifecycle (multiagent / advisor). |
| `session.updated`, `session.usage`, `session.error` | Usage snapshot precedes a budget-pause idle. Errors carry retryability info. |
| `span.model_request_start` / `_end` | `_end` carries `model_usage` token counts. |
| `span.outcome_evaluation_start` / `_ongoing` / `_end` | Grader progress; `_end.result` ∈ `satisfied` / `needs_revision` / `max_iterations_reached` / `failed` / `interrupted`. |

All persisted events carry `id`, `type`, `processed_at`. The stream also echoes back your own
user events.

### Receiving: stream-first + consolidation (the critical pattern)

The SSE stream delivers **only events emitted after it opens, with no replay**. Two rules:

1. **Open the stream before (or concurrently with) sending** — stream-after-send means early
   events arrive as one buffered batch.
2. **On every (re)connect, consolidate:** open the stream, then fetch
   `GET /v1/sessions/{id}/events` history, dedupe by event `id`, yield history first then live
   events. Without this, a drop while an `agent.custom_tool_use` or tool confirmation is pending
   deadlocks the session (it idles waiting for a resolution your client never saw).

```typescript
// Stream-first: open stream and send concurrently
const [events] = await Promise.all([
  collectStream(session.id),
  client.beta.sessions.events.send(session.id, {
    events: [{ type: "user.message", content: [{ type: "text", text: "..." }] }],
  }),
]);
```

### Live previews (incremental text)

Opt in per connection with `event_deltas[]=agent.message` on the stream URL. You then get
`event_start` / `event_delta` preview events (`delta.type` is `content_delta` — **not** the
Messages-API `content_block_delta` format) followed by the authoritative buffered `agent.message`
with the same `id`. Accumulate keyed by `(event_id, index)`, then discard the accumulation when
the buffered event arrives. Best-effort (deltas may be shed under load), thread-scoped, text-only,
never persisted.

---

## 5. Tools

### Built-in agent toolset

```json
{ "tools": [{ "type": "agent_toolset_20260401" }] }
```

Tools: `bash`, `read`, `write`, `edit`, `glob`, `grep`, `web_fetch`, `web_search`. Per-tool
configuration uses `enabled` plus a permission policy:

```json
{
  "type": "agent_toolset_20260401",
  "default_config": { "enabled": true, "permission_policy": { "type": "always_allow" } },
  "configs": [
    { "name": "bash", "permission_policy": { "type": "always_ask" } },
    { "name": "web_search", "allowed_domains": ["docs.example.com"] },
    { "name": "web_fetch", "blocked_domains": ["ads.example.com"], "max_content_tokens": 50000 }
  ]
}
```

- `always_allow` (default) executes automatically; `always_ask` idles the session
  (`stop_reason: requires_action`) until you send `user.tool_confirmation`.
- **Web tools ignore the environment's `networking`** — they run on Anthropic's servers in every
  environment type. Restrict them with `allowed_domains` **or** `blocked_domains` (never both on
  one entry; 1–64 plain hostnames, subdomains covered; no IPs/bare TLDs/localhost-style names).
- Tool outputs over **100,000 characters** are auto-offloaded to a sandbox file; the agent gets a
  preview + path.

### Custom tools (client-side)

You execute them, not Anthropic:

```json
{
  "type": "custom",
  "name": "get_weather",
  "description": "Fetch current weather for a city.",
  "input_schema": {
    "type": "object",
    "properties": { "city": { "type": "string" } },
    "required": ["city"]
  }
}
```

Flow: agent emits `agent.custom_tool_use` → session idles (`requires_action`) → you execute →
send `user.custom_tool_result` (with `custom_tool_use_id`, optional `is_error: true`) → session
resumes.

### MCP servers

Declared on the agent (**no auth field**); credentials live in a vault attached to the session:

```json
{
  "mcp_servers": [{ "type": "url", "name": "github", "url": "https://api.githubcopilot.com/mcp/" }],
  "tools": [{ "type": "mcp_toolset", "mcp_server_name": "github" }]
}
```

Anthropic matches vault credentials to servers by (normalized) URL. Hosted MCP servers typically
require **OAuth bearer tokens, not the service's native API keys** — a Notion `ntn_` REST token
will not authenticate the Notion MCP server. Invalid credentials don't block session creation;
they surface as `session.error` at runtime.

---

## 6. Vaults, environments, and resources

### Vaults — the credential store

Credentials **never enter the sandbox**; Anthropic-side proxies inject them after a request
leaves it (so sandbox code — including anything the agent writes — cannot exfiltrate them, even
under prompt injection). Secret fields are write-only. Max 20 credentials per vault; keys
(`mcp_server_url` / `secret_name`) are unique per vault and immutable — archive and recreate to
change one. Attach vaults with `vault_ids` at session create (create-only).

Two credential categories, created via `vaults.credentials.create()` with an `auth` object:

**MCP OAuth** (auto-refreshed via the `refresh` block; `static_bearer` is the no-refresh variant):

```json
{
  "display_name": "Notion (workspace-foo)",
  "auth": {
    "type": "mcp_oauth",
    "mcp_server_url": "https://mcp.notion.com/mcp",
    "access_token": "<token>",
    "expires_at": "2026-04-02T14:00:00Z",
    "refresh": {
      "refresh_token": "<refresh token>",
      "client_id": "<oauth client_id>",
      "token_endpoint": "https://api.notion.com/v1/oauth/token",
      "token_endpoint_auth": { "type": "none" }
    }
  }
}
```

**Environment variable** (for CLIs/SDKs/direct API calls) — the sandbox sees an opaque
placeholder; the real secret is substituted **at egress**, into headers/body only (never URL
paths — path-secret endpoints like Slack incoming webhooks can't be vaulted):

```json
{
  "display_name": "Twilio API key",
  "auth": {
    "type": "environment_variable",
    "secret_name": "TWILIO_API_KEY",
    "secret_value": "sk-...",
    "networking": { "type": "limited", "allowed_hosts": ["api.twilio.com", "*.twilio.com"] },
    "injection_location": { "header": true }
  }
}
```

Two networking layers are both required: the credential's `allowed_hosts` controls where the
secret substitutes; the **environment's** networking controls whether the request is allowed at
all. Note the Console creates header-only credentials by default. Clients that validate key
*format* locally (e.g. "starts with sk-") will choke on the placeholder before any network call.
Never put secrets in the system prompt or messages — they persist in event history. For
self-hosted sandboxes (no env-var credentials), keep the secret host-side behind a custom tool.

### Environments

```json
{
  "name": "my-env",
  "config": {
    "type": "cloud",
    "networking": {
      "type": "limited",
      "allow_package_managers": true,
      "allow_mcp_servers": true,
      "allowed_hosts": ["api.example.com"]
    },
    "packages": { }
  }
}
```

- `networking.type`: `unrestricted` (full egress minus legal blocklist) or `limited`
  (deny-by-default). Under `limited`, `packages` requires `allow_package_managers: true`, and MCP
  endpoints need `allow_mcp_servers: true` or explicit `allowed_hosts` entries.
- `config.type: "self_hosted"` moves tool execution into your own infrastructure via an
  outbound-polling worker (`networking`/`packages` don't apply; no `file`/`github_repository`
  resources; memory stores need the SDK worker).
- Environment names must be unique (409 on conflict). Updates apply to **new** containers only.

### Session resources

**Files (host → agent):** upload via Files API (`purpose: "agent"`), attach with
`{type: "file", file_id, mount_path}` — `mount_path` required and absolute; mounted read-only.
Max 999 file resources per session.

**Session outputs (agent → host):** the agent writes to `/mnt/session/outputs/`; list with
`client.beta.files.list({scope_id: session.id, betas: ["managed-agents-2026-04-01"]})` and
download each. Expect a ~1–3 s indexing lag after `session.status_idle`.

**GitHub repositories:** cloned before the agent starts; multiple repos per session; cached for
faster future sessions.

```json
{
  "type": "github_repository",
  "url": "https://github.com/owner/repo",
  "authorization_token": "<fine-grained PAT>",
  "mount_path": "/workspace/repo",
  "checkout": { "type": "branch", "name": "main" }
}
```

The token never enters the container — git/GitHub calls route through an Anthropic git proxy that
injects it at egress. `Contents: Read` = clone only; `Read and write` = push. **Creating PRs
additionally requires the GitHub MCP server** (repo resource = filesystem + git only): edit →
push branch via `bash` → `create_pull_request` via MCP (authenticated via the vault). A mounted
repo's root `.claude/skills/` directory is scanned once at session start and its skills become
available to the agent (cloud sandboxes only — and treat repo skills as part of your trust
boundary: anyone who can commit can inject agent instructions).

---

## 7. Multi-agent sessions

The roster is a **top-level `multiagent` field on the agent** — not `tools[]`, not the session,
and not a `callable_agents` field (that name is wrong):

```typescript
const lead = await client.beta.agents.create({
  name: "Research lead",
  model: "claude-opus-5",
  system: "Plan the work. Delegate independent reading-heavy questions to Web researcher; keep synthesis for yourself.",
  tools: [{ type: "agent_toolset_20260401" }],
  multiagent: {
    type: "coordinator",
    agents: [
      worker.id,                                        // bare string — latest version
      { type: "agent", id: reviewer.id, version: 4 },   // pinned
      { type: "self" },                                 // copies of the coordinator itself
      { type: "advisor", model: "claude-opus-5" },      // at most one; primary thread consults mid-turn
    ],
  },
});
```

Mechanics:

- All threads **share the container filesystem but not conversation history** — every delegated
  task must carry the paths, constraints, and report format it needs (or write to disk).
- The coordinator gets `list_agents` / `send_to_agent` delegation tools automatically and chooses
  whom to spawn from each entry's `name` + `description` — write those for the coordinator to read.
- Roster: 1–20 entries, at most one `self`, at most one advisor; each rostered agent can be
  spawned many times. **One level of delegation, enforced**: rostering an agent that itself has a
  `multiagent` roster fails validation.
- Max **25 concurrent threads** (advisor threads exempt); archive finished threads to free slots.
- Session status aggregates thread statuses. Subagent tool confirmations / custom tool calls are
  **cross-posted to the primary stream** with `session_thread_id` — watch one stream, echo
  `session_thread_id` back in your response event.
- Threads are persistent (a subagent keeps its history across follow-ups). Per-thread streams:
  `GET /v1/sessions/{sid}/threads/{tid}/stream`.
- Start with `{type: "self"}` alone, then move reading-heavy work to a cheaper worker agent (e.g.
  `claude-haiku-4-5`) — each roster member runs and bills on its own model.
- Advisor: consultations run as self-terminating `anthropic.advisor` threads; advice arrives as
  `agent.thread_message_received`. Advisor model must be at least as capable as the agent's model.

---

## 8. Outcomes (rubric-graded loops)

Send `user.define_outcome` (or include it in `initial_events` — one max) to have the platform
grade the agent's work against a rubric and auto-iterate:

```json
{
  "type": "user.define_outcome",
  "description": "Build a DCF model for Costco in .xlsx",
  "rubric": { "type": "text", "content": "# Criteria\n- ..." },
  "max_iterations": 5
}
```

- `rubric` is **required**: `{type: "text", content}` or `{type: "file", file_id}`.
- `max_iterations`: default 3, max 20.
- Watch `span.outcome_evaluation_end` → `result`: `satisfied` | `needs_revision` |
  `max_iterations_reached` | `failed` | `interrupted`, plus `explanation` and `iteration`.
- The grader runs without the web tools. A `user.interrupt` marks the outcome `interrupted`.
- Outcomes require only the standard `managed-agents-2026-04-01` header (no separate
  research-preview header).

---

## 9. Scheduled deployments (cron)

Recurring work is first-class — **no external cron server required**:

```typescript
const deployment = await client.beta.deployments.create({
  name: "Weekly compliance scan",
  agent: agent.id,
  environment_id: environment.id,
  initial_events: [
    { type: "user.message", content: [{ type: "text", text: "Run the weekly compliance scan." }] },
  ],
  schedule: { type: "cron", expression: "0 20 * * 5", timezone: "America/New_York" },
});
console.log(deployment.schedule.upcoming_runs_at); // sanity-check the parse
```

- Each firing creates a session. `initial_events` must contain at least one starting event
  (`user.message` or `user.define_outcome`; deployment initial events also accept `system.message`,
  which session initial events do not).
- Standard POSIX cron + IANA timezone, minute granularity, literal wall-clock DST matching
  (spring-forward times are **skipped**, fall-back times **fire twice** — avoid local 1–3 AM or
  use UTC when that matters). Execution is **jittered** up to 15% of the interval (5 s floor,
  9 min cap).
- Every trigger writes a **deployment run** (`drun_`) with either `session_id` or `error.type`
  (`environment_archived`, `agent_archived`, `vault_not_found`, `session_rate_limited`,
  `service_unavailable`). Rate-limited firings are **not retried** — the next occurrence just runs.
- Lifecycle: `pause` (reversible, manual runs still work) / `unpause` (no backfill) / `archive`
  (terminal). Archiving or deleting the agent archives the deployment.
- `POST /v1/deployments/{id}/run` fires immediately (`trigger_context.type: "manual"`) — use it to
  test before trusting the schedule.
- Deployment `budget` is copied onto each fired session; unlike a session's, it can be added on
  update and re-added after clearing.
- Max 1,000 deployments per organization. Scheduled runs and lifecycle changes are also delivered
  as webhooks (`deployment.*` / `deployment_run.*`); manual runs emit no run webhooks.

Session-state webhooks generally: Console-registered HTTPS endpoint, HMAC-signed, thin payloads
(IDs only — you fetch the rest).

---

## 10. TypeScript quickstart

```bash
npm install @anthropic-ai/sdk
```

```typescript
import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic(); // resolves ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / `ant auth login` profile

// --- SETUP (run once; persist the IDs — do NOT do this per run) ---
const environment = await client.beta.environments.create({
  name: "my-dev-env",
  config: { type: "cloud", networking: { type: "unrestricted" } },
});

const agent = await client.beta.agents.create({
  name: "Coding Assistant",
  model: "claude-opus-5",
  system: "You are a helpful coding agent.",
  tools: [
    { type: "agent_toolset_20260401", default_config: { enabled: true } },
    {
      type: "custom",
      name: "run_tests",
      description: "Run the test suite",
      input_schema: {
        type: "object",
        properties: { test_path: { type: "string" } },
        required: ["test_path"],
      },
    },
  ],
});

// --- RUNTIME (every invocation) ---
const session = await client.beta.sessions.create({
  agent: { type: "agent", id: agent.id, version: agent.version },
  environment_id: environment.id,
  title: "Code review session",
  initial_events: [
    { type: "user.message", content: [{ type: "text", text: "Review the auth module" }] },
  ],
});
console.log(`Trace: https://platform.claude.com/workspaces/default/sessions/${session.id}`);

// Drive the session: stream, answer custom tools, loop until done
async function runSession(sessionId: string) {
  while (true) {
    const stream = await client.beta.sessions.events.stream(sessionId);
    const toolCalls: Anthropic.Beta.Sessions.BetaManagedAgentsAgentCustomToolUseEvent[] = [];

    for await (const event of stream) {
      if (event.type === "agent.message") {
        for (const block of event.content) {
          if (block.type === "text") process.stdout.write(block.text);
        }
      } else if (event.type === "agent.custom_tool_use") {
        toolCalls.push(event);
      } else if (event.type === "session.status_idle") {
        break;
      } else if (event.type === "session.status_terminated") {
        return;
      }
    }

    if (toolCalls.length === 0) break;

    await client.beta.sessions.events.send(sessionId, {
      events: toolCalls.map((call) => ({
        type: "user.custom_tool_result" as const,
        custom_tool_use_id: call.id,
        content: [{ type: "text" as const, text: runCustomTool(call.name, call.input) }],
      })),
    });
  }
}
await runSession(session.id);

// Collect output files the agent wrote to /mnt/session/outputs/
const files = await client.beta.files.list({
  scope_id: session.id,
  betas: ["managed-agents-2026-04-01"],
});

// Sessions are disposable — archive when done (agents/environments are NOT: archiving those is permanent)
await client.beta.sessions.archive(session.id);
```

---

## 11. Rate limits & constraints

| Limit | Value |
|---|---|
| Create ops (agents, sessions, vaults) | 300 RPM per org |
| All other ops (agents, sessions, vaults) | 600 RPM per org |
| Environment ops | 60 RPM per org, max 5 concurrent |
| Tools per agent | 128 |
| MCP servers per agent | 20 (unique names) |
| Skills per agent | 20 |
| Credentials per vault | 20 |
| Multiagent roster | 1–20 entries; 25 concurrent threads; one delegation level (enforced) |
| Outcome iterations | default 3, max 20 |
| File resources per session | 999 |
| Memory stores per session | 8 |
| Scheduled deployments per org | 1,000 |
| System prompt | 100K chars |

Model inference inside sessions still draws from your org's standard ITPM/OTPM limits. On 429,
honor `retry-after` (SDKs do automatically).

---

## Appendix A — Gotchas checklist

- **Agent first, agent once.** No inline agent config on sessions; never `agents.create()` in the
  hot path.
- **Stream has no replay.** Stream-first ordering + consolidation (history fetch + dedupe by
  event id) on every (re)connect — a dropped stream during a pending tool call otherwise
  deadlocks the session.
- **Archive is permanent** for agents, environments, memory stores (read-only, no unarchive, new
  sessions can't reference them). Only *session* archiving is routine cleanup.
- **`vault_ids` is create-only.** Attach vaults when creating the session.
- **Web tools bypass environment networking** — restrict per-tool with
  `allowed_domains`/`blocked_domains`.
- **Env-var secrets substitute into headers/body only**, never URL paths; Console-created
  credentials are header-only by default.
- **MCP servers want OAuth bearer tokens**, not native REST API keys.
- **`agent.thinking` carries no content** — it's a progress signal.
- **Interrupted turns report `stop_reason: end_turn`** — track your own interrupts.
- **Filesystem persists across turns within a session; it's gone when the session ends** — write
  deliverables to `/mnt/session/outputs/` and download them.
- **Threads share the filesystem, not context** — delegated tasks must be self-contained.
- **Don't rely on HTTP-library timeouts as wall-clock caps** when polling raw HTTP — they're
  per-chunk read timeouts. Prefer the SDK.

## Appendix B — Corrections vs. the April 2026 community doc

The "Claude Managed Agents — Full Technical Reference" (Agent Architects Community, April 2026)
this document supersedes had drifted from the current API:

| Topic | Community doc said | Current API |
|---|---|---|
| Default model | `claude-opus-4-7` | Use `claude-opus-5` (all Claude 4.5+ supported) |
| Multi-agent config | `callable_agents: [{type: "agent", id, version}]` on the agent | Top-level `multiagent: {type: "coordinator", agents: [...]}` roster, with `{type: "self"}` and `{type: "advisor", model}` entry kinds; delegation depth 1 is enforced (validation error), 25-thread cap |
| Scheduling | "Your orchestration server runs a daily cron" (external scheduler) | First-class **Deployments** API: `POST /v1/deployments` with cron + IANA timezone, deployment runs, pause/unpause/archive, manual runs, jitter |
| Vault credential shape | `{"credentials": [{name, value, mcp_server_url \| type: "env_var"}]}` inline on the vault | `vaults.credentials.create()` with a typed `auth` object: `mcp_oauth` (auto-refresh block) / `static_bearer` / `environment_variable` (with `networking.allowed_hosts` + `injection_location`) |
| Agent update | "requires version field" | `version` is optional (optimistic concurrency when supplied, last-write-wins when omitted) |
| Tool confirmation deny | `deny_message` field | The field is `message` |
| `agent.thinking` | Shown carrying `"thinking": "..."` content | Progress signal only — carries no thinking content |
| Rate limits | Create 60 RPM / read 600 RPM | Create 300 RPM, other ops 600 RPM, environments 60 RPM + 5 concurrent |
| Outcomes access | Separate `-research-preview` beta header + access request | Standard `managed-agents-2026-04-01` header; `rubric` is required on `user.define_outcome` |
| Repo access | Agent clones repos itself via bash + vault token | `github_repository` **session resource** (token injected via git proxy, never enters sandbox); PR creation additionally needs the GitHub MCP server |
| Toolset config | `permission_policy` only | `enabled` + `permission_policy` per tool, plus web-tool `allowed_domains`/`blocked_domains`/`max_content_tokens`/`user_location` |
| Session extras | Not covered | `initial_events`, `agent_with_overrides`, session budgets, memory stores, `system.message`, live previews (`event_deltas[]`), webhooks, self-hosted sandboxes, `/mnt/session/outputs` capture |
| Container specs | 8 GB RAM / 10 GB disk, specific pre-installed runtimes, 5-min cache TTL | Not part of the current published contract — don't design against those numbers |

Community-doc claims that remain correct: the beta header name, stream-before-send ordering,
custom-tool round-trip flow, agent immutability/versioning concept, and write-only credentials.
