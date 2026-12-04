/* =========================================================
   LE CHATBOT DU MUSÉE (version autonome) — le serveur
   « Demandez au musée », the museum's AI guide, on its own page.

   The museum keeps its chat bubble on every page; this project is
   the same guide, started alone:
   - the same code as the museum's server (src/chat.ts, tools.ts,
     museum.ts, ai.ts... are copies of museum-2046/mcp-server/src/),
     so the AI uses the same MCP tools and gives the same answers;
   - the same key: LLM_API_KEY in chatbotAI/.env, or else the
     museum's key in ../museum-2046/mcp-server/.env;
   - the same museum: it reads the museum's own content files
     (../museum-2046/data/*.js) and the museum's database, so an
     idea sent here reaches the museum's curators.
   The key stays here, on the server: the page never sees it.
   ========================================================= */

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { adviceFor, AiModels, callAi, keyRefused, visitorMessage, AiError, type ChatConfig } from "./ai.js";
import { createContext } from "./app.js";
import { checkMessages, MuseumChat } from "./chat.js";
import { chatSettings, loadConfig, loadEnvFile, PACKAGE_DIR } from "./config.js";
import { RateLimiter } from "./security.js";
import type { MuseumContext } from "./tools.js";

export interface ChatbotConfig {
  port: number;
  host: string;
  publicUrl: string;
  /** This page (site/) */
  pageDir: string;
  /** The museum's folder: its content files (data/*.js) */
  museumDir: string;
  /** The museum's database (ideas, Pingu scores) */
  dbPath: string;
  /** Where the museum's pages are, for the links in the answers */
  museumUrl: string;
  trustProxy: boolean;
  allowedHosts: string[];
  /** The AI service (null = no key: the page says the guide is not enabled) */
  ai: ReturnType<typeof chatSettings>;
}

/** The museum's folder, seen from chatbotAI: next to it (DarkMode/museum-2046), or one level up */
export function findMuseumDir(chatbotDir: string = PACKAGE_DIR): string | null {
  for (const candidate of [path.join(chatbotDir, "..", "museum-2046"), path.join(chatbotDir, "..")]) {
    if (existsSync(path.join(candidate, "data", "exhibitions.js"))) return path.resolve(candidate);
  }
  return null;
}

export function loadChatbotConfig(env: NodeJS.ProcessEnv = process.env): ChatbotConfig {
  const port = Number(env.PORT || 3200);
  const publicUrl = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, "");
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  for (const host of [new URL(publicUrl).hostname, env.RENDER_EXTERNAL_HOSTNAME, ...(env.ALLOWED_HOSTS || "").split(",")]) {
    if (host && host.trim()) hosts.add(host.trim().toLowerCase());
  }
  const museumDir = path.resolve(env.MUSEUM_SITE_DIR || findMuseumDir() || path.join(PACKAGE_DIR, "..", "museum-2046"));
  return {
    port,
    host: env.HOST || "127.0.0.1",
    publicUrl,
    pageDir: path.join(PACKAGE_DIR, "site"),
    museumDir,
    dbPath: env.MUSEUM_DB || path.join(museumDir, "mcp-server", "donnees", "musee.db"),
    museumUrl: (env.MUSEUM_URL || "http://localhost:3000").replace(/\/+$/, ""),
    trustProxy: env.TRUST_PROXY === "1" || env.TRUST_PROXY === "true",
    allowedHosts: [...hosts],
    ai: chatSettings(env)
  };
}

/** The museum's context (content, database, rules), built with the museum's own code */
function museumContext(config: ChatbotConfig): MuseumContext {
  const museumConfig = loadConfig({
    PORT: "0",
    PUBLIC_URL: config.museumUrl,
    MUSEUM_SITE_DIR: config.museumDir,
    MUSEUM_DB: config.dbPath
  });
  return createContext({ ...museumConfig, chat: config.ai });
}

const MAX_BODY = 32 * 1024;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2"
};

