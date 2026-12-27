// CLOVES sous concurrence réelle, sur une vraie base PostgreSQL (npm run test:postgres) : chaque appel lancé par
// Promise.all part sur sa propre connexion du Pool. On vérifie ce que PGlite (une seule connexion, transactions
// l'une après l'autre) ne peut pas prouver : verrous, interblocages (40P01), contraintes uniques sous concurrence
// (23505), « une seule fois » des tâches et des emails. Les fonctions appelées sont celles de src/lib/cloves/*
// (et de src/lib/auth.ts pour les codes) ; seuls la file d'emails, Meta, la passerelle et les cookies sont simulés.
//
// Une erreur métier (ErreurCloves, message affichable) est une issue normale d'une course perdue ; toute autre
// erreur (interblocage, doublon refusé par un index unique…) est rapportée avec son code PostgreSQL.
import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { formaterIdentifiant } from "@/lib/cloves/regles";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesExclusions,
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSessions,
  clovesSignalements,
  clovesTachesFaites,
  codesConnexion,
} from "@/lib/db/schema";
import type { TacheNotification } from "@/lib/jobs";
import type { Notification } from "@/lib/notifications";
import { creerEditionCloves, creerParticipantCloves } from "../tests/setup/fabriques";
import {
  codePg,
  creerBasePostgres,
  enMemeTemps,
  erreursInattendues,
  pourFabriques,
  viderBase,
  type BasePostgres,
  type Issue,
} from "./setup";

// Le code testé utilise la vraie base PostgreSQL de test (Pool de plusieurs connexions) à la place de DATABASE_URL.
const base = vi.hoisted(() => ({ db: undefined as unknown, pool: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
  get pool() {
    return base.pool;
  },
}));
// File d'envoi des emails simulée et comptée ; la courte pause élargit les fenêtres de course.
vi.mock("@/lib/jobs", () => ({
  programmerNotification: vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }),
}));
// Envoi immédiat (codes de connexion) simulé et compté.
vi.mock("@/lib/notifications", () => ({ envoyerNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
// Cookies de Next.js absents hors requête : simulés (ouverture d'une session CLOVES).
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined })),
}));
// Passerelle : seule la relecture du statut est simulée (webhook et relecture automatique la rappellent).
vi.mock("@/lib/paiement/gateway", async (original) => ({
  ...(await original<typeof import("@/lib/paiement/gateway")>()),
  statutPaiement: vi.fn(),
}));

const { programmerNotification } = await import("@/lib/jobs");
const { envoyerNotification } = await import("@/lib/notifications");
const { signalerAMeta } = await import("@/lib/meta-conversions");
const { statutPaiement } = await import("@/lib/paiement/gateway");
const { ErreurCloves, placesRestantes, publierEdition } = await import("@/lib/cloves/editions");
const { inscrireParticipant, validerParticipant, refuserParticipant, exclureParIdentifiant } = await import(
  "@/lib/cloves/participants"
);
const { enregistrerPaiementCloves, confirmerPaiementCloves } = await import("@/lib/cloves/paiements");
const { suivrePaiementCloves, relancerPaiementsClovesEnAttente } = await import("@/lib/paiement/suivi-cloves");
const { emettreCode, validerCode } = await import("@/lib/auth");
const { envoyerCodeCloves, connexionCloves } = await import("@/lib/cloves/sessions");
const { basculerSelection } = await import("@/lib/cloves/profils");
const { compterMatchs, compteursMatching, sontMatches } = await import("@/lib/cloves/matchs");
const { envoyerMessageCloves, signaler, bloquer } = await import("@/lib/cloves/messagerie");
const { choisirFinal, figerDuos, resultatFinal, rendezVousAdmin } = await import("@/lib/cloves/final");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { purgerEdition } = await import("@/lib/cloves/purge");

/** Nombre de répétitions de chaque course (TEST_POSTGRES_REPETITIONS, 5 par défaut). */
const REPETITIONS = Number(process.env.TEST_POSTGRES_REPETITIONS ?? 5);

let db: BasePostgres;
let pool: Pool;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, pool, fermer } = await creerBasePostgres());
  base.db = db;
  base.pool = pool;
});
afterAll(() => fermer());

const numeros = new Map<number, number>();
beforeEach(async () => {
  await viderBase(db);
  numeros.clear();
  vi.mocked(programmerNotification).mockClear();
  vi.mocked(envoyerNotification).mockClear();
  vi.mocked(signalerAMeta).mockClear();
  vi.mocked(statutPaiement).mockReset();
});

// ---------- Fabriques et outils ----------

const MINUTE = 60_000;
const HEURE = 60 * MINUTE;
const JOUR = 24 * HEURE;
const dans = (ms: number) => new Date(Date.now() + ms);
const f = () => pourFabriques(db);

type Moment =
  | "inscriptions"
  | "selection"
  | "echanges"
  | "choix_final"
  | "apres_fermeture"
  | "veille"
  | "purge";

/** Calendrier d'une édition publiée dont la phase, à l'heure réelle, est `moment`. */
function calendrier(moment: Moment): Partial<typeof clovesEditions.$inferInsert> {
  const dates = (insc: number, sel: number, matchs: number, ouvert: number, ferme: number, rdv: number) => ({
    inscriptionsFermeesLe: dans(insc),
    selectionOuverteLe: dans(sel),
    matchsRevelesLe: dans(matchs),
    choixFinalOuvertLe: dans(ouvert),
    choixFinalFermeLe: dans(ferme),
    rendezVousLe: dans(rdv),
  });
  switch (moment) {
    case "inscriptions":
      return {};
    case "selection":
      return dates(-10 * JOUR, -JOUR, 5 * JOUR, 10 * JOUR, 12 * JOUR, 15 * JOUR);
    case "echanges":
      return dates(-20 * JOUR, -10 * JOUR, -JOUR, 5 * JOUR, 7 * JOUR, 10 * JOUR);
    case "choix_final":
      return dates(-20 * JOUR, -15 * JOUR, -10 * JOUR, -JOUR, 2 * JOUR, 5 * JOUR);
    case "apres_fermeture":
      return dates(-20 * JOUR, -15 * JOUR, -10 * JOUR, -5 * JOUR, -HEURE, 3 * JOUR);
    case "veille":
      return dates(-20 * JOUR, -15 * JOUR, -10 * JOUR, -5 * JOUR, -2 * HEURE, 12 * HEURE);
    case "purge":
      return dates(-130 * JOUR, -125 * JOUR, -120 * JOUR, -110 * JOUR, -100 * JOUR, -91 * JOUR);
  }
}

const edition = (moment: Moment, valeurs: Partial<typeof clovesEditions.$inferInsert> = {}) =>
  creerEditionCloves(f(), { ...calendrier(moment), ...valeurs });

