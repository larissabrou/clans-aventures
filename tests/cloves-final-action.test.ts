import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { clovesBlocages, clovesChoixFinaux, clovesEditions, clovesParticipants, clovesSelections } from "@/lib/db/schema";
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
// Participant de la session simulé ; le reste du module reste réel.
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => base.participant),
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Le choix final (composant client) lit le routeur de Next.js, absent de ce rendu : routeur simulé.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

const { choisirFinalCloves } = await import("@/app/cloves/espace/actions");
const { default: PageFinalCloves } = await import("@/app/cloves/espace/final/page");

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

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-5),
  choixFinalOuvertLe: dans(2), choixFinalFermeLe: dans(5), rendezVousLe: dans(12) };
const EN_CHOIX_FINAL = { inscriptionsFermeesLe: dans(-25), selectionOuverteLe: dans(-20), matchsRevelesLe: dans(-10),
  choixFinalOuvertLe: dans(-1), choixFinalFermeLe: dans(2), rendezVousLe: dans(9) };
const APRES_FERMETURE = { inscriptionsFermeesLe: dans(-30), selectionOuverteLe: dans(-25), matchsRevelesLe: dans(-15),
  choixFinalOuvertLe: dans(-5), choixFinalFermeLe: dans(-1), rendezVousLe: dans(6) };

/** Ouvre la session d'une participante confirmée, qui a matché avec un homme confirmé de la même édition. */
async function sessionDe(calendrier: Partial<typeof clovesEditions.$inferInsert>) {
  const edition = await creerEditionCloves(db, calendrier);
  const moi = await creerParticipantCloves(db, edition.id);
  const lui = await creerParticipantCloves(db, edition.id, { genre: "homme" });
  await db.insert(clovesSelections).values([
    { editionId: edition.id, auteurId: moi.id, cibleId: lui.id }, { editionId: edition.id, auteurId: lui.id, cibleId: moi.id },
  ]);
  base.participant = { ...moi, edition };
  return { moi, lui };
}

describe("choisirFinalCloves", () => {
  it("choisit au nom du participant de la session", async () => {
    const { moi, lui } = await sessionDe(EN_CHOIX_FINAL);
    expect(await choisirFinalCloves(lui.identifiant!)).toEqual({ ok: true });
    expect(await db.select().from(clovesChoixFinaux)).toMatchObject([{ participantId: moi.id, cibleId: lui.id }]);
  });
  // Hors de la phase de choix final : sans le contrôle de forme, choisirFinal serait appelé et répondrait
  // « Le choix final n’est pas ouvert en ce moment. ». Ce message-ci prouve qu'il ne l'a pas été.
  it.each([["Yao Kouassi"], ["CLV-01"], ["CLV-0001"], ["clv-001"], [42], [null]])(
    "identifiant mal formé (%j) : refusé avant tout appel à choisirFinal, rien n'est enregistré",
    async (identifiant) => {
      await sessionDe(EN_ECHANGES);
      expect(await choisirFinalCloves(identifiant as unknown as string)).toEqual({
        ok: false,
        message: "Ce match n’est plus disponible pour le choix final.",
      });
      expect(await db.select().from(clovesChoixFinaux)).toEqual([]);
    },
  );
  it("erreur métier : son message est renvoyé", async () => {
    const { lui } = await sessionDe(EN_ECHANGES);
    expect(await choisirFinalCloves(lui.identifiant!)).toEqual({ ok: false, message: "Le choix final n’est pas ouvert en ce moment." });
  });
});

// ---------- Onglet Final ----------

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Onglet Final rendu : le composant placé sous <Suspense>, qui lit la session et la base. */
async function rendreFinal() {
  const page = PageFinalCloves() as ReactElement<{ children: ReactElement }>;
  const contenu = page.props.children;
  const Final = contenu.type as (props: unknown) => Promise<ReactNode>;
  return texte(await Final(contenu.props));
}

