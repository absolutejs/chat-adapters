import { requireScopedResolver } from "@absolutejs/linked-providers";
import type { ChatAdapter, ChatMessage } from "@absolutejs/chat";
import type { LinkedProviderCredentialResolver } from "@absolutejs/linked-providers";

const scopes = {
  public_channel: "channels",
  private_channel: "groups",
  im: "im",
  mpim: "mpim",
} as const;
export type SlackConversationType = keyof typeof scopes;
export interface SlackChatOptions {
  ownerRef: string;
  bindingId: string;
  resolver: LinkedProviderCredentialResolver;
  conversationTypes?: readonly SlackConversationType[];
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  /** Deadline for each Slack API request, in milliseconds. Default 30000. */
  timeoutMs?: number;
}

/* Slack answers most failures with HTTP 200 and `ok: false`; these give such
 * an error the HTTP status it means, so a health classifier reads a revoked
 * token as credentials and a missing scope as permission. */
const CODE_STATUS: Readonly<Record<string, number>> = {
  account_inactive: 401,
  invalid_auth: 401,
  missing_slackuser_grant: 401,
  not_authed: 401,
  token_expired: 401,
  token_revoked: 401,
  missing_scope: 403,
  not_allowed_token_type: 403,
  ratelimited: 429,
  invalid_response: 502,
};

export class SlackChatError extends Error {
  /** The HTTP status the failure means (see CODE_STATUS), or 0 when Slack
   *  couldn't be reached or didn't answer in time. */
  readonly status: number | undefined;
  constructor(
    readonly code: string,
    readonly retryAfterSeconds?: number,
    options?: ErrorOptions,
  ) {
    super("Slack: " + code, options);
    this.name = "SlackChatError";
    const http = /^http_(\d{3})$/.exec(code);
    this.status =
      code === "timeout" || code === "unreachable"
        ? 0
        : http
          ? Number(http[1])
          : CODE_STATUS[code];
  }
}

type SlackRecord = {
  ts: string;
  user?: string;
  bot_id?: string;
  text?: string;
  type: string;
  reply_count?: number;
  thread_ts?: string;
};
type SlackPage = {
  channel?: {
    id: string;
    is_im?: boolean;
    is_mpim?: boolean;
    is_private?: boolean;
    is_member?: boolean;
  };
  channels?: { id: string; name?: string }[];
  messages?: SlackRecord[];
  ok: boolean;
  error?: string;
  has_more?: boolean;
  response_metadata?: { next_cursor?: string };
};
type HistoryCursor = {
  channel: string;
  history: string | null;
  threads: string[];
  replies: string | null;
};