let unique = 0;
/** Participant : confirmé (identifiant CLV de son édition) par défaut ; email et téléphone uniques. */
async function participant(
  e: EditionCloves,
  valeurs: Partial<typeof clovesParticipants.$inferInsert> = {},
): Promise<ParticipantCloves> {
  unique += 1;
  const confirme = (valeurs.statut ?? "confirme") === "confirme";
  let identifiant: string | null = null;
  if (confirme) {
    const n = (numeros.get(e.id) ?? 0) + 1;
    numeros.set(e.id, n);
    identifiant = formaterIdentifiant(n);
  }
  return creerParticipantCloves(f(), e.id, {
    email: `pg${unique}@example.com`,
    telephone: `2250600${String(unique).padStart(6, "0")}`,
    identifiant,
    ...valeurs,
  });
}

const connecte = (p: ParticipantCloves, e: EditionCloves): ParticipantConnecte => ({ ...p, edition: e });

/** Sélections réciproques (match) entre a et b. */
async function matcher(e: EditionCloves, a: ParticipantCloves, b: ParticipantCloves) {
  await db.insert(clovesSelections).values([
    { editionId: e.id, auteurId: a.id, cibleId: b.id },
    { editionId: e.id, auteurId: b.id, cibleId: a.id },
  ]);
}

/** Paiement CLOVES en attente, lancé il y a `minutes` minutes. */
async function paiementEnAttente(e: EditionCloves, p: ParticipantCloves, minutes: number): Promise<string> {
  unique += 1;
  const reference = `CLANS-CLV-PG${unique}`;
  await db.insert(clovesPaiements).values({
    reference,
    participantId: p.id,
    editionId: e.id,
    montant: e.prixNonMembre,
    tarif: "non_membre",
    devise: "XOF",
    operateur: "orange",
    pays: "CI",
    telephoneDebite: p.telephone,
    creeLe: new Date(Date.now() - minutes * MINUTE),
  });
  return reference;
}

/** La passerelle répond « SUCCESS » pour toute référence, avec ce montant. */
function passerelleReussie(montant: number) {
  vi.mocked(statutPaiement).mockImplementation(async () => ({ status: "SUCCESS", is_terminal: true, amount: String(montant) }));
}

const estMetier = (erreur: unknown) => erreur instanceof ErreurCloves;

/** Issues d'une course : réussites, messages des erreurs métier, erreurs inattendues (code PostgreSQL + message). */
function bilan<T>(issues: Issue<T>[]) {
  return {
    reussites: issues.flatMap((i) => (i.ok ? [i.valeur] : [])),
    metier: issues.flatMap((i) => (!i.ok && estMetier(i.erreur) ? [(i.erreur as Error).message] : [])),
    inattendues: erreursInattendues(issues, estMetier),
  };
}

const envois = () => vi.mocked(programmerNotification).mock.calls.map(([tache]) => tache as TacheNotification);
const envoisDe = (modele: TacheNotification["modele"]) => envois().filter((t) => t.modele === modele);

/** Compte les éléments par clé. */
function parCle<T>(elements: T[], cle: (e: T) => string): Record<string, number> {
  const comptes: Record<string, number> = {};
  for (const e of elements) comptes[cle(e)] = (comptes[cle(e)] ?? 0) + 1;
  return comptes;
}

const lignePaiement = async (reference: string) =>
  (await db.select().from(clovesPaiements).where(eq(clovesPaiements.reference, reference)))[0];
const ligneParticipant = async (id: string) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];

/** Verrou tenu par une transaction ouverte sur une connexion à part, jusqu'à `liberer()`. */
async function verrouExterne(requete: string, valeurs: unknown[]) {
  const client = await pool.connect();
  await client.query("begin");
  await client.query(requete, valeurs);
  return {
    liberer: async () => {
      try {
        await client.query("commit");
      } finally {
        client.release();
      }
    },
  };
}

