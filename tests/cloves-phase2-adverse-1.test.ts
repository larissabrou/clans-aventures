import { createHash, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import { formaterIdentifiant, URL_PAIEMENT_CLOVES } from "@/lib/cloves/regles";
import { clovesEditions, clovesPaiements, clovesParticipants, clovesTachesFaites, membres } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Tests adverses de la phase 2 de CLOVES : paiement d'une participation. Tarif calculé au lancement, montant
// minimum de la passerelle, double clic et lancements simultanés, dernière place disputée, webhook (signature,
// rejeu, aiguillage CLANS-ADH- / CLANS-EVT- / CLANS-CLV-), confirmation idempotente, confirmation après une
// annulation ou après l'ouverture de la sélection, identifiant CLV, relecture périodique, annulation automatique
// et événement Meta neutre. Un test qui échoue ici décrit un comportement faux du code de src.

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : participant connecté
// simulé (session membre ou session CLOVES).
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails et envoi d'e-mails : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
// Meta : l'envoi est simulé, la mise en forme (donneesEvenementMeta) reste réelle.
vi.mock("@/lib/meta-conversions", async (original) => ({
  ...(await original<typeof import("@/lib/meta-conversions")>()),
  signalerAMeta: vi.fn(),
}));
// Passerelle simulée ; signatureValide reste réelle (signature du webhook mise à l'épreuve).
vi.mock("@/lib/paiement/gateway", async (original) => ({
  ...(await original<typeof import("@/lib/paiement/gateway")>()),
  creerPayin: vi.fn(),
  statutPaiement: vi.fn(),
}));
// connection() n'existe que pendant une vraie requête Next.js.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => {},
}));
// Circuits des adhésions et des sorties : seulement pour vérifier l'aiguillage du webhook et du travailleur.
vi.mock("@/lib/paiement/suivi", () => ({ suivrePaiement: vi.fn(async () => ({ etat: "en_attente" })) }));
vi.mock("@/lib/paiement/suivi-sorties", () => ({
  suivrePaiementSortie: vi.fn(async () => ({ etat: "en_attente" })),
  relancerPaiementsSortiesEnAttente: vi.fn(async () => 0),
}));
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  participantConnecte: vi.fn(async () => base.participant),
}));
// pg-boss simulé : on relève les planifications et les travailleurs déclarés par jobs.ts (module réel chargé à part).
const pgBoss = vi.hoisted(() => ({
  planifications: new Map<string, string>(),
  travailleurs: new Map<string, (taches: unknown[]) => Promise<unknown>>(),
}));
vi.mock("pg-boss", () => ({
  PgBoss: class {
    on() {}
    async start() {}
    async createQueue() {}
    async send() {}
    async schedule(file: string, cron: string) {
      pgBoss.planifications.set(file, cron);
    }
    async work(file: string, travail: (taches: unknown[]) => Promise<unknown>) {
      pgBoss.travailleurs.set(file, travail);
    }
  },
}));

const { programmerNotification } = await import("@/lib/jobs");
const { creerPayin, statutPaiement, MONTANT_MINIMUM } = await import("@/lib/paiement/gateway");
const { signalerAMeta, donneesEvenementMeta } = await import("@/lib/meta-conversions");
const { suivrePaiement } = await import("@/lib/paiement/suivi");
const { suivrePaiementSortie, relancerPaiementsSortiesEnAttente } = await import("@/lib/paiement/suivi-sorties");
const { participantConnecte } = await import("@/lib/cloves/sessions");
const { ErreurCloves } = await import("@/lib/cloves/editions");
const { annulerParticipant } = await import("@/lib/cloves/participants");
const { confirmerPaiementCloves, enregistrerPaiementCloves, listePaiementsCloves, marquerPaiementClovesEchoue } =
  await import("@/lib/cloves/paiements");
const { relancerPaiementsClovesEnAttente } = await import("@/lib/paiement/suivi-cloves");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { POST: lancerRoute } = await import("@/app/api/cloves/paiement/route");
const { GET: relire } = await import("@/app/api/cloves/paiement/[reference]/route");
const { POST: webhook } = await import("@/app/webhooks/payment/route");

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
  base.participant = null;
  vi.mocked(programmerNotification).mockReset();
  vi.mocked(creerPayin).mockReset();
  vi.mocked(statutPaiement).mockReset();
  vi.mocked(signalerAMeta).mockReset();
  vi.mocked(suivrePaiement).mockReset();
  vi.mocked(suivrePaiementSortie).mockReset();
  vi.mocked(relancerPaiementsSortiesEnAttente).mockReset();
  vi.mocked(participantConnecte).mockReset();
  // Sans secret et hors production, signatureValide accepte le webhook (comme en développement).
  vi.stubEnv("PAYMENT_GATEWAY_WEBHOOK_SECRET", "");
  // Journaux attendus (payin, paiement à rembourser, relecture) : muets, mais lisibles par les tests.
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  edition = await creerEditionCloves(db); // publiée, 20/20, 15 000 / 25 000 FCFA, sélection dans 25 j
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

let compteur = 0;
/** Lance un paiement de test pour ce participant (sans passer par la route) ; renvoie sa référence. */
async function lancer(participantId: string) {
  compteur += 1;
  const reference = `CLANS-CLV-ADV${compteur}`;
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
const vieillir = (reference: string, minutes: number) =>
  db.update(clovesPaiements).set({ creeLe: ilYA(minutes) }).where(eq(clovesPaiements.reference, reference));
const paiementDe = async (reference: string) =>
  (await db.select().from(clovesPaiements).where(eq(clovesPaiements.reference, reference)))[0];
const participant = async (id: string) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];
const succes = { status: "SUCCESS", amount: 25000, is_terminal: true };
const modelesEnvoyes = () => vi.mocked(programmerNotification).mock.calls.map(([tache]) => tache.modele);
const sha256 = (valeur: string) => createHash("sha256").update(valeur).digest("hex");

// Routes
const moyen = { pays: "CI", operateur: "orange", telephonePaiement: "0101010101" };
const requete = (corps: unknown) =>
  new Request("http://localhost/api/cloves/paiement", { method: "POST", body: JSON.stringify(corps) });
const relireRef = (reference: string) =>
  relire(new Request("http://localhost"), { params: Promise.resolve({ reference }) });
const appelWebhook = (corps: unknown, entetes: Record<string, string> = {}) =>
  webhook(
    new Request("http://localhost/webhooks/payment", {
      method: "POST",
      body: typeof corps === "string" ? corps : JSON.stringify(corps),
      headers: entetes,
    }),
  );
/** Participante validée connectée à son espace CLOVES. */
const connecte = async (valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}) => {
  const p = await valide(valeurs);
  base.participant = { ...p, edition };
  return p;
};

