// Tests adverses de la phase 5 de CLOVES, angle 3 : l'administration. Rubrique « Choix finaux et rendez-vous »
// et Server Functions de l'admin appelées directement (sans cookie, session expirée, compte désactivé, jeton
// forgé ou venu d'une session membre ou CLOVES) ; avant la fermeture du choix final, message d'attente et aucune
// correspondance CLV ↔ identité sur aucune page de l'admin, à la milliseconde près ; après, duos et liste
// d'accueil, édition par édition ; aucune action admin ne crée, ne modifie ni ne supprime une sélection, un match
// ou un choix final ; édition purgée : tableau de bord, Profils, Matching et Rendez-vous identiques à ceux d'avant
// la purge, Inscriptions sans erreur sur les dates de naissance effacées ; archivage et publication (une seule
// édition publiée, bornes exactes de la fin du rendez-vous, appels simultanés, transaction annulée, champs
// ajoutés au formulaire) ; Paramètres CLOVES ; échappement HTML ; page publique sans donnée privée.
// Les tests marqués « BUG » échouent tant que le défaut décrit n'est pas corrigé.
import { asc, eq } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EtatAction } from "@/app/admin/(gestion)/actions";
import { empreinteJeton } from "@/lib/auth";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { etatEspace, INTERETS_CLOVES, phaseEdition } from "@/lib/cloves/regles";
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
  clovesTachesFaites,
  sessions,
  sessionsAdmin,
} from "@/lib/db/schema";
import { horaireAffiche } from "@/components/cloves/affiche-cloves";
import { formaterDateHeure } from "@/lib/membres";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire ; `cookies` : cookies envoyés avec la requête simulée (la vraie
// vérification de lib/admin cherche ensuite la session en base).
const base = vi.hoisted(() => ({ db: undefined as unknown, cookies: {} as Record<string, string> }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (nom in base.cookies ? { name: nom, value: base.cookies[nom] } : undefined),
    set: vi.fn(),
    delete: vi.fn(),
  }),
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Le sélecteur d'édition (composant client) lit le routeur de Next.js, absent hors de l'application.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
// refresh() exige une Server Action en cours : sans effet ici.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi des e-mails simulée (validation, refus).
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
// Première lecture de la base des pages : espionnée pour prouver qu'elle n'a pas lieu sans session.
vi.mock("@/lib/cloves/editions", async (original) => {
  const reel = await original<typeof import("@/lib/cloves/editions")>();
  return { ...reel, listeEditions: vi.fn(reel.listeEditions), editionParId: vi.fn(reel.editionParId) };
});

const {
  actionAnnulerParticipantCloves,
  actionArchiverEditionCloves,
  actionClasserSignalementCloves,
  actionCreerEditionCloves,
  actionExclureParticipantCloves,
  actionMarquerRembourseCloves,
  actionModifierEditionCloves,
  actionPublierEditionCloves,
  actionRefuserParticipantCloves,
  actionValiderParticipantCloves,
} = await import("@/app/admin/(gestion)/cloves/actions");
const { default: TableauDeBordCloves } = await import("@/app/admin/(gestion)/cloves/page");
const { default: EditionClovesAdmin } = await import("@/app/admin/(gestion)/cloves/editions/[id]/page");
const { default: InscriptionsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/inscriptions/page");
const { default: PaiementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/paiements/page");
const { default: ProfilsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/profils/page");
const { default: MatchingClovesAdmin } = await import("@/app/admin/(gestion)/cloves/matching/page");
const { default: SignalementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/signalements/page");
const { default: RendezVousClovesAdmin } = await import("@/app/admin/(gestion)/cloves/rendez-vous/page");
const { default: ParametresClovesAdmin } = await import("@/app/admin/(gestion)/cloves/parametres/page");
const { default: ClovesPage } = await import("@/app/cloves/page");
const { archiverEdition, editionParId, editionPubliee, listeEditions, publierEdition } = await import(
  "@/lib/cloves/editions"
);
const { rendezVousAdmin } = await import("@/lib/cloves/final");
const { purgerEdition } = await import("@/lib/cloves/purge");
const { inscrireParticipant } = await import("@/lib/cloves/participants");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  base.cookies = {};
  vi.clearAllMocks();
});

// ---------- Calendriers ----------

const JOUR = 86_400_000;
const HEURE = 3_600_000;
const MINUTE = 60_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const ilYa = (jours: number) => dans(-jours);

/** Choix final ouvert depuis un jour, fermé dans deux, rendez-vous dans neuf. */
const enChoixFinal = () => ({ inscriptionsFermeesLe: dans(-25), selectionOuverteLe: dans(-20), matchsRevelesLe: dans(-10),
  choixFinalOuvertLe: dans(-1), choixFinalFermeLe: dans(2), rendezVousLe: dans(9) });
/** Choix final fermé il y a une minute, rendez-vous dans six jours : ni la tâche ni aucune lecture n'a figé. */
const justeFerme = () => ({ inscriptionsFermeesLe: dans(-30), selectionOuverteLe: dans(-25), matchsRevelesLe: dans(-15),
  choixFinalOuvertLe: dans(-5), choixFinalFermeLe: new Date(Date.now() - MINUTE), rendezVousLe: dans(6) });
/** Calendrier entièrement passé, rendez-vous il y a `jours` jours (fin non saisie : 6 h après le début). */
const passee = (jours: number) => ({ inscriptionsFermeesLe: dans(-jours - 40), selectionOuverteLe: dans(-jours - 35),
  matchsRevelesLe: dans(-jours - 25), choixFinalOuvertLe: dans(-jours - 10), choixFinalFermeLe: dans(-jours - 7),
  rendezVousLe: dans(-jours) });

/** Instant rond, dans une heure : les bornes exactes y sont posées, l'horloge y est figée. */
const T = Math.floor(Date.now() / 1000) * 1000 + HEURE;
const a = (decalage: number) => new Date(T + decalage);
/** Fermeture du choix final à T pile. */
const FERMETURE_A_T = { inscriptionsFermeesLe: a(-30 * JOUR), selectionOuverteLe: a(-25 * JOUR),
  matchsRevelesLe: a(-10 * JOUR), choixFinalOuvertLe: a(-3 * JOUR), choixFinalFermeLe: a(0), rendezVousLe: a(7 * JOUR) };
/** Rendez-vous commencé 5 h avant T, fin saisie à T pile. */
const FIN_A_T = { inscriptionsFermeesLe: a(-40 * JOUR), selectionOuverteLe: a(-35 * JOUR), matchsRevelesLe: a(-25 * JOUR),
  choixFinalOuvertLe: a(-10 * JOUR), choixFinalFermeLe: a(-7 * JOUR), rendezVousLe: a(-5 * HEURE), finLe: a(0) };
/** Rendez-vous commencé 6 h avant T, sans fin saisie : il finit à T pile (6 h après le début). */
const SANS_FIN_A_T = { ...FIN_A_T, rendezVousLe: a(-6 * HEURE), finLe: null };

/** Exécute `corps` à une heure figée (Date seulement : PGlite et les minuteries restent réels). */
async function aLHeure<R>(instant: Date, corps: () => Promise<R>): Promise<R> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
  try {
    return await corps();
  } finally {
    vi.useRealTimers();
  }
}

// ---------- Sessions ----------

let numeroAdmin = 0;
/** Compte d'administration (rôle « admin », pas super admin) avec une session en base, et son cookie envoyé. */
async function connecterAdmin(valeurs: Partial<typeof administrateurs.$inferInsert> = {}, expireLe = dans(2)) {
  numeroAdmin += 1;
  const [admin] = await db
    .insert(administrateurs)
    .values({ email: `equipe${numeroAdmin}@example.com`, prenom: "Equipe", role: "admin", ...valeurs })
    .returning();
  const jeton = `jeton-admin-${numeroAdmin}`;
  await db.insert(sessionsAdmin).values({ id: empreinteJeton(jeton), adminId: admin.id, expireLe });
  base.cookies.clans_admin = jeton;
  return admin;
}

/** redirect() lève NEXT_REDIRECT ; le digest porte la cible entre points-virgules. */
const versConnexion = { digest: expect.stringContaining(";/admin/connexion;") };
const ACCES_RESERVE = "Accès réservé à l'administration CLANS.";

// ---------- Données ----------

type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
/** Identités repérables dans un HTML (aucune n'est une valeur par défaut des fabriques). */
const AMA = { prenom: "Amandine", nom: "Yapobi", email: "amandine.yapobi@example.com", telephone: "2250711223344" };
const YAO = { prenom: "Yaoyao", nom: "Kouassidou", email: "yao.kouassidou@example.com", telephone: "2250799887766" };
const INES = { prenom: "Inessa", nom: "Bambarou", email: "inessa.bambarou@example.com", telephone: "2250755443322" };
const KOFFI = { prenom: "Koffiel", nom: "Gnamien", email: "koffiel.gnamien@example.com", telephone: "2250744556677" };

const femme = (editionId: number, identifiant: string | null, valeurs: Valeurs = {}) =>
  creerParticipantCloves(db, editionId, { identifiant, ...valeurs });
const homme = (editionId: number, identifiant: string | null, valeurs: Valeurs = {}) =>
  creerParticipantCloves(db, editionId, { genre: "homme", identifiant, ...valeurs });
const matcher = (x: ParticipantCloves, y: ParticipantCloves) =>
  db.insert(clovesSelections).values([
    { editionId: x.editionId, auteurId: x.id, cibleId: y.id },
    { editionId: x.editionId, auteurId: y.id, cibleId: x.id },
  ]);
const choisir = (x: ParticipantCloves, y: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: x.editionId, auteurId: x.id, cibleId: y.id });
const choixFinal = (x: ParticipantCloves, y: ParticipantCloves) =>
  db.insert(clovesChoixFinaux).values({ participantId: x.id, editionId: x.editionId, cibleId: y.id });
/** Match puis choix finaux réciproques : un duo à la fermeture. */
async function futurDuo(x: ParticipantCloves, y: ParticipantCloves) {
  await matcher(x, y);
  await choixFinal(x, y);
  await choixFinal(y, x);
}
let numeroPaiement = 0;
const payer = (p: ParticipantCloves, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
  db.insert(clovesPaiements).values({ reference: `CLANS-CLV-A3P${++numeroPaiement}`, participantId: p.id,
    editionId: p.editionId, montant: 25000, tarif: "non_membre", devise: "XOF", operateur: "orange", pays: "CI",
    telephoneDebite: "2250101010101", statut: "reussi", confirmeLe: new Date(), ...valeurs });
const lireEdition = async (id: number) => (await db.select().from(clovesEditions).where(eq(clovesEditions.id, id)))[0];
const statutDe = async (p: ParticipantCloves) =>
  (await db.select({ statut: clovesParticipants.statut }).from(clovesParticipants).where(eq(clovesParticipants.id, p.id)))[0]
    .statut;
const marquesDuos = () => db.select().from(clovesTachesFaites).where(eq(clovesTachesFaites.cle, "duos_figes"));

/** Sélections, blocages, choix finaux et duos, ligne à ligne. */
async function affinites() {
  return {
    selections: await db.select().from(clovesSelections).orderBy(asc(clovesSelections.id)),
    blocages: await db.select().from(clovesBlocages).orderBy(asc(clovesBlocages.id)),
    choix: await db.select().from(clovesChoixFinaux).orderBy(asc(clovesChoixFinaux.participantId)),
    duos: await db.select().from(clovesDuos).orderBy(asc(clovesDuos.id)),
  };
}

/** Tout ce qu'une action admin pourrait changer. */
async function etat() {
  return {
    editions: await db
      .select({ id: clovesEditions.id, statut: clovesEditions.statut, titre: clovesEditions.titre, finLe: clovesEditions.finLe })
      .from(clovesEditions)
      .orderBy(asc(clovesEditions.id)),
    participants: await db
      .select({ id: clovesParticipants.id, statut: clovesParticipants.statut })
      .from(clovesParticipants)
      .orderBy(asc(clovesParticipants.id)),
    signalements: await db
      .select({ id: clovesSignalements.id, traiteLe: clovesSignalements.traiteLe })
      .from(clovesSignalements)
      .orderBy(asc(clovesSignalements.id)),
    paiements: await db
      .select({ reference: clovesPaiements.reference, aRembourser: clovesPaiements.aRembourser })
      .from(clovesPaiements)
      .orderBy(asc(clovesPaiements.reference)),
    exclusions: await db.$count(clovesExclusions),
    ...(await affinites()),
  };
}

// ---------- Formulaires ----------

const formulaire = (valeurs: Record<string, string | number>) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(valeurs)) f.set(cle, String(valeur));
  return f;
};
/** Valeur d'un champ date du formulaire (heure d'Abidjan = UTC), comme ChampsEdition. */
const champ = (d: Date) => d.toISOString().slice(0, 16);
/** Formulaire de modification tel que ChampsEdition le renvoie (dates passées à la minute), sauf `valeurs`. */
function formulaireEdition(e: EditionCloves, valeurs: Record<string, string> = {}) {
  return formulaire({
    id: e.id,
    titre: e.titre,
    accroche: e.accroche,
    description: e.description ?? "",
    lieu: e.lieu ?? "",
    rendezVousLe: champ(e.rendezVousLe),
    finLe: champ(e.finLe ?? new Date(e.rendezVousLe.getTime() + 6 * HEURE)),
    inscriptionsFermeesLe: champ(e.inscriptionsFermeesLe),
    selectionOuverteLe: champ(e.selectionOuverteLe),
    matchsRevelesLe: champ(e.matchsRevelesLe),
    choixFinalOuvertLe: champ(e.choixFinalOuvertLe),
    choixFinalFermeLe: champ(e.choixFinalFermeLe),
    placesFemmes: e.placesFemmes,
    placesHommes: e.placesHommes,
    ageMin: e.ageMin,
    ageMax: e.ageMax,
    prixMembre: e.prixMembre,
    prixNonMembre: e.prixNonMembre,
    selectionsMax: e.selectionsMax,
    reglement: e.reglement,
    ...valeurs,
  });
}

