/* =========================================================
   LE CHATBOT DU MUSÉE (version autonome) — tests
   The real standalone server, the real MCP tools and the real
   museum content (../museum-2046/data), with a fake Gemini that
   answers in Gemini's real format (it asks for a museum tool,
   like the real model does). A real AI service cannot be called
   from the tests: it needs the key and the internet.
   ========================================================= */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findMuseumDir, loadChatbotConfig, loadKeys, startServer, startupFailure, type RunningChatbot } from "../src/serveur.js";
import { MuseumStore } from "../src/store.js";

const CHATBOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MUSEUM_DIR = path.join(CHATBOT_DIR, "..", "museum-2046");
const GOOD_KEY = "AQ.cle-du-faux-gemini";
const tempDir = mkdtempSync(path.join(tmpdir(), "chatbot-test-"));
const dbPath = path.join(tempDir, "musee.db");

const IDEA = {
  titre: "Le minibus solaire",
  salle: "transport",
  annee: 2038,
  probleme: "Les villages loin des villes n’ont presque pas de transports en commun.",
  auteur: "Lina"
};

/* ---------- The fake Gemini ---------- */
const calls: { path: string; key: string; body: any }[] = [];
let gemini: Server;
let geminiUrl = "";

function fakeGemini(body: any): unknown {
  const contents = body.contents as { role: string; parts: any[] }[];
  const last = contents[contents.length - 1]!;
  const question = [...contents].reverse().find((content) => content.role === "user" && content.parts[0]?.text)?.parts[0].text ?? "";
  const say = (text: string) => ({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }] });
  const tool = (name: string, args: unknown) => ({ candidates: [{ content: { role: "model", parts: [{ functionCall: { id: `fc-${calls.length}`, name, args }, thoughtSignature: "sig" }] } }] });

  const result = last.parts[0]?.functionResponse;
  if (result) {
    const text = JSON.stringify(result.response);
    if (text.includes("Aperçu prêt")) return say("Voici l’aperçu de votre idée. Cliquez sur « Confirmer l’envoi » si tout est juste.");
    const link = /https?:\/\/[^"\\\s)]+room\.html\?id=[a-z-]+/.exec(text)?.[0] ?? "";
    return say(`Le musée a plusieurs salles, par exemple [la salle Technologie](${link}).`);
  }
  if (/salles/i.test(question)) return tool("lister_salles", {});
  if (/idée/i.test(question)) return tool("proposer_idee", IDEA);
  return say("Bonjour ! Je suis le guide du MUSEUM 2046.");
}

let running: RunningChatbot;
let visitor = 1;

before(async () => {
  gemini = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.headers["x-goog-api-key"] !== GOOD_KEY) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }));
        return;
      }
      if (req.method === "GET") {
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      const body = JSON.parse(raw);
      calls.push({ path: String(req.url), key: String(req.headers["x-goog-api-key"]), body });
      res.end(JSON.stringify(fakeGemini(body)));
    });
  });
  await new Promise<void>((resolve) => gemini.listen(0, "127.0.0.1", resolve));
  const address = gemini.address();
  geminiUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1beta`;
  running = await startServer(
    loadChatbotConfig({ PORT: "0", LLM_PROVIDER: "gemini", LLM_API_URL: geminiUrl, LLM_API_KEY: GOOD_KEY, LLM_MODEL: "gemini-test", LLM_FALLBACK_MODEL: "aucun", LLM_TIMEOUT: "5", MUSEUM_DB: dbPath, MUSEUM_URL: "https://musee.example", TRUST_PROXY: "1" })
  );
});

after(async () => {
  await running.close();
  gemini.closeAllConnections();
  await new Promise<void>((resolve) => gemini.close(() => resolve()));
});

async function post(pathname: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${running.url}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.2.0.${visitor++}`, ...headers },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}
const ask = (question: string, headers: Record<string, string> = {}) => post("/api/chat", { messages: [{ role: "user", content: question }] }, headers);