describe("Tarif calculé au lancement du paiement", () => {
  it("membre inscrit depuis son espace puis suspendu avant de régler : tarif non-membre", async () => {
    const membre = await creerMembre(db, { email: "awa.kone@example.com" });
    const p = await valide({ membreId: membre.id, email: "awa.kone@example.com", telephone: membre.telephone });
    await db.update(membres).set({ statut: "suspendu" }).where(eq(membres.id, membre.id));

    const reference = await lancer(p.id);

    expect(await paiementDe(reference)).toMatchObject({ tarif: "non_membre", montant: 25000 });
  });

  it("non-membre devenu membre (même adresse, casse différente) entre l'inscription et le paiement : tarif membre et fiche rattachée", async () => {
    const p = await valide({ email: "awa.kone@example.com", membreId: null });
    const membre = await creerMembre(db, { email: "AWA.Kone@Example.COM" });

    const reference = await lancer(p.id);

    expect(await paiementDe(reference)).toMatchObject({ tarif: "membre", montant: 15000 });
    expect((await participant(p.id)).membreId).toBe(membre.id);
  });

  it("adhésion remplie mais pas encore payée (membre en attente) : tarif non-membre, aucune fiche rattachée", async () => {
    const p = await valide({ email: "awa.kone@example.com", membreId: null });
    await creerMembre(db, { email: "awa.kone@example.com", statut: "en_attente" });

    const reference = await lancer(p.id);

    expect(await paiementDe(reference)).toMatchObject({ tarif: "non_membre", montant: 25000 });
    expect((await participant(p.id)).membreId).toBeNull();
  });

  it("tarif figé au lancement : devenu membre après le lancement, la confirmation garde le montant non-membre", async () => {
    const p = await valide({ telephone: "2250708091011", membreId: null });
    const reference = await lancer(p.id);
    await creerMembre(db, { telephone: "2250708091011" });

    expect(await confirmerPaiementCloves(reference, 25000)).toEqual({ resultat: "confirme", participantId: p.id });
    expect(await paiementDe(reference)).toMatchObject({ tarif: "non_membre", montant: 25000, aRembourser: false });
  });

  it("premier essai échoué au tarif non-membre, adhésion entre-temps : le nouvel essai est au tarif membre", async () => {
    const p = await valide({ telephone: "2250708091011", membreId: null });
    const premier = await lancer(p.id);
    await marquerPaiementClovesEchoue(premier, "echoue");
    const membre = await creerMembre(db, { telephone: "2250708091011" });

    const second = await lancer(p.id);

    expect(await paiementDe(second)).toMatchObject({ tarif: "membre", montant: 15000 });
    expect((await participant(p.id)).membreId).toBe(membre.id);
  });

  it("membre suspendu pendant son paiement au tarif membre : la confirmation reste acceptée au montant du lancement", async () => {
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    const p = await valide({ telephone: "2250707070707" });
    const reference = await lancer(p.id);
    await db.update(membres).set({ statut: "suspendu" }).where(eq(membres.id, membre.id));

    expect(await confirmerPaiementCloves(reference, 15000)).toEqual({ resultat: "confirme", participantId: p.id });
    expect(await paiementDe(reference)).toMatchObject({ tarif: "membre", montant: 15000 });
  });

  it("le corps de la requête ne choisit ni le participant, ni le montant, ni le tarif, ni la référence", async () => {
    const autre = await valide({ genre: "homme" });
    const p = await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });

    const reponse = await lancerRoute(
      requete({
        ...moyen,
        participantId: autre.id,
        participant_id: autre.id,
        montant: 1,
        amount: 1,
        tarif: "membre",
        reference: "CLANS-CLV-CHOISIE",
      }),
    );

    expect(reponse.status).toBe(200);
    const payin = vi.mocked(creerPayin).mock.calls[0][0];
    expect(payin.amount).toBe(25000);
    expect(payin.order_id).not.toBe("CLANS-CLV-CHOISIE");
    const lignes = await db.select().from(clovesPaiements);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({ participantId: p.id, montant: 25000, tarif: "non_membre" });
  });
});

describe("Montant minimum de la passerelle", () => {
  it("prix égal au minimum de la passerelle : payin accepté à ce montant exact", async () => {
    await changerEdition({ prixMembre: MONTANT_MINIMUM, prixNonMembre: MONTANT_MINIMUM });
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });

    expect((await lancerRoute(requete(moyen))).status).toBe(200);
    expect(vi.mocked(creerPayin).mock.calls[0][0].amount).toBe(MONTANT_MINIMUM);
  });

  it("prix enregistré sous le minimum de la passerelle (minimum relevé après la création de l'édition) : aucun payin sous ce minimum", async () => {
    await changerEdition({ prixMembre: MONTANT_MINIMUM - 100, prixNonMembre: MONTANT_MINIMUM - 1 });
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });

    await lancerRoute(requete(moyen));

    const montants = vi.mocked(creerPayin).mock.calls.map(([payin]) => payin.amount);
    expect(montants.filter((montant) => montant < MONTANT_MINIMUM)).toEqual([]);
  });
});

describe("Double clic et paiements lancés en parallèle", () => {
  it("double clic : deux lancements simultanés du même participant, un seul payin, l'autre refusé (409)", async () => {
    const p = await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });

    const reponses = await Promise.all([lancerRoute(requete(moyen)), lancerRoute(requete(moyen))]);

    expect(reponses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await reponses.find((r) => r.status === 409)!.json()).toEqual({
      statut: "error",
      message: "Un paiement est déjà en cours : valide-le sur ton téléphone ou attends quelques minutes.",
    });
    expect(creerPayin).toHaveBeenCalledTimes(1);
    expect(await db.select().from(clovesPaiements).where(eq(clovesPaiements.participantId, p.id))).toHaveLength(1);
  });

  it("deux participantes, une seule place : lancements simultanés par la route, un seul payin, l'autre « Complet pour les femmes. »", async () => {
    await changerEdition({ placesFemmes: 1 });
    const [a, b] = [await valide(), await valide()];
    vi.mocked(participantConnecte)
      .mockResolvedValueOnce({ ...a, edition })
      .mockResolvedValueOnce({ ...b, edition });
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });

    const reponses = await Promise.all([lancerRoute(requete(moyen)), lancerRoute(requete(moyen))]);

    expect(reponses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await reponses.find((r) => r.status === 409)!.json()).message).toBe("Complet pour les femmes.");
    expect(creerPayin).toHaveBeenCalledTimes(1);
    expect(await db.select().from(clovesPaiements)).toHaveLength(1);
  });

  it("passerelle injoignable au premier essai : le paiement échoué ne bloque ni la place ni un nouvel essai", async () => {
    await changerEdition({ placesFemmes: 1 });
    await connecte();
    vi.mocked(creerPayin).mockRejectedValueOnce(new Error("Paiement indisponible."));
    expect((await lancerRoute(requete(moyen))).status).toBe(502);

    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const reponse = await lancerRoute(requete(moyen));

    expect(reponse.status).toBe(200);
    expect((await reponse.json()).statut).toBe("pending");
  });

  it("payé tout de suite alors que la dernière place vient d'être prise : jamais « payé », paiement à rembourser", async () => {
    await changerEdition({ placesFemmes: 1 });
    const a = await valide();
    const refA = await lancer(a.id);
    await vieillir(refA, 16); // réservation expirée : une autre peut lancer
    const b = await connecte();
    // La confirmation de A arrive pendant que la passerelle traite le paiement de B.
    vi.mocked(creerPayin).mockImplementation(async () => {
      await confirmerPaiementCloves(refA);
      return { success: true, status: "SUCCESS" };
    });

    const corps = await (await lancerRoute(requete(moyen))).json();

    expect(corps.statut).not.toBe("paid");
    const [paiementB] = await db.select().from(clovesPaiements).where(eq(clovesPaiements.participantId, b.id));
    expect(paiementB).toMatchObject({ statut: "reussi", aRembourser: true, motifRemboursement: "Complet pour les femmes" });
    expect(await participant(b.id)).toMatchObject({ statut: "valide", identifiant: null });
  });
});

