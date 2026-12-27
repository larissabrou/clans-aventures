// Tests adverses de la phase 3 de CLOVES (docs/superpowers/plans/2026-12-25-cloves-3-profils-matchs.md) :
// sélection (limite exacte, cœurs simultanés, cibles refusées, phase contrôlée côté serveur), matchs (réciprocité,
// révélation à la borne, symétrie, exclusions), compteurs, et e-mails « sélection ouverte » / « matchs révélés »
// (une seule fois, sans l'identité d'un autre participant).
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DonneesEdition, EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  clovesEditions,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  type StatutParticipant,
} from "@/lib/db/schema";
import type { TacheNotification } from "@/lib/jobs";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : session simulée.
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Participant de la session simulé (Server Function) ; le reste du module reste réel.
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => base.participant),
}));
// File d'envoi des e-mails, Meta et envoi d'e-mails : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const { basculerSelection, profilsVisibles } = await import("@/lib/cloves/profils");
const { compterMatchs, compteursMatching, matchsDe, sontMatches } = await import("@/lib/cloves/matchs");
const { statistiquesEdition } = await import("@/lib/cloves/statistiques");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { confirmerPaiementCloves } = await import("@/lib/cloves/paiements");
const { ErreurCloves, modifierEdition } = await import("@/lib/cloves/editions");
const { basculerSelectionCloves } = await import("@/app/cloves/espace/actions");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const AVANT_SELECTION = { inscriptionsFermeesLe: dans(20), selectionOuverteLe: dans(25), matchsRevelesLe: dans(35),
  choixFinalOuvertLe: dans(40), choixFinalFermeLe: dans(43), rendezVousLe: dans(50) };
const EN_SELECTION = { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1), matchsRevelesLe: dans(10),
  choixFinalOuvertLe: dans(15), choixFinalFermeLe: dans(18), rendezVousLe: dans(25) };
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-10), matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15) };

const PLUS_DISPONIBLE = "Ce profil n’est plus disponible.";
const PAS_OUVERTE = "La sélection des profils n’est pas ouverte en ce moment.";
const NON_CONFIRME = "Ta participation doit être confirmée pour choisir des profils.";
const limite = (n: number) => `Limite atteinte (${n} / ${n}) : retire un cœur pour en choisir un autre.`;

let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  vi.mocked(programmerNotification).mockReset();
  vi.mocked(envoyerEmail).mockReset();
  base.participant = null;
  edition = await creerEditionCloves(db, EN_SELECTION);
});
afterEach(() => {
  vi.useRealTimers();
});

async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
}
type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
const femme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, valeurs);
const homme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, { genre: "homme", ...valeurs });
async function hommes(n: number) {
  const liste: ParticipantCloves[] = [];
  for (let i = 0; i < n; i += 1) liste.push(await homme());
  return liste;
}
async function femmes(n: number) {
  const liste: ParticipantCloves[] = [];
  for (let i = 0; i < n; i += 1) liste.push(await femme());
  return liste;
}
const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await choisir(a, b);
  await choisir(b, a);
};
const changerStatut = (p: ParticipantCloves, statut: StatutParticipant) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
const choixDe = (p: ParticipantCloves) => db.select().from(clovesSelections).where(eq(clovesSelections.auteurId, p.id));
const coeur = (p: ParticipantCloves, cible: ParticipantCloves | string) =>
  basculerSelection(connecte(p), typeof cible === "string" ? cible : cible.identifiant!);
const identifiantsDe = async (p: ParticipantCloves) => (await matchsDe(connecte(p))).map((m) => m.identifiant);

/**
 * Exécute `travail` avec l'horloge de Node arrêtée à `instant` : seul Date est simulé (la base et ses minuteries
 * tournent normalement), pour viser une borne du calendrier à la milliseconde près.
 */
async function aLInstant<T>(instant: Date, travail: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
  try {
    return await travail();
  } finally {
    vi.useRealTimers();
  }
}
const decale = (date: Date, ms: number) => new Date(date.getTime() + ms);

