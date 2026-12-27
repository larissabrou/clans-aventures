import { pageinspect } from "@electric-sql/pglite/contrib/pageinspect";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import { clovesEditions, clovesParticipants, clovesSelections, type StatutParticipant } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));

const { basculerSelection, profilsVisibles } = await import("@/lib/cloves/profils");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  // pageinspect : lit dans l'en-tête d'une ligne la force du dernier verrou de ligne posé (voir verrouDe).
  ({ db, fermer } = await creerBaseDeTest({ extensions: { pageinspect } }));
  await db.execute(sql`create extension pageinspect`);
  base.db = db;
});
afterAll(() => fermer());

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const AVANT_SELECTION = { inscriptionsFermeesLe: dans(20), selectionOuverteLe: dans(25), matchsRevelesLe: dans(35),
  choixFinalOuvertLe: dans(40), choixFinalFermeLe: dans(43), rendezVousLe: dans(50) };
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
/**
 * Drapeaux de l'en-tête de la ligne de `p` (pageinspect). Un verrou de ligne y reste inscrit après la fin de sa
 * transaction : HEAP_XMAX_EXCL_LOCK pour FOR NO KEY UPDATE, avec HEAP_KEYS_UPDATED en plus pour FOR UPDATE,
 * HEAP_XMAX_KEYSHR_LOCK pour FOR KEY SHARE (contrôle de clé étrangère).
 */
async function verrouDe(p: ParticipantCloves): Promise<string[]> {
  const { rows } = await db.execute<{ raw_flags: string[] }>(sql`
    select f.raw_flags
    from cloves_participants c,
      heap_page_items(get_raw_page('cloves_participants', (c.ctid::text::point)[0]::int)) h,
      heap_tuple_infomask_flags(h.t_infomask, h.t_infomask2) f
    where c.id = ${p.id} and h.lp = (c.ctid::text::point)[1]::int`);
  return rows[0].raw_flags;
}

