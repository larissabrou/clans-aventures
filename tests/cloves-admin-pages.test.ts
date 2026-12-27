import { eq } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { empreinteJeton } from "@/lib/auth";
import type { LigneInscriptionAdmin } from "@/lib/cloves/participants";
import { INTERETS_CLOVES } from "@/lib/cloves/regles";
import {
  administrateurs,
  clovesChoixFinaux,
  clovesDuos,
  clovesExclusions,
  clovesMessages,
  clovesPaiements,
  clovesParticipants,
  clovesSelections,
  clovesSignalements,
  sessionsAdmin,
  statutParticipantCloves,
  type StatutParticipant,
} from "@/lib/db/schema";
import { formaterDate, formaterDateHeure } from "@/lib/membres";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown, jeton: undefined as string | undefined }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Cookie de session simulé : la vraie vérification (exigerAdmin) cherche ensuite la session en base.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (nom === "clans_admin" && base.jeton ? { name: nom, value: base.jeton } : undefined),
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
// Première lecture de la base de chaque page : espionnée pour prouver qu'elle n'a pas lieu sans session.
vi.mock("@/lib/cloves/editions", async (importOriginal) => {
  const reel = await importOriginal<typeof import("@/lib/cloves/editions")>();
  return { ...reel, listeEditions: vi.fn(reel.listeEditions), editionParId: vi.fn(reel.editionParId) };
});

const { default: TableauDeBordCloves } = await import("@/app/admin/(gestion)/cloves/page");
const { default: EditionsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/editions/page");
const { default: EditionClovesAdmin } = await import("@/app/admin/(gestion)/cloves/editions/[id]/page");
const { default: InscriptionsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/inscriptions/page");
const { default: PaiementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/paiements/page");
const { default: ProfilsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/profils/page");
const { default: MatchingClovesAdmin } = await import("@/app/admin/(gestion)/cloves/matching/page");
const { default: SignalementsClovesAdmin } = await import("@/app/admin/(gestion)/cloves/signalements/page");
const { default: CadeauxClovesAdmin } = await import("@/app/admin/(gestion)/cloves/cadeaux/page");
const { default: RendezVousClovesAdmin } = await import("@/app/admin/(gestion)/cloves/rendez-vous/page");
const { default: ParametresClovesAdmin } = await import("@/app/admin/(gestion)/cloves/parametres/page");
const { editionParId, listeEditions } = await import("@/lib/cloves/editions");
const { purgerEdition } = await import("@/lib/cloves/purge");
const { marquerPaiementClovesRembourse } = await import("@/lib/cloves/paiements");
const { FormulaireAdmin } = await import("@/app/admin/(gestion)/formulaire");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  base.jeton = undefined;
  vi.clearAllMocks();
});

const ilYa = (jours: number) => new Date(Date.now() - jours * 24 * 3600 * 1000);

/** Session admin valide en base, et son cookie envoyé avec la requête. */
async function connecterAdmin() {
  const [admin] = await db.insert(administrateurs).values({ email: "admin@example.com", prenom: "Ama" }).returning();
  base.jeton = "jeton-de-test";
  await db.insert(sessionsAdmin).values({
    id: empreinteJeton(base.jeton),
    adminId: admin.id,
    expireLe: new Date(Date.now() + 24 * 3600 * 1000),
  });
}

/**
 * Exécute le composant que la page place sous <Suspense> : c'est lui seul qu'une navigation exécute
 * quand la mise en page (gestion) est déjà affichée. rendreContenu en donne le HTML.
 */
async function arbreContenu(page: ReactNode) {
  const contenu = (page as ReactElement<{ children: ReactElement }>).props.children;
  const Contenu = contenu.type as (props: unknown) => Promise<ReactNode>;
  return Contenu(contenu.props);
}
const rendreContenu = async (page: ReactNode) => renderToStaticMarkup(await arbreContenu(page));

type Proprietes = { children?: ReactNode; [nom: string]: unknown };
const nomDuType = (type: unknown) => (typeof type === "function" ? type.name : String(type));

/** Éléments d'un arbre React dont le composant porte ce nom (sans les exécuter). */
function elementsNommes(noeud: ReactNode, nom: string): ReactElement<Proprietes>[] {
  if (Array.isArray(noeud)) return noeud.flatMap((enfant: ReactNode) => elementsNommes(enfant, nom));
  if (!isValidElement<Proprietes>(noeud)) return [];
  return nomDuType(noeud.type) === nom ? [noeud] : elementsNommes(noeud.props.children, nom);
}

/**
 * Place de chaque FormulaireAdmin dans un arbre React (rang parmi les enfants, type de chaque parent), avec
 * son action : React ne garde l'état d'un composant (le message de useActionState) que s'il le retrouve
 * à la même place au rendu suivant.
 */
function placesFormulaires(noeud: ReactNode, chemin = ""): string[] {
  if (Array.isArray(noeud)) {
    return noeud.flatMap((enfant: ReactNode, rang) => placesFormulaires(enfant, `${chemin}[${rang}]`));
  }
  if (!isValidElement<Proprietes & { action?: { name: string } }>(noeud)) return [];
  const ici = `${chemin}/${nomDuType(noeud.type)}`;
  if (noeud.type === FormulaireAdmin) return [`${ici} ${noeud.props.action?.name}`];
  return placesFormulaires(noeud.props.children, ici);
}

const tableau = (edition?: number) =>
  rendreContenu(
    TableauDeBordCloves({
      params: Promise.resolve({}),
      searchParams: Promise.resolve(edition === undefined ? {} : { edition: String(edition) }),
    }),
  );
const pageInscriptions = (parametres: Record<string, string> = {}) =>
  InscriptionsClovesAdmin({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) });
const inscriptions = (parametres: Record<string, string> = {}) => rendreContenu(pageInscriptions(parametres));
const pageEdition = (id: number) =>
  rendreContenu(EditionClovesAdmin({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) }));
const paiements = (parametres: Record<string, string> = {}) =>
  rendreContenu(PaiementsClovesAdmin({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) }));
const profils = (parametres: Record<string, string> = {}) =>
  rendreContenu(ProfilsClovesAdmin({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) }));
