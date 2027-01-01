import "server-only";
import { envoyerEmail } from "./email";
import { lienWhatsapp, numeroWhatsappEquipe } from "./contact-whatsapp";
import { urlSite } from "./env";

// Messages envoyés aux membres. Pour l'instant par email ; whatsapp.ts reste prêt pour plus tard.

export type Notification =
  | { modele: "code"; email: string; code: string }
  | { modele: "acces"; email: string; prenom: string; numero: string; motDePasse: string }
  | { modele: "bienvenue"; email: string; prenom: string }
  | { modele: "code-admin"; email: string; code: string }
  | { modele: "acces-admin"; email: string; prenom: string; motDePasse: string; superAdmin: boolean }
  | {
      modele: "participation";
      email: string;
      prenom: string;
      titre: string;
      date: string;
      lieu: string | null;
      reference: string;
    }
  // CLOVES : `titre` est celui de l'édition.
  | { modele: "cloves-code"; email: string; code: string }
  | { modele: "cloves-inscription"; email: string; prenom: string; titre: string }
  // `dateLimite` : limite du paiement (ouverture de la sélection), date et heure ; absente des emails programmés
  // avant son ajout.
  | { modele: "cloves-valide"; email: string; prenom: string; titre: string; dateLimite?: string }
  | { modele: "cloves-refuse"; email: string; prenom: string; titre: string; motif: string | null }
  | {
      modele: "cloves-confirme";
      email: string;
      prenom: string;
      identifiant: string; // CLV-027
      titre: string;
      date: string; // date et heure du rendez-vous
      reference: string;
    }
  | { modele: "cloves-annule"; email: string; prenom: string; titre: string }
  | {
      modele: "cloves-phase";
      email: string;
      prenom: string;
      titre: string;
      etape: "selection" | "matchs" | "choix_final";
      dateLimite: string; // fin de l'étape (date et heure), ou le rendez-vous pour « matchs »
    }
  // Jamais le contenu du message : seulement l'identifiant CLV de l'expéditeur.
  | { modele: "cloves-message"; email: string; prenom: string; titre: string; expediteur: string }
  // Résultat du choix final, sans rien de l'autre membre du duo (identités découvertes sur place). `date` : date
  // et heure du rendez-vous.
  | { modele: "cloves-resultat"; email: string; prenom: string; titre: string; duo: boolean; date: string }
  // Rappel la veille du rendez-vous : date et heure, et lieu s'il est fixé.
  | { modele: "cloves-rappel"; email: string; prenom: string; titre: string; date: string; lieu: string | null };

export async function envoyerNotification(notification: Notification) {
  const { sujet, paragraphes, bouton } = contenu(notification);
  await envoyerEmail({
    a: notification.email,
    sujet,
    texte: [...paragraphes.map(sansBalises), bouton ? `${bouton.libelle} : ${bouton.lien}` : ""].join("\n\n"),
    html: gabarit(paragraphes, bouton),
  });
}

const sansBalises = (html: string) =>
  html.replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

type Contenu = {
  sujet: string;
  paragraphes: string[];
  bouton?: { libelle: string; lien: string };
};

