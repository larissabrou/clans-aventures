// Tâche périodique CLOVES (file pg-boss « cloves-phases », toutes les 15 min) : ce qui doit arriver aux dates
// du calendrier d'une édition, une seule fois par édition (clés notées dans cloves_taches_faites).
import "server-only";
import { and, asc, eq, ne } from "drizzle-orm";
import { db } from "../db";
import { clovesDuos, clovesEditions, clovesParticipants, clovesTachesFaites } from "../db/schema";
import { programmerNotification } from "../jobs";
import { formaterDateHeure } from "../membres";
import type { EditionCloves } from "./editions";
import { destinatairesChoixFinal, figerDuos } from "./final";
import { CLE_ANNULATION_NON_PAYES, cloreInscriptionsNonReglees } from "./paiements";
import { JOURS_AVANT_PURGE, purgerEdition } from "./purge";
import { phaseEdition, type Phase } from "./regles";

/**
 * Tâche faite une seule fois par édition, au premier passage qui suit son échéance. `maintenant` : l'heure du
 * passage (avancerEditionsCloves), pour juger si l'étape est encore d'actualité.
 */
type TacheCloves = {
  cle: string;
  echeance: (edition: EditionCloves) => Date;
  executer: (edition: EditionCloves, maintenant: Date) => Promise<void>;
};

/**
 * À l'ouverture de la sélection, les inscriptions non réglées (en attente de validation, ou validées sans
 * paiement en suspens) sont annulées, avec un email (spec 5.11) : aucune place n'est revendue ensuite. Un
 * paiement lancé avant l'ouverture et encore en attente garde la place jusqu'à son issue
 * (cloreInscriptionsNonReglees, refaite à chaque passage suivant : rattrapage).
 */
async function annulerNonPayes(edition: EditionCloves): Promise<void> {
  await cloreInscriptionsNonReglees(edition);
}

/** Participants confirmés de l'édition : destinataires des emails de l'aventure (spec 5.9). */
async function confirmesDe(edition: EditionCloves) {
  return db
    .select({ id: clovesParticipants.id, email: clovesParticipants.email, prenom: clovesParticipants.prenom })
    .from(clovesParticipants)
    .where(and(eq(clovesParticipants.editionId, edition.id), eq(clovesParticipants.statut, "confirme")));
}

/**
 * Email d'une étape (spec 5.9) à chaque destinataire (par défaut, chaque participant confirmé de l'édition),
 * avec la date limite de l'étape. Rien si la phase de l'édition n'est plus dans `phases` (passage en retard,
 * édition archivée) : un email périmé n'est jamais envoyé, et la clé reste notée faite. Un envoi en échec
 * n'empêche pas les autres.
 */
function emailsDePhase(
  etape: "selection" | "matchs" | "choix_final",
  phases: Phase[],
  dateLimite: (edition: EditionCloves) => Date,
  destinataires: (edition: EditionCloves) => Promise<{ id: string; email: string; prenom: string }[]> = confirmesDe,
): TacheCloves["executer"] {
  return async (edition, maintenant) => {
    if (!phases.includes(phaseEdition(edition, maintenant))) return;

    const limite = formaterDateHeure(dateLimite(edition));
    for (const destinataire of await destinataires(edition)) {
      try {
        await programmerNotification({
          modele: "cloves-phase",
          email: destinataire.email,
          prenom: destinataire.prenom,
          titre: edition.titre,
          etape,
          dateLimite: limite,
        });
      } catch (erreur) {
        console.error(`CLOVES : email de phase « ${etape} » non programmé`, { participantId: destinataire.id, erreur });
      }
    }
  };
}

/**
 * Rappel : seulement pour une édition publiée dont le rendez-vous n'a pas encore commencé (passage
 * en retard, édition archivée : aucun email périmé, la clé restant notée faite).
 */
function rendezVousAVenir(edition: EditionCloves, maintenant: Date) {
  return edition.statut === "publiee" && maintenant.getTime() < edition.rendezVousLe.getTime();
}

/**
 * Délai après la fermeture du choix final pendant lequel le résultat part encore, même si le rendez-vous a
 * commencé : un calendrier accepté peut fermer le choix à l'heure même du rendez-vous (ordreCalendrierValide),
 * et le premier passage de la file suit alors forcément le début du rendez-vous.
 */
const DELAI_RESULTAT_MS = 3_600_000;

/**
 * Résultat du choix final : pour une édition publiée, tant que le rendez-vous n'a pas commencé, ou dans l'heure
 * qui suit la fermeture (fermeture au rendez-vous ou juste avant). Au-delà (passage très en retard, édition
 * archivée) : aucun email périmé, la clé restant notée faite.
 */
