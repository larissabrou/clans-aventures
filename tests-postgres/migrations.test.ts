// Migrations sur une vraie base PostgreSQL : 0000 → 0018 depuis une base vide, puis 0017 et 0018 (CLOVES)
// appliquées sur une base déjà en 0016 qui contient des données (ce qui arrivera en production) : rien
// d'existant n'est abîmé. Contrôle aussi les enums, index uniques et clés étrangères (ON DELETE) de CLOVES.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, describe, expect, it } from "vitest";
import {
  clovesEditions,
  clovesExclusions,
  clovesMessages,
  clovesParticipants,
  clovesSignalements,
  membres,
} from "@/lib/db/schema";
import { creerEditionCloves, creerMembre, creerParticipantCloves, creerSortie } from "../tests/setup/fabriques";
import { creerBasePostgres, DOSSIER_MIGRATIONS, ouvrirPool, pourFabriques, recreerBase, type BasePostgres } from "./setup";

type Journal = { entries: { idx: number; tag: string; when: number }[] };
const journal = JSON.parse(readFileSync(path.join(DOSSIER_MIGRATIONS, "meta/_journal.json"), "utf8")) as Journal;

const aFermer: (() => Promise<void>)[] = [];
const aSupprimer: string[] = [];
afterAll(async () => {
  for (const fermer of aFermer) await fermer();
  for (const dossier of aSupprimer) rmSync(dossier, { recursive: true, force: true });
});

