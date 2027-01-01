// Éditions CLOVES : création et modification depuis l'admin, édition publiée, places, affiche.
import "server-only";
import { and, count, desc, eq, exists, isNotNull, ne, notInArray, or, sql } from "drizzle-orm";
import { db, type Transaction } from "../db";
import {
  clovesEditions,
  clovesPaiements,
  clovesParticipants,
  imagesEditionsCloves,
  type GenreCloves,
} from "../db/schema";
import { MONTANT_MINIMUM } from "../paiement/gateway";
import { DELAI_RESERVATION_MINUTES } from "../sorties";
import {
  DATES_EDITION,
  finConsultationEspace,
  finRendezVous,
  JOURS_CONSULTATION_ESPACE,
  ordreCalendrierValide,
  paiementsOuverts,
  phaseEdition,
  type ChampDateEdition,
} from "./regles";

/** Erreur métier CLOVES, au message affichable tel quel (toutes les phases). */
export class ErreurCloves extends Error {}

export type EditionCloves = typeof clovesEditions.$inferSelect;

/** Plus grand identifiant d'édition (colonne serial : entier PostgreSQL sur 4 octets). Au-delà, aucune édition. */
export const IDENTIFIANT_EDITION_MAX = 2_147_483_647;

/** Champs saisis dans le formulaire de l'admin. */
export type DonneesEdition = Omit<typeof clovesEditions.$inferInsert, "id" | "statut" | "creeLe" | "modifieLe">;

/** Édition montrée sur la page publique /cloves (une seule publiée à la fois). */
export async function editionPubliee(): Promise<EditionCloves | null> {
  const [edition] = await db
    .select()
    .from(clovesEditions)
    .where(eq(clovesEditions.statut, "publiee"))
    .orderBy(desc(clovesEditions.id))
    .limit(1);
  return edition ?? null;
}

export async function editionParId(id: number): Promise<EditionCloves | null> {
  const [edition] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, id)).limit(1);
  return edition ?? null;
}

/** Toutes les éditions, rendez-vous le plus récent d'abord. */
export async function listeEditions(): Promise<EditionCloves[]> {
  return db.select().from(clovesEditions).orderBy(desc(clovesEditions.rendezVousLe), desc(clovesEditions.id));
}

/**
 * Édition affichée par une page de l'admin : celle de `?edition=` (première valeur), sinon la publiée,
 * sinon la première de la liste.
 */
export function editionChoisie(
  editions: EditionCloves[],
  parametre: string | string[] | undefined,
): EditionCloves | null {
  const valeur = Array.isArray(parametre) ? parametre[0] : parametre;
  const demandee = valeur === undefined ? undefined : editions.find((e) => String(e.id) === valeur);
  return demandee ?? editions.find((e) => e.statut === "publiee") ?? editions[0] ?? null;
}

/**
 * Dates contrôlées à l'écriture : celles du formulaire, plus la fin du rendez-vous, qui n'est plus saisie mais
 * reste enregistrée pour les éditions qui en ont une (et se contrôle si du code la fournit).
 */
const DATES_CONTROLEES: readonly { champ: ChampDateEdition; libelle: string }[] = [
  ...DATES_EDITION,
  { champ: "finLe", libelle: "Fin du rendez-vous" },
];

/** Contrôles communs à la création et à la modification, sur l'édition telle qu'enregistrée. */
function verifierEdition(e: EditionCloves) {
  if (e.finLe !== null && e.finLe.getTime() >= finConsultationEspace(e).getTime()) {
    throw new ErreurCloves(
      `La fin du rendez-vous doit précéder la fermeture de l’espace, ${JOURS_CONSULTATION_ESPACE} jours après le rendez-vous.`,
    );
  }
  if (!ordreCalendrierValide(e)) {
    throw new ErreurCloves(
      "Les dates doivent se suivre : début des enregistrements, fin des inscriptions, ouverture de la sélection, révélation des matchs, ouverture puis fermeture du choix final, rendez-vous, fin.",
    );
  }
  if (e.prixMembre < MONTANT_MINIMUM || e.prixNonMembre < MONTANT_MINIMUM) {
    throw new ErreurCloves(`Les prix doivent être d’au moins ${MONTANT_MINIMUM} FCFA (paiement Mobile Money).`);
  }
  if (e.prixNonMembre < e.prixMembre) {
    throw new ErreurCloves("Le prix non-membre ne peut pas être inférieur au prix membre.");
  }
  if (e.ageMin < 18) throw new ErreurCloves("L’âge minimum est de 18 ans.");
  if (e.ageMin > e.ageMax) throw new ErreurCloves("L’âge minimum ne peut pas dépasser l’âge maximum.");
}

