// Tests adverses de la phase 1 de CLOVES : éditions et administration (publication, calendrier, places,
// décisions de l'équipe, droits côté serveur, cloisonnement CLV ↔ identité, affiche, statistiques).
// Les tests marqués « BUG » échouent tant que le défaut décrit n'est pas corrigé.
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { empreinteJeton } from "@/lib/auth";
import type { DonneesEdition, EditionCloves } from "@/lib/cloves/editions";
import {
  administrateurs,
  clovesEditions,
  clovesPaiements,
  clovesParticipants,
  sessionsAdmin,
  statutParticipantCloves,
  type GenreCloves,
  type StatutParticipant,
} from "@/lib/db/schema";
import { TAILLE_MAX_IMAGE } from "@/lib/images";
import { MONTANT_MINIMUM } from "@/lib/paiement/gateway";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown, jeton: undefined as string | undefined }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Cookie de session simulé : la vraie vérification (verifierAdmin, exigerAdmin) cherche ensuite la session en base.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (nom === "clans_admin" && base.jeton ? { name: nom, value: base.jeton } : undefined),
  }),
}));
// refresh() exige une Server Action en cours : sans effet ici.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const {
  ErreurCloves,
  creerEdition,
  editionPubliee,
  modifierEdition,
  placesRestantes,
  publierEdition,
} = await import("@/lib/cloves/editions");
const {
  annulerParticipant,
  demandeInscriptionSchema,
  inscrireParticipant,
  listeInscriptions,
  refuserParticipant,
  validerParticipant,
} = await import("@/lib/cloves/participants");
const { statistiquesEdition } = await import("@/lib/cloves/statistiques");
const { DATES_EDITION, phaseEdition } = await import("@/lib/cloves/regles");
const {
  actionAnnulerParticipantCloves,
  actionCreerEditionCloves,
  actionModifierEditionCloves,
  actionPublierEditionCloves,
  actionRefuserParticipantCloves,
  actionValiderParticipantCloves,
} = await import("@/app/admin/(gestion)/cloves/actions");
const { ChampsEdition } = await import("@/app/admin/(gestion)/cloves/editions/champs-edition");
const { GET: image } = await import("@/app/api/cloves/editions/[id]/image/route");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  base.db = db;
  base.jeton = undefined;
  await viderBase(db);
  vi.mocked(programmerNotification).mockReset();
});

const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const ilYa = (jours: number) => dans(-jours);
/** Valeur d'un champ date du formulaire de l'admin (heure d'Abidjan = UTC). */
const champ = (d: Date) => d.toISOString().slice(0, 16);
const enAttente = { statut: "en_attente", identifiant: null } as const;

const lireEdition = async (id: number) => (await db.select().from(clovesEditions).where(eq(clovesEditions.id, id)))[0];
const lire = async (id: string) =>
  (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];
const publiees = () => db.select().from(clovesEditions).where(eq(clovesEditions.statut, "publiee"));

/** Formulaire à champs texte (cartes de la page Inscriptions, publication). */
function champs(valeurs: Record<string, string>) {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(valeurs)) f.set(cle, valeur);
  return f;
}

/** Formulaire de modification d'une édition tel que ChampsEdition le renvoie, sans rien changer (sauf `valeurs`). */
function formulaireEdition(e: EditionCloves, valeurs: Record<string, string> = {}) {
  return champs({
    id: String(e.id),
    titre: e.titre,
    accroche: e.accroche,
    description: e.description ?? "",
    lieu: e.lieu ?? "",
    rendezVousLe: champ(e.rendezVousLe),
    finLe: champ(e.finLe ?? new Date(e.rendezVousLe.getTime() + 6 * 3_600_000)),
    inscriptionsFermeesLe: champ(e.inscriptionsFermeesLe),
    selectionOuverteLe: champ(e.selectionOuverteLe),
    matchsRevelesLe: champ(e.matchsRevelesLe),
    choixFinalOuvertLe: champ(e.choixFinalOuvertLe),
    choixFinalFermeLe: champ(e.choixFinalFermeLe),
    placesFemmes: String(e.placesFemmes),
    placesHommes: String(e.placesHommes),
    ageMin: String(e.ageMin),
    ageMax: String(e.ageMax),
    prixMembre: String(e.prixMembre),
    prixNonMembre: String(e.prixNonMembre),
    selectionsMax: String(e.selectionsMax),
    reglement: e.reglement,
    ...valeurs,
  });
}

/** Champs d'une édition enregistrée, renvoyés tels quels à modifierEdition. */
const donneesDe = (e: EditionCloves): DonneesEdition => ({
  titre: e.titre,
  accroche: e.accroche,
  description: e.description,
  lieu: e.lieu,
  rendezVousLe: e.rendezVousLe,
  finLe: e.finLe,
  placesFemmes: e.placesFemmes,
  placesHommes: e.placesHommes,
  ageMin: e.ageMin,
  ageMax: e.ageMax,
  prixMembre: e.prixMembre,
  prixNonMembre: e.prixNonMembre,
  reglement: e.reglement,
  selectionsMax: e.selectionsMax,
  inscriptionsFermeesLe: e.inscriptionsFermeesLe,
  selectionOuverteLe: e.selectionOuverteLe,
  matchsRevelesLe: e.matchsRevelesLe,
  choixFinalOuvertLe: e.choixFinalOuvertLe,
  choixFinalFermeLe: e.choixFinalFermeLe,
});

/** Dans `jours` jours à partir d'un même instant `t` (deux appels donnent la même date à la milliseconde). */
const depuis = (t: number) => (jours: number) => new Date(t + jours * JOUR);

/** Nouvelle édition (données de creerEdition), dates dans le futur et dans l'ordre, comptées depuis `jour`. */
const nouvelleEdition = (valeurs: Partial<DonneesEdition> = {}, jour = depuis(Date.now())): DonneesEdition => ({
  titre: "Édition juin 2027",
  accroche: "Là où les belles histoires commencent.",
  description: null,
  lieu: "Abidjan",
  rendezVousLe: jour(50),
  finLe: null,
  placesFemmes: 20,
  placesHommes: 20,
  ageMin: 25,
  ageMax: 45,
  prixMembre: 15_000,
  prixNonMembre: 25_000,
  reglement: "Règlement CLOVES.",
  selectionsMax: 5,
  inscriptionsFermeesLe: jour(20),
  selectionOuverteLe: jour(25),
  matchsRevelesLe: jour(35),
  choixFinalOuvertLe: jour(40),
  choixFinalFermeLe: jour(43),
  ...valeurs,
});

