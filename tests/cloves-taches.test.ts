import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import {
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesTachesFaites,
} from "@/lib/db/schema";
import type { TacheNotification } from "@/lib/jobs";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

// Le code testé utilise la base en mémoire à la place de PostgreSQL.
const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails, Meta et envoi d'e-mails : simulés.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("@/lib/meta-conversions", () => ({ signalerAMeta: vi.fn() }));
vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const { formaterDateHeure } = await import("@/lib/membres");
const { avancerEditionsCloves } = await import("@/lib/cloves/taches");
const { confirmerPaiementCloves, enregistrerPaiementCloves, marquerPaiementClovesEchoue } = await import("@/lib/cloves/paiements");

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
  vi.mocked(envoyerEmail).mockReset();
});

const statutDe = async (id: string) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];
/** Une minute après l'ouverture de la sélection de l'édition. */
const apres = (edition: EditionCloves) => new Date(edition.selectionOuverteLe.getTime() + 60_000);

it("à l'ouverture de la sélection : annule les non réglés, prévient par e-mail, une seule fois", async () => {
  const edition = await creerEditionCloves(db);
  const enAttente = await creerParticipantCloves(db, edition.id, { statut: "en_attente", identifiant: null });
  const valide = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, genre: "homme" });
  const confirme = await creerParticipantCloves(db, edition.id);
  const refuse = await creerParticipantCloves(db, edition.id, { statut: "refuse", identifiant: null });
  expect(await avancerEditionsCloves(apres(edition))).toEqual(["annulation_non_payes", "email_selection"]);
  expect(await statutDe(enAttente.id)).toMatchObject({ statut: "annule", annuleLe: expect.any(Date) });
  expect((await statutDe(valide.id)).statut).toBe("annule");
  expect((await statutDe(confirme.id)).statut).toBe("confirme");
  expect((await statutDe(refuse.id)).statut).toBe("refuse");
  const envois = vi.mocked(programmerNotification).mock.calls.map(([t]) => t).filter((t) => t.modele === "cloves-annule");
  expect(envois).toEqual(
    expect.arrayContaining([
      { modele: "cloves-annule", email: enAttente.email, prenom: enAttente.prenom, titre: edition.titre },
      { modele: "cloves-annule", email: valide.email, prenom: valide.prenom, titre: edition.titre },
    ]),
  );
  expect(envois).toHaveLength(2);
  expect(await avancerEditionsCloves(apres(edition))).toEqual([]);
  // Les deux annulations et l'e-mail de sélection du participant confirmé.
  expect(programmerNotification).toHaveBeenCalledTimes(3);
});

it("avant l'ouverture de la sélection : rien", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null });
  expect(await avancerEditionsCloves(new Date(edition.selectionOuverteLe.getTime() - 60_000))).toEqual([]);
  expect((await statutDe(p.id)).statut).toBe("valide");
});

it("édition en brouillon : ignorée", async () => {
  const edition = await creerEditionCloves(db, { statut: "brouillon" });
  expect(await avancerEditionsCloves(apres(edition))).toEqual([]);
});

it("l'annulation ne touche que l'édition échue (ici archivée), pas une édition dont la sélection n'a pas commencé", async () => {
  const jour = 86_400_000;
  // Seule la sélection (et la clôture des inscriptions qui la précède) est passée : aucune autre échéance échue.
  const echue = await creerEditionCloves(db, {
    statut: "archivee",
    inscriptionsFermeesLe: new Date(Date.now() - 2 * jour),
    selectionOuverteLe: new Date(Date.now() - jour),
  });
  const future = await creerEditionCloves(db);
  const annulable = await creerParticipantCloves(db, echue.id, { statut: "valide", identifiant: null });
  const epargne = await creerParticipantCloves(db, future.id, { statut: "valide", identifiant: null });

  // L'e-mail de sélection est échu lui aussi, mais une édition archivée n'en envoie pas (clé notée faite).
  expect(await avancerEditionsCloves(new Date())).toEqual(["annulation_non_payes", "email_selection"]);
  expect((await statutDe(annulable.id)).statut).toBe("annule");
  expect(await statutDe(epargne.id)).toMatchObject({ statut: "valide", annuleLe: null });
  expect(programmerNotification).toHaveBeenCalledTimes(1);
  expect(programmerNotification).toHaveBeenCalledWith({
    modele: "cloves-annule",
    email: annulable.email,
    prenom: annulable.prenom,
    titre: echue.titre,
  });
  // Seule l'édition échue a ses clés réservées : aucune ligne pour l'édition future.
  const taches = await db.select().from(clovesTachesFaites);
  expect(taches.map(({ editionId, cle }) => ({ editionId, cle }))).toEqual([
    { editionId: echue.id, cle: "annulation_non_payes" },
    { editionId: echue.id, cle: "email_selection" },
  ]);
});

