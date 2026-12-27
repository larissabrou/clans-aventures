import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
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
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSessions,
  genreCloves,
  sessions,
  sessionsAdmin,
  statutParticipantCloves,
  type StatutParticipant,
} from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Testeur adverse de la phase 3, côté administration : pages « Profils et préférences » et « Matching et
// sélections » (et le tableau de bord qui reprend le compteur de matchs). Réservées aux admins côté serveur,
// jamais de lien CLV ↔ identité, aucune prise de l'équipe sur les sélections, compteurs exacts, textes piégés
// échappés.

// Le code testé utilise la base en mémoire ; `cookies` : cookies envoyés par le navigateur simulé ;
// `participant` : participant de l'espace CLOVES (onglet Matchs).
const base = vi.hoisted(() => ({
  db: undefined as unknown,
  cookies: {} as Record<string, string>,
  participant: null as unknown,
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Cookies simulés : les vraies vérifications (exigerAdmin, verifierAdmin, participantConnecte) cherchent
// ensuite la session en base.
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
// Le sélecteur d'édition (composant client) lit le routeur de Next.js, absent hors de l'application.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn() }),
}));
// refresh() exige une Server Action en cours : sans effet ici.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi et envoi des e-mails : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
// Participant de l'espace simulé (onglet Matchs) ; participantConnecte reste réel.
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => base.participant),
}));
// Lectures des pages de l'admin espionnées : elles ne doivent jamais avoir lieu sans session admin valide.
vi.mock("@/lib/cloves/editions", async (original) => {
  const reel = await original<typeof import("@/lib/cloves/editions")>();
  return { ...reel, listeEditions: vi.fn(reel.listeEditions) };
});
vi.mock("@/lib/cloves/statistiques", async (original) => {
  const reel = await original<typeof import("@/lib/cloves/statistiques")>();
  return {
    ...reel,
    statistiquesEdition: vi.fn(reel.statistiquesEdition),
    statistiquesProfils: vi.fn(reel.statistiquesProfils),
  };
});
vi.mock("@/lib/cloves/matchs", async (original) => {
  const reel = await original<typeof import("@/lib/cloves/matchs")>();
  return { ...reel, compteursMatching: vi.fn(reel.compteursMatching) };
});

const { default: TableauDeBordCloves } = await import("@/app/admin/(gestion)/cloves/page");
const { default: InscriptionsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/inscriptions/page");
const { default: PaiementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/paiements/page");
const { default: ProfilsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/profils/page");
const { default: MatchingClovesAdmin } = await import("@/app/admin/(gestion)/cloves/matching/page");
const { default: EditionClovesAdmin } = await import("@/app/admin/(gestion)/cloves/editions/[id]/page");
const { default: PageMatchsCloves } = await import("@/app/cloves/espace/matchs/page");
const actionsCloves = await import("@/app/admin/(gestion)/cloves/actions");
const { actionAnnulerParticipantCloves, actionModifierEditionCloves, actionPublierEditionCloves } = actionsCloves;
const { actionCreerAdministrateur } = await import("@/app/admin/(gestion)/actions");
const { listeEditions } = await import("@/lib/cloves/editions");
const { statistiquesEdition, statistiquesProfils } = await import("@/lib/cloves/statistiques");
const { compterMatchs, compteursMatching, matchsDe } = await import("@/lib/cloves/matchs");
const { basculerSelection, profilsVisibles } = await import("@/lib/cloves/profils");
const { listeInscriptions } = await import("@/lib/cloves/participants");
const { listePaiementsCloves } = await import("@/lib/cloves/paiements");
const { participantConnecte } = await import("@/lib/cloves/sessions");
const { envoyerNotification } = await import("@/lib/notifications");
const { envoyerEmail } = await import("@/lib/email");
const { INTERETS_CLOVES } = await import("@/lib/cloves/regles");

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
  base.participant = null;
  vi.clearAllMocks();
});

// ---------- Calendriers ----------

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_SELECTION = { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1), matchsRevelesLe: dans(10),
  choixFinalOuvertLe: dans(15), choixFinalFermeLe: dans(18), rendezVousLe: dans(25) };
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-10), matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15) };

// ---------- Données ----------

type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
const inscrit = (editionId: number, valeurs: Valeurs = {}) => creerParticipantCloves(db, editionId, valeurs);
const connecte = (p: ParticipantCloves, edition: EditionCloves): ParticipantConnecte => ({ ...p, edition });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await choisir(a, b);
  await choisir(b, a);
};