/* A raw request, so that the path is sent exactly as written */
function rawGet(pathname: string, host?: string): Promise<number> {
  const url = new URL(running.url);
  return new Promise((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, path: pathname, method: "GET", headers: host ? { Host: host } : {} }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("Le chatbot autonome : le serveur et la page", () => {
  test("le serveur annonce que le guide est activé", async () => {
    const health = await (await fetch(`${running.url}/api/sante`)).json();
    assert.deepEqual(health, { ok: true, nom: "chatbot-ai", chat: true });
  });

  test("la page est servie, avec la politique de sécurité du contenu", async () => {
    const response = await fetch(`${running.url}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    const html = await response.text();
    assert.match(html, /data-guide-inline/);
    assert.match(html, /js\/guide\.js/);
  });

  test("api-config.js : la page parle à ce serveur, les liens mènent au musée", async () => {
    const script = await (await fetch(`${running.url}/js/api-config.js`)).text();
    assert.match(script, /window\.MUSEUM_API_URL = "\.";/);
    assert.match(script, /window\.GUIDE_MUSEUM_URL = "https:\/\/musee\.example";/);
    assert.doesNotMatch(script, /AQ\./, "la clé n’est jamais envoyée à la page");
  });

  test("le code, les tests, le .env et le musée voisin ne sont jamais servis", async () => {
    for (const refused of ["/src/serveur.ts", "/package.json", "/.env", "/dist/src/serveur.js", "/test/chatbot.test.ts", "/css/..%2fpackage.json", "/../museum-2046/data/rooms.js", "/site/index.html", "/data/rooms.js"]) {
      assert.equal(await rawGet(refused), 404, refused);
    }
  });

  test("une autre adresse que celle du serveur est refusée (421)", async () => {
    assert.equal(await rawGet("/", "pirate.example"), 421);
  });
});

describe("Le chatbot autonome : le guide IA", () => {
  test("Gemini utilise un outil MCP du musée, avec la même clé, et la réponse arrive", async () => {
    const before = calls.length;
    const result = await ask("Quelles salles visiter ?");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.outils.map((tool: { nom: string }) => tool.nom), ["lister_salles"]);
    assert.match(result.body.reponse, /salle Technologie/);
    const mine = calls.slice(before);
    assert.equal(mine[0]!.path, "/v1beta/models/gemini-test:generateContent");
    assert.ok(mine.every((call) => call.key === GOOD_KEY), "la clé part dans l’en-tête, à chaque appel");
    assert.equal(mine[0]!.body.tools[0].functionDeclarations.length, 9, "les 9 outils visiteurs du musée");
  });

  test("les outils lisent le contenu du musée voisin, et leurs liens mènent au musée (MUSEUM_URL)", () => {
    const toolTurn = calls.find((call) => call.body.contents.at(-1)?.parts[0]?.functionResponse?.name === "lister_salles")!;
    const result = JSON.stringify(toolTurn.body.contents.at(-1).parts[0].functionResponse.response);
    assert.ok(running.context.museum.roomIds().includes("technologie"));
    assert.match(result, /https:\/\/musee\.example\/room\.html\?id=technologie/);
    assert.doesNotMatch(result, /localhost:3200/);
  });

  test("une idée : aperçu d’abord, puis « Confirmer l’envoi » l’enregistre dans la base du musée", async () => {
    const preview = await ask("J’ai une idée de minibus solaire");
    assert.equal(preview.status, 200);
    assert.equal(preview.body.action?.type, "proposer_idee");
    const store = new MuseumStore(dbPath);
    try {
      assert.equal(store.listIdeas("en_attente", 50).length, 0, "rien n’est enregistré avant le clic");
      const confirmed = await post("/api/chat/confirmer", { arguments: preview.body.action.arguments, code: preview.body.action.code });
      assert.equal(confirmed.status, 201);
      const pending = store.listIdeas("en_attente", 50);
      assert.equal(pending.length, 1);
      assert.equal(pending[0]!.titre, IDEA.titre);
    } finally {
      store.close();
    }
  });

  test("une demande venue d’un autre site est refusée (403)", async () => {
    const result = await ask("Bonjour", { Origin: "https://pirate.example" });
    assert.equal(result.status, 403);
  });

  test("messages invalides refusés (400)", async () => {
    assert.equal((await post("/api/chat", { messages: [] })).status, 400);
    assert.equal((await post("/api/chat", { messages: [{ role: "assistant", content: "Bonjour" }] })).status, 400);
    assert.equal((await post("/api/chat", { messages: [{ role: "user", content: "x".repeat(1001) }] })).status, 400);
  });

  test("limite de débit : 20 questions par visiteur toutes les 10 minutes", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await ask("Bonjour", { "X-Forwarded-For": "10.9.9.9" })).status);
    assert.deepEqual(statuses.slice(-2), [200, 429]);
  });

  test("sans clé : la page marche, le guide se dit désactivé (503)", async () => {
    const offline = await startServer(loadChatbotConfig({ PORT: "0", MUSEUM_DB: path.join(tempDir, "sans-cle.db") }));
    try {
      assert.equal((await fetch(`${offline.url}/`)).status, 200);
      assert.equal((await (await fetch(`${offline.url}/api/sante`)).json()).chat, false);
      const response = await fetch(`${offline.url}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "Bonjour" }] }) });
      assert.equal(response.status, 503);
    } finally {
      await offline.close();
    }
  });

  test("sans le contenu du musée : refus de démarrer, avec une explication", async () => {
    await assert.rejects(startServer(loadChatbotConfig({ PORT: "0", MUSEUM_SITE_DIR: tempDir, MUSEUM_DB: path.join(tempDir, "vide.db") })), /contenu du musée est introuvable/);
  });

  test("port déjà utilisé : erreur claire, pas de plantage", async () => {
    const port = Number(new URL(running.url).port);
    await assert.rejects(startServer(loadChatbotConfig({ PORT: String(port), MUSEUM_DB: path.join(tempDir, "port.db") })), (error: Error & { code?: string }) => error.code === "EADDRINUSE");
    assert.match(startupFailure(Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" }), 3200), /port 3200 est déjà utilisé.*Ctrl\+C/);
    assert.equal((await fetch(`${running.url}/api/sante`)).status, 200);
  });
});

