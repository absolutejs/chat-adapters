import { expect, test } from "bun:test";
import { createSlackChatAdapter } from "../src";
const grant = {
  bindingId: "b",
  grantId: "g",
  ownerRef: "owner",
  connectorProvider: "slackuser",
  authProviderKey: "slackuser",
  providerFamily: "slack",
  externalAccountId: "U1",
  externalAccountType: "user",
  scopes: ["channels:read", "channels:history"],
} as const;
function make(
  replies: Record<string, unknown>[],
  info: Record<string, unknown> = { id: "C", is_member: true },
) {
  const urls: URL[] = [];
  const chat = createSlackChatAdapter({
    ownerRef: "owner",
    bindingId: "b",
    resolver: {
      resolveCredential: (input) => {
        expect(input).toMatchObject({
          ownerRef: "owner",
          bindingId: "b",
          connectorProvider: "slackuser",
          requiredScopes: ["channels:read", "channels:history"],
        });
        return { ...grant, scopes: [...grant.scopes] };
      },
      mode: "synthetic" as const,
      getAccessToken: () => ({
        accessToken: "test",
        grantedScopes: [...grant.scopes],
      }),
    },
    fetch: async (url, init) => {
      expect(init.headers).toEqual({ Authorization: "Bearer test" });
      expect(init.redirect).toBe("error");
      urls.push(url);
      if (url.pathname.endsWith("/conversations.info"))
        return Response.json({ ok: true, channel: info });
      const item = replies.shift();
      return item instanceof Response ? item : Response.json(item);
    },
  });
  return { chat, urls };
}
test("joins history pages and threaded replies without repeating the parent", async () => {
  const parent = {
    type: "message",
    ts: "10.000001",
    text: "parent",
    reply_count: 1,
  };
  const reply = {
    type: "message",
    thread_ts: parent.ts,
    ts: "10.000002",
    text: "reply",
  };
  const { chat, urls } = make([
    { ok: true, channels: [{ id: "C", name: "work" }] },
    {
      ok: true,
      messages: [parent],
      response_metadata: { next_cursor: "older" },
    },
    { ok: true, messages: [parent, reply] },
    { ok: true, messages: [] },
  ]);
  expect((await chat.listConversations(null)).items).toEqual([
    { id: "C", title: "work" },
  ]);
  const first = await chat.listMessages("C", null);
  const second = await chat.listMessages("C", first.nextCursor);
  const last = await chat.listMessages("C", second.nextCursor);
  expect([first.items[0]!.id, second.items[0]!.id]).toEqual([
    parent.ts,
    reply.ts,
  ]);
  expect(last.nextCursor).toBeNull();
  expect(urls.at(-1)?.searchParams.get("cursor")).toBe("older");
});
test("public selection rejects private channels and nonmembership", async () => {
  for (const info of [
    { id: "C", is_private: true },
    { id: "C", is_member: false },
  ]) {
    const { chat, urls } = make([], info);
    await expect(chat.listMessages("C", null)).rejects.toThrow(
      "channel_outside_selection",
    );
    expect(urls.length).toBe(1);
  }
});
test("surfaces rate limiting and Slack's API-level errors", async () => {
  const { chat } = make([
    new Response(null, { status: 429, headers: { "retry-after": "60" } }),
    { ok: false, error: "missing_scope" },
  ]);
  await expect(chat.listConversations(null)).rejects.toMatchObject({
    code: "ratelimited",
    retryAfterSeconds: 60,
  });
  await expect(chat.listConversations(null)).rejects.toThrow("missing_scope");
});
test("checks joined channels when channel info omits membership", async () => {
  const { chat } = make(
    [
      { ok: true, channels: [{ id: "C" }] },
      { ok: true, messages: [] },
    ],
    { id: "C" },
  );
  expect(await chat.listMessages("C", null)).toEqual({
    items: [],
    nextCursor: null,
  });
});