/** Attend que `n` transactions de la base soient bloquées sur un verrou (pg_stat_activity). */
async function attendreBloquees(n: number) {
  const limite = Date.now() + 15_000;
  for (;;) {
    const { rows } = await pool.query<{ n: number }>(
      "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    if (rows[0].n >= n) return;
    if (Date.now() > limite) throw new Error(`${n} transaction(s) bloquée(s) attendue(s), ${rows[0].n} seulement`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const melanger = <T>(liste: T[]) =>
  liste
    .map((valeur) => ({ valeur, tri: Math.random() }))
    .sort((a, b) => a.tri - b.tri)
    .map(({ valeur }) => valeur);

// ---------- Inscriptions, validations et dernière place ----------

describe("inscriptions, validations et dernière place", () => {
  const demande = (n: number) => ({
    prenom: "Mariam",
    nom: "Traoré",
    email: `inscrite${n}@example.com`,
    telephone: `+225 07${String(n).padStart(8, "0")}`,
    dateNaissance: new Date(Date.UTC(new Date().getUTCFullYear() - 30, 0, 15)).toISOString().slice(0, 10),
    genre: "femme" as const,
    interets: ["Nature", "Musique", "Danse"],
    presentation: "J’aime la nature et les soirées entre amis.",
    reglementAccepte: true as const,
  });

  it("la même personne envoie 10 inscriptions en même temps : une seule est enregistrée", async () => {
    const e = await edition("inscriptions");
    for (let r = 0; r < REPETITIONS; r += 1) {
      const issues = await enMemeTemps(Array.from({ length: 10 }, () => () => inscrireParticipant(demande(r), null)));
      const { reussites, metier, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites, `répétition ${r}`).toHaveLength(1);
      expect(new Set(metier)).toEqual(
        new Set(["Une inscription est déjà en cours pour cette édition avec cet email ou ce numéro."]),
      );
      const lignes = await db
        .select({ id: clovesParticipants.id })
        .from(clovesParticipants)
        .where(and(eq(clovesParticipants.editionId, e.id), eq(clovesParticipants.email, `inscrite${r}@example.com`)));
      expect(lignes, `répétition ${r}`).toHaveLength(1);
    }
    expect(envoisDe("cloves-inscription")).toHaveLength(REPETITIONS);
  });

  it("20 personnes différentes s'inscrivent en même temps : toutes enregistrées, sans interblocage", async () => {
    await edition("inscriptions");
    const issues = await enMemeTemps(Array.from({ length: 20 }, (_, n) => () => inscrireParticipant(demande(100 + n), null)));
    const { reussites, inattendues } = bilan(issues);
    expect(inattendues).toEqual([]);
    expect(reussites).toHaveLength(20);
    expect(await db.$count(clovesParticipants)).toBe(20);
  });

  it("dernière place : 10 lancements de paiement simultanés (et 10 côté hommes) n'en acceptent qu'un par genre", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      const e = await edition("inscriptions", { placesFemmes: 3, placesHommes: 1 });
      await participant(e);
      await participant(e);
      const femmes = await Promise.all(Array.from({ length: 10 }, () => participant(e, { statut: "valide" })));
      const hommes = await Promise.all(
        Array.from({ length: 10 }, () => participant(e, { statut: "valide", genre: "homme" })),
      );
      const lancer = (p: ParticipantCloves) => () =>
        enregistrerPaiementCloves(p.id, {
          reference: `CLANS-CLV-L${r}-${p.id}`,
          operateur: "orange",
          pays: "CI",
          telephoneDebite: p.telephone,
        });
      const issues = await enMemeTemps(melanger([...femmes, ...hommes]).map(lancer));
      const { reussites, metier, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites, `répétition ${r}`).toHaveLength(2);
      expect(parCle(metier, (m) => m)).toEqual({ "Complet pour les femmes.": 9, "Complet pour les hommes.": 9 });
      expect(await db.$count(clovesPaiements, eq(clovesPaiements.editionId, e.id))).toBe(2);
      expect(await placesRestantes(e.id)).toEqual({ femmes: 0, hommes: 0 });
    }
  });

  it("dernière place : 10 paiements de personnes différentes confirmés en même temps (webhook + relecture) : une seule place donnée", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      vi.mocked(programmerNotification).mockClear();
      vi.mocked(signalerAMeta).mockClear();
      const e = await edition("inscriptions", { placesFemmes: 3 });
      passerelleReussie(e.prixNonMembre);
      await participant(e);
      await participant(e);
      const candidates = await Promise.all(Array.from({ length: 10 }, () => participant(e, { statut: "valide" })));
      // Lancés il y a 20 minutes : leur réservation a expiré, la place est à qui est confirmé le premier.
      const references = await Promise.all(candidates.map((p) => paiementEnAttente(e, p, 20)));
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>(
          references.flatMap((ref) => [() => confirmerPaiementCloves(ref, e.prixNonMembre), () => suivrePaiementCloves(ref)]),
        ),
      );
      const { inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);

      const confirmes = await db
        .select()
        .from(clovesParticipants)
        .where(and(eq(clovesParticipants.editionId, e.id), eq(clovesParticipants.statut, "confirme")));
      expect(confirmes, `répétition ${r}`).toHaveLength(3);
      expect(new Set(confirmes.map((p) => p.identifiant)).size).toBe(3);
      const paiements = await db.select().from(clovesPaiements).where(eq(clovesPaiements.editionId, e.id));
      expect(paiements.every((p) => p.statut === "reussi")).toBe(true);
      expect(paiements.filter((p) => !p.aRembourser)).toHaveLength(1);
      expect(parCle(paiements.filter((p) => p.aRembourser), (p) => p.motifRemboursement ?? "")).toEqual({
        "Complet pour les femmes": 9,
      });
      expect(envoisDe("cloves-confirme"), `répétition ${r}`).toHaveLength(1);
      expect(signalerAMeta, `répétition ${r}`).toHaveBeenCalledTimes(1);
    }
  });

  it("dernière place : lancements et confirmations mêlés en même temps → jamais plus de confirmés que de places", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      const e = await edition("inscriptions", { placesFemmes: 2 });
      passerelleReussie(e.prixNonMembre);
      await participant(e);
      const anciennes = await Promise.all(Array.from({ length: 5 }, () => participant(e, { statut: "valide" })));
      const references = await Promise.all(anciennes.map((p) => paiementEnAttente(e, p, 20)));
      const nouvelles = await Promise.all(Array.from({ length: 5 }, () => participant(e, { statut: "valide" })));
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...references.flatMap((ref) => [() => confirmerPaiementCloves(ref, e.prixNonMembre), () => suivrePaiementCloves(ref)]),
          ...nouvelles.map((p) => () =>
            enregistrerPaiementCloves(p.id, {
              reference: `CLANS-CLV-M${r}-${p.id}`,
              operateur: "orange",
              pays: "CI",
              telephoneDebite: p.telephone,
            }),
          ),
        ]),
      );
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      const lancements = reussites.filter((v) => typeof v === "object" && v !== null && "montant" in v);
      expect(lancements.length, `répétition ${r}`).toBeLessThanOrEqual(1);
      const confirmees = await db.$count(
        clovesParticipants,
        and(eq(clovesParticipants.editionId, e.id), eq(clovesParticipants.statut, "confirme")),
      );
      expect(confirmees, `répétition ${r}`).toBe(2);
      expect(await placesRestantes(e.id)).toMatchObject({ femmes: 0 });
    }
  });

  it("deux éditions publiées en même temps : une seule reste publiée", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      const a = await edition("inscriptions", { statut: "brouillon" });
      const b = await edition("inscriptions", { statut: "brouillon" });
      const issues = await enMemeTemps([() => publierEdition(a.id), () => publierEdition(b.id)]);
      expect(bilan(issues).inattendues, `répétition ${r}`).toEqual([]);
      expect(await db.$count(clovesEditions, eq(clovesEditions.statut, "publiee")), `répétition ${r}`).toBe(1);
    }
  });

  it("la même inscription validée 10 fois en même temps : une seule validation, un seul email", async () => {
    const e = await edition("inscriptions");
    for (let r = 0; r < REPETITIONS; r += 1) {
      vi.mocked(programmerNotification).mockClear();
      const p = await participant(e, { statut: "en_attente" });
      const issues = await enMemeTemps(Array.from({ length: 10 }, () => () => validerParticipant(p.id)));
      const { reussites, metier, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites, `répétition ${r}`).toHaveLength(1);
      expect(metier).toHaveLength(9);
      expect((await ligneParticipant(p.id)).statut).toBe("valide");
      expect(envoisDe("cloves-valide"), `répétition ${r}`).toHaveLength(1);
    }
  });

  it("validation et refus simultanés de la même inscription : une seule décision, un seul email", async () => {
    const e = await edition("inscriptions");
    for (let r = 0; r < REPETITIONS; r += 1) {
      vi.mocked(programmerNotification).mockClear();
      const p = await participant(e, { statut: "en_attente" });
      const issues = await enMemeTemps(
        melanger([
          ...Array.from({ length: 5 }, () => () => validerParticipant(p.id)),
          ...Array.from({ length: 5 }, () => () => refuserParticipant(p.id, "Profil incomplet")),
        ]),
      );
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites, `répétition ${r}`).toHaveLength(1);
      const statut = (await ligneParticipant(p.id)).statut;
      expect(["valide", "refuse"]).toContain(statut);
      expect(envois().map((t) => t.modele), `répétition ${r}`).toEqual([statut === "valide" ? "cloves-valide" : "cloves-refuse"]);
    }
  });

  it("20 validations différentes et 5 inscriptions en même temps : toutes passent, sans interblocage", async () => {
    const e = await edition("inscriptions");
    const enAttente = await Promise.all(Array.from({ length: 20 }, () => participant(e, { statut: "en_attente" })));
    const issues = await enMemeTemps(
      melanger<() => Promise<unknown>>([
        ...enAttente.map((p) => () => validerParticipant(p.id)),
        ...Array.from({ length: 5 }, (_, n) => () => inscrireParticipant(demande(500 + n), null)),
      ]),
    );
    const { reussites, inattendues } = bilan(issues);
    expect(inattendues).toEqual([]);
    expect(reussites).toHaveLength(25);
    expect(await db.$count(clovesParticipants, eq(clovesParticipants.statut, "valide"))).toBe(20);
  });
});

// ---------- Confirmations de paiement ----------