describe("Dernière place d'un genre disputée par deux paiements confirmés", () => {
  /** Deux participantes, une place : A a lancé il y a 16 min (réservation expirée), B ensuite. */
  async function deuxPourUnePlace() {
    await changerEdition({ placesFemmes: 1 });
    const [a, b] = [await valide(), await valide()];
    const refA = await lancer(a.id);
    await vieillir(refA, 16);
    const refB = await lancer(b.id);
    return { a, b, refA, refB };
  }

  it("deux webhooks de succès en même temps : une confirmation avec identifiant, l'autre à rembourser (complet)", async () => {
    const { a, b, refA, refB } = await deuxPourUnePlace();
    vi.mocked(statutPaiement).mockResolvedValue(succes);

    const corps = await Promise.all([refA, refB].map(async (ref) => (await appelWebhook({ order_id: ref })).json()));

    expect(corps.map((c) => c.etat).sort()).toEqual(["echoue", "paye"]);
    const apres = [await participant(a.id), await participant(b.id)];
    expect(apres.map((x) => x.statut).sort()).toEqual(["confirme", "valide"]);
    const gagnante = apres.find((x) => x.statut === "confirme")!;
    const perdante = apres.find((x) => x.statut === "valide")!;
    expect(gagnante.identifiant).toMatch(/^CLV-\d{3}$/);
    expect(perdante.identifiant).toBeNull();
    const paiements = await db.select().from(clovesPaiements);
    expect(paiements.map((x) => x.statut)).toEqual(["reussi", "reussi"]);
    expect(paiements.filter((x) => x.aRembourser)).toEqual([
      expect.objectContaining({ participantId: perdante.id, motifRemboursement: "Complet pour les femmes" }),
    ]);
    expect(modelesEnvoyes()).toEqual(["cloves-confirme"]);
    expect(signalerAMeta).toHaveBeenCalledTimes(1);
  });

  it("la perdante ne peut ni relancer un paiement ni être confirmée par un rejeu du webhook", async () => {
    const { b, refA, refB } = await deuxPourUnePlace();
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    await appelWebhook({ order_id: refA });
    await appelWebhook({ order_id: refB });

    expect(await (await appelWebhook({ order_id: refB })).json()).toMatchObject({ etat: "echoue" });
    expect(await participant(b.id)).toMatchObject({ statut: "valide", identifiant: null });
    await expect(lancer(b.id)).rejects.toThrow("Complet pour les femmes.");
    expect(modelesEnvoyes()).toEqual(["cloves-confirme"]);
  });

  it("le complet est compté par genre : la dernière place femme prise, un homme payé est confirmé", async () => {
    await changerEdition({ placesFemmes: 1, placesHommes: 1 });
    const femme = await valide();
    const homme = await valide({ genre: "homme" });
    const [refF, refH] = [await lancer(femme.id), await lancer(homme.id)];

    await Promise.all([confirmerPaiementCloves(refF), confirmerPaiementCloves(refH)]);

    expect((await participant(femme.id)).statut).toBe("confirme");
    expect((await participant(homme.id)).statut).toBe("confirme");
  });
});