/**
 * Session d'une participante (valeurs) d'une édition (calendrier, lieu « Abidjan » de la fabrique) et des
 * hommes confirmés de la même édition, chacun son match.
 */
async function espaceDe(
  calendrier: Partial<typeof clovesEditions.$inferInsert>,
  valeurs: Partial<typeof clovesParticipants.$inferInsert> = {},
  nombreMatchs = 1,
) {
  const edition = await creerEditionCloves(db, calendrier);
  const moi = await creerParticipantCloves(db, edition.id, valeurs);
  const matchs: ParticipantCloves[] = [];
  for (let i = 0; i < nombreMatchs; i += 1) {
    const lui = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    await db.insert(clovesSelections).values([
      { editionId: edition.id, auteurId: moi.id, cibleId: lui.id }, { editionId: edition.id, auteurId: lui.id, cibleId: moi.id },
    ]);
    matchs.push(lui);
  }
  base.participant = { ...moi, edition };
  return { edition, moi, matchs };
}
/** Choix final inséré directement (hors des règles de choisirFinal). */
const choixFinal = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesChoixFinaux).values({ participantId: auteur.id, editionId: auteur.editionId, cibleId: cible.id });
const bloquer = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesBlocages).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
/** Bouton (balises comprises) dont le texte finit par `libelle`, ou undefined. */
const bouton = (html: string, libelle: string) =>
  html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*?${libelle}</button>`))?.[0];
const AUCUN_MATCH =
  "Aucun match n’est disponible pour ton choix final, et ce n’est pas une fin : tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas.";

describe("Onglet Final", () => {
  it.each(["valide", "en_attente", "exclu"] as const)(
    "participant %s : réservé aux participations confirmées, ni lieu ni match",
    async (statut) => {
      const { matchs } = await espaceDe(EN_CHOIX_FINAL, { statut, identifiant: null });
      const html = await rendreFinal();
      // Revue UX : un exclu lit que sa participation est interrompue, pas une condition qu'il ne peut plus remplir.
      expect(html).toContain(
        statut === "exclu"
          ? "Ta participation a été interrompue : cet onglet n’est plus accessible."
          : "Le choix final concerne les participants dont la participation est confirmée.",
      );
      expect(html).toContain("<h1");
      for (const absent of ["Le rendez-vous", "Abidjan", matchs[0].identifiant!]) expect(html).not.toContain(absent);
    },
  );
  it("avant l'ouverture : sa date, et le rendez-vous avec son lieu", async () => {
    const { edition, matchs } = await espaceDe(EN_ECHANGES);
    const html = await rendreFinal();
    expect(html).toContain(
      `Le choix final ouvrira le ${formaterDateHeure(edition.choixFinalOuvertLe)} : tu pourras alors choisir une seule personne parmi tes matchs.`,
    );
    expect(html).toContain("Le rendez-vous");
    expect(html).toContain(formaterDateHeure(edition.rendezVousLe));
    expect(html).toContain("Lieu : Abidjan");
    expect(html).toContain("Tous les participants confirmés sont attendus au rendez-vous.");
    expect(html).not.toContain(matchs[0].identifiant!);
  });
  it("pendant le choix final : consigne et matchs disponibles seulement, en vue anonyme", async () => {
    const { edition, moi, matchs } = await espaceDe(EN_CHOIX_FINAL, {}, 2);
    const [lui, bloque] = matchs;
    const sansReciprocite = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    await db.insert(clovesSelections).values({ editionId: edition.id, auteurId: sansReciprocite.id, cibleId: moi.id });
    await db.update(clovesParticipants).set({ prenom: "Yao", nom: "Kouassi", interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche." }).where(eq(clovesParticipants.id, lui.id));
    await bloquer(bloque, moi);
    const html = await rendreFinal();
    expect(html).toContain("Ton choix final");
    expect(html).toContain(
      `Choisis une seule personne parmi tes matchs, jusqu’au ${formaterDateHeure(edition.choixFinalFermeLe)}. Tu peux changer d’avis jusque-là ; si votre choix est réciproque, vous formerez un duo le jour du rendez-vous.`,
    );
    expect(html).toContain("Tu n’as pas encore fait ton choix.");
    expect(html).toContain(`${lui.identifiant} · 30 ans`);
    for (const valeur of ["Sport", "Lecture", "Voyages", "Marcheur du dimanche."]) expect(html).toContain(valeur);
    expect(bouton(html, `Choisir ${lui.identifiant}`)).toBeDefined();
    expect(bouton(html, `Choisir ${lui.identifiant}`)).not.toContain('disabled=""');
    // Match bloqué et choix sans réciprocité : jamais proposés.
    for (const absent of [bloque.identifiant!, sansReciprocite.identifiant!]) expect(html).not.toContain(absent);
    for (const valeur of [lui.id, "Yao", "Kouassi", lui.email, lui.telephone]) expect(html).not.toContain(valeur);
    expect(html).toContain("Lieu : Abidjan");
  });
  it("choix en cours : pastille « Mon choix final », « Choisir plutôt » pour les autres", async () => {
    const { moi, matchs } = await espaceDe(EN_CHOIX_FINAL, {}, 2);
    const [choisi, autre] = matchs;
    await choixFinal(moi, choisi);
    const html = await rendreFinal();
    expect(html).toContain(`Ton choix : ${choisi.identifiant}`);
    expect(html).toContain("Mon choix final");
    expect(bouton(html, `Choisir ${choisi.identifiant}`)).toBeUndefined();
    expect(bouton(html, `Choisir plutôt ${autre.identifiant}`)).toBeDefined();
    expect(html).not.toContain("Tu n’as pas encore fait ton choix.");
  });
  it("aucun match disponible (seulement bloqué) : message bienveillant, aucune option", async () => {
    const { moi, matchs } = await espaceDe(EN_CHOIX_FINAL);
    await bloquer(moi, matchs[0]);
    const html = await rendreFinal();
    expect(html).toContain(AUCUN_MATCH);
    expect(html).not.toContain(matchs[0].identifiant!);
    expect(html).not.toContain("<button");
    expect(html).toContain("Tous les participants confirmés sont attendus au rendez-vous.");
  });
  it("après la fermeture, choix réciproque : duo, l'autre désigné par son seul identifiant", async () => {
    const { moi, matchs } = await espaceDe(APRES_FERMETURE);
    const [lui] = matchs;
    await db.update(clovesParticipants).set({ prenom: "Yao", nom: "Kouassi" }).where(eq(clovesParticipants.id, lui.id));
    await choixFinal(moi, lui);
    await choixFinal(lui, moi);
    const html = await rendreFinal();
    expect(html).toContain("Vous vous êtes choisis mutuellement");
    expect(html).toContain(
      `Ton choix final et celui de ${lui.identifiant} se rejoignent : vous formerez un duo le jour du rendez-vous. Vos identités se découvriront sur place.`,
    );
    for (const valeur of [lui.id, "Yao", "Kouassi", lui.email, lui.telephone]) expect(html).not.toContain(valeur);
    expect(html).not.toContain("<button");
  });
  it("après la fermeture sans réciprocité : message bienveillant ; lieu non renseigné, non affiché", async () => {
    const { edition, moi, matchs } = await espaceDe({ ...APRES_FERMETURE, lieu: null });
    await choixFinal(moi, matchs[0]);
    const html = await rendreFinal();
    expect(html).toContain("Le choix final est fermé");
    expect(html).toContain(
      "Pas de duo cette fois-ci, et ce n’est pas une fin : tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas.",
    );
    expect(html).not.toContain(matchs[0].identifiant!);
    expect(html).toContain(formaterDateHeure(edition.rendezVousLe));
    expect(html).not.toContain("Lieu :");
  });
});