describe("basculerSelection : limite exacte de l'édition", () => {
  it.each([1, 3, 5])("limite %i : exactement autant de cœurs (totaux 1 à n), le suivant refusé sans rien écrire", async (n) => {
    await changerEdition({ selectionsMax: n });
    const moi = await femme();
    const liste = await hommes(n + 1);
    const totaux: number[] = [];
    for (const h of liste.slice(0, n)) totaux.push((await coeur(moi, h)).total);
    expect(totaux).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    await expect(coeur(moi, liste[n])).rejects.toThrow(limite(n));
    expect((await choixDe(moi)).map((c) => c.cibleId).sort()).toEqual(liste.slice(0, n).map((h) => h.id).sort());
  });

  it("six cœurs envoyés en même temps à 0 / 5 : cinq passent, un seul est refusé", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    const resultats = await Promise.allSettled(liste.map((h) => coeur(moi, h)));
    type Reussi = PromiseFulfilledResult<{ selectionne: boolean; total: number }>;
    const passes = resultats.filter((r): r is Reussi => r.status === "fulfilled");
    const refus = resultats.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(passes).toHaveLength(5);
    expect(refus.map((r) => (r.reason as Error).message)).toEqual([limite(5)]);
    expect(passes.map((r) => r.value.total).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(await choixDe(moi)).toHaveLength(5);
  });

  it("limite 1, quatre onglets qui cliquent ensemble : un seul cœur enregistré", async () => {
    await changerEdition({ selectionsMax: 1 });
    const moi = await femme();
    const liste = await hommes(4);
    const resultats = await Promise.allSettled(liste.map((h) => coeur(moi, h)));
    expect(resultats.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await choixDe(moi)).toHaveLength(1);
  });

  it("à 5 / 5, un retrait puis deux ajouts simultanés : la place libérée n'est prise qu'une fois", async () => {
    const moi = await femme();
    const liste = await hommes(7);
    for (const h of liste.slice(0, 5)) await coeur(moi, h);
    expect(await coeur(moi, liste[0])).toEqual({ selectionne: false, total: 4 });
    const resultats = await Promise.allSettled([coeur(moi, liste[5]), coeur(moi, liste[6])]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await choixDe(moi)).toHaveLength(5);
  });

  it("retrait et ajout envoyés en même temps à 5 / 5 : jamais plus de 5 choix, réponses fidèles à la base", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    for (const h of liste.slice(0, 5)) await coeur(moi, h);
    const [retrait, ajout] = await Promise.allSettled([coeur(moi, liste[0]), coeur(moi, liste[5])]);
    expect(retrait).toMatchObject({ status: "fulfilled", value: { selectionne: false } });
    const enBase = (await choixDe(moi)).map((c) => c.cibleId);
    expect(enBase.length).toBeLessThanOrEqual(5);
    expect(enBase).not.toContain(liste[0].id);
    expect(enBase.includes(liste[5].id)).toBe(ajout.status === "fulfilled");
  });

  it("double clic (deux bascules simultanées du même cœur) : aucune erreur de doublon, jamais deux lignes", async () => {
    const [moi, lui] = [await femme(), await homme()];
    const deux = await Promise.all([coeur(moi, lui), coeur(moi, lui)]);
    expect(deux.map((r) => r.selectionne).sort()).toEqual([false, true]);
    expect(await choixDe(moi)).toEqual([]);
    const trois = await Promise.all([coeur(moi, lui), coeur(moi, lui), coeur(moi, lui)]);
    expect(trois.filter((r) => r.selectionne)).toHaveLength(2);
    expect(await choixDe(moi)).toHaveLength(1);
  });

  it("bascules répétées : chaque retrait libère la place, total exact à chaque réponse", async () => {
    await changerEdition({ selectionsMax: 2 });
    const moi = await femme();
    const [a, b, c] = await hommes(3);
    expect(await coeur(moi, a)).toEqual({ selectionne: true, total: 1 });
    expect(await coeur(moi, b)).toEqual({ selectionne: true, total: 2 });
    await expect(coeur(moi, c)).rejects.toThrow(limite(2));
    expect(await coeur(moi, a)).toEqual({ selectionne: false, total: 1 });
    expect(await coeur(moi, c)).toEqual({ selectionne: true, total: 2 });
    await expect(coeur(moi, a)).rejects.toThrow(limite(2));
    expect(await coeur(moi, b)).toEqual({ selectionne: false, total: 1 });
    expect(await coeur(moi, b)).toEqual({ selectionne: true, total: 2 });
    expect((await choixDe(moi)).map((s) => s.cibleId).sort()).toEqual([b.id, c.id].sort());
  });

  it("limite abaissée par l'équipe pendant la sélection : jamais plus de cœurs comptés que la limite de l'édition", async () => {
    const moi = await femme();
    for (const h of await hommes(5)) await coeur(moi, h);
    // Même formulaire que celui de l'admin : toutes les valeurs de l'édition, seule la limite change.
    const donnees = Object.fromEntries(
      Object.entries(edition).filter(([cle]) => !["id", "statut", "creeLe", "modifieLe"].includes(cle)),
    ) as DonneesEdition;
    const refus = await modifierEdition(edition.id, { ...donnees, selectionsMax: 2 }).then(
      () => null,
      (erreur: unknown) => erreur,
    );
    if (refus !== null) expect(refus).toBeInstanceOf(ErreurCloves);
    const [relue] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, edition.id));
    const choisis = (await profilsVisibles({ ...moi, edition: relue })).filter((p) => p.selectionne);
    // Soit la modification est refusée une fois la sélection ouverte, soit les cœurs restent dans la limite.
    expect(choisis.length).toBeLessThanOrEqual(relue.selectionsMax);
  });
});