describe("Webhook : signature, rejeu et aiguillage", () => {
  const SECRET = "secret-webhook-de-test";
  const signer = (corps: string) => createHmac("sha256", SECRET).update(corps).digest("hex");

  it("signature absente, vide, fausse ou en majuscules : 401, la passerelle n'est pas interrogée, la base ne bouge pas", async () => {
    vi.stubEnv("PAYMENT_GATEWAY_WEBHOOK_SECRET", SECRET);
    const reference = await lancer((await valide()).id);
    const corps = JSON.stringify({ order_id: reference, status: "SUCCESS", amount: 25000 });

    for (const signature of [undefined, "", "00", signer(corps).toUpperCase(), signer(`${corps} `)]) {
      const reponse = await appelWebhook(corps, signature === undefined ? {} : { "x-gateway-signature": signature });
      expect(reponse.status).toBe(401);
    }

    expect(statutPaiement).not.toHaveBeenCalled();
    expect(await paiementDe(reference)).toMatchObject({ statut: "en_attente", derniereReponse: null });
  });

  it("signature valide d'un autre corps (order_id remplacé) : 401", async () => {
    vi.stubEnv("PAYMENT_GATEWAY_WEBHOOK_SECRET", SECRET);
    const [r1, r2] = [await lancer((await valide()).id), await lancer((await valide({ genre: "homme" })).id)];
    const signatureDeR1 = signer(JSON.stringify({ order_id: r1 }));

    const reponse = await appelWebhook(JSON.stringify({ order_id: r2 }), { "x-gateway-signature": signatureDeR1 });

    expect(reponse.status).toBe(401);
    expect(statutPaiement).not.toHaveBeenCalled();
  });

  it("signature valide : la participation est confirmée après relecture auprès de la passerelle", async () => {
    vi.stubEnv("PAYMENT_GATEWAY_WEBHOOK_SECRET", SECRET);
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    const corps = JSON.stringify({ order_id: reference });

    const reponse = await appelWebhook(corps, { "x-gateway-signature": signer(corps) });

    expect(await reponse.json()).toEqual({ received: true, found: true, etat: "paye" });
    expect(statutPaiement).toHaveBeenCalledWith(reference);
    expect((await participant(p.id)).statut).toBe("confirme");
  });

  it("production sans secret configuré : tout webhook est refusé", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PAYMENT_GATEWAY_WEBHOOK_SECRET", "");
    const reference = await lancer((await valide()).id);

    expect((await appelWebhook({ order_id: reference })).status).toBe(401);
    expect(statutPaiement).not.toHaveBeenCalled();
  });

  it("webhook rejoué trois fois après la confirmation : même réponse, un seul identifiant, un seul e-mail, un seul Meta", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);

    await appelWebhook({ order_id: reference });
    const { identifiant } = await participant(p.id);
    for (let i = 0; i < 3; i += 1) {
      expect(await (await appelWebhook({ order_id: reference })).json()).toEqual({
        received: true,
        found: true,
        etat: "paye",
      });
    }

    expect((await participant(p.id)).identifiant).toBe(identifiant);
    expect(modelesEnvoyes()).toEqual(["cloves-confirme"]);
    expect(signalerAMeta).toHaveBeenCalledTimes(1);
  });

  it("webhook falsifié annonçant un succès alors que la passerelle dit « en cours » : rien n'est confirmé", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue({ status: "PENDING" });

    const reponse = await appelWebhook({ order_id: reference, status: "SUCCESS", amount: 25000, event: "payment.success" });

    expect(await reponse.json()).toEqual({ received: true, found: true, etat: "en_attente" });
    expect(await participant(p.id)).toMatchObject({ statut: "valide", identifiant: null });
    expect((await paiementDe(reference)).statut).toBe("en_attente");
  });

  it("aiguillage : CLANS-ADH- vers les adhésions, CLANS-EVT- vers les sorties, CLANS-CLV- vers CLOVES seulement", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);

    expect(await (await appelWebhook({ order_id: "CLANS-ADH-ABC123-XYZ" })).json()).toEqual({
      received: true,
      found: true,
      etat: "en_attente",
    });
    expect(await (await appelWebhook({ order_id: "CLANS-EVT-ABC123-XYZ" })).json()).toEqual({
      received: true,
      found: true,
      etat: "en_attente",
    });
    expect(suivrePaiement).toHaveBeenCalledWith("CLANS-ADH-ABC123-XYZ");
    expect(suivrePaiementSortie).toHaveBeenCalledWith("CLANS-EVT-ABC123-XYZ");
    expect(statutPaiement).not.toHaveBeenCalled(); // aucune de ces références n'est relue par le circuit CLOVES

    expect(await (await appelWebhook({ order_id: reference })).json()).toEqual({
      received: true,
      found: true,
      etat: "paye",
    });
    expect(suivrePaiement).toHaveBeenCalledTimes(1);
    expect(suivrePaiementSortie).toHaveBeenCalledTimes(1);
    expect((await participant(p.id)).statut).toBe("confirme");
  });

  it.each(["clans-clv-abc123-xyz", "CLANS-CLV", "CLANS-CLVABC", " CLANS-CLV-ABC123", "CLANS-XYZ-1"])(
    "référence « %s » : ignorée (found: false), aucune lecture de la passerelle",
    async (orderId) => {
      expect(await (await appelWebhook({ order_id: orderId })).json()).toEqual({ received: true, found: false });
      expect(statutPaiement).not.toHaveBeenCalled();
      expect(suivrePaiement).not.toHaveBeenCalled();
      expect(suivrePaiementSortie).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["order_id numérique", JSON.stringify({ order_id: 123 })],
    ["order_id absent", JSON.stringify({ status: "SUCCESS" })],
    ["corps null", "null"],
    ["corps tableau", JSON.stringify([{ order_id: "CLANS-CLV-X" }])],
    ["JSON invalide", "{order_id:"],
  ])("%s : 400, rien n'est lu", async (_cas, corps) => {
    expect((await appelWebhook(corps)).status).toBe(400);
    expect(statutPaiement).not.toHaveBeenCalled();
  });

  it("passerelle injoignable pendant le webhook : 503 (renvoi attendu), le paiement reste relu ensuite", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockRejectedValueOnce(new Error("passerelle injoignable")).mockResolvedValue(succes);

    expect((await appelWebhook({ order_id: reference })).status).toBe(503);
    expect((await paiementDe(reference)).statut).toBe("en_attente");

    expect(await relancerPaiementsClovesEnAttente()).toBe(1);
    expect((await participant(p.id)).statut).toBe("confirme");
  });
});

describe("Confirmation idempotente", () => {
  it("webhook, relecture de l'espace et relecture automatique en même temps : une seule confirmation", async () => {
    const p = await connecte();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);

    const [parWebhook, parEspace] = await Promise.all([
      appelWebhook({ order_id: reference }),
      relireRef(reference),
      relancerPaiementsClovesEnAttente(),
    ]);

    expect((await parWebhook.json()).etat).toBe("paye");
    expect(await parEspace.json()).toEqual({ statut: "paid", reference });
    const apres = await participant(p.id);
    expect(apres.statut).toBe("confirme");
    expect(apres.identifiant).toMatch(/^CLV-\d{3}$/);
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "deja_confirme", participantId: p.id });
    expect((await participant(p.id)).identifiant).toBe(apres.identifiant);
    expect(modelesEnvoyes()).toEqual(["cloves-confirme"]);
    expect(signalerAMeta).toHaveBeenCalledTimes(1);
  });

  it("montant insuffisant rejoué : jamais confirmé, puis confirmé quand le montant complet est annoncé", async () => {
    const p = await valide();
    const reference = await lancer(p.id);

    expect(await confirmerPaiementCloves(reference, 500)).toEqual({ resultat: "montant_incorrect" });
    expect(await confirmerPaiementCloves(reference, 24999)).toEqual({ resultat: "montant_incorrect" });
    expect(await participant(p.id)).toMatchObject({ statut: "valide", identifiant: null });
    expect((await paiementDe(reference)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
    expect(signalerAMeta).not.toHaveBeenCalled();

    expect(await confirmerPaiementCloves(reference, 25000)).toEqual({ resultat: "confirme", participantId: p.id });
  });

  it("paiement marqué échoué (payin en erreur) puis annoncé réussi par un webhook tardif : la place est confirmée", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    await marquerPaiementClovesEchoue(reference, "echoue");
    vi.mocked(statutPaiement).mockResolvedValue(succes);

    expect(await (await appelWebhook({ order_id: reference })).json()).toMatchObject({ etat: "paye" });
    expect((await participant(p.id)).statut).toBe("confirme");
    expect((await paiementDe(reference)).statut).toBe("reussi");
  });

  it("e-mail non programmé et Meta en panne : la participation reste confirmée, et le rejeu n'écrit rien de plus", async () => {
    vi.mocked(programmerNotification).mockRejectedValue(new Error("file indisponible"));
    vi.mocked(signalerAMeta).mockImplementation(() => {
      throw new Error("Meta indisponible");
    });
    const p = await valide();
    const reference = await lancer(p.id);

    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "confirme", participantId: p.id });
    expect((await participant(p.id)).identifiant).toMatch(/^CLV-\d{3}$/);
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "deja_confirme", participantId: p.id });
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });
});

