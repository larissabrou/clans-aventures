import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { administrateurs, clovesEditions, clovesParticipants, type Membre } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre, creerParticipantCloves } from "./setup/fabriques";

// Tests adverses de la phase 1 de CLOVES : inscription et éligibilité (âge au rendez-vous, doublons, membre
// déguisé, email d'administrateur, coordonnées déguisées dans la présentation, intérêts, fermeture des
// inscriptions, concurrence). Un test qui échoue ici décrit un comportement faux du code de src.

const base = vi.hoisted(() => ({ db: undefined as unknown, membre: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Session membre simulée ; le reste du module reste réel (admin.ts l'importe).
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  membreConnecte: vi.fn(async () => base.membre),
}));
// aUnCompteAdmin reste réel ; espionné pour glisser une action de l'admin au milieu d'une inscription.
vi.mock("@/lib/admin", async (original) => {
  const reel = await original<typeof import("@/lib/admin")>();
  return { ...reel, aUnCompteAdmin: vi.fn(reel.aUnCompteAdmin) };
});
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { aUnCompteAdmin } = await import("@/lib/admin");
const { ErreurCloves } = await import("@/lib/cloves/editions");
const { demandeInscriptionSchema, inscrireParticipant } = await import("@/lib/cloves/participants");
const { inscrireCloves } = await import("@/app/cloves/inscription/actions");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(async () => {
  await viderBase(db);
  base.membre = null;
  vi.mocked(programmerNotification).mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** AAAA-MM-JJ : `annees` ans avant `date`, décalé de `jours`. */
const neLe = (date: Date, annees: number, jours = 0) => {
  const d = new Date(date);
  d.setUTCFullYear(d.getUTCFullYear() - annees);
  d.setUTCDate(d.getUTCDate() + jours);
  return d.toISOString().slice(0, 10);
};
const saisie = {
  prenom: "Mariam", nom: "Traoré", email: "mariam@example.com", telephone: "07 07 07 07 07",
  dateNaissance: neLe(new Date(), 30), genre: "femme", interets: ["Nature", "Musique", "Danse"],
  presentation: "J’aime les randonnées, la salsa et les longues discussions.", reglementAccepte: true,
};
const demande = (valeurs: Record<string, unknown> = {}) => demandeInscriptionSchema.parse({ ...saisie, ...valeurs });
const inscrits = () => db.select().from(clovesParticipants);

let numero = 0;
/** Email et numéro WhatsApp jamais utilisés : pour enchaîner des inscriptions distinctes sur une même édition. */
const autresCoordonnees = () => {
  numero += 1;
  return { email: `personne${numero}@example.com`, telephone: `0505${String(numero).padStart(6, "0")}` };
};

/** Message de l'erreur métier d'une inscription refusée, ou null si elle a été acceptée. */
async function refus(inscription: Promise<unknown>): Promise<string | null> {
  try {
    await inscription;
    return null;
  } catch (erreur) {
    if (erreur instanceof ErreurCloves) return erreur.message;
    throw erreur;
  }
}

/** Message du refus, ou « acceptée » : un test qui attend un refus échoue alors avec un message lisible. */
const issue = async (inscription: Promise<unknown>) => (await refus(inscription)) ?? "acceptée";

/** Caractères invisibles ou d'espacement (sauf l'espace simple) rendus lisibles dans les messages d'échec. */
const lisible = (texte: string) =>
  texte.replace(/(?! )[\p{Cc}\p{Cf}\p{Z}]/gu, (c) => `\\u${c.codePointAt(0)!.toString(16).padStart(4, "0")}`);

/**
 * Inscrit tour à tour chaque variante (coordonnées neuves, sauf celles que fixe la variante) et renvoie celles
 * qui n'ont pas été refusées avec le message attendu.
 */
async function variantesNonRefusees(
  variantes: Record<string, unknown>[],
  attendu: RegExp,
  membre: Membre | null = null,
): Promise<string[]> {
  const echappees: string[] = [];
  for (const variante of variantes) {
    const message = await refus(inscrireParticipant(demande({ ...autresCoordonnees(), ...variante }), membre));
    if (message === null || !attendu.test(message)) {
      echappees.push(`${lisible(JSON.stringify(variante))} → ${message ?? "acceptée"}`);
    }
  }
  return echappees;
}

/** Présentations acceptées à l'inscription alors qu'elles devaient être refusées (coordonnée ou identité). */
const presentationsAcceptees = async (presentations: string[]) =>
  variantesNonRefusees(
    presentations.map((presentation) => ({ presentation })),
    /présentation/,
  );

// ---------------------------------------------------------------------------------------------------------

describe("âge exact le jour du rendez-vous", () => {
  type Cas = { cas: string; rdv: string; naissance: string; acceptee: boolean; ageMin?: number; ageMax?: number };
  it.each<Cas>([
    { cas: "25 ans le jour même du rendez-vous", rdv: "2027-02-13T18:00:00Z", naissance: "2002-02-13", acceptee: true },
    { cas: "25 ans depuis la veille", rdv: "2027-02-13T18:00:00Z", naissance: "2002-02-12", acceptee: true },
    { cas: "25 ans le lendemain seulement", rdv: "2027-02-13T18:00:00Z", naissance: "2002-02-14", acceptee: false },
    { cas: "46 ans le lendemain : encore 45 ans", rdv: "2027-02-13T18:00:00Z", naissance: "1981-02-14", acceptee: true },
    { cas: "46 ans le jour même", rdv: "2027-02-13T18:00:00Z", naissance: "1981-02-13", acceptee: false },
    { cas: "46 ans depuis la veille", rdv: "2027-02-13T18:00:00Z", naissance: "1981-02-12", acceptee: false },
    { cas: "rendez-vous à minuit pile, 25 ans ce jour-là", rdv: "2027-02-13T00:00:00Z", naissance: "2002-02-13", acceptee: true },
    { cas: "rendez-vous une seconde avant les 25 ans", rdv: "2027-02-12T23:59:59Z", naissance: "2002-02-13", acceptee: false },
    { cas: "45 ans jusqu'à la dernière seconde de la soirée", rdv: "2027-02-13T23:59:59Z", naissance: "1981-02-14", acceptee: true },
    // Né un 29 février : seuls les cas sans ambiguïté (le 28 février d'une année non bissextile dépend
    // de la convention retenue, 28 février ou 1er mars, que la spec ne fixe pas).
    { cas: "29 février, 27 ans au 1er mars", rdv: "2027-03-01T18:00:00Z", naissance: "2000-02-29", acceptee: true, ageMin: 27 },
    { cas: "29 février, encore 26 ans le 27 février", rdv: "2027-02-27T18:00:00Z", naissance: "2000-02-29", acceptee: false, ageMin: 27 },
    { cas: "29 février, 28 ans un 29 février", rdv: "2028-02-29T18:00:00Z", naissance: "2000-02-29", acceptee: true, ageMin: 28 },
    { cas: "29 février, encore 27 ans la veille d'un 29 février", rdv: "2028-02-28T18:00:00Z", naissance: "2000-02-29", acceptee: false, ageMin: 28 },
    { cas: "29 février, encore 46 ans le 27 février", rdv: "2027-02-27T18:00:00Z", naissance: "1980-02-29", acceptee: true, ageMax: 46 },
    { cas: "29 février, 47 ans au 1er mars", rdv: "2027-03-01T18:00:00Z", naissance: "1980-02-29", acceptee: false, ageMax: 46 },
  ])("$cas", async ({ rdv, naissance, acceptee, ageMin = 25, ageMax = 45 }) => {
    // Seule la fin des inscriptions (dans 20 jours) décide de la phase : le rendez-vous peut être fixé librement.
    await creerEditionCloves(db, { rendezVousLe: new Date(rdv), ageMin, ageMax });
    const message = await refus(inscrireParticipant(demande({ dateNaissance: naissance }), null));
    if (acceptee) expect(message).toBeNull();
    else expect(message).toBe(`Cette édition est ouverte aux personnes de ${ageMin} à ${ageMax} ans le jour du rendez-vous.`);
    expect(await inscrits()).toHaveLength(acceptee ? 1 : 0);
  });

  it("un 29 février d'une année non bissextile n'est pas une date de naissance", () => {
    expect(demandeInscriptionSchema.safeParse({ ...saisie, dateNaissance: "2001-02-29" }).error?.issues[0]?.message)
      .toBe("Date de naissance incomplète ou invalide : écris-la au format jj/mm/aaaa, par exemple 14/02/1995.");
    expect(demandeInscriptionSchema.safeParse({ ...saisie, dateNaissance: "2000-02-29" }).success).toBe(true);
  });

  it.each(["2090-01-01", "1900-01-01", "0001-01-01"])("naissance absurde (%s) : refusée sans planter", async (naissance) => {
    await creerEditionCloves(db);
    expect(await issue(inscrireParticipant(demande({ dateNaissance: naissance }), null))).toMatch(/de 25 à 45 ans/);
    expect(await inscrits()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------

describe("édition ouverte aux inscriptions", () => {
  it.each([
    [-1, true],
    [0, false],
    [1, false],
  ])("fin des inscriptions %s ms : acceptée = %s", async (decalage, acceptee) => {
    const fin = new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000);
    await creerEditionCloves(db, { inscriptionsFermeesLe: fin });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(fin.getTime() + decalage);
    const message = await refus(inscrireParticipant(demande(), null));
    expect(message).toBe(acceptee ? null : "Les inscriptions à CLOVES sont fermées.");
    expect(await inscrits()).toHaveLength(acceptee ? 1 : 0);
  });

  it.each(["brouillon", "archivee"] as const)("une édition « %s » aux dates ouvertes ne prend aucune inscription", async (statut) => {
    await creerEditionCloves(db, { statut });
    expect(await issue(inscrireParticipant(demande(), null))).toMatch(/fermées/);
    expect(await inscrits()).toHaveLength(0);
  });

  it("l'inscription va à l'édition publiée, jamais à un brouillon plus récent", async () => {
    const publiee = await creerEditionCloves(db);
    await creerEditionCloves(db, { statut: "brouillon" });
    await inscrireParticipant(demande(), null);
    expect((await inscrits()).map((p) => p.editionId)).toEqual([publiee.id]);
  });

  it("édition publiée close et brouillon ouvert : inscriptions fermées", async () => {
    await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 1000) });
    await creerEditionCloves(db, { statut: "brouillon" });
    expect(await issue(inscrireParticipant(demande(), null))).toMatch(/fermées/);
    expect(await inscrits()).toHaveLength(0);
  });

  it("une édition archivée pendant l'envoi (l'admin en publie une autre) ne reçoit pas l'inscription", async () => {
    const edition = await creerEditionCloves(db);
    // L'édition est lue, puis l'admin publie une autre édition avant le verrou de la transaction :
    // la phase n'est pas relue sous le verrou.
    vi.mocked(aUnCompteAdmin).mockImplementationOnce(async () => {
      await db.update(clovesEditions).set({ statut: "archivee" }).where(eq(clovesEditions.id, edition.id));
      return false;
    });
    expect(await issue(inscrireParticipant(demande(), null))).toMatch(/fermées/);
    expect(await inscrits()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------

describe("doublons d'email et de numéro", () => {
  it("même email ou même numéro, quelle qu'en soit l'écriture : « déjà en cours »", async () => {
    await creerEditionCloves(db);
    await inscrireParticipant(demande(), null);
    const variantes = [
      { email: "MARIAM@EXAMPLE.COM" },
      { email: "  Mariam@Example.Com  " },
      { telephone: "+225 07 07 07 07 07" },
      { telephone: "+2250707070707" },
      { telephone: "00225 07 07 07 07 07" },
      { telephone: "00 225 07.07.07.07.07" },
      { telephone: "225 07-07-07-07-07" },
      { telephone: "(+225) 0707070707" },
      { telephone: "07.07.07.07.07" },
      { telephone: " 0707070707 " },
      { telephone: "07 07 07 07 07" },
    ];
    expect(await variantesNonRefusees(variantes, /déjà en cours/)).toEqual([]);
    expect(await inscrits()).toHaveLength(1);
  });

  it("le même numéro écrit « +00225 … » ne permet pas une seconde inscription", async () => {
    // Arbitrage : « +225 7 07 07 07 07 » (sans le 0) n'est pas rapproché de « 07 07 07 07 07 ». En Côte d'Ivoire,
    // l'ancien numéro à 8 chiffres et le numéro à 10 chiffres sont deux formats différents : retirer ou ajouter
    // le 0 pourrait confondre deux personnes.
    await creerEditionCloves(db);
    await inscrireParticipant(demande(), null);
    const variantes = [{ telephone: "+00225 07 07 07 07 07" }];
    // Refusé comme doublon, ou comme numéro invalide : les deux conviennent.
    expect(await variantesNonRefusees(variantes, /déjà en cours|ne semble pas valide/)).toEqual([]);
    expect(await inscrits()).toHaveLength(1);
  });

  it.each(["en_attente", "valide", "confirme", "exclu"] as const)(
    "une inscription « %s » bloque son email comme son numéro",
    async (statut) => {
      const edition = await creerEditionCloves(db);
      await creerParticipantCloves(db, edition.id, {
        statut, identifiant: null, email: "mariam@example.com", telephone: "2250707070707",
      });
      const parEmail = await refus(inscrireParticipant(demande({ telephone: autresCoordonnees().telephone }), null));
      const parNumero = await refus(inscrireParticipant(demande({ email: autresCoordonnees().email }), null));
      expect(parEmail).not.toBeNull();
      expect(parNumero).not.toBeNull();
      expect(await inscrits()).toHaveLength(1);
    },
  );

  it.each(["refuse", "annule"] as const)("une inscription « %s » ne bloque plus personne", async (statut) => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id, {
      statut, identifiant: null, email: "mariam@example.com", telephone: "2250707070707",
    });
    expect(await refus(inscrireParticipant(demande(), null))).toBeNull();
    expect(await inscrits()).toHaveLength(2);
  });

  it("le doublon se juge par édition : une inscription sur une édition archivée n'empêche rien", async () => {
    const ancienne = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, ancienne.id, { email: "mariam@example.com", telephone: "2250707070707" });
    await creerEditionCloves(db);
    expect(await refus(inscrireParticipant(demande(), null))).toBeNull();
  });

  it("un membre connecté dont la fiche porte le numéro d'une inscription en cours : « déjà en cours »", async () => {
    await creerEditionCloves(db);
    await inscrireParticipant(demande(), null);
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    expect(await issue(inscrireParticipant(demande(), membre))).toMatch(/déjà en cours/);
    expect(await inscrits()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------

describe("inscriptions simultanées", () => {
  it("quatre envois simultanés de la même personne, écrits différemment : une inscription, un email", async () => {
    await creerEditionCloves(db);
    const envois = [
      demande(),
      demande({ email: "MARIAM@example.com", telephone: "+225 07 07 07 07 07" }),
      demande({ email: " mariam@EXAMPLE.com ", telephone: "00225 0707070707" }),
      demande({ telephone: "07-07-07-07-07" }),
    ];
    const resultats = await Promise.allSettled(envois.map((d) => inscrireParticipant(d, null)));
    expect(resultats.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of resultats) {
      if (r.status === "rejected") {
        expect(r.reason).toBeInstanceOf(ErreurCloves);
        expect((r.reason as Error).message).toMatch(/déjà en cours/);
      }
    }
    expect(await inscrits()).toHaveLength(1);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  it("même numéro, emails différents, en même temps : une seule inscription", async () => {
    await creerEditionCloves(db);
    const resultats = await Promise.allSettled([
      inscrireParticipant(demande({ email: "a@example.com" }), null),
      inscrireParticipant(demande({ email: "b@example.com", telephone: "+225 07 07 07 07 07" }), null),
    ]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await inscrits()).toHaveLength(1);
  });

  it("deux personnes différentes en même temps : toutes deux inscrites (le verrou ne refuse personne)", async () => {
    await creerEditionCloves(db);
    const resultats = await Promise.allSettled([
      inscrireParticipant(demande(autresCoordonnees()), null),
      inscrireParticipant(demande({ ...autresCoordonnees(), genre: "homme" }), null),
    ]);
    expect(resultats.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await inscrits()).toHaveLength(2);
  });

  it("double clic d'un membre connecté : une seule inscription", async () => {
    await creerEditionCloves(db);
    const membre = await creerMembre(db);
    const resultats = await Promise.allSettled([inscrireParticipant(demande(), membre), inscrireParticipant(demande(), membre)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await inscrits()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------

describe("non-membre qui reprend l'email ou le numéro d'un membre", () => {
  const CONNECTE_TOI = "Tu es déjà membre CLANS : connecte-toi à ton espace membre pour t’inscrire au tarif membre.";

  it("doit se connecter, quelle que soit l'écriture de l'email ou du numéro", async () => {
    await creerEditionCloves(db);
    await creerMembre(db, { email: "Mariam.Traore@Example.com", telephone: "2250101010101" });
    const variantes = [
      { email: "mariam.traore@example.com" },
      { email: "  MARIAM.TRAORE@EXAMPLE.COM  " },
      { telephone: "+225 01 01 01 01 01" },
      { telephone: "00225 0101010101" },
      { telephone: "01-01-01-01-01" },
      { telephone: "225 01.01.01.01.01" },
      { telephone: "(+225) 0101010101" },
    ];
    expect(await variantesNonRefusees(variantes, /connecte-toi/)).toEqual([]);
    expect(await inscrits()).toHaveLength(0);
  });

  it("le message ne révèle rien de la fiche du membre", async () => {
    await creerEditionCloves(db);
    const membre = await creerMembre(db, { prenom: "Fatou", nom: "Diallo", telephone: "2250101010101" });
    const message = await refus(inscrireParticipant(demande({ telephone: "0101010101" }), null));
    expect(message).toBe(CONNECTE_TOI);
    for (const indice of [membre.prenom, membre.nom, membre.numero!, membre.email]) expect(message).not.toContain(indice);
  });

  it.each(["suspendu", "en_attente"] as const)(
    "un membre « %s » (sans accès à l'espace membre) s'inscrit en non-membre, sans rattachement",
    async (statut) => {
      await creerEditionCloves(db);
      await creerMembre(db, { statut, email: "mariam@example.com", telephone: "2250707070707" });
      expect(await refus(inscrireParticipant(demande(), null))).toBeNull();
      expect((await inscrits())[0]).toMatchObject({ membreId: null, email: "mariam@example.com" });
    },
  );
});

// ---------------------------------------------------------------------------------------------------------

describe("email d'un compte d'administration", () => {
  it("refusé quelle qu'en soit l'écriture (casse, espaces)", async () => {
    await creerEditionCloves(db);
    await db.insert(administrateurs).values({ email: "chef@clans.ci", prenom: "Chef" });
    const variantes = [{ email: "chef@clans.ci" }, { email: "CHEF@Clans.CI" }, { email: "  Chef@clans.ci  " }];
    expect(await variantesNonRefusees(variantes, /administration/)).toEqual([]);
    expect(await inscrits()).toHaveLength(0);
  });

  it("refusé pour un super admin défini par ADMIN_EMAILS, sans compte en base", async () => {
    vi.stubEnv("ADMIN_EMAILS", "autre@clans.ci, Patronne@Clans.ci");
    await creerEditionCloves(db);
    expect(await issue(inscrireParticipant(demande({ email: "patronne@clans.ci" }), null))).toMatch(/administration/);
    expect(await inscrits()).toHaveLength(0);
  });

  it("refusé pour un membre connecté dont la fiche porte l'email d'un administrateur", async () => {
    await creerEditionCloves(db);
    await db.insert(administrateurs).values({ email: "chef@clans.ci", prenom: "Chef" });
    const membre = await creerMembre(db, { email: "Chef@Clans.ci" });
    expect(await issue(inscrireParticipant(demande(), membre))).toMatch(/administration/);
    expect(await inscrits()).toHaveLength(0);
  });

  it("refusé aussi pour un compte d'administration désactivé (réactivable à tout moment)", async () => {
    // Une fois réactivé, cet administrateur verrait les fiches des participants de l'édition (spec 5.11).
    await creerEditionCloves(db);
    await db.insert(administrateurs).values({ email: "chef@clans.ci", prenom: "Chef", actif: false });
    expect(await issue(inscrireParticipant(demande({ email: "chef@clans.ci" }), null))).toMatch(/administration/);
    expect(await inscrits()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------

describe("présentation : coordonnées déguisées", () => {
  // Identité de la demande : Mariam Traoré. Les pseudos et emails ci-dessous n'en reprennent rien.

  it("formes reconnues : refusées", async () => {
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Écris-moi au 07 07 07 07 07",
        "Mon numéro : +225 0707 0707 07",
        "Mon numéro : 0 7 0 7 0 7 0 7 0 7",
        "Mon numéro : 07.07.07.07.07",
        "Mon numéro : 07 07 07 07 07",
        "Mon numéro : 07 07 07 07 07",
        "Mon contact : bel_ange@gmail.com",
        "Mon contact : bel_ange [at] gmail.com",
        "Mon contact : bel_ange(at)gmail.com",
        "Mon contact : t.me/bel_ange",
        "Mon contact : bit.ly/bel225",
        "Mon contact : tinyurl.com/belange",
        "Mon contact : HTTPS://EXEMPLE.COM",
        "Mon contact : www.belange.ci",
        "Mon contact : wa.me / 2250707070707",
        "Mon contact : @bel_ange",
        "Mon contact : insta: bel.ange",
        "Mon contact : snap kofi225",
        "Membre CLANS-000123",
        "Membre clans000123",
        "Signé MARIAM",
        "traore dans l’âme",
        "Mariam_Traore pour les intimes",
      ]),
    ).toEqual([]);
    expect(await inscrits()).toHaveLength(0);
  });

  it("présentations ordinaires acceptées, prénom ou nom inclus dans un autre mot compris", async () => {
    await creerEditionCloves(db);
    const ordinaires = [
      { prenom: "Ange", nom: "Sy", presentation: "J’aime les anges, le système D et la danse." },
      { prenom: "Marie-Claire", nom: "Ba", presentation: "Mariée ? Non. Bavarde ? Oui !" },
      { presentation: "J’ai 2 enfants et 10 ans de salsa. Budget 25 000 FCFA, rendez-vous à 18 h 30." },
      { presentation: "Fan de TikTok et de danse. J’aime Facebook." },
    ];
    const refusees: string[] = [];
    for (const valeurs of ordinaires) {
      const message = await refus(inscrireParticipant(demande({ ...autresCoordonnees(), ...valeurs }), null));
      if (message !== null) refusees.push(`${valeurs.presentation} → ${message}`);
    }
    expect(refusees).toEqual([]);
    expect(await inscrits()).toHaveLength(ordinaires.length);
  });

  it("séparateurs invisibles (espace sans chasse, trait d'union conditionnel, gluon) : refusés", async () => {
    // Affichés, ces textes se lisent exactement comme « 0707070707 », « bel_ange@gmail.com » ou « Mariam ».
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Mon numéro : 07​07​07​07​07",
        "Mon numéro : 07­07­07­07­07",
        "Mon numéro : 0707⁠070707",
        "Mon contact : bel_ange​@​gmail​.com",
        "Signé Mari​am",
      ]),
    ).toEqual([]);
  });

  it("retours à la ligne, tabulations, espaces doublés, tirets entourés d'espaces : refusés", async () => {
    // Le navigateur affiche « 07 07 07 07 07 » pour les deux premières formes (blancs fusionnés).
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Mon numéro :\n07\n07\n07\n07\n07",
        "Mon numéro : 07  07  07  07  07",
        "Mon numéro : 07\t07\t07\t07\t07",
        "Mon numéro : 07 - 07 - 07 - 07 - 07",
      ]),
    ).toEqual([]);
  });

  it("barres obliques, soulignés ou virgules entre les chiffres : refusés", async () => {
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Mon numéro : 07/07/07/07/07",
        "Mon numéro : 07_07_07_07_07",
        "Mon numéro : 07,07,07,07,07",
      ]),
    ).toEqual([]);
  });

  it("chiffres Unicode (pleine chasse, arabes, mathématiques) : refusés", async () => {
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Mon numéro : ０７ ０７ ０７ ０７ ０７",
        "Mon numéro : ٠٧٠٧٠٧٠٧٠٧",
        "Mon numéro : 𝟎𝟕𝟎𝟕𝟎𝟕𝟎𝟕𝟎𝟕",
      ]),
    ).toEqual([]);
  });

  it("liens raccourcis et domaines hors de la liste : refusés", async () => {
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Tout est là : linktr.ee/bel_ange",
        "Tout est là : is.gd/abc12",
        "Tout est là : rb.gy/abc12",
        "Tout est là : youtu.be/abc12",
        "Tout est là : lnkd.in/belange",
        "Tout est là : belange.xyz",
      ]),
    ).toEqual([]);
  });

  it("numéro ou email écrits en toutes lettres : refusés", async () => {
    // Arbitrage : les chiffres écrits avec la lettre O (« O7 O7 O7 O7 O7 ») restent tolérés. Lire « O » comme
    // « 0 » ferait masquer trop de textes ordinaires (sigles, mots courts, « O2 », « 6 ans O.K. »…) ; ce cas
    // figure parmi les présentations laissées intactes de tests/cloves-masquage.test.ts.
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Mon numéro : zéro sept zéro sept zéro sept zéro sept zéro sept",
        "Mon contact : bel_ange arobase gmail point com",
        "Mon contact : bel_ange (at) gmail (dot) com",
        "Mon site : belange[.]com",
      ]),
    ).toEqual([]);
  });

  it("réseau abrégé, @ détaché ou pleine chasse, numéro membre espacé : refusés", async () => {
    await creerEditionCloves(db);
    expect(
      await presentationsAcceptees([
        "Mon contact : IG : bel_ange",
        "Mon contact : Twitter : bel_ange",
        "Mon contact : @ bel_ange",
        "Mon contact : ＠bel_ange",
        "Membre CLANS 000123",
      ]),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------

describe("centres d'intérêt", () => {
  it.each<[unknown, string]>([
    [["nature", "Musique", "Danse"], "casse différente"],
    [["Nature ", "Musique", "Danse"], "espace final"],
    [["Cinema", "Musique", "Danse"], "accent omis"],
    [["__proto__", "Musique", "Danse"], "clé d'objet"],
    [["toString", "constructor", "Danse"], "clés d'objet"],
    [["Nature", "Musique", ""], "valeur vide"],
    [["Nature", "Nature", "Musique", "Danse"], "doublon parmi 4"],
    [["Nature", "Musique", "Danse", "Sport", "Sport"], "doublon parmi 5"],
    [["Nature", "Musique", "Danse", "Sport", "Mode", "Mode"], "doublon parmi 6"],
    ["Nature", "chaîne au lieu d'une liste"],
    [[], "aucun"],
  ])("refuse %j (%s)", (interets) => {
    expect(demandeInscriptionSchema.safeParse({ ...saisie, interets }).success).toBe(false);
  });

  it("3 ou 5 valeurs distinctes de la liste : enregistrées telles quelles, dans l'ordre", async () => {
    await creerEditionCloves(db);
    await inscrireParticipant(demande({ interets: ["Mode", "Cinéma", "Spiritualité"] }), null);
    const cinq = ["Entrepreneuriat", "Lecture", "Gastronomie", "Voyages", "Culture"];
    await inscrireParticipant(demande({ ...autresCoordonnees(), interets: cinq }), null);
    expect((await inscrits()).map((p) => p.interets).sort()).toEqual(
      [["Mode", "Cinéma", "Spiritualité"], cinq].sort(),
    );
  });
});

// ---------------------------------------------------------------------------------------------------------

describe("Server Function inscrireCloves : seul le serveur décide", () => {
  /** Formulaire tel que le navigateur l'envoie : cases d'intérêts répétées, case du règlement à « on ». */
  function formulaire(valeurs: Record<string, string> = {}, interets: (string | File)[] = ["Nature", "Musique", "Danse"]) {
    const f = new FormData();
    const champs = {
      prenom: "Mariam", nom: "Traoré", email: "mariam@example.com", telephone: "07 07 07 07 07",
      dateNaissance: neLe(new Date(), 30), genre: "femme", presentation: "J’aime la randonnée et la salsa.",
      reglementAccepte: "on", ...valeurs,
    };
    for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
    for (const interet of interets) f.append("interets", interet);
    return f;
  }

  it("statut, identifiant, membreId, editionId ou dates ajoutés au formulaire sont ignorés", async () => {
    const publiee = await creerEditionCloves(db);
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const membre = await creerMembre(db);
    const f = formulaire({
      statut: "confirme", identifiant: "CLV-001", membreId: membre.id, editionId: String(brouillon.id),
      valideLe: "2026-01-01T00:00:00Z", confirmeLe: "2026-01-01T00:00:00Z", masquages: "-5",
    });
    expect(await inscrireCloves(null, f)).toEqual({ ok: true });
    const [p] = await inscrits();
    expect(p).toMatchObject({
      editionId: publiee.id, statut: "en_attente", identifiant: null, membreId: null, valideLe: null, confirmeLe: null,
      masquages: 0,
    });
  });

  it("intérêts répétés ou fichier à la place d'un intérêt : refusés, rien d'enregistré", async () => {
    await creerEditionCloves(db);
    expect(await inscrireCloves(null, formulaire({}, ["Nature", "Nature", "Musique"]))).toEqual({
      ok: false, message: "Choisis entre 3 et 5 centres d’intérêt.",
    });
    const fichier = new File(["Nature"], "Nature", { type: "text/plain" });
    expect(await inscrireCloves(null, formulaire({}, ["Musique", "Danse", fichier]))).toMatchObject({ ok: false });
    expect(await inscrits()).toHaveLength(0);
  });

  it("une présentation faite seulement de caractères invisibles est refusée", async () => {
    await creerEditionCloves(db);
    const acceptees: string[] = [];
    for (const presentation of ["​​​", "⠀⠀", "ㅤ"]) {
      const resultat = await inscrireCloves(null, formulaire({ ...autresCoordonnees(), presentation }));
      if (resultat?.ok) acceptees.push(lisible(presentation));
    }
    expect(acceptees).toEqual([]);
  });
});