/** Session admin valide en base, et son cookie envoyé avec la requête. */
async function connecterAdmin(valeurs: Partial<typeof administrateurs.$inferInsert> = {}, expireLe = dans(1)) {
  const [admin] = await db
    .insert(administrateurs)
    .values({ email: "equipe@example.com", prenom: "Ama", ...valeurs })
    .returning();
  base.jeton = "jeton-de-test";
  await db.insert(sessionsAdmin).values({ id: empreinteJeton(base.jeton), adminId: admin.id, expireLe });
  return admin;
}

/** Résultat d'une promesse, ou le message de l'erreur levée (pour comparer sans faire échouer le test par une exception). */
const issue = <T>(promesse: Promise<T>) => promesse.then((v) => v as T | string, (e: unknown) => `erreur : ${(e as Error).message}`);

/**
 * Action concurrente intercalée : `entre` s'exécute juste après la première lecture (select … from …) faite par le
 * code testé, avant qu'il n'en reçoive le résultat — comme une autre requête validée entre sa lecture et son écriture.
 * PGlite n'a qu'une connexion : sans cela, la course de deux requêtes simultanées ne s'y reproduit pas.
 * Renvoie la fonction qui rétablit la base normale.
 */
function intercalerApresPremiereLecture(entre: () => Promise<unknown>): () => void {
  const reelle = db;
  let fait = false;
  base.db = new Proxy(reelle, {
    get(cible, cle) {
      const valeur: unknown = Reflect.get(cible, cle);
      if (cle !== "select" || fait) return valeur;
      return (...args: unknown[]) => {
        type Constructeur = { from: (...a: unknown[]) => PromiseLike<unknown> };
        const constructeur = (valeur as (...a: unknown[]) => Constructeur).apply(cible, args);
        const from = constructeur.from.bind(constructeur);
        constructeur.from = (...a: unknown[]) => {
          fait = true;
          const requete = from(...a);
          const then = requete.then.bind(requete);
          // Le résultat de la lecture n'est rendu qu'une fois l'action concurrente terminée.
          Object.defineProperty(requete, "then", {
            value: (ok?: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
              then(async (lignes: unknown) => {
                await entre();
                return lignes;
              }).then(ok, ko),
          });
          return requete;
        };
        return constructeur;
      };
    },
  });
  return () => {
    base.db = reelle;
  };
}

/** Exécute `corps` à une heure figée (Date seulement : PGlite et les minuteries restent réels). */
async function aLHeure<T>(instant: Date, corps: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
  try {
    return await corps();
  } finally {
    vi.useRealTimers();
  }
}

// =====================================================================================================
describe("droits : vraie vérification de la session admin dans chaque Server Function", () => {
  const scenarios: [string, () => Promise<unknown>][] = [
    ["sans cookie", async () => undefined],
    [
      "jeton inconnu",
      async () => {
        base.jeton = "jeton-forge";
      },
    ],
    ["session expirée", () => connecterAdmin({}, ilYa(1))],
    ["compte d'administration désactivé", () => connecterAdmin({ actif: false })],
  ];

  it.each(scenarios)("%s : les six actions sont refusées et rien ne change", async (_, preparer) => {
    const publiee = await creerEditionCloves(db);
    const brouillon = await creerEditionCloves(db, { statut: "brouillon", titre: "Brouillon" });
    const aValider = await creerParticipantCloves(db, publiee.id, enAttente);
    const aRefuser = await creerParticipantCloves(db, publiee.id, enAttente);
    const confirme = await creerParticipantCloves(db, publiee.id);
    await preparer();

    const creation = formulaireEdition(publiee, { titre: "Édition pirate" });
    creation.delete("id");
    const appels: [string, () => Promise<unknown>][] = [
      ["création", () => actionCreerEditionCloves(null, creation)],
      ["modification", () => actionModifierEditionCloves(null, formulaireEdition(publiee, { titre: "Édition pirate" }))],
      ["publication", () => actionPublierEditionCloves(null, champs({ id: String(brouillon.id) }))],
      ["validation", () => actionValiderParticipantCloves(null, champs({ participantId: aValider.id }))],
      ["refus", () => actionRefuserParticipantCloves(null, champs({ participantId: aRefuser.id, motif: "Non" }))],
      ["annulation", () => actionAnnulerParticipantCloves(null, champs({ participantId: confirme.id }))],
    ];
    for (const [nom, appel] of appels) {
      expect(await issue(appel()), nom).toBe("erreur : Accès réservé à l'administration CLANS.");
    }

    expect((await db.select().from(clovesEditions)).map((e) => [e.titre, e.statut]).sort()).toEqual([
      ["Brouillon", "brouillon"],
      [publiee.titre, "publiee"],
    ]);
    expect((await lire(aValider.id)).statut).toBe("en_attente");
    expect((await lire(aRefuser.id)).statut).toBe("en_attente");
    expect((await lire(confirme.id)).statut).toBe("confirme");
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("le contrôle des droits passe avant la lecture du formulaire (aucun message de validation sans session)", async () => {
    for (const appel of [
      () => actionValiderParticipantCloves(null, champs({ participantId: "42" })),
      () => actionPublierEditionCloves(null, champs({ id: "abc" })),
      () => actionModifierEditionCloves(null, champs({})),
      () => actionCreerEditionCloves(null, champs({})),
    ]) {
      await expect(appel()).rejects.toThrow("Accès réservé");
    }
  });

  it("une affiche envoyée sans session n'est ni lue ni enregistrée", async () => {
    const e = await creerEditionCloves(db);
    const f = formulaireEdition(e);
    f.set("image", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "a.png"));
    await expect(actionModifierEditionCloves(null, f)).rejects.toThrow("Accès réservé");
    expect((await image(new Request("http://localhost"), { params: Promise.resolve({ id: String(e.id) }) })).status).toBe(404);
  });

  it("un administrateur au rôle « admin » (pas super admin) décide des inscriptions (spec 5.8)", async () => {
    await connecterAdmin({ role: "admin" });
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    expect(await actionValiderParticipantCloves(null, champs({ participantId: p.id }))).toMatchObject({ ok: true });
    expect((await lire(p.id)).statut).toBe("valide");
  });
});

// =====================================================================================================
describe("publication : une seule édition publiée", () => {
  it("trois publications simultanées (actions) : une seule édition reste publiée", async () => {
    await connecterAdmin();
    const ancienne = await creerEditionCloves(db);
    const b = await creerEditionCloves(db, { statut: "brouillon" });
    const c = await creerEditionCloves(db, { statut: "brouillon" });
    const d = await creerEditionCloves(db, { statut: "archivee" });
    await Promise.all([b, c, d].map((e) => actionPublierEditionCloves(null, champs({ id: String(e.id) }))));
    expect(await publiees()).toHaveLength(1);
    expect((await lireEdition(ancienne.id)).statut).toBe("archivee");
  });

  it("republier l'édition déjà publiée : idempotent, les autres ne bougent pas", async () => {
    const a = await creerEditionCloves(db);
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    await publierEdition(a.id);
    await publierEdition(a.id);
    expect((await publiees()).map((e) => e.id)).toEqual([a.id]);
    expect((await lireEdition(brouillon.id)).statut).toBe("brouillon");
  });

  it("publier une édition inexistante : erreur affichable, et l'édition publiée n'est pas archivée (transaction annulée)", async () => {
    const a = await creerEditionCloves(db);
    await expect(publierEdition(999_999)).rejects.toBeInstanceOf(ErreurCloves);
    expect((await editionPubliee())?.id).toBe(a.id);
  });

  it("un champ « statut » ajouté au formulaire de création est ignoré : l'édition naît en brouillon", async () => {
    await connecterAdmin();
    const modele = await creerEditionCloves(db);
    const f = formulaireEdition(modele, { titre: "Édition forcée", statut: "publiee", statistiquesFigees: "{}" });
    f.delete("id");
    await issue(actionCreerEditionCloves(null, f)); // redirect() lève NEXT_REDIRECT
    const [creee] = await db.select().from(clovesEditions).where(eq(clovesEditions.titre, "Édition forcée"));
    expect(creee).toMatchObject({ statut: "brouillon", statistiquesFigees: null });
    expect((await publiees()).map((e) => e.id)).toEqual([modele.id]);
  });

  it("un champ « statut » ajouté au formulaire de modification est ignoré", async () => {
    await connecterAdmin();
    const publiee = await creerEditionCloves(db);
    const archivee = await creerEditionCloves(db, { statut: "archivee" });
    expect(await actionModifierEditionCloves(null, formulaireEdition(archivee, { statut: "publiee" }))).toMatchObject({
      ok: true,
    });
    expect((await lireEdition(archivee.id)).statut).toBe("archivee");
    expect((await publiees()).map((e) => e.id)).toEqual([publiee.id]);
  });

  it("BUG : publier une autre édition archive celle qui est en cours (sélection ouverte, places payées) et coupe l'aventure", async () => {
    // Édition de février en pleine sélection, avec des participants qui ont payé.
    const enCours = await creerEditionCloves(db, { inscriptionsFermeesLe: ilYa(10), selectionOuverteLe: ilYa(1) });
    await creerParticipantCloves(db, enCours.id);
    await creerParticipantCloves(db, enCours.id, { genre: "homme" });
    // L'équipe prépare l'édition suivante et la publie pour l'annoncer.
    const suivante = await creerEditionCloves(db, {
      statut: "brouillon",
      titre: "Édition juin 2027",
      inscriptionsFermeesLe: dans(100),
      selectionOuverteLe: dans(105),
      matchsRevelesLe: dans(115),
      choixFinalOuvertLe: dans(120),
      choixFinalFermeLe: dans(123),
      rendezVousLe: dans(130),
    });
    // Attendu : publication refusée tant que l'édition publiée n'est pas terminée.
    const resultat = await issue(publierEdition(suivante.id));
    const apres = await lireEdition(enCours.id);
    expect(apres.statut).toBe("publiee");
    // Aujourd'hui : l'édition en cours passe « archivee », donc phaseEdition = « a_venir » pour ses participants payés
    // (plus de sélection, de matchs ni de rendez-vous), sans aucun avertissement.
    expect(phaseEdition(apres, new Date())).toBe("selection");
    expect(resultat).toMatch(/^erreur : /);
  });

  it("BUG : une inscription commencée avant la publication d'une autre édition est enregistrée sur l'édition archivée", async () => {
    const a = await creerEditionCloves(db);
    const b = await creerEditionCloves(db, { statut: "brouillon", titre: "Édition juin 2027" });
    const demande = demandeInscriptionSchema.parse({
      prenom: "Awa",
      nom: "Koné",
      email: "awa@example.com",
      telephone: "07 07 07 07 07",
      dateNaissance: `${new Date().getUTCFullYear() - 30}-01-15`,
      genre: "femme",
      interets: ["Nature", "Musique", "Danse"],
      presentation: "J’aime les randonnées et la salsa.",
      reglementAccepte: true,
    });
    // B est publiée (A archivée) juste après que l'inscription a lu l'édition publiée.
    const retablir = intercalerApresPremiereLecture(() => publierEdition(b.id));
    try {
      await issue(inscrireParticipant(demande, null));
    } finally {
      retablir();
    }
    expect((await lireEdition(a.id)).statut).toBe("archivee");
    // Attendu : refus (« fermées ») ou inscription sur l'édition publiée ; jamais sur une édition archivée,
    // où aucune validation ni aucun paiement n'est plus possible.
    const surA = await db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, a.id));
    expect(surA).toHaveLength(0);
  });

  it("BUG : une validation commencée avant la publication d'une autre édition valide sur l'édition archivée et envoie l'email de paiement", async () => {
    const a = await creerEditionCloves(db);
    const b = await creerEditionCloves(db, { statut: "brouillon" });
    const p = await creerParticipantCloves(db, a.id, enAttente);
    // validerParticipant lit l'inscription (édition publiée), puis B est publiée avant l'écriture.
    let publication: unknown;
    const retablir = intercalerApresPremiereLecture(async () => {
      publication = await issue(publierEdition(b.id));
    });
    try {
      await issue(validerParticipant(p.id));
    } finally {
      retablir();
    }
    // Depuis la phase 5, une inscription en attente est une inscription en cours : la publication de B est
    // refusée et A reste publiée. La validation n'a donc jamais lieu sur une édition archivée : elle aboutit,
    // avec son email « Régler ma participation » vers un paiement que la phase 2 acceptera.
    expect(publication).toBe(
      "erreur : L’édition « Édition février 2027 » a des inscriptions en cours : publie la suivante après la fin de son rendez-vous.",
    );
    expect([(await lireEdition(a.id)).statut, (await lireEdition(b.id)).statut]).toEqual(["publiee", "brouillon"]);
    expect((await lire(p.id)).statut).toBe("valide");
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  it("BUG mineur : publication d'un identifiant hors des entiers PostgreSQL → erreur brute au lieu d'un message", async () => {
    await connecterAdmin();
    await creerEditionCloves(db);
    // z.coerce.number().int().positive() accepte 2147483648 ; la colonne serial est un int4.
    expect(await issue(actionPublierEditionCloves(null, champs({ id: "2147483648" })))).toEqual({
      ok: false,
      message: "Cette édition n’existe plus.",
    });
  });
});

// =====================================================================================================
describe("calendrier : dates passées figées, ordre des phases, bornes exactes", () => {
  /** Dates d'une édition dont les `n` premières (dans l'ordre de DATES_EDITION) sont passées, avec des secondes. */
  function calendrierPasse(n: number) {
    const passees = [-60, -50, -40, -30, -20, -10, -9];
    const futures = [20, 25, 35, 40, 43, 50, 50.25];
    return Object.fromEntries(
      DATES_EDITION.map(({ champ: nom }, i) => [nom, new Date((i < n ? ilYa(-passees[i]) : dans(futures[i])).getTime() + 17_123)]),
    ) as Pick<EditionCloves, (typeof DATES_EDITION)[number]["champ"]>;
  }

  it.each(DATES_EDITION.map(({ champ: nom, libelle }, i) => [libelle, nom, i] as const))(
    "« %s » passée : ni avancée, ni reculée, ni repoussée dans le futur ; rien n'est enregistré",
    async (libelle, nom, i) => {
      const e = await creerEditionCloves(db, calendrierPasse(i + 1));
      for (const nouvelle of [new Date(e[nom]!.getTime() + 60_000), new Date(e[nom]!.getTime() - JOUR), dans(1)]) {
        await expect(modifierEdition(e.id, { ...donneesDe(e), titre: "Changé", [nom]: nouvelle })).rejects.toThrow(
          `La date « ${libelle} » est déjà passée`,
        );
      }
      const apres = await lireEdition(e.id);
      expect(apres[nom]).toEqual(e[nom]);
      expect(apres.titre).toBe(e.titre);
    },
  );

  it("les sept dates passées, renvoyées tronquées à la minute : acceptées, valeurs enregistrées gardées à la milliseconde", async () => {
    const e = await creerEditionCloves(db, calendrierPasse(7));
    const tronquees = Object.fromEntries(
      DATES_EDITION.map(({ champ: nom }) => [nom, new Date(Math.floor(e[nom]!.getTime() / 60_000) * 60_000)]),
    );
    await modifierEdition(e.id, { ...donneesDe(e), ...tronquees, titre: "Bilan de l'édition" });
    const apres = await lireEdition(e.id);
    expect(apres.titre).toBe("Bilan de l'édition");
    for (const { champ: nom } of DATES_EDITION) expect(apres[nom]).toEqual(e[nom]);
  });

  it("bornes exactes : une date égale à maintenant est passée ; une nouvelle date égale à maintenant n'est pas dans le futur", async () => {
    const T = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 30_000);
    await aLHeure(T, async () => {
      // Fin des inscriptions à cet instant précis : figée.
      const pile = await creerEditionCloves(db, { inscriptionsFermeesLe: T });
      await expect(modifierEdition(pile.id, { ...donneesDe(pile), inscriptionsFermeesLe: dans(2) })).rejects.toThrow(
        /déjà passée/,
      );
      // 1 ms plus tard : encore modifiable.
      const juste = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(T.getTime() + 1) });
      await modifierEdition(juste.id, { ...donneesDe(juste), inscriptionsFermeesLe: new Date(T.getTime() + 2 * JOUR) });
      expect((await lireEdition(juste.id)).inscriptionsFermeesLe).toEqual(new Date(T.getTime() + 2 * JOUR));
      // Une nouvelle date fixée à maintenant pile : refusée.
      const futur = await creerEditionCloves(db);
      await expect(modifierEdition(futur.id, { ...donneesDe(futur), inscriptionsFermeesLe: T })).rejects.toThrow(
        /dans le futur/,
      );
      await expect(creerEdition(nouvelleEdition({ inscriptionsFermeesLe: T }))).rejects.toThrow(/dans le futur/);
    });
  });

  it("bornes exactes : le rendez-vous se fige à l'ouverture de la sélection, à la milliseconde près", async () => {
    const T = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 30_000);
    await aLHeure(T, async () => {
      const ouverte = await creerEditionCloves(db, { inscriptionsFermeesLe: ilYa(2), selectionOuverteLe: T });
      await expect(modifierEdition(ouverte.id, { ...donneesDe(ouverte), rendezVousLe: dans(55) })).rejects.toThrow(
        "Le rendez-vous ne peut plus être déplacé : la sélection a commencé.",
      );
      const presque = await creerEditionCloves(db, {
        inscriptionsFermeesLe: ilYa(2),
        selectionOuverteLe: new Date(T.getTime() + 1),
      });
      await modifierEdition(presque.id, { ...donneesDe(presque), rendezVousLe: dans(55) });
      expect((await lireEdition(presque.id)).rendezVousLe).toEqual(dans(55));
    });
  });

  it("formulaire : une date égale à « maintenant » est affichée figée, 1 ms plus tard elle reste modifiable", async () => {
    const T = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    const pile = await creerEditionCloves(db, { inscriptionsFermeesLe: T });
    const html = renderToStaticMarkup(createElement(ChampsEdition, { edition: pile, imageUrl: null, maintenant: T }));
    expect(html).toContain(`type="hidden" name="inscriptionsFermeesLe" value="${champ(T)}"`);
    const avant = renderToStaticMarkup(
      createElement(ChampsEdition, { edition: pile, imageUrl: null, maintenant: new Date(T.getTime() - 1) }),
    );
    expect(avant).not.toContain("passée, non modifiable");
  });

  // Rendez-vous au jour 50, choix final du jour 40 au jour 43 (nouvelleEdition).
  it.each<[string, (jour: (j: number) => Date) => Partial<DonneesEdition>]>([
    ["fin des inscriptions = ouverture de la sélection", (jour) => ({ selectionOuverteLe: jour(20) })],
    ["ouverture = fermeture du choix final", (jour) => ({ choixFinalOuvertLe: jour(43) })],
    ["choix final fermé 1 minute après le rendez-vous", (jour) => ({ choixFinalFermeLe: new Date(jour(50).getTime() + 60_000) })],
    ["choix final ouvert après le rendez-vous", (jour) => ({ choixFinalOuvertLe: jour(51), choixFinalFermeLe: jour(52) })],
    ["fin du rendez-vous égale au rendez-vous", (jour) => ({ finLe: jour(50) })],
    ["fin du rendez-vous avant le rendez-vous", (jour) => ({ finLe: jour(49) })],
  ])("création refusée : %s", async (_, valeurs) => {
    const jour = depuis(Date.now());
    await expect(creerEdition(nouvelleEdition(valeurs(jour), jour))).rejects.toThrow(/se suivre/);
    expect(await db.select().from(clovesEditions)).toHaveLength(0);
  });

  it("le choix final peut se fermer à l'heure exacte du rendez-vous", async () => {
    const rdv = dans(50);
    const id = await creerEdition(nouvelleEdition({ rendezVousLe: rdv, choixFinalFermeLe: rdv }));
    expect((await lireEdition(id)).choixFinalFermeLe).toEqual(rdv);
  });

  it("avancer le rendez-vous avant la fermeture du choix final (avant la sélection) : refusé, rien d'enregistré", async () => {
    const e = await creerEditionCloves(db);
    const avantChoixFinal = new Date(e.choixFinalFermeLe.getTime() - 60_000);
    await expect(modifierEdition(e.id, { ...donneesDe(e), rendezVousLe: avantChoixFinal, titre: "X" })).rejects.toThrow(
      /se suivre/,
    );
    expect(await lireEdition(e.id)).toMatchObject({ rendezVousLe: e.rendezVousLe, titre: e.titre });
  });

  it("repousser le choix final après le rendez-vous figé (sélection ouverte) : refusé", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: ilYa(10), selectionOuverteLe: ilYa(1) });
    await expect(
      modifierEdition(e.id, { ...donneesDe(e), choixFinalFermeLe: new Date(e.rendezVousLe.getTime() + 60_000) }),
    ).rejects.toThrow(/se suivre/);
  });

  it("édition disparue : erreur affichable, par le domaine comme par l'action", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await expect(modifierEdition(999_999, donneesDe(e))).rejects.toThrow("Cette édition n’existe plus.");
    expect(await actionModifierEditionCloves(null, formulaireEdition(e, { id: "999999" }))).toEqual({
      ok: false,
      message: "Cette édition n’existe plus.",
    });
  });

  it("bornes acceptées : prix au minimum de la passerelle, prix égaux, 18 ans, âge minimum = âge maximum", async () => {
    const id = await creerEdition(
      nouvelleEdition({ prixMembre: MONTANT_MINIMUM, prixNonMembre: MONTANT_MINIMUM, ageMin: 18, ageMax: 18 }),
    );
    expect(await lireEdition(id)).toMatchObject({ prixMembre: MONTANT_MINIMUM, ageMin: 18, ageMax: 18 });
    await expect(creerEdition(nouvelleEdition({ prixMembre: 20_000, prixNonMembre: 19_999 }))).rejects.toThrow(/non-membre/);
    await expect(creerEdition(nouvelleEdition({ ageMin: 30, ageMax: 29 }))).rejects.toThrow(/âge minimum/);
  });

  it.each([
    ["placesFemmes", "0"],
    ["placesFemmes", "-1"],
    ["placesHommes", "501"],
    ["placesHommes", "1.5"],
    ["placesFemmes", "vingt"],
    ["selectionsMax", "0"],
    ["selectionsMax", "21"],
  ])("formulaire : %s = « %s » refusé, édition inchangée", async (nom, valeur) => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(await actionModifierEditionCloves(null, formulaireEdition(e, { [nom]: valeur, titre: "Changé" }))).toMatchObject({
      ok: false,
    });
    expect(await lireEdition(e.id)).toMatchObject({ titre: e.titre, placesFemmes: 20, placesHommes: 20, selectionsMax: 5 });
  });

  it("une modification refusée n'enregistre pas non plus l'affiche envoyée avec elle", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: ilYa(2) });
    const f = formulaireEdition(e, { titre: "Nouveau titre", inscriptionsFermeesLe: champ(ilYa(1)) });
    f.set("image", new File([PNG_ENTETE], "affiche.png", { type: "image/png" }));
    expect(await actionModifierEditionCloves(null, f)).toMatchObject({ ok: false, message: expect.stringMatching(/déjà passée/) });
    expect((await lireEdition(e.id)).titre).toBe(e.titre);
    expect((await image(new Request("http://localhost"), { params: Promise.resolve({ id: String(e.id) }) })).status).toBe(404);
  });
});