// ---------- Pages ----------

type Parametres = Record<string, string | string[]>;
/** Exécute le composant que la page place sous <Suspense> (celui qu'une navigation exécute seul). */
async function arbreContenu(page: ReactNode) {
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Contenu = contenu.type as (props: unknown) => Promise<ReactNode>;
  return Contenu(contenu.props);
}
const rendreContenu = async (page: ReactNode) => renderToStaticMarkup(await arbreContenu(page));
const props = (parametres: Parametres = {}) => ({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) });
const tableau = (p: Parametres = {}) => rendreContenu(TableauDeBordCloves(props(p)));
const inscriptions = (p: Parametres = {}) => rendreContenu(InscriptionsClovesAdmin(props(p)));
const paiements = (p: Parametres = {}) => rendreContenu(PaiementsClovesAdmin(props(p)));
const profils = (p: Parametres = {}) => rendreContenu(ProfilsClovesAdmin(props(p)));
const matching = (p: Parametres = {}) => rendreContenu(MatchingClovesAdmin(props(p)));
const signalements = (p: Parametres = {}) => rendreContenu(SignalementsClovesAdmin(props(p)));
const rendezVous = (p: Parametres = {}) => rendreContenu(RendezVousClovesAdmin(props(p)));
const pageEdition = (id: number) =>
  rendreContenu(EditionClovesAdmin({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) }));
