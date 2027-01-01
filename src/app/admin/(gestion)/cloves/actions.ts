"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { verifierAdmin } from "@/lib/admin";
import {
  ErreurCloves,
  IDENTIFIANT_EDITION_MAX,
  archiverEdition,
  creerEdition,
  enregistrerImageEdition,
  modifierEdition,
  publierEdition,
} from "@/lib/cloves/editions";
import { classerSignalement } from "@/lib/cloves/messagerie";
import { marquerPaiementClovesRembourse } from "@/lib/cloves/paiements";
import {
  annulerParticipant,
  exclureParIdentifiant,
  refuserParticipant,
  validerParticipant,
} from "@/lib/cloves/participants";
import { DATES_EDITION, DATES_FACULTATIVES, texteSaisi, texteVide, type ChampDateEdition } from "@/lib/cloves/regles";
import { ErreurImage, lireImageEnvoyee } from "@/lib/images";
import { PREFIXE_REFERENCE_CLOVES } from "@/lib/paiement/gateway";
import type { EtatAction } from "../actions";

// Server Functions de l'administration CLOVES (spec 5.8). Chacune revérifie les droits : elles sont
// appelables directement.

z.config(z.locales.fr());

// Textes de l'édition nettoyés comme tout texte saisi (texteSaisi : ni caractère nul, refusé par PostgreSQL, ni
// contrôles bidirectionnels, ni blancs autour ; retours à la ligne en « \n »).
const texte = (message: string, max: number) =>
  z.string({ error: message }).overwrite(texteSaisi).min(1, message).max(max);
const texteOptionnel = (max: number) =>
  z
    .string()
    .overwrite(texteSaisi)
    .max(max)
    .optional()
    .transform((v) => v || null);
const entier = (message: string, min: number, max: number) =>
  z.coerce.number({ error: message }).int(message).min(min, message).max(max, message);
/** Identifiant d'édition : au-delà des entiers PostgreSQL, aucune édition ne peut le porter. */
const identifiant = z.coerce.number().int().positive().max(IDENTIFIANT_EDITION_MAX, "Cette édition n’existe plus.");

/** Champ date et heure du formulaire (AAAA-MM-JJTHH:MM) : heure d'Abidjan, qui est l'heure UTC. */
const dateHeure = (libelle: string) => {
  const message = `Indique la date et l’heure : ${libelle.toLowerCase()}.`;
  const lireDate = (v: string) => new Date(`${v}:00Z`);
  return z
    .string({ error: message })
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, message)
    // Aller-retour : Date décale sans erreur une date impossible (31/02 → 03/03, 24:00 → lendemain).
    .refine((v) => {
      const date = lireDate(v);
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 16) === v;
    }, message)
    .transform(lireDate);
};

/** Les dates du calendrier : requises, sauf le début des enregistrements (vide = dès la publication). */
const datesEdition = Object.fromEntries(
  DATES_EDITION.map(({ champ, libelle }) => [
    champ,
    DATES_FACULTATIVES.includes(champ)
      ? z.preprocess((v) => (v === "" ? undefined : v), dateHeure(libelle).optional()).transform((v) => v ?? null)
      : dateHeure(libelle),
  ]),
) as Record<ChampDateEdition, ReturnType<typeof dateHeure>>;

const schemaEdition = z.object({
  titre: texte("Indique le titre de l’édition.", 120),
  accroche: texte("Indique l’accroche.", 200),
  description: texteOptionnel(2000),
  // Réservé aux participants confirmés (spec 5.1) : jamais sur la page publique.
  lieu: texteOptionnel(200),
  ...datesEdition,
  placesFemmes: entier("Le nombre de places femmes doit être un entier de 1 à 500.", 1, 500),
  placesHommes: entier("Le nombre de places hommes doit être un entier de 1 à 500.", 1, 500),
  // Bornes métier (18 ans au moins, âge minimum ≤ âge maximum, prix) contrôlées par lib/cloves/editions.
  ageMin: entier("Indique un âge minimum entier.", 0, 120),
  ageMax: entier("Indique un âge maximum entier.", 0, 120),
  prixMembre: entier("Indique un prix membre entier en FCFA.", 0, 10_000_000),
  prixNonMembre: entier("Indique un prix non-membre entier en FCFA.", 0, 10_000_000),
  selectionsMax: entier("Le nombre de sélections doit être un entier de 1 à 20.", 1, 20),
  reglement: texte("Rédige le règlement de l’édition.", 20_000),
});

