// Tests adverses de la phase 5 de CLOVES, angle 1 : choix final, duos et résultat. Choix seulement en phase de
// choix final et seulement parmi ses matchs confirmés non bloqués (CLV deviné, soi-même, non-match, exclu,
// annulé, bloqué, CLV malformé ou piégé, autre édition), changement d'avis jusqu'à la fermeture puis refus,
// bornes exactes du calendrier, choix simultanés, choix en cours au moment de la fermeture ; duos = choix
// réciproques entre confirmés sans blocage, figés une seule fois (tâche, première lecture, lectures
// simultanées), une exclusion ou un blocage ultérieur ne les change pas ; onglet Final juste après la
// fermeture, avant la tâche périodique (vrai résultat, jamais un « pas de duo » provisoire), identité jamais
// révélée en ligne (seulement le CLV), lieu et heure aux seuls confirmés, message bienveillant sans duo ; vue
// admin du jour J fermée avant la fermeture, à la milliseconde près.
// Les tests marqués « BUG » échouent tant que le défaut décrit n'est pas corrigé.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { formaterIdentifiant, ONGLET_FERME_EXCLU } from "@/lib/cloves/regles";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesParticipants,
  clovesSelections,
  clovesTachesFaites,
  type StatutParticipant,
} from "@/lib/db/schema";
import type { TacheNotification } from "@/lib/jobs";
import { formaterDateHeure } from "@/lib/membres";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : session simulée.
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails simulée (tâche périodique, exclusion).
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
// Participant de la session simulé (sans session : la redirection de exigerParticipant) ; le reste du module
// reste réel.
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => {
    if (!base.participant) throw new Error("redirect:/cloves/connexion");
    return base.participant;
  }),
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Le choix final (composant client) lit le routeur de Next.js, absent de ce rendu : routeur simulé.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

const { programmerNotification } = await import("@/lib/jobs");
const { choisirFinal, figerDuos, rendezVousAdmin, resultatFinal } = await import("@/lib/cloves/final");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { bloquer } = await import("@/lib/cloves/messagerie");
const { exclureParIdentifiant } = await import("@/lib/cloves/participants");
const { choisirFinalCloves } = await import("@/app/cloves/espace/actions");
const { default: PageFinalCloves } = await import("@/app/cloves/espace/final/page");
const { ChoixFinalCloves } = await import("@/app/cloves/espace/final/choix-final");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const PAS_OUVERT = "Le choix final n’est pas ouvert en ce moment.";
const INDISPONIBLE = "Ce match n’est plus disponible pour le choix final.";
const NON_CONFIRME = "Ta participation doit être confirmée pour faire ton choix final.";
const PAS_DE_DUO =
  "Pas de duo cette fois-ci, et ce n’est pas une fin : tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas.";

// ---------- Calendriers ----------

const JOUR = 86_400_000;
const MINUTE = 60_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-5),
  choixFinalOuvertLe: dans(2), choixFinalFermeLe: dans(5), rendezVousLe: dans(12) };
const EN_CHOIX_FINAL = { inscriptionsFermeesLe: dans(-25), selectionOuverteLe: dans(-20), matchsRevelesLe: dans(-10),
  choixFinalOuvertLe: dans(-1), choixFinalFermeLe: dans(2), rendezVousLe: dans(9) };
/**
 * Choix final fermé il y a une minute, rendez-vous dans 6 jours : la tâche périodique (toutes les 15 min) n'est
 * pas encore passée. Calculé à l'appel (l'heure avance pendant la suite de tests).
 */
const justeFerme = () => ({ inscriptionsFermeesLe: dans(-30), selectionOuverteLe: dans(-25), matchsRevelesLe: dans(-15),
  choixFinalOuvertLe: dans(-5), choixFinalFermeLe: new Date(Date.now() - MINUTE), rendezVousLe: dans(6) });

/** Instant rond, dans une heure : les bornes exactes y sont posées, l'horloge y est figée. */
const T = Math.floor(Date.now() / 1000) * 1000 + 3_600_000;
const a = (decalage: number) => new Date(T + decalage);
/** Ouverture du choix final à T pile. */
const OUVERTURE_A_T = { inscriptionsFermeesLe: a(-30 * JOUR), selectionOuverteLe: a(-25 * JOUR),
  matchsRevelesLe: a(-10 * JOUR), choixFinalOuvertLe: a(0), choixFinalFermeLe: a(3 * JOUR), rendezVousLe: a(10 * JOUR) };
/** Fermeture du choix final à T pile. */
const FERMETURE_A_T = { inscriptionsFermeesLe: a(-30 * JOUR), selectionOuverteLe: a(-25 * JOUR),
  matchsRevelesLe: a(-10 * JOUR), choixFinalOuvertLe: a(-3 * JOUR), choixFinalFermeLe: a(0), rendezVousLe: a(7 * JOUR) };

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
/** Numéro CLV du prochain participant : CLV-001, CLV-002… dans chaque test. */
let numero = 0;

beforeEach(async () => {
  await viderBase(db);
  numero = 0;
  base.participant = null;
  vi.mocked(programmerNotification).mockReset();
  edition = await creerEditionCloves(db, EN_CHOIX_FINAL);
});

async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
}
type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
/** Participant confirmé (femme de 30 ans par défaut) de l'édition, avec le CLV suivant. */
const inscrit = (editionId: number, valeurs: Valeurs = {}) =>
  creerParticipantCloves(db, editionId, { identifiant: formaterIdentifiant((numero += 1)), ...valeurs });
