import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves, creerSortie } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Bon plan : session simulée ; l'habillage de l'espace membre (menu, badge des messages) n'est pas testé ici.
vi.mock("@/lib/auth", () => ({ exigerMembre: vi.fn() }));
vi.mock("@/lib/admin", () => ({ aUnCompteAdmin: vi.fn(async () => false) }));
vi.mock("@/app/espace-membre/member-shell", () => ({
  MemberShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/app/espace-membre/messages-context", () => ({
  MessagesProvider: ({ children }: { children: ReactNode }) => children,
}));
// Participation CLOVES du membre connecté (lien « Mon espace CLOVES » de Bon plan) : aucune par défaut.
vi.mock("@/lib/cloves/sessions", () => ({ participantConnecte: vi.fn(async () => null) }));

const { CarteCloves } = await import("@/components/cloves/carte-cloves");
const { SortiesAccueil } = await import("@/components/sorties/sorties-accueil");
const { default: BonPlanPage } = await import("@/app/espace-membre/bon-plan/page");
const { exigerMembre } = await import("@/lib/auth");
const { participantConnecte } = await import("@/lib/cloves/sessions");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

/** Niveaux des titres (h1 → 1, h2 → 2…) dans l'ordre du document. */
const niveauxTitres = (html: string) => [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));

describe("CarteCloves", () => {
  const edition = {
    titre: "Édition février 2027",
    accroche: "Là où les belles histoires commencent.",
    rendezVousLe: new Date("2027-02-14T19:00:00Z"),
    prixMembre: 15_000,
    prixNonMembre: 25_000,
  };

  it("titre en h3 par défaut (sous le h2 de la section de l'accueil)", () => {
    const html = renderToStaticMarkup(createElement(CarteCloves, { edition, imageUrl: null }));
    expect(html).toMatch(/<h3[^>]*>Édition février 2027<\/h3>/);
    expect(niveauxTitres(html)).toEqual([3]);
  });

  it("titre en h2 avec niveauTitre=\"h2\" (directement sous un h1)", () => {
    const html = renderToStaticMarkup(createElement(CarteCloves, { edition, imageUrl: null, niveauTitre: "h2" }));
    expect(html).toMatch(/<h2[^>]*>Édition février 2027<\/h2>/);
    expect(niveauxTitres(html)).toEqual([2]);
  });

  it("sans lienEspace : seulement « Découvrir CLOVES »", () => {
    const html = renderToStaticMarkup(createElement(CarteCloves, { edition, imageUrl: null }));
    expect(html).toContain('href="/cloves"');
    expect(html).not.toContain("/cloves/espace");
    expect(html).not.toContain("Mon espace CLOVES");
  });

  it("avec lienEspace : lien « Mon espace CLOVES » vers /cloves/espace, en plus de « Découvrir CLOVES »", () => {
    const html = renderToStaticMarkup(createElement(CarteCloves, { edition, imageUrl: null, lienEspace: true }));
    expect(html).toMatch(/<a[^>]*href="\/cloves\/espace"[^>]*>[^<]*Mon espace CLOVES/);
    expect(html).toContain('href="/cloves"');
  });
});

describe("SortiesAccueil", () => {
  const rendre = async () => {
    const section = await SortiesAccueil();
    return section && renderToStaticMarkup(section);
  };

  it("ni sortie à venir ni édition en inscriptions : la section n'est pas affichée", async () => {
    await creerEditionCloves(db, { statut: "brouillon" });
    expect(await rendre()).toBeNull();
  });

  it("carte CLOVES seule : titre « Nos prochains plans », sans lien vers /sorties (vide)", async () => {
    await creerEditionCloves(db);
    const html = (await rendre()) ?? "";
    expect(html).toMatch(/<h2[^>]*>Nos prochains plans<\/h2>/);
    expect(html).not.toContain("Nos prochaines sorties");
    expect(html).not.toContain("Voir toutes les sorties");
    expect(html).not.toContain('href="/sorties"');
    expect(html).toContain('href="/cloves"');
    expect(niveauxTitres(html)).toEqual([2, 3]);
  });

  it("avec des sorties à venir : titre « Nos prochaines sorties » et lien « Voir toutes les sorties »", async () => {
    await creerEditionCloves(db);
    await creerSortie(db);
    const html = (await rendre()) ?? "";
    expect(html).toMatch(/<h2[^>]*>Nos prochaines sorties<\/h2>/);
    expect(html).toContain("Voir toutes les sorties");
    expect(html).toContain('href="/sorties"');
    expect(html).toContain('href="/cloves"');
  });

  it("sorties à venir sans édition en inscriptions : titre « Nos prochaines sorties », lien vers /sorties", async () => {
    await creerSortie(db);
    const html = (await rendre()) ?? "";
    expect(html).toMatch(/<h2[^>]*>Nos prochaines sorties<\/h2>/);
    expect(html).toContain('href="/sorties"');
    expect(html).not.toContain('href="/cloves"');
  });
});

