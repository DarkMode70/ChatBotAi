/* =========================================================
   MUSEUM 2046 — Vérification des idées et des scores
   The same rules for the website form (/api/idees) and for the AI
   (tool « proposer_idee »), and the same rules as js/contribuer.js.
   ========================================================= */

import type { Museum } from "./museum.js";
import { cleanText, findProblem, PROBLEM_MESSAGES } from "./security.js";
import { MAX_PINGU_SCORE, type IdeaInput } from "./store.js";

export interface RawIdea {
  titre?: unknown;
  salle?: unknown;
  annee?: unknown;
  probleme?: unknown;
  fonctionnement?: unknown;
  auteur?: unknown;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

const PSEUDO = /^[\p{L}\p{N}][\p{L}\p{N} '’._-]*$/u;

function text(value: unknown, multiline = false): string {
  return typeof value === "string" ? cleanText(value, multiline) : "";
}

export function checkIdea(raw: RawIdea, museum: Museum): Checked<IdeaInput> {
  const errors: Record<string, string> = {};
  const idea: IdeaInput = {
    titre: text(raw.titre),
    salle: typeof raw.salle === "string" ? raw.salle.trim() : "",
    annee: typeof raw.annee === "number" ? raw.annee : Number(typeof raw.annee === "string" ? raw.annee.trim() : NaN),
    probleme: text(raw.probleme, true),
    fonctionnement: text(raw.fonctionnement, true),
    auteur: text(raw.auteur)
  };

  if (idea.titre.length < 3) errors.titre = "Le nom de l’invention doit contenir au moins 3 caractères.";
  else if (idea.titre.length > 80) errors.titre = "Le nom de l’invention ne doit pas dépasser 80 caractères.";

  if (!museum.permanentRoomIds().includes(idea.salle)) {
    errors.salle = `Choisissez une salle permanente : ${museum.permanentRoomIds().join(", ")}.`;
  }

  if (!Number.isInteger(idea.annee) || idea.annee < 2027 || idea.annee > 2046) {
    errors.annee = "L’année doit être un nombre entier entre 2027 et 2046.";
  }

  if (idea.probleme.length < 10) errors.probleme = "Expliquez le problème résolu en au moins 10 caractères.";
  else if (idea.probleme.length > 300) errors.probleme = "Le problème ne doit pas dépasser 300 caractères.";

  if (idea.fonctionnement.length > 400) errors.fonctionnement = "Le fonctionnement ne doit pas dépasser 400 caractères.";

  if (idea.auteur.length > 40) errors.auteur = "Le prénom ou pseudo ne doit pas dépasser 40 caractères.";
  else if (idea.auteur && !PSEUDO.test(idea.auteur)) errors.auteur = "Le prénom ou pseudo ne peut contenir que des lettres, des chiffres, des espaces et - _ . '";

  /* Links, HTML and instructions to an AI are refused in every text */
  for (const field of ["titre", "probleme", "fonctionnement", "auteur"] as const) {
    if (errors[field]) continue;
    const problem = findProblem(idea[field]);
    if (problem) errors[field] = `Refusé : ${PROBLEM_MESSAGES[problem]}.`;
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: idea };
}

export function checkScore(raw: { pseudo?: unknown; score?: unknown }): Checked<{ pseudo: string; score: number }> {
  const errors: Record<string, string> = {};
  const pseudo = text(raw.pseudo);
  const score = typeof raw.score === "number" ? raw.score : NaN;
  if (pseudo.length < 2 || pseudo.length > 20 || !PSEUDO.test(pseudo)) {
    errors.pseudo = "Le pseudo doit faire 2 à 20 caractères : lettres, chiffres, espaces et - _ . '";
  } else if (findProblem(pseudo)) {
    errors.pseudo = "Ce pseudo n’est pas accepté.";
  }
  if (!Number.isInteger(score) || score < 0 || score > MAX_PINGU_SCORE) {
    errors.score = `Le score doit être un nombre entier entre 0 et ${MAX_PINGU_SCORE}.`;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { pseudo, score } };
}
