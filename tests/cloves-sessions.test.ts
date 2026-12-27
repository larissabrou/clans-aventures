import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import { clovesSessions, codesConnexion } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `membre` : session membre simulée.
const base = vi.hoisted(() => ({ db: undefined as unknown, membre: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Cookies simulés : chaque cookie posé garde sa valeur et ses options (chemin, durée…). `suppressions` garde
// l'argument de chaque delete : sans son chemin, Next.js efface le cookie sur « / » et non sur /cloves.
const pot = vi.hoisted(() => new Map<string, { valeur: string; options: Record<string, unknown> }>());
const suppressions = vi.hoisted(() => [] as unknown[]);
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (pot.has(nom) ? { name: nom, value: pot.get(nom)!.valeur } : undefined),
    set: (nom: string, valeur: string, options: Record<string, unknown>) => pot.set(nom, { valeur, options }),
    delete: (arg: string | { name: string }) => {
      suppressions.push(arg);
      return pot.delete(typeof arg === "string" ? arg : arg.name);
    },
  }),
}));
// redirect() interrompt la requête : ici, une erreur lisible.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));
// Emails : simulés (le code envoyé est relu dans l'appel).
vi.mock("@/lib/notifications", () => ({ envoyerNotification: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  membreConnecte: vi.fn(async () => base.membre),
}));

const { emettreCode, empreinteJeton } = await import("@/lib/auth");
const { envoyerNotification } = await import("@/lib/notifications");
const {
  CHEMIN_COOKIE_CLOVES,
  connexionCloves,
  envoyerCodeCloves,
  exigerParticipant,
  fermerSessionCloves,
  participantConnecte,
} = await import("@/lib/cloves/sessions");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  pot.clear();
  suppressions.length = 0;
  base.membre = null;
  vi.mocked(envoyerNotification).mockReset();
  edition = await creerEditionCloves(db);
});

/** Session CLOVES ouverte pour cet email, et son cookie posé dans le navigateur simulé. */
const connecter = async (email: string, expireLe = new Date(Date.now() + 86_400_000)) => {
  await db.insert(clovesSessions).values({ id: empreinteJeton("jeton-test"), email, expireLe });
  pot.set("clans_cloves", { valeur: "jeton-test", options: {} });
};
/** Code du dernier email « cloves-code » envoyé. */
const codeEnvoye = () => (vi.mocked(envoyerNotification).mock.calls.at(-1)![0] as { code: string }).code;

describe("envoyerCodeCloves", () => {
  it("adresse inconnue : même réponse, aucun e-mail", async () => {
    expect(await envoyerCodeCloves("inconnu@example.com")).toEqual({ ok: true });
    expect(envoyerNotification).not.toHaveBeenCalled();
  });
  it("participant (même en attente de validation) : code à 6 chiffres, identifiant cloves:<email> en minuscules", async () => {
    await creerParticipantCloves(db, edition.id, { statut: "en_attente", identifiant: null, email: "awa@example.com" });
    expect(await envoyerCodeCloves(" Awa@Example.COM ")).toEqual({ ok: true });
    expect(vi.mocked(envoyerNotification).mock.calls[0][0]).toEqual({
      modele: "cloves-code",
      email: "awa@example.com",
      code: expect.stringMatching(/^\d{6}$/),
    });
    expect((await db.select().from(codesConnexion))[0].email).toBe("cloves:awa@example.com");
  });
  it("inscriptions refusée et annulée seulement : aucun e-mail", async () => {
    await creerParticipantCloves(db, edition.id, { statut: "refuse", identifiant: null, email: "awa@example.com" });
    await creerParticipantCloves(db, edition.id, { statut: "annule", identifiant: null, email: "awa@example.com" });
    await envoyerCodeCloves("awa@example.com");
    expect(envoyerNotification).not.toHaveBeenCalled();
  });
});