let numeroPaiement = 0;
/** Paiement CLOVES inséré directement (réussi, tarif non-membre, sauf indication contraire). */
const paiement = (p: ParticipantCloves, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
  db.insert(clovesPaiements).values({
    reference: `CLANS-CLV-REF${++numeroPaiement}`,
    participantId: p.id,
    editionId: p.editionId,
    montant: 25000,
    tarif: "non_membre",
    devise: "XOF",
    operateur: "orange",
    pays: "CI",
    telephoneDebite: "2250101010101",
    statut: "reussi",
    ...valeurs,
  });

/** Toutes les lignes que l'équipe ne doit jamais changer sans droit (ou jamais tout court pour les sélections). */
const photo = async () =>
  JSON.stringify([
    await db.select().from(clovesEditions).orderBy(asc(clovesEditions.id)),
    await db.select().from(clovesParticipants).orderBy(asc(clovesParticipants.email)),
    await db.select().from(clovesSelections).orderBy(asc(clovesSelections.id)),
    await db.select().from(clovesPaiements).orderBy(asc(clovesPaiements.reference)),
    await db.select().from(administrateurs).orderBy(asc(administrateurs.email)),
  ]);
const selections = () => db.select().from(clovesSelections).orderBy(asc(clovesSelections.id));

// ---------- Sessions ----------

let numeroJeton = 0;
const nouveauJeton = (prefixe: string) => `${prefixe}-${++numeroJeton}-jeton-de-test`;

/** Compte d'administration en base, et sa session (cookie clans_admin) dans le navigateur simulé. */
async function connecterAdmin(
  valeurs: Partial<typeof administrateurs.$inferInsert> = {},
  expireLe: Date = dans(1),
) {
  const [admin] = await db
    .insert(administrateurs)
    .values({ email: `admin${++numeroJeton}@example.com`, prenom: "Ama", ...valeurs })
    .returning();
  const jeton = nouveauJeton("admin");
  await db.insert(sessionsAdmin).values({ id: empreinteJeton(jeton), adminId: admin.id, expireLe });
  base.cookies = { clans_admin: jeton };
  return { admin, jeton };
}

/** Session de l'espace membre (table sessions) : son jeton. */
async function jetonMembre() {
  const membre = await creerMembre(db);
  const jeton = nouveauJeton("membre");
  await db.insert(sessions).values({ id: empreinteJeton(jeton), membreId: membre.id, expireLe: dans(1) });
  return jeton;
}

/** Session de l'espace CLOVES (code par e-mail) : son jeton. */
async function jetonCloves(email: string) {
  const jeton = nouveauJeton("cloves");
  await db.insert(clovesSessions).values({ id: empreinteJeton(jeton), email, expireLe: dans(1) });
  return jeton;
}

/** Situations où personne n'a le droit d'entrer dans l'administration CLOVES. */
const SANS_DROIT: [string, () => Promise<void>][] = [
  ["aucun cookie", async () => {}],
  ["cookie admin vide", async () => {
    base.cookies = { clans_admin: "" };
  }],
  ["jeton admin inventé", async () => {
    base.cookies = { clans_admin: "jeton-invente" };
  }],
  ["session admin expirée d'une seconde", async () => {
    await connecterAdmin({}, new Date(Date.now() - 1000));
  }],
  ["compte admin désactivé, session encore en base", async () => {
    await connecterAdmin({ actif: false });
  }],
  ["empreinte de la session (lue en base) envoyée à la place du jeton", async () => {
    const { jeton } = await connecterAdmin();
    base.cookies = { clans_admin: empreinteJeton(jeton) };
  }],
  ["session membre valide (clans_session)", async () => {
    base.cookies = { clans_session: await jetonMembre() };
  }],
  ["jeton de session membre glissé dans le cookie admin", async () => {
    base.cookies = { clans_admin: await jetonMembre() };
  }],
  ["session CLOVES valide (clans_cloves)", async () => {
    base.cookies = { clans_cloves: await jetonCloves("cloves-session@example.com") };
  }],
  ["jeton de session CLOVES glissé dans le cookie admin", async () => {
    base.cookies = { clans_admin: await jetonCloves("cloves-session@example.com") };
  }],
];

// ---------- Rendu des pages ----------

type Parametres = Record<string, string | string[]>;
const enProps = (parametres: Parametres = {}) => ({
  params: Promise.resolve({}),
  searchParams: Promise.resolve(parametres),
});
const PAGES_ADMIN = {
  "tableau de bord": (p?: Parametres) => TableauDeBordCloves(enProps(p)),
  inscriptions: (p?: Parametres) => InscriptionsClovesAdmin(enProps(p)),
  paiements: (p?: Parametres) => PaiementsClovesAdmin(enProps(p)),
  "profils et préférences": (p?: Parametres) => ProfilsClovesAdmin(enProps(p)),
  "matching et sélections": (p?: Parametres) => MatchingClovesAdmin(enProps(p)),
} as const;
type NomPage = keyof typeof PAGES_ADMIN;
const NOMS_PAGES = Object.keys(PAGES_ADMIN) as NomPage[];

/** Le composant placé sous <Suspense> : c'est lui qui lit la session et la base. Son arbre, sans l'exécuter. */
async function arbreContenu(page: ReactNode) {
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Contenu = contenu.type as (props: unknown) => Promise<ReactNode>;
  return Contenu(contenu.props);
}
/** Sans les séparateurs que React glisse entre deux textes voisins. */
const html = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");
const rendre = async (page: ReactNode) => html(await arbreContenu(page));
const rendrePage = (nom: NomPage, parametres?: Parametres) => rendre(PAGES_ADMIN[nom](parametres));

/** redirect() lève NEXT_REDIRECT ; le digest porte la cible entre points-virgules. */
const versConnexion = { digest: expect.stringContaining(";/admin/connexion;") };

/** Valeur d'une tuile de compteur (« 3 » au-dessus de « Matchs »). */
const tuile = (page: string, libelle: string) =>
  page.match(new RegExp(`>([^<>]*)</p><p[^>]*>${libelle}</p>`))?.[1];
const COMPTEURS_AFFINITES = /(>)[^<>]*(<\/p><p[^>]*>(?:Matchs générés|Sélections faites|Matchs|Participants sans match)<\/p>)/g;
/** La page sans la valeur des compteurs d'affinités (tout le reste doit être identique). */
const sansCompteurs = (page: string) => page.replace(COMPTEURS_AFFINITES, "$1#$2");

/** Un identifiant CLV de participant (pas une référence de paiement CLANS-CLV-…). */
const CLV = /(?<!CLANS-)CLV-\d{3}/;

/**
 * Propriétés de chaque composant de l'arbre (sans l'exécuter) : ce qu'un composant client recevrait dans la
 * charge RSC, et ce qu'un composant serveur reçoit. Sérialisées sans les fonctions ni les cycles.
 */
function proprietesSerialisees(noeud: ReactNode): string {
  const vus = new WeakSet<object>();
  const morceaux: string[] = [];
  const parcourir = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach((enfant: ReactNode) => parcourir(enfant));
    if (!isValidElement<{ children?: ReactNode; [nom: string]: unknown }>(n)) return;
    const { children, ...proprietes } = n.props;
    if (typeof n.type === "function") {
      morceaux.push(
        JSON.stringify(proprietes, (_cle, valeur: unknown) => {
          if (typeof valeur === "function" || typeof valeur === "symbol") return undefined;
          if (valeur && typeof valeur === "object") {
            if (vus.has(valeur)) return undefined;
            vus.add(valeur);
          }
          return valeur;
        }),
      );
    }
    for (const valeur of Object.values(proprietes)) if (isValidElement(valeur)) parcourir(valeur as ReactNode);
    parcourir(children);
  };
  parcourir(noeud);
  return morceaux.join("\n");
}