/** Les valeurs saisies par les membres (prénom…) sont échappées avant d'entrer dans le HTML. */
function echapper(texte: string) {
  return texte.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Lien d'un email vers une page de l'espace CLOVES (`chemin`, sous /cloves/espace) : par la connexion CLOVES et
 * son ?suite=, qui y mène directement une personne déjà connectée et y ramène les autres après leur code.
 */
function lienEspaceCloves(chemin: string) {
  return `${urlSite()}/cloves/connexion?suite=${chemin}`;
}

/** Paragraphe « Une question ? » avec le lien WhatsApp de l'équipe, si son numéro est configuré. */
function contactWhatsappCloves(): string[] {
  const numero = numeroWhatsappEquipe();
  if (!numero) return [];
  return [
    `Une question ? Écris à l’équipe CLANS sur WhatsApp : <a href="${lienWhatsapp(numero)}" style="color:#123B2A;font-weight:bold">wa.me/${numero}</a>`,
  ];
}

function contenu(notification: Notification): Contenu {
  const connexion = `${urlSite()}/connexion`;
  const espaceCloves = `${urlSite()}/cloves/espace`;

  switch (notification.modele) {
    case "code":
      return {
        sujet: "Ton code de vérification CLANS",
        paragraphes: [
          "Voici ton code de vérification pour choisir un nouveau mot de passe sur ton espace membre CLANS aventures :",
          `<strong style="font-size:32px;letter-spacing:8px;color:#123B2A">${notification.code}</strong>`,
          "Il est valable 10 minutes. Si tu n’as rien demandé, ignore simplement cet email : ton mot de passe actuel reste inchangé.",
        ],
      };
    case "acces":
      return {
        sujet: "Ton accès membre CLANS aventures",
        paragraphes: [
          `Bienvenue ${echapper(notification.prenom)} !`,
          `Ton adhésion est confirmée. Ton numéro membre : <strong>${echapper(notification.numero)}</strong>.`,
          `Ton mot de passe : <strong style="font-size:20px;letter-spacing:3px;color:#123B2A">${echapper(notification.motDePasse)}</strong>`,
          "Pour te connecter à ton espace membre, utilise ton adresse email et ce mot de passe. Garde cet email précieusement.",
          "Dans ton espace, tu retrouveras ta progression, tes messages et les liens de tes groupes WhatsApp.",
        ],
        bouton: { libelle: "Accéder à mon espace", lien: connexion },
      };
    case "bienvenue":
      return {
        sujet: `Bienvenue dans CLANS aventures, ${notification.prenom} !`,
        paragraphes: [
          `Bienvenue dans CLANS aventures, ${echapper(notification.prenom)} !`,
          "Tu viens officiellement de rejoindre une communauté où les cultures se rencontrent, où les aventures se vivent ensemble et où chaque rencontre peut devenir une histoire.",
          "Ton aventure vient de commencer. Ton profil CLANS est prêt.",
          "<strong>Ta prochaine étape : découvrir ton premier événement.</strong>",
        ],
        bouton: { libelle: "Voir mon espace membre", lien: connexion },
      };
    case "code-admin":
      return {
        sujet: "Code de vérification — administration CLANS",
        paragraphes: [
          "Voici ton code pour choisir le mot de passe de ton compte d’administration CLANS aventures :",
          `<strong style="font-size:32px;letter-spacing:8px;color:#123B2A">${notification.code}</strong>`,
          "Il est valable 10 minutes. Si tu n’as rien demandé, ignore cet email : rien n’est modifié.",
        ],
      };
    case "acces-admin":
      return {
        sujet: "Ton accès à l’administration CLANS aventures",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `Un compte ${notification.superAdmin ? "super administrateur" : "administrateur"} vient d’être créé pour toi sur CLANS aventures.`,
          `Ton mot de passe : <strong style="font-size:20px;letter-spacing:3px;color:#123B2A">${echapper(notification.motDePasse)}</strong>`,
          "Connecte-toi avec ton adresse email et ce mot de passe. Tu pourras en choisir un autre avec « Mot de passe oublié ? ».",
        ],
        bouton: { libelle: "Accéder à l’administration", lien: `${urlSite()}/admin/connexion` },
      };
    case "participation":
      return {
        sujet: `Ta place est confirmée : ${notification.titre}`,
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `Ton paiement est confirmé : ta place pour <strong>${echapper(notification.titre)}</strong> est réservée.`,
          `Date : <strong>${echapper(notification.date)}</strong>${
            notification.lieu ? `<br>Lieu : <strong>${echapper(notification.lieu)}</strong>` : ""
          }`,
          `Référence du paiement : ${echapper(notification.reference)}. Garde-la : elle te sera demandée en cas de question.`,
          "À très vite pour cette nouvelle aventure !",
        ],
        bouton: { libelle: "Voir les sorties", lien: `${urlSite()}/sorties` },
      };
    case "cloves-code":
      return {
        sujet: "Ton code CLOVES",
        paragraphes: [
          "Voici ton code pour ouvrir ton espace CLOVES :",
          `<strong style="font-size:32px;letter-spacing:8px;color:#123B2A">${notification.code}</strong>`,
          "Il est valable 10 minutes. Si tu n’as rien demandé, ignore simplement cet email.",
        ],
      };
    case "cloves-inscription":
      return {
        sujet: "CLOVES : ta demande d’inscription est bien reçue",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `Ta demande pour <strong>CLOVES · ${echapper(notification.titre)}</strong> est bien reçue.`,
          "L’équipe étudie chaque profil avec attention. Tu recevras un email et/ou un message WhatsApp dès que le tien sera validé, avec le lien pour régler ta participation.",
          "Ton inscription reste confidentielle : les autres participants ne connaîtront jamais ton nom.",
        ],
      };
    case "cloves-valide":
      return {
        sujet: "Ton profil CLOVES est validé",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `Bonne nouvelle : ton profil est validé pour <strong>CLOVES · ${echapper(notification.titre)}</strong>.`,
          "Il ne te reste qu’à régler ta participation pour réserver ta place. Les places sont limitées : elles reviennent aux premiers qui paient.",
          ...(notification.dateLimite
            ? [
                `À régler avant le <strong>${echapper(notification.dateLimite)}</strong> : passé cette date, l’inscription est annulée.`,
              ]
            : []),
          "Pour ouvrir ton espace CLOVES, indique l’adresse de ton inscription : un code à 6 chiffres t’y est envoyé.",
        ],
        bouton: { libelle: "Régler ma participation", lien: espaceCloves },
      };
    case "cloves-refuse":
      return {
        sujet: "Ton inscription à CLOVES n’a pas été retenue",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `Merci pour ton intérêt pour <strong>CLOVES · ${echapper(notification.titre)}</strong>. Ton inscription n’a pas été retenue pour cette édition.`,
          ...(notification.motif ? [`Motif : ${echapper(notification.motif)}`] : []),
          "Les aventures CLANS continuent : à très vite sur nos prochaines sorties.",
        ],
      };
    case "cloves-confirme":
      return {
        sujet: "CLOVES : ta participation est confirmée",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `Ton paiement est confirmé pour <strong>CLOVES · ${echapper(notification.titre)}</strong> : ta place est réservée.`,
          "Ton identifiant CLOVES :",
          `<strong style="font-size:32px;letter-spacing:8px;color:#123B2A">${echapper(notification.identifiant)}</strong>`,
          "C’est sous ce nom que les autres participants te découvriront : garde-le pour toi.",
          `Rendez-vous : <strong>${echapper(notification.date)}</strong>`,
          `Référence du paiement : ${echapper(notification.reference)}. Garde-la : elle te sera demandée en cas de question.`,
          ...contactWhatsappCloves(),
        ],
        bouton: { libelle: "Mon aventure CLOVES", lien: espaceCloves },
      };
    case "cloves-annule":
      return {
        sujet: "CLOVES : ton inscription est annulée",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `La sélection des profils de <strong>CLOVES · ${echapper(notification.titre)}</strong> a commencé : ton inscription, qui n’avait pas été finalisée (validation ou paiement), est annulée.`,
          "Nous espérons te retrouver à une prochaine édition !",
        ],
      };
    case "cloves-phase":
      return emailDePhase(notification);
    case "cloves-message":
      return {
        sujet: "CLOVES : tu as un nouveau message",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `<strong>${echapper(notification.expediteur)}</strong> t’a écrit dans CLOVES · ${echapper(notification.titre)}.`,
          "Pour protéger l’anonymat de chacun, les messages se lisent uniquement dans ton espace CLOVES.",
          "Tu ne recevras pas d’autre email de ce type pendant 6 heures, même si d’autres messages arrivent.",
        ],
        // Directement la conversation avec l'expéditeur (identifiant CLV, déjà dans l'email).
        bouton: {
          libelle: "Lire mes messages",
          lien: lienEspaceCloves(`/cloves/espace/matchs/${encodeURIComponent(notification.expediteur)}`),
        },
      };
    case "cloves-resultat":
      return emailDeResultat(notification);
    case "cloves-rappel":
      return {
        sujet: "CLOVES : rendez-vous demain !",
        paragraphes: [
          `Bonjour ${echapper(notification.prenom)},`,
          `C’est demain : le rendez-vous de <strong>CLOVES · ${echapper(notification.titre)}</strong> t’attend le <strong>${echapper(notification.date)}</strong>.`,
          ...(notification.lieu ? [`Lieu : <strong>${echapper(notification.lieu)}</strong>`] : []),
          "L’équipe CLANS t’accueille sur place. Jusqu’à la rencontre, ton identifiant reste ton seul nom.",
        ],
        bouton: { libelle: "Mon aventure CLOVES", lien: espaceCloves },
      };
  }
}

