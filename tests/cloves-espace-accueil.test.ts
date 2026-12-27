import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import { clovesEditions, clovesPaiements, clovesParticipants } from "@/lib/db/schema";
import { estPageSuivie } from "@/lib/suivi";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : session simulée.
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
vi.mock("@/lib/cloves/sessions", () => ({
  exigerParticipant: vi.fn(async () => base.participant),
  fermerSessionCloves: vi.fn(),
}));
// Fermeture de la session membre (déconnexion) : cookies() exige une requête Next.js.
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  fermerSession: vi.fn(),
}));
// Hooks du routeur (onglets, paiement) : aucune application Next.js montée ici.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/cloves/espace",
  redirect: vi.fn(),
}));

const { default: AccueilCloves } = await import("@/app/cloves/espace/page");
const { default: EspaceClovesLayout } = await import("@/app/cloves/espace/layout");
const { default: EditionClovesTerminee } = await import("@/app/cloves/terminee/page");
const { PaiementCloves } = await import("@/app/cloves/espace/paiement-cloves");
const { deconnexionCloves } = await import("@/app/cloves/espace/actions");
const { fermerSessionCloves } = await import("@/lib/cloves/sessions");
const { fermerSession } = await import("@/lib/auth");
const { redirect } = await import("next/navigation");
const { formaterDate, formaterDateHeure } = await import("@/lib/membres");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  base.participant = null;
});

/** Ouvre la session d'un participant (créé avec ces valeurs) d'une édition (créée avec ces valeurs). */
async function connecter(
  valeurs: Partial<typeof clovesParticipants.$inferInsert> = {},
  calendrier: Partial<typeof clovesEditions.$inferInsert> = {},
) {
  const edition = await creerEditionCloves(db, calendrier);
  const participant = await creerParticipantCloves(db, edition.id, valeurs);
  base.participant = { ...participant, edition } satisfies ParticipantConnecte;
  return participant;
}

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Contenu de l'Accueil : le composant placé sous <Suspense>, qui lit la session et la base. */
async function accueil(parametres: Record<string, string> = {}) {
  const page = AccueilCloves({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) });
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Accueil = contenu.type as (props: unknown) => Promise<ReactNode>;
  return Accueil(contenu.props);
}

async function rendreAccueil(parametres: Record<string, string> = {}) {
  return texte(await accueil(parametres));
}

type ProprietesPaiement = Parameters<typeof PaiementCloves>[0];

/**
 * Propriétés reçues par <PaiementCloves> : son rendu serveur ne montre que l'état de départ (le suivi d'un
 * paiement en cours masque « Complet », affiché seulement si la relecture échoue).
 */
async function proprietesPaiement(parametres: Record<string, string> = {}): Promise<ProprietesPaiement> {
  const trouver = (noeud: ReactNode): ProprietesPaiement[] => {
    if (Array.isArray(noeud)) return noeud.flatMap(trouver);
    if (!isValidElement<{ children?: ReactNode }>(noeud)) return [];
    const ici = noeud.type === PaiementCloves ? [noeud.props as unknown as ProprietesPaiement] : [];
    return [...ici, ...trouver(noeud.props.children)];
  };
  const [proprietes] = trouver(await accueil(parametres));
  expect(proprietes).toBeDefined();
  return proprietes;
}

/** En-tête de l'espace : le composant placé sous <Suspense> dans la mise en page. */
async function rendreEnTete() {
  const mise = EspaceClovesLayout({ children: null, params: Promise.resolve({}) });
  const [attente] = (mise as ReactElement<{ children: ReactElement<{ children: ReactElement }>[] }>).props.children;
  const EnTete = attente.props.children.type as () => Promise<ReactNode>;
  return texte(await EnTete());
}

/** Paiement CLOVES de ce participant, en attente (de moins de 15 minutes) sauf valeurs contraires. */
async function paiementDe(
  participant: { id: string; editionId: number },
  reference: string,
  valeurs: Partial<typeof clovesPaiements.$inferInsert> = {},
) {
  await db.insert(clovesPaiements).values({
    reference,
    participantId: participant.id,
    editionId: participant.editionId,
    montant: 25_000,
    tarif: "non_membre",
    devise: "XOF",
    operateur: "orange",
    pays: "CI",
    telephoneDebite: "2250700000000",
    ...valeurs,
  });
}