const matching = (parametres: Record<string, string> = {}) =>
  rendreContenu(MatchingClovesAdmin({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) }));
const pageSignalements = (parametres: Record<string, string> = {}) =>
  SignalementsClovesAdmin({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) });
const signalements = (parametres: Record<string, string> = {}) => rendreContenu(pageSignalements(parametres));
const rendezVous = (parametres: Record<string, string> = {}) =>
  rendreContenu(RendezVousClovesAdmin({ params: Promise.resolve({}), searchParams: Promise.resolve(parametres) }));

/** Sélections puis choix finaux réciproques de deux participants de l'édition : un duo à la fermeture. */
async function choixReciproques(editionId: number, a: { id: string }, b: { id: string }) {
  await db.insert(clovesSelections).values([
    { editionId, auteurId: a.id, cibleId: b.id },
    { editionId, auteurId: b.id, cibleId: a.id },
  ]);
  await db.insert(clovesChoixFinaux).values([
    { editionId, participantId: a.id, cibleId: b.id },
    { editionId, participantId: b.id, cibleId: a.id },
  ]);
}

let numeroPaiement = 0;
/** Paiement CLOVES inséré directement (réussi, tarif non-membre, sauf indication contraire). */
const paiement = (
  participantId: string,
  editionId: number,
  valeurs: Partial<typeof clovesPaiements.$inferInsert> = {},
) =>
  db.insert(clovesPaiements).values({
    reference: `CLANS-CLV-P${++numeroPaiement}`,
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

/** Nombre d'apparitions d'un texte dans le HTML. */
const occurrences = (html: string, texte: string) => html.split(texte).length - 1;

/** redirect() lève NEXT_REDIRECT ; le digest porte la cible entre points-virgules. */
const versConnexion = { digest: expect.stringContaining(";/admin/connexion;") };

describe("pages CLOVES de l'admin sans session", () => {
  it("tableau de bord : renvoie vers /admin/connexion avant toute lecture de la base", async () => {
    await creerEditionCloves(db, { titre: "Brouillon secret", statut: "brouillon" });
    await expect(tableau()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("liste des éditions : même vérification", async () => {
    await creerEditionCloves(db, { statut: "brouillon" });
    await expect(rendreContenu(EditionsClovesAdmin())).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("page d'une édition : même vérification", async () => {
    const e = await creerEditionCloves(db, { statut: "brouillon" });
    await expect(pageEdition(e.id)).rejects.toMatchObject(versConnexion);
    expect(editionParId).not.toHaveBeenCalled();
  });

  it("inscriptions : même vérification (la page montre les identités)", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id);
    await expect(inscriptions()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("paiements : même vérification (la page montre les identités)", async () => {
    const e = await creerEditionCloves(db);
    await paiement((await creerParticipantCloves(db, e.id)).id, e.id);
    await expect(paiements()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("profils et préférences : même vérification", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id);
    await expect(profils()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("matching et sélections : même vérification", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id);
    await expect(matching()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("messagerie et signalements : même vérification (la page montre des messages signalés)", async () => {
    const e = await creerEditionCloves(db);
    const [a, b] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await db.insert(clovesSignalements).values({ editionId: e.id, auteurId: a.id, cibleId: b.id, motif: "Insultes" });
    await expect(signalements()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("choix finaux et rendez-vous : même vérification (la page montre les identités avec leur CLV)", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id);
    await expect(rendezVous()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });

  it("session expirée : refusée aussi", async () => {
    await connecterAdmin();
    await db.update(sessionsAdmin).set({ expireLe: ilYa(1) });
    await expect(tableau()).rejects.toMatchObject(versConnexion);
    expect(listeEditions).not.toHaveBeenCalled();
  });
});

describe("tableau de bord CLOVES", () => {
  it("édition publiée : pastille « Publiée » et phase du calendrier", async () => {
    await connecterAdmin();
    await creerEditionCloves(db);
    const html = await tableau();
    expect(html).toContain("Publiée");
    expect(html).toMatch(/Phase : <strong[^>]*>Inscriptions ouvertes<\/strong>/);
  });

  it("édition archivée, toutes dates passées : pas de « Phase : Bientôt » à côté de « Archivée »", async () => {
    await connecterAdmin();
    await creerEditionCloves(db); // la publiée, choisie par défaut
    const archivee = await creerEditionCloves(db, {
      titre: "Édition novembre 2026",
      statut: "archivee",
      inscriptionsFermeesLe: ilYa(60),
      selectionOuverteLe: ilYa(55),
      matchsRevelesLe: ilYa(45),
      choixFinalOuvertLe: ilYa(40),
      choixFinalFermeLe: ilYa(37),
      rendezVousLe: ilYa(30),
    });
    const html = await tableau(archivee.id);
    expect(html).toContain("Archivée");
    expect(html).toContain("— passée");
    expect(html).not.toContain("Phase");
    expect(html).not.toContain("Bientôt");
  });

  it("brouillon : pastille seule, sans phase", async () => {
    await connecterAdmin();
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const html = await tableau(brouillon.id);
    expect(html).toContain("Brouillon");
    expect(html).not.toContain("Phase");
  });

  it("paiements à rembourser : compteur et lien vers la gestion des paiements de l'édition", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { identifiant: "CLV-031" });
    await paiement(p.id, e.id);
    await paiement(p.id, e.id, { aRembourser: true, motifRemboursement: "Participation déjà réglée" });
    const html = await tableau();
    expect(html).toMatch(/>1<\/p><p[^>]*>Paiements à rembourser</);
    expect(html).toContain(`href="/admin/cloves/paiements?edition=${e.id}"`);
    expect(html).toContain(">Gestion des paiements</a>");
    // Places payées : la participation, pas les paiements reçus.
    expect(html).toMatch(/>1 \/ 40<\/p><p[^>]*>Inscriptions payées</);
    expect(html).not.toContain("CLV-031");
  });
});

describe("page d'une édition CLOVES", () => {
  it("publiée : phase affichée", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(await pageEdition(e.id)).toContain("Phase : Inscriptions ouvertes");
  });

  it("archivée : pastille seule, sans « Phase : Bientôt »", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, { statut: "archivee" });
    const html = await pageEdition(e.id);
    expect(html).toContain("Archivée");
    expect(html).not.toContain("Phase");
    expect(html).not.toContain("Bientôt");
  });
});

describe("inscriptions et validations CLOVES", () => {
  const enAttente = { statut: "en_attente", identifiant: null } as const;

  it("identité réelle de chaque inscription, jamais l'identifiant CLV", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const membre = await creerMembre(db);
    await creerParticipantCloves(db, e.id, {
      identifiant: "CLV-027",
      email: "awa@example.com",
      telephone: "2250707070707",
    });
    await creerParticipantCloves(db, e.id, {
      ...enAttente,
      membreId: membre.id,
      prenom: "Yao",
      nom: "Kouassi",
      genre: "homme",
      presentation: "Randonneur du dimanche.",
    });
    const html = await inscriptions();
    expect(html).toContain("CLOVES — inscriptions");
    expect(html).toContain("Awa Koné");
    expect(html).toContain("awa@example.com");
    expect(html).toContain("+2250707070707");
    expect(html).toContain("Non-membre");
    expect(html).toContain("Confirmé (payé)");
    expect(html).toContain("30 ans");
    expect(html).toContain("Nature · Musique · Danse");
    expect(html).toContain("J’aime la nature et les soirées entre amis.");
    expect(html).toContain("Yao Kouassi");
    expect(html).toMatch(/>Membre</);
    expect(html).toContain("Randonneur du dimanche.");
    expect(html).not.toContain("CLV-");
  });

  it("compteurs par genre pour équilibrer l'édition", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide" });
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id, { ...enAttente, genre: "homme" });
    await creerParticipantCloves(db, e.id, { ...enAttente, genre: "homme" });
    await creerParticipantCloves(db, e.id, { ...enAttente, genre: "homme", statut: "refuse" });
    const html = await inscriptions();
    expect(html).toContain("Validées : 2 femmes · 0 homme");
    expect(html).toContain("À valider : 0 femme · 2 hommes");
    expect(html).toContain("Payées : 1 / 20 femmes · 0 / 20 hommes");
  });

  it("filtres : statut et genre retenus, valeurs inconnues ignorées", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Awa", nom: "Koné" });
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Yao", nom: "Kouassi", genre: "homme" });
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Inès", nom: "Bamba", statut: "refuse" });

    const attente = await inscriptions({ edition: String(e.id), statut: "en_attente" });
    expect(attente).toContain("Awa Koné");
    expect(attente).toContain("Yao Kouassi");
    expect(attente).not.toContain("Inès Bamba");
    // Le filtre choisi reste affiché, et l'édition suit le formulaire.
    expect(attente).toMatch(/<option value="en_attente" selected="">À valider<\/option>/);
    expect(attente).toContain(`type="hidden" name="edition" value="${e.id}"`);

    const hommes = await inscriptions({ statut: "en_attente", genre: "homme" });
    expect(hommes).toContain("Yao Kouassi");
    expect(hommes).not.toContain("Awa Koné");

    const inconnus = await inscriptions({ statut: "pirate", genre: "autre" });
    for (const nom of ["Awa Koné", "Yao Kouassi", "Inès Bamba"]) expect(inconnus).toContain(nom);
  });

  it("actions selon le statut : valider et refuser en attente, annuler jusqu'au paiement", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, enAttente);
    const attente = await inscriptions();
    expect(attente).toContain(">Valider</button>");
    expect(attente).toContain(">Refuser</button>");
    expect(attente).toContain("Motif (facultatif, envoyé à la personne)");
    // Revue UX : « Annuler l’inscription » (pas un simple « Annuler »), confirmation qui dit les conséquences.
    expect(attente).toContain(">Annuler l’inscription</button>");

    await viderBase(db);
    await connecterAdmin();
    const e2 = await creerEditionCloves(db);
    await creerParticipantCloves(db, e2.id);
    const payee = await inscriptions();
    expect(payee).not.toContain(">Valider</button>");
    expect(payee).not.toContain(">Refuser</button>");
    expect(payee).toContain(">Annuler l’inscription</button>");
  });

  it("inscription refusée : motif affiché, plus aucune action", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { ...enAttente, statut: "refuse", motifRefus: "Profil incomplet" });
    const html = await inscriptions();
    expect(html).toContain("Refusé");
    expect(html).toContain("Profil incomplet");
    expect(html).not.toMatch(/>(Valider|Refuser|Annuler|Annuler l’inscription)<\/button>/);
    // Formulaires toujours là, sans bouton : celui qui vient de servir garde son message.
    expect(html.match(/<form\b/g)).toHaveLength(4); // filtres + valider, refuser, annuler
  });

  it("formulaires toujours montés à la même place : le message d'une action survit à refresh()", async () => {
    // refresh() renvoie la fiche avec le nouveau statut dans la même réponse que le message de l'action :
    // un formulaire déplacé ou retiré serait remonté sans son état, et le message ne s'afficherait jamais.
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, enAttente);
    const [fiche] = elementsNommes(await arbreContenu(pageInscriptions()), "FicheInscription");
    const Fiche = fiche.type as (props: { ligne: LigneInscriptionAdmin }) => ReactNode;
    const ligne = fiche.props.ligne as LigneInscriptionAdmin;
    const places = (statut: StatutParticipant) => placesFormulaires(Fiche({ ligne: { ...ligne, statut } }));

    const avant = places("en_attente");
    expect(avant.map((place) => place.split(" ")[1])).toEqual([
      "actionValiderParticipantCloves",
      "actionRefuserParticipantCloves",
      "actionAnnulerParticipantCloves",
    ]);
    // Après validation, refus, paiement, exclusion ou annulation.
    for (const statut of statutParticipantCloves.enumValues) expect(places(statut)).toEqual(avant);
    // Avertissement d'une exclusion passée : le formulaire de validation ne change pas de place non plus.
    const exclusion = { motif: "Insultes", le: new Date() };
    expect(placesFormulaires(Fiche({ ligne: { ...ligne, exclusion } }))).toEqual(avant);
  });

  it("personne exclue d'une autre édition : avertissement, et confirmation demandée avant de la valider", async () => {
    await connecterAdmin();
    const ancienne = await creerEditionCloves(db, { statut: "archivee" });
    const le = new Date("2026-03-01T12:00:00Z");
    await db.insert(clovesExclusions).values({
      editionId: ancienne.id,
      email: "ancien@example.com",
      telephone: "2250505050505",
      motif: "Insultes répétées",
      creeLe: le,
    });
    const e = await creerEditionCloves(db);
    // Même numéro sous une autre adresse : avertie ; l'autre inscription ne l'est pas.
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Yao", telephone: "2250505050505", creeLe: ilYa(2) });
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Awa", creeLe: ilYa(1) });

    const html = await inscriptions({ edition: String(e.id) });
    expect(occurrences(html, "Attention : personne exclue")).toBe(1);
    expect(html).toContain(
      `Attention : personne exclue d’une édition précédente le ${formaterDate(le)} — motif : Insultes répétées`,
    );
    expect(html.indexOf("Attention : personne exclue")).toBeLessThan(html.indexOf("Awa Koné"));

    const fiches = elementsNommes(await arbreContenu(pageInscriptions({ edition: String(e.id) })), "FicheInscription");
    const confirmations = fiches.map((fiche) => {
      const Fiche = fiche.type as (props: Proprietes) => ReactNode;
      const [valider] = elementsNommes(Fiche(fiche.props), "FormulaireAdmin").filter(
        (formulaire) => (formulaire.props.action as { name: string }).name === "actionValiderParticipantCloves",
      );
      return valider.props.confirmation;
    });
    expect(confirmations).toEqual([
      "Cette personne a été exclue d’une édition précédente. La valider quand même ?",
      undefined,
    ]);
  });

  it("refuser et annuler : la confirmation nomme la personne et dit ce qui part (ou non) par email", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Awa", nom: "Koné" });
    const [fiche] = elementsNommes(await arbreContenu(pageInscriptions({ edition: String(e.id) })), "FicheInscription");
    const Fiche = fiche.type as (props: Proprietes) => ReactNode;
    const confirmation = (action: string) =>
      elementsNommes(Fiche(fiche.props), "FormulaireAdmin").find(
        (formulaire) => (formulaire.props.action as { name: string }).name === action,
      )?.props.confirmation;
    expect(confirmation("actionRefuserParticipantCloves")).toBe(
      "Refuser l’inscription de Awa Koné ? L’email « inscription non retenue » part tout de suite.",
    );
    expect(confirmation("actionAnnulerParticipantCloves")).toBe(
      "Annuler l’inscription de Awa Koné ? Aucun email n’est envoyé : préviens la personne. Une place payée sera signalée « À rembourser ».",
    );
  });

  it("aucune inscription pour ces critères", async () => {
    await connecterAdmin();
    await creerEditionCloves(db);
    expect(await inscriptions()).toContain("Aucune inscription pour ces critères.");
  });

  it("aucune édition : invitation à créer la première", async () => {
    await connecterAdmin();
    expect(await inscriptions()).toContain("Aucune édition CLOVES : crée la première.");
  });
});

