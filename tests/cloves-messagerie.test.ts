import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  clovesBlocages,
  clovesEditions,
  clovesMessages,
  clovesParticipants,
  clovesSelections,
  clovesSignalements,
} from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
const { programmerNotification } = await import("@/lib/jobs");
const { bloquer, conversation, conversationsFermees, envoyerMessageCloves, signaler } = await import("@/lib/cloves/messagerie");
const { matchsDe } = await import("@/lib/cloves/matchs");

let db: BaseDeTest;
let fermer: () => Promise<void>;
beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
let edition: EditionCloves;
let awa: ParticipantConnecte;
let yao: ParticipantConnecte;

const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const relire = async (p: { id: string }) =>
  connecte((await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id)))[0]);
const clv = (p: ParticipantCloves) => p.identifiant!;
const choisir = (auteur: { id: string }, cible: { id: string }) =>
  db.insert(clovesSelections).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
const ecrire = async (de: { id: string }, a: { id: string }, contenu: string) =>
  (await db.insert(clovesMessages).values({ editionId: edition.id, expediteurId: de.id, destinataireId: a.id, contenu }).returning())[0];
const changerStatut = (p: { id: string }, statut: ParticipantCloves["statut"]) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
// Départ daté, comme l'enregistrent l'exclusion (exclureLe) et l'annulation (annuleLe).
const partir = (p: { id: string }, statut: "exclu" | "annule", le: Date) =>
  db
    .update(clovesParticipants)
    .set(statut === "exclu" ? { statut, exclureLe: le } : { statut, annuleLe: le })
    .where(eq(clovesParticipants.id, p.id));
async function changerCalendrier(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
  [awa, yao] = [await relire(awa), await relire(yao)];
}

beforeEach(async () => {
  await viderBase(db);
  vi.mocked(programmerNotification).mockReset();
  // Phase d'échanges : matchs révélés hier, choix final dans 5 jours.
  edition = await creerEditionCloves(db, {
    inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-1),
    choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15),
  });
  awa = connecte(await creerParticipantCloves(db, edition.id, { prenom: "Awa", nom: "Koné" }));
  yao = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme", prenom: "Yao", nom: "Kouassi" }));
  await choisir(awa, yao);
  await choisir(yao, awa);
});

describe("conversation", () => {
  it("entre deux participants qui ont matché : ouverte, messages dans l'ordre, sans identité de l'autre", async () => {
    await ecrire(awa, yao, "Bonjour !");
    await ecrire(yao, awa, "Salut, tu aimes la danse ?");
    const c = await conversation(awa, clv(yao));
    expect(c).toMatchObject({ ouverte: true, motifFermeture: null });
    expect(c.messages.map(({ deMoi, contenu }) => ({ deMoi, contenu }))).toEqual([
      { deMoi: true, contenu: "Bonjour !" },
      { deMoi: false, contenu: "Salut, tu aimes la danse ?" },
    ]);
    const envoye = JSON.stringify(c);
    for (const valeur of [yao.id, awa.id, "Yao", "Kouassi", yao.email, yao.telephone]) expect(envoye).not.toContain(valeur);
  });

  it("marque comme lus les messages reçus, pas ceux envoyés", async () => {
    const recu = await ecrire(yao, awa, "Coucou");
    const envoye = await ecrire(awa, yao, "Hello");
    await conversation(awa, clv(yao));
    const lus = Object.fromEntries((await db.select().from(clovesMessages)).map((m) => [m.id, m.lu]));
    expect(lus).toEqual({ [recu.id]: true, [envoye.id]: false });
  });

  it("même réponse sans réciprocité, pour un identifiant inconnu ou pour soi-même", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const ali = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    await choisir(awa, kofi); // Awa a choisi Kofi, pas l'inverse
    await choisir(ali, awa); // Ali a choisi Awa, pas l'inverse
    const essais: [ParticipantConnecte, string][] = [
      [awa, clv(kofi)], [kofi, clv(awa)], [awa, clv(ali)], [ali, clv(awa)], [awa, "CLV-999"], [awa, clv(awa)],
    ];
    for (const [qui, cible] of essais) await expect(conversation(qui, cible)).rejects.toThrow("Conversation introuvable.");
  });

  it("avant la révélation des matchs : introuvable, même avec des choix réciproques", async () => {
    await changerCalendrier({ matchsRevelesLe: dans(1) });
    await expect(conversation(awa, clv(yao))).rejects.toThrow("Conversation introuvable.");
  });

  it("le demandeur doit être confirmé, statut relu en base", async () => {
    await changerStatut(awa, "exclu"); // `awa` garde statut « confirme » : page ouverte avant l'exclusion
    await expect(conversation(awa, clv(yao))).rejects.toThrow("Conversation introuvable.");
  });

  it("l'autre a quitté l'expérience : lecture seule, messages conservés", async () => {
    await ecrire(yao, awa, "À bientôt");
    await changerStatut(yao, "exclu");
    expect(await conversation(awa, clv(yao))).toMatchObject({
      ouverte: false, motifFermeture: "Ce participant a quitté l’expérience.", messages: [{ contenu: "À bientôt" }],
    });
  });

  it("blocage : fermée pour les deux, sans dire à l'autre qui a bloqué", async () => {
    await db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id });
    expect(await conversation(awa, clv(yao)))
      .toMatchObject({ ouverte: false, motifFermeture: "Tu as bloqué ce participant : la conversation est fermée." });
    expect(await conversation(yao, clv(awa))).toMatchObject({ ouverte: false, motifFermeture: "Cette conversation est fermée." });
  });

  it.each([
    ["pendant le choix final", true, { matchsRevelesLe: dans(-4), choixFinalOuvertLe: dans(-1), choixFinalFermeLe: dans(2) }],
    ["le soir du rendez-vous", true,
      { matchsRevelesLe: dans(-6), choixFinalOuvertLe: dans(-4), choixFinalFermeLe: dans(-2), rendezVousLe: new Date(Date.now() - 3_600_000) }],
    ["après le rendez-vous", false,
      { matchsRevelesLe: dans(-6), choixFinalOuvertLe: dans(-4), choixFinalFermeLe: dans(-2), rendezVousLe: dans(-1) }],
  ])("%s : ouverte = %s", async (_, ouverte, calendrier) => {
    await changerCalendrier(calendrier);
    const c = await conversation(awa, clv(yao));
    expect(c.ouverte).toBe(ouverte);
    expect(c.motifFermeture).toBe(ouverte ? null : "Les échanges sont terminés.");
  });
});