describe("profilsVisibles", () => {
  it("profils confirmés de l'autre genre de mon édition, en vue anonyme", async () => {
    const moi = await femme();
    const lui = await homme({ prenom: "Yao", nom: "Kouassi", interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche." });
    await femme();
    await homme({ statut: "exclu" });
    await homme({ statut: "annule" });
    await homme({ statut: "valide", identifiant: null });
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { genre: "homme" });
    const profils = await profilsVisibles(connecte(moi));
    expect(profils).toEqual([{ identifiant: lui.identifiant, age: 30, interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche.", selectionne: false }]);
    for (const valeur of [lui.id, "Yao", "Kouassi", lui.email, lui.telephone]) {
      expect(JSON.stringify(profils)).not.toContain(valeur);
    }
  });
  it("selectionne ne reflète que mes propres choix", async () => {
    const moi = await femme();
    const [choisi, quiMeChoisit] = await hommes(2);
    await choisir(moi, choisi);
    await choisir(quiMeChoisit, moi);
    const etat = Object.fromEntries((await profilsVisibles(connecte(moi))).map((p) => [p.identifiant, p.selectionne]));
    expect(etat).toEqual({ [choisi.identifiant!]: true, [quiMeChoisit.identifiant!]: false });
  });
  it.each(["exclu", "annule"] as const)("profil choisi puis %s : il disparaît", async (statut) => {
    const moi = await femme();
    const [choisi, autre] = await hommes(2);
    await choisir(moi, choisi);
    await changerStatut(choisi, statut);
    expect((await profilsVisibles(connecte(moi))).map((p) => p.identifiant)).toEqual([autre.identifiant]);
  });
  it("avant l'ouverture de la sélection : aucun profil", async () => {
    await changerEdition(AVANT_SELECTION);
    const moi = await femme();
    await homme();
    expect(await profilsVisibles(connecte(moi))).toEqual([]);
  });
  it("après la révélation des matchs : toujours lisibles", async () => {
    await changerEdition(EN_ECHANGES);
    const moi = await femme();
    await homme();
    expect(await profilsVisibles(connecte(moi))).toHaveLength(1);
  });
  it.each(["valide", "exclu", "annule"] as const)("participant %s : aucun profil (Review Focus 4)", async (statut) => {
    const moi = await femme({ statut });
    await homme();
    expect(await profilsVisibles(connecte(moi))).toEqual([]);
  });
  it("ordre mélangé, stable pour un participant, propre à chacun", async () => {
    const [a, b] = [await femme(), await femme()];
    await hommes(10);
    const ordre = async (p: ParticipantCloves) =>
      (await profilsVisibles(connecte(p))).map((profil) => profil.identifiant);
    expect(await ordre(a)).toEqual(await ordre(a));
    expect(await ordre(a)).not.toEqual(await ordre(b));
  });
});

describe("basculerSelection", () => {
  const choixDe = (p: ParticipantCloves) => db.select().from(clovesSelections).where(eq(clovesSelections.auteurId, p.id));
  const coeur = (p: ParticipantCloves, cible: ParticipantCloves | string) =>
    basculerSelection(connecte(p), typeof cible === "string" ? cible : cible.identifiant!);

  it("choisit puis retire un profil compatible", async () => {
    const [moi, lui] = [await femme(), await homme()];
    expect(await coeur(moi, lui)).toEqual({ selectionne: true, total: 1 });
    expect(await choixDe(moi)).toMatchObject([{ editionId: edition.id, cibleId: lui.id }]);
    expect(await coeur(moi, lui)).toEqual({ selectionne: false, total: 0 });
    expect(await choixDe(moi)).toEqual([]);
  });
  it("au plus 5 choix : le sixième est refusé, de nouveau possible après un retrait", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    for (const h of liste.slice(0, 5)) await coeur(moi, h);
    await expect(coeur(moi, liste[5])).rejects.toThrow("Limite atteinte (5 / 5) : retire un cœur pour en choisir un autre.");
    await coeur(moi, liste[0]);
    expect(await coeur(moi, liste[5])).toEqual({ selectionne: true, total: 5 });
  });
  it("la limite est celle de l'édition", async () => {
    await changerEdition({ selectionsMax: 1 });
    const moi = await femme();
    const [a, b] = await hommes(2);
    await coeur(moi, a);
    await expect(coeur(moi, b)).rejects.toThrow("Limite atteinte (1 / 1)");
  });
  it.each([["avant l'ouverture", AVANT_SELECTION], ["après la révélation des matchs", EN_ECHANGES]])(
    "%s : refusé, les choix restent figés", async (_, calendrier) => {
      const [moi, lui, autre] = [await femme(), await homme(), await homme()];
      await choisir(moi, lui);
      await changerEdition(calendrier);
      for (const cible of [lui, autre]) {
        await expect(coeur(moi, cible)).rejects.toThrow("La sélection des profils n’est pas ouverte en ce moment.");
      }
      expect(await choixDe(moi)).toHaveLength(1);
    });
  it("profil incompatible ou indisponible : refusé", async () => {
    const moi = await femme();
    for (const cible of [await femme(), await homme({ statut: "exclu" }), await homme({ statut: "valide" }), moi, "CLV-998"]) {
      await expect(coeur(moi, cible)).rejects.toThrow("Ce profil n’est plus disponible.");
    }
    expect(await choixDe(moi)).toEqual([]);
  });
  it("même identifiant dans une autre édition : seul le profil de mon édition compte (Review Focus 2)", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { genre: "homme", identifiant: "CLV-500" });
    const moi = await femme();
    await expect(coeur(moi, "CLV-500")).rejects.toThrow("Ce profil n’est plus disponible.");
    const ici = await homme({ identifiant: "CLV-500" });
    await coeur(moi, "CLV-500");
    expect((await choixDe(moi)).map((c) => c.cibleId)).toEqual([ici.id]);
  });
  it("statut relu en base : exclu après l'ouverture de la page, choix refusé (Review Focus 4)", async () => {
    const [moi, lui] = [await femme(), await homme()];
    const session = connecte(moi);
    await changerStatut(moi, "exclu");
    await expect(basculerSelection(session, lui.identifiant!))
      .rejects.toThrow("Ta participation doit être confirmée pour choisir des profils.");
  });
  it("un choix vers un profil devenu indisponible ne compte plus dans la limite (Review Focus 1)", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    for (const h of liste.slice(0, 5)) await coeur(moi, h);
    await changerStatut(liste[0], "annule");
    expect(await coeur(moi, liste[5])).toEqual({ selectionne: true, total: 5 });
    expect((await profilsVisibles(connecte(moi))).filter((p) => p.selectionne)).toHaveLength(5);
  });
  it("deux choix simultanés à 4 / 5 : un seul passe (Review Focus 5)", async () => {
    // Sous PGlite, les transactions passent de toute façon l'une après l'autre : seul le verrou garantit ce
    // comportement en production.
    const moi = await femme();
    const liste = await hommes(6);
    for (const h of liste.slice(0, 4)) await coeur(moi, h);
    const resultats = await Promise.allSettled([coeur(moi, liste[4]), coeur(moi, liste[5])]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await choixDe(moi)).toHaveLength(5);
  });
  it("verrou FOR NO KEY UPDATE sur ma ligne : pas d'interblocage entre deux cœurs croisés simultanés", async () => {
    // Le cœur moi → lui contrôle la clé étrangère cible_id par un FOR KEY SHARE sur la ligne de lui. Avec FOR UPDATE
    // sur sa propre ligne, deux cœurs croisés simultanés (moi → lui, lui → moi) s'attendraient l'un l'autre et
    // PostgreSQL en annulerait un (40P01). FOR NO KEY UPDATE ne bloque pas FOR KEY SHARE, mais se bloque lui-même :
    // deux cœurs du même participant restent sérialisés. PGlite n'exécutant qu'une transaction à la fois,
    // la course ne s'y reproduit pas : on lit la force des verrous laissés dans l'en-tête des lignes.
    const [moi, lui] = [await femme(), await homme()];
    await coeur(moi, lui);
    const [mien, sien] = [await verrouDe(moi), await verrouDe(lui)];
    expect(mien).toEqual(expect.arrayContaining(["HEAP_XMAX_LOCK_ONLY", "HEAP_XMAX_EXCL_LOCK"]));
    expect(mien).not.toContain("HEAP_KEYS_UPDATED"); // posé par FOR UPDATE
    expect(sien).toEqual(expect.arrayContaining(["HEAP_XMAX_LOCK_ONLY", "HEAP_XMAX_KEYSHR_LOCK"]));
  });
});
