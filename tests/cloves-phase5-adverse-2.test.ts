import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { etatEspace, INTERETS_CLOVES } from "@/lib/cloves/regles";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesExclusions,
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSessions,
  clovesSignalements,
  clovesTachesFaites,
} from "@/lib/db/schema";
import type { TacheNotification } from "@/lib/jobs";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Testeur adverse de la phase 5 (choix final, rendez-vous, purge), angle « e-mails de phase, tâche périodique,
// lecture seule et purge » : e-mails d'ouverture du choix final (seulement à qui a un match disponible), de
// résultat et de rappel la veille, partis une seule fois par édition même quand la tâche passe deux fois ou en
// parallèle, jamais périmés ni pour une édition non publiée, sans rien de l'autre participant et échappés ;
// espace en lecture seule après la fin du rendez-vous puis fermé (« /cloves/terminee ») 30 jours après, sans
// aucune écriture possible ; purge J+90 (affinités supprimées, profils effacés, tous statuts, identité,
// paiements et exclusions gardés, relevé des statistiques écrit une seule fois, sans identité, jamais remplacé),
// sans toucher aux autres éditions. Les tests marqués « BUG » échouent tant que le défaut décrit n'est pas corrigé.

// Le code testé utilise la base en mémoire ; `cookies` : cookies envoyés par le navigateur simulé (la vraie
// participantConnecte cherche ensuite la session CLOVES en base).
const base = vi.hoisted(() => ({ db: undefined as unknown, cookies: {} as Record<string, string> }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (nom in base.cookies ? { name: nom, value: base.cookies[nom] } : undefined),
    set: () => undefined,
    delete: () => undefined,
  }),
}));
// redirect() interrompt la requête : ici, une erreur lisible.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));
// refresh() exige une Server Action en cours : simulé.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi simulée ; l'envoi lui-même aussi, pour lire l'e-mail rendu par envoyerNotification.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const { empreinteJeton } = await import("@/lib/auth");
const { formaterDateHeure } = await import("@/lib/membres");
const { creerEdition, ErreurCloves } = await import("@/lib/cloves/editions");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { purgerEdition } = await import("@/lib/cloves/purge");
const { choisirFinal, figerDuos, rendezVousAdmin, resultatFinal } = await import("@/lib/cloves/final");
const { bloquer, conversation, envoyerMessageCloves } = await import("@/lib/cloves/messagerie");
const { basculerSelection } = await import("@/lib/cloves/profils");
const { exigerParticipant } = await import("@/lib/cloves/sessions");
const { basculerSelectionCloves, choisirFinalCloves } = await import("@/app/cloves/espace/actions");
const { bloquerAction, envoyerMessageAction, signalerAction } = await import(
  "@/app/cloves/espace/matchs/[identifiant]/actions"
);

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
  vi.mocked(programmerNotification).mockReset();
  vi.mocked(envoyerEmail).mockReset();
  // Journal des tâches (duos figés, purge) et erreurs attendues (tâche retentée) : hors de la sortie des tests.
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

// ---------- Calendrier ----------

const SECONDE = 1_000;
const MINUTE = 60_000;
const HEURE = 3_600_000;
const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const ilYA = (ms: number) => new Date(Date.now() - ms);
const decale = (date: Date, ms: number) => new Date(date.getTime() + ms);
/** Sélection passée ; choix final ouvert, fermé et rendez-vous à `n` jours d'ici. */
const calendrier = (ouverture: number, fermeture: number, rdv: number) => ({
  inscriptionsFermeesLe: dans(-40),
  selectionOuverteLe: dans(-35),
  matchsRevelesLe: dans(-25),
  choixFinalOuvertLe: dans(ouverture),
  choixFinalFermeLe: dans(fermeture),
  rendezVousLe: dans(rdv),
});
/** Calendrier complet qui se termine par un rendez-vous à `rdv` (toutes les étapes avant). */
const calendrierJusquau = (rdv: Date) => ({
  inscriptionsFermeesLe: decale(rdv, -40 * JOUR),
  selectionOuverteLe: decale(rdv, -35 * JOUR),
  matchsRevelesLe: decale(rdv, -25 * JOUR),
  choixFinalOuvertLe: decale(rdv, -10 * JOUR),
  choixFinalFermeLe: decale(rdv, -7 * JOUR),
  rendezVousLe: rdv,
});
/** Rendez-vous il y a `jours` jours, calendrier entièrement passé. */
const passee = (jours: number) => calendrierJusquau(dans(-jours));

// ---------- Participants et affinités ----------

type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
const femme = (e: EditionCloves, valeurs: Valeurs = {}) => creerParticipantCloves(db, e.id, valeurs);
const homme = (e: EditionCloves, valeurs: Valeurs = {}) => creerParticipantCloves(db, e.id, { genre: "homme", ...valeurs });
const selection = (a: ParticipantCloves, b: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: a.editionId, auteurId: a.id, cibleId: b.id });
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await selection(a, b);
  await selection(b, a);
};
const blocage = (a: ParticipantCloves, b: ParticipantCloves) =>
  db.insert(clovesBlocages).values({ editionId: a.editionId, auteurId: a.id, cibleId: b.id });
const choixFinal = (a: ParticipantCloves, b: ParticipantCloves) =>
  db.insert(clovesChoixFinaux).values({ participantId: a.id, editionId: a.editionId, cibleId: b.id });
/** Match, puis choix finaux réciproques (hors des règles de choisirFinal). */
const seChoisir = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await matcher(a, b);
  await choixFinal(a, b);
  await choixFinal(b, a);
};
const connecte = (p: ParticipantCloves, e: EditionCloves): ParticipantConnecte => ({ ...p, edition: e });

