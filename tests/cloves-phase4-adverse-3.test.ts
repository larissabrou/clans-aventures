import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { empreinteJeton } from "@/lib/auth";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  administrateurs,
  clovesBlocages,
  clovesEditions,
  clovesExclusions,
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSessions,
  clovesSignalements,
  imagesEditionsCloves,
  sessionsAdmin,
} from "@/lib/db/schema";
import type { Notification } from "@/lib/notifications";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Testeur adverse de la phase 4 (messagerie), angle « administration et cloisonnement » : les rubriques Messagerie
// et signalements, l'exclusion et Cadeaux et attentions restent réservées aux administrateurs (vérifié côté
// serveur), l'admin ne voit jamais sur une même rubrique un identifiant CLV et l'identité de la même personne
// (hors exceptions de la spec 5.11 : exclusion, paiement à rembourser), le compteur « Signalements en attente »
// du tableau de bord est exact, messages et motifs piégés restent du texte (pages et base), aucune donnée de la
// messagerie n'atteint la page publique ni un email, et blocage, signalement et exclusion restent cohérents avec
// les phases 1 à 3 (profils, matchs, statistiques). Les tests marqués « BUG » échouent tant que le défaut décrit
// n'est pas corrigé.

// Le code testé utilise la base en mémoire ; `cookies` : cookies envoyés par le navigateur simulé.
const base = vi.hoisted(() => ({ db: undefined as unknown, cookies: {} as Record<string, string> }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Cookies simulés : les vraies vérifications (participantConnecte, verifierAdmin, exigerAdmin) cherchent ensuite
// la session en base.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (nom in base.cookies ? { name: nom, value: base.cookies[nom] } : undefined),
    set: () => undefined,
    delete: () => undefined,
  }),
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Le sélecteur d'édition et le rafraîchissement (composants clients) lisent le routeur de Next.js, absent ici.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
// refresh() exige une Server Action en cours : simulé.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi simulée ; l'envoi lui-même aussi, pour lire l'email rendu par envoyerNotification.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
// Lectures de l'admin espionnées : elles ne doivent jamais avoir lieu sans session admin valide.
vi.mock("@/lib/cloves/messagerie", async (original) => {
  const reel = await original<typeof import("@/lib/cloves/messagerie")>();
  return { ...reel, listeSignalements: vi.fn(reel.listeSignalements) };
});
vi.mock("@/lib/cloves/statistiques", async (original) => {
  const reel = await original<typeof import("@/lib/cloves/statistiques")>();
  return { ...reel, statistiquesEdition: vi.fn(reel.statistiquesEdition) };
});

const { programmerNotification } = await import("@/lib/jobs");
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const { ErreurCloves } = await import("@/lib/cloves/editions");
const { bloquer, classerSignalement, conversation, envoyerMessageCloves, listeSignalements, signaler } = await import(
  "@/lib/cloves/messagerie"
);
const { annulerParticipant, exclureParIdentifiant, listeInscriptions } = await import("@/lib/cloves/participants");
const { listePaiementsCloves } = await import("@/lib/cloves/paiements");
const { compteursMatching, matchsDe } = await import("@/lib/cloves/matchs");
const { profilsVisibles } = await import("@/lib/cloves/profils");
const { statistiquesEdition, statistiquesProfils } = await import("@/lib/cloves/statistiques");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const actionsAdmin = await import("@/app/admin/(gestion)/cloves/actions");
const { actionAnnulerParticipantCloves, actionClasserSignalementCloves, actionExclureParticipantCloves } = actionsAdmin;
const actionsConversation = await import("@/app/cloves/espace/matchs/[identifiant]/actions");
const { envoyerMessageAction, signalerAction } = actionsConversation;
const { default: TableauDeBordCloves } = await import("@/app/admin/(gestion)/cloves/page");
const { default: InscriptionsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/inscriptions/page");
const { default: PaiementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/paiements/page");
const { default: ProfilsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/profils/page");
const { default: MatchingClovesAdmin } = await import("@/app/admin/(gestion)/cloves/matching/page");
const { default: SignalementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/signalements/page");
const { default: CadeauxClovesAdmin } = await import("@/app/admin/(gestion)/cloves/cadeaux/page");
const { default: ClovesPage } = await import("@/app/cloves/page");
const { default: PageMatchsCloves } = await import("@/app/cloves/espace/matchs/page");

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

// ---------- Calendrier, participants, messages ----------

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
/** Phase d'échanges : matchs révélés hier, choix final dans 5 jours, rendez-vous dans 15. */
const enEchanges = () => ({
  inscriptionsFermeesLe: dans(-20),
  selectionOuverteLe: dans(-15),
  matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5),
  choixFinalFermeLe: dans(8),
  rendezVousLe: dans(15),
});

const INTROUVABLE = "Conversation introuvable.";
const ACCES_ADMIN = "Accès réservé à l'administration CLANS.";

let edition: EditionCloves;
/** Awa (CLV-901) a matché Yao (CLV-902) et Kofi (CLV-903) ; identités reconnaissables, absentes de tout autre texte. */
let awa: ParticipantCloves;
let yao: ParticipantCloves;
let kofi: ParticipantCloves;

const connecte = (p: ParticipantCloves, e: EditionCloves = edition): ParticipantConnecte => ({ ...p, edition: e });
const relire = async (p: { id: string }) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id)))[0];
const clv = (p: ParticipantCloves) => p.identifiant!;
/** Ce qui permet de reconnaître la personne (spec 2, anti-buts). */
const identite = (p: ParticipantCloves) => [p.prenom, p.nom, p.email, p.telephone];
const matcher = (a: ParticipantCloves, b: ParticipantCloves) =>
  db.insert(clovesSelections).values([
    { editionId: a.editionId, auteurId: a.id, cibleId: b.id },
    { editionId: b.editionId, auteurId: b.id, cibleId: a.id },
  ]);
