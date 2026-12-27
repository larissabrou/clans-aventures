// Tests adverses de la phase 3 de CLOVES : profils anonymes. Qui apparaît dans profilsVisibles (confirmés de
// l'autre genre de la même édition seulement), aucune donnée d'identité dans le résultat ni dans le HTML des
// onglets Profils et Matchs (ni dans ce que reçoit le composant client), présentation masquée, ordre qui ne
// trahit ni l'inscription, ni le paiement, ni les identifiants, choix reçus invisibles, bornes exactes des
// phases, participants non confirmés, onglets de l'espace, contrôles du cœur côté serveur (entrées
// malveillantes, appels simultanés).
// Les tests marqués « BUG » échouent tant que le défaut décrit n'est pas corrigé.
import { eq } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ProfilAnonyme } from "@/lib/cloves/profils";
import { ageLe, formaterIdentifiant, ONGLET_FERME_EXCLU } from "@/lib/cloves/regles";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import { clovesEditions, clovesParticipants, clovesSelections, type StatutParticipant } from "@/lib/db/schema";
import { formaterDateHeure } from "@/lib/membres";
import { estPageSuivie } from "@/lib/suivi";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : session simulée ;
// `chemin` : adresse lue par usePathname (onglets).
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown, chemin: "/cloves/espace" }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Participant de la session simulé ; le reste du module reste réel.
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => base.participant),
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Routeur de Next.js absent de ce rendu : onglets (usePathname) et cœurs (useRouter) simulés.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => base.chemin,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

const { basculerSelection, profilsVisibles } = await import("@/lib/cloves/profils");
const { compteursMatching, matchsDe } = await import("@/lib/cloves/matchs");
const { statistiquesProfils } = await import("@/lib/cloves/statistiques");
const { basculerSelectionCloves } = await import("@/app/cloves/espace/actions");
const { default: PageProfilsCloves } = await import("@/app/cloves/espace/profils/page");
const { ProfilsCloves } = await import("@/app/cloves/espace/profils/profils-cloves");
const { default: PageMatchsCloves } = await import("@/app/cloves/espace/matchs/page");
const { default: EspaceClovesLayout } = await import("@/app/cloves/espace/layout");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

// ---------- Calendriers ----------

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_SELECTION = { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1), matchsRevelesLe: dans(10),
  choixFinalOuvertLe: dans(15), choixFinalFermeLe: dans(18), rendezVousLe: dans(25) };
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-10), matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15) };

/** Instant rond, dans une heure : les bornes exactes y sont posées, l'horloge y est figée. */
const T = Math.floor(Date.now() / 1000) * 1000 + 3_600_000;
const a = (decalage: number) => new Date(T + decalage);
/** Ouverture de la sélection à T pile. */
const SELECTION_A_T = { inscriptionsFermeesLe: a(-5 * JOUR), selectionOuverteLe: a(0), matchsRevelesLe: a(10 * JOUR),
  choixFinalOuvertLe: a(15 * JOUR), choixFinalFermeLe: a(18 * JOUR), rendezVousLe: a(25 * JOUR) };
/** Révélation des matchs à T pile. */
const MATCHS_A_T = { inscriptionsFermeesLe: a(-20 * JOUR), selectionOuverteLe: a(-10 * JOUR), matchsRevelesLe: a(0),
  choixFinalOuvertLe: a(5 * JOUR), choixFinalFermeLe: a(8 * JOUR), rendezVousLe: a(15 * JOUR) };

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

// ---------- Données ----------

let edition: EditionCloves;
/** Numéro CLV du prochain participant : CLV-001, CLV-002… dans chaque test (jamais deux fois le même). */
let numero = 0;

beforeEach(async () => {
  await viderBase(db);
  numero = 0;
  base.participant = null;
  base.chemin = "/cloves/espace";
  edition = await creerEditionCloves(db, EN_SELECTION);
});

async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
}
type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
/** Participant confirmé (femme de 30 ans par défaut) de cette édition, avec le CLV suivant. */
const inscrit = (editionId: number, valeurs: Valeurs = {}) =>
  creerParticipantCloves(db, editionId, { identifiant: formaterIdentifiant((numero += 1)), ...valeurs });