/** Formulaire envoyé à une Server Function. */
function formulaire(champs: Record<string, string>) {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
}
/** Date du formulaire de l'édition (AAAA-MM-JJTHH:MM, heure d'Abidjan = UTC). */
const minute = (d: Date) => d.toISOString().slice(0, 16);
/** Formulaire complet de modification d'une édition, tel que la page le renvoie, avec quelques changements. */
const formulaireEdition = (e: EditionCloves, changements: Record<string, string> = {}) =>
  formulaire({
    id: String(e.id),
    titre: e.titre,
    accroche: e.accroche,
    description: e.description ?? "",
    lieu: e.lieu ?? "",
    inscriptionsFermeesLe: minute(e.inscriptionsFermeesLe),
    selectionOuverteLe: minute(e.selectionOuverteLe),
    matchsRevelesLe: minute(e.matchsRevelesLe),
    choixFinalOuvertLe: minute(e.choixFinalOuvertLe),
    choixFinalFermeLe: minute(e.choixFinalFermeLe),
    rendezVousLe: minute(e.rendezVousLe),
    finLe: minute(e.finLe ?? new Date(e.rendezVousLe.getTime() + 6 * 3_600_000)),
    placesFemmes: String(e.placesFemmes),
    placesHommes: String(e.placesHommes),
    ageMin: String(e.ageMin),
    ageMax: String(e.ageMax),
    prixMembre: String(e.prixMembre),
    prixNonMembre: String(e.prixNonMembre),
    selectionsMax: String(e.selectionsMax),
    reglement: e.reglement,
    ...changements,
  });

type ActionAdmin = (etat: null, f: FormData) => Promise<unknown>;
/** Toutes les Server Functions exportées par l'administration CLOVES (appelables directement). */
const ACTIONS_ADMIN: [string, ActionAdmin][] = Object.entries(actionsCloves)
  .filter(([, valeur]) => typeof valeur === "function")
  .map(([nom, valeur]) => [nom, valeur as unknown as ActionAdmin]);

// ======================================================================================================

describe("pages de l'administration CLOVES : réservées aux administrateurs, vérifiées côté serveur", () => {
  it.each(SANS_DROIT)("%s : chaque page renvoie vers /admin/connexion avant toute lecture", async (_, situation) => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const [a, b] = [await inscrit(e.id), await inscrit(e.id, { genre: "homme" })];
    await matcher(a, b);
    await situation();
    for (const nom of NOMS_PAGES) {
      await expect(rendrePage(nom, { edition: String(e.id) }), nom).rejects.toMatchObject(versConnexion);
    }
    expect(listeEditions).not.toHaveBeenCalled();
    expect(statistiquesEdition).not.toHaveBeenCalled();
    expect(statistiquesProfils).not.toHaveBeenCalled();
    expect(compteursMatching).not.toHaveBeenCalled();
  });

  it("compte désactivé pendant la navigation : la page suivante est refusée", async () => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    await inscrit(e.id);
    const { admin } = await connecterAdmin();
    expect(await rendrePage("matching et sélections")).toContain("CLOVES — matching");
    await db.update(administrateurs).set({ actif: false }).where(eq(administrateurs.id, admin.id));
    await expect(rendrePage("matching et sélections")).rejects.toMatchObject(versConnexion);
    await expect(rendrePage("profils et préférences")).rejects.toMatchObject(versConnexion);
  });

  it.each(["admin", "super_admin"] as const)("rôle %s : Profils et Matching ouverts (spec 5.8, pas réservés au super admin)", async (role) => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    await inscrit(e.id);
    await connecterAdmin({ role });
    expect(await rendrePage("profils et préférences")).toContain("1 femme · 0 homme · 1 au total");
    expect(tuile(await rendrePage("matching et sélections"), "Participants confirmés")).toBe("1");
  });
});

describe("Server Functions de l'administration CLOVES : rien sans session admin valide", () => {
  it.each(SANS_DROIT)("%s : chaque action est refusée et la base ne bouge pas", async (_, situation) => {
    const e = await creerEditionCloves(db);
    const brouillon = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition mai 2027" });
    const attente = await inscrit(e.id, { statut: "en_attente", identifiant: null });
    const [a, b] = [await inscrit(e.id), await inscrit(e.id, { genre: "homme" })];
    await matcher(a, b);
    await paiement(a, { reference: "CLANS-CLV-ARENDRE", aRembourser: true, motifRemboursement: "Participation déjà réglée" });
    await situation();
    const avant = await photo();
    // Un seul formulaire qui conviendrait à chacune : sans la vérification des droits, chacune réussirait.
    const champs = formulaireEdition(brouillon, { titre: "Titre piraté", selectionsMax: "20" });
    champs.set("participantId", attente.id);
    champs.set("reference", "CLANS-CLV-ARENDRE");
    champs.set("motif", "Refus piraté");
    expect(ACTIONS_ADMIN.length).toBeGreaterThanOrEqual(7);
    for (const [nom, action] of ACTIONS_ADMIN) {
      await expect(action(null, champs), nom).rejects.toThrow("Accès réservé à l'administration CLANS.");
    }
    expect(await photo()).toBe(avant);
  });

  it("aucune Server Function de l'admin CLOVES ne porte sur une sélection, un match, un cœur ou un choix", () => {
    const noms = ACTIONS_ADMIN.map(([nom]) => nom);
    expect(noms).toEqual(expect.arrayContaining(["actionAnnulerParticipantCloves", "actionModifierEditionCloves"]));
    for (const nom of noms) expect(nom).not.toMatch(/s[ée]lection|match|affinit|c(œ|oe)ur|choix/i);
  });
});