it("un e-mail en échec n'empêche ni l'annulation ni les autres e-mails", async () => {
  const edition = await creerEditionCloves(db);
  const [a, b] = [
    await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null }),
    await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, genre: "homme" }),
  ];
  vi.mocked(programmerNotification).mockRejectedValueOnce(new Error("file indisponible"));
  const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await avancerEditionsCloves(apres(edition))).toEqual(["annulation_non_payes", "email_selection"]);
  expect([(await statutDe(a.id)).statut, (await statutDe(b.id)).statut]).toEqual(["annule", "annule"]);
  expect(programmerNotification).toHaveBeenCalledTimes(2);
  expect(erreurs).toHaveBeenCalled();
  erreurs.mockRestore();
});

it("tâche en échec : la réservation est libérée, nouvel essai au passage suivant", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null });
  const panne = vi.spyOn(db, "update").mockImplementationOnce(() => {
    throw new Error("base indisponible");
  });
  const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await avancerEditionsCloves(apres(edition))).not.toContain("annulation_non_payes");
  expect(erreurs).toHaveBeenCalled();
  expect((await statutDe(p.id)).statut).toBe("valide");
  expect(await db.select().from(clovesTachesFaites).where(eq(clovesTachesFaites.cle, "annulation_non_payes"))).toEqual([]);
  panne.mockRestore();
  erreurs.mockRestore();

  expect(await avancerEditionsCloves(apres(edition))).toContain("annulation_non_payes");
  expect((await statutDe(p.id)).statut).toBe("annule");
});

// Revue (parcours complet, étape 6) : un paiement lancé avant l'ouverture de la sélection et encore en attente
// garde la place jusqu'à son issue ; la clôture ne l'annule plus ni ne lui écrit « inscription annulée »
// (spec 5.11 : un paiement lancé avant la limite et confirmé après est accepté). Remplace l'ancienne attente
// « annulé par la clôture, puis place rendue à la confirmation ».
it("paiement lancé avant l'ouverture et encore en attente : la clôture garde la place jusqu'à sa confirmation", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, confirmeLe: null });
  const reference = "CLANS-CLV-TACHE1";
  await enregistrerPaiementCloves(p.id, { reference, operateur: "orange", pays: "CI", telephoneDebite: "2250101010101" });
  expect(await avancerEditionsCloves(apres(edition))).toContain("annulation_non_payes");
  expect(await statutDe(p.id)).toMatchObject({ statut: "valide", annuleLe: null });
  const annulations = () =>
    vi.mocked(programmerNotification).mock.calls.filter(([t]) => t.modele === "cloves-annule");
  expect(annulations()).toEqual([]);
  // Passage suivant de la tâche : toujours gardée.
  expect(await avancerEditionsCloves(new Date(apres(edition).getTime() + 15 * 60_000))).toEqual([]);
  expect((await statutDe(p.id)).statut).toBe("valide");

  expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "confirme", participantId: p.id });
  expect(await statutDe(p.id)).toMatchObject({
    statut: "confirme",
    identifiant: expect.stringMatching(/^CLV-\d{3}$/),
    annuleLe: null,
  });
  expect(annulations()).toEqual([]);
});