const femme = (valeurs: Valeurs = {}) => inscrit(edition.id, valeurs);
const homme = (valeurs: Valeurs = {}) => inscrit(edition.id, { genre: "homme", ...valeurs });
async function hommes(n: number, valeurs: Valeurs = {}) {
  const liste: ParticipantCloves[] = [];
  for (let i = 0; i < n; i += 1) liste.push(await homme(valeurs));
  return liste;
}
const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
const matcher = async (x: ParticipantCloves, y: ParticipantCloves) => {
  await choisir(x, y);
  await choisir(y, x);
};
const changerStatut = (p: ParticipantCloves, statut: StatutParticipant) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
const choixDe = (p: ParticipantCloves) => db.select().from(clovesSelections).where(eq(clovesSelections.auteurId, p.id));
/** Identifiants CLV, dans l'ordre de la liste. */
const identifiants = (liste: { identifiant: string | null }[]) => liste.map((p) => p.identifiant!);

/**
 * Session ouverte pour `p`, relue en base comme le fait exigerParticipant à chaque requête (statut et édition
 * du moment).
 */
async function ouvrirSession(p: ParticipantCloves) {
  const [ligne] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id));
  const [sonEdition] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, ligne.editionId));
  base.participant = { ...ligne, edition: sonEdition } satisfies ParticipantConnecte;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Homme confirmé, membre CLANS, aux coordonnées reconnaissables : `traces` liste tout ce qui ne doit jamais
 * apparaître chez un autre participant (id, fiche membre, prénom, nom, email, téléphone sous toutes ses formes,
 * numéro membre, date de naissance exacte sous toutes ses formes).
 */
async function hommeIdentifiable(editionId = edition.id) {
  const membre = await creerMembre(db, {
    prenom: "Yaozinho",
    nom: "Kouassidou",
    email: "yaozinho.kouassidou@exemple.ci",
    telephone: "2250799887766",
    numero: "CLANS-004242",
  });
  const lui = await inscrit(editionId, {
    genre: "homme",
    membreId: membre.id,
    prenom: membre.prenom,
    nom: membre.nom,
    email: membre.email,
    telephone: membre.telephone,
    dateNaissance: "1995-03-17",
    interets: ["Sport", "Lecture", "Voyages"],
    presentation: "Marcheur du dimanche, cuisinier du samedi.",
  });
  const traces = [lui.id, membre.id, "Yaozinho", "Kouassidou", membre.email, "2250799887766", "0799887766",
    "99887766", "CLANS-004242", "004242", "1995-03-17", "17/03/1995", "17 mars 1995", "1995"];
  return { lui, membre, traces };
}

// ---------- Rendu des pages ----------

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Contenu d'un onglet : le composant placé sous <Suspense>, qui lit la session et la base. */
async function contenuDe(Page: () => ReactNode): Promise<ReactNode> {
  const page = Page() as ReactElement<{ children: ReactElement }>;
  const contenu = page.props.children;
  const Composant = contenu.type as (props: unknown) => Promise<ReactNode>;
  return Composant(contenu.props);
}
const rendreProfils = async () => texte(await contenuDe(PageProfilsCloves));
const rendreMatchs = async () => texte(await contenuDe(PageMatchsCloves));

/** Propriétés de chaque élément de ce type dans l'arbre : ce que le navigateur reçoit pour un composant client. */
function proprietesDe<P>(noeud: ReactNode, type: unknown): P[] {
  if (Array.isArray(noeud)) return noeud.flatMap((n) => proprietesDe<P>(n, type));
  if (!isValidElement<{ children?: ReactNode }>(noeud)) return [];
  const ici = noeud.type === type ? [noeud.props as unknown as P] : [];
  return [...ici, ...proprietesDe<P>(noeud.props.children, type)];
}

/** En-tête de l'espace (onglets) : le composant placé sous <Suspense> dans la mise en page. */
async function rendreEnTete() {
  const mise = EspaceClovesLayout({ children: null, params: Promise.resolve({}) });
  const [attente] = (mise as ReactElement<{ children: ReactElement<{ children: ReactElement }>[] }>).props.children;
  const EnTete = attente.props.children.type as () => Promise<ReactNode>;
  return texte(await EnTete());
}

/** Balise ouvrante du bouton cœur qui porte ce libellé (aria-label), ou undefined. */
const coeur = (html: string, libelle: string) => html.match(new RegExp(`<button[^>]*aria-label="${libelle}"[^>]*>`))?.[0];
const INACTIF = 'disabled=""';

const NON_CONFIRMES = ["en_attente", "valide", "refuse", "annule", "exclu"] as const;
const PAS_OUVERTE = "La sélection des profils n’est pas ouverte en ce moment.";
const INDISPONIBLE = "Ce profil n’est plus disponible.";

