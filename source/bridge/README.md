# Figma bridge: Phase 0 (spikes)

Goal of Phase 0 (from `reports/Figma MCP macOS bridge plan.md`): retire the unknowns before building the real daemon.
Nothing here is the product; it exists to produce answers. Record them in `SPIKE-RESULTS.md`.

## Layout

| Path | What it is |
|---|---|
| `plugin/` | Minimal Figma dev plugin: hidden-ish UI iframe holds the WebSocket, main thread does Figma work |
| `spikes/ws-server/` | Spike server on `127.0.0.1:47615`: logs `Origin`/`Host`, token check (log only), RPC round trip |
| `spikes/ax-launch.applescript` | Spike 3: start the plugin from Figma's menu via Accessibility |

## Run it

```bash
cd bridge/spikes/ws-server
npm start            # prints a token; leave it running (it also accepts commands on stdin)
npm run selftest     # optional: fake plugin proves the server round trip without Figma
```

In Figma desktop: **Plugins > Development > Import plugin from manifest…**, pick `bridge/plugin/manifest.json`,
open a scratch file you own, run **Figma Bridge**, paste the token once (it is saved in `clientStorage`).

## Spike checklist (fill in SPIKE-RESULTS.md)

1. **WebSocket reachability** (kills the design if it fails). Does the dot go green? Which host worked, `127.0.0.1` or `localhost`?
   Server log `ws-connect`: is `origin` the string `"null"`, absent, or something else? Did macOS show a Local Network prompt?
2. **Keep-alive**: leave it 10 min, switch pages, switch files, open a second window, background Figma.
   Gaps in `heartbeat` lines in `logs/spike.jsonl` show throttling. Note what happens on file switch.
3. **Auto-launch**: `osascript bridge/spikes/ax-launch.applescript` 10 times with the plugin closed. Count successes. Compare with Cmd+Opt+P.
4. **Undo**: type `undo-test` in the server terminal, then Cmd+Z once in Figma. Do all 3 rectangles vanish together?
5. **Claude Desktop**: does `claude_desktop_config.json` accept a `url` entry on your version? (manual check)
6. **Cowork**: can a Cowork session reach `http://127.0.0.1:47615/health`? (manual check)
7. **Payload scale**: `big 5000`, then `big 50000`; see where WebSocket/postMessage breaks.
8. **REST**: with a personal access token, which of `whoami` / comments / libraries work on your plan and seat?
9. **MCP spec**: which of your clients speak 2026-07-28 and survive a server restart? (needs the Phase 1 MCP endpoint)
10. ~~Diagnose `figma-clone`~~ — removed by the user; skipped.

Commands you can type into the server terminal: `ping`, `selection`, `undo-test`, `big <n>`.

## Notes