describe("Paiement confirmé après une annulation ou après l'ouverture de la sélection", () => {
  /** Paiement lancé il y a 10 min, sélection ouverte il y a 5 min. */
  async function lanceAvantOuverture(p: { id: string }) {
    const reference = await lancer(p.id);
    await vieillir(reference, 10);
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(5) });
    return reference;
  }

  it("chaîne complète : lancé avant l'ouverture, clôture automatique, puis relecture automatique : place gardée puis confirmée", async () => {
    const p = await valide();
    const reference = await lanceAvantOuverture(p);

    // Défaut corrigé (revue du 27/12/2026) : un paiement encore en cours à la clôture n'annule plus la place
    // (ni e-mail « annulée » suivi d'une confirmation). L'e-mail de sélection (phase 3) part au même passage :
    // pas encore confirmée, elle ne le reçoit pas.
    expect(await avancerEditionsCloves(new Date())).toEqual(["annulation_non_payes", "email_selection"]);
    expect((await participant(p.id)).statut).toBe("valide");

    vi.mocked(statutPaiement).mockResolvedValue(succes);
    expect(await relancerPaiementsClovesEnAttente()).toBe(1);

    const apres = await participant(p.id);
    expect(apres).toMatchObject({ statut: "confirme", annuleLe: null });
    expect(apres.identifiant).toMatch(/^CLV-\d{3}$/);
    expect((await paiementDe(reference)).aRembourser).toBe(false);
    // Confirmée après le passage de l'e-mail de sélection : elle le reçoit avec sa confirmation (spec 5.9).
    expect(modelesEnvoyes()).toEqual(["cloves-confirme", "cloves-phase"]);
    expect(vi.mocked(programmerNotification).mock.calls[1][0]).toMatchObject({ etape: "selection", email: p.email });
    expect(signalerAMeta).toHaveBeenCalledTimes(1);
  });

  it("chaîne complète : annulé par l'équipe après l'ouverture, avant la clôture automatique : à rembourser, jamais rendu", async () => {
    const p = await valide();
    const reference = await lanceAvantOuverture(p);
    await annulerParticipant(p.id);
    await new Promise((fin) => setTimeout(fin, 5)); // la clôture passe ensuite

    expect(await avancerEditionsCloves(new Date())).toEqual(["annulation_non_payes", "email_selection"]);
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    await relancerPaiementsClovesEnAttente();

    expect(await paiementDe(reference)).toMatchObject({
      statut: "reussi",
      aRembourser: true,
      motifRemboursement: "Participant exclu ou annulé",
    });
    expect(await participant(p.id)).toMatchObject({ statut: "annule", identifiant: null });
    expect(programmerNotification).not.toHaveBeenCalled(); // ni « annulée » (déjà annulée), ni « confirmée »
    expect(signalerAMeta).not.toHaveBeenCalled();
  });

  it("confirmé après l'ouverture mais avant le passage de la clôture : confirmé, puis la clôture ne l'annule pas et ne lui écrit pas", async () => {
    const p = await valide();
    const reference = await lanceAvantOuverture(p);
    vi.mocked(statutPaiement).mockResolvedValue(succes);

    expect(await (await appelWebhook({ order_id: reference })).json()).toMatchObject({ etat: "paye" });
    await avancerEditionsCloves(new Date());

    expect((await participant(p.id)).statut).toBe("confirme");
    // Pas d'« inscription annulée » : seulement, comme tout confirmé, l'e-mail d'ouverture de la sélection (phase 3).
    expect(modelesEnvoyes()).toEqual(["cloves-confirme", "cloves-phase"]);
  });

  it("lancement à l'instant même de l'ouverture de la sélection : refusé ; une minute avant : accepté", async () => {
    const [p, q] = [await valide(), await valide({ genre: "homme" })];
    await changerEdition({ inscriptionsFermeesLe: ilYA(60), selectionOuverteLe: new Date(Date.now() + 60_000) });
    await expect(lancer(p.id)).resolves.toMatch(/^CLANS-CLV-/);

    await changerEdition({ selectionOuverteLe: new Date() });
    await expect(lancer(q.id)).rejects.toThrow("Les paiements sont clos pour cette édition.");
  });

  it("paiement horodaté à l'instant même de l'ouverture, participant annulé par la clôture : à rembourser (pas de relance)", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    const ouverture = ilYA(5);
    await db.update(clovesPaiements).set({ creeLe: ouverture }).where(eq(clovesPaiements.reference, reference));
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ouverture });
    await db.insert(clovesTachesFaites).values({ editionId: edition.id, cle: "annulation_non_payes", faiteLe: ilYA(3) });
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: ilYA(2) }).where(eq(clovesParticipants.id, p.id));

    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    expect(await participant(p.id)).toMatchObject({ statut: "annule", identifiant: null });
  });

  it("participant exclu : son second paiement tardif est à rembourser ; l'admin ne voit son CLV que sur cette ligne", async () => {
    const p = await valide();
    const premier = await lancer(p.id);
    await vieillir(premier, 16);
    const second = await lancer(p.id);
    await confirmerPaiementCloves(premier);
    const { identifiant } = await participant(p.id);
    await db.update(clovesParticipants).set({ statut: "exclu", exclureLe: new Date() }).where(eq(clovesParticipants.id, p.id));

    expect(await confirmerPaiementCloves(second)).toEqual({ resultat: "a_rembourser", participantId: p.id });

    expect((await paiementDe(second)).motifRemboursement).toBe("Participant exclu ou annulé");
    expect(await participant(p.id)).toMatchObject({ statut: "exclu", identifiant });
    const lignes = await listePaiementsCloves(edition.id);
    expect(lignes.find((l) => l.reference === premier)?.identifiant).toBeNull();
    expect(lignes.find((l) => l.reference === second)?.identifiant).toBe(identifiant);
  });
});