const ecrire = async (de: ParticipantCloves, a: ParticipantCloves, contenu: string) =>
  (
    await db
      .insert(clovesMessages)
      .values({ editionId: de.editionId, expediteurId: de.id, destinataireId: a.id, contenu })
      .returning()
  )[0];
const messages = () => db.select().from(clovesMessages).orderBy(asc(clovesMessages.id));
const signalements = () => db.select().from(clovesSignalements).orderBy(asc(clovesSignalements.id));

async function preparerEdition() {
  edition = await creerEditionCloves(db, enEchanges());
  awa = await creerParticipantCloves(db, edition.id, {
    identifiant: "CLV-901",
    prenom: "Aminata",
    nom: "Ouattara",
    email: "aminata.ouattara@example.com",
    telephone: "2250707111222",
    presentation: "J’adore les marchés du samedi matin.",
  });
  yao = await creerParticipantCloves(db, edition.id, {
    identifiant: "CLV-902",
    genre: "homme",
    prenom: "Kouadio",
    nom: "Kouakou",
    email: "kouadio.kouakou@example.com",
    telephone: "2250505333444",
    presentation: "Passionné de pirogues et de couchers de soleil.",
    masquages: 7,
  });
  kofi = await creerParticipantCloves(db, edition.id, {
    identifiant: "CLV-903",
    genre: "homme",
    prenom: "Seydou",
    nom: "Sangare",
    email: "seydou.sangare@example.com",
    telephone: "2250101555666",
    presentation: "Grand lecteur, petit danseur.",
  });
  await matcher(awa, yao);
  await matcher(awa, kofi);
}

