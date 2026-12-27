// Tests adverses de la phase 4 de CLOVES (messagerie), angle 1 : accès à une conversation (identifiants CLV
// devinés ou malveillants, conversation d'autrui, soi-même, demandeur parti, autre édition, même réponse pour
// tout refus), ouverture et fermeture aux bornes exactes du calendrier (révélation des matchs, fin du
// rendez-vous, lecture seule ensuite, édition archivée), masquage des coordonnées (seul le texte masqué est
// enregistré, compteur de masquages, contournements, faux positifs d'une conversation ordinaire), messages
// vides ou invisibles, longueur maximale, envois en rafale et simultanés, email « nouveau message » (ni contenu
// ni identité, pas en rafale), échappement HTML, entrées trafiquées de la Server Function.
// Les tests marqués « BUG » échouent tant que le défaut décrit n'est pas corrigé.
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import type { Notification } from "@/lib/notifications";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : session simulée.
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails simulée ; l'envoi lui-même aussi, pour lire l'email rendu par envoyerNotification.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
// refresh() n'existe que dans une Server Action exécutée par Next.js : simulé.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// Participant de la session simulé, pour la Server Function comme pour la page.
vi.mock("@/lib/cloves/sessions", () => ({
  participantConnecte: vi.fn(async () => base.participant),
  exigerParticipant: vi.fn(async () => base.participant),
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Le rafraîchissement (composant client) lit le routeur de Next.js, absent de ce rendu : routeur simulé.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

const { programmerNotification } = await import("@/lib/jobs");
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const { ErreurCloves } = await import("@/lib/cloves/editions");
const { bloquer, conversation, envoyerMessageCloves, signaler } = await import("@/lib/cloves/messagerie");
const { envoyerMessageAction } = await import("@/app/cloves/espace/matchs/[identifiant]/actions");
const { default: ConversationCloves } = await import("@/app/cloves/espace/matchs/[identifiant]/page");

let db: BaseDeTest;
let fermer: () => Promise<void>;
beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const HEURE = 3_600_000;
const JOUR = 24 * HEURE;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const INTROUVABLE = "Conversation introuvable.";
const MASQUE = "[coordonnée masquée]";

let edition: EditionCloves;
let awa: ParticipantConnecte;
let yao: ParticipantConnecte;

const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const relire = async (p: { id: string }) =>
  connecte((await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id)))[0]);
const clv = (p: ParticipantCloves) => p.identifiant!;
const choisir = (auteur: { id: string }, cible: { id: string }) =>
  db.insert(clovesSelections).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
async function matcher(a: { id: string }, b: { id: string }) {
  await choisir(a, b);
  await choisir(b, a);
}
const ecrire = async (de: { id: string }, a: { id: string }, contenu: string) =>
  (await db.insert(clovesMessages).values({ editionId: edition.id, expediteurId: de.id, destinataireId: a.id, contenu }).returning())[0];
const messagesEnBase = () => db.select().from(clovesMessages).orderBy(clovesMessages.id);
const contenus = async () => (await messagesEnBase()).map((m) => m.contenu);
const changerStatut = (p: { id: string }, statut: ParticipantCloves["statut"]) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
// Départ daté, comme l'enregistrent l'exclusion (exclureLe) et l'annulation (annuleLe).
const partir = (p: { id: string }, statut: "exclu" | "annule", le: Date) =>
  db
    .update(clovesParticipants)
    .set(statut === "exclu" ? { statut, exclureLe: le } : { statut, annuleLe: le })
    .where(eq(clovesParticipants.id, p.id));
async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
  [awa, yao] = [await relire(awa), await relire(yao)];
}

/** La promesse échoue sur une ErreurCloves dont le message est exactement `message` (pas une erreur de la base). */
async function refuse(promesse: Promise<unknown>, message = INTROUVABLE) {
  const erreur = await promesse.then(
    () => null,
    (e: unknown) => e,
  );
  expect(erreur).toBeInstanceOf(ErreurCloves);
  expect((erreur as Error).message).toBe(message);
}

/** Notifications programmées depuis le début du test. */
const notifications = () => vi.mocked(programmerNotification).mock.calls.map(([n]) => n as Notification);

/** Email tel qu'il partirait pour la notification `n` : destinataire, sujet, texte et HTML. */
async function emailRendu(n: Notification) {
  vi.mocked(envoyerEmail).mockReset();
  await envoyerNotification(n);
  return vi.mocked(envoyerEmail).mock.calls[0][0];
}

beforeEach(async () => {
  await viderBase(db);
  vi.mocked(programmerNotification).mockReset();
  vi.mocked(envoyerEmail).mockReset();
  // Phase d'échanges : matchs révélés hier, choix final dans 5 jours ; Awa et Yao se sont choisis.
  edition = await creerEditionCloves(db, {
    inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-1),
    choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15),
  });
  awa = connecte(await creerParticipantCloves(db, edition.id, { prenom: "Awa", nom: "Koné" }));
  yao = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme", prenom: "Yao", nom: "Kouassi" }));
  await matcher(awa, yao);
  base.participant = awa;
});
afterEach(() => vi.useRealTimers());

// ---------- Accès ----------

