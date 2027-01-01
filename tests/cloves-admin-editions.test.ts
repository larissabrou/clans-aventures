import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import { clovesEditions, clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
// Admin connecté simulé ; le reste du module reste réel.
vi.mock("@/lib/admin", async (original) => ({
  ...(await original<typeof import("@/lib/admin")>()),
  verifierAdmin: vi.fn(async () => ({ id: "admin" })),
}));
// refresh() exige une Server Action en cours : sans effet ici.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

const {
  actionArchiverEditionCloves,
  actionCreerEditionCloves,
  actionModifierEditionCloves,
  actionPublierEditionCloves,
} = await import("@/app/admin/(gestion)/cloves/actions");
const { ChampsEdition } = await import("@/app/admin/(gestion)/cloves/editions/champs-edition");
const { verifierAdmin } = await import("@/lib/admin");

/** L'appel suivant à verifierAdmin échoue comme sans session admin (lib/admin). */
const refuserAdmin = () =>
  vi.mocked(verifierAdmin).mockRejectedValueOnce(new Error("Accès réservé à l'administration CLANS."));

let db: BaseDeTest;
let fermer: () => Promise<void>;

beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

/** Valeur d'un champ date du formulaire (heure d'Abidjan = UTC), comme ChampsEdition. */
const champ = (d: Date) => d.toISOString().slice(0, 16);

/** Formulaire de modification tel que ChampsEdition le renvoie, sans rien changer (sauf `valeurs`). */
function formulaire(e: EditionCloves, valeurs: Record<string, string> = {}) {
  const f = new FormData();
  const champs = {
    id: String(e.id),
    titre: e.titre,
    accroche: e.accroche,
    description: e.description ?? "",
    lieu: e.lieu ?? "",
    rendezVousLe: champ(e.rendezVousLe),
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
  };
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
}

describe("actionModifierEditionCloves", () => {
  it("enregistre le formulaire renvoyé tel quel après la fin des inscriptions (Review Focus 5)", async () => {
    // Fin des inscriptions passée, avec des secondes : le formulaire la renvoie tronquée à la minute.
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 2 * 86_400_000 - 17_000) });
    expect(await actionModifierEditionCloves(null, formulaire(e, { titre: "Édition février 2027 — complet" }))).toEqual({
      ok: true,
      message: "Édition enregistrée.",
    });
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres.titre).toBe("Édition février 2027 — complet");
    // La date passée garde sa valeur enregistrée (secondes comprises).
    expect(apres.inscriptionsFermeesLe).toEqual(e.inscriptionsFermeesLe);
  });

  it("textes de l'édition nettoyés comme tout texte saisi : ni caractère nul (erreur de la base), ni contrôles bidirectionnels", async () => {
    const e = await creerEditionCloves(db);
    expect(
      await actionModifierEditionCloves(
        null,
        formulaire(e, { titre: "Édition\u0000 mars", lieu: " \u202eAbidjan\u202c ", description: "\u0000", reglement: "Règle 1\r\nRègle 2\u0000" }),
      ),
    ).toEqual({ ok: true, message: "Édition enregistrée." });
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres).toMatchObject({ titre: "Édition mars", lieu: "Abidjan", description: null, reglement: "Règle 1\nRègle 2" });
  });

  it("affiche l'erreur métier quand une date passée est changée", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 2 * 86_400_000) });
    const etat = await actionModifierEditionCloves(
      null,
      formulaire(e, { inscriptionsFermeesLe: champ(new Date(Date.now() - 3_600_000)) }),
    );
    expect(etat).toMatchObject({ ok: false, message: expect.stringMatching(/déjà passée/) });
  });

  it("refuse une date impossible au lieu de la décaler (31/02 deviendrait le 03/03)", async () => {
    const e = await creerEditionCloves(db);
    // Champ facultatif : vide, il est accepté ; saisi, il est contrôlé comme les autres.
    expect(await actionModifierEditionCloves(null, formulaire(e, { inscriptionsOuvertesLe: "2027-02-31T10:00" }))).toEqual({
      ok: false,
      message: "Indique la date et l’heure : début des enregistrements.",
    });
    // 24:00 passerait au lendemain à 00:00.
    expect(await actionModifierEditionCloves(null, formulaire(e, { rendezVousLe: "2027-02-13T24:00" }))).toEqual({
      ok: false,
      message: "Indique la date et l’heure : rendez-vous.",
    });
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres.inscriptionsOuvertesLe).toBeNull();
    expect(apres.rendezVousLe).toEqual(e.rendezVousLe);
  });
});