const femme = (valeurs: Valeurs = {}) => inscrit(edition.id, valeurs);
const homme = (valeurs: Valeurs = {}) => inscrit(edition.id, { genre: "homme", ...valeurs });
/** Session du participant : l'édition telle qu'elle est lue maintenant. */
const connecte = (p: ParticipantCloves, e: EditionCloves = edition): ParticipantConnecte => ({ ...p, edition: e });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
const matcher = async (x: ParticipantCloves, y: ParticipantCloves) => {
  await choisir(x, y);
  await choisir(y, x);
};
const bloquerEnBase = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesBlocages).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
/** Choix final inséré directement (hors des règles de choisirFinal). */
const choixFinal = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesChoixFinaux).values({ participantId: auteur.id, editionId: auteur.editionId, cibleId: cible.id });
const choixReciproques = async (x: ParticipantCloves, y: ParticipantCloves) => {
  await choixFinal(x, y);
  await choixFinal(y, x);
};
const changerStatut = (p: ParticipantCloves, statut: StatutParticipant) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
const tousLesChoix = () => db.select().from(clovesChoixFinaux);
const duos = () => db.select().from(clovesDuos);
const duosDe = (editionId: number) => db.select().from(clovesDuos).where(eq(clovesDuos.editionId, editionId));
/** Marques « duos figés » posées (toutes éditions). */
const marques = () =>
  db.select({ editionId: clovesTachesFaites.editionId }).from(clovesTachesFaites).where(eq(clovesTachesFaites.cle, "duos_figes"));
/** Identité réelle d'un participant : rien de tout cela ne doit atteindre un autre participant. */
const identite = (p: ParticipantCloves) => [p.id, p.prenom, p.nom, p.email, p.telephone, p.dateNaissance!];
/** Valeurs distinctes pour l'identité d'un participant, repérables dans un HTML ou un JSON. */
const IDENTITE_YAO = { prenom: "Yaoyao", nom: "Kouassidou", email: "yao.kouassidou@example.com", telephone: "2250799887766" };
const IDENTITE_AMA = { prenom: "Amandine", nom: "Yapobi", email: "amandine.yapobi@example.com", telephone: "2250711223344" };

const envois = <M extends TacheNotification["modele"]>(modele: M) =>
  vi
    .mocked(programmerNotification)
    .mock.calls.map(([t]) => t)
    .filter((t): t is Extract<TacheNotification, { modele: M }> => t.modele === modele);

// ---------- Onglet Final ----------

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");
/** Arbre de l'onglet Final : le composant placé sous <Suspense>, qui lit la session et la base. */
async function arbreFinal(): Promise<ReactNode> {
  const page = PageFinalCloves() as ReactElement<{ children: ReactElement }>;
  const contenu = page.props.children;
  const Final = contenu.type as (props: unknown) => Promise<ReactNode>;
  return Final(contenu.props);
}
const rendreFinal = async () => texte(await arbreFinal());
/** Éléments d'un arbre React de ce type (sans les exécuter). */
function elementsDe(noeud: ReactNode, type: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(noeud)) return noeud.flatMap((enfant: ReactNode) => elementsDe(enfant, type));
  if (!isValidElement<{ children?: ReactNode }>(noeud)) return [];
  return [...(noeud.type === type ? [noeud as ReactElement<Record<string, unknown>>] : []), ...elementsDe(noeud.props.children, type)];
}

// =====================================================================================================
// choisirFinal
// =====================================================================================================

