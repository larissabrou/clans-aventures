import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import { formaterIdentifiant } from "@/lib/cloves/regles";
import { clovesEditions, clovesPaiements, clovesParticipants, clovesTachesFaites, messages } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails, passerelle de paiement, Meta et envoi d'e-mails : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/paiement/gateway", async (original) => ({
  ...(await original<typeof import("@/lib/paiement/gateway")>()),
  statutPaiement: vi.fn(),
}));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { statutPaiement } = await import("@/lib/paiement/gateway");
const { signalerAMeta } = await import("@/lib/meta-conversions");
const { envoyerEmail } = await import("@/lib/email");
const { formaterDateHeure } = await import("@/lib/membres");
const { confirmerPaiementCloves, enregistrerPaiementCloves } = await import("@/lib/cloves/paiements");
const { relancerPaiementsClovesEnAttente, suivrePaiementCloves } = await import("@/lib/paiement/suivi-cloves");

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
  vi.mocked(programmerNotification).mockReset();
  vi.mocked(statutPaiement).mockReset();
  vi.mocked(signalerAMeta).mockReset();
  vi.mocked(envoyerEmail).mockReset();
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
const participant = async (id: string) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];

describe("confirmerPaiementCloves", () => {
  it("confirme : identifiant CLV-NNN, e-mail avec l'identifiant", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    expect(await confirmerPaiementCloves(reference, 25000)).toEqual({ resultat: "confirme", participantId: p.id });
    const apres = await participant(p.id);
    expect(apres.statut).toBe("confirme");
    expect(apres.identifiant).toMatch(/^CLV-\d{3}$/);
    expect(apres.identifiant).not.toBe("CLV-000");
    expect(apres.confirmeLe).not.toBeNull();
    expect((await paiementDe(reference)).statut).toBe("reussi");
    expect(vi.mocked(programmerNotification).mock.calls).toEqual([
      [
        expect.objectContaining({
          modele: "cloves-confirme",
          email: p.email,
          prenom: p.prenom,
          identifiant: apres.identifiant,
          reference,
        }),
      ],
    ]);
  });

  it("membre : e-mail seulement, rien dans sa boîte de messages CLANS", async () => {
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    await confirmerPaiementCloves(await lancer((await valide({ telephone: "2250707070707" })).id));
    expect(await db.select().from(messages).where(eq(messages.membreId, membre.id))).toHaveLength(0);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  it("l'identifiant est tiré parmi les numéros libres de l'édition", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { identifiant: "CLV-999" });
    await db.insert(clovesParticipants).values(
      Array.from({ length: 998 }, (_, i) => ({
        editionId: edition.id,
        prenom: "X",
        nom: "Y",
        email: `x${i}@example.com`,
        telephone: `22501${String(i).padStart(8, "0")}`,
        genre: "homme" as const,
        statut: "confirme" as const,
        identifiant: formaterIdentifiant(i + 1),
        reglementAccepteLe: new Date(),
      })),
    );
    const p = await valide();
    await confirmerPaiementCloves(await lancer(p.id));
    expect((await participant(p.id)).identifiant).toBe("CLV-999");
  });

  it("deux confirmations simultanées du même paiement : un identifiant, un e-mail", async () => {
    const reference = await lancer((await valide()).id);
    const resultats = await Promise.all([confirmerPaiementCloves(reference), confirmerPaiementCloves(reference)]);
    expect(resultats.map((r) => r.resultat).sort()).toEqual(["confirme", "deja_confirme"]);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  it("deux participants confirmés en même temps : identifiants différents", async () => {
    const [a, b] = [await valide(), await valide({ genre: "homme" })];
    await Promise.all([confirmerPaiementCloves(await lancer(a.id)), confirmerPaiementCloves(await lancer(b.id))]);
    expect((await participant(a.id)).identifiant).not.toBe((await participant(b.id)).identifiant);
  });

  it("montant reçu insuffisant : montant_incorrect, participant toujours validé", async () => {
    const p = await valide();
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await confirmerPaiementCloves(await lancer(p.id), 500)).toEqual({ resultat: "montant_incorrect" });
    expect((await participant(p.id)).statut).toBe("valide");
    erreurs.mockRestore();
  });

  it("référence inconnue : introuvable", async () => {
    expect(await confirmerPaiementCloves("CLANS-CLV-INCONNU")).toEqual({ resultat: "introuvable" });
  });

  it("complet entre-temps : réussi à rembourser, sans identifiant, e-mail ni Meta ; rejouable", async () => {
    await changerEdition({ placesFemmes: 1 });
    const p = await valide();
    const reference = await lancer(p.id);
    await creerParticipantCloves(db, edition.id); // une autre femme confirmée entre-temps
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    expect(await paiementDe(reference)).toMatchObject({
      statut: "reussi",
      aRembourser: true,
      motifRemboursement: "Complet pour les femmes",
    });
    expect(await participant(p.id)).toMatchObject({ statut: "valide", identifiant: null });
    expect(programmerNotification).not.toHaveBeenCalled();
    expect(signalerAMeta).not.toHaveBeenCalled();
    expect(erreurs).toHaveBeenCalledWith(expect.stringContaining("à rembourser"), expect.anything());
    expect((await confirmerPaiementCloves(reference)).resultat).toBe("a_rembourser");
    erreurs.mockRestore();
  });

  it.each(["exclu", "annule"] as const)(
    "participant %s avant l'ouverture de la sélection : à rembourser",
    async (statut) => {
      const p = await valide();
      const reference = await lancer(p.id);
      await db.update(clovesParticipants).set({ statut, annuleLe: new Date() }).where(eq(clovesParticipants.id, p.id));
      const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await confirmerPaiementCloves(reference)).resultat).toBe("a_rembourser");
      expect((await paiementDe(reference)).motifRemboursement).toBe("Participant exclu ou annulé");
      erreurs.mockRestore();
    },
  );

  it("lancé avant l'ouverture de la sélection, confirmé après la clôture automatique : accepté", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(10) }).where(eq(clovesPaiements.reference, reference));
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(5) });
    // Passage de la tâche périodique qui annule les inscriptions non réglées.
    await db.insert(clovesTachesFaites).values({ editionId: edition.id, cle: "annulation_non_payes", faiteLe: ilYA(3) });
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: ilYA(2) }).where(eq(clovesParticipants.id, p.id));
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "confirme", participantId: p.id });
    expect(await participant(p.id)).toMatchObject({ statut: "confirme", annuleLe: null });
    const { identifiant } = await participant(p.id);
    expect(identifiant).toMatch(/^CLV-\d{3}$/);
    // Confirmation complète : e-mail avec l'identifiant et événement Meta, comme une confirmation ordinaire.
    expect(programmerNotification).toHaveBeenCalledWith(
      expect.objectContaining({ modele: "cloves-confirme", identifiant }),
    );
    // L'e-mail de sélection n'est pas encore parti (clé absente) : la tâche l'enverra, à ce confirmé compris.
    expect(programmerNotification).toHaveBeenCalledTimes(1);
    expect(signalerAMeta).toHaveBeenCalledTimes(1);
  });

  /** Paiement lancé avant l'ouverture, inscription annulée par la clôture automatique, `cles` notées faites. */
  async function annuleParLaCloture(cles: string[], calendrier: Partial<typeof clovesEditions.$inferInsert> = {}) {
    const p = await valide();
    const reference = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(10) }).where(eq(clovesPaiements.reference, reference));
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(5), ...calendrier });
    for (const cle of cles) await db.insert(clovesTachesFaites).values({ editionId: edition.id, cle, faiteLe: ilYA(3) });
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: ilYA(2) }).where(eq(clovesParticipants.id, p.id));
    return { p, reference };
  }

  it("confirmé pendant la sélection, après le passage de l'e-mail d'ouverture : il le reçoit aussi (spec 5.9)", async () => {
    const { p, reference } = await annuleParLaCloture(["annulation_non_payes", "email_selection"]);
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "confirme", participantId: p.id });
    expect(vi.mocked(programmerNotification).mock.calls.map(([t]) => t)).toEqual([
      expect.objectContaining({ modele: "cloves-confirme", email: p.email }),
      {
        modele: "cloves-phase",
        etape: "selection",
        email: p.email,
        prenom: p.prenom,
        titre: edition.titre,
        dateLimite: formaterDateHeure(edition.matchsRevelesLe),
      },
    ]);
    // Confirmation rejouée (webhook puis relecture) : rien de plus.
    expect((await confirmerPaiementCloves(reference)).resultat).toBe("deja_confirme");
    expect(programmerNotification).toHaveBeenCalledTimes(2);
  });

  it("confirmé après la révélation des matchs : pas d'e-mail de sélection périmé", async () => {
    const { p, reference } = await annuleParLaCloture(["annulation_non_payes", "email_selection"], {
      matchsRevelesLe: ilYA(1),
    });
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "confirme", participantId: p.id });
    expect(vi.mocked(programmerNotification).mock.calls.map(([t]) => t.modele)).toEqual(["cloves-confirme"]);
  });

  it("e-mail de sélection en échec : la participation reste confirmée", async () => {
    const { p, reference } = await annuleParLaCloture(["annulation_non_payes", "email_selection"]);
    vi.mocked(programmerNotification)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("file indisponible"));
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "confirme", participantId: p.id });
    expect((await participant(p.id)).statut).toBe("confirme");
    expect(programmerNotification).toHaveBeenCalledTimes(2);
    expect(erreurs).toHaveBeenCalledWith(expect.stringContaining("sélection ouverte"), expect.anything());
    expect(signalerAMeta).toHaveBeenCalledTimes(1);
    erreurs.mockRestore();
  });

  it("lancé avant l'ouverture de la sélection, annulé par l'équipe avant le passage de la clôture automatique : à rembourser", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(10) }).where(eq(clovesPaiements.reference, reference));
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(5) });
    // Annulation décidée par l'équipe après l'ouverture, puis passage de la tâche périodique : la ligne
    // existe, mais l'annulation la précède, elle n'est donc pas celle de la clôture automatique.
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: ilYA(4) }).where(eq(clovesParticipants.id, p.id));
    await db.insert(clovesTachesFaites).values({ editionId: edition.id, cle: "annulation_non_payes", faiteLe: ilYA(3) });
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    expect((await paiementDe(reference)).motifRemboursement).toBe("Participant exclu ou annulé");
    expect(await participant(p.id)).toMatchObject({ statut: "annule", identifiant: null });
    expect(programmerNotification).not.toHaveBeenCalled();
    erreurs.mockRestore();
  });

  it("place confirmée annulée par l'équipe après la clôture automatique, second paiement lancé avant l'ouverture : à rembourser, identifiant inchangé", async () => {
    const p = await valide();
    const premier = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, premier));
    const second = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(10) }).where(eq(clovesPaiements.reference, second));
    await confirmerPaiementCloves(premier);
    const { identifiant } = await participant(p.id);
    expect(identifiant).toMatch(/^CLV-\d{3}$/);
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(5) });
    await db.insert(clovesTachesFaites).values({ editionId: edition.id, cle: "annulation_non_payes", faiteLe: ilYA(3) });
    // Annulation par l'équipe après le passage de la tâche : la personne garde son identifiant.
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: ilYA(2) }).where(eq(clovesParticipants.id, p.id));
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await confirmerPaiementCloves(second)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    expect((await paiementDe(second)).motifRemboursement).toBe("Participant exclu ou annulé");
    expect(await participant(p.id)).toMatchObject({ statut: "annule", identifiant });
    expect(programmerNotification).toHaveBeenCalledTimes(1); // celui de la première confirmation seulement
    erreurs.mockRestore();
  });

  it("lancé avant l'ouverture de la sélection, annulé par l'équipe avant la clôture automatique : à rembourser", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(10) }).where(eq(clovesPaiements.reference, reference));
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(5) });
    // Annulation décidée par l'équipe après l'ouverture, avant le passage de la tâche périodique.
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: ilYA(2) }).where(eq(clovesParticipants.id, p.id));
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    expect((await paiementDe(reference)).motifRemboursement).toBe("Participant exclu ou annulé");
    expect(await participant(p.id)).toMatchObject({ statut: "annule", identifiant: null });
    expect(programmerNotification).not.toHaveBeenCalled();
    erreurs.mockRestore();
  });

  it("second paiement réussi d'un participant déjà confirmé : à rembourser, identifiant inchangé", async () => {
    const p = await valide();
    const premier = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, premier));
    const second = await lancer(p.id);
    await confirmerPaiementCloves(premier);
    const identifiant = (await participant(p.id)).identifiant;
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await confirmerPaiementCloves(second)).resultat).toBe("a_rembourser");
    expect((await paiementDe(second)).motifRemboursement).toBe("Participation déjà réglée");
    expect((await participant(p.id)).identifiant).toBe(identifiant);
    erreurs.mockRestore();
  });

  it("Meta : Purchase neutre avec seulement l'identifiant externe", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    await confirmerPaiementCloves(reference);
    expect(signalerAMeta).toHaveBeenCalledWith({
      nom: "Purchase",
      idEvenement: `paiement-${reference}`,
      chemin: "/cloves",
      personne: { idExterne: p.id },
      montant: 25000,
      contenu: "Expérience CLANS",
    });
  });
});