describe("ChampsEdition", () => {
  it("fige une date passée : texte, et valeur renvoyée à la minute dans un champ caché", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 2 * 86_400_000 - 17_000) });
    const html = renderToStaticMarkup(createElement(ChampsEdition, { edition: e, imageUrl: null, maintenant: new Date() }));
    expect(html).toContain(`type="hidden" name="inscriptionsFermeesLe" value="${champ(e.inscriptionsFermeesLe)}"`);
    // Seule cette date est figée : les dates futures restent modifiables.
    expect(html.match(/passée, non modifiable/g)).toHaveLength(1);
    expect(html).toMatch(/<input[^>]*name="selectionsMax"[^>]*type="number"|<input[^>]*type="number"[^>]*name="selectionsMax"/);
  });

  it("sélection ouverte : le nombre de sélections est figé (texte, valeur renvoyée dans un champ caché)", async () => {
    const e = await creerEditionCloves(db, {
      inscriptionsFermeesLe: new Date(Date.now() - 10 * 86_400_000),
      selectionOuverteLe: new Date(Date.now() - 86_400_000),
      selectionsMax: 4,
    });
    const html = renderToStaticMarkup(createElement(ChampsEdition, { edition: e, imageUrl: null, maintenant: new Date() }));
    expect(html).toContain("4 — sélection commencée, non modifiable");
    expect(html).toContain('type="hidden" name="selectionsMax" value="4"');
    expect(html).not.toMatch(/type="number"[^>]*name="selectionsMax"|name="selectionsMax"[^>]*type="number"/);
  });

  it("calendrier : les 7 dates demandées, sans fin du rendez-vous ; début des enregistrements facultatif", async () => {
    const html = renderToStaticMarkup(createElement(ChampsEdition, {}));
    const noms = [...html.matchAll(/type="hidden" name="(\w+Le)"/g)].map((m) => m[1]);
    expect(noms).toEqual(["inscriptionsOuvertesLe", "inscriptionsFermeesLe", "selectionOuverteLe", "matchsRevelesLe",
      "choixFinalOuvertLe", "choixFinalFermeLe", "rendezVousLe"]);
    expect(html).not.toContain('name="finLe"');
    expect(html).toContain("Facultatif : vide, les inscriptions s’ouvrent dès la publication.");
    // Début vide : ni sa date ni son heure ne sont obligatoires ; les autres dates le restent.
    const saisie = (libelle: string) => html.match(new RegExp(`<input[^>]*aria-label="${libelle} — date[^"]*"[^>]*>`))?.[0] ?? "";
    const debut = saisie("Début des enregistrements");
    expect(debut).toMatch(/^<input/);
    expect(debut).not.toContain("required");
    const fin = saisie("Fin des inscriptions");
    expect(fin).toContain("required");

    // Une fin déjà enregistrée n'est pas effacée par le formulaire, qui ne la renvoie plus.
    const e = await creerEditionCloves(db);
    const f = formulaire(e);
    f.delete("finLe");
    expect(await actionModifierEditionCloves(null, f)).toMatchObject({ ok: true });
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres.finLe).toEqual(e.finLe);
  });

  it("création : valeurs par défaut (accroche, 20 / 20 places, 25–45 ans, 5 sélections), aucune date figée", () => {
    const html = renderToStaticMarkup(createElement(ChampsEdition, {}));
    expect(html).toContain('value="Là où les belles histoires commencent."');
    expect(html).toMatch(/name="placesFemmes"[^>]*value="20"/);
    expect(html).toMatch(/name="ageMin"[^>]*value="25"/);
    expect(html).toMatch(/name="ageMax"[^>]*value="45"/);
    expect(html).toMatch(/name="selectionsMax"[^>]*value="5"/);
    expect(html).not.toContain("passée, non modifiable");
  });

  it("création : règlement prérempli avec les mentions imposées (cloisonnement sans chiffrement, purge à 90 jours)", async () => {
    const html = renderToStaticMarkup(createElement(ChampsEdition, {}));
    const reglement = html.match(/<textarea[^>]*name="reglement"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? "";
    expect(reglement).toContain("Ces données ne sont pas chiffrées dans la base");
    expect(reglement).toContain("90 jours après le rendez-vous");
    expect(reglement).toContain("30 jours après le rendez-vous");
    expect(html).toContain("Modèle à relire et compléter");
    // Une édition existante garde son propre règlement.
    const edition = await creerEditionCloves(db, { reglement: "Règlement maison." });
    const existante = renderToStaticMarkup(createElement(ChampsEdition, { edition, imageUrl: null, maintenant: new Date() }));
    expect(existante).toMatch(/<textarea[^>]*name="reglement"[^>]*>Règlement maison\.<\/textarea>/);
  });
});

