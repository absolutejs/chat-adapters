# @absolutejs/chat-slack

Use an Auth linked-provider resolver bound to Citra's slackuser grant. Citra's slack provider handles Sign in with Slack. Slack requires a separate authorization for workspace data.

```ts
const chat = createSlackChatAdapter({ resolver, ownerRef, bindingId });
const channels = await chat.listConversations(null);
```

By default the adapter requests channels:read and channels:history and lists public channels the user has joined. Set conversationTypes to explicitly include private_channel, im or mpim after granting the corresponding groups, im or mpim read and history user scopes. Use server-owned owner and binding IDs. Each page resolves the current grant before acquiring its token.

listMessages(channelId, cursor) traverses history and thread replies one history or replies request per page, after checking the channel type and membership. Persist cursors verbatim and continue through empty pages until nextCursor is null. Message IDs are Slack's full timestamp strings within a channel. HTTP 429 raises SlackChatError with retryAfterSeconds when Slack supplies Retry-After. Pace requests per Slack workspace and method; a host fetch implementation can wait and retry the same request before returning. A completed snapshot reconciles edits and deletions visible to the grant. This adapter supplies history reads; it does not subscribe to Events API notifications.
