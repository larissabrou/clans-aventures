import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import {
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesExclusions,
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSignalements,
  clovesTachesFaites,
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
// File d'envoi des e-mails : simulée (la tâche périodique fait aussi les étapes précédentes de l'édition).
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { purgerEdition } = await import("@/lib/cloves/purge");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
/** Calendrier entièrement passé, rendez-vous il y a `jours` jours. */
const passee = (jours: number) => ({ inscriptionsFermeesLe: dans(-jours - 40), selectionOuverteLe: dans(-jours - 35),
  matchsRevelesLe: dans(-jours - 25), choixFinalOuvertLe: dans(-jours - 10), choixFinalFermeLe: dans(-jours - 7),
  rendezVousLe: dans(-jours) });
async function remplir(e: EditionCloves) {
  const a = await creerParticipantCloves(db, e.id);
  const b = await creerParticipantCloves(db, e.id, { genre: "homme" });
  const refuse = await creerParticipantCloves(db, e.id, { statut: "refuse", identifiant: null });
  await db.insert(clovesSelections).values([{ editionId: e.id, auteurId: a.id, cibleId: b.id }, { editionId: e.id, auteurId: b.id, cibleId: a.id }]);
  await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: a.id, cibleId: b.id });
  const [m] = await db.insert(clovesMessages).values({ editionId: e.id, expediteurId: a.id, destinataireId: b.id, contenu: "Bonjour !" }).returning();
  await db.insert(clovesSignalements).values({ editionId: e.id, messageId: m.id, auteurId: b.id, cibleId: a.id, motif: "Insistant" });
  await db.insert(clovesChoixFinaux).values([{ participantId: a.id, editionId: e.id, cibleId: b.id }, { participantId: b.id, editionId: e.id, cibleId: a.id }]);
  // Duo figé comme le fait figerDuos : avec sa marque « duos_figes ». Sans elle, la purge (ou la tâche des résultats)
  // figerait de nouveau les choix réciproques, que le blocage ci-dessus, fait après la fermeture, ne défait pas.
  await db.insert(clovesDuos).values({ editionId: e.id, femmeId: a.id, hommeId: b.id });
  await db.insert(clovesTachesFaites).values({ editionId: e.id, cle: "duos_figes" });
  await db.insert(clovesPaiements).values({ reference: `CLANS-CLV-P${e.id}`, participantId: a.id, editionId: e.id, montant: 25000,
    tarif: "non_membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "2250101010101", statut: "reussi" });
  await db.insert(clovesExclusions).values({ editionId: e.id, email: "exclu@example.com", telephone: "2250909090909", motif: "Insultes" });
  return { a, b, refuse };
}
const affinites = async (editionId: number) => Promise.all([clovesSelections, clovesBlocages, clovesMessages,
  clovesSignalements, clovesChoixFinaux, clovesDuos].map((t) => db.$count(t, eq(t.editionId, editionId))));
const participantsDe = (editionId: number) => db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, editionId));
const releveDe = async (editionId: number) =>
  (await db.select({ releve: clovesEditions.statistiquesFigees }).from(clovesEditions).where(eq(clovesEditions.id, editionId)))[0].releve;

describe("purgerEdition", () => {
  it("supprime affinités et profils, garde identité, statut, paiements et exclusions ; refusés compris ; relevé des statistiques figé avant (Review Focus 6)", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    const { a, refuse } = await remplir(e);
    const autre = await creerEditionCloves(db, passee(10));
    await remplir(autre);
    expect(await purgerEdition(e.id)).toBe(3);
    expect(await releveDe(e.id)).toMatchObject({
      edition: { confirmes: { femmes: 1, hommes: 1, total: 2 }, matchs: 1 },
      matching: { participants: 2, selections: 2, matchs: 1, sansMatch: 0 },
      profils: { genres: { femmes: 1, hommes: 1, total: 2 } },
      duos: 1,
    });
    expect(JSON.stringify(await releveDe(e.id))).not.toMatch(/CLV-|@example\.com|Koné/);
    expect(await releveDe(autre.id)).toBeNull();
    expect(await affinites(e.id)).toEqual([0, 0, 0, 0, 0, 0]);
    const apres = await participantsDe(e.id);
    for (const p of apres) expect(p).toMatchObject({ presentation: null, dateNaissance: null, interets: [], purgeLe: expect.any(Date) });
    expect(apres.find((p) => p.id === a.id)).toMatchObject({ prenom: a.prenom, nom: a.nom, email: a.email,
      telephone: a.telephone, statut: "confirme", identifiant: a.identifiant });
    expect(apres.find((p) => p.id === refuse.id)?.statut).toBe("refuse");
    expect(await db.$count(clovesPaiements, eq(clovesPaiements.editionId, e.id))).toBe(1);
    expect(await db.$count(clovesExclusions)).toBe(2);
    expect(await affinites(autre.id)).toEqual([2, 1, 1, 1, 2, 1]);
    expect((await participantsDe(autre.id)).every((p) => p.purgeLe === null && p.dateNaissance !== null)).toBe(true);
  });
  it("une seule fois : un second passage ne change rien (relevé compris, jamais remplacé par des zéros)", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    await remplir(e);
    await purgerEdition(e.id);
    const dates = (await participantsDe(e.id)).map((p) => p.purgeLe);
    const releve = await releveDe(e.id);
    expect(releve).toMatchObject({ matching: { matchs: 1 }, duos: 1 });
    expect(await purgerEdition(e.id)).toBe(0);
    expect((await participantsDe(e.id)).map((p) => p.purgeLe)).toEqual(dates);
    expect(await releveDe(e.id)).toEqual(releve);
  });
  it("moins de 90 jours après le rendez-vous : refusé, rien n'est supprimé ni figé", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(89) });
    await remplir(e);
    await expect(purgerEdition(e.id)).rejects.toThrow("Les données d’une édition ne se purgent que 90 jours après son rendez-vous.");
    expect(await affinites(e.id)).toEqual([2, 1, 1, 1, 2, 1]);
    expect(await releveDe(e.id)).toBeNull();
  });
  it("duos pas encore figés (tâche des résultats en échec) : figés avant la purge, comptés dans le relevé", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    const a = await creerParticipantCloves(db, e.id);
    const b = await creerParticipantCloves(db, e.id, { genre: "homme" });
    await db.insert(clovesChoixFinaux).values([{ participantId: a.id, editionId: e.id, cibleId: b.id }, { participantId: b.id, editionId: e.id, cibleId: a.id }]);
    expect(await purgerEdition(e.id)).toBe(2);
    expect(await releveDe(e.id)).toMatchObject({ duos: 1 });
    expect(await affinites(e.id)).toEqual([0, 0, 0, 0, 0, 0]);
  });
  it("édition absente : erreur affichable", async () => {
    await expect(purgerEdition(999_999)).rejects.toThrow("Cette édition n’existe plus.");
  });
});

it("tâche périodique : purge à J+90, même une édition archivée ; pas avant", async () => {
  const vieille = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
  const recente = await creerEditionCloves(db, { statut: "archivee", ...passee(60) });
  await remplir(vieille);
  await remplir(recente);
  expect(await avancerEditionsCloves(new Date())).toContain("purge");
  expect((await affinites(vieille.id))[2]).toBe(0);
  expect((await affinites(recente.id))[2]).toBe(1);
  expect(await releveDe(vieille.id)).toMatchObject({ matching: { matchs: 1 }, duos: 1 });
  expect(await releveDe(recente.id)).toBeNull();
});