describe("gestion des paiements CLOVES", () => {
  it("identité réelle, tarif, montant et statut ; jamais l'identifiant CLV d'un paiement ordinaire", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, e.id, {
      identifiant: "CLV-027",
      email: "awa@example.com",
      telephone: "2250707070707",
    });
    const yao = await creerParticipantCloves(db, e.id, {
      prenom: "Yao",
      nom: "Kouassi",
      genre: "homme",
      statut: "valide",
      identifiant: null,
    });
    await paiement(awa.id, e.id, { reference: "CLANS-CLV-AWA" });
    await paiement(yao.id, e.id, { reference: "CLANS-CLV-YAO", statut: "en_attente", tarif: "membre", montant: 15000 });
    const html = await paiements();
    expect(html).toContain("CLOVES — paiements");
    expect(html).toMatch(/aria-current="page"[^>]*>Gestion des paiements</);
    expect(html).toContain("Awa Koné");
    expect(html).toContain("awa@example.com");
    expect(html).toContain("+2250707070707");
    expect(html).toContain("Yao Kouassi");
    expect(html).toContain("Non-membre");
    expect(html).toMatch(/>Membre</);
    expect(html).toMatch(/25\s000 FCFA/);
    expect(html).toMatch(/15\s000 FCFA/);
    expect(html).toContain("Réussi");
    expect(html).toContain("En attente");
    expect(html).toContain("CLANS-CLV-AWA");
    expect(html).toContain("CLANS-CLV-YAO");
    expect(html).not.toContain("CLV-027");
    expect(html).not.toContain("À rembourser");
  });

  it("paiement à rembourser : carte dédiée avec l'identifiant CLV, le motif et le numéro débité", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-031" });
    await paiement(awa.id, e.id, { reference: "CLANS-CLV-PREMIER" });
    await paiement(awa.id, e.id, {
      reference: "CLANS-CLV-SECOND",
      aRembourser: true,
      motifRemboursement: "Participation déjà réglée",
      operateur: "wave",
      telephoneDebite: "2250505050505",
    });
    const html = await paiements();
    expect(html).toContain("Participation déjà réglée");
    expect(html).toContain("Wave");
    expect(html).toContain("+2250505050505");
    // Le CLV n'apparaît qu'une fois, dans la carte « À rembourser » (avant la liste complète).
    expect(occurrences(html, "CLV-031")).toBe(1);
    const [aRembourser, tous] = html.split("Tous les paiements");
    expect(aRembourser).toContain("CLV-031");
    expect(aRembourser).toContain("CLANS-CLV-SECOND");
    expect(aRembourser).not.toContain("CLANS-CLV-PREMIER");
    expect(tous).not.toContain("CLV-031");
    expect(tous).toContain("CLANS-CLV-PREMIER");
    expect(tous).toContain("À rembourser");
  });

  it("édition choisie dans l'adresse : ses paiements seulement", async () => {
    await connecterAdmin();
    const publiee = await creerEditionCloves(db);
    const archivee = await creerEditionCloves(db, { titre: "Édition novembre 2026", statut: "archivee" });
    await paiement((await creerParticipantCloves(db, publiee.id, { prenom: "Awa", nom: "Koné" })).id, publiee.id);
    await paiement((await creerParticipantCloves(db, archivee.id, { prenom: "Inès", nom: "Bamba" })).id, archivee.id);
    const parDefaut = await paiements();
    expect(parDefaut).toContain("Awa Koné");
    expect(parDefaut).not.toContain("Inès Bamba");
    const choisie = await paiements({ edition: String(archivee.id) });
    expect(choisie).toContain("Inès Bamba");
    expect(choisie).not.toContain("Awa Koné");
  });

  it("aucun paiement pour cette édition", async () => {
    await connecterAdmin();
    await creerEditionCloves(db);
    const html = await paiements();
    expect(html).toContain("Aucun paiement pour cette édition.");
    expect(html).not.toContain("Tous les paiements");
  });

  it("aucune édition : invitation à créer la première", async () => {
    await connecterAdmin();
    expect(await paiements()).toContain("Aucune édition CLOVES : crée la première.");
  });
});

