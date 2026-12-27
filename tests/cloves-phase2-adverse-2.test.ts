// Tests adverses de la phase 2 de CLOVES : accès à l'espace participant. Code par email (expiration, essais,
// réutilisation, code d'une autre personne, adresse inconnue), cookie clans_cloves, déconnexion, session membre
// CLANS, participants non confirmés, édition archivée, anonymat des pages de l'espace, pixel Meta et GTM,
// en-tête et onglets. Les vraies sessions sont utilisées (auth.ts et cloves/sessions.ts) : seuls les cookies
// du navigateur, les redirections et les envois d'emails sont simulés.
// Les tests marqués « BUG » échouent tant que le défaut décrit n'est pas corrigé.
import { eq } from "drizzle-orm";
import Link from "next/link";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import {
  clovesEditions,
  clovesPaiements,
  clovesParticipants,
  clovesSessions,
  codesConnexion,
  sessions,
  type StatutParticipant,
} from "@/lib/db/schema";
import { estPageSuivie } from "@/lib/suivi";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; `chemin` : adresse lue par usePathname.
const base = vi.hoisted(() => ({ db: undefined as unknown, chemin: "/cloves/espace" }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Cookies du navigateur simulés : chaque cookie posé garde sa valeur et ses options (chemin, durée…).
// `suppressions` garde l'argument de chaque delete (le chemin compte pour effacer un cookie limité à /cloves).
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
// redirect() interrompt la requête : ici, une erreur lisible. Hooks du routeur : aucune application montée.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  usePathname: () => base.chemin,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
// connection() n'existe que pendant une vraie requête Next.js.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
}));
// Emails (le code envoyé est relu dans l'appel), file d'envoi, Meta et passerelle : simulés.
vi.mock("@/lib/notifications", () => ({ envoyerNotification: vi.fn() }));
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/paiement/gateway", async (original) => ({
  ...(await original<typeof import("@/lib/paiement/gateway")>()),
  creerPayin: vi.fn(),
  statutPaiement: vi.fn(),
}));

const { emettreCode, empreinteJeton, verifierCodeConnexion } = await import("@/lib/auth");
const { envoyerNotification } = await import("@/lib/notifications");
const { creerPayin } = await import("@/lib/paiement/gateway");
const { redirect } = await import("next/navigation");
const {
  CHEMIN_COOKIE_CLOVES,
  connexionCloves,
  envoyerCodeCloves,
  exigerParticipant,
  fermerSessionCloves,
  participantConnecte,
} = await import("@/lib/cloves/sessions");
const { enregistrerPaiementCloves } = await import("@/lib/cloves/paiements");
const { LIBELLES_PHASE, phaseEdition } = await import("@/lib/cloves/regles");
const { demanderCodeCloves, entrerEspaceCloves } = await import("@/app/cloves/connexion/actions");
const { default: ConnexionClovesPage } = await import("@/app/cloves/connexion/page");
const { default: AccueilCloves } = await import("@/app/cloves/espace/page");
const { default: EspaceClovesLayout } = await import("@/app/cloves/espace/layout");
const { deconnexionCloves } = await import("@/app/cloves/espace/actions");
const { OngletsCloves } = await import("@/app/cloves/espace/onglets");
const { PaiementCloves } = await import("@/app/cloves/espace/paiement-cloves");
const { POST: lancerPaiement } = await import("@/app/api/cloves/paiement/route");
const { FacebookPixel } = await import("@/components/facebook-pixel");
const { GoogleTagManager } = await import("@/components/google-tag-manager");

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
  base.chemin = "/cloves/espace";
  vi.mocked(envoyerNotification).mockReset();
  vi.mocked(creerPayin).mockReset();
  vi.mocked(redirect).mockClear();
  edition = await creerEditionCloves(db, { lieu: "Jardin secret, Cocody" });
});
// ---------- Aides ----------

const EMAIL = "awa@example.com";
const dans = (ms: number) => new Date(Date.now() + ms);
const jours = (n: number) => dans(n * 86_400_000);

/** Inscription de l'édition du test, à l'adresse EMAIL sauf valeurs contraires (confirmée par défaut). */
const inscrit = (valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}, editionId = edition.id) =>
  creerParticipantCloves(db, editionId, {
    email: EMAIL,
    ...(valeurs.statut && !["confirme", "exclu"].includes(valeurs.statut) ? { identifiant: null, confirmeLe: null } : {}),
    ...valeurs,
  });

/** Session CLOVES ouverte pour cet email, et son cookie posé dans le navigateur simulé. */
async function sessionCloves(email: string, jeton = "jeton-cloves", expireLe = jours(1)) {
  await db.insert(clovesSessions).values({ id: empreinteJeton(jeton), email, expireLe });
  pot.set("clans_cloves", { valeur: jeton, options: {} });
}

/** Session membre CLANS ouverte pour ce membre, et son cookie posé dans le navigateur simulé. */
async function sessionMembre(membreId: string, expireLe = jours(1)) {
  await db.insert(sessions).values({ id: empreinteJeton("jeton-membre"), membreId, expireLe });
  pot.set("clans_session", { valeur: "jeton-membre", options: {} });
}

/** Code du dernier email « cloves-code » envoyé. */
const codeEnvoye = () => (vi.mocked(envoyerNotification).mock.calls.at(-1)![0] as { code: string }).code;
/** Un autre code à 6 chiffres que celui-ci. */
const autreCode = (code: string, decalage = 1) => String((Number(code) + decalage) % 1_000_000).padStart(6, "0");
/** Demande un code CLOVES pour cette adresse et le renvoie (relu dans l'email simulé). */
async function demanderCode(email = EMAIL) {
  vi.mocked(envoyerNotification).mockClear();
  expect(await envoyerCodeCloves(email)).toEqual({ ok: true });
  expect(envoyerNotification).toHaveBeenCalledOnce();
  return codeEnvoye();
}
/** Code de connexion complet : demande, puis ouverture de la session CLOVES dans le navigateur simulé. */
async function entrerParCode(email = EMAIL) {
  expect(await connexionCloves(email, await demanderCode(email))).toBe(true);
}

/** Sans les séparateurs que React glisse entre deux textes voisins. */
const texte = (noeud: ReactNode) => renderToStaticMarkup(noeud).replaceAll("<!-- -->", "");

