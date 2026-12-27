import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesEditions, clovesParticipants, clovesSelections } from "@/lib/db/schema";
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
// Les cœurs (composant client) lisent le routeur de Next.js, absent de ce rendu : routeur simulé.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

const { basculerSelectionCloves } = await import("@/app/cloves/espace/actions");
const { default: PageProfilsCloves } = await import("@/app/cloves/espace/profils/page");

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

/** Ouvre la session d'une participante confirmée ; un homme confirmé de la même édition à choisir. */
async function sessionDe(calendrier: Partial<typeof clovesEditions.$inferInsert> = EN_SELECTION) {
  const edition = await creerEditionCloves(db, calendrier);
  const moi = await creerParticipantCloves(db, edition.id);
  const lui = await creerParticipantCloves(db, edition.id, { genre: "homme" });
  base.participant = { ...moi, edition };
  return { moi, lui };
}

describe("basculerSelectionCloves", () => {
  it("choisit au nom du participant de la session", async () => {
    const { moi, lui } = await sessionDe();
    expect(await basculerSelectionCloves(lui.identifiant!)).toEqual({ ok: true, selectionne: true, total: 1 });
    expect(await db.select().from(clovesSelections)).toMatchObject([{ auteurId: moi.id, cibleId: lui.id }]);
  });
  it("identifiant mal formé : refusé, rien n'est enregistré", async () => {
    await sessionDe();
    expect(await basculerSelectionCloves("Yao Kouassi")).toEqual({ ok: false, message: "Ce profil n’est plus disponible." });
    expect(await db.select().from(clovesSelections)).toEqual([]);
  });
  it("erreur métier : son message est renvoyé", async () => {
    const { lui } = await sessionDe({}); // calendrier de la fabrique : sélection dans 25 jours
    expect(await basculerSelectionCloves(lui.identifiant!))
      .toEqual({ ok: false, message: "La sélection des profils n’est pas ouverte en ce moment." });
  });
});

// ---------- Onglet Profils ----------

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Onglet Profils rendu : le composant placé sous <Suspense>, qui lit la session et la base. */
async function rendreProfils() {
  const page = PageProfilsCloves() as ReactElement<{ children: ReactElement }>;
  const contenu = page.props.children;
  const Profils = contenu.type as (props: unknown) => Promise<ReactNode>;
  return texte(await Profils(contenu.props));
}

/** Session d'une participante (valeurs) d'une édition (calendrier), avec des hommes confirmés à découvrir. */
async function espaceDe(
  calendrier: Partial<typeof clovesEditions.$inferInsert>,
  valeurs: Partial<typeof clovesParticipants.$inferInsert> = {},
  nombreHommes = 1,
) {
  const edition = await creerEditionCloves(db, calendrier);
  const moi = await creerParticipantCloves(db, edition.id, valeurs);
  const hommes = [];
  for (let i = 0; i < nombreHommes; i += 1) hommes.push(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
  base.participant = { ...moi, edition };
  return { edition, moi, hommes };
}
const choisir = (auteur: { id: string; editionId: number }, cible: { id: string }) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
/** Balise ouvrante du bouton cœur qui porte ce libellé (aria-label), ou undefined. */
const coeur = (html: string, libelle: string) => html.match(new RegExp(`<button[^>]*aria-label="${libelle}"[^>]*>`))?.[0];
const INACTIF = 'disabled=""';

describe("Onglet Profils", () => {
  it.each(["valide", "en_attente"] as const)("participant %s : réservé aux participations confirmées", async (statut) => {
    await espaceDe(EN_SELECTION, { statut, identifiant: null });
    const html = await rendreProfils();
    expect(html).toContain("Les profils s’ouvrent aux participants dont la participation est confirmée.");
    expect(html).not.toContain("CLV-");
  });
  it("avant l'ouverture de la sélection : sa date, aucun profil", async () => {
    const { edition } = await espaceDe({});
    const html = await rendreProfils();
    expect(html).toContain(`La sélection des profils ouvrira le ${formaterDateHeure(edition.selectionOuverteLe)}.`);
    expect(html).not.toContain("sélections");
  });
  it("pendant la sélection : consigne, compteur et cœurs, en vue anonyme", async () => {
    const { edition, moi, hommes } = await espaceDe(EN_SELECTION, {}, 2);
    const [choisi, autre] = hommes;
    await db.update(clovesParticipants).set({ prenom: "Yao", nom: "Kouassi", interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche." }).where(eq(clovesParticipants.id, choisi.id));
    await choisir(moi, choisi);
    const html = await rendreProfils();
    expect(html).toContain("Les profils");
    expect(html).toContain(`Choisis d’un cœur jusqu’à 5 profils, jusqu’au ${formaterDateHeure(edition.matchsRevelesLe)}.`);
    expect(html).toContain("1 / 5 sélections");
    expect(html).toContain(`${choisi.identifiant} · 30 ans`);
    for (const interet of ["Sport", "Lecture", "Voyages", "Marcheur du dimanche."]) expect(html).toContain(interet);
    const [retirer, choisirAutre] = [coeur(html, `Choisir ${choisi.identifiant}`), coeur(html, `Choisir ${autre.identifiant}`)];
    expect(retirer).toContain('aria-pressed="true"');
    expect(choisirAutre).toContain('aria-pressed="false"');
    for (const bouton of [retirer, choisirAutre]) expect(bouton).not.toContain(INACTIF);
    expect(html).not.toContain("Retire un cœur pour en choisir un autre.");
    for (const valeur of [choisi.id, "Yao", "Kouassi", choisi.email, choisi.telephone]) expect(html).not.toContain(valeur);
  });
  it("limite atteinte : seuls les cœurs déjà donnés restent actifs", async () => {
    const { moi, hommes } = await espaceDe({ ...EN_SELECTION, selectionsMax: 1 }, {}, 2);
    const [choisi, autre] = hommes;
    await choisir(moi, choisi);
    const html = await rendreProfils();
    expect(html).toContain("1 / 1 sélections");
    expect(html).toContain("Retire un cœur pour en choisir un autre.");
    expect(coeur(html, `Choisir ${choisi.identifiant}`)).not.toContain(INACTIF);
    expect(coeur(html, `Choisir ${autre.identifiant}`)).toContain(INACTIF);
  });
  it("après la révélation des matchs : profils lisibles, choix figés", async () => {
    const { moi, hommes } = await espaceDe(EN_ECHANGES, {}, 2);
    await choisir(moi, hommes[0]);
    const html = await rendreProfils();
    expect(html).toContain("La sélection est terminée : tes choix sont figés.");
    expect(html).toContain("1 / 5 sélections");
    expect(html).not.toContain("Retire un cœur");
    expect(coeur(html, `Choisir ${hommes[0].identifiant}`)).toContain(INACTIF);
    expect(coeur(html, `Choisir ${hommes[1].identifiant}`)).toContain(INACTIF);
  });
  it("aucun profil compatible : message d'attente", async () => {
    await espaceDe(EN_SELECTION, {}, 0);
    expect(await rendreProfils()).toContain("Aucun profil n’est disponible pour le moment. Reviens un peu plus tard !");
  });
});