const pour = (e: EditionCloves) => ({ edition: String(e.id) });

/** Mention des pages d'une édition purgée, retirée pour comparer avec le rendu d'avant la purge. */
const MENTION_PURGE = /<p[^>]*>Données d’affinité purgées 90 jours après le rendez-vous : chiffres figés au moment de la purge\.<\/p>/;
const sansMention = (html: string) => html.replace(MENTION_PURGE, "");

type Proprietes = { children?: ReactNode; [nom: string]: unknown };
/** Éléments d'un arbre React dont le composant porte ce nom (sans les exécuter). */
function elementsNommes(noeud: ReactNode, nom: string): ReactElement<Proprietes>[] {
  if (Array.isArray(noeud)) return noeud.flatMap((enfant: ReactNode) => elementsNommes(enfant, nom));
  if (!isValidElement<Proprietes>(noeud)) return [];
  const type = noeud.type as unknown;
  const ici = typeof type === "function" && type.name === nom ? [noeud] : [];
  return [...ici, ...elementsNommes(noeud.props.children, nom)];
}
/** Page publique /cloves : le composant placé sous <Suspense>, qui lit la base. */
async function pagePublique() {
  const [presentation] = elementsNommes(ClovesPage(), "PresentationCloves");
  const Presentation = presentation.type as () => Promise<ReactNode>;
  return renderToStaticMarkup(await Presentation());
}