describe("accès : identifiants devinés ou malveillants", () => {
  // Tout ce qu'un navigateur peut envoyer à la place d'un CLV : la même réponse, et rien n'est écrit.
  const malveillants = (cible: ParticipantCloves) => [
    "", " ", "CLV-", "CLV-999", "CLV-000",
    clv(cible).toLowerCase(), `${clv(cible)} `, ` ${clv(cible)}`, `${clv(cible)}\n`, `${clv(cible)}\u200b`,
    clv(cible).replace(/\d/g, (c) => String.fromCharCode(0xff10 + Number(c))), // chiffres pleine chasse
    "CLV-%", "CLV-___", "%", `${clv(cible)}' OR '1'='1`, "' OR 1=1 --", cible.id, cible.email, "x".repeat(10_000),
  ];

  it("conversation, envoi, blocage et signalement refusés de la même façon, sans rien écrire ni marquer lu", async () => {
    const recu = await ecrire(yao, awa, "Coucou");
    for (const identifiant of malveillants(yao)) {
      await refuse(conversation(awa, identifiant));
      await refuse(envoyerMessageCloves(awa, identifiant, "Bonjour"));
      await refuse(bloquer(awa, identifiant));
      await refuse(signaler(awa, identifiant, recu.id, "Motif", true));
    }
    expect(await messagesEnBase()).toEqual([expect.objectContaining({ id: recu.id, lu: false })]);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
    expect(await db.select().from(clovesSignalements)).toHaveLength(0);
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("même réponse pour toute conversation hors d'accès, quelle que soit l'action (aucun oracle)", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const ali = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const sam = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    await choisir(awa, kofi); // Awa a choisi Kofi, pas l'inverse
    await choisir(ali, awa); // Ali a choisi Awa, pas l'inverse
    await matcher(awa, sam);
    await partir(sam, "exclu", dans(-2)); // parti avant la révélation : jamais un match
    for (const [qui, cible] of [
      [awa, clv(kofi)], [kofi, clv(awa)], [awa, clv(ali)], [ali, clv(awa)], [awa, clv(awa)], [awa, clv(sam)],
    ] as const) {
      await refuse(conversation(qui, cible));
      await refuse(envoyerMessageCloves(qui, cible, "Bonjour"));
      await refuse(bloquer(qui, cible));
      await refuse(signaler(qui, cible, null, "Motif", true));
    }
    expect(await messagesEnBase()).toHaveLength(0);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
    expect(await db.select().from(clovesSignalements)).toHaveLength(0);
  });

  it("le CLV d'une autre édition ne désigne personne, même avec des choix réciproques en base", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const ancien = connecte(await creerParticipantCloves(db, autre.id, { genre: "homme" }));
    // Données incohérentes (choix croisés entre deux éditions) : le cloisonnement ne doit pas en dépendre.
    await matcher(awa, ancien);
    await ecrire(ancien, awa, "Message d'une autre édition");
    await refuse(conversation(awa, clv(ancien)));
    await refuse(envoyerMessageCloves(awa, clv(ancien), "Bonjour"));
    expect((await conversation(awa, clv(yao))).messages).toEqual([]);
  });

  it("conversation d'autrui : un tiers ne la lit pas, n'y écrit pas, et chacun ne voit que la sienne", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const fatou = connecte(await creerParticipantCloves(db, edition.id));
    await matcher(kofi, fatou); // Kofi et Fatou ont matché entre eux, pas avec Awa ni Yao
    await matcher(fatou, yao); // Yao a aussi matché Fatou
    await ecrire(yao, awa, "Pour Awa");
    const pourFatou = await ecrire(yao, fatou, "Pour Fatou");
    await ecrire(kofi, fatou, "De Kofi à Fatou");

    // Kofi devine les CLV d'Awa et de Yao : rien.
    await refuse(conversation(kofi, clv(awa)));
    await refuse(conversation(kofi, clv(yao)));
    await refuse(envoyerMessageCloves(kofi, clv(yao), "Intrus"));
    // Awa ne voit que sa conversation avec Yao ; le message de Yao à Fatou reste non lu.
    expect((await conversation(awa, clv(yao))).messages.map((m) => m.contenu)).toEqual(["Pour Awa"]);
    expect((await messagesEnBase()).find((m) => m.id === pourFatou.id)?.lu).toBe(false);
    // Fatou ne voit dans chaque conversation que ses propres échanges.
    expect((await conversation(fatou, clv(yao))).messages.map((m) => m.contenu)).toEqual(["Pour Fatou"]);
    expect((await conversation(fatou, clv(kofi))).messages.map((m) => m.contenu)).toEqual(["De Kofi à Fatou"]);
    expect((await contenus()).includes("Intrus")).toBe(false);
  });

  it("soi-même : jamais une conversation, même avec un choix de soi vers soi et un message à soi en base", async () => {
    await choisir(awa, awa);
    await ecrire(awa, awa, "Note à moi-même");
    await refuse(conversation(awa, clv(awa)));
    await refuse(envoyerMessageCloves(awa, clv(awa), "Re-note"));
    await refuse(bloquer(awa, clv(awa)));
    await refuse(signaler(awa, clv(awa), null, "Motif", true));
    expect(await contenus()).toEqual(["Note à moi-même"]);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
  });

  it.each(["annule", "exclu", "refuse"] as const)(
    "demandeur %s depuis l'ouverture de la page (statut relu en base) : plus rien, ni lecture ni écriture",
    async (statut) => {
      const recu = await ecrire(yao, awa, "Coucou");
      await changerStatut(awa, statut); // `awa` garde statut « confirme » : page ouverte avant le départ
      await refuse(conversation(awa, clv(yao)));
      await refuse(envoyerMessageCloves(awa, clv(yao), "Encore là"));
      await refuse(bloquer(awa, clv(yao)));
      await refuse(signaler(awa, clv(yao), recu.id, "Motif", true));
      expect(await messagesEnBase()).toEqual([expect.objectContaining({ lu: false })]);
      expect(await db.select().from(clovesBlocages)).toHaveLength(0);
      expect(await db.select().from(clovesSignalements)).toHaveLength(0);
    },
  );

  it("aucune donnée de l'autre ni d'un tiers dans ce que reçoit le lecteur", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    await envoyerMessageCloves(yao, clv(awa), "Salut !");
    const c = JSON.stringify(await conversation(awa, clv(yao)));
    for (const valeur of [yao.id, awa.id, "Kouassi", yao.email, yao.telephone, yao.dateNaissance, yao.presentation]) {
      expect(c).not.toContain(valeur);
    }
    expect(Object.keys((await conversation(awa, clv(yao))).messages[0]).sort()).toEqual(["contenu", "creeLe", "deMoi", "id"]);
  });
});

