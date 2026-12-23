import { expect, test } from "bun:test";
import { createSlackChatAdapter, SlackChatError } from "../src";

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
const adapter = (
  answer: (init: RequestInit) => Promise<Response>,
  timeoutMs?: number,
) =>
  createSlackChatAdapter({
    ownerRef: "owner",
    bindingId: "b",
    timeoutMs,
    resolver: {
      resolveCredential: () => ({ ...grant, scopes: [...grant.scopes] }),
      mode: "synthetic" as const,
      getAccessToken: () => ({
        accessToken: "PRIVATE-token",
        grantedScopes: [...grant.scopes],
      }),
    },
    fetch: async (_url, init) => answer(init),
  });

test("Slack's ok:false codes carry the HTTP status they mean", async () => {
  const cases: [string, number | undefined][] = [
    ["invalid_auth", 401],
    ["token_revoked", 401],
    ["missing_scope", 403],
    ["channel_not_found", undefined],
  ];
  for (const [code, status] of cases) {
    const error = await adapter(async () =>
      Response.json({ ok: false, error: code }),
    )
      .listConversations(null)
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(SlackChatError);
    expect(error).toMatchObject({ name: "SlackChatError", code, status });
  }
  await expect(
    adapter(async () => new Response("", { status: 503 })).listConversations(
      null,
    ),
  ).rejects.toMatchObject({
    code: "http_503",
    status: 503,
  });
  await expect(
    adapter(
      async () =>
        new Response("", { status: 429, headers: { "retry-after": "7" } }),
    ).listConversations(null),
  ).rejects.toMatchObject({
    code: "ratelimited",
    status: 429,
    retryAfterSeconds: 7,
  });
});

test("timeouts, unreachable Slack and non-JSON answers are SlackChatErrors", async () => {
  const hang = (init: RequestInit) =>
    new Promise<Response>((_, reject) =>
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
    );
  await expect(adapter(hang, 5).listConversations(null)).rejects.toMatchObject({
    code: "timeout",
    status: 0,
  });
  await expect(
    adapter(async () => {
      throw new TypeError("fetch failed");
    }).listConversations(null),
  ).rejects.toMatchObject({ code: "unreachable", status: 0 });
  const error = await adapter(async () => new Response("<html>PRIVATE</html>"))
    .listConversations(null)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  expect(error).toMatchObject({ code: "invalid_response", status: 502 });
  expect(String(error)).not.toContain("PRIVATE");
});
