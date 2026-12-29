// Package-owned offline checks. Only static call metadata is inspected.
const targets = [
  { from: "@absolutejs/chat-matrix", name: "createMatrixChatAdapter" },
];
function inspect(input, { absent, unknown }) {
  function matrix(r) {
    const token = r.get("accessToken");
    if (typeof token === "string" && /[\r\n]/.test(token))
      r.errors.add("Remove line breaks from the Matrix token");
  }
  matrix(input);
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "chat-matrix diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspect);
  },
};
