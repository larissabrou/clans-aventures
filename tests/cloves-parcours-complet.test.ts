// Parcours complet d'une édition CLOVES, de la création à l'archivage, à travers les cinq phases, pour trouver les
// défauts qui n'apparaissent qu'entre deux phases : création et publication par l'admin (Server Functions réelles,
// session admin réelle en base), page publique, inscriptions (membres et non-membres, tarifs différents), refus et
// validations, paiements (route, webhook, relecture, échec puis nouvel essai, paiement lancé avant l'ouverture de la
// sélection et confirmé après), identifiants CLV, clôture automatique des non-payés, connexion par code email,
// profils et sélections, matchs, messagerie (masquage, blocage, signalement), exclusion, choix final, duos figés,
// emails de résultat et rappel, lecture seule, fermeture de l'espace à J+30, purge à J+90, pages admin de l'édition
// purgée, archivage, édition suivante et réinscription de l'exclu.
// À chaque étape : emails de chaque modèle et leurs destinataires, aucune identité d'un autre dans ce que voit un
// participant ni dans un email (des CLV seulement), aucune correspondance CLV ↔ identité côté admin avant la
// fermeture du choix final (sauf l'exclu, par son paiement à rembourser), compteurs du tableau de bord et statuts.
// Horloge simulée (Date seulement) : PGlite suit, son now() lisant Date.now().
// Les attentes autrefois marquées « DÉFAUT » (étapes 6 et 14 bis) passent depuis la correction des défauts décrits.
import { and, eq, isNull } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import {
  administrateurs,
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesExclusions,
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSessions,
  clovesSignalements,
  messages,
  sessionsAdmin,
  type Membre,
  type StatutParticipant,
} from "@/lib/db/schema";
import type { Email } from "@/lib/email";
import type { TacheNotification } from "@/lib/jobs";
import { creerBaseDeTest, type BaseDeTest } from "./setup/db";
import { creerMembre } from "./setup/fabriques";

// ---------- Simulations ----------

// Base en mémoire ; `cookies` : cookies envoyés avec la requête simulée (clans_admin, clans_cloves) ; `membre` :
// session membre ouverte dans le navigateur simulé ; `envois` : emails programmés (avec leur rendu) ; `emails` :
// tous les emails rendus, codes compris.
const base = vi.hoisted(() => ({
  db: undefined as unknown,
  membre: null as unknown,
  cookies: new Map<string, string>(),
  envois: [] as { tache: TacheNotification; rendu: Email }[],
  emails: [] as Email[],
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (base.cookies.has(nom) ? { name: nom, value: base.cookies.get(nom)! } : undefined),
    set: (nom: string, valeur: string) => {
      base.cookies.set(nom, valeur);
    },
    delete: (arg: string | { name: string }) => base.cookies.delete(typeof arg === "string" ? arg : arg.name),
  }),
  headers: async () => new Headers(),
}));
// connection() et refresh() exigent une requête Next.js : sans effet ici.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// Hooks du routeur des composants clients ; redirect() et notFound() restent réels (erreurs NEXT_…).
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/cloves/espace",
}));
// Session membre simulée ; codes, empreintes et le reste de lib/auth réels.
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  membreConnecte: vi.fn(async () => base.membre),
  fermerSession: vi.fn(async () => undefined),
}));
// Envoi SMTP simulé : l'email est rendu par le vrai envoyerNotification, puis gardé.
vi.mock("@/lib/email", () => ({
  envoyerEmail: vi.fn(async (email: Email) => {
    base.emails.push(email);
  }),
}));
// File pg-boss simulée : chaque email programmé est rendu tout de suite (comme en développement) et gardé.
vi.mock("@/lib/jobs", async () => {
  const { envoyerNotification } = await import("@/lib/notifications");
  return {
    programmerNotification: vi.fn(async (tache: TacheNotification) => {
      const avant = base.emails.length;
      await envoyerNotification(tache);
      base.envois.push({ tache, rendu: base.emails[avant] });
    }),
  };
});
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/paiement/gateway", async (original) => ({
  ...(await original<typeof import("@/lib/paiement/gateway")>()),
  creerPayin: vi.fn(),
  statutPaiement: vi.fn(),
  signatureValide: vi.fn(() => true),
}));

const { creerPayin, statutPaiement } = await import("@/lib/paiement/gateway");
const { signalerAMeta } = await import("@/lib/meta-conversions");
const { empreinteJeton } = await import("@/lib/auth");
const {
  actionArchiverEditionCloves,
  actionCreerEditionCloves,
  actionExclureParticipantCloves,
  actionMarquerRembourseCloves,
  actionPublierEditionCloves,
  actionRefuserParticipantCloves,
  actionValiderParticipantCloves,
} = await import("@/app/admin/(gestion)/cloves/actions");
const { inscrireCloves } = await import("@/app/cloves/inscription/actions");
const { demanderCodeCloves, entrerEspaceCloves } = await import("@/app/cloves/connexion/actions");
const { basculerSelectionCloves, choisirFinalCloves } = await import("@/app/cloves/espace/actions");
const { bloquerAction, envoyerMessageAction, signalerAction } = await import(
  "@/app/cloves/espace/matchs/[identifiant]/actions"
);
const { POST: lancerPaiementRoute } = await import("@/app/api/cloves/paiement/route");
const { GET: relirePaiementRoute } = await import("@/app/api/cloves/paiement/[reference]/route");
const { POST: webhookRoute } = await import("@/app/webhooks/payment/route");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { relancerPaiementsClovesEnAttente } = await import("@/lib/paiement/suivi-cloves");
const { participantConnecte } = await import("@/lib/cloves/sessions");
const { listeInscriptions } = await import("@/lib/cloves/participants");
const { statistiquesEdition, statistiquesProfils } = await import("@/lib/cloves/statistiques");
const { compteursMatching } = await import("@/lib/cloves/matchs");
const { editionPubliee } = await import("@/lib/cloves/editions");
const { default: PageCloves } = await import("@/app/cloves/page");
const { default: PageTerminee } = await import("@/app/cloves/terminee/page");
const { default: EspaceLayout } = await import("@/app/cloves/espace/layout");
const { default: PageAccueil } = await import("@/app/cloves/espace/page");
const { default: PageProfils } = await import("@/app/cloves/espace/profils/page");
const { default: PageMatchs } = await import("@/app/cloves/espace/matchs/page");
const { default: PageConversation } = await import("@/app/cloves/espace/matchs/[identifiant]/page");
const { default: PageFinal } = await import("@/app/cloves/espace/final/page");
const { default: AdminTableau } = await import("@/app/admin/(gestion)/cloves/page");
const { default: AdminInscriptions } = await import("@/app/admin/(gestion)/cloves/inscriptions/page");
const { default: AdminPaiements } = await import("@/app/admin/(gestion)/cloves/paiements/page");
const { default: AdminProfils } = await import("@/app/admin/(gestion)/cloves/profils/page");
const { default: AdminMatching } = await import("@/app/admin/(gestion)/cloves/matching/page");
const { default: AdminSignalements } = await import("@/app/admin/(gestion)/cloves/signalements/page");
const { default: AdminRendezVous } = await import("@/app/admin/(gestion)/cloves/rendez-vous/page");

let db: BaseDeTest;
let fermer: () => Promise<void>;

const LONG = 300_000;
const JOUR = 86_400_000;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
  vi.useFakeTimers({ toFake: ["Date"] });
  allerA("2027-01-04T08:00:00Z");
});
afterAll(async () => {
  vi.useRealTimers();
  await fermer();
});

/** Heure simulée (serveur et PostgreSQL). */
function allerA(iso: string) {
  vi.setSystemTime(new Date(iso));
}

// ---------- Personnes ----------

type Personne = {
  cle: string;
  prenom: string;
  nom: string;
  email: string;
  /** Téléphone tel que saisi dans le formulaire, puis normalisé. */
  saisie: string;
  telephone: string;
  genre: "femme" | "homme";
  dateNaissance: string;
  interets: string[];
  presentation: string;
  /** Fiche membre CLANS ; `sessionMembre` : entre dans l'espace par sa session membre (sinon par code email). */
  membre: Membre | null;
  sessionMembre: boolean;
  /** Emails utilisés plus tard sous une autre adresse (réinscription). */
  autresEmails: string[];
  id: string | null;
  identifiant: string | null;
  jeton: string | null;
  sessionJusquA: number;
};

function personne(
  cle: string,
  prenom: string,
  nom: string,
  numero: number,
  genre: "femme" | "homme",
  dateNaissance: string,
  interets: string[],
  presentation: string,
): Personne {
  const n = String(numero).padStart(2, "0");
  return {
    cle,
    prenom,
    nom,
    email: `${prenom.toLowerCase()}.${nom.toLowerCase()}@exemple.ci`,
    saisie: `07 11 00 00 ${n}`,
    telephone: `22507110000${n}`,
    genre,
    dateNaissance,
    interets,
    presentation,
    membre: null,
    sessionMembre: false,
    autresEmails: [],
    id: null,
    identifiant: null,
    jeton: null,
    sessionJusquA: 0,
  };
}

const awa = personne("awa", "Awaliyah", "Kouakoubi", 1, "femme", "1994-05-12", ["Gastronomie", "Voyages", "Danse"],
  "Curieuse de tout, j’aime les marchés du samedi et les soirées dansantes.");
const bintou = personne("bintou", "Bintoula", "Traorella", 2, "femme", "1990-09-03", ["Lecture", "Cinéma", "Nature", "Musique"],
  "Lectrice passionnée, je cherche quelqu’un avec qui partager un film et un bon repas.");
const clarisse = personne("clarisse", "Clarissia", "Yapogone", 3, "femme", "1997-01-20", ["Sport", "Nature", "Voyages"],
  "Sportive le matin, rêveuse le soir. J’aime la mer et les randonnées.");
const delphine = personne("delphine", "Delphinea", "Assiedou", 4, "femme", "1992-11-30", ["Mode", "Culture", "Danse"],
  "Créative et souriante, j’adore la mode et les expositions.");
const emmanuel = personne("emmanuel", "Emmanuelo", "Konanbi", 5, "homme", "1991-07-07", ["Gastronomie", "Musique", "Voyages"],
  "Cuisinier amateur, je joue de la guitare et je rêve de voyager.");
const franck = personne("franck", "Francklin", "Ouattarel", 6, "homme", "1988-02-14", ["Entrepreneuriat", "Sport", "Lecture"],
  "Entrepreneur et sportif, toujours partant pour une bonne discussion.");
const gerard = personne("gerard", "Gerardin", "Bamboliko", 7, "homme", "1993-04-25", ["Musique", "Danse", "Cinéma"],
  "Fan de musique live et de cinéma, je danse mal mais avec enthousiasme.");
const herve = personne("herve", "Hervelin", "Diabatey", 8, "homme", "1995-08-08", ["Nature", "Spiritualité", "Lecture"],
  "Calme et attentif, j’aime la nature et les longues conversations.");
const ibrahim = personne("ibrahim", "Ibrahimou", "Sangarel", 9, "homme", "1989-12-01", ["Culture", "Voyages", "Gastronomie"],
  "Passionné d’histoire et de voyages, toujours un livre dans le sac.");
const tous = [awa, bintou, clarisse, delphine, emmanuel, franck, gerard, herve, ibrahim];
const confirmesFinaux = () => [awa, bintou, clarisse, emmanuel, franck];

