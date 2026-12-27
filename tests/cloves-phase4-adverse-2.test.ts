import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { empreinteJeton } from "@/lib/auth";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { DemandeInscription, ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  administrateurs,
  clovesBlocages,
  clovesEditions,
  clovesExclusions,
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSessions,
  clovesSignalements,
  sessions,
  sessionsAdmin,
} from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Testeur adverse de la phase 4 (messagerie), angle « blocage, signalement et exclusion » : le blocage coupe la
// conversation dans les deux sens (doublons et appels simultanés compris), un signalement ne vise qu'un message
// reçu de l'autre, l'équipe ne lit que le message signalé et ses 5 précédents de cette conversation, l'exclusion
// par CLV coupe les sessions, sort l'exclu des profils et des matchs, signale ses paiements à rembourser et reste
// gardée (email, téléphone sous toutes ses écritures) pour avertir à la validation suivante ; enfin, chaque
// action vérifie elle-même ses droits côté serveur (participant ou administrateur).

// Le code testé utilise la base en mémoire ; `cookies` : cookies envoyés par le navigateur simulé.
const base = vi.hoisted(() => ({ db: undefined as unknown, cookies: {} as Record<string, string> }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Cookies simulés : les vraies vérifications (participantConnecte, verifierAdmin, exigerAdmin) cherchent ensuite
// la session en base.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (nom in base.cookies ? { name: nom, value: base.cookies[nom] } : undefined),
    set: () => undefined,
    delete: () => undefined,
  }),
}));
// connection() exige une requête Next.js : sans effet ici.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Le sélecteur d'édition (composant client) lit le routeur de Next.js, absent hors de l'application.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
// refresh() exige une Server Action en cours : simulé, pour vérifier qu'il n'est appelé qu'après un succès.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi et envoi des e-mails : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
// Lecture des signalements espionnée : elle ne doit jamais avoir lieu sans session admin valide.
vi.mock("@/lib/cloves/messagerie", async (original) => {
  const reel = await original<typeof import("@/lib/cloves/messagerie")>();
  return { ...reel, listeSignalements: vi.fn(reel.listeSignalements) };
});

const { refresh } = await import("next/cache");
const { programmerNotification } = await import("@/lib/jobs");
const { bloquer, classerSignalement, conversation, conversationsFermees, envoyerMessageCloves, listeSignalements, signaler } =
  await import("@/lib/cloves/messagerie");
const { annulerParticipant, exclureParIdentifiant, inscrireParticipant, listeInscriptions, validerParticipant } =
  await import("@/lib/cloves/participants");
const { marquerPaiementClovesRembourse } = await import("@/lib/cloves/paiements");
const { matchsDe } = await import("@/lib/cloves/matchs");
const { profilsVisibles } = await import("@/lib/cloves/profils");
const { participantConnecte } = await import("@/lib/cloves/sessions");
const { statistiquesEdition } = await import("@/lib/cloves/statistiques");
const { bloquerAction, envoyerMessageAction, signalerAction } = await import("@/app/cloves/espace/matchs/[identifiant]/actions");
const { actionClasserSignalementCloves, actionExclureParticipantCloves } = await import("@/app/admin/(gestion)/cloves/actions");
const { default: SignalementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/signalements/page");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  base.cookies = {};
  vi.clearAllMocks();
});

// ---------- Calendrier, participants, messages ----------

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
/** Phase d'échanges : matchs révélés hier, choix final dans 5 jours, rendez-vous dans 15. */
const enEchanges = () => ({
  inscriptionsFermeesLe: dans(-20),
  selectionOuverteLe: dans(-15),
  matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5),
  choixFinalFermeLe: dans(8),
  rendezVousLe: dans(15),
});

const INTROUVABLE = "Conversation introuvable.";
const SESSION_EXPIREE = "Ta session a expiré : reconnecte-toi à ton espace CLOVES.";
const ACCES_ADMIN = "Accès réservé à l'administration CLANS.";
const QUITTE = "Ce participant a quitté l’expérience.";

let edition: EditionCloves;
let awa: ParticipantCloves;
let yao: ParticipantCloves;

/** Participant tel que sa page l'a lu (statut figé à ce moment), avec son édition. */
const connecte = (p: ParticipantCloves, e: EditionCloves = edition): ParticipantConnecte => ({ ...p, edition: e });
const relire = async (p: { id: string }) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id)))[0];
const clv = (p: ParticipantCloves) => p.identifiant!;
/** Choix réciproques : un match une fois les matchs révélés. */
const matcher = (a: ParticipantCloves, b: ParticipantCloves) =>
  db.insert(clovesSelections).values([
    { editionId: a.editionId, auteurId: a.id, cibleId: b.id },
    { editionId: b.editionId, auteurId: b.id, cibleId: a.id },
  ]);
const ecrire = async (de: ParticipantCloves, a: ParticipantCloves, contenu: string, creeLe?: Date) =>
  (
    await db
      .insert(clovesMessages)
      .values({ editionId: de.editionId, expediteurId: de.id, destinataireId: a.id, contenu, ...(creeLe ? { creeLe } : {}) })
      .returning()
  )[0];
const messages = () => db.select().from(clovesMessages).orderBy(asc(clovesMessages.id));
const blocages = () => db.select().from(clovesBlocages).orderBy(asc(clovesBlocages.id));
const signalements = () => db.select().from(clovesSignalements).orderBy(asc(clovesSignalements.id));
const exclusions = () => db.select().from(clovesExclusions).orderBy(asc(clovesExclusions.id));

/** Édition en phase d'échanges ; Awa et Yao (identités reconnaissables) se sont choisis. */
async function preparerPaire() {
  edition = await creerEditionCloves(db, enEchanges());
  awa = await creerParticipantCloves(db, edition.id, {
    prenom: "Awa",
    nom: "Koné",
    email: "awa@example.com",
    telephone: "2250707070707",
  });
  yao = await creerParticipantCloves(db, edition.id, {
    genre: "homme",
    prenom: "Yao",
    nom: "Kouassi",
    email: "yao@example.com",
    telephone: "2250505050505",
  });
  await matcher(awa, yao);
}