describe("actionCreerEditionCloves", () => {
  it("crée l'édition en brouillon puis ouvre sa page", async () => {
    const modele = await creerEditionCloves(db);
    const f = formulaire(modele, { titre: "Édition mars 2027" });
    f.delete("id");
    const erreur = await actionCreerEditionCloves(null, f).then(
      () => null,
      (e: unknown) => e,
    );
    const [creee] = await db.select().from(clovesEditions).where(eq(clovesEditions.titre, "Édition mars 2027"));
    expect(creee).toMatchObject({ statut: "brouillon", lieu: "Abidjan", prixNonMembre: 25_000 });
    // redirect() lève NEXT_REDIRECT ; le digest porte la cible entre points-virgules.
    expect(erreur).toMatchObject({
      message: "NEXT_REDIRECT",
      digest: expect.stringContaining(`;/admin/cloves/editions/${creee.id};`),
    });
  });

  it("affiche refusée : aucune édition créée", async () => {
    const modele = await creerEditionCloves(db);
    const f = formulaire(modele, { titre: "Édition mars 2027" });
    f.delete("id");
    f.set("image", new File(["<svg></svg>"], "affiche.svg", { type: "image/svg+xml" }));
    expect(await actionCreerEditionCloves(null, f)).toMatchObject({ ok: false, message: expect.stringMatching(/Format/) });
    expect(await db.select().from(clovesEditions)).toHaveLength(1);
  });
});

describe("actionPublierEditionCloves", () => {
  it("publie l'édition et archive celle qui l'était", async () => {
    const ancienne = await creerEditionCloves(db);
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const f = new FormData();
    f.set("id", String(brouillon.id));
    expect(await actionPublierEditionCloves(null, f)).toEqual({
      ok: true,
      message: "Édition publiée : elle apparaît sur /cloves.",
    });
    const statuts = await db.select({ id: clovesEditions.id, statut: clovesEditions.statut }).from(clovesEditions);
    expect(statuts).toEqual(
      expect.arrayContaining([
        { id: ancienne.id, statut: "archivee" },
        { id: brouillon.id, statut: "publiee" },
      ]),
    );
  });
});

describe("actionArchiverEditionCloves", () => {
  it("refus affiché tant que l'édition a des inscriptions en cours, puis archivée", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { statut: "en_attente", identifiant: null });
    const f = new FormData();
    f.set("id", String(e.id));
    expect(await actionArchiverEditionCloves(null, f)).toEqual({
      ok: false,
      message: "Cette édition a des inscriptions en cours : elle ne peut être archivée qu’après la fin de son rendez-vous.",
    });
    await db.update(clovesParticipants).set({ statut: "refuse" }).where(eq(clovesParticipants.id, p.id));
    expect(await actionArchiverEditionCloves(null, f)).toEqual({
      ok: true,
      message: "Édition archivée : elle n’apparaît plus sur /cloves.",
    });
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres.statut).toBe("archivee");
  });
});

describe("droits", () => {
  // Formulaires valides : sans le contrôle des droits, chaque action modifierait la base.
  it("création refusée sans session admin : aucune édition créée", async () => {
    const modele = await creerEditionCloves(db);
    const f = formulaire(modele, { titre: "Édition mars 2027" });
    f.delete("id");
    refuserAdmin();
    await expect(actionCreerEditionCloves(null, f)).rejects.toThrow("Accès réservé");
    expect(await db.select().from(clovesEditions)).toHaveLength(1);
  });

  it("modification refusée sans session admin : titre inchangé", async () => {
    const e = await creerEditionCloves(db);
    refuserAdmin();
    await expect(actionModifierEditionCloves(null, formulaire(e, { titre: "Édition modifiée" }))).rejects.toThrow(
      "Accès réservé",
    );
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres.titre).toBe(e.titre);
  });

  it("publication refusée sans session admin : l'édition reste en brouillon", async () => {
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const f = new FormData();
    f.set("id", String(brouillon.id));
    refuserAdmin();
    await expect(actionPublierEditionCloves(null, f)).rejects.toThrow("Accès réservé");
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, brouillon.id));
    expect(apres.statut).toBe("brouillon");
  });

  it("archivage refusé sans session admin : l'édition reste publiée", async () => {
    const e = await creerEditionCloves(db);
    const f = new FormData();
    f.set("id", String(e.id));
    refuserAdmin();
    await expect(actionArchiverEditionCloves(null, f)).rejects.toThrow("Accès réservé");
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres.statut).toBe("publiee");
  });
});