describe("connexionCloves", () => {
  beforeEach(() => creerParticipantCloves(db, edition.id, { email: "awa@example.com" }));
  it("bon code : session par empreinte, cookie clans_cloves limité à /cloves pour 30 jours", async () => {
    await envoyerCodeCloves("awa@example.com");
    expect(await connexionCloves("awa@example.com", codeEnvoye())).toBe(true);
    const cookie = pot.get("clans_cloves")!;
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: CHEMIN_COOKIE_CLOVES });
    const jours = ((cookie.options.expires as Date).getTime() - Date.now()) / 86_400_000;
    expect(jours).toBeGreaterThan(29.9);
    expect(jours).toBeLessThanOrEqual(30);
    const [session] = await db.select().from(clovesSessions);
    expect(session).toMatchObject({ id: empreinteJeton(cookie.valeur), email: "awa@example.com" });
  });
  it("mauvais code : refusé, aucun cookie", async () => {
    await envoyerCodeCloves("awa@example.com");
    expect(await connexionCloves("awa@example.com", "000000" === codeEnvoye() ? "111111" : "000000")).toBe(false);
    expect(pot.has("clans_cloves")).toBe(false);
  });
  it("un code de connexion membre ne vaut pas pour CLOVES", async () => {
    const emission = await emettreCode("awa@example.com");
    expect(await connexionCloves("awa@example.com", emission.ok ? emission.code : "")).toBe(false);
  });
});