const parEmail = (email: string) => tous.find((p) => p.email === email || p.autresEmails.includes(email));

/** Ce qui désigne une personne : rien de tout cela ne doit atteindre un autre participant. */
function identite(p: Personne): string[] {
  return [
    p.prenom,
    p.nom,
    p.email,
    p.telephone,
    p.dateNaissance,
    ...p.autresEmails,
    ...(p.id ? [p.id] : []),
    ...(p.membre ? [p.membre.id, p.membre.numero ?? ""] : []),
  ].filter(Boolean);
}
/** Identités d'autres personnes que `sauf` trouvées dans `texte`. */
const fuites = (texte: string, sauf?: Personne) =>
  tous.filter((p) => p !== sauf).flatMap((p) => identite(p).filter((v) => texte.includes(v)).map((v) => `${p.cle}:${v}`));
/** Identifiants CLV présents (pas les références de paiement CLANS-CLV-…), triés, sans doublon. */
const clvsDe = (texte: string) => [...new Set(texte.match(/(?<!CLANS-)CLV-\d{3}(?!\d)/g) ?? [])].sort();
/** Montant tel qu'affiché (séparateur de milliers : espace fine insécable). */
const fcfa = (montant: number) => `${montant.toLocaleString("fr-FR")} FCFA`;

// ---------- Rendu des pages ----------

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const html = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Toutes les chaînes d'un arbre React, propriétés des composants clients comprises (ce qui part au navigateur). */
function textesDe(valeur: unknown, vus = new Set<unknown>()): string[] {
  if (valeur === null || valeur === undefined || typeof valeur === "boolean" || typeof valeur === "function") return [];
  if (typeof valeur === "string") return [valeur];
  if (typeof valeur === "number" || typeof valeur === "bigint") return [String(valeur)];
  if (valeur instanceof Date) return [valeur.toISOString()];
  if (typeof valeur !== "object" || vus.has(valeur)) return [];
  vus.add(valeur);
  if (Array.isArray(valeur)) return valeur.flatMap((v) => textesDe(v, vus));
  if (isValidElement(valeur)) return textesDe(valeur.props, vus);
  return Object.values(valeur).flatMap((v) => textesDe(v, vus));
}

/** Premier composant asynchrone de l'arbre (celui que la page place sous <Suspense>), ou celui qui porte ce nom. */
function composant(noeud: ReactNode, nom?: string): ReactElement | null {
  if (Array.isArray(noeud)) {
    for (const enfant of noeud as ReactNode[]) {
      const trouve = composant(enfant, nom);
      if (trouve) return trouve;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode }>(noeud)) return null;
  const type = noeud.type;
  if (typeof type === "function" && (nom ? type.name === nom : type.constructor.name === "AsyncFunction")) return noeud;
  return composant(noeud.props.children, nom);
}
/** Type (« a », Link…) de chaque élément de l'arbre dont le lien `href` vaut `cible`. */
function liensVers(noeud: unknown, cible: string, vus = new Set<unknown>()): unknown[] {
  if (noeud === null || typeof noeud !== "object" || vus.has(noeud)) return [];
  vus.add(noeud);
  if (Array.isArray(noeud)) return noeud.flatMap((n) => liensVers(n, cible, vus));
  if (!isValidElement<{ href?: unknown; children?: ReactNode }>(noeud)) return [];
  const ici = noeud.props.href === cible ? [noeud.type] : [];
  return [...ici, ...liensVers(noeud.props.children, cible, vus)];
}

/** Exécute ce composant serveur et renvoie son arbre. */
async function executer(page: ReactNode, nom?: string): Promise<ReactNode> {
  const element = composant(page, nom);
  if (!element) throw new Error(`Composant ${nom ?? "asynchrone"} introuvable`);
  return (element.type as (props: unknown) => Promise<ReactNode>)(element.props);
}
/** HTML et données envoyées au navigateur d'un arbre. */
const contenuDe = (arbre: ReactNode) => `${html(arbre)}\n${textesDe(arbre).join("\n")}`;

/** Cible d'un redirect() levé par `f`, ou null s'il n'y en a pas. */
async function redirectionDe(f: () => Promise<unknown>): Promise<string | null> {
  try {
    await f();
    return null;
  } catch (erreur) {
    const digest = (erreur as { digest?: string }).digest;
    if (digest?.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
    throw erreur;
  }
}
async function estIntrouvable(f: () => Promise<unknown>): Promise<boolean> {
  try {
    await f();
    return false;
  } catch (erreur) {
    if ((erreur as { digest?: string }).digest?.startsWith("NEXT_HTTP_ERROR_FALLBACK;404")) return true;
    throw erreur;
  }
}

// ---------- Navigateurs ----------

let jetonAdmin = "";

function enAdmin() {
  base.cookies.clear();
  base.membre = null;
  base.cookies.set("clans_admin", jetonAdmin);
}
function anonyme() {
  base.cookies.clear();
  base.membre = null;
}

/** Connexion à l'espace par code email (Server Functions de /cloves/connexion), code relu dans l'email reçu. */
async function seConnecter(p: Personne) {
  anonyme();
  const avant = base.emails.length;
  expect(await demanderCodeCloves(p.email)).toMatchObject({ ok: true });
  const courrier = base.emails.slice(avant).find((e) => e.a === p.email && e.sujet === "Ton code CLOVES");
  if (!courrier) throw new Error(`Aucun code CLOVES reçu par ${p.cle}`);
  const code = courrier.texte.match(/\b(\d{6})\b/)![1];
  expect(await entrerEspaceCloves(p.email, code)).toEqual({ ok: true });
  p.jeton = base.cookies.get("clans_cloves") ?? null;
  expect(p.jeton).not.toBeNull();
  p.sessionJusquA = Date.now() + 30 * JOUR;
}
/** Navigateur de `p` : sa session membre, ou sa session CLOVES (rouverte par code si elle a expiré). */
async function en(p: Personne) {
  if (!p.sessionMembre && (!p.jeton || Date.now() >= p.sessionJusquA)) await seConnecter(p);
  base.cookies.clear();
  base.membre = p.sessionMembre ? p.membre : null;
  if (!p.sessionMembre && p.jeton) base.cookies.set("clans_cloves", p.jeton);
}

/** Page de l'espace vue par `p` : aucune identité d'un autre participant, ni affichée ni envoyée au navigateur. */
async function vue(p: Personne, page: () => ReactNode): Promise<string> {
  await en(p);
  const contenu = contenuDe(await executer(page()));
  expect.soft(fuites(contenu, p), `ce que voit ${p.cle}`).toEqual([]);
  return contenu;
}
const vueEnTete = (p: Personne) => vue(p, () => EspaceLayout({ children: null, params: Promise.resolve({}) } as never));
const vueAccueil = (p: Personne) =>
  vue(p, () => PageAccueil({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as never));
const vueProfils = (p: Personne) => vue(p, () => PageProfils());
const vueMatchs = (p: Personne) => vue(p, () => PageMatchs());
const vueFinal = (p: Personne) => vue(p, () => PageFinal());
const vueConversation = (p: Personne, autre: Personne) =>
  vue(p, () => PageConversation({ params: Promise.resolve({ identifiant: autre.identifiant! }) } as never));

/** Page publique /cloves (sans session) : jamais une identité ni le lieu. */
async function pagePublique(): Promise<string> {
  anonyme();
  const contenu = contenuDe(await executer(PageCloves(), "PresentationCloves"));
  expect.soft(fuites(contenu), "page publique").toEqual([]);
  expect.soft(contenu, "lieu jamais sur la page publique").not.toContain("Villa Lumière");
  return contenu;
}

// ---------- Admin ----------

type PageAdmin = (props: { params: Promise<object>; searchParams: Promise<Record<string, string>> }) => ReactNode;
async function pageAdmin(Page: unknown, editionId: number, parametres: Record<string, string> = {}) {
  enAdmin();
  const arbre = await executer(
    (Page as PageAdmin)({ params: Promise.resolve({}), searchParams: Promise.resolve({ edition: String(editionId), ...parametres }) }),
  );
  return contenuDe(arbre);
}
async function pagesAdmin(editionId: number) {
  return {
    tableau: await pageAdmin(AdminTableau, editionId),
    inscriptions: await pageAdmin(AdminInscriptions, editionId),
    paiements: await pageAdmin(AdminPaiements, editionId),
    profils: await pageAdmin(AdminProfils, editionId),
    matching: await pageAdmin(AdminMatching, editionId),
    signalements: await pageAdmin(AdminSignalements, editionId),
    rendezVous: await pageAdmin(AdminRendezVous, editionId),
  };
}
const identitesAdmin = () => tous.flatMap((p) => [p.prenom, p.nom, p.email, p.telephone, ...p.autresEmails]);
const identitesDans = (texte: string) => identitesAdmin().filter((i) => texte.includes(i));

/**
 * Cloisonnement de l'admin (spec 5.11) : avant la fermeture du choix final, aucune page ne montre un CLV avec une
 * identité, sauf un paiement à rembourser (`clvsARembourser`). Inscriptions et Paiements : identités sans CLV ;
 * Signalements : CLV sans identité ; tableau de bord, Profils, Matching : ni l'un ni l'autre.
 */
async function verifierCloisonnement(editionId: number, apresFermeture: boolean, clvsARembourser: string[] = []) {
  const pages = await pagesAdmin(editionId);
  expect.soft(clvsDe(pages.inscriptions), "Inscriptions : aucun CLV").toEqual([]);
  expect.soft(clvsDe(pages.paiements), "Paiements : CLV des seuls paiements à rembourser").toEqual(
    [...clvsARembourser].sort(),
  );
  for (const nom of ["tableau", "profils", "matching"] as const) {
    expect.soft(clvsDe(pages[nom]), `${nom} : aucun CLV`).toEqual([]);
    expect.soft(identitesDans(pages[nom]), `${nom} : aucune identité`).toEqual([]);
  }
  expect.soft(identitesDans(pages.signalements), "Signalements : aucune identité").toEqual([]);
  if (!apresFermeture) {
    expect.soft(clvsDe(pages.rendezVous), "Rendez-vous avant la fermeture : aucun CLV").toEqual([]);
    expect.soft(identitesDans(pages.rendezVous), "Rendez-vous avant la fermeture : aucune identité").toEqual([]);
  }
  return pages;
}

/** Tuiles « valeur / libellé » d'une page de l'admin (tableau de bord, Matching). */
function tuiles(contenu: string): Record<string, string> {
  return Object.fromEntries(
    [...contenu.matchAll(/<p[^>]*>([^<]*)<\/p><p[^>]*>([^<]*)<\/p>/g)].map((m) => [m[2], m[1]]),
  );
}
type Tableau = {
  payees: string;
  femmes: string;
  hommes: string;
  valides: number;
  enAttente: number;
  matchs: number;
  aRembourser: number;
  signalements: number;
};
function verifierTableau(contenu: string, t: Tableau) {
  // Remplissage : part des places payées (confirmés / places), arrondie.
  const [confirmes, places] = t.payees.split(" / ").map(Number);
  expect.soft(contenu, "remplissage").toContain(`>${Math.round((100 * confirmes) / places)} %<`);
  expect.soft(tuiles(contenu), "tableau de bord").toMatchObject({
    "Inscriptions payées": t.payees,
    Femmes: t.femmes,
    Hommes: t.hommes,
    "Profils validés": String(t.valides),
    "En attente de validation": String(t.enAttente),
    "Matchs générés": String(t.matchs),
    "Paiements à rembourser": String(t.aRembourser),
    "Signalements en attente": String(t.signalements),
  });
}

const formulaire = (champs: Record<string, string>) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

// ---------- Emails ----------

type Modele = TacheNotification["modele"];
let repere = 0;
/** Emails programmés depuis l'appel précédent : modèles et destinataires exacts. */
function attendreEmails(attendus: Partial<Record<Modele, (Personne | string)[]>>, message = "emails") {
  const nouveaux = base.envois.slice(repere);
  repere = base.envois.length;
  const obtenus: Record<string, string[]> = {};
  for (const { tache } of nouveaux) (obtenus[tache.modele] ??= []).push(tache.email);
  for (const liste of Object.values(obtenus)) liste.sort();
  const voulus = Object.fromEntries(
    Object.entries(attendus).map(([modele, qui]) => [modele, qui!.map((q) => (typeof q === "string" ? q : q.email)).sort()]),
  );
  expect.soft(obtenus, message).toEqual(voulus);
  verifierEmails(nouveaux);
  return nouveaux.map((n) => n.tache);
}
/**
 * Chaque email rendu : adressé à un participant connu, à son prénom, sans l'identité de personne d'autre, et sans
 * CLV sauf le sien (confirmation) ou celui de l'expéditeur d'un message.
 */
function verifierEmails(envois = base.envois) {
  for (const { tache, rendu } of envois) {
    const destinataire = parEmail(tache.email);
    expect.soft(destinataire, `destinataire inconnu ${tache.email}`).toBeDefined();
    expect.soft(rendu?.a).toBe(tache.email);
    if ("prenom" in tache) expect.soft(tache.prenom, `${tache.modele} à ${tache.email}`).toBe(destinataire?.prenom);
    const contenu = `${rendu?.sujet}\n${rendu?.texte}\n${rendu?.html}`;
    expect.soft(fuites(contenu, destinataire), `email ${tache.modele} à ${tache.email}`).toEqual([]);
    const permis =
      tache.modele === "cloves-confirme" ? [tache.identifiant] : tache.modele === "cloves-message" ? [tache.expediteur] : [];
    expect.soft(clvsDe(contenu), `CLV de l'email ${tache.modele} à ${tache.email}`).toEqual(permis);
  }
}
/** Codes de connexion : rien d'autre que le code et le prénom du destinataire. */
function verifierCodes() {
  for (const rendu of base.emails.filter((e) => e.sujet === "Ton code CLOVES")) {
    expect.soft(fuites(`${rendu.texte}\n${rendu.html}`, parEmail(rendu.a))).toEqual([]);
    expect.soft(clvsDe(`${rendu.texte}\n${rendu.html}`)).toEqual([]);
  }
}
const codesEnvoyesA = (p: Personne) => base.emails.filter((e) => e.a === p.email && e.sujet === "Ton code CLOVES").length;

// ---------- Base ----------

const lire = async (p: Personne) => {
  const [ligne] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id!));
  return ligne;
};
async function statuts(editionId: number): Promise<Record<string, StatutParticipant>> {
  const lignes = await db
    .select({ email: clovesParticipants.email, statut: clovesParticipants.statut })
    .from(clovesParticipants)
    .where(eq(clovesParticipants.editionId, editionId));
  return Object.fromEntries(lignes.map((l) => [parEmail(l.email)?.cle ?? l.email, l.statut]));
}
async function relireIdentifiants() {
  for (const p of tous) {
    if (!p.id) continue;
    p.identifiant = (await lire(p)).identifiant;
  }
}