describe("conversationsFermees", () => {
  // Un match exclu ou annulé sort de l'onglet Matchs (matchsDe, phase 3) : sa conversation reste lisible en
  // lecture seule, et cette liste en garde l'accès.
  it.each(["exclu", "annule"] as const)("un match %s quitte les matchs, sa conversation reste lisible", async (statut) => {
    await ecrire(yao, awa, "À bientôt");
    await partir(yao, statut, new Date(Date.now() - 3_600_000)); // il y a une heure, matchs révélés hier
    expect(await matchsDe(awa)).toEqual([]);
    expect(await conversationsFermees(awa)).toEqual([clv(yao)]);
    expect(await conversation(awa, clv(yao))).toMatchObject({
      ouverte: false, motifFermeture: "Ce participant a quitté l’expérience.", messages: [{ contenu: "À bientôt" }],
    });
  });

  // Spec 5.6 : une sortie retire la personne des matchs des autres. Partie avant la révélation, elle n'a
  // jamais été un match : rien ne doit trahir son choix réciproque, ni la liste ni l'adresse de la conversation.
  it.each(["exclu", "annule"] as const)("%s avant la révélation des matchs : jamais un match, aucune conversation", async (statut) => {
    await partir(yao, statut, dans(-2)); // matchs révélés hier
    expect(await matchsDe(awa)).toEqual([]);
    expect(await conversationsFermees(awa)).toEqual([]);
    await expect(conversation(awa, clv(yao))).rejects.toThrow("Conversation introuvable.");
  });

  it("seulement les choix réciproques dont l'autre est parti, par identifiant", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const ali = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const sam = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const moussa = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    for (const autre of [kofi, moussa]) {
      await choisir(awa, autre);
      await choisir(autre, awa);
    }
    await choisir(awa, ali); // sans réciprocité
    await choisir(sam, awa); // sans réciprocité
    for (const parti of [moussa, kofi, ali, sam]) await changerStatut(parti, "exclu");
    expect(await conversationsFermees(awa)).toEqual([clv(kofi), clv(moussa)]);
    // Yao, toujours confirmé, reste dans les matchs et n'est pas ici.
    expect(await matchsDe(awa)).toEqual([expect.objectContaining({ identifiant: clv(yao) })]);
  });

  it("avant la révélation des matchs : aucune", async () => {
    await changerStatut(yao, "exclu");
    await changerCalendrier({ matchsRevelesLe: dans(1) });
    expect(await conversationsFermees(awa)).toEqual([]);
  });

  it("le demandeur doit être confirmé, statut relu en base", async () => {
    await changerStatut(yao, "exclu");
    await changerStatut(awa, "exclu"); // `awa` garde statut « confirme » : page ouverte avant l'exclusion
    expect(await conversationsFermees(awa)).toEqual([]);
  });
});