let numeroPaiement = 0;
/** Paiement CLOVES réussi inséré directement (numéro débité sans rapport avec les identités). */
const paiement = (p: ParticipantCloves, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
  db.insert(clovesPaiements).values({
    reference: `CLANS-CLV-ADV3-${++numeroPaiement}`,
    participantId: p.id,
    editionId: p.editionId,
    montant: 25000,
    tarif: "non_membre",
    devise: "XOF",
    operateur: "orange",
    pays: "CI",
    telephoneDebite: "2250999000111",
    statut: "reussi",
    ...valeurs,
  });

/** Formulaire tel que le navigateur l'envoie. */
const formulaire = (champs: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

// ---------- Sessions ----------

let numeroJeton = 0;
const nouveauJeton = (prefixe: string) => `${prefixe}-${++numeroJeton}-jeton-adverse-3`;

/** Session de l'espace CLOVES (code par e-mail) en base : son jeton. */
async function jetonCloves(email: string) {
  const jeton = nouveauJeton("cloves");
  await db.insert(clovesSessions).values({ id: empreinteJeton(jeton), email, expireLe: dans(1) });
  return jeton;
}

/** Compte d'administration actif et sa session (cookie clans_admin) dans le navigateur simulé. */
async function connecterAdmin() {
  const [admin] = await db
    .insert(administrateurs)
    .values({ email: `admin-adv3-${++numeroJeton}@example.com`, prenom: "Ama" })
    .returning();
  const jeton = nouveauJeton("admin");
  await db.insert(sessionsAdmin).values({ id: empreinteJeton(jeton), adminId: admin.id, expireLe: dans(1) });
  base.cookies = { clans_admin: jeton };
}

// ---------- Rendu des pages ----------

/** HTML sans les séparateurs que React glisse entre deux textes voisins. */
const nettoyer = (html: string) => html.replaceAll("<!-- -->", "");

/**
 * Exécute le composant que la page place sous <Suspense> (c'est lui seul qu'une navigation exécute quand la mise
 * en page est déjà affichée) et en donne le HTML.
 */
async function rendreSousSuspense(page: ReactNode): Promise<string> {
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Composant = contenu.type as (props: unknown) => Promise<ReactNode>;
  return nettoyer(renderToStaticMarkup(await Composant(contenu.props)));
}

/** Premier élément d'un arbre React dont le composant porte ce nom (sans l'exécuter). */
function trouver(noeud: ReactNode, nom: string): ReactElement | null {
  if (Array.isArray(noeud)) {
    for (const enfant of noeud as ReactNode[]) {
      const trouve = trouver(enfant, nom);
      if (trouve) return trouve;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode }>(noeud)) return null;
  if (typeof noeud.type === "function" && noeud.type.name === nom) return noeud;
  return trouver(noeud.props.children, nom);
}

/** Page publique /cloves : la présentation de l'édition, lue en base (sous <Suspense>). */
async function pagePublique() {
  const presentation = trouver(ClovesPage(), "PresentationCloves");
  if (!presentation) throw new Error("PresentationCloves introuvable dans la page publique");
  const Composant = presentation.type as () => Promise<ReactNode>;
  return nettoyer(renderToStaticMarkup(await Composant()));
}

const avecEdition = (editionId: number) => ({
  params: Promise.resolve({}),
  searchParams: Promise.resolve({ edition: String(editionId) }),
});

/** Toutes les rubriques CLOVES de l'admin pour l'édition choisie, telles que l'équipe les lit. */
async function rubriques(editionId: number) {
  return {
    tableau: await rendreSousSuspense(TableauDeBordCloves(avecEdition(editionId))),
    inscriptions: await rendreSousSuspense(InscriptionsClovesAdmin(avecEdition(editionId))),
    paiements: await rendreSousSuspense(PaiementsClovesAdmin(avecEdition(editionId))),
    profils: await rendreSousSuspense(ProfilsClovesAdmin(avecEdition(editionId))),
    matching: await rendreSousSuspense(MatchingClovesAdmin(avecEdition(editionId))),
    signalements: await rendreSousSuspense(SignalementsClovesAdmin(avecEdition(editionId))),
    cadeaux: nettoyer(renderToStaticMarkup(CadeauxClovesAdmin())),
  };
}

/** Valeur affichée par une tuile du tableau de bord. */
function tuile(html: string, libelle: string): string | null {
  return new RegExp(`>([^<]*)</p><p[^>]*>${libelle}</p>`).exec(html)?.[1] ?? null;
}

/** Partie « En attente » de la page des signalements (avant la carte « Traités »). */
const sectionEnAttente = (html: string) => html.split(">Traités</h2>")[0];
const occurrences = (texte: string, motif: string) => texte.split(motif).length - 1;

/** Notifications programmées depuis le début du test. */
const notifications = () => vi.mocked(programmerNotification).mock.calls.map(([n]) => n as Notification);
/** Email tel qu'il partirait pour la notification `n` : destinataire, sujet, texte et HTML. */
async function emailRendu(n: Notification) {
  vi.mocked(envoyerEmail).mockClear();
  await envoyerNotification(n);
  return vi.mocked(envoyerEmail).mock.calls[0][0];
}

// ======================================================================================================

describe("cloisonnement : jamais un identifiant CLV et l'identité de la même personne sur une rubrique de l'admin", () => {
  beforeEach(preparerEdition);

  /** Aucune rubrique ne montre à la fois le CLV et une donnée d'identité de `p`. */
  function verifierCloisonnement(pages: Record<string, string>, personnes: ParticipantCloves[]) {
    for (const [rubrique, html] of Object.entries(pages)) {
      for (const p of personnes) {
        const identifiee = identite(p).some((valeur) => html.includes(valeur));
        expect(identifiee && html.includes(clv(p)), `${rubrique} relie ${clv(p)} à ${p.prenom} ${p.nom}`).toBe(false);
      }
    }
  }

  it("avant toute décision : identités dans Inscriptions et Paiements, CLV dans Signalements seulement", async () => {
    await Promise.all([paiement(awa), paiement(yao), paiement(kofi)]);
    await envoyerMessageCloves(connecte(yao), clv(awa), "Tu habites quel quartier ?");
    await envoyerMessageCloves(connecte(kofi), clv(awa), "Bonsoir, belle journée ?");
    const [insistant] = await messages();
    await signaler(connecte(awa), clv(yao), insistant.id, "Insistant sur mon quartier", false);
    await connecterAdmin();

    const pages = await rubriques(edition.id);
    verifierCloisonnement(pages, [awa, yao, kofi]);
    // Chaque rubrique montre bien ce qu'elle doit montrer (le test ne passe pas sur des pages vides).
    expect(pages.signalements).toContain(`${clv(awa)} a signalé ${clv(yao)}`);
    expect(pages.signalements).toContain(`Masquages de coordonnées : ${clv(awa)} 0 · ${clv(yao)} 7`);
    for (const p of [awa, yao, kofi]) {
      expect(pages.inscriptions).toContain(`${p.prenom} ${p.nom}`);
      expect(pages.paiements).toContain(p.email);
      for (const valeur of identite(p)) expect(pages.signalements, valeur).not.toContain(valeur);
    }
    // Hors Signalements, aucun identifiant CLV (aucun paiement n'est à rembourser).
    for (const rubrique of ["tableau", "inscriptions", "paiements", "profils", "matching", "cadeaux"] as const) {
      expect(pages[rubrique], rubrique).not.toMatch(/CLV-\d{3}/);
    }
    // Le message de Kofi (conversation non signalée) n'est lu nulle part.
    for (const html of Object.values(pages)) expect(html).not.toContain("Bonsoir, belle journée");

    // Mêmes garanties dans les données lues par ces rubriques, avant tout rendu.
    expect(JSON.stringify(await listeInscriptions(edition.id, {}))).not.toMatch(/CLV-\d{3}/);
    expect((await listePaiementsCloves(edition.id)).map((l) => l.identifiant)).toEqual([null, null, null]);
    const lignes = JSON.stringify(await listeSignalements(edition.id));
    for (const p of [awa, yao, kofi]) for (const valeur of [p.id, ...identite(p)]) expect(lignes).not.toContain(valeur);
    for (const donnees of [
      await statistiquesEdition(edition.id),
      await statistiquesProfils(edition.id),
      await compteursMatching(edition.id),
    ]) {
      expect(JSON.stringify(donnees)).not.toMatch(/CLV-|aminata|kouadio|seydou/i);
    }
  });

  it("après l'exclusion depuis le signalement : seule l'identité de l'exclu apparaît (Inscriptions), jamais celle du signalant", async () => {
    await Promise.all([paiement(awa), paiement(yao), paiement(kofi)]);
    const recu = await ecrire(yao, awa, "Réponds-moi tout de suite");
    await signaler(connecte(awa), clv(yao), recu.id, "Insultes", true);
    await connecterAdmin();
    expect(
      await actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: clv(yao), motif: "Insultes" })),
    ).toMatchObject({ ok: true });

    const pages = await rubriques(edition.id);
    verifierCloisonnement(pages, [awa, kofi]);
    // Exception de la spec 5.11 (paiement à rembourser) : le paiement réussi de l'exclu est signalé à rembourser,
    // et la carte « À rembourser » montre son CLV avec son identité, pour lui seul, comme pour une place annulée.
    const { paiements, ...autresRubriques } = pages;
    verifierCloisonnement(autresRubriques, [yao]);
    expect(paiements).toContain(clv(yao));
    expect(paiements).toContain(yao.email);
    expect(paiements).not.toContain(clv(awa));
    expect(paiements).not.toContain(clv(kofi));
    // Exception assumée (spec 5.11, Global Constraints de la phase 4) : l'exclu figure sous son identité, « Exclu ».
    expect(pages.inscriptions).toContain(`${yao.prenom} ${yao.nom}`);
    expect(pages.inscriptions).toContain("Exclu");
    // La rubrique Signalements reste sans identité, celle de l'exclu comprise ; la décision y est rappelée.
    for (const p of [awa, yao, kofi]) for (const valeur of identite(p)) expect(pages.signalements, valeur).not.toContain(valeur);
    expect(pages.signalements).toContain("Décision : Exclusion");
    expect(pages.signalements).not.toContain(`Exclure ${clv(yao)}`);
  });

  it("place annulée par l'équipe : le CLV n'accompagne l'identité que sur la carte « À rembourser », pour cette personne seule", async () => {
    await Promise.all([paiement(awa), paiement(yao), paiement(kofi)]);
    await signaler(connecte(awa), clv(yao), null, "Propos déplacés", false);
    await connecterAdmin();
    const kofiLigne = (await listeInscriptions(edition.id, {})).find((l) => l.email === kofi.email)!;
    expect(await actionAnnulerParticipantCloves(null, formulaire({ participantId: kofiLigne.id }))).toMatchObject({ ok: true });

    const pages = await rubriques(edition.id);
    // Exception de la spec 5.11 : paiement à rembourser.
    expect(pages.paiements).toContain(clv(kofi));
    expect(pages.paiements).toContain(kofi.email);
    verifierCloisonnement(pages, [awa, yao]);
    expect(pages.paiements).not.toContain(clv(awa));
    expect(pages.paiements).not.toContain(clv(yao));
  });

  it("lire les signalements ne touche à rien : ni « lu », ni date du dernier email, ni email", async () => {
    const m1 = await ecrire(yao, awa, "Premier");
    await ecrire(awa, yao, "Second");
    await signaler(connecte(awa), clv(yao), m1.id, "Motif", false);
    const avant = JSON.stringify([await messages(), await db.select().from(clovesParticipants).orderBy(asc(clovesParticipants.id))]);
    await connecterAdmin();
    await rubriques(edition.id);
    await listeSignalements(edition.id);
    expect(JSON.stringify([await messages(), await db.select().from(clovesParticipants).orderBy(asc(clovesParticipants.id))]))
      .toBe(avant);
    expect(programmerNotification).not.toHaveBeenCalled();
  });
});

