import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ageLe, ordreCalendrierValide, phaseEdition } from "@/lib/cloves/regles";
import { clovesDuos, clovesEditions, clovesParticipants, clovesSessions, membres } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

let db: BaseDeTest;
let fermer: () => Promise<void>;
beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
const edition = async () =>
  (
    await db
      .insert(clovesEditions)
      .values({
        titre: "Édition février 2027",
        accroche: "Là où les belles histoires commencent.",
        rendezVousLe: dans(50),
        prixMembre: 15_000,
        prixNonMembre: 25_000,
        reglement: "Règlement.",
        inscriptionsFermeesLe: dans(20),
        selectionOuverteLe: dans(25),
        matchsRevelesLe: dans(35),
        choixFinalOuvertLe: dans(40),
        choixFinalFermeLe: dans(43),
      })
      .returning()
  )[0];
const participant = (editionId: number, valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}) =>
  db
    .insert(clovesParticipants)
    .values({ editionId, prenom: "Awa", nom: "Koné", email: "awa@example.com", telephone: "2250707070707",
      genre: "femme", reglementAccepteLe: new Date(), ...valeurs })
    .returning();

describe("schéma CLOVES", () => {
  it("la migration 0017 crée les treize tables", async () => {
    const { rows } = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public' and (tablename like 'cloves_%' or tablename = 'images_editions_cloves')`,
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual(
      ["cloves_blocages", "cloves_choix_finaux", "cloves_duos", "cloves_editions", "cloves_exclusions",
        "cloves_messages", "cloves_paiements", "cloves_participants", "cloves_selections", "cloves_sessions",
        "cloves_signalements", "cloves_taches_faites", "images_editions_cloves"],
    );
  });

  it("une édition a 20 / 20 places, 25–45 ans, 5 sélections et naît en brouillon", async () => {
    expect(await edition()).toMatchObject({
      placesFemmes: 20, placesHommes: 20, ageMin: 25, ageMax: 45, selectionsMax: 5, statut: "brouillon",
    });
  });

  it("un participant naît en attente, sans intérêt ni masquage ; sa date de naissance reste une chaîne", async () => {
    const [p] = await participant((await edition()).id, { dateNaissance: "1996-05-04" });
    expect(p).toMatchObject({ statut: "en_attente", interets: [], masquages: 0, identifiant: null, dateNaissance: "1996-05-04" });
  });

  it("un identifiant CLV est unique dans une édition ; plusieurs participants sans identifiant cohabitent", async () => {
    const { id } = await edition();
    await participant(id);
    await participant(id);
    await participant(id, { identifiant: "CLV-027" });
    await expect(participant(id, { identifiant: "CLV-027" })).rejects.toThrow();
  });

  it("un exclu ou un annulé garde son identifiant CLV, qui reste pris dans l'édition", async () => {
    const { id } = await edition();
    const [exclu] = await participant(id, { statut: "confirme", identifiant: "CLV-027", confirmeLe: new Date() });
    const [annule] = await participant(id, { statut: "confirme", identifiant: "CLV-028", confirmeLe: new Date() });
    await db.update(clovesParticipants).set({ statut: "exclu", exclureLe: new Date() })
      .where(eq(clovesParticipants.id, exclu.id));
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: new Date() })
      .where(eq(clovesParticipants.id, annule.id));
    expect(
      await db.select({ statut: clovesParticipants.statut, identifiant: clovesParticipants.identifiant })
        .from(clovesParticipants).orderBy(clovesParticipants.identifiant),
    ).toEqual([{ statut: "exclu", identifiant: "CLV-027" }, { statut: "annule", identifiant: "CLV-028" }]);
    await expect(participant(id, { identifiant: "CLV-027" })).rejects.toThrow();
  });

  it("une session CLOVES ne tient qu'à l'email : membre (même suspendu) ou non, chacun peut en ouvrir une", async () => {
    await db.insert(membres).values({ prenom: "Awa", nom: "Koné", email: "awa@example.com", telephone: "2250707070707",
      statut: "suspendu", charteAccepteeLe: new Date() });
    await db.insert(clovesSessions).values([
      { id: "empreinte-membre", email: "awa@example.com", expireLe: dans(30) },
      { id: "empreinte-non-membre", email: "fatou@example.com", expireLe: dans(30) },
    ]);
    // Aucune colonne ne lie la session à un membre ou ne la réserve aux non-membres.
    const { rows } = await db.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'cloves_sessions'`,
    );
    expect(rows.map((r) => r.column_name).sort()).toEqual(["cree_le", "email", "expire_le", "id"]);
    expect(await db.select({ email: clovesSessions.email }).from(clovesSessions).orderBy(clovesSessions.email))
      .toEqual([{ email: "awa@example.com" }, { email: "fatou@example.com" }]);
  });

  it("une même femme ne figure que dans un seul duo", async () => {
    const { id } = await edition();
    const [femme] = await participant(id);
    const [h1] = await participant(id, { genre: "homme" });
    const [h2] = await participant(id, { genre: "homme" });
    await db.insert(clovesDuos).values({ editionId: id, femmeId: femme.id, hommeId: h1.id });
    await expect(db.insert(clovesDuos).values({ editionId: id, femmeId: femme.id, hommeId: h2.id })).rejects.toThrow();
  });
});

describe("fabriques CLOVES", () => {
  it("creerEditionCloves : publiée, ouverte aux inscriptions, calendrier dans l'ordre", async () => {
    const e = await creerEditionCloves(db);
    expect(e).toMatchObject({ statut: "publiee", titre: "Édition février 2027", placesFemmes: 20, placesHommes: 20,
      prixMembre: 15_000, prixNonMembre: 25_000, ageMin: 25, ageMax: 45, selectionsMax: 5 });
    expect(ordreCalendrierValide(e)).toBe(true);
    expect(phaseEdition(e, new Date())).toBe("inscriptions");
  });

  it("creerParticipantCloves : femme confirmée de 30 ans, identifiants distincts", async () => {
    const e = await creerEditionCloves(db);
    const a = await creerParticipantCloves(db, e.id);
    const b = await creerParticipantCloves(db, e.id, { genre: "homme" });
    expect(a).toMatchObject({ statut: "confirme", genre: "femme" });
    expect(a.identifiant).toMatch(/^CLV-\d{3}$/);
    expect(a.identifiant).not.toBe(b.identifiant);
    expect(ageLe(a.dateNaissance!, new Date())).toBe(30);
  });
});
