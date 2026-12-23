import type { ChatAdapter, ChatChange, ChatMessage } from "@absolutejs/chat";

interface RoomEvent {
  type: string;
  event_id: string;
  sender: string;
  origin_server_ts: number;
  redacts?: string;
  content: { body?: string; redacts?: string };
}
interface Timeline {
  limited?: boolean;
  events: RoomEvent[];
}
interface MatrixSync {
  next_batch: string;
  rooms?: {
    join?: Record<string, { timeline?: Timeline }>;
    leave?: Record<string, unknown>;
  };
}

export interface MatrixChatOptions {
  /** Trusted homeserver origin configured by the host for this access token. */
  homeserver: string;
  accessToken: string;
  connectionId: string;
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  /** Deadline for each request to the homeserver, in milliseconds. Default 30000. */
  timeoutMs?: number;
}

/** A homeserver request that failed. `status` is the HTTP status, or 0 when the
 *  homeserver couldn't be reached or didn't answer in time (see `cause`);
 *  `errcode` is Matrix's own code (`M_UNKNOWN_TOKEN`, `M_LIMIT_EXCEEDED`, …) when
 *  it sent one. Health classifiers read `status`. Never carries the token. */
export class MatrixChatError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errcode?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MatrixChatError";
  }
}

function project(room: string, event: RoomEvent): ChatChange | undefined {
  if (event.type === "m.room.redaction") {
    const id = event.content.redacts ?? event.redacts;
    if (id) return { kind: "delete", conversationId: room, messageId: id };
    return;
  }
  if (event.type !== "m.room.message" && event.type !== "m.room.encrypted")
    return;
  if (!event.event_id || !Number.isFinite(event.origin_server_ts))
    throw new Error("Invalid Matrix timeline event");
  const message: ChatMessage = {
    conversationId: room,
    id: event.event_id,
    sentAt: new Date(event.origin_server_ts),
    senderId: event.sender,
  };
  if (event.type === "m.room.message" && typeof event.content.body === "string")
    message.text = event.content.body;
  return { kind: "upsert", message };
}

export function createMatrixChatAdapter(
  options: MatrixChatOptions,
): ChatAdapter {
  const origin = new URL(options.homeserver);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    !options.accessToken ||
    !options.connectionId
  )
    throw new Error(
      "Expected a trusted HTTPS homeserver origin, access token and connection ID",
    );
  const timeoutMs = options.timeoutMs ?? 30000;
  async function get(path: string, params: URLSearchParams) {
    const url = new URL("/_matrix/client/v3/" + path, origin);
    url.search = params.toString();
    try {
      return await (options.fetch ?? fetch)(url, {
        headers: { Authorization: "Bearer " + options.accessToken },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new MatrixChatError(
        0,
        timedOut
          ? "Matrix request timed out"
          : "Matrix request failed (unreachable)",
        undefined,
        { cause: error },
      );
    }
  }
  async function json<T>(response: Response): Promise<T> {
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      const errcode =
        body instanceof Object && typeof Reflect.get(body, "errcode") === "string"
          ? String(Reflect.get(body, "errcode"))
          : undefined;
      throw new MatrixChatError(
        response.status,
        "Matrix request failed (HTTP " + response.status + ")",
        errcode,
      );
    }
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw new MatrixChatError(
        response.status,
        "Matrix request failed (invalid JSON)",
        undefined,
        { cause: error },
      );
    }
  }
  return {
    account: { provider: "matrix", connectionId: options.connectionId },
    async listConversations(cursor) {
      if (cursor !== null)
        throw new Error("Matrix joined rooms is a single page");
      const { joined_rooms } = await json<{ joined_rooms: string[] }>(
        await get("joined_rooms", new URLSearchParams()),
      );
      return { items: joined_rooms.map((id) => ({ id })), nextCursor: null };
    },
    async listMessages(room, cursor) {
      if (!room.startsWith("!")) throw new Error("Expected a Matrix room ID");
      const params = new URLSearchParams({ dir: "b", limit: "100" });
      if (cursor !== null) params.set("from", cursor);
      const { chunk, end } = await json<{ chunk: RoomEvent[]; end?: string }>(
        await get("rooms/" + encodeURIComponent(room) + "/messages", params),
      );
      if (end !== undefined && end === cursor)
        throw new Error("Matrix history token did not advance");
      return {
        items: chunk.flatMap((event) => {
          const change = project(room, event);
          return change?.kind === "upsert" ? [change.message] : [];
        }),
        nextCursor: end ?? null,
      };
    },
    async readChanges(checkpoint) {
      const params = new URLSearchParams({ timeout: "0" });
      if (checkpoint !== null) params.set("since", checkpoint);
      const response = await get("sync", params);
      if (
        response.status === 400 &&
        checkpoint !== null &&
        (
          await response
            .clone()
            .json()
            .catch(() => null)
        )?.errcode === "M_UNKNOWN_POS"
      )
        return { kind: "expired" };
      const sync = await json<MatrixSync>(response);
      if (!sync.next_batch)
        throw new Error("Matrix sync response missing next_batch");
      if (Object.keys(sync.rooms?.leave ?? {}).length)
        return { kind: "expired" };
      const changes: ChatChange[] = [];
      for (const [room, { timeline }] of Object.entries(
        sync.rooms?.join ?? {},
      )) {
        if (checkpoint !== null && timeline?.limited)
          return { kind: "expired" };
        for (const event of timeline?.events ?? []) {
          const change = project(room, event);
          if (change) changes.push(change);
        }
      }
      return { kind: "page", changes, nextCheckpoint: sync.next_batch };
    },
  };
}
