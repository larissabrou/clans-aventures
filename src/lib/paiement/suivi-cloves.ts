import "server-only";
import {
  confirmerPaiementCloves,
  marquerPaiementClovesEchoue,
  motifRemboursementCloves,
  noterReponseCloves,
  paiementsClovesEnAttente,
} from "../cloves/paiements";
import { encoreEnCours, statutPaiement, type ReponsePasserelle } from "./gateway";

// Relit le statut d'un paiement CLOVES auprès de la passerelle et met la base à jour.
// Utilisé par la relecture de l'espace participant, le webhook et la relecture automatique (toutes les
// 5 minutes) : on ne fait jamais confiance au seul contenu d'un webhook.

export type SuiviCloves = { etat: "paye" } | { etat: "en_attente" } | { etat: "echoue"; message: string };

function montant(reponse: ReponsePasserelle): number | undefined {
  const valeur = Number(reponse.amount);
  return Number.isFinite(valeur) && valeur > 0 ? valeur : undefined;
}

/** Lève une erreur si la passerelle est injoignable (l'appelant réessaiera). */
export async function suivrePaiementCloves(reference: string): Promise<SuiviCloves> {
  const reponse = await statutPaiement(reference);
  await noterReponseCloves(reference, reponse);

  const statut = String(reponse.status ?? "").toUpperCase();
  const terminal = reponse.is_terminal === true || ["SUCCESS", "FAILED", "CANCELLED"].includes(statut);

  // FAILED + « en cours de traitement » = encore en attente (souvent Orange).
  if (!terminal || (statut === "FAILED" && encoreEnCours(reponse))) {
    return { etat: "en_attente" };
  }

  if (statut === "SUCCESS") {
    const confirmation = await confirmerPaiementCloves(reference, montant(reponse));
    if (confirmation.resultat === "confirme" || confirmation.resultat === "deja_confirme") {
      return { etat: "paye" };
    }
    if (confirmation.resultat === "a_rembourser") {
      // Argent reçu sans place à attribuer (complet, inscription annulée ou exclue, place déjà réglée) :
      // l'équipe rembourse à la main (rubrique Gestion des paiements).
      if ((await motifRemboursementCloves(reference)) === "Participation déjà réglée") {
        // Second paiement (le premier, resté en attente, a été confirmé entre-temps) : la place est acquise.
        return {
          etat: "echoue",
          message: `Ta participation était déjà réglée : ce second paiement te sera remboursé. Contacte-nous sur WhatsApp avec la référence ${reference}.`,
        };
      }
      return {
        etat: "echoue",
        message: `Ton paiement a bien été reçu, mais ta place n’a pas pu être confirmée (édition complète ou inscription annulée) : il te sera remboursé. Contacte-nous sur WhatsApp avec la référence ${reference}.`,
      };
    }
    return {
      etat: "echoue",
      message: `Paiement reçu mais non validé. Contacte-nous sur WhatsApp avec la référence ${reference}.`,
    };
  }

  await marquerPaiementClovesEchoue(reference, statut === "CANCELLED" ? "annule" : "echoue");
  return {
    etat: "echoue",
    message: reponse.message ?? "Le paiement a été refusé ou annulé. Tu peux le relancer.",
  };
}

/**
 * Relit tous les paiements CLOVES encore en attente depuis moins de 24 h : rattrape un webhook perdu quand
 * la personne a fermé la page. Renvoie le nombre de paiements relus.
 */
export async function relancerPaiementsClovesEnAttente(): Promise<number> {
  const references = await paiementsClovesEnAttente();
  for (const reference of references) {
    try {
      await suivrePaiementCloves(reference);
    } catch (erreur) {
      console.warn("CLOVES : relecture impossible", {
        reference,
        message: erreur instanceof Error ? erreur.message : erreur,
      });
    }
  }
  return references.length;
}