describe("basculerSelection : cibles refusées", () => {
  it("cible du même genre refusée, pour une femme comme pour un homme", async () => {
    const [f1, f2] = await femmes(2);
    const [h1, h2] = await hommes(2);
    await expect(coeur(f1, f2)).rejects.toThrow(PLUS_DISPONIBLE);
    await expect(coeur(h1, h2)).rejects.toThrow(PLUS_DISPONIBLE);
    expect(await db.select().from(clovesSelections)).toEqual([]);
  });

  it.each(["en_attente", "valide", "refuse", "annule", "exclu"] as const)(
    "cible %s (identifiant gardé) : même refus qu'un profil inexistant, aucun indice",
    async (statut) => {
      const moi = await femme();
      const cible = await homme({ statut });
      await expect(coeur(moi, cible)).rejects.toThrow(PLUS_DISPONIBLE);
      await expect(coeur(moi, "CLV-999")).rejects.toThrow(PLUS_DISPONIBLE);
      expect(await choixDe(moi)).toEqual([]);
    },
  );

  it("cible confirmée de l'autre genre dans une autre édition, publiée comme archivée : refusée", async () => {
    const moi = await femme();
    for (const statut of ["publiee", "archivee"] as const) {
      const autre = await creerEditionCloves(db, { ...EN_SELECTION, statut });
      const ailleurs = await creerParticipantCloves(db, autre.id, { genre: "homme" });
      await expect(coeur(moi, ailleurs)).rejects.toThrow(PLUS_DISPONIBLE);
    }
    expect(await choixDe(moi)).toEqual([]);
  });

  it("cœur envoyé pendant l'exclusion de la cible : jamais compté pour un profil exclu", async () => {
    const moi = await femme();
    const [lui, autre] = await hommes(2);
    await Promise.allSettled([coeur(moi, lui), changerStatut(lui, "exclu")]);
    expect(await profilsVisibles(connecte(moi))).toEqual([expect.objectContaining({ identifiant: autre.identifiant })]);
    expect(await coeur(moi, autre)).toEqual({ selectionne: true, total: 1 });
  });

  it("cible confirmée sans date de naissance (purgée) : refusée", async () => {
    const moi = await femme();
    const purge = await homme({ dateNaissance: null });
    await expect(coeur(moi, purge)).rejects.toThrow(PLUS_DISPONIBLE);
  });

  it.each(
    [
      "",
      " ",
      "CLV-",
      "CLV-%",
      "%",
      "_",
      "*",
      "' OR '1'='1",
      "CLV-001' OR '1'='1' --",
      "CLV-001'; delete from cloves_selections; --",
      "x".repeat(5_000),
      "null",
    ].map((v) => [v.length > 60 ? `de ${v.length} caractères` : JSON.stringify(v), v]),
  )("identifiant malveillant %s : refusé, rien n'est écrit ni effacé", async (_, malveillant) => {
    const moi = await femme();
    // Le premier profil, compatible et non choisi, est celui qu'un joker ou une injection viserait.
    const [, autre] = await hommes(2);
    await coeur(moi, autre);
    await expect(coeur(moi, malveillant)).rejects.toThrow(PLUS_DISPONIBLE);
    expect((await choixDe(moi)).map((c) => c.cibleId)).toEqual([autre.id]);
  });

  it("variantes d'un identifiant existant (casse, espaces, jokers SQL, tiret typographique) : refusées", async () => {
    const moi = await femme();
    const lui = await homme();
    const id = lui.identifiant!;
    for (const variante of [id.toLowerCase(), ` ${id}`, `${id} `, `${id.slice(0, -1)}_`, `${id.slice(0, -1)}%`,
      id.replace("-", "‐"), `${id}\n`]) {
      await expect(coeur(moi, variante)).rejects.toThrow(PLUS_DISPONIBLE);
    }
    expect(await choixDe(moi)).toEqual([]);
  });
});

