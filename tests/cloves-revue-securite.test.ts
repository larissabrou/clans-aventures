import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { clovesMessages, clovesParticipants, clovesSelections, imagesEditionsCloves, membres } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Revue de sécurité du module CLOVES (27/12/2026) : tests de preuve. Chacun décrit le comportement attendu et
// échoue tant que le défaut qu'il illustre est présent.

const base = vi.hoisted(() => ({ db: undefined as unknown, membre: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Session membre simulée (celle qu'ouvre la route de paiement de l'adhésion) ; le reste du module reste réel.
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  membreConnecte: vi.fn(async () => base.membre),
}));
// Navigateur sans cookie CLOVES.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }),
}));
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ envoyerNotification: vi.fn() }));
// API Conversions : envoi simulé, mise en forme réelle (donneesEvenementMeta).
vi.mock("@/lib/meta-conversions", async (original) => ({
  ...(await original<typeof import("@/lib/meta-conversions")>()),
  signalerAMeta: vi.fn(),
}));

const { envoyerNotification } = await import("@/lib/notifications");
const { signalerAMeta, donneesEvenementMeta } = await import("@/lib/meta-conversions");
const { confirmerPaiement, demandeAdhesionSchema, enregistrerDemande, evenementInscriptionMeta } = await import(
  "@/lib/adhesions"
);
const { participantConnecte } = await import("@/lib/cloves/sessions");
const { conversation } = await import("@/lib/cloves/messagerie");
const { confirmerPaiementCloves, enregistrerPaiementCloves } = await import("@/lib/cloves/paiements");
const { inscrireCloves } = await import("@/app/cloves/inscription/actions");
const { demanderCodeCloves } = await import("@/app/cloves/connexion/actions");
const { GET: imageEdition } = await import("@/app/api/cloves/editions/[id]/image/route");
const { destinationInterne } = await import("@/lib/redirection");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  await db.execute("select setval('numero_membre_seq', 1, false)");
  base.membre = null;
  vi.mocked(envoyerNotification).mockReset();
  vi.mocked(signalerAMeta).mockReset();
});

const jours = (n: number) => new Date(Date.now() + n * 86_400_000);

describe("session membre ↔ participant CLOVES", () => {
  it("une adhésion payée avec l'email d'un participant non-membre n'ouvre pas son espace CLOVES", async () => {
    // Édition en phase d'échanges : matchs révélés, conversations ouvertes.
    const edition = await creerEditionCloves(db, {
      inscriptionsFermeesLe: jours(-10),
      selectionOuverteLe: jours(-8),
      matchsRevelesLe: jours(-2),
      choixFinalOuvertLe: jours(5),
      choixFinalFermeLe: jours(8),
      rendezVousLe: jours(10),
    });
    // Victime : inscrite au formulaire public (non-membre), confirmée, avec un match qui lui a écrit.
    const victime = await creerParticipantCloves(db, edition.id, {
      email: "victime@example.com",
      membreId: null,
      genre: "femme",
      identifiant: "CLV-901",
    });
    const match = await creerParticipantCloves(db, edition.id, { genre: "homme", identifiant: "CLV-902" });
    await db.insert(clovesSelections).values([
      { editionId: edition.id, auteurId: victime.id, cibleId: match.id },
      { editionId: edition.id, auteurId: match.id, cibleId: victime.id },
    ]);
    await db.insert(clovesMessages).values({
      editionId: edition.id,
      expediteurId: match.id,
      destinataireId: victime.id,
      contenu: "Message privé pour CLV-901",
    });

    // Attaquant : adhésion CLANS en ligne avec l'email de la victime (jamais vérifié), son propre numéro.
    const demande = demandeAdhesionSchema.parse({
      prenom: "Intrus",
      nom: "Malveillant",
      email: "victime@example.com",
      telephone: "05 55 55 55 55",
      age: "25-34",
      interets: ["aventure"],
      charteAcceptee: true,
      pays: "CI",
      operateur: "orange",
      telephonePaiement: "0555555555",
    });
    await enregistrerDemande(demande, {
      reference: "CLANS-ADH-INTRUS",
      montant: 500,
      devise: "XOF",
      telephone: "2250555555555",
    });
    const confirmation = await confirmerPaiement("CLANS-ADH-INTRUS");
    expect(confirmation.resultat).toBe("confirme");
    if (confirmation.resultat !== "confirme") return;
    // La route /api/paiement ouvre alors la session membre de l'attaquant (ouvrirSession(confirmation.membreId)).
    [base.membre] = await db.select().from(membres).where(eq(membres.id, confirmation.membreId));

    const connecte = await participantConnecte();
    const lu = connecte ? await conversation(connecte, "CLV-902") : null;
    expect({
      espaceOuvert: connecte?.identifiant ?? null,
      messagesLus: lu?.messages.map((m) => m.contenu) ?? [],
    }).toEqual({ espaceOuvert: null, messagesLus: [] });
  });
});