/** Paiement Wave du participant, annulé sur la page de Wave (retour par ?paiement=retour&ref=…&annule=1). */
const paiementWaveAnnule = (participant: { id: string; editionId: number }, reference: string) =>
  paiementDe(participant, reference, { operateur: "wave", statut: "annule" });

const jours = (n: number) => new Date(Date.now() + n * 86_400_000);

describe("Accueil de l'espace CLOVES", () => {
  it("en attente de validation : message d'attente, ni paiement ni lieu", async () => {
    await connecter({ statut: "en_attente", identifiant: null }, { lieu: "Jardin secret, Cocody" });
    const html = await rendreAccueil();
    expect(html).toContain("Bienvenue dans l’aventure");
    expect(html).toContain("Phase en cours : <strong class=\"text-sable\">Inscriptions ouvertes</strong>");
    expect(html).toContain("Ton profil est en cours de validation par l’équipe.");
    expect(html).not.toContain("Régler ma participation");
    expect(html).not.toContain("Jardin secret");
  });

  it("validé : bouton de paiement au tarif du moment, limite affichée", async () => {
    await connecter({ statut: "valide", identifiant: null });
    const html = await rendreAccueil();
    // Revue UX : bouton pleine largeur sur mobile, montant sur sa propre ligne, juste dessous.
    expect(html).toMatch(/Régler ma participation<\/button><p[^>]*><strong[^>]*>25\s000 FCFA<\/strong>/);
    expect(html).toContain("Tarif non-membre");
    expect(html).toContain("Avant le ");
  });

  it("paiement en attente (page rechargée) : le suivi reprend, ni bouton ni « Complet » dû à sa réservation", async () => {
    const moi = await connecter({ statut: "valide", identifiant: null }, { placesFemmes: 1 });
    await paiementDe(moi, "CLANS-CLV-AAAAAA-1");
    const html = await rendreAccueil();
    expect(html).toContain("Paiement en cours…");
    expect(html).toContain("Référence : CLANS-CLV-AAAAAA-1");
    expect(html).not.toContain("Régler ma participation");
    expect(html).not.toContain("Complet");
  });

  it("retour de Wave : suivi du paiement de l'adresse ; une référence étrangère à CLOVES est ignorée", async () => {
    const moi = await connecter({ statut: "valide", identifiant: null });
    await paiementWaveAnnule(moi, "CLANS-CLV-BBBBBB-2");
    expect(await rendreAccueil({ paiement: "retour", ref: "CLANS-CLV-BBBBBB-2", annule: "1" }))
      .toContain("Référence : CLANS-CLV-BBBBBB-2");
    const autre = await rendreAccueil({ paiement: "retour", ref: "CLANS-SOR-CCCCCC-3" });
    expect(autre).not.toContain("Paiement en cours…");
    expect(autre).toContain("Régler ma participation");
  });

  it("retour de Wave avec la référence d'un autre participant, ou absente de la base : ignorée", async () => {
    const moi = await connecter({ statut: "valide", identifiant: null });
    const autre = await creerParticipantCloves(db, moi.editionId, { statut: "valide", identifiant: null });
    await paiementWaveAnnule(autre, "CLANS-CLV-EEEEEE-5");
    for (const ref of ["CLANS-CLV-EEEEEE-5", "CLANS-CLV-envoie-5000-FCFA-au-07"]) {
      const html = await rendreAccueil({ paiement: "retour", ref, annule: "1" });
      expect(html).not.toContain("Paiement en cours…");
      expect(html).not.toContain(ref);
      // Revue UX : bouton pleine largeur sur mobile, montant sur sa propre ligne, juste dessous.
    expect(html).toMatch(/Régler ma participation<\/button><p[^>]*><strong[^>]*>25\s000 FCFA<\/strong>/);
      expect((await proprietesPaiement({ paiement: "retour", ref })).referenceEnCours).toBeNull();
    }
  });

  it("ancien retour de Wave dans l'adresse, nouveau paiement en attente : c'est le paiement en attente qui est suivi", async () => {
    const moi = await connecter({ statut: "valide", identifiant: null });
    await paiementDe(moi, "CLANS-CLV-DDDDDD-4");
    const html = await rendreAccueil({ paiement: "retour", ref: "CLANS-CLV-BBBBBB-2", annule: "1" });
    expect(html).toContain("Référence : CLANS-CLV-DDDDDD-4");
    expect(html).not.toContain("CLANS-CLV-BBBBBB-2");
  });

  it("complet pour son genre, sans paiement en cours : « Complet » à la place du bouton", async () => {
    const moi = await connecter({ statut: "valide", identifiant: null }, { placesFemmes: 1 });
    await creerParticipantCloves(db, moi.editionId); // la seule place des femmes est prise
    const html = await rendreAccueil();
    expect(html).toContain("Complet pour les femmes.");
    expect(html).not.toContain("Régler ma participation");
  });

  it("complet, sans paiement en attente, ancien retour de Wave annulé dans l'adresse : « Complet » reste dû", async () => {
    const moi = await connecter({ statut: "valide", identifiant: null }, { placesFemmes: 1 });
    await creerParticipantCloves(db, moi.editionId); // la seule place des femmes est prise
    await paiementWaveAnnule(moi, "CLANS-CLV-BBBBBB-2");
    const parametres = { paiement: "retour", ref: "CLANS-CLV-BBBBBB-2", annule: "1" };
    // Le suivi de ce paiement reprend ; sa relecture échouée affiche « Complet », jamais le bouton.
    expect(await proprietesPaiement(parametres)).toMatchObject({
      referenceEnCours: "CLANS-CLV-BBBBBB-2",
      complet: "Complet pour les femmes.",
    });
    expect(await rendreAccueil(parametres)).not.toContain("Régler ma participation");
  });

  it("sélection ouverte : les paiements sont clos", async () => {
    await connecter({ statut: "valide", identifiant: null }, { inscriptionsFermeesLe: jours(-2), selectionOuverteLe: jours(-1) });
    const html = await rendreAccueil();
    expect(html).toContain("Les paiements sont clos pour cette édition.");
    expect(html).not.toContain("Régler ma participation");
  });

  it("édition archivée après son rendez-vous (remplacée par la suivante) : aventure terminée", async () => {
    await connecter(
      {},
      {
        statut: "archivee",
        inscriptionsFermeesLe: jours(-60),
        selectionOuverteLe: jours(-55),
        matchsRevelesLe: jours(-45),
        choixFinalOuvertLe: jours(-40),
        choixFinalFermeLe: jours(-37),
        rendezVousLe: jours(-30),
      },
    );
    const html = await rendreAccueil();
    expect(html).toContain("Phase en cours : <strong class=\"text-sable\">Aventure terminée</strong>");
    expect(html).not.toContain("Bientôt");
    expect(html).not.toContain("En cours");
  });

  it("confirmé : identifiant et lieu, jamais son nom, son email ni son téléphone", async () => {
    const moi = await connecter({}, { lieu: "Jardin secret, Cocody" });
    const html = await rendreAccueil();
    expect(html).toContain(`Ta participation est confirmée. Ton identifiant : `);
    expect(html).toContain(moi.identifiant!);
    expect(html).toContain("Jardin secret, Cocody");
    for (const donnee of [moi.prenom, moi.nom, moi.email, moi.telephone]) expect(html).not.toContain(donnee);
  });
});

