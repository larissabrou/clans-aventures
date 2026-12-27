import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import {
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesParticipants,
  clovesSelections,
  type StatutParticipant,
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

const { choisirFinal, figerDuos, rendezVousAdmin, resultatFinal } = await import("@/lib/cloves/final");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-5),
  choixFinalOuvertLe: dans(2), choixFinalFermeLe: dans(5), rendezVousLe: dans(12) };
const EN_CHOIX_FINAL = { inscriptionsFermeesLe: dans(-25), selectionOuverteLe: dans(-20), matchsRevelesLe: dans(-10),
  choixFinalOuvertLe: dans(-1), choixFinalFermeLe: dans(2), rendezVousLe: dans(9) };
const APRES_FERMETURE = { inscriptionsFermeesLe: dans(-30), selectionOuverteLe: dans(-25), matchsRevelesLe: dans(-15),
  choixFinalOuvertLe: dans(-5), choixFinalFermeLe: dans(-1), rendezVousLe: dans(6) };

let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  edition = await creerEditionCloves(db, EN_CHOIX_FINAL);
});
async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
}
type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
const femme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, valeurs);
const homme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, { genre: "homme", ...valeurs });
const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await choisir(a, b);
  await choisir(b, a);
};
const bloquer = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
/** Choix final inséré directement (hors des règles de choisirFinal). */
const choixFinal = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesChoixFinaux).values({ participantId: auteur.id, editionId: edition.id, cibleId: cible.id });
const changerStatut = (p: ParticipantCloves, statut: StatutParticipant) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
const duos = () => db.select().from(clovesDuos);

describe("choisirFinal", () => {
  const tousLesChoix = () => db.select().from(clovesChoixFinaux);

  it("choisit un de ses matchs, puis change d'avis : un seul choix, le dernier", async () => {
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await choisirFinal(connecte(moi), b.identifiant!);
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, editionId: edition.id, cibleId: b.id }]);
    await choisirFinal(connecte(moi), c.identifiant!);
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: c.id }]);
  });
  it.each([["avant l'ouverture", EN_ECHANGES], ["après la fermeture", APRES_FERMETURE]])(
    "%s : refusé", async (_, calendrier) => {
      const [moi, b] = [await femme(), await homme()];
      await matcher(moi, b);
      await changerEdition(calendrier);
      await expect(choisirFinal(connecte(moi), b.identifiant!)).rejects.toThrow("Le choix final n’est pas ouvert en ce moment.");
      expect(await tousLesChoix()).toEqual([]);
    });
  it("phase relue sur l'édition enregistrée : fermée après l'ouverture de la page, choix refusé", async () => {
    const [moi, b] = [await femme(), await homme()];
    await matcher(moi, b);
    // La session garde l'édition lue à l'ouverture de la page (encore en choix final) : seule la relecture
    // sous verrou, dans la transaction, voit la fermeture.
    const session = connecte(moi);
    await changerEdition(APRES_FERMETURE);
    await expect(choisirFinal(session, b.identifiant!)).rejects.toThrow("Le choix final n’est pas ouvert en ce moment.");
    expect(await tousLesChoix()).toEqual([]);
  });
  it("le même CLV dans une autre édition ne masque pas le match de son édition", async () => {
    // Participant de l'autre édition inséré en premier : sans le filtre sur l'édition, c'est lui qui serait lu.
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { genre: "homme", identifiant: "CLV-050" });
    const moi = await femme();
    const b = await homme({ identifiant: "CLV-050" });
    await matcher(moi, b);
    await choisirFinal(connecte(moi), "CLV-050");
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: b.id }]);
  });
  it("seulement parmi ses matchs : choix unilatéral, choisi sans réciprocité, autre édition, inconnu", async () => {
    const moi = await femme();
    const [jeLaiChoisi, ilMaChoisie] = [await homme(), await homme()];
    await choisir(moi, jeLaiChoisi);
    await choisir(ilMaChoisie, moi);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const ailleurs = await creerParticipantCloves(db, autre.id, { genre: "homme" });
    for (const cible of [jeLaiChoisi.identifiant!, ilMaChoisie.identifiant!, ailleurs.identifiant!, "CLV-998", moi.identifiant!]) {
      await expect(choisirFinal(connecte(moi), cible)).rejects.toThrow("Ce match n’est plus disponible pour le choix final.");
    }
    expect(await tousLesChoix()).toEqual([]);
  });
  it("match bloqué dans un sens ou dans l'autre, ou devenu indisponible : refusé", async () => {
    const moi = await femme();
    const [b, c, d] = [await homme(), await homme(), await homme()];
    for (const h of [b, c, d]) await matcher(moi, h);
    await bloquer(moi, b);
    await bloquer(c, moi);
    await changerStatut(d, "exclu");
    for (const h of [b, c, d]) {
      await expect(choisirFinal(connecte(moi), h.identifiant!)).rejects.toThrow("Ce match n’est plus disponible pour le choix final.");
    }
  });
  it("statut relu en base : exclu après l'ouverture de la page, choix refusé", async () => {
    const [moi, b] = [await femme(), await homme()];
    await matcher(moi, b);
    const session = connecte(moi);
    await changerStatut(moi, "exclu");
    await expect(choisirFinal(session, b.identifiant!))
      .rejects.toThrow("Ta participation doit être confirmée pour faire ton choix final.");
  });
});