/** Éléments React de cet arbre (sans entrer dans les composants, qui ne sont pas appelés). */
function elements(noeud: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(noeud)) return noeud.flatMap(elements);
  if (!isValidElement<{ children?: ReactNode }>(noeud)) return [];
  return [noeud as ReactElement<Record<string, unknown>>, ...elements(noeud.props.children)];
}

/** Contenu de l'Accueil : le composant placé sous <Suspense>, qui lit la session et la base. */
async function accueil(parametres: Record<string, string> = {}): Promise<ReactNode> {
  const page = AccueilCloves({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) });
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Accueil = contenu.type as (props: unknown) => Promise<ReactNode>;
  return Accueil(contenu.props);
}

/** En-tête de l'espace : le composant placé sous <Suspense> dans la mise en page. */
async function enTete(): Promise<ReactNode> {
  const mise = EspaceClovesLayout({ children: null, params: Promise.resolve({}) } as Parameters<
    typeof EspaceClovesLayout
  >[0]);
  const [attente] = (mise as ReactElement<{ children: ReactElement<{ children: ReactElement }>[] }>).props.children;
  const EnTete = attente.props.children.type as () => Promise<ReactNode>;
  return EnTete();
}

/** Composant DejaConnecte de la page de connexion (sous <Suspense>) : redirige un participant déjà connecté. */
// La page reçoit ses searchParams (?suite=, lien d'un email vers un onglet), transmis à DejaConnecte.
const pageConnexion = (suite?: string) =>
  ConnexionClovesPage({ params: Promise.resolve({}), searchParams: Promise.resolve(suite ? { suite } : {}) } as never);
function dejaConnecte(suite?: string): Promise<ReactNode> {
  const element = elements(pageConnexion(suite)).find(
    (e) => typeof e.type === "function" && e.type.name === "DejaConnecte",
  );
  expect(element).toBeDefined();
  return (element!.type as (props: unknown) => Promise<ReactNode>)(element!.props);
}

/** Propriétés envoyées au navigateur par les composants client de l'espace (onglets, paiement). */
const proprietesClient = (noeud: ReactNode) =>
  elements(noeud)
    .filter((e) => e.type === OngletsCloves || e.type === PaiementCloves)
    .map((e) => JSON.stringify(e.props))
    .join("\n");

const moyen = { pays: "CI", operateur: "orange", telephonePaiement: "0101010101" };
const payer = () =>
  lancerPaiement(new Request("http://localhost/cloves/api/paiement", { method: "POST", body: JSON.stringify(moyen) }));

// ---------- Code par email : demande ----------

describe("code par email : demande", () => {
  it("adresse inconnue : même réponse qu'une adresse inscrite, sans email ni code enregistré", async () => {
    await inscrit({ email: "inscrite@example.com" });
    expect(await demanderCodeCloves("inconnue@example.com")).toEqual({ ok: true, emailMasque: "i•••••••@example.com" });
    expect(envoyerNotification).not.toHaveBeenCalled();
    expect(await db.select().from(codesConnexion)).toHaveLength(0);
    expect(await demanderCodeCloves("inscrite@example.com")).toEqual({ ok: true, emailMasque: "i•••••••@example.com" });
    expect(envoyerNotification).toHaveBeenCalledOnce();
  });

  // Deux demandes à moins d'une minute : pour une adresse inconnue, toujours « code envoyé » ; pour une adresse
  // inscrite, « Un code vient d'être envoyé. Patiente une minute… ». Il suffit donc de demander deux fois un
  // code pour savoir si quelqu'un participe à une expérience de rencontre (même chose à la 6e demande de l'heure,
  // « Trop de demandes »). La spec et le plan exigent la même réponse que l'adresse soit inscrite ou non.
  it("BUG : une seconde demande rapprochée ne révèle pas que l'adresse participe à CLOVES", async () => {
    await inscrit({ email: "inscrite@example.com" });
    const deuxDemandes = async (email: string) => [await demanderCodeCloves(email), await demanderCodeCloves(email)];
    const [, inconnue] = await deuxDemandes("inconnue@example.com");
    expect(inconnue).toEqual({ ok: true, emailMasque: "i•••••••@example.com" });
    const [premiere, seconde] = await deuxDemandes("inscrite@example.com");
    expect(premiere).toEqual({ ok: true, emailMasque: "i•••••••@example.com" });
    expect(seconde).toEqual(inconnue);
  });

  // Variante du défaut précédent : quand l'envoi des emails échoue, une adresse inscrite reçoit « Impossible
  // d'envoyer le code pour le moment », une adresse inconnue « code envoyé » (on n'essaie même pas d'envoyer).
  it("BUG mineur : envoi des emails en panne : même réponse pour une adresse inscrite que pour une inconnue", async () => {
    await inscrit({ email: "inscrite@example.com" });
    vi.mocked(envoyerNotification).mockRejectedValue(new Error("SMTP indisponible"));
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    const inconnue = await demanderCodeCloves("inconnue@example.com");
    const inscrite = await demanderCodeCloves("inscrite@example.com");
    erreurs.mockRestore();
    expect(inscrite).toEqual(inconnue);
  });

  it.each(["en_attente", "valide", "confirme", "exclu"] as const)(
    "inscription %s : un code est envoyé à l'adresse de l'inscription",
    async (statut) => {
      await inscrit({ statut });
      expect(await envoyerCodeCloves("  AWA@Example.COM\t")).toEqual({ ok: true });
      expect(vi.mocked(envoyerNotification).mock.calls).toEqual([
        [{ modele: "cloves-code", email: EMAIL, code: expect.stringMatching(/^\d{6}$/) }],
      ]);
    },
  );

  it.each(["refuse", "annule"] as const)("inscription %s seulement : traitée comme une adresse inconnue", async (statut) => {
    await inscrit({ statut });
    expect(await envoyerCodeCloves(EMAIL)).toEqual({ ok: true });
    expect(envoyerNotification).not.toHaveBeenCalled();
    expect(await db.select().from(codesConnexion)).toHaveLength(0);
  });

  it("entrées malveillantes (jokers SQL, guillemets, autre domaine) : aucune inscription trouvée, aucun email", async () => {
    await inscrit();
    for (const adresse of ["%@example.com", "_wa@example.com", "awa@example.com' or '1'='1", "awa@%", "*", ""]) {
      expect(await envoyerCodeCloves(adresse)).toEqual({ ok: true });
    }
    expect(envoyerNotification).not.toHaveBeenCalled();
    expect(await demanderCodeCloves("awa@example.com' or '1'='1")).toEqual({
      ok: false,
      message: "Indique l’adresse email utilisée pour ton inscription CLOVES.",
    });
  });

  it("délai d'une minute et limite horaire propres à CLOVES : un code membre demandé juste avant ne bloque rien", async () => {
    await creerMembre(db, { email: EMAIL });
    await inscrit();
    expect((await emettreCode(EMAIL)).ok).toBe(true);
    await demanderCode();
    // Le code CLOVES est enregistré sous « cloves:<email> », séparé de celui du membre.
    expect((await db.select().from(codesConnexion)).map((c) => c.email).sort()).toEqual([EMAIL, `cloves:${EMAIL}`]);
  });

  it("deux demandes rapprochées (séquentielles) : un seul code, la seconde est freinée", async () => {
    await inscrit();
    await demanderCode();
    expect(await envoyerCodeCloves(EMAIL)).toEqual({
      ok: false,
      message: "Un code vient d’être envoyé. Patiente une minute avant d’en redemander un.",
    });
    expect(await db.select().from(codesConnexion)).toHaveLength(1);
  });

  // emettreCode lit le nombre de codes récents puis insère, sans verrou : huit demandes simultanées passent
  // toutes le délai d'une minute (et la limite de 5 par heure) et envoient huit emails. Un script peut ainsi
  // inonder la boîte d'un participant de codes CLOVES, malgré les « limites anti-abus ».
  it("BUG mineur : des demandes simultanées n'envoient qu'un code (délai d'une minute)", async () => {
    await inscrit();
    await Promise.all(Array.from({ length: 8 }, () => envoyerCodeCloves(EMAIL)));
    expect(envoyerNotification).toHaveBeenCalledTimes(1);
    expect(await db.select().from(codesConnexion)).toHaveLength(1);
  });
});