function lire(formulaire: FormData) {
  return Object.fromEntries(
    [...formulaire.entries()].filter((entree): entree is [string, string] => typeof entree[1] === "string"),
  );
}

/** Erreur métier (édition, affiche, inscription) : message sous le formulaire. Toute autre erreur remonte. */
function erreurAffichee(erreur: unknown): EtatAction {
  if (erreur instanceof ErreurCloves || erreur instanceof ErreurImage) return { ok: false, message: erreur.message };
  throw erreur;
}

/** Vérifie les droits, valide, exécute, puis rafraîchit la page (même rôle que `executer` de ../actions.ts). */
async function executer<T>(
  schema: z.ZodType<T>,
  formulaire: FormData,
  travail: (donnees: T) => Promise<string>,
): Promise<EtatAction> {
  await verifierAdmin();
  const analyse = schema.safeParse(lire(formulaire));
  if (!analyse.success) return { ok: false, message: analyse.error.issues[0]?.message ?? "Formulaire invalide." };
  try {
    const message = await travail(analyse.data);
    refresh();
    return { ok: true, message };
  } catch (erreur) {
    return erreurAffichee(erreur);
  }
}

// ---------- Éditions ----------

export async function actionCreerEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  await verifierAdmin();
  const analyse = schemaEdition.safeParse(lire(formulaire));
  if (!analyse.success) return { ok: false, message: analyse.error.issues[0]?.message ?? "Formulaire invalide." };
  let id: number;
  try {
    // Affiche vérifiée avant de créer l'édition : une image refusée n'en crée pas une à moitié.
    const image = await lireImageEnvoyee(formulaire.get("image"));
    id = await creerEdition(analyse.data);
    if (image) await enregistrerImageEdition(id, image);
  } catch (erreur) {
    return erreurAffichee(erreur);
  }
  // Page de l'édition : on peut la relire puis la publier.
  redirect(`/admin/cloves/editions/${id}`);
}

export async function actionModifierEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  return executer(schemaEdition.extend({ id: identifiant }), formulaire, async ({ id, ...edition }) => {
    const image = await lireImageEnvoyee(formulaire.get("image"));
    await modifierEdition(id, edition);
    if (image) await enregistrerImageEdition(id, image);
    return "Édition enregistrée.";
  });
}

export async function actionPublierEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  return executer(z.object({ id: identifiant }), formulaire, async ({ id }) => {
    await publierEdition(id);
    return "Édition publiée : elle apparaît sur /cloves.";
  });
}

/** Refusé tant que l'édition publiée a des inscriptions en cours et que son rendez-vous n'est pas passé. */
export async function actionArchiverEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  return executer(z.object({ id: identifiant }), formulaire, async ({ id }) => {
    await archiverEdition(id);
    return "Édition archivée : elle n’apparaît plus sur /cloves.";
  });
}

// ---------- Inscriptions et validations ----------

const participantId = z.uuid({ error: "Inscription introuvable." });

export async function actionValiderParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  return executer(z.object({ participantId }), formulaire, async ({ participantId }) => {
    await validerParticipant(participantId);
    return "Inscription validée : l’email « Régler ma participation » est parti.";
  });
}