describe("figerDuos", () => {
  it("fige les choix réciproques entre matchs, une seule fois", async () => {
    const [a, c] = [await femme(), await femme()];
    const [b, d] = [await homme(), await homme()];
    await matcher(a, b);
    await matcher(c, d);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await choixFinal(c, d);
    await changerEdition(APRES_FERMETURE);
    expect(await figerDuos(edition.id)).toBe(1);
    expect(await duos()).toMatchObject([{ editionId: edition.id, femmeId: a.id, hommeId: b.id }]);
    await choixFinal(d, c); // arrivé après coup
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await duos()).toHaveLength(1);
  });
  it("choix réciproques mais blocage ou exclusion : pas de duo (Review Focus 2)", async () => {
    const [a, c] = [await femme(), await femme()];
    const [b, d] = [await homme(), await homme()];
    for (const [x, y] of [[a, b], [c, d]]) await matcher(x, y);
    for (const [x, y] of [[a, b], [b, a], [c, d], [d, c]]) await choixFinal(x, y);
    // Blocage daté d'avant la fermeture : le calendrier n'est avancé qu'ensuite, un blocage daté de maintenant
    // serait ultérieur à la fermeture (il ne changerait plus les duos, spec 5.11). Exclusion sans date : antérieure.
    await db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: b.id, cibleId: a.id, creeLe: dans(-2) });
    await changerStatut(d, "exclu");
    await changerEdition(APRES_FERMETURE);
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await duos()).toEqual([]);
  });
  it("figés tels qu'à la fermeture : départ ou blocage 1 ms avant, pas de duo ; à la fermeture pile ou après, le duo reste (spec 5.11)", async () => {
    await changerEdition(APRES_FERMETURE);
    const fermeture = edition.choixFinalFermeLe.getTime();
    const date = (decalage: number) => new Date(fermeture + decalage);
    const paires: [ParticipantCloves, ParticipantCloves][] = [];
    for (let i = 0; i < 6; i++) {
      const [f, h] = [await femme(), await homme()];
      await matcher(f, h);
      await choixFinal(f, h);
      await choixFinal(h, f);
      paires.push([f, h]);
    }
    const blocage = (auteur: ParticipantCloves, cible: ParticipantCloves, creeLe: Date) =>
      db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id, creeLe });
    const partir = (p: ParticipantCloves, valeurs: Partial<typeof clovesParticipants.$inferInsert>) =>
      db.update(clovesParticipants).set(valeurs).where(eq(clovesParticipants.id, p.id));
    // Avant la fermeture (1 ms) : pas de duo.
    await partir(paires[0][1], { statut: "exclu", exclureLe: date(-1) });
    await partir(paires[1][0], { statut: "annule", annuleLe: date(-1) });
    await blocage(paires[2][1], paires[2][0], date(-1));
    // À la fermeture pile, ou après : ultérieur, le duo reste.
    await partir(paires[3][1], { statut: "exclu", exclureLe: date(0) });
    await partir(paires[4][0], { statut: "annule", annuleLe: date(60_000) });
    await blocage(paires[5][1], paires[5][0], date(0));
    expect(await figerDuos(edition.id)).toBe(3);
    const figes = (await duos()).map((d) => d.femmeId).sort();
    expect(figes).toEqual([paires[3][0].id, paires[4][0].id, paires[5][0].id].sort());
  });
  it("avant la fermeture : refusé, rien n'est figé", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await expect(figerDuos(edition.id)).rejects.toThrow("Le choix final n’est pas encore fermé.");
    await changerEdition(APRES_FERMETURE);
    expect(await figerDuos(edition.id)).toBe(1);
  });
  it("deux appels simultanés : un seul fige", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await changerEdition(APRES_FERMETURE);
    expect((await Promise.all([figerDuos(edition.id), figerDuos(edition.id)])).sort()).toEqual([0, 1]);
    expect(await duos()).toHaveLength(1);
  });
});

