// Tests adverses de la phase 2 de CLOVES : administration des paiements et cloisonnement (droits côté serveur,
// jamais de lien CLV ↔ identité dans l'admin hors paiement à rembourser), emails « Participation confirmée » et
// « annulée », statistiques du tableau de bord après de vrais paiements, tâche périodique cloves-phases.
// Les tests marqués ÉCART ou MANQUE échouent : ils décrivent un comportement à corriger (voir leur commentaire).
import { eq } from "drizzle-orm";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { empreinteJeton } from "@/lib/auth";
import type { EditionCloves } from "@/lib/cloves/editions";
import {
  administrateurs,
  clovesEditions,
  clovesPaiements,
  clovesParticipants,
  clovesSessions,
  clovesTachesFaites,
  sessions,
  sessionsAdmin,
} from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL ; cookies de la requête simulés.
const base = vi.hoisted(() => ({ db: undefined as unknown, cookies: {} as Record<string, string> }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (base.cookies[nom] ? { name: nom, value: base.cookies[nom] } : undefined),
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
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi des e-mails, Meta et envoi d'e-mails : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
// Premières lectures des pages de l'admin : espionnées pour prouver qu'elles n'ont pas lieu sans session.
vi.mock("@/lib/cloves/editions", async (importOriginal) => {
  const reel = await importOriginal<typeof import("@/lib/cloves/editions")>();
  return { ...reel, listeEditions: vi.fn(reel.listeEditions) };
});
vi.mock("@/lib/cloves/paiements", async (importOriginal) => {
  const reel = await importOriginal<typeof import("@/lib/cloves/paiements")>();
  return { ...reel, listePaiementsCloves: vi.fn(reel.listePaiementsCloves) };
});
// pg-boss simulé : files créées, planifications et travailleurs enregistrés par demarrerTravailleurs.
const fileBoss = vi.hoisted(() => ({
  files: [] as string[],
  planifications: [] as [string, string][],
  travailleurs: new Map<string, (taches: unknown[]) => Promise<unknown>>(),
}));
vi.mock("pg-boss", () => ({
  PgBoss: class {
    on() {}
    async start() {}
    async createQueue(nom: string) {
      fileBoss.files.push(nom);
    }
    async schedule(nom: string, cron: string) {
      fileBoss.planifications.push([nom, cron]);
    }
    async work(nom: string, travailleur: (taches: unknown[]) => Promise<unknown>) {
      fileBoss.travailleurs.set(nom, travailleur);
    }
    async send() {}
  },
}));

const { programmerNotification } = await import("@/lib/jobs");
const { signalerAMeta } = await import("@/lib/meta-conversions");
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const { formaterDateHeure } = await import("@/lib/membres");
const { urlSite } = await import("@/lib/env");
const { listeEditions } = await import("@/lib/cloves/editions");
const { confirmerPaiementCloves, enregistrerPaiementCloves, listePaiementsCloves } = await import(
  "@/lib/cloves/paiements"
);
const { listeInscriptions } = await import("@/lib/cloves/participants");
const { statistiquesEdition } = await import("@/lib/cloves/statistiques");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const actionsCloves = await import("@/app/admin/(gestion)/cloves/actions");
const { default: TableauDeBordCloves } = await import("@/app/admin/(gestion)/cloves/page");
const { default: InscriptionsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/inscriptions/page");
const { default: PaiementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/paiements/page");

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
  vi.mocked(programmerNotification).mockReset();
  vi.mocked(signalerAMeta).mockReset();
  vi.mocked(envoyerEmail).mockReset();
});

// ---------- Aides ----------

const JOUR = 86_400_000;
const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const dansJours = (jours: number) => new Date(Date.now() + jours * JOUR);

let numero = 0;
/** Lance un vrai paiement (enregistrerPaiementCloves) pour ce participant ; renvoie sa référence. */
async function lancer(participantId: string) {
  numero += 1;
  const reference = `CLANS-CLV-ADV3-${numero}`;
  await enregistrerPaiementCloves(participantId, {
    reference,
    operateur: "orange",
    pays: "CI",
    telephoneDebite: "2250101010101",
  });
  return reference;
}
/** Paiement inséré directement (réussi, tarif non-membre, sauf indication contraire). */
const paiementDirect = (
  participantId: string,
  editionId: number,
  valeurs: Partial<typeof clovesPaiements.$inferInsert> = {},
) => {
  numero += 1;
  return db.insert(clovesPaiements).values({
    reference: `CLANS-CLV-DIRECT-${numero}`,
    participantId,
    editionId,
    montant: 25000,
    tarif: "non_membre",
    devise: "XOF",
    operateur: "orange",
    pays: "CI",
    telephoneDebite: "2250101010101",
    statut: "reussi",
    ...valeurs,
  });
};
/** Paiement lancé il y a `minutes` minutes (réservation de 15 minutes échue au-delà). */
const vieillir = (reference: string, minutes: number) =>
  db.update(clovesPaiements).set({ creeLe: ilYA(minutes) }).where(eq(clovesPaiements.reference, reference));
/** Participante validée par l'équipe, pas encore payée (donc sans identifiant). */
const valide = (editionId: number, valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}) =>
  creerParticipantCloves(db, editionId, { statut: "valide", identifiant: null, confirmeLe: null, ...valeurs });
const participantDe = async (id: string) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];
const paiementDe = async (reference: string) =>
  (await db.select().from(clovesPaiements).where(eq(clovesPaiements.reference, reference)))[0];