describe("choisirFinal : seulement parmi ses matchs disponibles", () => {
  it("deviner un CLV : toute cible hors de ses matchs disponibles reçoit le même refus, rien n'est enregistré", async () => {
    const moi = await femme();
    const match = await homme(); // le seul choix possible
    const [jeLaiChoisi, ilMaChoisie, exclu, annule, bloqueParMoi, ilMaBloquee, valide] = [
      await homme(), await homme(), await homme(), await homme(), await homme(), await homme(), await homme(),
    ];
    const autreFemme = await femme();
    await matcher(moi, match);
    await choisir(moi, jeLaiChoisi);
    await choisir(ilMaChoisie, moi);
    for (const h of [exclu, annule, bloqueParMoi, ilMaBloquee, valide]) await matcher(moi, h);
    await changerStatut(exclu, "exclu");
    await changerStatut(annule, "annule");
    await changerStatut(valide, "valide");
    await bloquerEnBase(moi, bloqueParMoi);
    await bloquerEnBase(ilMaBloquee, moi);
    // CLV d'une autre édition, où il a matché : jamais visé depuis l'édition de `moi`.
    const autre = await creerEditionCloves(db, { statut: "archivee", ...EN_CHOIX_FINAL });
    const ailleurs = await inscrit(autre.id, { genre: "homme" });
    const moiAilleurs = await inscrit(autre.id);
    await matcher(moiAilleurs, ailleurs);

    const cibles = [
      jeLaiChoisi.identifiant!, ilMaChoisie.identifiant!, exclu.identifiant!, annule.identifiant!,
      bloqueParMoi.identifiant!, ilMaBloquee.identifiant!, valide.identifiant!, autreFemme.identifiant!,
      ailleurs.identifiant!, moi.identifiant!, "CLV-999", "", "CLV-000",
      // Variantes piégées du CLV d'un vrai match : jamais lues comme lui.
      match.identifiant!.toLowerCase(), ` ${match.identifiant}`, `${match.identifiant} `, `${match.identifiant}\n`,
      `${match.identifiant}' OR '1'='1`, `${match.identifiant}%`, "CLV-00_", "CLV-%",
    ];
    for (const cible of cibles) {
      await expect(choisirFinal(connecte(moi), cible), `cible ${JSON.stringify(cible)}`).rejects.toThrow(INDISPONIBLE);
    }
    expect(await tousLesChoix()).toEqual([]);

    // Le vrai match, lui, se choisit : les refus ci-dessus ne viennent pas d'une autre cause.
    await choisirFinal(connecte(moi), match.identifiant!);
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: match.id }]);
  });

  it.each(["en_attente", "valide", "exclu", "annule", "refuse"] as const)(
    "session encore « confirmée » mais participation %s en base : refusé, rien n'est enregistré",
    async (statut) => {
      const [moi, lui] = [await femme(), await homme()];
      await matcher(moi, lui);
      const session = connecte(moi);
      await changerStatut(moi, statut);
      await expect(choisirFinal(session, lui.identifiant!)).rejects.toThrow(NON_CONFIRME);
      expect(await tousLesChoix()).toEqual([]);
    },
  );

  it("changer d'avis jusqu'à la fermeture : un seul choix, le dernier, et sa date de modification avance", async () => {
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await choisirFinal(connecte(moi), b.identifiant!);
    await choisirFinal(connecte(moi), c.identifiant!);
    // Date de modification ramenée loin dans le passé : le choix suivant doit la remettre à l'heure.
    const ancienne = new Date("2020-01-01T00:00:00Z");
    await db.update(clovesChoixFinaux).set({ modifieLe: ancienne }).where(eq(clovesChoixFinaux.participantId, moi.id));
    await choisirFinal(connecte(moi), b.identifiant!);
    const lignes = await tousLesChoix();
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({ participantId: moi.id, editionId: edition.id, cibleId: b.id });
    expect(lignes[0].modifieLe.getTime()).toBeGreaterThan(ancienne.getTime());
    // Re-choisir le même match ne crée rien de plus.
    await choisirFinal(connecte(moi), b.identifiant!);
    expect(await tousLesChoix()).toHaveLength(1);
  });

  it("après la fermeture : changement d'avis refusé, le choix enregistré reste intact", async () => {
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await choisirFinal(connecte(moi), b.identifiant!);
    const [avant] = await tousLesChoix();
    await changerEdition(justeFerme());
    await expect(choisirFinal(connecte(moi), c.identifiant!)).rejects.toThrow(PAS_OUVERT);
    expect(await tousLesChoix()).toEqual([avant]);
  });

  it("bornes exactes : refusé 1 ms avant l'ouverture, accepté à l'ouverture pile", async () => {
    await changerEdition(OUVERTURE_A_T);
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    await aLHeure(a(-1), () => expect(choisirFinal(connecte(moi), lui.identifiant!)).rejects.toThrow(PAS_OUVERT));
    expect(await tousLesChoix()).toEqual([]);
    await aLHeure(a(0), () => choisirFinal(connecte(moi), lui.identifiant!));
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: lui.id }]);
  });

  it("bornes exactes : accepté 1 ms avant la fermeture, refusé à la fermeture pile", async () => {
    await changerEdition(FERMETURE_A_T);
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await aLHeure(a(-1), () => choisirFinal(connecte(moi), b.identifiant!));
    await aLHeure(a(0), () => expect(choisirFinal(connecte(moi), c.identifiant!)).rejects.toThrow(PAS_OUVERT));
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: b.id }]);
  });

  it("choix lancé 1 ms avant la fermeture, enregistré après : refusé (phase relue sous verrou), et pas de duo", async () => {
    await changerEdition(FERMETURE_A_T);
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    await choixFinal(lui, moi);
    await aLHeure(a(-1), async () => {
      const enCours = choisirFinal(connecte(moi), lui.identifiant!);
      // La fermeture passe pendant les contrôles faits avant la transaction.
      vi.setSystemTime(a(0));
      await expect(enCours).rejects.toThrow(PAS_OUVERT);
      expect(await figerDuos(edition.id)).toBe(0);
    });
    expect(await tousLesChoix()).toMatchObject([{ participantId: lui.id, cibleId: moi.id }]);
    expect(await duos()).toEqual([]);
  });

  it("choix enregistré 1 ms avant la fermeture : compté au figement", async () => {
    await changerEdition(FERMETURE_A_T);
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    await choixFinal(lui, moi);
    await aLHeure(a(-1), () => choisirFinal(connecte(moi), lui.identifiant!));
    await aLHeure(a(0), async () => expect(await figerDuos(edition.id)).toBe(1));
    expect(await duos()).toMatchObject([{ femmeId: moi.id, hommeId: lui.id }]);
  });

  it.each([["archivée", "archivee"], ["en brouillon", "brouillon"]] as const)(
    "édition %s aux dates du choix final : refusé, même avec une session qui la croit publiée",
    async (_, statut) => {
      const [moi, lui] = [await femme(), await homme()];
      await matcher(moi, lui);
      const session = connecte(moi); // lue publiée
      await changerEdition({ statut });
      await expect(choisirFinal(session, lui.identifiant!)).rejects.toThrow(PAS_OUVERT);
      await expect(choisirFinal(connecte(moi), lui.identifiant!)).rejects.toThrow(PAS_OUVERT);
      expect(await tousLesChoix()).toEqual([]);
    },
  );

  it("deux choix simultanés du même participant (double clic sur deux cartes) : un seul choix, l'un des deux", async () => {
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    const resultats = await Promise.allSettled([
      choisirFinal(connecte(moi), b.identifiant!),
      choisirFinal(connecte(moi), c.identifiant!),
      choisirFinal(connecte(moi), b.identifiant!),
    ]);
    expect(resultats.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    const lignes = await tousLesChoix();
    expect(lignes).toHaveLength(1);
    expect([b.id, c.id]).toContain(lignes[0].cibleId);
    // Le choix affiché est celui qui est enregistré.
    const affiche = lignes[0].cibleId === b.id ? b.identifiant : c.identifiant;
    expect(await resultatFinal(connecte(moi))).toEqual({ etat: "ouvert", choix: affiche });
  });

  it("choix réciproques simultanés : les deux enregistrés, puis un duo à la fermeture", async () => {
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    await Promise.all([choisirFinal(connecte(moi), lui.identifiant!), choisirFinal(connecte(lui), moi.identifiant!)]);
    expect(await tousLesChoix()).toHaveLength(2);
    await changerEdition(justeFerme());
    expect(await figerDuos(edition.id)).toBe(1);
  });

  it("blocage simultané d'un choix : le choix peut passer, mais il ne s'affiche plus et ne fait pas de duo", async () => {
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    await choixFinal(lui, moi);
    await Promise.allSettled([choisirFinal(connecte(moi), lui.identifiant!), bloquerEnBase(lui, moi)]);
    expect(await resultatFinal(connecte(moi))).toEqual({ etat: "ouvert", choix: null });
    await changerEdition(justeFerme());
    expect(await resultatFinal(connecte(moi))).toEqual({ etat: "sans_duo" });
    expect(await duos()).toEqual([]);
  });
});

