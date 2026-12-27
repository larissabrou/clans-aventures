import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { administrateurs, clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
const { demandeInscriptionSchema, inscrireParticipant } = await import("@/lib/cloves/participants");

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
});

/** AAAA-MM-JJ : `annees` ans avant `date`, décalé de `jours`. */
const neLe = (date: Date, annees: number, jours = 0) => {
  const d = new Date(date);
  d.setUTCFullYear(d.getUTCFullYear() - annees);
  d.setUTCDate(d.getUTCDate() + jours);
  return d.toISOString().slice(0, 10);
};
const saisie = {
  prenom: "Awa", nom: "Koné", email: "Awa@Example.com", telephone: "07 07 07 07 07", dateNaissance: neLe(new Date(), 30),
  genre: "femme", interets: ["Nature", "Musique", "Danse"],
  presentation: "J’aime les randonnées, la salsa et les longues discussions.", reglementAccepte: true,
};
const demande = (valeurs: Record<string, unknown> = {}) => demandeInscriptionSchema.parse({ ...saisie, ...valeurs });
const inscrits = () => db.select().from(clovesParticipants);

describe("demandeInscriptionSchema", () => {
  it.each([
    [{ interets: ["Nature", "Musique"] }, "Choisis entre 3 et 5 centres d’intérêt."],
    [{ interets: ["Nature", "Musique", "Danse", "Sport", "Mode", "Lecture"] }, "Choisis entre 3 et 5 centres d’intérêt."],
    [{ interets: ["Nature", "Nature", "Nature"] }, "Choisis entre 3 et 5 centres d’intérêt."],
    [{ interets: ["Nature", "Musique", "Poker"] }, "Choisis tes centres d’intérêt dans la liste."],
    [{ presentation: "   " }, "Présente-toi en quelques mots."],
    [{ presentation: "a".repeat(301) }, "Ta présentation ne doit pas dépasser 300 caractères."],
    [{ reglementAccepte: false }, "Tu dois accepter le règlement de CLOVES."],
    [{ genre: "autre" }, "Indique si tu es une femme ou un homme."],
    [{ dateNaissance: "2001-02-30" }, "Date de naissance incomplète ou invalide : écris-la au format jj/mm/aaaa, par exemple 14/02/1995."],
    [{ email: "awa@" }, "Ton adresse email ne semble pas valide."],
  ])("refuse %o", (valeurs, message) => {
    const resultat = demandeInscriptionSchema.safeParse({ ...saisie, ...valeurs });
    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(message);
  });
  it("les coordonnées sont facultatives (membre connecté)", () => {
    expect(demandeInscriptionSchema.safeParse({ ...saisie, prenom: "", nom: undefined, email: "", telephone: undefined }).success).toBe(true);
    // Champs absents du formulaire : FormData.get() renvoie null.
    const sansCoordonnees = demandeInscriptionSchema.safeParse({ ...saisie, prenom: null, nom: null, email: null, telephone: null });
    expect(sansCoordonnees.success).toBe(true);
    expect(sansCoordonnees.data).toMatchObject({ prenom: undefined, nom: undefined, email: undefined, telephone: undefined });
  });
  it("un retour à la ligne envoyé par le navigateur (« \\r\\n ») compte pour un caractère", () => {
    expect(demande({ presentation: `${"a".repeat(149)}\r\n${"b".repeat(150)}` }).presentation).toHaveLength(300);
  });
});