describe("confirmations de paiement simultanées", () => {
  it("même référence : webhook, relecture de l'espace et relecture automatique en même temps → un seul CLV, un seul « réussi »", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      await viderBase(db);
      vi.mocked(programmerNotification).mockClear();
      vi.mocked(signalerAMeta).mockClear();
      const e = await edition("inscriptions");
      passerelleReussie(e.prixNonMembre);
      const p = await participant(e, { statut: "valide" });
      const ref = await paiementEnAttente(e, p, 1);
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...Array.from({ length: 4 }, () => () => suivrePaiementCloves(ref)),
          ...Array.from({ length: 4 }, () => () => confirmerPaiementCloves(ref, e.prixNonMembre)),
          () => relancerPaiementsClovesEnAttente(),
          () => relancerPaiementsClovesEnAttente(),
        ]),
      );
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      for (const valeur of reussites) {
        if (typeof valeur === "object" && valeur !== null && "etat" in valeur) expect(valeur).toEqual({ etat: "paye" });
        if (typeof valeur === "object" && valeur !== null && "resultat" in valeur) {
          expect(["confirme", "deja_confirme"]).toContain((valeur as { resultat: string }).resultat);
        }
      }
      const apres = await ligneParticipant(p.id);
      expect(apres.statut).toBe("confirme");
      expect(apres.identifiant).toMatch(/^CLV-\d{3}$/);
      expect(await lignePaiement(ref)).toMatchObject({ statut: "reussi", aRembourser: false, motifRemboursement: null });
      expect(envoisDe("cloves-confirme"), `répétition ${r}`).toHaveLength(1);
      expect(signalerAMeta, `répétition ${r}`).toHaveBeenCalledTimes(1);
    }
  });

  it("même personne, deux paiements confirmés en même temps : un seul CLV, l'autre paiement à rembourser", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      await viderBase(db);
      vi.mocked(programmerNotification).mockClear();
      vi.mocked(signalerAMeta).mockClear();
      const e = await edition("inscriptions");
      passerelleReussie(e.prixNonMembre);
      const p = await participant(e, { statut: "valide" });
      const ancien = await paiementEnAttente(e, p, 20);
      const recent = await paiementEnAttente(e, p, 1);
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>(
          [ancien, recent].flatMap((ref) => [
            () => confirmerPaiementCloves(ref, e.prixNonMembre),
            () => confirmerPaiementCloves(ref, e.prixNonMembre),
            () => confirmerPaiementCloves(ref),
            () => suivrePaiementCloves(ref),
            () => suivrePaiementCloves(ref),
          ]),
        ),
      );
      expect(bilan(issues).inattendues, `répétition ${r}`).toEqual([]);
      const apres = await ligneParticipant(p.id);
      expect(apres.statut).toBe("confirme");
      const lignes = await db.select().from(clovesPaiements).where(eq(clovesPaiements.participantId, p.id));
      expect(lignes.map((l) => l.statut)).toEqual(["reussi", "reussi"]);
      expect(lignes.filter((l) => !l.aRembourser), `répétition ${r}`).toHaveLength(1);
      expect(lignes.filter((l) => l.aRembourser).map((l) => l.motifRemboursement)).toEqual(["Participation déjà réglée"]);
      expect(envoisDe("cloves-confirme"), `répétition ${r}`).toHaveLength(1);
      expect(signalerAMeta, `répétition ${r}`).toHaveBeenCalledTimes(1);
    }
  });

  it("clôture automatique (tâche ×3) pendant la confirmation d'un paiement lancé avant l'ouverture : la place est confirmée", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      await viderBase(db);
      numeros.clear();
      vi.mocked(programmerNotification).mockClear();
      // Sélection ouverte il y a 5 minutes ; paiement lancé il y a 10 minutes (avant l'ouverture : accepté, spec 5.11).
      const e = await edition("selection", { selectionOuverteLe: dans(-5 * MINUTE) });
      passerelleReussie(e.prixNonMembre);
      const deja = await Promise.all(Array.from({ length: 2 }, () => participant(e)));
      const p = await participant(e, { statut: "valide" });
      const ref = await paiementEnAttente(e, p, 10);
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...Array.from({ length: 3 }, () => () => avancerEditionsCloves(new Date())),
          () => confirmerPaiementCloves(ref, e.prixNonMembre),
          () => confirmerPaiementCloves(ref, e.prixNonMembre),
          () => suivrePaiementCloves(ref),
        ]),
      );
      expect(bilan(issues).inattendues, `répétition ${r}`).toEqual([]);
      const apres = await ligneParticipant(p.id);
      expect(apres.statut, `répétition ${r}`).toBe("confirme");
      expect(apres.identifiant).toMatch(/^CLV-\d{3}$/);
      expect(await lignePaiement(ref)).toMatchObject({ statut: "reussi", aRembourser: false });
      expect(envoisDe("cloves-confirme")).toHaveLength(1);
      // Email « sélection ouverte » : une fois à chacun des confirmés d'avant ; au nouveau confirmé, une ou deux
      // fois (documenté dans prevenirSelectionOuverte : « deux fois, jamais zéro »).
      const selection = parCle(
        envoisDe("cloves-phase").filter((t) => t.modele === "cloves-phase" && t.etape === "selection"),
        (t) => t.email,
      );
      for (const d of deja) expect(selection[d.email], `répétition ${r}`).toBe(1);
      expect(selection[p.email] ?? 0, `répétition ${r}`).toBeGreaterThanOrEqual(1);
      expect(selection[p.email]).toBeLessThanOrEqual(2);
    }
  });

  it("20 personnes confirmées en même temps (chaque paiement 2 fois) : 20 identifiants CLV distincts, sans doublon refusé", async () => {
    for (let r = 0; r < Math.max(2, Math.ceil(REPETITIONS / 2)); r += 1) {
      await viderBase(db);
      vi.mocked(programmerNotification).mockClear();
      vi.mocked(signalerAMeta).mockClear();
      const e = await edition("inscriptions");
      passerelleReussie(e.prixNonMembre);
      const personnes = await Promise.all(
        Array.from({ length: 20 }, (_, n) => participant(e, { statut: "valide", genre: n % 2 === 0 ? "femme" : "homme" })),
      );
      const references = await Promise.all(personnes.map((p) => paiementEnAttente(e, p, 1)));
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>(
          references.flatMap((ref) => [() => confirmerPaiementCloves(ref, e.prixNonMembre), () => suivrePaiementCloves(ref)]),
        ),
      );
      expect(bilan(issues).inattendues, `répétition ${r}`).toEqual([]);
      const confirmes = await db
        .select({ identifiant: clovesParticipants.identifiant })
        .from(clovesParticipants)
        .where(and(eq(clovesParticipants.editionId, e.id), eq(clovesParticipants.statut, "confirme")));
      expect(confirmes).toHaveLength(20);
      expect(new Set(confirmes.map((c) => c.identifiant)).size).toBe(20);
      expect(await db.$count(clovesPaiements, eq(clovesPaiements.aRembourser, true))).toBe(0);
      expect(envoisDe("cloves-confirme")).toHaveLength(20);
      expect(signalerAMeta).toHaveBeenCalledTimes(20);
    }
  });
});

// ---------- Codes de connexion (src/lib/auth.ts) ----------

