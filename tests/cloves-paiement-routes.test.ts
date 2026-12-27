import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import { URL_PAIEMENT_CLOVES } from "@/lib/cloves/regles";
import { clovesPaiements, clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : participant connecté
// simulé (session membre ou session CLOVES).
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails, Meta et passerelle de paiement : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/paiement/gateway", async (original) => ({
  ...(await original<typeof import("@/lib/paiement/gateway")>()),
  creerPayin: vi.fn(),
  statutPaiement: vi.fn(),
  signatureValide: vi.fn(() => true),
}));
// connection() n'existe que pendant une vraie requête Next.js.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => {},
}));
// Les suivis des adhésions et des sorties ne sont pas concernés : ils ne doivent pas être appelés pour CLOVES.
vi.mock("@/lib/paiement/suivi", () => ({ suivrePaiement: vi.fn(async () => ({ etat: "en_attente" })) }));
vi.mock("@/lib/paiement/suivi-sorties", () => ({
  suivrePaiementSortie: vi.fn(async () => ({ etat: "en_attente" })),
}));
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  participantConnecte: vi.fn(async () => base.participant),
}));

const { creerPayin, statutPaiement } = await import("@/lib/paiement/gateway");
const { suivrePaiement } = await import("@/lib/paiement/suivi");
const { suivrePaiementSortie } = await import("@/lib/paiement/suivi-sorties");
const { CHEMIN_COOKIE_CLOVES } = await import("@/lib/cloves/sessions");
const { POST: lancer } = await import("@/app/api/cloves/paiement/route");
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
  vi.mocked(creerPayin).mockReset();
  vi.mocked(statutPaiement).mockReset();
  vi.mocked(suivrePaiement).mockClear();
  vi.mocked(suivrePaiementSortie).mockClear();
  edition = await creerEditionCloves(db); // publiée, 20/20, 15 000 / 25 000 FCFA, sélection dans 25 j
});

const moyen = { pays: "CI", operateur: "orange", telephonePaiement: "0101010101" };
const requete = (corps: unknown) =>
  new Request("http://localhost/api/cloves/paiement", { method: "POST", body: JSON.stringify(corps) });
const relireRef = (reference: string) =>
  relire(new Request("http://localhost"), { params: Promise.resolve({ reference }) });
/** Participante validée par l'équipe, pas encore payée, connectée à son espace CLOVES. */
const connecte = async (valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}) => {
  const p = await creerParticipantCloves(db, edition.id, {
    statut: "valide",
    identifiant: null,
    confirmeLe: null,
    ...valeurs,
  });
  base.participant = { ...p, edition };
  return p;
};

it("le navigateur atteint les routes de paiement sous le chemin du cookie CLOVES", async () => {
  expect(URL_PAIEMENT_CLOVES.startsWith(`${CHEMIN_COOKIE_CLOVES}/`)).toBe(true);
  const { default: config } = await import("../next.config");
  expect(await config.rewrites?.()).toContainEqual({
    source: `${URL_PAIEMENT_CLOVES}/:chemin*`,
    destination: "/api/cloves/paiement/:chemin*",
  });
});