// =====================================================================================================
// choisirFinalCloves (Server Function)
// =====================================================================================================

describe("choisirFinalCloves : entrées piégées, participant de la session", () => {
  /** Session d'une participante qui a matché avec CLV-002. */
  async function session() {
    const moi = await femme(); // CLV-001
    const lui = await homme(); // CLV-002
    await matcher(moi, lui);
    base.participant = connecte(moi);
    return { moi, lui };
  }

  it.each([
    ["espace final", "CLV-002 "], ["espace initial", " CLV-002"], ["saut de ligne final", "CLV-002\n"],
    ["espace invisible", "​CLV-002"], ["quatre chiffres", "CLV-0002"], ["deux chiffres", "CLV-02"],
    ["chiffres arabes", "CLV-١٢٣"], ["chiffres pleine chasse", "CLV-００２"], ["injection SQL", "CLV-002' OR '1'='1"],
    ["commentaire SQL", "CLV-002;--"], ["minuscules", "clv-002"], ["tiret demi-cadratin", "CLV–002"],
    ["très long", `CLV-${"9".repeat(10_000)}`], ["tableau", ["CLV-002"]], ["objet", { toString: () => "CLV-002" }],
    ["objet String", new String("CLV-002")], ["nombre", 2], ["undefined", undefined], ["null", null], ["booléen", true],
  ] as [string, unknown][])("identifiant piégé (%s) : refusé, rien n'est enregistré", async (_, identifiant) => {
    await session();
    expect(await choisirFinalCloves(identifiant as unknown as string)).toEqual({ ok: false, message: INDISPONIBLE });
    expect(await tousLesChoix()).toEqual([]);
  });

  it("le vrai CLV de son match passe (témoin des refus ci-dessus), au nom du participant de la session", async () => {
    const { moi, lui } = await session();
    expect(await choisirFinalCloves("CLV-002")).toEqual({ ok: true });
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: lui.id }]);
  });

  it("sans session : renvoyé vers la connexion, rien n'est enregistré (même pour un CLV malformé)", async () => {
    await session();
    base.participant = null;
    await expect(choisirFinalCloves("CLV-002")).rejects.toThrow("redirect:/cloves/connexion");
    await expect(choisirFinalCloves("n'importe quoi")).rejects.toThrow("redirect:/cloves/connexion");
    expect(await tousLesChoix()).toEqual([]);
  });

  it("son propre CLV : refusé avec le même message", async () => {
    await session();
    expect(await choisirFinalCloves("CLV-001")).toEqual({ ok: false, message: INDISPONIBLE });
    expect(await tousLesChoix()).toEqual([]);
  });

  it("après la fermeture : le message de fermeture, le choix d'avant reste", async () => {
    const { moi, lui } = await session();
    expect(await choisirFinalCloves("CLV-002")).toEqual({ ok: true });
    await changerEdition(justeFerme());
    base.participant = connecte(moi);
    expect(await choisirFinalCloves("CLV-002")).toEqual({ ok: false, message: PAS_OUVERT });
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: lui.id }]);
  });

  it("deux envois simultanés de l'action : un seul choix", async () => {
    const { moi } = await session();
    const autre = await homme(); // CLV-003
    await matcher(moi, autre);
    const reponses = await Promise.all([choisirFinalCloves("CLV-002"), choisirFinalCloves("CLV-003")]);
    expect(reponses).toEqual([{ ok: true }, { ok: true }]);
    expect(await tousLesChoix()).toHaveLength(1);
  });
});

// =====================================================================================================
// figerDuos
// =====================================================================================================

