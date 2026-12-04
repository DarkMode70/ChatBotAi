/* =========================================================
   MUSEUM 2046 — Le service d'IA partagé (Google Gemini)
   The connection to the AI service used by the website's guide
   (chat.ts): key (LLM_API_KEY, read from mcp-server/.env), model,
   backup model, timeouts and error messages.
   THE TRUTH LAB (truthLab/) uses a copy of this file and reuses the
   same key.
   The key never leaves the server and is never written in a log.
   ========================================================= */

export interface ChatConfig {
  provider: "openai" | "gemini";
  apiUrl: string; // e.g. https://api.groq.com/openai/v1 or https://generativelanguage.googleapis.com/v1beta
  apiKey: string;
  model: string;
  /** Lighter model used when the main one is too slow or overloaded */
  fallbackModel?: string | null;
  /** Gemini 3 thinking level ("low" = quick answers) */
  thinking?: string | null;
  /** Maximum wait for one answer of the AI service (ms) */
  timeoutMs?: number;
}

/** A failure of the AI service, with its kind: an HTTP error, too slow, unreachable, or an unreadable answer */
export class AiError extends Error {
  constructor(
    message: string,
    readonly kind: "http" | "delai" | "reseau" | "reponse",
    readonly status?: number,
    readonly detail?: string
  ) {
    super(message);
    this.name = "AiError";
  }
}


/** Explains a request that never got an answer: too slow, or the service could not be reached */
function explainFetchError(error: unknown, url: string, timeoutMs: number): AiError {
  const failure = error as { name?: string; message?: string; cause?: { code?: string; name?: string; message?: string } };
  const host = new URL(url).host;
  if (failure?.name === "TimeoutError" || failure?.name === "AbortError") {
    return new AiError(`${host} n’a pas répondu en ${Math.round(timeoutMs / 1000)} s (délai dépassé).`, "delai");
  }
  const code = failure?.cause?.code || failure?.cause?.name || failure?.message || "erreur inconnue";
  return new AiError(`impossible de joindre ${host} (${code}).`, "reseau", undefined, failure?.cause?.message);
}

export async function callAi(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<any> {
  const signal = AbortSignal.timeout(Math.max(1, timeoutMs));
  let response: Response;
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal
    });
  } catch (error) {
    throw explainFetchError(error, url, timeoutMs);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 400);
    throw new AiError(`Le service d’IA a répondu ${response.status}.`, "http", response.status, detail);
  }
  try {
    return await response.json();
  } catch (error) {
    if (signal.aborted) throw explainFetchError(error, url, timeoutMs);
    throw new AiError("Réponse du service d’IA illisible.", "reponse");
  }
}

/** The key is refused (Gemini answers 400 "API key not valid" for a wrong key) */
export function keyRefused(error: AiError): boolean {
  return error.status === 401 || error.status === 403 || (error.status === 400 && /API[_ ]?key/i.test(error.detail ?? ""));
}

/** Gemini is overloaded for a moment ("high demand", 503) or had an internal error: a new try soon may work */
export function serviceBusy(error: AiError): boolean {
  return error.kind === "http" && [500, 502, 503, 504].includes(error.status ?? 0);
}

/** Errors where another (lighter) model may succeed */
export function worthAnotherModel(error: AiError): boolean {
  if (error.kind === "delai" || error.kind === "reponse") return true;
  return error.kind === "http" && !keyRefused(error) && [404, 408, 429, 500, 502, 503, 504].includes(error.status ?? 0);
}

/** What the visitor reads when the guide cannot answer (never technical details) */
export function visitorMessage(error: unknown, who = "Le guide IA"): { status: number; erreur: string } {
  const failure = error instanceof AiError ? error : null;
  if (failure && keyRefused(failure)) return { status: 502, erreur: `${who} est mal configuré : la clé d’API est refusée par le service d’IA.` };
  if (failure?.kind === "delai") return { status: 504, erreur: "Le service d’IA met trop de temps à répondre. Réessayez dans un instant." };
  if (failure?.kind === "reseau") return { status: 502, erreur: "Le serveur du musée n’arrive pas à joindre le service d’IA (connexion Internet, pare-feu ou proxy)." };
  if (failure?.status === 429 || failure?.status === 503) return { status: 503, erreur: "Le service d’IA est très demandé en ce moment. Réessayez dans une minute." };
  if (failure?.status === 404) return { status: 502, erreur: `${who} est mal configuré : le modèle d’IA demandé est introuvable (LLM_MODEL).` };
  if (failure?.status === 400) return { status: 502, erreur: "Le service d’IA a refusé la demande. L’équipe du musée doit vérifier le modèle choisi (LLM_MODEL)." };
  if (failure?.kind === "reponse") return { status: 502, erreur: `${who} a reçu une réponse illisible du service d’IA. Réessayez dans un instant.` };
  return { status: 502, erreur: `${who} ne répond pas pour le moment. Réessayez dans un instant.` };
}

