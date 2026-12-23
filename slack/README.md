# @absolutejs/chat-slack

Use an Auth linked-provider resolver bound to Citra's slackuser grant. Citra's slack provider handles Sign in with Slack. Slack requires a separate authorization for workspace data.

```ts
const chat = createSlackChatAdapter({ resolver, ownerRef, bindingId });
const channels = await chat.listConversations(null);
```

By default the adapter requests channels:read and channels:history and lists public channels the user has joined. Set conversationTypes to explicitly include private_channel, im or mpim after granting the corresponding groups, im or mpim read and history user scopes. Use server-owned owner and binding IDs. Each page resolves the current grant before acquiring its token.

listMessages(channelId, cursor) traverses history and thread replies one history or replies request per page, after checking the channel type and membership. Persist cursors verbatim and continue through empty pages until nextCursor is null. Message IDs are Slack's full timestamp strings within a channel. HTTP 429 raises SlackChatError with retryAfterSeconds when Slack supplies Retry-After. Pace requests per Slack workspace and method; a host fetch implementation can wait and retry the same request before returning. A completed snapshot reconciles edits and deletions visible to the grant. This adapter supplies history reads; it does not subscribe to Events API notifications.

## Failures and health

Every request has a deadline (`timeoutMs`, default 30 seconds) and never
follows redirects. A failure throws a `SlackChatError` with `code` (Slack's own, e.g. `invalid_auth`, or `timeout`, `unreachable`, `http_503`) and `status`: the HTTP status the code means (401 for a revoked or invalid token, 403 for a missing scope, 429 when rate limited, 0 when Slack couldn't be reached or didn't answer). Messages never
carry the token or a response body.

Health is recorded where the adapter is used: `@absolutejs/sync-pack-chat`
records every call as a `chat.provider.*` source in `@absolutejs/sync/health`,
and its classifier reads `status`, so a refused token reads as credentials, a
rate limit as busy and an outage as down instead of a bare error.

## Migrating linked accounts

Supply a trusted ScopedLinkedResolver from @absolutejs/linked-providers 0.1 for each tenant, owner, grant, binding, external account and purpose. Set exact scopes and a lease ceiling longer than the requested minimum validity. Recheck permissions on every lease. Stop old workers and adopt existing accounts offline through reviewLinkedAccount. Reauthorize any uncertain account. Pending rotations require reviewed recovery. Only offline test doubles may specify mode "synthetic".