// ---------- Code par email : vérification ----------

describe("code par email : vérification", () => {
  beforeEach(() => inscrit());

  it("valable 10 minutes : à quelques secondes de l'échéance il ouvre la session, expiré il ne vaut plus rien", async () => {
    const code = await demanderCode();
    const [{ expireLe }] = await db.select().from(codesConnexion);
    const minutes = (expireLe.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9.9);
    expect(minutes).toBeLessThanOrEqual(10);

    await db.update(codesConnexion).set({ expireLe: dans(-1) });
    expect(await connexionCloves(EMAIL, code)).toBe(false);
    expect(pot.has("clans_cloves")).toBe(false);
    expect(await db.select().from(clovesSessions)).toHaveLength(0);

    await db.update(codesConnexion).set({ expireLe: dans(3000) });
    expect(await connexionCloves(EMAIL, code)).toBe(true);
  });

  it("quatre essais faux puis le bon : ouvert ; cinq essais faux : même le bon code est refusé", async () => {
    let code = await demanderCode();
    for (let i = 1; i <= 4; i++) expect(await connexionCloves(EMAIL, autreCode(code, i))).toBe(false);
    expect(await connexionCloves(EMAIL, code)).toBe(true);

    pot.clear();
    await db.delete(clovesSessions);
    code = await demanderCode(); // le code accepté a été détruit : pas de délai d'une minute
    for (let i = 1; i <= 5; i++) expect(await connexionCloves(EMAIL, autreCode(code, i))).toBe(false);
    expect(await connexionCloves(EMAIL, code)).toBe(false);
    expect(await db.select().from(clovesSessions)).toHaveLength(0);
  });

  // validerCode relit `tentatives` puis écrit `tentatives + 1`, sans verrou ni incrément en base : des essais
  // envoyés en même temps lisent tous 0 et écrivent tous 1. Dix (ou mille) essais simultanés ne comptent que
  // pour un, et la limite de 5 essais par code ne protège plus contre la recherche du code par force brute.
  it("BUG : des essais faux simultanés comptent tous : après dix essais, le bon code est refusé", async () => {
    const code = await demanderCode();
    const essais = Array.from({ length: 10 }, (_, i) => connexionCloves(EMAIL, autreCode(code, i + 1)));
    expect(await Promise.all(essais)).toEqual(Array(10).fill(false));
    expect(await connexionCloves(EMAIL, code)).toBe(false);
    const [{ tentatives }] = await db.select().from(codesConnexion);
    expect(tentatives).toBeGreaterThanOrEqual(5);
  });

  it("réutilisation : un code accepté ne rouvre pas de session, et plus aucun code n'est gardé", async () => {
    const code = await demanderCode();
    expect(await connexionCloves(EMAIL, code)).toBe(true);
    const premier = pot.get("clans_cloves")!.valeur;
    pot.clear();
    expect(await connexionCloves(EMAIL, code)).toBe(false);
    expect(pot.has("clans_cloves")).toBe(false);
    expect(await db.select().from(codesConnexion)).toHaveLength(0);
    expect((await db.select().from(clovesSessions)).map((s) => s.id)).toEqual([empreinteJeton(premier)]);
  });

  // Les deux vérifications lisent le code avant que l'une ne le détruise : un code à usage unique ouvre deux
  // sessions (deux cookies valables 30 jours) quand il est envoyé deux fois en même temps.
  it("BUG mineur : le même code présenté deux fois en même temps n'ouvre qu'une session", async () => {
    const code = await demanderCode();
    const resultats = await Promise.all([connexionCloves(EMAIL, code), connexionCloves(EMAIL, code)]);
    expect(resultats.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(clovesSessions)).toHaveLength(1);
  });

  it("code d'une autre personne : refusé ; chacun n'entre qu'avec le sien, dans sa propre inscription", async () => {
    const fatou = await inscrit({ email: "fatou@example.com", genre: "homme" });
    const codeAwa = await demanderCode(EMAIL);
    const codeFatou = await demanderCode("fatou@example.com");
    if (codeAwa !== codeFatou) {
      expect(await connexionCloves(EMAIL, codeFatou)).toBe(false);
      expect(await connexionCloves("fatou@example.com", codeAwa)).toBe(false);
      expect(await entrerEspaceCloves(EMAIL, codeFatou)).toEqual({
        ok: false,
        message: "Code incorrect ou expiré. Vérifie-le ou demande un nouveau code.",
      });
    }
    expect(pot.has("clans_cloves")).toBe(false);
    expect(await connexionCloves("fatou@example.com", codeFatou)).toBe(true);
    expect(await participantConnecte()).toMatchObject({ id: fatou.id, email: "fatou@example.com" });
  });

  it("un nouveau code remplace l'ancien : seul le dernier vaut", async () => {
    const ancien = await demanderCode();
    await db.update(codesConnexion).set({ creeLe: dans(-61_000) }); // une minute plus tard
    const nouveau = await demanderCode();
    if (ancien !== nouveau) expect(await connexionCloves(EMAIL, ancien)).toBe(false);
    expect(await connexionCloves(EMAIL, nouveau)).toBe(true);
  });

  it("code demandé avant le refus (ou l'annulation) de l'inscription : n'ouvre plus rien", async () => {
    await viderBase(db);
    edition = await creerEditionCloves(db);
    const p = await inscrit({ statut: "en_attente" });
    const code = await demanderCode();
    await db.update(clovesParticipants).set({ statut: "refuse" }).where(eq(clovesParticipants.id, p.id));
    expect(await connexionCloves(EMAIL, code)).toBe(false);
    expect(await entrerEspaceCloves(EMAIL, code)).toMatchObject({ ok: false });
    expect(await db.select().from(clovesSessions)).toHaveLength(0);
    expect(pot.has("clans_cloves")).toBe(false);
  });

  it("un code CLOVES n'ouvre pas l'espace membre, un code membre ou admin n'ouvre pas l'espace CLOVES", async () => {
    await creerMembre(db, { email: EMAIL });
    const code = await demanderCode();
    expect(await verifierCodeConnexion(EMAIL, code)).toBe(false);
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(pot.has("clans_session")).toBe(false);

    const admin = await emettreCode(`admin:${EMAIL}`);
    const membre = await emettreCode(EMAIL);
    for (const emission of [admin, membre]) {
      if (emission.ok && emission.code !== code) expect(await connexionCloves(EMAIL, emission.code)).toBe(false);
    }
    // Ces essais n'ont pas usé le code CLOVES au-delà du raisonnable : il ouvre toujours l'espace.
    expect(await connexionCloves(EMAIL, code)).toBe(true);
  });

  it("adresse inconnue : aucun code ne crée de session ni de trace", async () => {
    for (const code of ["000000", "123456", "999999"]) {
      expect(await connexionCloves("inconnue@example.com", code)).toBe(false);
    }
    expect(await entrerEspaceCloves("inconnue@example.com", "123456")).toMatchObject({ ok: false });
    expect(await db.select().from(clovesSessions)).toHaveLength(0);
    expect(await db.select().from(codesConnexion)).toHaveLength(0);
    expect(pot.size).toBe(0);
  });

  it("Server Function : adresse écrite autrement et code avec espaces ; code de 7 chiffres refusé sans essai", async () => {
    const code = await demanderCode();
    expect(await entrerEspaceCloves(`  ${EMAIL.toUpperCase()} `, `${code}9`)).toEqual({
      ok: false,
      message: "Le code contient 6 chiffres.",
    });
    expect((await db.select().from(codesConnexion))[0].tentatives).toBe(0);
    expect(await entrerEspaceCloves(`  ${EMAIL.toUpperCase()} `, `${code.slice(0, 3)} ${code.slice(3)}`)).toEqual({ ok: true });
    expect((await db.select().from(clovesSessions))[0].email).toBe(EMAIL);
  });
});

