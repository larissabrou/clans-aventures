import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { clovesBlocages, clovesEditions, clovesMessages, clovesParticipants, clovesSelections } from "@/lib/db/schema";
import { formaterDate, formaterDateHeure } from "@/lib/membres";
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
  base.participant = null;
});

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_SELECTION = { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1), matchsRevelesLe: dans(10),
  choixFinalOuvertLe: dans(15), choixFinalFermeLe: dans(18), rendezVousLe: dans(25) };
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-10), matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15) };
/** Rendez-vous passé depuis 5 jours : l'espace reste consultable 30 jours, en lecture seule. */
const APRES_RENDEZ_VOUS = { inscriptionsFermeesLe: dans(-40), selectionOuverteLe: dans(-30), matchsRevelesLe: dans(-20),
  choixFinalOuvertLe: dans(-15), choixFinalFermeLe: dans(-12), rendezVousLe: dans(-5) };

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Onglet Matchs rendu : le composant placé sous <Suspense>, qui lit la session et la base. */
async function rendreMatchs() {
  const page = PageMatchsCloves() as ReactElement<{ children: ReactElement }>;
  const contenu = page.props.children;
  const Matchs = contenu.type as (props: unknown) => Promise<ReactNode>;
  return texte(await Matchs(contenu.props));
}

/** Session d'une participante (valeurs) d'une édition (calendrier), avec des hommes confirmés de son édition. */
async function espaceDe(
  calendrier: Partial<typeof clovesEditions.$inferInsert>,
  valeurs: Partial<typeof clovesParticipants.$inferInsert> = {},
  nombreHommes = 1,
) {
  const edition = await creerEditionCloves(db, calendrier);
  const moi = await creerParticipantCloves(db, edition.id, valeurs);
  const hommes: ParticipantCloves[] = [];
  for (let i = 0; i < nombreHommes; i += 1) hommes.push(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
  base.participant = { ...moi, edition };
  return { edition, moi, hommes };
}
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await choisir(a, b);
  await choisir(b, a);
};
const ecrire = (de: ParticipantCloves, a: ParticipantCloves) =>
  db.insert(clovesMessages).values({ editionId: de.editionId, expediteurId: de.id, destinataireId: a.id, contenu: "Bonjour !" });