describe("aucune intervention de l'équipe sur les sélections ni les affinités (spec 5.6)", () => {
  const RACINE = path.resolve(__dirname, "..");
  const fichiers = (dossier: string): string[] =>
    readdirSync(dossier, { withFileTypes: true }).flatMap((entree) => {
      const chemin = path.join(dossier, entree.name);
      if (entree.isDirectory()) return fichiers(chemin);
      return /\.tsx?$/.test(entree.name) ? [chemin] : [];
    });
  const relatif = (chemin: string) => path.relative(RACINE, chemin).split(path.sep).join("/");
  const SELECTIONS = /clovesSelections|cloves_selections|basculerSelection|profilsVisibles|matchsDe|sontMatches|@\/lib\/cloves\/profils/;

  it("le code de l'administration ne lit ni n'écrit aucune sélection (seulement des compteurs)", () => {
    const fautifs = fichiers(path.join(RACINE, "src/app/admin"))
      .filter((f) => SELECTIONS.test(readFileSync(f, "utf8")))
      .map(relatif);
    expect(fautifs).toEqual([]);
  });

  it("seule la Server Function de l'espace participant atteint les sélections ; aucune route ne les expose", () => {
    const sources = fichiers(path.join(RACINE, "src/app")).map((f) => ({ f: relatif(f), texte: readFileSync(f, "utf8") }));
    const serverFunctions = sources.filter(({ texte }) => /^\s*["']use server["']/.test(texte));
    expect(serverFunctions.filter(({ texte }) => SELECTIONS.test(texte)).map(({ f }) => f)).toEqual([
      "src/app/cloves/espace/actions.ts",
    ]);
    const routes = sources.filter(({ f }) => f.endsWith("/route.ts"));
    expect(routes.filter(({ texte }) => SELECTIONS.test(texte) || /lib\/cloves\/matchs/.test(texte)).map(({ f }) => f)).toEqual(
      [],
    );
  });

  it("aucun code ne modifie une sélection en place (update) : un choix s'ajoute ou se retire, rien d'autre", () => {
    const fautifs = fichiers(path.join(RACINE, "src"))
      .filter((f) => /update\(\s*clovesSelections\b|update\s+cloves_selections/i.test(readFileSync(f, "utf8")))
      .map(relatif);
    expect(fautifs).toEqual([]);
  });

  it("annuler un participant confirmé : ses matchs disparaissent (effet de sa sortie), aucune sélection touchée", async () => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const [awa, ines] = [await inscrit(e.id), await inscrit(e.id)];
    const [yao, koffi] = [await inscrit(e.id, { genre: "homme" }), await inscrit(e.id, { genre: "homme" })];
    await matcher(awa, yao);
    await matcher(ines, yao);
    await choisir(koffi, awa);
    await connecterAdmin();
    const avant = await selections();
    expect(await compteursMatching(e.id)).toEqual({ participants: 4, selections: 5, matchs: 2, sansMatch: 1 });

    expect(await actionAnnulerParticipantCloves(null, formulaire({ participantId: yao.id }))).toEqual({
      ok: true,
      message: "Inscription annulée.",
    });
    expect(await selections()).toEqual(avant);
    expect(await compteursMatching(e.id)).toEqual({ participants: 3, selections: 1, matchs: 0, sansMatch: 3 });
    expect(await matchsDe(connecte(awa, e))).toEqual([]);
  });

  it("messages des actions sur un participant confirmé : jamais son identifiant CLV", async () => {
    const e = await creerEditionCloves(db, EN_SELECTION);
    const p = await inscrit(e.id, { identifiant: "CLV-777" });
    await connecterAdmin();
    for (const [nom, action] of ACTIONS_ADMIN) {
      const reponse = await action(null, formulaire({ participantId: p.id, id: String(e.id), reference: "CLANS-CLV-X" }))
        .catch((erreur: unknown) => erreur);
      expect(JSON.stringify(reponse ?? null), nom).not.toContain("CLV-777");
    }
  });

  it("limite abaissée par l'équipe pendant la sélection : aucun cœur déjà donné n'est retiré", async () => {
    const e = await creerEditionCloves(db, EN_SELECTION);
    const moi = await inscrit(e.id);
    for (let i = 0; i < 3; i += 1) await basculerSelection(connecte(moi, e), (await inscrit(e.id, { genre: "homme" })).identifiant!);
    const avant = await selections();
    await connecterAdmin();
    // Refusée : acceptée, elle laisserait 3 choix pour une limite de 1 (spec 5.6 : sélection limitée au maximum
    // de l'édition), sans qu'aucune action admin puisse en retirer.
    expect(await actionModifierEditionCloves(null, formulaireEdition(e, { selectionsMax: "1" }))).toEqual({
      ok: false,
      message: "Le nombre de sélections ne peut plus être modifié : la sélection a commencé.",
    });
    expect(await selections()).toEqual(avant);
  });

  it("après la révélation, l'équipe ne peut pas rouvrir la sélection en reculant la date des matchs", async () => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const [moi, lui] = [await inscrit(e.id), await inscrit(e.id, { genre: "homme" })];
    await choisir(moi, lui);
    await connecterAdmin();
    const avant = await photo();
    expect(await actionModifierEditionCloves(null, formulaireEdition(e, { matchsRevelesLe: minute(dans(3)) }))).toEqual({
      ok: false,
      message: "La date « Révélation des matchs » est déjà passée : elle ne peut plus être modifiée.",
    });
    expect(await photo()).toBe(avant);
    await expect(basculerSelection(connecte(moi, e), lui.identifiant!)).rejects.toThrow(
      "La sélection des profils n’est pas ouverte en ce moment.",
    );
  });

  it("pendant la sélection, l'équipe ne peut pas révéler les matchs « dans le passé »", async () => {
    const e = await creerEditionCloves(db, EN_SELECTION);
    const [moi, lui] = [await inscrit(e.id), await inscrit(e.id, { genre: "homme" })];
    await matcher(moi, lui);
    await connecterAdmin();
    const avant = await photo();
    expect(
      await actionModifierEditionCloves(null, formulaireEdition(e, { matchsRevelesLe: minute(new Date(Date.now() - 120_000)) })),
    ).toEqual({ ok: false, message: "La nouvelle date « Révélation des matchs » doit être dans le futur." });
    expect(await photo()).toBe(avant);
    expect(await matchsDe(connecte(moi, e))).toEqual([]);
  });

  it("publier une autre édition pendant la sélection : refusé, les cœurs restent possibles", async () => {
    const e = await creerEditionCloves(db, EN_SELECTION);
    const [moi, lui] = [await inscrit(e.id), await inscrit(e.id, { genre: "homme" })];
    const suivante = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition mai 2027" });
    await connecterAdmin();
    const reponse = await actionPublierEditionCloves(null, formulaire({ id: String(suivante.id) }));
    expect(reponse).toMatchObject({ ok: false });
    expect(await basculerSelection(connecte(moi, e), lui.identifiant!)).toEqual({ selectionne: true, total: 1 });
  });
});

describe("cloisonnement : l'équipe ne relie jamais un identifiant CLV à une identité (spec 5.11)", () => {
  /** Édition aux échanges : confirmés avec CLV, matchs, choix à sens unique, blocage, messages, paiements. */
  async function editionComplete() {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const awa = await inscrit(e.id, { identifiant: "CLV-101", prenom: "Awa", nom: "Koné", email: "awa@example.com" });
    const ines = await inscrit(e.id, { identifiant: "CLV-102", prenom: "Inès", nom: "Bamba", email: "ines@example.com" });
    const yao = await inscrit(e.id, { identifiant: "CLV-201", genre: "homme", prenom: "Yao", nom: "Kouassi" });
    const koffi = await inscrit(e.id, { identifiant: "CLV-202", genre: "homme", prenom: "Koffi", nom: "Aka" });
    const exclu = await inscrit(e.id, { identifiant: "CLV-203", genre: "homme", statut: "exclu", prenom: "Marc" });
    const annulee = await inscrit(e.id, { identifiant: "CLV-103", statut: "annule", prenom: "Fanta" });
    await inscrit(e.id, { identifiant: null, statut: "valide", genre: "homme", prenom: "Seydou" });
    await inscrit(e.id, { identifiant: null, statut: "en_attente", prenom: "Mariam" });
    await inscrit(e.id, { identifiant: null, statut: "refuse", genre: "homme", prenom: "Ali", motifRefus: "Profil incomplet" });
    for (const p of [awa, ines, yao, koffi]) await paiement(p);
    return { e, awa, ines, yao, koffi, exclu, annulee };
  }
  const IDENTIFIANTS = ["CLV-101", "CLV-102", "CLV-103", "CLV-201", "CLV-202", "CLV-203"];
  async function affinites({ e, awa, ines, yao, koffi, exclu, annulee }: Awaited<ReturnType<typeof editionComplete>>) {
    await matcher(awa, yao);
    await matcher(awa, koffi);
    await choisir(ines, yao);
    await matcher(ines, exclu);
    await matcher(annulee, koffi);
    await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: awa.id, cibleId: koffi.id });
    await db.insert(clovesMessages).values({ editionId: e.id, expediteurId: yao.id, destinataireId: awa.id, contenu: "Bonjour CLV-101 !" });
  }
  /** Toutes les vues de l'admin, avec chaque filtre de la page Inscriptions. */
  const vuesAdmin = async (editionId: number) => {
    const vues: [string, ReactNode][] = [];
    for (const nom of NOMS_PAGES) vues.push([nom, await arbreContenu(PAGES_ADMIN[nom]({ edition: String(editionId) }))]);
    for (const statut of statutParticipantCloves.enumValues) {
      for (const genre of [undefined, ...genreCloves.enumValues]) {
        const parametres: Parametres = { edition: String(editionId), statut, ...(genre ? { genre } : {}) };
        vues.push([`inscriptions ${statut} ${genre ?? ""}`, await arbreContenu(PAGES_ADMIN.inscriptions(parametres))]);
      }
    }
    vues.push(["édition", await arbreContenu(EditionClovesAdmin({ params: Promise.resolve({ id: String(editionId) }), searchParams: Promise.resolve({}) }))]);
    return vues;
  };

  it("aucune page de l'admin ne montre un CLV : ni dans le texte, ni dans un attribut, ni dans les propriétés des composants", async () => {
    const donnees = await editionComplete();
    await affinites(donnees);
    await connecterAdmin();
    for (const [nom, arbre] of await vuesAdmin(donnees.e.id)) {
      const page = html(arbre);
      expect(page, nom).not.toMatch(CLV);
      for (const id of IDENTIFIANTS) expect(page, nom).not.toContain(id);
      const proprietes = proprietesSerialisees(arbre);
      expect(proprietes, nom).not.toMatch(CLV);
      expect(proprietes, nom).not.toContain('"identifiant":');
    }
  });

  it("les lectures de l'admin ne chargent jamais le CLV d'une place ordinaire (base d'un futur export)", async () => {
    const donnees = await editionComplete();
    await affinites(donnees);
    const lignes = await listeInscriptions(donnees.e.id, {});
    expect(lignes).toHaveLength(9);
    expect(JSON.stringify(lignes)).not.toMatch(CLV);
    for (const ligne of lignes) expect(Object.keys(ligne)).not.toContain("identifiant");
    const paiements = await listePaiementsCloves(donnees.e.id);
    expect(paiements.map((p) => p.identifiant)).toEqual([null, null, null, null]);
  });

  it("paramètres d'adresse forgés : jamais reflétés, aucune ligne filtrée par CLV", async () => {
    const donnees = await editionComplete();
    await affinites(donnees);
    await connecterAdmin();
    const parasites: Parametres[] = [
      { edition: "CLV-101" },
      { edition: `${donnees.e.id} OR 1=1` },
      { edition: ["CLV-201", String(donnees.e.id)] },
      { edition: String(donnees.e.id), identifiant: "CLV-101", q: "CLV-101", statut: "confirme" },
      { edition: "\"><script>alert(1)</script>" },
    ];
    for (const parametres of parasites) {
      for (const nom of NOMS_PAGES) {
        const page = await rendrePage(nom, parametres);
        expect(page, `${nom} ${JSON.stringify(parametres)}`).not.toMatch(CLV);
        expect(page).not.toContain("<script>alert(1)");
        expect(page).not.toContain("OR 1=1");
      }
    }
  });

  it("les sélections, matchs, blocages et messages ne changent rien aux pages de l'admin, hors des compteurs", async () => {
    const donnees = await editionComplete();
    await connecterAdmin();
    const avant: Record<string, string> = {};
    for (const [nom, arbre] of await vuesAdmin(donnees.e.id)) avant[nom] = html(arbre);
    await affinites(donnees);
    for (const [nom, arbre] of await vuesAdmin(donnees.e.id)) {
      expect(sansCompteurs(html(arbre)), nom).toBe(sansCompteurs(avant[nom]));
    }
    // Les compteurs, eux, ont bien bougé : la comparaison ci-dessus n'est pas vide de sens.
    expect(tuile(avant["matching et sélections"], "Matchs")).toBe("0");
    expect(tuile(await rendrePage("matching et sélections"), "Matchs")).toBe("2");
  });

  it("BUG : un compte d'administration créé pour l'e-mail d'un participant confirmé relie les CLV aux identités", async () => {
    // Le sens inverse est fermé (une adresse d'admin ne peut pas s'inscrire, spec 5.11), pas celui-ci : la personne
    // voit l'identité et la présentation des inscrits (admin) et, dans son espace, les mêmes présentations sous leur CLV.
    const e = await creerEditionCloves(db, EN_SELECTION);
    const awa = await inscrit(e.id, { email: "awa.kone@example.com", presentation: "Randonnées au Banco et cuisine du dimanche." });
    const yao = await inscrit(e.id, { genre: "homme", prenom: "Yao", nom: "Kouassi", presentation: "Marcheur du dimanche, amateur de jazz." });
    await connecterAdmin({ role: "super_admin", email: "chef@example.com" });
    const creation = await actionCreerAdministrateur(
      null,
      formulaire({ prenom: "Awa", nom: "Koné", email: "Awa.Kone@example.com", role: "admin" }),
    );

    const [compte] = await db.select().from(administrateurs).where(eq(administrateurs.email, "awa.kone@example.com"));
    let liaison: string | null = null;
    if (compte) {
      // Même navigateur : sa session admin et sa session CLOVES.
      const jetonAdmin = nouveauJeton("admin");
      await db.insert(sessionsAdmin).values({ id: empreinteJeton(jetonAdmin), adminId: compte.id, expireLe: dans(1) });
      base.cookies = { clans_admin: jetonAdmin, clans_cloves: await jetonCloves("awa.kone@example.com") };
      const pageInscriptions = await rendrePage("inscriptions");
      const moi = await participantConnecte();
      const profils = moi ? await profilsVisibles(moi) : [];
      const carte = profils.find((p) => p.presentation === yao.presentation);
      if (pageInscriptions.includes("Yao Kouassi") && pageInscriptions.includes(yao.presentation!) && carte) {
        liaison = `${carte.identifiant} = Yao Kouassi (création : ${JSON.stringify(creation)})`;
      }
    }
    expect(awa.statut).toBe("confirme");
    expect(liaison).toBeNull();
  });
});

