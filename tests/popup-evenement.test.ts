import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerSortie } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));

const { prochainEvenement } = await import("@/components/popup-evenement/popup-prochain-evenement");

let db: BaseDeTest;
let fermer: () => Promise<void>;
beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);

describe("prochainEvenement (popup de l'accueil)", () => {
  it("rien à annoncer : pas de popup", async () => {
    expect(await prochainEvenement(new Date())).toBeNull();
  });

  it("sortie publique seule : lien direct vers la sortie", async () => {
    const sortie = await creerSortie(db, { titre: "Camping à Assinie", date: dans(20) });
    expect(await prochainEvenement(new Date())).toMatchObject({
      titre: "Camping à Assinie",
      href: `/sorties?sortie=${sortie.id}`,
      surtitre: "Prochaine sortie",
    });
  });

  it("CLOVES en inscriptions et sortie : la plus proche par date", async () => {
    await creerEditionCloves(db); // rendez-vous dans 50 jours
    await creerSortie(db, { titre: "Camping à Assinie", date: dans(20) });
    expect((await prochainEvenement(new Date()))?.titre).toBe("Camping à Assinie");
    await viderBase(db);
    await creerEditionCloves(db, { titre: "CLOVES février" });
    await creerSortie(db, { titre: "Rando", date: dans(80) });
    expect(await prochainEvenement(new Date())).toMatchObject({ titre: "CLOVES février", href: "/cloves" });
  });

  it("CLOVES hors inscriptions (pas encore ouvertes, ou brouillon) : pas proposée", async () => {
    await creerEditionCloves(db, { inscriptionsOuvertesLe: dans(5) });
    expect(await prochainEvenement(new Date())).toBeNull();
    await viderBase(db);
    await creerEditionCloves(db, { statut: "brouillon" });
    expect(await prochainEvenement(new Date())).toBeNull();
  });
});
