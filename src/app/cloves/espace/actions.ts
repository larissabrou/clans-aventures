"use server";

// Server Functions de l'espace participant CLOVES. Le participant est toujours relu par la session (membre ou
// CLOVES), jamais reçu du navigateur.
import { redirect } from "next/navigation";
import { fermerSession } from "@/lib/auth";
import { ErreurCloves } from "@/lib/cloves/editions";
import { choisirFinal } from "@/lib/cloves/final";
import { basculerSelection } from "@/lib/cloves/profils";
import { exigerParticipant, fermerSessionCloves } from "@/lib/cloves/sessions";

/** Forme d'un identifiant anonyme (CLV-001 à CLV-999) : toute autre valeur est refusée sans requête. */
const FORME_IDENTIFIANT = /^CLV-\d{3}$/;

/**
 * Ferme la session CLOVES et la session membre : un membre entre aussi dans l'espace par la sienne, qui
 * l'y laisserait sinon connecté. Retour sur la connexion CLOVES, page non suivie comme l'espace : depuis une
 * Server Action, redirect est une navigation sans rechargement ; vers /cloves, page suivie, elle chargerait GTM
 * et le pixel, encore actifs au retour arrière dans l'espace (voir estPageSuivie). Pas de rechargement complet
 * vers /cloves après l'action non plus : la suppression des cookies fait réafficher l'espace dans la réponse
 * de l'action, et cet affichage renvoie déjà, sans rechargement, vers /cloves/connexion.
 */
export async function deconnexionCloves(): Promise<void> {
  await fermerSessionCloves();
  await fermerSession();
  redirect("/cloves/connexion");
}

/**
 * Cœur de l'onglet Profils sur `identifiantCible` : choisit ce profil ou retire ce choix, au nom du participant
 * de la session. Renvoie l'état du cœur et le compteur de sélections, ou le message à afficher en cas de refus.
 */
export async function basculerSelectionCloves(
  identifiantCible: string,
): Promise<{ ok: true; selectionne: boolean; total: number } | { ok: false; message: string }> {
  const participant = await exigerParticipant("onglets"); // celui que montrent les onglets (sessions.ts)
  if (typeof identifiantCible !== "string" || !FORME_IDENTIFIANT.test(identifiantCible)) {
    return { ok: false, message: "Ce profil n’est plus disponible." };
  }

  try {
    return { ok: true, ...(await basculerSelection(participant, identifiantCible)) };
  } catch (erreur) {
    if (erreur instanceof ErreurCloves) return { ok: false, message: erreur.message };
    throw erreur;
  }
}

/**
 * Choix final de l'onglet Final : le match `identifiantCible`, au nom du participant de la session ; il
 * remplace son choix précédent. Renvoie le message à afficher en cas de refus.
 */
export async function choisirFinalCloves(
  identifiantCible: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const participant = await exigerParticipant("onglets"); // celui que montrent les onglets (sessions.ts)
  if (typeof identifiantCible !== "string" || !FORME_IDENTIFIANT.test(identifiantCible)) {
    return { ok: false, message: "Ce match n’est plus disponible pour le choix final." };
  }

  try {
    await choisirFinal(participant, identifiantCible);
    return { ok: true };
  } catch (erreur) {
    if (erreur instanceof ErreurCloves) return { ok: false, message: erreur.message };
    throw erreur;
  }
}
