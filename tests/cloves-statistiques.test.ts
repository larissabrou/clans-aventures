import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));

const { statistiquesEdition, statistiquesProfils } = await import("@/lib/cloves/statistiques");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

describe("statistiquesEdition", () => {
  it("compte places, payés, validés et en attente par genre ; matchs à 0 avant la phase 3", async () => {
    const e = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "brouillon" });
    const sansId = { identifiant: null } as const;
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id, { genre: "homme" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "valide" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "en_attente", genre: "homme" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "en_attente" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "refuse" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "annule", genre: "homme" });
    await creerParticipantCloves(db, autre.id);
    expect(await statistiquesEdition(e.id)).toEqual({
      places: { femmes: 20, hommes: 20, total: 40 },
      confirmes: { femmes: 2, hommes: 1, total: 3 },
      valides: { femmes: 3, hommes: 1, total: 4 },
      enAttente: { femmes: 1, hommes: 1, total: 2 },
      remplissage: 8,
      matchs: 0,
      aRembourser: 0,
      signalementsEnAttente: 0,
    });
  });
  it("remplissage à 0 pour une édition sans place (jamais de division par zéro)", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 0, placesHommes: 0 });
    expect((await statistiquesEdition(e.id)).remplissage).toBe(0);
  });
  it("édition absente : erreur affichable", async () => {
    await expect(statistiquesEdition(999_999)).rejects.toThrow("Cette édition n’existe plus.");
  });
});

describe("statistiquesProfils", () => {
  /** AAAA-MM-JJ : `annees` ans tout juste le jour du rendez-vous. */
  const neLe = (rdv: Date, annees: number) => {
    const d = new Date(rdv);
    d.setUTCFullYear(d.getUTCFullYear() - annees);
    return d.toISOString().slice(0, 10);
  };
  it("genres, tranches d'âge au rendez-vous et intérêts des confirmés, sans identité", async () => {
    const e = await creerEditionCloves(db); // 25–45 ans
    await creerParticipantCloves(db, e.id, { dateNaissance: neLe(e.rendezVousLe, 25), interets: ["Danse", "Musique", "Voyages"] });
    await creerParticipantCloves(db, e.id, { dateNaissance: neLe(e.rendezVousLe, 29), interets: ["Danse", "Lecture", "Sport"] });
    await creerParticipantCloves(db, e.id, { genre: "homme", dateNaissance: neLe(e.rendezVousLe, 45), interets: ["Danse", "Sport", "Cinéma"] });
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "valide", identifiant: null, dateNaissance: neLe(e.rendezVousLe, 31) });
    const stats = await statistiquesProfils(e.id);
    expect(stats.genres).toEqual({ femmes: 2, hommes: 1, total: 3 });
    expect(stats.ages).toEqual([
      { tranche: "25–29 ans", femmes: 2, hommes: 0 }, { tranche: "30–34 ans", femmes: 0, hommes: 0 },
      { tranche: "35–39 ans", femmes: 0, hommes: 0 }, { tranche: "40–45 ans", femmes: 0, hommes: 1 },
    ]);
    expect(stats.interets).toHaveLength(12);
    expect(stats.interets.slice(0, 2)).toEqual([
      { interet: "Danse", femmes: 2, hommes: 1, total: 3 }, { interet: "Sport", femmes: 1, hommes: 1, total: 2 },
    ]);
    expect(JSON.stringify(stats)).not.toMatch(/CLV-|@example\.com|Koné/);
  });
  it("âge hors bornes rangé dans la première ou la dernière tranche ; intérêt en double ou retiré de la liste", async () => {
    // Insertion directe : les bornes d'âge d'une édition peuvent changer après les inscriptions.
    const e = await creerEditionCloves(db); // 25–45 ans
    await creerParticipantCloves(db, e.id, {
      dateNaissance: neLe(e.rendezVousLe, 22),
      interets: ["Danse", "Danse", "Ancien intérêt"],
    });
    await creerParticipantCloves(db, e.id, { genre: "homme", dateNaissance: neLe(e.rendezVousLe, 50), interets: ["Cinéma"] });
    const stats = await statistiquesProfils(e.id);
    expect(stats.genres).toEqual({ femmes: 1, hommes: 1, total: 2 });
    expect(stats.ages[0]).toEqual({ tranche: "25–29 ans", femmes: 1, hommes: 0 });
    expect(stats.ages.at(-1)).toEqual({ tranche: "40–45 ans", femmes: 0, hommes: 1 });
    expect(stats.interets).toHaveLength(12);
    expect(stats.interets).toContainEqual({ interet: "Danse", femmes: 1, hommes: 0, total: 1 });
    expect(stats.interets.map((i) => i.interet)).not.toContain("Ancien intérêt");
    // Danse une fois, Cinéma une fois : rien d'autre n'est compté.
    expect(stats.interets.reduce((somme, i) => somme + i.total, 0)).toBe(2);
  });
  it("plage de moins de 5 ans : une seule tranche, de l'âge minimum à l'âge maximum", async () => {
    const e = await creerEditionCloves(db, { ageMin: 30, ageMax: 32 });
    expect((await statistiquesProfils(e.id)).ages).toEqual([{ tranche: "30–32 ans", femmes: 0, hommes: 0 }]);
    await creerParticipantCloves(db, e.id, { dateNaissance: neLe(e.rendezVousLe, 34) });
    expect((await statistiquesProfils(e.id)).ages).toEqual([{ tranche: "30–32 ans", femmes: 1, hommes: 0 }]);
  });
});

it("statistiquesProfils : participant purgé (date de naissance effacée) ignoré, sans erreur (Review Focus 6)", async () => {
  const e = await creerEditionCloves(db);
  await creerParticipantCloves(db, e.id, { interets: ["Danse", "Musique", "Voyages"] });
  await creerParticipantCloves(db, e.id, { genre: "homme", dateNaissance: null, interets: [], presentation: null, purgeLe: new Date() });
  const stats = await statistiquesProfils(e.id);
  expect(stats.genres).toEqual({ femmes: 1, hommes: 0, total: 1 });
  expect(stats.ages.reduce((n, t) => n + t.femmes + t.hommes, 0)).toBe(1);
  expect(stats.interets.find((i) => i.interet === "Danse")).toEqual({ interet: "Danse", femmes: 1, hommes: 0, total: 1 });
});