describe("codes de connexion simultanés", () => {
  it("10 demandes de code CLOVES en même temps : un seul code émis et envoyé", async () => {
    const e = await edition("inscriptions");
    for (let r = 0; r < REPETITIONS; r += 1) {
      vi.mocked(envoyerNotification).mockClear();
      const p = await participant(e, { statut: "valide" });
      const issues = await enMemeTemps(Array.from({ length: 10 }, () => () => envoyerCodeCloves(p.email)));
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites.filter((res) => res.ok), `répétition ${r}`).toHaveLength(1);
      expect(vi.mocked(envoyerNotification).mock.calls.map(([n]) => (n as Notification).modele)).toEqual(["cloves-code"]);
      expect(await db.$count(codesConnexion, eq(codesConnexion.email, `cloves:${p.email}`))).toBe(1);
    }
  });

  it("le bon code présenté 10 fois en même temps : une seule connexion, une seule session", async () => {
    const e = await edition("inscriptions");
    for (let r = 0; r < REPETITIONS; r += 1) {
      const p = await participant(e, { statut: "valide" });
      const emission = await emettreCode(`cloves:${p.email}`);
      if (!emission.ok) throw new Error(emission.message);
      const issues = await enMemeTemps(Array.from({ length: 10 }, () => () => connexionCloves(p.email, emission.code)));
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites.filter(Boolean), `répétition ${r}`).toHaveLength(1);
      expect(await db.$count(clovesSessions, eq(clovesSessions.email, p.email)), `répétition ${r}`).toBe(1);
      expect(await db.$count(codesConnexion, eq(codesConnexion.email, `cloves:${p.email}`))).toBe(0);
    }
  });

  it("20 essais faux en même temps : jamais plus de 5 essais comptés, le bon code est ensuite refusé", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      const identifiant = `cloves:essais${r}@example.com`;
      const emission = await emettreCode(identifiant);
      if (!emission.ok) throw new Error(emission.message);
      const faux = (k: number) => String((Number(emission.code) + k) % 1_000_000).padStart(6, "0");
      const issues = await enMemeTemps(Array.from({ length: 20 }, (_, k) => () => validerCode(identifiant, faux(k + 1))));
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites.filter(Boolean)).toHaveLength(0);
      const [code] = await db.select().from(codesConnexion).where(eq(codesConnexion.email, identifiant));
      expect(code.tentatives, `répétition ${r}`).toBe(5);
      expect(await validerCode(identifiant, emission.code)).toBe(false);
    }
  });

  it("le bon code mêlé à 19 essais faux simultanés : au plus une réussite, et la limite de 5 essais tient", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      const identifiant = `cloves:melange${r}@example.com`;
      const emission = await emettreCode(identifiant);
      if (!emission.ok) throw new Error(emission.message);
      const faux = (k: number) => String((Number(emission.code) + k) % 1_000_000).padStart(6, "0");
      const appels = Array.from({ length: 19 }, (_, k) => () => validerCode(identifiant, faux(k + 1)));
      appels.splice(Math.floor(Math.random() * 20), 0, () => validerCode(identifiant, emission.code));
      const issues = await enMemeTemps(appels);
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      const succes = reussites.filter(Boolean).length;
      expect(succes).toBeLessThanOrEqual(1);
      const restants = await db.select().from(codesConnexion).where(eq(codesConnexion.email, identifiant));
      if (succes === 1) expect(restants).toEqual([]);
      else expect(restants.map((c) => c.tentatives)).toEqual([5]);
    }
  });
});

// ---------- Sélection (cœurs) ----------

describe("cœurs simultanés pendant la sélection", () => {
  it("cœurs croisés : A choisit B pendant que B choisit A (10 paires à la fois) → un match par paire, aucun interblocage", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      await viderBase(db);
      numeros.clear();
      const e = await edition("selection");
      const femmes = await Promise.all(Array.from({ length: 10 }, () => participant(e)));
      const hommes = await Promise.all(Array.from({ length: 10 }, () => participant(e, { genre: "homme" })));
      const issues = await enMemeTemps(
        melanger(
          femmes.flatMap((femme, i) => [
            () => basculerSelection(connecte(femme, e), hommes[i].identifiant!),
            () => basculerSelection(connecte(hommes[i], e), femme.identifiant!),
          ]),
        ),
      );
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites.every((res) => res.selectionne)).toBe(true);
      expect(await compterMatchs(e.id), `répétition ${r}`).toBe(10);
      for (let i = 0; i < 10; i += 1) expect(await sontMatches(e.id, femmes[i].id, hommes[i].id)).toBe(true);
    }
  });

  it("6 femmes × 6 hommes : tous les cœurs en même temps (72) → 36 matchs, aucun interblocage", async () => {
    for (let r = 0; r < Math.max(2, Math.ceil(REPETITIONS / 2)); r += 1) {
      await viderBase(db);
      numeros.clear();
      const e = await edition("selection", { selectionsMax: 6 });
      const femmes = await Promise.all(Array.from({ length: 6 }, () => participant(e)));
      const hommes = await Promise.all(Array.from({ length: 6 }, () => participant(e, { genre: "homme" })));
      const issues = await enMemeTemps(
        melanger(
          femmes.flatMap((femme) =>
            hommes.flatMap((homme) => [
              () => basculerSelection(connecte(femme, e), homme.identifiant!),
              () => basculerSelection(connecte(homme, e), femme.identifiant!),
            ]),
          ),
        ),
      );
      expect(bilan(issues).inattendues, `répétition ${r}`).toEqual([]);
      expect(await compterMatchs(e.id)).toBe(36);
    }
  });

  it("un même participant pose 10 cœurs en même temps (limite 5) : jamais plus de 5 choix", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      await viderBase(db);
      numeros.clear();
      const e = await edition("selection", { selectionsMax: 5 });
      const femme = await participant(e);
      const hommes = await Promise.all(Array.from({ length: 10 }, () => participant(e, { genre: "homme" })));
      const issues = await enMemeTemps(hommes.map((h) => () => basculerSelection(connecte(femme, e), h.identifiant!)));
      const { reussites, metier, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(reussites).toHaveLength(5);
      expect(new Set(metier)).toEqual(new Set(["Limite atteinte (5 / 5) : retire un cœur pour en choisir un autre."]));
      expect(await db.$count(clovesSelections, eq(clovesSelections.auteurId, femme.id))).toBe(5);
    }
  });
});

// ---------- Messagerie, signalements, blocages, exclusion ----------

