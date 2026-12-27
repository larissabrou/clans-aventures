// Choix final de CLOVES (spec 5.5 « Final », 5.6 et 5.11) : pendant la phase de choix final, chaque
// participant confirmé choisit une seule personne parmi ses matchs, modifiable jusqu'à la fermeture. L'autre
// n'y est désigné que par son identifiant CLV ; un CLV inconnu, un choix sans réciprocité et un match bloqué
// donnent la même réponse. À la fermeture, les choix réciproques deviennent des duos, figés une seule fois
// (table cloves_duos) : une exclusion ou un blocage ultérieur ne les change plus. L'admin ne voit les duos et
// la correspondance CLV ↔ identité qu'après la fermeture (rubrique « Choix finaux et rendez-vous »).
import "server-only";
import { and, asc, eq, exists, gte, lt, max, ne, not, or, sql, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import {
  clovesBlocages,
  clovesChoixFinaux,
  clovesDuos,
  clovesEditions,
  clovesParticipants,
  clovesSelections,
  clovesTachesFaites,
  type GenreCloves,
  type StatutParticipant,
} from "../db/schema";
import { editionParId, ErreurCloves } from "./editions";
import { sontMatches } from "./matchs";
import { phaseEdition } from "./regles";
import type { ParticipantConnecte } from "./sessions";

const PAS_OUVERT = "Le choix final n’est pas ouvert en ce moment.";
// Une seule erreur pour toute cible hors d'accès : personne ne devine qui l'a choisi sans réciprocité.
const INDISPONIBLE = "Ce match n’est plus disponible pour le choix final.";

/**
 * Choix final de `p` : son match `identifiantCible`, qui remplace son choix précédent (un seul par
 * participant). Lève ErreurCloves, rien n'étant alors enregistré : hors de la phase de choix final, si `p`
 * n'est pas (ou plus) confirmé (statut relu en base), si `identifiantCible` ne désigne pas un participant
 * confirmé de son édition qui a matché avec lui, ou s'il y a un blocage entre eux dans un sens ou dans l'autre
 * (spec 5.11 : ce match sort des options du choix final des deux).
 */
export async function choisirFinal(p: ParticipantConnecte, identifiantCible: string): Promise<void> {
  if (phaseEdition(p.edition, new Date()) !== "choix_final") throw new ErreurCloves(PAS_OUVERT);

  // Contrôles par `db` avant la transaction : une requête par `db` pendant la transaction attendrait sa fin
  // (PGlite, une seule connexion), et sontMatches lit par `db`.
  const [[moi], [cible]] = await Promise.all([
    // Statut relu en base : une exclusion après l'ouverture de la page est vue.
    db.select({ statut: clovesParticipants.statut }).from(clovesParticipants).where(eq(clovesParticipants.id, p.id)),
    // Cherché dans l'édition de `p` seulement : le même CLV-… d'une autre édition n'est jamais visé. Colonnes
    // choisies une à une : l'identité de l'autre n'est jamais lue.
    db
      .select({ id: clovesParticipants.id, statut: clovesParticipants.statut })
      .from(clovesParticipants)
      .where(
        and(
          eq(clovesParticipants.editionId, p.editionId),
          eq(clovesParticipants.identifiant, identifiantCible),
          ne(clovesParticipants.id, p.id),
        ),
      )
      .limit(1),
  ]);
  if (moi?.statut !== "confirme") throw new ErreurCloves("Ta participation doit être confirmée pour faire ton choix final.");
  if (cible?.statut !== "confirme") throw new ErreurCloves(INDISPONIBLE);

  const [matches, [blocage]] = await Promise.all([
    sontMatches(p.editionId, p.id, cible.id),
    // Les deux sens de la paire : un blocage, de l'un ou de l'autre, retire ce match des options des deux.
    db
      .select({ id: clovesBlocages.id })
      .from(clovesBlocages)
      .where(
        or(
          and(eq(clovesBlocages.auteurId, p.id), eq(clovesBlocages.cibleId, cible.id)),
          and(eq(clovesBlocages.auteurId, cible.id), eq(clovesBlocages.cibleId, p.id)),
        ),
      )
      .limit(1),
  ]);
  if (!matches || blocage) throw new ErreurCloves(INDISPONIBLE);

  // Tout passe par `tx` : une requête par `db` pendant la transaction attendrait sa fin (PGlite).
  await db.transaction(async (tx) => {
    // Édition relue et verrouillée : un choix enregistré au moment de la fermeture passe avant le figement des
    // duos (figerDuos verrouille la même ligne) ou après, et alors il est refusé, la phase étant relue sur
    // l'édition enregistrée. FOR NO KEY UPDATE suffit à sérialiser avec figerDuos sans bloquer le contrôle de
    // clé étrangère (FOR KEY SHARE) des écritures qui visent l'édition (messages, signalements…) ; avec
    // FOR UPDATE, un signalement simultané de `p` (qui verrouille sa ligne) s'attendrait avec ce choix
    // (interblocage, erreur 40P01).
    const [enregistree] = await tx
      .select()
      .from(clovesEditions)
      .where(eq(clovesEditions.id, p.editionId))
      .for("no key update");
    if (!enregistree || phaseEdition(enregistree, new Date()) !== "choix_final") throw new ErreurCloves(PAS_OUVERT);

    // Un seul choix par participant (clé participantId) : un nouveau choix remplace le précédent.
    await tx
      .insert(clovesChoixFinaux)
      .values({ participantId: p.id, editionId: p.editionId, cibleId: cible.id })
      .onConflictDoUpdate({
        target: clovesChoixFinaux.participantId,
        set: { cibleId: cible.id, modifieLe: sql`now()` },
      });
  });
}

// Marque des duos figés dans cloves_taches_faites, posée par le premier figerDuos qui suit la fermeture (tâche
// périodique ou première lecture du résultat) : elle reste après la purge J+90, qui supprime choix et duos.
const DUOS_FIGES = "duos_figes";

/**
 * Blocage entre `a` et `b`, dans un sens ou dans l'autre (sous-requête) : il retire ce match du choix final
 * des deux (spec 5.11). `avant` : seulement un blocage fait avant cette date, exclue (figement des duos).
 */
function blocageEntre(a: SQLWrapper | string, b: SQLWrapper | string, avant?: Date) {
  const date = avant ? sql` and ${lt(clovesBlocages.creeLe, avant)}` : sql``;
  return sql<boolean>`exists (select 1 from ${clovesBlocages} where
    ((${clovesBlocages.auteurId} = ${a} and ${clovesBlocages.cibleId} = ${b})
    or (${clovesBlocages.auteurId} = ${b} and ${clovesBlocages.cibleId} = ${a}))${date})`;
}

// Choix réciproques : chaque choix final (auteur → cible) joint au choix inverse (cible → auteur), puis aux
// deux participants de la paire.
const inverse = alias(clovesChoixFinaux, "inverse");
const femme = alias(clovesParticipants, "femme");
const homme = alias(clovesParticipants, "homme");

/**
 * Participant `t` confirmé à `fermeture` : confirmé aujourd'hui, ou exclu ou annulé depuis, à `fermeture` ou
 * après (un départ à la fermeture pile est ultérieur : chaque borne appartient à l'état qui commence). Un
 * départ sans date compte comme antérieur : rien ne prouve qu'il est venu après.
 */
function confirmeA(t: typeof femme | typeof homme, fermeture: Date) {
  return or(
    eq(t.statut, "confirme"),
    and(eq(t.statut, "exclu"), gte(t.exclureLe, fermeture)),
    and(eq(t.statut, "annule"), gte(t.annuleLe, fermeture)),
  );
}

/**
 * Fige les duos de l'édition, une seule fois : choix finaux réciproques entre deux participants confirmés de
 * l'édition, sans blocage entre eux dans un sens ni dans l'autre, tels qu'ils étaient à la fermeture du choix
 * final (spec 5.11). Le figement se fait au premier passage de la tâche ou à la première lecture qui suit :
 * une exclusion, une annulation ou un blocage faits entre la fermeture et ce moment ne changent donc pas les
 * duos, quel que soit l'ordre des lectures (l'équipe gère ces cas à la main). Renvoie le nombre de duos créés
 * par cet appel (0 s'ils étaient déjà figés). Lève ErreurCloves, sans rien marquer, si l'édition n'existe plus
 * ou si le choix final n'est pas encore fermé.
 */
export async function figerDuos(editionId: number): Promise<number> {
  // Déjà figés (cas de chaque lecture du résultat après la fermeture) : ni transaction ni verrou.
  const [marque] = await db
    .select({ cle: clovesTachesFaites.cle })
    .from(clovesTachesFaites)
    .where(and(eq(clovesTachesFaites.editionId, editionId), eq(clovesTachesFaites.cle, DUOS_FIGES)))
    .limit(1);
  if (marque) return 0;

  // Tout passe par `tx` : une requête par `db` pendant la transaction attendrait sa fin (PGlite).
  return db.transaction(async (tx) => {
    // Même verrou que choisirFinal (FOR NO KEY UPDATE, voir là-bas) : un choix en cours d'enregistrement au
    // moment de la fermeture est lu ici une fois validé, ou refusé s'il arrive après.
    const [edition] = await tx
      .select({ choixFinalFermeLe: clovesEditions.choixFinalFermeLe })
      .from(clovesEditions)
      .where(eq(clovesEditions.id, editionId))
      .for("no key update");
    if (!edition) throw new ErreurCloves("Cette édition n’existe plus.");
    if (new Date() < edition.choixFinalFermeLe) throw new ErreurCloves("Le choix final n’est pas encore fermé.");

    // Marque posée avant les duos, dans la même transaction : deux appels simultanés n'en figent qu'un.
    const marquee = await tx
      .insert(clovesTachesFaites)
      .values({ editionId, cle: DUOS_FIGES })
      .onConflictDoNothing()
      .returning({ cle: clovesTachesFaites.cle });
    if (marquee.length === 0) return 0;

    // Statuts et blocages relus en base, tels qu'à la fermeture : un choix vers un participant parti ou bloqué
    // avant ne fait pas de duo, un départ ou un blocage ultérieur n'en défait pas. Des deux sens de la paire,
    // seul celui dont l'auteur est la femme est gardé.
    const fermeture = edition.choixFinalFermeLe;
    const paires = await tx
      .select({ femmeId: femme.id, hommeId: homme.id })
      .from(clovesChoixFinaux)
      .innerJoin(
        inverse,
        and(eq(inverse.participantId, clovesChoixFinaux.cibleId), eq(inverse.cibleId, clovesChoixFinaux.participantId)),
      )
      .innerJoin(femme, eq(femme.id, clovesChoixFinaux.participantId))
      .innerJoin(homme, eq(homme.id, clovesChoixFinaux.cibleId))
      .where(
        and(
          eq(clovesChoixFinaux.editionId, editionId),
          eq(femme.editionId, editionId),
          eq(femme.genre, "femme"),
          confirmeA(femme, fermeture),
          eq(homme.editionId, editionId),
          eq(homme.genre, "homme"),
          confirmeA(homme, fermeture),
          not(blocageEntre(femme.id, homme.id, fermeture)),
        ),
      );
    if (paires.length === 0) return 0;

    const crees = await tx
      .insert(clovesDuos)
      .values(paires.map((paire) => ({ editionId, ...paire })))
      .returning({ id: clovesDuos.id });
    return crees.length;
  });
}

/**
 * Onglet Final de l'espace (vue anonyme) : l'autre n'y est désigné que par son identifiant CLV.
 * - `pas_encore` : choix final pas encore ouvert, ou participant non confirmé ;
 * - `ouvert` : choix final en cours, avec le choix actuel (null si aucun, ou s'il ne compte plus) ;
 * - `duo` / `sans_duo` : résultat, une fois le choix final fermé.
 */
export type ResultatFinal =
  | { etat: "ouvert"; choix: string | null }
  | { etat: "duo"; identifiant: string }
  | { etat: "sans_duo" }
  | { etat: "pas_encore" };

// L'autre membre du duo (résultat d'un participant).
const autre = alias(clovesParticipants, "autre");

/**
 * Choix final de `p` selon le moment : avant l'ouverture, en cours, puis son résultat. Juge sur les seules
 * dates de l'édition (pas sur sa phase) : le résultat reste lisible une fois l'édition archivée. Après la
 * fermeture, fige d'abord les duos s'ils ne le sont pas encore (la tâche périodique passe toutes les 15 min) :
 * jamais un « pas de duo » provisoire.
 */
export async function resultatFinal(p: ParticipantConnecte): Promise<ResultatFinal> {
  const maintenant = new Date();
  if (p.statut !== "confirme" || maintenant < p.edition.choixFinalOuvertLe) return { etat: "pas_encore" };

  if (maintenant < p.edition.choixFinalFermeLe) {
    // Colonnes choisies une à une : l'identité de l'autre n'est jamais lue.
    const [choix] = await db
      .select({
        identifiant: clovesParticipants.identifiant,
        statut: clovesParticipants.statut,
        bloque: blocageEntre(clovesParticipants.id, p.id),
      })
      .from(clovesChoixFinaux)
      .innerJoin(clovesParticipants, eq(clovesParticipants.id, clovesChoixFinaux.cibleId))
      .where(eq(clovesChoixFinaux.participantId, p.id))
      .limit(1);
    // Un choix vers un match exclu ou bloqué depuis ne compte plus (ni affiché, ni duo) : un autre reste possible.
    const enCours = choix?.statut === "confirme" && !choix.bloque ? choix.identifiant : null;
    return { etat: "ouvert", choix: enCours };
  }

  await figerDuos(p.editionId);
  // Duo figé, lu tel quel : une exclusion ou un blocage après la fermeture ne le change pas (spec 5.11).
  const [duo] = await db
    .select({ identifiant: autre.identifiant })
    .from(clovesDuos)
    .innerJoin(
      autre,
      or(
        and(eq(clovesDuos.femmeId, p.id), eq(autre.id, clovesDuos.hommeId)),
        and(eq(clovesDuos.hommeId, p.id), eq(autre.id, clovesDuos.femmeId)),
      ),
    )
    .where(or(eq(clovesDuos.femmeId, p.id), eq(clovesDuos.hommeId, p.id)))
    .limit(1);
  return duo?.identifiant ? { etat: "duo", identifiant: duo.identifiant } : { etat: "sans_duo" };
}

// Match disponible pour le choix final : sélection (participant → partenaire) jointe à la sélection inverse,
// puis au partenaire.
const selectionInverse = alias(clovesSelections, "selection_inverse");
const partenaire = alias(clovesParticipants, "partenaire");

/**
 * Destinataires de l'email d'ouverture du choix final (spec 5.9, tâche périodique) : les participants
 * confirmés de l'édition qui ont au moins un match disponible, c'est-à-dire des sélections réciproques avec un
 * autre participant confirmé, sans blocage entre eux dans un sens ni dans l'autre. Les autres n'ont personne à
 * choisir : ils reçoivent à la fermeture le résultat bienveillant. Ni identifiant ni identité de l'autre ; `id`
 * sert seulement à journaliser un envoi en échec.
 */
export async function destinatairesChoixFinal(
  editionId: number,
): Promise<{ id: string; email: string; prenom: string }[]> {
  const matchDisponible = db
    .select({ un: sql`1` })
    .from(clovesSelections)
    .innerJoin(
      selectionInverse,
      and(
        eq(selectionInverse.auteurId, clovesSelections.cibleId),
        eq(selectionInverse.cibleId, clovesSelections.auteurId),
      ),
    )
    .innerJoin(partenaire, eq(partenaire.id, clovesSelections.cibleId))
    .where(
      and(
        eq(clovesSelections.auteurId, clovesParticipants.id),
        eq(partenaire.editionId, editionId),
        eq(partenaire.statut, "confirme"),
        not(blocageEntre(clovesParticipants.id, partenaire.id)),
      ),
    );

  return db
    .select({ id: clovesParticipants.id, email: clovesParticipants.email, prenom: clovesParticipants.prenom })
    .from(clovesParticipants)
    .where(
      and(
        eq(clovesParticipants.editionId, editionId),
        eq(clovesParticipants.statut, "confirme"),
        exists(matchDisponible),
      ),
    );
}

/** Participant de la rubrique « Choix finaux et rendez-vous » : identité réelle et identifiant CLV. */
export type PersonneRendezVous = {
  identifiant: string | null;
  prenom: string;
  nom: string;
  email: string;
  telephone: string;
  genre: GenreCloves;
  statut: StatutParticipant;
};

/**
 * Rubrique « Choix finaux et rendez-vous » de l'admin (spec 5.8) :
 * - `disponible: false` : choix final pas encore fermé, ouverture de la rubrique à `ouvertLe` ;
 * - `disponible: true` : duos figés (identités réelles des deux), participants confirmés pour l'accueil du jour
 *   J, et date de la purge J+90 de l'édition (null tant qu'elle n'a pas eu lieu : elle supprime les duos).
 */
export type RendezVousAdmin =
  | { disponible: false; ouvertLe: Date }
  | {
      disponible: true;
      duos: { femme: PersonneRendezVous; homme: PersonneRendezVous }[];
      confirmes: PersonneRendezVous[];
      purgeeLe: Date | null;
    };

/** Colonnes d'une PersonneRendezVous, choisies une à une : ni date de naissance, ni présentation, ni intérêts. */
const colonnesPersonne = (t: typeof clovesParticipants | typeof femme | typeof homme) => ({
  identifiant: t.identifiant,
  prenom: t.prenom,
  nom: t.nom,
  email: t.email,
  telephone: t.telephone,
  genre: t.genre,
  statut: t.statut,
});

/**
 * Duos et liste d'accueil du jour J pour l'admin. Avant la fermeture du choix final, aucun participant n'est
 * lu et rien n'est figé : la correspondance CLV ↔ identité n'apparaît jamais avant (spec 5.11). Ensuite, fige
 * les duos s'ils ne le sont pas encore (la tâche périodique passe toutes les 15 min), puis les lit tels quels :
 * une exclusion ultérieure n'y change rien, seul le statut affiché la signale (l'équipe gère ces cas à la
 * main). Lève ErreurCloves si l'édition n'existe plus.
 */
export async function rendezVousAdmin(editionId: number): Promise<RendezVousAdmin> {
  const edition = await editionParId(editionId);
  if (!edition) throw new ErreurCloves("Cette édition n’existe plus.");
  if (new Date() < edition.choixFinalFermeLe) return { disponible: false, ouvertLe: edition.choixFinalFermeLe };

  await figerDuos(editionId);
  const [duos, confirmes, [{ purgeeLe }]] = await Promise.all([
    db
      .select({ femme: colonnesPersonne(femme), homme: colonnesPersonne(homme) })
      .from(clovesDuos)
      .innerJoin(femme, eq(femme.id, clovesDuos.femmeId))
      .innerJoin(homme, eq(homme.id, clovesDuos.hommeId))
      .where(eq(clovesDuos.editionId, editionId))
      .orderBy(asc(femme.identifiant)),
    db
      .select(colonnesPersonne(clovesParticipants))
      .from(clovesParticipants)
      .where(and(eq(clovesParticipants.editionId, editionId), eq(clovesParticipants.statut, "confirme")))
      .orderBy(asc(clovesParticipants.nom), asc(clovesParticipants.prenom), asc(clovesParticipants.id)),
    // Inscriptions refusées ou annulées comprises : la purge efface tous les participants de l'édition.
    db
      .select({ purgeeLe: max(clovesParticipants.purgeLe) })
      .from(clovesParticipants)
      .where(eq(clovesParticipants.editionId, editionId)),
  ]);
  return { disponible: true, duos, confirmes, purgeeLe };
}