describe("session membre ↔ participant CLOVES : rattachement au paiement", () => {
  // Second chemin de la revue : une fiche « en attente » créée au numéro de la victime avant son inscription, puis
  // activée (liste des anciens membres) ; au paiement, tarifPour rattache la participation à cette fiche par le
  // seul téléphone. Le rattachement fixe le tarif, il n'ouvre pas l'espace : seule l'inscription faite par la
  // session membre (inscritParMembreId) le fait.
  it("une participation rattachée à une fiche au paiement (même téléphone) ne s'ouvre pas par la session de cette fiche", async () => {
    const edition = await creerEditionCloves(db); // paiements ouverts
    const victime = await creerParticipantCloves(db, edition.id, {
      email: "victime2@example.com",
      telephone: "2250606060606",
      membreId: null,
      statut: "valide",
      identifiant: null,
      confirmeLe: null,
    });
    const fiche = await creerMembre(db, { email: "intrus2@example.com", telephone: "2250606060606" });
    await enregistrerPaiementCloves(victime.id, {
      reference: "CLANS-CLV-RATTACHE",
      operateur: "orange",
      pays: "CI",
      telephoneDebite: "2250606060606",
    });
    expect((await confirmerPaiementCloves("CLANS-CLV-RATTACHE")).resultat).toBe("confirme");
    const [apres] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, victime.id));
    expect({ membreId: apres.membreId, inscritParMembreId: apres.inscritParMembreId }).toEqual({
      membreId: fiche.id,
      inscritParMembreId: null,
    });

    base.membre = fiche;
    expect(await participantConnecte()).toBeNull();
  });
});

describe("anonymat des participants : qui participe à CLOVES ne se devine pas", () => {
  /** Date de naissance d'une personne de 30 ans. */
  const naissance = () => {
    const d = new Date();
    d.setUTCFullYear(d.getUTCFullYear() - 30);
    return d.toISOString().slice(0, 10);
  };
  const formulaire = (email: string, telephone: string) => {
    const f = new FormData();
    const champs = {
      prenom: "Fatou",
      nom: "Diallo",
      email,
      telephone,
      dateNaissance: naissance(),
      genre: "femme",
      presentation: "J’aime la randonnée et la salsa.",
      reglementAccepte: "on",
    };
    for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
    for (const interet of ["Nature", "Musique", "Danse"]) f.append("interets", interet);
    return f;
  };

  it("formulaire public : la réponse ne dépend pas de l'inscription d'une autre personne (email ou numéro)", async () => {
    const edition = await creerEditionCloves(db); // inscriptions ouvertes
    await creerParticipantCloves(db, edition.id, {
      email: "cible@example.com",
      telephone: "2250101010101",
      statut: "en_attente",
      identifiant: null,
      confirmeLe: null,
    });

    const adresseInconnue = await inscrireCloves(null, formulaire("inconnue@example.com", "05 11 11 11 11"));
    const emailDeLaCible = await inscrireCloves(null, formulaire("cible@example.com", "05 22 22 22 22"));
    const numeroDeLaCible = await inscrireCloves(null, formulaire("autre@example.com", "01 01 01 01 01"));
    expect({ emailDeLaCible, numeroDeLaCible }).toEqual({
      emailDeLaCible: adresseInconnue,
      numeroDeLaCible: adresseInconnue,
    });
  });

  it("demande de code : le temps de réponse ne dépend pas de l'envoi de l'email (adresse inscrite ou non)", async () => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id, { email: "inscrite@example.com" });
    // Serveur SMTP lent (ici : il ne répond pas tant qu'on ne le libère pas).
    let liberer: (() => void) | undefined;
    vi.mocked(envoyerNotification).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          liberer = resolve;
        }),
    );
    const sous = (promesse: Promise<unknown>, ms: number) =>
      Promise.race([
        promesse.then(() => "répondu"),
        new Promise((resolve) => setTimeout(() => resolve("toujours en attente"), ms)),
      ]);

    const inconnue = await sous(demanderCodeCloves("inconnue@example.com"), 1500);
    const demande = demanderCodeCloves("inscrite@example.com");
    const inscrite = await sous(demande, 1500);
    liberer?.();
    await demande;

    expect({ inconnue, inscrite }).toEqual({ inconnue: "répondu", inscrite: "répondu" });
  });
});