describe("profils et préférences CLOVES", () => {
  it("statistiques agrégées des confirmés seulement : ni identité, ni identifiant CLV", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { identifiant: "CLV-027", email: "awa@example.com", interets: ["Danse"] });
    await creerParticipantCloves(db, e.id, { genre: "homme", identifiant: "CLV-031", interets: ["Danse", "Sport"] });
    await creerParticipantCloves(db, e.id, { prenom: "Inès", nom: "Bamba", statut: "valide", identifiant: null });
    const html = await profils();
    expect(html).toContain("CLOVES — profils");
    expect(html).toMatch(/aria-current="page"[^>]*>Profils et préférences</);
    expect(html).toContain("1 femme · 1 homme · 2 au total");
    expect(html).toContain("Âges au jour du rendez-vous");
    expect(html).toContain("25–29 ans");
    expect(html).toContain("40–45 ans");
    expect(html).toMatch(/>Danse<\/td><td[^>]*>1<\/td><td[^>]*>1<\/td><td[^>]*>2</);
    expect(html).toContain("Spiritualité");
    for (const valeur of ["CLV-", "awa@example.com", "Koné", "Bamba"]) expect(html).not.toContain(valeur);
  });

  it("lien de la rubrique : garde l'édition affichée", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(await tableau()).toContain(`href="/admin/cloves/profils?edition=${e.id}"`);
  });

  it("aucun participant confirmé pour cette édition", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { statut: "valide", identifiant: null });
    const html = await profils();
    expect(html).toContain("Aucun participant confirmé pour cette édition.");
    expect(html).not.toContain("Centres d’intérêt");
  });

  it("aucune édition : invitation à créer la première", async () => {
    await connecterAdmin();
    expect(await profils()).toContain("Aucune édition CLOVES : crée la première.");
  });
});

