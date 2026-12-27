import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import { clovesEditions, clovesPaiements, clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));

const { enregistrerPaiementCloves, paiementAppartientA, paiementEnCours, tarifPour } = await import(
  "@/lib/cloves/paiements"
);

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  edition = await creerEditionCloves(db); // publiée, 20/20, 15 000 / 25 000 FCFA, sélection dans 25 j
});

let compteur = 0;
/** Lance un paiement de test pour ce participant ; renvoie sa référence. */
async function lancer(participantId: string) {
  compteur += 1;
  const reference = `CLANS-CLV-TEST${compteur}`;
  await enregistrerPaiementCloves(participantId, {
    reference,
    operateur: "orange",
    pays: "CI",
    telephoneDebite: "2250101010101",
  });
  return reference;
}
/** Participante validée par l'équipe, pas encore payée (donc sans identifiant). */
const valide = (valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}) =>
  creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, confirmeLe: null, ...valeurs });
const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const changerEdition = (valeurs: Partial<typeof clovesEditions.$inferInsert>) =>
  db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id));
const paiementDe = async (reference: string) =>
  (await db.select().from(clovesPaiements).where(eq(clovesPaiements.reference, reference)))[0];

describe("tarifPour", () => {
  it("non-membre : tarif non-membre, sans rattachement", async () => {
    expect(await tarifPour(await valide())).toEqual({ tarif: "non_membre", montant: 25000, membreId: null });
  });
  it("email d'un membre actif, casse comprise : tarif membre et fiche", async () => {
    const membre = await creerMembre(db, { email: "Awa.Kone@Example.com" });
    expect(await tarifPour(await valide({ email: "awa.kone@example.com" }))).toEqual({
      tarif: "membre",
      montant: 15000,
      membreId: membre.id,
    });
  });
  it("téléphone d'un membre actif : tarif membre", async () => {
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    expect((await tarifPour(await valide({ telephone: "2250707070707" }))).membreId).toBe(membre.id);
  });
  it("membre suspendu : tarif non-membre", async () => {
    await creerMembre(db, { email: "awa@example.com", statut: "suspendu" });
    expect((await tarifPour(await valide({ email: "awa@example.com" }))).tarif).toBe("non_membre");
  });
  // Les fabriques donnent au membre et au participant un email et un téléphone différents : seul `membreId`
  // les relie (membre inscrit depuis son espace qui a changé ses coordonnées depuis).
  it("fiche déjà rattachée d'un membre actif, coordonnées changées depuis : tarif membre", async () => {
    const membre = await creerMembre(db);
    expect(await tarifPour(await valide({ membreId: membre.id }))).toEqual({
      tarif: "membre",
      montant: 15000,
      membreId: membre.id,
    });
  });
  it("fiche déjà rattachée d'un membre suspendu : tarif non-membre, sans rattachement", async () => {
    const membre = await creerMembre(db, { statut: "suspendu" });
    expect(await tarifPour(await valide({ membreId: membre.id }))).toEqual({
      tarif: "non_membre",
      montant: 25000,
      membreId: null,
    });
  });
  it("email d'un autre membre actif : la fiche déjà rattachée reste préférée", async () => {
    // Créé d'abord : premier trouvé si la préférence pour la fiche rattachée disparaissait.
    await creerMembre(db, { email: "awa@example.com" });
    const rattache = await creerMembre(db);
    expect((await tarifPour(await valide({ email: "awa@example.com", membreId: rattache.id }))).membreId).toBe(
      rattache.id,
    );
  });
});