/** A plain-French piece of advice for the team, printed in the server window */
export function adviceFor(error: unknown, ai: ChatConfig): string | null {
  if (!(error instanceof AiError)) return null;
  const lighter = ai.provider === "gemini" ? "gemini-flash-lite-latest" : "un modèle plus léger";
  if (keyRefused(error)) return "la clé est refusée : créez une nouvelle clé (Google AI Studio pour Gemini, console Groq pour Groq), puis « set LLM_API_KEY=... » et « npm start ».";
  if (error.kind === "reseau") {
    const code = error.message;
    if (/ENOTFOUND|EAI_AGAIN/.test(code)) return "le nom du service est introuvable : vérifiez que l’ordinateur est bien connecté à Internet.";
    if (/CERT|SELF_SIGNED|UNABLE_TO/.test(code)) return "le réseau intercepte les connexions sécurisées (pare-feu d’école ou d’entreprise) : essayez le partage de connexion d’un téléphone.";
    return "la connexion est bloquée ou coupée : sur un réseau d’école, un pare-feu ou un proxy peut bloquer le service d’IA ; essayez le partage de connexion d’un téléphone.";
  }
  if (error.kind === "delai") return `le modèle ${ai.model} est trop lent en ce moment. Essayez un modèle plus léger : « set LLM_MODEL=${lighter} » puis « npm start ».`;
  if (error.status === 429) return "le quota gratuit du service d’IA est atteint pour le moment : attendez une minute, ou changez de modèle (LLM_MODEL).";
  if (error.status === 503) return "Google signale une forte demande sur ses modèles (erreur 503) : c’est temporaire et cela ne vient ni de la clé ni du code. Réessayez dans une minute.";
  if (error.status === 404) return `le modèle « ${ai.model} » n’existe pas pour cette clé : essayez « set LLM_MODEL=${lighter} ».`;
  return null;
}


const DEFAULT_TIMEOUT_MS = 40_000;
const FALLBACK_PERIOD_MS = 10 * 60 * 1000; // after a failure, the backup model answers first for 10 minutes
const BUSY_PAUSE_MS = 2000; // pause before one more round when Gemini says it is overloaded

/** Which model to ask, and how: the main model, or the backup for a while after a failure */
export class AiModels {
  private preferBackupUntil = 0;
  private noThinking = new Set<string>(); // models that refused the thinking setting

  constructor(
    readonly ai: ChatConfig,
    private readonly log: (message: string) => void = (message) => console.error(message),
    /** How the lines of this server start in the terminal */
    private readonly tag = "[musee]"
  ) {}

  get timeoutMs(): number {
    return this.ai.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Main model first, then the backup (or the reverse for a while after the main one failed) */
  order(): string[] {
    const backup = this.ai.fallbackModel;
    if (!backup) return [this.ai.model];
    return Date.now() < this.preferBackupUntil ? [backup, this.ai.model] : [this.ai.model, backup];
  }

  /** Gemini 3 thinking level for this model (Flash-Lite and older models keep their own default) */
  thinkingFor(model: string): string | null {
    if (this.ai.provider !== "gemini" || !this.ai.thinking || this.noThinking.has(model)) return null;
    if (/lite/i.test(model) || /gemini-(1|2)[.-]/i.test(model)) return null;
    return this.ai.thinking;
  }

  /** Runs one task with the main model, then the backup model if the main one is too slow or overloaded.
      If every model failed because Gemini is overloaded (503...), one more round after a short pause.
      A model that refuses the thinking setting is asked again without it. */
  async run<T>(task: (model: string, thinking: string | null) => Promise<T>, deadline: number, label = "guide IA"): Promise<{ value: T; model: string }> {
    let lastError: unknown = null;
    for (let round = 1; round <= 2; round++) {
      if (round === 2) {
        if (!(lastError instanceof AiError) || !serviceBusy(lastError) || deadline - Date.now() < BUSY_PAUSE_MS + 5000) break;
        this.log(`${this.tag} ${label} : Gemini est surchargé (erreur ${lastError.status}). Nouvel essai dans ${BUSY_PAUSE_MS / 1000} s.`);
        await new Promise((resolve) => setTimeout(resolve, BUSY_PAUSE_MS));
      }
      for (const model of this.order()) {
        if (lastError && deadline - Date.now() < 3000) break;
        try {
          return { value: await this.withThinking(model, task), model };
        } catch (error) {
          if (!(error instanceof AiError) || !worthAnotherModel(error)) throw error;
          lastError = error;
          if (model === this.ai.model && this.ai.fallbackModel) {
            this.preferBackupUntil = Date.now() + FALLBACK_PERIOD_MS;
            this.log(`${this.tag} ${label} : ${error.message} Le modèle de secours ${this.ai.fallbackModel} prend le relais pendant 10 minutes.`);
          }
        }
      }
    }
    throw lastError;
  }

  private async withThinking<T>(model: string, task: (model: string, thinking: string | null) => Promise<T>): Promise<T> {
    const thinking = this.thinkingFor(model);
    try {
      return await task(model, thinking);
    } catch (error) {
      if (thinking && error instanceof AiError && error.status === 400 && /thinking/i.test(error.detail ?? "")) {
        this.noThinking.add(model);
        return task(model, null);
      }
      throw error;
    }
  }
}

/** One call to Gemini's generateContent (the key goes in a header, never in the address) */
export function geminiGenerate(ai: ChatConfig, model: string, body: unknown, timeoutMs: number): Promise<any> {
  return callAi(`${ai.apiUrl}/models/${encodeURIComponent(model)}:generateContent`, { "x-goog-api-key": ai.apiKey }, body, timeoutMs);
}

/** The text of a Gemini answer (the model's "thoughts" are left out) */
export function geminiText(data: any): string {
  const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((part) => typeof part?.text === "string" && !part.thought).map((part) => part.text).join("").trim();
}
