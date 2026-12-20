/** Read-back verification: did the controller keep what we wrote? */

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // Controllers echo some booleans as strings ("true") and numbers as strings
  if (typeof a !== "object" && typeof b !== "object" && a != null && b != null) return String(a) === String(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    return Object.keys(a as object).every((k) => same((a as any)[k], (b as any)[k]));
  }
  return false;
}

/** Fields of `expected` whose value differs in `actual` (expected is a subset; extra fields in actual are ignored) */
export function findDrift(expected: Record<string, unknown>, actual: Record<string, unknown> | undefined): Record<string, { expected: unknown; actual: unknown }> {
  const drift: Record<string, { expected: unknown; actual: unknown }> = {};
  for (const [k, v] of Object.entries(expected)) {
    if (!same(v, actual?.[k])) drift[k] = { expected: v, actual: actual?.[k] };
  }
  return drift;
}
