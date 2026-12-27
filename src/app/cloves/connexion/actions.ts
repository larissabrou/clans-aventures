"use server";

// Server Functions de la connexion CLOVES par code email, appelées depuis le formulaire. Mêmes contrôles que
// la connexion par code des membres (src/app/connexion/actions.ts) ; la session CLOVES est ouverte par
// connexionCloves (cookie clans_cloves limité à /cloves).
import { z } from "zod";
import { connexionCloves, envoyerCodeCloves } from "@/lib/cloves/sessions";

// Session ouverte : le navigateur charge lui-même l'espace CLOVES (voir formulaire-connexion.tsx), pour que la
// page reçoive le nouveau cookie.
export type ResultatConnexionCloves = { ok: true } | { ok: false; message: string };

const emailValide = (saisie: unknown) => {
  const resultat = z.email().safeParse(String(saisie ?? "").trim().toLowerCase());
  return resultat.success ? resultat.data : null;
};

/** a••••@exemple.com */
const masquer = (email: string) => {
  const [nom, domaine] = email.split("@");
  return `${nom.slice(0, 1)}${"•".repeat(Math.max(nom.length - 1, 3))}@${domaine}`;
};

/**
 * Envoie un code à 6 chiffres si l'adresse est celle d'un participant. Toujours la même réponse, que l'adresse
 * soit inscrite ou non : une adresse inconnue n'atteint jamais les limites anti-abus ni l'envoi d'email, donc
 * une demande freinée (délai d'une minute, limite horaire) ou un envoi en panne répondent aussi « code
 * envoyé », sinon deux demandes rapprochées révéleraient qui participe à CLOVES. Le code déjà envoyé reste
 * valable ; une panne est journalisée pour l'équipe. L'email part après la réponse (envoyerCodeCloves) : le temps
 * de réponse ne dépend pas de l'envoi SMTP, qui trahirait sinon une adresse inscrite.
 */
export async function demanderCodeCloves(
  saisie: string,
): Promise<{ ok: true; emailMasque: string } | { ok: false; message: string }> {
  const email = emailValide(saisie);
  if (!email) {
    return { ok: false, message: "Indique l’adresse email utilisée pour ton inscription CLOVES." };
  }

  try {
    await envoyerCodeCloves(email);
  } catch (erreur) {
    console.error("CLOVES : envoi du code impossible", erreur);
  }
  return { ok: true, emailMasque: masquer(email) };
}

/** Vérifie le code reçu et ouvre la session CLOVES. */
export async function entrerEspaceCloves(saisie: string, code: string): Promise<ResultatConnexionCloves> {
  const email = emailValide(saisie);
  const chiffres = String(code ?? "").replace(/\D/g, "");
  if (!email || chiffres.length !== 6) {
    return { ok: false, message: "Le code contient 6 chiffres." };
  }

  const valide = await connexionCloves(email, chiffres);
  if (!valide) {
    return { ok: false, message: "Code incorrect ou expiré. Vérifie-le ou demande un nouveau code." };
  }
  return { ok: true };
}