describe("Déconnexion de l'espace CLOVES", () => {
  it("ferme les deux sessions puis renvoie sur la connexion CLOVES, page non suivie comme l'espace", async () => {
    vi.mocked(redirect).mockClear();
    await deconnexionCloves();
    expect(fermerSessionCloves).toHaveBeenCalledOnce();
    expect(fermerSession).toHaveBeenCalledOnce();
    expect(redirect).toHaveBeenCalledExactlyOnceWith("/cloves/connexion");
    // Redirection d'une Server Action = navigation sans rechargement : jamais vers une page suivie, dont GTM
    // et le pixel resteraient actifs au retour arrière dans l'espace.
    expect(estPageSuivie(vi.mocked(redirect).mock.calls[0][0])).toBe(false);
  });
});

describe("En-tête de l'espace CLOVES", () => {
  it("non-membre confirmé : retour à l'accueil, identifiant, statut et onglets ; aucune coordonnée", async () => {
    const moi = await connecter();
    const html = await rendreEnTete();
    expect(html).toContain("CLOVES · Mon aventure personnelle");
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>.*Accueil<\/a>/);
    expect(html).toContain(moi.identifiant!);
    expect(html).toContain("Participation confirmée");
    expect(html).toContain("Se déconnecter");
    // Accueil ouvert (et actif) ; Profils, Matchs et Final ouverts à un participant confirmé.
    expect(html).toMatch(/<a(?=[^>]*href="\/cloves\/espace")(?=[^>]*aria-current="page")[^>]*>Accueil<\/a>/);
    for (const onglet of ["profils", "matchs", "final"]) expect(html).toContain(`href="/cloves/espace/${onglet}"`);
    for (const donnee of [moi.prenom, moi.nom, moi.email, moi.telephone]) expect(html).not.toContain(donnee);
  });

  it("membre validé : retour à Bon plan, pas encore d'identifiant", async () => {
    const membre = await creerMembre(db);
    await connecter({ membreId: membre.id, statut: "valide", identifiant: null });
    const html = await rendreEnTete();
    expect(html).toMatch(/<a[^>]*href="\/espace-membre\/bon-plan"[^>]*>.*Bon plan<\/a>/);
    expect(html).toContain("Profil validé · participation à régler");
    expect(html).not.toContain("CLV-");
    // Profils, Matchs et Final : réservés aux participants confirmés.
    for (const onglet of ["profils", "matchs", "final"]) expect(html).not.toContain(`href="/cloves/espace/${onglet}"`);
  });

  it("après le rendez-vous : bandeau « lecture seule » jusqu'à 30 jours après ; avant, aucun bandeau", async () => {
    await connecter();
    expect(await rendreEnTete()).not.toContain("lecture seule");
    await viderBase(db);
    const rendezVousLe = jours(-5);
    await connecter({}, {
      inscriptionsFermeesLe: jours(-40), selectionOuverteLe: jours(-35), matchsRevelesLe: jours(-25),
      choixFinalOuvertLe: jours(-12), choixFinalFermeLe: jours(-8), rendezVousLe,
    });
    const fin = new Date(rendezVousLe.getTime() + 30 * 86_400_000);
    expect(await rendreEnTete()).toContain(
      `Le rendez-vous a eu lieu : ton espace reste consultable, en lecture seule, jusqu’au ${formaterDate(fin)}.`,
    );
    expect(await rendreAccueil()).toContain("Phase en cours : <strong class=\"text-sable\">Aventure terminée</strong>");
  });
});

