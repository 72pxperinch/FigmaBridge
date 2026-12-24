# Figma Bridge: install guide

Figma Bridge lets an AI client (Claude Code, Claude Desktop, Codex, Cursor...) read, and optionally edit, the file you have open in the Figma desktop app. Everything runs on your Mac; nothing is sent anywhere except to the AI client you connect.

## What you need

- A Mac with **Apple silicon** (M1 or newer) on **macOS 14 or later**. For an Intel Mac, see "Intel Macs" at the bottom.
- The **Figma desktop app** (the plugin cannot be imported from the browser).
- **Node.js 22.18 or newer**, installed with Homebrew or the installer from nodejs.org. Version managers such as nvm are not detected.
  ```bash
  brew install node
  node -v    # should print v22.18 or higher
  ```
- An AI client, for example Claude Code or Claude Desktop.

## 1. Install the app

1. Drag **FigmaBridge.app** into your **Applications** folder (or `~/Applications`).
2. This copy is not notarized by Apple, so macOS will block it the first time. Clear the block once in Terminal:
   ```bash
   xattr -dr com.apple.quarantine /Applications/FigmaBridge.app
   ```
   (If you put it in `~/Applications`, change the path.)
3. Open **FigmaBridge**. It has no Dock icon; look for its icon in the **menu bar**.

## 2. Install the Figma plugin

1. Move the **plugin** folder somewhere permanent (for example `~/Documents/FigmaBridge/plugin`). Figma reads it from that location every time, so do not delete it.
2. In Figma desktop, open any design file, then choose **Plugins > Development > Import plugin from manifest...** and pick `plugin/manifest.json`.
3. Run it from **Plugins > Development > Figma Bridge**.
4. The plugin window asks for a pairing token. In the menu-bar app choose **Copy bearer token (HTTP clients)**, paste it into the plugin window, and confirm. You only do this once. The window should then show **Connected**.

## 3. Connect your AI client

In the menu-bar app open **Connect an AI client** and tick your client (Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI, VS Code). Then restart that client or start a new session.

Claude Desktop alternative: double-click **FigmaBridge.mcpb** to install it as an extension.

Check it works by asking your client: "run bridge_status".

## 4. Optional: let the app open the plugin for you

The menu item **Open Figma Plugin** clicks through Figma's menu for you. It needs **System Settings > Privacy & Security > Accessibility > FigmaBridge** switched on. Skip this if you are happy to start the plugin by hand.

## Write mode

By default the bridge is **read-only**: the AI can look at your file but not change it. To let it edit, turn on **Write mode** in the menu-bar app. Turn it off again when you are done. Use a scratch file or a duplicate while you are getting used to it. The AI can create and change layers, components and variables, and `checkpoint` / `rollback` give you a safety net.

## Troubleshooting

| Problem | Fix |
|---|---|
| "FigmaBridge is damaged" or "cannot be opened" | Run the `xattr` command from step 1 again |
| Menu-bar icon shows the daemon is not running | Check `node -v` is 22.18 or higher and that Node is at `/opt/homebrew/bin/node` or `/usr/local/bin/node`; then **Restart daemon** |
| Plugin says "Not paired" or "Can't connect" | Copy the bearer token again and paste it in the plugin window; make sure the app is running |
| AI client does not list the figma-bridge tools | Restart the client after ticking it in **Connect an AI client** |
| Anything else | **Logs > Copy recent daemon output** in the menu |

## Intel Macs

The included app is Apple silicon only. To build one for Intel you need Xcode (or the Command Line Tools) and Node 22.18+:

```bash
cd source/bridge/daemon && npm install
cd ../app && ./build-app.sh --install
```

This puts the app in `~/Applications/FigmaBridge.app`; continue from step 2 above. `source/bridge/README.md` documents the design in detail.

## Privacy and safety

- The daemon listens on `127.0.0.1` only and requires a token. The token lives in `~/Library/Application Support/FigmaBridge/` (not in any client config).
- File access for exports and imports is limited to Desktop, Documents, Downloads and Pictures.
- Every tool call is written to an audit log (**Logs > Open audit log**).
- Only you can switch Write mode on; the AI cannot.
