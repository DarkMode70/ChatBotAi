/* =========================================================
   MUSEUM 2046 — Les données du musée, lues dans le site lui-même
   The server does NOT keep its own copy of the museum: it reads
   data/rooms.js, data/exhibitions.js and data/tours.js, the very
   files the website uses. When the content team edits an exhibit,
   the website and the AI see the same change after a restart.
   ========================================================= */

import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import * as z from "zod/v4";

const RoomSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(["permanente", "temporaire"]),
  number: z.string(),
  title: z.string(),
  tagline: z.string(),
  intro: z.string(),
  color: z.string()
});

const ExhibitSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  room: z.string(),
  year: z.number().int().min(2006).max(2046),
  type: z.enum(["historique", "projection"]),
  title: z.string(),
  summary: z.string(),
  problem: z.string(),
  howItWorks: z.string(),
  impact: z.string(),
  whyInMuseum: z.string(),
  source: z.string().optional(),
  inspiration: z.string().optional(),
  imageCredit: z.string().optional(),
  imageKind: z.enum(["inspiration", "illustration"]).optional(),
  imageNote: z.string().optional()
});

const TourSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string(),
  duration: z.string(),
  description: z.string(),
  stops: z.union([z.literal("all"), z.array(z.string())])
});

export type Room = z.infer<typeof RoomSchema>;
export type Exhibit = z.infer<typeof ExhibitSchema>;
export type Tour = z.infer<typeof TourSchema>;

export interface MuseumData {
  rooms: Room[];
  exhibits: Exhibit[];
  tours: Tour[];
}

/**
 * Runs the three data files of the website in an empty sandbox
 * (no access to files, network or process) and checks their shape.
 */
export function loadMuseumData(siteDir: string): MuseumData {
  const files = ["data/rooms.js", "data/exhibitions.js", "data/tours.js"];
  const code = files.map((file) => readFileSync(path.join(siteDir, file), "utf8")).join("\n;\n");
  const sandbox = Object.create(null);
  const raw = vm.runInNewContext(`${code}\n;({ ROOMS, EXHIBITIONS, TOURS })`, sandbox, {
    timeout: 1000,
    filename: "museum-data.js"
  });

  const rooms = z.array(RoomSchema).parse(raw.ROOMS);
  const exhibits = z.array(ExhibitSchema).parse(raw.EXHIBITIONS);
  const tours = z.array(TourSchema).parse(raw.TOURS);

  /* Consistency checks: a broken link between files is reported clearly */
  const roomIds = new Set(rooms.map((room) => room.id));
  const exhibitIds = new Set<string>();
  for (const exhibit of exhibits) {
    if (!roomIds.has(exhibit.room)) throw new Error(`L’œuvre « ${exhibit.id} » est rangée dans une salle inconnue : ${exhibit.room}`);
    if (exhibitIds.has(exhibit.id)) throw new Error(`Deux œuvres ont le même id : ${exhibit.id}`);
    if (exhibit.type === "historique" && !exhibit.source) throw new Error(`L’œuvre réelle « ${exhibit.id} » n’a pas de source.`);
    if (exhibit.type === "projection" && !exhibit.inspiration) throw new Error(`La projection « ${exhibit.id} » n’a pas d’inspiration.`);
    exhibitIds.add(exhibit.id);
  }
  for (const tour of tours) {
    if (Array.isArray(tour.stops)) {
      for (const stop of tour.stops) {
        if (!exhibitIds.has(stop)) throw new Error(`La visite « ${tour.id} » cite une œuvre inconnue : ${stop}`);
      }
    }
  }
  return { rooms, exhibits, tours };
}
