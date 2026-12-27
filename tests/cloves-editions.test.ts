import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DonneesEdition, EditionCloves } from "@/lib/cloves/editions";
import { clovesEditions, clovesPaiements } from "@/lib/db/schema";
import { MONTANT_MINIMUM } from "@/lib/paiement/gateway";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));

const {
  archiverEdition,
  creerEdition,
  dateImageEdition,
  editionChoisie,
  editionPubliee,
  enregistrerImageEdition,
  ErreurCloves,
  modifierEdition,
  placesRestantes,
  publierEdition,
  urlImageEdition,
} = await import("@/lib/cloves/editions");
const { GET: image } = await import("@/app/api/cloves/editions/[id]/image/route");

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

const JOUR = 86_400_000;
/** Dans `jours` jours, à la minute près (comme le formulaire de l'admin). */
const dans = (jours: number) => new Date(Math.floor((Date.now() + jours * JOUR) / 60_000) * 60_000);
const donnees = (valeurs: Partial<DonneesEdition> = {}): DonneesEdition => ({
  titre: "Édition février 2027", accroche: "Là où les belles histoires commencent.", description: null, lieu: "Abidjan",
  rendezVousLe: dans(50), finLe: new Date(dans(50).getTime() + 6 * 3_600_000), placesFemmes: 20, placesHommes: 20,
  ageMin: 25, ageMax: 45, prixMembre: 15_000, prixNonMembre: 25_000, reglement: "Règlement CLOVES.", selectionsMax: 5,
  inscriptionsFermeesLe: dans(20), selectionOuverteLe: dans(25), matchsRevelesLe: dans(35), choixFinalOuvertLe: dans(40),
  choixFinalFermeLe: dans(43), ...valeurs,
});
/** Champs renvoyés par le formulaire de modification. */
const formulaireDe = (e: EditionCloves): DonneesEdition => ({
  titre: e.titre, accroche: e.accroche, description: e.description, lieu: e.lieu, rendezVousLe: e.rendezVousLe,
  finLe: e.finLe, placesFemmes: e.placesFemmes, placesHommes: e.placesHommes, ageMin: e.ageMin, ageMax: e.ageMax,
  prixMembre: e.prixMembre, prixNonMembre: e.prixNonMembre, reglement: e.reglement, selectionsMax: e.selectionsMax,
  inscriptionsFermeesLe: e.inscriptionsFermeesLe, selectionOuverteLe: e.selectionOuverteLe,
  matchsRevelesLe: e.matchsRevelesLe, choixFinalOuvertLe: e.choixFinalOuvertLe, choixFinalFermeLe: e.choixFinalFermeLe,
});
const lireEdition = async (id: number) => (await db.select().from(clovesEditions).where(eq(clovesEditions.id, id)))[0];
let n = 0;
const paiement = (participantId: string, editionId: number, creeLe: Date) =>
  db.insert(clovesPaiements).values({ reference: `CLANS-CLV-TEST${++n}`, participantId, editionId, montant: 15_000,
    tarif: "membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "0101010101", creeLe });

describe("creerEdition", () => {
  it("crée une édition en brouillon", async () => {
    expect(await lireEdition(await creerEdition(donnees()))).toMatchObject({ statut: "brouillon", prixMembre: 15_000 });
  });
  it.each([
    [{ selectionOuverteLe: dans(19) }, /se suivre/],
    [{ choixFinalFermeLe: dans(51) }, /se suivre/],
    [{ prixMembre: MONTANT_MINIMUM - 1 }, /au moins/],
    [{ prixNonMembre: 14_000 }, /non-membre/],
    [{ ageMin: 17 }, /âge minimum/],
    [{ ageMin: 46 }, /âge minimum/],
    [{ inscriptionsFermeesLe: dans(-1) }, /Fin des inscriptions.*dans le futur/],
    [{ finLe: dans(-1) }, /Fin du rendez-vous.*dans le futur/],
    // Fin à 30 jours du rendez-vous ou au-delà (faute de frappe sur le mois) : l'espace serait fermé avant.
    // Getter : la date est calculée à l'exécution du test, comme le rendez-vous de donnees() (calculée à la
    // collecte, elle retarderait de la durée de la suite et tomberait avant rendez-vous + 30 jours).
    [{ get finLe() { return dans(80); } }, /fin du rendez-vous doit précéder la fermeture de l’espace, 30 jours/],
    [{ get finLe() { return dans(81); } }, /fin du rendez-vous doit précéder la fermeture de l’espace, 30 jours/],
  ])("refuse %o", async (valeurs, message) => {
    await expect(creerEdition(donnees(valeurs))).rejects.toThrow(message);
    expect(await db.select().from(clovesEditions)).toHaveLength(0);
  });
  it("lève une ErreurCloves (message affichable) et n'enregistre rien (transaction annulée)", async () => {
    await expect(creerEdition(donnees({ ageMin: 17 }))).rejects.toBeInstanceOf(ErreurCloves);
    expect(await db.select().from(clovesEditions)).toHaveLength(0);
  });
});

describe("modifierEdition", () => {
  it("accepte une date passée renvoyée tronquée à la minute et garde sa valeur (Review Focus 5)", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 2 * JOUR - 17_000) });
    const tronquee = new Date(Math.floor(e.inscriptionsFermeesLe.getTime() / 60_000) * 60_000);
    await modifierEdition(e.id, { ...formulaireDe(e), titre: "Édition février 2027 — complet", inscriptionsFermeesLe: tronquee });
    const apres = await lireEdition(e.id);
    expect(apres.titre).toBe("Édition février 2027 — complet");
    expect(apres.inscriptionsFermeesLe).toEqual(e.inscriptionsFermeesLe);
  });
  it("refuse de changer une date déjà passée", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-2) });
    await expect(modifierEdition(e.id, { ...formulaireDe(e), inscriptionsFermeesLe: dans(-1) }))
      .rejects.toThrow(/Fin des inscriptions.*déjà passée/);
  });
  it("refuse de placer une date future dans le passé", async () => {
    const e = await creerEditionCloves(db);
    await expect(modifierEdition(e.id, { ...formulaireDe(e), inscriptionsFermeesLe: dans(-1) })).rejects.toThrow(/dans le futur/);
  });
  it("le rendez-vous se déplace avant l'ouverture de la sélection, plus après", async () => {
    const avant = await creerEditionCloves(db);
    const nouveauRdv = dans(55);
    await modifierEdition(avant.id, { ...formulaireDe(avant), rendezVousLe: nouveauRdv });
    expect((await lireEdition(avant.id)).rendezVousLe).toEqual(nouveauRdv);
    const apres = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1) });
    await expect(modifierEdition(apres.id, { ...formulaireDe(apres), rendezVousLe: dans(55) })).rejects.toThrow(/rendez-vous/);
  });
  it("le nombre de sélections change avant l'ouverture de la sélection, plus après (ni abaissé ni relevé)", async () => {
    const avant = await creerEditionCloves(db);
    await modifierEdition(avant.id, { ...formulaireDe(avant), selectionsMax: 3 });
    expect((await lireEdition(avant.id)).selectionsMax).toBe(3);
    const apres = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1) });
    for (const selectionsMax of [2, 8]) {
      await expect(modifierEdition(apres.id, { ...formulaireDe(apres), titre: "Autre", selectionsMax })).rejects.toThrow(
        "Le nombre de sélections ne peut plus être modifié : la sélection a commencé.",
      );
    }
    expect(await lireEdition(apres.id)).toMatchObject({ titre: apres.titre, selectionsMax: 5 });
    // Renvoyé inchangé (le formulaire le fige), il n'empêche pas de modifier le reste.
    await modifierEdition(apres.id, { ...formulaireDe(apres), titre: "Autre" });
    expect((await lireEdition(apres.id)).titre).toBe("Autre");
  });
  it("fin non saisie, rendez-vous à venir : la fin implicite renvoyée (formulaire) ne change rien, une autre fin est enregistrée", async () => {
    const e = await creerEditionCloves(db, { rendezVousLe: dans(50), finLe: null });
    const implicite = new Date(e.rendezVousLe.getTime() + 6 * 3_600_000);
    await modifierEdition(e.id, { ...formulaireDe(e), titre: "Autre", finLe: implicite });
    expect(await lireEdition(e.id)).toMatchObject({ titre: "Autre", finLe: null });
    const fin = new Date(e.rendezVousLe.getTime() + 8 * 3_600_000);
    await modifierEdition(e.id, { ...formulaireDe(e), finLe: fin });
    expect((await lireEdition(e.id)).finLe).toEqual(fin);
  });
  it("fin non saisie, rendez-vous fini (6 h après son début) : elle est passée, une fin future est refusée", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-40), selectionOuverteLe: dans(-35),
      matchsRevelesLe: dans(-25), choixFinalOuvertLe: dans(-20), choixFinalFermeLe: dans(-15), rendezVousLe: dans(-2),
      finLe: null });
    await expect(modifierEdition(e.id, { ...formulaireDe(e), finLe: dans(3) })).rejects.toThrow(
      "La date « Fin du rendez-vous » est déjà passée : elle ne peut plus être modifiée.",
    );
    // Renvoyée telle quelle (le formulaire la fige), la fin implicite n'empêche pas de corriger le lieu.
    const implicite = new Date(e.rendezVousLe.getTime() + 6 * 3_600_000);
    await modifierEdition(e.id, { ...formulaireDe(e), lieu: "Abidjan, Plateau", finLe: implicite });
    expect(await lireEdition(e.id)).toMatchObject({ lieu: "Abidjan, Plateau", finLe: null });
  });
  it("refuse un calendrier dans le désordre, sans rien modifier (transaction annulée)", async () => {
    const e = await creerEditionCloves(db);
    await expect(modifierEdition(e.id, { ...formulaireDe(e), titre: "Autre", matchsRevelesLe: dans(24) }))
      .rejects.toThrow(/se suivre/);
    const apres = await lireEdition(e.id);
    expect(apres.titre).toBe(e.titre);
    expect(apres.matchsRevelesLe).toEqual(e.matchsRevelesLe);
  });
});

