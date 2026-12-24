#!/bin/bash
# Sync the single source shim into the Claude Desktop extension and the Claude plugin, validate both, pack the .mcpb.
set -euo pipefail
cd "$(dirname "$0")"
cp shim/shim.mjs mcpb/server/shim.mjs
cp shim/shim.mjs claude-plugin/shim/shim.mjs
mkdir -p dist
(cd /tmp && npx -y @anthropic-ai/mcpb@2.1.2 validate "$OLDPWD/mcpb/manifest.json" && npx -y @anthropic-ai/mcpb@2.1.2 pack "$OLDPWD/mcpb" "$OLDPWD/dist/FigmaBridge.mcpb")
claude plugin validate claude-plugin
echo "Done: dist/FigmaBridge.mcpb (double-click to install in Claude Desktop), claude-plugin/ (claude --plugin-dir bridge/claude-plugin)"