/** Une minute après l'ouverture de la sélection de l'édition. */
const apres = (edition: EditionCloves) => new Date(edition.selectionOuverteLe.getTime() + 60_000);
/** Édition dont seule la sélection (et la clôture des inscriptions) est passée. */
const editionEchue = (valeurs: Partial<typeof clovesEditions.$inferInsert> = {}) =>
  creerEditionCloves(db, {
    inscriptionsFermeesLe: new Date(Date.now() - 2 * JOUR),
    selectionOuverteLe: new Date(Date.now() - JOUR),
    ...valeurs,
  });
/** Notifications programmées (premier argument de chaque appel). */
const envois = () => vi.mocked(programmerNotification).mock.calls.map(([tache]) => tache);
/** Console d'erreur réduite au silence (paiements à rembourser, tâches en échec : journalisés exprès). */
const silence = () => vi.spyOn(console, "error").mockImplementation(() => {});

/** Session admin valide en base, et son cookie envoyé avec la requête. */
async function connecterAdmin(valeurs: Partial<typeof administrateurs.$inferInsert> = {}) {
  const [admin] = await db
    .insert(administrateurs)
    .values({ email: `admin${++numero}@example.com`, prenom: "Ama", ...valeurs })
    .returning();
  const jeton = `jeton-admin-${admin.id}`;
  await db.insert(sessionsAdmin).values({
    id: empreinteJeton(jeton),
    adminId: admin.id,
    expireLe: dansJours(1),
  });
  base.cookies.clans_admin = jeton;
  return { admin, jeton };
}

/**
 * Exécute le composant que la page place sous <Suspense> (celui qu'une navigation exécute) et en donne le
 * HTML. redirect() lève NEXT_REDIRECT, dont le digest porte la cible.
 */
async function rendreContenu(page: ReactNode) {
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Contenu = contenu.type as (props: unknown) => Promise<ReactNode>;
  return renderToStaticMarkup(await Contenu(contenu.props));
}
const versConnexion = { digest: expect.stringContaining(";/admin/connexion;") };
const parametres = (valeurs: Record<string, string>) => ({
  params: Promise.resolve({}),
  searchParams: Promise.resolve(valeurs),
});
const pagePaiements = (valeurs: Record<string, string> = {}) =>
  rendreContenu(PaiementsClovesAdmin(parametres(valeurs)));
const pageInscriptions = (valeurs: Record<string, string> = {}) =>
  rendreContenu(InscriptionsClovesAdmin(parametres(valeurs)));
const tableau = (valeurs: Record<string, string> = {}) => rendreContenu(TableauDeBordCloves(parametres(valeurs)));
/** Tuile du tableau de bord : valeur puis libellé. */
const tuile = (valeur: string, libelle: string) =>
  new RegExp(`>${valeur.replace(/[/]/g, "\\/")}</p><p[^>]*>${libelle}<`);

type ActionAdmin = (etat: null, formulaire: FormData) => Promise<unknown>;
/** Toutes les Server Functions de l'administration CLOVES (le module « use server » n'exporte qu'elles). */
const serverFunctions = (): [string, ActionAdmin][] =>
  Object.entries(actionsCloves).flatMap(([nom, action]) =>
    typeof action === "function" ? [[nom, action as ActionAdmin] as [string, ActionAdmin]] : [],
  );

// ---------- Droits côté serveur ----------

