// Infrastructure des tests sur une VRAIE base PostgreSQL (npm run test:postgres) : la base de TEST_POSTGRES_URL
// est supprimée puis recréée, toutes les migrations de /drizzle y sont appliquées, et le code testé y accède par
// un Pool de plusieurs connexions : deux appels lancés avec Promise.all partent sur deux connexions différentes
// et se concurrencent vraiment (verrous, interblocages, contraintes uniques).
//
// Dans chaque fichier de test, le module « @/lib/db » est remplacé, comme dans les tests PGlite :
//   const base = vi.hoisted(() => ({ db: undefined as unknown, pool: undefined as unknown }));
//   vi.mock("@/lib/db", () => ({ get db() { return base.db; }, get pool() { return base.pool; } }));
// puis, dans beforeAll : ({ db, pool, fermer } = await creerBasePostgres()); base.db = db; base.pool = pool;
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import * as schema from "@/lib/db/schema";
import type { BaseDeTest } from "../tests/setup/db";

export type BasePostgres = NodePgDatabase<typeof schema>;

/** Base par défaut : la seule que ces tests ont le droit de créer, vider et supprimer. */
const URL_PAR_DEFAUT = "postgres://postgres@localhost:5432/clans_cloves_verif";

export const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../drizzle");

/**
 * Adresse de la base de test (TEST_POSTGRES_URL) et adresse de la base « postgres » du même serveur (pour
 * DROP / CREATE DATABASE). Refuse toute base dont le nom ne se termine pas par _verif ou _test : ces tests
 * suppriment la base avant de la recréer.
 */
export function adressesBase(): { url: string; urlAdmin: string; nom: string } {
  const url = process.env.TEST_POSTGRES_URL?.trim() || URL_PAR_DEFAUT;
  const adresse = new URL(url);
  const nom = decodeURIComponent(adresse.pathname.replace(/^\//, ""));
  if (!/^[a-z0-9_]+$/.test(nom) || !/_(verif|test)$/.test(nom)) {
    throw new Error(
      `TEST_POSTGRES_URL désigne la base « ${nom} » : refusé. Ces tests suppriment puis recréent la base, ` +
        "dont le nom doit se terminer par _verif ou _test.",
    );
  }
  const admin = new URL(url);
  admin.pathname = "/postgres";
  return { url, urlAdmin: admin.toString(), nom };
}

/** Supprime (en coupant ses connexions) puis recrée la base de test, vide, via la base « postgres ». */
export async function recreerBase(): Promise<void> {
  const { urlAdmin, nom } = adressesBase();
  const client = new Client({ connectionString: urlAdmin });
  await client.connect();
  try {
    await client.query(`drop database if exists "${nom}" with (force)`);
    await client.query(`create database "${nom}"`);
  } finally {
    await client.end();
  }
}

/** Pool de plusieurs connexions sur la base de test, et le client Drizzle (node-postgres) qui l'utilise. */
export function ouvrirPool(max = Number(process.env.TEST_POSTGRES_POOL_MAX ?? 30)): { db: BasePostgres; pool: Pool } {
  const { url } = adressesBase();
  const pool = new Pool({ connectionString: url, max });
  // Une erreur sur une connexion inactive (base supprimée par le fichier suivant…) ne doit pas faire tomber Vitest.
  pool.on("error", () => undefined);
  return { db: drizzle(pool, { schema }), pool };
}

/**
 * Base de test neuve : recréée, toutes les migrations de /drizzle appliquées (migrateur node-postgres de
 * Drizzle, comme `drizzle-kit migrate`), et un Pool de plusieurs connexions.
 */
export async function creerBasePostgres(
  options: { migrationsFolder?: string; max?: number } = {},
): Promise<{ db: BasePostgres; pool: Pool; fermer(): Promise<void> }> {
  await recreerBase();
  const { db, pool } = ouvrirPool(options.max);
  await migrate(db, { migrationsFolder: options.migrationsFolder ?? DOSSIER_MIGRATIONS });
  return { db, pool, fermer: () => pool.end() };
}

// Tables remplies par les migrations (données de référence) : conservées entre deux tests. Même liste que
// tests/setup/db.ts.
const TABLES_DE_REFERENCE = [
  "messages_bienvenue",
  "modeles_messages",
  "parametres",
  "types_actions",
  "types_messages",
  "univers_culturels",
];

/** Vide les tables de données du schéma public (entre deux tests), sans toucher aux données de référence. */
export async function viderBase(db: BasePostgres): Promise<void> {
  const { rows } = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public'`,
  );
  const aVider = rows.filter((r) => !TABLES_DE_REFERENCE.includes(r.tablename));
  if (aVider.length === 0) return;
  const noms = aVider.map((r) => `"${r.tablename}"`).join(", ");
  await db.execute(sql.raw(`truncate ${noms} restart identity cascade`));
}

/**
 * Les fabriques de tests/setup/fabriques.ts sont typées pour PGlite mais n'utilisent que insert … returning :
 * elles marchent telles quelles avec le client node-postgres.
 */
export const pourFabriques = (db: BasePostgres) => db as unknown as BaseDeTest;

/** Code d'erreur PostgreSQL (SQLSTATE) d'une erreur, cherché aussi dans ses causes (DrizzleQueryError). */
export function codePg(erreur: unknown): string | undefined {
  let e: unknown = erreur;
  for (let i = 0; i < 5 && e; i += 1) {
    if (typeof e === "object" && e !== null && "code" in e && typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
      return e.code;
    }
    e = typeof e === "object" && e !== null && "cause" in e ? e.cause : undefined;
  }
  return undefined;
}

/** Message d'une erreur et de ses causes, pour les rapports d'échec. */
export function messageComplet(erreur: unknown): string {
  const parties: string[] = [];
  let e: unknown = erreur;
  for (let i = 0; i < 5 && e; i += 1) {
    parties.push(e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e));
    e = typeof e === "object" && e !== null && "cause" in e ? e.cause : undefined;
  }
  return parties.join(" <- ");
}

export type Issue<T> = { ok: true; valeur: T } | { ok: false; erreur: unknown };

/**
 * Lance `n` appels en même temps (Promise.all, chacun sur sa propre connexion du Pool) et rend l'issue de chacun,
 * dans l'ordre des appels, sans jamais lever.
 */
export async function enMemeTemps<T>(appels: (() => Promise<T>)[]): Promise<Issue<T>[]> {
  const issues = await Promise.allSettled(appels.map((appel) => appel()));
  return issues.map((i) => (i.status === "fulfilled" ? { ok: true, valeur: i.value } : { ok: false, erreur: i.reason }));
}

/**
 * Erreurs inattendues d'une course : tout rejet qui n'est pas une erreur métier attendue (`attendue`), avec son
 * code PostgreSQL (40P01 interblocage, 23505 doublon…) et son message.
 */
export function erreursInattendues<T>(
  issues: Issue<T>[],
  attendue: (erreur: unknown) => boolean,
): { code: string | undefined; message: string }[] {
  return issues.flatMap((i) =>
    !i.ok && !attendue(i.erreur) ? [{ code: codePg(i.erreur), message: messageComplet(i.erreur) }] : [],
  );
}
