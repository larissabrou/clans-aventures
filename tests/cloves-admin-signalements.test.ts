import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesExclusions, clovesParticipants, clovesSignalements } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Admin connecté simulé ; le reste du module reste réel.
vi.mock("@/lib/admin", async (original) => ({
  ...(await original<typeof import("@/lib/admin")>()),
  verifierAdmin: vi.fn(async () => ({ id: "admin" })),
}));
// refresh() exige une Server Action en cours : sans effet ici.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi des e-mails (importée par la messagerie) : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { actionClasserSignalementCloves, actionExclureParticipantCloves } = await import(
  "@/app/admin/(gestion)/cloves/actions"
);
const { verifierAdmin } = await import("@/lib/admin");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

const formulaire = (champs: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

const statut = async (id: string) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0].statut;

describe("actions des signalements", () => {
  it("exclut depuis le signalement, par l'identifiant CLV", async () => {
    const edition = await creerEditionCloves(db);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    expect(
      await actionExclureParticipantCloves(
        null,
        formulaire({ editionId: String(edition.id), identifiant: yao.identifiant!, motif: "Insultes" }),
      ),
    ).toEqual({
      ok: true,
      message: `${yao.identifiant} est exclu : ses sessions CLOVES sont fermées et ses conversations passent en lecture seule. Un éventuel remboursement se fait à la main.`,
    });
    expect(await statut(yao.id)).toBe("exclu");
  });

  it("motif manquant ou fait de caractères invisibles : message du formulaire, personne n'est exclu", async () => {
    const edition = await creerEditionCloves(db);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    // Espace sans chasse et braille vide : trim() les laisse, ils s'affichent vides.
    for (const motif of ["", "   ", "​⠀\r\n"]) {
      expect(
        await actionExclureParticipantCloves(
          null,
          formulaire({ editionId: String(edition.id), identifiant: yao.identifiant!, motif }),
        ),
      ).toEqual({ ok: false, message: "Indique le motif de l’exclusion." });
    }
    expect(await statut(yao.id)).toBe("confirme");
    expect(await db.select().from(clovesExclusions)).toEqual([]);
  });

  it("retours à la ligne de la zone de texte (« \\r\\n ») : un caractère chacun, enregistrés en « \\n »", async () => {
    const edition = await creerEditionCloves(db);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    // 10 lignes de 49 caractères : 499 caractères pour le maxLength de la zone de texte, 508 envoyés en « \r\n ».
    const lignes = Array.from({ length: 10 }, (_, i) => String(i).repeat(49));
    const attendu = lignes.join("\n");
    expect(attendu).toHaveLength(499);
    expect(
      await actionExclureParticipantCloves(
        null,
        formulaire({ editionId: String(edition.id), identifiant: yao.identifiant!, motif: lignes.join("\r\n") }),
      ),
    ).toMatchObject({ ok: true });
    const [exclu] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, yao.id));
    expect(exclu).toMatchObject({ statut: "exclu", motifExclusion: attendu });
    expect(await db.select({ motif: clovesExclusions.motif }).from(clovesExclusions)).toEqual([{ motif: attendu }]);
  });

  it("classe un signalement ; une seconde fois, l'erreur métier est affichée", async () => {
    const edition = await creerEditionCloves(db);
    const [a, b] = [
      await creerParticipantCloves(db, edition.id),
      await creerParticipantCloves(db, edition.id, { genre: "homme" }),
    ];
    const [s] = await db
      .insert(clovesSignalements)
      .values({ editionId: edition.id, auteurId: a.id, cibleId: b.id, motif: "Test" })
      .returning();
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: String(s.id) }))).toEqual({
      ok: true,
      message: "Signalement classé.",
    });
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: String(s.id) }))).toEqual({
      ok: false,
      message: "Ce signalement est déjà traité.",
    });
  });

  it("identifiant qui n'est pas un CLV, motif trop long, édition ou signalement invalide : refusés sans rien écrire", async () => {
    const edition = await creerEditionCloves(db);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    const exclure = (champs: Record<string, string>) =>
      actionExclureParticipantCloves(
        null,
        formulaire({ editionId: String(edition.id), identifiant: yao.identifiant!, motif: "Insultes", ...champs }),
      );
    expect(await exclure({ identifiant: "Awa Koné" })).toEqual({ ok: false, message: "Identifiant CLV invalide." });
    expect(await exclure({ motif: "x".repeat(501) })).toEqual({
      ok: false,
      message: "Le motif ne doit pas dépasser 500 caractères.",
    });
    expect(await exclure({ editionId: "abc" })).toEqual({ ok: false, message: "Cette édition n’existe plus." });
    // CLV bien formé mais inconnu dans cette édition : l'erreur métier de exclureParIdentifiant.
    expect(await exclure({ identifiant: "CLV-999" })).toEqual({ ok: false, message: "Participant introuvable." });
    expect(await statut(yao.id)).toBe("confirme");
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: "abc" }))).toEqual({
      ok: false,
      message: "Ce signalement n’existe plus.",
    });
  });

  it("sans session admin : refusé avant toute écriture", async () => {
    const edition = await creerEditionCloves(db);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    vi.mocked(verifierAdmin).mockRejectedValueOnce(new Error("Accès réservé à l'administration CLANS."));
    await expect(
      actionExclureParticipantCloves(
        null,
        formulaire({ editionId: String(edition.id), identifiant: yao.identifiant!, motif: "Insultes" }),
      ),
    ).rejects.toThrow("Accès réservé");
    expect(await statut(yao.id)).toBe("confirme");
  });
});