describe("figerDuos : choix réciproques entre confirmés sans blocage, une seule fois", () => {
  it("plusieurs duos, triangle et chaîne : seules les paires réciproques, femme et homme à leur place", async () => {
    const [f1, f2, f3, f4] = [await femme(), await femme(), await femme(), await femme()];
    const [h1, h2, h3, h4] = [await homme(), await homme(), await homme(), await homme()];
    for (const [x, y] of [[f1, h1], [f2, h1], [f2, h2], [f3, h2], [f3, h3], [f4, h4]] as const) await matcher(x, y);
    // Choix de l'homme enregistré avant celui de la femme : la femme reste femmeId.
    await choixFinal(h1, f1);
    await choixFinal(f1, h1);
    await choixFinal(f2, h1); // triangle : h1 a choisi f1
    await choixFinal(h2, f3); // chaîne : f3 → h3, h3 → f3 ; h2 → f3 sans retour
    await choixFinal(f3, h3);
    await choixFinal(h3, f3);
    await choixFinal(f4, h4); // sans retour
    await changerEdition(justeFerme());
    expect(await figerDuos(edition.id)).toBe(2);
    const figes = (await duos()).map(({ femmeId, hommeId }) => ({ femmeId, hommeId }));
    expect(figes).toHaveLength(2);
    expect(figes).toEqual(expect.arrayContaining([{ femmeId: f1.id, hommeId: h1.id }, { femmeId: f3.id, hommeId: h3.id }]));
  });

  it("choix réciproques avec un participant d'une autre édition : jamais de duo, dans aucune des deux", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee", ...justeFerme() });
    const f = await femme();
    const h = await inscrit(autre.id, { genre: "homme" });
    await choixReciproques(f, h);
    await changerEdition(justeFerme());
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await figerDuos(autre.id)).toBe(0);
    expect(await duos()).toEqual([]);
  });

  it("annulé ou exclu avant la fermeture, blocage par la femme : pas de duo", async () => {
    const [f1, f2, f3] = [await femme(), await femme(), await femme()];
    const [h1, h2, h3] = [await homme(), await homme(), await homme()];
    for (const [x, y] of [[f1, h1], [f2, h2], [f3, h3]] as const) {
      await matcher(x, y);
      await choixReciproques(x, y);
    }
    await changerStatut(h1, "annule");
    await changerStatut(f2, "exclu");
    // Blocage daté d'avant la fermeture : le calendrier n'est avancé qu'ensuite, un blocage daté de maintenant
    // serait ultérieur à la fermeture (il ne changerait plus les duos, spec 5.11).
    await db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: f3.id, cibleId: h3.id, creeLe: dans(-1) });
    await changerEdition(justeFerme());
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await duos()).toEqual([]);
  });

  it("avant la fermeture, à 1 ms près : refusé, aucune marque ; à la fermeture pile : figé", async () => {
    await changerEdition(FERMETURE_A_T);
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    await aLHeure(a(-1), () => expect(figerDuos(edition.id)).rejects.toThrow("Le choix final n’est pas encore fermé."));
    expect(await marques()).toEqual([]);
    expect(await duos()).toEqual([]);
    await aLHeure(a(0), async () => expect(await figerDuos(edition.id)).toBe(1));
    expect(await marques()).toEqual([{ editionId: edition.id }]);
  });

  it("édition inconnue : erreur, rien n'est marqué", async () => {
    await expect(figerDuos(999_999)).rejects.toThrow("Cette édition n’existe plus.");
    expect(await marques()).toEqual([]);
  });

  it("sans aucun choix : marque posée quand même, un choix inséré ensuite ne fait jamais de duo", async () => {
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await changerEdition(justeFerme());
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await marques()).toHaveLength(1);
    await choixReciproques(f, h);
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "sans_duo" });
    expect(await duos()).toEqual([]);
  });

  it("marque par édition : figer l'une ne fige pas l'autre", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee", ...justeFerme() });
    const [f, h] = [await femme(), await homme()];
    const [f2, h2] = [await inscrit(autre.id), await inscrit(autre.id, { genre: "homme" })];
    for (const [x, y] of [[f, h], [f2, h2]] as const) {
      await matcher(x, y);
      await choixReciproques(x, y);
    }
    await changerEdition(justeFerme());
    expect(await figerDuos(edition.id)).toBe(1);
    expect(await duosDe(autre.id)).toEqual([]);
    expect(await figerDuos(autre.id)).toBe(1);
    expect(await duosDe(autre.id)).toMatchObject([{ femmeId: f2.id, hommeId: h2.id }]);
  });

  it("le dernier changement d'avis avant la fermeture est celui qui compte", async () => {
    await changerEdition(FERMETURE_A_T);
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await choixFinal(b, moi);
    await choixFinal(c, moi);
    await aLHeure(a(-2 * MINUTE), () => choisirFinal(connecte(moi), b.identifiant!));
    await aLHeure(a(-1), () => choisirFinal(connecte(moi), c.identifiant!));
    await aLHeure(a(0), () => figerDuos(edition.id));
    expect(await duos()).toMatchObject([{ femmeId: moi.id, hommeId: c.id }]);
    await aLHeure(a(MINUTE), async () => {
      expect(await resultatFinal(connecte(moi))).toEqual({ etat: "duo", identifiant: c.identifiant });
      expect(await resultatFinal(connecte(b))).toEqual({ etat: "sans_duo" });
    });
  });

  it("lectures simultanées juste après la fermeture (deux membres d'un duo, d'autres sans duo, l'admin, la tâche) : un seul figement, chacun son vrai résultat", async () => {
    await changerEdition(justeFerme());
    const [f1, f2] = [await femme(), await femme()];
    const [h1, h2] = [await homme(), await homme()];
    for (const [x, y] of [[f1, h1], [f2, h1], [f2, h2]] as const) await matcher(x, y);
    await choixReciproques(f1, h1);
    await choixFinal(f2, h1);
    await choixFinal(h2, f2);
    const [r1, r2, r3, r4, admin, faites, ...figements] = await Promise.all([
      resultatFinal(connecte(f1)),
      resultatFinal(connecte(h1)),
      resultatFinal(connecte(f2)),
      resultatFinal(connecte(h2)),
      rendezVousAdmin(edition.id),
      avancerEditionsCloves(new Date()),
      figerDuos(edition.id),
      figerDuos(edition.id),
      figerDuos(edition.id),
    ]);
    expect(r1).toEqual({ etat: "duo", identifiant: h1.identifiant });
    expect(r2).toEqual({ etat: "duo", identifiant: f1.identifiant });
    expect(r3).toEqual({ etat: "sans_duo" });
    expect(r4).toEqual({ etat: "sans_duo" });
    expect(admin).toMatchObject({ disponible: true, duos: [{ femme: { identifiant: f1.identifiant }, homme: { identifiant: h1.identifiant } }] });
    expect(faites).toContain("resultats_choix_final");
    expect(figements.reduce((n, x) => n + x, 0)).toBeLessThanOrEqual(1);
    expect(await duos()).toHaveLength(1);
    expect(await marques()).toHaveLength(1);
    // Résultats envoyés d'après les duos figés : duo pour les deux membres, message bienveillant pour les autres.
    const parEmail = Object.fromEntries(envois("cloves-resultat").map((t) => [t.email, t.duo]));
    expect(parEmail).toEqual({ [f1.email]: true, [h1.email]: true, [f2.email]: false, [h2.email]: false });
  });

  it("exclusion et blocage après le figement : le duo reste pour la lecture, l'admin et la tâche des résultats", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "duo", identifiant: h.identifiant }); // fige
    await bloquer(connecte(h), f.identifiant!);
    await exclureParIdentifiant(edition.id, h.identifiant!, "Propos déplacés");
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "duo", identifiant: h.identifiant });
    expect(await rendezVousAdmin(edition.id)).toMatchObject({
      disponible: true,
      duos: [{ femme: { identifiant: f.identifiant, statut: "confirme" }, homme: { identifiant: h.identifiant, statut: "exclu" } }],
    });
    expect(await avancerEditionsCloves(new Date())).toContain("resultats_choix_final");
    // L'exclu ne reçoit plus rien ; sa partenaire garde l'annonce de son duo (l'équipe gère à la main).
    expect(envois("cloves-resultat").map(({ email, duo }) => ({ email, duo }))).toEqual([{ email: f.email, duo: true }]);
  });

  // Spec 5.11 : « À choix_final_ferme_le, les duos sont figés : une exclusion ou un blocage ultérieur ne change
  // pas l'affichage ». Or les duos ne sont figés qu'au premier passage de la tâche (jusqu'à 15 min plus tard) ou
  // à la première lecture, avec les statuts et blocages de ce moment-là : un blocage fait une minute après la
  // fermeture, avant tout passage, efface le duo ; fait une minute plus tard, il ne l'aurait pas effacé.
  it("BUG — blocage fait après la fermeture, avant le premier figement : le duo doit rester (blocage ultérieur)", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    // Une minute après la fermeture : ni la tâche ni aucune lecture n'a encore figé les duos ; h bloque f
    // (possible jusqu'au rendez-vous, depuis la conversation).
    await bloquer(connecte(h), f.identifiant!);
    const [blocage] = await db.select().from(clovesBlocages);
    expect(blocage.creeLe.getTime()).toBeGreaterThan(edition.choixFinalFermeLe.getTime()); // bien ultérieur
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "duo", identifiant: h.identifiant });
    expect(await duos()).toHaveLength(1);
  });

  it("BUG — exclusion prononcée après la fermeture, avant le premier figement : le duo doit rester (l'admin gère à la main)", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    await exclureParIdentifiant(edition.id, h.identifiant!, "Propos déplacés");
    const [exclu] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, h.id));
    expect(exclu.exclureLe!.getTime()).toBeGreaterThan(edition.choixFinalFermeLe.getTime()); // bien ultérieure
    expect(await rendezVousAdmin(edition.id)).toMatchObject({
      disponible: true,
      duos: [{ femme: { identifiant: f.identifiant }, homme: { identifiant: h.identifiant, statut: "exclu" } }],
    });
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "duo", identifiant: h.identifiant });
  });
});