describe("Identifiant CLV", () => {
  it("quarante confirmations simultanées : quarante identifiants distincts de CLV-001 à CLV-999, tirés au hasard", async () => {
    const participants = [
      ...(await Promise.all(Array.from({ length: 20 }, () => valide()))),
      ...(await Promise.all(Array.from({ length: 20 }, () => valide({ genre: "homme" })))),
    ];
    const references: string[] = [];
    for (const p of participants) references.push(await lancer(p.id));

    const resultats = await Promise.all(references.map((r) => confirmerPaiementCloves(r)));

    expect(resultats.every((r) => r.resultat === "confirme")).toBe(true);
    const identifiants = (await db.select().from(clovesParticipants)).map((p) => p.identifiant!);
    expect(new Set(identifiants).size).toBe(40);
    for (const identifiant of identifiants) expect(identifiant).toMatch(/^CLV-(?!000)\d{3}$/);
    const numeros = identifiants.map((i) => Number(i.slice(4)));
    // Tirage au hasard parmi 999 : ni les 40 premiers numéros, ni une seule moitié de la plage.
    expect([...identifiants].sort()).not.toEqual(Array.from({ length: 40 }, (_, i) => formaterIdentifiant(i + 1)));
    expect(numeros.some((n) => n > 500)).toBe(true);
    expect(numeros.some((n) => n <= 500)).toBe(true);
    expect(modelesEnvoyes()).toHaveLength(40);
  });

  it("numéros gardés par les exclus et les annulés de l'édition : jamais redistribués, même à deux confirmations simultanées", async () => {
    const statuts = ["confirme", "exclu", "annule"] as const;
    await db.insert(clovesParticipants).values(
      Array.from({ length: 999 }, (_, i) => i + 1)
        .filter((numero) => numero !== 500 && numero !== 777)
        .map((numero, i) => ({
          editionId: edition.id,
          prenom: "X",
          nom: "Y",
          email: `occupe${numero}@example.com`,
          telephone: `22509${String(numero).padStart(8, "0")}`,
          genre: "homme" as const,
          statut: statuts[i % 3],
          identifiant: formaterIdentifiant(numero),
          reglementAccepteLe: new Date(),
        })),
    );
    await changerEdition({ placesHommes: 999 });
    const [a, b] = [await valide(), await valide()];
    const [ra, rb] = [await lancer(a.id), await lancer(b.id)];

    await Promise.all([confirmerPaiementCloves(ra), confirmerPaiementCloves(rb)]);

    expect([(await participant(a.id)).identifiant, (await participant(b.id)).identifiant].sort()).toEqual([
      "CLV-500",
      "CLV-777",
    ]);
  });

  it("édition au maximum accepté par l'admin (500 femmes + 500 hommes) : la millième place payée ne fait pas échouer la confirmation", async () => {
    await changerEdition({ placesFemmes: 500, placesHommes: 500 });
    // 999 places déjà payées : 500 hommes et 499 femmes, CLV-001 à CLV-999.
    await db.insert(clovesParticipants).values(
      Array.from({ length: 999 }, (_, i) => ({
        editionId: edition.id,
        prenom: "X",
        nom: "Y",
        email: `paye${i}@example.com`,
        telephone: `22509${String(i).padStart(8, "0")}`,
        genre: i < 500 ? ("homme" as const) : ("femme" as const),
        statut: "confirme" as const,
        identifiant: formaterIdentifiant(i + 1),
        reglementAccepteLe: new Date(),
      })),
    );
    const derniere = await valide();

    // Soit refusée avant d'être lancée (ErreurCloves), soit reçue et signalée à rembourser : jamais une
    // confirmation qui lève une erreur et laisse le paiement reçu en attente pour toujours.
    let reference: string | null = null;
    try {
      reference = await lancer(derniere.id);
    } catch (erreur) {
      expect(erreur).toBeInstanceOf(ErreurCloves);
    }
    if (reference !== null) {
      await expect(confirmerPaiementCloves(reference, 25000)).resolves.toMatchObject({ resultat: "a_rembourser" });
      expect(await paiementDe(reference)).toMatchObject({ statut: "reussi", aRembourser: true });
    }
  });
});

describe("Relecture périodique des paiements en attente", () => {
  it("relit un paiement en attente depuis 23 h 59 (réservation expirée) et le confirme ; pas celui de 24 h 01", async () => {
    const p = await valide();
    const recent = await lancer(p.id);
    await vieillir(recent, 24 * 60 - 1);
    const vieux = await lancer((await valide({ genre: "homme" })).id);
    await vieillir(vieux, 24 * 60 + 1);
    vi.mocked(statutPaiement).mockResolvedValue(succes);

    expect(await relancerPaiementsClovesEnAttente()).toBe(1);

    expect(statutPaiement).toHaveBeenCalledWith(recent);
    expect(statutPaiement).not.toHaveBeenCalledWith(vieux);
    expect((await participant(p.id)).statut).toBe("confirme");
  });

  it("ne relit que les paiements en attente : ni réussis, ni échoués, ni annulés", async () => {
    const enAttente = await lancer((await valide()).id);
    for (const statut of ["reussi", "echoue", "annule"] as const) {
      const reference = await lancer((await valide()).id);
      await db.update(clovesPaiements).set({ statut }).where(eq(clovesPaiements.reference, reference));
    }
    vi.mocked(statutPaiement).mockResolvedValue({ status: "PENDING" });

    expect(await relancerPaiementsClovesEnAttente()).toBe(1);
    expect(vi.mocked(statutPaiement).mock.calls).toEqual([[enAttente]]);
  });

  /** Module jobs.ts réel, chargé comme en production, avec pg-boss simulé : travailleurs déclarés une fois. */
  let jobsReels: typeof import("@/lib/jobs") | undefined;
  async function travailleurs() {
    if (!jobsReels) {
      vi.stubEnv("NODE_ENV", "production");
      jobsReels = await vi.importActual<typeof import("@/lib/jobs")>("@/lib/jobs");
      expect(await jobsReels.demarrerTravailleurs()).toBe(true);
      vi.stubEnv("NODE_ENV", "test");
    }
    return jobsReels;
  }

  it("travailleurs : relecture toutes les 5 minutes (sorties puis CLOVES), tâche des phases toutes les 15 minutes", async () => {
    const jobs = await travailleurs();
    expect(pgBoss.planifications.get(jobs.FILE_RELECTURE_SORTIES)).toBe("*/5 * * * *");
    expect(pgBoss.planifications.get(jobs.FILE_CLOVES)).toBe("*/15 * * * *");

    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    await pgBoss.travailleurs.get(jobs.FILE_RELECTURE_SORTIES)!([]);

    expect(relancerPaiementsSortiesEnAttente).toHaveBeenCalledTimes(1);
    expect(statutPaiement).toHaveBeenCalledWith(reference);
    expect((await participant(p.id)).statut).toBe("confirme");

    const q = await valide({ genre: "homme" });
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(1) });
    await pgBoss.travailleurs.get(jobs.FILE_CLOVES)!([]);
    expect((await participant(q.id)).statut).toBe("annule");
    expect((await participant(p.id)).statut).toBe("confirme");
  });

  it("une panne de la relecture des sorties n'empêche pas la relecture des paiements CLOVES", async () => {
    const jobs = await travailleurs();
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    vi.mocked(relancerPaiementsSortiesEnAttente).mockRejectedValueOnce(new Error("sorties : relecture en panne"));

    await pgBoss.travailleurs.get(jobs.FILE_RELECTURE_SORTIES)!([]).catch(() => {});

    expect(statutPaiement).toHaveBeenCalledWith(reference);
    expect((await participant(p.id)).statut).toBe("confirme");
  });
});