- Port 47615 is arbitrary and uncommon (avoids Figma's own desktop MCP on 3845). Change it in `server.mjs`, `ui.html` and `manifest.json` together;
  the manifest allow-list is static.
- The spike server does not reject bad tokens or origins on purpose; it records them. The real daemon enforces.
- Dev plugins are cached by Figma: after editing `code.js` or `ui.html`, re-run the plugin; after editing `manifest.json`, re-import it.

---

# Phase 1: vertical slice (daemon + MCP)

`daemon/` replaces the spike server. One process on `127.0.0.1:47615`:

| Endpoint | Who | Auth |
|---|---|---|
| `/plugin` (WebSocket) | the Figma plugin | token in query; `Origin` must be absent or the literal `null`; Host must be `localhost:PORT` or `127.0.0.1:PORT` |
| `/mcp` (Streamable HTTP, stateless) | AI clients | `Authorization: Bearer <token>`; any `Origin` header is rejected (403) |
| `/health` | anything local | none, minimal info |

Tools: `bridge_status`, `get_selection`, `get_screenshot`, `use_figma` (write mode only).

```bash
cd bridge/daemon
npm start                # read-only: use_figma is refused
npm run start:write      # write mode, for scratch files
node test/e2e.ts         # security negatives + MCP calls against a running daemon
node test/e2e.ts --write-tests   # also creates a frame in the open file and screenshots it
```

State lives in `~/Library/Application Support/FigmaBridge/`: `bridge.json` (port, token, pid; mode 600) and `audit.jsonl`
(every tool call, with a short summary). Set `BRIDGE_TOKEN` once to reuse an existing pairing token; otherwise one is generated and kept.

Register with Claude Code (project scope; the token is read from `bridge.json`):

```bash
TOKEN=$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.HOME+'/Library/Application Support/FigmaBridge/bridge.json')).token)")
claude mcp add --transport http --scope local figma-bridge http://localhost:47615/mcp --header "Authorization: Bearer $TOKEN"
```

After editing `plugin/code.js`, restart the plugin in Figma (Plugins > Development > Figma Bridge); manifest changes need a re-import.

---

# Phase 2: core parity

Tools now exposed (13): `bridge_status`, `get_selection`, `get_screenshot`, `use_figma`, `get_metadata`, `get_design_context`,
`get_variable_defs`, `get_figjam`, `download_assets`, `upload_assets`, `checkpoint`, `list_checkpoints`, `rollback`.

| Tool | Write mode needed | Notes |
|---|---|---|
| `get_metadata` | no | Tree of ids/names/types/size; no node + no selection returns the page list and top-level nodes. Bounded by `depth` and `maxNodes` |
| `get_design_context` | no | Structured JSON (layout, sizing, fills/strokes/effects as hex, radius, text, instances, variable bindings, optional CSS). Not Figma's generated React code: the model writes the code |
| `get_variable_defs` | no | Local variables per mode (hex / alias names), optional styles and a node's bound variables |
| `get_figjam` | no | Stickies, shapes, sections, connectors, tables. **Untested: needs a FigJam file** |
| `download_assets` | no | Writes PNG/JPG/SVG/PDF to disk. Default `~/Library/Application Support/FigmaBridge/exports/` |
| `upload_assets` | yes | Places PNG/JPG/GIF/SVG files; max 10 MB each |
| `checkpoint` / `rollback` | yes | Clones parked on a `__bridge_checkpoints` page; rollback gives restored nodes NEW ids |

File access policy: tools only read/write inside `~/Desktop`, `~/Documents`, `~/Downloads`, `~/Pictures` and the bridge state folder
(override with `BRIDGE_ALLOWED_DIRS=a:b`). Symlinks are resolved before the check.

Write-mode switch for the human: `POST /control/mode` with header `x-bridge-control: <control secret>` (not an MCP tool). As of Phase 3 the
control secret is separate from the MCP token (see below); the old `Authorization: Bearer` form no longer works.

Known limits: per-call approval prompts (elicitation) are not built yet. `get_design_context` on very large frames is capped by `maxNodes`.
Run everything: `node test/e2e.ts --write-tests` (creates and then removes its own nodes, a test variable and the checkpoints page).

---

# Phase 3: macOS menu-bar app

`app/` is a SwiftUI `MenuBarExtra` app (no Dock icon). It owns the daemon, so "run the app" is the only step.

```bash
cd bridge/app
./build-app.sh --install     # builds, embeds the daemon, signs, copies to ~/Applications/FigmaBridge.app
open ~/Applications/FigmaBridge.app
```

Needs Node (`/opt/homebrew/bin/node` or `/usr/local/bin/node`) on the Mac; the daemon source and its 23 MB of dependencies are embedded in the bundle.
The build script signs with your Apple Development identity if one exists (stable identity so macOS privacy grants survive rebuilds), else ad hoc.

| Menu item | What it does |
|---|---|
| Daemon / Figma plugin status | Polls `/health` every 2 s: running, plugin connected, open file name; menu-bar icon shows the state |
| Write mode | Flips write mode through `/control/mode` with a per-run **control secret** that the app passes to the daemon on stdin and never writes to disk. Agents holding only `bridge.json` (MCP token) cannot flip it |
| Open Figma Plugin | Activates Figma, clicks Plugins > Development > Figma Bridge via Accessibility, then verifies the plugin connected and retries once. **Needs Accessibility permission for Figma Bridge (you grant it once)** |
| Connect an AI client | Register with Claude Code (user scope), copy the `claude mcp add` command, MCP URL, or bearer token |
| Logs / Restart daemon / Launch at login / Quit | Audit log, state folder, recent daemon output; login item via `SMAppService` |

Behaviors verified: app starts and supervises the daemon; plugin reconnects to the new daemon on its own; hard-killing the app makes the daemon exit
within 2 s (stdin EOF) so no orphan holds the port; a daemon already running (e.g. from Terminal) is adopted but its write switch is disabled;
`--selftest` (headless) passes: managed daemon, write mode starts OFF, control switch ON/OFF, no orphan afterwards.
**Not yet verified:** clicking the menu items by hand, the Accessibility plugin launch from inside the app, launch at login, and
whether macOS shows a Local Network prompt for the signed app. Idle auto-quit is not implemented.

Headless check: `~/Applications/FigmaBridge.app/Contents/MacOS/FigmaBridge --selftest` (quit any running copy first).

---

# Phase 4: auto-connect

Goal: run the app and any AI client just works. Everything goes through one **stdio shim** (`shim/shim.mjs`, zero dependencies):

- reads port + token from `bridge.json`, so **no secret is written into any client config**;
- launches the Figma Bridge app (`open -g`, no focus steal) when the daemon is down;
- answers `initialize` itself in ~50 ms (clients such as Codex have a 10 s startup timeout) and serves a cached `tools/list` while the app boots;
- relays tool calls to the daemon over HTTP, waiting up to 25 s for a cold start.

| Client | How the app connects it | Notes |
|---|---|---|
| Claude Code | `claude mcp add --scope user figma-bridge -- node <shim>` | Start a new session |
| Claude Desktop | merges `mcpServers` in `claude_desktop_config.json` | Restart Claude Desktop. Alternative: double-click `dist/FigmaBridge.mcpb` |
| Codex | managed block in `~/.codex/config.toml` (`startup_timeout_sec = 30`) | |
| Cursor / Gemini CLI | merges `mcpServers` in `~/.cursor/mcp.json`, `~/.gemini/settings.json` | |
| VS Code | merges `servers` in the user `mcp.json` | |
| Zed | copies a snippet to the clipboard | Zed settings allow comments, so it is never edited automatically |

Config edits are merge-only (other servers and settings are kept), back up the original once as `*.figmabridge.bak`, and are refused if the file is not plain JSON.
Toggle a client in the menu to remove it again. The menu item is a checkmark per client.

Other deliverables (rebuild with `./package-extensions.sh`, which syncs the shim copies and validates both):
- `dist/FigmaBridge.mcpb`: Claude Desktop extension (manifest validated with the official `@anthropic-ai/mcpb` 2.1.2 at manifest_version 0.3).
- `claude-plugin/`: Claude Code / Cowork plugin: `.mcp.json` (shim), a skill that teaches the tools and the safety rules, and a `SessionStart` hook that opens the app if it is not running.
  Try it: `claude --plugin-dir bridge/claude-plugin`. Passes `claude plugin validate`.

Tests: `node daemon/test/shim-e2e.ts` (app running) and `node daemon/test/shim-e2e.ts --cold` (quits the app; the shim must relaunch it). Connector logic:
`FIGMA_BRIDGE_HOME=$(mktemp -d) FigmaBridge.app/Contents/MacOS/FigmaBridge --selftest-connect` (24 checks against a fake home; refuses to run without the override).

**Verified:** shim through the official MCP stdio client, warm and cold (cold: app relaunched by the shim, plugin reconnected, a Figma call worked); real Claude Code reports the shim
server Connected; connector merge/idempotence/removal/refusal logic on a fake home; mcpb and plugin validation.
**Not verified:** clicking the connectors in the menu, installing the `.mcpb` in Claude Desktop, loading the plugin in a Claude Code or Cowork session, Codex/Cursor/Gemini/VS Code/Zed
actually starting the server (those apps are not installed or not driven here), and Cowork reaching the shim at all (Cowork may run in a VM).

---

# Polish: app icon and plugin window

- **App icon:** `app/icon/make-icon.swift` draws it with CoreGraphics (suspension bridge between a mint and a pink node, indigo-to-violet tile).
  Regenerate with `cd app/icon && swift make-icon.swift && iconutil -c icns AppIcon.iconset -o AppIcon.icns`; `build-app.sh` embeds `AppIcon.icns`.
- **Plugin window** (`plugin/ui.html`): follows Figma's light/dark theme (`themeColors`), shows connection state (Connected / Connecting / Reconnecting / Can't connect / Not paired),
  the open file, **Read-only vs Write enabled** (pushed live from the daemon), and live activity ("Reading layers...", "Running code...", time since last call, call count).
  The pairing field only appears when needed, with where to find the token; "Re-pair" and "Details" (connection log) are in the footer. The window resizes to fit its content.
