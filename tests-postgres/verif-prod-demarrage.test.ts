// Vérification « production » de CLOVES sur une VRAIE base PostgreSQL (npm run test:postgres) : démarrage comme
// src/instrumentation.ts (demarrer() : migrations puis travailleurs pg-boss réels, NODE_ENV=production), puis les
// files « cloves-phases » et « relecture-paiements-sorties » exécutées par pg-boss lui-même (et non en appelant
// avancerEditionsCloves à la main). Seuls l'envoi SMTP, la passerelle de paiement et Meta sont simulés.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clovesPaiements, clovesParticipants, clovesTachesFaites } from "@/lib/db/schema";
import { creerEditionCloves, creerParticipantCloves } from "../tests/setup/fabriques";
import { adressesBase, pourFabriques, recreerBase } from "./setup";

// Environnement de production : la file pg-boss est active (jobs.ts : fileActive), la base est celle de vérification.
vi.stubEnv("DATABASE_URL", adressesBase().url);
vi.stubEnv("NODE_ENV", "production");
vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://exemple.test");

// SMTP simulé : en panne tant que `panne` est vrai, sinon chaque envoi est noté.
const smtp = vi.hoisted(() => ({ panne: true, envois: [] as { a: string; sujet: string; texte: string }[] }));
vi.mock("@/lib/email", () => ({
  envoyerEmail: vi.fn(async (email: { a: string; sujet: string; texte: string }) => {
    if (smtp.panne) throw new Error("SMTP indisponible (simulé)");
    smtp.envois.push({ a: email.a, sujet: email.sujet, texte: email.texte });
  }),
  verifierSmtp: vi.fn(async () => ({ ok: true, detail: "simulé" })),
}));
// Passerelle : tout paiement relu est réussi.
vi.mock("@/lib/paiement/gateway", async (original) => ({
  ...(await original<typeof import("@/lib/paiement/gateway")>()),
  statutPaiement: vi.fn(async () => ({ status: "SUCCESS", is_terminal: true, success: true, amount: 25_000 })),
}));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));

type Db = typeof import("@/lib/db").db;
let db: Db;
let fermerPool: () => Promise<void>;
let jobs: typeof import("@/lib/jobs");