describe("Annulation automatique des inscriptions non réglées à l'ouverture de la sélection", () => {
  it("borne exacte : rien une milliseconde avant, annulation à l'instant même de l'ouverture", async () => {
    const p = await valide();
    const ouverture = edition.selectionOuverteLe.getTime();

    expect(await avancerEditionsCloves(new Date(ouverture - 1))).toEqual([]);
    expect((await participant(p.id)).statut).toBe("valide");

    expect(await avancerEditionsCloves(new Date(ouverture))).toEqual(["annulation_non_payes", "email_selection"]);
    expect(await participant(p.id)).toMatchObject({ statut: "annule", annuleLe: expect.any(Date) });
  });

  it("deux passages simultanés : une seule annulation, un seul e-mail par personne", async () => {
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(1) });
    await valide();
    await valide({ genre: "homme", statut: "en_attente" });

    const resultats = await Promise.all([avancerEditionsCloves(new Date()), avancerEditionsCloves(new Date())]);

    // Chaque clé une seule fois, quel que soit le passage qui l'a faite (aucun confirmé : pas d'e-mail de sélection).
    expect(resultats.flat().sort()).toEqual(["annulation_non_payes", "email_selection"]);
    expect(modelesEnvoyes()).toEqual(["cloves-annule", "cloves-annule"]);
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
    expect(programmerNotification).toHaveBeenCalledTimes(2);
  });

  it("seule l'édition échue est touchée : sélection à venir et brouillon gardent leurs inscriptions", async () => {
    const echue = await creerEditionCloves(db, {
      statut: "archivee",
      inscriptionsFermeesLe: ilYA(300),
      selectionOuverteLe: ilYA(200),
    });
    const brouillon = await creerEditionCloves(db, {
      statut: "brouillon",
      inscriptionsFermeesLe: ilYA(300),
      selectionOuverteLe: ilYA(200),
    });
    const aVenir = await valide();
    const dansEchue = await creerParticipantCloves(db, echue.id, { statut: "valide", identifiant: null });
    const dansBrouillon = await creerParticipantCloves(db, brouillon.id, { statut: "valide", identifiant: null });

    // Clé de l'e-mail de sélection notée aussi pour l'édition échue, archivée : aucun e-mail de phase n'en part.
    expect(await avancerEditionsCloves(new Date())).toEqual(["annulation_non_payes", "email_selection"]);

    expect((await participant(aVenir.id)).statut).toBe("valide");
    expect((await participant(dansEchue.id)).statut).toBe("annule");
    expect((await participant(dansBrouillon.id)).statut).toBe("valide");
    expect(vi.mocked(programmerNotification).mock.calls).toEqual([
      [{ modele: "cloves-annule", email: dansEchue.email, prenom: dansEchue.prenom, titre: echue.titre }],
    ]);
  });

  it("confirmés, exclus, refusés et déjà annulés : intacts ; validé dont le paiement est à rembourser : annulé", async () => {
    await changerEdition({ placesFemmes: 1 });
    const confirme = await creerParticipantCloves(db, edition.id);
    const exclu = await creerParticipantCloves(db, edition.id, { statut: "exclu", genre: "homme" });
    const refuse = await valide({ statut: "refuse", genre: "homme" });
    const dejaAnnule = await valide({ statut: "annule", annuleLe: new Date("2026-12-01T00:00:00Z"), genre: "homme" });
    const aRembourser = await valide();
    // Paiement reçu alors que la place était prise : à rembourser, l'inscription reste « validée ».
    await db.insert(clovesPaiements).values({
      reference: "CLANS-CLV-COMPLET",
      participantId: aRembourser.id,
      editionId: edition.id,
      montant: 25000,
      tarif: "non_membre",
      devise: "XOF",
      operateur: "orange",
      pays: "CI",
      telephoneDebite: "2250101010101",
      statut: "reussi",
      aRembourser: true,
      motifRemboursement: "Complet pour les femmes",
    });
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(1) });

    await avancerEditionsCloves(new Date());

    expect(await participant(confirme.id)).toMatchObject({ statut: "confirme", identifiant: confirme.identifiant });
    expect(await participant(exclu.id)).toMatchObject({ statut: "exclu", identifiant: exclu.identifiant });
    expect((await participant(refuse.id)).statut).toBe("refuse");
    expect((await participant(dejaAnnule.id)).annuleLe).toEqual(new Date("2026-12-01T00:00:00Z"));
    expect((await participant(aRembourser.id)).statut).toBe("annule");
    const envois = vi.mocked(programmerNotification).mock.calls.map(([t]) => t);
    expect(envois.filter((t) => t.modele === "cloves-annule").map((t) => t.email)).toEqual([aRembourser.email]);
    // Seul le confirmé reçoit l'e-mail d'ouverture de la sélection (phase 3), ni l'exclu ni les autres.
    expect(envois.filter((t) => t.modele === "cloves-phase").map((t) => t.email)).toEqual([confirme.email]);
  });
});

describe("Événement Meta neutre « Expérience CLANS »", () => {
  it("non-membre : Purchase avec seulement l'identifiant externe haché, ni e-mail, ni téléphone, ni nom, ni CLV", async () => {
    const p = await valide({
      prenom: "Mariam",
      nom: "Traoré",
      email: "mariam.traore@example.com",
      telephone: "2250506070809",
    });
    const reference = await lancer(p.id);
    await confirmerPaiementCloves(reference);
    const { identifiant } = await participant(p.id);

    const [[evenement]] = vi.mocked(signalerAMeta).mock.calls;
    expect(Object.keys(evenement.personne)).toEqual(["idExterne"]);
    expect(evenement).toMatchObject({ nom: "Purchase", contenu: "Expérience CLANS", chemin: "/cloves", montant: 25000 });

    const donnees = donneesEvenementMeta(evenement);
    expect(donnees.user_data).toEqual({ external_id: [sha256(p.id)] });
    expect(donnees).toMatchObject({
      custom_data: { value: 25000, currency: "XOF", content_name: "Expérience CLANS" },
    });
    const envoye = JSON.stringify(donnees);
    for (const valeur of [
      p.email,
      p.telephone,
      p.prenom,
      p.nom,
      identifiant!,
      sha256(p.email),
      sha256(p.telephone),
      sha256(p.prenom.toLowerCase()),
      sha256(p.nom.toLowerCase()),
    ]) {
      expect(envoye).not.toContain(valeur);
    }
  });

  it("membre : identifiant externe de la participation (jamais celui de sa fiche, porté par l'adhésion), montant membre", async () => {
    await creerMembre(db, { telephone: "2250707070707" });
    const p = await valide({ telephone: "2250707070707" });
    await confirmerPaiementCloves(await lancer(p.id));

    expect(signalerAMeta).toHaveBeenCalledWith({
      nom: "Purchase",
      idEvenement: expect.stringMatching(/^paiement-CLANS-CLV-/),
      chemin: "/cloves",
      personne: { idExterne: p.id },
      montant: 15000,
      contenu: "Expérience CLANS",
    });
  });

  it("aucun événement Meta pour un montant insuffisant, un paiement à rembourser ou une confirmation rejouée", async () => {
    await changerEdition({ placesFemmes: 1 });
    const [a, b] = [await valide(), await valide()];
    const refA = await lancer(a.id);
    await vieillir(refA, 16);
    const refB = await lancer(b.id);

    await confirmerPaiementCloves(refA, 100); // montant insuffisant
    expect(signalerAMeta).not.toHaveBeenCalled();
    await confirmerPaiementCloves(refA, 25000);
    await confirmerPaiementCloves(refA, 25000); // rejouée
    await confirmerPaiementCloves(refB, 25000); // complet : à rembourser
    await confirmerPaiementCloves(refB, 25000);

    expect(signalerAMeta).toHaveBeenCalledTimes(1);
    expect(vi.mocked(signalerAMeta).mock.calls[0][0].idEvenement).toBe(`paiement-${refA}`);
  });
});