/** Libellés des liens de la navigation CLOVES, dans l'ordre. */
const rubriques = (html: string) =>
  [...(html.match(/<nav aria-label="Rubriques CLOVES"[^>]*>(.*?)<\/nav>/)?.[1] ?? "").matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map(
    (m) => m[1],
  );

// =====================================================================================================
// Droits : Server Functions appelées directement et pages
// =====================================================================================================

/** Édition en plein choix final : un duo en préparation, une inscription en attente, un signalement, un remboursement. */
async function sceneDroits() {
  const e = await creerEditionCloves(db, enChoixFinal());
  const brouillon = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition mars 2027" });
  const f = await femme(e.id, "CLV-101", AMA);
  const h = await homme(e.id, "CLV-201", YAO);
  const attente = await femme(e.id, null, { ...INES, statut: "en_attente" });
  await futurDuo(f, h);
  const [message] = await db
    .insert(clovesMessages)
    .values({ editionId: e.id, expediteurId: h.id, destinataireId: f.id, contenu: "Bonsoir" })
    .returning();
  const [signalement] = await db
    .insert(clovesSignalements)
    .values({ editionId: e.id, messageId: message.id, auteurId: f.id, cibleId: h.id, motif: "Insistant" })
    .returning();
  const reference = "CLANS-CLV-A3-REMB";
  await payer(f, { reference, aRembourser: true, motifRemboursement: "Participation déjà réglée" });
  return { e, brouillon, f, h, attente, signalement, reference };
}
type SceneDroits = Awaited<ReturnType<typeof sceneDroits>>;
type ActionAdmin = (etat: EtatAction, formulaire: FormData) => Promise<EtatAction>;

/** Chaque Server Function CLOVES de l'admin, avec un formulaire valide qui changerait la base. */
function actionsDe(s: SceneDroits): [string, ActionAdmin, FormData][] {
  const creation = formulaireEdition(s.e, { titre: "Édition pirate" });
  creation.delete("id");
  return [
    ["créer une édition", actionCreerEditionCloves, creation],
    ["modifier l'édition", actionModifierEditionCloves, formulaireEdition(s.e, { titre: "Titre piraté" })],
    ["publier le brouillon", actionPublierEditionCloves, formulaire({ id: s.brouillon.id })],
    ["archiver le brouillon", actionArchiverEditionCloves, formulaire({ id: s.brouillon.id })],
    ["valider", actionValiderParticipantCloves, formulaire({ participantId: s.attente.id })],
    ["refuser", actionRefuserParticipantCloves, formulaire({ participantId: s.attente.id, motif: "Non" })],
    ["annuler", actionAnnulerParticipantCloves, formulaire({ participantId: s.f.id })],
    ["exclure", actionExclureParticipantCloves, formulaire({ editionId: s.e.id, identifiant: "CLV-201", motif: "Insultes" })],
    ["classer un signalement", actionClasserSignalementCloves, formulaire({ signalementId: s.signalement.id })],
    ["marquer remboursé", actionMarquerRembourseCloves, formulaire({ reference: s.reference })],
  ];
}

/** Cookies d'une requête sans session d'administration valide. */
const SANS_DROITS: [string, (s: SceneDroits) => Promise<void>][] = [
  ["aucun cookie", async () => {}],
  ["session expirée", async () => void (await connecterAdmin({}, ilYa(1)))],
  ["compte désactivé", async () => void (await connecterAdmin({ actif: false }))],
  ["jeton forgé", async () => void (base.cookies.clans_admin = "jeton-invente")],
  [
    "jeton d'une session membre valide placé dans le cookie admin",
    async () => {
      const membre = await creerMembre(db);
      await db.insert(sessions).values({ id: empreinteJeton("jeton-membre"), membreId: membre.id, expireLe: dans(2) });
      base.cookies.clans_admin = "jeton-membre";
    },
  ],
  [
    "jeton d'une session CLOVES valide placé dans le cookie admin",
    async (s) => {
      await db.insert(clovesSessions).values({ id: empreinteJeton("jeton-cloves"), email: s.f.email, expireLe: dans(2) });
      base.cookies.clans_admin = "jeton-cloves";
    },
  ],
  [
    "sessions membre et CLOVES valides, sans cookie admin",
    async (s) => {
      const membre = await creerMembre(db);
      await db.insert(sessions).values({ id: empreinteJeton("jeton-membre"), membreId: membre.id, expireLe: dans(2) });
      await db.insert(clovesSessions).values({ id: empreinteJeton("jeton-cloves"), email: s.f.email, expireLe: dans(2) });
      base.cookies = { clans_session: "jeton-membre", clans_cloves: "jeton-cloves" };
    },
  ],
];

describe("droits : Server Functions CLOVES de l'admin appelées directement", () => {
  it("témoin : avec une session d'admin (rôle admin, pas super admin), chacune passe le contrôle des droits", async () => {
    const s = await sceneDroits();
    await connecterAdmin();
    for (const [nom, action, f] of actionsDe(s)) {
      const resultat = await action(null, f).catch((erreur: unknown) => erreur);
      expect(String((resultat as { message?: string })?.message ?? ""), nom).not.toContain("Accès réservé");
    }
    // Au moins ces décisions ont été prises (spec 5.8 : admin et super admin).
    expect((await lireEdition(s.brouillon.id)).statut).toBe("archivee");
    expect(await statutDe(s.attente)).toBe("refuse");
    expect(await statutDe(s.f)).toBe("annule");
  });

  it.each(SANS_DROITS)("%s : toutes refusées avant tout effet (aucune écriture)", async (_, preparer) => {
    const s = await sceneDroits();
    await preparer(s);
    const avant = await etat();
    for (const [nom, action, f] of actionsDe(s)) {
      await expect(action(null, f), nom).rejects.toThrow(ACCES_RESERVE);
    }
    expect(await etat()).toEqual(avant);
    expect(await db.$count(clovesEditions)).toBe(2);
  });
});

describe("droits : rubrique « Choix finaux et rendez-vous »", () => {
  it.each(SANS_DROITS)(
    "%s : renvoyé vers la connexion avant toute lecture, et la lecture refusée ne fige aucun duo",
    async (_, preparer) => {
      const e = await creerEditionCloves(db, justeFerme());
      const f = await femme(e.id, "CLV-101", AMA);
      const h = await homme(e.id, "CLV-201", YAO);
      await futurDuo(f, h);
      await preparer({ e, f } as SceneDroits);
      await expect(rendezVous()).rejects.toMatchObject(versConnexion);
      await expect(rendezVous(pour(e))).rejects.toMatchObject(versConnexion);
      expect(listeEditions).not.toHaveBeenCalled();
      expect(await marquesDuos()).toEqual([]);
      expect(await db.$count(clovesDuos)).toBe(0);
    },
  );

  it("compte désactivé après l'ouverture de sa session : la page suivante est refusée", async () => {
    const e = await creerEditionCloves(db, justeFerme());
    await futurDuo(await femme(e.id, "CLV-101", AMA), await homme(e.id, "CLV-201", YAO));
    const admin = await connecterAdmin();
    expect(await rendezVous()).toContain("Yapobi");
    await db.update(administrateurs).set({ actif: false }).where(eq(administrateurs.id, admin.id));
    await expect(rendezVous()).rejects.toMatchObject(versConnexion);
  });
});

// =====================================================================================================
// Cloisonnement : aucune correspondance CLV ↔ identité avant la fermeture du choix final
// =====================================================================================================

describe("cloisonnement avant la fermeture du choix final", () => {
  it("rubrique Rendez-vous : 1 ms avant la fermeture, message d'attente sans identité ni CLV, rien de figé ; à la fermeture pile, duos et accueil", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, FERMETURE_A_T);
    const f = await femme(e.id, "CLV-417", AMA);
    const h = await homme(e.id, "CLV-528", YAO);
    const seule = await femme(e.id, "CLV-639", INES);
    await futurDuo(f, h);
    await choisir(seule, h);

    const avant = await aLHeure(a(-1), () => rendezVous());
    expect(avant).toContain(`Disponible après la fermeture du choix final, le ${formaterDateHeure(a(0))}.`);
    for (const valeur of ["CLV-417", "CLV-528", "CLV-639", ...Object.values(AMA), ...Object.values(YAO), ...Object.values(INES)]) {
      expect(avant).not.toContain(valeur);
    }
    expect(avant).not.toContain("Duos (");
    expect(avant).not.toContain("Participants confirmés (");
    expect(await marquesDuos()).toEqual([]);
    expect(await db.$count(clovesDuos)).toBe(0);

    const apres = await aLHeure(a(0), () => rendezVous());
    expect(apres).toContain("Duos (1)");
    expect(apres).toContain(`CLV-417</span> · ${AMA.prenom} ${AMA.nom} · +${AMA.telephone} · ${AMA.email}`);
    expect(apres).toContain(`CLV-528</span> · ${YAO.prenom} ${YAO.nom} · +${YAO.telephone} · ${YAO.email}`);
    expect(apres).toContain("Participants confirmés (3) — accueil du jour J");
    expect(await db.$count(clovesDuos)).toBe(1);
  });

  it("toutes les pages de l'admin pendant le choix final : jamais un CLV et une identité sur la même page", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, enChoixFinal());
    const ama = await femme(e.id, "CLV-417", AMA);
    const yao = await homme(e.id, "CLV-528", YAO);
    const ines = await femme(e.id, "CLV-639", INES);
    const koffi = await homme(e.id, "CLV-741", KOFFI);
    const attente = await femme(e.id, null, { prenom: "Mariam", nom: "Touréya", statut: "en_attente" });
    await futurDuo(ama, yao);
    await matcher(ines, koffi);
    await choixFinal(ines, koffi);
    await choisir(ines, yao);
    await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: koffi.id, cibleId: ama.id });
    const [m] = await db
      .insert(clovesMessages)
      .values({ editionId: e.id, expediteurId: koffi.id, destinataireId: ines.id, contenu: "On se voit samedi ?" })
      .returning();
    await db.insert(clovesSignalements).values({ editionId: e.id, messageId: m.id, auteurId: ines.id, cibleId: koffi.id, motif: "Insistant" });
    for (const p of [ama, yao, ines, koffi]) await payer(p);

    const participants = [ama, yao, ines, koffi];
    const pages: [string, string][] = [
      ["tableau de bord", await tableau()],
      ["inscriptions", await inscriptions()],
      ["inscriptions confirmées", await inscriptions({ edition: String(e.id), statut: "confirme" })],
      ["paiements", await paiements()],
      ["profils", await profils()],
      ["matching", await matching()],
      ["signalements", await signalements()],
      ["rendez-vous", await rendezVous(pour(e))],
      ["page de l'édition", await pageEdition(e.id)],
    ];
    for (const [nom, html] of pages) {
      const clvs = participants.filter((p) => html.includes(p.identifiant!)).map((p) => p.identifiant);
      const identites = participants
        .flatMap((p) => [p.nom, p.email, p.telephone])
        .concat(attente.nom, attente.email)
        .filter((valeur) => html.includes(valeur));
      expect({ page: nom, clvs: clvs.length > 0 && identites.length > 0 ? clvs : [] }).toEqual({ page: nom, clvs: [] });
    }
    // Les rubriques qui montrent un CLV (signalements) n'ont aucune identité, et inversement.
    expect(pages.find(([nom]) => nom === "signalements")![1]).toContain("CLV-639 a signalé CLV-741");
    expect(pages.find(([nom]) => nom === "inscriptions")![1]).toContain(AMA.email);
    expect(await db.$count(clovesDuos)).toBe(0);
  });

  it("édition archivée fermée choisie dans l'adresse : ses duos et son accueil seulement ; l'édition en cours reste cloisonnée", async () => {
    await connecterAdmin();
    const enCours = await creerEditionCloves(db, enChoixFinal());
    const ancienne = await creerEditionCloves(db, { statut: "archivee", titre: "Édition novembre 2026", ...passee(10) });
    const ama = await femme(enCours.id, "CLV-417", AMA);
    const yao = await homme(enCours.id, "CLV-528", YAO);
    const ines = await femme(ancienne.id, "CLV-639", INES);
    const koffi = await homme(ancienne.id, "CLV-741", KOFFI);
    await futurDuo(ama, yao);
    await futurDuo(ines, koffi);

    const html = await rendezVous(pour(ancienne));
    expect(html).toContain("Duos (1)");
    expect(html).toContain(`CLV-639</span> · ${INES.prenom} ${INES.nom}`);
    expect(html).toContain("Participants confirmés (2) — accueil du jour J");
    for (const valeur of ["CLV-417", "CLV-528", AMA.nom, YAO.nom, AMA.email, YAO.email]) expect(html).not.toContain(valeur);

    // Par défaut (l'édition publiée), puis avec deux valeurs dans l'adresse (la première compte) : en attente.
    for (const page of [await rendezVous(), await rendezVous({ edition: [String(enCours.id), String(ancienne.id)] })]) {
      expect(page).toContain(`Disponible après la fermeture du choix final, le ${formaterDateHeure(enCours.choixFinalFermeLe)}.`);
      for (const valeur of ["CLV-", AMA.nom, YAO.nom, INES.nom, KOFFI.nom]) expect(page).not.toContain(valeur);
    }
    expect((await marquesDuos()).map((m) => m.editionId)).toEqual([ancienne.id]);
  });

  it("deux admins ouvrent la rubrique en même temps, juste après la fermeture : un seul figement, le même duo pour les deux", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, justeFerme());
    await futurDuo(await femme(e.id, "CLV-417", AMA), await homme(e.id, "CLV-528", YAO));
    const [premiere, seconde] = await Promise.all([rendezVous(), rendezVous(pour(e))]);
    expect(premiere).toBe(seconde);
    expect(premiere).toContain("Duos (1)");
    expect(await marquesDuos()).toHaveLength(1);
    expect(await db.$count(clovesDuos)).toBe(1);
  });

  it("vue du jour J : ni date de naissance, ni présentation, ni intérêts, ni id interne", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, justeFerme());
    const f = await femme(e.id, "CLV-417", { ...AMA, presentation: "Passionnée de randonnée au lever du jour.", interets: ["Spiritualité", "Mode", "Lecture"] });
    const h = await homme(e.id, "CLV-528", YAO);
    await futurDuo(f, h);
    const vue = await rendezVousAdmin(e.id);
    const json = JSON.stringify(vue);
    for (const valeur of [f.id, h.id, f.dateNaissance!, h.dateNaissance!, "randonnée", "Spiritualité", "Nature"]) {
      expect(json).not.toContain(valeur);
    }
    const html = await rendezVous();
    for (const valeur of [f.dateNaissance!, "randonnée", "Spiritualité", "J’aime la nature"]) expect(html).not.toContain(valeur);
  });
});

