#!/usr/bin/env bash
# Loads ONLY what propose_trade needs from agents/.env, then starts the stdio MCP server.
set -e
ENVF=/home/aditya_gavane/kavach/agents/.env
export $(grep -E '^(DELTA_PK|RELAYER_PK|SEPOLIA_RPC)=' "$ENVF" | xargs)
unset KAVACH_MCP_DRY_RUN
exec npm --prefix /home/aditya_gavane/kavach/mcp run -s mcp:stdio