describe("API Conversions de Meta : achat CLOVES d'un membre", () => {
  it("l'événement Purchase CLOVES ne porte pas l'identifiant externe des événements d'adhésion (email, téléphone, nom)", async () => {
    const edition = await creerEditionCloves(db); // inscriptions ouvertes, paiements possibles
    const membre = await creerMembre(db, { email: "membre.cloves@example.com" });
    const p = await creerParticipantCloves(db, edition.id, {
      statut: "valide",
      identifiant: null,
      confirmeLe: null,
      membreId: membre.id,
      email: membre.email,
      telephone: membre.telephone,
    });
    await enregistrerPaiementCloves(p.id, {
      reference: "CLANS-CLV-META01",
      operateur: "orange",
      pays: "CI",
      telephoneDebite: "2250101010101",
    });
    expect((await confirmerPaiementCloves("CLANS-CLV-META01")).resultat).toBe("confirme");

    const achatCloves = donneesEvenementMeta(vi.mocked(signalerAMeta).mock.calls.at(-1)![0]);
    // Événement envoyé par l'adhésion de ce membre, avec em, ph, fn, ln, ct et external_id.
    const adhesion = donneesEvenementMeta(evenementInscriptionMeta(membre));
    expect(adhesion.user_data).toHaveProperty("em");
    expect(achatCloves.user_data.external_id).not.toEqual(adhesion.user_data.external_id);
  });
});

describe("affiche d'une édition", () => {
  it("l'affiche d'une édition en brouillon n'est pas servie publiquement", async () => {
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    await db.insert(imagesEditionsCloves).values({ editionId: brouillon.id, type: "image/png", donnees: png, taille: png.length });

    const reponse = await imageEdition(new Request(`http://localhost/api/cloves/editions/${brouillon.id}/image`), {
      params: Promise.resolve({ id: String(brouillon.id) }),
    });
    expect({ statut: reponse.status, cache: reponse.headers.get("cache-control") }).toEqual({ statut: 404, cache: null });
  });
});

describe("redirection après connexion membre (?suite=, src/app/connexion/connexion-form.tsx)", () => {
  // Contrôle utilisé par la fonction suite() du formulaire (destinationInterne, src/lib/redirection.ts ; ce test en
  // recopiait l'ancienne version), puis résolution de l'adresse comme le fait window.location.assign (analyseur
  // d'URL WHATWG, identique dans Node et les navigateurs).
  const ORIGINE = "https://clans-aventures.com";
  const destination = (demandee: string | null) => destinationInterne(demandee, ORIGINE, "/espace-membre");

  it.each([
    ["/%5Cexemple-malveillant.test", "barre oblique inverse"],
    ["/%09/exemple-malveillant.test", "tabulation"],
    ["/%0A/exemple-malveillant.test", "retour à la ligne"],
    ["//exemple-malveillant.test", "double barre oblique"],
    ["https://exemple-malveillant.test/", "adresse complète"],
  ])("?suite=%s (%s) reste sur le site", (suite) => {
    const demandee = new URLSearchParams(`suite=${suite}`).get("suite");
    const url = new URL(destination(demandee), `${ORIGINE}/connexion`);
    expect(url.origin).toBe(ORIGINE);
    expect(url.pathname).toBe("/espace-membre");
  });

  it("les pages du site restent acceptées, requête et ancre comprises", () => {
    expect(destination("/cloves/espace")).toBe("/cloves/espace");
    expect(destination("/admin/cloves?edition=2#haut")).toBe("/admin/cloves?edition=2#haut");
    expect(destination(null)).toBe("/espace-membre");
    // Préfixes autorisés (connexion CLOVES) : une autre page du site revient à la page par défaut.
    expect(destinationInterne("/cloves/espace/matchs", ORIGINE, "/cloves/espace", ["/cloves/espace"])).toBe(
      "/cloves/espace/matchs",
    );
    expect(destinationInterne("/admin", ORIGINE, "/cloves/espace", ["/cloves/espace"])).toBe("/cloves/espace");
    expect(destinationInterne("/cloves/espace-pirate", ORIGINE, "/cloves/espace", ["/cloves/espace"])).toBe(
      "/cloves/espace",
    );
  });
});