// ======================================================================================================

describe("compteur « Signalements en attente » du tableau de bord", () => {
  beforeEach(preparerEdition);

  it("égal aux fiches « En attente » de la rubrique, quels que soient les traitements, départs et éditions", async () => {
    const fatou = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-904", prenom: "Fatou", nom: "Diallo" });
    const ali = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-905", genre: "homme", prenom: "Ali", nom: "Bamba" });
    await matcher(fatou, yao);
    await matcher(fatou, ali);
    const deYao = await ecrire(yao, fatou, "Message de Yao à Fatou");

    await signaler(connecte(awa), clv(yao), null, "S1 contre Yao", false); // traité par l'exclusion
    await signaler(connecte(fatou), clv(yao), deYao.id, "S2 contre Yao", false); // traité par l'exclusion
    await signaler(connecte(awa), clv(kofi), null, "S3 classé", false);
    await signaler(connecte(fatou), clv(ali), null, "S4 cible partie", false); // reste en attente
    await signaler(connecte(yao), clv(awa), null, "S5 écrit par l'exclu", false); // reste en attente
    const [s3] = (await signalements()).filter((s) => s.motif === "S3 classé");
    await classerSignalement(s3.id);
    await annulerParticipant(ali.id);
    await exclureParIdentifiant(edition.id, clv(yao), "Insultes");
    // Conversation fermée : signaler l'exclu reste possible (plan, Task 4), et ce signalement arrive en attente.
    await signaler(connecte(awa), clv(yao), null, "S6 après l'exclusion", false);
    // Une autre édition, avec ses propres signalements en attente.
    const autre = await creerEditionCloves(db, { ...enEchanges(), statut: "archivee" });
    const [c, d] = [await creerParticipantCloves(db, autre.id), await creerParticipantCloves(db, autre.id, { genre: "homme" })];
    await db.insert(clovesSignalements).values([
      { editionId: autre.id, auteurId: c.id, cibleId: d.id, motif: "Ailleurs 1" },
      { editionId: autre.id, auteurId: d.id, cibleId: c.id, motif: "Ailleurs 2" },
    ]);

    const enAttente = ["S4 cible partie", "S5 écrit par l'exclu", "S6 après l'exclusion"];
    expect((await statistiquesEdition(edition.id)).signalementsEnAttente).toBe(enAttente.length);
    expect((await listeSignalements(edition.id)).filter((l) => l.traiteLe === null).map((l) => l.motif)).toEqual(enAttente);

    await connecterAdmin();
    const tableau = await rendreSousSuspense(TableauDeBordCloves(avecEdition(edition.id)));
    expect(tuile(tableau, "Signalements en attente")).toBe(String(enAttente.length));
    const page = await rendreSousSuspense(SignalementsClovesAdmin(avecEdition(edition.id)));
    expect(occurrences(sectionEnAttente(page), " a signalé ")).toBe(enAttente.length);
    for (const motif of enAttente) expect(sectionEnAttente(page)).toContain(`Motif : ${motif.replace("'", "&#x27;")}`);
    // La tuile mène aux signalements de cette édition-ci.
    expect(tableau).toContain(`href="/admin/cloves/signalements?edition=${edition.id}"`);
    // L'autre édition garde son propre compte, et sa rubrique ses propres fiches.
    expect((await statistiquesEdition(autre.id)).signalementsEnAttente).toBe(2);
    const ailleurs = await rendreSousSuspense(SignalementsClovesAdmin(avecEdition(autre.id)));
    expect(occurrences(sectionEnAttente(ailleurs), " a signalé ")).toBe(2);
    for (const motif of enAttente) expect(ailleurs).not.toContain(motif.slice(0, 2) + " ");
    expect(tuile(await rendreSousSuspense(TableauDeBordCloves(avecEdition(autre.id))), "Signalements en attente")).toBe("2");
  });

  it("signalements et classements simultanés : le compteur reste celui de la rubrique, chaque signalement classé une fois", async () => {
    const fatou = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-904", prenom: "Fatou", nom: "Diallo" });
    await matcher(fatou, yao);
    const [premier] = await db
      .insert(clovesSignalements)
      .values({ editionId: edition.id, auteurId: awa.id, cibleId: kofi.id, motif: "Déjà là" })
      .returning();
    const resultats = await Promise.allSettled([
      signaler(connecte(awa), clv(yao), null, "Simultané 1", false),
      signaler(connecte(fatou), clv(yao), null, "Simultané 2", false),
      classerSignalement(premier.id),
      classerSignalement(premier.id),
      signaler(connecte(kofi), clv(awa), null, "Simultané 3", true),
    ]);
    // Un seul des deux classements l'emporte ; l'autre dit « déjà traité ».
    const refus = resultats.filter((r) => r.status === "rejected");
    expect(refus).toHaveLength(1);
    expect((refus[0] as PromiseRejectedResult).reason).toMatchObject({ message: "Ce signalement est déjà traité." });
    expect((await signalements()).find((s) => s.id === premier.id)).toMatchObject({ decision: "classe" });

    const enBase = (await signalements()).filter((s) => s.editionId === edition.id && s.traiteLe === null).length;
    expect(enBase).toBe(3);
    expect((await statistiquesEdition(edition.id)).signalementsEnAttente).toBe(enBase);
    expect((await listeSignalements(edition.id)).filter((l) => l.traiteLe === null)).toHaveLength(enBase);
  });

  it("classement par l'action de l'admin : la tuile du tableau de bord tombe aussitôt, la fiche passe dans « Traités »", async () => {
    await signaler(connecte(awa), clv(yao), null, "Un", false);
    await signaler(connecte(awa), clv(kofi), null, "Deux", false);
    await connecterAdmin();
    expect(tuile(await rendreSousSuspense(TableauDeBordCloves(avecEdition(edition.id))), "Signalements en attente")).toBe("2");
    const [un] = await signalements();
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: String(un.id) })))
      .toEqual({ ok: true, message: "Signalement classé." });
    expect(tuile(await rendreSousSuspense(TableauDeBordCloves(avecEdition(edition.id))), "Signalements en attente")).toBe("1");
    const page = await rendreSousSuspense(SignalementsClovesAdmin(avecEdition(edition.id)));
    expect(occurrences(sectionEnAttente(page), " a signalé ")).toBe(1);
    expect(page.split(">Traités</h2>")[1]).toContain("Classé sans suite");
  });
});

