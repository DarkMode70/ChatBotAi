/* =========================================================
   MUSEUM 2046 — api.js
   Talks to the museum server (mcp-server/) when there is one:
   the same database as the AI assistants (MCP).
   Without a server, every function says "not available" and
   the pages keep their offline behaviour.
   ========================================================= */

const MuseumApi = (function () {
  const setting = typeof window.MUSEUM_API_URL === "string" ? window.MUSEUM_API_URL.trim() : "";
  /* "." means: the server that sent this page */
  const base = setting === "." ? "" : setting.replace(/\/+$/, "");
  const enabled = setting !== "";
  let health = null;

  /* What the server says about itself ({ ok, chat, ... }), or null without a server */
  function getHealth() {
    if (!enabled) return Promise.resolve(null);
    if (!health) {
      health = fetch(base + "/api/sante", { headers: { Accept: "application/json" }, cache: "no-store" })
        .then(function (response) { return response.ok ? response.json() : null; })
        .catch(function () { return null; });
    }
    return health;
  }

  function isAvailable() {
    return getHealth().then(function (data) { return Boolean(data && data.ok); });
  }

  /* Returns { status, data }; status 0 = the server could not be reached */
  function request(path, options) {
    return fetch(base + path, Object.assign({ headers: { Accept: "application/json" }, cache: "no-store" }, options))
      .then(function (response) {
        return response.json()
          .catch(function () { return {}; })
          .then(function (data) { return { status: response.status, data: data }; });
      })
      .catch(function () { return { status: 0, data: {} }; });
  }

  function post(path, body) {
    return request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body)
    });
  }

  return {
    getHealth: getHealth,
    isAvailable: isAvailable,
    /* The website's AI guide (see mcp-server/src/chat.ts) */
    chat: function (messages) { return post("/api/chat", { messages: messages }); },
    confirmIdea: function (args, code) { return post("/api/chat/confirmer", { arguments: args, code: code }); },
    getIdeas: function () { return request("/api/idees?limite=24"); },
    sendIdea: function (idea) { return post("/api/idees", idea); },
    getLeaderboard: function () { return request("/api/pingu/classement?limite=5"); },
    sendScore: function (pseudo, score) { return post("/api/pingu/scores", { pseudo: pseudo, score: score }); }
  };
})();
