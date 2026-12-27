import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesExclusions, clovesParticipants, clovesSessions, clovesSignalements } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { exclureParIdentifiant, listeInscriptions } = await import("@/lib/cloves/participants");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
const lire = async (id: string) => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];

describe("exclureParIdentifiant", () => {
  it("exclut par le CLV : statut, motif, sessions CLOVES fermées, exclusion gardée, signalements traités", async () => {
    const edition = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, edition.id);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme", email: "yao@example.com", telephone: "2250505050505" });
    await db.insert(clovesSessions).values([
      { id: "session-yao", email: "yao@example.com", expireLe: dans(10) },
      { id: "session-awa", email: awa.email, expireLe: dans(10) },
    ]);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const classeLe = dans(-1);
    await db.insert(clovesSignalements).values([
      { editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "Insultes" },
      // Seul le signalement en attente contre l'exclu, dans cette édition, est traité. Les autres restent :
      // déjà classé sans suite, écrit par l'exclu, contre lui dans une autre édition.
      { editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "Relances", traiteLe: classeLe, decision: "classe" },
      { editionId: edition.id, auteurId: yao.id, cibleId: awa.id, motif: "Écrit par Yao" },
      { editionId: autre.id, auteurId: awa.id, cibleId: yao.id, motif: "Autre édition" },
    ]);
    await exclureParIdentifiant(edition.id, yao.identifiant!, "  Insultes répétées  ");
    expect(await lire(yao.id)).toMatchObject({ statut: "exclu", motifExclusion: "Insultes répétées", exclureLe: expect.any(Date) });
    expect((await db.select().from(clovesSessions)).map((s) => s.email)).toEqual([awa.email]);
    expect(await db.select().from(clovesExclusions)).toEqual([expect.objectContaining({
      editionId: edition.id, email: "yao@example.com", telephone: "2250505050505", motif: "Insultes répétées",
    })]);
    const signalements = await db.select().from(clovesSignalements).orderBy(clovesSignalements.id);
    expect(signalements.map((s) => [s.motif, s.decision, s.traiteLe])).toEqual([
      ["Insultes", "exclu", expect.any(Date)],
      ["Relances", "classe", classeLe],
      ["Écrit par Yao", null, null],
      ["Autre édition", null, null],
    ]);
  });

  it("refuse un CLV d'une autre édition, un motif vide, un participant déjà exclu", async () => {
    const edition = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { identifiant: "CLV-842" });
    await expect(exclureParIdentifiant(edition.id, "CLV-842", "Motif")).rejects.toThrow("Participant introuvable.");
    const p = await creerParticipantCloves(db, edition.id);
    await expect(exclureParIdentifiant(edition.id, p.identifiant!, "   ")).rejects.toThrow("Indique le motif de l’exclusion.");
    await exclureParIdentifiant(edition.id, p.identifiant!, "Motif");
    await expect(exclureParIdentifiant(edition.id, p.identifiant!, "Motif")).rejects.toThrow("Seul un participant confirmé peut être exclu.");
    expect(await db.select().from(clovesExclusions)).toHaveLength(1);
  });
});

describe("listeInscriptions : avertissement d'exclusion", () => {
  // Review Focus 5
  it("signale une exclusion d'une autre édition par email ou par téléphone", async () => {
    const ancienne = await creerEditionCloves(db, { statut: "archivee" });
    const le = new Date("2026-03-01T00:00:00Z");
    await db.insert(clovesExclusions).values([
      { editionId: ancienne.id, email: "yao@example.com", telephone: "2250505050505", motif: "Insultes", creeLe: le },
      { editionId: null, email: "ancien@example.com", telephone: "2250505050505", motif: "Ancien", creeLe: new Date("2025-06-01T00:00:00Z") },
    ]);
    const edition = await creerEditionCloves(db);
    const enAttente = { statut: "en_attente", identifiant: null } as const;
    // Ines ne correspond qu'à l'exclusion sans édition (édition supprimée depuis).
    await creerParticipantCloves(db, edition.id, { ...enAttente, prenom: "Ines", email: "ancien@example.com", telephone: "2250909090909", creeLe: dans(-4) });
    await creerParticipantCloves(db, edition.id, { ...enAttente, prenom: "Yao", email: "nouveau@example.com", telephone: "2250505050505", creeLe: dans(-3) });
    await creerParticipantCloves(db, edition.id, { ...enAttente, prenom: "Koffi", email: "yao@example.com", telephone: "2250101010101", creeLe: dans(-2) });
    await creerParticipantCloves(db, edition.id, { ...enAttente, prenom: "Awa", creeLe: dans(-1) });
    expect((await listeInscriptions(edition.id, {})).map((l) => [l.prenom, l.exclusion])).toEqual([
      ["Ines", { motif: "Ancien", le: new Date("2025-06-01T00:00:00Z") }],
      ["Yao", { motif: "Insultes", le }],
      ["Koffi", { motif: "Insultes", le }],
      ["Awa", null],
    ]);
  });

  it("une exclusion de la même édition n'est pas un avertissement (statut « Exclu » déjà visible)", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id);
    await exclureParIdentifiant(edition.id, p.identifiant!, "Motif");
    expect((await listeInscriptions(edition.id, {}))[0]).toMatchObject({ statut: "exclu", exclusion: null });
  });
});