// ---------- Bornes du calendrier ----------

describe("ouverture et fermeture aux bornes exactes du calendrier", () => {
  // Horloge figée (Date seulement) : relationAvec lit new Date().
  const figer = (instant: number) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(instant);
  };
  const seconde = () => Math.floor(Date.now() / 1000) * 1000;

  it("révélation des matchs : introuvable 1 ms avant, ouverte à l'instant exact", async () => {
    const t = seconde();
    await changerEdition({
      inscriptionsFermeesLe: new Date(t - 20 * JOUR), selectionOuverteLe: new Date(t - 15 * JOUR),
      matchsRevelesLe: new Date(t), choixFinalOuvertLe: new Date(t + 5 * JOUR),
      choixFinalFermeLe: new Date(t + 8 * JOUR), rendezVousLe: new Date(t + 15 * JOUR),
    });
    figer(t - 1);
    await refuse(conversation(awa, clv(yao)));
    await refuse(envoyerMessageCloves(awa, clv(yao), "Trop tôt"));
    figer(t);
    expect(await conversation(awa, clv(yao))).toMatchObject({ ouverte: true, motifFermeture: null });
    await envoyerMessageCloves(awa, clv(yao), "Pile à l’heure");
    expect(await contenus()).toEqual(["Pile à l’heure"]);
  });

  it("sans heure de fin : ouverte jusqu'à rendez-vous + 6 h, exclue ; ensuite lecture seule, messages gardés", async () => {
    const t = seconde();
    await changerEdition({
      matchsRevelesLe: new Date(t - 10 * JOUR), choixFinalOuvertLe: new Date(t - 5 * JOUR),
      choixFinalFermeLe: new Date(t - JOUR), rendezVousLe: new Date(t - 6 * HEURE), finLe: null,
    });
    figer(t - 1);
    expect(await conversation(awa, clv(yao))).toMatchObject({ ouverte: true, motifFermeture: null });
    await envoyerMessageCloves(awa, clv(yao), "Merci pour ce soir !");
    figer(t);
    expect(await conversation(yao, clv(awa))).toMatchObject({
      ouverte: false, motifFermeture: "Les échanges sont terminés.", messages: [{ contenu: "Merci pour ce soir !" }],
    });
    await refuse(envoyerMessageCloves(yao, clv(awa), "Trop tard"), "Les échanges sont terminés.");
    expect(await contenus()).toEqual(["Merci pour ce soir !"]);
  });

  it("avec une heure de fin : ouverte jusqu'à finLe, exclue, même avant rendez-vous + 6 h", async () => {
    const t = seconde();
    await changerEdition({
      matchsRevelesLe: new Date(t - 10 * JOUR), choixFinalOuvertLe: new Date(t - 5 * JOUR),
      choixFinalFermeLe: new Date(t - JOUR), rendezVousLe: new Date(t - 2 * HEURE), finLe: new Date(t),
    });
    figer(t - 1);
    expect((await conversation(awa, clv(yao))).ouverte).toBe(true);
    figer(t);
    expect((await conversation(awa, clv(yao))).motifFermeture).toBe("Les échanges sont terminés.");
    await refuse(envoyerMessageCloves(awa, clv(yao), "Trop tard"), "Les échanges sont terminés.");
  });

  it("29 jours après le rendez-vous : relue en lecture seule, signalement et blocage encore possibles, aucun envoi", async () => {
    const recu = await ecrire(yao, awa, "C'était super");
    await changerEdition({
      matchsRevelesLe: dans(-40), choixFinalOuvertLe: dans(-35), choixFinalFermeLe: dans(-30), rendezVousLe: dans(-29),
    });
    expect(await conversation(awa, clv(yao))).toMatchObject({
      ouverte: false, motifFermeture: "Les échanges sont terminés.", messages: [{ contenu: "C'était super" }],
    });
    await refuse(envoyerMessageCloves(awa, clv(yao), "Coucou"), "Les échanges sont terminés.");
    await signaler(awa, clv(yao), recu.id, "Insistant après le rendez-vous", false);
    await bloquer(awa, clv(yao));
    expect(await db.select().from(clovesSignalements)).toHaveLength(1);
    expect(await contenus()).toEqual(["C'était super"]);
  });

  it("édition archivée pendant les dates d'échanges : lecture seule", async () => {
    await changerEdition({ statut: "archivee" });
    expect(await conversation(awa, clv(yao))).toMatchObject({ ouverte: false, motifFermeture: "Les échanges sont terminés." });
    await refuse(envoyerMessageCloves(awa, clv(yao), "Coucou"), "Les échanges sont terminés.");
  });

  it.each(["exclu", "annule"] as const)(
    "match %s à l'instant exact de la révélation : lecture seule ; 1 ms avant : jamais un match",
    async (statut) => {
      await partir(yao, statut, edition.matchsRevelesLe);
      expect(await conversation(awa, clv(yao))).toMatchObject({ ouverte: false, motifFermeture: "Ce participant a quitté l’expérience." });
      await refuse(envoyerMessageCloves(awa, clv(yao), "Tu es là ?"), "Ce participant a quitté l’expérience.");
      await partir(yao, statut, new Date(edition.matchsRevelesLe.getTime() - 1));
      await refuse(conversation(awa, clv(yao)));
      await refuse(envoyerMessageCloves(awa, clv(yao), "Tu es là ?"));
    },
  );
});

