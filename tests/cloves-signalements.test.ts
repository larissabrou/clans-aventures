import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesMessages, clovesSignalements } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails (importée par la messagerie) : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { classerSignalement, listeSignalements } = await import("@/lib/cloves/messagerie");
const { statistiquesEdition } = await import("@/lib/cloves/statistiques");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

let editionId: number;
const ecrire = async (de: { id: string }, a: { id: string }, contenu: string, creeLe = new Date()) =>
  (await db.insert(clovesMessages).values({ editionId, expediteurId: de.id, destinataireId: a.id, contenu, creeLe }).returning())[0];
const signalement = async (valeurs: Omit<typeof clovesSignalements.$inferInsert, "editionId">) =>
  (await db.insert(clovesSignalements).values({ editionId, ...valeurs }).returning())[0];

describe("listeSignalements", () => {
  // Review Focus 2
  it("le message signalé et ses 5 précédents dans cette conversation, identifiants CLV et masquages seulement", async () => {
    editionId = (await creerEditionCloves(db)).id;
    const awa = await creerParticipantCloves(db, editionId, { masquages: 2 });
    const yao = await creerParticipantCloves(db, editionId, { genre: "homme", prenom: "Yao", nom: "Kouassi", masquages: 5 });
    const kofi = await creerParticipantCloves(db, editionId, { genre: "homme" });
    const ids: number[] = [];
    for (let i = 1; i <= 7; i++) ids.push((await ecrire(i % 2 ? yao : awa, i % 2 ? awa : yao, `Message ${i}`)).id);
    await ecrire(kofi, yao, "Autre conversation de la cible");
    await signalement({ messageId: ids[6], auteurId: awa.id, cibleId: yao.id, motif: "Insistant" });
    await ecrire(yao, awa, "Message 8, après le signalé");
    const [ligne] = await listeSignalements(editionId);
    expect(ligne).toMatchObject({
      motif: "Insistant", traiteLe: null, decision: null,
      auteur: { identifiant: awa.identifiant, masquages: 2 },
      cible: { identifiant: yao.identifiant, masquages: 5, statut: "confirme" },
    });
    expect(ligne.messages.map((m) => [m.contenu, m.expediteur, m.designe])).toEqual([
      ["Message 2", awa.identifiant, false], ["Message 3", yao.identifiant, false], ["Message 4", awa.identifiant, false],
      ["Message 5", yao.identifiant, false], ["Message 6", awa.identifiant, false], ["Message 7", yao.identifiant, true],
    ]);
    const json = JSON.stringify(await listeSignalements(editionId));
    for (const valeur of [awa.id, awa.prenom, awa.nom, awa.email, awa.telephone, yao.id, "Yao", "Kouassi", yao.email, yao.telephone]) {
      expect(json).not.toContain(valeur);
    }
  });

  it("conversation signalée sans message désigné : les 6 derniers messages envoyés avant le signalement", async () => {
    editionId = (await creerEditionCloves(db)).id;
    const awa = await creerParticipantCloves(db, editionId);
    const yao = await creerParticipantCloves(db, editionId, { genre: "homme" });
    const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    for (let i = 1; i <= 7; i++) await ecrire(yao, awa, `Message ${i}`, ilYA(10 - i));
    await signalement({ messageId: null, auteurId: awa.id, cibleId: yao.id, motif: "Comportement", creeLe: ilYA(2) });
    await ecrire(yao, awa, "Après le signalement");
    const [ligne] = await listeSignalements(editionId);
    expect(ligne.messages.map((m) => m.contenu)).toEqual(["Message 2", "Message 3", "Message 4", "Message 5", "Message 6", "Message 7"]);
    expect(ligne.messages.some((m) => m.designe)).toBe(false);
  });
});

describe("classerSignalement et compteur", () => {
  it("classe un signalement une seule fois ; le tableau de bord compte ceux en attente de l'édition", async () => {
    editionId = (await creerEditionCloves(db)).id;
    const a = await creerParticipantCloves(db, editionId);
    const b = await creerParticipantCloves(db, editionId, { genre: "homme" });
    const premier = await signalement({ auteurId: a.id, cibleId: b.id, motif: "1" });
    await signalement({ auteurId: b.id, cibleId: a.id, motif: "2" });
    await signalement({ auteurId: a.id, cibleId: b.id, motif: "3" });
    // Deux signalements déjà traités, à dates explicites (deux classements de suite pourraient tomber dans la même
    // milliseconde) ; le plus ancien est créé d'abord, pour qu'un tri par création ou par traitement croissant échoue.
    const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await signalement({ auteurId: a.id, cibleId: b.id, motif: "traité il y a 1 h", traiteLe: ilYA(60), decision: "classe" });
    await signalement({ auteurId: b.id, cibleId: a.id, motif: "traité il y a 1 min", traiteLe: ilYA(1), decision: "classe" });
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const [c, d] = [await creerParticipantCloves(db, autre.id), await creerParticipantCloves(db, autre.id, { genre: "homme" })];
    await db.insert(clovesSignalements).values({ editionId: autre.id, auteurId: c.id, cibleId: d.id, motif: "4" });

    await classerSignalement(premier.id);
    expect((await db.select().from(clovesSignalements).where(eq(clovesSignalements.id, premier.id)))[0])
      .toMatchObject({ decision: "classe", traiteLe: expect.any(Date) });
    await expect(classerSignalement(premier.id)).rejects.toThrow("Ce signalement est déjà traité.");
    await expect(classerSignalement(99_999)).rejects.toThrow("Ce signalement n’existe plus.");
    expect((await statistiquesEdition(editionId)).signalementsEnAttente).toBe(2);
    // En attente du plus ancien au plus récent, puis traités du plus récent au plus ancien (« 1 » vient d'être classé).
    expect((await listeSignalements(editionId)).map((l) => l.motif))
      .toEqual(["2", "3", "1", "traité il y a 1 min", "traité il y a 1 h"]);
  });
});