// ---------- Cookie clans_cloves et session ----------

describe("cookie clans_cloves et session", () => {
  it("cookie httpOnly, lax, limité à /cloves, 30 jours comme la session ; le jeton n'est jamais stocké en clair", async () => {
    const p = await inscrit();
    expect(await connexionCloves(" AWA@Example.com ", await demanderCode())).toBe(true);
    const cookie = pot.get("clans_cloves")!;
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/cloves", secure: false });
    expect(CHEMIN_COOKIE_CLOVES).toBe("/cloves");
    const [session] = await db.select().from(clovesSessions);
    expect(session.email).toBe(EMAIL);
    expect(session.id).toBe(empreinteJeton(cookie.valeur));
    expect(session.id).not.toContain(cookie.valeur);
    expect(cookie.valeur.length).toBeGreaterThanOrEqual(40);
    expect((cookie.options.expires as Date).getTime()).toBe(session.expireLe.getTime());
    const joursRestants = (session.expireLe.getTime() - Date.now()) / 86_400_000;
    expect(joursRestants).toBeGreaterThan(29.99);
    expect(joursRestants).toBeLessThanOrEqual(30);
    expect((await participantConnecte())?.id).toBe(p.id);
  });

  it("deux connexions : deux jetons différents, chacun sa session", async () => {
    await inscrit();
    await entrerParCode();
    const premier = pot.get("clans_cloves")!.valeur;
    await entrerParCode();
    expect(pot.get("clans_cloves")!.valeur).not.toBe(premier);
    expect(await db.select().from(clovesSessions)).toHaveLength(2);
  });

  it("cookie forgé (empreinte lue en base, jeton inventé, vide) : personne", async () => {
    await inscrit();
    await sessionCloves(EMAIL, "vrai-jeton");
    expect(await participantConnecte()).not.toBeNull();
    for (const faux of [empreinteJeton("vrai-jeton"), "vrai-jeton ", "VRAI-JETON", "jeton-invente", ""]) {
      pot.set("clans_cloves", { valeur: faux, options: {} });
      expect(await participantConnecte()).toBeNull();
    }
  });

  it("session à 3 secondes de son expiration : valable ; expirée depuis 1 ms : personne", async () => {
    await inscrit();
    await sessionCloves(EMAIL, "jeton-a", dans(3000));
    expect(await participantConnecte()).not.toBeNull();
    await db.update(clovesSessions).set({ expireLe: dans(-1) });
    expect(await participantConnecte()).toBeNull();
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/connexion");
  });

  it("la session suit l'inscription : annulée après la connexion, plus d'espace ni de paiement", async () => {
    const p = await inscrit({ statut: "valide" });
    await entrerParCode();
    expect((await participantConnecte())?.id).toBe(p.id);
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: new Date() }).where(eq(clovesParticipants.id, p.id));
    expect(await participantConnecte()).toBeNull();
    await expect(enTete()).rejects.toThrow("redirect:/cloves/connexion");
    await expect(accueil()).rejects.toThrow("redirect:/cloves/connexion");
    const reponse = await payer();
    expect(reponse.status).toBe(401);
    expect(creerPayin).not.toHaveBeenCalled();
    expect(await db.select().from(clovesPaiements)).toHaveLength(0);
  });

  it("paiement : toujours pour l'inscription de la session, jamais pour un participant désigné dans la requête", async () => {
    const moi = await inscrit({ statut: "valide" });
    const autre = await inscrit({ statut: "valide", email: "fatou@example.com", genre: "homme" });
    await entrerParCode();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const corps = { ...moyen, participantId: autre.id, participant_id: autre.id, email: autre.email };
    const reponse = await lancerPaiement(
      new Request("http://localhost/cloves/api/paiement", { method: "POST", body: JSON.stringify(corps) }),
    );
    expect(reponse.status).toBe(200);
    const paiements = await db.select().from(clovesPaiements);
    expect(paiements.map((p) => p.participantId)).toEqual([moi.id]);
    expect(vi.mocked(creerPayin).mock.calls[0][0].metadata).toMatchObject({ participant_id: moi.id });
  });

  it("une session ouverte pour une adresse ne donne jamais l'inscription d'une autre adresse", async () => {
    await inscrit();
    const autre = await inscrit({ email: "fatou@example.com", genre: "homme" });
    await sessionCloves("fatou@example.com");
    expect((await participantConnecte())?.id).toBe(autre.id);
    // Session d'une adresse sans inscription : personne (jamais « n'importe quelle inscription »).
    await db.update(clovesSessions).set({ email: "personne@example.com" });
    expect(await participantConnecte()).toBeNull();
    await db.update(clovesSessions).set({ email: "" });
    expect(await participantConnecte()).toBeNull();
  });
});

