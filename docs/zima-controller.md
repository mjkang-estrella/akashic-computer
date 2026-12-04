# Zima controller

The account relay runs on `mj-zima` (since October 1, 2026). The website reaches it through Convex over outbound HTTPS; the controller reaches the two-Spark model service over the LAN. Zima and the model service must stay on. Facts below were last verified on October 13, 2026.

## Where it runs

- **Inside Proxmox VM 104, `akashic`**, hosted by `mj-zima` (`192.168.0.226`). The Proxmox host itself holds no Akashic service or state. Every path and service command here refers to the guest.
- Node is at `/opt/node24/bin/node`; user lingering is already enabled in the guest.
- Service: `akashic-computer.service` (user unit). Identity `mj-zima`, shown in the account as **Akashic VM on ZimaBoard**.
- Releases: `/srv/projects/akashic-computer/releases/<version>`, with `/srv/projects/akashic-computer/current` linking the active one. Inventory snapshot: `/srv/projects/akashic-computer/fleet/inventory/hosts.json`.
- Private state: `/home/mj-kang/.local/share/akashic-local`.
- The Mac keeps its `computer.akashic.local` LaunchAgent with `relayEnabled: false`, as a client. Its device-only conversations stay on the Mac.
- Private overrides keep Spark 3 retired and the TP2 group active. The old `This Mac` device shows as `not-reported`, and Zima's `systemd-networkd-wait-online.service` failure shows as degraded health; both are expected.

Administer the guest from the development machine through the host's guest agent:

```sh
ssh mj-zima 'sudo -n /usr/sbin/qm guest exec 104 -- /usr/sbin/runuser -u mj-kang -- env XDG_RUNTIME_DIR=/run/user/1000 systemctl --user status akashic-computer.service --no-pager'
```

Inside the guest: `systemctl --user status akashic-computer.service` and `journalctl --user -u akashic-computer.service -n 50 --no-pager`.

## Update

Build a companion release on the development machine and copy its `dist` assets and installer source to a new release directory. Wait for jobs to finish, stop the service, repoint `current`, rerun `local-computer/src/install-service.mjs`, then verify health and one cloud job. The installed unit points at the resolved release, so repointing the link alone does not switch the service. No new pairing is needed.

Port 4310 stays loopback-only; never expose it.

## Rollback to the Mac

Never enable two relays with the same connector credential.

1. Wait for Zima's jobs to finish and synchronize, then `systemctl --user disable --now akashic-computer.service`.
2. Keep Zima's `state.json`. With both services stopped, merge its cloud job receipts (by `cloudJobId`) and their sessions into the Mac's state. Do not replace the Mac's state with an older backup or discard its device-only history.
3. Restore the Mac's LAN access, set `relayEnabled: true` and the desired `controllerName` in its private config.
4. Start the Mac's LaunchAgent, confirm only it reports heartbeats, then run one new job. Preserve unknown or interrupted receipts rather than replaying them.

Pre-cutover Mac files are in `~/.local/share/akashic-local/migration-backup-20261001-131924`. They are recovery evidence, not a substitute for receipts produced after cutover.