// =====================================================================================================
// Aucune action admin ne crée, ne modifie ni ne supprime une sélection, un match ou un choix final
// =====================================================================================================

describe("aucune action admin sur les affinités (spec 5.6)", () => {
  it("toutes les décisions de l'admin pendant le choix final, puis la lecture de toutes ses pages : sélections, blocages et choix finaux intacts, aucun duo", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, enChoixFinal());
    const brouillon = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition mars 2027" });
    const f1 = await femme(e.id, "CLV-101", AMA);
    const h1 = await homme(e.id, "CLV-201", YAO);
    const f2 = await femme(e.id, "CLV-102", INES);
    const h2 = await homme(e.id, "CLV-202", KOFFI);
    const f3 = await femme(e.id, "CLV-103");
    const attente = await femme(e.id, null, { statut: "en_attente" });
    await futurDuo(f1, h1);
    await matcher(f2, h2);
    await choixFinal(f2, h2);
    await choisir(f3, h1);
    await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: h2.id, cibleId: f3.id });
    const [signalement] = await db
      .insert(clovesSignalements)
      .values({ editionId: e.id, auteurId: f2.id, cibleId: h2.id, motif: "Insistant" })
      .returning();
    await payer(f3, { reference: "CLANS-CLV-A3-F3", aRembourser: true, motifRemboursement: "Participation déjà réglée" });
    const initial = await affinites();
    expect(initial.selections).toHaveLength(5);
    expect(initial.choix).toHaveLength(3);

    const decider = async (nom: string, appel: () => Promise<EtatAction>, ok: boolean) => {
      const resultat = await appel();
      expect({ nom, ok: resultat?.ok }).toEqual({ nom, ok });
      expect(await affinites(), nom).toEqual(initial);
    };
    await decider("valider (sélection commencée)", () => actionValiderParticipantCloves(null, formulaire({ participantId: attente.id })), false);
    await decider("refuser", () => actionRefuserParticipantCloves(null, formulaire({ participantId: attente.id, motif: "" })), true);
    await decider("annuler un participant matché qui est le choix final d'une autre", () => actionAnnulerParticipantCloves(null, formulaire({ participantId: h2.id })), true);
    await decider(
      "exclure un membre d'un futur duo",
      () => actionExclureParticipantCloves(null, formulaire({ editionId: e.id, identifiant: "CLV-201", motif: "Propos déplacés" })),
      true,
    );
    await decider("classer un signalement", () => actionClasserSignalementCloves(null, formulaire({ signalementId: signalement.id })), true);
    await decider("marquer remboursé", () => actionMarquerRembourseCloves(null, formulaire({ reference: "CLANS-CLV-A3-F3" })), true);
    await decider("modifier l'édition", () => actionModifierEditionCloves(null, formulaireEdition(e, { titre: "Édition février 2027 bis" })), true);
    await decider("publier une autre édition (refusé)", () => actionPublierEditionCloves(null, formulaire({ id: brouillon.id })), false);
    await decider("archiver l'édition en cours (refusé)", () => actionArchiverEditionCloves(null, formulaire({ id: e.id })), false);
    expect([await statutDe(h1), await statutDe(h2)]).toEqual(["exclu", "annule"]);

    for (const lire of [tableau, inscriptions, paiements, profils, matching, signalements, rendezVous]) await lire();
    await pageEdition(e.id);
    expect(await affinites()).toEqual(initial);
    expect(await marquesDuos()).toEqual([]);
  });

  // Témoin du test suivant : la même décision prise après un premier figement (lecture de la rubrique) garde le
  // duo, avec la mention du statut ; c'est l'affichage attendu par la spec.
  it.each([
    ["exclusion", "Exclu", (s: { e: EditionCloves; h: ParticipantCloves }) =>
      actionExclureParticipantCloves(null, formulaire({ editionId: s.e.id, identifiant: s.h.identifiant!, motif: "Propos déplacés" }))],
    ["annulation", "Annulé", (s: { e: EditionCloves; h: ParticipantCloves }) =>
      actionAnnulerParticipantCloves(null, formulaire({ participantId: s.h.id }))],
  ] as const)("%s après le premier figement : le duo reste dans la rubrique, avec la mention", async (_, mention, decision) => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, justeFerme());
    const f = await femme(e.id, "CLV-417", AMA);
    const h = await homme(e.id, "CLV-528", YAO);
    await futurDuo(f, h);
    expect(await rendezVous()).toContain("Duos (1)");
    const duos = await db.select().from(clovesDuos);
    expect(await decision({ e, h })).toMatchObject({ ok: true });
    const html = await rendezVous();
    expect(html).toContain("Duos (1)");
    expect(html).toMatch(new RegExp(`CLV-528</span> · ${YAO.prenom} ${YAO.nom} · [^<]+</span><span[^>]*>${mention}<`));
    expect(html).toContain("Participants confirmés (1) — accueil du jour J");
    expect(await db.select().from(clovesDuos)).toEqual(duos);
  });

  // Spec 5.11 : « À choix_final_ferme_le, les duos sont figés : une exclusion […] ultérieure ne change pas
  // l'affichage automatiquement ; l'admin gère ces cas à la main. » Même défaut que celui de
  // cloves-phase5-adverse-1 (figement au premier passage de la tâche ou à la première lecture, avec les statuts du
  // moment), vu depuis l'admin : une décision prise une minute après la fermeture, avant tout figement, efface le
  // duo de la rubrique ; l'équipe ne voit alors ni le duo ni la personne partie, et ne peut rien gérer à la main.
  it.each([
    ["exclusion depuis un signalement", "Exclu", (s: { e: EditionCloves; h: ParticipantCloves }) =>
      actionExclureParticipantCloves(null, formulaire({ editionId: s.e.id, identifiant: s.h.identifiant!, motif: "Propos déplacés" }))],
    ["annulation depuis Inscriptions", "Annulé", (s: { e: EditionCloves; h: ParticipantCloves }) =>
      actionAnnulerParticipantCloves(null, formulaire({ participantId: s.h.id }))],
  ] as const)(
    "BUG — %s une minute après la fermeture, avant le premier figement : la rubrique doit montrer le duo de la fermeture, avec la mention",
    async (_, mention, decision) => {
      await connecterAdmin();
      const e = await creerEditionCloves(db, justeFerme());
      const f = await femme(e.id, "CLV-417", AMA);
      const h = await homme(e.id, "CLV-528", YAO);
      await femme(e.id, "CLV-639", INES);
      await futurDuo(f, h);
      expect(await decision({ e, h })).toMatchObject({ ok: true });
      const html = await rendezVous();
      expect(html).toContain("Duos (1)");
      expect(html).toMatch(new RegExp(`CLV-528</span> · ${YAO.prenom} ${YAO.nom} · [^<]+</span><span[^>]*>${mention}<`));
    },
  );
});