// ---------- Masquage à l'envoi ----------

describe("envoi : seul le texte masqué est enregistré, avec le compteur", () => {
  it("chaque coordonnée et le prénom et le nom de l'auteur masqués et comptés ; le prénom du destinataire reste", async () => {
    await envoyerMessageCloves(
      awa,
      clv(yao),
      "Bonjour Yao ! Ici AWA KONE, 07 07 07 07 07, awa.kone@gmail.com, https://exemple.ci/awa, snap : awa225, @awa_k, CLANS-000123",
    );
    const [message] = await messagesEnBase();
    expect(message.contenu).toBe(`Bonjour Yao ! Ici ${MASQUE} ${MASQUE}, ${MASQUE}, ${MASQUE}, ${MASQUE} ${MASQUE}, ${MASQUE}, ${MASQUE}`);
    // Rien de ce qui a été masqué ne subsiste, dans aucune colonne.
    const enBase = JSON.stringify(await messagesEnBase());
    for (const fragment of ["07 07", "gmail", "exemple.ci", "awa225", "awa_k", "000123", "AWA", "KONE"]) {
      expect(enBase).not.toContain(fragment);
    }
    expect((await relire(awa)).masquages).toBe(8);
    expect((await relire(yao)).masquages).toBe(0);
  });

  it("le nom de l'auteur sans accents, en capitales ou en minuscules ; celui de l'autre n'est pas masqué", async () => {
    await envoyerMessageCloves(yao, clv(awa), "Bonjour Awa Koné, c'est KOUASSI, yao pour les intimes");
    expect(await contenus()).toEqual([`Bonjour Awa Koné, c'est ${MASQUE}, ${MASQUE} pour les intimes`]);
    expect((await relire(yao)).masquages).toBe(2);
  });

  it("messages simultanés : tous enregistrés, tous leurs masquages comptés, un seul email", async () => {
    await Promise.all(
      Array.from({ length: 6 }, (_, i) => envoyerMessageCloves(awa, clv(yao), `Message ${i} : 0707070707`)),
    );
    expect(await contenus()).toHaveLength(6);
    expect(new Set(await contenus()).size).toBe(6);
    expect((await relire(awa)).masquages).toBe(6);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  it("un message refusé ne compte aucun masquage et n'enregistre rien", async () => {
    await refuse(
      envoyerMessageCloves(awa, clv(yao), `0707070707 ${"a".repeat(1000)}`),
      "Ton message ne doit pas dépasser 1 000 caractères.",
    );
    await refuse(envoyerMessageCloves(awa, "CLV-999", "Mon numéro : 0707070707"));
    await db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: yao.id, cibleId: awa.id });
    await refuse(envoyerMessageCloves(awa, clv(yao), "Mon numéro : 0707070707"), "Cette conversation est fermée.");
    expect(await messagesEnBase()).toHaveLength(0);
    expect((await relire(awa)).masquages).toBe(0);
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  // Review Focus 3 et liste de l'angle : une conversation ordinaire passe telle quelle.
  it("faux positifs : une conversation ordinaire est enregistrée telle qu'écrite, sans masquage", async () => {
    const ordinaires = [
      "Une balade de 2,5 km au bord de la lagune ?",
      "Le resto coûte entre 25 000 - 30 000 FCFA.",
      "Budget : 25\u00a0000 – 30\u00a0000 FCFA par sortie.",
      "Mon prof de salsa, M. Kouassi, est génial.",
      "On se voit le 13.02.2027 à 18h30 ?",
      "Le 13/02/2027 18:30, ça te va ?",
      "Rendez-vous le 2027-02-13 ?",
      "Du 13.02.2027 - 14.02.2027, je suis libre.",
      "Je finis à 17h45, puis 30 min de route.",
      "Il y a 20 ans, en 2006-2007, j’étais au lycée.",
      "Mes horaires : 08:00-12:00 et 14:00-18:00.",
      "Il me reste 1 500 000 FCFA à économiser.",
      "Le match finit 2-1, quelle soirée !",
      "J’adore Instagram, mais je n’y poste rien.",
      "Tu as WhatsApp ? Moi je préfère parler ici.",
      "Bonjour Yao, bien dormi ?",
      "C’était top.Merci pour la soirée !",
      "D’accord, à demain.",
    ];
    for (const texte of ordinaires) await envoyerMessageCloves(awa, clv(yao), texte);
    expect(await contenus()).toEqual(ordinaires);
    expect((await relire(awa)).masquages).toBe(0);
  });

  // BUG (mineur) : un point collé entre deux mots en minuscules (faute de frappe très courante dans un chat) est
  // pris pour un nom de domaine (« voit.je », « ok.merci » : extension de 2 à 6 lettres hors liste, premier mot
  // qui n'est pas une abréviation) et masqué ; le compteur de masquages de l'auteur augmente à tort, alors qu'il
  // sert à repérer les tentatives répétées (spec 5.11). Seule la majuscule (« danse.Je ») est tolérée.
  it.each(["On se voit.je t’écris ce soir", "Ok.merci !", "Super.bonne nuit", "Ça va.et toi ?"])(
    "BUG faux positif : « %s » (point collé entre deux mots) est masqué comme un domaine",
    async (texte) => {
      await envoyerMessageCloves(awa, clv(yao), texte);
      expect(await contenus()).toEqual([texte]);
      expect((await relire(awa)).masquages).toBe(0);
    },
  );

  // BUG (mineur) : dates ordinaires prises pour un numéro. Une plage de dates sans espaces (« 13/02/2027-14/02/2027 »)
  // n'est plus une date (DATE exige qu'aucune ponctuation suivie d'un chiffre ne la prolonge) et forme un
  // numéro de 16 chiffres ; une date à année sur deux chiffres suivie de l'heure (« 14/02/27 18h30 ») forme
  // 8 chiffres. « Les dates ne sont jamais prises pour des numéros » (plan, Task 1).
  it.each([
    ["Je suis libre du 13/02/2027-14/02/2027.", "plage de dates sans espaces"],
    ["Samedi 14/02/27 18h30 ?", "année sur deux chiffres suivie de l'heure"],
  ])("BUG faux positif : « %s » (%s) est masqué comme un numéro", async (texte) => {
    await envoyerMessageCloves(awa, clv(yao), texte);
    expect(await contenus()).toEqual([texte]);
    expect((await relire(awa)).masquages).toBe(0);
  });

  // BUG (mineur) : des montants séparés par une virgule (« 15 000, 20 000 ») forment 10 chiffres pris pour un
  // numéro ; PAS_UN_NUMERO n'excuse que les fourchettes reliées par un tiret ou une barre oblique.
  it("BUG faux positif : une liste de montants séparés par une virgule est masquée comme un numéro", async () => {
    const texte = "Le billet c’est 15 000, 20 000 avec le transport.";
    await envoyerMessageCloves(awa, clv(yao), texte);
    expect(await contenus()).toEqual([texte]);
  });

  // BUG (important) : contournement du masquage des réseaux par la tournure la plus naturelle en français. Le nom
  // du réseau doit être suivi directement de l'identifiant (« snap kofi225 », « snap : kofi225 ») : il suffit
  // d'intercaler « c'est », « je suis » ou une flèche pour que le pseudo parte en clair (spec 5.7 : « mots
  // whatsapp / insta / snap / facebook / tiktok suivis d'un identifiant »), et rien n'est compté.
  it.each([
    ["Mon snap c'est kofi225", "kofi225"],
    ["Mon insta c’est bel_ange", "bel_ange"],
    ["Sur snap je suis kofi225", "kofi225"],
    ["Ajoute-moi sur insta, je suis bel_ange", "bel_ange"],
    ["snap → kofi225", "kofi225"],
  ])("BUG contournement : « %s » laisse passer le pseudo en clair", async (texte, pseudo) => {
    await envoyerMessageCloves(awa, clv(yao), texte);
    expect((await contenus())[0]).not.toContain(pseudo);
    expect((await relire(awa)).masquages).toBeGreaterThan(0);
  });

  // BUG (important) : un vrai numéro avec l'indicatif (225 07 07 07 07 07) regroupé comme une fourchette de
  // montants (« 225 070 - 707 070 707 ») est excusé par PAS_UN_NUMERO (MONTANT - MONTANT) et part en clair :
  // l'exception faite pour « 25 000 - 30 000 FCFA » ouvre un contournement à 13 chiffres.
  it("BUG contournement : un numéro déguisé en fourchette de montants part en clair", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Appelle-moi au 225 070 - 707 070 707");
    expect((await contenus())[0]).not.toContain("707 070 707");
    expect((await relire(awa)).masquages).toBe(1);
  });

  // BUG (mineur) : seuls les blancs, tirets, « . / _ , » relient les chiffres d'un numéro ; une étoile, une puce,
  // une barre verticale ou un tilde entre les paires suffit à faire passer le numéro en clair.
  it.each(["07*07*07*07*07", "07•07•07•07•07", "07|07|07|07|07", "07~07~07~07~07"])(
    "BUG contournement : numéro « %s » non masqué",
    async (numero) => {
      await envoyerMessageCloves(awa, clv(yao), `Mon numéro : ${numero}`);
      expect(await contenus()).toEqual([`Mon numéro : ${MASQUE}`]);
    },
  );

  // BUG (mineur) : les caractères de contrôle bidirectionnel (U+202E « right-to-left override ») sont
  // retirés de la copie où l'on cherche, mais gardés dans le texte enregistré, où ils inversent l'affichage :
  // « \u202eissauok oaY\u202c » est lu « issauok oaY » par le masquage et s'affiche « Yao Kouassi » chez le
  // destinataire ; de même « \u202e522ifok pans\u202c » s'affiche « snap kofi225 ». Le nom de l'auteur et le
  // pseudo passent en clair, et rien n'est compté.
  it.each([
    ["nom de l'auteur", "Je suis \u202eissauok oaY\u202c !", "oaY"],
    ["réseau suivi d'un pseudo", "Ajoute-moi : \u202e522ifok pans\u202c", "522ifok"],
  ])("BUG contournement : %s écrit à l'envers sous contrôle bidirectionnel, affiché à l'endroit", async (_, texte, fragment) => {
    await envoyerMessageCloves(yao, clv(awa), texte); // Yao Kouassi écrit à Awa
    const [contenu] = await contenus();
    // Soit le texte retourné est masqué, soit les contrôles bidirectionnels sont retirés (et il s'affiche tel quel, à l'envers).
    expect(contenu.includes(fragment) && /[\u202a-\u202e\u2066-\u2069]/u.test(contenu)).toBe(false);
  });
});

// ---------- Messages vides, invisibles, longueur ----------

describe("envoi : messages vides ou invisibles, longueur maximale", () => {
  it("vide, blancs ou caractères invisibles seuls : refusé, rien d'enregistré, aucun email", async () => {
    for (const texte of [
      "", "   ", "\n\n\t", "\r\n\u3000\r\n", "\u00a0\u2007\u202f", "\u200b\u200b", "\u2800\u2800", "\u3164", "\ufeff",
      "\u00ad", "\u2060\u2061\u2062\u2063", "\u180e", "\u115f\u1160", "\uffa0", "\u034f", "\ufe0f", "\u{e0020}",
      "\u200e\u200f", "\u061c", "\u17b4", "\u{1d173}", " \u200b \u2800 \u3164 ",
    ]) {
      await refuse(envoyerMessageCloves(awa, clv(yao), texte), "Écris ton message avant de l’envoyer.");
    }
    expect(await messagesEnBase()).toHaveLength(0);
    expect(programmerNotification).not.toHaveBeenCalled();
    expect((await relire(yao)).dernierEmailMessageLe).toBeNull();
  });

  // BUG (mineur) : U+1D159 (MUSICAL SYMBOL NULL NOTEHEAD) s'affiche vide mais n'est ni un format (Cf) ni
  // « Default_Ignorable » : un message qui n'en contient que s'enregistre et déclenche l'email.
  it("BUG : un message fait seulement de U+1D159 (s'affiche vide) est accepté", async () => {
    const erreur = await envoyerMessageCloves(awa, clv(yao), "\u{1d159}\u{1d159}").then(
      () => null,
      (e: unknown) => e,
    );
    expect(await contenus()).toEqual([]);
    expect(erreur).toBeInstanceOf(ErreurCloves);
  });

  // BUG (mineur) : U+E000 est la marque interne du masquage, retirée du texte reçu par masquerCoordonnees, mais
  // texteVide ne la compte pas comme vide (usage privé). Un message fait seulement de U+E000 passe le contrôle
  // « Écris ton message… » puis est enregistré VIDE (« ») ou blanc, et l'email « nouveau message » part.
  it.each([
    ["seul : enregistré vide", "\ue000"],
    ["et une espace : enregistré blanc", "\ue000 \ue000"],
  ])("BUG : message fait de U+E000 %s, au lieu d'être refusé", async (_, texte) => {
    const erreur = await envoyerMessageCloves(awa, clv(yao), texte).then(
      () => null,
      (e: unknown) => e,
    );
    // Ce qui a été enregistré et programmé d'abord : un message vide ou blanc, et son email.
    expect(await contenus()).toEqual([]);
    expect(programmerNotification).not.toHaveBeenCalled();
    expect(erreur).toBeInstanceOf(ErreurCloves);
    expect((erreur as Error).message).toBe("Écris ton message avant de l’envoyer.");
  });

  it("aucun message enregistré n'est vide ou blanc, quel que soit le masquage", async () => {
    for (const texte of ["0707070707", "awa.kone@gmail.com", "Awa", "\u200b0707070707\u200b", "Koné !"]) {
      await envoyerMessageCloves(awa, clv(yao), texte);
    }
    for (const contenu of await contenus()) expect(contenu.trim()).not.toBe("");
  });

  it("1 000 caractères comptés après trim, un caractère invisible ou un emoji compris comme dans le compteur", async () => {
    await envoyerMessageCloves(awa, clv(yao), `\n  \u200b${"a".repeat(999)}  \n`);
    await refuse(envoyerMessageCloves(awa, clv(yao), `\u200b${"a".repeat(1000)}`), "Ton message ne doit pas dépasser 1 000 caractères.");
    // Le textarea (maxLength) compte en unités UTF-16, comme `length` : 500 emojis = 1 000.
    await envoyerMessageCloves(awa, clv(yao), "😀".repeat(500));
    await refuse(envoyerMessageCloves(awa, clv(yao), `${"😀".repeat(500)}!`), "Ton message ne doit pas dépasser 1 000 caractères.");
    expect(await messagesEnBase()).toHaveLength(2);
  });

  it("texte énorme : refusé sur la longueur, vite, sans requête utile ni masquage compté", async () => {
    const debut = Date.now();
    await refuse(envoyerMessageCloves(awa, clv(yao), "0707070707 ".repeat(100_000)), "Ton message ne doit pas dépasser 1 000 caractères.");
    expect(Date.now() - debut).toBeLessThan(5_000);
    expect(await messagesEnBase()).toHaveLength(0);
    expect((await relire(awa)).masquages).toBe(0);
  });

  it("un message de moins de 1 000 caractères qui s'allonge au masquage est enregistré en entier", async () => {
    const texte = "@ab ".repeat(250).trim(); // 999 caractères, 250 pseudos
    await envoyerMessageCloves(awa, clv(yao), texte);
    const [contenu] = await contenus();
    expect(contenu).toBe(Array.from({ length: 250 }, () => MASQUE).join(" "));
    expect((await relire(awa)).masquages).toBe(250);
  });

  it("masquage rapide même sur un texte construit pour faire reculer les expressions régulières", async () => {
    for (const texte of [
      "0 ".repeat(499), `0${" ".repeat(998)}0`, "1.".repeat(499), "a.".repeat(499), "un ".repeat(333), `@${"a".repeat(999)}`,
      `07${" -".repeat(499)}`, "0\n\t-\t\n".repeat(166), "snap:".repeat(200), `${"a-".repeat(499)}.`, "a@".repeat(499),
    ]) {
      const debut = Date.now();
      await envoyerMessageCloves(awa, clv(yao), texte);
      expect(Date.now() - debut).toBeLessThan(2_000);
    }
  });
});

// ---------- Email « nouveau message » ----------

describe("email « nouveau message »", () => {
  it("ni le contenu du message ni l'identité de l'expéditeur : seulement son CLV et le lien vers l'espace", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Mon secret : j’adore le zouk 🎶");
    expect(notifications()).toEqual([
      { modele: "cloves-message", email: yao.email, prenom: "Yao", titre: edition.titre, expediteur: clv(awa) },
    ]);
    const email = await emailRendu(notifications()[0]);
    expect(email.a).toBe(yao.email);
    const tout = `${email.sujet}\n${email.texte}\n${email.html}`;
    for (const valeur of ["zouk", "secret", "Awa", "Koné", awa.email, awa.telephone, awa.id, yao.id]) {
      expect(tout).not.toContain(valeur);
    }
    expect(email.html).toContain(clv(awa));
    // Lien profond vers la conversation (revue UX) : par la connexion CLOVES, avec le seul CLV de l'expéditeur.
    expect(email.texte).toMatch(
      new RegExp(`Lire mes messages : https?://\\S+/cloves/connexion\\?suite=/cloves/espace/matchs/${clv(awa)}$`),
    );
  });

  it("prénom du destinataire et titre de l'édition échappés dans le HTML", async () => {
    await changerEdition({ titre: "Édition <img src=x onerror=alert(1)>" });
    await db.update(clovesParticipants).set({ prenom: "<b>Yao</b>" }).where(eq(clovesParticipants.id, yao.id));
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    const { html } = await emailRendu(notifications()[0]);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>Yao</b>");
    expect(html).toContain("&#60;img src=x onerror=alert(1)&#62;");
    expect(html).toContain("&#60;b&#62;Yao&#60;/b&#62;");
  });

  it("rafale de 25 messages : 25 enregistrés, un seul email, et la fenêtre de 6 h ne glisse pas", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Message 0");
    const premier = (await relire(yao)).dernierEmailMessageLe;
    expect(premier).toBeInstanceOf(Date);
    for (let i = 1; i < 25; i++) await envoyerMessageCloves(awa, clv(yao), `Message ${i}`);
    expect(await messagesEnBase()).toHaveLength(25);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
    // Chaque message reçu ne repousse pas l'email suivant : la date reste celle du premier email.
    expect((await relire(yao)).dernierEmailMessageLe).toEqual(premier);
  });

  it("deux matchs écrivent en rafale au même moment : un seul email au destinataire", async () => {
    const fatou = connecte(await creerParticipantCloves(db, edition.id, { prenom: "Fatou", nom: "Diallo" }));
    await matcher(fatou, yao);
    await Promise.all([
      ...Array.from({ length: 8 }, (_, i) => envoyerMessageCloves(awa, clv(yao), `Awa ${i}`)),
      ...Array.from({ length: 8 }, (_, i) => envoyerMessageCloves(fatou, clv(yao), `Fatou ${i}`)),
    ]);
    expect(await messagesEnBase()).toHaveLength(16);
    expect(notifications()).toEqual([expect.objectContaining({ email: yao.email })]);
  });

  it("réponses croisées simultanées : un email pour chacun, avec le CLV de l'autre", async () => {
    await Promise.all([envoyerMessageCloves(awa, clv(yao), "Coucou"), envoyerMessageCloves(yao, clv(awa), "Salut")]);
    expect(notifications()).toHaveLength(2);
    expect(notifications()).toEqual(expect.arrayContaining([
      expect.objectContaining({ email: yao.email, expediteur: clv(awa) }),
      expect.objectContaining({ email: awa.email, expediteur: clv(yao) }),
    ]));
  });

  it("5 h 59 après le dernier email : pas de nouvel email, la date n'est pas repoussée", async () => {
    const recent = new Date(Date.now() - 6 * HEURE + 60_000);
    await db.update(clovesParticipants).set({ dernierEmailMessageLe: recent }).where(eq(clovesParticipants.id, yao.id));
    await envoyerMessageCloves(awa, clv(yao), "Tu es là ?");
    expect(programmerNotification).not.toHaveBeenCalled();
    expect((await relire(yao)).dernierEmailMessageLe).toEqual(recent);
  });

  it("messages refusés : aucun email, et la fenêtre de 6 h n'est pas consommée", async () => {
    await refuse(envoyerMessageCloves(awa, clv(yao), " "), "Écris ton message avant de l’envoyer.");
    await refuse(envoyerMessageCloves(awa, clv(yao), "a".repeat(1001)), "Ton message ne doit pas dépasser 1 000 caractères.");
    await refuse(envoyerMessageCloves(awa, "CLV-999", "Coucou"));
    expect(programmerNotification).not.toHaveBeenCalled();
    expect((await relire(yao)).dernierEmailMessageLe).toBeNull();
    await envoyerMessageCloves(awa, clv(yao), "Coucou");
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });
});