describe("gestion des paiements : droits vérifiés côté serveur", () => {
  it("compte d'administration désactivé, session encore valide : renvoyé vers la connexion, rien n'est lu", async () => {
    const e = await creerEditionCloves(db);
    await paiementDirect((await creerParticipantCloves(db, e.id)).id, e.id);
    await connecterAdmin({ actif: false });
    await expect(pagePaiements()).rejects.toMatchObject(versConnexion);
    await expect(tableau()).rejects.toMatchObject(versConnexion);
    await expect(pageInscriptions()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
    expect(listePaiementsCloves).not.toHaveBeenCalled();
  });

  it("jeton d'une session membre ou CLOVES (ou l'empreinte d'une session admin) : jamais une session admin", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id);
    await paiementDirect(p.id, e.id);
    const membre = await creerMembre(db);
    await db.insert(sessions).values({ id: empreinteJeton("jeton-membre"), membreId: membre.id, expireLe: dansJours(1) });
    await db.insert(clovesSessions).values({ id: empreinteJeton("jeton-cloves"), email: p.email, expireLe: dansJours(1) });
    const { jeton } = await connecterAdmin();
    for (const faux of ["jeton-membre", "jeton-cloves", empreinteJeton(jeton), "", "jeton-admin-inconnu"]) {
      base.cookies = { clans_admin: faux, clans_session: faux, clans_cloves: faux };
      await expect(pagePaiements(), faux).rejects.toMatchObject(versConnexion);
    }
    expect(listePaiementsCloves).not.toHaveBeenCalled();
  });

  it("rôle « admin » (pas super admin) : la rubrique lui est ouverte, comme le reste de l'admin (spec 5.8)", async () => {
    const e = await creerEditionCloves(db);
    await paiementDirect((await creerParticipantCloves(db, e.id, { prenom: "Awa", nom: "Koné" })).id, e.id);
    await connecterAdmin({ role: "admin" });
    const html = await pagePaiements();
    expect(html).toContain("CLOVES — paiements");
    expect(html).toContain("Awa Koné");
  });

  it("toutes les Server Functions CLOVES de l'admin refusent sans session, avec un compte désactivé ou un cookie CLOVES", async () => {
    const e = await creerEditionCloves(db, { statut: "brouillon", titre: "Avant" });
    const paye = await creerParticipantCloves(db, e.id);
    const enAttente = await creerParticipantCloves(db, e.id, { statut: "en_attente", identifiant: null, genre: "homme" });
    await db.insert(clovesSessions).values({ id: empreinteJeton("jeton-cloves"), email: paye.email, expireLe: dansJours(1) });
    const formulaire = new FormData();
    formulaire.set("id", String(e.id));
    formulaire.set("participantId", paye.id);
    formulaire.set("titre", "Piratée");
    expect(serverFunctions().length).toBeGreaterThan(0);

    const tentatives: Array<() => Promise<unknown>> = [
      async () => (base.cookies = {}),
      async () => {
        base.cookies = {};
        await connecterAdmin({ actif: false });
      },
      async () => (base.cookies = { clans_cloves: "jeton-cloves", clans_admin: "jeton-cloves" }),
    ];
    for (const preparer of tentatives) {
      await preparer();
      for (const [nom, action] of serverFunctions()) {
        formulaire.set("participantId", nom.includes("Valider") || nom.includes("Refuser") ? enAttente.id : paye.id);
        await expect(action(null, formulaire), nom).rejects.toThrow("Accès réservé à l'administration CLANS.");
      }
    }
    expect((await participantDe(paye.id)).statut).toBe("confirme");
    expect((await participantDe(enAttente.id)).statut).toBe("en_attente");
    expect((await db.select().from(clovesEditions))[0]).toMatchObject({ titre: "Avant", statut: "brouillon" });
    expect(await db.select().from(clovesEditions)).toHaveLength(1);
    expect(programmerNotification).not.toHaveBeenCalled();
  });
});

// ---------- Cloisonnement : jamais de lien CLV ↔ identité dans l'admin ----------