describe("envoyerMessageCloves", () => {
  it("conserve seulement le texte masqué et ajoute les masquages au compteur de l'expéditeur", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Moi c’est Awa : 07 07 07 07 07 ou awa.kone@gmail.com");
    await envoyerMessageCloves(awa, clv(yao), "insta: awa.k");
    const enBase = await db.select().from(clovesMessages).orderBy(clovesMessages.id);
    expect(enBase.map((m) => m.contenu)).toEqual([
      "Moi c’est [coordonnée masquée] : [coordonnée masquée] ou [coordonnée masquée]",
      "[coordonnée masquée]",
    ]);
    expect(JSON.stringify(enBase)).not.toContain("07 07");
    expect((await relire(awa)).masquages).toBe(4);
    expect((await relire(yao)).masquages).toBe(0);
  });

  it("message vide refusé, 1 000 caractères au plus", async () => {
    await expect(envoyerMessageCloves(awa, clv(yao), "   ")).rejects.toThrow("Écris ton message avant de l’envoyer.");
    await expect(envoyerMessageCloves(awa, clv(yao), "a".repeat(1001))).rejects.toThrow("Ton message ne doit pas dépasser 1 000 caractères.");
    await envoyerMessageCloves(awa, clv(yao), ` ${"a".repeat(1000)} `);
    // Un retour à la ligne envoyé par le navigateur (« \r\n ») compte pour un caractère, comme au compteur
    // du formulaire : 1 000 caractères ici (1 499 avant normalisation), enregistrés sans « \r ».
    await envoyerMessageCloves(awa, clv(yao), `${"a\r\n".repeat(499)}aa`);
    const enBase = await db.select().from(clovesMessages).orderBy(clovesMessages.id);
    expect(enBase).toHaveLength(2);
    expect(enBase[1].contenu).toBe(`${"a\n".repeat(499)}aa`);
  });

  it("conversation fermée ou introuvable : refusé avec le motif, rien n'est enregistré ni envoyé", async () => {
    await db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: yao.id, cibleId: awa.id });
    await expect(envoyerMessageCloves(awa, clv(yao), "Tu es là ?")).rejects.toThrow("Cette conversation est fermée.");
    await expect(envoyerMessageCloves(awa, "CLV-999", "Coucou")).rejects.toThrow("Conversation introuvable.");
    expect(await db.select().from(clovesMessages)).toHaveLength(0);
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("le destinataire est prévenu par email, au plus une fois par 6 heures, sans le contenu", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    await envoyerMessageCloves(awa, clv(yao), "Tu es là ?");
    expect(vi.mocked(programmerNotification).mock.calls).toEqual([[
      { modele: "cloves-message", email: yao.email, prenom: "Yao", titre: edition.titre, expediteur: clv(awa) },
    ]]);
    await db.update(clovesParticipants).set({ dernierEmailMessageLe: new Date(Date.now() - 6 * 3_600_000 - 60_000) })
      .where(eq(clovesParticipants.id, yao.id));
    await envoyerMessageCloves(awa, clv(yao), "Toujours partant ?");
    expect(programmerNotification).toHaveBeenCalledTimes(2);
  });

  // Review Focus 1
  it("deux matchs différents écrivent dans les 6 heures : un seul email au destinataire", async () => {
    const fatou = connecte(await creerParticipantCloves(db, edition.id));
    await choisir(fatou, yao);
    await choisir(yao, fatou);
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    await envoyerMessageCloves(fatou, clv(yao), "Hello !");
    expect(programmerNotification).toHaveBeenCalledTimes(1);
    expect(await db.select().from(clovesMessages)).toHaveLength(2);
  });

  it("deux messages simultanés : deux messages, un seul email", async () => {
    await Promise.all([envoyerMessageCloves(awa, clv(yao), "Un"), envoyerMessageCloves(awa, clv(yao), "Deux")]);
    expect(await db.select().from(clovesMessages)).toHaveLength(2);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  // Review Focus 4
  it("email en échec : le message reste enregistré et l'email repart au message suivant", async () => {
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(programmerNotification).mockRejectedValueOnce(new Error("file indisponible"));
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    expect(await db.select().from(clovesMessages)).toHaveLength(1);
    await envoyerMessageCloves(awa, clv(yao), "Tu es là ?");
    expect(programmerNotification).toHaveBeenCalledTimes(2);
    erreurs.mockRestore();
  });
});