/** Colonnes, contraintes et index du schéma public, table par table (description stable, triée). */
async function descriptionSchema(db: BasePostgres, tables: string[]) {
  const colonnes = await db.execute<{ t: string; c: string; type: string; nul: string; defaut: string | null }>(sql`
    select table_name as t, column_name as c, udt_name as type, is_nullable as nul, column_default as defaut
    from information_schema.columns where table_schema = 'public' order by 1, 2`);
  const contraintes = await db.execute<{ t: string; nom: string; def: string }>(sql`
    select conrelid::regclass::text as t, conname as nom, pg_get_constraintdef(oid) as def
    from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`);
  const index = await db.execute<{ t: string; nom: string; def: string }>(sql`
    select tablename as t, indexname as nom, indexdef as def from pg_indexes where schemaname = 'public' order by 1, 2`);
  const garder = <L extends { t: string }>(lignes: L[]) => lignes.filter((l) => tables.includes(l.t.replace(/"/g, "")));
  return { colonnes: garder(colonnes.rows), contraintes: garder(contraintes.rows), index: garder(index.rows) };
}

async function tablesPubliques(db: BasePostgres): Promise<string[]> {
  const { rows } = await db.execute<{ t: string }>(
    sql`select tablename as t from pg_tables where schemaname = 'public' order by 1`,
  );
  return rows.map((r) => r.t);
}

/** Nombre de lignes de chaque table. */
async function comptes(db: BasePostgres, tables: string[]): Promise<Record<string, number>> {
  const resultat: Record<string, number> = {};
  for (const table of tables) {
    const { rows } = await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from "${table}"`));
    resultat[table] = rows[0].n;
  }
  return resultat;
}

describe("migrations 0000 → 0018 sur PostgreSQL", () => {
  it("s'appliquent toutes sans erreur sur une base vide", async () => {
    const { db, pool, fermer } = await creerBasePostgres();
    aFermer.push(fermer);

    const version = await pool.query<{ server_version_num: string }>("show server_version_num");
    console.info(`PostgreSQL ${version.rows[0].server_version_num}`);

    const { rows: appliquees } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
    );
    expect(appliquees[0].n).toBe(journal.entries.length);
    expect(journal.entries.at(-1)?.tag).toBe("0018_cloves_inscrit_par_membre");

    const tables = await tablesPubliques(db);
    for (const table of [
      "cloves_editions",
      "images_editions_cloves",
      "cloves_participants",
      "cloves_paiements",
      "cloves_selections",
      "cloves_blocages",
      "cloves_messages",
      "cloves_signalements",
      "cloves_choix_finaux",
      "cloves_duos",
      "cloves_sessions",
      "cloves_exclusions",
      "cloves_taches_faites",
    ]) {
      expect(tables).toContain(table);
    }

    // Enums de 0017 et enum existant réutilisé (statut_paiement) pour les paiements CLOVES.
    const { rows: enums } = await db.execute<{ nom: string; valeurs: string }>(sql`
      select t.typname as nom, string_agg(e.enumlabel, ',' order by e.enumsortorder) as valeurs
      from pg_type t join pg_enum e on e.enumtypid = t.oid
      where t.typname in ('genre_cloves', 'statut_edition_cloves', 'statut_participant_cloves', 'statut_paiement')
      group by t.typname order by 1`);
    expect(Object.fromEntries(enums.map((e) => [e.nom, e.valeurs]))).toMatchObject({
      genre_cloves: "femme,homme",
      statut_edition_cloves: "brouillon,publiee,archivee",
      statut_participant_cloves: "en_attente,refuse,valide,confirme,exclu,annule",
    });
    const { rows: colonneStatut } = await db.execute<{ udt_name: string }>(sql`
      select udt_name from information_schema.columns where table_name = 'cloves_paiements' and column_name = 'statut'`);
    expect(colonneStatut[0].udt_name).toBe("statut_paiement");

    // Clés étrangères de 0017 et leur ON DELETE (a = no action, c = cascade, n = set null).
    const { rows: cles } = await db.execute<{ t: string; nom: string; sur: string; suppression: string }>(sql`
      select conrelid::regclass::text as t, conname as nom, confrelid::regclass::text as sur, confdeltype as suppression
      from pg_constraint where contype = 'f' and (conrelid::regclass::text like 'cloves_%' or conrelid::regclass::text = 'images_editions_cloves')
      order by 1, 2`);
    const regles = Object.fromEntries(cles.map((c) => [c.nom, `${c.sur}:${c.suppression}`]));
    expect(regles).toEqual({
      cloves_blocages_auteur_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_blocages_cible_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_blocages_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_choix_finaux_cible_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_choix_finaux_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_choix_finaux_participant_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_duos_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_duos_femme_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_duos_homme_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_exclusions_edition_id_cloves_editions_id_fk: "cloves_editions:n",
      cloves_messages_destinataire_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_messages_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_messages_expediteur_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_paiements_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_paiements_participant_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_participants_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_participants_inscrit_par_membre_id_membres_id_fk: "membres:n",
      cloves_participants_membre_id_membres_id_fk: "membres:n",
      cloves_selections_auteur_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_selections_cible_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_selections_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_signalements_auteur_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_signalements_cible_id_cloves_participants_id_fk: "cloves_participants:c",
      cloves_signalements_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      cloves_signalements_message_id_cloves_messages_id_fk: "cloves_messages:n",
      cloves_taches_faites_edition_id_cloves_editions_id_fk: "cloves_editions:c",
      images_editions_cloves_edition_id_cloves_editions_id_fk: "cloves_editions:c",
    });

    // Index uniques qui portent les règles « une seule fois » sous concurrence.
    const { rows: uniques } = await db.execute<{ nom: string; def: string }>(sql`
      select indexname as nom, indexdef as def from pg_indexes
      where schemaname = 'public' and tablename like 'cloves_%' and indexdef like 'CREATE UNIQUE%' order by 1`);
    expect(uniques.map((u) => u.nom)).toEqual(
      expect.arrayContaining([
        "cloves_blocages_paire_idx",
        "cloves_duos_femme_idx",
        "cloves_duos_homme_idx",
        "cloves_participants_identifiant_idx",
        "cloves_selections_paire_idx",
        "cloves_taches_faites_edition_id_cle_pk",
        "cloves_choix_finaux_pkey",
      ]),
    );
  });

  it("0017 et 0018 sur une base déjà en 0016 avec des données : rien d'existant n'est modifié", async () => {
    // Dossier de migrations arrêté à 0016 (copie, journal tronqué), dans le dossier temporaire du système.
    const dossier = mkdtempSync(path.join(os.tmpdir(), "clans-migrations-0016-"));
    aSupprimer.push(dossier);
    cpSync(DOSSIER_MIGRATIONS, dossier, { recursive: true });
    const cloves = ["0017_cloves", "0018_cloves_inscrit_par_membre"];
    const tronque = { ...journal, entries: journal.entries.filter((e) => !cloves.includes(e.tag)) };
    expect(tronque.entries).toHaveLength(journal.entries.length - 2);
    expect(tronque.entries.at(-1)?.tag.startsWith("0016_")).toBe(true);
    writeFileSync(path.join(dossier, "meta/_journal.json"), JSON.stringify(tronque, null, 2));

    await recreerBase();
    const { db, pool } = ouvrirPool(4);
    aFermer.push(() => pool.end());
    await migrate(db, { migrationsFolder: dossier });
    expect(await tablesPubliques(db)).not.toContain("cloves_editions");

    // Données existantes avant 0017 (membres, sorties…).
    const fabriques = pourFabriques(db);
    const membre = await creerMembre(fabriques);
    await creerMembre(fabriques, { statut: "suspendu" });
    await creerSortie(fabriques);

    const tablesAvant = await tablesPubliques(db);
    const schemaAvant = await descriptionSchema(db, tablesAvant);
    const comptesAvant = await comptes(db, tablesAvant);
    const { rows: enumsAvant } = await db.execute(sql`
      select t.typname, e.enumlabel, e.enumsortorder from pg_type t join pg_enum e on e.enumtypid = t.oid order by 1, 3`);

    // Montée en 0017 puis 0018, comme en production (drizzle-kit migrate / migrateur Drizzle).
    await migrate(db, { migrationsFolder: DOSSIER_MIGRATIONS });

    const { rows: appliquees } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
    );
    expect(appliquees[0].n).toBe(journal.entries.length);
    expect(await descriptionSchema(db, tablesAvant)).toEqual(schemaAvant);
    expect(await comptes(db, tablesAvant)).toEqual(comptesAvant);
    const { rows: enumsApres } = await db.execute(sql`
      select t.typname, e.enumlabel, e.enumsortorder from pg_type t join pg_enum e on e.enumtypid = t.oid
      where t.typname not in ('genre_cloves', 'statut_edition_cloves', 'statut_participant_cloves') order by 1, 3`);
    expect(enumsApres).toEqual(enumsAvant);

    // Clés étrangères de 0017 vers l'existant : supprimer un membre ne supprime pas sa participation CLOVES.
    const edition = await creerEditionCloves(fabriques);
    const participant = await creerParticipantCloves(fabriques, edition.id, { membreId: membre.id });
    await db.delete(membres).where(eq(membres.id, membre.id));
    const [apres] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, participant.id));
    expect(apres).toMatchObject({ id: participant.id, membreId: null, inscritParMembreId: null });
  });

  it("ON DELETE de 0017 : signalement gardé sans son message, exclusion gardée sans son édition, cascade sinon", async () => {
    const { db, fermer } = await creerBasePostgres({ max: 4 });
    aFermer.push(fermer);
    const fabriques = pourFabriques(db);
    const edition = await creerEditionCloves(fabriques);
    const a = await creerParticipantCloves(fabriques, edition.id);
    const b = await creerParticipantCloves(fabriques, edition.id, { genre: "homme" });
    const [message] = await db
      .insert(clovesMessages)
      .values({ editionId: edition.id, expediteurId: b.id, destinataireId: a.id, contenu: "Bonjour" })
      .returning();
    const [signalement] = await db
      .insert(clovesSignalements)
      .values({ editionId: edition.id, messageId: message.id, auteurId: a.id, cibleId: b.id, motif: "Insultes" })
      .returning();
    await db.insert(clovesExclusions).values({ editionId: edition.id, email: b.email, telephone: b.telephone, motif: "Insultes" });

    await db.delete(clovesMessages).where(eq(clovesMessages.id, message.id));
    expect((await db.select().from(clovesSignalements).where(eq(clovesSignalements.id, signalement.id)))[0].messageId).toBeNull();

    await db.delete(clovesEditions).where(eq(clovesEditions.id, edition.id));
    expect(await db.select().from(clovesParticipants)).toEqual([]);
    expect(await db.select().from(clovesSignalements)).toEqual([]);
    const exclusions = await db.select().from(clovesExclusions);
    expect(exclusions).toHaveLength(1);
    expect(exclusions[0].editionId).toBeNull();
  });
});