describe("compteurs exacts : tableau de bord et Matching et sélections", () => {
  type Personne = Pick<ParticipantCloves, "id" | "editionId" | "statut">;
  /** Référence écrite à la main : confirmés, sélections entre confirmés, paires réciproques, confirmés sans match. */
  function attendus(editionId: number, gens: Personne[], choix: [string, string][]) {
    const confirmes = new Set(gens.filter((g) => g.editionId === editionId && g.statut === "confirme").map((g) => g.id));
    const entre = choix.filter(([a, b]) => confirmes.has(a) && confirmes.has(b));
    const faits = new Set(entre.map(([a, b]) => `${a}>${b}`));
    const paires = new Set(entre.filter(([a, b]) => faits.has(`${b}>${a}`)).map(([a, b]) => [a, b].sort().join("|")));
    const matches = new Set([...paires].flatMap((p) => p.split("|")));
    return { participants: confirmes.size, selections: entre.length, matchs: paires.size, sansMatch: confirmes.size - matches.size };
  }
  /** Générateur pseudo-aléatoire reproductible. */
  function hasard(graine: number) {
    let etat = graine >>> 0;
    return () => {
      etat = (Math.imul(etat, 1_664_525) + 1_013_904_223) >>> 0;
      return etat / 2 ** 32;
    };
  }

  it("graphe écrit à la main, deux éditions : chaque page compte sa propre édition", async () => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const autre = await creerEditionCloves(db, { ...EN_ECHANGES, statut: "archivee", titre: "Édition novembre 2026" });
    const [f1, f2, f3, f4] = [await inscrit(e.id), await inscrit(e.id), await inscrit(e.id), await inscrit(e.id)];
    const [h1, h2, h3] = [await inscrit(e.id, { genre: "homme" }), await inscrit(e.id, { genre: "homme" }), await inscrit(e.id, { genre: "homme" })];
    const hx = await inscrit(e.id, { genre: "homme", statut: "exclu" });
    const fa = await inscrit(e.id, { statut: "annule" });
    const hv = await inscrit(e.id, { genre: "homme", statut: "valide", identifiant: null });
    const [g1, k1] = [await inscrit(autre.id), await inscrit(autre.id, { genre: "homme" })];
    await matcher(f1, h1);
    await matcher(f1, h2);
    await choisir(f2, h1);
    await choisir(h3, f2);
    await matcher(f3, hx);
    await matcher(fa, h3);
    await matcher(f4, hv);
    await choisir(h2, f3);
    await matcher(g1, k1);
    await choisir(f4, k1); // incohérent (autre édition) : ignoré partout

    expect(await compteursMatching(e.id)).toEqual({ participants: 7, selections: 7, matchs: 2, sansMatch: 4 });
    expect(await compteursMatching(autre.id)).toEqual({ participants: 2, selections: 2, matchs: 1, sansMatch: 0 });

    await connecterAdmin();
    const matching = await rendrePage("matching et sélections", { edition: String(e.id) });
    expect([tuile(matching, "Participants confirmés"), tuile(matching, "Sélections faites"), tuile(matching, "Matchs"),
      tuile(matching, "Participants sans match")]).toEqual(["7", "7", "2", "4"]);
    const matchingAutre = await rendrePage("matching et sélections", { edition: String(autre.id) });
    expect([tuile(matchingAutre, "Sélections faites"), tuile(matchingAutre, "Matchs"), tuile(matchingAutre, "Participants sans match")])
      .toEqual(["2", "1", "0"]);
    expect(tuile(await rendrePage("tableau de bord", { edition: String(e.id) }), "Matchs générés")).toBe("2");
    expect(tuile(await rendrePage("tableau de bord", { edition: String(autre.id) }), "Matchs générés")).toBe("1");
    // Les confirmés du matching sont les places payées du tableau de bord.
    expect(tuile(await rendrePage("tableau de bord", { edition: String(e.id) }), "Inscriptions payées")).toBe("7 / 40");
  });

  it.each([1, 7, 42, 2027])("graphe aléatoire (graine %i) : compteurs, tableau de bord et page égaux à la référence", async (graine) => {
    const alea = hasard(graine);
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const autre = await creerEditionCloves(db, { ...EN_ECHANGES, statut: "archivee" });
    const statuts: StatutParticipant[] = ["confirme", "confirme", "confirme", "exclu", "annule", "valide", "en_attente"];
    const gens: ParticipantCloves[] = [];
    for (const genre of genreCloves.enumValues) {
      for (let i = 0; i < 6; i += 1) {
        const statut = statuts[Math.floor(alea() * statuts.length)];
        const sansClv = statut === "valide" || statut === "en_attente";
        gens.push(await inscrit(e.id, { genre, statut, ...(sansClv ? { identifiant: null } : {}) }));
      }
      for (let i = 0; i < 2; i += 1) gens.push(await inscrit(autre.id, { genre }));
    }
    const choix: [string, string][] = [];
    for (const a of gens) {
      for (const b of gens) {
        if (a.genre === b.genre) continue;
        if (alea() < (a.editionId === b.editionId ? 0.4 : 0.05)) choix.push([a.id, b.id]);
      }
    }
    const editionDe = new Map(gens.map((g) => [g.id, g.editionId]));
    if (choix.length > 0) {
      await db.insert(clovesSelections).values(choix.map(([a, b]) => ({ editionId: editionDe.get(a)!, auteurId: a, cibleId: b })));
    }

    for (const edition of [e, autre]) {
      const reference = attendus(edition.id, gens, choix);
      expect(await compteursMatching(edition.id)).toEqual(reference);
      expect(await compterMatchs(edition.id)).toBe(reference.matchs);
      expect((await statistiquesEdition(edition.id)).matchs).toBe(reference.matchs);
      expect(reference.sansMatch).toBeGreaterThanOrEqual(0);
    }
    await connecterAdmin();
    const reference = attendus(e.id, gens, choix);
    const page = await rendrePage("matching et sélections", { edition: String(e.id) });
    expect({
      participants: Number(tuile(page, "Participants confirmés")),
      selections: Number(tuile(page, "Sélections faites")),
      matchs: Number(tuile(page, "Matchs")),
      sansMatch: Number(tuile(page, "Participants sans match")),
    }).toEqual(reference);
    expect(Number(tuile(await rendrePage("tableau de bord", { edition: String(e.id) }), "Matchs générés"))).toBe(reference.matchs);
  });

  it("compteurs lus pendant des cœurs simultanés : toujours cohérents, exacts une fois les cœurs passés", async () => {
    const e = await creerEditionCloves(db, EN_SELECTION);
    const [f1, f2] = [await inscrit(e.id), await inscrit(e.id)];
    const [h1, h2] = [await inscrit(e.id, { genre: "homme" }), await inscrit(e.id, { genre: "homme" })];
    const coeur = (p: ParticipantCloves, cible: ParticipantCloves) => basculerSelection(connecte(p, e), cible.identifiant!);
    const [, lectures] = await Promise.all([
      Promise.all([coeur(f1, h1), coeur(h1, f1), coeur(f2, h1), coeur(h2, f2), coeur(f2, h2)]),
      Promise.all([compteursMatching(e.id), compteursMatching(e.id), compteursMatching(e.id)]),
    ]);
    for (const c of lectures) {
      expect(c.participants).toBe(4);
      expect(c.sansMatch).toBeGreaterThanOrEqual(0);
      expect(c.sansMatch).toBeLessThanOrEqual(c.participants);
      expect(c.participants - c.sansMatch).toBeGreaterThanOrEqual(2 * Math.min(c.matchs, 1));
    }
    expect(await compteursMatching(e.id)).toEqual({ participants: 4, selections: 5, matchs: 2, sansMatch: 0 });
    // Idempotence : relire ne change rien.
    expect(await compteursMatching(e.id)).toEqual(await compteursMatching(e.id));
  });

  it("aucun confirmé : zéros partout, jamais un « sans match » négatif", async () => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const [a, b] = [await inscrit(e.id, { statut: "exclu" }), await inscrit(e.id, { genre: "homme", statut: "annule" })];
    await matcher(a, b);
    expect(await compteursMatching(e.id)).toEqual({ participants: 0, selections: 0, matchs: 0, sansMatch: 0 });
    await connecterAdmin();
    const page = await rendrePage("matching et sélections");
    expect(["Participants confirmés", "Sélections faites", "Matchs", "Participants sans match"].map((l) => tuile(page, l)))
      .toEqual(["0", "0", "0", "0"]);
  });
});

