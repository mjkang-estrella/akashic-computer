# Akashic Computer companion

Connects the public catalog and account workspace at akashic.computer to your LAN fleet. The package and plugin ID stays `akashic-local` so installed clients and stored conversations keep working.

## Install and run

Run `npm ci` in the repository root first, then in this directory:

```sh
npm ci
npm run build
npm run setup -- --fleet /absolute/path/to/fleet --endpoint http://YOUR-LAN-HOST:8888/v1 --model YOUR-MODEL-ID
npm start
```

Do not run setup again for an existing installation. Open `http://127.0.0.1:4310` and use the token in `~/.local/share/akashic-local/token`. Private configuration, logs and conversations stay in that directory.

On macOS, stop a manually started controller after its jobs finish, then run `npm run install:service`. The LaunchAgent `computer.akashic.local` runs the controller at login. To stop it without deleting data:

```sh
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/computer.akashic.local.plist
```

## Connect your account

Sign into `https://akashic.computer/computers`, create an enrollment code, run the displayed `npm run connect -- --site … --code …` command here, and confirm the computer name on the website.

Choose **Account · this controller** to share conversations and jobs with the website, or **Device only** to keep working locally. Account mode sends prompts, answers, bounded progress and device metadata through Convex; the local model still performs every inference call. MCP App traffic also passes through its host application, so this is not a promise of offline operation or zero host telemetry. Sharing a selected answer sends it to ChatGPT.

## Desktop plugin

```sh
npm run build
npm run package
codex plugin marketplace add ~/.local/share/akashic-local/marketplace
codex plugin add akashic-local@akashic-personal
```

The plugin appears as **Akashic Computer**. Open a fresh local chat if its tools do not refresh, enable the plugin, and ask to open Akashic Computer. The desktop companion must be running; it can be a client of an always-on Linux controller.

## Always-on Linux controller

Needs Node 22+, Python 3, SSH access to the enrolled machines and outbound HTTPS to Convex. `npm run build` produces `dist/controller.cjs`, which runs without an on-device npm install; keep the other `dist` files beside it. Copy the fleet inventory and apply the same private `hostOverrides`.

In the controller's private `config.json`, set `controllerDeviceId` to the inventory ID and `controllerName` to the name the account should show. Run `npm run install:service` to create and start `akashic-computer.service` as a user unit (`--write-only` prepares the unit without starting it). User lingering must already be enabled; the installer prints the administrator command if it is not.

A Mac with `relayEnabled: false` becomes a client of that controller. Keep its local state and plugin identifier.

**Moving a connection.** Stop the old relay before copying `cloud.json` and the cloud execution receipts from `state.json`, and keep the same connector identity so account conversations survive. Never run two relays with the same credential. SSH keys and endpoint secrets stay on their original machines; provision access separately. The [Zima controller notes](../docs/zima-controller.md) record one such move and its rollback.

## Private configuration

`config.json` supports `hostOverrides`, an optional `artifactRepo` mapping the configured model to a catalog artifact, and `apiKeyEnv`, the name of an environment variable holding an inference endpoint key. Mark a retired node `state: "retired"` with `ssh_alias: null`.

## Limits worth knowing

- Cancellation closes the inference request; whether memory is released depends on the runtime honoring disconnects.
- Revoking a credential cannot reach a disconnected controller until it reconnects.
- A job interrupted by a restart is reported as interrupted, never replayed.