let numeroPaiement = 0;
/** Paiement CLOVES inséré directement (réussi, tarif non-membre, sauf indication contraire). */
const paiement = (p: ParticipantCloves, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
  db.insert(clovesPaiements).values({
    reference: `CLANS-CLV-REF${++numeroPaiement}`,
    participantId: p.id,
    editionId: p.editionId,
    montant: 25000,
    tarif: "non_membre",
    devise: "XOF",
    operateur: "orange",
    pays: "CI",
    telephoneDebite: "2250101010101",
    statut: "reussi",
    ...valeurs,
  });

/** Formulaire tel que le navigateur l'envoie. */
const formulaire = (champs: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

// ---------- Sessions ----------

let numeroJeton = 0;
const nouveauJeton = (prefixe: string) => `${prefixe}-${++numeroJeton}-jeton-de-test`;

/** Session de l'espace CLOVES (code par e-mail) en base : son jeton. */
async function jetonCloves(email: string, expireLe: Date = dans(1)) {
  const jeton = nouveauJeton("cloves");
  await db.insert(clovesSessions).values({ id: empreinteJeton(jeton), email, expireLe });
  return jeton;
}

/** Session de l'espace membre (table sessions) d'une fiche : son jeton. */
async function jetonMembre(membreId: string) {
  const jeton = nouveauJeton("membre");
  await db.insert(sessions).values({ id: empreinteJeton(jeton), membreId, expireLe: dans(1) });
  return jeton;
}

/** Compte d'administration en base, et sa session (cookie clans_admin) dans le navigateur simulé. */
async function connecterAdmin(valeurs: Partial<typeof administrateurs.$inferInsert> = {}, expireLe: Date = dans(1)) {
  const [admin] = await db
    .insert(administrateurs)
    .values({ email: `admin${++numeroJeton}@example.com`, prenom: "Ama", ...valeurs })
    .returning();
  const jeton = nouveauJeton("admin");
  await db.insert(sessionsAdmin).values({ id: empreinteJeton(jeton), adminId: admin.id, expireLe });
  base.cookies = { clans_admin: jeton };
  return { admin, jeton };
}

/** Page « Messagerie et signalements » de l'admin : le contenu sous <Suspense>, rendu en HTML. */
async function pageSignalements(editionId: number) {
  const page = SignalementsClovesAdmin({
    params: Promise.resolve({}),
    searchParams: Promise.resolve({ edition: String(editionId) }),
  }) as ReactElement<{ children: ReactElement }>;
  const contenu = page.props.children;
  const Contenu = contenu.type as (props: unknown) => Promise<ReactNode>;
  return renderToStaticMarkup(await Contenu(contenu.props)).replaceAll("<!-- -->", "");
}

/** redirect() lève NEXT_REDIRECT ; le digest porte la cible entre points-virgules. */
const versConnexion = { digest: expect.stringContaining(";/admin/connexion;") };

// ======================================================================================================

describe("bloquer : la conversation se ferme dans les deux sens", () => {
  beforeEach(preparerPaire);

  it("ni l'un ni l'autre ne peut plus écrire, rien n'est enregistré ni envoyé ; les messages d'avant restent lisibles", async () => {
    await ecrire(yao, awa, "Avant le blocage");
    await bloquer(connecte(awa), clv(yao));

    await expect(envoyerMessageCloves(connecte(awa), clv(yao), "Encore moi"))
      .rejects.toThrow("Tu as bloqué ce participant : la conversation est fermée.");
    await expect(envoyerMessageCloves(connecte(yao), clv(awa), "Pourquoi ?")).rejects.toThrow("Cette conversation est fermée.");
    // Par l'action aussi, avec la vraie session de Yao.
    base.cookies = { clans_cloves: await jetonCloves(yao.email) };
    expect(await envoyerMessageAction(clv(awa), null, formulaire({ texte: "Réponds-moi" })))
      .toEqual({ ok: false, message: "Cette conversation est fermée." });
    expect(refresh).not.toHaveBeenCalled();

    expect((await messages()).map((m) => m.contenu)).toEqual(["Avant le blocage"]);
    expect(programmerNotification).not.toHaveBeenCalled();
    for (const [qui, autre] of [[awa, yao], [yao, awa]]) {
      const c = await conversation(connecte(qui), clv(autre));
      expect(c.ouverte).toBe(false);
      expect(c.messages.map((m) => m.contenu)).toEqual(["Avant le blocage"]);
    }
  });

  it("le match reste visible des deux côtés, marqué bloqué de la même façon : rien ne dit à l'autre qui a bloqué", async () => {
    await bloquer(connecte(awa), clv(yao));
    const [carteAwa] = await matchsDe(connecte(awa));
    const [carteYao] = await matchsDe(connecte(yao));
    expect(carteAwa).toMatchObject({ identifiant: clv(yao), bloque: true });
    expect(carteYao).toMatchObject({ identifiant: clv(awa), bloque: true });
    expect(Object.keys(carteYao).sort()).toEqual(Object.keys(carteAwa).sort());
    const vueYao = JSON.stringify(await conversation(connecte(yao), clv(awa)));
    expect(vueYao).not.toContain("bloqué");
    expect(vueYao).not.toContain(awa.id);
  });

  it("trois blocages simultanés (double clic) : un seul blocage, aucune erreur", async () => {
    const resultats = await Promise.allSettled([1, 2, 3].map(() => bloquer(connecte(awa), clv(yao))));
    expect(resultats.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect(await blocages()).toEqual([expect.objectContaining({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id })]);
  });

  it("blocages croisés simultanés : un blocage par sens, chacun lit qu'il a bloqué l'autre", async () => {
    await Promise.all([bloquer(connecte(awa), clv(yao)), bloquer(connecte(yao), clv(awa))]);
    expect((await blocages()).map((b) => [b.auteurId, b.cibleId]).sort()).toEqual(
      [[awa.id, yao.id], [yao.id, awa.id]].sort(),
    );
    for (const [qui, autre] of [[awa, yao], [yao, awa]]) {
      expect((await conversation(connecte(qui), clv(autre))).motifFermeture)
        .toBe("Tu as bloqué ce participant : la conversation est fermée.");
    }
  });

  it("signaler en bloquant et bloquer au même instant : un signalement, un seul blocage", async () => {
    const recu = await ecrire(yao, awa, "Message insistant");
    await Promise.all([
      signaler(connecte(awa), clv(yao), recu.id, "Insistant", true),
      bloquer(connecte(awa), clv(yao)),
      signaler(connecte(awa), clv(yao), null, "Toute la conversation", true),
    ]);
    expect(await blocages()).toHaveLength(1);
    expect((await signalements()).map((s) => s.motif).sort()).toEqual(["Insistant", "Toute la conversation"]);
  });

  it.each(["en_attente", "valide", "refuse", "annule", "exclu"] as const)(
    "demandeur %s en base (page ouverte avant le changement) : ni blocage, ni signalement, ni message",
    async (statut) => {
      const recu = await ecrire(yao, awa, "Coucou");
      await db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, awa.id));
      const page = connecte(awa); // statut « confirme » lu à l'ouverture de la page
      await expect(bloquer(page, clv(yao))).rejects.toThrow(INTROUVABLE);
      await expect(signaler(page, clv(yao), recu.id, "Motif", true)).rejects.toThrow(INTROUVABLE);
      await expect(envoyerMessageCloves(page, clv(yao), "Hello")).rejects.toThrow(INTROUVABLE);
      expect(await blocages()).toHaveLength(0);
      expect(await signalements()).toHaveLength(0);
      expect(await messages()).toHaveLength(1);
    },
  );

  it("CLV porté par un participant d'une autre édition, même avec des choix croisés forgés : introuvable, rien n'est écrit", async () => {
    const autre = await creerEditionCloves(db, { ...enEchanges(), statut: "archivee" });
    const homonyme = await creerParticipantCloves(db, autre.id, { genre: "homme", identifiant: "CLV-998" });
    await db.insert(clovesSelections).values([
      { editionId: edition.id, auteurId: awa.id, cibleId: homonyme.id },
      { editionId: autre.id, auteurId: homonyme.id, cibleId: awa.id },
    ]);
    const message = await ecrire(homonyme, awa, "Message d'une autre édition");
    await expect(bloquer(connecte(awa), "CLV-998")).rejects.toThrow(INTROUVABLE);
    await expect(signaler(connecte(awa), "CLV-998", message.id, "Motif", true)).rejects.toThrow(INTROUVABLE);
    await expect(conversation(connecte(awa), "CLV-998")).rejects.toThrow(INTROUVABLE);
    expect(await blocages()).toHaveLength(0);
    expect(await signalements()).toHaveLength(0);
    expect((await messages())[0].lu).toBe(false);
  });

  it("bloquer reste possible match exclu ou échanges terminés, sans changer le motif affiché", async () => {
    await exclureParIdentifiant(edition.id, clv(yao), "Insultes");
    await bloquer(connecte(awa), clv(yao));
    expect((await conversation(connecte(awa), clv(yao))).motifFermeture).toBe(QUITTE);
    expect(await blocages()).toHaveLength(1);
  });

  it("borne exacte de la révélation des matchs : une milliseconde avant, introuvable ; à l'instant même, possible", async () => {
    const revelation = new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000);
    [edition] = await db
      .update(clovesEditions)
      .set({ matchsRevelesLe: revelation })
      .where(eq(clovesEditions.id, edition.id))
      .returning();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(revelation.getTime() - 1);
      await expect(bloquer(connecte(awa), clv(yao))).rejects.toThrow(INTROUVABLE);
      await expect(signaler(connecte(awa), clv(yao), null, "Motif", true)).rejects.toThrow(INTROUVABLE);
      expect(await conversationsFermees(connecte(awa))).toEqual([]);
      vi.setSystemTime(revelation);
      await bloquer(connecte(awa), clv(yao));
    } finally {
      vi.useRealTimers();
    }
    expect(await blocages()).toHaveLength(1);
    expect(await signalements()).toHaveLength(0);
  });

  it("match parti une milliseconde avant la révélation : jamais un match ; à l'instant même : lecture seule", async () => {
    await db
      .update(clovesParticipants)
      .set({ statut: "exclu", exclureLe: new Date(edition.matchsRevelesLe.getTime() - 1) })
      .where(eq(clovesParticipants.id, yao.id));
    await expect(bloquer(connecte(awa), clv(yao))).rejects.toThrow(INTROUVABLE);
    await expect(signaler(connecte(awa), clv(yao), null, "Motif", false)).rejects.toThrow(INTROUVABLE);
    expect(await conversationsFermees(connecte(awa))).toEqual([]);

    await db
      .update(clovesParticipants)
      .set({ exclureLe: edition.matchsRevelesLe })
      .where(eq(clovesParticipants.id, yao.id));
    expect((await conversation(connecte(awa), clv(yao))).motifFermeture).toBe(QUITTE);
    expect(await conversationsFermees(connecte(awa))).toEqual([clv(yao)]);
  });
});

