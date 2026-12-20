---
name: unifi-change
description: Runbook for any UniFi change that can drop connectivity or strand devices — WAN/ISP cutover, subnet or gateway change, VLAN/uplink port moves, DHCP guard, firmware upgrades, cable moves. Use before calling unifi_* write tools for such changes, or when the user asks to re-address, re-cable, or cut over their network.
---

# UniFi change runbook

Low-risk edits (renames, LEDs, a single client) don't need this. Anything that can drop the WAN, move the gateway or cut a device off from the controller does.

## 1. Before touching anything
1. **Keep Claude online.** Claude needs internet through the whole change. Make sure the Mac has a second internet path that doesn't go through the UniFi gateway, such as an iPhone hotspot or USB tether. Put it **first** in the Mac's network service order (`networksetup -ordernetworkservices`). Keep the wired cable to the UDM for reaching the controller. Check `route -n get default` and confirm the controller answers.
2. `unifi_health_check`: record the baseline. Don't start a change on a site that's already failing.
3. `unifi_create_backup` with download, saved to `~/Downloads/unifi-backup-pre-<change>-<date>.unf`.
4. Write the plan for the user as numbered steps. Mark each **STOP** where they must physically do something (move a cable, power-cycle), and give exact device names and port numbers for each.

## 2. Apply
- `UNIFI_CONFIRM_WRITES=true`: show the preview first, then call again with `confirm: true`.
- Read the result: `verified: false` means the controller silently reverted the change. Don't retry the same write; tell the user it needs the UniFi app (or the official API with `UNIFI_API_KEY`).
- Change one thing at a time and confirm it before moving on.

## 3. Known traps
- **Subnet/gateway change:**
  1. Turn DHCP guard off (`dhcp_guard: false`) and set `dhcp_lease_seconds: 300`.
  2. Wait for the devices to provision.
  3. Change the subnet. Devices re-address as their leases expire, with no power cycling needed.
  4. Turn the guard back on and set the lease back to 86400.
  
  `unifi_update_network` refuses a subnet change while the guard is on.
- **Uplink ports:** never change the VLANs on a device's own uplink port without `allow_uplink: true`. The device gets stranded.
- **The Mac's own address** changes after a subnet move. Renew its lease with `networksetup -setmanual …` and then `-setdhcp` for that service. Don't toggle the network service: that made the USB adapter vanish once.
- **Settings that revert** (mDNS, IPS): check `verified` and don't loop.
- **Login lockouts:** never loop logins. After a 429 or LOCKED response, stop and wait.

## 4. After
1. `unifi_health_check`: compare it with the baseline. Every check that passed before must still pass.
2. Restore the Mac's network service order (wired first).
3. Report to the user what changed, the verification result, what still needs the UI, and the backup's path.