// =====================================================================================================
describe("profilsVisibles : qui apparaît", () => {
  it("seuls les confirmés de l'autre genre de mon édition, jamais moi, quel que soit l'identifiant des autres", async () => {
    const moi = await femme();
    const confirmes = await hommes(2);
    // Chaque statut non confirmé, avec un CLV (un exclu ou un annulé garde le sien) : c'est le statut qui compte.
    for (const statut of NON_CONFIRMES) await homme({ statut });
    await femme();
    await femme({ statut: "exclu" });
    // Confirmé sans identifiant ou sans date de naissance (purge) : rien à montrer.
    await homme({ identifiant: null });
    await homme({ dateNaissance: null });
    // Autres éditions, y compris une seconde édition publiée en pleine sélection elle aussi.
    for (const autre of [await creerEditionCloves(db, { statut: "archivee" }), await creerEditionCloves(db, EN_SELECTION)]) {
      await inscrit(autre.id, { genre: "homme" });
    }
    const profils = await profilsVisibles(connecte(moi));
    expect(identifiants(profils).sort()).toEqual(identifiants(confirmes).sort());
    expect(identifiants(profils)).not.toContain(moi.identifiant);
  });

  it("un homme découvre les femmes confirmées, jamais les autres hommes", async () => {
    const moi = await homme();
    const elles = [await femme(), await femme()];
    await homme();
    await femme({ statut: "valide" });
    expect(identifiants(await profilsVisibles(connecte(moi))).sort())
      .toEqual(identifiants(elles).sort());
  });

  it.each(NON_CONFIRMES)("participant %s : aucun profil, même avec des choix déjà faits", async (statut) => {
    const moi = await femme();
    const [lui] = await hommes(2);
    await choisir(moi, lui);
    await changerStatut(moi, statut);
    expect(await profilsVisibles({ ...connecte(moi), statut })).toEqual([]);
  });

  it("même identifiant dans une autre édition en sélection : une seule carte, celle de mon édition, avec mon choix", async () => {
    const moi = await femme();
    const ici = await homme({ identifiant: "CLV-500", interets: ["Nature", "Danse", "Cinéma"] });
    const ailleurs = await creerEditionCloves(db, EN_SELECTION);
    const autreMoi = await inscrit(ailleurs.id);
    const labas = await inscrit(ailleurs.id, { genre: "homme", identifiant: "CLV-500", interets: ["Sport", "Mode", "Lecture"] });
    await choisir(moi, ici);
    await choisir(autreMoi, labas);
    expect(await profilsVisibles(connecte(moi))).toEqual([
      expect.objectContaining({ identifiant: "CLV-500", interets: ["Nature", "Danse", "Cinéma"], selectionne: true }),
    ]);
  });

  it("selectionne : mes choix seulement, jamais ceux d'une autre participante sur le même profil", async () => {
    const [moi, elle] = [await femme(), await femme()];
    const [x, y] = await hommes(2);
    await choisir(elle, x);
    await choisir(elle, y);
    await choisir(x, moi);
    await choisir(moi, y);
    const etat = (profils: ProfilAnonyme[]) => Object.fromEntries(profils.map((p) => [p.identifiant, p.selectionne]));
    expect(etat(await profilsVisibles(connecte(moi)))).toEqual({ [x.identifiant!]: false, [y.identifiant!]: true });
    expect(etat(await profilsVisibles(connecte(elle)))).toEqual({ [x.identifiant!]: true, [y.identifiant!]: true });
  });

  it("lectures simultanées pendant un cœur : aucune erreur, chacune ne voit que ses propres choix", async () => {
    const [moi, elle] = [await femme(), await femme()];
    const [x] = await hommes(3);
    const resultats = await Promise.all([
      profilsVisibles(connecte(moi)),
      basculerSelection(connecte(moi), x.identifiant!),
      profilsVisibles(connecte(elle)),
      profilsVisibles(connecte(moi)),
    ]);
    expect(resultats[1]).toEqual({ selectionne: true, total: 1 });
    expect((resultats[2] as ProfilAnonyme[]).every((p) => !p.selectionne)).toBe(true);
    for (const liste of [resultats[0], resultats[3]] as ProfilAnonyme[][]) expect(liste).toHaveLength(3);
    expect((await profilsVisibles(connecte(moi))).find((p) => p.identifiant === x.identifiant)?.selectionne).toBe(true);
  });
});