describe("messagerie : signalements, blocages et exclusion simultanés", () => {
  it("signalements croisés : A signale B pendant que B signale A (10 paires à la fois) → aucun interblocage", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      await viderBase(db);
      numeros.clear();
      const e = await edition("echanges");
      const paires = await Promise.all(
        Array.from({ length: 10 }, async () => {
          const a = await participant(e);
          const b = await participant(e, { genre: "homme" });
          await matcher(e, a, b);
          return [a, b] as const;
        }),
      );
      const issues = await enMemeTemps(
        melanger(
          paires.flatMap(([a, b]) => [
            () => signaler(connecte(a, e), b.identifiant!, null, "Propos déplacés", false),
            () => signaler(connecte(b, e), a.identifiant!, null, "Propos déplacés", false),
          ]),
        ),
      );
      const { inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(await db.$count(clovesSignalements, eq(clovesSignalements.editionId, e.id))).toBe(20);
    }
  });

  it("signalements croisés, ordre forcé (A tient sa ligne, B tient la sienne, puis chacun vise l'autre) → aucun interblocage", async () => {
    const e = await edition("echanges");
    const a = await participant(e);
    const b = await participant(e, { genre: "homme" });
    await matcher(e, a, b);
    // Une transaction à part tient l'édition : chaque signalement verrouille son auteur puis s'arrête sur la clé
    // étrangère de l'édition, avant celle de la cible (ordre des contraintes de cloves_signalements).
    const verrou = await verrouExterne("select id from cloves_editions where id = $1 for update", [e.id]);
    const course = enMemeTemps([
      () => signaler(connecte(a, e), b.identifiant!, null, "Propos déplacés", false),
      () => signaler(connecte(b, e), a.identifiant!, null, "Propos déplacés", false),
    ]);
    await attendreBloquees(2);
    await verrou.liberer();
    const { inattendues } = bilan(await course);
    expect(inattendues).toEqual([]);
    expect(await db.$count(clovesSignalements)).toBe(2);
  });

  it("exclusion pendant des envois de messages (dans les deux sens) : aucun interblocage, l'exclusion tient", async () => {
    for (let r = 0; r < REPETITIONS * 2; r += 1) {
      await viderBase(db);
      numeros.clear();
      vi.mocked(programmerNotification).mockClear();
      const e = await edition("echanges");
      const a = await participant(e);
      const b = await participant(e, { genre: "homme" });
      await matcher(e, a, b);
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...Array.from({ length: 5 }, (_, k) => () =>
            envoyerMessageCloves(connecte(a, e), b.identifiant!, k === 0 ? "Mon numéro : 07 07 07 07 07" : `Message ${k}`),
          ),
          ...Array.from({ length: 5 }, (_, k) => () => envoyerMessageCloves(connecte(b, e), a.identifiant!, `Réponse ${k}`)),
          () => exclureParIdentifiant(e.id, a.identifiant!, "Insultes répétées"),
          () => signaler(connecte(b, e), a.identifiant!, null, "Insultes", true),
        ]),
      );
      const { inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect((await ligneParticipant(a.id)).statut).toBe("exclu");
      expect(await db.$count(clovesExclusions)).toBe(1);
      await expect(envoyerMessageCloves(connecte(a, e), b.identifiant!, "Encore là ?")).rejects.toBeInstanceOf(ErreurCloves);
      await expect(envoyerMessageCloves(connecte(b, e), a.identifiant!, "Tu es là ?")).rejects.toThrow(
        "Ce participant a quitté l’expérience.",
      );
    }
  });
});

// ---------- Second paiement d'un participant déjà confirmé, croisé avec ses actions ----------

describe("second paiement d'un participant confirmé, confirmé pendant une de ses actions", () => {
  // Cas prévu par le code (confirmerPaiementCloves : « Participation déjà réglée ») : un premier paiement resté en
  // attente plus de 15 minutes, un second lancé et confirmé, puis le premier confirmé tard (webhook, relecture
  // automatique jusqu'à 24 h).
  it("exclusion du participant pendant la confirmation tardive de son autre paiement (ordre forcé) → aucun interblocage", async () => {
    const e = await edition("echanges");
    passerelleReussie(e.prixNonMembre);
    const a = await participant(e);
    const b = await participant(e, { genre: "homme" });
    await matcher(e, a, b);
    const tardif = await paiementEnAttente(e, a, 60);
    await db.insert(clovesSessions).values({ id: `session-${a.id}`, email: a.email, expireLe: dans(JOUR) });

    // La session de A est tenue par une transaction à part : l'exclusion verrouille A, puis s'arrête en fermant
    // ses sessions, avant d'enregistrer l'exclusion (clé étrangère vers l'édition).
    const verrou = await verrouExterne("select id from cloves_sessions where email = $1 for update", [a.email]);
    const exclusion = enMemeTemps([() => exclureParIdentifiant(e.id, a.identifiant!, "Insultes répétées")]);
    await attendreBloquees(1);
    // La confirmation verrouille le paiement, puis l'édition (FOR UPDATE), puis attend A.
    const confirmation = enMemeTemps([() => confirmerPaiementCloves(tardif, e.prixNonMembre)]);
    await attendreBloquees(2);
    await verrou.liberer();
    const issues: Issue<unknown>[] = [...(await exclusion), ...(await confirmation)];
    const { inattendues } = bilan(issues);
    expect(inattendues).toEqual([]);
  });

  it("exclusion et confirmation tardive simultanées, course libre répétée → aucun interblocage", async () => {
    for (let r = 0; r < REPETITIONS * 4; r += 1) {
      await viderBase(db);
      numeros.clear();
      const e = await edition("echanges");
      passerelleReussie(e.prixNonMembre);
      const a = await participant(e);
      const tardif = await paiementEnAttente(e, a, 60);
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          () => exclureParIdentifiant(e.id, a.identifiant!, "Insultes répétées"),
          () => confirmerPaiementCloves(tardif, e.prixNonMembre),
          () => suivrePaiementCloves(tardif),
        ]),
      );
      const { inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect((await ligneParticipant(a.id)).statut).toBe("exclu");
      expect((await lignePaiement(tardif)).aRembourser).toBe(true);
    }
  });

  it("cœur posé pendant la confirmation tardive de son autre paiement, course libre répétée → aucun interblocage", async () => {
    for (let r = 0; r < REPETITIONS * 4; r += 1) {
      await viderBase(db);
      numeros.clear();
      const e = await edition("selection");
      passerelleReussie(e.prixNonMembre);
      const a = await participant(e);
      const hommes = await Promise.all(Array.from({ length: 3 }, () => participant(e, { genre: "homme" })));
      const tardif = await paiementEnAttente(e, a, 60);
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...hommes.map((h) => () => basculerSelection(connecte(a, e), h.identifiant!)),
          () => confirmerPaiementCloves(tardif, e.prixNonMembre),
        ]),
      );
      const { inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect((await lignePaiement(tardif)).motifRemboursement).toBe("Participation déjà réglée");
    }
  });
});

// ---------- Choix final, duos ----------