/** Session CLOVES ouverte pour cet email, cookie posé dans le navigateur simulé. */
async function connecter(email: string) {
  const jeton = `jeton-${email}`;
  await db.insert(clovesSessions).values({ id: empreinteJeton(jeton), email, expireLe: dans(1) });
  base.cookies = { clans_cloves: jeton };
}
/** Formulaire tel que le navigateur l'envoie. */
const formulaire = (champs: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

// ---------- E-mails programmés ----------

type Envoi<M extends TacheNotification["modele"]> = Extract<TacheNotification, { modele: M }>;
const envois = <M extends TacheNotification["modele"]>(modele: M) =>
  vi.mocked(programmerNotification).mock.calls.map(([t]) => t).filter((t): t is Envoi<M> => t.modele === modele);
const ouvertures = () => envois("cloves-phase").filter((t) => t.etape === "choix_final");
const destinataires = (liste: { email: string }[]) => liste.map((t) => t.email).sort();
const emails = (...participants: ParticipantCloves[]) => participants.map((p) => p.email).sort();
/** Rien de l'autre participant (id, identifiant CLV, identité) dans ce qui part par e-mail. */
function sansRienDe(valeur: unknown, ...autres: ParticipantCloves[]) {
  const texte = JSON.stringify(valeur);
  for (const p of autres) {
    for (const donnee of [p.id, p.identifiant, p.prenom, p.nom, p.email, p.telephone]) {
      if (donnee) expect(texte).not.toContain(donnee);
    }
  }
}

describe("e-mail d'ouverture du choix final", () => {
  it("seulement aux confirmés qui ont un match disponible : ni choix sans réciprocité, ni match parti ou bloqué (dans un sens ou dans l'autre), ni participant exclu ; un seul e-mail malgré deux matchs", async () => {
    const e = await creerEditionCloves(db, calendrier(-0.01, 3, 10));
    // Deux matchs, dont l'un l'a bloquée : il lui en reste un.
    const deuxMatchs = await femme(e, { prenom: "Deux" });
    const [bloqueur, disponible] = [await homme(e, { prenom: "Bloqueur" }), await homme(e, { prenom: "Disponible" })];
    await matcher(deuxMatchs, bloqueur);
    await matcher(deuxMatchs, disponible);
    await blocage(bloqueur, deuxMatchs);
    // Choix sans réciprocité : personne n'a de match.
    const [unilaterale, choisi] = [await femme(e), await homme(e)];
    await selection(unilaterale, choisi);
    // Match parti (exclu, annulé) avant l'ouverture.
    const [quitteeA, exclu] = [await femme(e), await homme(e, { statut: "exclu" })];
    const [quitteeB, annule] = [await femme(e), await homme(e, { statut: "annule" })];
    await matcher(quitteeA, exclu);
    await matcher(quitteeB, annule);
    // Match qu'elle a elle-même bloqué.
    const [bloqueuse, bloque] = [await femme(e), await homme(e)];
    await matcher(bloqueuse, bloque);
    await blocage(bloqueuse, bloque);
    // Participante exclue qui avait un match : ni elle ni lui.
    const [exclue, sonMatch] = [await femme(e, { statut: "exclu" }), await homme(e)];
    await matcher(exclue, sonMatch);

    expect(await avancerEditionsCloves(new Date())).toContain("email_choix_final");
    expect(destinataires(ouvertures())).toEqual(emails(deuxMatchs, disponible));
    for (const t of ouvertures()) {
      expect(Object.keys(t).sort()).toEqual(["dateLimite", "email", "etape", "modele", "prenom", "titre"]);
      expect(t).toMatchObject({ titre: e.titre, dateLimite: formaterDateHeure(e.choixFinalFermeLe) });
    }
    sansRienDe(ouvertures().find((t) => t.email === deuxMatchs.email), bloqueur, disponible);
  });

  it("trois passages simultanés : un seul e-mail par destinataire", async () => {
    const e = await creerEditionCloves(db, calendrier(-0.01, 3, 10));
    const [a, b] = [await femme(e), await homme(e)];
    await matcher(a, b);
    const faites = await Promise.all([1, 2, 3].map(() => avancerEditionsCloves(new Date())));
    expect(faites.flat().filter((cle) => cle === "email_choix_final")).toHaveLength(1);
    expect(destinataires(ouvertures())).toEqual(emails(a, b));
    await avancerEditionsCloves(new Date());
    expect(ouvertures()).toHaveLength(2);
  });

  it("bornes : rien 1 ms avant l'ouverture (tâche pas encore due) ; à l'ouverture pile, l'e-mail part", async () => {
    const e = await creerEditionCloves(db, calendrier(1, 3, 10));
    const [a, b] = [await femme(e), await homme(e)];
    await matcher(a, b);
    expect(await avancerEditionsCloves(decale(e.choixFinalOuvertLe, -1))).not.toContain("email_choix_final");
    expect(ouvertures()).toEqual([]);
    expect(await avancerEditionsCloves(e.choixFinalOuvertLe)).toContain("email_choix_final");
    expect(destinataires(ouvertures())).toEqual(emails(a, b));
  });

  it("premier passage à la fermeture pile : aucun e-mail d'ouverture périmé, et jamais ensuite", async () => {
    const e = await creerEditionCloves(db, calendrier(1, 3, 10));
    const [a, b] = [await femme(e), await homme(e)];
    await matcher(a, b);
    // Le résultat échoue ici (figerDuos juge la fermeture sur l'heure réelle) : seule l'ouverture nous intéresse.
    expect(await avancerEditionsCloves(e.choixFinalFermeLe)).toContain("email_choix_final");
    expect(ouvertures()).toEqual([]);
    await avancerEditionsCloves(decale(e.choixFinalFermeLe, MINUTE));
    expect(ouvertures()).toEqual([]);
  });

  it("passage en retard après la fermeture (heure réelle) : clé notée, aucun e-mail d'ouverture", async () => {
    const e = await creerEditionCloves(db, calendrier(-5, -0.01, 6));
    const [a, b] = [await femme(e), await homme(e)];
    await matcher(a, b);
    expect(await avancerEditionsCloves(new Date())).toEqual(expect.arrayContaining(["email_choix_final", "resultats_choix_final"]));
    expect(ouvertures()).toEqual([]);
    await avancerEditionsCloves(new Date());
    expect(ouvertures()).toEqual([]);
  });

  it("édition archivée ou en brouillon en plein choix final : aucun e-mail, et rien n'est noté pour le brouillon", async () => {
    const archivee = await creerEditionCloves(db, { ...calendrier(-0.01, 3, 10), statut: "archivee" });
    const brouillon = await creerEditionCloves(db, { ...calendrier(-0.01, 3, 10), statut: "brouillon" });
    for (const e of [archivee, brouillon]) await matcher(await femme(e), await homme(e));
    await avancerEditionsCloves(new Date());
    expect(ouvertures()).toEqual([]);
    expect(programmerNotification).not.toHaveBeenCalled();
    expect(await db.$count(clovesTachesFaites, eq(clovesTachesFaites.editionId, brouillon.id))).toBe(0);
  });
});

describe("e-mail de résultat du choix final", () => {
  it("passages simultanés à la fermeture : duos figés une fois, un seul résultat par confirmé, aucun aux autres statuts", async () => {
    const e = await creerEditionCloves(db, calendrier(-5, -0.01, 6));
    const [a, c, seule] = [await femme(e), await femme(e), await femme(e)];
    const [b, d] = [await homme(e), await homme(e)];
    await seChoisir(a, b);
    await seChoisir(c, d);
    const autres = [
      await homme(e, { statut: "exclu" }),
      await femme(e, { statut: "annule", identifiant: null }),
      await femme(e, { statut: "refuse", identifiant: null }),
      await homme(e, { statut: "en_attente", identifiant: null }),
      await homme(e, { statut: "valide", identifiant: null }),
    ];
    await Promise.all([1, 2, 3].map(() => avancerEditionsCloves(new Date())));
    expect(await db.$count(clovesDuos)).toBe(2);
    expect(envois("cloves-resultat").map((t) => [t.email, t.duo]).sort()).toEqual(
      [[a.email, true], [b.email, true], [c.email, true], [d.email, true], [seule.email, false]].sort(),
    );
    for (const p of autres) expect(envois("cloves-resultat").some((t) => t.email === p.email)).toBe(false);
    await avancerEditionsCloves(new Date());
    expect(envois("cloves-resultat")).toHaveLength(5);
  });

  it("duos déjà figés par une lecture du résultat (onglet Final) avant la tâche, ou en même temps : le duo est annoncé, une seule fois", async () => {
    const e = await creerEditionCloves(db, calendrier(-5, -0.01, 6));
    const [a, b] = [await femme(e), await homme(e)];
    await seChoisir(a, b);
    expect(await resultatFinal(connecte(a, e))).toEqual({ etat: "duo", identifiant: b.identifiant });
    await Promise.all([
      avancerEditionsCloves(new Date()),
      resultatFinal(connecte(b, e)),
      avancerEditionsCloves(new Date()),
      figerDuos(e.id),
    ]);
    expect(await db.$count(clovesDuos)).toBe(1);
    expect(envois("cloves-resultat").map((t) => [t.email, t.duo]).sort()).toEqual([[a.email, true], [b.email, true]].sort());
  });

  it("contenu : ni identifiant, ni identité, ni choix de l'autre ; seulement prénom, titre, duo et date du rendez-vous", async () => {
    const e = await creerEditionCloves(db, calendrier(-5, -0.01, 6));
    const a = await femme(e, { prenom: "Aminata", nom: "Diallo" });
    const b = await homme(e, { prenom: "Yao", nom: "Kouassi" });
    const c = await femme(e, { prenom: "Clarisse", nom: "Bamba" });
    await seChoisir(a, b);
    await matcher(c, b);
    await choixFinal(c, b); // sans réciprocité
    await avancerEditionsCloves(new Date());
    const resultats = envois("cloves-resultat");
    expect(resultats).toHaveLength(3);
    for (const t of resultats) {
      expect(Object.keys(t).sort()).toEqual(["date", "duo", "email", "modele", "prenom", "titre"]);
      expect(t.date).toBe(formaterDateHeure(e.rendezVousLe));
    }
    sansRienDe(resultats.find((t) => t.email === a.email), b, c);
    sansRienDe(resultats.find((t) => t.email === b.email), a, c);
    sansRienDe(resultats.find((t) => t.email === c.email), a, b);
    expect(resultats.find((t) => t.email === c.email)?.duo).toBe(false);
  });

  it("bornes : à la fermeture pile, le résultat part ; 1 ms avant, la tâche n'est pas due", async () => {
    const e = await creerEditionCloves(db, { ...calendrier(-5, 0, 6), choixFinalFermeLe: ilYA(MINUTE) });
    const [a, b] = [await femme(e), await homme(e)];
    await seChoisir(a, b);
    expect(await avancerEditionsCloves(decale(e.choixFinalFermeLe, -1))).not.toContain("resultats_choix_final");
    expect(envois("cloves-resultat")).toEqual([]);
    expect(await avancerEditionsCloves(e.choixFinalFermeLe)).toContain("resultats_choix_final");
    expect(envois("cloves-resultat").map((t) => t.duo)).toEqual([true, true]);
  });

  it("passage au rendez-vous pile : duos figés, ni résultat ni rappel périmé, et jamais ensuite ; 1 ms avant (autre édition), les deux partent", async () => {
    const tard = await creerEditionCloves(db, calendrier(-5, -0.1, 1));
    const [a, b] = [await femme(tard), await homme(tard)];
    await seChoisir(a, b);
    expect(await avancerEditionsCloves(tard.rendezVousLe)).toEqual(
      expect.arrayContaining(["resultats_choix_final", "rappel_veille"]),
    );
    expect(await db.$count(clovesDuos, eq(clovesDuos.editionId, tard.id))).toBe(1);
    expect([...envois("cloves-resultat"), ...envois("cloves-rappel")]).toEqual([]);
    await avancerEditionsCloves(new Date());
    expect([...envois("cloves-resultat"), ...envois("cloves-rappel")]).toEqual([]);

    const juste = await creerEditionCloves(db, calendrier(-5, -0.1, 1));
    const [c, d] = [await femme(juste), await homme(juste)];
    await seChoisir(c, d);
    await avancerEditionsCloves(decale(juste.rendezVousLe, -1));
    expect(destinataires(envois("cloves-resultat"))).toEqual(emails(c, d));
    expect(destinataires(envois("cloves-rappel"))).toEqual(emails(c, d));
  });

  // BUG (même cause que cloves-phase5-adverse-1, « blocage fait après la fermeture, avant le premier figement ») :
  // figerDuos relit statuts et blocages au moment où il passe, pas à la fermeture. La messagerie reste ouverte
  // jusqu'à la fin du rendez-vous : un blocage fait dans le quart d'heure entre la fermeture et le passage de la
  // tâche (personne n'ayant ouvert l'onglet Final) défait un duo réciproque à la fermeture, et l'e-mail de résultat
  // annonce « Pas de duo » aux deux, alors qu'« un blocage ultérieur ne change pas l'affichage » (spec 5.11).
  it("BUG — blocage juste après la fermeture, avant le passage de la tâche : le duo de la fermeture est quand même annoncé", async () => {
    const e = await creerEditionCloves(db, calendrier(-5, -0.005, 6));
    const [awa, yao] = [await femme(e), await homme(e)];
    await seChoisir(awa, yao);
    // Sept minutes après la fermeture, Yao bloque Awa depuis la conversation, sans ouvrir l'onglet Final.
    await bloquer(connecte(yao, e), awa.identifiant!);
    await avancerEditionsCloves(new Date());
    expect(envois("cloves-resultat").map((t) => [t.email, t.duo]).sort()).toEqual([[awa.email, true], [yao.email, true]].sort());
    expect(await db.$count(clovesDuos)).toBe(1);
  });

  it("édition archivée après la fermeture : duos figés quand même, aucun résultat ni rappel", async () => {
    const e = await creerEditionCloves(db, { ...calendrier(-5, -0.01, 0.5), statut: "archivee" });
    const [a, b] = [await femme(e), await homme(e)];
    await seChoisir(a, b);
    expect(await avancerEditionsCloves(new Date())).toEqual(expect.arrayContaining(["resultats_choix_final", "rappel_veille"]));
    expect(await db.$count(clovesDuos)).toBe(1);
    expect(programmerNotification).not.toHaveBeenCalled();
  });
});

describe("rappel la veille du rendez-vous", () => {
  it("bornes : 1 ms avant rendezVousLe − 24 h, pas encore dû ; à rendezVousLe − 24 h pile, il part", async () => {
    const e = await creerEditionCloves(db, { ...calendrier(-5, -0.1, 3), lieu: "Abidjan, Cocody" });
    const p = await femme(e);
    const veille = decale(e.rendezVousLe, -24 * HEURE);
    expect(await avancerEditionsCloves(decale(veille, -1))).not.toContain("rappel_veille");
    expect(envois("cloves-rappel")).toEqual([]);
    expect(await avancerEditionsCloves(veille)).toContain("rappel_veille");
    expect(envois("cloves-rappel")).toEqual([{ modele: "cloves-rappel", email: p.email, prenom: p.prenom, titre: e.titre,
      date: formaterDateHeure(e.rendezVousLe), lieu: "Abidjan, Cocody" }]);
  });

  it("passages simultanés : un seul rappel par confirmé, aucun aux autres statuts ; sans lieu, lieu nul", async () => {
    const e = await creerEditionCloves(db, { ...calendrier(-8, -4, 0.5), lieu: null });
    const [a, b] = [await femme(e), await homme(e)];
    await homme(e, { statut: "exclu" });
    for (const statut of ["annule", "refuse", "en_attente", "valide"] as const) await femme(e, { statut, identifiant: null });
    await Promise.all([1, 2, 3].map(() => avancerEditionsCloves(new Date())));
    expect(destinataires(envois("cloves-rappel"))).toEqual(emails(a, b));
    expect(envois("cloves-rappel").every((t) => t.lieu === null)).toBe(true);
    for (const t of envois("cloves-rappel")) {
      expect(Object.keys(t).sort()).toEqual(["date", "email", "lieu", "modele", "prenom", "titre"]);
    }
    await avancerEditionsCloves(new Date());
    expect(envois("cloves-rappel")).toHaveLength(2);
  });

  it("passage en retard, rendez-vous commencé : aucun rappel, et jamais ensuite", async () => {
    const e = await creerEditionCloves(db, calendrier(-8, -4, -0.01));
    await femme(e);
    expect(await avancerEditionsCloves(new Date())).toContain("rappel_veille");
    await avancerEditionsCloves(new Date());
    expect(envois("cloves-rappel")).toEqual([]);
  });
});

describe("e-mails de fin d'aventure rendus", () => {
  const piege = {
    email: "awa@example.com",
    prenom: `<img src=x onerror="alert(1)">`,
    titre: `Février <script>alert('x')</script> & "co"`,
  };
  const rendu = () => vi.mocked(envoyerEmail).mock.calls[0][0];
  function sansInjection(html: string) {
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&#60;script&#62;");
    // Un seul lien, le bouton vers l'espace (le rappel) ou vers l'onglet de la phase, par la connexion CLOVES
    // (ouverture, résultat) : aucune valeur saisie n'en ajoute.
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toMatch(
      /<a href="https?:\/\/[^"]+\/cloves\/(espace|connexion\?suite=\/cloves\/espace\/(profils|matchs|final))"/,
    );
  }

  it.each([true, false])("résultat (duo : %s) : prénom, titre et date échappés, texte brut lisible", async (duo) => {
    await envoyerNotification({ modele: "cloves-resultat", ...piege, duo, date: "13 février 2027 — 18:00 <b>" });
    sansInjection(rendu().html);
    expect(rendu().html).not.toContain("<b>");
    expect(rendu().sujet).not.toMatch(/script|img/);
    expect(rendu().texte).toContain(`Bonjour ${piege.prenom},`);
  });

  it("rappel : un lieu piégé reste du texte, sans lien ni attribut", async () => {
    const lieu = `"><a href="https://evil.example/">Clique</a>`;
    await envoyerNotification({ modele: "cloves-rappel", ...piege, date: "13 février 2027 — 18:00", lieu });
    sansInjection(rendu().html);
    expect(rendu().html).not.toContain(`href="https://evil`);
    expect(rendu().texte).toContain(`Lieu : ${lieu}`);
  });

  it("de la tâche à la boîte : prénom, titre et lieu piégés en base, e-mails d'ouverture, de résultat et de rappel échappés", async () => {
    // Une édition en plein choix final (ouverture), une autre fermée la veille du rendez-vous (résultat, rappel).
    const enChoix = await creerEditionCloves(db, { ...calendrier(-0.01, 3, 10), titre: piege.titre });
    const veille = await creerEditionCloves(db, { ...calendrier(-5, -0.01, 0.5), titre: piege.titre, lieu: `<i>Cocody</i>` });
    const pieges: ParticipantCloves[] = [];
    for (const e of [enChoix, veille]) {
      const [a, b] = [await femme(e, { prenom: piege.prenom }), await homme(e)];
      await seChoisir(a, b);
      pieges.push(a);
    }
    await avancerEditionsCloves(new Date());
    const pourA = vi.mocked(programmerNotification).mock.calls.map(([t]) => t)
      .filter((t) => pieges.some((p) => p.email === t.email));
    expect(new Set(pourA.map((t) => t.modele))).toEqual(new Set(["cloves-phase", "cloves-rappel", "cloves-resultat"]));
    expect(pourA.some((t) => t.modele === "cloves-phase" && t.etape === "choix_final")).toBe(true);
    for (const tache of pourA) {
      vi.mocked(envoyerEmail).mockReset();
      await envoyerNotification(tache);
      sansInjection(rendu().html);
      expect(rendu().html).not.toContain("<i>");
    }
  });
});