// =====================================================================================================
describe("places restantes par genre", () => {
  let n = 0;
  const paiement = (participantId: string, editionId: number, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
    db.insert(clovesPaiements).values({
      reference: `CLANS-CLV-ADV${++n}`,
      participantId,
      editionId,
      montant: 15_000,
      tarif: "membre",
      devise: "XOF",
      operateur: "orange",
      pays: "CI",
      telephoneDebite: "0101010101",
      ...valeurs,
    });
  const ilYaMinutes = (minutes: number, secondes = 0) => new Date(Date.now() - minutes * 60_000 - secondes * 1000);

  it("un confirmé avec deux paiements en attente compte une fois ; échoués, expirés et réussis non confirmés ne comptent pas", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 5, placesHommes: 5 });
    const confirmee = await creerParticipantCloves(db, e.id);
    await paiement(confirmee.id, e.id);
    await paiement(confirmee.id, e.id);
    const echoue = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide" });
    await paiement(echoue.id, e.id, { statut: "echoue" });
    const expire = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide" });
    await paiement(expire.id, e.id, { creeLe: ilYaMinutes(16) });
    const homme = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide", genre: "homme" });
    await paiement(homme.id, e.id);
    expect(await placesRestantes(e.id)).toEqual({ femmes: 4, hommes: 4 });
  });

  it("borne des 15 minutes : 14 min 50 s retient la place, 15 min 10 s la libère", async () => {
    const e = await creerEditionCloves(db);
    const recent = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide" });
    await paiement(recent.id, e.id, { creeLe: ilYaMinutes(14, 50) });
    const ancien = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide", genre: "homme" });
    await paiement(ancien.id, e.id, { creeLe: ilYaMinutes(15, 10) });
    expect(await placesRestantes(e.id)).toEqual({ femmes: 19, hommes: 20 });
  });

  it("les paiements d'une autre édition ne prennent pas de place ici ; édition inconnue → 0 / 0", async () => {
    const e = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "brouillon" });
    await creerParticipantCloves(db, autre.id);
    const p = await creerParticipantCloves(db, autre.id, { ...enAttente, statut: "valide" });
    await paiement(p.id, autre.id);
    expect(await placesRestantes(e.id)).toEqual({ femmes: 20, hommes: 20 });
    expect(await placesRestantes(999_999)).toEqual({ femmes: 0, hommes: 0 });
  });

  it("BUG mineur : une inscription annulée par l'équipe garde sa place 15 minutes si un paiement était lancé", async () => {
    // L'équipe annule une inscription validée qui venait de lancer son paiement : ce paiement, s'il aboutit, sera
    // à rembourser (phase 2) et ne donnera aucune place. La place doit revenir aussitôt aux autres.
    const e = await creerEditionCloves(db, { placesFemmes: 1 });
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide" });
    await paiement(p.id, e.id);
    await annulerParticipant(p.id);
    expect((await placesRestantes(e.id)).femmes).toBe(1);
  });
});