/**
 * Résultat du choix final, à chaque confirmé à la fermeture : duo (choix réciproque) ou message bienveillant.
 * Tous les participants confirmés viennent au rendez-vous, avec ou sans duo.
 */
function emailDeResultat(notification: Extract<Notification, { modele: "cloves-resultat" }>): Contenu {
  const bonjour = `Bonjour ${echapper(notification.prenom)},`;
  const edition = `<strong>CLOVES · ${echapper(notification.titre)}</strong>`;
  const date = `<strong>${echapper(notification.date)}</strong>`;

  if (notification.duo) {
    return {
      sujet: "CLOVES : vous vous êtes choisis mutuellement",
      paragraphes: [
        bonjour,
        `Le choix final de ${edition} est fermé, et votre choix est réciproque : vous vous êtes choisis mutuellement !`,
        `Vous formerez un duo le jour du rendez-vous, le ${date}. Vos identités se découvriront sur place : d’ici là, garde le secret.`,
      ],
      bouton: { libelle: "Voir mon résultat", lien: lienEspaceCloves("/cloves/espace/final") },
    };
  }
  return {
    sujet: "CLOVES : le résultat de ton choix final",
    paragraphes: [
      bonjour,
      `Le choix final de ${edition} est fermé. Pas de duo cette fois-ci, et ce n’est pas une fin.`,
      `Tous les participants se retrouvent au rendez-vous du ${date} : les plus belles rencontres arrivent souvent là où on ne les attend pas.`,
    ],
    bouton: { libelle: "Voir mon espace", lien: lienEspaceCloves("/cloves/espace/final") },
  };
}