describe("cloisonnement de l'admin après de vrais paiements", () => {
  it("aucun identifiant CLV attribué n'apparaît dans les pages ni les listes de l'admin", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const gens = [
      await valide(e.id, { prenom: "Awa" }),
      await valide(e.id, { prenom: "Yao", genre: "homme" }),
      await valide(e.id, { prenom: "Binta" }),
    ];
    for (const p of gens) {
      expect((await confirmerPaiementCloves(await lancer(p.id), 25000)).resultat).toBe("confirme");
    }
    const identifiants = await Promise.all(gens.map(async (p) => (await participantDe(p.id)).identifiant));
    expect(identifiants.every((i) => /^CLV-\d{3}$/.test(i ?? ""))).toBe(true);

    const pages = [
      await pagePaiements(),
      await pageInscriptions(),
      await pageInscriptions({ statut: "confirme" }),
      await tableau(),
    ];
    const listes = JSON.stringify([await listePaiementsCloves(e.id), await listeInscriptions(e.id, {})]);
    for (const html of pages) expect(html).not.toMatch(/CLV-\d/);
    expect(listes).not.toMatch(/CLV-\d/);
    // Le tableau de bord ne donne que des compteurs : aucune identité.
    const tableauHtml = pages[3];
    for (const p of gens) {
      expect(tableauHtml).not.toContain(p.email);
      expect(tableauHtml).not.toContain(p.telephone);
    }
  });

  it("identifiants tirés au hasard : l'ordre des paiements, visible de l'admin, ne donne pas les CLV", async () => {
    const e = await creerEditionCloves(db);
    const numeros: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const p = await valide(e.id, { genre: i % 2 === 0 ? "femme" : "homme" });
      await confirmerPaiementCloves(await lancer(p.id));
      numeros.push(Number((await participantDe(p.id)).identifiant?.slice(4)));
    }
    expect(new Set(numeros).size).toBe(12);
    const croissant = [...numeros].sort((a, b) => a - b);
    // 12 tirages uniformes parmi 999 : rangés par hasard dans un sens ou dans l'autre une fois sur 2 × 12! ≈ 10⁹.
    expect(numeros).not.toEqual(croissant);
    expect(numeros).not.toEqual([...croissant].reverse());
    expect(croissant).not.toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it("paiement ordinaire d'un participant exclu ou annulé ensuite : toujours sans CLV ni « À rembourser »", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const exclu = await creerParticipantCloves(db, e.id, { statut: "exclu", identifiant: "CLV-321" });
    const annule = await creerParticipantCloves(db, e.id, { statut: "annule", identifiant: "CLV-322", genre: "homme" });
    await paiementDirect(exclu.id, e.id);
    await paiementDirect(annule.id, e.id);
    const lignes = await listePaiementsCloves(e.id);
    expect(lignes.map((l) => l.identifiant)).toEqual([null, null]);
    const html = await pagePaiements();
    expect(html).not.toContain("CLV-321");
    expect(html).not.toContain("CLV-322");
  });

  it("deux paiements pour la dernière place confirmés en même temps : une place, un remboursement, aucun CLV montré", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, { placesFemmes: 1 });
    const [a, b] = [await valide(e.id, { prenom: "Awa" }), await valide(e.id, { prenom: "Binta" })];
    const refA = await lancer(a.id);
    await vieillir(refA, 16); // réservation échue : la seconde peut lancer son paiement
    const refB = await lancer(b.id);
    const erreurs = silence();
    const resultats = await Promise.all([confirmerPaiementCloves(refA), confirmerPaiementCloves(refB)]);
    erreurs.mockRestore();
    expect(resultats.map((r) => r.resultat).sort()).toEqual(["a_rembourser", "confirme"]);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
    expect(signalerAMeta).toHaveBeenCalledTimes(1);
    expect(await statistiquesEdition(e.id)).toMatchObject({ confirmes: { femmes: 1, hommes: 0, total: 1 }, aRembourser: 1 });

    const lignes = await listePaiementsCloves(e.id);
    const remboursee = lignes.find((l) => l.aRembourser);
    // La perdante n'a jamais reçu d'identifiant : la carte « À rembourser » n'en montre aucun.
    expect(remboursee).toMatchObject({ identifiant: null, motifRemboursement: "Complet pour les femmes", statut: "reussi" });
    expect(lignes.find((l) => !l.aRembourser)?.identifiant).toBeNull();
    const gagnante = resultats.find((r) => r.resultat === "confirme");
    const clv = gagnante && "participantId" in gagnante ? (await participantDe(gagnante.participantId)).identifiant : null;
    expect(clv).toMatch(/^CLV-\d{3}$/);
    expect(await pagePaiements()).not.toContain(clv ?? "CLV-");
  });

  it("inscription annulée par l'équipe pendant son paiement : la clôture n'y touche pas, le paiement reçu est à rembourser sans CLV", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const p = await valide(e.id, { prenom: "Awa", nom: "Koné" });
    const reference = await lancer(p.id);
    const formulaire = new FormData();
    formulaire.set("participantId", p.id);
    expect(await actionsCloves.actionAnnulerParticipantCloves(null, formulaire)).toMatchObject({ ok: true });
    const { annuleLe } = await participantDe(p.id);

    // La clôture automatique ne réécrit pas l'annulation de l'équipe (sinon la place serait reprise ensuite).
    expect(await avancerEditionsCloves(apres(e))).toEqual(["annulation_non_payes", "email_selection"]);
    expect(await participantDe(p.id)).toMatchObject({ statut: "annule", annuleLe });
    expect(programmerNotification).not.toHaveBeenCalled();

    const erreurs = silence();
    expect(await confirmerPaiementCloves(reference, 25000)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    erreurs.mockRestore();
    expect(await participantDe(p.id)).toMatchObject({ statut: "annule", identifiant: null });
    expect(await statistiquesEdition(e.id)).toMatchObject({ confirmes: { total: 0 }, aRembourser: 1 });
    const html = await pagePaiements();
    const [carte] = html.split("Tous les paiements");
    expect(carte).toContain("Awa Koné");
    expect(carte).toContain("Participant exclu ou annulé");
    expect(carte).toContain(reference);
    expect(html).not.toMatch(/CLV-\d/);
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("identité malveillante dans la gestion des paiements : affichée échappée, jamais interprétée", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, {
      prenom: "<img src=x onerror=alert(1)>",
      nom: "<script>alert('nom')</script>",
      email: "x\"><svg onload=alert(2)>@example.com",
    });
    await paiementDirect(p.id, e.id, { aRembourser: true, motifRemboursement: "Participation déjà réglée" });
    await paiementDirect(p.id, e.id);
    const html = await pagePaiements();
    expect(html).not.toContain("<img src=x");
    // Le seul <script> permis est celui que React ajoute lui-même pour rejouer un formulaire envoyé avant
    // l'hydratation (bouton « Marquer comme remboursé ») : jamais celui du nom saisi.
    expect(html.replaceAll(/<script>addEventListener\("submit",.*?<\/script>/g, "")).not.toContain("<script>");
    expect(html).not.toContain("<svg");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;script&gt;alert(&#x27;nom&#x27;)&lt;/script&gt;");
  });
});