it("e-mail cloves-confirme : identifiant et bouton vers l'espace", async () => {
  const { envoyerNotification } = await import("@/lib/notifications");
  await envoyerNotification({
    modele: "cloves-confirme",
    email: "awa@example.com",
    prenom: "Awa",
    identifiant: "CLV-027",
    titre: "Édition février 2027",
    date: "13 février 2027 — 18:00",
    reference: "CLANS-CLV-X",
  });
  const [{ sujet, html }] = vi.mocked(envoyerEmail).mock.calls[0];
  expect(sujet).toBe("CLOVES : ta participation est confirmée");
  expect(html).toContain("CLV-027");
  expect(html).toContain("/cloves/espace");
});

describe("suivrePaiementCloves", () => {
  const succes = { status: "SUCCESS", amount: 25000, is_terminal: true };

  it("SUCCESS : payé et participation confirmée", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    expect(await suivrePaiementCloves(reference)).toEqual({ etat: "paye" });
    expect((await participant(p.id)).statut).toBe("confirme");
  });

  it("SUCCESS mais complet : échec affiché avec la référence et le remboursement", async () => {
    await changerEdition({ placesFemmes: 1 });
    const reference = await lancer((await valide()).id);
    await creerParticipantCloves(db, edition.id);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    const suivi = await suivrePaiementCloves(reference);
    expect(suivi.etat).toBe("echoue");
    expect(suivi.etat === "echoue" && suivi.message).toContain(reference);
    expect(suivi.etat === "echoue" && suivi.message).toContain("remboursé");
    expect(suivi.etat === "echoue" && suivi.message).toContain("n’a pas pu être confirmée");
  });

  it("SUCCESS d'un second paiement, le premier confirmé entre-temps : participation déjà réglée, second remboursé", async () => {
    const p = await valide();
    // Premier paiement resté en attente plus de DELAI_RESERVATION_MINUTES : un second peut être lancé.
    const premier = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, premier));
    const second = await lancer(p.id);
    await confirmerPaiementCloves(premier); // relecture automatique du premier
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    const suivi = await suivrePaiementCloves(second);
    expect(suivi.etat).toBe("echoue");
    expect(suivi.etat === "echoue" && suivi.message).toContain("déjà réglée");
    expect(suivi.etat === "echoue" && suivi.message).toContain(second);
    expect(suivi.etat === "echoue" && suivi.message).not.toContain("n’a pas pu être confirmée");
    expect((await participant(p.id)).statut).toBe("confirme");
    erreurs.mockRestore();
  });

  it("FAILED encore en cours de traitement : toujours en attente", async () => {
    const reference = await lancer((await valide()).id);
    vi.mocked(statutPaiement).mockResolvedValue({ status: "FAILED", message: "Transaction en cours de traitement" });
    expect(await suivrePaiementCloves(reference)).toEqual({ etat: "en_attente" });
  });

  it("CANCELLED : échec et paiement annulé", async () => {
    const reference = await lancer((await valide()).id);
    vi.mocked(statutPaiement).mockResolvedValue({ status: "CANCELLED", is_terminal: true, message: "Annulé" });
    expect((await suivrePaiementCloves(reference)).etat).toBe("echoue");
    expect((await paiementDe(reference)).statut).toBe("annule");
  });
});