it("paiement en attente à l'ouverture puis refusé : inscription annulée à ce moment-là, avec l'email", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, confirmeLe: null });
  const reference = "CLANS-CLV-TACHE2";
  await enregistrerPaiementCloves(p.id, { reference, operateur: "orange", pays: "CI", telephoneDebite: "2250101010101" });
  await avancerEditionsCloves(apres(edition));
  expect((await statutDe(p.id)).statut).toBe("valide");

  await marquerPaiementClovesEchoue(reference, "echoue");
  expect(await statutDe(p.id)).toMatchObject({ statut: "annule", annuleLe: expect.any(Date) });
  expect(programmerNotification).toHaveBeenCalledWith({
    modele: "cloves-annule",
    email: p.email,
    prenom: p.prenom,
    titre: edition.titre,
  });
});

it("paiement en attente à l'ouverture, sans réponse au bout de 24 h : annulée au passage suivant de la tâche", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, confirmeLe: null });
  const reference = "CLANS-CLV-TACHE3";
  await enregistrerPaiementCloves(p.id, { reference, operateur: "orange", pays: "CI", telephoneDebite: "2250101010101" });
  await avancerEditionsCloves(apres(edition));
  expect((await statutDe(p.id)).statut).toBe("valide");

  // Plus relu par la relecture automatique (24 h) : son issue n'arrivera plus.
  await db
    .update(clovesPaiements)
    .set({ creeLe: new Date(Date.now() - 25 * 3_600_000) })
    .where(eq(clovesPaiements.reference, reference));
  expect(await avancerEditionsCloves(new Date(apres(edition).getTime() + 15 * 60_000))).toEqual([]);
  expect((await statutDe(p.id)).statut).toBe("annule");
  expect(vi.mocked(programmerNotification).mock.calls.filter(([t]) => t.modele === "cloves-annule")).toHaveLength(1);
});

it("e-mail cloves-annule : prénom échappé, texte de la clôture, sans bouton", async () => {
  await envoyerNotification({
    modele: "cloves-annule",
    email: "awa@example.com",
    prenom: "<Awa>",
    titre: "Édition février 2027",
  });
  const [{ a, sujet, texte, html }] = vi.mocked(envoyerEmail).mock.calls[0];
  expect(a).toBe("awa@example.com");
  expect(sujet).toBe("CLOVES : ton inscription est annulée");
  expect(html).toContain("Bonjour &#60;Awa&#62;,");
  expect(texte).toContain(
    "La sélection des profils de CLOVES · Édition février 2027 a commencé : ton inscription, qui n’avait pas été finalisée (validation ou paiement), est annulée.",
  );
  expect(texte).toContain("Nous espérons te retrouver à une prochaine édition !");
  expect(html).not.toContain("<a href");
});