// ======================================================================================================

describe("messages et motifs piégés : du texte, en base comme à l'écran", () => {
  beforeEach(preparerEdition);

  it("message, motif du signalement et motif d'exclusion piégés : enregistrés tels quels, affichés échappés", async () => {
    const MESSAGE = `</p></li></ol><script>alert("msg")</script>`;
    const MOTIF = `"><img src=x onerror=alert('motif')>`;
    const EXCLUSION = "<b onmouseover=alert(1)>Menaces</b> & co";
    await envoyerMessageCloves(connecte(yao), clv(awa), MESSAGE);
    const [piege] = await messages();
    base.cookies = { clans_cloves: await jetonCloves(awa.email) };
    expect(await signalerAction(clv(yao), null, formulaire({ messageId: String(piege.id), motif: MOTIF }))).toEqual({ ok: true });
    await connecterAdmin();

    let page = await rendreSousSuspense(SignalementsClovesAdmin(avecEdition(edition.id)));
    expect(page).toContain("&lt;/p&gt;&lt;/li&gt;&lt;/ol&gt;&lt;script&gt;alert(&quot;msg&quot;)&lt;/script&gt;");
    expect(page).toContain("Motif : &quot;&gt;&lt;img src=x onerror=alert(&#x27;motif&#x27;)&gt;");
    for (const brut of ["<script>alert", "<img src=x", "</ol><script"]) expect(page).not.toContain(brut);

    expect(
      await actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: clv(yao), motif: EXCLUSION })),
    ).toMatchObject({ ok: true });
    // Aucune transformation en base : ni échappement, ni double échappement.
    expect((await messages())[0].contenu).toBe(MESSAGE);
    expect((await signalements())[0].motif).toBe(MOTIF);
    expect((await relire(yao)).motifExclusion).toBe(EXCLUSION);
    expect((await db.select().from(clovesExclusions))[0].motif).toBe(EXCLUSION);
    page = await rendreSousSuspense(SignalementsClovesAdmin(avecEdition(edition.id)));
    expect(page).not.toContain("<script>alert");

    // Réinscription à l'édition suivante sous le même numéro : l'avertissement affiche le motif comme du texte.
    const suivante = await creerEditionCloves(db, { statut: "brouillon" });
    await creerParticipantCloves(db, suivante.id, {
      statut: "en_attente",
      identifiant: null,
      genre: "homme",
      prenom: "Koffi",
      nom: "Nouveau",
      email: "autre.adresse@example.com",
      telephone: yao.telephone,
    });
    const inscriptions = await rendreSousSuspense(InscriptionsClovesAdmin(avecEdition(suivante.id)));
    expect(inscriptions).toContain("motif : &lt;b onmouseover=alert(1)&gt;Menaces&lt;/b&gt; &amp; co");
    expect(inscriptions).not.toContain("<b onmouseover");
  });

  it("BUG : un caractère nul dans le motif d'un signalement fait échouer la Server Function au lieu d'un refus", async () => {
    // PostgreSQL refuse l'octet nul dans un texte : la Server Function lève une erreur de la base (page d'erreur)
    // au lieu de renvoyer un résultat ({ ok }) affiché sous le formulaire. Attendu : refus propre, ou motif
    // enregistré sans ce caractère.
    base.cookies = { clans_cloves: await jetonCloves(awa.email) };
    const resultat = await signalerAction(clv(yao), null, formulaire({ messageId: "", motif: "Insultes\u0000" })).catch(
      (erreur: unknown) => ({ leve: String(erreur) }),
    );
    expect(resultat).not.toHaveProperty("leve");
    expect(resultat).toHaveProperty("ok");
  });

  it("BUG : un caractère nul dans le motif d'exclusion fait échouer l'action de l'admin au lieu d'un refus", async () => {
    await connecterAdmin();
    const resultat = await actionExclureParticipantCloves(
      null,
      formulaire({ editionId: String(edition.id), identifiant: clv(yao), motif: "Menaces\u0000" }),
    ).catch((erreur: unknown) => ({ leve: String(erreur) }));
    expect(resultat).not.toHaveProperty("leve");
    expect(resultat).toHaveProperty("ok");
    // Rien d'écrit à moitié dans tous les cas.
    expect(["confirme", "exclu"]).toContain((await relire(yao)).statut);
  });

  it("BUG : un caractère nul dans un message fait échouer l'envoi au lieu d'un refus", async () => {
    base.cookies = { clans_cloves: await jetonCloves(awa.email) };
    const resultat = await envoyerMessageAction(clv(yao), null, formulaire({ texte: "Bonsoir\u0000" })).catch(
      (erreur: unknown) => ({ leve: String(erreur) }),
    );
    expect(resultat).not.toHaveProperty("leve");
    expect(resultat).toHaveProperty("ok");
  });

  it("BUG : un CLV suivi d'un caractère nul dans l'adresse de la conversation donne une erreur de la base, pas « introuvable »", async () => {
    // La page /cloves/espace/matchs/[identifiant] appelle conversation() sans contrôler la forme du CLV ; seule
    // une ErreurCloves y mène à notFound(). Une adresse /cloves/espace/matchs/CLV-902%00 doit donc être refusée
    // comme toute conversation hors d'accès.
    const erreur = await conversation(connecte(awa), `${clv(yao)}\u0000`).then(
      () => null,
      (e: unknown) => e,
    );
    expect(erreur).toBeInstanceOf(ErreurCloves);
    expect((erreur as Error).message).toBe(INTROUVABLE);
  });
});