// ---------- Statistiques du tableau de bord après paiements ----------

describe("tableau de bord après de vrais paiements", () => {
  it("payées par genre, remplissage, à rembourser ; webhook et relecture rejoués (même en même temps) : rien ne bouge", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 2, placesHommes: 1 });
    const awa = await valide(e.id, { prenom: "Awa" });
    const binta = await valide(e.id, { prenom: "Binta" });
    const yao = await valide(e.id, { prenom: "Yao", genre: "homme" });
    const refAwa = await lancer(awa.id);
    await lancer(binta.id); // reste en attente : ni payée, ni à rembourser
    const refYao = await lancer(yao.id);
    await creerParticipantCloves(db, e.id, { genre: "homme" }); // la place homme est prise entre-temps
    const erreurs = silence();
    expect((await confirmerPaiementCloves(refAwa, 25000)).resultat).toBe("confirme");
    expect((await confirmerPaiementCloves(refYao, 25000)).resultat).toBe("a_rembourser");

    const attendu = {
      places: { femmes: 2, hommes: 1, total: 3 },
      confirmes: { femmes: 1, hommes: 1, total: 2 },
      valides: { femmes: 2, hommes: 2, total: 4 },
      enAttente: { femmes: 0, hommes: 0, total: 0 },
      remplissage: 67,
      matchs: 0,
      aRembourser: 1,
      signalementsEnAttente: 0,
    };
    expect(await statistiquesEdition(e.id)).toEqual(attendu);
    await Promise.all([
      confirmerPaiementCloves(refAwa),
      confirmerPaiementCloves(refYao, 25000),
      confirmerPaiementCloves(refAwa, 25000),
      confirmerPaiementCloves(refYao),
    ]);
    erreurs.mockRestore();
    expect(await statistiquesEdition(e.id)).toEqual(attendu);
    expect(programmerNotification).toHaveBeenCalledTimes(1);

    await connecterAdmin();
    const html = await tableau({ edition: String(e.id) });
    expect(html).toMatch(tuile("2 / 3", "Inscriptions payées"));
    expect(html).toMatch(tuile("1 / 2", "Femmes"));
    expect(html).toMatch(tuile("1 / 1", "Hommes"));
    expect(html).toMatch(tuile("4", "Profils validés"));
    expect(html).toMatch(tuile("1", "Paiements à rembourser"));
    expect(html).toMatch(/67(<!-- -->)? %/);
  });

  it("clôture automatique (paiement en cours gardé) puis paiement accepté : les compteurs suivent, la clôture rejouée ne défait rien", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 2, placesHommes: 2 });
    const awa = await valide(e.id, { prenom: "Awa" });
    await valide(e.id, { prenom: "Binta" });
    await creerParticipantCloves(db, e.id, { statut: "en_attente", identifiant: null, confirmeLe: null, genre: "homme" });
    const reference = await lancer(awa.id); // lancé avant l'ouverture de la sélection, encore en attente
    expect(await statistiquesEdition(e.id)).toMatchObject({ valides: { total: 2 }, enAttente: { total: 1 } });

    // Awa, dont le paiement lancé avant l'ouverture est encore en cours, garde sa place (défaut corrigé le
    // 27/12/2026) ; Binta (sans paiement) et le profil en attente sont annulés.
    expect(await avancerEditionsCloves(apres(e))).toEqual(["annulation_non_payes", "email_selection"]);
    expect(await statistiquesEdition(e.id)).toMatchObject({
      confirmes: { total: 0 },
      valides: { total: 1 },
      enAttente: { total: 0 },
      remplissage: 0,
    });
    expect((await participantDe(awa.id)).statut).toBe("valide");

    expect(await confirmerPaiementCloves(reference, 25000)).toEqual({ resultat: "confirme", participantId: awa.id });
    const attendu = { confirmes: { femmes: 1, hommes: 0, total: 1 }, valides: { total: 1 }, remplissage: 25, aRembourser: 0 };
    expect(await statistiquesEdition(e.id)).toMatchObject(attendu);

    // Passages suivants de la tâche (y compris bien plus tard) : la place reprise n'est pas annulée de nouveau.
    // Bien plus tard, seules les clés des e-mails des phases 3 et 5 sont notées, sans envoi : l'aventure est
    // terminée. Le résultat du choix final (phase 5) échoue ici, retenté au passage suivant : figerDuos juge la
    // fermeture sur l'heure réelle, antérieure à cette date simulée.
    expect(await avancerEditionsCloves(apres(e))).toEqual([]);
    const erreurs = silence();
    expect(await avancerEditionsCloves(new Date(e.rendezVousLe.getTime() + JOUR)))
      .toEqual(["email_matchs", "email_choix_final", "rappel_veille"]);
    erreurs.mockRestore();
    expect((await participantDe(awa.id)).statut).toBe("confirme");
    expect(await statistiquesEdition(e.id)).toMatchObject(attendu);
    const modeles = envois().map((t) => t.modele);
    expect(modeles.filter((m) => m === "cloves-annule")).toHaveLength(2);
    expect(modeles.filter((m) => m === "cloves-confirme")).toHaveLength(1);
    expect(modeles).not.toContain("cloves-phase");
  });
});

