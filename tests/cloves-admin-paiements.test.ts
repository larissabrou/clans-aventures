import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesPaiements } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));

const { confirmerPaiementCloves, listePaiementsCloves, marquerPaiementClovesRembourse } = await import(
  "@/lib/cloves/paiements"
);
const { ErreurCloves } = await import("@/lib/cloves/editions");
const { statistiquesEdition } = await import("@/lib/cloves/statistiques");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

let n = 0;
/** Paiement inséré directement (réussi, tarif non-membre, sauf indication contraire). */
const paiement = (participantId: string, editionId: number, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
  db
    .insert(clovesPaiements)
    .values({
      reference: `CLANS-CLV-T${++n}`,
      participantId,
      editionId,
      montant: 25000,
      tarif: "non_membre",
      devise: "XOF",
      operateur: "orange",
      pays: "CI",
      telephoneDebite: "2250101010101",
      statut: "reussi",
      ...valeurs,
    })
    .returning()
    .then(([l]) => l);

describe("listePaiementsCloves", () => {
  it("liste les paiements avec l'identité réelle et le tarif, sans identifiant CLV", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-027" });
    await paiement(p.id, edition.id);
    const [ligne] = await listePaiementsCloves(edition.id);
    expect(ligne).toMatchObject({
      tarif: "non_membre",
      statut: "reussi",
      montant: 25000,
      aRembourser: false,
      identifiant: null,
      participant: { prenom: p.prenom, nom: p.nom, email: p.email, telephone: p.telephone, genre: "femme" },
    });
    expect(JSON.stringify(await listePaiementsCloves(edition.id))).not.toContain("CLV-027");
  });

  it("paiement à rembourser : identifiant CLV visible avec l'identité et le motif", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-027" });
    await paiement(p.id, edition.id, { aRembourser: true, motifRemboursement: "Participation déjà réglée" });
    expect((await listePaiementsCloves(edition.id))[0]).toMatchObject({
      identifiant: "CLV-027",
      motifRemboursement: "Participation déjà réglée",
      participant: { email: p.email },
    });
  });

  it("n'inclut pas les paiements d'une autre édition", async () => {
    const [a, b] = [await creerEditionCloves(db), await creerEditionCloves(db, { statut: "archivee" })];
    await paiement((await creerParticipantCloves(db, b.id)).id, b.id);
    expect(await listePaiementsCloves(a.id)).toEqual([]);
  });

  it("du plus récent au plus ancien", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null });
    const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const ancien = await paiement(p.id, edition.id, { statut: "echoue", creeLe: ilYA(30) });
    const recent = await paiement(p.id, edition.id, { statut: "en_attente", creeLe: ilYA(1) });
    const milieu = await paiement(p.id, edition.id, { statut: "annule", creeLe: ilYA(10) });
    expect((await listePaiementsCloves(edition.id)).map((l) => l.reference)).toEqual([
      recent.reference,
      milieu.reference,
      ancien.reference,
    ]);
  });
});

describe("statistiquesEdition : paiements", () => {
  it("statistiquesEdition : payées par genre et paiements à rembourser", async () => {
    const edition = await creerEditionCloves(db);
    const femme = await creerParticipantCloves(db, edition.id);
    const homme = await creerParticipantCloves(db, edition.id, { genre: "homme", statut: "valide", identifiant: null });
    await paiement(femme.id, edition.id);
    await paiement(homme.id, edition.id, { aRembourser: true, motifRemboursement: "Complet pour les hommes" });
    await paiement(homme.id, edition.id, { statut: "en_attente" });
    expect(await statistiquesEdition(edition.id)).toMatchObject({
      confirmes: { femmes: 1, hommes: 0, total: 1 },
      aRembourser: 1,
    });
  });

  it("à rembourser : seulement les paiements de cette édition", async () => {
    const [a, b] = [await creerEditionCloves(db), await creerEditionCloves(db, { statut: "archivee" })];
    const p = await creerParticipantCloves(db, b.id);
    await paiement(p.id, b.id, { aRembourser: true, motifRemboursement: "Participation déjà réglée" });
    expect((await statistiquesEdition(a.id)).aRembourser).toBe(0);
    expect((await statistiquesEdition(b.id)).aRembourser).toBe(1);
  });
});

describe("marquerPaiementClovesRembourse", () => {
  it("remboursé à la main : quitte « à rembourser » et le compteur, motif gardé, CLV de nouveau caché", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-027" });
    const { reference } = await paiement(p.id, edition.id, {
      aRembourser: true,
      motifRemboursement: "Participation déjà réglée",
    });

    await marquerPaiementClovesRembourse(reference);

    const [ligne] = await listePaiementsCloves(edition.id);
    expect(ligne).toMatchObject({ aRembourser: false, motifRemboursement: "Participation déjà réglée", identifiant: null });
    expect((await statistiquesEdition(edition.id)).aRembourser).toBe(0);
    // Une confirmation rejouée ne le dit jamais « payé ».
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    // Déjà noté remboursé : erreur affichable, rien ne change.
    await expect(marquerPaiementClovesRembourse(reference)).rejects.toThrow(ErreurCloves);
  });

  it("paiement ordinaire, en attente ou inconnu : refusé, rien ne change", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id);
    const ordinaire = await paiement(p.id, edition.id);
    const enAttente = await paiement(p.id, edition.id, { statut: "en_attente", aRembourser: true });
    for (const reference of [ordinaire.reference, enAttente.reference, "CLANS-CLV-INCONNU"]) {
      await expect(marquerPaiementClovesRembourse(reference)).rejects.toThrow(
        "Ce paiement n’est plus à rembourser : recharge la page.",
      );
    }
    expect((await listePaiementsCloves(edition.id)).map((l) => l.aRembourser).sort()).toEqual([false, true]);
  });
});