// ======================================================================================================

describe("aucune donnée de la messagerie sur la page publique ni dans un email", () => {
  beforeEach(preparerEdition);

  it("parcours complet (messages, signalement, blocage, exclusion, classement, emails de phase) : emails sans contenu ni identité d'autrui", async () => {
    const SECRETS = [
      "Rendez-vous secret au maquis",
      "Réponse discrète",
      "Bonsoir de la part du lecteur",
      "Motif très confidentiel",
      "Exclusion très confidentielle",
      "Motif à classer",
    ];
    await envoyerMessageCloves(connecte(yao), clv(awa), SECRETS[0]);
    await envoyerMessageCloves(connecte(awa), clv(yao), SECRETS[1]);
    await envoyerMessageCloves(connecte(kofi), clv(awa), SECRETS[2]);
    const apresMessages = notifications().length;
    // Signalement, blocage, exclusion et classement : aucun email.
    const [deYao] = await messages();
    await signaler(connecte(awa), clv(yao), deYao.id, SECRETS[3], true);
    await signaler(connecte(awa), clv(kofi), null, SECRETS[5], false);
    await bloquer(connecte(kofi), clv(awa));
    await exclureParIdentifiant(edition.id, clv(yao), SECRETS[4]);
    const aClasser = (await signalements()).find((s) => s.motif === SECRETS[5])!;
    await classerSignalement(aClasser.id);
    expect(notifications()).toHaveLength(apresMessages);
    // Emails de phase après l'exclusion : aux confirmés seulement, jamais à l'exclu.
    await avancerEditionsCloves(new Date());
    const phases = notifications().slice(apresMessages);
    expect(phases.map((n) => n.modele)).toEqual(phases.map(() => "cloves-phase"));
    expect(phases.map((n) => n.email).sort()).toEqual([awa.email, kofi.email].sort());

    expect(notifications().map((n) => n.modele).every((m) => m === "cloves-message" || m === "cloves-phase")).toBe(true);
    for (const n of notifications()) {
      const email = await emailRendu(n);
      const destinataire = [awa, yao, kofi].find((p) => p.email === email.a)!;
      const texte = JSON.stringify(email);
      for (const secret of SECRETS) expect(texte, `${n.modele} : ${secret}`).not.toContain(secret);
      for (const autre of [awa, yao, kofi].filter((p) => p !== destinataire)) {
        for (const valeur of identite(autre)) expect(texte, `${n.modele} à ${destinataire.prenom} : ${valeur}`).not.toContain(valeur);
      }
    }
  });

  it("page publique : ni message, ni motif, ni identifiant, ni identité, avec une messagerie pleine en base", async () => {
    const recu = await ecrire(yao, awa, "Contenu privé du message");
    await signaler(connecte(awa), clv(yao), recu.id, "Motif privé du signalement", true);
    await exclureParIdentifiant(edition.id, clv(yao), "Motif privé de l'exclusion");
    const html = await pagePublique();
    expect(html).toContain("CLOVES");
    expect(html).toContain("Les inscriptions sont closes pour cette édition.");
    for (const secret of ["Contenu privé", "Motif privé", "exclu", "signal", "bloqu"]) expect(html, secret).not.toContain(secret);
    expect(html).not.toMatch(/CLV-\d{3}/);
    for (const p of [awa, yao, kofi]) for (const valeur of identite(p)) expect(html, valeur).not.toContain(valeur);
  });

  it("page publique : l'affiche de l'édition publiée, quand elle en a une", async () => {
    expect(await pagePublique()).not.toContain("Affiche CLOVES");
    await db.insert(imagesEditionsCloves).values({
      editionId: edition.id,
      type: "image/png",
      donnees: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      taille: 4,
    });
    expect(await pagePublique()).toMatch(
      new RegExp(`<img src="/api/cloves/editions/${edition.id}/image\\?v=\\d+" alt="Affiche CLOVES — [^"]+"`),
    );
  });

  it("BUG : une exclusion pendant les échanges rouvre publiquement une « place restante » sur /cloves", async () => {
    // Édition complète : 1 place femme (Awa), 2 places hommes (Yao, Kofi). Après l'ouverture de la sélection,
    // « Aucune place n'est revendue » (spec 5.11) et les inscriptions sont closes ; or placesRestantes ne compte
    // que les confirmés : l'exclusion de Yao fait afficher « Hommes : 1 place » sur la page publique. La page
    // publique annonce une place qui ne peut plus être prise et révèle à tous qu'un homme a quitté l'expérience.
    [edition] = await db
      .update(clovesEditions)
      .set({ placesFemmes: 1, placesHommes: 2 })
      .where(eq(clovesEditions.id, edition.id))
      .returning();
    const avant = await pagePublique();
    expect(avant).toContain("Femmes : <strong>complet</strong> · Hommes : <strong>complet</strong>");

    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");
    const apres = await pagePublique();
    expect(apres).not.toContain("Hommes : <strong>1 place</strong>");
    expect(apres).toBe(avant);
  });
});