// ======================================================================================================

describe("signaler : un message reçu de l'autre, avec un motif", () => {
  beforeEach(preparerPaire);

  it("ni son propre message, ni un message de l'autre à un tiers, ni d'un tiers, ni d'une autre édition : rien n'est écrit", async () => {
    const fatou = await creerParticipantCloves(db, edition.id, { prenom: "Fatou" });
    await matcher(fatou, yao);
    const kofi = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    await matcher(awa, kofi);
    const autre = await creerEditionCloves(db, { ...enEchanges(), statut: "archivee" });
    const [c, d] = [await creerParticipantCloves(db, autre.id), await creerParticipantCloves(db, autre.id, { genre: "homme" })];

    const interdits = [
      await ecrire(awa, yao, "Mon propre message"),
      await ecrire(yao, fatou, "Message de Yao à Fatou"),
      await ecrire(kofi, awa, "Message de Kofi"),
      await ecrire(d, c, "Autre édition"),
    ];
    for (const message of interdits) {
      for (const aussiBloquer of [false, true]) {
        await expect(signaler(connecte(awa), clv(yao), message.id, "Motif", aussiBloquer)).rejects.toThrow("Message introuvable.");
      }
    }
    expect(await signalements()).toHaveLength(0);
    expect(await blocages()).toHaveLength(0);
  });

  it("un message reçu reste signalable après avoir été bloqué par l'autre, puis après son exclusion", async () => {
    const premier = await ecrire(yao, awa, "Premier message déplacé");
    const second = await ecrire(yao, awa, "Second message déplacé");
    await bloquer(connecte(yao), clv(awa));
    await signaler(connecte(awa), clv(yao), premier.id, "Propos déplacés", false);
    await exclureParIdentifiant(edition.id, clv(yao), "Insultes");
    await signaler(connecte(awa), clv(yao), second.id, "Encore", true);
    expect((await signalements()).map((s) => [s.messageId, s.motif])).toEqual([
      [premier.id, "Propos déplacés"],
      [second.id, "Encore"],
    ]);
    expect(await blocages()).toHaveLength(2);
  });

  // Doublon : un double envoi du même signalement ne doit pas en créer deux en attente pour l'équipe.
  it("le même message signalé deux fois (double envoi, puis renvoi) : un seul signalement en attente", async () => {
    const recu = await ecrire(yao, awa, "Donne-moi ton numéro");
    await Promise.allSettled([
      signaler(connecte(awa), clv(yao), recu.id, "Insistant", false),
      signaler(connecte(awa), clv(yao), recu.id, "Insistant", false),
    ]);
    await Promise.allSettled([signaler(connecte(awa), clv(yao), recu.id, "Insistant", false)]);
    expect((await signalements()).filter((s) => s.traiteLe === null)).toHaveLength(1);
    expect((await statistiquesEdition(edition.id)).signalementsEnAttente).toBe(1);
  });

  it("motif piégé (HTML, injection SQL) : enregistré tel quel sans blancs autour, aucune autre table touchée", async () => {
    const motif = "<script>alert('x')</script>'); drop table cloves_signalements; --";
    await signaler(connecte(awa), clv(yao), null, `  \r\n${motif}\r\n  `, false);
    expect((await signalements()).map((s) => s.motif)).toEqual([motif]);
    expect(await blocages()).toHaveLength(0);
  });

  it("motif de 500 caractères exactement (retours « \\r\\n » comptés pour un) accepté ; 501 refusé", async () => {
    const cinqCents = `${"a".repeat(249)}\r\n${"b".repeat(250)}`; // 501 caractères envoyés, 500 une fois normalisés
    await signaler(connecte(awa), clv(yao), null, cinqCents, false);
    await expect(signaler(connecte(awa), clv(yao), null, `${"a".repeat(250)}\n${"b".repeat(250)}`, false))
      .rejects.toThrow("Le motif ne doit pas dépasser 500 caractères.");
    expect((await signalements()).map((s) => s.motif.length)).toEqual([500]);
  });

  it("après le rendez-vous (échanges terminés), un message reçu reste signalable", async () => {
    const recu = await ecrire(yao, awa, "Message gênant");
    [edition] = await db
      .update(clovesEditions)
      .set({ matchsRevelesLe: dans(-6), choixFinalOuvertLe: dans(-4), choixFinalFermeLe: dans(-2), rendezVousLe: dans(-1) })
      .where(eq(clovesEditions.id, edition.id))
      .returning();
    expect((await conversation(connecte(awa), clv(yao))).motifFermeture).toBe("Les échanges sont terminés.");
    await signaler(connecte(awa), clv(yao), recu.id, "Après coup", false);
    expect(await signalements()).toHaveLength(1);
  });
});

