import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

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
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { actionAnnulerParticipantCloves, actionRefuserParticipantCloves, actionValiderParticipantCloves } = await import(
  "@/app/admin/(gestion)/cloves/actions"
);
const { verifierAdmin } = await import("@/lib/admin");
const { programmerNotification } = await import("@/lib/jobs");

/** L'appel suivant à verifierAdmin échoue comme sans session admin (lib/admin). */
const refuserAdmin = () =>
  vi.mocked(verifierAdmin).mockRejectedValueOnce(new Error("Accès réservé à l'administration CLANS."));

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  vi.mocked(programmerNotification).mockReset();
});

const enAttente = { statut: "en_attente", identifiant: null } as const;
const lire = async (id: string) => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];

/** Formulaire d'une carte de la page Inscriptions. */
function formulaire(champs: Record<string, string>) {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
}

describe("actionValiderParticipantCloves", () => {
  it("valide une inscription en attente et annonce l'email de paiement", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    expect(await actionValiderParticipantCloves(null, formulaire({ participantId: p.id }))).toEqual({
      ok: true,
      message: "Inscription validée : l’email « Régler ma participation » est parti.",
    });
    expect((await lire(p.id)).statut).toBe("valide");
    expect(programmerNotification).toHaveBeenCalledWith(expect.objectContaining({ modele: "cloves-valide", email: p.email }));
  });

  it("affiche l'erreur métier d'une inscription qui n'est plus en attente", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "refuse" });
    expect(await actionValiderParticipantCloves(null, formulaire({ participantId: p.id }))).toEqual({
      ok: false,
      message: "Seule une inscription en attente peut être validée.",
    });
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("refuse un identifiant d'inscription mal formé", async () => {
    expect(await actionValiderParticipantCloves(null, formulaire({ participantId: "42" }))).toEqual({
      ok: false,
      message: "Inscription introuvable.",
    });
  });
});

describe("actionRefuserParticipantCloves", () => {
  it("refuse avec le motif saisi, sans espaces autour", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    expect(
      await actionRefuserParticipantCloves(null, formulaire({ participantId: p.id, motif: "  Profil incomplet  " })),
    ).toEqual({ ok: true, message: "Inscription refusée." });
    expect(await lire(p.id)).toMatchObject({ statut: "refuse", motifRefus: "Profil incomplet" });
    expect(programmerNotification).toHaveBeenCalledWith(
      expect.objectContaining({ modele: "cloves-refuse", motif: "Profil incomplet" }),
    );
  });

  it("motif facultatif : champ vide ou absent → aucun motif", async () => {
    const e = await creerEditionCloves(db);
    const vide = await creerParticipantCloves(db, e.id, enAttente);
    const absent = await creerParticipantCloves(db, e.id, enAttente);
    expect(await actionRefuserParticipantCloves(null, formulaire({ participantId: vide.id, motif: "   " }))).toMatchObject({
      ok: true,
    });
    expect(await actionRefuserParticipantCloves(null, formulaire({ participantId: absent.id }))).toMatchObject({ ok: true });
    expect((await lire(vide.id)).motifRefus).toBeNull();
    expect((await lire(absent.id)).motifRefus).toBeNull();
  });

  it("motif de plus de 500 caractères : refusé, inscription inchangée", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    expect(await actionRefuserParticipantCloves(null, formulaire({ participantId: p.id, motif: "a".repeat(501) }))).toEqual({
      ok: false,
      message: "Le motif ne doit pas dépasser 500 caractères.",
    });
    expect((await lire(p.id)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
  });
});

describe("actionAnnulerParticipantCloves", () => {
  it("annule une place payée", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id);
    expect(await actionAnnulerParticipantCloves(null, formulaire({ participantId: p.id }))).toEqual({
      ok: true,
      message: "Inscription annulée.",
    });
    expect((await lire(p.id)).statut).toBe("annule");
  });

  it("affiche l'erreur métier d'une inscription déjà annulée", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "annule" });
    expect(await actionAnnulerParticipantCloves(null, formulaire({ participantId: p.id }))).toEqual({
      ok: false,
      message: "Cette inscription ne peut plus être annulée.",
    });
  });
});

describe("droits", () => {
  // Formulaires valides : sans le contrôle des droits, chaque action modifierait l'inscription.
  it("validation refusée sans session admin : toujours en attente, aucun email", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    refuserAdmin();
    await expect(actionValiderParticipantCloves(null, formulaire({ participantId: p.id }))).rejects.toThrow("Accès réservé");
    expect((await lire(p.id)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("refus refusé sans session admin : toujours en attente, aucun email", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    refuserAdmin();
    await expect(
      actionRefuserParticipantCloves(null, formulaire({ participantId: p.id, motif: "Profil incomplet" })),
    ).rejects.toThrow("Accès réservé");
    expect((await lire(p.id)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("annulation refusée sans session admin : place toujours confirmée", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id);
    refuserAdmin();
    await expect(actionAnnulerParticipantCloves(null, formulaire({ participantId: p.id }))).rejects.toThrow("Accès réservé");
    expect((await lire(p.id)).statut).toBe("confirme");
  });
});