// =====================================================================================================
// Édition purgée : les chiffres d'avant la purge, jamais des zéros ni une erreur
// =====================================================================================================

describe("édition purgée : relevé figé dans toutes les rubriques", () => {
  /** Édition archivée dont le rendez-vous date de 91 jours (fin saisie 5 h après le début) : purgeable. */
  const purgeable = (valeurs: Partial<typeof clovesEditions.$inferInsert> = {}) => {
    const calendrier = passee(91);
    return creerEditionCloves(db, {
      statut: "archivee",
      ...calendrier,
      finLe: new Date(calendrier.rendezVousLe.getTime() + 5 * HEURE),
      ...valeurs,
    });
  };
  /** Date de naissance de quelqu'un qui a `ans` ans au rendez-vous de `e`. */
  const neLe = (e: EditionCloves, ans: number) => `${e.rendezVousLe.getUTCFullYear() - ans}-01-01`;

  /** Édition variée : plusieurs tranches d'âge, intérêts, matchs, sans-match, exclu, annulé, refusé, un duo. */
  async function remplir(e: EditionCloves) {
    const f1 = await femme(e.id, "CLV-011", { dateNaissance: neLe(e, 26), interets: ["Danse", "Voyages", "Cinéma"] });
    const f2 = await femme(e.id, "CLV-012", { dateNaissance: neLe(e, 33), interets: ["Lecture", "Danse", "Mode"] });
    const f3 = await femme(e.id, "CLV-013", { dateNaissance: neLe(e, 44), interets: ["Sport", "Nature", "Danse"] });
    const h1 = await homme(e.id, "CLV-021", { ...YAO, dateNaissance: neLe(e, 30), interets: ["Danse", "Sport", "Cinéma"] });
    const h2 = await homme(e.id, "CLV-022", { dateNaissance: neLe(e, 40), interets: ["Musique", "Gastronomie", "Culture"] });
    const exclu = await homme(e.id, "CLV-023", { statut: "exclu" });
    await femme(e.id, null, { statut: "annule" });
    await femme(e.id, null, { statut: "refuse" });
    await futurDuo(f1, h1);
    await matcher(f3, h2);
    await choixFinal(f3, h2);
    await choisir(f2, h1);
    await matcher(exclu, f2);
    await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: h2.id, cibleId: f2.id });
    const [m] = await db
      .insert(clovesMessages)
      .values({ editionId: e.id, expediteurId: f1.id, destinataireId: h1.id, contenu: "Bonjour !" })
      .returning();
    await db.insert(clovesSignalements).values({ editionId: e.id, messageId: m.id, auteurId: h1.id, cibleId: f1.id,
      motif: "Rien de grave", traiteLe: ilYa(95), decision: "classe" });
    for (const p of [f1, f2, f3, h1, h2]) await payer(p);
    return { f1, h1 };
  }

  it("tableau de bord, Profils, Matching et Rendez-vous : exactement les chiffres d'avant la purge, et un second passage n'y change rien (Review Focus 6)", async () => {
    await connecterAdmin();
    const e = await purgeable();
    await remplir(e);
    const lire = async () => ({
      tableau: await tableau(pour(e)),
      profils: await profils(pour(e)),
      matching: await matching(pour(e)),
      rendezVous: await rendezVous(pour(e)),
    });
    const avant = await lire(); // la lecture de la rubrique Rendez-vous fige le duo
    expect(avant.matching).toMatch(/>2<\/p><p[^>]*>Matchs</);
    expect(avant.matching).toMatch(/>1<\/p><p[^>]*>Participants sans match</);
    expect(avant.tableau).toMatch(/>5 \/ 40<\/p><p[^>]*>Inscriptions payées</);
    expect(avant.profils).toContain("3 femmes · 2 hommes · 5 au total");
    expect(avant.rendezVous).toContain("Duos (1)");

    expect(await purgerEdition(e.id)).toBe(8);
    const apres = await lire();
    for (const page of ["tableau", "profils", "matching"] as const) {
      expect(apres[page], page).toMatch(MENTION_PURGE);
      expect(sansMention(apres[page]), page).toBe(sansMention(avant[page]));
    }
    expect(apres.rendezVous).toContain("Duos (1)");
    expect(apres.rendezVous).toContain("seul le nombre de duos est conservé");
    // Accueil du jour J : identités gardées par la purge, même liste.
    const accueil = (html: string) => html.slice(html.indexOf("Participants confirmés ("));
    expect(accueil(apres.rendezVous)).toBe(accueil(avant.rendezVous));

    expect(await purgerEdition(e.id)).toBe(0);
    expect(await lire()).toEqual(apres);
  });

  it("Inscriptions, page de l'édition et Paiements d'une édition purgée : aucune erreur sur les dates de naissance effacées, identités gardées", async () => {
    await connecterAdmin();
    const e = await purgeable();
    const { h1 } = await remplir(e);
    await purgerEdition(e.id);
    const html = await inscriptions(pour(e));
    expect(html.split("Inconnu").length - 1).toBe(8);
    expect(html).toContain(`${YAO.prenom} ${YAO.nom}`);
    expect(html).not.toContain("CLV-0");
    expect(html).not.toContain(" ans</");
    expect(await pageEdition(e.id)).toContain(e.titre);
    const htmlPaiements = await paiements(pour(e));
    expect(htmlPaiements).toContain(h1.email);
    expect(htmlPaiements).not.toContain("CLV-0");
  });

  it("modifier une édition purgée depuis l'admin : le relevé n'est ni effacé ni remplacé, même avec des champs ajoutés au formulaire", async () => {
    await connecterAdmin();
    const e = await purgeable();
    await remplir(e);
    await purgerEdition(e.id);
    const releve = (await lireEdition(e.id)).statistiquesFigees;
    expect(releve).toMatchObject({ duos: 1, matching: { matchs: 2 } });
    const f = formulaireEdition(await lireEdition(e.id), { lieu: "Abidjan, Plateau" });
    f.set("statistiquesFigees", JSON.stringify({ duos: 0 }));
    f.set("statut", "publiee");
    expect(await actionModifierEditionCloves(null, f)).toEqual({ ok: true, message: "Édition enregistrée." });
    const apres = await lireEdition(e.id);
    expect(apres).toMatchObject({ lieu: "Abidjan, Plateau", statut: "archivee", statistiquesFigees: releve });
    expect(await matching(pour(e))).toMatch(/>2<\/p><p[^>]*>Matchs</);
  });
});

