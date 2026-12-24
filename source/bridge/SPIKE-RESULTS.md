# Spike results (fill in as you run them)

Environment: macOS 27.2.1, Node v26.7.0, Figma desktop 126.11.11 (Electron 44.11.3)

| # | Spike | Result | Decision it drives |
|---|---|---|---|
| 1 | Plugin -> local WebSocket works? Origin header seen? Local Network prompt? | **PASS** (2026-11-22). Works via `ws://localhost:47615` (Figma 126.11.11). `devAllowedDomains` REJECTS `ws://127.0.0.1:...` ("must be a valid URL"), so the manifest must use `localhost`. Server sees `Origin: null` (literal string, present) and `Host: localhost:47615`. Token auth OK. Local Network prompt: _not reported yet_ | Daemon Host allow-list must include `localhost`; Origin cannot authenticate, token is the credential; no need for HTTP polling or wss |
| 2 | Keep-alive, file switch, second window | PARTIAL. Heartbeat steady every ~5s while idle. Plugin auto-reconnected within ~20s after the server was killed and restarted (same token). File switch / second window / backgrounded Figma: untested | Reconnect watchdog is sufficient; keep daemon token stable across restarts |
| 3 | AX-driven plugin launch success rate | PASS with conditions (2026-11-22). Menu path is `Plugins > Development > Bridge Spike`. Pressing it launched the plugin and it auto-connected with the saved token, no pasting. **With Figma activated first: 4/4.** Without activating (Figma in background): 2 of 3 silent failures (menu "press" accepted, plugin never opened). Original script failed because (a) it addressed the menu wrongly and (b) `osascript` had no Accessibility permission (-1719), which its catch-all hid. Fixed in `ax-launch.applescript` | "Just run the app" is real but needs: activate Figma first, Accessibility permission granted to the launcher app (user must grant once in System Settings > Privacy & Security > Accessibility), and a verify-then-retry loop (poll daemon for plugin connection; retry once) |
| 4 | One call = one undo step? | PASS (confirmed by user): 3 rects created in one call with `commitUndo()` were all removed by a single Cmd+Z; Cmd+Shift+Z redid them | One tool call = one undo step; per-call undo is viable |
| 5 | Claude Desktop accepts `url` entry? | untested | Need for the `.mcpb` shim |
| 6 | Cowork reaches 127.0.0.1? | untested | Plugin `.mcp.json` viability |
| 7 | Payload limits (`big 5000`, `big 50000`) | PASS. 5,000 nodes = 328 KB, 50,000 = 3.4 MB, 200,000 = 13.8 MB all returned intact over WebSocket, connection stayed up. The real limit is MCP client output caps (e.g. Claude Code 25k tokens), not the bridge | Chunk/summarize at the MCP layer, not the socket layer |
| 8 | REST via PAT: whoami / comments / libraries | untested | Whether the REST module is worth building |
| 9 | Clients vs MCP spec 2026-07-28, restart tolerance | untested (needs Phase 1) | Daemon protocol support |
