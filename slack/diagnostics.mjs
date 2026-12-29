// Inspect literals only. Never resolve a grant, send a request or display a cursor.
const targets = [
  {
    name: "createSlackChatAdapter",
    from: "@absolutejs/chat-slack",
    methods: ["listMessages", "listConversations", "readChanges"],
  },
];
const types = ["public_channel", "private_channel", "im", "mpim"];
const text = (v) => typeof v === "string" && v.trim().length > 0;
function inspectChatSlack(r, { absent, unknown }) {
  const { call, get, errors, pending, warnings, prod } = r;
  const check = (v, label, valid) => {
    if (v === unknown) pending.add(label);
    else if (!valid(v)) errors.add("Check " + label);
  };
  if (call.method === "readChanges") {
    errors.add(
      "Slack supplies history pages only. Use listMessages instead of readChanges",
    );
    return;
  }
  if (call.method === "listConversations") {
    check(
      call.argumentLiteral(0),
      "conversation cursor (start with null)",
      (v) => v === null || text(v),
    );
    return;
  }
  if (call.method === "listMessages") {
    const id = call.argumentLiteral(0),
      cursor = call.argumentLiteral(1);
    check(id, "conversation ID", text);
    if (cursor === null) return;
    if (cursor === unknown) {
      pending.add("history cursor");
      return;
    }
    try {
      if (!text(cursor)) throw Error();
      const c = JSON.parse(cursor);
      const nullable = (x) => x === null || typeof x === "string";
      if (
        !text(c?.channel) ||
        (text(id) && id !== c.channel) ||
        !nullable(c.history) ||
        !nullable(c.replies) ||
        !Array.isArray(c.threads) ||
        !c.threads.every(
          (t) => typeof t === "string" && /^\d+\.\d+$/.test(t),
        ) ||
        (!c.threads.length && !c.history)
      )
        throw Error();
    } catch {
      errors.add(
        "Start with null or reuse the unchanged history cursor for this conversation",
      );
    }
    return;
  }
  r.text("ownerRef");
  r.text("bindingId");
  r.callback("fetch", true);
  r.limit("timeoutMs");
  if (r.structured("timeoutMs"))
    errors.add("Set timeoutMs to a positive integer");
  if (r.object("resolver")) {
    r.callback("resolver.resolveCredential");
    r.callback("resolver.getAccessToken");
    const mode = get("resolver.mode");
    check(
      mode,
      "resolver.mode",
      (v) => v === "durable" || (!prod && v === "synthetic"),
    );
    if (mode === "durable" && r.object("resolver.scope")) {
      r.text("resolver.scope.tenant");
      for (const k of ["bindingId", "ownerRef"]) {
        const scoped = get("resolver.scope." + k);
        if (scoped !== absent && text(get(k)))
          check(scoped, "resolver.scope." + k, (v) => v === get(k));
      }
      for (const [key, expected] of [
        ["connectorProvider", "slackuser"],
        ["purpose", "background_sync"],
      ]) {
        const value = get("resolver.scope." + key);
        if (value !== absent)
          check(
            value,
            "resolver.scope." + key + " (use " + expected + ")",
            (v) => v === expected,
          );
      }
    }
  }
  if (get("conversationTypes") === absent) return;
  const list = call.members("conversationTypes", "list");
  if (!list) {
    if (
      get("conversationTypes") === unknown &&
      !r.structured("conversationTypes")
    )
      pending.add("conversationTypes");
    else errors.add("Supply conversationTypes as an array");
    return;
  }
  if (!list.length) errors.add("Choose at least one Slack conversation type");
  const seen = new Set();
  for (const item of list) {
    const value = item.literal("$self");
    check(value, "conversationTypes", (v) => types.includes(v));
    if (types.includes(value)) {
      if (seen.has(value)) warnings.add("Remove duplicate conversationTypes");
      seen.add(value);
    }
  }
  if (prod && [...seen].some((t) => t !== "public_channel"))
    warnings.add(
      "Verify private conversation access and the matching read and history user scopes",
    );
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "chat-slack diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectChatSlack);
  },
};
