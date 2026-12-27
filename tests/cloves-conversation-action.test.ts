import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import {
  clovesBlocages,
  clovesEditions,
  clovesMessages,
  clovesParticipants,
  clovesSelections,
  clovesSignalements,
} from "@/lib/db/schema";
import { formaterDateHeure } from "@/lib/membres";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `participant` : session simulée.
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
// refresh() n'existe que dans une Server Action exécutée par Next.js : simulé, pour vérifier qu'il est appelé.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// Participant de la session simulé, pour les Server Functions comme pour la page.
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
const { refresh } = await import("next/cache");
const { bloquerAction, envoyerMessageAction, signalerAction } = await import("@/app/cloves/espace/matchs/[identifiant]/actions");
const { default: ConversationCloves } = await import("@/app/cloves/espace/matchs/[identifiant]/page");

let db: BaseDeTest;
let fermer: () => Promise<void>;
beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
let awa: ParticipantCloves;
let yao: ParticipantCloves;
beforeEach(async () => {
  await viderBase(db);
  vi.mocked(refresh).mockReset();
  // Phase d'échanges : matchs révélés hier, choix final dans 5 jours ; Awa et Yao se sont choisis.
  const edition = await creerEditionCloves(db, {
    inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-1),
    choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15),
  });
  awa = await creerParticipantCloves(db, edition.id);
  yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
  await db.insert(clovesSelections).values([
    { editionId: edition.id, auteurId: awa.id, cibleId: yao.id },
    { editionId: edition.id, auteurId: yao.id, cibleId: awa.id },
  ]);
  base.participant = { ...awa, edition };
});
/** Formulaire tel que le navigateur l'envoie. */
const formulaire = (champs: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

describe("actions de la conversation", () => {
  it("envoie le message du formulaire et rafraîchit la page", async () => {
    expect(await envoyerMessageAction(yao.identifiant!, null, formulaire({ texte: "Bonjour !" }))).toEqual({ ok: true });
    expect((await db.select().from(clovesMessages))[0]).toMatchObject({ expediteurId: awa.id, destinataireId: yao.id, contenu: "Bonjour !" });
    expect(refresh).toHaveBeenCalled();
  });
  it("signale un message et bloque quand la case est cochée", async () => {
    const [m] = await db.insert(clovesMessages)
      .values({ editionId: awa.editionId, expediteurId: yao.id, destinataireId: awa.id, contenu: "…" }).returning();
    expect(await signalerAction(yao.identifiant!, null, formulaire({ messageId: String(m.id), motif: "Insultes", aussiBloquer: "on" })))
      .toEqual({ ok: true });
    expect(await db.select().from(clovesSignalements)).toEqual([expect.objectContaining({ messageId: m.id, motif: "Insultes" })]);
    expect(await db.select().from(clovesBlocages)).toHaveLength(1);
  });
  it("signale la conversation sans bloquer, puis bloque", async () => {
    expect(await signalerAction(yao.identifiant!, null, formulaire({ messageId: "", motif: "Propos déplacés" }))).toEqual({ ok: true });
    expect((await db.select().from(clovesSignalements))[0].messageId).toBeNull();
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
    expect(await bloquerAction(yao.identifiant!, null, formulaire())).toEqual({ ok: true });
    expect(await db.select().from(clovesBlocages)).toHaveLength(1);
  });
  it("erreur métier : message affiché, pas de rafraîchissement", async () => {
    expect(await envoyerMessageAction("CLV-999", null, formulaire({ texte: "Hello" })))
      .toEqual({ ok: false, message: "Conversation introuvable." });
    expect(refresh).not.toHaveBeenCalled();
  });
  it("valeurs trafiquées : identifiant mal formé ou numéro de message invalide refusés, rien n'est enregistré", async () => {
    for (const identifiant of [42, "Yao Kouassi", `${yao.identifiant} `]) {
      expect(await bloquerAction(identifiant as never, null, formulaire()))
        .toEqual({ ok: false, message: "Conversation introuvable." });
    }
    expect(await signalerAction(yao.identifiant!, null, formulaire({ messageId: "abc", motif: "Insultes" })))
      .toEqual({ ok: false, message: "Message introuvable." });
    expect(await db.select().from(clovesSignalements)).toHaveLength(0);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("session expirée : rien n'est enregistré", async () => {
    base.participant = null;
    expect(await envoyerMessageAction(yao.identifiant!, null, formulaire({ texte: "Hello" })))
      .toEqual({ ok: false, message: "Ta session a expiré : reconnecte-toi à ton espace CLOVES." });
    expect(await db.select().from(clovesMessages)).toHaveLength(0);
  });

  describe("après le rendez-vous", () => {
    /** Rendez-vous passé depuis `jours` jours, avant la purge (90 jours) : les choix réciproques restent en base. */
    async function rendezVousIlYA(jours: number) {
      const [edition] = await db.update(clovesEditions).set({
        inscriptionsFermeesLe: dans(-jours - 40), selectionOuverteLe: dans(-jours - 35), matchsRevelesLe: dans(-jours - 25),
        choixFinalOuvertLe: dans(-jours - 15), choixFinalFermeLe: dans(-jours - 10), rendezVousLe: dans(-jours), finLe: null,
      }).where(eq(clovesEditions.id, awa.editionId)).returning();
      base.participant = { ...awa, edition };
    }

    it("29 jours après (lecture seule) : signaler reste possible", async () => {
      await rendezVousIlYA(29);
      expect(await signalerAction(yao.identifiant!, null, formulaire({ messageId: "", motif: "Propos déplacés" })))
        .toEqual({ ok: true });
      expect(await db.select().from(clovesSignalements)).toHaveLength(1);
    });

    it("31 jours après (espace fermé) : signaler et bloquer refusés, rien n'est enregistré", async () => {
      await rendezVousIlYA(31);
      const ferme = { ok: false, message: "Cette édition est terminée : ton espace est fermé." };
      expect(await signalerAction(yao.identifiant!, null,
        formulaire({ messageId: "", motif: "Propos déplacés", aussiBloquer: "on" }))).toEqual(ferme);
      expect(await bloquerAction(yao.identifiant!, null, formulaire())).toEqual(ferme);
      expect(await envoyerMessageAction(yao.identifiant!, null, formulaire({ texte: "Hello" }))).toEqual(ferme);
      expect(await db.select().from(clovesSignalements)).toHaveLength(0);
      expect(await db.select().from(clovesBlocages)).toHaveLength(0);
      expect(await db.select().from(clovesMessages)).toHaveLength(0);
      expect(refresh).not.toHaveBeenCalled();
    });
  });
});

// ---------- Page de conversation ----------

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Page de conversation rendue pour `identifiant` : le composant placé sous <Suspense>, qui lit la session et la base. */
async function rendreConversation(identifiant: string) {
  const page = ConversationCloves({ params: Promise.resolve({ identifiant }) } as never) as ReactElement<{
    children: ReactElement;
  }>;
  const contenu = page.props.children;
  const Contenu = contenu.type as (props: unknown) => Promise<ReactNode>;
  return texte(await Contenu(contenu.props));
}
const ecrire = async (de: ParticipantCloves, a: ParticipantCloves, contenu: string) =>
  (await db.insert(clovesMessages).values({ editionId: de.editionId, expediteurId: de.id, destinataireId: a.id, contenu }).returning())[0];

describe("page de conversation", () => {
  it("messages des deux côtés, datés ; « Signaler » sous les messages reçus seulement ; aucune identité de l'autre", async () => {
    await db.update(clovesParticipants).set({ prenom: "Yao", nom: "Kouassi" }).where(eq(clovesParticipants.id, yao.id));
    const envoye = await ecrire(awa, yao, "Bonjour, tu aimes la randonnée ?");
    const recu = await ecrire(yao, awa, "Oui, et la danse !");
    const html = await rendreConversation(yao.identifiant!);
    expect(html).toContain("Mes matchs");
    expect(html).toContain('href="/cloves/espace/matchs"');
    expect(html).toContain(yao.identifiant!);
    expect(html).toContain("Affinité réciproque · conversation anonyme");
    expect(html.indexOf("Bonjour, tu aimes la randonnée ?")).toBeLessThan(html.indexOf("Oui, et la danse !"));
    expect(html).toContain(formaterDateHeure(envoye.creeLe));
    expect(html).toContain(formaterDateHeure(recu.creeLe));
    // Un seul « Signaler ce message » (le reçu), nommé par sa date pour un lecteur d'écran, plus celui de la
    // conversation (revue a11y : plusieurs boutons « Signaler » identiques ne se distinguaient pas).
    expect(html.match(/>Signaler ce message</g)).toHaveLength(1);
    expect(html).toContain(`Signaler ce message<span class="sr-only"> du ${formaterDateHeure(recu.creeLe)}</span>`);
    expect(html).toContain("Signaler la conversation");
    // Conversation ouverte : formulaire, aide sur le masquage et blocage.
    expect(html).toContain('name="texte"');
    expect(html).toContain('maxLength="1000"');
    expect(html).toContain("Écris ton message…");
    expect(html).toContain("0 / 1 000");
    expect(html).toContain(
      "Les numéros, emails, liens, pseudos et noms sont masqués automatiquement : ton anonymat et celui de ton match en dépendent.",
    );
    expect(html).toContain(">Bloquer<");
    for (const valeur of [yao.id, awa.id, "Yao", "Kouassi", yao.email, yao.telephone]) expect(html).not.toContain(valeur);
  });

  it("aucun message : une invitation à écrire, sauf conversation fermée", async () => {
    expect(await rendreConversation(yao.identifiant!))
      .toContain("Aucun message pour l’instant. Un centre d’intérêt commun est souvent un bon début !");
    await db.update(clovesParticipants).set({ statut: "exclu", exclureLe: new Date() }).where(eq(clovesParticipants.id, yao.id));
    const html = await rendreConversation(yao.identifiant!);
    expect(html).toContain("Aucun message.");
    expect(html).toContain("Ce participant a quitté l’expérience.");
    expect(html).not.toContain("bon début");
  });

  it("conversation fermée : son motif, ni formulaire ni blocage, signalement toujours possible", async () => {
    await ecrire(yao, awa, "Message gênant");
    await db.insert(clovesBlocages).values({ editionId: awa.editionId, auteurId: awa.id, cibleId: yao.id });
    const html = await rendreConversation(yao.identifiant!);
    expect(html).toContain("Message gênant");
    expect(html).toContain("Tu as bloqué ce participant : la conversation est fermée.");
    expect(html).not.toContain('name="texte"');
    expect(html).not.toContain(">Bloquer<");
    expect(html).toContain(">Signaler ce message<");
    expect(html).toContain("Signaler la conversation");
  });

  it("identifiant inconnu ou sans réciprocité : page introuvable", async () => {
    const kofi = await creerParticipantCloves(db, awa.editionId, { genre: "homme" });
    await db.insert(clovesSelections).values({ editionId: awa.editionId, auteurId: awa.id, cibleId: kofi.id });
    for (const identifiant of ["CLV-999", kofi.identifiant!]) {
      await expect(rendreConversation(identifiant)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    }
  });
});