describe("Onglet Matchs", () => {
  it.each(["valide", "en_attente", "exclu"] as const)("participant %s : réservé aux participations confirmées", async (statut) => {
    const { moi, hommes } = await espaceDe(EN_ECHANGES, { statut });
    await matcher(moi, hommes[0]);
    const html = await rendreMatchs();
    // Revue UX : un exclu lit que sa participation est interrompue, pas une condition qu'il ne peut plus remplir.
    expect(html).toContain(
      statut === "exclu"
        ? "Ta participation a été interrompue : cet onglet n’est plus accessible."
        : "Les matchs concernent les participants dont la participation est confirmée.",
    );
    expect(html).toContain("<h1");
    expect(html).not.toContain("CLV-");
  });
  it("avant la révélation : sa date, aucun match même réciproque", async () => {
    const { edition, moi, hommes } = await espaceDe(EN_SELECTION);
    await matcher(moi, hommes[0]);
    const html = await rendreMatchs();
    expect(html).toContain(`Les matchs seront révélés le ${formaterDateHeure(edition.matchsRevelesLe)}.`);
    expect(html).not.toContain(hommes[0].identifiant!);
    expect(html).not.toContain("Affinité réciproque");
  });
  it("aucun match : message bienveillant, rendez-vous pour tous ; un choix reçu sans réciprocité ne se voit pas", async () => {
    const { edition, moi, hommes } = await espaceDe(EN_ECHANGES, {}, 2);
    await choisir(hommes[0], moi);
    await choisir(moi, hommes[1]);
    const html = await rendreMatchs();
    expect(html).toContain(
      `Pas d’affinité réciproque cette fois-ci, et ce n’est pas une fin : le ${formaterDate(edition.rendezVousLe)}, tous les participants se retrouvent au rendez-vous.`,
    );
    expect(html).toContain("Les plus belles rencontres arrivent souvent là où on ne les attend pas.");
    for (const h of hommes) expect(html).not.toContain(h.identifiant!);
  });
  it("matchs révélés : cartes anonymes « Affinité réciproque », avec le lien vers la conversation", async () => {
    const { moi, hommes } = await espaceDe(EN_ECHANGES, {}, 2);
    const [lui, autre] = hommes;
    await db.update(clovesParticipants).set({ prenom: "Yao", nom: "Kouassi", interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche." }).where(eq(clovesParticipants.id, lui.id));
    await matcher(moi, lui);
    await choisir(moi, autre);
    const html = await rendreMatchs();
    expect(html).toContain("Tes matchs");
    // Revue UX : la date du rendez-vous dans la phrase (« jusqu’au rendez-vous du … »).
    expect(html).toMatch(/Ces choix sont réciproques : vous pouvez vous écrire jusqu’au rendez-vous du \d{1,2} \S+ \d{4}.*, en restant anonymes\./);
    expect(html).toContain("Affinité réciproque");
    expect(html).toContain(`${lui.identifiant} · 30 ans`);
    for (const valeur of ["Sport", "Lecture", "Voyages", "Marcheur du dimanche."]) expect(html).toContain(valeur);
    expect(html).not.toContain(autre.identifiant!);
    for (const valeur of [lui.id, "Yao", "Kouassi", lui.email, lui.telephone]) expect(html).not.toContain(valeur);
    // Page de conversation livrée en phase 4 : un lien par match, aucun vers un choix sans réciprocité.
    expect(html).toContain(`href="/cloves/espace/matchs/${lui.identifiant}"`);
    expect(html).toContain("Ouvrir la conversation");
    expect(html).not.toContain(`/cloves/espace/matchs/${autre.identifiant}`);
    expect(html).not.toContain("Conversations fermées");
    expect(html).not.toContain("Conversation fermée");
    expect(html).not.toContain("nouveau message");
  });
  it("nouveaux messages et conversation fermée : signalés sur la carte du match", async () => {
    const { moi, hommes } = await espaceDe(EN_ECHANGES, {}, 3);
    const [b, c, d] = hommes;
    for (const h of hommes) await matcher(moi, h);
    await ecrire(b, moi);
    await ecrire(c, moi);
    await ecrire(c, moi);
    await db.insert(clovesBlocages).values({ editionId: moi.editionId, auteurId: d.id, cibleId: moi.id });
    const html = await rendreMatchs();
    /** Fin de la carte de ce match : de son identifiant jusqu'à l'identifiant du match suivant. */
    const carte = (h: ParticipantCloves) => {
      const debut = html.indexOf(h.identifiant!);
      if (debut < 0) throw new Error(`Aucune carte ${h.identifiant} : ${html}`);
      const suivants = hommes.map((p) => html.indexOf(p.identifiant!)).filter((i) => i > debut);
      return html.slice(debut, Math.min(html.length, ...suivants));
    };
    expect(carte(b)).toContain("1 nouveau message");
    expect(carte(c)).toContain("2 nouveaux messages");
    expect(carte(d)).toContain("Conversation fermée");
    expect(carte(b)).not.toContain("Conversation fermée");
    // Conversation fermée : elle se relit (« Voir »), sinon elle s'ouvre pour écrire.
    expect(carte(d)).toContain("Voir la conversation");
    expect(carte(d)).not.toContain("Ouvrir la conversation");
    expect(carte(b)).toContain("Ouvrir la conversation");
    expect(carte(c)).toContain(`href="/cloves/espace/matchs/${c.identifiant}"`);
  });
  it.each([
    ["rendez-vous passé", APRES_RENDEZ_VOUS],
    ["édition archivée", { ...EN_ECHANGES, statut: "archivee" as const }],
  ])("échanges terminés (%s) : chaque conversation se relit seulement, « Voir la conversation »", async (_cas, calendrier) => {
    const { moi, hommes } = await espaceDe(calendrier, {}, 2);
    for (const h of hommes) await matcher(moi, h);
    await ecrire(hommes[0], moi);
    const html = await rendreMatchs();
    for (const h of hommes) {
      expect(html).toContain(`${h.identifiant} · `); // sa carte, l'âge compté au rendez-vous
      expect(html).toContain(`href="/cloves/espace/matchs/${h.identifiant}"`);
    }
    expect(html).toContain("1 nouveau message");
    expect(html.split("Voir la conversation")).toHaveLength(hommes.length + 1); // une fois par carte
    expect(html).not.toContain("Ouvrir la conversation");
  });
  it("match parti après la révélation : hors des matchs, sa conversation reste lisible sous « Conversations fermées »", async () => {
    const { moi, hommes } = await espaceDe(EN_ECHANGES, {}, 2);
    const [reste, parti] = hommes;
    await matcher(moi, reste);
    await matcher(moi, parti);
    await db.update(clovesParticipants).set({ statut: "exclu", exclureLe: new Date() }).where(eq(clovesParticipants.id, parti.id));
    const html = await rendreMatchs();
    expect(html).toContain(`${reste.identifiant} · 30 ans`);
    expect(html).not.toContain(`${parti.identifiant} · 30 ans`);
    const section = html.slice(html.indexOf("Conversations fermées"));
    expect(html.indexOf("Conversations fermées")).toBeGreaterThan(html.indexOf(reste.identifiant!));
    expect(section).toContain(parti.identifiant!);
    expect(section).toContain("Ce participant a quitté l’expérience.");
    expect(section).toContain(`href="/cloves/espace/matchs/${parti.identifiant}"`);
    expect(section).toContain("Voir la conversation");
    expect(section).not.toContain(reste.identifiant!);
  });
  it("seul match parti : pas de message « aucune affinité », sa conversation reste listée", async () => {
    const { moi, hommes } = await espaceDe(EN_ECHANGES);
    const [parti] = hommes;
    await matcher(moi, parti);
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: new Date() }).where(eq(clovesParticipants.id, parti.id));
    const html = await rendreMatchs();
    expect(html).not.toContain("Pas d’affinité réciproque");
    expect(html).not.toContain("Affinité réciproque");
    expect(html).toContain("Aucun match en cours.");
    expect(html).toContain("Conversations fermées");
    expect(html).toContain(`href="/cloves/espace/matchs/${parti.identifiant}"`);
  });
});