describe("Le chatbot autonome : la même clé et le même musée", () => {
  /* DarkMode/chatbotAI next to DarkMode/museum-2046, or chatbotAI inside museum-2046 */
  function folders(botEnv: string | null, museumEnv: string | null, layout: "cote-a-cote" | "dedans" = "cote-a-cote"): string {
    const root = mkdtempSync(path.join(tmpdir(), "chatbot-cle-"));
    const museumServer = layout === "cote-a-cote" ? path.join(root, "museum-2046", "mcp-server") : path.join(root, "mcp-server");
    mkdirSync(path.join(root, "chatbotAI"));
    mkdirSync(museumServer, { recursive: true });
    if (botEnv !== null) writeFileSync(path.join(root, "chatbotAI", ".env"), botEnv);
    if (museumEnv !== null) writeFileSync(path.join(museumServer, ".env"), museumEnv);
    return path.join(root, "chatbotAI");
  }

  test("sans .env dans chatbotAI : la clé du musée (museum-2046/mcp-server/.env) est utilisée", () => {
    const env: NodeJS.ProcessEnv = {};
    const read = loadKeys(folders(null, "LLM_API_KEY=AQ.cle-du-musee\n"), env);
    assert.deepEqual(read, { fromChatbot: [], fromMuseum: ["LLM_API_KEY"], museumFile: "museum-2046/mcp-server/.env" });
    assert.equal(env.LLM_API_KEY, "AQ.cle-du-musee");
    assert.equal(loadChatbotConfig(env).ai?.provider, "gemini");
  });

  test("chatbotAI rangé dans le dossier du musée : la clé de mcp-server/.env est utilisée aussi", () => {
    const env: NodeJS.ProcessEnv = {};
    const read = loadKeys(folders(null, "LLM_API_KEY=AQ.cle-du-musee\n", "dedans"), env);
    assert.equal(read.museumFile, "mcp-server/.env");
    assert.equal(env.LLM_API_KEY, "AQ.cle-du-musee");
  });

  test("une clé dans chatbotAI/.env passe avant celle du musée, une clé tapée dans le terminal avant les deux", () => {
    const env: NodeJS.ProcessEnv = {};
    loadKeys(folders("LLM_API_KEY=AQ.cle-du-bot\n", "LLM_API_KEY=AQ.cle-du-musee\n"), env);
    assert.equal(env.LLM_API_KEY, "AQ.cle-du-bot");
    const typed: NodeJS.ProcessEnv = { LLM_API_KEY: "AQ.cle-du-terminal" };
    loadKeys(folders("LLM_API_KEY=AQ.cle-du-bot\n", "LLM_API_KEY=AQ.cle-du-musee\n"), typed);
    assert.equal(typed.LLM_API_KEY, "AQ.cle-du-terminal");
  });

  test("le dossier du musée est trouvé à côté de chatbotAI, et sa base est utilisée par défaut", () => {
    assert.equal(findMuseumDir(CHATBOT_DIR), path.resolve(MUSEUM_DIR));
    const config = loadChatbotConfig({});
    assert.equal(config.museumDir, path.resolve(MUSEUM_DIR));
    assert.equal(config.dbPath, path.join(path.resolve(MUSEUM_DIR), "mcp-server", "donnees", "musee.db"));
    assert.equal(config.port, 3200);
    assert.equal(config.museumUrl, "http://localhost:3000");
  });

  /* The guide is the same in both places: these files are copies of the museum's */
  const COPIES = [
    ["src/ai.ts", "mcp-server/src/ai.ts"], ["src/chat.ts", "mcp-server/src/chat.ts"], ["src/config.ts", "mcp-server/src/config.ts"],
    ["src/data.ts", "mcp-server/src/data.ts"], ["src/ideas.ts", "mcp-server/src/ideas.ts"], ["src/museum.ts", "mcp-server/src/museum.ts"],
    ["src/security.ts", "mcp-server/src/security.ts"], ["src/store.ts", "mcp-server/src/store.ts"], ["src/tools.ts", "mcp-server/src/tools.ts"],
    ["src/app.ts", "mcp-server/src/app.ts"], ["site/js/guide.js", "js/guide.js"], ["site/js/api.js", "js/api.js"],
    ["site/css/guide.css", "css/guide.css"], ["site/css/base.css", "css/base.css"]
  ];
  test("le même code que le guide du musée (si le dossier museum-2046 est à côté)", { skip: !existsSync(MUSEUM_DIR) }, () => {
    for (const [mine, museum] of COPIES) {
      assert.equal(readFileSync(path.join(CHATBOT_DIR, mine!), "utf8"), readFileSync(path.join(MUSEUM_DIR, museum!), "utf8"), `${mine} est différent de museum-2046/${museum} : recopiez le fichier du musée`);
    }
  });
});