export async function actionRefuserParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  const schema = z.object({
    participantId,
    // Facultatif, repris dans l'email « inscription non retenue » : vide → aucun motif. Nettoyé comme celui
    // d'une exclusion (texteSaisi : retours à la ligne comptés pour un caractère, ni caractère nul, refusé par
    // PostgreSQL, ni contrôles bidirectionnels, ni blancs autour).
    motif: z
      .string()
      .overwrite(texteSaisi)
      .max(500, "Le motif ne doit pas dépasser 500 caractères.")
      .optional()
      .transform((v) => v || null),
  });
  return executer(schema, formulaire, async ({ participantId, motif }) => {
    await refuserParticipant(participantId, motif);
    return "Inscription refusée.";
  });
}

export async function actionAnnulerParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  return executer(z.object({ participantId }), formulaire, async ({ participantId }) => {
    // Sans email : une place payée se rembourse à la main (son paiement est signalé à rembourser).
    await annulerParticipant(participantId);
    return "Inscription annulée.";
  });
}

// ---------- Paiements ----------

/** Paiement à rembourser que l'équipe a remboursé à la main : il quitte la liste « À rembourser ». */
export async function actionMarquerRembourseCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  const schema = z.object({
    reference: z
      .string({ error: "Paiement introuvable." })
      .trim()
      .startsWith(PREFIXE_REFERENCE_CLOVES, "Paiement introuvable."),
  });
  return executer(schema, formulaire, async ({ reference }) => {
    await marquerPaiementClovesRembourse(reference);
    return "Paiement noté comme remboursé.";
  });
}

// ---------- Messagerie et signalements ----------

/**
 * Exclusion depuis un signalement : le participant n'y est désigné que par son identifiant CLV (cloisonnement,
 * spec 5.11). Seule exception assumée : l'exclu apparaît ensuite sous son identité dans Inscriptions
 * (statut « Exclu »), pour un éventuel remboursement à la main.
 */
export async function actionExclureParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  const editionIntrouvable = "Cette édition n’existe plus.";
  const schema = z.object({
    editionId: z.coerce
      .number({ error: editionIntrouvable })
      .int(editionIntrouvable)
      .positive(editionIntrouvable)
      .max(IDENTIFIANT_EDITION_MAX, editionIntrouvable),
    identifiant: z
      .string({ error: "Identifiant CLV invalide." })
      .trim()
      .regex(/^CLV-\d{3}$/, "Identifiant CLV invalide."),
    motif: z
      .string({ error: "Indique le motif de l’exclusion." })
      // Comme pour un signalement : un retour à la ligne de la zone de texte (« \r\n » envoyé par le
      // navigateur) compte pour un caractère, comme dans son maxLength, et il est enregistré en « \n » ; un
      // caractère nul (refusé par PostgreSQL) et les contrôles bidirectionnels sont retirés, ainsi que les
      // blancs de début et de fin.
      .overwrite(texteSaisi)
      .min(1, "Indique le motif de l’exclusion.")
      // trim() laisse les caractères invisibles (espace sans chasse, braille vide…) : seuls, pas de motif.
      .refine((t) => !texteVide(t), "Indique le motif de l’exclusion.")
      .max(500, "Le motif ne doit pas dépasser 500 caractères."),
  });
  return executer(schema, formulaire, async ({ editionId, identifiant, motif }) => {
    await exclureParIdentifiant(editionId, identifiant, motif);
    return (
      `${identifiant} est exclu : ses sessions CLOVES sont fermées et ses conversations passent en lecture seule. ` +
      "Un éventuel remboursement se fait à la main."
    );
  });
}

export async function actionClasserSignalementCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction> {
  const introuvable = "Ce signalement n’existe plus.";
  const schema = z.object({
    // Au-delà des entiers PostgreSQL : refusé par classerSignalement, avec le même message.
    signalementId: z.coerce.number({ error: introuvable }).int(introuvable).positive(introuvable),
  });
  return executer(schema, formulaire, async ({ signalementId }) => {
    await classerSignalement(signalementId);
    return "Signalement classé.";
  });
}
