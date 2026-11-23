import "server-only";
import { createHash } from "node:crypto";
import { urlSite, variable } from "./env";
import { PIXEL_META_ID } from "./suivi";

// API Conversions de Meta : le serveur signale lui-même les adhésions et les paiements confirmés.
// Plus fiable que le pixel du navigateur (bloqueurs, iPhone) : le paiement est connu avec certitude.
// Jeton d'accès : variable META_CAPI_TOKEN (Coolify), jamais dans le code ni envoyé au navigateur.
// Sans jeton, rien n'est envoyé. Un échec côté Meta ne bloque jamais une adhésion ou un paiement.

const VERSION_API_PAR_DEFAUT = "v23.0";
const DEVISE = "XOF"; // franc CFA (code ISO attendu par Meta)

export type EvenementMeta = {
  nom: "CompleteRegistration" | "Purchase";
  /** Identifiant unique : Meta ignore un second envoi du même événement (webhook rejoué…). */
  idEvenement: string;
  date?: Date;
  /** Page à l'origine de l'événement (par défaut : l'accueil du site). */
  chemin?: string;
  personne: {
    email?: string | null;
    telephone?: string | null; // format international, chiffres (2250700000000)
    prenom?: string | null;
    nom?: string | null;
    ville?: string | null;
    idExterne?: string | null; // identifiant du membre
  };
  montant?: number; // en FCFA
  contenu?: string; // « Adhésion CLANS », titre de la sortie…
};

const hacher = (valeur: string) => createHash("sha256").update(valeur).digest("hex");

/** Valeur normalisée puis hachée (SHA-256), comme l'exige Meta ; absente si vide. */
function hachee(valeur: string | null | undefined, normaliser: (v: string) => string) {
  const propre = valeur ? normaliser(valeur) : "";
  return propre ? [hacher(propre)] : undefined;
}

const minuscules = (v: string) => v.trim().toLowerCase();

/** Corps d'un événement pour l'API Conversions : données personnelles normalisées et hachées. */
export function donneesEvenementMeta(evenement: EvenementMeta) {
  const { personne } = evenement;
  const userData = {
    em: hachee(personne.email, minuscules),
    ph: hachee(personne.telephone, (v) => v.replace(/\D/g, "")),
    fn: hachee(personne.prenom, minuscules),
    ln: hachee(personne.nom, minuscules),
    ct: hachee(personne.ville, (v) => minuscules(v).replace(/[^a-z]/g, "")),
    external_id: hachee(personne.idExterne, (v) => v.trim()),
  };

  return {
    event_name: evenement.nom,
    event_time: Math.floor((evenement.date ?? new Date()).getTime() / 1000),
    event_id: evenement.idEvenement,
    action_source: "website",
    event_source_url: `${urlSite()}${evenement.chemin ?? "/"}`,
    // Champs vides retirés : Meta refuse les tableaux vides.
    user_data: Object.fromEntries(Object.entries(userData).filter(([, v]) => v !== undefined)),
    ...(evenement.montant !== undefined
      ? { custom_data: { value: evenement.montant, currency: DEVISE, content_name: evenement.contenu } }
      : evenement.contenu
        ? { custom_data: { content_name: evenement.contenu } }
        : {}),
  };
}

/** Envoie l'événement ; renvoie false sans jeton ou en cas d'échec (journalisé, jamais levé). */
export async function envoyerEvenementMeta(evenement: EvenementMeta): Promise<boolean> {
  const jeton = variable("META_CAPI_TOKEN");
  if (!jeton) return false;
  const version = variable("META_API_VERSION") ?? VERSION_API_PAR_DEFAUT;
  // Code affiché dans « Tester les événements » du Gestionnaire d'événements (à retirer ensuite).
  const codeTest = variable("META_TEST_EVENT_CODE");

  try {
    const reponse = await fetch(`https://graph.facebook.com/${version}/${PIXEL_META_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: [donneesEvenementMeta(evenement)],
        access_token: jeton,
        ...(codeTest ? { test_event_code: codeTest } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!reponse.ok) {
      // Message de Meta (jeton invalide, pixel inconnu…), sans jamais journaliser le jeton.
      console.error("Meta API Conversions : refus", {
        evenement: evenement.nom,
        id: evenement.idEvenement,
        statut: reponse.status,
        reponse: (await reponse.text()).slice(0, 500),
      });
      return false;
    }
    return true;
  } catch (erreur) {
    console.error("Meta API Conversions : envoi impossible", { evenement: evenement.nom, id: evenement.idEvenement, erreur });
    return false;
  }
}

/** Envoi en arrière-plan : l'adhésion ou le paiement n'attend pas la réponse de Meta. */
export function signalerAMeta(...evenements: EvenementMeta[]) {
  for (const evenement of evenements) void envoyerEvenementMeta(evenement);
}