describe("matching et sélections CLOVES", () => {
  it("compteurs seulement et matching automatique : ni liste, ni identité, ni identifiant CLV, aucune action", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-027", email: "awa@example.com" });
    const yao = await creerParticipantCloves(db, e.id, {
      genre: "homme",
      identifiant: "CLV-031",
      prenom: "Yao",
      nom: "Kouassi",
    });
    await creerParticipantCloves(db, e.id, { genre: "homme", identifiant: "CLV-044" });
    await db.insert(clovesSelections).values([
      { editionId: e.id, auteurId: awa.id, cibleId: yao.id },
      { editionId: e.id, auteurId: yao.id, cibleId: awa.id },
    ]);
    const html = await matching();
    expect(html).toContain("CLOVES — matching");
    expect(html).toMatch(/aria-current="page"[^>]*>Matching et sélections</);
    expect(html).toContain("Le matching est automatique : un match naît de deux choix réciproques.");
    expect(html).toMatch(/>3<\/p><p[^>]*>Participants confirmés</);
    expect(html).toMatch(/>2<\/p><p[^>]*>Sélections faites</);
    expect(html).toMatch(/>1<\/p><p[^>]*>Matchs</);
    expect(html).toMatch(/>1<\/p><p[^>]*>Participants sans match</);
    expect(html).toContain(`Les matchs sont révélés aux participants le ${formaterDateHeure(e.matchsRevelesLe)}.`);
    for (const valeur of ["CLV-", "awa@example.com", "Koné", "Kouassi", "<form"]) expect(html).not.toContain(valeur);
  });

  it("lien de la rubrique et tuile « Matchs générés » du tableau de bord : gardent l'édition affichée", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(occurrences(await tableau(), `href="/admin/cloves/matching?edition=${e.id}"`)).toBe(2);
  });

  it("aucune édition : invitation à créer la première", async () => {
    await connecterAdmin();
    expect(await matching()).toContain("Aucune édition CLOVES : crée la première.");
  });
});