function resultatEncoreUtile(edition: EditionCloves, maintenant: Date) {
  const limite = Math.max(edition.rendezVousLe.getTime(), edition.choixFinalFermeLe.getTime() + DELAI_RESULTAT_MS);
  return edition.statut === "publiee" && maintenant.getTime() < limite;
}

/**
 * À la fermeture du choix final : fige les duos (s'ils ne l'ont pas déjà été par une lecture du résultat), même
 * en retard ou pour une édition archivée, puis annonce à chaque confirmé son résultat (spec 5.9) : duo ou
 * message bienveillant, sans rien de l'autre membre du duo. figerDuos juge la fermeture sur l'heure du
 * serveur : s'il échoue, rien n'est envoyé et la tâche est retentée au passage suivant.
 */
async function annoncerResultats(edition: EditionCloves, maintenant: Date): Promise<void> {
  const figes = await figerDuos(edition.id);
  console.info(`CLOVES : ${figes} duo(s) figé(s)`, { editionId: edition.id });
  if (!resultatEncoreUtile(edition, maintenant)) return;

  const [confirmes, duos] = await Promise.all([
    confirmesDe(edition),
    db
      .select({ femmeId: clovesDuos.femmeId, hommeId: clovesDuos.hommeId })
      .from(clovesDuos)
      .where(eq(clovesDuos.editionId, edition.id)),
  ]);
  // Duos figés lus tels quels : un confirmé y figure s'il a été choisi en retour à la fermeture.
  const enDuo = new Set(duos.flatMap((duo) => [duo.femmeId, duo.hommeId]));
  const date = formaterDateHeure(edition.rendezVousLe);
  for (const participant of confirmes) {
    try {
      await programmerNotification({
        modele: "cloves-resultat",
        email: participant.email,
        prenom: participant.prenom,
        titre: edition.titre,
        duo: enDuo.has(participant.id),
        date,
      });
    } catch (erreur) {
      console.error("CLOVES : email « résultat du choix final » non programmé", { participantId: participant.id, erreur });
    }
  }
}

/** La veille du rendez-vous : rappel de la date, de l'heure et du lieu à chaque confirmé (spec 5.9). */
async function rappelerRendezVous(edition: EditionCloves, maintenant: Date): Promise<void> {
  if (!rendezVousAVenir(edition, maintenant)) return;

  const date = formaterDateHeure(edition.rendezVousLe);
  for (const participant of await confirmesDe(edition)) {
    try {
      await programmerNotification({
        modele: "cloves-rappel",
        email: participant.email,
        prenom: participant.prenom,
        titre: edition.titre,
        date,
        lieu: edition.lieu,
      });
    } catch (erreur) {
      console.error("CLOVES : email « rappel la veille » non programmé", { participantId: participant.id, erreur });
    }
  }
}

/**
 * 90 jours après le rendez-vous : données d'affinité de l'édition supprimées et profils effacés, après le relevé
 * de ses statistiques agrégées (spec 5.11), même pour une édition archivée. purgerEdition juge le délai sur l'heure
 * du serveur : si elle échoue, la tâche est retentée au passage suivant.
 */
async function purger(edition: EditionCloves): Promise<void> {
  const purges = await purgerEdition(edition.id);
  console.info(`CLOVES : édition ${edition.id} purgée (${purges} participant(s))`);
}

/** « La veille » du rendez-vous : 24 h avant. */
const VEILLE_MS = 24 * 3_600_000;
/** Une journée, pour l'échéance de la purge (comptée comme dans purgerEdition). */
const JOUR_MS = 86_400_000;