// =====================================================================================================
// resultatFinal
// =====================================================================================================

describe("resultatFinal : vue anonyme, vrai résultat dès la fermeture", () => {
  it("bornes de l'ouverture : pas_encore 1 ms avant, ouvert à l'heure pile (avec le choix en cours)", async () => {
    await changerEdition(OUVERTURE_A_T);
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixFinal(f, h);
    expect(await aLHeure(a(-1), () => resultatFinal(connecte(f)))).toEqual({ etat: "pas_encore" });
    expect(await aLHeure(a(0), () => resultatFinal(connecte(f)))).toEqual({ etat: "ouvert", choix: h.identifiant });
  });

  it("bornes de la fermeture : ouvert 1 ms avant sans rien figer, duo à la fermeture pile (jamais « sans duo » provisoire)", async () => {
    await changerEdition(FERMETURE_A_T);
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    expect(await aLHeure(a(-1), () => resultatFinal(connecte(f)))).toEqual({ etat: "ouvert", choix: h.identifiant });
    expect(await marques()).toEqual([]);
    expect(await duos()).toEqual([]);
    expect(await aLHeure(a(0), () => resultatFinal(connecte(h)))).toEqual({ etat: "duo", identifiant: f.identifiant });
    expect(await aLHeure(a(0), () => resultatFinal(connecte(f)))).toEqual({ etat: "duo", identifiant: h.identifiant });
    expect(await duos()).toHaveLength(1);
  });

  it("en cours : un choix vers un match annulé, ou que j'ai bloqué, n'est plus le choix en cours", async () => {
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await choisirFinal(connecte(moi), b.identifiant!);
    await changerStatut(b, "annule");
    expect(await resultatFinal(connecte(moi))).toEqual({ etat: "ouvert", choix: null });
    await choisirFinal(connecte(moi), c.identifiant!);
    await bloquerEnBase(moi, c);
    expect(await resultatFinal(connecte(moi))).toEqual({ etat: "ouvert", choix: null });
    await expect(choisirFinal(connecte(moi), c.identifiant!)).rejects.toThrow(INDISPONIBLE);
  });

  it("aucune donnée d'identité de l'autre, ni pendant le choix ni dans le résultat", async () => {
    const f = await femme(IDENTITE_AMA);
    const h = await homme({ ...IDENTITE_YAO, presentation: "Yaoyao Kouassidou, marcheur." });
    await matcher(f, h);
    await choisirFinal(connecte(f), h.identifiant!);
    await choisirFinal(connecte(h), f.identifiant!);
    const enCours = JSON.stringify([await resultatFinal(connecte(f)), await resultatFinal(connecte(h))]);
    await changerEdition(justeFerme());
    const resultat = JSON.stringify([await resultatFinal(connecte(f)), await resultatFinal(connecte(h))]);
    for (const json of [enCours, resultat]) {
      for (const valeur of [...identite(f), ...identite(h), "marcheur"]) expect(json).not.toContain(valeur);
    }
    expect(resultat).toBe(JSON.stringify([{ etat: "duo", identifiant: h.identifiant }, { etat: "duo", identifiant: f.identifiant }]));
  });

  it("édition archivée après le rendez-vous : le résultat figé reste lisible", async () => {
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    await changerEdition({ inscriptionsFermeesLe: dans(-30), selectionOuverteLe: dans(-25), matchsRevelesLe: dans(-15),
      choixFinalOuvertLe: dans(-8), choixFinalFermeLe: dans(-5), rendezVousLe: dans(-2), statut: "archivee" });
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "duo", identifiant: h.identifiant });
  });

  it("membre d'un duo exclu après le figement : il ne voit plus rien, sa partenaire voit toujours le duo", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    await figerDuos(edition.id);
    await changerStatut(h, "exclu");
    expect(await resultatFinal(connecte({ ...h, statut: "exclu" }))).toEqual({ etat: "pas_encore" });
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "duo", identifiant: h.identifiant });
  });
});

