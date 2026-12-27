// Purge CLOVES (spec 5.11 « Après le rendez-vous, conservation ») : 90 jours après le rendez-vous, les données
// d'affinité de l'édition (messages, signalements, sélections, blocages, choix finaux et duos) sont supprimées et
// les profils effacés (présentation, date de naissance, intérêts), inscriptions refusées ou annulées comprises.
// On garde l'identité, le statut, l'identifiant CLV, les paiements (comptabilité), les exclusions et un relevé des
// statistiques agrégées de l'édition, figé juste avant pour l'admin.
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import {
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesMessages,
  clovesParticipants,
  clovesSelections,
  clovesSignalements,
} from "../db/schema";
import { editionParId, ErreurCloves } from "./editions";
import { figerDuos } from "./final";
import { compteursMatching } from "./matchs";
import { statistiquesEdition, statistiquesProfils, type StatistiquesFigees } from "./statistiques";

/** Délai entre le rendez-vous et la purge des données d'affinité de l'édition (spec 5.11). */
export const JOURS_AVANT_PURGE = 90;

const JOUR_MS = 86_400_000;

/**
 * Purge les données d'affinité de l'édition, une seule fois : renvoie le nombre de participants effacés par cet
 * appel (0 si l'édition l'était déjà). Avant toute suppression, le relevé des statistiques agrégées (tableau de
 * bord, Matching, Profils, nombre de duos) est écrit dans l'édition s'il ne l'a pas déjà été : jamais remplacé,
 * même par un second passage ou un appel simultané. Lève ErreurCloves, sans rien toucher ni figer, si l'édition
 * n'existe plus ou si son rendez-vous date de moins de 90 jours.
 */
export async function purgerEdition(editionId: number): Promise<number> {
  const edition = await editionParId(editionId);
  if (!edition) throw new ErreurCloves("Cette édition n’existe plus.");
  if (Date.now() < edition.rendezVousLe.getTime() + JOURS_AVANT_PURGE * JOUR_MS) {
    throw new ErreurCloves(
      `Les données d’une édition ne se purgent que ${JOURS_AVANT_PURGE} jours après son rendez-vous.`,
    );
  }

  // Relevé calculé par `db` avant la transaction : une requête par `db` pendant la transaction attendrait sa fin
  // (PGlite, une seule connexion), et statistiquesEdition, compteursMatching et statistiquesProfils lisent par `db`.
  let releve: StatistiquesFigees | null = null;
  if (edition.statistiquesFigees === null) {
    // Duos figés d'abord s'ils ne l'ont pas encore été (tâche des résultats en échec) : sans quoi la purge des
    // choix finaux les perdrait, et le relevé n'en compterait aucun.
    await figerDuos(editionId);
    const [statistiques, matching, profils, duos] = await Promise.all([
      statistiquesEdition(editionId),
      compteursMatching(editionId),
      statistiquesProfils(editionId),
      db.$count(clovesDuos, eq(clovesDuos.editionId, editionId)),
    ]);
    releve = { edition: statistiques, matching, profils, duos };
  }

  // Tout passe par `tx` : une requête par `db` pendant la transaction attendrait sa fin (PGlite).
  return db.transaction(async (tx) => {
    // Relevé écrit seulement si la colonne est encore vide : un second passage, ou un appel simultané qui l'a
    // calculé sur des données déjà effacées, ne remplace jamais le premier.
    if (releve) {
      await tx
        .update(clovesEditions)
        .set({ statistiquesFigees: releve })
        .where(and(eq(clovesEditions.id, editionId), isNull(clovesEditions.statistiquesFigees)));
    }

    // Signalements avant les messages qu'ils désignent.
    await tx.delete(clovesSignalements).where(eq(clovesSignalements.editionId, editionId));
    await tx.delete(clovesMessages).where(eq(clovesMessages.editionId, editionId));
    await tx.delete(clovesSelections).where(eq(clovesSelections.editionId, editionId));
    await tx.delete(clovesBlocages).where(eq(clovesBlocages.editionId, editionId));
    await tx.delete(clovesChoixFinaux).where(eq(clovesChoixFinaux.editionId, editionId));
    await tx.delete(clovesDuos).where(eq(clovesDuos.editionId, editionId));

    // Profils effacés, tous statuts confondus ; identité, statut et identifiant gardés. purgeLe à l'horloge de la
    // base : un participant déjà purgé n'est pas compté de nouveau.
    const purges = await tx
      .update(clovesParticipants)
      .set({ presentation: null, dateNaissance: null, interets: [], purgeLe: sql`now()` })
      .where(and(eq(clovesParticipants.editionId, editionId), isNull(clovesParticipants.purgeLe)))
      .returning({ id: clovesParticipants.id });
    return purges.length;
  });
}