describe("choix final, figement des duos, signalements et blocages simultanés", () => {
  it("choix finaux croisés + signalements + blocages + figement prématuré, en même temps → aucun interblocage", async () => {
    for (let r = 0; r < REPETITIONS; r += 1) {
      await viderBase(db);
      numeros.clear();
      const e = await edition("choix_final");
      const paires = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const femme = await participant(e);
          const homme = await participant(e, { genre: "homme" });
          await matcher(e, femme, homme);
          const [message] = await db
            .insert(clovesMessages)
            .values({ editionId: e.id, expediteurId: homme.id, destinataireId: femme.id, contenu: "Bonsoir" })
            .returning();
          return { femme, homme, message };
        }),
      );
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...paires.flatMap(({ femme, homme, message }, i) => [
            () => choisirFinal(connecte(femme, e), homme.identifiant!),
            () => choisirFinal(connecte(homme, e), femme.identifiant!),
            () => signaler(connecte(femme, e), homme.identifiant!, message.id, "Insistant", i % 2 === 0),
            ...(i % 3 === 0 ? [() => bloquer(connecte(homme, e), femme.identifiant!)] : []),
          ]),
          () => figerDuos(e.id),
          () => figerDuos(e.id),
        ]),
      );
      const { inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(await db.$count(clovesDuos)).toBe(0);
    }
  });

  it("après la fermeture : tâche ×3, figerDuos ×5, lectures du résultat et vue admin en même temps → duos figés une seule fois", async () => {
    for (let r = 0; r < Math.max(2, Math.ceil(REPETITIONS / 2)); r += 1) {
      await viderBase(db);
      numeros.clear();
      vi.mocked(programmerNotification).mockClear();
      const e = await edition("apres_fermeture");
      const paires = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const femme = await participant(e);
          const homme = await participant(e, { genre: "homme" });
          await matcher(e, femme, homme);
          await db.insert(clovesChoixFinaux).values([
            { participantId: femme.id, editionId: e.id, cibleId: homme.id },
            { participantId: homme.id, editionId: e.id, cibleId: femme.id },
          ]);
          return [femme, homme] as const;
        }),
      );
      const seuls = [await participant(e), await participant(e, { genre: "homme" })];
      const tous = [...paires.flat(), ...seuls];
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...Array.from({ length: 3 }, () => () => avancerEditionsCloves(new Date())),
          ...Array.from({ length: 5 }, () => () => figerDuos(e.id)),
          ...tous.map((p) => () => resultatFinal(connecte(p, e))),
          ...Array.from({ length: 3 }, () => () => rendezVousAdmin(e.id)),
        ]),
      );
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);
      expect(await db.$count(clovesDuos, eq(clovesDuos.editionId, e.id)), `répétition ${r}`).toBe(8);
      expect(
        await db.$count(clovesTachesFaites, and(eq(clovesTachesFaites.editionId, e.id), eq(clovesTachesFaites.cle, "duos_figes"))),
      ).toBe(1);
      // Aucune lecture n'a vu un « pas de duo » provisoire.
      const resultats = reussites.filter((v): v is { etat: string } => typeof v === "object" && v !== null && "etat" in v);
      expect(resultats.filter((v) => v.etat === "duo")).toHaveLength(16);
      expect(resultats.filter((v) => v.etat === "sans_duo")).toHaveLength(2);
      // Un email de résultat par confirmé, une seule fois.
      const parEmail = parCle(envoisDe("cloves-resultat"), (t) => t.email);
      expect(Object.keys(parEmail)).toHaveLength(tous.length);
      expect(Object.values(parEmail).every((n) => n === 1), JSON.stringify(parEmail)).toBe(true);
    }
  });

  it("choix finaux envoyés en rafale au moment de la fermeture : aucun choix enregistré après le figement des duos", async () => {
    const fermeture = dans(2_000);
    const e = await edition("choix_final", { choixFinalFermeLe: fermeture });
    const femmes = await Promise.all(Array.from({ length: 4 }, () => participant(e)));
    const hommes = await Promise.all(Array.from({ length: 4 }, () => participant(e, { genre: "homme" })));
    for (const femme of femmes) for (const homme of hommes) await matcher(e, femme, homme);

    const inattendues: ReturnType<typeof erreursInattendues> = [];
    let tours = 0;
    while (Date.now() < fermeture.getTime() + 1_000) {
      tours += 1;
      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          ...femmes.map((femme) => () => choisirFinal(connecte(femme, e), hommes[Math.floor(Math.random() * 4)].identifiant!)),
          ...hommes.map((homme) => () => choisirFinal(connecte(homme, e), femmes[Math.floor(Math.random() * 4)].identifiant!)),
          () => figerDuos(e.id),
        ]),
      );
      inattendues.push(...bilan(issues).inattendues);
    }
    expect(tours).toBeGreaterThan(5);
    expect(inattendues).toEqual([]);
    await figerDuos(e.id);

    // Les duos sont exactement les choix réciproques de la table telle qu'elle est restée.
    const choix = await db.select().from(clovesChoixFinaux).where(eq(clovesChoixFinaux.editionId, e.id));
    const cible = new Map(choix.map((c) => [c.participantId, c.cibleId]));
    const reciproques = femmes
      .filter((femme) => cible.get(femme.id) !== undefined && cible.get(cible.get(femme.id)!) === femme.id)
      .map((femme) => `${femme.id}>${cible.get(femme.id)}`)
      .sort();
    const duos = (await db.select().from(clovesDuos).where(eq(clovesDuos.editionId, e.id)))
      .map((d) => `${d.femmeId}>${d.hommeId}`)
      .sort();
    expect(duos).toEqual(reciproques);
  });
});

// ---------- Tâche périodique ----------

describe("tâche périodique avancerEditionsCloves lancée 3 fois en parallèle", () => {
  it("chaque email de phase, d'annulation, de résultat et de rappel part une seule fois", async () => {
    for (let r = 0; r < Math.max(2, Math.ceil(REPETITIONS / 2)); r += 1) {
      await viderBase(db);
      numeros.clear();
      vi.mocked(programmerNotification).mockClear();

      // E1 : sélection ouverte (annulation des non-payés + email « sélection »).
      const e1 = await edition("selection");
      const confirmes1 = await Promise.all(Array.from({ length: 4 }, () => participant(e1)));
      const nonPayes = [
        await participant(e1, { statut: "en_attente" }),
        await participant(e1, { statut: "en_attente", genre: "homme" }),
        await participant(e1, { statut: "valide" }),
      ];
      // E2 : choix final ouvert (emails « matchs » à tous les confirmés, « choix final » aux matchés).
      const e2 = await edition("choix_final");
      const f2 = await Promise.all(Array.from({ length: 3 }, () => participant(e2)));
      const h2 = await Promise.all(Array.from({ length: 3 }, () => participant(e2, { genre: "homme" })));
      for (let i = 0; i < 3; i += 1) await matcher(e2, f2[i], h2[i]);
      const seul2 = await participant(e2);
      // E3 : choix final fermé, rendez-vous dans 12 h (résultats + rappel la veille).
      const e3 = await edition("veille");
      const f3 = await Promise.all(Array.from({ length: 3 }, () => participant(e3)));
      const h3 = await Promise.all(Array.from({ length: 3 }, () => participant(e3, { genre: "homme" })));
      for (let i = 0; i < 2; i += 1) {
        await matcher(e3, f3[i], h3[i]);
        await db.insert(clovesChoixFinaux).values([
          { participantId: f3[i].id, editionId: e3.id, cibleId: h3[i].id },
          { participantId: h3[i].id, editionId: e3.id, cibleId: f3[i].id },
        ]);
      }

      const issues = await enMemeTemps(Array.from({ length: 3 }, () => () => avancerEditionsCloves(new Date())));
      const { reussites, inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);

      // Chaque tâche faite par un seul passage.
      const faites = reussites.flat();
      const lignes = await db.select().from(clovesTachesFaites);
      expect(faites.length).toBe(lignes.filter((l) => l.cle !== "duos_figes").length);

      const toutes = envois();
      const cle = (t: TacheNotification) => `${t.modele}|${"etape" in t ? t.etape : ""}|${t.email}`;
      const comptes = parCle(toutes, cle);
      expect(
        Object.entries(comptes).filter(([, n]) => n > 1),
        `répétition ${r} : emails envoyés plusieurs fois`,
      ).toEqual([]);

      const attendus = [
        ...nonPayes.map((p) => `cloves-annule||${p.email}`),
        ...confirmes1.map((p) => `cloves-phase|selection|${p.email}`),
        ...[...f2, ...h2, seul2].map((p) => `cloves-phase|matchs|${p.email}`),
        ...[...f2, ...h2].map((p) => `cloves-phase|choix_final|${p.email}`),
        ...[...f3, ...h3].map((p) => `cloves-resultat||${p.email}`),
        ...[...f3, ...h3].map((p) => `cloves-rappel||${p.email}`),
      ].sort();
      expect(Object.keys(comptes).sort(), `répétition ${r}`).toEqual(attendus);
      expect(await db.$count(clovesDuos, eq(clovesDuos.editionId, e3.id))).toBe(2);
    }
  });
});