// =====================================================================================================
// Onglet Final
// =====================================================================================================

describe("onglet Final : juste après la fermeture, anonymat, lieu et heure", () => {
  it("juste après la fermeture, avant la tâche : chacun des deux voit le duo (son seul CLV), jamais « Pas de duo »", async () => {
    await changerEdition(justeFerme());
    const f = await femme(IDENTITE_AMA);
    const h = await homme(IDENTITE_YAO);
    await matcher(f, h);
    await choixReciproques(f, h);
    expect(await marques()).toEqual([]); // personne n'a encore figé

    base.participant = connecte(f);
    const html = await rendreFinal();
    expect(html).toContain("Vous vous êtes choisis mutuellement");
    expect(html).toContain(
      `Ton choix final et celui de ${h.identifiant} se rejoignent : vous formerez un duo le jour du rendez-vous. Vos identités se découvriront sur place.`,
    );
    expect(html).not.toContain("Pas de duo");
    for (const valeur of identite(h)) expect(html).not.toContain(valeur);

    base.participant = connecte(h);
    const htmlLui = await rendreFinal();
    expect(htmlLui).toContain(`Ton choix final et celui de ${f.identifiant} se rejoignent`);
    for (const valeur of identite(f)) expect(htmlLui).not.toContain(valeur);
    expect(await duos()).toHaveLength(1);
  });

  it("pendant le choix final : le composant client ne reçoit que des vues anonymes (ni id, ni nom, ni contact)", async () => {
    const f = await femme(IDENTITE_AMA);
    const h = await homme({ ...IDENTITE_YAO, presentation: "Écris-moi : yao.kouassidou@example.com ou 07 99 88 77 66." });
    await matcher(f, h);
    await choixFinal(f, h);
    base.participant = connecte(f);
    const arbre = await arbreFinal();
    const [choix] = elementsDe(arbre, ChoixFinalCloves);
    expect(choix).toBeDefined();
    expect(choix.props).toMatchObject({ choix: h.identifiant, options: [{ identifiant: h.identifiant, age: 30 }] });
    const envoye = JSON.stringify(choix.props);
    for (const valeur of [...identite(h), "0799887766", "07 99 88 77 66"]) expect(envoye).not.toContain(valeur);
    const html = texte(arbre);
    for (const valeur of identite(h)) expect(html).not.toContain(valeur);
  });

  it.each(["en_attente", "valide", "refuse", "annule", "exclu"] as const)(
    "participant %s après la fermeture : ni lieu, ni heure du rendez-vous, ni CLV",
    async (statut) => {
      await changerEdition(justeFerme());
      // Un exclu garde son CLV ; les autres n'en ont pas (attribué au paiement confirmé).
      const moi = await femme(statut === "exclu" ? { statut } : { statut, identifiant: null });
      const lui = await homme();
      await matcher(moi, lui);
      await choixReciproques(moi, lui);
      base.participant = connecte({ ...moi, statut });
      const html = await rendreFinal();
      // Revue UX : un exclu lit que sa participation est interrompue, pas qu'il attend une confirmation.
      expect(html).toContain(
        statut === "exclu"
          ? ONGLET_FERME_EXCLU
          : "Le choix final concerne les participants dont la participation est confirmée.",
      );
      for (const absent of ["Abidjan", "Lieu", "Le rendez-vous", formaterDateHeure(edition.rendezVousLe), "CLV-"]) {
        expect(html).not.toContain(absent);
      }
    },
  );

  it("membre d'un duo exclu après le figement : ni lieu, ni heure, ni le CLV de sa partenaire ; elle garde tout", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    base.participant = connecte(f);
    expect(await rendreFinal()).toContain(h.identifiant!); // fige
    await changerStatut(h, "exclu");

    base.participant = connecte({ ...h, statut: "exclu" });
    const htmlExclu = await rendreFinal();
    for (const absent of ["Abidjan", formaterDateHeure(edition.rendezVousLe), f.identifiant!, "mutuellement"]) {
      expect(htmlExclu).not.toContain(absent);
    }

    base.participant = connecte(f);
    const htmlElle = await rendreFinal();
    expect(htmlElle).toContain("Vous vous êtes choisis mutuellement");
    expect(htmlElle).toContain("Lieu : Abidjan");
    expect(htmlElle).toContain(formaterDateHeure(edition.rendezVousLe));
  });

  it("sans duo : message bienveillant, rendez-vous pour tous, aucun CLV (ni son choix ni celui des autres)", async () => {
    await changerEdition(justeFerme());
    const [moi, autre] = [await femme(), await femme()];
    const lui = await homme();
    await matcher(moi, lui);
    await matcher(autre, lui);
    await choixFinal(moi, lui);
    await choixReciproques(autre, lui);
    base.participant = connecte(moi);
    const html = await rendreFinal();
    expect(html).toContain("Le choix final est fermé");
    expect(html).toContain(PAS_DE_DUO);
    expect(html).toContain("Tous les participants confirmés sont attendus au rendez-vous.");
    expect(html).toContain("Lieu : Abidjan");
    expect(html).toContain(formaterDateHeure(edition.rendezVousLe));
    expect(html).not.toContain("CLV-");
    expect(html).not.toContain("mutuellement");
    expect(html).not.toContain("<button");
  });

  it("aucun choix fait : à la fermeture, le même message bienveillant", async () => {
    await changerEdition(justeFerme());
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    base.participant = connecte(moi);
    const html = await rendreFinal();
    expect(html).toContain(PAS_DE_DUO);
    expect(html).not.toContain("CLV-");
  });

  it("pendant le choix final, mon choix vers un match qui m'a bloquée : plus affiché ni proposé, un autre choix passe", async () => {
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await choixFinal(moi, b);
    await bloquerEnBase(b, moi);
    base.participant = connecte(moi);
    const html = await rendreFinal();
    expect(html).toContain("Tu n’as pas encore fait ton choix.");
    expect(html).not.toContain(b.identifiant!);
    expect(html).toContain(`Choisir ${c.identifiant}`);
    expect(await choisirFinalCloves(c.identifiant!)).toEqual({ ok: true });
    expect(await choisirFinalCloves(b.identifiant!)).toEqual({ ok: false, message: INDISPONIBLE });
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: c.id }]);
  });

  it("avant l'ouverture (échanges) : aucune option, aucun CLV de match, même si un choix existe déjà en base", async () => {
    await changerEdition(EN_ECHANGES);
    const [moi, lui] = [await femme(), await homme()];
    await matcher(moi, lui);
    await choixFinal(moi, lui);
    base.participant = connecte(moi);
    const html = await rendreFinal();
    expect(html).toContain(`Le choix final ouvrira le ${formaterDateHeure(edition.choixFinalOuvertLe)}`);
    expect(html).not.toContain(lui.identifiant!);
    expect(html).not.toContain("<button");
  });
});