// =====================================================================================================
describe("décisions de l'équipe : transitions de statut", () => {
  const ACTIONS: Record<
    "valider" | "refuser" | "annuler",
    { autorises: StatutParticipant[]; appel: (id: string) => Promise<void> }
  > = {
    valider: { autorises: ["en_attente"], appel: (id) => validerParticipant(id) },
    refuser: { autorises: ["en_attente"], appel: (id) => refuserParticipant(id, "Profil incomplet") },
    annuler: { autorises: ["en_attente", "valide", "confirme"], appel: (id) => annulerParticipant(id) },
  };
  const AVEC_IDENTIFIANT: StatutParticipant[] = ["confirme", "exclu", "annule"];
  const participantAuStatut = (editionId: number, statut: StatutParticipant) =>
    creerParticipantCloves(db, editionId, { statut, ...(AVEC_IDENTIFIANT.includes(statut) ? {} : { identifiant: null }) });

  const interdites = (Object.keys(ACTIONS) as (keyof typeof ACTIONS)[]).flatMap((action) =>
    statutParticipantCloves.enumValues.filter((s) => !ACTIONS[action].autorises.includes(s)).map((s) => [action, s] as const),
  );

  it.each(interdites)("%s une inscription « %s » : refusé, inscription identique, aucun email", async (action, statut) => {
    const e = await creerEditionCloves(db);
    const p = await participantAuStatut(e.id, statut);
    const avant = await lire(p.id);
    await expect(ACTIONS[action].appel(p.id)).rejects.toBeInstanceOf(ErreurCloves);
    expect(await lire(p.id)).toEqual(avant);
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("refuser une place payée : refusé, l'identifiant et la place restent acquis", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 1 });
    const p = await creerParticipantCloves(db, e.id, { identifiant: "CLV-042" });
    await expect(refuserParticipant(p.id, "Trop tard")).rejects.toThrow("Seule une inscription en attente peut être refusée.");
    expect(await lire(p.id)).toMatchObject({ statut: "confirme", identifiant: "CLV-042", motifRefus: null });
    expect((await placesRestantes(e.id)).femmes).toBe(0);
  });

  it("validation et refus simultanés : une seule décision, un seul email", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    const resultats = await Promise.allSettled([validerParticipant(p.id), refuserParticipant(p.id, "Non")]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
    const modele = vi.mocked(programmerNotification).mock.calls[0][0].modele;
    expect((await lire(p.id)).statut).toBe(modele === "cloves-valide" ? "valide" : "refuse");
  });

  it("annulation intercalée entre la lecture et l'écriture d'une validation : l'annulation gagne, aucun email de paiement", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    const retablir = intercalerApresPremiereLecture(() => annulerParticipant(p.id));
    let resultat: unknown;
    try {
      resultat = await issue(validerParticipant(p.id));
    } finally {
      retablir();
    }
    expect(resultat).toBe("erreur : Cette inscription vient de changer : recharge la page pour voir son nouvel état.");
    expect((await lire(p.id)).statut).toBe("annule");
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("deux annulations simultanées : une seule réussit, la seconde l'annonce", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id);
    const resultats = await Promise.allSettled([annulerParticipant(p.id), annulerParticipant(p.id)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await lire(p.id)).statut).toBe("annule");
  });

  it("double clic sur « Valider » (actions) : un succès, un message, un seul email", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    const etats = await Promise.all([
      actionValiderParticipantCloves(null, champs({ participantId: p.id })),
      actionValiderParticipantCloves(null, champs({ participantId: p.id })),
    ]);
    expect(etats.map((etat) => etat?.ok).sort()).toEqual([false, true]);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  it("validation à la milliseconde : acceptée 1 ms avant l'ouverture de la sélection, refusée à l'instant même", async () => {
    const T = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 30_000);
    await aLHeure(T, async () => {
      const presque = await creerEditionCloves(db, { inscriptionsFermeesLe: ilYa(1), selectionOuverteLe: new Date(T.getTime() + 1) });
      const p = await creerParticipantCloves(db, presque.id, enAttente);
      await validerParticipant(p.id);
      expect((await lire(p.id)).statut).toBe("valide");

      const ouverte = await creerEditionCloves(db, { statut: "brouillon", inscriptionsFermeesLe: ilYa(1), selectionOuverteLe: T });
      await db.update(clovesEditions).set({ statut: "archivee" }).where(eq(clovesEditions.id, presque.id));
      await db.update(clovesEditions).set({ statut: "publiee" }).where(eq(clovesEditions.id, ouverte.id));
      const q = await creerParticipantCloves(db, ouverte.id, enAttente);
      await expect(validerParticipant(q.id)).rejects.toThrow("La sélection a commencé");
      expect((await lire(q.id)).statut).toBe("en_attente");
    });
  });

  it("validation refusée sur une édition en brouillon (aucun paiement possible)", async () => {
    const e = await creerEditionCloves(db, { statut: "brouillon" });
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await expect(validerParticipant(p.id)).rejects.toThrow(/publiée/);
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("motif de refus malveillant (HTML, SQL) : enregistré tel quel, sans effet sur la base", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    const autre = await creerParticipantCloves(db, e.id, enAttente);
    const motif = `<img src=x onerror=alert(1)>'); update cloves_participants set statut = 'confirme'; --`;
    await refuserParticipant(p.id, motif);
    expect(await lire(p.id)).toMatchObject({ statut: "refuse", motifRefus: motif });
    expect((await lire(autre.id)).statut).toBe("en_attente");
  });

  it("identifiant d'inscription d'un autre format (uuid en capitales) : même inscription", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    expect(await actionValiderParticipantCloves(null, champs({ participantId: p.id.toUpperCase() }))).toMatchObject({ ok: true });
    expect((await lire(p.id)).statut).toBe("valide");
  });
});