describe("Profils et préférences : statistiques agrégées exactes", () => {
  /** Rendez-vous fixe, loin des 29 février : les âges ne dépendent pas du jour où le test tourne. */
  const RDV = new Date("2031-06-14T18:00:00Z");
  const CALENDRIER_FIXE = { inscriptionsFermeesLe: new Date("2031-05-01T00:00:00Z"), selectionOuverteLe: new Date("2031-05-05T00:00:00Z"),
    matchsRevelesLe: new Date("2031-05-20T00:00:00Z"), choixFinalOuvertLe: new Date("2031-06-01T00:00:00Z"),
    choixFinalFermeLe: new Date("2031-06-07T00:00:00Z"), rendezVousLe: RDV };
  /** Né le jour du rendez-vous `annees` ans plus tôt, décalé de `jours` (+1 : anniversaire le lendemain). */
  const neLe = (annees: number, jours = 0) => {
    const d = new Date(RDV);
    d.setUTCFullYear(d.getUTCFullYear() - annees);
    d.setUTCDate(d.getUTCDate() + jours);
    return d.toISOString().slice(0, 10);
  };

  it("tranches d'âge aux bornes exactes (anniversaire le jour même ou le lendemain du rendez-vous), hors bornes rangés aux extrémités", async () => {
    const e = await creerEditionCloves(db, CALENDRIER_FIXE); // 25–45 ans
    const femmes = [neLe(24), neLe(25), neLe(30, 1), neLe(30), neLe(35, 1), neLe(35)]; // 24, 25, 29, 30, 34, 35
    const hommes = [neLe(40, 1), neLe(40), neLe(45), neLe(46)]; // 39, 40, 45, 46
    for (const dateNaissance of femmes) await inscrit(e.id, { dateNaissance });
    for (const dateNaissance of hommes) await inscrit(e.id, { genre: "homme", dateNaissance });
    const stats = await statistiquesProfils(e.id);
    expect(stats.genres).toEqual({ femmes: 6, hommes: 4, total: 10 });
    expect(stats.ages).toEqual([
      { tranche: "25–29 ans", femmes: 3, hommes: 0 },
      { tranche: "30–34 ans", femmes: 2, hommes: 0 },
      { tranche: "35–39 ans", femmes: 1, hommes: 1 },
      { tranche: "40–45 ans", femmes: 0, hommes: 3 },
    ]);
  });

  it.each<[number, number, string[]]>([
    [25, 27, ["25–27 ans"]],
    [25, 29, ["25–29 ans"]],
    [25, 34, ["25–29 ans", "30–34 ans"]],
    [25, 33, ["25–33 ans"]],
    [18, 30, ["18–22 ans", "23–30 ans"]],
  ])("bornes %i–%i : tranches %j, toutes listées même vides", async (ageMin, ageMax, tranches) => {
    const e = await creerEditionCloves(db, { ...CALENDRIER_FIXE, ageMin, ageMax });
    await inscrit(e.id, { dateNaissance: neLe(ageMax) });
    const stats = await statistiquesProfils(e.id);
    expect(stats.ages.map((a) => a.tranche)).toEqual(tranches);
    expect(stats.ages[stats.ages.length - 1]).toMatchObject({ femmes: 1 });
  });

  it("intérêts : doublons comptés une fois, valeurs hors liste ou piégées ignorées, confirmés de l'édition seulement", async () => {
    const e = await creerEditionCloves(db, CALENDRIER_FIXE);
    const autre = await creerEditionCloves(db, { ...CALENDRIER_FIXE, statut: "archivee" });
    await inscrit(e.id, { dateNaissance: neLe(30), interets: ["Danse", "Danse", "Sport"] });
    await inscrit(e.id, { dateNaissance: neLe(30), interets: ["danse", "<script>alert(1)</script>", "Mode"] });
    await inscrit(e.id, { genre: "homme", dateNaissance: neLe(30), interets: ["Sport", "Cinéma", "Lecture"] });
    await inscrit(e.id, { genre: "homme", statut: "exclu", dateNaissance: neLe(30), interets: ["Spiritualité"] });
    await inscrit(e.id, { statut: "valide", identifiant: null, dateNaissance: neLe(30), interets: ["Mode"] });
    await inscrit(e.id, { statut: "annule", dateNaissance: neLe(30), interets: ["Mode"] });
    await inscrit(e.id, { dateNaissance: null, interets: ["Nature"] }); // purgée : ignorée partout
    await inscrit(autre.id, { dateNaissance: neLe(30), interets: ["Mode", "Mode"] });
    const stats = await statistiquesProfils(e.id);
    expect(stats.genres).toEqual({ femmes: 2, hommes: 1, total: 3 });
    expect(stats.interets).toEqual([
      { interet: "Sport", femmes: 1, hommes: 1, total: 2 },
      { interet: "Danse", femmes: 1, hommes: 0, total: 1 },
      { interet: "Cinéma", femmes: 0, hommes: 1, total: 1 },
      { interet: "Lecture", femmes: 0, hommes: 1, total: 1 },
      { interet: "Mode", femmes: 1, hommes: 0, total: 1 },
      ...["Nature", "Voyages", "Culture", "Musique", "Gastronomie", "Entrepreneuriat", "Spiritualité"].map((interet) => ({
        interet, femmes: 0, hommes: 0, total: 0,
      })),
    ]);
    expect(stats.interets.map((i) => i.interet).sort()).toEqual([...INTERETS_CLOVES].sort());

    await connecterAdmin();
    const page = await rendrePage("profils et préférences", { edition: String(e.id) });
    expect(page).toContain("2 femmes · 1 homme · 3 au total");
    expect(page).toMatch(/>Sport<\/td><td[^>]*>1<\/td><td[^>]*>1<\/td><td[^>]*>2</);
    expect(page).not.toContain("alert(1)");
  });
});