// ======================================================================================================

describe("cohérence avec les phases 1 à 3 : profils, matchs et statistiques après un signalement, un blocage, une exclusion", () => {
  beforeEach(preparerEdition);

  /**
   * Tout ce que les phases 1 à 3 montrent de l'édition : compteurs de l'admin, profils vus par chacun (participant
   * relu en base, comme à chaque requête de son espace).
   */
  const etat = async () => ({
    selections: (await db.select().from(clovesSelections).orderBy(asc(clovesSelections.id))).map((s) => [s.auteurId, s.cibleId]),
    matching: await compteursMatching(edition.id),
    statistiques: await statistiquesEdition(edition.id),
    profils: await statistiquesProfils(edition.id),
    profilsAwa: (await profilsVisibles(connecte(await relire(awa)))).map((p) => p.identifiant).sort(),
    profilsYao: (await profilsVisibles(connecte(await relire(yao)))).map((p) => p.identifiant).sort(),
  });

  it("un signalement sans blocage ne change rien pour la cible : conversation ouverte, match intact, aucun email", async () => {
    const recu = await ecrire(yao, awa, "Salut");
    const avant = await etat();
    await signaler(connecte(awa), clv(yao), recu.id, "Je préfère le signaler", false);
    expect(await conversation(connecte(yao), clv(awa))).toMatchObject({ ouverte: true, motifFermeture: null });
    expect((await matchsDe(connecte(yao))).find((m) => m.identifiant === clv(awa))).toMatchObject({ bloque: false });
    await envoyerMessageCloves(connecte(yao), clv(awa), "Tu es là ?");
    // Seul le compteur « Signalements en attente » bouge, de 0 à 1.
    const apres = await etat();
    expect(avant.statistiques.signalementsEnAttente).toBe(0);
    expect(apres.statistiques.signalementsEnAttente).toBe(1);
    expect(apres).toEqual({ ...avant, statistiques: { ...avant.statistiques, signalementsEnAttente: 1 } });
    // Seul l'email « nouveau message » est parti, au destinataire du message.
    expect(notifications().map((n) => [n.modele, n.email])).toEqual([["cloves-message", awa.email]]);
  });

  it("un blocage ferme la conversation mais ne touche ni aux sélections, ni aux profils, ni aux compteurs de l'admin", async () => {
    const avant = await etat();
    await bloquer(connecte(awa), clv(yao));
    expect(await etat()).toEqual(avant);
    // Le match reste dans l'onglet Matchs des deux, marqué de la même façon (rien ne dit qui a bloqué).
    expect((await matchsDe(connecte(awa))).find((m) => m.identifiant === clv(yao))).toMatchObject({ bloque: true });
    expect((await matchsDe(connecte(yao))).find((m) => m.identifiant === clv(awa))).toMatchObject({ bloque: true });
    expect((await matchsDe(connecte(awa))).find((m) => m.identifiant === clv(kofi))).toMatchObject({ bloque: false });
  });

  it("une exclusion retire l'exclu des profils, des matchs et des statistiques, sans supprimer ni sélection, ni message, ni blocage", async () => {
    await ecrire(yao, awa, "Avant l'exclusion");
    await bloquer(connecte(kofi), clv(awa));
    const lignes = async () =>
      JSON.stringify([
        await db.select().from(clovesSelections).orderBy(asc(clovesSelections.id)),
        await messages(),
        await db.select().from(clovesBlocages).orderBy(asc(clovesBlocages.id)),
      ]);
    const avant = await etat();
    const brut = await lignes();
    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");

    // « Aucune action admin ne crée, modifie ou supprime une sélection » (spec 5.6) : les lignes restent.
    expect(await lignes()).toBe(brut);
    const apres = await etat();
    expect(apres.selections).toEqual(avant.selections);
    expect(apres.profilsAwa).toEqual(avant.profilsAwa.filter((id) => id !== clv(yao)));
    expect(apres.profilsYao).toEqual([]);
    expect(apres.matching).toEqual({
      participants: avant.matching.participants - 1,
      selections: avant.matching.selections - 2,
      matchs: avant.matching.matchs - 1,
      sansMatch: avant.matching.sansMatch,
    });
    expect(apres.statistiques.matchs).toBe(apres.matching.matchs);
    expect(apres.statistiques.confirmes.hommes).toBe(avant.statistiques.confirmes.hommes - 1);
    expect(apres.profils.genres.hommes).toBe(avant.profils.genres.hommes - 1);
  });

  it("onglet Matchs d'Awa après l'exclusion de Yao : seulement son CLV, sous « Conversations fermées », sans son profil", async () => {
    base.cookies = { clans_cloves: await jetonCloves(awa.email) };
    const matchs = async () => rendreSousSuspense(PageMatchsCloves());
    const avant = await matchs();
    expect(avant).toContain(yao.presentation!);
    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");
    const html = await matchs();
    const [actifs, fermees] = html.split("Conversations fermées");
    expect(fermees).toContain(clv(yao));
    expect(fermees).toContain("Ce participant a quitté l’expérience.");
    expect(actifs).not.toContain(clv(yao));
    expect(actifs).toContain(clv(kofi));
    expect(html).not.toContain(yao.presentation!);
    for (const valeur of [...identite(yao), ...identite(kofi)]) expect(html, valeur).not.toContain(valeur);
  });

  it("BUG : après l'exclusion d'un participant qui a payé, la tuile « Paiements à rembourser » du tableau de bord reste à 0", async () => {
    // Même cause que « ses paiements réussis sont signalés à rembourser » (cloves-phase4-adverse-2) :
    // exclureParIdentifiant n'appelle pas signalerPaiementsARembourser. Vu du tableau de bord, la place de
    // l'exclu sort des « Inscriptions payées » sans entrer dans « Paiements à rembourser » : l'argent reçu
    // n'apparaît plus dans aucun compteur, et le remboursement « à la main » n'est rappelé nulle part.
    await Promise.all([paiement(awa), paiement(yao), paiement(kofi)]);
    await connecterAdmin();
    const avant = await rendreSousSuspense(TableauDeBordCloves(avecEdition(edition.id)));
    expect(tuile(avant, "Inscriptions payées")).toBe("3 / 40");
    expect(tuile(avant, "Paiements à rembourser")).toBe("0");
    expect(
      await actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: clv(yao), motif: "Menaces" })),
    ).toMatchObject({ ok: true });
    const apres = await rendreSousSuspense(TableauDeBordCloves(avecEdition(edition.id)));
    expect(tuile(apres, "Inscriptions payées")).toBe("2 / 40");
    expect(tuile(apres, "Paiements à rembourser")).toBe("1");
  });
});