// ======================================================================================================

describe("listeSignalements : l'équipe ne lit que le message signalé et ses 5 précédents de cette conversation", () => {
  beforeEach(preparerPaire);

  it("conversations entrelacées de l'auteur et de la cible : jamais un message d'une autre conversation ni postérieur", async () => {
    const fatou = await creerParticipantCloves(db, edition.id, { prenom: "Fatou" });
    await matcher(fatou, yao);
    const kofi = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    await matcher(awa, kofi);
    // Chaque message de la paire est suivi d'un message de Yao à Fatou et d'un message de Kofi à Awa.
    const paire: number[] = [];
    for (let i = 1; i <= 8; i++) {
      paire.push((await ecrire(i % 2 ? yao : awa, i % 2 ? awa : yao, `Paire ${i}`)).id);
      await ecrire(yao, fatou, `Yao à Fatou ${i}`);
      await ecrire(kofi, awa, `Kofi à Awa ${i}`);
    }
    await signaler(connecte(awa), clv(yao), paire[6], "Insistant", false); // « Paire 7 », de Yao
    await signaler(connecte(fatou), clv(yao), null, "Lourd", false);
    // Après les signalements : jamais montrés.
    const plusTard = new Date(Date.now() + 60_000);
    await ecrire(yao, awa, "Paire après", plusTard);
    await ecrire(yao, fatou, "Fatou après", plusTard);

    const [deAwa, deFatou] = await listeSignalements(edition.id);
    expect(deAwa.motif).toBe("Insistant");
    expect(deAwa.messages.map((m) => [m.contenu, m.expediteur, m.designe])).toEqual([
      ["Paire 2", clv(awa), false],
      ["Paire 3", clv(yao), false],
      ["Paire 4", clv(awa), false],
      ["Paire 5", clv(yao), false],
      ["Paire 6", clv(awa), false],
      ["Paire 7", clv(yao), true],
    ]);
    expect(deFatou.motif).toBe("Lourd");
    expect(deFatou.messages.map((m) => m.contenu)).toEqual([3, 4, 5, 6, 7, 8].map((i) => `Yao à Fatou ${i}`));
    expect(deFatou.messages.some((m) => m.designe)).toBe(false);
  });

  it("message désigné le tout premier : lui seul ; conversation signalée avant tout message : aucun, même si elle continue", async () => {
    const premier = await ecrire(yao, awa, "Premier");
    await ecrire(awa, yao, "Réponse");
    await signaler(connecte(awa), clv(yao), premier.id, "Dès le premier message", false);
    const kofi = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    await matcher(awa, kofi);
    await signaler(connecte(awa), clv(kofi), null, "Avant tout message", false);
    await ecrire(kofi, awa, "Après le signalement", new Date(Date.now() + 60_000));

    expect((await listeSignalements(edition.id)).map((l) => [l.motif, l.messages.map((m) => m.contenu)])).toEqual([
      ["Dès le premier message", ["Premier"]],
      ["Avant tout message", []],
    ]);
  });

  it("jamais un signalement d'une autre édition, même entre participants qui y portent les mêmes CLV", async () => {
    const autre = await creerEditionCloves(db, { ...enEchanges(), statut: "archivee" });
    const c = await creerParticipantCloves(db, autre.id, { identifiant: clv(awa) });
    const d = await creerParticipantCloves(db, autre.id, { genre: "homme", identifiant: clv(yao) });
    await matcher(c, d);
    const ailleurs = await ecrire(d, c, "Message de l'autre édition");
    await signaler(connecte(c, autre), clv(d), ailleurs.id, "Autre édition", false);
    await signaler(connecte(awa), clv(yao), null, "Cette édition", false);

    const lignes = await listeSignalements(edition.id);
    expect(lignes.map((l) => l.motif)).toEqual(["Cette édition"]);
    expect(JSON.stringify(lignes)).not.toContain("Message de l'autre édition");
    expect((await statistiquesEdition(edition.id)).signalementsEnAttente).toBe(1);
  });

  it("page de l'admin : CLV seulement, textes piégés échappés, rien des autres conversations, même après l'exclusion", async () => {
    const fatou = await creerParticipantCloves(db, edition.id, { prenom: "Fatou", nom: "Diallo", email: "fatou@example.com" });
    await matcher(fatou, yao);
    await ecrire(yao, fatou, "Secret de la conversation avec Fatou");
    await ecrire(awa, yao, "Bonsoir");
    const piege = await ecrire(yao, awa, "<img src=x onerror=alert(1)>");
    await signaler(connecte(awa), clv(yao), piege.id, "<script>alert('motif')</script>", false);
    await connecterAdmin();

    const verifier = (html: string) => {
      expect(html).toContain(`${clv(awa)} a signalé ${clv(yao)}`);
      expect(html).toContain("Bonsoir");
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      expect(html).toContain("&lt;script&gt;");
      expect(html).not.toContain("<script>alert");
      expect(html).not.toContain("<img src=x");
      for (const valeur of [
        awa.id, yao.id, fatou.id, "Koné", "Kouassi", "Diallo", awa.email, yao.email, fatou.email,
        awa.telephone, yao.telephone, fatou.telephone, "Secret de la conversation", clv(fatou),
      ]) {
        expect(html, valeur).not.toContain(valeur);
      }
    };
    verifier(await pageSignalements(edition.id));
    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");
    const apres = await pageSignalements(edition.id);
    verifier(apres);
    expect(apres).toContain("Décision : Exclusion");
  });
});