describe("messagerie et signalements CLOVES", () => {
  /** Message de `de` à `a`, envoyé il y a `minutes` minutes. */
  const ecrire = async (editionId: number, de: { id: string }, a: { id: string }, contenu: string, minutes: number) =>
    (
      await db
        .insert(clovesMessages)
        .values({
          editionId,
          expediteurId: de.id,
          destinataireId: a.id,
          contenu,
          creeLe: new Date(Date.now() - minutes * 60_000),
        })
        .returning()
    )[0];

  it("en attente : CLV, motif, masquages, message signalé et contexte, exclusion ou classement ; aucune identité", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-027", email: "awa@example.com", masquages: 2 });
    const yao = await creerParticipantCloves(db, e.id, {
      genre: "homme",
      identifiant: "CLV-031",
      prenom: "Yao",
      nom: "Kouassi",
      email: "yao@example.com",
      masquages: 5,
    });
    await ecrire(e.id, awa, yao, "Bonjour !", 10);
    const signale = await ecrire(e.id, yao, awa, "Donne-moi ton [coordonnée masquée]", 9);
    await ecrire(e.id, awa, yao, "Après le message signalé", 5);
    await db
      .insert(clovesSignalements)
      .values({ editionId: e.id, messageId: signale.id, auteurId: awa.id, cibleId: yao.id, motif: "Insistant" });

    const arbre = await arbreContenu(pageSignalements());
    const html = renderToStaticMarkup(arbre);
    expect(html).toContain("CLOVES — messagerie et signalements");
    expect(html).toContain("Seuls les messages signalés sont visibles ici, avec les 5 messages qui les précèdent.");
    expect(html).toMatch(/aria-current="page"[^>]*>Messagerie et signalements</);
    expect(html).toContain(">En attente</h2>");
    expect(html).not.toContain(">Traités</h2>");
    expect(html).toContain("CLV-027 a signalé CLV-031");
    expect(html).toContain("Motif : Insistant");
    expect(html).toContain("Masquages de coordonnées : CLV-027 2 · CLV-031 5");
    expect(html).toContain("Bonjour !");
    expect(html).toContain("Donne-moi ton [coordonnée masquée]");
    expect(html).toContain("Message signalé");
    expect(html).not.toContain("Après le message signalé");
    expect(html).not.toContain("La conversation entière est signalée.");
    // Exclusion par le CLV de la cible, depuis le signalement ; ou classement sans suite.
    expect(html).toContain(`name="editionId" value="${e.id}"`);
    expect(html).toContain('name="identifiant" value="CLV-031"');
    expect(html).toContain("Motif de l’exclusion (gardé avec son email et son téléphone pour les éditions suivantes)");
    expect(html).toContain(">Exclure CLV-031</button>");
    expect(html).toContain(">Classer sans suite</button>");
    const [fiche] = elementsNommes(arbre, "FicheSignalement");
    const Fiche = fiche.type as (props: Proprietes) => ReactNode;
    const [exclure] = elementsNommes(Fiche(fiche.props), "FormulaireAdmin").filter(
      (formulaire) => (formulaire.props.action as { name: string }).name === "actionExclureParticipantCloves",
    );
    expect(exclure.props.confirmation).toBe(
      "Exclure CLV-031 ? Ses sessions CLOVES seront fermées, ses conversations passeront en lecture seule et son " +
        "identité apparaîtra dans Inscriptions (statut « Exclu »).",
    );
    for (const valeur of [awa.id, yao.id, "Awa", "Koné", "Yao", "Kouassi", "awa@example.com", "yao@example.com"]) {
      expect(html).not.toContain(valeur);
    }
    for (const telephone of [awa.telephone, yao.telephone]) expect(html).not.toContain(telephone);
  });

  it("conversation entière signalée, cible partie, signalements traités", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-027" });
    const kofi = await creerParticipantCloves(db, e.id, { genre: "homme", identifiant: "CLV-044", statut: "annule" });
    const yao = await creerParticipantCloves(db, e.id, { genre: "homme", identifiant: "CLV-031", statut: "exclu" });
    const traiteLe = new Date("2027-01-20T18:30:00Z");
    await db.insert(clovesSignalements).values([
      { editionId: e.id, auteurId: awa.id, cibleId: kofi.id, motif: "Comportement" },
      { editionId: e.id, auteurId: awa.id, cibleId: yao.id, motif: "Insultes", traiteLe, decision: "exclu" },
      { editionId: e.id, auteurId: kofi.id, cibleId: awa.id, motif: "Rien de grave", traiteLe, decision: "classe" },
    ]);
    const html = await signalements();
    expect(html).toContain(">En attente</h2>");
    expect(html).toContain(">Traités</h2>");
    expect(html).toContain("La conversation entière est signalée.");
    expect(occurrences(html, "Aucun message dans cette conversation.")).toBe(3);
    expect(html).toContain("CLV-044 a déjà quitté l’expérience.");
    expect(html).not.toContain("Exclure CLV-");
    // Seul le signalement en attente garde « Classer sans suite ».
    expect(occurrences(html, ">Classer sans suite</button>")).toBe(1);
    expect(html).toContain("Décision : Exclusion");
    expect(html).toContain("Classé sans suite");
    expect(occurrences(html, ` · ${formaterDateHeure(traiteLe)}`)).toBe(2);
    expect(html.indexOf("CLV-027 a signalé CLV-044")).toBeLessThan(html.indexOf(">Traités</h2>"));
    expect(html.indexOf(">Traités</h2>")).toBeLessThan(html.indexOf("CLV-027 a signalé CLV-031"));
  });

  it("aucun signalement en attente, puis aucun signalement", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(await signalements()).toContain("Aucun signalement pour cette édition.");
    const [a, b] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await db
      .insert(clovesSignalements)
      .values({ editionId: e.id, auteurId: a.id, cibleId: b.id, motif: "Test", traiteLe: new Date(), decision: "classe" });
    const html = await signalements();
    expect(html).toContain("Aucun signalement en attente.");
    expect(html).toContain(">Traités</h2>");
  });

  it("tuile « Signalements en attente » et lien de la rubrique du tableau de bord : gardent l'édition affichée", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const [a, b] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await db.insert(clovesSignalements).values([
      { editionId: e.id, auteurId: a.id, cibleId: b.id, motif: "1" },
      { editionId: e.id, auteurId: b.id, cibleId: a.id, motif: "2", traiteLe: new Date(), decision: "classe" },
    ]);
    const html = await tableau();
    expect(html).toMatch(/>1<\/p><p[^>]*>Signalements en attente<\/p><p[^>]*>Voir les signalements</);
    expect(occurrences(html, `href="/admin/cloves/signalements?edition=${e.id}"`)).toBe(2);
    expect(html).toContain(">Cadeaux et attentions</a>");
  });

  it("aucune édition : invitation à créer la première", async () => {
    await connecterAdmin();
    expect(await signalements()).toContain("Aucune édition CLOVES : crée la première.");
  });
});