// ======================================================================================================

describe("rubriques réservées aux administrateurs, vérifiées côté serveur", () => {
  beforeEach(preparerEdition);

  /** Tout ce qu'une action de l'administration CLOVES pourrait changer. */
  const photo = async () =>
    JSON.stringify([
      await db.select().from(clovesEditions).orderBy(asc(clovesEditions.id)),
      await db.select().from(clovesParticipants).orderBy(asc(clovesParticipants.id)),
      await db.select().from(clovesSessions).orderBy(asc(clovesSessions.id)),
      await db.select().from(clovesExclusions).orderBy(asc(clovesExclusions.id)),
      await signalements(),
      await db.select().from(clovesPaiements).orderBy(asc(clovesPaiements.reference)),
    ]);

  it("chaque Server Function de l'administration CLOVES refuse un participant connecté à son espace, avant toute écriture", async () => {
    await paiement(yao, { reference: "CLANS-CLV-ADV3-A-REMBOURSER", aRembourser: true, motifRemboursement: "Complet pour les hommes" });
    const [s] = await db
      .insert(clovesSignalements)
      .values({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "Insultes" })
      .returning();
    // La personne signalée, connectée à son espace CLOVES, appelle directement chaque Server Function de l'admin.
    base.cookies = { clans_cloves: await jetonCloves(yao.email) };
    const champs = {
      id: String(edition.id),
      editionId: String(edition.id),
      identifiant: clv(awa),
      motif: "Vengeance",
      signalementId: String(s.id),
      participantId: awa.id,
      reference: "CLANS-CLV-ADV3-A-REMBOURSER",
    };
    const avant = await photo();
    const exportees = Object.entries(actionsAdmin) as [string, (etat: null, f: FormData) => Promise<unknown>][];
    expect(exportees.map(([nom]) => nom)).toEqual(expect.arrayContaining(["actionExclureParticipantCloves", "actionClasserSignalementCloves"]));
    for (const [nom, action] of exportees) {
      await expect(action(null, formulaire(champs)), nom).rejects.toThrow(ACCES_ADMIN);
    }
    expect(await photo()).toBe(avant);
  });

  it("tableau de bord et signalements ouverts avec la session CLOVES d'un participant : renvoi vers la connexion, rien n'est lu", async () => {
    await db.insert(clovesSignalements).values({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "Insultes" });
    base.cookies = { clans_cloves: await jetonCloves(awa.email) };
    const versConnexion = { digest: expect.stringContaining(";/admin/connexion;") };
    await expect(rendreSousSuspense(TableauDeBordCloves(avecEdition(edition.id)))).rejects.toMatchObject(versConnexion);
    await expect(rendreSousSuspense(SignalementsClovesAdmin(avecEdition(edition.id)))).rejects.toMatchObject(versConnexion);
    expect(statistiquesEdition).not.toHaveBeenCalled();
    expect(listeSignalements).not.toHaveBeenCalled();
  });

  it("la conversation n'expose au navigateur que ses trois Server Functions (chaque export d'un fichier « use server » est appelable)", () => {
    expect(Object.keys(actionsConversation).sort()).toEqual(["bloquerAction", "envoyerMessageAction", "signalerAction"]);
  });

  it("Cadeaux et attentions : rubrique annoncée, aucune donnée lue ni affichée", async () => {
    await signaler(connecte(awa), clv(yao), null, "Motif", false);
    await connecterAdmin();
    vi.mocked(statistiquesEdition).mockClear();
    vi.mocked(listeSignalements).mockClear();
    const html = nettoyer(renderToStaticMarkup(CadeauxClovesAdmin()));
    expect(html).toContain("Bientôt disponible, avec la boutik clan.");
    expect(html).toMatch(/aria-current="page"[^>]*>Cadeaux et attentions</);
    expect(html).not.toMatch(/CLV-\d{3}/);
    expect(statistiquesEdition).not.toHaveBeenCalled();
    expect(listeSignalements).not.toHaveBeenCalled();
  });
});