// ---------- Déconnexion ----------

describe("déconnexion", () => {
  it("le jeton copié avant la déconnexion ne sert plus ensuite", async () => {
    await inscrit();
    await entrerParCode();
    const jeton = pot.get("clans_cloves")!.valeur;
    await fermerSessionCloves();
    expect(suppressions).toContainEqual({ name: "clans_cloves", path: "/cloves" });
    pot.set("clans_cloves", { valeur: jeton, options: {} });
    expect(await participantConnecte()).toBeNull();
  });

  it("« Se déconnecter » ferme la session CLOVES et la session membre (base et cookies), vers une page non suivie", async () => {
    const membre = await creerMembre(db, { email: "moussa@example.com" });
    await inscrit({ email: "moussa@example.com", membreId: membre.id });
    await sessionMembre(membre.id);
    await sessionCloves("moussa@example.com");
    expect(await participantConnecte()).not.toBeNull();

    await expect(deconnexionCloves()).rejects.toThrow("redirect:/cloves/connexion");
    expect(estPageSuivie("/cloves/connexion")).toBe(false);
    expect(await db.select().from(clovesSessions)).toHaveLength(0);
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(pot.size).toBe(0);
    expect(suppressions).toContainEqual({ name: "clans_cloves", path: "/cloves" });
    expect(await participantConnecte()).toBeNull();
  });

  it("sans session : la déconnexion ne plante pas", async () => {
    await expect(deconnexionCloves()).rejects.toThrow("redirect:/cloves/connexion");
  });

  it("ne ferme que la session de ce navigateur : celle d'une autre personne reste ouverte", async () => {
    await inscrit();
    await inscrit({ email: "fatou@example.com", genre: "homme" });
    await db.insert(clovesSessions).values({ id: empreinteJeton("jeton-fatou"), email: "fatou@example.com", expireLe: jours(1) });
    await sessionCloves(EMAIL, "jeton-awa");
    await fermerSessionCloves();
    expect((await db.select().from(clovesSessions)).map((s) => s.email)).toEqual(["fatou@example.com"]);
  });
});

// ---------- Session membre CLANS ----------

describe("session membre CLANS", () => {
  // Revue de sécurité (27/12/2026) : l'adresse d'une fiche membre n'est pas vérifiée (une adhésion peut être payée
  // avec l'email d'un autre) et le rattachement au paiement se fait aussi par le seul téléphone. La session membre
  // n'ouvre donc que l'inscription faite par elle (Bon plan, inscritParMembreId) ; les autres s'ouvrent par le code
  // envoyé à leur adresse. Remplace l'ancienne attente « rattachée à sa fiche ou faite avant son adhésion avec le
  // même email ».
  it("membre actif : seule son inscription faite depuis son espace membre s'ouvre par sa session", async () => {
    const membre = await creerMembre(db, { email: "Moussa@Example.com" });
    const avant = await inscrit({ email: "moussa@example.com", membreId: null });
    await sessionMembre(membre.id);
    expect(await participantConnecte()).toBeNull();
    // Rattachée à sa fiche au paiement (même email ou même téléphone) : toujours par le code seulement.
    await db.update(clovesParticipants).set({ membreId: membre.id });
    expect(await participantConnecte()).toBeNull();
    // Faite depuis son espace membre (Bon plan) : sa session l'ouvre, même sous une autre adresse.
    await db.update(clovesParticipants).set({ email: "autre@example.com", inscritParMembreId: membre.id });
    expect((await participantConnecte())?.id).toBe(avant.id);
  });

  it("membre suspendu : sa session membre n'ouvre plus l'espace, mais le code par email, oui", async () => {
    const membre = await creerMembre(db, { email: "moussa@example.com", statut: "suspendu" });
    const p = await inscrit({ email: "moussa@example.com", membreId: membre.id });
    await sessionMembre(membre.id);
    expect(await participantConnecte()).toBeNull();
    await entrerParCode("moussa@example.com");
    expect((await participantConnecte())?.id).toBe(p.id);
  });

  it("session membre expirée : personne", async () => {
    const membre = await creerMembre(db, { email: "moussa@example.com" });
    await inscrit({ email: "moussa@example.com", membreId: membre.id });
    await sessionMembre(membre.id, dans(-1));
    expect(await participantConnecte()).toBeNull();
  });

  it("membre sans inscription : jamais celle d'un autre participant, même de mêmes prénom et nom", async () => {
    const membre = await creerMembre(db, { email: "moussa@example.com", prenom: "Awa", nom: "Koné" });
    await inscrit({ email: "awa.kone@example.com" }); // même prénom et nom que le membre, autre personne
    await sessionMembre(membre.id);
    expect(await participantConnecte()).toBeNull();
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/connexion");
    expect(await dejaConnecte()).toBeNull();
  });

  // Le rattachement à la fiche (membreId) se fait au lancement du paiement si le TÉLÉPHONE du participant est
  // celui d'un membre actif, sans aucune vérification que c'est la même personne ; or la session membre ouvre
  // ensuite l'espace de toute inscription rattachée. Un membre qui a adhéré avec le numéro WhatsApp d'une
  // personne (connu de son entourage, saisi par erreur, ou numéro partagé) après l'inscription de celle-ci
  // entre dans son espace CLOVES : son CLV (anonymat rompu), puis ses profils, matchs et conversations, et peut
  // agir à sa place. La personne paie en prime le tarif membre.
  it("BUG : un membre n'entre pas dans l'espace d'une autre personne inscrite avec son numéro", async () => {
    const awa = await inscrit({ statut: "valide", membreId: null, telephone: "2250707070707" });
    const moussa = await creerMembre(db, { email: "moussa@example.com", telephone: "2250707070707" });
    await enregistrerPaiementCloves(awa.id, {
      reference: "CLANS-CLV-T1",
      operateur: "orange",
      pays: "CI",
      telephoneDebite: "2250101010101",
    });
    await sessionMembre(moussa.id);
    expect(await participantConnecte()).toBeNull();
  });
});