describe("enregistrerPaiementCloves", () => {
  it("enregistre un paiement en attente au tarif du moment et rattache la fiche membre", async () => {
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    const p = await valide({ telephone: "2250707070707", membreId: null });
    const reference = await lancer(p.id);
    expect(await paiementDe(reference)).toMatchObject({
      participantId: p.id,
      editionId: edition.id,
      montant: 15000,
      tarif: "membre",
      devise: "XOF",
      statut: "en_attente",
      aRembourser: false,
    });
    const [apres] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id));
    expect(apres.membreId).toBe(membre.id);
  });
  it("inscription inconnue : refusé", async () => {
    await expect(lancer("00000000-0000-4000-8000-000000000000")).rejects.toThrow("Inscription introuvable.");
  });
  it.each([
    ["en_attente", "Ton profil doit d’abord être validé par l’équipe."],
    ["confirme", "Ta participation est déjà confirmée."],
    ["refuse", "Cette inscription ne peut plus être réglée."],
    ["annule", "Cette inscription ne peut plus être réglée."],
    ["exclu", "Cette inscription ne peut plus être réglée."],
  ] as const)("statut %s : refusé", async (statut, message) => {
    await expect(lancer((await valide({ statut })).id)).rejects.toThrow(message);
  });
  it("refusé à partir de l'ouverture de la sélection", async () => {
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(1) });
    await expect(lancer((await valide()).id)).rejects.toThrow("Les paiements sont clos pour cette édition.");
  });
  it("ouverture de la sélection jugée à l'horloge de la base, même si celle du serveur retarde", async () => {
    // Sinon un paiement accepté pourrait avoir creeLe (horloge de la base) ≥ selectionOuverteLe.
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(1) });
    const p = await valide();
    // Horloge du serveur en retard d'une heure. PGlite lit aussi l'heure par Date.now (via
    // _emscripten_date_now, reconnu à la pile d'appels) : la base garde l'heure réelle.
    const vraieHeure = Date.now.bind(Date);
    const horloge = vi
      .spyOn(Date, "now")
      .mockImplementation(() =>
        new Error().stack?.includes("_emscripten_date_now") ? vraieHeure() : vraieHeure() - 3_600_000,
      );
    try {
      await expect(lancer(p.id)).rejects.toThrow("Les paiements sont clos pour cette édition.");
    } finally {
      horloge.mockRestore();
    }
  });
  it("refusé pour une édition archivée", async () => {
    await changerEdition({ statut: "archivee" });
    await expect(lancer((await valide()).id)).rejects.toThrow("Les paiements sont clos pour cette édition.");
  });
  it("un seul paiement en attente par participant, libéré après 15 minutes", async () => {
    const p = await valide();
    const premier = await lancer(p.id);
    await expect(lancer(p.id)).rejects.toThrow(
      "Un paiement est déjà en cours : valide-le sur ton téléphone ou attends quelques minutes.",
    );
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, premier));
    await expect(lancer(p.id)).resolves.toMatch(/^CLANS-CLV-/);
  });
  it("complet par genre : confirmées + paiements en attente récents", async () => {
    await changerEdition({ placesFemmes: 2 });
    await creerParticipantCloves(db, edition.id); // femme confirmée
    await lancer((await valide()).id); // femme en attente
    await expect(lancer((await valide()).id)).rejects.toThrow("Complet pour les femmes.");
    await expect(lancer((await valide({ genre: "homme" })).id)).resolves.toMatch(/^CLANS-CLV-/);
  });
  it("un paiement en attente depuis plus de 15 minutes ne réserve plus la place", async () => {
    await changerEdition({ placesHommes: 1 });
    const ancien = await lancer((await valide({ genre: "homme" })).id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, ancien));
    await expect(lancer((await valide({ genre: "homme" })).id)).resolves.toMatch(/^CLANS-CLV-/);
  });
  it("complet pour les hommes : message du genre", async () => {
    await changerEdition({ placesHommes: 1 });
    await creerParticipantCloves(db, edition.id, { genre: "homme" }); // homme confirmé
    await expect(lancer((await valide({ genre: "homme" })).id)).rejects.toThrow("Complet pour les hommes.");
  });
  it("deux lancements simultanés pour la dernière place : un seul passe", async () => {
    await changerEdition({ placesHommes: 1 });
    const [a, b] = [await valide({ genre: "homme" }), await valide({ genre: "homme" })];
    const resultats = await Promise.allSettled([lancer(a.id), lancer(b.id)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });
});

describe("paiementEnCours et paiementAppartientA", () => {
  it("paiementEnCours : la référence en attente de moins de 15 minutes, puis plus rien", async () => {
    const p = await valide();
    expect(await paiementEnCours(p.id)).toBeNull();
    const reference = await lancer(p.id);
    expect(await paiementEnCours(p.id)).toBe(reference);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, reference));
    expect(await paiementEnCours(p.id)).toBeNull();
  });
  it("une référence n'appartient qu'à son participant", async () => {
    const [a, b] = [await valide(), await valide({ genre: "homme" })];
    const reference = await lancer(a.id);
    expect(await paiementAppartientA(reference, a.id)).toBe(true);
    expect(await paiementAppartientA(reference, b.id)).toBe(false);
  });
});