/* Only the files of the page can be served: never the server code, the tests or the .env file */
const STATIC_FILES = /^\/(?:(?:css|js)\/[a-z0-9_-]+\.(?:css|js)|assets\/(?:fonts|icons)\/[a-z0-9_-]+\.(?:woff2|svg))$/i;

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join("; ");

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}

function clientIp(req: IncomingMessage, config: ChatbotConfig): string {
  if (config.trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "inconnu";
}

function hostName(value: string | undefined): string {
  return (value || "").toLowerCase().replace(/:\d+$/, "");
}

/* Another website must not use this server (DNS rebinding, requests from another page) */
function hostAllowed(req: IncomingMessage, config: ChatbotConfig): boolean {
  return config.allowedHosts.includes(hostName(req.headers.host));
}

function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host || "").toLowerCase();
  } catch {
    return false;
  }
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
      reject(Object.assign(new Error("Le corps de la requête doit être du JSON."), { status: 415 }));
      return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > MAX_BODY) return reject(Object.assign(new Error("Requête trop volumineuse."), { status: 413 }));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("JSON invalide."), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

/** Google's own sentence from an error answer (not the whole JSON), for the terminal */
export function shortDetail(detail: string | undefined): string {
  if (!detail) return "";
  const message = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(detail)?.[1];
  return message ? `(${message})` : detail.replace(/\s+/g, " ").trim().slice(0, 200);
}

export interface RunningChatbot {
  server: Server;
  url: string;
  chat: MuseumChat | null;
  context: MuseumContext;
  close: () => Promise<void>;
}