// ---------- Purge J+90 ----------

describe("purge lancée deux fois en parallèle (et par la tâche)", () => {
  beforeAll(async () => {
    // Journal des écritures du relevé : une ligne chaque fois que statistiques_figees change (schéma à part, que
    // viderBase ne touche pas).
    await db.execute(sql`create schema if not exists verif`);
    await db.execute(sql`create table if not exists verif.ecritures_releve (edition_id integer, ecrit_le timestamptz default clock_timestamp())`);
    await db.execute(sql.raw(`
      create or replace function verif.noter_releve() returns trigger language plpgsql as $$
      begin
        if new.statistiques_figees is distinct from old.statistiques_figees then
          insert into verif.ecritures_releve (edition_id) values (new.id);
        end if;
        return new;
      end $$`));
    await db.execute(sql`drop trigger if exists noter_releve on cloves_editions`);
    await db.execute(
      sql`create trigger noter_releve after update on cloves_editions for each row execute function verif.noter_releve()`,
    );
  });
  afterAll(async () => {
    await db.execute(sql`drop trigger if exists noter_releve on cloves_editions`);
    await db.execute(sql`drop schema if exists verif cascade`);
  });

  it("relevé des statistiques écrit une seule fois, jamais remplacé ; chaque profil effacé une seule fois", async () => {
    for (let r = 0; r < Math.max(2, Math.ceil(REPETITIONS / 2)); r += 1) {
      await viderBase(db);
      numeros.clear();
      await db.execute(sql`truncate verif.ecritures_releve`);
      const e = await edition("purge");
      const paires = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const femme = await participant(e);
          const homme = await participant(e, { genre: "homme" });
          await matcher(e, femme, homme);
          await db.insert(clovesChoixFinaux).values([
            { participantId: femme.id, editionId: e.id, cibleId: homme.id },
            { participantId: homme.id, editionId: e.id, cibleId: femme.id },
          ]);
          const [message] = await db
            .insert(clovesMessages)
            .values({ editionId: e.id, expediteurId: homme.id, destinataireId: femme.id, contenu: "À bientôt" })
            .returning();
          await db
            .insert(clovesSignalements)
            .values({ editionId: e.id, messageId: message.id, auteurId: femme.id, cibleId: homme.id, motif: "Test" });
          return [femme, homme] as const;
        }),
      );
      await participant(e, { statut: "refuse" });
      await participant(e, { statut: "annule", genre: "homme" });
      const total = 2 * paires.length + 2;
      const matchingAttendu = await compteursMatching(e.id);
      expect(matchingAttendu.matchs).toBe(5);

      const issues = await enMemeTemps<unknown>(
        melanger<() => Promise<unknown>>([
          () => purgerEdition(e.id),
          () => purgerEdition(e.id),
          () => avancerEditionsCloves(new Date()),
          () => avancerEditionsCloves(new Date()),
        ]),
      );
      const { inattendues } = bilan(issues);
      expect(inattendues, `répétition ${r}`).toEqual([]);

      const [{ statistiquesFigees }] = await db
        .select({ statistiquesFigees: clovesEditions.statistiquesFigees })
        .from(clovesEditions)
        .where(eq(clovesEditions.id, e.id));
      expect(statistiquesFigees, `répétition ${r}`).toMatchObject({ duos: 5, matching: matchingAttendu });
      const { rows: ecritures } = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from verif.ecritures_releve where edition_id = ${e.id}`,
      );
      expect(ecritures[0].n, `répétition ${r} : écritures du relevé`).toBe(1);

      const purges = await db
        .select({ id: clovesParticipants.id })
        .from(clovesParticipants)
        .where(and(eq(clovesParticipants.editionId, e.id), isNotNull(clovesParticipants.purgeLe)));
      expect(purges).toHaveLength(total);
      // Les retours des deux purgerEdition directes + celle de la tâche : chaque participant compté une fois au plus.
      const directs = issues.flatMap((i) => (i.ok && typeof i.valeur === "number" ? [i.valeur] : []));
      expect(directs.reduce((s, n) => s + n, 0)).toBeLessThanOrEqual(total);
      expect(await db.$count(clovesSelections, eq(clovesSelections.editionId, e.id))).toBe(0);
      expect(await db.$count(clovesDuos, eq(clovesDuos.editionId, e.id))).toBe(0);

      // Un nouveau passage ne remplace rien.
      expect(await purgerEdition(e.id)).toBe(0);
      const [apres] = await db
        .select({ statistiquesFigees: clovesEditions.statistiquesFigees })
        .from(clovesEditions)
        .where(eq(clovesEditions.id, e.id));
      expect(apres.statistiquesFigees).toEqual(statistiquesFigees);
    }
  });
});

// Garde-fou : l'outil de code d'erreur reconnaît bien un interblocage PostgreSQL réel (sinon les tests ci-dessus
// pourraient passer à tort).
describe("outil de détection des erreurs PostgreSQL", () => {
  it("un interblocage provoqué exprès est rapporté avec le code 40P01", async () => {
    const e = await edition("inscriptions");
    const a = await participant(e);
    const b = await participant(e, { genre: "homme" });
    const issues = await enMemeTemps(
      [
        [a, b],
        [b, a],
      ].map(([premier, second]) => () =>
        db.transaction(async (tx) => {
          await tx.select().from(clovesParticipants).where(eq(clovesParticipants.id, premier.id)).for("update");
          await new Promise((resolve) => setTimeout(resolve, 300));
          await tx.select().from(clovesParticipants).where(eq(clovesParticipants.id, second.id)).for("update");
        }),
      ),
    );
    const codes = issues.flatMap((i) => (i.ok ? [] : [codePg(i.erreur)]));
    expect(codes).toEqual(["40P01"]);
  });
});