// ---------- Échappement HTML et Server Function ----------

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texteHtml = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Page de conversation rendue pour `identifiant` : le composant placé sous <Suspense>, qui lit la session et la base. */
async function rendreConversation(identifiant: string) {
  const page = ConversationCloves({ params: Promise.resolve({ identifiant }) } as never) as ReactElement<{
    children: ReactElement;
  }>;
  const contenu = page.props.children;
  const Contenu = contenu.type as (props: unknown) => Promise<ReactNode>;
  return texteHtml(await Contenu(contenu.props));
}

/** Formulaire tel que le navigateur l'envoie. */
const formulaire = (champs: Record<string, string | Blob> = {}) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

describe("échappement HTML", () => {
  it("balises enregistrées telles qu'écrites (pas d'échappement en base) et affichées comme du texte", async () => {
    const piege = "<script>alert('x')</script><img src=x onerror=alert(1)> &amp; &lt;b&gt;";
    await envoyerMessageCloves(yao, clv(awa), piege);
    expect(await contenus()).toEqual([piege]);
    const html = await rendreConversation(clv(yao));
    // React ajoute son propre <script> (rejeu des formulaires) : on cherche celui du message.
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(&#x27;x&#x27;)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt; &amp;amp; &amp;lt;b&amp;gt;");
  });
});

describe("Server Function d'envoi : entrées trafiquées", () => {
  it("identifiant lié qui n'est pas une chaîne CLV-000 : « Conversation introuvable. », rien n'est enregistré", async () => {
    for (const identifiant of [[clv(yao)], { toString: () => clv(yao) }, 42, null, undefined, `${clv(yao)}\n`, clv(yao).toLowerCase()]) {
      expect(await envoyerMessageAction(identifiant as never, null, formulaire({ texte: "Bonjour" })))
        .toEqual({ ok: false, message: INTROUVABLE });
    }
    expect(await messagesEnBase()).toHaveLength(0);
  });

  it("champ texte absent, fichier ou formulaire qui n'en est pas un : message vide refusé", async () => {
    const attendu = { ok: false, message: "Écris ton message avant de l’envoyer." };
    expect(await envoyerMessageAction(clv(yao), null, formulaire())).toEqual(attendu);
    expect(await envoyerMessageAction(clv(yao), null, formulaire({ texte: new Blob(["0707070707"]) }))).toEqual(attendu);
    expect(await envoyerMessageAction(clv(yao), null, { get: () => "Bonjour" } as never)).toEqual(attendu);
    expect(await messagesEnBase()).toHaveLength(0);
  });

  it("le participant vient toujours de la session : un autre match ne peut pas écrire au nom d'Awa", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    base.participant = kofi; // session de Kofi, qui n'a pas matché Yao ni Awa
    expect(await envoyerMessageAction(clv(yao), null, formulaire({ texte: "Bonjour" }))).toEqual({ ok: false, message: INTROUVABLE });
    expect(await envoyerMessageAction(clv(awa), null, formulaire({ texte: "Bonjour" }))).toEqual({ ok: false, message: INTROUVABLE });
    expect(await messagesEnBase()).toHaveLength(0);
  });
});