/**
 * Nouvelle édition, en brouillon. Ses dates sont dans le futur : une date passée ne se modifie plus
 * (modifierEdition), une faute de frappe resterait sinon pour toujours. Contrôlée ensuite une fois écrite
 * (valeurs par défaut comprises) : une erreur annule la transaction.
 */
export async function creerEdition(d: DonneesEdition): Promise<number> {
  const maintenant = Date.now();
  for (const { champ, libelle } of DATES_CONTROLEES) {
    const date = d[champ];
    if (date && date.getTime() <= maintenant) {
      throw new ErreurCloves(`La nouvelle date « ${libelle} » doit être dans le futur.`);
    }
  }
  return db.transaction(async (tx) => {
    const [edition] = await tx.insert(clovesEditions).values(d).returning();
    verifierEdition(edition);
    return edition.id;
  });
}

/** Même minute (le formulaire de l'admin renvoie les dates sans les secondes). */
function memeMinute(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);
}

/**
 * Modifie une édition (spec 5.11) : une date déjà passée ne change plus (renvoyée inchangée, elle garde
 * sa valeur enregistrée), une date modifiée doit être dans le futur, et le rendez-vous ne se déplace plus
 * une fois la sélection ouverte (le contrôle d'âge déjà fait reste acquis). Le nombre de sélections non
 * plus : abaissé, il laisserait des participants au-delà de la limite (aucune action admin ne retire un
 * choix, spec 5.6) ; relevé, il changerait la règle pour ceux qui ont déjà choisi.
 */
export async function modifierEdition(id: number, d: DonneesEdition): Promise<void> {
  await db.transaction(async (tx) => {
    const [enregistree] = await tx
      .select()
      .from(clovesEditions)
      .where(eq(clovesEditions.id, id))
      .for("update")
      .limit(1);
    if (!enregistree) throw new ErreurCloves("Cette édition n’existe plus.");

    const maintenant = Date.now();
    const selectionsMax = d.selectionsMax ?? enregistree.selectionsMax;
    if (selectionsMax !== enregistree.selectionsMax && enregistree.selectionOuverteLe.getTime() <= maintenant) {
      throw new ErreurCloves("Le nombre de sélections ne peut plus être modifié : la sélection a commencé.");
    }

    const dates: Partial<Record<ChampDateEdition, Date | null>> = {};
    for (const { champ, libelle } of DATES_CONTROLEES) {
      const avant = enregistree[champ];
      const proposee = d[champ];
      const apres = proposee === undefined ? avant : proposee;
      // Fin du rendez-vous non saisie : la fin qui compte est la fin implicite (rendez-vous + 6 h, finRendezVous),
      // avant comme après la modification. Renvoyée à la minute (le formulaire la propose), elle ne change rien ;
      // passée, elle ne se modifie plus : une fin saisie ensuite rouvrirait une édition terminée (messagerie,
      // garde d'archivage). Le rendez-vous est déjà dans `dates` (il précède la fin dans DATES_EDITION).
      const [avantEffectif, apresEffectif] =
        champ === "finLe"
          ? [finRendezVous(enregistree), finRendezVous({ rendezVousLe: dates.rendezVousLe!, finLe: apres })]
          : [avant, apres];
      if (memeMinute(avant, apres) || memeMinute(avantEffectif, apresEffectif)) {
        dates[champ] = avant;
        continue;
      }
      if (avantEffectif !== null && avantEffectif.getTime() <= maintenant) {
        throw new ErreurCloves(`La date « ${libelle} » est déjà passée : elle ne peut plus être modifiée.`);
      }
      if (champ === "rendezVousLe" && enregistree.selectionOuverteLe.getTime() <= maintenant) {
        throw new ErreurCloves("Le rendez-vous ne peut plus être déplacé : la sélection a commencé.");
      }
      if (apresEffectif !== null && apresEffectif.getTime() <= maintenant) {
        throw new ErreurCloves(`La nouvelle date « ${libelle} » doit être dans le futur.`);
      }
      dates[champ] = apres;
    }

    const [modifiee] = await tx
      .update(clovesEditions)
      .set({ ...d, ...(dates as Partial<DonneesEdition>), modifieLe: sql`now()` })
      .where(eq(clovesEditions.id, id))
      .returning();
    verifierEdition(modifiee);
  });
}