describe("Page « Cette édition est terminée »", () => {
  it("statique, non suivie ; lien vers la page publique en chargement complet", () => {
    const html = texte(EditionClovesTerminee());
    expect(html).toContain("Cette édition est terminée");
    expect(html).toContain("Ton espace est resté consultable 30 jours après le rendez-vous : il est maintenant fermé.");
    expect(html).toMatch(/<a[^>]*href="\/cloves"[^>]*>Découvrir CLOVES/);
    expect(estPageSuivie("/cloves/terminee")).toBe(false);
  });
});

// ---------- Revue UX et défauts corrigés (27/12/2026) ----------

describe("Accueil : dates de la phase, lien vers l'onglet, exclusion, paiement en suspens", () => {
  const CHOIX_FINAL = {
    inscriptionsFermeesLe: jours(-20),
    selectionOuverteLe: jours(-15),
    matchsRevelesLe: jours(-8),
    choixFinalOuvertLe: jours(-1),
    choixFinalFermeLe: jours(2),
    rendezVousLe: jours(6),
  };

  it("choix final en cours : sa fin affichée (« Jusqu’au … »), les périodes passées « du … au … »", async () => {
    const moi = await connecter({}, CHOIX_FINAL);
    const edition = (base.participant as ParticipantConnecte).edition;
    const html = await rendreAccueil();
    expect(moi.statut).toBe("confirme");
    expect(html).toContain(`Jusqu’au ${formaterDateHeure(edition.choixFinalFermeLe)}`);
    expect(html).toContain(`Du ${formaterDateHeure(edition.selectionOuverteLe)} au ${formaterDateHeure(edition.matchsRevelesLe)}`);
  });

  it("confirmé : un lien vers l'onglet de la phase en cours", async () => {
    await connecter({}, CHOIX_FINAL);
    expect(await rendreAccueil()).toMatch(/<a [^>]*href="\/cloves\/espace\/final"[^>]*>Faire mon choix final/);
    await viderBase(db);
    await connecter({}, { ...CHOIX_FINAL, choixFinalOuvertLe: jours(1), choixFinalFermeLe: jours(2) });
    expect(await rendreAccueil()).toMatch(/<a [^>]*href="\/cloves\/espace\/matchs"[^>]*>Voir mes matchs/);
    await viderBase(db);
    await connecter({}, { inscriptionsFermeesLe: jours(-2), selectionOuverteLe: jours(-1) });
    expect(await rendreAccueil()).toMatch(/<a [^>]*href="\/cloves\/espace\/profils"[^>]*>Choisir mes profils/);
  });

  it("exclu : l'exclusion expliquée, plus de progression au-delà de sa participation, contact WhatsApp", async () => {
    const avant = process.env.WHATSAPP_CONTACT;
    process.env.WHATSAPP_CONTACT = "+225 07 00 00 00 01";
    try {
      await connecter({ statut: "exclu" }, { ...CHOIX_FINAL, lieu: "Jardin secret, Cocody" });
      const html = await rendreAccueil();
      expect(html).toContain("Aventure interrompue");
      expect(html).not.toContain("Phase en cours");
      expect(html).toContain("a été interrompue par l’équipe à la suite d’un signalement");
      expect(html).not.toContain("Sélection des profils");
      expect(html).not.toContain("Jardin secret");
      expect(html).toContain("Ta place au rendez-vous est annulée.");
      expect(html).toMatch(/<a [^>]*href="https:\/\/wa\.me\/2250700000001\?text=[^"]+"[^>]*>.*Écrire à l’équipe sur WhatsApp/);
      // En-tête : onglets fermés sans rien promettre.
      const enTete = await rendreEnTete();
      expect(enTete).toContain("Participation interrompue");
      expect(enTete).toContain("Accès fermé");
      expect(enTete).not.toContain("Bientôt disponible");
    } finally {
      if (avant === undefined) delete process.env.WHATSAPP_CONTACT;
      else process.env.WHATSAPP_CONTACT = avant;
    }
  });

  it("validé, paiement lancé avant l'ouverture de la sélection et encore en attente : le suivi continue, sans relance", async () => {
    const moi = await connecter(
      { statut: "valide", identifiant: null, confirmeLe: null },
      { inscriptionsFermeesLe: jours(-3), selectionOuverteLe: jours(-0.5) },
    );
    // Lancé juste avant l'ouverture (il y a 12 h), encore relu (moins de 24 h).
    await paiementDe(moi, "CLANS-CLV-SUSPENS-1", { creeLe: jours(-0.55) });
    const html = await rendreAccueil();
    expect(html).toContain("Ton paiement, lancé avant l’ouverture de la sélection, est en cours de confirmation");
    expect(html).toContain("Référence : CLANS-CLV-SUSPENS-1");
    expect(html).not.toContain("Les paiements sont clos");
    expect((await proprietesPaiement()).relancePossible).toBe(false);
    expect(await rendreEnTete()).toContain("Profil validé · paiement en cours de confirmation");
  });
});