describe("publication et choix de l'édition", () => {
  it("publier une édition archive celle qui était publiée", async () => {
    const a = await creerEditionCloves(db);
    const b = await creerEditionCloves(db, { statut: "brouillon" });
    await publierEdition(b.id);
    expect((await editionPubliee())?.id).toBe(b.id);
    expect((await lireEdition(a.id)).statut).toBe("archivee");
  });
  it("refuse de remplacer une édition en cours qui a des inscriptions actives (ni refusées ni annulées)", async () => {
    for (const statut of ["en_attente", "valide", "confirme", "exclu"] as const) {
      await viderBase(db);
      const a = await creerEditionCloves(db, { titre: "Édition février 2027" });
      await creerParticipantCloves(db, a.id, statut === "confirme" ? {} : { statut, identifiant: null });
      const b = await creerEditionCloves(db, { statut: "brouillon" });
      await expect(publierEdition(b.id), statut).rejects.toThrow(
        "L’édition « Édition février 2027 » a des inscriptions en cours : publie la suivante après la fin de son rendez-vous.",
      );
      expect((await editionPubliee())?.id).toBe(a.id);
      expect((await lireEdition(b.id)).statut).toBe("brouillon");
    }
  });
  it("remplace une édition sans inscription active, ou dont l'aventure est terminée", async () => {
    // Seulement des inscriptions refusées ou annulées : rien à couper.
    const a = await creerEditionCloves(db);
    for (const statut of ["refuse", "annule"] as const) {
      await creerParticipantCloves(db, a.id, { statut, identifiant: null });
    }
    const b = await creerEditionCloves(db, { statut: "brouillon" });
    await publierEdition(b.id);
    expect((await editionPubliee())?.id).toBe(b.id);
    // Rendez-vous passé : l'édition terminée s'archive, même avec des participants confirmés.
    await creerParticipantCloves(db, b.id);
    await db
      .update(clovesEditions)
      .set({
        inscriptionsFermeesLe: dans(-60), selectionOuverteLe: dans(-50), matchsRevelesLe: dans(-40),
        choixFinalOuvertLe: dans(-30), choixFinalFermeLe: dans(-20), rendezVousLe: dans(-10), finLe: null,
      })
      .where(eq(clovesEditions.id, b.id));
    const c = await creerEditionCloves(db, { statut: "brouillon" });
    await publierEdition(c.id);
    expect((await editionPubliee())?.id).toBe(c.id);
    expect((await lireEdition(b.id)).statut).toBe("archivee");
  });
  it("une seule publication à la fois : chaque UPDATE se fait sous le verrou de publication", async () => {
    // PGlite n'a qu'une connexion : la course de deux clics simultanés ne s'y reproduit pas. Un déclencheur
    // de test refuse donc toute modification d'édition faite sans verrou consultatif pris.
    await db.execute(sql`create function exiger_verrou() returns trigger language plpgsql as $$
      begin
        if not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted) then
          raise exception 'publication sans verrou';
        end if;
        return null;
      end $$`);
    await db.execute(sql`create trigger exiger_verrou before update on ${clovesEditions}
      for each statement execute function exiger_verrou()`);
    try {
      const a = await creerEditionCloves(db);
      const b = await creerEditionCloves(db, { statut: "brouillon" });
      const c = await creerEditionCloves(db, { statut: "brouillon" });
      await Promise.all([publierEdition(b.id), publierEdition(c.id)]);
      const publiees = await db.select().from(clovesEditions).where(eq(clovesEditions.statut, "publiee"));
      expect(publiees).toHaveLength(1);
      expect((await lireEdition(a.id)).statut).toBe("archivee");
    } finally {
      await db.execute(sql`drop trigger exiger_verrou on ${clovesEditions}`);
      await db.execute(sql`drop function exiger_verrou()`);
    }
  });
  it("editionChoisie : ?edition=, sinon la publiée, sinon la première", async () => {
    const publiee = await creerEditionCloves(db);
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const editions = [brouillon, publiee];
    expect(editionChoisie(editions, String(brouillon.id))?.id).toBe(brouillon.id);
    expect(editionChoisie(editions, [String(brouillon.id), "x"])?.id).toBe(brouillon.id);
    expect(editionChoisie(editions, undefined)?.id).toBe(publiee.id);
    expect(editionChoisie(editions, "999")?.id).toBe(publiee.id);
    expect(editionChoisie([brouillon], "abc")?.id).toBe(brouillon.id);
    expect(editionChoisie([], undefined)).toBeNull();
  });
});