describe("participantConnecte", () => {
  it("par le cookie CLOVES : participation avec son édition", async () => {
    const p = await creerParticipantCloves(db, edition.id, { email: "awa@example.com" });
    await connecter("awa@example.com");
    expect(await participantConnecte()).toMatchObject({ id: p.id, edition: { id: edition.id } });
  });
  it("session expirée : personne", async () => {
    await creerParticipantCloves(db, edition.id, { email: "awa@example.com" });
    await connecter("awa@example.com", new Date(Date.now() - 1000));
    expect(await participantConnecte()).toBeNull();
  });
  it("membre connecté : participation inscrite par sa session membre (Bon plan)", async () => {
    const membre = await creerMembre(db);
    base.membre = membre;
    const p = await creerParticipantCloves(db, edition.id, { membreId: membre.id, email: "autre@example.com" });
    expect(p.inscritParMembreId).toBe(membre.id);
    expect((await participantConnecte())?.id).toBe(p.id);
  });
  // Revue de sécurité (27/12/2026) : l'adresse d'une fiche membre n'est pas vérifiée (une adhésion peut être payée
  // avec l'email d'un autre). Une inscription faite hors de la session membre, même au même email, ou rattachée à
  // la fiche au paiement (par le seul téléphone ou l'email), s'ouvre donc par le code envoyé à son adresse
  // seulement. Remplace l'ancienne attente « inscrit avant son adhésion (même email) : reconnu ».
  it("membre connecté inscrit avant son adhésion (même email, sans membreId) : pas d'accès sans code", async () => {
    const membre = await creerMembre(db, { email: "Awa@Example.com" });
    base.membre = membre;
    await creerParticipantCloves(db, edition.id, { membreId: null, email: "awa@example.com" });
    expect(await participantConnecte()).toBeNull();
    // Par le code envoyé à son adresse : ouverte.
    await connecter("awa@example.com");
    expect((await participantConnecte())?.email).toBe("awa@example.com");
  });
  it("participation rattachée à la fiche au paiement seulement (membreId sans inscritParMembreId) : pas d'accès sans code", async () => {
    const membre = await creerMembre(db);
    base.membre = membre;
    await creerParticipantCloves(db, edition.id, {
      membreId: membre.id,
      inscritParMembreId: null,
      email: membre.email.toLowerCase(),
      telephone: membre.telephone,
    });
    expect(await participantConnecte()).toBeNull();
  });
  // Inscrit sous une autre adresse que celle de sa fiche membre : il entre par le code, même connecté membre.
  it("membre connecté sans participation à son nom : la session CLOVES du navigateur compte", async () => {
    base.membre = await creerMembre(db);
    const p = await creerParticipantCloves(db, edition.id, { email: "awa@example.com" });
    await connecter("awa@example.com");
    expect((await participantConnecte())?.id).toBe(p.id);
  });
  // Membre inscrite à une édition passée par sa fiche, puis à la nouvelle déconnectée sous une autre adresse
  // (membreId vide jusqu'au paiement) : sa session membre ne doit pas la ramener à l'édition archivée.
  it("membre connecté et session CLOVES : la participation la plus récente des deux l'emporte", async () => {
    const membre = await creerMembre(db, { email: "awa.membre@example.com" });
    base.membre = membre;
    const passee = await creerEditionCloves(db, { statut: "archivee" });
    const ancienne = await creerParticipantCloves(db, passee.id, {
      membreId: membre.id,
      email: "awa.membre@example.com",
      creeLe: new Date("2026-01-01T00:00:00Z"),
    });
    expect((await participantConnecte())?.id).toBe(ancienne.id);
    const recente = await creerParticipantCloves(db, edition.id, {
      membreId: null,
      email: "awa@example.com",
      statut: "en_attente",
      identifiant: null,
    });
    await connecter("awa@example.com");
    expect(await participantConnecte()).toMatchObject({ id: recente.id, edition: { id: edition.id } });
  });
  it("membre connecté et session CLOVES : la participation du membre l'emporte si elle est la plus récente", async () => {
    const membre = await creerMembre(db);
    base.membre = membre;
    await creerParticipantCloves(db, edition.id, {
      email: "awa@example.com",
      creeLe: new Date("2026-01-01T00:00:00Z"),
    });
    const sienne = await creerParticipantCloves(db, edition.id, { membreId: membre.id, email: "autre@example.com" });
    await connecter("awa@example.com");
    expect((await participantConnecte())?.id).toBe(sienne.id);
  });
  it("ignore les inscriptions refusées ou annulées et prend la plus récente", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const ancienne = await creerParticipantCloves(db, autre.id, {
      email: "awa@example.com",
      creeLe: new Date("2026-01-01T00:00:00Z"),
    });
    await creerParticipantCloves(db, edition.id, { email: "awa@example.com", statut: "annule", identifiant: null });
    await connecter("awa@example.com");
    expect((await participantConnecte())?.id).toBe(ancienne.id);
    const recente = await creerParticipantCloves(db, edition.id, {
      email: "awa@example.com",
      statut: "valide",
      identifiant: null,
    });
    expect((await participantConnecte())?.id).toBe(recente.id);
  });
  it("fermerSessionCloves supprime la session et le cookie", async () => {
    await connecter("awa@example.com");
    await fermerSessionCloves();
    expect(await db.select().from(clovesSessions)).toHaveLength(0);
    expect(pot.has("clans_cloves")).toBe(false);
    // Le cookie est effacé sur son propre chemin (/cloves), sinon il resterait dans le navigateur.
    expect(suppressions).toContainEqual({ name: "clans_cloves", path: CHEMIN_COOKIE_CLOVES });
  });
  it("exigerParticipant renvoie vers /cloves/connexion", async () => {
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/connexion");
  });
});

describe("exigerParticipant après le rendez-vous", () => {
  const rendezVousIlYA = (jours: number) =>
    creerEditionCloves(db, { statut: "archivee", rendezVousLe: new Date(Date.now() - jours * 86_400_000) });
  it("29 jours après le rendez-vous : l'espace reste ouvert", async () => {
    const p = await creerParticipantCloves(db, (await rendezVousIlYA(29)).id, { email: "awa@example.com" });
    await connecter("awa@example.com");
    expect((await exigerParticipant()).id).toBe(p.id);
  });
  it("au-delà de 30 jours : renvoie vers « Cette édition est terminée »", async () => {
    await creerParticipantCloves(db, (await rendezVousIlYA(31)).id, { email: "awa@example.com" });
    await connecter("awa@example.com");
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/terminee");
  });
});
