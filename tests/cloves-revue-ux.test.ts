import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { clovesEditions, clovesParticipants, clovesSelections } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Revue UX / textes de CLOVES (lecture seule du code de src) : chaque test décrit le comportement attendu
// par une participante. Chaque cas était en it.fails (il passait tant que le défaut constaté existait) ; les
// défauts corrigés sont repassés en it(). Reste en it.fails : le format des dates (formaterDateHeure, commun à
// tout le site), non traité ici.

const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => base.participant),
  fermerSessionCloves: vi.fn(),
}));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  fermerSession: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/cloves/espace",
  redirect: vi.fn(),
  notFound: vi.fn(),
  unstable_rethrow: vi.fn(),
}));

const { default: AccueilCloves } = await import("@/app/cloves/espace/page");
const { default: EspaceClovesLayout } = await import("@/app/cloves/espace/layout");
const { default: PageMatchsCloves } = await import("@/app/cloves/espace/matchs/page");
const { default: PageProfilsCloves } = await import("@/app/cloves/espace/profils/page");
const { ProfilsCloves } = await import("@/app/cloves/espace/profils/profils-cloves");
const { formaterDateHeure } = await import("@/lib/membres");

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
const EN_SELECTION = {
  inscriptionsFermeesLe: dans(-10),
  selectionOuverteLe: dans(-1),
  matchsRevelesLe: dans(10),
  choixFinalOuvertLe: dans(15),
  choixFinalFermeLe: dans(18),
  rendezVousLe: dans(25),
};
const EN_ECHANGES = {
  inscriptionsFermeesLe: dans(-20),
  selectionOuverteLe: dans(-10),
  matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5),
  choixFinalFermeLe: dans(8),
  rendezVousLe: dans(15),
};
const APRES_RENDEZ_VOUS = {
  inscriptionsFermeesLe: dans(-40),
  selectionOuverteLe: dans(-30),
  matchsRevelesLe: dans(-20),
  choixFinalOuvertLe: dans(-15),
  choixFinalFermeLe: dans(-12),
  rendezVousLe: dans(-5),
};

const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Contenu d'une page de l'espace : le composant placé sous <Suspense>. */
async function rendreSousSuspense(page: unknown) {
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Composant = contenu.type as (props: unknown) => Promise<ReactNode>;
  return texte(await Composant(contenu.props));
}

async function rendreEnTete() {
  const mise = EspaceClovesLayout({ children: null, params: Promise.resolve({}) });
  const [attente] = (mise as ReactElement<{ children: ReactElement<{ children: ReactElement }>[] }>).props.children;
  const EnTete = attente.props.children.type as () => Promise<ReactNode>;
  return texte(await EnTete());
}

async function espaceDe(
  calendrier: Partial<typeof clovesEditions.$inferInsert>,
  valeurs: Partial<typeof clovesParticipants.$inferInsert> = {},
  nombreHommes = 0,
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

describe("Revue UX CLOVES — participante exclue", () => {
  it("Accueil : explique l'exclusion au lieu de dérouler la progression comme si de rien n'était", async () => {
    await espaceDe(EN_SELECTION, { statut: "exclu" });
    const html = await rendreSousSuspense(AccueilCloves({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
    // Constaté : aucun texte sur l'exclusion ; l'étape « Sélection des profils » est annoncée « en cours ».
    expect(html).toMatch(/interrompue|exclu/i);
    expect(html).not.toContain("Sélection des profils<span class=\"sr-only\"> : en cours</span>");
  });

  it("En-tête : les onglets Profils, Matchs et Final ne promettent pas « Bientôt disponible »", async () => {
    await espaceDe(EN_SELECTION, { statut: "exclu" });
    const html = await rendreEnTete();
    expect(html).toContain("Participation interrompue");
    expect(html).not.toContain("Bientôt disponible");
  });
});

describe("Revue UX CLOVES — textes de l'onglet Matchs et Profils", () => {
  it("après le rendez-vous (lecture seule), l'onglet Matchs ne dit plus « vous pouvez vous écrire jusqu'au rendez-vous »", async () => {
    const { moi, hommes } = await espaceDe(APRES_RENDEZ_VOUS, {}, 2);
    for (const h of hommes) {
      await choisir(moi, h);
      await choisir(h, moi);
    }
    const html = await rendreSousSuspense(PageMatchsCloves());
    expect(html).not.toContain("vous pouvez vous écrire jusqu’au rendez-vous");
  });

  it("chaque lien de conversation porte l'identifiant du match (noms de liens distincts)", async () => {
    const { moi, hommes } = await espaceDe(EN_ECHANGES, {}, 2);
    for (const h of hommes) {
      await choisir(moi, h);
      await choisir(h, moi);
    }
    const html = await rendreSousSuspense(PageMatchsCloves());
    const liens = [...html.matchAll(/<a [^>]*>(.*?)<\/a>/g)].map(([, contenu]) => contenu.replace(/<[^>]+>/g, ""));
    expect(liens.length).toBe(2);
    expect(new Set(liens).size).toBe(2); // constaté : deux fois « Ouvrir la conversation »
  });

  it("Profils après la sélection, aucun profil : pas d'invitation à « revenir plus tard »", async () => {
    await espaceDe(EN_ECHANGES);
    const html = await rendreSousSuspense(PageProfilsCloves());
    expect(html).toContain("La sélection est terminée : tes choix sont figés.");
    expect(html).not.toContain("Reviens un peu plus tard");
  });

  it("cœur : nom accessible stable, l'état passe par aria-pressed", () => {
    const html = renderToStaticMarkup(
      createElement(ProfilsCloves, {
        profils: [{ identifiant: "CLV-012", age: 31, interets: ["Nature"], presentation: "Bonjour", selectionne: true }],
        selectionsMax: 5,
        modifiable: true,
      }),
    );
    expect(html).toContain('aria-pressed="true"');
    // Constaté : « Retirer CLV-012 de mes choix » + aria-pressed="true" (lu « Retirer…, bouton, activé »).
    expect(html).toContain('aria-label="Choisir CLV-012"');
  });
});

describe("Revue UX CLOVES — dates", () => {
  it.fails("dates en français courant dans une phrase (« 6 février 2027 à 18 h »)", () => {
    const date = new Date("2027-02-06T18:00:00Z");
    expect(formaterDateHeure(date)).toBe("6 février 2027 à 18 h 00");
  });
});