describe("e-mails de phase", () => {
  type EmailPhase = Extract<TacheNotification, { modele: "cloves-phase" }>;
  const phasesEnvoyees = () => vi.mocked(programmerNotification).mock.calls.map(([t]) => t)
    .filter((t): t is EmailPhase => t.modele === "cloves-phase");
  const juste = (date: Date) => new Date(date.getTime() + 60_000);

  it("ouverture de la sélection : un e-mail par participant confirmé, une seule fois", async () => {
    const edition = await creerEditionCloves(db);
    const femme = await creerParticipantCloves(db, edition.id);
    const homme = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    await creerParticipantCloves(db, edition.id, { genre: "homme", statut: "exclu" });
    expect(await avancerEditionsCloves(juste(edition.selectionOuverteLe))).toEqual(["annulation_non_payes", "email_selection"]);
    const attendu = (p: ParticipantCloves): EmailPhase => ({ modele: "cloves-phase", etape: "selection", email: p.email,
      prenom: p.prenom, titre: edition.titre, dateLimite: formaterDateHeure(edition.matchsRevelesLe) });
    expect(phasesEnvoyees()).toEqual(expect.arrayContaining([attendu(femme), attendu(homme)]));
    expect(phasesEnvoyees()).toHaveLength(2);
    await avancerEditionsCloves(juste(edition.selectionOuverteLe));
    expect(phasesEnvoyees()).toHaveLength(2);
  });
  it("révélation des matchs : chaque confirmé est prévenu, avec la date du rendez-vous", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id);
    await avancerEditionsCloves(juste(edition.selectionOuverteLe));
    vi.mocked(programmerNotification).mockClear();
    expect(await avancerEditionsCloves(juste(edition.matchsRevelesLe))).toEqual(["email_matchs"]);
    expect(phasesEnvoyees()).toEqual([{ modele: "cloves-phase", etape: "matchs", email: p.email, prenom: p.prenom,
      titre: edition.titre, dateLimite: formaterDateHeure(edition.rendezVousLe) }]);
  });
  it("en retard après la révélation des matchs : pas d'e-mail de sélection périmé (Review Focus 3)", async () => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id);
    expect(await avancerEditionsCloves(juste(edition.matchsRevelesLe)))
      .toEqual(["annulation_non_payes", "email_selection", "email_matchs"]);
    expect(phasesEnvoyees().map((t) => t.etape)).toEqual(["matchs"]);
  });
  it("en retard pendant le choix final : l'e-mail des matchs part encore", async () => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id);
    await avancerEditionsCloves(juste(edition.selectionOuverteLe));
    vi.mocked(programmerNotification).mockClear();
    // L'e-mail d'ouverture du choix final (phase 5) est échu au même passage : sans match, personne ne le reçoit.
    expect(await avancerEditionsCloves(juste(edition.choixFinalOuvertLe))).toEqual(["email_matchs", "email_choix_final"]);
    expect(phasesEnvoyees().map((t) => t.etape)).toEqual(["matchs"]);
  });
  it("en retard après le rendez-vous : clé notée, aucun e-mail des matchs", async () => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id);
    await avancerEditionsCloves(juste(edition.selectionOuverteLe));
    vi.mocked(programmerNotification).mockClear();
    // Les tâches de fin d'aventure (phase 5) sont échues elles aussi, sans e-mail périmé. Le résultat du choix
    // final échoue ici, retenté au passage suivant : figerDuos juge la fermeture sur l'heure réelle, antérieure
    // à cette date simulée.
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await avancerEditionsCloves(juste(edition.rendezVousLe)))
      .toEqual(["email_matchs", "email_choix_final", "rappel_veille"]);
    erreurs.mockRestore();
    expect(phasesEnvoyees()).toEqual([]);
    expect(programmerNotification).not.toHaveBeenCalled();
  });
  it("un envoi en échec n'empêche pas les autres, et rien n'est renvoyé", async () => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id);
    const homme = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    vi.mocked(programmerNotification).mockImplementation(async (tache) => {
      if (tache.email === homme.email) throw new Error("file indisponible");
    });
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await avancerEditionsCloves(juste(edition.selectionOuverteLe))).toEqual(["annulation_non_payes", "email_selection"]);
    expect(programmerNotification).toHaveBeenCalledTimes(2);
    // Clé gardée malgré l'échec : le confirmé déjà prévenu ne reçoit pas l'e-mail une seconde fois.
    expect(await avancerEditionsCloves(juste(edition.selectionOuverteLe))).toEqual([]);
    expect(programmerNotification).toHaveBeenCalledTimes(2);
    // Le journal désigne le participant non prévenu, sans son adresse ni son prénom.
    expect(erreurs).toHaveBeenCalledWith("CLOVES : email de phase « selection » non programmé", {
      participantId: homme.id,
      erreur: expect.any(Error),
    });
    erreurs.mockRestore();
  });
  it("édition archivée : aucun e-mail de phase", async () => {
    const edition = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, edition.id);
    await avancerEditionsCloves(juste(edition.matchsRevelesLe));
    expect(phasesEnvoyees()).toEqual([]);
  });
});