describe("placesRestantes", () => {
  it("places − (confirmés + paiements en attente de moins de 15 min), par genre", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id);
    const homme = await creerParticipantCloves(db, e.id, { genre: "homme", statut: "valide", identifiant: null });
    const femme = await creerParticipantCloves(db, e.id, { statut: "valide", identifiant: null });
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "en_attente", identifiant: null });
    await paiement(homme.id, e.id, new Date());
    await paiement(femme.id, e.id, new Date(Date.now() - 20 * 60_000));
    expect(await placesRestantes(e.id)).toEqual({ femmes: 18, hommes: 19 });
  });
  it("un paiement en attente d'une inscription annulée, refusée ou exclue ne retient pas de place", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 4 });
    for (const statut of ["annule", "refuse", "exclu", "valide"] as const) {
      const p = await creerParticipantCloves(db, e.id, { statut, identifiant: null });
      await paiement(p.id, e.id, new Date());
    }
    expect((await placesRestantes(e.id)).femmes).toBe(3);
  });
  it("ne descend pas sous zéro", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 1 });
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id);
    expect((await placesRestantes(e.id)).femmes).toBe(0);
  });
});

describe("affiche de l'édition", () => {
  it("se sert par /api/cloves/editions/[id]/image avec son type et une URL versionnée", async () => {
    const e = await creerEditionCloves(db);
    expect(await dateImageEdition(e.id)).toBeNull();
    await enregistrerImageEdition(e.id, { type: "image/png", donnees: Buffer.from([1, 2, 3]), taille: 3 });
    const reponse = await image(new Request("http://localhost"), { params: Promise.resolve({ id: String(e.id) }) });
    expect(reponse.status).toBe(200);
    expect(reponse.headers.get("Content-Type")).toBe("image/png");
    expect([...new Uint8Array(await reponse.arrayBuffer())]).toEqual([1, 2, 3]);
    const date = await dateImageEdition(e.id);
    expect(urlImageEdition(e.id, date)).toBe(`/api/cloves/editions/${e.id}/image?v=${date!.getTime()}`);
    expect(urlImageEdition(e.id, null)).toBeNull();
  });
  it("404 sans affiche ou pour un identifiant invalide", async () => {
    const e = await creerEditionCloves(db);
    for (const id of [String(e.id), "abc", "-1"]) {
      expect((await image(new Request("http://localhost"), { params: Promise.resolve({ id }) })).status).toBe(404);
    }
  });
});