// ---------- Participants non confirmés ou sortis de l'aventure ----------

describe("participant non confirmé qui entre dans l'espace", () => {
  it.each([
    ["en_attente", "Profil en cours de validation", "Ton profil est en cours de validation par l’équipe."],
    ["valide", "Profil validé · participation à régler", "Régler ma participation"],
  ] as const)("%s : entre par le code, voit son statut, sans identifiant ni lieu", async (statut, pastille, consigne) => {
    await inscrit({ statut });
    await entrerParCode();
    const html = texte(await enTete());
    expect(html).toContain(pastille);
    expect(html).not.toContain("CLV-");
    const page = texte(await accueil());
    expect(page).toContain(consigne);
    expect(page).not.toContain("Jardin secret");
    expect(page).not.toContain("Ta participation est confirmée");
  });

  it("exclu : entre, « Participation interrompue », ni lieu, ni paiement possible", async () => {
    const p = await inscrit({ statut: "exclu", identifiant: "CLV-951" });
    await entrerParCode();
    const html = texte(await enTete());
    expect(html).toContain("Participation interrompue");
    expect(html).toContain("CLV-951");
    const page = texte(await accueil());
    expect(page).not.toContain("Jardin secret");
    expect(page).not.toContain("Régler ma participation");
    expect(page).not.toContain("Ta participation est confirmée");
    const reponse = await payer();
    expect(reponse.status).toBe(409);
    expect(await reponse.json()).toEqual({ statut: "error", message: "Cette inscription ne peut plus être réglée." });
    expect(creerPayin).not.toHaveBeenCalled();
    expect((await participantConnecte())?.id).toBe(p.id);
  });

  it.each(["refuse", "annule"] as const)(
    "%s : ni code, ni session, ni espace ; la page de connexion reste affichée",
    async (statut) => {
      await inscrit({ statut });
      expect(await envoyerCodeCloves(EMAIL)).toEqual({ ok: true });
      expect(envoyerNotification).not.toHaveBeenCalled();
      // Même avec un code valable (émis à la main), aucune session ne s'ouvre.
      const emission = await emettreCode(`cloves:${EMAIL}`);
      expect(await connexionCloves(EMAIL, emission.ok ? emission.code : "")).toBe(false);
      // Session ouverte avant la décision de l'équipe : plus rien.
      await sessionCloves(EMAIL);
      expect(await participantConnecte()).toBeNull();
      await expect(enTete()).rejects.toThrow("redirect:/cloves/connexion");
      await expect(accueil()).rejects.toThrow("redirect:/cloves/connexion");
      expect(await dejaConnecte()).toBeNull();
      expect((await payer()).status).toBe(401);
    },
  );

  it("inscription refusée sur la nouvelle édition, confirmée sur l'ancienne : c'est l'ancienne qui s'ouvre", async () => {
    const ancienne = await creerEditionCloves(db, { statut: "archivee" });
    const passee = await inscrit({ creeLe: new Date("2026-01-01T00:00:00Z") }, ancienne.id);
    await inscrit({ statut: "refuse" });
    await entrerParCode();
    expect(await participantConnecte()).toMatchObject({ id: passee.id, edition: { id: ancienne.id } });
  });

  it("participant déjà connecté qui revient sur /cloves/connexion : renvoyé vers son espace (page non suivie)", async () => {
    await inscrit({ statut: "en_attente" });
    await entrerParCode();
    await expect(dejaConnecte()).rejects.toThrow("redirect:/cloves/espace");
    expect(estPageSuivie("/cloves/espace")).toBe(false);
  });

  it("?suite= (lien d'un email vers un onglet) : déjà connecté, directement vers cette page de l'espace, jamais ailleurs", async () => {
    await inscrit({ statut: "en_attente" });
    await entrerParCode();
    await expect(dejaConnecte("/cloves/espace/matchs/CLV-001")).rejects.toThrow("redirect:/cloves/espace/matchs/CLV-001");
    for (const ailleurs of ["/admin", "//exemple-malveillant.test", "/\\exemple-malveillant.test", "/cloves/espaces"]) {
      await expect(dejaConnecte(ailleurs), ailleurs).rejects.toThrow(/redirect:\/cloves\/espace$/);
    }
  });
});

// ---------- Édition archivée ----------