describe("lecture seule après la fin du rendez-vous", () => {
  it("message : écrit jusqu'à la fin du rendez-vous (finLe exclue), refusé dès qu'elle est passée", async () => {
    const e = await creerEditionCloves(db, { ...calendrierJusquau(ilYA(2 * HEURE)), finLe: dans(5 / 1440) });
    const [awa, yao] = [await femme(e), await homme(e)];
    await matcher(awa, yao);
    await envoyerMessageCloves(connecte(awa, e), yao.identifiant!, "Merci pour cette soirée !");
    const [finie] = await db.update(clovesEditions).set({ finLe: ilYA(SECONDE) }).where(eq(clovesEditions.id, e.id)).returning();
    await expect(envoyerMessageCloves(connecte(awa, finie), yao.identifiant!, "Encore un mot"))
      .rejects.toThrow("Les échanges sont terminés.");
    expect(await db.$count(clovesMessages)).toBe(1);
  });

  it("sans heure de fin : écriture jusqu'à rendezVousLe + 6 h exclue", async () => {
    const encore = await creerEditionCloves(db, calendrierJusquau(ilYA(6 * HEURE - 5 * MINUTE)));
    const fini = await creerEditionCloves(db, calendrierJusquau(ilYA(6 * HEURE + SECONDE)));
    for (const e of [encore, fini]) await matcher(await femme(e), await homme(e));
    const paire = async (e: EditionCloves) =>
      db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, e.id)).orderBy(clovesParticipants.genre);
    const [f1, h1] = await paire(encore);
    await envoyerMessageCloves(connecte(f1, encore), h1.identifiant!, "À tout à l'heure");
    const [f2, h2] = await paire(fini);
    await expect(envoyerMessageCloves(connecte(f2, fini), h2.identifiant!, "Trop tard ?")).rejects.toThrow("Les échanges sont terminés.");
    expect(await db.$count(clovesMessages)).toBe(1);
  });

  it("ni sélection ni choix final ; la conversation reste lisible avec son motif", async () => {
    const e = await creerEditionCloves(db, calendrierJusquau(dans(-1)));
    const [awa, yao] = [await femme(e), await homme(e)];
    const [autre] = [await homme(e)];
    await matcher(awa, yao);
    await db.insert(clovesMessages).values({ editionId: e.id, expediteurId: yao.id, destinataireId: awa.id, contenu: "Bonsoir !" });
    await expect(basculerSelection(connecte(awa, e), autre.identifiant!)).rejects.toThrow("La sélection des profils n’est pas ouverte en ce moment.");
    await expect(choisirFinal(connecte(awa, e), yao.identifiant!)).rejects.toThrow("Le choix final n’est pas ouvert en ce moment.");
    expect(await db.$count(clovesSelections)).toBe(2);
    expect(await db.$count(clovesChoixFinaux)).toBe(0);
    expect(await conversation(connecte(awa, e), yao.identifiant!)).toMatchObject({
      messages: [{ deMoi: false, contenu: "Bonsoir !" }],
      ouverte: false,
      motifFermeture: "Les échanges sont terminés.",
    });
  });

  // Signaler et bloquer restent permis en lecture seule (choix de la phase 4, épinglé par cloves-phase4-adverse-1 et
  // cloves-conversation-action) : ils ne doivent rien changer à ce qui est figé.
  it("blocage tardif (encore permis en lecture seule) : le duo figé, la vue de l'admin et les choix restent", async () => {
    const e = await creerEditionCloves(db, { ...calendrierJusquau(dans(-1)), statut: "archivee" });
    const [awa, yao] = [await femme(e), await homme(e)];
    await seChoisir(awa, yao);
    await avancerEditionsCloves(new Date()); // duos figés ; édition archivée : aucun e-mail
    expect(programmerNotification).not.toHaveBeenCalled();
    await connecter(yao.email);
    expect(await bloquerAction(awa.identifiant!, null, formulaire())).toEqual({ ok: true });
    expect(await resultatFinal(connecte(awa, e))).toEqual({ etat: "duo", identifiant: yao.identifiant });
    expect(await resultatFinal(connecte(yao, e))).toEqual({ etat: "duo", identifiant: awa.identifiant });
    expect(await rendezVousAdmin(e.id)).toMatchObject({ disponible: true, duos: [{ femme: { identifiant: awa.identifiant } }] });
    await expect(choisirFinal(connecte(yao, e), awa.identifiant!)).rejects.toThrow("Le choix final n’est pas ouvert en ce moment.");
    expect(await db.$count(clovesChoixFinaux)).toBe(2);
  });
});