// ======================================================================================================

describe("exclureParIdentifiant : statut, sessions, paiements, profils et matchs", () => {
  beforeEach(preparerPaire);

  it("toutes les sessions CLOVES de l'exclu sont coupées ; celles des autres continuent, sa conversation passe en lecture seule", async () => {
    const [jetonYao1, jetonYao2, jetonAwa] = [
      await jetonCloves(yao.email),
      await jetonCloves(yao.email),
      await jetonCloves(awa.email),
    ];
    base.cookies = { clans_cloves: jetonYao1 };
    expect(await envoyerMessageAction(clv(awa), null, formulaire({ texte: "Bonjour" }))).toEqual({ ok: true });
    expect(programmerNotification).toHaveBeenCalledTimes(1);

    await exclureParIdentifiant(edition.id, clv(yao), "  Insultes répétées  ");
    expect(await relire(yao)).toMatchObject({ statut: "exclu", motifExclusion: "Insultes répétées", exclureLe: expect.any(Date) });

    for (const jeton of [jetonYao1, jetonYao2]) {
      base.cookies = { clans_cloves: jeton };
      expect(await participantConnecte()).toBeNull();
      expect(await envoyerMessageAction(clv(awa), null, formulaire({ texte: "Toujours là" })))
        .toEqual({ ok: false, message: SESSION_EXPIREE });
      expect(await signalerAction(clv(awa), null, formulaire({ messageId: "", motif: "Vengeance", aussiBloquer: "on" })))
        .toEqual({ ok: false, message: SESSION_EXPIREE });
      expect(await bloquerAction(clv(awa), null, formulaire())).toEqual({ ok: false, message: SESSION_EXPIREE });
    }

    base.cookies = { clans_cloves: jetonAwa };
    expect((await participantConnecte())?.id).toBe(awa.id);
    expect(await envoyerMessageAction(clv(yao), null, formulaire({ texte: "Tu es là ?" }))).toEqual({ ok: false, message: QUITTE });
    expect(await signalerAction(clv(yao), null, formulaire({ messageId: "", motif: "Après coup" }))).toEqual({ ok: true });
    // Aucun email à l'exclu, aucun message de plus.
    expect(programmerNotification).toHaveBeenCalledTimes(1);
    expect((await messages()).map((m) => m.contenu)).toEqual(["Bonjour"]);
    expect(await blocages()).toHaveLength(0);
    expect((await signalements()).map((s) => s.auteurId)).toEqual([awa.id]);
  });

  // L'argent reçu de l'exclu est à rendre (« remboursement éventuel à la main ») : comme pour une annulation,
  // ses paiements réussis doivent rejoindre la carte « À rembourser » de la Gestion des paiements, seul endroit
  // où l'équipe peut ensuite noter le remboursement (marquerPaiementClovesRembourse exige aRembourser).
  it("ses paiements réussis sont signalés à rembourser (« Participant exclu ou annulé »), pas les autres", async () => {
    await paiement(yao, { statut: "reussi" });
    await paiement(yao, { statut: "echoue" });
    await paiement(awa, { statut: "reussi" });
    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");
    const lignes = await db.select().from(clovesPaiements).orderBy(asc(clovesPaiements.reference));
    expect(lignes.map((p) => [p.participantId === yao.id ? "yao" : "awa", p.statut, p.aRembourser, p.motifRemboursement])).toEqual([
      ["yao", "reussi", true, "Participant exclu ou annulé"],
      ["yao", "echoue", false, null],
      ["awa", "reussi", false, null],
    ]);
  });

  // Conséquence du précédent : l'exclu ne peut plus être annulé (statut « exclu ») et son paiement n'est pas
  // « à rembourser » ; l'équipe n'a donc aucun moyen de noter le remboursement fait à la main.
  it("après l'exclusion, l'équipe peut noter le remboursement de sa place dans la Gestion des paiements", async () => {
    await paiement(yao, { reference: "CLANS-CLV-EXCLU" });
    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");
    await expect(annulerParticipant(yao.id)).rejects.toThrow("Cette inscription ne peut plus être annulée.");
    await expect(marquerPaiementClovesRembourse("CLANS-CLV-EXCLU")).resolves.toBeUndefined();
  });

  it("même CLV dans une autre édition : l'exclusion ne touche ni ce participant, ni ses sessions, ni ses signalements", async () => {
    const autre = await creerEditionCloves(db, { ...enEchanges(), statut: "archivee" });
    const homonyme = await creerParticipantCloves(db, autre.id, { genre: "homme", identifiant: clv(yao), email: "homonyme@example.com" });
    const plaignante = await creerParticipantCloves(db, autre.id);
    await jetonCloves(homonyme.email);
    await db.insert(clovesSignalements).values({ editionId: autre.id, auteurId: plaignante.id, cibleId: homonyme.id, motif: "Ailleurs" });
    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");
    expect((await relire(homonyme)).statut).toBe("confirme");
    expect((await db.select().from(clovesSessions)).map((s) => s.email)).toEqual([homonyme.email]);
    expect((await signalements()).map((s) => [s.motif, s.traiteLe])).toEqual([["Ailleurs", null]]);
    expect(await exclusions()).toEqual([expect.objectContaining({ editionId: edition.id, email: yao.email })]);
  });

  it("l'exclu sort des profils et des matchs des autres ; sa conversation reste lisible dans « Conversations fermées »", async () => {
    await ecrire(yao, awa, "Message d'avant");
    expect((await profilsVisibles(connecte(awa))).map((p) => p.identifiant)).toContain(clv(yao));
    expect((await matchsDe(connecte(awa))).map((m) => m.identifiant)).toEqual([clv(yao)]);

    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");
    expect((await profilsVisibles(connecte(awa))).map((p) => p.identifiant)).not.toContain(clv(yao));
    expect(await matchsDe(connecte(awa))).toEqual([]);
    expect(await conversationsFermees(connecte(awa))).toEqual([clv(yao)]);
    expect(await conversation(connecte(awa), clv(yao))).toMatchObject({
      ouverte: false,
      motifFermeture: QUITTE,
      messages: [{ contenu: "Message d'avant", deMoi: false }],
    });
  });

  it("l'exclu revenu par un nouveau code ou par sa session membre : ni profil, ni match, ni conversation, ni action", async () => {
    await ecrire(awa, yao, "Message à Yao");
    const membre = await creerMembre(db, { email: yao.email });
    // Inscrit depuis son espace membre : seule cette inscription ouvre l'espace CLOVES par la session membre
    // (défaut corrigé le 27/12/2026 : le même email ne suffit plus).
    await db.update(clovesParticipants).set({ inscritParMembreId: membre.id }).where(eq(clovesParticipants.id, yao.id));
    await exclureParIdentifiant(edition.id, clv(yao), "Menaces");

    const navigateurs: Record<string, string>[] = [
      { clans_cloves: await jetonCloves(yao.email) },
      { clans_session: await jetonMembre(membre.id) },
    ];
    for (const cookies of navigateurs) {
      base.cookies = cookies;
      const exclu = await participantConnecte();
      expect(exclu).toMatchObject({ id: yao.id, statut: "exclu" });
      expect(await profilsVisibles(exclu!)).toEqual([]);
      expect(await matchsDe(exclu!)).toEqual([]);
      expect(await conversationsFermees(exclu!)).toEqual([]);
      await expect(conversation(exclu!, clv(awa))).rejects.toThrow(INTROUVABLE);
      expect(await envoyerMessageAction(clv(awa), null, formulaire({ texte: "Je reviens" })))
        .toEqual({ ok: false, message: INTROUVABLE });
      expect(await signalerAction(clv(awa), null, formulaire({ messageId: "", motif: "Vengeance", aussiBloquer: "on" })))
        .toEqual({ ok: false, message: INTROUVABLE });
      expect(await bloquerAction(clv(awa), null, formulaire())).toEqual({ ok: false, message: INTROUVABLE });
    }
    expect((await messages()).map((m) => [m.contenu, m.lu])).toEqual([["Message à Yao", false]]);
    expect(await blocages()).toHaveLength(0);
    expect(await signalements()).toHaveLength(0);
  });

  it("trois exclusions simultanées du même CLV (double clic) : une seule décision, une seule exclusion gardée", async () => {
    const resultats = await Promise.allSettled([1, 2, 3].map(() => exclureParIdentifiant(edition.id, clv(yao), "Motif")));
    expect(resultats.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of resultats) {
      if (r.status === "rejected") expect(r.reason).toMatchObject({ message: "Seul un participant confirmé peut être exclu." });
    }
    expect(await exclusions()).toHaveLength(1);
  });

  it("exclusion et annulation au même instant : une seule décision, exclusion gardée seulement si elle l'emporte", async () => {
    const resultats = await Promise.allSettled([exclureParIdentifiant(edition.id, clv(yao), "Motif"), annulerParticipant(yao.id)]);
    expect(resultats.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const { statut } = await relire(yao);
    expect(["exclu", "annule"]).toContain(statut);
    expect(await exclusions()).toHaveLength(statut === "exclu" ? 1 : 0);
  });

  it("exclusion et classement du même signalement au même instant : une seule décision sur le signalement", async () => {
    const [s] = await db
      .insert(clovesSignalements)
      .values({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "Insultes" })
      .returning();
    await Promise.allSettled([classerSignalement(s.id), exclureParIdentifiant(edition.id, clv(yao), "Insultes")]);
    const [apres] = await signalements();
    expect(apres.traiteLe).not.toBeNull();
    expect(["classe", "exclu"]).toContain(apres.decision);
    expect((await relire(yao)).statut).toBe("exclu");
    expect(await exclusions()).toHaveLength(1);
  });

  it("signalements en attente contre l'exclu traités : le compteur tombe, le classement ensuite est refusé", async () => {
    const [s1] = await db
      .insert(clovesSignalements)
      .values([
        { editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "1" },
        { editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "2" },
        { editionId: edition.id, auteurId: yao.id, cibleId: awa.id, motif: "Écrit par Yao" },
      ])
      .returning();
    expect((await statistiquesEdition(edition.id)).signalementsEnAttente).toBe(3);
    await exclureParIdentifiant(edition.id, clv(yao), "Insultes");
    expect((await statistiquesEdition(edition.id)).signalementsEnAttente).toBe(1);
    await expect(classerSignalement(s1.id)).rejects.toThrow("Ce signalement est déjà traité.");
    expect((await signalements()).map((s) => s.decision)).toEqual(["exclu", "exclu", null]);
  });

  it("identifiants piégés ou participant non confirmé : refusés, rien n'est écrit", async () => {
    for (const identifiant of [clv(yao).toLowerCase(), ` ${clv(yao)}`, `${clv(yao)} `, "CLV-%", "' OR '1'='1", ""]) {
      await expect(exclureParIdentifiant(edition.id, identifiant, "Motif"), identifiant).rejects.toThrow("Participant introuvable.");
    }
    await expect(exclureParIdentifiant(edition.id + 1000, clv(yao), "Motif")).rejects.toThrow("Participant introuvable.");
    // Place annulée après confirmation : l'identifiant reste, mais ce n'est plus un participant à exclure.
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: new Date() }).where(eq(clovesParticipants.id, awa.id));
    await expect(exclureParIdentifiant(edition.id, clv(awa), "Motif")).rejects.toThrow("Seul un participant confirmé peut être exclu.");
    expect(await exclusions()).toHaveLength(0);
    expect((await relire(yao)).statut).toBe("confirme");
  });
});