// =====================================================================================================
// Vue admin du jour J
// =====================================================================================================

describe("rendezVousAdmin : cloisonnement jusqu'à la fermeture", () => {
  it("1 ms avant la fermeture : indisponible, ni participant ni marque ; à la fermeture pile : duos et accueil", async () => {
    await changerEdition(FERMETURE_A_T);
    const f = await femme(IDENTITE_AMA);
    const h = await homme(IDENTITE_YAO);
    await matcher(f, h);
    await choixReciproques(f, h);
    const avant = await aLHeure(a(-1), () => rendezVousAdmin(edition.id));
    expect(avant).toEqual({ disponible: false, ouvertLe: edition.choixFinalFermeLe });
    const json = JSON.stringify(avant);
    for (const valeur of [...identite(f), ...identite(h), "CLV-"]) expect(json).not.toContain(valeur);
    expect(await marques()).toEqual([]);
    expect(await duos()).toEqual([]);

    const apres = await aLHeure(a(0), () => rendezVousAdmin(edition.id));
    expect(apres).toMatchObject({
      disponible: true,
      duos: [{ femme: { identifiant: f.identifiant, nom: IDENTITE_AMA.nom }, homme: { identifiant: h.identifiant, nom: IDENTITE_YAO.nom } }],
    });
    expect(await duos()).toHaveLength(1);
  });

  it("deux lectures admin simultanées juste après la fermeture : un seul figement, la même liste", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(), await homme()];
    await matcher(f, h);
    await choixReciproques(f, h);
    const [v1, v2] = await Promise.all([rendezVousAdmin(edition.id), rendezVousAdmin(edition.id)]);
    expect(v1).toEqual(v2);
    expect(await duos()).toHaveLength(1);
    expect(
      await db.$count(clovesTachesFaites, and(eq(clovesTachesFaites.editionId, edition.id), eq(clovesTachesFaites.cle, "duos_figes"))),
    ).toBe(1);
  });
});

// =====================================================================================================
// Tâche des résultats
// =====================================================================================================

describe("tâche des résultats : d'après les duos figés", () => {
  it("lecture d'abord (fige), blocage ensuite, puis la tâche : les deux reçoivent « duo », une seule fois", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(IDENTITE_AMA), await homme(IDENTITE_YAO)];
    await matcher(f, h);
    await choixReciproques(f, h);
    await resultatFinal(connecte(h)); // fige
    await bloquer(connecte(f), h.identifiant!);
    expect(await avancerEditionsCloves(new Date())).toContain("resultats_choix_final");
    const resultats = () => envois("cloves-resultat").map(({ email, duo }) => ({ email, duo }));
    expect(resultats()).toEqual(expect.arrayContaining([{ email: f.email, duo: true }, { email: h.email, duo: true }]));
    expect(resultats()).toHaveLength(2);
    await avancerEditionsCloves(new Date());
    expect(resultats()).toHaveLength(2);
    // Aucun résultat n'emporte l'identité ni le CLV de l'autre (ni le sien).
    for (const [destinataire, autre] of [[f, h], [h, f]] as const) {
      const json = JSON.stringify(envois("cloves-resultat").filter((t) => t.email === destinataire.email));
      for (const valeur of [...identite(autre), "CLV-"]) expect(json).not.toContain(valeur);
    }
  });

  it("tâche passée juste après la fermeture, sans lecture préalable : mêmes duos que ceux qu'affiche l'onglet ensuite", async () => {
    await changerEdition(justeFerme());
    const [f, h] = [await femme(), await homme()];
    const seule = await femme();
    await matcher(f, h);
    await matcher(seule, h);
    await choixReciproques(f, h);
    await choixFinal(seule, h);
    await avancerEditionsCloves(new Date());
    expect(await resultatFinal(connecte(f))).toEqual({ etat: "duo", identifiant: h.identifiant });
    expect(await resultatFinal(connecte(seule))).toEqual({ etat: "sans_duo" });
    const parEmail = Object.fromEntries(envois("cloves-resultat").map((t) => [t.email, t.duo]));
    expect(parEmail).toEqual({ [f.email]: true, [h.email]: true, [seule.email]: false });
  });
});