describe("espace fermé 30 jours après le rendez-vous", () => {
  it("bornes : 30 jours moins 5 minutes après le rendez-vous, encore ouvert ; 30 jours et une seconde, « Cette édition est terminée »", async () => {
    const ouverte = await creerEditionCloves(db, { ...calendrierJusquau(ilYA(30 * JOUR - 5 * MINUTE)), statut: "archivee" });
    const p = await femme(ouverte);
    await connecter(p.email);
    expect((await exigerParticipant()).id).toBe(p.id);

    const fermee = await creerEditionCloves(db, { ...calendrierJusquau(ilYA(30 * JOUR + SECONDE)), statut: "archivee" });
    const q = await femme(fermee);
    await connecter(q.email);
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/terminee");
  });

  it("aucune écriture par les Server Functions : ni message, ni signalement, ni blocage, ni sélection, ni choix final", async () => {
    const e = await creerEditionCloves(db, { ...calendrierJusquau(dans(-31)), statut: "archivee" });
    const [awa, yao] = [await femme(e), await homme(e)];
    await matcher(awa, yao);
    const [m] = await db
      .insert(clovesMessages)
      .values({ editionId: e.id, expediteurId: yao.id, destinataireId: awa.id, contenu: "Bonsoir !" })
      .returning();
    await connecter(awa.email);
    const termine = { ok: false, message: "Cette édition est terminée : ton espace est fermé." };
    expect(await envoyerMessageAction(yao.identifiant!, null, formulaire({ texte: "Tu es là ?" }))).toEqual(termine);
    expect(
      await signalerAction(yao.identifiant!, null, formulaire({ messageId: String(m.id), motif: "Insultes", aussiBloquer: "on" })),
    ).toEqual(termine);
    expect(await bloquerAction(yao.identifiant!, null, formulaire())).toEqual(termine);
    // Identifiant trafiqué : même réponse, aucun oracle.
    expect(await bloquerAction("CLV-999", null, formulaire())).toEqual(termine);
    await expect(basculerSelectionCloves(yao.identifiant!)).rejects.toThrow("redirect:/cloves/terminee");
    await expect(choisirFinalCloves(yao.identifiant!)).rejects.toThrow("redirect:/cloves/terminee");
    expect([
      await db.$count(clovesMessages),
      await db.$count(clovesSignalements),
      await db.$count(clovesBlocages),
      await db.$count(clovesSelections),
      await db.$count(clovesChoixFinaux),
    ]).toEqual([1, 0, 0, 2, 0]);
  });

  // BUG : etatEspace regarde la fin du rendez-vous (finLe) avant la limite des 30 jours, et ordreCalendrierValide
  // n'impose aucune borne haute à finLe : une fin saisie au-delà de rendezVousLe + 30 jours (faute de frappe sur le
  // mois) est acceptée à la création, puis garde l'espace « ouvert » (messagerie comprise, phase rendez_vous)
  // jusqu'à finLe ; /cloves/terminee n'arrive qu'après, au lieu de rendezVousLe + 30 jours. Deux corrections
  // possibles, toutes deux acceptées ici : refuser une telle fin à la création, ou fermer l'espace à
  // rendezVousLe + 30 jours quelle que soit finLe.
  it("BUG — fin du rendez-vous saisie au-delà de 30 jours : refusée, ou l'espace ferme quand même à rendezVousLe + 30 jours", async () => {
    const rdv = dans(60);
    const finLe = decale(rdv, 31 * JOUR);
    const refusee = await creerEdition({
      titre: "Édition test", accroche: "Accroche.", reglement: "Règlement de test.", prixMembre: 15_000, prixNonMembre: 25_000,
      ...calendrierJusquau(rdv), finLe,
    }).then(
      () => false,
      (erreur: unknown) => {
        if (erreur instanceof ErreurCloves) return true;
        throw erreur;
      },
    );
    if (refusee) return;
    expect(etatEspace({ rendezVousLe: rdv, finLe }, decale(rdv, 30 * JOUR + HEURE))).toBe("termine");
    const e = await creerEditionCloves(db, { ...calendrierJusquau(ilYA(30 * JOUR + HEURE)), finLe: dans(1) });
    const p = await femme(e);
    await connecter(p.email);
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/terminee");
  });
});

