// Statistiques CLOVES de l'admin : compteurs du tableau de bord d'une édition (complétés par les phases suivantes),
// statistiques agrégées des profils (rubrique Profils et préférences) et relevé figé par la purge J+90. Jamais une
// identité ni une sélection.
import "server-only";
import { and, count, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import {
  clovesPaiements,
  clovesParticipants,
  clovesSignalements,
  type GenreCloves,
  type StatutParticipant,
} from "../db/schema";
import { editionParId, ErreurCloves, type EditionCloves } from "./editions";
import { compterMatchs, type CompteursMatching } from "./matchs";
import { ageLe, INTERETS_CLOVES } from "./regles";

export type CompteParGenre = { femmes: number; hommes: number; total: number };

export type StatistiquesEdition = {
  places: CompteParGenre;
  /** Participations payées (statut `confirme`). */
  confirmes: CompteParGenre;
  /** Profils validés par l'équipe : à payer (`valide`) ou payés (`confirme`). */
  valides: CompteParGenre;
  /** Inscriptions en attente de validation. */
  enAttente: CompteParGenre;
  /** Part des places payées, en pourcentage arrondi. */
  remplissage: number;
  /** Matchs générés : un compteur seulement, le matching est automatique (spec 5.8). */
  matchs: number;
  /** Paiements reçus sans place à attribuer, à rembourser à la main (rubrique Gestion des paiements). */
  aRembourser: number;
  /** Signalements pas encore traités (rubrique Messagerie et signalements). */
  signalementsEnAttente: number;
};

const compte = (femmes: number, hommes: number): CompteParGenre => ({ femmes, hommes, total: femmes + hommes });

/** Compteurs du tableau de bord d'une édition, par genre. Lève ErreurCloves si l'édition n'existe plus. */
export async function statistiquesEdition(editionId: number): Promise<StatistiquesEdition> {
  const [edition, lignes, [{ aRembourser }], matchs, [{ signalementsEnAttente }]] = await Promise.all([
    editionParId(editionId),
    db
      .select({ genre: clovesParticipants.genre, statut: clovesParticipants.statut, nombre: count() })
      .from(clovesParticipants)
      .where(eq(clovesParticipants.editionId, editionId))
      .groupBy(clovesParticipants.genre, clovesParticipants.statut),
    db
      .select({ aRembourser: count() })
      .from(clovesPaiements)
      .where(
        and(
          eq(clovesPaiements.editionId, editionId),
          eq(clovesPaiements.statut, "reussi"),
          eq(clovesPaiements.aRembourser, true),
        ),
      ),
    compterMatchs(editionId),
    db
      .select({ signalementsEnAttente: count() })
      .from(clovesSignalements)
      .where(and(eq(clovesSignalements.editionId, editionId), isNull(clovesSignalements.traiteLe))),
  ]);
  if (!edition) throw new ErreurCloves("Cette édition n’existe plus.");

  const nombre = (genre: GenreCloves, statuts: StatutParticipant[]) =>
    lignes
      .filter((ligne) => ligne.genre === genre && statuts.includes(ligne.statut))
      .reduce((somme, ligne) => somme + ligne.nombre, 0);
  const parGenre = (...statuts: StatutParticipant[]) => compte(nombre("femme", statuts), nombre("homme", statuts));

  const places = compte(edition.placesFemmes, edition.placesHommes);
  const confirmes = parGenre("confirme");
  return {
    places,
    confirmes,
    valides: parGenre("valide", "confirme"),
    enAttente: parGenre("en_attente"),
    // Une édition peut être enregistrée sans aucune place : elle n'est alors remplie à aucun pourcentage.
    remplissage: places.total > 0 ? Math.round((100 * confirmes.total) / places.total) : 0,
    matchs,
    aRembourser,
    signalementsEnAttente,
  };
}

/** Statistiques agrégées des participants confirmés d'une édition (spec 5.8 : âges, intérêts, genres). */
export type StatistiquesProfils = {
  genres: CompteParGenre;
  /** Âges au jour du rendez-vous, par tranches de 5 ans de l'âge minimum à l'âge maximum de l'édition. */
  ages: { tranche: string; femmes: number; hommes: number }[];
  /** Les centres d'intérêt de la liste, les plus choisis d'abord. */
  interets: { interet: string; femmes: number; hommes: number; total: number }[];
};

/** Largeur d'une tranche d'âge (la dernière va jusqu'à l'âge maximum de l'édition). */
const ANS_PAR_TRANCHE = 5;

/** Colonne d'un compte par genre. */
const colonne = (genre: GenreCloves) => (genre === "femme" ? "femmes" : "hommes");

/**
 * Genres, tranches d'âge et centres d'intérêt des participants confirmés d'une édition, en compteurs seulement :
 * ni identifiant, ni nom, ni sélection. Âge au jour du rendez-vous (comme à l'inscription), en tranches de 5 ans
 * à partir de l'âge minimum, toutes listées même vides ; un âge hors bornes (bornes modifiées après les
 * inscriptions) compte dans la première ou la dernière. Les 12 intérêts de la liste, par nombre de participants
 * décroissant, à égalité dans l'ordre de la liste. Lève ErreurCloves si l'édition n'existe plus.
 */
export async function statistiquesProfils(editionId: number): Promise<StatistiquesProfils> {
  const [edition, lignes] = await Promise.all([
    editionParId(editionId),
    db
      .select({
        genre: clovesParticipants.genre,
        dateNaissance: clovesParticipants.dateNaissance,
        interets: clovesParticipants.interets,
      })
      .from(clovesParticipants)
      .where(and(eq(clovesParticipants.editionId, editionId), eq(clovesParticipants.statut, "confirme"))),
  ]);
  if (!edition) throw new ErreurCloves("Cette édition n’existe plus.");

  const { ageMin, ageMax } = edition;
  const nombreTranches = Math.max(1, Math.floor((ageMax - ageMin + 1) / ANS_PAR_TRANCHE));
  const ages = Array.from({ length: nombreTranches }, (_, i) => {
    const debut = ageMin + i * ANS_PAR_TRANCHE;
    const fin = i === nombreTranches - 1 ? ageMax : debut + ANS_PAR_TRANCHE - 1;
    return { tranche: `${debut}–${fin} ans`, femmes: 0, hommes: 0 };
  });
  const interets = INTERETS_CLOVES.map((interet) => ({ interet, femmes: 0, hommes: 0, total: 0 }));
  const genres = { femmes: 0, hommes: 0 };

  for (const { genre, dateNaissance, interets: choisis } of lignes) {
    // Date de naissance effacée par la purge J+90 : participant ignoré entièrement, pour que genres, âges et
    // intérêts comptent les mêmes personnes.
    if (dateNaissance === null) continue;
    const cle = colonne(genre);
    genres[cle] += 1;
    const tranche = Math.floor((ageLe(dateNaissance, edition.rendezVousLe) - ageMin) / ANS_PAR_TRANCHE);
    ages[Math.min(Math.max(tranche, 0), nombreTranches - 1)][cle] += 1;
    // Un intérêt retiré de la liste depuis l'inscription n'est plus montré.
    for (const choisi of new Set(choisis)) {
      const ligne = interets.find((i) => i.interet === choisi);
      if (!ligne) continue;
      ligne[cle] += 1;
      ligne.total += 1;
    }
  }

  return {
    genres: compte(genres.femmes, genres.hommes),
    ages,
    // Tri stable : à égalité, l'ordre de la liste est gardé.
    interets: interets.sort((a, b) => b.total - a.total),
  };
}

/**
 * Relevé des statistiques agrégées d'une édition, écrit une seule fois par la purge J+90 (purgerEdition) avant
 * d'effacer les données d'affinité : compteurs du tableau de bord, du Matching et des Profils, nombre de duos.
 * Des nombres et des libellés seulement, ni identifiant ni nom (spec 5.11 : « on garde […] des statistiques
 * agrégées de l'édition »).
 */
export type StatistiquesFigees = {
  edition: StatistiquesEdition;
  matching: CompteursMatching;
  profils: StatistiquesProfils;
  duos: number;
};

/**
 * Relevé figé d'une édition purgée, lu sur l'édition déjà chargée (sans requête) ; null tant qu'elle n'est pas
 * purgée. Les pages de l'admin l'affichent alors au lieu de recalculer sur des données effacées.
 */
export function statistiquesFigeesDe(edition: Pick<EditionCloves, "statistiquesFigees">): StatistiquesFigees | null {
  // Seul transtypage de la colonne (jsonb, `unknown` pour Drizzle) : seule purgerEdition l'écrit, avec ce type.
  return edition.statistiquesFigees as StatistiquesFigees | null;
}