describe("basculerSelection : phase et droits contrôlés côté serveur", () => {
  it("bornes exactes : refusé 1 ms avant l'ouverture, accepté à l'ouverture pile et 1 ms avant la révélation, refusé à la révélation pile", async () => {
    const moi = await femme();
    const [a, b, c] = await hommes(3);
    await aLInstant(decale(edition.selectionOuverteLe, -1), async () => {
      await expect(coeur(moi, a)).rejects.toThrow(PAS_OUVERTE);
      expect(await profilsVisibles(connecte(moi))).toEqual([]);
    });
    await aLInstant(edition.selectionOuverteLe, async () => {
      expect(await coeur(moi, a)).toEqual({ selectionne: true, total: 1 });
      expect(await profilsVisibles(connecte(moi))).toHaveLength(3);
    });
    await aLInstant(decale(edition.matchsRevelesLe, -1), async () => {
      expect(await coeur(moi, b)).toEqual({ selectionne: true, total: 2 });
    });
    await aLInstant(edition.matchsRevelesLe, async () => {
      await expect(coeur(moi, c)).rejects.toThrow(PAS_OUVERTE); // pas d'ajout
      await expect(coeur(moi, a)).rejects.toThrow(PAS_OUVERTE); // ni de retrait : choix figés
    });
    expect((await choixDe(moi)).map((s) => s.cibleId).sort()).toEqual([a.id, b.id].sort());
  });

  it.each(["archivee", "brouillon"] as const)("édition %s aux dates de la sélection : refusé", async (statut) => {
    await changerEdition({ statut });
    const [moi, lui] = [await femme(), await homme()];
    await expect(coeur(moi, lui)).rejects.toThrow(PAS_OUVERTE);
    expect(await choixDe(moi)).toEqual([]);
  });

  it("ordre des contrôles : la phase, puis le statut relu en base, puis le profil, puis la limite", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    const exclueDepuis = { ...connecte(moi) }; // session ouverte avant l'exclusion
    await changerStatut(moi, "exclu");
    await expect(basculerSelection({ ...exclueDepuis, edition: { ...edition, ...EN_ECHANGES } }, "CLV-999"))
      .rejects.toThrow(PAS_OUVERTE);
    await expect(basculerSelection(exclueDepuis, "CLV-999")).rejects.toThrow(NON_CONFIRME);
    await changerStatut(moi, "confirme");
    for (const h of liste.slice(0, 5)) await coeur(moi, h);
    const exclu = await homme({ statut: "exclu" });
    await expect(coeur(moi, "CLV-999")).rejects.toThrow(PLUS_DISPONIBLE);
    await expect(coeur(moi, exclu)).rejects.toThrow(PLUS_DISPONIBLE);
    await expect(coeur(moi, liste[5])).rejects.toThrow(limite(5));
    // À la limite, retirer reste toujours possible.
    expect(await coeur(moi, liste[0])).toEqual({ selectionne: false, total: 4 });
  });

  describe("Server Function basculerSelectionCloves", () => {
    /** Session d'une participante confirmée ; identifiants posés à la main (forme CLV-123 que la Server Function exige). */
    async function session() {
      const moi = await femme({ identifiant: "CLV-101" });
      const lui = await homme({ identifiant: "CLV-102" });
      base.participant = connecte(moi);
      return { moi, lui };
    }

    it.each([
      ["undefined", undefined],
      ["null", null],
      ["un nombre", 102],
      ["un tableau", ["CLV-102"]],
      ["un objet qui se lit CLV-102", { toString: () => "CLV-102" }],
      ["un retour à la ligne final", "CLV-102\n"],
      ["un retour à la ligne initial", "\nCLV-102"],
      ["une espace", " CLV-102"],
      ["des minuscules", "clv-102"],
      ["des chiffres arabes", "CLV-١٠٢"],
      ["des caractères pleine chasse", "ＣＬＶ-１０２"],
      ["un joker SQL %", "CLV-10%"],
      ["un joker SQL _", "CLV-1_2"],
      ["un octet nul", "CLV-102\u0000"],
      ["une injection", "CLV-102' OR '1'='1"],
    ])("%s : refus sans erreur ni écriture", async (_, entree) => {
      await session();
      expect(await basculerSelectionCloves(entree as never)).toEqual({ ok: false, message: PLUS_DISPONIBLE });
      expect(await db.select().from(clovesSelections)).toEqual([]);
    });

    it("toujours au nom du participant de la session : un argument en trop est ignoré", async () => {
      const { moi, lui } = await session();
      const autre = await femme({ identifiant: "CLV-103" });
      const action = basculerSelectionCloves as unknown as (...args: unknown[]) => Promise<unknown>;
      expect(await action("CLV-102", autre.id, { auteurId: autre.id })).toEqual({ ok: true, selectionne: true, total: 1 });
      expect(await db.select().from(clovesSelections)).toMatchObject([{ auteurId: moi.id, cibleId: lui.id }]);
    });

    it("session ouverte avant l'exclusion, ou hors de la phase : refus métier renvoyé, rien d'écrit", async () => {
      const { moi } = await session();
      await changerStatut(moi, "exclu");
      expect(await basculerSelectionCloves("CLV-102")).toEqual({ ok: false, message: NON_CONFIRME });
      await changerStatut(moi, "confirme");
      base.participant = { ...connecte(moi), edition: { ...edition, ...EN_ECHANGES } };
      expect(await basculerSelectionCloves("CLV-102")).toEqual({ ok: false, message: PAS_OUVERTE });
      expect(await db.select().from(clovesSelections)).toEqual([]);
    });
  });
});