// ---------- Purge J+90 ----------

/**
 * Édition remplie de tous les statuts : Aminata et Yao se sont choisis (duo figé), Clarisse a choisi Yao sans
 * réciprocité puis l'a bloqué, Yao a signalé un message d'Aminata ; un exclu, une refusée, un annulé, une
 * inscription en attente ; un paiement, une exclusion, des tâches faites.
 */
async function remplir(e: EditionCloves) {
  const a = await femme(e, { prenom: "Aminata", nom: "Diallo", interets: ["Danse", "Aminata Diallo"] });
  const b = await homme(e, { prenom: "Yao", nom: "Kouassi" });
  const c = await femme(e, { prenom: "Clarisse", nom: "Bamba" });
  const exclu = await homme(e, { prenom: "Eric", nom: "Zadi", statut: "exclu", motifExclusion: "Insultes", exclureLe: decale(e.rendezVousLe, -9 * JOUR) });
  const refuse = await femme(e, { prenom: "Rita", nom: "Yeo", statut: "refuse", identifiant: null, motifRefus: "Profil incomplet" });
  const annule = await homme(e, { prenom: "Ange", nom: "Tano", statut: "annule", identifiant: null, annuleLe: e.selectionOuverteLe });
  const enAttente = await femme(e, { prenom: "Edwige", nom: "Gbagbo", statut: "en_attente", identifiant: null });
  await matcher(a, b);
  await selection(c, b);
  await blocage(c, b);
  await choixFinal(a, b);
  await choixFinal(b, a);
  await figerDuos(e.id);
  const [m] = await db
    .insert(clovesMessages)
    .values({ editionId: e.id, expediteurId: a.id, destinataireId: b.id, contenu: "Bonjour Yao !" })
    .returning();
  await db.insert(clovesMessages).values({ editionId: e.id, expediteurId: b.id, destinataireId: a.id, contenu: "Bonsoir !" });
  await db.insert(clovesSignalements).values({ editionId: e.id, messageId: m.id, auteurId: b.id, cibleId: a.id, motif: "Insistante" });
  await db.insert(clovesPaiements).values({ reference: `CLANS-CLV-P${e.id}`, participantId: a.id, editionId: e.id, montant: 25000,
    tarif: "non_membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "2250101010101", statut: "reussi" });
  await db.insert(clovesExclusions).values({ editionId: e.id, email: exclu.email, telephone: exclu.telephone, motif: "Insultes" });
  await db.insert(clovesTachesFaites).values({ editionId: e.id, cle: "email_selection" });
  return { a, b, c, tous: [a, b, c, exclu, refuse, annule, enAttente] };
}
/** Sélections, blocages, messages, signalements, choix finaux et duos de l'édition. */
const affinites = async (editionId: number) =>
  Promise.all(
    [clovesSelections, clovesBlocages, clovesMessages, clovesSignalements, clovesChoixFinaux, clovesDuos].map((t) =>
      db.$count(t, eq(t.editionId, editionId)),
    ),
  );
const AFFINITES_REMPLIES = [3, 1, 2, 1, 2, 1];
const participantsDe = (editionId: number) =>
  db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, editionId)).orderBy(clovesParticipants.id);