function decodeCursor(channel: string, raw: string): HistoryCursor {
  const v = JSON.parse(raw);
  const nullable = (x: unknown) => x === null || typeof x === "string";
  if (
    !v ||
    v.channel !== channel ||
    !nullable(v.history) ||
    !nullable(v.replies) ||
    !Array.isArray(v.threads) ||
    !v.threads.every(
      (x: unknown) => typeof x === "string" && /^\d+\.\d+$/.test(x),
    ) ||
    (!v.threads.length && !v.history)
  )
    throw new Error("Invalid Slack history cursor");
  return v;
}
function next(page: SlackPage) {
  const cursor = page.response_metadata?.next_cursor || null;
  if (page.has_more && !cursor)
    throw new Error("Slack returned incomplete history without a continuation");
  return cursor;
}
function normalize(channel: string, record: SlackRecord): ChatMessage {
  if (!/^\d+\.\d+$/.test(record.ts))
    throw new Error("Invalid Slack message timestamp");
  return {
    id: record.ts,
    conversationId: channel,
    sentAt: new Date(Math.floor(Number(record.ts) * 1000)),
    senderId: record.user ?? record.bot_id,
    text: record.text,
  };
}
export function createSlackChatAdapter(options: SlackChatOptions): ChatAdapter {
  const types = [
    ...new Set(options.conversationTypes ?? ["public_channel" as const]),
  ];
  if (
    !options.ownerRef ||
    !options.bindingId ||
    !types.length ||
    types.some((t) => !Object.hasOwn(scopes, t))
  )
    throw new Error(
      "Expected an owner, Slack binding and valid conversation types",
    );
  const requiredScopes = types.flatMap((t) => [
    scopes[t] + ":read",
    scopes[t] + ":history",
  ]);
  async function request(method: string, params: URLSearchParams) {
    requireScopedResolver(options.resolver);
    const grant = await options.resolver.resolveCredential({
      ownerRef: options.ownerRef,
      bindingId: options.bindingId,
      connectorProvider: "slackuser",
      purpose: "background_sync",
      requiredScopes,
    });
    if (
      !grant ||
      grant.bindingId !== options.bindingId ||
      grant.ownerRef !== options.ownerRef ||
      grant.connectorProvider !== "slackuser"
    )
      throw new SlackChatError("missing_slackuser_grant");
    const lease = await options.resolver.getAccessToken(grant, {
      requiredScopes,
      minValidityMs: 60000,
    });
    const url = new URL("https://slack.com/api/" + method);
    if (method !== "conversations.info")
      params.set("limit", method === "users.conversations" ? "200" : "15");
    url.search = params.toString();
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, {
        headers: { Authorization: "Bearer " + lease.accessToken },
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? 30000),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new SlackChatError(
        timedOut ? "timeout" : "unreachable",
        undefined,
        {
          cause: error,
        },
      );
    }
    if (response.status === 429) {
      const wait = response.headers.get("retry-after");
      throw new SlackChatError(
        "ratelimited",
        wait && /^\d+$/.test(wait) ? Number(wait) : undefined,
      );
    }
    if (!response.ok) throw new SlackChatError("http_" + response.status);
    let body: SlackPage;
    try {
      body = await response.json();
    } catch (error) {
      throw new SlackChatError("invalid_response", undefined, { cause: error });
    }
    if (body.ok !== true)
      throw new SlackChatError(body.error ?? "invalid_response");
    return body;
  }
  async function joinedPublicChannel(channel: string) {
    const seen = new Set<string>();
    const params = new URLSearchParams({ types: "public_channel" });
    for (;;) {
      const page = await request("users.conversations", params);
      if (!Array.isArray(page.channels))
        throw new Error("Slack conversation list missing");
      if (page.channels.some((c) => c.id === channel)) return true;
      const cursor = next(page);
      if (!cursor) return false;
      if (seen.has(cursor))
        throw new Error("Slack conversation cursor failed to advance");
      seen.add(cursor);
      params.set("cursor", cursor);
    }
  }
  return {
    account: { provider: "slack", connectionId: options.bindingId },
    async listConversations(cursor) {
      const params = new URLSearchParams({ types: types.join(",") });
      if (cursor) params.set("cursor", cursor);
      const page = await request("users.conversations", params);
      if (!Array.isArray(page.channels))
        throw new Error("Slack conversation list missing");
      return {
        items: page.channels.map((c) => ({ id: c.id, title: c.name })),
        nextCursor: next(page),
      };
    },
    async listMessages(channel, cursor) {
      const info = (
        await request("conversations.info", new URLSearchParams({ channel }))
      ).channel;
      if (!info || info.id !== channel)
        throw new SlackChatError("invalid_channel");
      const type = info.is_im
        ? "im"
        : info.is_mpim
          ? "mpim"
          : info.is_private
            ? "private_channel"
            : "public_channel";
      if (
        !types.includes(type) ||
        (type === "public_channel" &&
          !(info.is_member ?? (await joinedPublicChannel(channel))))
      )
        throw new SlackChatError("channel_outside_selection");
      const state: HistoryCursor =
        cursor === null
          ? { channel, history: null, threads: [], replies: null }
          : decodeCursor(channel, cursor);
      const thread = state.threads[0];
      const params = new URLSearchParams({ channel });
      const token = thread ? state.replies : state.history;
      if (token) params.set("cursor", token);
      if (thread) params.set("ts", thread);
      const page = await request(
        thread ? "conversations.replies" : "conversations.history",
        params,
      );
      if (!Array.isArray(page.messages))
        throw new Error("Slack message list missing");
      const continuation = next(page);
      if (continuation && continuation === token)
        throw new Error("Slack history cursor failed to advance");
      const messages = page.messages.filter((m) => m.type === "message");
      if (thread) {
        state.replies = continuation;
        if (!continuation) state.threads.shift();
      } else {
        state.history = continuation;
        state.threads = messages
          .filter(
            (m) =>
              (m.reply_count ?? 0) > 0 &&
              (!m.thread_ts || m.thread_ts === m.ts),
          )
          .map((m) => m.ts);
      }
      return {
        items: messages
          .filter((m) =>
            thread ? m.ts !== thread : !m.thread_ts || m.thread_ts === m.ts,
          )
          .map((m) => normalize(channel, m)),
        nextCursor:
          state.threads.length || state.history ? JSON.stringify(state) : null,
      };
    },
  };
}