describe("Bon plan", () => {
  /** Rend le contenu de la page : le composant placé sous <Suspense>, qui lit la session et la base. */
  async function rendreBonPlan() {
    const page = BonPlanPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
    const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
    const BonPlan = contenu.type as (props: unknown) => Promise<ReactNode>;
    return renderToStaticMarkup(await BonPlan(contenu.props));
  }

  it("la carte CLOVES suit le h1 « Bon plan » avec un h2 : aucun niveau de titre sauté", async () => {
    vi.mocked(exigerMembre).mockResolvedValue(await creerMembre(db));
    await creerEditionCloves(db);
    const html = await rendreBonPlan();
    expect(html).toMatch(/<h1[^>]*>Bon plan<\/h1>/);
    expect(html).toMatch(/<h2[^>]*>Édition février 2027<\/h2>/);
    expect(niveauxTitres(html)).toEqual([1, 2]);
  });

  it("membre sans participation : « Découvrir CLOVES », pas de lien vers l'espace", async () => {
    vi.mocked(exigerMembre).mockResolvedValue(await creerMembre(db));
    vi.mocked(participantConnecte).mockResolvedValueOnce(null);
    await creerEditionCloves(db);
    const html = await rendreBonPlan();
    expect(html).toContain('href="/cloves"');
    expect(html).not.toContain("Mon espace CLOVES");
  });

  it("membre inscrit à l'édition publiée : lien « Mon espace CLOVES »", async () => {
    const membre = await creerMembre(db);
    vi.mocked(exigerMembre).mockResolvedValue(membre);
    const edition = await creerEditionCloves(db);
    const participant = await creerParticipantCloves(db, edition.id, { membreId: membre.id, statut: "valide", identifiant: null });
    vi.mocked(participantConnecte).mockResolvedValueOnce({ ...participant, edition });
    const html = await rendreBonPlan();
    expect(html).toMatch(/<a[^>]*href="\/cloves\/espace"[^>]*>[^<]*Mon espace CLOVES/);
  });

  it("participation à une édition précédente seulement : pas de lien vers l'espace", async () => {
    const membre = await creerMembre(db);
    vi.mocked(exigerMembre).mockResolvedValue(membre);
    const ancienne = await creerEditionCloves(db, { statut: "archivee" });
    const participant = await creerParticipantCloves(db, ancienne.id, { membreId: membre.id });
    await creerEditionCloves(db);
    vi.mocked(participantConnecte).mockResolvedValueOnce({ ...participant, edition: ancienne });
    const html = await rendreBonPlan();
    expect(html).not.toContain("Mon espace CLOVES");
  });

  // Espace consultable en lecture seule 30 jours après le rendez-vous : Bon plan en reste l'accès direct.
  describe("après le rendez-vous de l'édition publiée", () => {
    const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
    /** Édition publiée (pas encore remplacée par la suivante) dont le rendez-vous a eu lieu il y a `jours` jours. */
    const rendezVousIlYA = (jours: number) =>
      creerEditionCloves(db, {
        inscriptionsFermeesLe: dans(-jours - 40), selectionOuverteLe: dans(-jours - 35), matchsRevelesLe: dans(-jours - 25),
        choixFinalOuvertLe: dans(-jours - 15), choixFinalFermeLe: dans(-jours - 10), rendezVousLe: dans(-jours),
      });
    /** Membre connecté inscrit à `edition`, vu par participantConnecte. */
    async function inscrit(edition: Awaited<ReturnType<typeof rendezVousIlYA>>) {
      const membre = await creerMembre(db);
      vi.mocked(exigerMembre).mockResolvedValue(membre);
      const participant = await creerParticipantCloves(db, edition.id, { membreId: membre.id });
      vi.mocked(participantConnecte).mockResolvedValue({ ...participant, edition });
    }
    beforeEach(() => {
      vi.mocked(participantConnecte).mockReset();
      vi.mocked(participantConnecte).mockResolvedValue(null);
    });

    it("membre inscrit, 5 jours après : la carte reste, avec « Mon espace CLOVES »", async () => {
      await inscrit(await rendezVousIlYA(5));
      const html = await rendreBonPlan();
      expect(html).toMatch(/<h2[^>]*>Édition février 2027<\/h2>/);
      expect(html).toMatch(/<a[^>]*href="\/cloves\/espace"[^>]*>[^<]*Mon espace CLOVES/);
    });

    it("membre non inscrit, 5 jours après : plus de carte", async () => {
      vi.mocked(exigerMembre).mockResolvedValue(await creerMembre(db));
      await rendezVousIlYA(5);
      const html = await rendreBonPlan();
      expect(html).not.toContain("Édition février 2027");
      expect(html).not.toContain('href="/cloves"');
      expect(html).not.toContain('href="/cloves/espace"');
    });

    it("membre inscrit, 31 jours après (espace fermé) : plus de carte", async () => {
      await inscrit(await rendezVousIlYA(31));
      const html = await rendreBonPlan();
      expect(html).not.toContain("Édition février 2027");
      expect(html).not.toContain('href="/cloves/espace"');
    });
  });
});
