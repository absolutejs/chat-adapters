# AbsoluteJS Chat adapters

Each workspace implements the account-scoped conversation and message interfaces in @absolutejs/chat. The [Matrix adapter](./matrix) reads joined rooms, paginated history and incremental room timelines using the official Matrix client-server API.

The [Slack adapter](./slack) reads channel and thread history using the existing Citra slackuser grant and Auth linked-provider resolver.
