/* =========================================================
   MUSEUM 2046 — La base de données (SQLite, intégrée à Node.js)
   - idees       : « Ma contribution au futur », with moderation
   - scores_pingu: best scores of « L'aventure de Pingu »
   - journal     : every action that changes something (audit)
   Every query uses parameters (?), never text glued into SQL:
   no SQL injection is possible.
   ========================================================= */

import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type IdeaStatus = "en_attente" | "publiee" | "refusee";
export type Origin = "site" | "assistant";

export interface IdeaInput {
  titre: string;
  salle: string;
  annee: number;
  probleme: string;
  fonctionnement: string;
  auteur: string;
}

export interface Idea extends IdeaInput {
  id: number;
  statut: IdeaStatus;
  origine: Origin;
  cree_le: string;
  modere_le: string | null;
}

export interface Score {
  pseudo: string;
  score: number;
  cree_le: string;
}

export const MAX_PINGU_SCORE = 3850; // the best possible score of the 3 levels
export const MAX_PENDING_IDEAS = 200; // protects the database against spam

const SCHEMA = `
CREATE TABLE IF NOT EXISTS idees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  titre TEXT NOT NULL CHECK (length(titre) BETWEEN 3 AND 80),
  salle TEXT NOT NULL,
  annee INTEGER NOT NULL CHECK (annee BETWEEN 2027 AND 2046),
  probleme TEXT NOT NULL CHECK (length(probleme) BETWEEN 10 AND 300),
  fonctionnement TEXT NOT NULL DEFAULT '' CHECK (length(fonctionnement) <= 400),
  auteur TEXT NOT NULL DEFAULT '' CHECK (length(auteur) <= 40),
  statut TEXT NOT NULL DEFAULT 'en_attente' CHECK (statut IN ('en_attente', 'publiee', 'refusee')),
  origine TEXT NOT NULL CHECK (origine IN ('site', 'assistant')),
  cree_le TEXT NOT NULL,
  modere_le TEXT
);
CREATE INDEX IF NOT EXISTS idees_statut ON idees (statut, id);
CREATE TABLE IF NOT EXISTS scores_pingu (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pseudo TEXT NOT NULL CHECK (length(pseudo) BETWEEN 2 AND 20),
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND ${MAX_PINGU_SCORE}),
  cree_le TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  role TEXT NOT NULL,
  detail TEXT NOT NULL,
  cree_le TEXT NOT NULL
);
`;

const IDEA_COLUMNS = "id, titre, salle, annee, probleme, fonctionnement, auteur, statut, origine, cree_le, modere_le";

export class MuseumStore {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    /* busy_timeout: the standalone guide (chatbotAI/) may use this database at the same time */
    this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  addIdea(idea: IdeaInput, origin: Origin): Idea {
    const now = new Date().toISOString();
    const result = this.db
      .prepare(
        "INSERT INTO idees (titre, salle, annee, probleme, fonctionnement, auteur, origine, cree_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(idea.titre, idea.salle, idea.annee, idea.probleme, idea.fonctionnement, idea.auteur, origin, now);
    return this.getIdea(Number(result.lastInsertRowid)) as Idea;
  }

  getIdea(id: number): Idea | undefined {
    return this.db.prepare(`SELECT ${IDEA_COLUMNS} FROM idees WHERE id = ?`).get(id) as Idea | undefined;
  }

  listIdeas(status: IdeaStatus, limit: number): Idea[] {
    return this.db
      .prepare(`SELECT ${IDEA_COLUMNS} FROM idees WHERE statut = ? ORDER BY id DESC LIMIT ?`)
      .all(status, limit) as unknown as Idea[];
  }

  countIdeas(status: IdeaStatus): number {
    const row = this.db.prepare("SELECT COUNT(*) AS total FROM idees WHERE statut = ?").get(status) as { total: number };
    return Number(row.total);
  }

  /** Publishes or refuses a pending idea. Returns undefined if it is not pending. */
  moderate(id: number, decision: "publiee" | "refusee"): Idea | undefined {
    const result = this.db
      .prepare("UPDATE idees SET statut = ?, modere_le = ? WHERE id = ? AND statut = 'en_attente'")
      .run(decision, new Date().toISOString(), id);
    return Number(result.changes) === 1 ? this.getIdea(id) : undefined;
  }

  addScore(pseudo: string, score: number): Score {
    const now = new Date().toISOString();
    this.db.prepare("INSERT INTO scores_pingu (pseudo, score, cree_le) VALUES (?, ?, ?)").run(pseudo, score, now);
    return { pseudo, score, cree_le: now };
  }

  topScores(limit: number): Score[] {
    return this.db
      .prepare("SELECT pseudo, score, cree_le FROM scores_pingu ORDER BY score DESC, id ASC LIMIT ?")
      .all(limit) as unknown as Score[];
  }

  log(action: string, role: string, detail: string): void {
    this.db.prepare("INSERT INTO journal (action, role, detail, cree_le) VALUES (?, ?, ?, ?)").run(action, role, detail, new Date().toISOString());
  }

  journal(limit: number): { action: string; role: string; detail: string; cree_le: string }[] {
    return this.db.prepare("SELECT action, role, detail, cree_le FROM journal ORDER BY id DESC LIMIT ?").all(limit) as unknown as {
      action: string;
      role: string;
      detail: string;
      cree_le: string;
    }[];
  }

  close(): void {
    this.db.close();
  }
}