describe("présentations et textes piégés : échappés partout", () => {
  const PIEGE = `<script>alert("x")</script><img src=x onerror=alert(1)>`;
  // Les charges injectées, telles quelles : les icônes lucide (<svg>), le logo des e-mails (<img>) et le script de
  // React qui rejoue les formulaires envoyés avant l'hydratation (<script>) sont légitimes.
  const BALISES_ACTIVES = /<script>alert|<\/script><img|<img src=x|<svg onload|<iframe\b/i;

  it("page Inscriptions : prénom, nom, e-mail, présentation et motif de refus piégés restent du texte", async () => {
    const e = await creerEditionCloves(db, EN_SELECTION);
    await inscrit(e.id, {
      prenom: `"><svg onload=alert(1)>`,
      nom: "</li><iframe src=//pirate.example>",
      email: `x"onmouseover="alert(1)@example.com`,
      presentation: PIEGE,
    });
    await inscrit(e.id, { statut: "refuse", identifiant: null, motifRefus: PIEGE, presentation: "Rien à signaler." });
    await connecterAdmin();
    const page = await rendrePage("inscriptions");
    expect(page).not.toMatch(BALISES_ACTIVES);
    expect(page).not.toContain(`x"onmouseover`);
    expect(page).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(page).toContain("&lt;/li&gt;&lt;iframe");
  });

  it("titre d'édition piégé : échappé dans le sélecteur et les pages Profils, Matching et Tableau de bord", async () => {
    const e = await creerEditionCloves(db, { ...EN_ECHANGES, titre: `</option><script>alert(1)</script>` });
    await creerEditionCloves(db, { ...EN_ECHANGES, statut: "archivee", titre: `"><img src=x onerror=alert(2)>` });
    await inscrit(e.id);
    await connecterAdmin();
    for (const nom of ["profils et préférences", "matching et sélections", "tableau de bord", "paiements"] as const) {
      const page = await rendrePage(nom);
      expect(page, nom).not.toMatch(BALISES_ACTIVES);
      expect(page, nom).toContain("&lt;/option&gt;&lt;script&gt;");
    }
  });

  it("carte « À rembourser » : identité, motif et numéro piégés restent du texte", async () => {
    const e = await creerEditionCloves(db, EN_SELECTION);
    const p = await inscrit(e.id, { prenom: PIEGE, nom: "<b>Koné</b>" });
    await paiement(p, { aRembourser: true, motifRemboursement: PIEGE, telephoneDebite: "<svg onload=alert(1)>" });
    await connecterAdmin();
    const page = await rendrePage("paiements");
    expect(page).not.toMatch(BALISES_ACTIVES);
    expect(page).not.toContain("<b>Koné</b>");
  });

  it("onglet Matchs du participant : présentation et intérêts piégés d'un match restent du texte", async () => {
    const e = await creerEditionCloves(db, EN_ECHANGES);
    const moi = await inscrit(e.id);
    const lui = await inscrit(e.id, { genre: "homme", presentation: PIEGE, interets: ["<svg onload=alert(1)>", "Sport", "Lecture"] });
    await matcher(moi, lui);
    base.participant = connecte(moi, e);
    const page = PageMatchsCloves() as ReactElement<{ children: ReactElement }>;
    const Matchs = page.props.children.type as (props: unknown) => Promise<ReactNode>;
    const rendu = html(await Matchs(page.props.children.props));
    expect(rendu).toContain(lui.identifiant!);
    expect(rendu).not.toMatch(BALISES_ACTIVES);
    expect(rendu).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(rendu).toContain("&lt;svg onload=alert(1)&gt;");
  });

  it.each(["selection", "matchs", "choix_final"] as const)("e-mail de phase %s : prénom, titre et date piégés échappés, sujet fixe", async (etape) => {
    await envoyerNotification({
      modele: "cloves-phase",
      email: "awa@example.com",
      prenom: `<img src=x onerror=alert(1)>`,
      titre: `</strong><script>alert(2)</script>`,
      etape,
      dateLimite: `"><svg onload=alert(3)>`,
    });
    const [[envoi]] = vi.mocked(envoyerEmail).mock.calls;
    expect(envoi.html).not.toMatch(BALISES_ACTIVES);
    expect(envoi.html).toContain("&#60;/strong&#62;&#60;script&#62;");
    expect(envoi.sujet).toMatch(/^CLOVES : [^<>\n]+$/);
    expect(envoi.sujet).not.toContain("alert");
  });
});