// ======================================================================================================

describe("liste d'exclusions durable : avertissement à la validation, sous toutes les écritures du numéro", () => {
  let ancienne: EditionCloves;

  /** Demande d'inscription d'un non-membre (formulaire déjà analysé). */
  const demande = (valeurs: Partial<DemandeInscription> = {}): DemandeInscription => ({
    prenom: "Koffi",
    nom: "Brou",
    email: "nouvelle.adresse@example.com",
    telephone: "0101010101",
    dateNaissance: "1996-03-15",
    genre: "homme",
    interets: ["Nature", "Musique", "Danse"],
    presentation: "J’aime marcher en forêt et cuisiner pour les amis.",
    reglementAccepte: true,
    ...valeurs,
  });

  // Yao (yao@example.com, 2250505050505) a été exclu d'une édition précédente, depuis un signalement.
  beforeEach(async () => {
    ancienne = await creerEditionCloves(db, { ...enEchanges(), statut: "archivee" });
    const exclu = await creerParticipantCloves(db, ancienne.id, {
      genre: "homme",
      email: "yao@example.com",
      telephone: "2250505050505",
    });
    await exclureParIdentifiant(ancienne.id, clv(exclu), "Insultes répétées");
  });

  it.each([
    "+225 05 05 05 05 05",
    "00225 05 05 05 05 05",
    "+00225 0505050505",
    "05 05 05 05 05",
    "0505050505",
    "225-05-05-05-05-05",
    "+225 (05) 05.05.05.05",
    "(+225) 05 05 05 05 05",
    "+225 05 05 05 05 05", // espaces insécables d'un copier-coller
  ])("autre email, même numéro écrit « %s » : inscription acceptée, avertie à la validation, validable quand même", async (telephone) => {
    const nouvelle = await creerEditionCloves(db);
    const { participantId } = await inscrireParticipant(demande({ telephone }), null);
    const [ligne] = await listeInscriptions(nouvelle.id, {});
    expect(ligne).toMatchObject({
      id: participantId,
      telephone: "2250505050505",
      exclusion: { motif: "Insultes répétées", le: expect.any(Date) },
    });
    // Spec 5.11 : l'exclusion est signalée à l'admin, qui décide.
    await validerParticipant(participantId);
    expect((await relire({ id: participantId })).statut).toBe("valide");
  });

  it("même email écrit en majuscules, autre numéro : avertie", async () => {
    const nouvelle = await creerEditionCloves(db);
    await inscrireParticipant(demande({ email: "YAO@Example.COM", telephone: "0909090909" }), null);
    expect((await listeInscriptions(nouvelle.id, {}))[0]).toMatchObject({
      email: "yao@example.com",
      exclusion: { motif: "Insultes répétées" },
    });
  });

  it("revenu en membre par Bon plan (coordonnées de sa fiche, email en majuscules) : averti", async () => {
    const nouvelle = await creerEditionCloves(db);
    const membre = await creerMembre(db, { email: "Yao@Example.com", telephone: "2250808080808" });
    await inscrireParticipant(demande(), membre);
    expect((await listeInscriptions(nouvelle.id, {}))[0]).toMatchObject({
      membreId: membre.id,
      exclusion: { motif: "Insultes répétées" },
    });
  });

  it("l'édition de l'exclusion supprimée : l'exclusion reste et avertit toujours", async () => {
    await db.delete(clovesEditions).where(eq(clovesEditions.id, ancienne.id));
    expect(await exclusions()).toEqual([expect.objectContaining({ editionId: null, email: "yao@example.com" })]);
    const nouvelle = await creerEditionCloves(db);
    await inscrireParticipant(demande({ telephone: "+225 05 05 05 05 05" }), null);
    expect((await listeInscriptions(nouvelle.id, {}))[0].exclusion).toMatchObject({ motif: "Insultes répétées" });
  });

  it("personne différente (numéro voisin, email proche) : aucun avertissement", async () => {
    const nouvelle = await creerEditionCloves(db);
    await inscrireParticipant(demande({ email: "yao@example.co", telephone: "05 05 05 05 06" }), null);
    expect((await listeInscriptions(nouvelle.id, {}))[0].exclusion).toBeNull();
  });

  it("exclu de l'édition en cours : sa réinscription y est refusée, par email comme par numéro", async () => {
    const nouvelle = await creerEditionCloves(db);
    const exclu = await creerParticipantCloves(db, nouvelle.id, {
      genre: "homme",
      email: "kone.exclu@example.com",
      telephone: "2250606060606",
    });
    await exclureParIdentifiant(nouvelle.id, clv(exclu), "Menaces");
    const doublon = "Une inscription est déjà en cours pour cette édition avec cet email ou ce numéro.";
    await expect(inscrireParticipant(demande({ email: "KONE.EXCLU@example.com", telephone: "0101010199" }), null))
      .rejects.toThrow(doublon);
    await expect(inscrireParticipant(demande({ email: "tout.autre@example.com", telephone: "+225 06 06 06 06 06" }), null))
      .rejects.toThrow(doublon);
    expect(await db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, nouvelle.id))).toHaveLength(1);
  });
});