describe("matchsDe et sontMatches", () => {
  it("révélation à la borne exacte : rien 1 ms avant, le match à matchsRevelesLe pile ; jamais choix modifiable et matchs visibles ensemble", async () => {
    const [a, b] = [await femme(), await homme()];
    await aLInstant(decale(edition.matchsRevelesLe, -1), async () => {
      await coeur(a, b);
      await coeur(b, a);
      expect(await matchsDe(connecte(a))).toEqual([]);
      expect(await matchsDe(connecte(b))).toEqual([]);
    });
    await aLInstant(edition.matchsRevelesLe, async () => {
      expect(await identifiantsDe(a)).toEqual([b.identifiant]);
      expect(await identifiantsDe(b)).toEqual([a.identifiant]);
      await expect(coeur(a, b)).rejects.toThrow(PAS_OUVERTE);
    });
  });

  it("pendant la sélection, un choix devenu réciproque ne se voit nulle part, ni d'un côté ni de l'autre", async () => {
    const [a, b] = [await femme(), await homme()];
    await coeur(b, a);
    expect(await coeur(a, b)).toEqual({ selectionne: true, total: 1 }); // même réponse qu'un choix non réciproque
    expect((await profilsVisibles(connecte(b))).map((p) => p.selectionne)).toEqual([true]);
    expect(await matchsDe(connecte(a))).toEqual([]);
    expect(await matchsDe(connecte(b))).toEqual([]);
  });

  it("réciprocité stricte : un seul sens, ou deux choix qui ne se croisent pas, ne forment aucun match", async () => {
    await changerEdition(EN_ECHANGES);
    const [a, c] = await femmes(2);
    const [b, d] = await hommes(2);
    await choisir(a, b);
    await choisir(b, c);
    await choisir(c, d);
    await choisir(d, a);
    for (const p of [a, b, c, d]) expect(await matchsDe(connecte(p))).toEqual([]);
    for (const [x, y] of [[a, b], [b, c], [c, d], [d, a]]) {
      expect([await sontMatches(edition.id, x.id, y.id), await sontMatches(edition.id, y.id, x.id)]).toEqual([false, false]);
    }
    expect(await compterMatchs(edition.id)).toBe(0);
  });

  it("graphe de choix avec exclusion et annulation : matchsDe, sontMatches et les compteurs concordent, symétriques", async () => {
    await changerEdition(EN_ECHANGES);
    const fs = await femmes(4);
    const hs = await hommes(4);
    // Choix déterministes, un peu de tout : réciproques, à sens unique, multiples.
    for (const [i, f] of fs.entries()) {
      for (const [j, h] of hs.entries()) {
        if ((i * 3 + j) % 4 < 2) await choisir(f, h);
        if ((i + j * 2) % 3 === 0) await choisir(h, f);
      }
    }
    // Bruit : une autre édition où tout le monde se choisit.
    const autre = await creerEditionCloves(db, { ...EN_ECHANGES, statut: "archivee" });
    const af = await creerParticipantCloves(db, autre.id);
    const ah = await creerParticipantCloves(db, autre.id, { genre: "homme" });
    await matcher(af, ah);
    await changerStatut(fs[3], "exclu");
    await changerStatut(hs[2], "annule");

    const tous = [...fs, ...hs];
    const statuts = new Map((await db.select().from(clovesParticipants)).map((p) => [p.id, p.statut]));
    const confirme = (p: ParticipantCloves) => statuts.get(p.id) === "confirme";
    const selections = await db.select().from(clovesSelections).where(eq(clovesSelections.editionId, edition.id));
    const choisit = (x: ParticipantCloves, y: ParticipantCloves) =>
      selections.some((s) => s.auteurId === x.id && s.cibleId === y.id);
    const attendu = (x: ParticipantCloves, y: ParticipantCloves) =>
      confirme(x) && confirme(y) && choisit(x, y) && choisit(y, x);

    let paires = 0;
    for (const x of tous) {
      const partenaires = tous.filter((y) => attendu(x, y));
      paires += partenaires.length;
      const vue = confirme(x) ? await identifiantsDe(x) : await matchsDe({ ...connecte(x), statut: statuts.get(x.id)! });
      expect(vue).toEqual(confirme(x) ? partenaires.map((y) => y.identifiant).sort() : []);
      for (const y of tous) {
        const [xy, yx] = [await sontMatches(edition.id, x.id, y.id), await sontMatches(edition.id, y.id, x.id)];
        expect([xy, yx]).toEqual([attendu(x, y), attendu(x, y)]);
      }
    }
    expect(paires % 2).toBe(0);
    expect(paires).toBeGreaterThan(0);
    expect(await compterMatchs(edition.id)).toBe(paires / 2);
    const confirmes = tous.filter(confirme);
    expect(await compteursMatching(edition.id)).toEqual({
      participants: confirmes.length,
      selections: selections.filter((s) => confirmes.some((p) => p.id === s.auteurId) && confirmes.some((p) => p.id === s.cibleId)).length,
      matchs: paires / 2,
      sansMatch: confirmes.filter((x) => !tous.some((y) => attendu(x, y))).length,
    });
    expect(await compterMatchs(autre.id)).toBe(1);
  });

  it.each(["exclu", "annule"] as const)("match devenu %s : retiré des deux côtés, de sontMatches et des compteurs", async (statut) => {
    await changerEdition(EN_ECHANGES);
    const a = await femme();
    const [b, c] = await hommes(2);
    await matcher(a, b);
    await matcher(a, c);
    expect(await compterMatchs(edition.id)).toBe(2);
    await changerStatut(b, statut);
    expect(await identifiantsDe(a)).toEqual([c.identifiant]);
    expect(await matchsDe({ ...connecte(b), statut })).toEqual([]);
    expect(await matchsDe(connecte(b))).toEqual([]); // même avec une session restée « confirmé »
    expect([await sontMatches(edition.id, a.id, b.id), await sontMatches(edition.id, b.id, a.id)]).toEqual([false, false]);
    expect(await compterMatchs(edition.id)).toBe(1);
    expect(await compteursMatching(edition.id)).toMatchObject({ participants: 2, matchs: 1, sansMatch: 0 });
    expect((await statistiquesEdition(edition.id)).matchs).toBe(1);
  });

  it("sélections réciproques entre deux éditions (données incohérentes) : aucun match nulle part", async () => {
    await changerEdition(EN_ECHANGES);
    const autre = await creerEditionCloves(db, { ...EN_ECHANGES, statut: "archivee" });
    const a = await femme();
    const b = await creerParticipantCloves(db, autre.id, { genre: "homme" });
    await choisir(a, b);
    await choisir(b, a);
    expect(await matchsDe(connecte(a))).toEqual([]);
    expect(await matchsDe({ ...b, edition: autre })).toEqual([]);
    for (const id of [edition.id, autre.id]) {
      expect(await sontMatches(id, a.id, b.id)).toBe(false);
      expect(await compterMatchs(id)).toBe(0);
    }
  });

  it("vue anonyme : aucune donnée d'identité (id, prénom, nom, email, téléphone, fiche membre, date de naissance)", async () => {
    await changerEdition(EN_ECHANGES);
    const membre = await creerMembre(db);
    const a = await femme({ prenom: "Mariam", nom: "Diabaté" });
    const b = await homme({ prenom: "Yao", nom: "Kouassi", membreId: membre.id, dateNaissance: "1994-03-12" });
    await matcher(a, b);
    const matchs = await matchsDe(connecte(a));
    const profils = await profilsVisibles(connecte(a));
    expect(matchs.map((m) => Object.keys(m).sort())).toEqual([["age", "bloque", "identifiant", "interets", "nonLus", "presentation"]]);
    expect(profils.map((p) => Object.keys(p).sort())).toEqual([["age", "identifiant", "interets", "presentation", "selectionne"]]);
    const vues = JSON.stringify([matchs, profils, await matchsDe(connecte(b))]);
    for (const valeur of [a.id, b.id, "Yao", "Kouassi", "Mariam", "Diabaté", b.email, b.telephone, a.email, a.telephone,
      membre.id, membre.numero!, "1994-03-12"]) {
      expect(vues).not.toContain(valeur);
    }
  });

  it("après la révélation, un cœur refusé ne défait ni ne crée de match", async () => {
    await changerEdition(EN_ECHANGES);
    const a = await femme();
    const [b, c] = await hommes(2);
    await matcher(a, b);
    await choisir(c, a);
    await expect(coeur(a, b)).rejects.toThrow(PAS_OUVERTE);
    await expect(coeur(a, c)).rejects.toThrow(PAS_OUVERTE);
    expect(await identifiantsDe(a)).toEqual([b.identifiant]);
    expect(await compterMatchs(edition.id)).toBe(1);
  });
});