// =====================================================================================================
describe("vue anonyme : aucune donnée d'identité", () => {
  it("profilsVisibles : exactement identifiant, âge au rendez-vous, intérêts, présentation, selectionne", async () => {
    const moi = await femme();
    const { lui, traces } = await hommeIdentifiable();
    await choisir(moi, lui);
    const profils = await profilsVisibles(connecte(moi));
    expect(profils).toEqual([{ identifiant: lui.identifiant, age: ageLe("1995-03-17", edition.rendezVousLe),
      interets: ["Sport", "Lecture", "Voyages"], presentation: "Marcheur du dimanche, cuisinier du samedi.", selectionne: true }]);
    expect(Object.keys(profils[0]).sort()).toEqual(["age", "identifiant", "interets", "presentation", "selectionne"]);
    const json = JSON.stringify(profils);
    for (const trace of traces) expect(json).not.toContain(trace);
    expect(json).not.toMatch(UUID);
  });

  it("matchsDe : exactement la vue anonyme et l'état de la conversation", async () => {
    await changerEdition(EN_ECHANGES);
    const moi = await femme();
    const { lui, traces } = await hommeIdentifiable();
    await matcher(moi, lui);
    const matchs = await matchsDe(connecte(moi));
    expect(matchs).toHaveLength(1);
    expect(Object.keys(matchs[0]).sort()).toEqual(["age", "bloque", "identifiant", "interets", "nonLus", "presentation"]);
    const json = JSON.stringify(matchs);
    for (const trace of traces) expect(json).not.toContain(trace);
    expect(json).not.toMatch(UUID);
  });

  it("onglet Profils : ni le HTML ni les propriétés du composant client ne portent l'identité d'un autre", async () => {
    const moi = await femme();
    const { lui, traces } = await hommeIdentifiable();
    await homme();
    await choisir(moi, lui);
    await ouvrirSession(moi);
    const arbre = await contenuDe(PageProfilsCloves);
    const html = texte(arbre);
    expect(html).toContain(`${lui.identifiant} · ${ageLe("1995-03-17", edition.rendezVousLe)} ans`);
    expect(html).toContain("Marcheur du dimanche, cuisinier du samedi.");
    for (const trace of traces) expect(html).not.toContain(trace);
    expect(html).not.toMatch(UUID);
    // Données sérialisées vers le navigateur (composant client) : rien d'autre que la vue anonyme.
    const [proprietes] = proprietesDe<{ profils: ProfilAnonyme[] }>(arbre, ProfilsCloves);
    expect(proprietes.profils).toHaveLength(2);
    for (const profil of proprietes.profils) {
      expect(Object.keys(profil).sort()).toEqual(["age", "identifiant", "interets", "presentation", "selectionne"]);
    }
    const json = JSON.stringify(proprietes);
    for (const trace of traces) expect(json).not.toContain(trace);
    expect(json).not.toMatch(UUID);
  });

  it("onglet Matchs : aucune identité dans le HTML", async () => {
    await changerEdition(EN_ECHANGES);
    const moi = await femme();
    const { lui, traces } = await hommeIdentifiable();
    await matcher(moi, lui);
    await ouvrirSession(moi);
    const html = await rendreMatchs();
    expect(html).toContain(`${lui.identifiant} · ${ageLe("1995-03-17", edition.rendezVousLe)} ans`);
    for (const trace of traces) expect(html).not.toContain(trace);
    expect(html).not.toMatch(UUID);
  });

  it("l'âge est celui du rendez-vous : il ne change pas quand l'anniversaire passe pendant la sélection", async () => {
    // 30 ans à l'ouverture de la sélection, 31 au rendez-vous : un âge « d'aujourd'hui » trahirait la date exacte.
    const ouverture = a(0);
    const rendezVous = a(25 * JOUR);
    const anniversaire = new Date(T + 10 * JOUR);
    anniversaire.setUTCFullYear(anniversaire.getUTCFullYear() - 31);
    await changerEdition(SELECTION_A_T);
    const moi = await femme();
    await homme({ dateNaissance: anniversaire.toISOString().slice(0, 10) });
    const age = async (instant: Date) => aLHeure(instant, async () => (await profilsVisibles(connecte(moi)))[0].age);
    expect([await age(ouverture), await age(new Date(T + 20 * JOUR))]).toEqual([31, 31]);
    expect(ageLe(anniversaire.toISOString().slice(0, 10), rendezVous)).toBe(31);
  });

  it("présentation piégée (HTML, script) : échappée, jamais interprétée", async () => {
    const moi = await femme();
    await homme({ presentation: "</p><script>alert(1)</script><img src=x onerror=alert(2)>" });
    await ouvrirSession(moi);
    const html = await rendreProfils();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("BUG mineur : une présentation enregistrée avec une coordonnée est montrée telle quelle aux autres participants", async () => {
    // Le formulaire refuse une telle présentation, mais rien ne la masque à la lecture : une présentation acceptée
    // avant un durcissement des règles de masquage (prévu en phase 4) ou écrite hors du formulaire part telle quelle.
    const moi = await femme();
    const lui = await homme({ presentation: "Écris-moi au 07 07 07 07 07 ou sur awa.kone@gmail.com" });
    await ouvrirSession(moi);
    const coordonnees = /07 07 07 07 07|awa\.kone@gmail\.com/;
    expect(JSON.stringify(await profilsVisibles(connecte(moi)))).not.toMatch(coordonnees);
    expect(await rendreProfils()).not.toMatch(coordonnees);
    await changerEdition(EN_ECHANGES);
    await matcher(moi, lui);
    await ouvrirSession(moi);
    expect(JSON.stringify(await matchsDe(connecte(moi)))).not.toMatch(coordonnees);
    expect(await rendreMatchs()).not.toMatch(coordonnees);
  });
});

// =====================================================================================================
describe("ordre des profils", () => {
  it("ne suit ni l'inscription, ni le paiement, ni les identifiants (dans un sens ou dans l'autre)", async () => {
    const moi = await femme({ identifiant: "CLV-999" });
    const rangsPaiement = [7, 2, 11, 0, 5, 9, 1, 3, 10, 4, 8, 6];
    const depuis = Date.now() - 5 * JOUR;
    const liste: ParticipantCloves[] = [];
    // Inscrits dans cet ordre ; CLV décroissants ; paiements dans un troisième ordre.
    for (const [i, rang] of rangsPaiement.entries()) {
      liste.push(await homme({ identifiant: formaterIdentifiant(900 - i), confirmeLe: new Date(depuis + rang * 60_000) }));
    }
    const vu = identifiants(await profilsVisibles(connecte(moi)));
    const parInscription = identifiants(liste);
    const parPaiement = identifiants([...liste].sort((x, y) => x.confirmeLe!.getTime() - y.confirmeLe!.getTime()));
    const parIdentifiant = [...parInscription].sort();
    expect([...vu].sort()).toEqual(parIdentifiant);
    for (const ordre of [parInscription, parPaiement, parIdentifiant]) {
      expect(vu).not.toEqual(ordre);
      expect(vu).not.toEqual([...ordre].reverse());
    }
  });

  it("stable : le même d'une visite à l'autre, et un profil qui arrive ou part ne déplace pas les autres entre eux", async () => {
    const moi = await femme();
    const liste = await hommes(8);
    const avant = identifiants(await profilsVisibles(connecte(moi)));
    expect(identifiants(await profilsVisibles(connecte(moi)))).toEqual(avant);
    await changerStatut(liste[3], "exclu");
    const nouveau = await homme();
    const apres = identifiants(await profilsVisibles(connecte(moi)));
    expect(apres.filter((id) => id !== nouveau.identifiant)).toEqual(avant.filter((id) => id !== liste[3].identifiant));
  });

  it("pas d'avantage à être en tête : la tête de liste change d'une participante à l'autre", async () => {
    const elles: ParticipantCloves[] = [];
    for (let i = 0; i < 8; i += 1) elles.push(await femme());
    await hommes(8);
    const tetes = new Set<string>();
    for (const elle of elles) tetes.add((await profilsVisibles(connecte(elle)))[0].identifiant);
    expect(tetes.size).toBeGreaterThan(1);
  });

  it("mes choix, ceux que je reçois et ceux des autres ne changent pas l'ordre", async () => {
    const [moi, elle] = [await femme(), await femme()];
    const liste = await hommes(6);
    const avant = identifiants(await profilsVisibles(connecte(moi)));
    await choisir(moi, liste[4]);
    await choisir(liste[2], moi);
    await choisir(elle, liste[0]);
    await basculerSelection(connecte(moi), liste[5].identifiant!);
    expect(identifiants(await profilsVisibles(connecte(moi)))).toEqual(avant);
  });
});

// =====================================================================================================
describe("choix reçus : invisibles", () => {
  it.each([["pendant la sélection", EN_SELECTION], ["après la révélation des matchs", EN_ECHANGES]])(
    "%s : un choix reçu sans réciprocité ne change pas un octet des onglets Profils et Matchs",
    async (_, calendrier) => {
      await changerEdition(calendrier);
      const moi = await femme();
      const [x, y] = await hommes(3);
      await choisir(moi, y);
      await ouvrirSession(moi);
      const [profilsAvant, matchsAvant] = [await rendreProfils(), await rendreMatchs()];
      await choisir(x, moi);
      await ouvrirSession(moi);
      expect(await rendreProfils()).toBe(profilsAvant);
      expect(await rendreMatchs()).toBe(matchsAvant);
      expect(await matchsDe(connecte(moi))).toEqual([]);
    },
  );

  it("les choix d'une autre participante ne changent rien à mes onglets", async () => {
    const [moi, elle] = [await femme(), await femme()];
    const [x] = await hommes(2);
    await ouvrirSession(moi);
    const avant = await rendreProfils();
    await choisir(elle, x);
    await choisir(x, elle);
    expect(await rendreProfils()).toBe(avant);
  });
});

// =====================================================================================================
describe("bornes exactes des phases", () => {
  it("profils : aucun une milliseconde avant l'ouverture de la sélection, tous à l'ouverture pile", async () => {
    await changerEdition(SELECTION_A_T);
    const moi = await femme();
    await hommes(2);
    expect(await aLHeure(a(-1), () => profilsVisibles(connecte(moi)))).toEqual([]);
    expect(await aLHeure(a(0), () => profilsVisibles(connecte(moi)))).toHaveLength(2);
  });

  it("onglet Profils : date d'ouverture juste avant, cœurs actifs à l'ouverture pile", async () => {
    await changerEdition(SELECTION_A_T);
    const moi = await femme();
    const [lui] = await hommes(1);
    await ouvrirSession(moi);
    const avant = await aLHeure(a(-1), rendreProfils);
    expect(avant).toContain(`La sélection des profils ouvrira le ${formaterDateHeure(a(0))}.`);
    expect(avant).not.toContain("CLV-");
    const pile = await aLHeure(a(0), rendreProfils);
    expect(coeur(pile, `Choisir ${lui.identifiant}`)).not.toContain(INACTIF);
  });

  it("onglet Profils : cœurs actifs une milliseconde avant la révélation, figés à la révélation pile", async () => {
    await changerEdition(MATCHS_A_T);
    const moi = await femme();
    const [lui] = await hommes(1);
    await ouvrirSession(moi);
    expect(coeur(await aLHeure(a(-1), rendreProfils), `Choisir ${lui.identifiant}`)).not.toContain(INACTIF);
    const pile = await aLHeure(a(0), rendreProfils);
    expect(pile).toContain("La sélection est terminée : tes choix sont figés.");
    expect(coeur(pile, `Choisir ${lui.identifiant}`)).toContain(INACTIF);
  });

  it("cœur : refusé avant l'ouverture pile, accepté à l'ouverture pile", async () => {
    await changerEdition(SELECTION_A_T);
    const [moi, lui] = [await femme(), await homme()];
    await expect(aLHeure(a(-1), () => basculerSelection(connecte(moi), lui.identifiant!))).rejects.toThrow(PAS_OUVERTE);
    expect(await aLHeure(a(0), () => basculerSelection(connecte(moi), lui.identifiant!))).toEqual({ selectionne: true, total: 1 });
  });

  it("cœur : accepté une milliseconde avant la révélation, refusé à la révélation pile (choix figés)", async () => {
    await changerEdition(MATCHS_A_T);
    const [moi, lui, autre] = [await femme(), await homme(), await homme()];
    expect(await aLHeure(a(-1), () => basculerSelection(connecte(moi), lui.identifiant!))).toEqual({ selectionne: true, total: 1 });
    for (const cible of [lui, autre]) {
      await expect(aLHeure(a(0), () => basculerSelection(connecte(moi), cible.identifiant!))).rejects.toThrow(PAS_OUVERTE);
    }
    expect(await choixDe(moi)).toHaveLength(1);
  });

  it("matchs : aucun une milliseconde avant la révélation, visibles à la révélation pile (fonction et onglet)", async () => {
    await changerEdition(MATCHS_A_T);
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    await ouvrirSession(moi);
    expect(await aLHeure(a(-1), () => matchsDe(connecte(moi)))).toEqual([]);
    const avant = await aLHeure(a(-1), rendreMatchs);
    expect(avant).toContain(`Les matchs seront révélés le ${formaterDateHeure(a(0))}.`);
    expect(avant).not.toContain(lui.identifiant!);
    expect(identifiants(await aLHeure(a(0), () => matchsDe(connecte(moi))))).toEqual([lui.identifiant]);
    expect(await aLHeure(a(0), rendreMatchs)).toContain("Affinité réciproque");
  });

  it.each(["brouillon", "archivee"] as const)("édition %s aux dates de sélection : cœur refusé, cœurs inactifs", async (statut) => {
    await changerEdition({ statut });
    const [moi, lui] = [await femme(), await homme()];
    await expect(basculerSelection(connecte(moi), lui.identifiant!)).rejects.toThrow(PAS_OUVERTE);
    await ouvrirSession(moi);
    expect(coeur(await rendreProfils(), `Choisir ${lui.identifiant}`)).toContain(INACTIF);
    expect(await choixDe(moi)).toEqual([]);
  });
});

// =====================================================================================================
describe("participants non confirmés : accès refusé côté serveur", () => {
  it.each(NON_CONFIRMES)("%s : onglets Profils et Matchs fermés, aucun CLV d'un autre", async (statut) => {
    const moi = await femme({ statut });
    const [lui] = await hommes(2);
    await matcher(moi, lui);
    await ouvrirSession(moi);
    // Revue UX : un exclu lit que sa participation est interrompue, pas qu'il attend une confirmation.
    const exclu = statut === "exclu";
    const profils = await rendreProfils();
    expect(profils).toContain(
      exclu ? ONGLET_FERME_EXCLU : "Les profils s’ouvrent aux participants dont la participation est confirmée.",
    );
    expect(profils).not.toContain("CLV-");
    await changerEdition(EN_ECHANGES);
    await ouvrirSession(moi);
    const matchs = await rendreMatchs();
    expect(matchs).toContain(
      exclu ? ONGLET_FERME_EXCLU : "Les matchs concernent les participants dont la participation est confirmée.",
    );
    expect(matchs).not.toContain("CLV-");
  });

  it.each(NON_CONFIRMES)("%s : cœur refusé par la Server Function, rien n'est enregistré", async (statut) => {
    const moi = await femme({ statut });
    const lui = await homme();
    await ouvrirSession(moi);
    expect(await basculerSelectionCloves(lui.identifiant!))
      .toEqual({ ok: false, message: "Ta participation doit être confirmée pour choisir des profils." });
    expect(await choixDe(moi)).toEqual([]);
  });

  it("exclu après l'ouverture de sa session (objet périmé) : matchsDe relit son statut et ne montre rien", async () => {
    await changerEdition(EN_ECHANGES);
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    const session = connecte(moi);
    await changerStatut(moi, "exclu");
    expect(await matchsDe(session)).toEqual([]);
  });
});

// =====================================================================================================
describe("onglets de l'espace", () => {
  const lien = (html: string, href: string) => new RegExp(`<a[^>]*href="${href}"`).test(html);
  // Onglet inactif : libellé suivi de sa raison, lue par les lecteurs d'écran (« (Accès fermé) »…).
  const inactif = (html: string, libelle: string) =>
    new RegExp(`<span aria-disabled="true"[^>]*>${libelle}<span class="sr-only"> \\([^)]+\\)</span></span>`).test(html);

  it("participant confirmé : Profils, Matchs et Final ouverts", async () => {
    await ouvrirSession(await femme());
    const html = await rendreEnTete();
    expect(lien(html, "/cloves/espace/profils")).toBe(true);
    expect(lien(html, "/cloves/espace/matchs")).toBe(true);
    expect(inactif(html, "Final")).toBe(false);
    expect(lien(html, "/cloves/espace/final")).toBe(true);
  });

  it.each(["en_attente", "valide", "exclu"] as const)("participant %s : Profils, Matchs et Final inactifs", async (statut) => {
    await ouvrirSession(await femme({ statut, identifiant: statut === "exclu" ? "CLV-777" : null }));
    const html = await rendreEnTete();
    for (const libelle of ["Profils", "Matchs", "Final"]) expect(inactif(html, libelle)).toBe(true);
    for (const href of ["/cloves/espace/profils", "/cloves/espace/matchs", "/cloves/espace/final"]) expect(lien(html, href)).toBe(false);
    // La raison ne promet rien à un exclu.
    expect(html).toContain(statut === "exclu" ? "(Accès fermé)" : "(Disponible une fois ta participation confirmée)");
    expect(html).not.toContain("Bientôt disponible");
  });

  it("onglet actif : Profils sur sa page, Matchs sur une conversation, jamais Accueil en dessous", async () => {
    await ouvrirSession(await femme());
    // Liens marqués aria-current="page", quel que soit l'ordre des attributs.
    const actif = (html: string) =>
      [...html.matchAll(/<a\b[^>]*>/g)]
        .map(([balise]) => balise)
        .filter((balise) => balise.includes('aria-current="page"'))
        .map((balise) => balise.match(/href="([^"]+)"/)?.[1]);
    base.chemin = "/cloves/espace/profils";
    expect(actif(await rendreEnTete())).toEqual(["/cloves/espace/profils"]);
    base.chemin = "/cloves/espace/matchs/CLV-001";
    expect(actif(await rendreEnTete())).toEqual(["/cloves/espace/matchs"]);
    base.chemin = "/cloves/espace/profilsX";
    expect(actif(await rendreEnTete())).toEqual([]);
  });

  it("Profils et Matchs ne sont jamais suivis (pixel Meta, GTM), sous-pages comprises", () => {
    for (const chemin of ["/cloves/espace/profils", "/cloves/espace/matchs", "/cloves/espace/matchs/CLV-001"]) {
      expect(estPageSuivie(chemin)).toBe(false);
    }
  });
});

// =====================================================================================================
describe("cœur : contrôles côté serveur", () => {
  it.each([
    ["injection SQL", "CLV-001' OR '1'='1"],
    ["joker LIKE %", "CLV-%"],
    ["jokers LIKE _", "CLV-___"],
    ["minuscules", "clv-001"],
    ["espace devant", " CLV-001"],
    ["espace derrière", "CLV-001 "],
    ["retour à la ligne", "CLV-001\n"],
    ["quatre chiffres", "CLV-0001"],
    ["chiffres arabes", "CLV-٠٠١"],
    ["chaîne vide", ""],
    ["nombre", 1],
    ["null", null],
    ["tableau", ["CLV-001"]],
    ["objet qui se déguise", { toString: () => "CLV-001" }],
  ])("Server Function, %s : refusé, rien n'est enregistré", async (_, identifiant) => {
    const lui = await homme(); // CLV-001 : la cible que viserait une valeur mal filtrée
    const moi = await femme();
    expect(lui.identifiant).toBe("CLV-001");
    await ouvrirSession(moi);
    expect(await basculerSelectionCloves(identifiant as string)).toEqual({ ok: false, message: INDISPONIBLE });
    expect(await choixDe(moi)).toEqual([]);
  });

  it.each(["CLV-001' OR '1'='1", "CLV-%", "CLV-___", "clv-001", "CLV-001 "])(
    "fonction du domaine, « %s » : refusé, aucun profil visé par approximation",
    async (identifiant) => {
      await homme();
      const moi = await femme();
      await expect(basculerSelection(connecte(moi), identifiant)).rejects.toThrow(INDISPONIBLE);
      expect(await choixDe(moi)).toEqual([]);
    },
  );

  it("mon propre identifiant, celui d'une femme ou d'un exclu : refusé", async () => {
    const moi = await femme();
    const elle = await femme();
    const exclu = await homme({ statut: "exclu" });
    for (const cible of [moi, elle, exclu]) {
      await expect(basculerSelection(connecte(moi), cible.identifiant!)).rejects.toThrow(INDISPONIBLE);
    }
    expect(await choixDe(moi)).toEqual([]);
  });

  it("le participant vient toujours de la session : la Server Function choisit en son nom", async () => {
    const [elle, moi] = [await femme(), await femme()];
    const lui = await homme();
    await ouvrirSession(moi);
    expect(await basculerSelectionCloves(lui.identifiant!)).toEqual({ ok: true, selectionne: true, total: 1 });
    expect(await choixDe(elle)).toEqual([]);
    expect((await choixDe(moi)).map((c) => c.cibleId)).toEqual([lui.id]);
  });

  it("deux cœurs simultanés sur le même profil : jamais de doublon, l'état final est celui de la dernière réponse", async () => {
    const [moi, lui] = [await femme(), await homme()];
    const resultats = await Promise.all([
      basculerSelection(connecte(moi), lui.identifiant!),
      basculerSelection(connecte(moi), lui.identifiant!),
    ]);
    expect(resultats.map((r) => r.selectionne).sort()).toEqual([false, true]);
    expect(await choixDe(moi)).toEqual([]);
    expect((await profilsVisibles(connecte(moi)))[0].selectionne).toBe(false);
  });
});

// =====================================================================================================
describe("vers l'administration : des agrégats seulement", () => {
  it("statistiques des profils et compteurs du matching : aucun identifiant, aucune identité", async () => {
    await changerEdition(EN_ECHANGES);
    const moi = await femme();
    const { lui, traces } = await hommeIdentifiable();
    await matcher(moi, lui);
    const json = JSON.stringify([await statistiquesProfils(edition.id), await compteursMatching(edition.id)]);
    for (const trace of [...traces, lui.identifiant!, moi.identifiant!, moi.email, moi.telephone, "Koné"]) {
      expect(json).not.toContain(trace);
    }
    expect(json).not.toMatch(UUID);
    expect(json).not.toMatch(/CLV-/);
  });
});
