# Figma Bridge

[![M8ven Score](https://m8ven.ai/badge/mcp/72pxperinch-figmabridge-tcnqh7?v=0d1aa668933334a1665461df69cf22b9)](https://m8ven.ai/mcp/72pxperinch-figmabridge-tcnqh7?s=readme)

A macOS menu-bar app and Figma plugin that let AI clients such as Claude Code, Claude Desktop, Codex and Cursor work with the file you have open in Figma, over [MCP](https://modelcontextprotocol.io).

It is read-only by default. Editing works only while you have **Write mode** switched on in the menu bar.

## How it works

```
AI client ──stdio──> shim ──HTTP──> daemon (127.0.0.1:47615) ──WebSocket──> Figma plugin ──> open file
```

- The **menu-bar app** starts and supervises the daemon, holds the Write mode switch and connects your AI clients.
- The **daemon** is a local Node server that exposes the MCP tools.
- The **plugin** runs inside Figma and does the reading and editing.
- The **shim** is what each AI client launches. It opens the app if it isn't running.

## Requirements

- Apple silicon Mac on macOS 14 or later (on Intel, [build from source](#build-from-source))
- Figma desktop app
- Node.js 22.18 or newer, from Homebrew or nodejs.org (nvm installs are not detected)

## Quick start

1. Clone this repo and drag `FigmaBridge.app` into Applications. The app is not notarized, so if macOS blocks it, run:
   ```bash
   xattr -dr com.apple.quarantine /Applications/FigmaBridge.app
   ```
2. Open the app. It appears in the menu bar, not the Dock.
3. In Figma, choose **Plugins > Development > Import plugin from manifest...** and pick `plugin/manifest.json`. Keep that folder where it is, because Figma reads from it each time.
4. Run the plugin. In the menu-bar app choose **Copy bearer token (HTTP clients)**, then paste the token into the plugin window. You only do this once.
5. In the menu-bar app, open **Connect an AI client**, tick yours, and restart it.
6. Ask your client to "run bridge_status".

See [INSTALL.md](INSTALL.md) for the full guide and troubleshooting.

## Tools

| Tool | What it does | Needs Write mode |
|---|---|---|
| `bridge_status` | Connection state, open file and current mode | No |
| `get_selection` | The current selection | No |
| `get_screenshot` | Image of a node | No |
| `get_metadata` | Layer tree with ids, names, types and sizes | No |
| `get_design_context` | Layout, fills, text and variable bindings as structured data | No |
| `get_variable_defs` | Variables per mode, and optionally styles | No |
| `get_figjam` | FigJam stickies, shapes, connectors and tables (untested) | No |
| `search_design_system` | Finds components, styles and variables defined in the file | No |
| `code_connect` | Maps Figma components to source files, stored locally | No |
| `download_assets` | Exports PNG, JPG, SVG or PDF to disk | No |
| `list_checkpoints` | Lists saved checkpoints | No |
| `use_figma` | Runs Figma Plugin API code in the file | Yes |
| `upload_assets` | Places PNG, JPG, GIF or SVG files | Yes |
| `generate_diagram` | Draws a Mermaid flowchart (untested in FigJam) | Yes |
| `checkpoint` / `rollback` | Saves nodes and restores them later | Yes |

There is also one MCP prompt, `create_design_system_rules`, which drafts project rules from the file's variables, styles and components.

## Security

- The daemon listens on `127.0.0.1` only, and MCP requests need a token.
- The token is kept in `~/Library/Application Support/FigmaBridge/`. Clients connected from the app's menu don't get a copy in their config.
- MCP tools cannot switch Write mode on.
- File access is limited to Desktop, Documents, Downloads, Pictures and the app's own data folder.
- Tool calls are recorded in a local audit log.

Whatever a tool reads from your file goes to the AI client you connected, and is handled under that client's terms.

## Repo layout

| Path | Contents |
|---|---|
| `FigmaBridge.app` | Prebuilt app (Apple silicon) |
| `FigmaBridge.mcpb` | Claude Desktop extension, an alternative to connecting from the menu |
| `plugin/` | Figma plugin to import |
| `source/bridge/app/` | Menu-bar app (Swift) |
| `source/bridge/daemon/` | MCP server and tests (TypeScript) |
| `source/bridge/plugin/` | Figma plugin source |
| `source/bridge/shim/` | Stdio shim |
| `source/bridge/claude-plugin/` | Claude Code plugin with a skill and startup hook |
| `source/bridge/mcpb/` | Source of the Claude Desktop extension |
| `source/bridge/spikes/` | Early experiments |

## Build from source

You need Xcode or its Command Line Tools, plus Node 22.18 or newer.

```bash
cd source/bridge/daemon && npm install
cd ../app && ./build-app.sh --install
```

This replaces any existing `~/Applications/FigmaBridge.app`.

Run the diagram unit tests, which don't need Figma, from `source/bridge/daemon`:

```bash
node --test test/diagram.test.ts
```

The end-to-end tests need the daemon running with the plugin connected. The [developer notes](source/bridge/README.md) cover those, the design and the known limits.

## License

[MIT](LICENSE). The dependencies bundled inside `FigmaBridge.app` keep their own licenses.

---

Figma Bridge is a personal project and is not affiliated with Figma.
