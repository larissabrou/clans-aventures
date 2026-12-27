import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesPaiements, clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { formaterDateHeure } = await import("@/lib/membres");
const { annulerParticipant, listeInscriptions, refuserParticipant, validerParticipant } = await import(
  "@/lib/cloves/participants"
);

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

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
const enAttente = { statut: "en_attente", identifiant: null } as const;
const lire = async (id: string) => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];

describe("validerParticipant", () => {
  it("valide une inscription en attente et envoie le lien de paiement", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await validerParticipant(p.id);
    const apres = await lire(p.id);
    expect(apres.statut).toBe("valide");
    expect(apres.valideLe).toBeInstanceOf(Date);
    expect(programmerNotification).toHaveBeenCalledWith({ modele: "cloves-valide", email: p.email, prenom: p.prenom, titre: e.titre,
      dateLimite: formaterDateHeure(e.selectionOuverteLe) });
  });
  it("reste possible après la fin des inscriptions, avant l'ouverture de la sélection", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-1) });
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await validerParticipant(p.id);
    expect((await lire(p.id)).statut).toBe("valide");
  });
  it("est refusée une fois la sélection ouverte", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-2), selectionOuverteLe: dans(-1) });
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await expect(validerParticipant(p.id)).rejects.toThrow(/sélection/);
    expect((await lire(p.id)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
  });
  it("est refusée sur une édition qui n'est plus publiée, même avant l'ouverture de la sélection", async () => {
    // Archivée parce qu'une autre a été publiée : aucun paiement n'y est plus accepté (phase 2).
    const e = await creerEditionCloves(db, { statut: "archivee" });
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await expect(validerParticipant(p.id)).rejects.toThrow(/publiée/);
    expect((await lire(p.id)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
  });
  it("ne valide qu'une inscription en attente", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "refuse" });
    await expect(validerParticipant(p.id)).rejects.toThrow(/en attente/);
  });
  it("deux validations simultanées (double clic) n'envoient qu'un email", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    const resultats = await Promise.allSettled([validerParticipant(p.id), validerParticipant(p.id)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });
  it("signale une inscription disparue", async () => {
    await expect(validerParticipant(crypto.randomUUID())).rejects.toThrow(/n’existe plus/);
    await expect(refuserParticipant(crypto.randomUUID(), null)).rejects.toThrow(/n’existe plus/);
    await expect(annulerParticipant(crypto.randomUUID())).rejects.toThrow(/n’existe plus/);
  });
});

describe("refuserParticipant", () => {
  it("enregistre le motif et l'écrit à la personne", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await refuserParticipant(p.id, "Profil incomplet");
    expect(await lire(p.id)).toMatchObject({ statut: "refuse", motifRefus: "Profil incomplet" });
    expect(programmerNotification).toHaveBeenCalledWith({ modele: "cloves-refuse", email: p.email, prenom: p.prenom, titre: e.titre, motif: "Profil incomplet" });
  });
  it("sans motif", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await refuserParticipant(p.id, null);
    expect(vi.mocked(programmerNotification).mock.calls[0][0]).toMatchObject({ modele: "cloves-refuse", motif: null });
  });
  it("motif nettoyé comme un texte saisi : ni caractère nul (erreur de la base), ni contrôles bidirectionnels ; vide à l'affichage, pas de motif", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await refuserParticipant(p.id, " Profil\u0000 ‮incomplet‬\r\n ");
    expect(await lire(p.id)).toMatchObject({ statut: "refuse", motifRefus: "Profil incomplet" });
    expect(vi.mocked(programmerNotification).mock.calls[0][0]).toMatchObject({ motif: "Profil incomplet" });
    const q = await creerParticipantCloves(db, e.id, enAttente);
    await refuserParticipant(q.id, "​‮\u0000");
    expect(await lire(q.id)).toMatchObject({ statut: "refuse", motifRefus: null });
  });
  it("ne refuse qu'une inscription en attente", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide" });
    await expect(refuserParticipant(p.id, null)).rejects.toThrow(/en attente/);
  });
});

describe("annulerParticipant", () => {
  it("annule une place confirmée, sans email", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id);
    await annulerParticipant(p.id);
    const apres = await lire(p.id);
    expect(apres.statut).toBe("annule");
    expect(apres.annuleLe).toBeInstanceOf(Date);
    expect(programmerNotification).not.toHaveBeenCalled();
  });
  it("place payée : son paiement réussi est signalé à rembourser ; en attente ou déjà remboursé : inchangé", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id);
    const paiement = (reference: string, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
      db.insert(clovesPaiements).values({
        reference,
        participantId: p.id,
        editionId: e.id,
        montant: 25000,
        tarif: "non_membre",
        devise: "XOF",
        operateur: "orange",
        pays: "CI",
        telephoneDebite: "2250101010101",
        statut: "reussi",
        ...valeurs,
      });
    await paiement("CLANS-CLV-PAYE");
    await paiement("CLANS-CLV-ATTENTE", { statut: "en_attente" });
    await paiement("CLANS-CLV-REMBOURSE", { motifRemboursement: "Participation déjà réglée" });
    const journal = vi.spyOn(console, "info").mockImplementation(() => {});

    await annulerParticipant(p.id);

    journal.mockRestore();
    const paiements = await db.select().from(clovesPaiements).orderBy(clovesPaiements.reference);
    const etats = paiements.map(({ reference, aRembourser, motifRemboursement }) => ({
      reference,
      aRembourser,
      motifRemboursement,
    }));
    expect(etats).toEqual([
      { reference: "CLANS-CLV-ATTENTE", aRembourser: false, motifRemboursement: null },
      { reference: "CLANS-CLV-PAYE", aRembourser: true, motifRemboursement: "Participant exclu ou annulé" },
      { reference: "CLANS-CLV-REMBOURSE", aRembourser: false, motifRemboursement: "Participation déjà réglée" },
    ]);
  });

  it("refuse d'annuler une inscription refusée", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "refuse" });
    await expect(annulerParticipant(p.id)).rejects.toThrow(/annulée/);
  });
});

describe("listeInscriptions", () => {
  it("montre l'identité et l'âge au rendez-vous, jamais l'identifiant CLV", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { identifiant: "CLV-027" });
    const lignes = await listeInscriptions(e.id, {});
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({ prenom: "Awa", nom: "Koné", statut: "confirme", age: 30 });
    expect(lignes[0]).not.toHaveProperty("identifiant");
    expect(JSON.stringify(lignes)).not.toContain("CLV-027");
  });
  it("filtre par statut et par genre, dans l'ordre d'inscription", async () => {
    const e = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "brouillon" });
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Awa", creeLe: dans(-3) });
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Yao", genre: "homme", creeLe: dans(-2) });
    await creerParticipantCloves(db, e.id, { prenom: "Koffi", genre: "homme", creeLe: dans(-1) });
    await creerParticipantCloves(db, autre.id, { ...enAttente, prenom: "Ali", genre: "homme" });
    expect((await listeInscriptions(e.id, { statut: "en_attente" })).map((l) => l.prenom)).toEqual(["Awa", "Yao"]);
    expect((await listeInscriptions(e.id, { statut: "en_attente", genre: "homme" })).map((l) => l.prenom)).toEqual(["Yao"]);
  });
});