// ======================================================================================================

describe("droits de l'administration, vérifiés côté serveur", () => {
  beforeEach(preparerPaire);

  /** Situations où personne n'a le droit d'agir dans l'administration CLOVES. */
  const SANS_DROIT: [string, () => Promise<void>][] = [
    ["aucun cookie", async () => {}],
    ["jeton admin inventé", async () => {
      base.cookies = { clans_admin: "jeton-invente" };
    }],
    ["session admin expirée d'une seconde", async () => {
      await connecterAdmin({}, new Date(Date.now() - 1000));
    }],
    ["compte admin désactivé, session encore en base", async () => {
      await connecterAdmin({ actif: false });
    }],
    ["empreinte de la session (lue en base) envoyée à la place du jeton", async () => {
      const { jeton } = await connecterAdmin();
      base.cookies = { clans_admin: empreinteJeton(jeton) };
    }],
    ["session membre valide (clans_session)", async () => {
      base.cookies = { clans_session: await jetonMembre((await creerMembre(db)).id) };
    }],
    ["session CLOVES valide du signalant (clans_cloves)", async () => {
      base.cookies = { clans_cloves: await jetonCloves(awa.email) };
    }],
    ["jeton de session CLOVES glissé dans le cookie admin", async () => {
      base.cookies = { clans_admin: await jetonCloves(awa.email) };
    }],
  ];

  /** Tout ce qu'une exclusion ou un classement change. */
  const photo = async () =>
    JSON.stringify([
      await db.select().from(clovesParticipants).orderBy(asc(clovesParticipants.email)),
      await db.select().from(clovesSessions).orderBy(asc(clovesSessions.id)),
      await exclusions(),
      await signalements(),
      await db.select().from(clovesPaiements).orderBy(asc(clovesPaiements.reference)),
    ]);

  const signalementEnAttente = async () =>
    (
      await db
        .insert(clovesSignalements)
        .values({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "Insultes" })
        .returning()
    )[0];

  it.each(SANS_DROIT)("%s : exclusion et classement refusés avant toute écriture", async (_, situation) => {
    const s = await signalementEnAttente();
    await jetonCloves(yao.email);
    await paiement(yao);
    await situation();
    const avant = await photo();
    await expect(
      actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: clv(yao), motif: "Insultes" })),
    ).rejects.toThrow(ACCES_ADMIN);
    await expect(actionClasserSignalementCloves(null, formulaire({ signalementId: String(s.id) }))).rejects.toThrow(ACCES_ADMIN);
    expect(await photo()).toEqual(avant);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each(SANS_DROIT)("%s : la page des signalements renvoie vers /admin/connexion sans rien lire", async (_, situation) => {
    await signalementEnAttente();
    await situation();
    await expect(pageSignalements(edition.id)).rejects.toMatchObject(versConnexion);
    expect(listeSignalements).not.toHaveBeenCalled();
  });

  it.each(["admin", "super_admin"] as const)("compte %s actif : exclusion (CLV tapé avec des blancs) et classement acceptés", async (role) => {
    const s = await signalementEnAttente();
    const [autre] = await db
      .insert(clovesSignalements)
      .values({ editionId: edition.id, auteurId: yao.id, cibleId: awa.id, motif: "Réplique" })
      .returning();
    await connecterAdmin({ role });
    expect(
      await actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: ` ${clv(yao)} `, motif: "Insultes" })),
    ).toMatchObject({ ok: true });
    expect((await relire(yao)).statut).toBe("exclu");
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: String(autre.id) })))
      .toEqual({ ok: true, message: "Signalement classé." });
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: String(s.id) })))
      .toEqual({ ok: false, message: "Ce signalement est déjà traité." });
  });

  it("compte désactivé entre l'affichage de la page et l'envoi : exclusion refusée", async () => {
    await signalementEnAttente();
    const { admin } = await connecterAdmin();
    expect(await pageSignalements(edition.id)).toContain(`Exclure ${clv(yao)}`);
    await db.update(administrateurs).set({ actif: false }).where(eq(administrateurs.id, admin.id));
    await expect(
      actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: clv(yao), motif: "Insultes" })),
    ).rejects.toThrow(ACCES_ADMIN);
    expect((await relire(yao)).statut).toBe("confirme");
  });

  it("identifiant piégé envoyé à l'action (injection, minuscules, CLV à 4 chiffres) : refusé sans rien écrire", async () => {
    await connecterAdmin();
    const avant = await photo();
    for (const identifiant of [`${clv(yao)}' OR '1'='1`, clv(yao).toLowerCase(), "CLV-0001", "CLV-"]) {
      expect(
        await actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant, motif: "Insultes" })),
        identifiant,
      ).toEqual({ ok: false, message: "Identifiant CLV invalide." });
    }
    expect(await photo()).toEqual(avant);
  });
});