describe("inscrireParticipant", () => {
  it("inscrit un non-membre en attente, coordonnées normalisées, et lui écrit", async () => {
    await creerEditionCloves(db);
    const { participantId } = await inscrireParticipant(demande(), null);
    const [p] = await inscrits();
    expect(p).toMatchObject({ id: participantId, statut: "en_attente", membreId: null, inscritParMembreId: null, identifiant: null,
      email: "awa@example.com", telephone: "2250707070707", genre: "femme" });
    expect(p.reglementAccepteLe).toBeInstanceOf(Date);
    expect(programmerNotification).toHaveBeenCalledWith({ modele: "cloves-inscription", email: "awa@example.com", prenom: "Awa", titre: "Édition février 2027" });
  });

  it("un membre connecté s'inscrit avec les coordonnées de sa fiche", async () => {
    const edition = await creerEditionCloves(db);
    const membre = await creerMembre(db, { prenom: "Yao", nom: "Kouassi" });
    await inscrireParticipant(demande({ prenom: undefined, nom: undefined, email: undefined, telephone: undefined, genre: "homme" }), membre);
    const [p] = await inscrits();
    expect(p).toMatchObject({ editionId: edition.id, membreId: membre.id, inscritParMembreId: membre.id, prenom: "Yao", nom: "Kouassi", email: membre.email, telephone: membre.telephone });
  });

  it("un email non programmé n'annule pas l'inscription", async () => {
    await creerEditionCloves(db);
    vi.mocked(programmerNotification).mockRejectedValueOnce(new Error("file indisponible"));
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(inscrireParticipant(demande(), null)).resolves.toHaveProperty("participantId");
      expect(await inscrits()).toHaveLength(1);
      expect(erreurs).toHaveBeenCalled();
    } finally {
      erreurs.mockRestore();
    }
  });

  it("exige les coordonnées d'un non-membre", async () => {
    await creerEditionCloves(db);
    await expect(inscrireParticipant(demande({ email: "" }), null)).rejects.toThrow(/Indique ton prénom/);
  });

  it("contrôle l'âge à la date du rendez-vous, bornes comprises", async () => {
    const { rendezVousLe: rdv } = await creerEditionCloves(db);
    // 24 ans aujourd'hui, 25 le jour du rendez-vous : accepté.
    await inscrireParticipant(demande({ dateNaissance: neLe(rdv, 25) }), null);
    await expect(inscrireParticipant(demande({ email: "b@example.com", telephone: "0505050501", dateNaissance: neLe(rdv, 25, 1) }), null))
      .rejects.toThrow(/de 25 à 45 ans/);
    await expect(inscrireParticipant(demande({ email: "c@example.com", telephone: "0505050502", dateNaissance: neLe(rdv, 46) }), null))
      .rejects.toThrow(/de 25 à 45 ans/);
    await inscrireParticipant(demande({ email: "d@example.com", telephone: "0505050503", dateNaissance: neLe(rdv, 46, 1) }), null);
    expect(await inscrits()).toHaveLength(2);
  });

  it("une seule inscription active par email ou par téléphone, quelle qu'en soit l'écriture (Review Focus 1)", async () => {
    await creerEditionCloves(db);
    await inscrireParticipant(demande(), null);
    await expect(inscrireParticipant(demande({ email: "AWA@example.com", telephone: "0505050501" }), null)).rejects.toThrow(/déjà en cours/);
    await expect(inscrireParticipant(demande({ email: "autre@example.com", telephone: "+225 07-07-07-07-07" }), null)).rejects.toThrow(/déjà en cours/);
  });

  it("une inscription annulée ou refusée n'empêche pas de recommencer", async () => {
    await creerEditionCloves(db);
    const { participantId } = await inscrireParticipant(demande(), null);
    await db.update(clovesParticipants).set({ statut: "annule" }).where(eq(clovesParticipants.id, participantId));
    await expect(inscrireParticipant(demande(), null)).resolves.toHaveProperty("participantId");
  });

  it("deux envois simultanés ne créent qu'une inscription (Review Focus 2)", async () => {
    await creerEditionCloves(db);
    const resultats = await Promise.allSettled([inscrireParticipant(demande(), null), inscrireParticipant(demande(), null)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await inscrits()).toHaveLength(1);
  });

  it("un non-membre qui est en fait membre doit se connecter (Review Focus 1)", async () => {
    await creerEditionCloves(db);
    await creerMembre(db, { email: "Awa.Kone@Example.com", telephone: "2250707070707" });
    await expect(inscrireParticipant(demande({ email: "autre@example.com" }), null)).rejects.toThrow(/connecte-toi/);
    await expect(inscrireParticipant(demande({ email: "awa.kone@example.com", telephone: "0505050501" }), null)).rejects.toThrow(/connecte-toi/);
  });

  it("refuse l'email d'un compte d'administration", async () => {
    await creerEditionCloves(db);
    await db.insert(administrateurs).values({ email: "awa@example.com", prenom: "Awa" });
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/administration/);
  });

  it("refuse une présentation avec une coordonnée ou son propre nom (Review Focus 4)", async () => {
    await creerEditionCloves(db);
    await expect(inscrireParticipant(demande({ presentation: "Écris-moi au 07 07 07 07 07" }), null)).rejects.toThrow(/présentation/);
    await expect(inscrireParticipant(demande({ prenom: "Aïcha", presentation: "Ici aicha, j’adore la danse." }), null)).rejects.toThrow(/présentation/);
    await expect(inscrireParticipant(demande({ presentation: "Signé : KONE." }), null)).rejects.toThrow(/présentation/);
    expect(await inscrits()).toHaveLength(0);
  });

  it("présentation, prénom et nom saisis avec un caractère nul : enregistrés sans lui, sans erreur de la base", async () => {
    await creerEditionCloves(db);
    await inscrireParticipant(
      demande({ prenom: "Awa\u0000", nom: "Ko\u0000né", presentation: "J’aime\u0000 la salsa\r\net les balades." }),
      null,
    );
    expect(await inscrits()).toMatchObject([{ prenom: "Awa", nom: "Koné", presentation: "J’aime la salsa\net les balades." }]);
  });

  it("appel direct sans le schéma : la présentation est nettoyée avant le contrôle et l'enregistrement", async () => {
    await creerEditionCloves(db);
    await inscrireParticipant({ ...demande(), presentation: "  Curieuse\u0000 de ⁦tout⁩.  " }, null);
    expect(await inscrits()).toMatchObject([{ presentation: "Curieuse de tout." }]);
    await expect(inscrireParticipant({ ...demande(), email: "autre@example.com", telephone: "0505050505",
      presentation: "\u0000‮​" }, null)).rejects.toThrow("Présente-toi en quelques mots.");
  });

  it("nom écrit à l'envers entre contrôles bidirectionnels : contrôles retirés avant le masquage et du texte enregistré, il ne s'affiche pas en clair", async () => {
    await creerEditionCloves(db);
    // « ‮éruoT mairaM‬ » s'afficherait « Mariam Touré » : lu « éruoT mairaM » par le masquage.
    const saisie = demande({ prenom: "Mariam", nom: "Touré", presentation: "Je suis ‮éruoT mairaM‬, curieuse." });
    expect(saisie.presentation).toBe("Je suis éruoT mairaM, curieuse.");
    await inscrireParticipant(saisie, null);
    const [p] = await inscrits();
    expect(p.presentation).toBe("Je suis éruoT mairaM, curieuse.");
    expect(p.presentation).not.toMatch(/[‪-‮⁦-⁩]/u);
    // Un nom écrit à l'endroit, entouré de contrôles, reste reconnu et refusé.
    await expect(inscrireParticipant(demande({ prenom: "Mariam", nom: "Touré", email: "autre@example.com", telephone: "0505050505",
      presentation: "Ici ⁧Mariam⁩, j’adore danser." }), null)).rejects.toThrow(/présentation/);
  });

  it("refuse quand les inscriptions sont fermées", async () => {
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/fermées/);
    await creerEditionCloves(db, { statut: "brouillon" });
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/fermées/);
    await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 60_000) });
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/fermées/);
  });
});