describe("bloquer", () => {
  it("ferme la conversation pour les deux ; bloquer deux fois ne crée qu'un blocage", async () => {
    await bloquer(awa, clv(yao));
    await bloquer(awa, clv(yao));
    expect(await db.select().from(clovesBlocages))
      .toEqual([expect.objectContaining({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id })]);
    expect((await conversation(yao, clv(awa))).ouverte).toBe(false);
  });
  it("sans match : introuvable", async () => {
    await expect(bloquer(awa, "CLV-999")).rejects.toThrow("Conversation introuvable.");
  });
});

describe("signaler", () => {
  it("signale un message reçu avec son motif, sans bloquer", async () => {
    const message = await ecrire(yao, awa, "Donne-moi ton numéro !");
    await signaler(awa, clv(yao), message.id, "  Insiste pour avoir mon numéro  ", false);
    expect(await db.select().from(clovesSignalements)).toEqual([expect.objectContaining({
      editionId: edition.id, messageId: message.id, auteurId: awa.id, cibleId: yao.id,
      motif: "Insiste pour avoir mon numéro", traiteLe: null, decision: null,
    })]);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
  });

  it("signale la conversation entière et bloque en même temps", async () => {
    await signaler(awa, clv(yao), null, "Propos déplacés", true);
    expect((await db.select().from(clovesSignalements))[0].messageId).toBeNull();
    expect((await conversation(awa, clv(yao))).motifFermeture).toBe("Tu as bloqué ce participant : la conversation est fermée.");
  });

  it("reste possible une fois la conversation fermée", async () => {
    const message = await ecrire(yao, awa, "…");
    await bloquer(awa, clv(yao));
    await changerStatut(yao, "exclu");
    await signaler(awa, clv(yao), message.id, "Menaces", false);
    expect(await db.select().from(clovesSignalements)).toHaveLength(1);
  });

  it("seulement un message reçu de cette personne", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const fatou = connecte(await creerParticipantCloves(db, edition.id));
    await choisir(awa, kofi);
    await choisir(kofi, awa);
    const mien = await ecrire(awa, yao, "Salut");
    const autreConversation = await ecrire(kofi, awa, "Hey");
    // Écrit par Yao, mais à une autre : Awa ne peut pas le désigner (ni l'admin voir cette conversation par elle).
    const versAutre = await ecrire(yao, fatou, "Coucou");
    await expect(signaler(awa, clv(yao), mien.id, "Test", false)).rejects.toThrow("Message introuvable.");
    await expect(signaler(awa, clv(yao), autreConversation.id, "Test", true)).rejects.toThrow("Message introuvable.");
    await expect(signaler(awa, clv(yao), versAutre.id, "Test", true)).rejects.toThrow("Message introuvable.");
    await expect(signaler(awa, clv(yao), 999_999, "Test", false)).rejects.toThrow("Message introuvable.");
    expect(await db.select().from(clovesSignalements)).toHaveLength(0);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
  });

  it("identifiant de message hors des entiers de la base (champ caché trafiqué) : introuvable, pas une erreur de la base", async () => {
    const message = await ecrire(yao, awa, "Bonjour");
    for (const id of [Number.NaN, message.id + 0.5, 2_147_483_648, Number.POSITIVE_INFINITY, 0, -1]) {
      await expect(signaler(awa, clv(yao), id, "Test", true)).rejects.toThrow("Message introuvable.");
    }
    expect(await db.select().from(clovesSignalements)).toHaveLength(0);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
  });

  it("motif obligatoire, 500 caractères au plus ; sans match : introuvable", async () => {
    await expect(signaler(awa, clv(yao), null, "   ", false)).rejects.toThrow("Indique le motif du signalement.");
    await expect(signaler(awa, clv(yao), null, "a".repeat(501), false)).rejects.toThrow("Le motif ne doit pas dépasser 500 caractères.");
    await expect(signaler(awa, "CLV-999", null, "Motif", false)).rejects.toThrow("Conversation introuvable.");
  });

  it("des caractères invisibles seuls ne font pas un motif ; un retour à la ligne compte pour un caractère", async () => {
    await expect(signaler(awa, clv(yao), null, "\u200b\u2800", false)).rejects.toThrow("Indique le motif du signalement.");
    // Comme pour un message : le navigateur envoie « \r\n », compté pour un caractère par le compteur de la
    // zone de texte. 500 caractères ici (749 avant normalisation), enregistrés sans « \r ».
    await signaler(awa, clv(yao), null, `${"a\r\n".repeat(249)}aa`, false);
    expect((await db.select().from(clovesSignalements))[0].motif).toBe(`${"a\n".repeat(249)}aa`);
  });
});