async function attendre<T>(lire: () => Promise<T>, ok: (valeur: T) => boolean, delaiMs = 45_000): Promise<T> {
  const fin = Date.now() + delaiMs;
  for (;;) {
    const valeur = await lire();
    if (ok(valeur)) return valeur;
    if (Date.now() > fin) throw new Error(`Délai dépassé, dernière valeur : ${JSON.stringify(valeur)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

type LigneJob = { id: string; state: string; retry_count: number; modele: string; email: string };
const jobsNotifications = async (): Promise<LigneJob[]> =>
  (
    await db.execute<LigneJob>(sql`
      select id::text, state, retry_count, data->>'modele' as modele, data->>'email' as email
      from pgboss.job where name = 'notifications' order by created_on`)
  ).rows;

beforeAll(async () => {
  await recreerBase();
  const { demarrer } = await import("@/lib/demarrage");
  await demarrer(); // comme src/instrumentation.ts au démarrage du serveur
  ({ db } = await import("@/lib/db"));
  const { pool } = await import("@/lib/db");
  fermerPool = () => pool.end();
  jobs = await import("@/lib/jobs");
}, 120_000);

afterAll(async () => {
  // stop() de pg-boss 12 attend la fin de l'arrêt (l'option `wait` des anciennes versions n'existe plus).
  await (await jobs.boss()).stop({ graceful: false });
  await fermerPool();
}, 60_000);

describe("démarrage en production (demarrer)", () => {
  it("applique les 19 migrations, crée les files et les planifications pg-boss de CLOVES", async () => {
    const migrations = await db.execute<{ n: number }>(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(migrations.rows[0].n).toBe(19);

    const files = await db.execute<{ name: string; retry_limit: number; retry_delay: number; retry_backoff: boolean }>(
      sql`select name, retry_limit, retry_delay, retry_backoff from pgboss.queue order by name`,
    );
    expect(files.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "notifications", retry_limit: 5, retry_delay: 60, retry_backoff: true }),
        expect.objectContaining({ name: "cloves-phases" }),
        expect.objectContaining({ name: "relecture-paiements-sorties" }),
      ]),
    );

    const planifs = await db.execute<{ name: string; cron: string }>(sql`select name, cron from pgboss.schedule order by name`);
    expect(planifs.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "cloves-phases", cron: "*/15 * * * *" }),
        expect.objectContaining({ name: "relecture-paiements-sorties", cron: "*/5 * * * *" }),
      ]),
    );
  });
});

describe("file « cloves-phases » traitée par pg-boss", () => {
  it("annule les non réglés et programme chaque email une seule fois ; SMTP en panne : réessais pg-boss, aucun doublon", async () => {
    const f = pourFabriques(db as never);
    const maintenant = Date.now();
    const edition = await creerEditionCloves(f, {
      inscriptionsFermeesLe: new Date(maintenant - 2 * 86_400_000),
      selectionOuverteLe: new Date(maintenant - 60_000),
    });
    const valide = await creerParticipantCloves(f, edition.id, { statut: "valide", identifiant: null });
    const confirme = await creerParticipantCloves(f, edition.id, { genre: "homme" });

    const boss = await jobs.boss();
    await boss.send(jobs.FILE_CLOVES, {});

    // Les deux emails sont programmés dans la file « notifications », puis échouent (SMTP en panne) : état retry.
    const enEchec = await attendre(jobsNotifications, (l) => l.length === 2 && l.every((j) => j.state === "retry"));
    expect(enEchec.map((j) => [j.modele, j.email]).sort()).toEqual(
      [
        ["cloves-annule", valide.email],
        ["cloves-phase", confirme.email],
      ].sort(),
    );
    const cles = await db.select({ cle: clovesTachesFaites.cle }).from(clovesTachesFaites);
    expect(cles.map((c) => c.cle).sort()).toEqual(["annulation_non_payes", "email_selection"]);
    expect((await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, valide.id)))[0].statut).toBe("annule");

    // Un second passage de la tâche ne reprogramme rien (clés notées faites).
    await boss.send(jobs.FILE_CLOVES, {});
    await attendre(
      async () =>
        (await db.execute<{ n: number }>(sql`select count(*)::int as n from pgboss.job where name = 'cloves-phases' and state = 'completed'`))
          .rows[0].n,
      (n) => n >= 2,
    );
    expect(await jobsNotifications()).toHaveLength(2);

    // SMTP rétabli : réessai avancé (au lieu d'attendre 1 à 2 min), chaque email part une seule fois.
    smtp.panne = false;
    await db.execute(sql`update pgboss.job set start_after = now() where name = 'notifications' and state = 'retry'`);
    await attendre(jobsNotifications, (l) => l.every((j) => j.state === "completed"));
    expect(smtp.envois.map((e) => e.a).sort()).toEqual([valide.email, confirme.email].sort());
    const selection = smtp.envois.find((e) => e.a === confirme.email)!;
    expect(selection.sujet).toBe("CLOVES : la sélection des profils est ouverte");
    // Lien profond vers l'onglet Profils, par la connexion CLOVES (revue UX du 27/12/2026).
    expect(selection.texte).toContain("https://exemple.test/cloves/connexion?suite=/cloves/espace/profils");
  }, 120_000);
});

describe("file « relecture-paiements-sorties » : paiements CLOVES en attente", () => {
  it("relit un paiement CLOVES en attente, confirme la place et programme l'email de confirmation", async () => {
    const f = pourFabriques(db as never);
    const edition = await creerEditionCloves(f);
    const participant = await creerParticipantCloves(f, edition.id, { statut: "valide", identifiant: null, confirmeLe: null });
    await db.insert(clovesPaiements).values({
      reference: "CLANS-CLV-VERIFPROD",
      participantId: participant.id,
      editionId: edition.id,
      montant: 25_000,
      tarif: "non_membre",
      devise: "XOF",
      operateur: "orange",
      pays: "CI",
      telephoneDebite: participant.telephone,
    });

    await (await jobs.boss()).send(jobs.FILE_RELECTURE_SORTIES, {});
    const confirme = await attendre(
      async () => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, participant.id)))[0],
      (p) => p.statut === "confirme",
    );
    expect(confirme.identifiant).toMatch(/^CLV-\d{3}$/);
    await attendre(jobsNotifications, (l) => l.some((j) => j.modele === "cloves-confirme" && j.email === participant.email));
  }, 120_000);
});