// ---------- Emails « Participation confirmée » et « annulée » ----------

describe("e-mail « Participation confirmée »", () => {
  it("données exactes : identifiant attribué, titre, date du rendez-vous, référence ; ni nom, ni téléphone", async () => {
    const e = await creerEditionCloves(db, { titre: "Édition <b>février</b>" });
    const p = await valide(e.id, { prenom: "Awa", nom: "Koné-Secret", telephone: "2250712345678" });
    const reference = await lancer(p.id);
    await confirmerPaiementCloves(reference, 25000);
    const { identifiant } = await participantDe(p.id);
    expect(envois()).toEqual([
      {
        modele: "cloves-confirme",
        email: p.email,
        prenom: "Awa",
        identifiant,
        titre: e.titre,
        date: formaterDateHeure(e.rendezVousLe),
        reference,
      },
    ]);

    await envoyerNotification(envois()[0] as Parameters<typeof envoyerNotification>[0]);
    const [{ a, sujet, texte, html }] = vi.mocked(envoyerEmail).mock.calls[0];
    expect(a).toBe(p.email);
    expect(sujet).toBe("CLOVES : ta participation est confirmée");
    expect(html).toContain(identifiant);
    expect(texte).toContain(identifiant);
    expect(html).toContain("Édition &#60;b&#62;février&#60;/b&#62;");
    expect(html).not.toContain("<b>février</b>");
    for (const fuite of ["Koné-Secret", "2250712345678"]) {
      expect(html).not.toContain(fuite);
      expect(texte).not.toContain(fuite);
    }
    expect(html.match(/<a href=/g)).toHaveLength(1);
    expect(html).toContain(`<a href="${urlSite()}/cloves/espace"`);
  });

  it("valeurs malveillantes : tout est échappé dans le HTML, rien dans le sujet", async () => {
    await envoyerNotification({
      modele: "cloves-confirme",
      email: "awa@example.com",
      prenom: '<script>alert("x")</script>',
      identifiant: 'CLV-027"><img src=x onerror=alert(1)>',
      titre: "<b>T</b> & 'Co'",
      date: "<i>13 février</i>",
      reference: "CLANS-CLV-<x>",
    });
    const [{ sujet, html, texte }] = vi.mocked(envoyerEmail).mock.calls[0];
    expect(sujet).toBe("CLOVES : ta participation est confirmée");
    for (const brut of ["<script", "<img src=x", "<i>13", "<b>T", "<x>", 'CLV-027"']) expect(html).not.toContain(brut);
    expect(html).toContain("&#60;script&#62;alert(&#34;x&#34;)&#60;/script&#62;");
    expect(html).toContain("&#60;b&#62;T&#60;/b&#62; &#38; &#39;Co&#39;");
    // Version texte : les valeurs redeviennent lisibles (texte brut, rien n'y est interprété).
    expect(texte).toContain("Bonjour <script>alert(\"x\")</script>,");
  });

  it("aucun e-mail « confirmée » ni Meta pour un paiement à rembourser, même rejoué", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 1 });
    const p = await valide(e.id);
    const reference = await lancer(p.id);
    await creerParticipantCloves(db, e.id);
    const erreurs = silence();
    await Promise.all([confirmerPaiementCloves(reference), confirmerPaiementCloves(reference)]);
    await confirmerPaiementCloves(reference, 25000);
    erreurs.mockRestore();
    expect(programmerNotification).not.toHaveBeenCalled();
    expect(signalerAMeta).not.toHaveBeenCalled();
    expect(await paiementDe(reference)).toMatchObject({ statut: "reussi", aRembourser: true });
    expect((await statistiquesEdition(e.id)).aRembourser).toBe(1);
  });
});

describe("e-mail « inscription annulée » (clôture automatique)", () => {
  it("chacun reçoit le sien (son adresse, son prénom, le titre de son édition), sans identifiant ni bouton", async () => {
    const e1 = await editionEchue({ titre: "Édition <img src=x onerror=alert(1)>" });
    const e2 = await editionEchue({ titre: "Édition B", statut: "archivee" });
    const gens = [
      await valide(e1.id, { prenom: "Awa" }),
      await creerParticipantCloves(db, e1.id, { statut: "en_attente", identifiant: null, prenom: "Yao", genre: "homme" }),
      await valide(e2.id, { prenom: "Binta" }),
    ];
    const confirmee = await creerParticipantCloves(db, e1.id, { prenom: "Confirmée" });
    expect(await avancerEditionsCloves(new Date())).toEqual([
      "annulation_non_payes",
      "email_selection",
      "annulation_non_payes",
      "email_selection",
    ]);
    const titres = new Map([
      [e1.id, e1.titre],
      [e2.id, e2.titre],
    ]);
    const annulations = envois().filter((t) => t.modele === "cloves-annule");
    expect(annulations).toHaveLength(3);
    expect(annulations).toEqual(
      expect.arrayContaining(
        gens.map((p) => ({ modele: "cloves-annule", email: p.email, prenom: p.prenom, titre: titres.get(p.editionId) })),
      ),
    );
    // La confirmée ne reçoit que l'e-mail d'ouverture de la sélection (phase 3), avec son bouton.
    expect(envois().filter((t) => t.modele !== "cloves-annule")).toEqual([
      expect.objectContaining({ modele: "cloves-phase", etape: "selection", email: confirmee.email }),
    ]);

    for (const tache of annulations) await envoyerNotification(tache as Parameters<typeof envoyerNotification>[0]);
    for (const [{ html }] of vi.mocked(envoyerEmail).mock.calls) {
      expect(html).not.toContain("<img src=x");
      expect(html).not.toMatch(/CLV-\d/);
      expect(html).not.toContain("<a href");
    }
  });
});