describe("cadeaux et attentions CLOVES", () => {
  it("rubrique annoncée, bientôt disponible avec la boutik clan", () => {
    const html = renderToStaticMarkup(CadeauxClovesAdmin());
    expect(html).toContain("CLOVES — cadeaux et attentions");
    expect(html).toMatch(/aria-current="page"[^>]*>Cadeaux et attentions</);
    expect(html).toContain("Bientôt disponible, avec la boutik clan.");
    // Aucune édition retenue : les rubriques mènent à l'édition par défaut.
    expect(html).toContain('href="/admin/cloves/signalements"');
  });
});

describe("choix finaux et rendez-vous CLOVES", () => {
  /** Édition publiée dont le choix final a fermé hier, rendez-vous dans 6 jours. */
  const apresFermeture = (valeurs: Parameters<typeof creerEditionCloves>[1] = {}) =>
    creerEditionCloves(db, {
      inscriptionsFermeesLe: ilYa(30),
      selectionOuverteLe: ilYa(25),
      matchsRevelesLe: ilYa(15),
      choixFinalOuvertLe: ilYa(5),
      choixFinalFermeLe: ilYa(1),
      rendezVousLe: ilYa(-6),
      ...valeurs,
    });

  it("avant la fermeture du choix final : message d'attente, ni identité ni CLV, rien de figé (Review Focus 4)", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-027", email: "awa@example.com" });
    const yao = await creerParticipantCloves(db, e.id, {
      genre: "homme",
      identifiant: "CLV-031",
      prenom: "Yao",
      nom: "Kouassi",
    });
    await choixReciproques(e.id, awa, yao);
    const html = await rendezVous();
    expect(html).toContain("CLOVES — choix finaux et rendez-vous");
    expect(html).toMatch(/aria-current="page"[^>]*>Choix finaux et rendez-vous</);
    expect(html).toContain(`Disponible après la fermeture du choix final, le ${formaterDateHeure(e.choixFinalFermeLe)}.`);
    expect(html).toContain(formaterDateHeure(e.rendezVousLe));
    expect(html).toContain("Abidjan");
    for (const valeur of ["CLV-", "awa@example.com", "Koné", "Kouassi", "Duos ("]) expect(html).not.toContain(valeur);
    expect(await db.select().from(clovesDuos)).toEqual([]);
  });

  it("après la fermeture : duos avec identités et CLV, exclusion ultérieure signalée, accueil des seuls confirmés", async () => {
    await connecterAdmin();
    const e = await apresFermeture();
    const ama = await creerParticipantCloves(db, e.id, {
      identifiant: "CLV-027",
      prenom: "Ama",
      nom: "Yao",
      email: "ama@example.com",
      telephone: "2250701020304",
    });
    const koffi = await creerParticipantCloves(db, e.id, {
      genre: "homme",
      identifiant: "CLV-031",
      prenom: "Koffi",
      nom: "Bamba",
      email: "koffi@example.com",
      telephone: "2250705060708",
    });
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-012", prenom: "Awa", nom: "Diallo" });
    const yao = await creerParticipantCloves(db, e.id, {
      genre: "homme",
      identifiant: "CLV-044",
      prenom: "Yao",
      nom: "Kouassi",
    });
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "annule", identifiant: null, nom: "Retiré" });
    await choixReciproques(e.id, ama, koffi);
    await choixReciproques(e.id, awa, yao);
    // Première lecture : duos figés. Exclusion ensuite : le duo figé reste, avec la mention.
    await rendezVous();
    await db.update(clovesParticipants).set({ statut: "exclu" }).where(eq(clovesParticipants.id, yao.id));

    const html = await rendezVous({ edition: String(e.id) });
    expect(html).toMatch(/aria-current="page"[^>]*>Choix finaux et rendez-vous</);
    expect(html).toContain(`href="/admin/cloves/rendez-vous?edition=${e.id}"`);
    expect(html).toContain("Duos (2)");
    expect(html).toContain("CLV-027</span> · Ama Yao · +2250701020304 · ama@example.com");
    expect(html).toContain("CLV-031</span> · Koffi Bamba · +2250705060708 · koffi@example.com");
    expect(html).toMatch(/CLV-044<\/span> · Yao Kouassi · [^<]+<\/span><span[^>]*>Exclu</);
    // Duos triés par identifiant de la femme.
    expect(html.indexOf("CLV-012</span>")).toBeLessThan(html.indexOf("CLV-027</span>"));

    const [, accueil] = html.split("Participants confirmés (3) — accueil du jour J");
    expect(accueil).toBeDefined();
    // Triés par nom : Bamba, Diallo, Yao ; ni l'exclu ni l'annulé.
    const noms = ["Koffi Bamba", "Awa Diallo", "Ama Yao"].map((nom) => accueil.indexOf(nom));
    expect(noms.every((position) => position >= 0)).toBe(true);
    expect([...noms].sort((x, y) => x - y)).toEqual(noms);
    for (const valeur of ["Kouassi", "Retiré"]) expect(accueil).not.toContain(valeur);
    expect(accueil).toContain(">Homme</td>");
  });

  it("après la fermeture, sans duo ni participant confirmé, lieu non renseigné", async () => {
    await connecterAdmin();
    await apresFermeture({ lieu: null });
    const html = await rendezVous();
    expect(html).toContain("Lieu non renseigné");
    expect(html).toContain("Duos (0)");
    expect(html).toContain("Aucun duo pour cette édition.");
    expect(html).toContain("Participants confirmés (0) — accueil du jour J");
    expect(html).toContain("Aucun participant confirmé.");
  });

  it("aucune édition : invitation à créer la première", async () => {
    await connecterAdmin();
    expect(await rendezVous()).toContain("Aucune édition CLOVES : crée la première.");
  });
});

describe("paramètres CLOVES", () => {
  it("centres d'intérêt en lecture seule, rubrique en dernière position", () => {
    const html = renderToStaticMarkup(ParametresClovesAdmin());
    expect(html).toContain("CLOVES — paramètres");
    expect(html).toMatch(/aria-current="page"[^>]*>Paramètres CLOVES<\/a><\/nav>/);
    for (const interet of INTERETS_CLOVES) expect(html).toContain(`>${interet}</li>`);
    expect(html).toContain("Les textes des emails se modifient dans le code pour l’instant.");
    expect(html).not.toContain("<form");
  });
});