describe("fin d'aventure", () => {
  const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
  /** Sélection passée ; choix final ouvert, fermé et rendez-vous à `n` jours d'ici. */
  const calendrier = (ouverture: number, fermeture: number, rdv: number) => ({
    inscriptionsFermeesLe: dans(-40), selectionOuverteLe: dans(-35), matchsRevelesLe: dans(-25),
    choixFinalOuvertLe: dans(ouverture), choixFinalFermeLe: dans(fermeture), rendezVousLe: dans(rdv),
  });
  type Envoi<M extends TacheNotification["modele"]> = Extract<TacheNotification, { modele: M }>;
  const envois = <M extends TacheNotification["modele"]>(modele: M) =>
    vi.mocked(programmerNotification).mock.calls.map(([t]) => t).filter((t): t is Envoi<M> => t.modele === modele);
  const matcher = (a: ParticipantCloves, b: ParticipantCloves) => db.insert(clovesSelections).values([
    { editionId: a.editionId, auteurId: a.id, cibleId: b.id }, { editionId: a.editionId, auteurId: b.id, cibleId: a.id },
  ]);
  const choixFinal = (a: ParticipantCloves, b: ParticipantCloves) =>
    db.insert(clovesChoixFinaux).values({ participantId: a.id, editionId: a.editionId, cibleId: b.id });

  it("ouverture du choix final : e-mail aux seuls participants qui ont un match disponible (Review Focus 3)", async () => {
    const e = await creerEditionCloves(db, calendrier(-0.01, 3, 10));
    const [a, c] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id)];
    const [b, d] = [await creerParticipantCloves(db, e.id, { genre: "homme" }), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await creerParticipantCloves(db, e.id, { genre: "homme" }); // aucun match
    await matcher(a, b);
    await matcher(c, d);
    await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: d.id, cibleId: c.id });
    // Seul match de g : h, exclu depuis. Ce match n'est plus disponible : ni g ni h ne sont prévenus.
    const [g, h] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await matcher(g, h);
    await db.update(clovesParticipants).set({ statut: "exclu" }).where(eq(clovesParticipants.id, h.id));
    expect(await avancerEditionsCloves(new Date())).toContain("email_choix_final");
    const ouverture = () => envois("cloves-phase").filter((t) => t.etape === "choix_final");
    expect(ouverture().map((t) => t.email).sort()).toEqual([a.email, b.email].sort());
    expect(ouverture()[0]).toMatchObject({ titre: e.titre, dateLimite: formaterDateHeure(e.choixFinalFermeLe) });
    await avancerEditionsCloves(new Date());
    expect(ouverture()).toHaveLength(2);
  });
  it("fermeture du choix final : duos figés, résultat à chaque confirmé, une seule fois", async () => {
    const e = await creerEditionCloves(db, calendrier(-5, -0.01, 6));
    const [a, c] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id)];
    const b = await creerParticipantCloves(db, e.id, { genre: "homme" });
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "exclu" });
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    expect(await avancerEditionsCloves(new Date())).toContain("resultats_choix_final");
    expect(await db.select().from(clovesDuos)).toHaveLength(1);
    const resultat = (p: ParticipantCloves, duo: boolean): Envoi<"cloves-resultat"> => ({ modele: "cloves-resultat",
      email: p.email, prenom: p.prenom, titre: e.titre, duo, date: formaterDateHeure(e.rendezVousLe) });
    expect(envois("cloves-resultat")).toEqual(expect.arrayContaining([resultat(a, true), resultat(b, true), resultat(c, false)]));
    expect(envois("cloves-resultat")).toHaveLength(3);
    await avancerEditionsCloves(new Date());
    expect(envois("cloves-resultat")).toHaveLength(3);
  });
  it("la veille du rendez-vous : rappel avec date, heure et lieu aux participants confirmés", async () => {
    const e = await creerEditionCloves(db, { ...calendrier(-8, -4, 0.5), lieu: "Abidjan, Cocody" });
    const p = await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "exclu" });
    expect(await avancerEditionsCloves(new Date())).toContain("rappel_veille");
    expect(envois("cloves-rappel")).toEqual([{ modele: "cloves-rappel", email: p.email, prenom: p.prenom, titre: e.titre,
      date: formaterDateHeure(e.rendezVousLe), lieu: "Abidjan, Cocody" }]);
  });
  it("en retard après le rendez-vous : duos figés, mais ni résultat ni rappel périmé", async () => {
    const e = await creerEditionCloves(db, calendrier(-8, -4, -0.1));
    const [a, b] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    expect(await avancerEditionsCloves(new Date())).toEqual(expect.arrayContaining(["resultats_choix_final", "rappel_veille"]));
    expect(await db.select().from(clovesDuos)).toHaveLength(1);
    expect([...envois("cloves-resultat"), ...envois("cloves-rappel")]).toEqual([]);
  });
});