describe("édition archivée", () => {
  // Rendez-vous passé depuis 20 jours : l'espace reste consultable 30 jours après (phase 5), puis renvoie vers
  // « Cette édition est terminée ».
  const passee = {
    statut: "archivee" as const,
    inscriptionsFermeesLe: jours(-60),
    selectionOuverteLe: jours(-55),
    matchsRevelesLe: jours(-45),
    choixFinalOuvertLe: jours(-40),
    choixFinalFermeLe: jours(-37),
    rendezVousLe: jours(-20),
  };

  it("confirmé d'une édition archivée : entre par le code, aventure terminée, aucun paiement proposé", async () => {
    await viderBase(db);
    edition = await creerEditionCloves(db, passee);
    await inscrit({ identifiant: "CLV-952" });
    await entrerParCode();
    const page = texte(await accueil());
    expect(page).toContain("Phase en cours : <strong class=\"text-sable\">Aventure terminée</strong>");
    expect(page).not.toContain("Régler ma participation");
    expect(texte(await enTete())).toContain("CLV-952");
  });

  it("validé d'une édition archivée : paiements clos à l'écran et refusés par la route", async () => {
    await viderBase(db);
    edition = await creerEditionCloves(db, passee);
    await inscrit({ statut: "valide" });
    await entrerParCode();
    const arbre = await accueil();
    expect(texte(arbre)).toContain("Les paiements sont clos pour cette édition.");
    expect(elements(arbre).some((e) => e.type === PaiementCloves)).toBe(false);
    const reponse = await payer();
    expect(reponse.status).toBe(409);
    expect(await reponse.json()).toEqual({ statut: "error", message: "Les paiements sont clos pour cette édition." });
    expect(creerPayin).not.toHaveBeenCalled();
  });

  // Une édition peut être archivée avant sa sélection (publication d'une autre édition). Ses participants
  // validés lisent alors à la fois « Phase en cours : Aventure terminée » et « Les paiements sont clos »,
  // et « Profil validé · participation à régler » dans l'en-tête avec l'étape « Paiement » marquée « En cours »
  // (avant une date à venir) : la progression ne tient compte que des dates, pas du statut de l'édition.
  it("BUG mineur : édition archivée avant sa sélection : rien n'est « en cours » ni « à régler »", async () => {
    await db.update(clovesEditions).set({ statut: "archivee" }).where(eq(clovesEditions.id, edition.id));
    await inscrit({ statut: "valide" });
    await entrerParCode();
    const page = texte(await accueil());
    expect(page).toContain("Aventure terminée");
    expect(page).toContain("Les paiements sont clos pour cette édition.");
    expect(page).not.toContain(">En cours<");
    expect(texte(await enTete())).not.toContain("participation à régler");
  });
});

// ---------- Anonymat : aucune donnée d'un autre participant ----------

describe("anonymat des pages de l'espace", () => {
  /** Autres participants de l'édition, aux données reconnaissables, avec un paiement en attente. */
  async function autresParticipants() {
    const autres = [
      await creerParticipantCloves(db, edition.id, {
        prenom: "Bérénice", nom: "Ouattara", email: "berenice.ouattara@example.com",
        telephone: "2250102030405", identifiant: "CLV-971",
      }),
      await creerParticipantCloves(db, edition.id, {
        prenom: "Kouadio", nom: "Yaobli", email: "kouadio.yaobli@example.com", genre: "homme",
        telephone: "2250506070809", identifiant: "CLV-982",
      }),
      await creerParticipantCloves(db, edition.id, {
        prenom: "Mariamou", nom: "Traorélé", email: "mariamou.traorele@example.com",
        telephone: "2250304050607", statut: "valide", identifiant: null, confirmeLe: null,
      }),
      await creerParticipantCloves(db, edition.id, {
        prenom: "Sergio", nom: "Bambara", email: "sergio.bambara@example.com", genre: "homme",
        telephone: "2250908070605", statut: "en_attente", identifiant: null, confirmeLe: null,
      }),
    ];
    await db.insert(clovesPaiements).values({
      reference: "CLANS-CLV-AUTRE1-XYZ", participantId: autres[2].id, editionId: edition.id, montant: 25_000,
      tarif: "non_membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "2250304050607",
    });
    return autres
      .flatMap((a) => [a.prenom, a.nom, a.email, a.telephone, ...(a.identifiant ? [a.identifiant] : [])])
      .concat("CLANS-CLV-AUTRE1");
  }

  it.each(["en_attente", "valide", "confirme", "exclu"] as const satisfies readonly StatutParticipant[])(
    "%s : en-tête, accueil et données envoyées au navigateur sans rien des autres ni ses propres coordonnées",
    async (statut) => {
      const interdits = await autresParticipants();
      const moi = await inscrit({
        statut, prenom: "Zélie", nom: "Gnaorébi", email: "zelie.gnaorebi@example.com", telephone: "2250999888777",
        ...(statut === "confirme" || statut === "exclu" ? { identifiant: "CLV-964" } : {}),
      });
      await entrerParCode("zelie.gnaorebi@example.com");
      // Retour de Wave avec la référence d'un autre : ignoré.
      const arbres = [await enTete(), await accueil({ paiement: "retour", ref: "CLANS-CLV-AUTRE1-XYZ" })];
      const envoye = arbres.map((a) => `${texte(a)}\n${proprietesClient(a)}`).join("\n");
      for (const donnee of [...interdits, moi.nom, moi.email, moi.telephone]) expect(envoye).not.toContain(donnee);
      if (statut === "confirme" || statut === "exclu") expect(envoye).toContain("CLV-964");
    },
  );
});

// ---------- Mesure d'audience ----------