// ---------- Tâche périodique cloves-phases ----------

describe("tâche périodique cloves-phases", () => {
  it("à la milliseconde près : rien juste avant l'ouverture de la sélection, l'annulation à l'instant exact", async () => {
    const e = await creerEditionCloves(db);
    const p = await valide(e.id);
    expect(await avancerEditionsCloves(new Date(e.selectionOuverteLe.getTime() - 1))).toEqual([]);
    expect((await participantDe(p.id)).statut).toBe("valide");
    expect(await db.select().from(clovesTachesFaites)).toEqual([]);
    expect(await avancerEditionsCloves(new Date(e.selectionOuverteLe.getTime()))).toEqual([
      "annulation_non_payes",
      "email_selection",
    ]);
    expect((await participantDe(p.id)).statut).toBe("annule");
  });

  it("plusieurs éditions, rejouée deux fois : chaque édition échue une seule fois ; brouillon et future intactes", async () => {
    const a = await editionEchue({ titre: "A" });
    const b = await editionEchue({ titre: "B", statut: "archivee" });
    const brouillon = await editionEchue({ titre: "Brouillon", statut: "brouillon" });
    const future = await creerEditionCloves(db, { titre: "Future", statut: "archivee" });
    const pa = await valide(a.id);
    const pb = await creerParticipantCloves(db, b.id, { statut: "en_attente", identifiant: null });
    const pBrouillon = await valide(brouillon.id);
    const pFuture = await valide(future.id);
    const confirmee = await creerParticipantCloves(db, a.id);

    const maintenant = new Date();
    expect(await avancerEditionsCloves(maintenant)).toEqual([
      "annulation_non_payes",
      "email_selection",
      "annulation_non_payes",
      "email_selection",
    ]);
    expect(await avancerEditionsCloves(maintenant)).toEqual([]);
    expect(await avancerEditionsCloves(new Date(maintenant.getTime() + 15 * 60_000))).toEqual([]);

    expect((await participantDe(pa.id)).statut).toBe("annule");
    expect((await participantDe(pb.id)).statut).toBe("annule");
    expect(await participantDe(pBrouillon.id)).toMatchObject({ statut: "valide", annuleLe: null });
    expect(await participantDe(pFuture.id)).toMatchObject({ statut: "valide", annuleLe: null });
    expect((await participantDe(confirmee.id)).statut).toBe("confirme");
    // Deux annulations, et l'e-mail de sélection de la confirmée de A (B, archivée, n'en envoie pas).
    expect(envois().map((t) => [t.modele, t.email])).toEqual(
      expect.arrayContaining([
        ["cloves-annule", pa.email],
        ["cloves-annule", pb.email],
        ["cloves-phase", confirmee.email],
      ]),
    );
    expect(programmerNotification).toHaveBeenCalledTimes(3);
    const faites = await db.select().from(clovesTachesFaites);
    expect(faites.map((t) => `${t.editionId}:${t.cle}`).sort()).toEqual(
      [a.id, b.id].flatMap((id) => [`${id}:annulation_non_payes`, `${id}:email_selection`]).sort(),
    );
  });

  it("trois passages simultanés (deux travailleurs, relance) : une seule annulation et un seul e-mail par personne", async () => {
    const a = await editionEchue();
    const b = await editionEchue({ statut: "archivee" });
    const gens = [await valide(a.id), await valide(a.id, { genre: "homme" }), await valide(b.id)];
    const maintenant = new Date();
    const resultats = await Promise.all([
      avancerEditionsCloves(maintenant),
      avancerEditionsCloves(maintenant),
      avancerEditionsCloves(maintenant),
    ]);
    // Chaque clé de chaque édition une seule fois, quel que soit le passage qui l'a faite.
    expect(resultats.flat().sort()).toEqual([
      "annulation_non_payes",
      "annulation_non_payes",
      "email_selection",
      "email_selection",
    ]);
    expect(programmerNotification).toHaveBeenCalledTimes(3);
    expect(new Set(envois().map((t) => t.email))).toEqual(new Set(gens.map((p) => p.email)));
    expect(await db.select().from(clovesTachesFaites)).toHaveLength(4);
  });

  it("une édition en échec n'empêche pas les autres ; elle seule est retentée au passage suivant", async () => {
    const a = await editionEchue({ titre: "A" });
    const b = await editionEchue({ titre: "B" });
    const pa = await valide(a.id);
    const pb = await valide(b.id);
    const panne = vi.spyOn(db, "update").mockImplementationOnce(() => {
      throw new Error("base indisponible");
    });
    const erreurs = silence();
    // L'e-mail de sélection de A (sans confirmé, sans envoi) ne dépend pas de son annulation en échec.
    expect(await avancerEditionsCloves(new Date())).toEqual(["email_selection", "annulation_non_payes", "email_selection"]);
    panne.mockRestore();
    expect(erreurs).toHaveBeenCalled();
    erreurs.mockRestore();
    expect((await participantDe(pa.id)).statut).toBe("valide"); // A (premier id) en échec
    expect((await participantDe(pb.id)).statut).toBe("annule");
    const annulationsFaites = (await db.select().from(clovesTachesFaites)).filter((t) => t.cle === "annulation_non_payes");
    expect(annulationsFaites.map((t) => t.editionId)).toEqual([b.id]);

    expect(await avancerEditionsCloves(new Date())).toEqual(["annulation_non_payes"]);
    expect((await participantDe(pa.id)).statut).toBe("annule");
    expect(envois().map((t) => t.email).sort()).toEqual([pa.email, pb.email].sort());
  });

  it("file pg-boss : créée, planifiée toutes les 15 minutes ; son travailleur fait les tâches échues une seule fois", async () => {
    vi.stubEnv("NODE_ENV", "production");
    let jobs: typeof import("@/lib/jobs");
    try {
      jobs = await vi.importActual<typeof import("@/lib/jobs")>("@/lib/jobs");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(jobs.FILE_CLOVES).toBe("cloves-phases");
    expect(await jobs.demarrerTravailleurs()).toBe(true);
    expect(fileBoss.files).toContain("cloves-phases");
    expect(fileBoss.planifications).toContainEqual(["cloves-phases", "*/15 * * * *"]);

    const e = await editionEchue();
    const p = await valide(e.id);
    const travailleur = fileBoss.travailleurs.get("cloves-phases");
    expect(travailleur).toBeDefined();
    const journal = vi.spyOn(console, "info").mockImplementation(() => {});
    await travailleur?.([]);
    await travailleur?.([]);
    expect(journal).toHaveBeenCalledTimes(1);
    expect(journal).toHaveBeenCalledWith(expect.stringContaining("annulation_non_payes"));
    journal.mockRestore();
    expect((await participantDe(p.id)).statut).toBe("annule");
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });
});

// ---------- Paiements à rembourser : ce qui manque à la rubrique ----------

describe("paiements à rembourser : suivi par l'équipe", () => {
  // ÉCART : l'annulation d'une place payée par l'équipe (« Une place payée se rembourse à la main », dit la
  // confirmation du bouton) ne signale pas son paiement à rembourser. La rubrique Gestion des paiements
  // (« paiements à rembourser signalés », spec 5.8) et la tuile du tableau de bord n'en disent rien : le
  // paiement reste « Réussi » sans mention, et l'équipe doit se souvenir de le rembourser.
  it("ÉCART : place payée annulée par l'équipe : son paiement apparaît « à rembourser » (carte et compteur)", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const p = await valide(e.id, { prenom: "Awa", nom: "Koné" });
    const reference = await lancer(p.id);
    expect((await confirmerPaiementCloves(reference, 25000)).resultat).toBe("confirme");
    const formulaire = new FormData();
    formulaire.set("participantId", p.id);
    expect(await actionsCloves.actionAnnulerParticipantCloves(null, formulaire)).toEqual({
      ok: true,
      message: "Inscription annulée.",
    });
    expect((await participantDe(p.id)).statut).toBe("annule");

    expect((await statistiquesEdition(e.id)).aRembourser).toBe(1);
    expect(await paiementDe(reference)).toMatchObject({ aRembourser: true, motifRemboursement: "Participant exclu ou annulé" });
    expect(await pagePaiements()).toContain("À rembourser");
  });

  // MANQUE : rien ne permet de noter qu'un paiement « à rembourser » a été remboursé à la main. Il reste pour
  // toujours dans la carte « À rembourser » et dans la tuile du tableau de bord : l'équipe ne distingue plus ce
  // qui reste à faire de ce qui est fait (risque d'oubli ou de double remboursement).
  it("MANQUE : un paiement remboursé à la main peut être marqué « remboursé » (Server Function réservée à l'admin)", () => {
    const remboursement = serverFunctions()
      .map(([nom]) => nom)
      .filter((nom) => /rembours/i.test(nom));
    expect(remboursement, "aucune Server Function pour marquer un paiement CLOVES remboursé").not.toEqual([]);
  });
});