describe("compterMatchs et compteurs de l'admin", () => {
  it("graphe complet 3 × 4 : 12 matchs, chacun compté une fois, isolés par édition ; une exclusion retire les siens", async () => {
    const fs = await femmes(3);
    const hs = await hommes(4);
    for (const f of fs) for (const h of hs) await matcher(f, h);
    const autre = await creerEditionCloves(db, { ...EN_SELECTION, statut: "archivee" });
    const [af1, af2] = [await creerParticipantCloves(db, autre.id), await creerParticipantCloves(db, autre.id)];
    const ah = await creerParticipantCloves(db, autre.id, { genre: "homme" });
    await matcher(af1, ah);
    await matcher(af2, ah);
    expect(await compterMatchs(edition.id)).toBe(12);
    expect(await compterMatchs(autre.id)).toBe(2);
    expect(await compteursMatching(edition.id)).toEqual({ participants: 7, selections: 24, matchs: 12, sansMatch: 0 });
    await changerStatut(fs[0], "exclu");
    expect(await compterMatchs(edition.id)).toBe(8);
    expect(await compteursMatching(edition.id)).toEqual({ participants: 6, selections: 16, matchs: 8, sansMatch: 0 });
    expect((await statistiquesEdition(edition.id)).matchs).toBe(8);
  });

  it("compteurs de l'admin : des nombres seulement, aucune identité ni identifiant", async () => {
    const a = await femme({ prenom: "Mariam", nom: "Diabaté" });
    const b = await homme({ prenom: "Yao", nom: "Kouassi" });
    await matcher(a, b);
    const compteurs = await compteursMatching(edition.id);
    expect(Object.values(compteurs).every((v) => typeof v === "number")).toBe(true);
    const tout = JSON.stringify([compteurs, await statistiquesEdition(edition.id)]);
    expect(tout).not.toMatch(/CLV-|@example\.com|Mariam|Yao|Diabaté|Kouassi|[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
});

describe("e-mails « sélection ouverte » et « matchs révélés »", () => {
  type EmailPhase = Extract<TacheNotification, { modele: "cloves-phase" }>;
  const emailsDePhase = () => vi.mocked(programmerNotification).mock.calls.map(([t]) => t)
    .filter((t): t is EmailPhase => t.modele === "cloves-phase");
  /** Nombre d'e-mails par destinataire et par étape (« adresse etape » → nombre). */
  const decompte = () => emailsDePhase().reduce<Record<string, number>>((total, t) => {
    const cle = `${t.email} ${t.etape}`;
    total[cle] = (total[cle] ?? 0) + 1;
    return total;
  }, {});
  const unDeChaque = (personnes: ParticipantCloves[], etapes: EmailPhase["etape"][]) =>
    Object.fromEntries(personnes.flatMap((p) => etapes.map((etape) => [`${p.email} ${etape}`, 1])));
  const QUINZE_MINUTES = 15 * 60_000;

  beforeEach(() => changerEdition(AVANT_SELECTION));

  it("passages répétés toutes les 15 min aux moments clés, jusqu'après le rendez-vous : un e-mail de chaque étape par confirmé", async () => {
    const confirmes = [await femme(), await homme(), await homme()];
    const instants = [
      decale(edition.selectionOuverteLe, -QUINZE_MINUTES), edition.selectionOuverteLe,
      decale(edition.selectionOuverteLe, QUINZE_MINUTES), decale(edition.selectionOuverteLe, JOUR),
      decale(edition.matchsRevelesLe, -QUINZE_MINUTES), edition.matchsRevelesLe,
      decale(edition.matchsRevelesLe, QUINZE_MINUTES), decale(edition.choixFinalOuvertLe, QUINZE_MINUTES),
      decale(edition.choixFinalFermeLe, QUINZE_MINUTES), decale(edition.rendezVousLe, QUINZE_MINUTES),
      decale(edition.rendezVousLe, JOUR),
    ];
    for (const instant of instants) await avancerEditionsCloves(instant);
    expect(decompte()).toEqual(unDeChaque(confirmes, ["selection", "matchs"]));
  });

  it("tâche en double (passages simultanés) : un seul e-mail par confirmé, chaque clé faite une fois", async () => {
    const confirmes = [await femme(), await homme()];
    const selection = decale(edition.selectionOuverteLe, 60_000);
    const faites1 = await Promise.all([avancerEditionsCloves(selection), avancerEditionsCloves(selection)]);
    expect(faites1.flat().sort()).toEqual(["annulation_non_payes", "email_selection"]);
    const matchs = decale(edition.matchsRevelesLe, 60_000);
    const faites2 = await Promise.all([1, 2, 3].map(() => avancerEditionsCloves(matchs)));
    expect(faites2.flat()).toEqual(["email_matchs"]);
    expect(decompte()).toEqual(unDeChaque(confirmes, ["selection", "matchs"]));
  });

  it("bornes exactes : rien 1 ms avant l'échéance, l'e-mail part à l'échéance pile", async () => {
    const moi = await femme();
    await avancerEditionsCloves(decale(edition.selectionOuverteLe, -1));
    expect(emailsDePhase()).toEqual([]);
    await avancerEditionsCloves(edition.selectionOuverteLe);
    expect(decompte()).toEqual(unDeChaque([moi], ["selection"]));
    await avancerEditionsCloves(decale(edition.matchsRevelesLe, -1));
    expect(decompte()).toEqual(unDeChaque([moi], ["selection"]));
    await avancerEditionsCloves(edition.matchsRevelesLe);
    expect(decompte()).toEqual(unDeChaque([moi], ["selection", "matchs"]));
  });

  it("première passe après la fermeture du choix final : ni sélection ni matchs (étapes périmées)", async () => {
    await femme();
    await avancerEditionsCloves(decale(edition.choixFinalFermeLe, 60_000));
    expect(emailsDePhase()).toEqual([]);
  });

  it("seulement les confirmés de l'édition : ni les autres statuts, ni une autre édition (archivée, brouillon)", async () => {
    const confirmes = [await femme(), await homme()];
    await femme({ statut: "en_attente", identifiant: null });
    await homme({ statut: "valide", identifiant: null });
    await femme({ statut: "refuse", identifiant: null });
    await homme({ statut: "annule" });
    await femme({ statut: "exclu" });
    for (const statut of ["archivee", "brouillon"] as const) {
      const autre = await creerEditionCloves(db, { ...AVANT_SELECTION, statut });
      await creerParticipantCloves(db, autre.id);
      await creerParticipantCloves(db, autre.id, { genre: "homme" });
    }
    await avancerEditionsCloves(decale(edition.selectionOuverteLe, 60_000));
    await avancerEditionsCloves(decale(edition.matchsRevelesLe, 60_000));
    expect(decompte()).toEqual(unDeChaque(confirmes, ["selection", "matchs"]));
  });

  it("une deuxième édition a ses propres e-mails : les clés de la première ne la bloquent pas", async () => {
    const ici = await femme();
    await avancerEditionsCloves(decale(edition.selectionOuverteLe, 60_000));
    const suivante = await creerEditionCloves(db, {
      ...AVANT_SELECTION,
      selectionOuverteLe: decale(edition.selectionOuverteLe, 2 * 60_000),
    });
    const la = await creerParticipantCloves(db, suivante.id, { genre: "homme" });
    await avancerEditionsCloves(decale(suivante.selectionOuverteLe, 60_000));
    expect(decompte()).toEqual(unDeChaque([ici, la], ["selection"]));
  });

  describe("participation confirmée après le passage de la tâche (paiement lancé avant l'ouverture)", () => {
    beforeEach(() => changerEdition(EN_SELECTION));

    /** Participante validée dont le paiement a été lancé avant l'ouverture de la sélection, encore en attente. */
    async function retardataire(reference: string, lanceLe = dans(-2)) {
      const p = await femme({ statut: "valide", identifiant: null, confirmeLe: null });
      await db.insert(clovesPaiements).values({ reference, participantId: p.id, editionId: edition.id, montant: 15_000,
        tarif: "membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "2250101010101",
        creeLe: lanceLe });
      return p;
    }

    it("confirmée après la révélation des matchs : aucun e-mail de sélection périmé", async () => {
      await changerEdition(EN_ECHANGES);
      const deja = await homme();
      const p = await retardataire("CLANS-CLV-ADV3-3", dans(-12));
      await avancerEditionsCloves(new Date());
      expect(await confirmerPaiementCloves("CLANS-CLV-ADV3-3")).toEqual({ resultat: "confirme", participantId: p.id });
      await avancerEditionsCloves(new Date());
      expect(decompte()).toEqual(unDeChaque([deja], ["matchs"]));
    });

    it("confirmée après le passage : un seul e-mail de sélection, rien de plus aux passages suivants", async () => {
      const deja = await homme();
      const p = await retardataire("CLANS-CLV-ADV3-1");
      expect(await avancerEditionsCloves(new Date())).toEqual(["annulation_non_payes", "email_selection"]);
      expect(await confirmerPaiementCloves("CLANS-CLV-ADV3-1")).toEqual({ resultat: "confirme", participantId: p.id });
      await avancerEditionsCloves(new Date());
      await avancerEditionsCloves(decale(new Date(), QUINZE_MINUTES));
      expect(await confirmerPaiementCloves("CLANS-CLV-ADV3-1")).toMatchObject({ resultat: "deja_confirme" });
      expect(decompte()).toEqual(unDeChaque([deja, p], ["selection"]));
    });

    it("confirmée avant le passage : l'e-mail part une seule fois, avec la tâche", async () => {
      const p = await retardataire("CLANS-CLV-ADV3-2");
      expect(await confirmerPaiementCloves("CLANS-CLV-ADV3-2")).toEqual({ resultat: "confirme", participantId: p.id });
      expect(emailsDePhase()).toEqual([]);
      await avancerEditionsCloves(new Date());
      await avancerEditionsCloves(new Date());
      expect(decompte()).toEqual(unDeChaque([p], ["selection"]));
    });
  });

  it("contenu : aucune identité ni identifiant d'un autre participant ; même e-mail des matchs avec ou sans match", async () => {
    const mariam = await femme({ prenom: "Mariam", nom: "Diabaté" });
    const adjoua = await femme({ prenom: "Adjoua", nom: "Kouamé" });
    const yao = await homme({ prenom: "Yao", nom: "Kouassi" });
    const ismael = await homme({ prenom: "Ismaël", nom: "Bamba" });
    const sekou = await homme({ prenom: "Sékou", nom: "Touré", statut: "exclu" });
    const tous = [mariam, adjoua, yao, ismael, sekou];
    await matcher(mariam, yao);
    await choisir(ismael, adjoua); // choix reçu sans réciprocité
    await avancerEditionsCloves(decale(edition.selectionOuverteLe, 60_000));
    await avancerEditionsCloves(decale(edition.matchsRevelesLe, 60_000));

    const envois = emailsDePhase();
    expect(envois).toHaveLength(8);
    const rendus = new Map<string, { a: string; sujet: string; texte: string; html: string }>();
    for (const t of envois) {
      // Seuls ces champs : ni identifiant CLV, ni rien d'un autre participant.
      expect(Object.keys(t).sort()).toEqual(["dateLimite", "email", "etape", "modele", "prenom", "titre"]);
      vi.mocked(envoyerEmail).mockClear();
      await envoyerNotification(t);
      const [email] = vi.mocked(envoyerEmail).mock.calls[0];
      rendus.set(`${t.email} ${t.etape}`, email);
      const destinataire = tous.find((p) => p.email === t.email)!;
      expect(email.a).toBe(destinataire.email);
      expect(email.html).toContain(`Bonjour ${destinataire.prenom},`);
      const contenu = `${email.sujet}\n${email.texte}\n${email.html}`;
      expect(contenu).not.toMatch(/CLV-/);
      for (const autre of tous.filter((p) => p !== destinataire)) {
        for (const valeur of [autre.prenom, autre.nom, autre.email, autre.telephone, autre.identifiant!]) {
          expect(contenu).not.toContain(valeur);
        }
      }
    }
    // Rien ne trahit un match ni un choix reçu : à prénom près, le même e-mail pour tous.
    const neutre = (cle: string, prenom: string) => {
      const { sujet, texte, html } = rendus.get(cle)!;
      return [sujet, texte, html].map((partie) => partie.replaceAll(prenom, "…"));
    };
    for (const etape of ["selection", "matchs"]) {
      const reference = neutre(`${mariam.email} ${etape}`, "Mariam");
      for (const p of [adjoua, yao, ismael]) expect(neutre(`${p.email} ${etape}`, p.prenom)).toEqual(reference);
    }
  });
});