describe("resultatFinal", () => {
  it("avant l'ouverture : pas_encore ; pendant : ouvert, avec mon choix en cours", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await changerEdition(EN_ECHANGES);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "pas_encore" });
    await changerEdition(EN_CHOIX_FINAL);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: null });
    await choisirFinal(connecte(a), b.identifiant!);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: b.identifiant });
  });
  it("un choix vers un match bloqué ou exclu ensuite n'est plus le choix en cours (Review Focus 2)", async () => {
    const a = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(a, b);
    await matcher(a, c);
    await choisirFinal(connecte(a), b.identifiant!);
    await bloquer(b, a);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: null });
    await choisirFinal(connecte(a), c.identifiant!);
    await changerStatut(c, "exclu");
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: null });
  });
  it("après la fermeture, avant la tâche périodique : duos figés et duo affiché (Review Focus 1)", async () => {
    const [a, c] = [await femme(), await femme()];
    const b = await homme({ prenom: "Yao", nom: "Kouassi" });
    await matcher(a, b);
    await matcher(c, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await choixFinal(c, b);
    await changerEdition(APRES_FERMETURE);
    const resultat = await resultatFinal(connecte(a));
    expect(resultat).toEqual({ etat: "duo", identifiant: b.identifiant });
    for (const valeur of [b.id, "Yao", "Kouassi", b.email, b.telephone]) expect(JSON.stringify(resultat)).not.toContain(valeur);
    expect(await resultatFinal(connecte(b))).toEqual({ etat: "duo", identifiant: a.identifiant });
    expect(await resultatFinal(connecte(c))).toEqual({ etat: "sans_duo" });
    expect(await duos()).toHaveLength(1);
  });
  it("exclusion ou blocage après la fermeture : le duo figé reste affiché", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await changerEdition(APRES_FERMETURE);
    await figerDuos(edition.id);
    await bloquer(b, a);
    await changerStatut(b, "exclu");
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "duo", identifiant: b.identifiant });
  });
  it("participant non confirmé : pas_encore", async () => {
    await changerEdition(APRES_FERMETURE);
    expect(await resultatFinal(connecte(await femme({ statut: "exclu" })))).toEqual({ etat: "pas_encore" });
  });
});

describe("rendezVousAdmin", () => {
  it("avant la fermeture du choix final : indisponible, rien n'est figé (Review Focus 4)", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    expect(await rendezVousAdmin(edition.id)).toEqual({ disponible: false, ouvertLe: edition.choixFinalFermeLe });
    expect(await duos()).toEqual([]);
  });
  it("après la fermeture : duos avec identités réelles et CLV, confirmés de l'édition pour l'accueil", async () => {
    const a = await femme({ prenom: "Ama", nom: "Yao" });
    const b = await homme({ prenom: "Koffi", nom: "Bamba" });
    await femme({ statut: "exclu" });
    await homme({ statut: "annule", identifiant: null });
    const autre = await creerEditionCloves(db, { statut: "archivee", ...APRES_FERMETURE });
    await creerParticipantCloves(db, autre.id, { nom: "Autre" });
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await changerEdition(APRES_FERMETURE);
    const personne = (p: ParticipantCloves) => ({ identifiant: p.identifiant, prenom: p.prenom, nom: p.nom,
      email: p.email, telephone: p.telephone, genre: p.genre, statut: "confirme" as const });
    expect(await rendezVousAdmin(edition.id)).toEqual({ disponible: true, duos: [{ femme: personne(a), homme: personne(b) }],
      confirmes: [personne(b), personne(a)], purgeeLe: null });
  });
  it("édition inconnue : erreur", async () => {
    await expect(rendezVousAdmin(999_999)).rejects.toThrow("Cette édition n’existe plus.");
  });
});