/**
 * Vrai si l'édition, verrouillée par l'appelant, est publiée, pas encore terminée et a au moins une inscription
 * active (ni refusée ni annulée : en attente, validée, confirmée ou exclue). Elle ne doit alors pas quitter le
 * statut « publiée » (archivage, ou publication d'une autre) : phaseEdition la passerait « à venir », et
 * validation, paiement, sélection, matchs, choix final, résultats et rappel s'arrêteraient pour ses participants.
 * Lit l'heure.
 */
async function aDesInscriptionsEnCours(tx: Transaction, edition: EditionCloves): Promise<boolean> {
  if (edition.statut !== "publiee" || phaseEdition(edition, new Date()) === "terminee") return false;
  const [active] = await tx
    .select({ id: clovesParticipants.id })
    .from(clovesParticipants)
    .where(and(eq(clovesParticipants.editionId, edition.id), notInArray(clovesParticipants.statut, ["refuse", "annule"])))
    .limit(1);
  return active !== undefined;
}

/**
 * Publie l'édition et archive celle qui l'était : une seule édition publiée à la fois. Refusé tant que
 * l'édition publiée a des inscriptions en cours et que son aventure n'est pas terminée (aDesInscriptionsEnCours).
 */
export async function publierEdition(id: number): Promise<void> {
  await db.transaction(async (tx) => {
    // Une seule publication à la fois (deux clics simultanés) : sans ce verrou, chacune archiverait
    // l'ancienne publiée sans voir l'édition que l'autre publie, et deux éditions resteraient publiées.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cloves_publication'))`);
    // Édition publiée verrouillée avant de chercher ses inscriptions : une inscription ou une validation en
    // cours (qui la verrouille) est déjà comptée, ou verra ensuite l'édition archivée.
    const enCours = await tx
      .select()
      .from(clovesEditions)
      .where(and(eq(clovesEditions.statut, "publiee"), ne(clovesEditions.id, id)))
      .for("update");
    for (const edition of enCours) {
      if (await aDesInscriptionsEnCours(tx, edition)) {
        throw new ErreurCloves(
          `L’édition « ${edition.titre} » a des inscriptions en cours : publie la suivante après la fin de son rendez-vous.`,
        );
      }
    }
    await tx
      .update(clovesEditions)
      .set({ statut: "archivee" })
      .where(and(eq(clovesEditions.statut, "publiee"), ne(clovesEditions.id, id)));
    const [publiee] = await tx
      .update(clovesEditions)
      .set({ statut: "publiee" })
      .where(eq(clovesEditions.id, id))
      .returning({ id: clovesEditions.id });
    if (!publiee) throw new ErreurCloves("Cette édition n’existe plus.");
  });
}

/**
 * Archive l'édition : elle quitte la page /cloves. Une édition publiée qui a des inscriptions en cours ne
 * s'archive qu'une fois son aventure terminée (aDesInscriptionsEnCours) ; ses participants gardent ensuite
 * leur espace 30 jours après le rendez-vous (etatEspace).
 */
export async function archiverEdition(id: number): Promise<void> {
  await db.transaction(async (tx) => {
    // Édition verrouillée avant de chercher ses inscriptions, comme dans publierEdition : une inscription ou
    // une validation en cours est déjà comptée, ou verra ensuite l'édition archivée.
    const [edition] = await tx.select().from(clovesEditions).where(eq(clovesEditions.id, id)).for("update").limit(1);
    if (!edition) throw new ErreurCloves("Cette édition n’existe plus.");
    if (edition.statut === "archivee") throw new ErreurCloves("Cette édition est déjà archivée.");
    if (await aDesInscriptionsEnCours(tx, edition)) {
      throw new ErreurCloves(
        "Cette édition a des inscriptions en cours : elle ne peut être archivée qu’après la fin de son rendez-vous.",
      );
    }
    await tx
      .update(clovesEditions)
      .set({ statut: "archivee", modifieLe: sql`now()` })
      .where(eq(clovesEditions.id, id));
  });
}

