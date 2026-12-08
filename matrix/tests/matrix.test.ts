import { expect, test } from "bun:test";
import { createMatrixChatAdapter } from "../src";
const message = {
  type: "m.room.message",
  origin_server_ts: 1000,
  sender: "@me:example.org",
  event_id: "$id",
  content: { body: "hello" },
};
function adapter(body: unknown, urls: URL[] = []) {
  return createMatrixChatAdapter({
    homeserver: "https://matrix.example.org",
    accessToken: "test",
    connectionId: "conn",
    fetch: async (url, init) => {
      expect(init.redirect).toBe("error");
      urls.push(url);
      return Response.json(body);
    },
  });
}
test("lists rooms and paginates backwards using opaque room tokens", async () => {
  expect(
    (await adapter({ joined_rooms: ["!r:x"] }).listConversations(null)).items,
  ).toEqual([{ id: "!r:x" }]);
  const urls: URL[] = [];
  const page = await adapter(
    { chunk: [message], end: "older" },
    urls,
  ).listMessages("!r:x", "next&x");
  expect(urls[0]!.searchParams.get("from")).toBe("next&x");
  expect(page.items[0]?.text).toBe("hello");
  expect(page.nextCursor).toBe("older");
});
test("returns remote deletes and requires recovery after timeline gaps", async () => {
  const sync = (limited: boolean) =>
    adapter({
      next_batch: "t2",
      rooms: {
        join: {
          "!r:x": {
            timeline: {
              limited,
              events: [
                message,
                { type: "m.room.redaction", content: { redacts: "$id" } },
              ],
            },
          },
        },
      },
    });
  const delta = await sync(false).readChanges!("t1");
  expect(delta.kind === "page" && delta.changes.map((c) => c.kind)).toEqual([
    "upsert",
    "delete",
  ]);
  expect(await sync(true).readChanges!("t1")).toEqual({ kind: "expired" });
});
