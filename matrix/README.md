# @absolutejs/chat-matrix

Pass a trusted HTTPS Matrix homeserver origin, a user access token and a host-assigned connection ID to createMatrixChatAdapter. Read joined rooms with listConversations(null) and page backwards through a room using listMessages(roomId, cursor). History is limited to events visible to the account.

readChanges(null) establishes a baseline from the current timelines. Load older history separately. Incremental sync surfaces redactions as deletes. A limited incremental timeline, an invalid sync position, or room departure requires recovery: recheck room access, remove inaccessible rows, rebuild available history, then establish a new baseline. This adapter projects events by event ID. Encrypted events carry metadata only; it does not decrypt message bodies.

```ts
import { createMatrixChatAdapter } from "@absolutejs/chat-matrix";

const chat = createMatrixChatAdapter({ homeserver, accessToken, connectionId });
const rooms = await chat.listConversations(null);
const first = rooms.items[0];
if (first) {
  const history = await chat.listMessages(first.id, null);
  console.log(history.items.length);
}
```

[Matrix client-server specification](https://spec.matrix.org/latest/client-server-api/)

## Failures and health

Every request has a deadline (`timeoutMs`, default 30 seconds) and never
follows redirects. A failure throws a `MatrixChatError` with `status` (the HTTP status, or 0 when the homeserver couldn't be reached or didn't answer in time, with `cause`) and Matrix's `errcode` when it sent one. Messages never
carry the token or a response body.

Health is recorded where the adapter is used: `@absolutejs/sync-pack-chat`
records every call as a `chat.provider.*` source in `@absolutejs/sync/health`,
and its classifier reads `status`, so a refused token reads as credentials, a
rate limit as busy and an outage as down instead of a bare error.