export async function startServer(config: ChatbotConfig = loadChatbotConfig()): Promise<RunningChatbot> {
  if (!existsSync(path.join(config.museumDir, "data", "exhibitions.js"))) {
    throw new Error(`le contenu du musée est introuvable (${config.museumDir}). Le chatbot lit les œuvres du musée : gardez le dossier museum-2046 à côté de chatbotAI, ou indiquez son chemin avec MUSEUM_SITE_DIR.`);
  }
  const ai = config.ai;
  const context = museumContext(config);
  let chat: MuseumChat | null = null;
  if (ai) {
    chat = new MuseumChat(context, ai, undefined, new AiModels(ai, undefined, "[chatbot]"));
    await chat.start();
  }
  const limiter = new RateLimiter(20, 10 * 60 * 1000); // 20 questions per 10 minutes per visitor, as in the museum
  const today = { date: "", calls: 0 };

  function spendAiCalls(calls: number): boolean {
    const date = new Date().toISOString().slice(0, 10);
    if (today.date !== date) Object.assign(today, { date, calls: 0 });
    if (!ai || today.calls + calls > ai.dailyLimit) return false;
    today.calls += calls;
    return true;
  }

  function serveFile(req: IncomingMessage, res: ServerResponse, pathname: string): void {
    const relative = pathname === "/" ? "/index.html" : pathname;
    const file = path.join(config.pageDir, relative);
    const allowed = (relative === "/index.html" || STATIC_FILES.test(relative)) && file.startsWith(config.pageDir + path.sep);
    let size = -1;
    if (allowed) {
      try {
        const info = statSync(file);
        if (info.isFile()) size = info.size;
      } catch {
        size = -1;
      }
    }
    if (size < 0) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end('<!DOCTYPE html><html lang="fr"><meta charset="utf-8"><title>Page introuvable</title><p>Cette page n’existe pas. <a href="/">Retour au guide</a>.</p></html>');
      return;
    }
    const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    res.statusCode = 200;
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Length", String(size));
    res.setHeader("Cache-Control", type.startsWith("text/html") ? "no-cache" : "public, max-age=300");
    if (type.startsWith("text/html")) res.setHeader("Content-Security-Policy", CSP);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(file).pipe(res);
  }

  async function handleChat(req: IncomingMessage, res: ServerResponse, route: string, ip: string): Promise<void> {
    if (!chat || !ai) {
      sendJson(res, 503, { erreur: "Le guide IA n’est pas activé sur ce serveur (clé d’API manquante)." });
      return;
    }
    const body = (await readJson(req)) as Record<string, unknown>;

    if (route === "POST /api/chat/confirmer") {
      const args = body?.arguments;
      const code = body?.code;
      if (!args || typeof args !== "object" || Array.isArray(args) || typeof code !== "string") {
        sendJson(res, 400, { erreur: "Demande de confirmation invalide." });
        return;
      }
      const result = await chat.confirmIdea(args as Record<string, unknown>, code, ip);
      sendJson(res, result.ok ? 201 : 400, result.ok ? { ok: true, message: result.message, id: result.id } : { erreur: result.message });
      return;
    }

    const checked = checkMessages(body?.messages);
    if (!checked.ok) return sendJson(res, 400, { erreur: checked.erreur });
    if (!limiter.allow(ip)) return sendJson(res, 429, { erreur: "Vous avez posé beaucoup de questions : faites une pause de quelques minutes." });
    if (!spendAiCalls(1)) return sendJson(res, 429, { erreur: "Le guide a répondu à beaucoup de questions aujourd’hui. Revenez demain !" });
    try {
      sendJson(res, 200, await chat.answer(checked.messages, ip));
    } catch (error) {
      const failure = error as Error & { detail?: string };
      console.error("[chatbot] guide IA :", failure.message, shortDetail(failure.detail));
      const advice = adviceFor(error, ai);
      if (advice) console.error("[chatbot] conseil :", advice);
      const { status, erreur } = visitorMessage(error);
      sendJson(res, status, { erreur });
    }
  }

  const server = createServer((req, res) => {
    setSecurityHeaders(res);
    const url = new URL(req.url ?? "/", "http://serveur.local");
    const route = `${req.method} ${url.pathname}`;
    if (!hostAllowed(req, config) && route !== "GET /api/sante") {
      sendJson(res, 421, { erreur: "Adresse du serveur non autorisée." });
      return;
    }
    (async () => {
      if (route === "GET /api/sante") return sendJson(res, 200, { ok: true, nom: "chatbot-ai", chat: Boolean(chat) });
      if (route === "GET /js/api-config.js") {
        /* The page talks to the server that sent it; the links of the answers lead to the museum */
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        res.end(`window.MUSEUM_API_URL = ".";\nwindow.GUIDE_MUSEUM_URL = ${JSON.stringify(config.museumUrl)};\n`);
        return;
      }
      if (route === "POST /api/chat" || route === "POST /api/chat/confirmer") {
        if (!originAllowed(req)) return sendJson(res, 403, { erreur: "Origine non autorisée." });
        return handleChat(req, res, route, clientIp(req, config));
      }
      if (url.pathname.startsWith("/api/")) return sendJson(res, 404, { erreur: "Adresse inconnue." });
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        return sendJson(res, 405, { erreur: "Méthode non autorisée." });
      }
      serveFile(req, res, url.pathname);
    })().catch((error: Error & { status?: number }) => {
      const status = error.status ?? 500;
      if (status === 500) console.error("[chatbot] erreur :", error);
      if (res.headersSent) return res.end();
      sendJson(res, status, { erreur: status === 500 ? "Erreur interne du serveur." : error.message });
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject); // port already in use: an error for the caller, not a crash
      server.listen(config.port, config.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await chat?.close();
    context.store.close();
    throw error;
  }
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : config.port;
  return {
    server,
    chat,
    context,
    url: `http://${config.host.includes(":") ? `[${config.host}]` : config.host}:${port}`,
    close: async () => {
      await chat?.close();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
      context.store.close();
    }
  };
}

/** At start-up: is Gemini reachable, and is the key accepted? (never prints the key) */
export async function checkGemini(ai: ChatConfig, log: (line: string) => void = (line) => console.error(line)): Promise<boolean> {
  const started = Date.now();
  const host = new URL(ai.apiUrl).host;
  const url = ai.provider === "gemini" ? `${ai.apiUrl}/models?pageSize=1` : `${ai.apiUrl}/models`;
  const headers: Record<string, string> = ai.provider === "gemini" ? { "x-goog-api-key": ai.apiKey } : { Authorization: `Bearer ${ai.apiKey}` };
  try {
    await callAi(url, headers, undefined, 15_000);
    log(`[chatbot]   OK : ${host} est joignable et la clé est acceptée (${((Date.now() - started) / 1000).toFixed(1).replace(".", ",")} s).`);
    return true;
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    log(`[chatbot]   PROBLÈME : ${keyRefused(error) ? "la clé d’API est refusée par le service d’IA." : error.message}`);
    const advice = adviceFor(error, ai);
    if (advice) log(`[chatbot]   Conseil : ${advice}`);
    return false;
  }
}

/** Where the museum's settings file can be, seen from the chatbotAI folder */
export const MUSEUM_ENV_FILES = ["museum-2046/mcp-server/.env", "mcp-server/.env"];

/** The settings: chatbotAI/.env first; if it gives no key, the museum's key.
    A value typed in the terminal (set NAME=...) always wins. Returns the names read (never the values). */
export function loadKeys(chatbotDir: string = PACKAGE_DIR, env: NodeJS.ProcessEnv = process.env): { fromChatbot: string[]; fromMuseum: string[]; museumFile: string | null } {
  const fromChatbot = loadEnvFile(path.join(chatbotDir, ".env"), env);
  if (env.LLM_API_KEY) return { fromChatbot, fromMuseum: [], museumFile: null };
  for (const file of MUSEUM_ENV_FILES) {
    const fullPath = path.join(chatbotDir, "..", ...file.split("/"));
    if (existsSync(fullPath)) return { fromChatbot, fromMuseum: loadEnvFile(fullPath, env), museumFile: file };
  }
  return { fromChatbot, fromMuseum: [], museumFile: null };
}

/** What the team reads when the chatbot cannot start */
export function startupFailure(error: Error & { code?: string }, port: number): string {
  if (error.code === "EADDRINUSE") {
    return `le port ${port} est déjà utilisé. Un autre chatbot tourne sans doute encore : fermez sa fenêtre, ou faites Ctrl+C dedans, puis relancez « npm start ». Pour trouver ce programme : « netstat -ano | findstr :${port} », puis « taskkill /PID numéro /F ». Ou choisissez un autre port : « set PORT=3201 ».`;
  }
  return error.message;
}

/* Started directly: npm start */
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { fromChatbot, fromMuseum, museumFile } = loadKeys();
  const config = loadChatbotConfig();
  startServer(config)
    .then(({ url, chat, context }) => {
      console.error(`[chatbot] Le guide du musée est démarré (${url}). Ouvrez : ${config.publicUrl}/`);
      if (fromChatbot.length) console.error(`[chatbot] Réglages lus dans chatbotAI/.env : ${fromChatbot.join(", ")} (valeurs jamais affichées)`);
      if (fromMuseum.length) console.error(`[chatbot] Réglages lus dans le .env du musée (${museumFile}) : ${fromMuseum.join(", ")} (valeurs jamais affichées)`);
      console.error(`[chatbot] Musée lu dans : ${config.museumDir} (${context.museum.roomIds().length} salles) ; base : ${config.dbPath}`);
      console.error(`[chatbot] Liens des réponses vers le musée : ${config.museumUrl}`);
      if (!config.ai || !chat) {
        console.error("[chatbot] Guide IA : désactivé (LLM_API_KEY absent, ni dans chatbotAI/.env ni dans museum-2046/mcp-server/.env).");
        return;
      }
      console.error(`[chatbot] Guide IA : activé (${config.ai.provider === "gemini" ? "Google Gemini" : new URL(config.ai.apiUrl).host}, modèle ${config.ai.model}${config.ai.fallbackModel ? `, secours ${config.ai.fallbackModel}` : ""})`);
      console.error("[chatbot] Vérification du service d’IA…");
      void checkGemini(config.ai).catch((error) => console.error("[chatbot] vérification impossible :", error.message));
    })
    .catch((error) => {
      console.error("[chatbot] Impossible de démarrer :", startupFailure(error, config.port));
      process.exit(1);
    });
}