// =====================================================================================================
// Archivage et publication : une seule édition publiée, jamais celle en cours avant la fin de son rendez-vous
// =====================================================================================================

describe("archivage et publication", () => {
  const ARCHIVAGE_REFUSE =
    "Cette édition a des inscriptions en cours : elle ne peut être archivée qu’après la fin de son rendez-vous.";
  const publicationRefusee = (titre: string) =>
    `L’édition « ${titre} » a des inscriptions en cours : publie la suivante après la fin de son rendez-vous.`;
  const publiees = () =>
    db.select({ id: clovesEditions.id }).from(clovesEditions).where(eq(clovesEditions.statut, "publiee"));

  it("archivage aux bornes de la fin saisie : refusé 1 ms avant, accepté à la fin pile", async () => {
    const e = await creerEditionCloves(db, FIN_A_T);
    await femme(e.id, "CLV-101");
    await aLHeure(a(-1), async () => {
      expect(phaseEdition(await lireEdition(e.id), new Date())).toBe("rendez_vous");
      await expect(archiverEdition(e.id)).rejects.toThrow(ARCHIVAGE_REFUSE);
    });
    expect((await lireEdition(e.id)).statut).toBe("publiee");
    await aLHeure(a(0), () => archiverEdition(e.id));
    expect((await lireEdition(e.id)).statut).toBe("archivee");
  });

  it("publication de la suivante aux bornes de la fin par défaut (6 h après le début) : refusée 1 ms avant, acceptée pile", async () => {
    const e = await creerEditionCloves(db, SANS_FIN_A_T);
    await femme(e.id, "CLV-101");
    const suivante = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition mars 2027" });
    await aLHeure(a(-1), () => expect(publierEdition(suivante.id)).rejects.toThrow(publicationRefusee(e.titre)));
    expect([(await lireEdition(e.id)).statut, (await lireEdition(suivante.id)).statut]).toEqual(["publiee", "brouillon"]);
    await aLHeure(a(0), () => publierEdition(suivante.id));
    expect([(await lireEdition(e.id)).statut, (await lireEdition(suivante.id)).statut]).toEqual(["archivee", "publiee"]);
  });

  it.each(["en_attente", "valide", "confirme", "exclu"] as const)(
    "inscription « %s » seule, en plein choix final : ni archivage ni publication d'une autre",
    async (statut) => {
      const e = await creerEditionCloves(db, enChoixFinal());
      await femme(e.id, statut === "confirme" || statut === "exclu" ? "CLV-101" : null, { statut });
      const suivante = await creerEditionCloves(db, { statut: "brouillon" });
      await expect(archiverEdition(e.id)).rejects.toThrow(ARCHIVAGE_REFUSE);
      await expect(publierEdition(suivante.id)).rejects.toThrow(publicationRefusee(e.titre));
      expect(await publiees()).toEqual([{ id: e.id }]);
    },
  );

  it("publier une édition inexistante : refusé, et l'édition publiée n'est pas archivée (transaction annulée)", async () => {
    const e = await creerEditionCloves(db); // sans inscription : elle serait archivée
    await expect(publierEdition(999_999)).rejects.toThrow("Cette édition n’existe plus.");
    expect((await lireEdition(e.id)).statut).toBe("publiee");
    expect(await editionPubliee()).toMatchObject({ id: e.id });
  });

  it("republier une ancienne édition archivée pendant qu'une autre est en cours : refusé, rien ne change", async () => {
    const enCours = await creerEditionCloves(db, enChoixFinal());
    await femme(enCours.id, "CLV-101");
    const ancienne = await creerEditionCloves(db, { statut: "archivee", ...passee(200) });
    await expect(publierEdition(ancienne.id)).rejects.toThrow(publicationRefusee(enCours.titre));
    expect([(await lireEdition(enCours.id)).statut, (await lireEdition(ancienne.id)).statut]).toEqual(["publiee", "archivee"]);
  });

  it("republier l'édition déjà publiée : rien n'est archivé, une seule édition publiée", async () => {
    const e = await creerEditionCloves(db, enChoixFinal());
    await femme(e.id, "CLV-101");
    await publierEdition(e.id);
    expect(await publiees()).toEqual([{ id: e.id }]);
  });

  it("deux archivages simultanés : un seul passe, l'autre reçoit « déjà archivée »", async () => {
    const e = await creerEditionCloves(db, passee(2));
    await femme(e.id, "CLV-101");
    const resultats = await Promise.allSettled([archiverEdition(e.id), archiverEdition(e.id)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refus = resultats.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect((refus?.reason as Error).message).toBe("Cette édition est déjà archivée.");
  });

  it("deux publications simultanées de deux éditions : une seule publiée à la fin", async () => {
    await creerEditionCloves(db, passee(2));
    const b = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition B" });
    const c = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition C" });
    await Promise.allSettled([publierEdition(b.id), publierEdition(c.id)]);
    const ids = (await publiees()).map((p) => p.id);
    expect(ids).toHaveLength(1);
    expect([b.id, c.id]).toContain(ids[0]);
  });

  it("archivage et publication d'une autre en même temps, édition en cours avec inscriptions : les deux refusés", async () => {
    const e = await creerEditionCloves(db, enChoixFinal());
    await femme(e.id, "CLV-101");
    const suivante = await creerEditionCloves(db, { statut: "brouillon" });
    const resultats = await Promise.allSettled([archiverEdition(e.id), publierEdition(suivante.id)]);
    expect(resultats.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(await publiees()).toEqual([{ id: e.id }]);
  });

  it("édition archivée : plus aucune inscription, la page publique n'en montre plus rien", async () => {
    const e = await creerEditionCloves(db, { titre: "Édition secrète de janvier" });
    await archiverEdition(e.id); // aucune inscription : à tout moment
    const demande = {
      prenom: "Awa", nom: "Diallo", email: "awa.diallo@example.com", telephone: "0707070707",
      dateNaissance: "1995-05-05", genre: "femme" as const, interets: ["Danse", "Musique", "Sport"],
      presentation: "Curieuse de tout.", reglementAccepte: true as const,
    };
    await expect(inscrireParticipant(demande, null)).rejects.toThrow("Les inscriptions à CLOVES sont fermées.");
    expect(await db.$count(clovesParticipants)).toBe(0);
    const html = await pagePublique();
    expect(html).toContain("La prochaine édition de CLOVES se prépare.");
    expect(html).not.toContain("Édition secrète de janvier");
    expect(html).not.toContain(horaireAffiche(e.rendezVousLe, null).date);
  });

  it("champs ajoutés au formulaire de création (statut, relevé) : ignorés, l'édition naît en brouillon sans relevé", async () => {
    await connecterAdmin();
    const publiee = await creerEditionCloves(db);
    const f = formulaireEdition(publiee, { titre: "Édition avril 2027" });
    f.delete("id");
    f.set("statut", "publiee");
    f.set("statistiquesFigees", JSON.stringify({ duos: 99 }));
    await expect(actionCreerEditionCloves(null, f)).rejects.toMatchObject({ digest: expect.stringContaining("/admin/cloves/editions/") });
    const [creee] = await db.select().from(clovesEditions).where(eq(clovesEditions.titre, "Édition avril 2027"));
    expect(creee).toMatchObject({ statut: "brouillon", statistiquesFigees: null });
    expect(await publiees()).toEqual([{ id: publiee.id }]);
  });

  // Spec 5.11 : « Dans l'admin, une date déjà passée ne peut plus être modifiée ». Sans heure de fin saisie, le
  // rendez-vous finit 6 h après son début (phaseEdition, etatEspace) ; mais modifierEdition voit `finLe` vide comme
  // une date jamais passée, et ChampsEdition la propose en champ libre (requis par le formulaire). Deux jours après
  // le rendez-vous, l'admin peut donc saisir une fin future : l'édition terminée repasse en phase « rendez_vous »,
  // la messagerie rouvre pour tous (espace « ouvert » au lieu de « lecture seule »), et la garde d'archivage et de
  // publication de la suivante redevient bloquante.
  it("BUG — édition terminée sans heure de fin saisie : une fin future ne doit pas la rouvrir (messagerie, garde d'archivage)", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, passee(2));
    await femme(e.id, "CLV-101");
    expect(phaseEdition(e, new Date())).toBe("terminee");
    await actionModifierEditionCloves(null, formulaireEdition(e, { finLe: champ(dans(3)) }));
    const apres = await lireEdition(e.id);
    expect(phaseEdition(apres, new Date())).toBe("terminee");
    expect(etatEspace(apres, new Date())).toBe("lecture_seule");
    await expect(archiverEdition(e.id)).resolves.toBeUndefined();
  });

  // Revers du même défaut : la fin implicite (6 h après le début) étant passée, la renvoyer telle quelle est refusé
  // (« doit être dans le futur ») et un champ vide aussi (« Indique la date et l’heure ») : plus aucune
  // modification (lieu, description, règlement) n'est enregistrable sans rouvrir l'édition.
  it("BUG — édition terminée sans heure de fin saisie : corriger son lieu doit rester possible sans la rouvrir", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, passee(2));
    const finImplicite = new Date(e.rendezVousLe.getTime() + 6 * HEURE);
    expect(await actionModifierEditionCloves(null, formulaireEdition(e, { lieu: "Abidjan, Plateau", finLe: champ(finImplicite) })))
      .toEqual({ ok: true, message: "Édition enregistrée." });
    const apres = await lireEdition(e.id);
    expect(apres.lieu).toBe("Abidjan, Plateau");
    expect(phaseEdition(apres, new Date())).toBe("terminee");
  });
});