const tachesDe = (editionId: number) =>
  db.select().from(clovesTachesFaites).where(eq(clovesTachesFaites.editionId, editionId)).orderBy(clovesTachesFaites.cle);
const releveDe = async (editionId: number) =>
  (await db.select({ releve: clovesEditions.statistiquesFigees }).from(clovesEditions).where(eq(clovesEditions.id, editionId)))[0]
    .releve;
/** Relevé attendu pour une édition remplie par `remplir`. */
const RELEVE_REMPLI = {
  edition: { confirmes: { femmes: 2, hommes: 1, total: 3 }, matchs: 1, signalementsEnAttente: 1 },
  matching: { participants: 3, selections: 3, matchs: 1, sansMatch: 1 },
  profils: { genres: { femmes: 2, hommes: 1, total: 3 } },
  duos: 1,
};
/** Toutes les chaînes d'une valeur JSON (clés exclues). */
function chaines(valeur: unknown): string[] {
  if (typeof valeur === "string") return [valeur];
  if (Array.isArray(valeur)) return valeur.flatMap(chaines);
  if (valeur && typeof valeur === "object") return Object.values(valeur).flatMap(chaines);
  return [];
}

describe("purge J+90", () => {
  it("tous les statuts effacés (confirmé, exclu, refusé, annulé, en attente) ; rien d'autre ne change sur la fiche ; paiements, exclusions et tâches faites gardés", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    await remplir(e);
    const [avant, paiementsAvant, exclusionsAvant, tachesAvant] = await Promise.all([
      participantsDe(e.id),
      db.select().from(clovesPaiements),
      db.select().from(clovesExclusions),
      tachesDe(e.id),
    ]);
    expect(await affinites(e.id)).toEqual(AFFINITES_REMPLIES);
    expect(await purgerEdition(e.id)).toBe(7);
    expect(await affinites(e.id)).toEqual([0, 0, 0, 0, 0, 0]);
    const apres = await participantsDe(e.id);
    expect(apres).toHaveLength(7);
    for (const p of apres) {
      const ancien = avant.find((x) => x.id === p.id)!;
      expect(p).toEqual({ ...ancien, presentation: null, dateNaissance: null, interets: [], purgeLe: expect.any(Date) });
    }
    expect(await db.select().from(clovesPaiements)).toEqual(paiementsAvant);
    expect(await db.select().from(clovesExclusions)).toEqual(exclusionsAvant);
    expect(await tachesDe(e.id)).toEqual(tachesAvant);
  });

  it("relevé : seulement des nombres et des libellés connus, jamais un id, un CLV, un nom, un e-mail ou un téléphone (même un « intérêt » saisi hors liste)", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    const { tous } = await remplir(e);
    await purgerEdition(e.id);
    const releve = await releveDe(e.id);
    expect(Object.keys(releve as object).sort()).toEqual(["duos", "edition", "matching", "profils"]);
    expect(releve).toMatchObject(RELEVE_REMPLI);
    expect(chaines(releve).filter((s) => !INTERETS_CLOVES.includes(s) && !/^\d+–\d+ ans$/.test(s))).toEqual([]);
    sansRienDe(releve, ...tous);
    expect(JSON.stringify(releve)).not.toMatch(/CLV-|@|[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("deux purges simultanées : une seule efface, le relevé garde les chiffres d'avant (jamais des zéros)", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    await remplir(e);
    expect((await Promise.all([purgerEdition(e.id), purgerEdition(e.id)])).sort()).toEqual([0, 7]);
    expect(await releveDe(e.id)).toMatchObject(RELEVE_REMPLI);
    expect(await affinites(e.id)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("purge et tâche périodique en même temps (deux passages) : purge faite une fois, relevé des chiffres d'avant", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    await remplir(e);
    const [, faitesA, faitesB] = await Promise.all([
      purgerEdition(e.id),
      avancerEditionsCloves(new Date()),
      avancerEditionsCloves(new Date()),
    ]);
    expect([...faitesA, ...faitesB].filter((cle) => cle === "purge")).toHaveLength(1);
    expect(await releveDe(e.id)).toMatchObject(RELEVE_REMPLI);
    expect(await affinites(e.id)).toEqual([0, 0, 0, 0, 0, 0]);
    expect((await participantsDe(e.id)).every((p) => p.purgeLe !== null && p.dateNaissance === null)).toBe(true);
  });

  it("second passage après des données arrivées ensuite : elles sont purgées, le relevé du premier passage reste", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    const { b } = await remplir(e);
    await purgerEdition(e.id);
    const releve = await releveDe(e.id);
    const tardive = await femme(e, { prenom: "Tardive" });
    await selection(tardive, b);
    await db.insert(clovesMessages).values({ editionId: e.id, expediteurId: tardive.id, destinataireId: b.id, contenu: "Coucou" });
    expect(await purgerEdition(e.id)).toBe(1);
    expect(await affinites(e.id)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await releveDe(e.id)).toEqual(releve);
    expect(releve).toMatchObject(RELEVE_REMPLI);
  });

  it("bornes : 5 minutes avant J+90, ni la purge ni la tâche ne touchent à rien ; une seconde après, la tâche purge", async () => {
    const tot = await creerEditionCloves(db, { statut: "archivee", ...calendrierJusquau(ilYA(90 * JOUR - 5 * MINUTE)) });
    await remplir(tot);
    await expect(purgerEdition(tot.id)).rejects.toThrow("Les données d’une édition ne se purgent que 90 jours après son rendez-vous.");
    expect(await avancerEditionsCloves(new Date())).not.toContain("purge");
    expect(await affinites(tot.id)).toEqual(AFFINITES_REMPLIES);
    expect(await releveDe(tot.id)).toBeNull();
    expect((await participantsDe(tot.id)).every((p) => p.purgeLe === null)).toBe(true);

    const echue = await creerEditionCloves(db, { statut: "archivee", ...calendrierJusquau(ilYA(90 * JOUR + SECONDE)) });
    await remplir(echue);
    expect(await avancerEditionsCloves(new Date())).toContain("purge");
    expect(await affinites(echue.id)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await releveDe(echue.id)).toMatchObject(RELEVE_REMPLI);
    expect(await affinites(tot.id)).toEqual(AFFINITES_REMPLIES);
  });

  it("autres éditions jamais touchées, même purgeables : purgerEdition ne vise que la sienne", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    const voisine = await creerEditionCloves(db, { statut: "archivee", ...passee(95) });
    await remplir(e);
    await remplir(voisine);
    const [participantsVoisine, tachesVoisine] = [await participantsDe(voisine.id), await tachesDe(voisine.id)];
    await purgerEdition(e.id);
    expect(await affinites(voisine.id)).toEqual(AFFINITES_REMPLIES);
    expect(await participantsDe(voisine.id)).toEqual(participantsVoisine);
    expect(await tachesDe(voisine.id)).toEqual(tachesVoisine);
    expect(await releveDe(voisine.id)).toBeNull();
    expect(await db.$count(clovesPaiements, eq(clovesPaiements.editionId, voisine.id))).toBe(1);
  });

  it("après la purge : aucun duo refiguré, la rubrique Rendez-vous ne montre plus de duo et date la purge", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    await remplir(e);
    await purgerEdition(e.id);
    expect(await figerDuos(e.id)).toBe(0);
    const vue = await rendezVousAdmin(e.id);
    expect(vue).toMatchObject({ disponible: true, duos: [], purgeeLe: expect.any(Date) });
    expect(await db.$count(clovesDuos)).toBe(0);
  });
});
