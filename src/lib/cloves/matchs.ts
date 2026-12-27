// Matchs de CLOVES : choix réciproques entre deux participants confirmés de la même édition (spec 5.6),
// calculés à la lecture à partir des sélections (aucune table de matchs : impossible d'en « fabriquer » un).
// Un autre participant n'y est désigné que par son identifiant CLV ; un choix reçu sans réciprocité
// n'apparaît nulle part.
import "server-only";
import { and, count, countDistinct, eq, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { clovesBlocages, clovesMessages, clovesParticipants, clovesSelections } from "../db/schema";
import { presentationAnonyme } from "./profils";
import { ageLe } from "./regles";
import type { ParticipantConnecte } from "./sessions";

/** Carte d'un match : la vue anonyme d'un profil (ni nom, ni contact, ni id), avec l'état de la conversation. */
export type MatchAnonyme = {
  identifiant: string;
  /** Âge au jour du rendez-vous, comme à l'inscription. */
  age: number;
  interets: string[];
  /** Coordonnées masquées (presentationAnonyme), comme dans l'onglet Profils. */
  presentation: string | null;
  /** Blocage entre les deux, dans un sens ou dans l'autre : la conversation est fermée (phase 4). */
  bloque: boolean;
  /** Messages reçus de ce match et pas encore lus. */
  nonLus: number;
};

// Choix réciproques : chaque sélection (auteur → cible) jointe à la sélection inverse (cible → auteur), puis
// aux deux participants de la paire. Une paire y figure deux fois, une fois dans chaque sens. Ces jointures
// servent aux lectures des matchs (matchsDe, sontMatches, compterMatchs et le compte des participants matchés
// de compteursMatching) ; le compte des sélections faites n'en garde que les deux participants, sans la
// sélection inverse.
const inverse = alias(clovesSelections, "inverse");
const auteur = alias(clovesParticipants, "auteur");
const cible = alias(clovesParticipants, "cible");
const versInverse = and(eq(inverse.auteurId, clovesSelections.cibleId), eq(inverse.cibleId, clovesSelections.auteurId));
const versAuteur = eq(auteur.id, clovesSelections.auteurId);
const versCible = eq(cible.id, clovesSelections.cibleId);

/**
 * Condition d'un match : les deux participants de la paire sont confirmés (ni exclus ni annulés) dans
 * l'édition. Statuts relus en base : une exclusion retire aussitôt le match des deux côtés.
 */
function entreConfirmes(editionId: number) {
  return and(
    eq(auteur.editionId, editionId),
    eq(auteur.statut, "confirme"),
    eq(cible.editionId, editionId),
    eq(cible.statut, "confirme"),
  );
}

/**
 * Matchs de `p`, triés par identifiant : les participants confirmés de son édition qu'il a choisis et qui
 * l'ont choisi. Aucun avant la révélation des matchs, ni pour un participant qui n'est pas (ou plus)
 * confirmé. Colonnes choisies une à une : l'identité réelle de l'autre n'est jamais lue, et sa présentation
 * est rendue coordonnées masquées.
 */
export async function matchsDe(p: ParticipantConnecte): Promise<MatchAnonyme[]> {
  if (p.statut !== "confirme" || new Date() < p.edition.matchsRevelesLe) return [];

  const lignes = await db
    .select({
      identifiant: cible.identifiant,
      dateNaissance: cible.dateNaissance,
      interets: cible.interets,
      presentation: cible.presentation,
      bloque: sql<boolean>`exists (select 1 from ${clovesBlocages} where
        (${clovesBlocages.auteurId} = ${p.id} and ${clovesBlocages.cibleId} = ${cible.id})
        or (${clovesBlocages.auteurId} = ${cible.id} and ${clovesBlocages.cibleId} = ${p.id}))`,
      nonLus: sql<number>`(select count(*) from ${clovesMessages} where ${clovesMessages.expediteurId} = ${cible.id}
        and ${clovesMessages.destinataireId} = ${p.id} and not ${clovesMessages.lu})`.mapWith(Number),
    })
    .from(clovesSelections)
    .innerJoin(inverse, versInverse)
    .innerJoin(auteur, versAuteur)
    .innerJoin(cible, versCible)
    .where(and(eq(clovesSelections.auteurId, p.id), entreConfirmes(p.editionId)))
    .orderBy(cible.identifiant);

  // Un confirmé a toujours un identifiant ; sa date de naissance n'est effacée que par la purge J+90.
  return lignes.flatMap(({ identifiant, dateNaissance, interets, presentation, bloque, nonLus }) =>
    identifiant && dateNaissance
      ? [
          {
            identifiant,
            age: ageLe(dateNaissance, p.edition.rendezVousLe),
            interets,
            presentation: presentationAnonyme(presentation),
            bloque,
            nonLus,
          },
        ]
      : [],
  );
}

/**
 * `aId` et `bId` se sont choisis mutuellement et sont tous deux confirmés dans `editionId`. Ne regarde ni
 * les dates ni les blocages : l'appelant contrôle la phase et le blocage.
 */
export async function sontMatches(editionId: number, aId: string, bId: string): Promise<boolean> {
  const [ligne] = await db
    .select({ id: clovesSelections.id })
    .from(clovesSelections)
    .innerJoin(inverse, versInverse)
    .innerJoin(auteur, versAuteur)
    .innerJoin(cible, versCible)
    .where(and(eq(clovesSelections.auteurId, aId), eq(clovesSelections.cibleId, bId), entreConfirmes(editionId)))
    .limit(1);
  return ligne !== undefined;
}

/** Matchs de l'édition (tableau de bord admin, compteur seulement) : chaque paire comptée une fois. */
export async function compterMatchs(editionId: number): Promise<number> {
  const [{ total }] = await db
    .select({ total: count() })
    .from(clovesSelections)
    .innerJoin(inverse, versInverse)
    .innerJoin(auteur, versAuteur)
    .innerJoin(cible, versCible)
    // Des deux sens de la paire, seul celui dont l'auteur a le plus petit id est compté.
    .where(and(lt(clovesSelections.auteurId, clovesSelections.cibleId), entreConfirmes(editionId)));
  return total;
}

/** Rubrique « Matching et sélections » de l'admin : des compteurs seulement, jamais un choix ni un identifiant. */
export type CompteursMatching = {
  /** Participants confirmés de l'édition. */
  participants: number;
  /** Sélections faites entre deux participants confirmés. */
  selections: number;
  /** Paires réciproques entre confirmés, chacune comptée une fois (compterMatchs). */
  matchs: number;
  /** Confirmés sans aucun match. */
  sansMatch: number;
};

/**
 * Compteurs du matching d'une édition (spec 5.8). Une sélection vers ou depuis un participant qui n'est plus
 * confirmé ne compte plus, comme dans la limite de l'espace participant.
 */
export async function compteursMatching(editionId: number): Promise<CompteursMatching> {
  const [[{ participants }], [{ selections }], matchs, [{ avecMatch }]] = await Promise.all([
    db
      .select({ participants: count() })
      .from(clovesParticipants)
      .where(and(eq(clovesParticipants.editionId, editionId), eq(clovesParticipants.statut, "confirme"))),
    db
      .select({ selections: count() })
      .from(clovesSelections)
      .innerJoin(auteur, versAuteur)
      .innerJoin(cible, versCible)
      .where(entreConfirmes(editionId)),
    compterMatchs(editionId),
    // Les deux sens d'une paire réciproque figurent dans la jointure : chaque participant matché y est auteur.
    db
      .select({ avecMatch: countDistinct(clovesSelections.auteurId) })
      .from(clovesSelections)
      .innerJoin(inverse, versInverse)
      .innerJoin(auteur, versAuteur)
      .innerJoin(cible, versCible)
      .where(entreConfirmes(editionId)),
  ]);
  return { participants, selections, matchs, sansMatch: participants - avecMatch };
}