// ---------- Paiement ----------

const reponsesPasserelle = new Map<string, Record<string, unknown>>();
const requetePaiement = (p: Personne) =>
  new Request("http://localhost/api/cloves/paiement", {
    method: "POST",
    body: JSON.stringify({ pays: "CI", operateur: "orange", telephonePaiement: p.saisie }),
  });
/** Lance le paiement de `p` depuis son espace (route POST), la passerelle répondant `reponse`. */
async function lancerPaiement(p: Personne, reponse: Record<string, unknown>) {
  await en(p);
  vi.mocked(creerPayin).mockResolvedValueOnce(reponse);
  const resultat = await lancerPaiementRoute(requetePaiement(p));
  return { status: resultat.status, corps: (await resultat.json()) as Record<string, string> };
}
/** Webhook de la passerelle pour cette référence, la passerelle disant le paiement réussi. */
async function webhookReussi(reference: string, montant: number) {
  reponsesPasserelle.set(reference, { status: "SUCCESS", amount: montant, is_terminal: true });
  anonyme();
  const reponse = await webhookRoute(
    new Request("http://localhost/webhooks/payment", { method: "POST", body: JSON.stringify({ order_id: reference }) }),
  );
  return reponse.json();
}

// ---------- Données de l'édition ----------

const EDITION_A = {
  titre: "Édition février 2027",
  accroche: "Là où les belles histoires commencent.",
  description: "Une soirée pour se découvrir sans se voir.",
  lieu: "Villa Lumière, Abidjan Cocody",
  inscriptionsFermeesLe: "2027-01-14T23:00",
  selectionOuverteLe: "2027-01-18T09:00",
  matchsRevelesLe: "2027-01-25T09:00",
  choixFinalOuvertLe: "2027-02-03T09:00",
  choixFinalFermeLe: "2027-02-06T21:00",
  rendezVousLe: "2027-02-13T18:00",
  finLe: "2027-02-14T00:00",
  placesFemmes: "3",
  placesHommes: "3",
  ageMin: "25",
  ageMax: "45",
  prixMembre: "15000",
  prixNonMembre: "25000",
  selectionsMax: "2",
  reglement: "Bienveillance, discrétion et respect de l’anonymat de chacun.",
};
/** Édition suivante, publiée le lendemain de l'archivage de la première. */
const EDITION_B = {
  ...EDITION_A,
  titre: "Édition juillet 2027",
  inscriptionsFermeesLe: "2027-05-31T23:00",
  selectionOuverteLe: "2027-06-04T09:00",
  matchsRevelesLe: "2027-06-11T09:00",
  choixFinalOuvertLe: "2027-06-25T09:00",
  choixFinalFermeLe: "2027-06-28T21:00",
  rendezVousLe: "2027-07-10T18:00",
  finLe: "2027-07-11T00:00",
  placesFemmes: "20",
  placesHommes: "20",
  selectionsMax: "5",
};
let edition: EditionCloves;
let editionB: EditionCloves;
const relireEdition = async (id: number) => (await db.select().from(clovesEditions).where(eq(clovesEditions.id, id)))[0];

/** Formulaire d'inscription /cloves/inscription. */
function formulaireInscription(p: Personne, commeMembre: boolean, email = p.email, saisie = p.saisie) {
  const f = new FormData();
  if (commeMembre) f.set("commeMembre", "1");
  else {
    f.set("prenom", p.prenom);
    f.set("nom", p.nom);
    f.set("email", email);
    f.set("telephone", saisie);
  }
  f.set("dateNaissance", p.dateNaissance);
  f.set("genre", p.genre);
  for (const interet of p.interets) f.append("interets", interet);
  f.set("presentation", p.presentation);
  f.set("reglementAccepte", "on");
  return f;
}

// =====================================================================================================