// =====================================================================================================
describe("listeInscriptions : jamais d'identifiant CLV ni de quoi le retrouver", () => {
  const CLES = [
    "age",
    "creeLe",
    "email",
    // Avertissement d'une exclusion d'une autre édition (phase 4) : motif et date, jamais de CLV.
    "exclusion",
    "genre",
    "id",
    "interets",
    "membreId",
    "motifRefus",
    "nom",
    "presentation",
    "prenom",
    "statut",
    "telephone",
    "valideLe",
  ];

  it("aucun CLV, quel que soit le statut ou le filtre ; colonnes limitées à la fiche d'inscription", async () => {
    const e = await creerEditionCloves(db);
    // Statuts qui gardent un identifiant (payé, exclu, annulé après paiement), avec masquages et dates de vie.
    await creerParticipantCloves(db, e.id, { identifiant: "CLV-101", masquages: 3 });
    await creerParticipantCloves(db, e.id, { identifiant: "CLV-102", statut: "exclu", exclureLe: new Date(), motifExclusion: "Insultes" });
    await creerParticipantCloves(db, e.id, { identifiant: "CLV-103", statut: "annule", annuleLe: new Date(), genre: "homme" });
    await creerParticipantCloves(db, e.id, enAttente);
    const filtres: { statut?: StatutParticipant; genre?: GenreCloves }[] = [
      {},
      ...statutParticipantCloves.enumValues.map((statut) => ({ statut })),
      { genre: "femme" },
      { genre: "homme" },
      { statut: "confirme", genre: "femme" },
    ];
    for (const filtre of filtres) {
      const lignes = await listeInscriptions(e.id, filtre);
      expect(JSON.stringify(lignes)).not.toMatch(/CLV-|Insultes/);
      for (const ligne of lignes) expect(Object.keys(ligne).sort()).toEqual([...CLES].sort());
    }
    expect(await listeInscriptions(e.id, {})).toHaveLength(4);
  });

  it("ordre d'arrivée, sans lien avec l'ordre des identifiants", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { prenom: "Troisième", identifiant: "CLV-001", creeLe: ilYa(1) });
    await creerParticipantCloves(db, e.id, { prenom: "Premier", identifiant: "CLV-003", creeLe: ilYa(3) });
    await creerParticipantCloves(db, e.id, { prenom: "Deuxième", identifiant: "CLV-002", creeLe: ilYa(2) });
    expect((await listeInscriptions(e.id, {})).map((l) => l.prenom)).toEqual(["Premier", "Deuxième", "Troisième"]);
  });

  it("une édition ne montre jamais les inscriptions d'une autre (même email)", async () => {
    const e = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { email: "awa@example.com", prenom: "Ancienne" });
    await creerParticipantCloves(db, e.id, { email: "awa@example.com", prenom: "Actuelle", identifiant: null, statut: "en_attente" });
    expect((await listeInscriptions(e.id, {})).map((l) => l.prenom)).toEqual(["Actuelle"]);
  });
});

