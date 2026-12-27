import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { administrateurs } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { creerAdministrateur, ErreurAdministrateur } = await import("@/lib/administrateurs");
const { participeACloves } = await import("@/lib/cloves/participants");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  vi.mocked(programmerNotification).mockReset();
});

const HEURE = 3_600_000;
const JOUR = 24 * HEURE;
const ilYA = (ms: number) => new Date(Date.now() - ms);
/** Calendrier d'une édition dont le rendez-vous a commencé il y a `depuis` ms (heure de fin non fixée). */
const rendezVousDepuis = (depuis: number) => ({
  inscriptionsFermeesLe: ilYA(depuis + 30 * JOUR),
  selectionOuverteLe: ilYA(depuis + 25 * JOUR),
  matchsRevelesLe: ilYA(depuis + 15 * JOUR),
  choixFinalOuvertLe: ilYA(depuis + 10 * JOUR),
  choixFinalFermeLe: ilYA(depuis + 7 * JOUR),
  rendezVousLe: ilYA(depuis),
});
const REFUS = "Cette adresse email participe à une édition CLOVES en cours : le compte pourra être créé après son rendez-vous.";
const creer = (email: string) => creerAdministrateur({ prenom: "Awa", nom: "Koné", email, role: "admin" });
const comptes = () => db.select({ email: administrateurs.email }).from(administrateurs);

describe("creerAdministrateur : participant d'une édition CLOVES en cours (spec 5.11)", () => {
  it.each(["en_attente", "valide", "confirme", "exclu"] as const)(
    "participant %s : compte refusé (adresse en casse différente), rien créé ni envoyé",
    async (statut) => {
      const edition = await creerEditionCloves(db);
      await creerParticipantCloves(db, edition.id, { email: "awa.kone@example.com", statut });
      const refus = await creer("Awa.Kone@Example.com").catch((erreur: unknown) => erreur);
      expect(refus).toBeInstanceOf(ErreurAdministrateur);
      expect((refus as Error).message).toBe(REFUS);
      expect(await comptes()).toEqual([]);
      expect(programmerNotification).not.toHaveBeenCalled();
    },
  );

  it("participation rattachée à la fiche membre de cette adresse (inscrite sous une autre) : refusé", async () => {
    const edition = await creerEditionCloves(db);
    const membre = await creerMembre(db, { email: "Olly.Angba@example.com" });
    await creerParticipantCloves(db, edition.id, { email: "ancienne@example.com", membreId: membre.id });
    expect(await participeACloves("olly.angba@example.com")).toBe(true);
    await expect(creer("olly.angba@example.com")).rejects.toThrow(REFUS);
  });

  it("édition archivée dont le rendez-vous n'est pas fini (fin par défaut : 6 h après le début) : refusé", async () => {
    const edition = await creerEditionCloves(db, { ...rendezVousDepuis(5 * HEURE), statut: "archivee" });
    await creerParticipantCloves(db, edition.id, { email: "awa.kone@example.com" });
    await expect(creer("awa.kone@example.com")).rejects.toThrow(REFUS);
  });

  it.each(["refuse", "annule"] as const)("inscription %s : compte créé", async (statut) => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id, { email: "awa.kone@example.com", statut, identifiant: null });
    await creer("awa.kone@example.com");
    expect(await comptes()).toEqual([{ email: "awa.kone@example.com" }]);
  });

  it("rendez-vous fini (heure de fin passée, ou 6 h après le début) : compte créé", async () => {
    const finie = await creerEditionCloves(db, { ...rendezVousDepuis(2 * HEURE), finLe: ilYA(HEURE), statut: "archivee" });
    const sansFin = await creerEditionCloves(db, { ...rendezVousDepuis(7 * HEURE), titre: "Édition mars 2027" });
    await creerParticipantCloves(db, finie.id, { email: "awa.kone@example.com" });
    await creerParticipantCloves(db, sansFin.id, { email: "awa.kone@example.com" });
    await creer("awa.kone@example.com");
    expect(await comptes()).toEqual([{ email: "awa.kone@example.com" }]);
  });

  it("participant d'une autre adresse : sans effet", async () => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id, { email: "yao@example.com" });
    await creer("awa.kone@example.com");
    expect(await comptes()).toEqual([{ email: "awa.kone@example.com" }]);
  });
});