/** Tâches de chaque édition, dans l'ordre d'exécution (complétées par les phases suivantes). */
const TACHES_CLOVES: TacheCloves[] = [
  // Clé relue par confirmerPaiementCloves (CLE_ANNULATION_NON_PAYES, paiements.ts).
  { cle: CLE_ANNULATION_NON_PAYES, echeance: (e) => e.selectionOuverteLe, executer: annulerNonPayes },
  // Même échéance, après l'annulation : l'email ne va qu'aux confirmés, et seulement si la sélection est en cours.
  // Clé relue par confirmerPaiementCloves (CLE_EMAIL_SELECTION, paiements.ts), qui envoie cet email à qui est
  // confirmé après ce passage : ne pas la renommer.
  {
    cle: "email_selection",
    echeance: (e) => e.selectionOuverteLe,
    executer: emailsDePhase("selection", ["selection"], (e) => e.matchsRevelesLe),
  },
  // Les échanges durent jusqu'au rendez-vous, choix final compris : l'email part encore pendant ce dernier.
  {
    cle: "email_matchs",
    echeance: (e) => e.matchsRevelesLe,
    executer: emailsDePhase("matchs", ["echanges", "choix_final"], (e) => e.rendezVousLe),
  },
  // Seulement aux confirmés qui ont un match disponible (non bloqué) : les autres n'ont personne à choisir
  // (Review Focus 3). Rien après la fermeture : « choisis une seule personne » serait périmé.
  {
    cle: "email_choix_final",
    echeance: (e) => e.choixFinalOuvertLe,
    executer: emailsDePhase(
      "choix_final",
      ["choix_final"],
      (e) => e.choixFinalFermeLe,
      (e) => destinatairesChoixFinal(e.id),
    ),
  },
  { cle: "resultats_choix_final", echeance: (e) => e.choixFinalFermeLe, executer: annoncerResultats },
  {
    cle: "rappel_veille",
    echeance: (e) => new Date(e.rendezVousLe.getTime() - VEILLE_MS),
    executer: rappelerRendezVous,
  },
  // En dernier : les duos sont figés (résultats) avant que leurs choix finaux ne soient supprimés.
  {
    cle: "purge",
    echeance: (e) => new Date(e.rendezVousLe.getTime() + JOURS_AVANT_PURGE * JOUR_MS),
    executer: purger,
  },
];

/**
 * Fait les tâches arrivées à échéance de chaque édition publiée ou archivée, une seule fois chacune : la clé
 * est réservée dans cloves_taches_faites avant l'exécution (deux passages simultanés n'en font qu'un), puis
 * libérée si la tâche échoue, pour un nouvel essai au passage suivant. Renvoie les clés faites.
 */
export async function avancerEditionsCloves(maintenant: Date): Promise<string[]> {
  const editions = await db
    .select()
    .from(clovesEditions)
    .where(ne(clovesEditions.statut, "brouillon"))
    .orderBy(asc(clovesEditions.id));
  // Éditions dont la clôture des non-réglés est déjà faite (passage précédent) : rattrapage ci-dessous.
  const cloturees = new Set(
    (
      await db
        .select({ editionId: clovesTachesFaites.editionId })
        .from(clovesTachesFaites)
        .where(eq(clovesTachesFaites.cle, CLE_ANNULATION_NON_PAYES))
    ).map((l) => l.editionId),
  );

  const faites: string[] = [];
  for (const edition of editions) {
    // Inscriptions validées dont le paiement en suspens à l'ouverture a échoué ou expiré depuis : annulées à leur
    // tour, avec l'email (cloreInscriptionsNonReglees). Jamais avant la clôture elle-même (clé faite), dont la
    // date sert à reprendre une place payée tard (confirmerPaiementCloves). N'empêche pas les autres tâches.
    if (cloturees.has(edition.id)) {
      try {
        await cloreInscriptionsNonReglees(edition);
      } catch (erreur) {
        console.error(`CLOVES : rattrapage des inscriptions non réglées impossible (édition ${edition.id})`, erreur);
      }
    }
    for (const tache of TACHES_CLOVES) {
      if (tache.echeance(edition).getTime() > maintenant.getTime()) continue;

      const reservee = await db
        .insert(clovesTachesFaites)
        .values({ editionId: edition.id, cle: tache.cle })
        .onConflictDoNothing()
        .returning({ cle: clovesTachesFaites.cle });
      if (reservee.length === 0) continue; // déjà faite, ou en cours dans un autre passage

      try {
        await tache.executer(edition, maintenant);
        faites.push(tache.cle);
      } catch (erreur) {
        console.error(`CLOVES : tâche « ${tache.cle} » échouée (édition ${edition.id})`, erreur);
        await libererCle(edition.id, tache.cle);
      }
    }
  }
  return faites;
}

/** Retire la réservation d'une tâche échouée : elle sera retentée au passage suivant. */
async function libererCle(editionId: number, cle: string) {
  try {
    await db
      .delete(clovesTachesFaites)
      .where(and(eq(clovesTachesFaites.editionId, editionId), eq(clovesTachesFaites.cle, cle)));
  } catch (erreur) {
    // La clé reste notée faite : la tâche ne sera pas retentée sans intervention dans cloves_taches_faites.
    console.error(`CLOVES : réservation de la tâche « ${cle} » non libérée (édition ${editionId})`, erreur);
  }
}