describe("édition purgée 90 jours après le rendez-vous", () => {
  const MENTION = "Données d’affinité purgées 90 jours après le rendez-vous : chiffres figés au moment de la purge.";
  /** Édition archivée dont le rendez-vous date de 91 jours : purgeable. */
  const purgeable = () =>
    creerEditionCloves(db, {
      statut: "archivee",
      inscriptionsFermeesLe: ilYa(131),
      selectionOuverteLe: ilYa(126),
      matchsRevelesLe: ilYa(116),
      choixFinalOuvertLe: ilYa(101),
      choixFinalFermeLe: ilYa(98),
      rendezVousLe: ilYa(91),
    });

  it("tableau de bord, profils et matching : chiffres figés à la purge, jamais recalculés sur les données effacées (Review Focus 6)", async () => {
    await connecterAdmin();
    const e = await purgeable();
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-027", interets: ["Danse"] });
    const yao = await creerParticipantCloves(db, e.id, { genre: "homme", identifiant: "CLV-031", interets: ["Danse", "Sport"] });
    await db.insert(clovesSelections).values([
      { editionId: e.id, auteurId: awa.id, cibleId: yao.id },
      { editionId: e.id, auteurId: yao.id, cibleId: awa.id },
    ]);
    await purgerEdition(e.id);
    const edition = { edition: String(e.id) };

    // Recalculés, ces chiffres tomberaient à zéro : sélections supprimées, dates de naissance effacées.
    const html = await tableau(e.id);
    expect(html).toContain(MENTION);
    expect(html).toMatch(/>2 \/ 40<\/p><p[^>]*>Inscriptions payées</);
    expect(html).toMatch(/>1<\/p><p[^>]*>Matchs générés</);
    const htmlProfils = await profils(edition);
    expect(htmlProfils).toContain(MENTION);
    expect(htmlProfils).toContain("1 femme · 1 homme · 2 au total");
    expect(htmlProfils).toMatch(/>Danse<\/td><td[^>]*>1<\/td><td[^>]*>1<\/td><td[^>]*>2</);
    const htmlMatching = await matching(edition);
    expect(htmlMatching).toContain(MENTION);
    expect(htmlMatching).toMatch(/>2<\/p><p[^>]*>Sélections faites</);
    expect(htmlMatching).toMatch(/>1<\/p><p[^>]*>Matchs</);
    expect(htmlMatching).toMatch(/>0<\/p><p[^>]*>Participants sans match</);
    for (const page of [html, htmlProfils, htmlMatching]) expect(page).not.toContain("CLV-");
  });

  it("tableau de bord : paiements à rembourser et signalements en attente comptés en direct, pas dans le relevé (paiements conservés et toujours remboursables, signalements supprimés)", async () => {
    await connecterAdmin();
    const e = await purgeable();
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-027" });
    const yao = await creerParticipantCloves(db, e.id, { genre: "homme", identifiant: "CLV-031" });
    await db.insert(clovesSelections).values([
      { editionId: e.id, auteurId: awa.id, cibleId: yao.id },
      { editionId: e.id, auteurId: yao.id, cibleId: awa.id },
    ]);
    await paiement(awa.id, e.id, {
      reference: "CLANS-CLV-PURGEE",
      aRembourser: true,
      motifRemboursement: "Participant exclu ou annulé",
    });
    await db.insert(clovesSignalements).values({ editionId: e.id, auteurId: yao.id, cibleId: awa.id, motif: "Insistant" });
    await purgerEdition(e.id);
    // Le relevé a figé les deux compteurs d'action tels qu'au moment de la purge.
    expect((await editionParId(e.id))?.statistiquesFigees).toMatchObject({
      edition: { matchs: 1, aRembourser: 1, signalementsEnAttente: 1 },
    });

    let html = await tableau(e.id);
    expect(html).toMatch(/>1<\/p><p[^>]*>Matchs générés</);
    expect(html).toMatch(/>1<\/p><p[^>]*>Paiements à rembourser</);
    // Signalement supprimé par la purge : la tuile ne mène plus à une liste vide.
    expect(html).toMatch(/>0<\/p><p[^>]*>Signalements en attente</);

    // Remboursé après la purge : il quitte le compteur, comme la carte « À rembourser » des paiements.
    await marquerPaiementClovesRembourse("CLANS-CLV-PURGEE");
    html = await tableau(e.id);
    expect(html).toMatch(/>0<\/p><p[^>]*>Paiements à rembourser</);
    expect(html).toMatch(/>0<\/p><p[^>]*>Signalements en attente</);
    expect(html).toMatch(/>1<\/p><p[^>]*>Matchs générés</);
    expect(html).toContain(MENTION);
    expect(html).not.toContain("CLV-");
  });

  it("choix finaux et rendez-vous : nombre de duos du relevé figé et date de la purge, accueil conservé", async () => {
    await connecterAdmin();
    const e = await purgeable();
    const awa = await creerParticipantCloves(db, e.id, { identifiant: "CLV-027" });
    const yao = await creerParticipantCloves(db, e.id, { genre: "homme", identifiant: "CLV-031", nom: "Kouassi" });
    await choixReciproques(e.id, awa, yao);
    await purgerEdition(e.id);
    const [{ purgeLe }] = await db.select({ purgeLe: clovesParticipants.purgeLe }).from(clovesParticipants).limit(1);

    const html = await rendezVous({ edition: String(e.id) });
    expect(html).toContain("Duos (1)");
    expect(html).toContain(
      `Données d’affinité purgées le ${formaterDate(purgeLe!)}, 90 jours après le rendez-vous : seul le nombre de duos est conservé.`,
    );
    expect(html).not.toContain("Aucun duo pour cette édition.");
    expect(html).toContain("Participants confirmés (2) — accueil du jour J");
    expect(html).toContain("Kouassi");
  });

  it("édition non purgée : aucune mention, chiffres du moment", async () => {
    await connecterAdmin();
    await creerEditionCloves(db);
    for (const page of [await tableau(), await profils(), await matching()]) expect(page).not.toContain(MENTION);
  });
});
