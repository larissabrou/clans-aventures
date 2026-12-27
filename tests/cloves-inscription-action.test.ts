import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerMembre } from "./setup/fabriques";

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
// File d'envoi des e-mails : simulée.
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));

const { programmerNotification } = await import("@/lib/jobs");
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

/** Date de naissance (AAAA-MM-JJ) de quelqu'un qui a 30 ans aujourd'hui. */
const naissance = () => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - 30);
  return d.toISOString().slice(0, 10);
};

/** Formulaire tel que le navigateur l'envoie : cases d'intérêts répétées, case du règlement à « on ». */
function formulaire(valeurs: Record<string, string> = {}, interets = ["Nature", "Musique", "Danse"]) {
  const f = new FormData();
  const champs = {
    prenom: "Awa",
    nom: "Koné",
    email: "awa@example.com",
    telephone: "07 07 07 07 07",
    dateNaissance: naissance(),
    genre: "femme",
    presentation: "J’aime la randonnée et la salsa.",
    reglementAccepte: "on",
    ...valeurs,
  };
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  for (const interet of interets) f.append("interets", interet);
  return f;
}

describe("inscrireCloves", () => {
  it("un non-membre envoie le formulaire : demande en attente", async () => {
    await creerEditionCloves(db);
    expect(await inscrireCloves(null, formulaire())).toEqual({ ok: true });
    const [p] = await db.select().from(clovesParticipants);
    expect(p).toMatchObject({ statut: "en_attente", email: "awa@example.com", interets: ["Nature", "Musique", "Danse"] });
  });

  it("un membre connecté : la fiche fait foi, pas les champs envoyés", async () => {
    await creerEditionCloves(db);
    const membre = await creerMembre(db, { prenom: "Yao", nom: "Kouassi" });
    base.membre = membre;
    const envoi = formulaire({ commeMembre: "1", prenom: "Faux", email: "faux@example.com", genre: "homme" });
    expect(await inscrireCloves(null, envoi)).toEqual({ ok: true });
    const [p] = await db.select().from(clovesParticipants);
    expect(p).toMatchObject({ membreId: membre.id, prenom: "Yao", email: membre.email });
  });

  it("formulaire de membre envoyé après la fin de la session : reconnexion demandée, rien d'enregistré", async () => {
    await creerEditionCloves(db);
    // Formulaire du membre : ni prénom, ni nom, ni email, ni téléphone.
    const envoi = formulaire({ commeMembre: "1" });
    for (const champ of ["prenom", "nom", "email", "telephone"]) envoi.delete(champ);
    expect(await inscrireCloves(null, envoi)).toEqual({
      ok: false,
      message: "Ta session membre a expiré : reconnecte-toi pour t’inscrire au tarif membre.",
    });
    expect(await db.select().from(clovesParticipants)).toEqual([]);
  });

  it("renvoie le premier message d'un formulaire invalide", async () => {
    await creerEditionCloves(db);
    expect(await inscrireCloves(null, formulaire({}, ["Nature", "Musique"]))).toEqual({
      ok: false,
      message: "Choisis entre 3 et 5 centres d’intérêt.",
    });
  });

  it("renvoie le message d'une erreur métier", async () => {
    expect(await inscrireCloves(null, formulaire())).toEqual({ ok: false, message: "Les inscriptions à CLOVES sont fermées." });
  });
});