// ======================================================================================================

describe("actions de la conversation : seul le participant de la session agit", () => {
  beforeEach(preparerPaire);

  it.each([
    ["aucun cookie", async () => {}],
    ["session CLOVES expirée d'une seconde", async () => {
      base.cookies = { clans_cloves: await jetonCloves(awa.email, new Date(Date.now() - 1000)) };
    }],
    ["session d'une adresse sans participation", async () => {
      base.cookies = { clans_cloves: await jetonCloves("inconnu@example.com") };
    }],
    ["empreinte de la session envoyée à la place du jeton", async () => {
      base.cookies = { clans_cloves: empreinteJeton(await jetonCloves(awa.email)) };
    }],
    ["session admin glissée dans le cookie CLOVES", async () => {
      const { jeton } = await connecterAdmin();
      base.cookies = { clans_cloves: jeton };
    }],
    ["participation annulée", async () => {
      base.cookies = { clans_cloves: await jetonCloves(awa.email) };
      await db.update(clovesParticipants).set({ statut: "annule", annuleLe: new Date() }).where(eq(clovesParticipants.id, awa.id));
    }],
  ] as [string, () => Promise<void>][])("%s : « session expirée », ni signalement ni blocage", async (_, situation) => {
    const recu = await ecrire(yao, awa, "Message reçu");
    await situation();
    expect(await signalerAction(clv(yao), null, formulaire({ messageId: String(recu.id), motif: "Motif", aussiBloquer: "on" })))
      .toEqual({ ok: false, message: SESSION_EXPIREE });
    expect(await bloquerAction(clv(yao), null, formulaire())).toEqual({ ok: false, message: SESSION_EXPIREE });
    expect(await signalements()).toHaveLength(0);
    expect(await blocages()).toHaveLength(0);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("participant d'une autre édition : le CLV visé est cherché dans son édition, jamais dans celle d'Awa et Yao", async () => {
    const autre = await creerEditionCloves(db, { ...enEchanges(), statut: "archivee" });
    const kofi = await creerParticipantCloves(db, autre.id, { genre: "homme", email: "kofi@example.com" });
    const homonyme = await creerParticipantCloves(db, autre.id, { identifiant: clv(awa) });
    await matcher(kofi, homonyme);
    const deHomonyme = await ecrire(homonyme, kofi, "Message de l'homonyme");
    const deAwa = await ecrire(awa, yao, "Message d'Awa à Yao");
    base.cookies = { clans_cloves: await jetonCloves(kofi.email) };

    expect(await signalerAction(clv(awa), null, formulaire({ messageId: String(deAwa.id), motif: "Motif" })))
      .toEqual({ ok: false, message: "Message introuvable." });
    expect(await signalerAction(clv(awa), null, formulaire({ messageId: String(deHomonyme.id), motif: "Motif" })))
      .toEqual({ ok: true });
    expect(await bloquerAction(clv(awa), null, formulaire())).toEqual({ ok: true });
    expect((await signalements()).map((s) => [s.auteurId, s.cibleId, s.editionId])).toEqual([[kofi.id, homonyme.id, autre.id]]);
    expect((await blocages()).map((b) => [b.auteurId, b.cibleId])).toEqual([[kofi.id, homonyme.id]]);
    // Awa et Yao ne sont touchés par rien.
    expect((await conversation(connecte(awa), clv(yao))).ouverte).toBe(true);
  });
});