describe("relancerPaiementsClovesEnAttente", () => {
  it("relit les paiements en attente de moins de 24 h seulement", async () => {
    const recent = await lancer((await valide()).id);
    const ancien = await lancer((await valide({ genre: "homme" })).id);
    await db
      .update(clovesPaiements)
      .set({ creeLe: new Date(Date.now() - 25 * 3600_000) })
      .where(eq(clovesPaiements.reference, ancien));
    vi.mocked(statutPaiement).mockResolvedValue({ status: "SUCCESS", amount: 25000, is_terminal: true });
    expect(await relancerPaiementsClovesEnAttente()).toBe(1);
    expect(statutPaiement).toHaveBeenCalledWith(recent);
    expect(statutPaiement).not.toHaveBeenCalledWith(ancien);
  });

  it("une erreur de la passerelle n'arrête pas la relecture des autres paiements", async () => {
    await lancer((await valide()).id);
    await lancer((await valide({ genre: "homme" })).id);
    vi.mocked(statutPaiement)
      .mockRejectedValueOnce(new Error("passerelle injoignable"))
      .mockResolvedValueOnce({ status: "SUCCESS", amount: 25000, is_terminal: true });
    const avertissements = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await relancerPaiementsClovesEnAttente()).toBe(2);
    avertissements.mockRestore();
    // Les deux paiements sont relus, et le second est confirmé malgré l'erreur sur le premier (l'ordre de
    // relecture n'est pas fixé : on compare les statuts sans savoir lequel a reçu l'erreur).
    expect(statutPaiement).toHaveBeenCalledTimes(2);
    const statuts = (await db.select({ statut: clovesPaiements.statut }).from(clovesPaiements))
      .map((l) => l.statut)
      .sort();
    expect(statuts).toEqual(["en_attente", "reussi"]);
  });
});