describe("Parcours complet d'une édition CLOVES", () => {
  it("1. Création et publication de l'édition par l'admin ; page publique", async () => {
    const [admin] = await db.insert(administrateurs).values({ email: "equipe@clans.test", prenom: "Ama" }).returning();
    jetonAdmin = "jeton-admin-parcours";
    await db
      .insert(sessionsAdmin)
      .values({ id: empreinteJeton(jetonAdmin), adminId: admin.id, expireLe: new Date("2028-12-31T00:00:00Z") });
    awa.membre = await creerMembre(db, { prenom: awa.prenom, nom: awa.nom, email: awa.email, telephone: awa.telephone });
    awa.sessionMembre = true;
    franck.membre = await creerMembre(db, {
      prenom: franck.prenom,
      nom: franck.nom,
      email: franck.email,
      telephone: franck.telephone,
    });

    // Avant toute publication : la page publique attend la prochaine édition.
    expect(await pagePublique()).toContain("La prochaine édition de CLOVES se prépare");

    enAdmin();
    const creation = await actionCreerEditionCloves(null, formulaire(EDITION_A)).then(
      () => null,
      (e: unknown) => e as { digest?: string },
    );
    [edition] = await db.select().from(clovesEditions).where(eq(clovesEditions.titre, EDITION_A.titre));
    expect(edition).toMatchObject({ statut: "brouillon", placesFemmes: 3, placesHommes: 3, selectionsMax: 2 });
    expect(creation?.digest).toContain(`;/admin/cloves/editions/${edition.id};`);
    // Brouillon : toujours rien sur /cloves.
    expect(await pagePublique()).toContain("La prochaine édition de CLOVES se prépare");

    enAdmin();
    expect(await actionPublierEditionCloves(null, formulaire({ id: String(edition.id) }))).toMatchObject({ ok: true });
    edition = await relireEdition(edition.id);
    expect(edition.statut).toBe("publiee");

    const publique = await pagePublique();
    expect.soft(publique).toContain("Tenter l’expérience");
    expect.soft(publique).toContain(fcfa(15_000));
    expect.soft(publique).toContain(fcfa(25_000));
    expect.soft(publique).toMatch(/Femmes : <strong>3 places<\/strong> · Hommes : <strong>3 places<\/strong>/);
    expect.soft(publique).toContain("De 25 à 45 ans");
    // Éléments de la page publique (revue : jamais vérifiés jusqu'ici).
    expect.soft(publique).toContain("Une expérience signée CLANS");
    expect.soft(publique).toContain("6 participants. Des inconnus.");
    for (const etape of ["Découvrir", "Se choisir", "Se rencontrer"]) expect.soft(publique).toContain(etape);
    expect.soft(publique).toMatch(/<a href="\/cloves\/connexion"[^>]*>J’ai déjà un espace CLOVES<\/a>/);
    // Pas d'affiche sans image (l'édition de ce parcours n'en a pas).
    expect.soft(publique).not.toMatch(/<img[^>]*\/api\/cloves\/editions\//);
    // Vers la connexion CLOVES (page non suivie) : <a>, chargement complet, jamais Link (GTM et pixel resteraient
    // chargés, voir estPageSuivie).
    anonyme();
    expect.soft(liensVers(await executer(PageCloves(), "PresentationCloves"), "/cloves/connexion")).toEqual(["a"]);

    const pages = await verifierCloisonnement(edition.id, false);
    verifierTableau(pages.tableau, {
      payees: "0 / 6", femmes: "0 / 3", hommes: "0 / 3", valides: 0, enAttente: 0, matchs: 0, aRembourser: 0, signalements: 0,
    });
    expect.soft(pages.tableau).toContain("Inscriptions ouvertes");
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
    attendreEmails({});
  }, LONG);

  it("2. Inscriptions : membres par leur session, non-membres par le formulaire", async () => {
    allerA("2027-01-05T10:00:00Z");
    // Un membre qui passe par le formulaire public est renvoyé vers sa session membre.
    anonyme();
    expect(await inscrireCloves(null, formulaireInscription(franck, false))).toEqual({
      ok: false,
      message: "Tu es déjà membre CLANS : connecte-toi à ton espace membre pour t’inscrire au tarif membre.",
    });

    for (const p of [awa, franck]) {
      anonyme();
      base.membre = p.membre;
      expect(await inscrireCloves(null, formulaireInscription(p, true)), p.cle).toEqual({ ok: true });
    }
    for (const p of [bintou, clarisse, delphine, emmanuel, gerard, herve, ibrahim]) {
      anonyme();
      expect(await inscrireCloves(null, formulaireInscription(p, false)), p.cle).toEqual({ ok: true });
    }
    // Doublon : même email, même édition. Même réponse qu'une inscription reçue (anonymat : le formulaire public
    // ne révèle pas qui participe), mais aucune seconde inscription (9 lignes ci-dessous).
    anonyme();
    expect(await inscrireCloves(null, formulaireInscription(bintou, false))).toEqual({ ok: true });

    const lignes = await db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, edition.id));
    expect(lignes).toHaveLength(9);
    for (const p of tous) {
      const ligne = lignes.find((l) => l.email === p.email)!;
      expect(ligne, p.cle).toBeDefined();
      p.id = ligne.id;
      expect.soft(ligne, p.cle).toMatchObject({
        statut: "en_attente",
        identifiant: null,
        telephone: p.telephone,
        membreId: p.membre?.id ?? null,
        presentation: p.presentation,
      });
    }

    attendreEmails({ "cloves-inscription": tous });

    // Un participant en attente ouvre son espace par code : profil en cours de validation, aucun CLV.
    const accueil = await vueAccueil(bintou);
    expect.soft(accueil).toContain("Ton profil est en cours de validation");
    expect.soft(clvsDe(accueil)).toEqual([]);
    // Adresse inconnue : même réponse, aucun email.
    anonyme();
    const emailsAvant = base.emails.length;
    expect(await demanderCodeCloves("inconnu@exemple.ci")).toMatchObject({ ok: true });
    expect(base.emails.length).toBe(emailsAvant);

    const pages = await verifierCloisonnement(edition.id, false);
    verifierTableau(pages.tableau, {
      payees: "0 / 6", femmes: "0 / 3", hommes: "0 / 3", valides: 0, enAttente: 9, matchs: 0, aRembourser: 0, signalements: 0,
    });
    for (const p of tous) expect.soft(pages.inscriptions, `fiche de ${p.cle}`).toContain(`${p.prenom} ${p.nom}`);
    // Témoins : les détecteurs voient bien une identité ou un CLV quand il y en a.
    expect(identitesDans(pages.inscriptions)).toContain(bintou.email);
    expect(fuites(`Salut ${emmanuel.prenom} !`, awa)).toEqual([`emmanuel:${emmanuel.prenom}`]);
    expect(clvsDe("CLV-007 et CLANS-CLV-123ABC-XYZ, CLV-0071")).toEqual(["CLV-007"]);
    expect.soft(pages.inscriptions).toContain("À valider : 4 femmes · 5 hommes");
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
  }, LONG);

  it("3. L'admin refuse une inscription et valide les autres", async () => {
    allerA("2027-01-10T09:00:00Z");
    enAdmin();
    expect(
      await actionRefuserParticipantCloves(
        null,
        formulaire({ participantId: delphine.id!, motif: "Édition complète pour ce profil." }),
      ),
    ).toEqual({ ok: true, message: "Inscription refusée." });
    for (const p of [awa, bintou, clarisse, emmanuel, franck, gerard, herve]) {
      enAdmin();
      expect(await actionValiderParticipantCloves(null, formulaire({ participantId: p.id! })), p.cle).toMatchObject({ ok: true });
    }
    const envoyes = attendreEmails({ "cloves-refuse": [delphine], "cloves-valide": [awa, bintou, clarisse, emmanuel, franck, gerard, herve] });
    expect.soft(envoyes.find((t) => t.modele === "cloves-refuse")).toMatchObject({ motif: "Édition complète pour ce profil." });

    expect(await statuts(edition.id)).toEqual({
      awa: "valide", bintou: "valide", clarisse: "valide", delphine: "refuse", emmanuel: "valide", franck: "valide",
      gerard: "valide", herve: "valide", ibrahim: "en_attente",
    });
    // Refusée : plus d'espace, aucun code envoyé.
    anonyme();
    const codesAvant = codesEnvoyesA(delphine);
    await demanderCodeCloves(delphine.email);
    expect(codesEnvoyesA(delphine)).toBe(codesAvant);

    const pages = await verifierCloisonnement(edition.id, false);
    verifierTableau(pages.tableau, {
      payees: "0 / 6", femmes: "0 / 3", hommes: "0 / 3", valides: 7, enAttente: 1, matchs: 0, aRembourser: 0, signalements: 0,
    });
  }, LONG);

  it("4. Paiements : tarif membre ou non-membre, webhook, échec puis nouvel essai, identifiants CLV", async () => {
    allerA("2027-01-11T10:00:00Z");
    vi.mocked(statutPaiement).mockImplementation(
      async (reference: string) => reponsesPasserelle.get(reference) ?? { status: "PENDING", is_terminal: false },
    );

    // Awa (membre, session membre) : tarif membre, confirmée par le webhook.
    const accueilAwa = await vueAccueil(awa);
    expect.soft(accueilAwa).toContain(fcfa(15_000));
    const pAwa = await lancerPaiement(awa, { success: true, status: "PENDING" });
    expect(pAwa).toMatchObject({ status: 200, corps: { statut: "pending" } });
    expect(vi.mocked(creerPayin).mock.calls.at(-1)![0]).toMatchObject({ amount: 15_000 });
    expect(await webhookReussi(pAwa.corps.reference, 15_000)).toEqual({ received: true, found: true, etat: "paye" });
    const identifiantAwa = (await lire(awa)).identifiant;
    // La passerelle rejoue le webhook : même réponse, aucun second email ni second identifiant.
    expect(await webhookReussi(pAwa.corps.reference, 15_000)).toEqual({ received: true, found: true, etat: "paye" });
    expect((await lire(awa)).identifiant).toBe(identifiantAwa);

    // Bintou (non-membre) : premier paiement refusé, puis un nouvel essai réussi (relecture par l'espace).
    allerA("2027-01-11T10:10:00Z");
    expect.soft(await vueAccueil(bintou)).toContain(fcfa(25_000));
    const echec = await lancerPaiement(bintou, { success: false, status: "FAILED", message: "Solde insuffisant." });
    expect(echec.corps).toMatchObject({ statut: "error", message: "Solde insuffisant." });
    const [paiementEchoue] = await db.select().from(clovesPaiements).where(eq(clovesPaiements.participantId, bintou.id!));
    expect(paiementEchoue).toMatchObject({ statut: "echoue", montant: 25_000, tarif: "non_membre" });
    allerA("2027-01-11T10:12:00Z");
    const essai = await lancerPaiement(bintou, { success: true, status: "PENDING" });
    expect(essai.corps).toMatchObject({ statut: "pending" });
    reponsesPasserelle.set(essai.corps.reference, { status: "SUCCESS", amount: 25_000, is_terminal: true });
    await en(bintou);
    const relu = await relirePaiementRoute(new Request("http://localhost"), {
      params: Promise.resolve({ reference: essai.corps.reference }),
    });
    expect(await relu.json()).toEqual({ statut: "paid", reference: essai.corps.reference });

    // Clarisse adhère à CLANS après son inscription : le tarif se calcule au lancement du paiement (spec 5.11),
    // tarif membre et fiche rattachée. Emmanuel : payé tout de suite. Franck (membre, entre par code) : membre.
    allerA("2027-01-11T10:15:00Z");
    clarisse.membre = await creerMembre(db, {
      prenom: clarisse.prenom,
      nom: clarisse.nom,
      email: clarisse.email,
      telephone: clarisse.telephone,
    });
    allerA("2027-01-11T10:20:00Z");
    expect.soft(await vueAccueil(clarisse)).toContain(fcfa(15_000));
    const pClarisse = await lancerPaiement(clarisse, { success: true, status: "PENDING" });
    expect(vi.mocked(creerPayin).mock.calls.at(-1)![0]).toMatchObject({ amount: 15_000 });
    expect(await webhookReussi(pClarisse.corps.reference, 15_000)).toMatchObject({ etat: "paye" });
    expect((await lire(clarisse)).membreId).toBe(clarisse.membre.id);
    allerA("2027-01-11T10:30:00Z");
    expect((await lancerPaiement(emmanuel, { success: true, status: "SUCCESS" })).corps).toMatchObject({ statut: "paid" });
    allerA("2027-01-11T10:40:00Z");
    const pFranck = await lancerPaiement(franck, { success: true, status: "PENDING" });
    expect(vi.mocked(creerPayin).mock.calls.at(-1)![0]).toMatchObject({ amount: 15_000 });
    expect(await webhookReussi(pFranck.corps.reference, 15_000)).toMatchObject({ etat: "paye" });

    // Statuts, tarifs, identifiants CLV uniques.
    expect(await statuts(edition.id)).toMatchObject({
      awa: "confirme", bintou: "confirme", clarisse: "confirme", emmanuel: "confirme", franck: "confirme",
      gerard: "valide", herve: "valide", ibrahim: "en_attente",
    });
    await relireIdentifiants();
    const clvs = [awa, bintou, clarisse, emmanuel, franck].map((p) => p.identifiant);
    for (const clv of clvs) expect(clv).toMatch(/^CLV-\d{3}$/);
    expect(new Set(clvs).size).toBe(5);
    const paiements = await db.select().from(clovesPaiements).where(eq(clovesPaiements.editionId, edition.id));
    const reussis = paiements.filter((pa) => pa.statut === "reussi");
    expect(reussis.map((pa) => [parEmail(tous.find((p) => p.id === pa.participantId)!.email)!.cle, pa.tarif, pa.montant]).sort())
      .toEqual([
        ["awa", "membre", 15_000], ["bintou", "non_membre", 25_000], ["clarisse", "membre", 15_000],
        ["emmanuel", "non_membre", 25_000], ["franck", "membre", 15_000],
      ]);

    const envoyes = attendreEmails({ "cloves-confirme": [awa, bintou, clarisse, emmanuel, franck] });
    for (const tache of envoyes) {
      if (tache.modele === "cloves-confirme") expect.soft(tache.identifiant).toBe(parEmail(tache.email)!.identifiant);
    }
    // Meta : un achat par confirmation, libellé neutre, sans identité.
    const evenements = vi.mocked(signalerAMeta).mock.calls.map((c) => c[0]);
    expect.soft(evenements).toHaveLength(5);
    for (const evenement of evenements) {
      expect.soft(evenement).toMatchObject({ nom: "Purchase", contenu: "Expérience CLANS" });
      expect.soft(Object.keys(evenement.personne ?? {})).toEqual(["idExterne"]);
      expect.soft(fuites(JSON.stringify({ ...evenement, personne: undefined }))).toEqual([]);
    }
    // La confirmation d'un membre ne va pas dans sa boîte de messages CLANS (lisible par l'admin).
    expect.soft(await db.select().from(messages)).toEqual([]);

    // L'en-tête de l'espace montre le CLV, jamais l'identité ; le lieu aux confirmés seulement.
    const enTete = await vueEnTete(awa);
    expect.soft(enTete).toContain(awa.identifiant!);
    expect.soft(enTete).toContain("Participation confirmée");
    expect.soft(await vueAccueil(awa)).toContain("Villa Lumière");
    expect.soft(await vueAccueil(gerard)).not.toContain("Villa Lumière");

    // Page publique : complet pour les femmes, une place pour les hommes.
    expect.soft(await pagePublique()).toMatch(/Femmes : <strong>complet<\/strong> · Hommes : <strong>1 place<\/strong>/);

    const pages = await verifierCloisonnement(edition.id, false);
    verifierTableau(pages.tableau, {
      payees: "5 / 6", femmes: "3 / 3", hommes: "2 / 3", valides: 7, enAttente: 1, matchs: 0, aRembourser: 0, signalements: 0,
    });
    for (const p of [awa, bintou, clarisse, emmanuel, franck]) {
      expect.soft(pages.paiements, `paiement de ${p.cle} sans CLV`).toContain(`${p.prenom} ${p.nom}`);
    }
  }, LONG);

  it("5. Fin des inscriptions ; paiement lancé avant l'ouverture de la sélection ; « complet » pour les hommes", async () => {
    allerA("2027-01-15T09:00:00Z");
    anonyme();
    const tardif = personne("tardif", "Tardivio", "Retardel", 10, "homme", "1990-01-01", ["Sport", "Musique", "Danse"],
      "Toujours en retard mais toujours souriant.");
    expect(await inscrireCloves(null, formulaireInscription(tardif, false))).toEqual({
      ok: false,
      message: "Les inscriptions à CLOVES sont fermées.",
    });
    expect.soft(await pagePublique()).toContain("Les inscriptions sont closes pour cette édition.");
    expect.soft((await pagesAdmin(edition.id)).tableau).toContain("Validation des profils");

    // Dix minutes avant l'ouverture de la sélection, Gérard lance son paiement ; la passerelle tarde.
    allerA("2027-01-18T08:50:00Z");
    const pGerard = await lancerPaiement(gerard, { success: true, status: "PENDING" });
    expect(pGerard.corps).toMatchObject({ statut: "pending" });
    gerardReference = pGerard.corps.reference;
    // Hervé, validé, arrive après : la dernière place homme est réservée par ce paiement.
    allerA("2027-01-18T08:55:00Z");
    expect(await lancerPaiement(herve, { success: true, status: "PENDING" })).toEqual({
      status: 409,
      corps: { statut: "error", message: "Complet pour les hommes." },
    });
    expect.soft(await pagePublique()).toMatch(/Hommes : <strong>complet<\/strong>/);
    attendreEmails({});
  }, LONG);

  it("6. Ouverture de la sélection : clôture des non-payés, emails, puis paiement tardif accepté", async () => {
    allerA("2027-01-18T09:01:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual(["annulation_non_payes", "email_selection"]);
    // Gérard a lancé son paiement avant l'ouverture (étape 5) et il est encore en attente : sa place lui est
    // gardée jusqu'à son issue, sans email « inscription annulée » (revue : l'ancienne attente l'annulait, le
    // déconnectait et lui écrivait que son inscription était annulée alors que son paiement allait aboutir).
    expect(await statuts(edition.id)).toMatchObject({ gerard: "valide", herve: "annule", ibrahim: "annule", delphine: "refuse" });
    const envoyes = attendreEmails({
      "cloves-annule": [herve, ibrahim],
      "cloves-phase": [awa, bintou, clarisse, emmanuel, franck],
    });
    for (const t of envoyes) if (t.modele === "cloves-phase") expect.soft(t.etape).toBe("selection");
    // Une seule fois par édition.
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
    // Validation impossible désormais (même pour une inscription annulée).
    enAdmin();
    expect(await actionValiderParticipantCloves(null, formulaire({ participantId: ibrahim.id! }))).toMatchObject({ ok: false });
    attendreEmails({});

    // Gérard, resté sur la page de paiement de son espace, en suit le statut (relecture toutes les quelques
    // secondes) ; la passerelle le dit maintenant réussi. Spec 5.11 : un paiement lancé avant l'ouverture de la
    // sélection et confirmé après (webhook tardif, relecture) est accepté. Il reste connecté (pas d'annulation),
    // et peut redemander un code pour suivre son paiement.
    allerA("2027-01-18T09:02:00Z");
    reponsesPasserelle.set(gerardReference, { status: "SUCCESS", amount: 25_000, is_terminal: true });
    base.cookies.clear();
    base.membre = null;
    base.cookies.set("clans_cloves", gerard.jeton!);
    const relecture = await relirePaiementRoute(new Request("http://localhost"), {
      params: Promise.resolve({ reference: gerardReference }),
    });
    expect
      .soft({ status: relecture.status, corps: await relecture.json() }, "relecture du paiement depuis l'espace")
      .toEqual({ status: 200, corps: { statut: "paid", reference: gerardReference } });
    anonyme();
    const codesGerard = codesEnvoyesA(gerard);
    await demanderCodeCloves(gerard.email);
    expect.soft(codesEnvoyesA(gerard), "code de connexion pour suivre son paiement").toBe(codesGerard + 1);

    // Relecture automatique (pg-boss) : le paiement de Gérard est confirmé (s'il ne l'a pas été ci-dessus).
    allerA("2027-01-18T09:03:00Z");
    await relancerPaiementsClovesEnAttente();
    expect((await lire(gerard)).statut).toBe("confirme");
    await relireIdentifiants();
    expect(gerard.identifiant).toMatch(/^CLV-\d{3}$/);
    const tardifs = attendreEmails({ "cloves-confirme": [gerard], "cloves-phase": [gerard] });
    expect.soft(tardifs.find((t) => t.modele === "cloves-phase")).toMatchObject({ etape: "selection" });
    expect.soft(vi.mocked(signalerAMeta)).toHaveBeenCalledTimes(6);
    // Gérard rouvre son espace : confirmé, identifiant, lieu.
    const enTeteGerard = await vueEnTete(gerard);
    expect.soft(enTeteGerard).toContain(gerard.identifiant!);
    expect.soft(enTeteGerard).toContain("Participation confirmée");

    // Hervé, annulé : plus d'espace.
    anonyme();
    const codesHerve = codesEnvoyesA(herve);
    await demanderCodeCloves(herve.email);
    expect(codesEnvoyesA(herve)).toBe(codesHerve);

    const pages = await verifierCloisonnement(edition.id, false);
    verifierTableau(pages.tableau, {
      payees: "6 / 6", femmes: "3 / 3", hommes: "3 / 3", valides: 6, enAttente: 0, matchs: 0, aRembourser: 0, signalements: 0,
    });
    expect.soft(pages.tableau).toContain("Sélection des profils");
  }, LONG);

  it("7. Sélection : profils anonymes de l'autre genre, cœurs, limite, choix unilatéraux invisibles", async () => {
    allerA("2027-01-19T12:00:00Z");
    // Chaque confirmé voit les 3 profils de l'autre genre, Gérard compris (confirmé après l'ouverture).
    for (const p of [awa, bintou, clarisse, emmanuel, franck, gerard]) {
      const profils = await vueProfils(p);
      const autres = (p.genre === "femme" ? [emmanuel, franck, gerard] : [awa, bintou, clarisse]).map((q) => q.identifiant!);
      expect.soft(clvsDe(profils).filter((c) => c !== p.identifiant), `profils vus par ${p.cle}`).toEqual([...autres].sort());
      for (const q of p.genre === "femme" ? [emmanuel, franck, gerard] : [awa, bintou, clarisse]) {
        expect.soft(profils, `présentation de ${q.cle} vue par ${p.cle}`).toContain(q.presentation);
      }
    }

    const coeur = async (p: Personne, cible: Personne) => {
      await en(p);
      return basculerSelectionCloves(cible.identifiant!);
    };
    // Bintou choisit Franck puis se ravise.
    expect(await coeur(bintou, franck)).toEqual({ ok: true, selectionne: true, total: 1 });
    expect(await coeur(bintou, franck)).toEqual({ ok: true, selectionne: false, total: 0 });
    const choix: [Personne, Personne[]][] = [
      [awa, [emmanuel, franck]],
      [bintou, [emmanuel, gerard]],
      [clarisse, [franck, gerard]],
      [emmanuel, [awa, bintou]],
      [franck, [awa, clarisse]],
      [gerard, [bintou, awa]],
    ];
    for (const [p, cibles] of choix) {
      for (const [rang, cible] of cibles.entries()) {
        expect(await coeur(p, cible), `${p.cle} → ${cible.cle}`).toEqual({ ok: true, selectionne: true, total: rang + 1 });
      }
    }
    // Limite de l'édition : 2 sélections.
    expect(await coeur(awa, gerard)).toEqual({ ok: false, message: "Limite atteinte (2 / 2) : retire un cœur pour en choisir un autre." });
    // Même genre : jamais un profil compatible.
    expect(await coeur(awa, bintou)).toEqual({ ok: false, message: "Ce profil n’est plus disponible." });

    // Gérard ne voit pas que Clarisse l'a choisi ; Awa ne voit pas que Gérard l'a choisie.
    const profilsGerard = await vueProfils(gerard);
    expect.soft(profilsGerard).toContain("2 / 2");
    const matchsAvant = await vueMatchs(awa);
    expect.soft(matchsAvant).toContain("Les matchs seront révélés le");
    expect.soft(clvsDe(matchsAvant).filter((c) => c !== awa.identifiant)).toEqual([]);

    const pages = await verifierCloisonnement(edition.id, false);
    verifierTableau(pages.tableau, {
      payees: "6 / 6", femmes: "3 / 3", hommes: "3 / 3", valides: 6, enAttente: 0, matchs: 5, aRembourser: 0, signalements: 0,
    });
    expect.soft(tuiles(pages.matching)).toMatchObject({
      "Participants confirmés": "6", "Sélections faites": "12", Matchs: "5", "Participants sans match": "0",
    });
    expect(await compteursMatching(edition.id)).toEqual({ participants: 6, selections: 12, matchs: 5, sansMatch: 0 });
    attendreEmails({});
  }, LONG);

  it("8. Révélation des matchs : email à chaque confirmé, matchs réciproques seulement, sélections figées", async () => {
    allerA("2027-01-25T09:05:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual(["email_matchs"]);
    const envoyes = attendreEmails({ "cloves-phase": [awa, bintou, clarisse, emmanuel, franck, gerard] });
    for (const t of envoyes) if (t.modele === "cloves-phase") expect.soft(t.etape).toBe("matchs");

    const matchsAttendus: [Personne, Personne[]][] = [
      [awa, [emmanuel, franck]],
      [bintou, [emmanuel, gerard]],
      [clarisse, [franck]],
      [emmanuel, [awa, bintou]],
      [franck, [awa, clarisse]],
      [gerard, [bintou]],
    ];
    for (const [p, attendus] of matchsAttendus) {
      const page = await vueMatchs(p);
      expect.soft(clvsDe(page).filter((c) => c !== p.identifiant), `matchs de ${p.cle}`).toEqual(
        attendus.map((q) => q.identifiant!).sort(),
      );
    }
    // Sélections figées.
    await en(awa);
    expect(await basculerSelectionCloves(emmanuel.identifiant!)).toEqual({
      ok: false,
      message: "La sélection des profils n’est pas ouverte en ce moment.",
    });
    expect.soft(await vueProfils(awa)).toContain("La sélection est terminée : tes choix sont figés.");
    // Une conversation sans réciprocité est introuvable (Gérard → Awa, Clarisse → Gérard).
    await en(gerard);
    expect(await estIntrouvable(() => executer(PageConversation({ params: Promise.resolve({ identifiant: awa.identifiant! }) } as never)))).toBe(true);
    expect(await envoyerMessageAction(clarisse.identifiant!, null, formulaire({ texte: "Coucou" }))).toEqual({
      ok: false,
      message: "Conversation introuvable.",
    });
    await verifierCloisonnement(edition.id, false);
    attendreEmails({});
  }, LONG);

  it("9. Messagerie : coordonnées et nom masqués, un email par 6 h, signalement, blocage", async () => {
    allerA("2027-01-26T10:00:00Z");
    await en(awa);
    expect(await envoyerMessageAction(emmanuel.identifiant!, null, formulaire({ texte: "Bonjour ! Ravie de ce match, tu cuisines quoi de bon ?" })))
      .toEqual({ ok: true });
    allerA("2027-01-26T10:05:00Z");
    await en(awa);
    expect(
      await envoyerMessageAction(
        emmanuel.identifiant!,
        null,
        formulaire({ texte: `Écris-moi au 07 07 07 07 07, sur insta @awa.kouak, ou cherche ${awa.membre!.numero} chez CLANS` }),
      ),
    ).toEqual({ ok: true });
    const messagesAwa = await db.select().from(clovesMessages).where(eq(clovesMessages.expediteurId, awa.id!));
    expect(messagesAwa).toHaveLength(2);
    expect.soft(messagesAwa[1].contenu).toContain("[coordonnée masquée]");
    expect.soft(messagesAwa[1].contenu).not.toMatch(/07 07|awa\.kouak/);
    expect.soft(messagesAwa[1].contenu, "numéro membre masqué").not.toContain(awa.membre!.numero!);
    expect.soft((await lire(awa)).masquages).toBeGreaterThan(0);

    // Emmanuel voit deux messages non lus, ouvre la conversation, répond en se nommant : son nom est masqué.
    allerA("2027-01-26T10:30:00Z");
    expect.soft(await vueMatchs(emmanuel)).toContain("2 nouveaux messages");
    const conversationEmmanuel = await vueConversation(emmanuel, awa);
    expect.soft(conversationEmmanuel).toContain("Ravie de ce match");
    await en(emmanuel);
    expect(
      await envoyerMessageAction(awa.identifiant!, null, formulaire({ texte: "Avec plaisir ! Moi c’est Emmanuelo Konanbi, je fais un super attiéké." })),
    ).toEqual({ ok: true });
    const conversationAwa = await vueConversation(awa, emmanuel);
    expect.soft(conversationAwa).toContain("[coordonnée masquée]");
    expect.soft(conversationAwa).toContain("super attiéké");

    // Bintou écrit à Gérard ; il menace ; elle signale le message.
    allerA("2027-01-26T10:50:00Z");
    await en(bintou);
    expect(await envoyerMessageAction(gerard.identifiant!, null, formulaire({ texte: "Salut, contente de ce match !" }))).toEqual({
      ok: true,
    });
    allerA("2027-01-26T11:00:00Z");
    await en(gerard);
    expect(
      await envoyerMessageAction(bintou.identifiant!, null, formulaire({ texte: "Donne-moi ton adresse ce soir, sinon tu vas le regretter." })),
    ).toEqual({ ok: true });
    const [menace] = await db.select().from(clovesMessages).where(eq(clovesMessages.expediteurId, gerard.id!));
    allerA("2027-01-26T11:30:00Z");
    expect.soft(await vueConversation(bintou, gerard)).toContain("sinon tu vas le regretter");
    await en(bintou);
    expect(
      await signalerAction(gerard.identifiant!, null, formulaire({ messageId: String(menace.id), motif: "Menaces" })),
    ).toEqual({ ok: true });

    // Clarisse bloque Franck : la conversation se ferme pour les deux.
    allerA("2027-01-26T12:00:00Z");
    await en(clarisse);
    expect(await bloquerAction(franck.identifiant!, null, new FormData())).toEqual({ ok: true });
    await en(franck);
    expect(await envoyerMessageAction(clarisse.identifiant!, null, formulaire({ texte: "Bonjour ?" }))).toEqual({
      ok: false,
      message: "Cette conversation est fermée.",
    });

    const envoyes = attendreEmails({ "cloves-message": [emmanuel, awa, gerard, bintou] });
    const expediteurs = Object.fromEntries(
      envoyes.flatMap((t) => (t.modele === "cloves-message" ? [[parEmail(t.email)!.cle, t.expediteur]] : [])),
    );
    expect.soft(expediteurs).toEqual({
      emmanuel: awa.identifiant,
      awa: emmanuel.identifiant,
      gerard: bintou.identifiant,
      bintou: gerard.identifiant,
    });

    const pages = await verifierCloisonnement(edition.id, false);
    verifierTableau(pages.tableau, {
      payees: "6 / 6", femmes: "3 / 3", hommes: "3 / 3", valides: 6, enAttente: 0, matchs: 5, aRembourser: 0, signalements: 1,
    });
    // L'admin lit le message signalé et son contexte (messages précédents de la conversation), CLV seulement.
    expect.soft(pages.signalements).toContain("sinon tu vas le regretter");
    expect.soft(pages.signalements).toContain("contente de ce match");
    expect.soft(clvsDe(pages.signalements)).toEqual([bintou.identifiant!, gerard.identifiant!].sort());
    // Mais aucune autre conversation.
    expect.soft(pages.signalements).not.toContain("Ravie de ce match");
  }, LONG);

  it("10. Exclusion depuis le signalement : paiement à rembourser, conversations fermées, exclusion gardée", async () => {
    allerA("2027-01-27T10:00:00Z");
    const signalements = await pageAdmin(AdminSignalements, edition.id);
    // L'admin exclut par le CLV lu sur le signalement : il ne connaît pas l'identité.
    const clvCible = signalements.match(/name="identifiant" value="(CLV-\d{3})"/)?.[1];
    expect(clvCible).toBe(gerard.identifiant);
    enAdmin();
    expect(
      await actionExclureParticipantCloves(
        null,
        formulaire({ editionId: String(edition.id), identifiant: clvCible!, motif: "Menaces envers une participante" }),
      ),
    ).toMatchObject({ ok: true });

    expect(await lire(gerard)).toMatchObject({ statut: "exclu", motifExclusion: "Menaces envers une participante" });
    expect(await db.select().from(clovesSessions).where(eq(clovesSessions.email, gerard.email))).toEqual([]);
    expect(await db.select().from(clovesExclusions)).toEqual([
      expect.objectContaining({ editionId: edition.id, email: gerard.email, telephone: gerard.telephone }),
    ]);
    const [paiementGerard] = await db
      .select()
      .from(clovesPaiements)
      .where(and(eq(clovesPaiements.participantId, gerard.id!), eq(clovesPaiements.statut, "reussi")));
    expect(paiementGerard).toMatchObject({ aRembourser: true, motifRemboursement: "Participant exclu ou annulé" });
    expect((await db.select().from(clovesSignalements))[0]).toMatchObject({ decision: "exclu" });

    // Gérard : sessions CLOVES fermées.
    base.cookies.clear();
    base.membre = null;
    base.cookies.set("clans_cloves", gerard.jeton!);
    expect(await participantConnecte()).toBeNull();
    expect(
      await redirectionDe(() => executer(PageAccueil({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as never))),
    ).toBe("/cloves/connexion");
    gerard.jeton = null;
    // Il peut rouvrir son espace par code (spec 5.11 : connexion par code pour tout participant) : participation
    // interrompue, plus rien à faire, rien de personne.
    const enTeteExclu = await vueEnTete(gerard);
    expect.soft(enTeteExclu).toContain("Participation interrompue");
    // Revue UX : l'onglet dit que la participation est interrompue (plus « réservé aux confirmés »).
    expect.soft(await vueMatchs(gerard)).toContain("Ta participation a été interrompue : cet onglet n’est plus accessible.");
    expect.soft(enTeteExclu).not.toContain("Bientôt disponible");
    expect.soft(await vueAccueil(gerard)).toContain("a été interrompue par l’équipe à la suite d’un signalement");
    expect.soft(clvsDe(await vueProfils(gerard)).filter((c) => c !== gerard.identifiant)).toEqual([]);
    await en(gerard);
    expect(await envoyerMessageAction(bintou.identifiant!, null, formulaire({ texte: "Désolé" }))).toMatchObject({ ok: false });

    // Bintou : Gérard sort de ses matchs, sa conversation reste lisible, fermée.
    const matchsBintou = await vueMatchs(bintou);
    expect.soft(matchsBintou).toContain(emmanuel.identifiant!);
    expect.soft(matchsBintou, "conversation fermée listée").toContain(gerard.identifiant!);
    expect.soft(matchsBintou).toContain("Ce participant a quitté l’expérience.");
    expect.soft(await vueConversation(bintou, gerard)).toContain("Ce participant a quitté l’expérience.");
    await en(bintou);
    expect(await envoyerMessageAction(gerard.identifiant!, null, formulaire({ texte: "Pourquoi ?" }))).toEqual({
      ok: false,
      message: "Ce participant a quitté l’expérience.",
    });
    // Profils : Gérard n'apparaît plus.
    expect.soft(clvsDe(await vueProfils(clarisse))).not.toContain(gerard.identifiant!);

    // Admin : la correspondance CLV ↔ identité n'apparaît que pour l'exclu (paiement à rembourser).
    const pages = await verifierCloisonnement(edition.id, false, [gerard.identifiant!]);
    expect.soft(pages.paiements).toMatch(new RegExp(`${gerard.prenom} ${gerard.nom}[\\s\\S]*${gerard.identifiant}`));
    expect.soft(pages.inscriptions).toContain("Exclu");
    verifierTableau(pages.tableau, {
      payees: "5 / 6", femmes: "3 / 3", hommes: "2 / 3", valides: 5, enAttente: 0, matchs: 4, aRembourser: 1, signalements: 0,
    });
    expect.soft(tuiles(pages.matching)).toMatchObject({
      "Participants confirmés": "5", "Sélections faites": "8", Matchs: "4", "Participants sans match": "0",
    });

    // La passerelle rejoue le webhook de Gérard : sa place n'est pas rendue, le paiement reste à rembourser.
    expect(await webhookReussi(paiementGerard.reference, 25_000)).toMatchObject({ etat: "echoue" });
    expect((await lire(gerard)).statut).toBe("exclu");

    // Remboursement fait à la main : la correspondance disparaît.
    allerA("2027-01-28T10:00:00Z");
    const reference = pages.paiements.match(/name="reference" value="(CLANS-CLV-[^"]+)"/)?.[1];
    expect(reference).toBe(paiementGerard.reference);
    enAdmin();
    expect(await actionMarquerRembourseCloves(null, formulaire({ reference: reference! }))).toMatchObject({ ok: true });
    const apres = await verifierCloisonnement(edition.id, false, []);
    verifierTableau(apres.tableau, {
      payees: "5 / 6", femmes: "3 / 3", hommes: "2 / 3", valides: 5, enAttente: 0, matchs: 4, aRembourser: 0, signalements: 0,
    });
    expect.soft(apres.paiements).toContain("Remboursé");
    expect(await webhookReussi(paiementGerard.reference, 25_000)).toMatchObject({ etat: "echoue" });
    const [rembourse] = await db.select().from(clovesPaiements).where(eq(clovesPaiements.reference, paiementGerard.reference));
    expect(rembourse).toMatchObject({ statut: "reussi", aRembourser: false, motifRemboursement: "Participant exclu ou annulé" });
    expect((await lire(gerard)).statut).toBe("exclu");
    attendreEmails({});
  }, LONG);

  it("11. Ouverture du choix final : email aux seuls participants qui ont un match disponible ; choix", async () => {
    allerA("2027-02-03T09:10:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual(["email_choix_final"]);
    const envoyes = attendreEmails({ "cloves-phase": [awa, bintou, emmanuel, franck] });
    for (const t of envoyes) if (t.modele === "cloves-phase") expect.soft(t.etape).toBe("choix_final");

    // Options : les matchs non bloqués ; Clarisse (match bloqué, l'autre exclu) n'en a aucun.
    const finalAwa = await vueFinal(awa);
    expect.soft(clvsDe(finalAwa)).toEqual([emmanuel.identifiant!, franck.identifiant!].sort());
    const finalClarisse = await vueFinal(clarisse);
    expect.soft(clvsDe(finalClarisse).filter((c) => c !== clarisse.identifiant)).toEqual([]);

    allerA("2027-02-04T10:00:00Z");
    const choisir = async (p: Personne, cible: Personne) => {
      await en(p);
      return choisirFinalCloves(cible.identifiant!);
    };
    expect(await choisir(awa, franck)).toEqual({ ok: true });
    expect(await choisir(awa, emmanuel)).toEqual({ ok: true }); // change d'avis
    expect(await choisir(emmanuel, awa)).toEqual({ ok: true });
    expect(await choisir(bintou, emmanuel)).toEqual({ ok: true });
    expect(await choisir(franck, awa)).toEqual({ ok: true });
    const indisponible = { ok: false, message: "Ce match n’est plus disponible pour le choix final." };
    expect(await choisir(clarisse, franck)).toEqual(indisponible);
    expect(await choisir(bintou, gerard)).toEqual(indisponible);
    expect(await db.select().from(clovesChoixFinaux)).toHaveLength(4);

    // Admin : rien avant la fermeture.
    const pages = await verifierCloisonnement(edition.id, false, []);
    expect.soft(pages.rendezVous).toContain("Disponible après la fermeture du choix final");
    expect.soft(await db.select().from(clovesDuos)).toEqual([]);
    attendreEmails({});
  }, LONG);

  it("12. Fermeture du choix final : duo affiché avant la tâche, figé, emails de résultat, vue admin du jour J", async () => {
    allerA("2027-02-06T21:02:00Z");
    // Awa ouvre l'onglet Final avant le passage de la tâche : son vrai résultat.
    const finalAwa = await vueFinal(awa);
    expect.soft(finalAwa).toContain("Vous vous êtes choisis mutuellement");
    expect.soft(finalAwa).toContain(emmanuel.identifiant!);
    const finalBintou = await vueFinal(bintou);
    expect.soft(finalBintou).toContain("Pas de duo cette fois-ci");
    await en(bintou);
    expect(await choisirFinalCloves(emmanuel.identifiant!)).toEqual({
      ok: false,
      message: "Le choix final n’est pas ouvert en ce moment.",
    });

    // Vue admin du jour J : duos et liste d'accueil, avec identités et CLV.
    const rendezVous = await pageAdmin(AdminRendezVous, edition.id);
    expect.soft(rendezVous).toContain("Duos (1)");
    expect.soft(rendezVous).toContain(`${awa.identifiant}</span> · ${awa.prenom} ${awa.nom}`);
    expect.soft(rendezVous).toContain(`${emmanuel.identifiant}</span> · ${emmanuel.prenom} ${emmanuel.nom}`);
    expect.soft(rendezVous).toContain("Participants confirmés (5)");
    expect.soft(rendezVous).not.toContain(gerard.nom);
    expect(clvsDe(rendezVous)).toHaveLength(5);
    expect(identitesDans(rendezVous)).toContain(clarisse.telephone);

    // Archivage impossible tant que l'aventure n'est pas terminée.
    enAdmin();
    expect(await actionArchiverEditionCloves(null, formulaire({ id: String(edition.id) }))).toMatchObject({ ok: false });

    allerA("2027-02-06T21:05:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual(["resultats_choix_final"]);
    const envoyes = attendreEmails({ "cloves-resultat": confirmesFinaux() });
    const duos = Object.fromEntries(
      envoyes.flatMap((t) => (t.modele === "cloves-resultat" ? [[parEmail(t.email)!.cle, t.duo]] : [])),
    );
    expect.soft(duos).toEqual({ awa: true, emmanuel: true, bintou: false, clarisse: false, franck: false });
    expect(await db.select({ femmeId: clovesDuos.femmeId, hommeId: clovesDuos.hommeId }).from(clovesDuos)).toEqual([
      { femmeId: awa.id, hommeId: emmanuel.id },
    ]);
    // Côté participant, l'identité de l'autre membre du duo n'apparaît jamais (vue() le vérifie).
    expect.soft(await vueFinal(emmanuel)).toContain(awa.identifiant!);
    verifierTableau((await pagesAdmin(edition.id)).tableau, {
      payees: "5 / 6", femmes: "3 / 3", hommes: "2 / 3", valides: 5, enAttente: 0, matchs: 4, aRembourser: 0, signalements: 0,
    });
  }, LONG);

  it("12 bis. Exclusion après la fermeture : duos figés inchangés, paiement à rembourser, plus de rappel", async () => {
    allerA("2027-02-08T10:00:00Z");
    enAdmin();
    expect(
      await actionExclureParticipantCloves(
        null,
        formulaire({ editionId: String(edition.id), identifiant: franck.identifiant!, motif: "Comportement déplacé signalé à l’équipe" }),
      ),
    ).toMatchObject({ ok: true });
    expect((await lire(franck)).statut).toBe("exclu");
    expect(await db.select().from(clovesExclusions)).toHaveLength(2);

    // Duo figé et résultat inchangés (spec 5.11).
    expect.soft(await vueFinal(awa)).toContain("Vous vous êtes choisis mutuellement");
    expect(await db.select().from(clovesDuos)).toHaveLength(1);
    // Admin : après la fermeture, la correspondance est permise ; Franck passe « à rembourser ».
    const pages = await verifierCloisonnement(edition.id, true, [franck.identifiant!]);
    expect.soft(pages.rendezVous).toContain("Duos (1)");
    expect.soft(pages.rendezVous).toContain("Participants confirmés (4)");
    expect.soft(pages.rendezVous).not.toContain(franck.email);
    verifierTableau(pages.tableau, {
      payees: "4 / 6", femmes: "3 / 3", hommes: "1 / 3", valides: 4, enAttente: 0, matchs: 2, aRembourser: 1, signalements: 0,
    });
    expect(await compteursMatching(edition.id)).toEqual({ participants: 4, selections: 4, matchs: 2, sansMatch: 1 });
    attendreEmails({});
  }, LONG);

  it("13. Rappel la veille du rendez-vous, avec le lieu", async () => {
    allerA("2027-02-12T10:00:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
    allerA("2027-02-12T18:05:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual(["rappel_veille"]);
    const envoyes = attendreEmails({ "cloves-rappel": [awa, bintou, clarisse, emmanuel] });
    for (const t of envoyes) if (t.modele === "cloves-rappel") expect.soft(t.lieu).toBe(EDITION_A.lieu);
    for (const { tache, rendu } of base.envois.filter((e) => e.tache.modele === "cloves-rappel")) {
      expect.soft(rendu.texte, `rappel à ${tache.email}`).toContain(EDITION_A.lieu);
      expect.soft(rendu.texte, `rappel à ${tache.email}`).toContain("18:00");
    }
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
  }, LONG);

  it("14. Après le rendez-vous : espace en lecture seule", async () => {
    allerA("2027-02-14T01:00:00Z");
    const enTete = await vueEnTete(awa);
    expect.soft(enTete).toContain("en lecture seule");
    expect.soft(await vueAccueil(awa)).toContain("Aventure terminée");
    const conversation = await vueConversation(awa, emmanuel);
    expect.soft(conversation).toContain("Les échanges sont terminés.");
    expect.soft(conversation).toContain("Ravie de ce match");
    await en(awa);
    expect(await envoyerMessageAction(emmanuel.identifiant!, null, formulaire({ texte: "Merci pour hier soir !" }))).toEqual({
      ok: false,
      message: "Les échanges sont terminés.",
    });
    expect(await choisirFinalCloves(emmanuel.identifiant!)).toMatchObject({ ok: false });
    expect(await basculerSelectionCloves(franck.identifiant!)).toMatchObject({ ok: false });
    expect.soft(await vueFinal(emmanuel)).toContain("Vous vous êtes choisis mutuellement");
    // Bintou (session CLOVES expirée entre-temps) se reconnecte par code : lecture seule aussi.
    expect.soft(await vueMatchs(bintou)).toContain(emmanuel.identifiant!);
    expect(await avancerEditionsCloves(new Date())).toEqual([]);

    // Le lendemain, l'équipe archive l'édition (elle quitte /cloves) : les participants gardent leur espace en
    // lecture seule, matchs, conversations et duo compris, jusqu'à J+30.
    allerA("2027-02-15T09:00:00Z");
    enAdmin();
    expect(await actionArchiverEditionCloves(null, formulaire({ id: String(edition.id) }))).toMatchObject({ ok: true });
    expect((await relireEdition(edition.id)).statut).toBe("archivee");
    expect(await pagePublique()).toContain("La prochaine édition de CLOVES se prépare");
    const enTeteArchivee = await vueEnTete(awa);
    expect.soft(enTeteArchivee).toContain("en lecture seule");
    expect.soft(enTeteArchivee).toContain(awa.identifiant!);
    expect.soft(await vueAccueil(awa)).toContain("Aventure terminée");
    expect.soft(await vueFinal(awa)).toContain("Vous vous êtes choisis mutuellement");
    // Emmanuel, et Franck (exclu après la fermeture) en conversation fermée.
    expect.soft(clvsDe(await vueMatchs(awa)).filter((c) => c !== awa.identifiant)).toEqual(
      [emmanuel.identifiant!, franck.identifiant!].sort(),
    );
    const conversationArchivee = await vueConversation(emmanuel, awa);
    expect.soft(conversationArchivee).toContain("Ravie de ce match");
    expect.soft(conversationArchivee).toContain("Les échanges sont terminés.");
    expect.soft(await vueConversation(bintou, gerard)).toContain("Ce participant a quitté l’expérience.");
    await verifierCloisonnement(edition.id, true, [franck.identifiant!]);
    attendreEmails({});
  }, LONG);

  it("14 bis. L'édition suivante est publiée pendant la lecture seule ; une participante s'y inscrit", async () => {
    allerA("2027-02-16T09:00:00Z");
    enAdmin();
    const creation = await actionCreerEditionCloves(null, formulaire(EDITION_B)).then(
      () => null,
      (e: unknown) => e as { digest?: string },
    );
    [editionB] = await db.select().from(clovesEditions).where(eq(clovesEditions.titre, EDITION_B.titre));
    expect(creation?.digest).toContain(`;/admin/cloves/editions/${editionB.id};`);
    enAdmin();
    expect(await actionPublierEditionCloves(null, formulaire({ id: String(editionB.id) }))).toMatchObject({ ok: true });
    expect((await relireEdition(edition.id)).statut).toBe("archivee");
    const publique = await pagePublique();
    expect.soft(publique).toContain("Tenter l’expérience");
    expect.soft(publique).toMatch(/Femmes : <strong>20 places<\/strong> · Hommes : <strong>20 places<\/strong>/);

    // Bintou s'inscrit à la nouvelle édition (même email) : acceptée, en attente de validation.
    allerA("2027-02-16T10:00:00Z");
    anonyme();
    expect(await inscrireCloves(null, formulaireInscription(bintou, false))).toEqual({ ok: true });
    attendreEmails({ "cloves-inscription": [bintou] });
    const accueilB = await vueAccueil(bintou);
    expect.soft(accueilB).toContain("Ton profil est en cours de validation");
    expect.soft(clvsDe(accueilB)).toEqual([]);

    // Spec 5.11 : l'espace de l'édition précédente reste consultable en lecture seule 30 jours après son
    // rendez-vous (ici jusqu'au 15 mars) : tant que la sélection de la nouvelle édition n'est pas ouverte, les
    // onglets montrent ses matchs et la conversation signalée de l'édition précédente.
    const matchsA = await vueMatchs(bintou);
    expect.soft(matchsA, "matchs de l'édition précédente, en lecture seule").toContain(emmanuel.identifiant!);
    const conversationA = await vueConversation(bintou, gerard).catch((e: { digest?: string }) => `erreur ${e.digest}`);
    expect.soft(conversationA, "conversation de l'édition précédente, en lecture seule").toContain("sinon tu vas le regretter");
    // Awa, qui ne s'est pas réinscrite, garde le sien.
    expect.soft(await vueConversation(awa, emmanuel)).toContain("super attiéké");
    attendreEmails({});
  }, LONG);

  it("15. Trente jours après le rendez-vous : « Cette édition est terminée »", async () => {
    allerA("2027-03-15T17:59:00Z");
    expect.soft(await vueAccueil(awa)).toContain("Aventure terminée");
    allerA("2027-03-15T18:01:00Z");
    // Bintou, inscrite à l'édition suivante, garde son espace (celui de la nouvelle édition).
    await en(bintou);
    expect(
      await redirectionDe(() => executer(PageAccueil({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as never))),
    ).toBeNull();
    for (const p of [awa, franck]) {
      await en(p);
      expect(
        await redirectionDe(() => executer(PageAccueil({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as never))),
        p.cle,
      ).toBe("/cloves/terminee");
      expect(await redirectionDe(() => executer(PageMatchs()))).toBe("/cloves/terminee");
    }
    await en(awa);
    expect(await envoyerMessageAction(emmanuel.identifiant!, null, formulaire({ texte: "Coucou" }))).toEqual({
      ok: false,
      message: "Cette édition est terminée : ton espace est fermé.",
    });
    expect(await basculerSelectionCloves(franck.identifiant!).then(() => null, (e: { digest?: string }) => e.digest))
      .toContain(";/cloves/terminee;");
    expect(html(PageTerminee())).toContain("Cette édition est terminée");
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
    attendreEmails({});
  }, LONG);

  let releveAvant: { tableau: Record<string, string>; matching: Record<string, string>; profils: string };

  it("16. Purge à J+90 : relevé figé, données d'affinité effacées, paiements et exclusions gardés", async () => {
    allerA("2027-05-14T17:00:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
    const avant = await pagesAdmin(edition.id);
    releveAvant = {
      tableau: tuiles(avant.tableau),
      matching: tuiles(avant.matching),
      profils: avant.profils.slice(avant.profils.indexOf("Genres")).split("\n")[0],
    };
    const profilsAvant = await statistiquesProfils(edition.id);
    const statsAvant = await statistiquesEdition(edition.id);
    const paiementsAvant = await db.select().from(clovesPaiements).where(eq(clovesPaiements.editionId, edition.id));

    allerA("2027-05-14T18:05:00Z");
    expect(await avancerEditionsCloves(new Date())).toEqual(["purge"]);
    edition = await relireEdition(edition.id);
    expect(edition.statistiquesFigees).toMatchObject({
      edition: { ...statsAvant, aRembourser: 1, signalementsEnAttente: 0 },
      matching: { participants: 4, selections: 4, matchs: 2, sansMatch: 1 },
      profils: profilsAvant,
      duos: 1,
    });
    for (const table of [clovesMessages, clovesSelections, clovesBlocages, clovesChoixFinaux, clovesDuos, clovesSignalements]) {
      expect(await db.select().from(table)).toEqual([]);
    }
    const participants = await db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, edition.id));
    expect(participants).toHaveLength(9);
    for (const ligne of participants) {
      const p = parEmail(ligne.email)!;
      expect.soft(ligne, p.cle).toMatchObject({
        presentation: null,
        dateNaissance: null,
        interets: [],
        purgeLe: expect.any(Date),
        prenom: p.prenom,
        nom: p.nom,
        email: p.email,
      });
    }
    expect(await statuts(edition.id)).toEqual({
      awa: "confirme", bintou: "confirme", clarisse: "confirme", delphine: "refuse", emmanuel: "confirme",
      franck: "exclu", gerard: "exclu", herve: "annule", ibrahim: "annule",
    });
    expect(await db.select().from(clovesPaiements).where(eq(clovesPaiements.editionId, edition.id))).toEqual(paiementsAvant);
    expect(await db.select().from(clovesExclusions)).toHaveLength(2);
    // L'inscription de Bintou à l'édition suivante n'est pas touchée.
    expect(await db.select().from(clovesParticipants).where(isNull(clovesParticipants.purgeLe))).toEqual([
      expect.objectContaining({
        editionId: editionB.id,
        email: bintou.email,
        presentation: bintou.presentation,
        dateNaissance: bintou.dateNaissance,
        statut: "en_attente",
      }),
    ]);

    // Une seule fois.
    expect(await avancerEditionsCloves(new Date())).toEqual([]);
    attendreEmails({});
  }, LONG);

  it("17. Pages admin de l'édition purgée : les chiffres d'avant la purge", async () => {
    allerA("2027-05-15T09:00:00Z");
    // Le paiement de Franck, toujours à rembourser, garde sa correspondance (et son compteur, lu en direct).
    const pages = await verifierCloisonnement(edition.id, true, [franck.identifiant!]);
    expect.soft(pages.tableau).toContain("Données d’affinité purgées");
    expect.soft(tuiles(pages.tableau)).toEqual(releveAvant.tableau);
    verifierTableau(pages.tableau, {
      payees: "4 / 6", femmes: "3 / 3", hommes: "1 / 3", valides: 4, enAttente: 0, matchs: 2, aRembourser: 1, signalements: 0,
    });
    expect.soft(tuiles(pages.matching)).toEqual(releveAvant.matching);
    expect.soft(pages.profils).toMatch(/3 femmes · 1 hommes? · 4 au total/);
    expect.soft(pages.rendezVous).toContain("Duos (1)");
    expect.soft(pages.rendezVous).toContain("Données d’affinité purgées");
    expect.soft(pages.rendezVous).toContain("Participants confirmés (4)");
    expect.soft(pages.inscriptions).toContain("Inconnu");
  }, LONG);

  it("18. Édition suivante : l'exclu qui se réinscrit est signalé et refusé ; un ancien participant revient", async () => {
    // Édition archivée (étape 14) puis purgée ; l'édition suivante, publiée, est seule sur /cloves.
    expect((await relireEdition(edition.id)).statut).toBe("archivee");
    expect((await editionPubliee())?.id).toBe(editionB.id);
    // (La page publique ne montre pas le titre : la date du rendez-vous de l'édition suivante.)
    expect(await pagePublique()).toContain("10 juillet 2027 — 18:00");
    enAdmin();
    expect(await actionArchiverEditionCloves(null, formulaire({ id: String(edition.id) }))).toEqual({
      ok: false,
      message: "Cette édition est déjà archivée.",
    });

    // L'exclu revient sous une autre adresse, avec le même numéro écrit autrement.
    allerA("2027-05-21T09:00:00Z");
    const nouvelEmail = "g.bambo@autre-exemple.ci";
    gerard.autresEmails.push(nouvelEmail);
    anonyme();
    expect(await inscrireCloves(null, formulaireInscription(gerard, false, nouvelEmail, "+225 07 11 00 00 07"))).toEqual({ ok: true });
    attendreEmails({ "cloves-inscription": [nouvelEmail] });

    const inscriptionsB = await pageAdmin(AdminInscriptions, editionB.id);
    expect.soft(inscriptionsB).toContain("Attention : personne exclue d’une édition précédente");
    expect.soft(inscriptionsB).toContain("Menaces envers une participante");
    expect.soft(clvsDe(inscriptionsB)).toEqual([]);
    const ligne = (await listeInscriptions(editionB.id, {})).find((l) => l.email === nouvelEmail)!;
    expect(ligne).toMatchObject({ email: nouvelEmail, telephone: gerard.telephone, statut: "en_attente" });
    // Bintou, jamais exclue, n'est pas signalée.
    expect((await listeInscriptions(editionB.id, {})).find((l) => l.email === bintou.email)?.exclusion).toBeFalsy();
    expect(ligne.exclusion).toMatchObject({ motif: "Menaces envers une participante" });

    enAdmin();
    expect(
      await actionRefuserParticipantCloves(null, formulaire({ participantId: ligne.id, motif: "Exclu d’une édition précédente." })),
    ).toEqual({ ok: true, message: "Inscription refusée." });
    attendreEmails({ "cloves-refuse": [nouvelEmail] });
    expect((await listeInscriptions(editionB.id, {})).find((l) => l.email === nouvelEmail)?.statut).toBe("refuse");

    // Awa, membre et participante de l'édition précédente, s'inscrit de nouveau par sa session membre : son espace
    // montre la nouvelle inscription, sans son ancien identifiant.
    allerA("2027-05-22T09:00:00Z");
    await en(awa);
    expect(
      await redirectionDe(() => executer(PageAccueil({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as never))),
    ).toBe("/cloves/terminee");
    anonyme();
    base.membre = awa.membre;
    expect(await inscrireCloves(null, formulaireInscription(awa, true))).toEqual({ ok: true });
    attendreEmails({ "cloves-inscription": [awa] });
    const ancienIdentifiant = awa.identifiant!;
    const enTeteB = await vueEnTete(awa);
    expect.soft(enTeteB).not.toContain(ancienIdentifiant);
    expect.soft(clvsDe(enTeteB)).toEqual([]);
    const accueilB = await vueAccueil(awa);
    expect.soft(`${enTeteB}${accueilB}`).toContain(EDITION_B.titre);
    expect.soft(accueilB).toContain("Ton profil est en cours de validation");
    expect.soft(clvsDe(accueilB)).toEqual([]);

    // Tableau de bord de la nouvelle édition : seulement ses inscriptions.
    const pagesB = await verifierCloisonnement(editionB.id, false, []);
    verifierTableau(pagesB.tableau, {
      payees: "0 / 40", femmes: "0 / 20", hommes: "0 / 20", valides: 0, enAttente: 2, matchs: 0, aRembourser: 0, signalements: 0,
    });
    // Bilan : chaque email rendu reste sans identité d'un autre.
    verifierEmails();
    verifierCodes();
  }, LONG);
});

let gerardReference = "";
