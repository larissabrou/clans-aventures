import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  clovesBlocages,
  clovesEditions,
  clovesMessages,
  clovesParticipants,
  clovesSelections,
  type StatutParticipant,
} from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));

const { profilsVisibles } = await import("@/lib/cloves/profils");
const { compterMatchs, compteursMatching, matchsDe, sontMatches } = await import("@/lib/cloves/matchs");
const { statistiquesEdition } = await import("@/lib/cloves/statistiques");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_SELECTION = { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1), matchsRevelesLe: dans(10),
  choixFinalOuvertLe: dans(15), choixFinalFermeLe: dans(18), rendezVousLe: dans(25) };
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-10), matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15) };

let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  edition = await creerEditionCloves(db, EN_SELECTION);
});
async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
}
type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
const femme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, valeurs);
const homme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, { genre: "homme", ...valeurs });
async function hommes(n: number) {
  const liste: ParticipantCloves[] = [];
  for (let i = 0; i < n; i += 1) liste.push(await homme());
  return liste;
}
const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
const changerStatut = (p: ParticipantCloves, statut: StatutParticipant) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await choisir(a, b);
  await choisir(b, a);
};
const bloquer = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
const ecrire = (de: ParticipantCloves, a: ParticipantCloves, lu = false) =>
  db.insert(clovesMessages).values({ editionId: edition.id, expediteurId: de.id, destinataireId: a.id, contenu: "Bonjour !", lu });

describe("matchsDe", () => {
  beforeEach(() => changerEdition(EN_ECHANGES));

  it("avant la révélation : aucun match, même réciproque", async () => {
    await changerEdition(EN_SELECTION);
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    expect(await matchsDe(connecte(a))).toEqual([]);
  });
  it("à partir de la révélation : seulement les choix réciproques, en vue anonyme", async () => {
    const a = await femme();
    const b = await homme({ prenom: "Yao", nom: "Kouassi", interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche." });
    const d = await homme();
    await matcher(a, b);
    await choisir(a, d);
    const matchs = await matchsDe(connecte(a));
    expect(matchs).toEqual([{ identifiant: b.identifiant, age: 30, interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche.", bloque: false, nonLus: 0 }]);
    for (const valeur of [b.id, "Yao", "Kouassi", b.email, b.telephone]) expect(JSON.stringify(matchs)).not.toContain(valeur);
    expect(await matchsDe(connecte(b))).toHaveLength(1);
    expect(await matchsDe(connecte(d))).toEqual([]);
  });
  it("être choisi sans réciprocité ne se voit nulle part", async () => {
    const [a, e] = [await femme(), await homme()];
    await choisir(e, a);
    expect(await matchsDe(connecte(a))).toEqual([]);
    expect(await matchsDe(connecte(e))).toEqual([]);
    expect(await profilsVisibles(connecte(a))).toEqual([expect.objectContaining({ identifiant: e.identifiant, selectionne: false })]);
    expect(await sontMatches(edition.id, a.id, e.id)).toBe(false);
  });
  it.each(["exclu", "annule"] as const)("un match %s disparaît des matchs de l'autre", async (statut) => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await changerStatut(b, statut);
    expect(await matchsDe(connecte(a))).toEqual([]);
  });
  it("participant exclu : aucun match (Review Focus 4)", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await changerStatut(a, "exclu");
    // Session ouverte avant l'exclusion : le statut en mémoire est encore « confirme », seule la relecture
    // en base de l'auteur répond.
    expect(await matchsDe(connecte(a))).toEqual([]);
    expect(await matchsDe({ ...connecte(a), statut: "exclu" })).toEqual([]);
  });
  it("bloque : blocage dans un sens ou dans l'autre ; tri par identifiant", async () => {
    const a = await femme();
    const [b, c, d] = await hommes(3);
    for (const h of [b, c, d]) await matcher(a, h);
    await bloquer(a, b);
    await bloquer(c, a);
    const matchs = await matchsDe(connecte(a));
    expect(matchs.map((m) => m.identifiant)).toEqual([b, c, d].map((h) => h.identifiant).sort());
    expect(Object.fromEntries(matchs.map((m) => [m.identifiant, m.bloque])))
      .toEqual({ [b.identifiant!]: true, [c.identifiant!]: true, [d.identifiant!]: false });
  });
  it("nonLus : messages non lus reçus de ce match seulement", async () => {
    const a = await femme();
    const [b, c] = await hommes(2);
    await matcher(a, b);
    await matcher(a, c);
    await ecrire(b, a);
    await ecrire(b, a);
    await ecrire(b, a, true);
    await ecrire(a, b);
    const nonLus = Object.fromEntries((await matchsDe(connecte(a))).map((m) => [m.identifiant, m.nonLus]));
    expect(nonLus).toEqual({ [b.identifiant!]: 2, [c.identifiant!]: 0 });
  });
});

describe("sontMatches", () => {
  it("vrai seulement pour un choix réciproque entre confirmés de l'édition", async () => {
    const a = await femme();
    const [b, c] = await hommes(2);
    await matcher(a, b);
    await choisir(a, c);
    expect([await sontMatches(edition.id, a.id, b.id), await sontMatches(edition.id, b.id, a.id)]).toEqual([true, true]);
    expect(await sontMatches(edition.id, a.id, c.id)).toBe(false);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    expect(await sontMatches(autre.id, a.id, b.id)).toBe(false);
    await changerStatut(b, "exclu");
    // L'exclu ne compte ni comme cible ni comme auteur.
    expect(await sontMatches(edition.id, a.id, b.id)).toBe(false);
    expect(await sontMatches(edition.id, b.id, a.id)).toBe(false);
  });
});

describe("compterMatchs", () => {
  it("chaque paire réciproque entre confirmés compte une fois ; le tableau de bord la reprend", async () => {
    const [a, c] = [await femme(), await femme()];
    const b = await homme();
    // Ids fixés : des deux sens d'une paire, seul celui dont l'auteur a le plus petit id est compté. L'exclu
    // est donc l'auteur de la ligne comptée avec x et sa cible avec y : les deux contrôles de statut servent.
    const x = await homme({ id: "00000000-0000-4000-8000-000000000000", statut: "exclu" });
    const y = await homme({ id: "ffffffff-ffff-4fff-bfff-ffffffffffff", statut: "exclu" });
    await matcher(a, b);
    await matcher(c, x);
    await matcher(c, y);
    await choisir(c, b);
    expect(await compterMatchs(edition.id)).toBe(1);
    expect((await statistiquesEdition(edition.id)).matchs).toBe(1);
  });
});

describe("compteursMatching", () => {
  it("compteurs seulement : confirmés, sélections faites, matchs, participants sans match", async () => {
    const [a, c] = [await femme(), await femme()];
    const b = await homme();
    await homme(); // aucun choix
    const x = await homme({ statut: "exclu" });
    await matcher(a, b);
    await choisir(c, b);
    await matcher(c, x);
    // Sélections comptées une fois chacune, réciproques ou non : les deux sens de a ↔ b et le choix sans
    // retour c → b ; c ↔ x ne compte plus (x exclu).
    expect(await compteursMatching(edition.id)).toEqual({ participants: 4, selections: 3, matchs: 1, sansMatch: 2 });
  });
});
