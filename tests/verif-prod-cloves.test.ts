// Vérification « production » de la tâche périodique CLOVES (file cloves-phases, toutes les 15 min) : cas où une
// étape ou un email du calendrier est perdu définitivement. Ces tests décrivent le comportement attendu : ils
// échouent tant que le défaut est présent.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { clovesParticipants } from "@/lib/db/schema";
import type { TacheNotification } from "@/lib/jobs";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { ordreCalendrierValide } = await import("@/lib/cloves/regles");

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

const envoyes = (modele: TacheNotification["modele"]) =>
  vi.mocked(programmerNotification).mock.calls.map(([t]) => t).filter((t) => t.modele === modele);
const minutes = (n: number) => n * 60_000;

it("choix final fermé à l'heure du rendez-vous (calendrier accepté) : l'email « résultat du choix final » part", async () => {
  // figerDuos juge la fermeture sur l'heure réelle : calendrier déjà échu, fermeture et rendez-vous à la même
  // seconde (il y a 1 s), comme l'admin peut le saisir.
  const il_y_a = (ms: number) => new Date(Date.now() - ms);
  const fermeture = il_y_a(1_000);
  const edition = await creerEditionCloves(db, {
    inscriptionsFermeesLe: il_y_a(10 * 86_400_000),
    selectionOuverteLe: il_y_a(8 * 86_400_000),
    matchsRevelesLe: il_y_a(6 * 86_400_000),
    choixFinalOuvertLe: il_y_a(3 * 86_400_000),
    choixFinalFermeLe: fermeture,
    rendezVousLe: fermeture,
  });
  // Calendrier accepté par l'admin (verifierEdition → ordreCalendrierValide : fermeture « au plus tard » au rendez-vous).
  expect(ordreCalendrierValide(edition)).toBe(true);
  const femme = await creerParticipantCloves(db, edition.id);
  const homme = await creerParticipantCloves(db, edition.id, { genre: "homme" });

  // Premier passage de la file après la fermeture (toujours ≥ échéance : ici 1 s après), puis les suivants.
  await avancerEditionsCloves(new Date());
  await avancerEditionsCloves(new Date(Date.now() + minutes(15)));
  expect(envoyes("cloves-resultat").map((t) => t.email).sort()).toEqual([femme.email, homme.email].sort());
});

it("processus arrêté pendant une tâche (redéploiement Coolify) : l'étape est refaite au passage suivant", async () => {
  const edition = await creerEditionCloves(db, {
    inscriptionsFermeesLe: new Date(Date.now() - 2 * 86_400_000),
    selectionOuverteLe: new Date(Date.now() - minutes(1)),
  });
  const valide = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null });

  // Le passage réserve la clé « annulation_non_payes » puis s'arrête net pendant l'annulation (processus tué :
  // ni fin, ni libération de la clé). Simulé par une mise à jour qui ne rend jamais la main.
  const bloquee = { set: () => bloquee, where: () => bloquee, returning: () => new Promise(() => {}) };
  const panne = vi.spyOn(db, "update").mockImplementationOnce(() => bloquee as never);
  void avancerEditionsCloves(new Date());
  await new Promise((resolve) => setTimeout(resolve, 100));
  panne.mockRestore();

  // Le serveur redémarre, la file repasse 15 min plus tard.
  await avancerEditionsCloves(new Date(Date.now() + minutes(15)));
  const [apres] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, valide.id));
  expect(apres.statut).toBe("annule");
  expect(envoyes("cloves-annule").map((t) => t.email)).toEqual([valide.email]);
});