- Preview the states in a browser without Figma: serve `plugin/` and open `ui.html?demo=connected|write|busy|connecting|failed|unpaired|repair`.
- The plugin is named **Figma Bridge** in the manifest, the Plugins > Development menu and the window title. Renaming it again means re-importing the manifest and updating the name in the app (`pluginName`), the AX script and the skill.

---

# Phase 5: extras (local, testable subset)

Tools now exposed: 16 (the 13 from Phase 2 plus the three below) and one MCP prompt.

| Item | What it does |
|---|---|
| `search_design_system` | Name search over components, styles and variables **defined in the open file** (all words must match). Returns ids and component keys |
| `code_connect` | Local Code Connect: `list/get/set/remove` mappings from a Figma component or node to a source file. Stored in `~/Library/Application Support/FigmaBridge/code-connect.json` (mode 600), never sent to Figma |
| `generate_diagram` | Mermaid flowchart (`graph`/`flowchart` TD, LR, TB, BT, RL; shapes `[ ] ( ) (( )) { }`; edge labels; chains; cycles) parsed and laid out in the daemon (`src/diagram.ts`), drawn by the plugin. Design file: frames + vector arrows. FigJam: shapes + connectors. Write mode only |
| prompt `create_design_system_rules` | Builds project rules from the file's actual variables, styles and components, and points at `code_connect` |

Tests: `node --test test/diagram.test.ts` (9 parser/layout unit tests, no Figma needed) and `node test/e2e.ts --write-tests` (now also covers search, the Code Connect round trip,
drawing a diagram and checking its structure, an unsupported-diagram refusal, and the prompt; it cleans up everything it creates). `test/last-diagram.png` is the rendered diagram.
For write tests run the daemon standalone with `--write` and `BRIDGE_CONTROL_SECRET=<anything 16+ chars>` and pass the same variable to the test.

**Deliberately not built, and why**
- **REST module (comments, library search, `whoami`):** needs your Figma personal access token (and a file key the plugin API may not expose to a dev plugin). I cannot obtain or test with credentials.
  Design when you want it: token entered in the menu-bar app and kept in the Keychain, tools in a separate default-off group.
- **Motion and shader reads:** depend on 2026 Plugin API surfaces whose names and shapes I could not verify against your Figma version; guessing would ship untested code.
- **`get_figjam` and the FigJam branch of `generate_diagram`:** written, but untested: the open test file is a design file, not FigJam.
- Diagrams are flowcharts only (no sequence/class/state/ER/gantt, no subgraphs or styling). Edge labels on opposite-direction pairs sit close to the arrows.
