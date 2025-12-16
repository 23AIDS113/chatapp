# Chat App Backend

Minimal WhatsApp-like chat backend built with Express, WebSocket (`ws`), and MongoDB Atlas. Supports 1:1 and group conversations, presence, offline delivery, and message status updates.

Now includes:
- JWT auth (register/login)
- Group management (rename, add/remove members, leave)
- Message search per conversation
- Media uploads (local disk) with message type
- Simple browser notifications
- Dockerfile + docker-compose

## Quick start

1. Install Node 18+.
2. Copy `config/env.example` to `.env` (or export the vars) and set:
   - `MONGODB_URI` (Atlas URI)
   - `PORT` (default 4000)
   - `JWT_SECRET` (set your own)
3. Install deps:
   ```sh
   npm install
   ```
4. Run the server:
   ```sh
   npm run dev
   ```
   The REST API listens on `http://localhost:4000` by default and the WebSocket server shares the same port.

## API (REST)

- `POST /users` – body `{ username, displayName? }` registers or returns an existing user.
- `POST /conversations` – body `{ participantIds: [userIds], name?, isGroup? }` creates a conversation.
- `GET /conversations?userId=...` – lists conversations for a user.
- `GET /conversations/:conversationId/messages?limit=50&before=<ISO>` – paginated messages ordered oldest→newest.
- `POST /messages` – `{ conversationId, senderId, content }` stores a message (useful for tests; WebSocket is preferred).
- Auth:
  - `POST /auth/register` `{ username, displayName?, password }`
  - `POST /auth/login` `{ username, password }`
  - `GET /me` (auth)
- Conversations (auth):
  - `POST /conversations` `{ participantIds, name?, isGroup? }`
  - `PATCH /conversations/:id` rename (admins)
  - `POST /conversations/:id/members` add participants (admins)
  - `DELETE /conversations/:id/members/:userId` remove participant (admins)
  - `POST /conversations/:id/leave` remove self
  - `GET /conversations/:id/search?q=term` search messages
- Messages:
  - `POST /messages` `{ conversationId, content, type?, mediaUrl? }`
  - `POST /upload` multipart form-data `file` -> `{ url }`

## WebSocket events

- Client → Server
  - `auth`: `{ type: "auth", token }` (required first; token from login).
  - `sendMessage`: `{ type: "sendMessage", conversationId, content, tempId?, type?, mediaUrl? }`.
  - `markRead`: `{ type: "markRead", messageId }`.
  - `typing`: `{ type: "typing", conversationId, isTyping: true|false }` (optional).
- Server → Client
  - `authConfirmed`: `{ type: "authConfirmed", userId }`.
  - `newMessage`: `{ type: "newMessage", message }` (delivered in order; also pushed on reconnect).
  - `messageSent`: `{ type: "messageSent", tempId?, message }` (ack to sender).
  - `messageStatus`: `{ type: "messageStatus", messageId, status: "delivered"|"read", at }`.
  - `presence`: `{ type: "presence", userId, status, lastSeenAt }`.
  - `typing`: `{ type: "typing", conversationId, from, isTyping }`.
  - `error`: `{ type: "error", message }`.

## Delivery + ordering rules

- Messages are persisted immediately; offline recipients get them on next connect.
- Upon delivery to an online recipient, the message status becomes `delivered` (and `messageStatus` is sent to the sender).
- `markRead` moves status to `read` and notifies the sender.
- Pending messages are replayed in chronological order after authentication to preserve ordering.

## Notes and limits (explicit scope)

- No encryption layer; assume TLS/secure transport.
- No media storage; text messages only.
- No voice/video calls; typing indicator is optional.
- Minimal auth (caller supplies `userId`); plug in your auth later if needed.

## Simple web UI

A lightweight UI is served from `public/`.

Steps:
- Start the server, then open `http://localhost:4000/`.
- Register or login to get a token (stored in localStorage).
- Create a conversation (include your userId in participants).
- Rename group or add members when selected.
- Search messages inside a conversation.
- Send text or upload an attachment (stored locally under `/uploads`).
- Select the conversation from the list.
- Chat in real time; typing indicators, deliveries, and reads show in the message status line.
- Enable browser notifications to get alerts on new messages.

## Docker

Build and run (needs `MONGODB_URI` and `JWT_SECRET` exported):
```sh
docker compose up --build
```