describe("archivage", () => {
  const TERMINEE = { inscriptionsFermeesLe: dans(-40), selectionOuverteLe: dans(-35), matchsRevelesLe: dans(-25),
    choixFinalOuvertLe: dans(-20), choixFinalFermeLe: dans(-15), rendezVousLe: dans(-8) };
  it("archive une édition publiée dont le rendez-vous est passé, et date la modification", async () => {
    const e = await creerEditionCloves(db, { ...TERMINEE, modifieLe: dans(-1) });
    await creerParticipantCloves(db, e.id);
    await archiverEdition(e.id);
    const apres = await lireEdition(e.id);
    expect(apres.statut).toBe("archivee");
    expect(apres.modifieLe.getTime()).toBeGreaterThan(dans(-1).getTime());
  });
  it("refuse d'archiver une édition dont le rendez-vous a commencé mais n'est pas fini (messagerie encore ouverte)", async () => {
    // finLe nul : le rendez-vous, commencé il y a une heure, finit 6 h après son début (finRendezVous).
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-40), selectionOuverteLe: dans(-35),
      matchsRevelesLe: dans(-25), choixFinalOuvertLe: dans(-20), choixFinalFermeLe: dans(-15),
      rendezVousLe: new Date(Date.now() - 3_600_000) });
    await creerParticipantCloves(db, e.id);
    await expect(archiverEdition(e.id))
      .rejects.toThrow("Cette édition a des inscriptions en cours : elle ne peut être archivée qu’après la fin de son rendez-vous.");
    expect((await lireEdition(e.id)).statut).toBe("publiee");
  });
  it("refuse d'archiver une édition publiée en cours qui a des inscriptions actives", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { statut: "en_attente", identifiant: null });
    await expect(archiverEdition(e.id))
      .rejects.toThrow("Cette édition a des inscriptions en cours : elle ne peut être archivée qu’après la fin de son rendez-vous.");
    expect((await lireEdition(e.id)).statut).toBe("publiee");
  });
  it("sans inscription active (brouillon, ou seulement refus et annulations) : archivée à tout moment", async () => {
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const publiee = await creerEditionCloves(db);
    await creerParticipantCloves(db, publiee.id, { statut: "refuse", identifiant: null });
    await creerParticipantCloves(db, publiee.id, { statut: "annule", identifiant: null });
    await archiverEdition(brouillon.id);
    await archiverEdition(publiee.id);
    expect([(await lireEdition(brouillon.id)).statut, (await lireEdition(publiee.id)).statut]).toEqual(["archivee", "archivee"]);
  });
  it("déjà archivée ou inexistante : refusé", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee" });
    await expect(archiverEdition(e.id)).rejects.toThrow("Cette édition est déjà archivée.");
    await expect(archiverEdition(999_999)).rejects.toThrow("Cette édition n’existe plus.");
  });
  it("publier pendant qu'une autre édition est en cours avec des inscriptions : refusé (Review Focus 5)", async () => {
    const enCours = await creerEditionCloves(db);
    await creerParticipantCloves(db, enCours.id);
    const suivante = await creerEditionCloves(db, { statut: "brouillon" });
    await expect(publierEdition(suivante.id))
      .rejects.toThrow("L’édition « Édition février 2027 » a des inscriptions en cours : publie la suivante après la fin de son rendez-vous.");
    expect([(await lireEdition(enCours.id)).statut, (await lireEdition(suivante.id)).statut]).toEqual(["publiee", "brouillon"]);
    await db.update(clovesEditions).set(TERMINEE).where(eq(clovesEditions.id, enCours.id));
    await publierEdition(suivante.id);
    expect((await lireEdition(enCours.id)).statut).toBe("archivee");
  });
});
