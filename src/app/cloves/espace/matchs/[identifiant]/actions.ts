"use server";

// Server Functions de la conversation CLOVES (spec 5.5 « Conversation » et 5.11) : écrire, signaler, bloquer.
// Postées à l'URL de la page, sous /cloves : le cookie de la session CLOVES part avec (aucune route /api).
// Le participant est toujours relu par la session, jamais reçu du navigateur ; l'identifiant du match, lié
// par bind() dans le navigateur, y est contrôlé comme toute donnée envoyée par lui.
import { refresh } from "next/cache";
import { ErreurCloves } from "@/lib/cloves/editions";
import { bloquer, envoyerMessageCloves, signaler } from "@/lib/cloves/messagerie";
import { etatEspace, FORME_IDENTIFIANT_CLV } from "@/lib/cloves/regles";
import { participantConnecte, type ParticipantConnecte } from "@/lib/cloves/sessions";

/** Résultat affiché sous le formulaire : null avant le premier envoi. */
export type EtatConversation = { ok: true } | { ok: false; message: string } | null;

/** Champ texte du formulaire ; absent, fichier ou formulaire trafiqué : chaîne vide. */
function champ(formulaire: FormData, nom: string): string {
  const valeur = formulaire instanceof FormData ? formulaire.get(nom) : null;
  return typeof valeur === "string" ? valeur : "";
}

/**
 * Exécute `faire` au nom du participant de la session sur la conversation avec `identifiant`. Sans session :
 * le message de reconnexion, rien n'est fait ; de même une fois l'espace fermé. Refus métier (ErreurCloves) : son message, sans rafraîchir.
 * Succès : la page est rafraîchie dans la même réponse (messages, conversation fermée après un blocage).
 */
async function agir(
  identifiant: unknown,
  faire: (participant: ParticipantConnecte, identifiant: string) => Promise<void>,
): Promise<EtatConversation> {
  // Celui que montrent les onglets et la conversation (portée « onglets », sessions.ts).
  const participant = await participantConnecte("onglets");
  if (!participant) return { ok: false, message: "Ta session a expiré : reconnecte-toi à ton espace CLOVES." };
  // Espace fermé 30 jours après le rendez-vous (exigerParticipant renvoie alors les pages vers /cloves/terminee) :
  // un onglet resté ouvert ou un envoi direct n'enregistre plus ni message, ni signalement, ni blocage.
  if (etatEspace(participant.edition, new Date()) === "termine") {
    return { ok: false, message: "Cette édition est terminée : ton espace est fermé." };
  }
  // Même réponse qu'une conversation hors d'accès (relationAvec).
  if (typeof identifiant !== "string" || !FORME_IDENTIFIANT_CLV.test(identifiant)) {
    return { ok: false, message: "Conversation introuvable." };
  }

  try {
    await faire(participant, identifiant);
  } catch (erreur) {
    if (erreur instanceof ErreurCloves) return { ok: false, message: erreur.message };
    throw erreur;
  }
  refresh();
  return { ok: true };
}

/** Envoie le message du champ `texte` au match `identifiant` (masqué et limité par envoyerMessageCloves). */
export async function envoyerMessageAction(
  identifiant: string,
  _etat: EtatConversation,
  formulaire: FormData,
): Promise<EtatConversation> {
  return agir(identifiant, (participant, cible) => envoyerMessageCloves(participant, cible, champ(formulaire, "texte")));
}

/**
 * Signale le match `identifiant` : le message reçu `messageId` (champ caché, vide pour toute la conversation),
 * avec le `motif`, et le bloque aussi si la case `aussiBloquer` est cochée.
 */
export async function signalerAction(
  identifiant: string,
  _etat: EtatConversation,
  formulaire: FormData,
): Promise<EtatConversation> {
  const messageId = champ(formulaire, "messageId").trim();
  // Une valeur qui n'est pas un numéro de message (NaN, décimal) est refusée par signaler : « Message introuvable. »
  const message = messageId === "" ? null : Number(messageId);
  const aussiBloquer = champ(formulaire, "aussiBloquer") === "on";
  return agir(identifiant, (participant, cible) =>
    signaler(participant, cible, message, champ(formulaire, "motif"), aussiBloquer),
  );
}

/**
 * Bloque le match `identifiant` : la conversation se ferme pour les deux. Ni état précédent ni champ à lire :
 * les deux paramètres suivants ne sont là que pour la signature de useActionState.
 */
export async function bloquerAction(
  identifiant: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature de useActionState
  _etat: EtatConversation,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- formulaire sans champ
  _formulaire: FormData,
): Promise<EtatConversation> {
  return agir(identifiant, bloquer);
}