// =====================================================================================================
// Paramètres CLOVES
// =====================================================================================================

describe("Paramètres CLOVES", () => {
  it("liste des centres d'intérêt en lecture seule, chacun une fois et dans l'ordre ; aucune lecture de la base, aucun formulaire", () => {
    const html = renderToStaticMarkup(ParametresClovesAdmin());
    expect(listeEditions).not.toHaveBeenCalled();
    expect(editionParId).not.toHaveBeenCalled();
    const positions = INTERETS_CLOVES.map((interet) => html.indexOf(`>${interet}</li>`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((x, y) => x - y)).toEqual(positions);
    for (const interet of INTERETS_CLOVES) expect(html.split(`>${interet}</li>`).length - 1).toBe(1);
    expect(html).toContain("Les textes des emails se modifient dans le code pour l’instant.");
    for (const balise of ["<form", "<input", "<textarea", "<button"]) expect(html).not.toContain(balise);
  });

  it("navigation : « Choix finaux et rendez-vous » puis « Paramètres CLOVES » en dernier, sur la rubrique Rendez-vous comme sur les Paramètres", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, justeFerme());
    const attendu = ["Tableau de bord", "Gestion des éditions", "Inscriptions et validations", "Gestion des paiements",
      "Profils et préférences", "Matching et sélections", "Messagerie et signalements", "Cadeaux et attentions",
      "Choix finaux et rendez-vous", "Paramètres CLOVES"];
    const html = await rendezVous(pour(e));
    expect(rubriques(html)).toEqual(attendu);
    expect(html).toContain(`href="/admin/cloves/rendez-vous?edition=${e.id}"`);
    expect(html).toContain('href="/admin/cloves/parametres"');
    expect(rubriques(renderToStaticMarkup(ParametresClovesAdmin()))).toEqual(attendu);
  });
});

// =====================================================================================================
// Échappement HTML
// =====================================================================================================

describe("échappement HTML", () => {
  const PIEGES = ["<script>alert", "<img src=x", "<b onmouseover", "<svg onload", "</td><script"];

  it("rubrique Rendez-vous : identités, titre et lieu piégés restent du texte", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, {
      ...justeFerme(),
      titre: '<script>alert("titre")</script>',
      lieu: '<img src=x onerror=alert("lieu")>',
    });
    const f = await femme(e.id, "CLV-417", {
      prenom: "<b onmouseover=alert(1)>Ama</b>",
      nom: '</td><script>alert("nom")</script>',
      email: '"><svg onload=alert(1)>@example.com',
    });
    const h = await homme(e.id, "CLV-528", YAO);
    await futurDuo(f, h);
    const html = await rendezVous();
    for (const piege of PIEGES) expect(html).not.toContain(piege);
    expect(html).toContain("&lt;script&gt;alert(&quot;titre&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(&quot;lieu&quot;)&gt;");
    expect(html).toContain("&lt;b onmouseover=alert(1)&gt;Ama&lt;/b&gt;");
    expect(html).toContain("Duos (1)");
  });

  it("paramètre ?edition= piégé : ignoré (édition publiée affichée), rien d'injecté", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, justeFerme());
    for (const lire of [rendezVous, tableau, matching]) {
      const html = await lire({ edition: '"><script>alert(1)</script>' });
      expect(html).not.toContain("<script>alert(1)");
      expect(html).toContain(`edition=${e.id}`);
    }
  });

  it("rubrique Signalements : motif et message piégés restent du texte", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, enChoixFinal());
    const f = await femme(e.id, "CLV-417");
    const h = await homme(e.id, "CLV-528");
    const [m] = await db
      .insert(clovesMessages)
      .values({ editionId: e.id, expediteurId: h.id, destinataireId: f.id, contenu: '<script>alert("message")</script>' })
      .returning();
    await db.insert(clovesSignalements).values({ editionId: e.id, messageId: m.id, auteurId: f.id, cibleId: h.id,
      motif: '<img src=x onerror=alert("motif")>' });
    const html = await signalements();
    for (const piege of PIEGES) expect(html).not.toContain(piege);
    expect(html).toContain("&lt;script&gt;alert(&quot;message&quot;)&lt;/script&gt;");
    expect(html).toContain("CLV-417 a signalé CLV-528");
  });
});

// =====================================================================================================
// Page publique : jamais une donnée privée
// =====================================================================================================

describe("page publique /cloves en fin d'aventure", () => {
  it.each([
    ["choix final fermé, rendez-vous à venir", justeFerme],
    ["rendez-vous en cours", () => ({ ...passee(0), rendezVousLe: new Date(Date.now() - HEURE) })],
    ["aventure terminée, encore publiée", () => passee(2)],
  ])("%s : ni lieu, ni identité, ni CLV, ni duo", async (_, calendrier) => {
    const e = await creerEditionCloves(db, { ...calendrier(), lieu: "Salle Riviera Golf, villa 12" });
    const f = await femme(e.id, "CLV-417", AMA);
    const h = await homme(e.id, "CLV-528", YAO);
    await futurDuo(f, h);
    const html = await pagePublique();
    const { date, heure } = horaireAffiche(e.rendezVousLe, e.finLe);
    expect(html).toContain(date);
    expect(html).toContain(heure);
    for (const valeur of ["Riviera Golf", "CLV-", "Duo", ...Object.values(AMA), ...Object.values(YAO)]) {
      expect(html).not.toContain(valeur);
    }
  });
});