describe("POST /api/cloves/paiement", () => {
  it("sans participant connecté : 401, aucun payin", async () => {
    expect((await lancer(requete(moyen))).status).toBe(401);
    expect(creerPayin).not.toHaveBeenCalled();
  });

  it("profil non validé : 409 avec le message du domaine", async () => {
    await connecte({ statut: "en_attente" });
    const reponse = await lancer(requete(moyen));
    expect(reponse.status).toBe(409);
    expect(await reponse.json()).toEqual({
      statut: "error",
      message: "Ton profil doit d’abord être validé par l’équipe.",
    });
  });

  it("passerelle en erreur : jamais son message brut, un texte fixe (ou son message rédigé pour la personne)", async () => {
    await connecte();
    const { ErreurPasserelle } = await import("@/lib/paiement/gateway");
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(creerPayin).mockRejectedValueOnce(
      new ErreurPasserelle("Payment Gateway non configuré : PAYMENT_GATEWAY_URL et PAYMENT_GATEWAY_API_KEY dans .env", 500),
    );
    const brute = await lancer(requete(moyen));
    expect(await brute.json()).toEqual({
      statut: "error",
      message:
        "Le paiement n’a pas pu être lancé : le service Mobile Money ne répond pas. Réessaie dans quelques minutes ou choisis un autre opérateur.",
    });
    // Le détail reste dans le journal du serveur.
    expect(JSON.stringify(erreurs.mock.calls)).toContain("PAYMENT_GATEWAY_API_KEY");

    const lisible = "Le prestataire Mobile Money est temporairement indisponible. Réessaie dans quelques minutes.";
    vi.mocked(creerPayin).mockRejectedValueOnce(new ErreurPasserelle(`Payment Gateway : ${lisible}`, 502, lisible));
    expect(await (await lancer(requete(moyen))).json()).toEqual({ statut: "error", message: lisible });
    erreurs.mockRestore();
  });

  it("opérateur absent du pays : 422", async () => {
    await connecte();
    expect((await lancer(requete({ ...moyen, pays: "TG", operateur: "orange" }))).status).toBe(422);
  });

  it("non-membre validé : payin au tarif non-membre, sans identité dans les métadonnées", async () => {
    const p = await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });

    const corps = await (await lancer(requete(moyen))).json();

    expect(corps).toMatchObject({ statut: "pending", reference: expect.stringMatching(/^CLANS-CLV-/) });
    const payin = vi.mocked(creerPayin).mock.calls[0][0];
    expect(payin).toMatchObject({ amount: 25000, currency: "XOF", operator: "orange", phone_number: "2250101010101" });
    expect(payin.metadata).toMatchObject({ type: "cloves", edition_id: edition.id, participant_id: p.id });
    for (const valeur of [p.email, p.nom, p.prenom, p.telephone]) {
      expect(JSON.stringify(payin.metadata)).not.toContain(valeur);
    }
  });

  it("payé tout de suite : participation confirmée", async () => {
    const p = await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "SUCCESS" });

    expect((await (await lancer(requete(moyen))).json()).statut).toBe("paid");

    const [apres] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id));
    expect(apres.statut).toBe("confirme");
  });

  it("Wave : retour sur l'espace CLOVES", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://clans-aventures.com");
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING", provider_link: "https://pay.wave.com/x" });

    const corps = await (await lancer(requete({ ...moyen, operateur: "wave" }))).json();

    expect(corps).toMatchObject({ statut: "redirect", url: "https://pay.wave.com/x" });
    const payin = vi.mocked(creerPayin).mock.calls[0][0];
    expect(payin.success_url).toBe(
      `https://clans-aventures.com/cloves/espace?paiement=retour&ref=${encodeURIComponent(corps.reference)}`,
    );
    expect(payin.cancel_url).toBe(`${payin.success_url}&annule=1`);
    vi.unstubAllEnvs();
  });

  it("passerelle injoignable : 502, paiement en échec", async () => {
    await connecte();
    vi.mocked(creerPayin).mockRejectedValue(new Error("Paiement indisponible."));

    expect((await lancer(requete(moyen))).status).toBe(502);

    expect((await db.select().from(clovesPaiements))[0].statut).toBe("echoue");
  });
});

describe("GET /api/cloves/paiement/[reference]", () => {
  it("référence de sortie : 404", async () => {
    await connecte();
    expect((await relireRef("CLANS-EVT-123")).status).toBe(404);
  });

  it("sans connexion : 401", async () => {
    expect((await relireRef("CLANS-CLV-123")).status).toBe(401);
  });

  it("paiement d'un autre participant : 404, la passerelle n'est pas interrogée", async () => {
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const { reference } = await (await lancer(requete(moyen))).json();

    await connecte({ genre: "homme" });

    expect((await relireRef(reference)).status).toBe(404);
    expect(statutPaiement).not.toHaveBeenCalled();
  });

  it("son propre paiement réussi : paid", async () => {
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const { reference } = await (await lancer(requete(moyen))).json();
    vi.mocked(statutPaiement).mockResolvedValue({ status: "SUCCESS", amount: 25000, is_terminal: true });

    expect(await (await relireRef(reference)).json()).toEqual({ statut: "paid", reference });
  });
});

it("webhook : une référence CLOVES est suivie par le circuit CLOVES", async () => {
  await connecte();
  vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
  const { reference } = await (await lancer(requete(moyen))).json();
  vi.mocked(statutPaiement).mockResolvedValue({ status: "SUCCESS", amount: 25000, is_terminal: true });

  const reponse = await webhook(
    new Request("http://localhost/webhooks/payment", { method: "POST", body: JSON.stringify({ order_id: reference }) }),
  );

  expect(await reponse.json()).toEqual({ received: true, found: true, etat: "paye" });
  expect(suivrePaiementSortie).not.toHaveBeenCalled();
  expect(suivrePaiement).not.toHaveBeenCalled();
});