/** Emails des phases de CLOVES (ouverture de la sélection, matchs révélés, choix final), envoyés aux confirmés. */
function emailDePhase(notification: Extract<Notification, { modele: "cloves-phase" }>): Contenu {
  const bonjour = `Bonjour ${echapper(notification.prenom)},`;
  const edition = `<strong>CLOVES · ${echapper(notification.titre)}</strong>`;
  const dateLimite = `<strong>${echapper(notification.dateLimite)}</strong>`;

  switch (notification.etape) {
    case "selection":
      return {
        sujet: "CLOVES : la sélection des profils est ouverte",
        paragraphes: [
          bonjour,
          `La sélection des profils de ${edition} est ouverte.`,
          `Découvre les profils anonymes et choisis d’un cœur ceux qui te plaisent, jusqu’au ${dateLimite}. Personne ne saura que tu l’as choisi, sauf si le choix est réciproque.`,
        ],
        bouton: { libelle: "Découvrir les profils", lien: lienEspaceCloves("/cloves/espace/profils") },
      };
    case "matchs":
      return {
        sujet: "CLOVES : les matchs sont révélés",
        paragraphes: [
          bonjour,
          `Les matchs de ${edition} sont révélés : découvre dans ton espace si une affinité réciproque t’attend.`,
          `Les échanges restent ouverts jusqu’au rendez-vous du ${dateLimite}, et tous les participants s’y retrouvent, avec ou sans match.`,
        ],
        bouton: { libelle: "Voir mes matchs", lien: lienEspaceCloves("/cloves/espace/matchs") },
      };
    case "choix_final":
      return {
        sujet: "CLOVES : le choix final est ouvert",
        paragraphes: [
          bonjour,
          `Le moment du choix final est venu pour ${edition} : choisis une seule personne parmi tes matchs, jusqu’au ${dateLimite}.`,
          "Si votre choix est réciproque, vous formerez un duo le jour du rendez-vous.",
        ],
        bouton: { libelle: "Faire mon choix final", lien: lienEspaceCloves("/cloves/espace/final") },
      };
  }
}

// Email simple aux couleurs de la charte (styles en ligne : seuls compris par les messageries).
function gabarit(paragraphes: string[], bouton?: { libelle: string; lien: string }) {
  const corps = paragraphes
    .map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#20201D">${p}</p>`)
    .join("");
  const action = bouton
    ? `<p style="margin:24px 0 0"><a href="${bouton.lien}" style="display:inline-block;background:#123B2A;color:#F6F0E4;text-decoration:none;font-weight:bold;font-size:13px;letter-spacing:1.5px;text-transform:uppercase;padding:14px 26px;border-radius:999px">${bouton.libelle}</a></p>`
    : "";

  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#F6F0E4">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F0E4;padding:32px 16px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif">
<tr><td style="background:#ffffff;padding:24px 32px;border-bottom:4px solid #123B2A">
<img src="${urlSite()}/images/logo-clans-email.png" width="120" height="94" alt="CLANS aventures" style="display:block;border:0;height:auto">
</td></tr>
<tr><td style="padding:32px">${corps}${action}</td></tr>
<tr><td style="padding:20px 32px;background:#20201D;color:#D9C29A;font-size:12px;line-height:1.6">Nos cultures nous distinguent. Nos aventures nous rapprochent.</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}
