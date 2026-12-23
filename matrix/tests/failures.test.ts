import { expect, test } from "bun:test";
import { createMatrixChatAdapter, MatrixChatError } from "../src";

const adapter = (answer: (init: RequestInit) => Promise<Response>, timeoutMs?: number) =>
  createMatrixChatAdapter({
    homeserver: "https://matrix.example.org",
    accessToken: "PRIVATE-token",
    connectionId: "conn",
    timeoutMs,
    fetch: async (_url, init) => answer(init),
  });

test("a refusal carries its status and Matrix errcode, never the token", async () => {
  const error = await adapter(async () =>
    Response.json({ errcode: "M_UNKNOWN_TOKEN", error: "PRIVATE detail" }, { status: 401 }),
  )
    .listConversations(null)
    .then(() => undefined, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(MatrixChatError);
  expect(error).toMatchObject({ status: 401, errcode: "M_UNKNOWN_TOKEN", message: "Matrix request failed (HTTP 401)" });
  expect(String(error)).not.toContain("PRIVATE");
});

test("a stalled homeserver times out; an unreachable one says so", async () => {
  const hang = (init: RequestInit) =>
    new Promise<Response>((_, reject) =>
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
    );
  await expect(adapter(hang, 5).readChanges!(null)).rejects.toMatchObject({
    status: 0,
    message: "Matrix request timed out",
  });
  await expect(
    adapter(async () => {
      throw new TypeError("fetch failed");
    }).listConversations(null),
  ).rejects.toMatchObject({ status: 0, message: "Matrix request failed (unreachable)" });
  await expect(adapter(async () => new Response("<html>")).listConversations(null)).rejects.toMatchObject({
    message: "Matrix request failed (invalid JSON)",
  });
});

test("an expired sync position is still reported as expired", async () => {
  const delta = await adapter(async () => Response.json({ errcode: "M_UNKNOWN_POS" }, { status: 400 })).readChanges!("s1");
  expect(delta).toEqual({ kind: "expired" });
});
