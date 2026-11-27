#!/bin/sh
# Runs servers A and B locally (no Docker) for federation development.
# Needs PostgreSQL with databases "chat" and "chat_b" owned by user chat/chat.
# Logs: $LOG_DIR/a.log and $LOG_DIR/b.log (default: ./data).
set -e
cd "$(dirname "$0")/../server"
LOG_DIR=${LOG_DIR:-../data}
mkdir -p "$LOG_DIR"
PORT=8080 XMPP_DOMAIN=chat-a.local XMPP_C2S_PORT=5222 XMPP_S2S_PORT=5269 XMPP_PEERS=chat-b.local=127.0.0.1:5270 \
  DATABASE_URL=postgres://chat:chat@localhost:5432/chat UPLOAD_DIR=../data/uploads-a CLIENT_DIST=../client/dist \
  PUBLIC_URL=http://localhost:8080 npx tsx src/index.ts > "$LOG_DIR/a.log" 2>&1 &
PORT=8081 XMPP_DOMAIN=chat-b.local XMPP_C2S_PORT=5223 XMPP_S2S_PORT=5270 XMPP_PEERS=chat-a.local=127.0.0.1:5269 \
  DATABASE_URL=postgres://chat:chat@localhost:5432/chat_b UPLOAD_DIR=../data/uploads-b CLIENT_DIST=../client/dist \
  PUBLIC_URL=http://localhost:8081 npx tsx src/index.ts > "$LOG_DIR/b.log" 2>&1 &
echo "A: http://localhost:8080 (xmpp chat-a.local :5222)  B: http://localhost:8081 (xmpp chat-b.local :5223)"