// =====================================================================================================
const PNG_ENTETE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Fichier de `taille` octets commençant par `entete`. */
function fichier(entete: Uint8Array, taille: number, nom: string, type: string) {
  const octets = new Uint8Array(taille);
  octets.set(entete);
  return new File([octets], nom, { type });
}
const servir = (id: string | number) => image(new Request("http://localhost"), { params: Promise.resolve({ id: String(id) }) });

describe("affiche : type réel et taille", () => {
  async function envoyer(e: EditionCloves, f: File) {
    const formulaire = formulaireEdition(e);
    formulaire.set("image", f);
    return actionModifierEditionCloves(null, formulaire);
  }

  it.each([
    ["un SVG renommé en .png et annoncé image/png", new File([new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')], "affiche.png", { type: "image/png" })],
    ["une page HTML annoncée image/jpeg", new File([new TextEncoder().encode("<html><script>alert(1)</script></html>")], "affiche.jpg", { type: "image/jpeg" })],
    ["un GIF", fichier(new TextEncoder().encode("GIF89a"), 64, "affiche.gif", "image/gif")],
    ["un PNG tronqué (7 octets de signature)", fichier(PNG_ENTETE.subarray(0, 7), 7, "affiche.png", "image/png")],
  ])("refuse %s : aucune affiche, édition inchangée", async (_, f) => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    const f2 = formulaireEdition(e, { titre: "Changé" });
    f2.set("image", f);
    expect(await actionModifierEditionCloves(null, f2)).toMatchObject({ ok: false, message: expect.stringMatching(/Format/) });
    expect((await lireEdition(e.id)).titre).toBe(e.titre);
    expect((await servir(e.id)).status).toBe(404);
  });

  it("le type servi est le type réel du fichier, jamais celui annoncé par le navigateur", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(await envoyer(e, fichier(PNG_ENTETE, 32, "affiche.html", "text/html"))).toMatchObject({ ok: true });
    const reponse = await servir(e.id);
    expect(reponse.headers.get("Content-Type")).toBe("image/png");
    expect(reponse.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(reponse.headers.get("Content-Length")).toBe("32");
  });

  it("4 Mo pile : accepté ; un octet de plus : refusé avec un message clair", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(await envoyer(e, fichier(PNG_ENTETE, TAILLE_MAX_IMAGE + 1, "grande.png", "image/png"))).toEqual({
      ok: false,
      message: "L’image dépasse 4 Mo : choisis une image plus légère.",
    });
    expect((await servir(e.id)).status).toBe(404);
    expect(await envoyer(e, fichier(PNG_ENTETE, TAILLE_MAX_IMAGE, "pile.png", "image/png"))).toMatchObject({ ok: true });
    expect((await servir(e.id)).headers.get("Content-Length")).toBe(String(TAILLE_MAX_IMAGE));
  });

  it("fichier vide : aucune affiche, la modification passe", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    expect(await envoyer(e, new File([], "vide.png", { type: "image/png" }))).toMatchObject({ ok: true });
    expect((await servir(e.id)).status).toBe(404);
  });

  it("remplacer l'affiche : la nouvelle est servie", async () => {
    await connecterAdmin();
    const e = await creerEditionCloves(db);
    await envoyer(e, fichier(PNG_ENTETE, 16, "a.png", "image/png"));
    await envoyer(e, fichier(new Uint8Array([0xff, 0xd8, 0xff]), 20, "b.jpg", "image/jpeg"));
    const reponse = await servir(e.id);
    expect(reponse.headers.get("Content-Type")).toBe("image/jpeg");
    expect((await reponse.arrayBuffer()).byteLength).toBe(20);
  });

  it.each(["0", "-0", "1.5", "", "NaN", "Infinity", "1e400"])("route : identifiant « %s » → 404", async (id) => {
    expect((await servir(id)).status).toBe(404);
  });

  it("BUG mineur : route, identifiant hors des entiers PostgreSQL → erreur 500 au lieu de 404", async () => {
    // Number.isInteger(2147483648) est vrai, mais la colonne edition_id est un int4 : PostgreSQL lève une erreur.
    expect(await issue(servir("2147483648").then((r) => r.status))).toBe(404);
  });
});