/**
 * Places restantes par genre : places − places prises, jamais sous 0. Une place est prise par un participant
 * confirmé ou dont un paiement est en attente depuis moins de DELAI_RESERVATION_MINUTES (même délai de
 * réservation que les sorties), sauf s'il a été annulé, refusé ou exclu entre-temps (ce paiement, s'il aboutit,
 * sera remboursé). Une fois les paiements clos (ouverture de la sélection), aucune place n'est revendue
 * (spec 5.11) : toute place attribuée (identifiant CLV) reste prise, même si son titulaire a été exclu ou
 * annulé depuis. La page publique n'annonce donc ni une place qui ne peut plus être prise, ni un départ.
 * Lit l'heure : dans une page, après `connection()`.
 */
export async function placesRestantes(editionId: number): Promise<{ femmes: number; hommes: number }> {
  const [edition] = await db
    .select({
      placesFemmes: clovesEditions.placesFemmes,
      placesHommes: clovesEditions.placesHommes,
      statut: clovesEditions.statut,
      selectionOuverteLe: clovesEditions.selectionOuverteLe,
    })
    .from(clovesEditions)
    .where(eq(clovesEditions.id, editionId))
    .limit(1);
  if (!edition) return { femmes: 0, hommes: 0 };

  const paiementEnCours = db
    .select({ un: sql`1` })
    .from(clovesPaiements)
    .where(
      and(
        eq(clovesPaiements.participantId, clovesParticipants.id),
        sql`${clovesPaiements.statut} = 'en_attente' and ${clovesPaiements.creeLe} > now() - make_interval(mins => ${DELAI_RESERVATION_MINUTES})`,
      ),
    );
  const prise = or(
    eq(clovesParticipants.statut, "confirme"),
    and(notInArray(clovesParticipants.statut, ["annule", "refuse", "exclu"]), exists(paiementEnCours)),
  );
  // Un participant ne compte qu'une fois, même avec plusieurs paiements lancés.
  const prises = await db
    .select({ genre: clovesParticipants.genre, nombre: count() })
    .from(clovesParticipants)
    .where(
      and(
        eq(clovesParticipants.editionId, editionId),
        paiementsOuverts(edition, new Date()) ? prise : or(prise, isNotNull(clovesParticipants.identifiant)),
      ),
    )
    .groupBy(clovesParticipants.genre);

  const prisesPar = (genre: GenreCloves) => prises.find((p) => p.genre === genre)?.nombre ?? 0;
  return {
    femmes: Math.max(0, edition.placesFemmes - prisesPar("femme")),
    hommes: Math.max(0, edition.placesHommes - prisesPar("homme")),
  };
}

// Affiche de l'édition : stockée en base comme les images des événements (voir lib/images.ts),
// servie par /api/cloves/editions/[id]/image.

export async function enregistrerImageEdition(
  editionId: number,
  image: { type: string; donnees: Buffer; taille: number },
): Promise<void> {
  await db
    .insert(imagesEditionsCloves)
    .values({ editionId, ...image })
    .onConflictDoUpdate({
      target: imagesEditionsCloves.editionId,
      set: { ...image, modifieLe: sql`now()` },
    });
}

/** Affiche d'une édition, avec le statut de celle-ci : celle d'un brouillon n'est servie qu'à l'administration. */
export async function imageEdition(
  editionId: number,
): Promise<{ type: string; donnees: Buffer; statut: EditionCloves["statut"] } | null> {
  const [image] = await db
    .select({ type: imagesEditionsCloves.type, donnees: imagesEditionsCloves.donnees, statut: clovesEditions.statut })
    .from(imagesEditionsCloves)
    .innerJoin(clovesEditions, eq(clovesEditions.id, imagesEditionsCloves.editionId))
    .where(eq(imagesEditionsCloves.editionId, editionId))
    .limit(1);
  return image ?? null;
}

/** Date de l'affiche (null si l'édition n'en a pas) ; sert à construire son URL. */
export async function dateImageEdition(editionId: number): Promise<Date | null> {
  const [image] = await db
    .select({ modifieLe: imagesEditionsCloves.modifieLe })
    .from(imagesEditionsCloves)
    .where(eq(imagesEditionsCloves.editionId, editionId))
    .limit(1);
  return image?.modifieLe ?? null;
}

/** URL de l'affiche ; la date de modification change l'adresse quand l'affiche est remplacée. */
export function urlImageEdition(editionId: number, modifieLe: Date | null): string | null {
  return modifieLe ? `/api/cloves/editions/${editionId}/image?v=${modifieLe.getTime()}` : null;
}