describe("pixel Meta et GTM", () => {
  it("non suivis : l'espace (toutes ses pages) et la connexion CLOVES ; suivis : la page publique et l'inscription", () => {
    for (const chemin of [
      "/cloves/espace",
      "/cloves/espace/",
      "/cloves/espace/profils",
      "/cloves/espace/matchs/CLV-001",
      "/cloves/connexion",
      "/cloves/connexion/",
    ]) {
      expect(estPageSuivie(chemin), chemin).toBe(false);
    }
    for (const chemin of ["/cloves", "/cloves/inscription", "/cloves/espaces", "/cloves/connexions", "/", "/connexion"]) {
      expect(estPageSuivie(chemin), chemin).toBe(true);
    }
  });

  it("arrivée directe sur l'espace ou la connexion : ni pixel ni GTM rendus ; sur /cloves : rendus", () => {
    for (const chemin of ["/cloves/espace", "/cloves/espace/matchs", "/cloves/connexion"]) {
      base.chemin = chemin;
      expect(renderToStaticMarkup(createElement(FacebookPixel)), chemin).toBe("");
      expect(renderToStaticMarkup(createElement(GoogleTagManager)), chemin).toBe("");
    }
    base.chemin = "/cloves";
    expect(renderToStaticMarkup(createElement(FacebookPixel))).toContain("facebook.com/tr");
    expect(renderToStaticMarkup(createElement(GoogleTagManager))).toContain("googletagmanager.com");
  });

  it("depuis l'espace et la connexion, les liens vers des pages suivies rechargent la page (<a>, jamais Link)", async () => {
    const membre = await creerMembre(db);
    await inscrit({ membreId: membre.id });
    await entrerParCode();
    const liensDoux = (arbre: ReactNode) =>
      elements(arbre)
        .filter((e) => e.type === Link && estPageSuivie(String(e.props.href)))
        .map((e) => String(e.props.href));
    const enTeteMembre = await enTete();
    expect(liensDoux(enTeteMembre)).toEqual([]);
    expect(texte(enTeteMembre)).toMatch(/<a[^>]*href="\/espace-membre\/bon-plan"/);
    expect(liensDoux(await accueil())).toEqual([]);
    const connexion = pageConnexion();
    expect(liensDoux(connexion)).toEqual([]);
    expect(elements(connexion).filter((e) => e.type === "a").map((e) => e.props.href)).toEqual([
      "/connexion?suite=/cloves/espace",
      "/cloves",
    ]);
  });
});

// ---------- En-tête et onglets selon la phase ----------

describe("en-tête et onglets selon la phase", () => {
  const calendriers = {
    inscriptions: {},
    validation: {
      inscriptionsFermeesLe: jours(-1), selectionOuverteLe: jours(4), matchsRevelesLe: jours(10),
      choixFinalOuvertLe: jours(15), choixFinalFermeLe: jours(18), rendezVousLe: jours(25),
    },
    selection: {
      inscriptionsFermeesLe: jours(-6), selectionOuverteLe: jours(-1), matchsRevelesLe: jours(10),
      choixFinalOuvertLe: jours(15), choixFinalFermeLe: jours(18), rendezVousLe: jours(25),
    },
    echanges: {
      inscriptionsFermeesLe: jours(-16), selectionOuverteLe: jours(-11), matchsRevelesLe: jours(-1),
      choixFinalOuvertLe: jours(4), choixFinalFermeLe: jours(7), rendezVousLe: jours(14),
    },
    choix_final: {
      inscriptionsFermeesLe: jours(-21), selectionOuverteLe: jours(-16), matchsRevelesLe: jours(-6),
      choixFinalOuvertLe: jours(-1), choixFinalFermeLe: jours(2), rendezVousLe: jours(9),
    },
    rendez_vous: {
      inscriptionsFermeesLe: jours(-30), selectionOuverteLe: jours(-25), matchsRevelesLe: jours(-15),
      choixFinalOuvertLe: jours(-10), choixFinalFermeLe: jours(-7), rendezVousLe: dans(-3_600_000),
      finLe: dans(3_600_000),
    },
    terminee: {
      inscriptionsFermeesLe: jours(-40), selectionOuverteLe: jours(-35), matchsRevelesLe: jours(-25),
      choixFinalOuvertLe: jours(-20), choixFinalFermeLe: jours(-17), rendezVousLe: jours(-10),
    },
  } satisfies Record<string, Partial<typeof clovesEditions.$inferInsert>>;

  it.each(Object.keys(calendriers) as (keyof typeof calendriers)[])(
    "phase %s : bandeau, identifiant, Accueil, Profils, Matchs et Final ouverts au confirmé",
    async (phase) => {
      await viderBase(db);
      edition = await creerEditionCloves(db, calendriers[phase]);
      expect(phaseEdition(edition, new Date())).toBe(phase);
      await inscrit({ identifiant: "CLV-953" });
      await entrerParCode();
      const html = texte(await enTete());
      expect(html).toContain("CLOVES · Mon aventure personnelle");
      expect(html).toContain("CLV-953");
      expect(html).toContain("Participation confirmée");
      expect(html).toMatch(/<a(?=[^>]*href="\/cloves\/espace")(?=[^>]*aria-current="page")[^>]*>Accueil<\/a>/);
      for (const page of ["profils", "matchs", "final"]) expect(html).toContain(`href="/cloves/espace/${page}"`);
      expect(html).not.toMatch(/<span[^>]*aria-disabled="true"[^>]*>Final<\/span>/);
      expect(texte(await accueil())).toContain(
        `Phase en cours : <strong class="text-sable">${LIBELLES_PHASE[phase]}</strong>`,
      );
    },
  );

  it("onglet actif : Accueil sur sa seule page, Matchs aussi sur une conversation, aucun sur une adresse voisine", () => {
    const onglets = ["espace", "espace/profils", "espace/matchs", "espace/final"].map((fin) => ({
      libelle: fin, href: `/cloves/${fin}`, disponible: true, raison: "",
    }));
    const actifs = (chemin: string) => {
      base.chemin = chemin;
      const html = renderToStaticMarkup(createElement(OngletsCloves, { onglets }));
      return [...html.matchAll(/<a\b[^>]*>/g)]
        .filter(([balise]) => balise.includes('aria-current="page"'))
        .map(([balise]) => /href="([^"]+)"/.exec(balise)![1]);
    };
    expect(actifs("/cloves/espace")).toEqual(["/cloves/espace"]);
    expect(actifs("/cloves/espace/matchs")).toEqual(["/cloves/espace/matchs"]);
    expect(actifs("/cloves/espace/matchs/CLV-001")).toEqual(["/cloves/espace/matchs"]);
    expect(actifs("/cloves/espace/profilsx")).toEqual([]);
    expect(actifs("/cloves/espaces")).toEqual([]);
  });
});

// ---------- Cookie en production ----------

describe("cookie en production", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("le cookie clans_cloves n'est envoyé qu'en HTTPS (secure) en production", async () => {
    await inscrit();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "secret-de-test-production");
    vi.resetModules();
    const authProduction = await import("@/lib/auth");
    const sessionsProduction = await import("@/lib/cloves/sessions");
    const emission = await authProduction.emettreCode(`cloves:${EMAIL}`);
    expect(await sessionsProduction.connexionCloves(EMAIL, emission.ok ? emission.code : "")).toBe(true);
    expect(pot.get("clans_cloves")!.options).toMatchObject({ secure: true, httpOnly: true, path: "/cloves" });
  });
});