// =====================================================================================================
describe("statistiques exactes", () => {
  it("chaque statut et chaque genre comptés exactement ; autres éditions ignorées", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 7, placesHommes: 9 });
    const autre = await creerEditionCloves(db, { statut: "brouillon" });
    const nombres: Record<StatutParticipant, [femmes: number, hommes: number]> = {
      en_attente: [3, 1],
      refuse: [2, 4],
      valide: [1, 2],
      confirme: [4, 3],
      exclu: [1, 1],
      annule: [2, 0],
    };
    for (const [statut, [femmes, hommes]] of Object.entries(nombres) as [StatutParticipant, [number, number]][]) {
      for (const [genre, combien] of [["femme", femmes], ["homme", hommes]] as const) {
        for (let i = 0; i < combien; i++) await creerParticipantCloves(db, e.id, { statut, genre });
      }
      await creerParticipantCloves(db, autre.id, { statut });
    }
    expect(await statistiquesEdition(e.id)).toEqual({
      places: { femmes: 7, hommes: 9, total: 16 },
      confirmes: { femmes: 4, hommes: 3, total: 7 },
      valides: { femmes: 5, hommes: 5, total: 10 },
      enAttente: { femmes: 3, hommes: 1, total: 4 },
      remplissage: 44, // 7 / 16 = 43,75 %
      matchs: 0,
      aRembourser: 0,
      signalementsEnAttente: 0,
    });
    // Sans paiement en cours, les places restantes complètent exactement les places payées.
    expect(await placesRestantes(e.id)).toEqual({ femmes: 3, hommes: 6 });
  });

  it.each([
    [1, 40, 3], // 2,5 % → arrondi au-dessus
    [1, 3, 33],
    [2, 3, 67],
    [40, 40, 100],
  ])("remplissage : %i payé(s) sur %i places → %i pour cent", async (payes, places, attendu) => {
    const e = await creerEditionCloves(db, { placesFemmes: places, placesHommes: 0 });
    for (let i = 0; i < payes; i++) await creerParticipantCloves(db, e.id);
    expect((await statistiquesEdition(e.id)).remplissage).toBe(attendu);
  });

  it("places réduites sous les places payées : le compteur dépasse 100 % sans erreur", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 1, placesHommes: 1 });
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id, { genre: "homme" });
    expect(await statistiquesEdition(e.id)).toMatchObject({ confirmes: { total: 3 }, remplissage: 150 });
    expect(await placesRestantes(e.id)).toEqual({ femmes: 0, hommes: 0 });
  });

  it("les décisions de l'équipe se reflètent aussitôt dans les compteurs", async () => {
    const e = await creerEditionCloves(db);
    const a = await creerParticipantCloves(db, e.id, enAttente);
    const b = await creerParticipantCloves(db, e.id, { ...enAttente, genre: "homme" });
    const c = await creerParticipantCloves(db, e.id);
    await validerParticipant(a.id);
    await refuserParticipant(b.id, null);
    await annulerParticipant(c.id);
    expect(await statistiquesEdition(e.id)).toMatchObject({
      confirmes: { femmes: 0, hommes: 0, total: 0 },
      valides: { femmes: 1, hommes: 0, total: 1 },
      enAttente: { total: 0 },
      remplissage: 0,
    });
  });
});