describe("Routes : préfixe CLANS-CLV-, droits et fuites", () => {
  it("références générées : CLANS-CLV-, 6 hexadécimaux, horodatage en base 36, toutes différentes", async () => {
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const references: string[] = [];
    for (const genre of ["femme", "homme"] as const) {
      await connecte({ genre });
      references.push((await (await lancerRoute(requete(moyen))).json()).reference);
    }

    for (const reference of references) expect(reference).toMatch(/^CLANS-CLV-[0-9A-F]{6}-[0-9A-Z]+$/);
    expect(new Set(references).size).toBe(2);
  });

  it("relecture : une référence CLANS-ADH- n'est relue ni par CLOVES ni par la passerelle (404)", async () => {
    await connecte();
    const reponse = await relireRef("CLANS-ADH-ABC123-XYZ");
    expect(reponse.status).toBe(404);
    expect(statutPaiement).not.toHaveBeenCalled();
    expect(suivrePaiement).not.toHaveBeenCalled();
  });

  it("relecture : le paiement d'un autre participant répond exactement comme une référence inexistante", async () => {
    const a = await valide();
    const referenceDeA = await lancer(a.id);
    await connecte({ genre: "homme" });

    const [autre, inexistante] = [await relireRef(referenceDeA), await relireRef("CLANS-CLV-000000-INEXISTANTE")];

    expect([autre.status, inexistante.status]).toEqual([404, 404]);
    expect(await autre.json()).toEqual(await inexistante.json());
    expect(statutPaiement).not.toHaveBeenCalled();
  });

  it("réécriture : /cloves/api/paiement et /cloves/api/paiement/<référence> atteignent les routes CLOVES (correspondance de Next.js)", async () => {
    const { getPathMatch } = await import("next/dist/shared/lib/router/utils/path-match");
    const { prepareDestination } = await import("next/dist/shared/lib/router/utils/prepare-destination");
    const { default: config } = await import("../next.config");
    const regles = (await config.rewrites?.()) as { source: string; destination: string }[];
    const destinationDe = (chemin: string) => {
      for (const { source, destination } of regles) {
        const params = getPathMatch(source, { removeUnnamedParams: true, strict: true })(chemin);
        if (params) return prepareDestination({ appendParamsToQuery: false, destination, params, query: {} }).newUrl;
      }
      return null;
    };

    expect(destinationDe(URL_PAIEMENT_CLOVES)).toBe("/api/cloves/paiement");
    expect(destinationDe(`${URL_PAIEMENT_CLOVES}/CLANS-CLV-ABC123-XYZ`)).toBe("/api/cloves/paiement/CLANS-CLV-ABC123-XYZ");
    expect(destinationDe("/cloves/api/paiementX")).toBeNull();
    expect(destinationDe("/cloves/espace")).toBeNull();
  });

  it.each(["toString", "constructor", "__proto__", "hasOwnProperty"])(
    "pays « %s » (nom hérité d'Object) : 422, pas de plantage de la route",
    async (pays) => {
      await connecte();
      const reponse = await lancerRoute(requete({ ...moyen, pays }));
      expect(reponse.status).toBe(422);
      expect(creerPayin).not.toHaveBeenCalled();
      expect(await db.select().from(clovesPaiements)).toHaveLength(0);
    },
  );

  it.each([
    ["confirmé", { statut: "confirme" as const, identifiant: "CLV-321" }, "Ta participation est déjà confirmée."],
    ["exclu", { statut: "exclu" as const, identifiant: "CLV-322" }, "Cette inscription ne peut plus être réglée."],
  ])("participant %s : 409, aucun payin", async (_cas, valeurs, message) => {
    await connecte(valeurs);
    const reponse = await lancerRoute(requete(moyen));
    expect(reponse.status).toBe(409);
    expect((await reponse.json()).message).toBe(message);
    expect(creerPayin).not.toHaveBeenCalled();
  });

  it("édition archivée : 409 « Les paiements sont clos pour cette édition. », aucun payin", async () => {
    await connecte();
    await changerEdition({ statut: "archivee" });
    const reponse = await lancerRoute(requete(moyen));
    expect(reponse.status).toBe(409);
    expect((await reponse.json()).message).toBe("Les paiements sont clos pour cette édition.");
    expect(creerPayin).not.toHaveBeenCalled();
  });

  it("membre : payin au tarif membre sans prénom, nom, e-mail, téléphone d'inscription ni numéro de membre dans les métadonnées", async () => {
    const membre = await creerMembre(db, {
      prenom: "Mariam",
      nom: "Traoré",
      email: "mariam.traore@example.com",
      telephone: "2250506070809",
    });
    const p = await connecte({
      prenom: "Mariam",
      nom: "Traoré",
      email: "mariam.traore@example.com",
      telephone: "2250506070809",
      membreId: membre.id,
    });
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });

    await lancerRoute(requete(moyen));

    const payin = vi.mocked(creerPayin).mock.calls[0][0];
    expect(payin.amount).toBe(15000);
    const metadonnees = JSON.stringify(payin.metadata);
    for (const valeur of [p.prenom, p.nom, p.email, p.telephone, membre.numero!, membre.id]) {
      expect(metadonnees).not.toContain(valeur);
    }
  });

  it("journaux du lancement et du remboursement : jamais le nom, l'e-mail ni le téléphone d'inscription", async () => {
    await changerEdition({ placesFemmes: 1 });
    const autre = await valide();
    const refAutre = await lancer(autre.id);
    await vieillir(refAutre, 16);
    const p = await connecte({
      prenom: "Mariam",
      nom: "Traoré",
      email: "mariam.traore@example.com",
      telephone: "2250506070809",
    });
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const { reference } = await (await lancerRoute(requete({ ...moyen, telephonePaiement: "0102030405" }))).json();
    await confirmerPaiementCloves(refAutre);
    await confirmerPaiementCloves(reference); // complet : à rembourser, journalisé

    const journal = JSON.stringify([
      ...vi.mocked(console.info).mock.calls,
      ...vi.mocked(console.warn).mock.calls,
      ...vi.mocked(console.error).mock.calls,
    ]);
    expect(journal).toContain(reference);
    for (const valeur of [p.prenom, p.nom, p.email, p.telephone]) expect(journal).not.toContain(valeur);
  });
});
