// Règles pures de CLOVES : phase de l'édition, état de l'espace après le rendez-vous, âge, calendrier, centres
// d'intérêt, identifiant, masquage des coordonnées. Partagé navigateur / serveur : ni base ni « server-only »
// (types importés seulement).
import type { GenreCloves } from "../db/schema";
import type { EditionCloves } from "./editions";
import type { ParticipantCloves } from "./participants";

export type Phase =
  | "a_venir"
  | "inscriptions"
  | "validation"
  | "selection"
  | "echanges"
  | "choix_final"
  | "rendez_vous"
  | "terminee";

export type CalendrierEdition = Pick<
  EditionCloves,
  | "statut"
  | "inscriptionsOuvertesLe"
  | "inscriptionsFermeesLe"
  | "selectionOuverteLe"
  | "matchsRevelesLe"
  | "choixFinalOuvertLe"
  | "choixFinalFermeLe"
  | "rendezVousLe"
  | "finLe"
>;

export type ChampDateEdition =
  | "inscriptionsOuvertesLe"
  | "inscriptionsFermeesLe"
  | "selectionOuverteLe"
  | "matchsRevelesLe"
  | "choixFinalOuvertLe"
  | "choixFinalFermeLe"
  | "rendezVousLe"
  | "finLe";

/**
 * Dates d'une édition, dans l'ordre du calendrier (formulaire et tableau de bord de l'admin). La fin du
 * rendez-vous (`finLe`) n'est plus saisie : vide, elle vaut rendez-vous + 6 h (finRendezVous).
 */
export const DATES_EDITION: readonly { champ: ChampDateEdition; libelle: string }[] = [
  { champ: "inscriptionsOuvertesLe", libelle: "Début des enregistrements" },
  { champ: "inscriptionsFermeesLe", libelle: "Fin des inscriptions" },
  { champ: "selectionOuverteLe", libelle: "Ouverture de la sélection" },
  { champ: "matchsRevelesLe", libelle: "Révélation des matchs" },
  { champ: "choixFinalOuvertLe", libelle: "Ouverture du choix final" },
  { champ: "choixFinalFermeLe", libelle: "Fermeture du choix final" },
  { champ: "rendezVousLe", libelle: "Rendez-vous" },
];

/** Dates facultatives du formulaire (vides = valeur implicite). */
export const DATES_FACULTATIVES: readonly ChampDateEdition[] = ["inscriptionsOuvertesLe"];

/** Libellés des phases (admin et espace participant). */
export const LIBELLES_PHASE: Record<Phase, string> = {
  a_venir: "Bientôt",
  inscriptions: "Inscriptions ouvertes",
  validation: "Validation des profils",
  selection: "Sélection des profils",
  echanges: "Échanges",
  choix_final: "Choix final",
  rendez_vous: "Rendez-vous",
  terminee: "Aventure terminée",
};

/** Durée du rendez-vous quand l'édition ne fixe pas d'heure de fin. */
const DUREE_RENDEZ_VOUS_MS = 6 * 3_600_000;

/** Fin du rendez-vous : `finLe`, sinon rendez-vous + 6 h. */
export function finRendezVous(edition: Pick<CalendrierEdition, "rendezVousLe" | "finLe">): Date {
  return edition.finLe ?? new Date(edition.rendezVousLe.getTime() + DUREE_RENDEZ_VOUS_MS);
}

/** Nombre de jours pendant lesquels l'espace reste consultable, en lecture seule, après le rendez-vous (spec 5.11). */
export const JOURS_CONSULTATION_ESPACE = 30;

/**
 * État de l'espace participant : ouvert jusqu'à la fin du rendez-vous, puis en lecture seule, puis fermé
 * (« Cette édition est terminée »).
 */
export type EtatEspace = "ouvert" | "lecture_seule" | "termine";

/** Fin de la consultation de l'espace : rendez-vous + 30 jours, exclue. */
export function finConsultationEspace(edition: Pick<CalendrierEdition, "rendezVousLe">): Date {
  return new Date(edition.rendezVousLe.getTime() + JOURS_CONSULTATION_ESPACE * 86_400_000);
}

/**
 * État de l'espace à `maintenant` : ouvert avant la fin du rendez-vous (`finLe`, sinon rendez-vous + 6 h, comme
 * phaseEdition : la messagerie reste ouverte le soir du rendez-vous), en lecture seule ensuite jusqu'à
 * finConsultationEspace, exclue, terminé au-delà. Chaque borne appartient à l'état qui commence. Terminé à
 * finConsultationEspace quelle que soit `finLe` (ordreCalendrierValide la veut avant ; une édition enregistrée
 * autrement ne garde pas son espace ouvert au-delà).
 */
export function etatEspace(edition: Pick<CalendrierEdition, "rendezVousLe" | "finLe">, maintenant: Date): EtatEspace {
  const t = maintenant.getTime();
  if (t >= finConsultationEspace(edition).getTime()) return "termine";
  if (t < finRendezVous(edition).getTime()) return "ouvert";
  return "lecture_seule";
}

/**
 * Phase en cours d'une édition. Une phase dure jusqu'à la date suivante du calendrier, exclue :
 * à `inscriptionsFermeesLe` pile, les inscriptions sont déjà fermées.
 */
export function phaseEdition(edition: CalendrierEdition, maintenant: Date): Phase {
  if (edition.statut !== "publiee") return "a_venir";
  const t = maintenant.getTime();
  // Publiée mais enregistrements pas encore ouverts : annoncée (affiche, dates), inscriptions à venir.
  if (edition.inscriptionsOuvertesLe !== null && t < edition.inscriptionsOuvertesLe.getTime()) return "a_venir";
  if (t < edition.inscriptionsFermeesLe.getTime()) return "inscriptions";
  if (t < edition.selectionOuverteLe.getTime()) return "validation";
  if (t < edition.matchsRevelesLe.getTime()) return "selection";
  if (t < edition.choixFinalOuvertLe.getTime()) return "echanges";
  if (t < edition.choixFinalFermeLe.getTime()) return "choix_final";
  // Entre la fermeture du choix final et la fin du rendez-vous.
  if (t < finRendezVous(edition).getTime()) return "rendez_vous";
  return "terminee";
}

/** Une étape de la progression affichée sur l'Accueil de l'espace participant (spec 5.5). */
export type EtapeParcours = {
  cle: "inscription" | "paiement" | "profil" | "selection" | "matchs" | "echanges" | "choix_final" | "rendez_vous";
  libelle: string;
  etat: "faite" | "en_cours" | "a_venir";
  /** Date affichée : début de la période, ou limite (paiement). */
  date: Date | null;
  /** Fin de la période (sélection, échanges, choix final, rendez-vous), null pour une étape ponctuelle. */
  fin: Date | null;
};

/**
 * Règlement proposé à la création d'une édition (formulaire de l'admin), à relire et compléter. Il contient les
 * mentions que la spec impose au règlement : ce que voit l'équipe (cloisonnement par les outils, pas de
 * chiffrement en base) et la conservation des données (lecture seule 30 jours, purge 90 jours après le
 * rendez-vous). La partie entre crochets reste à rédiger par l'équipe.
 */
export const REGLEMENT_CLOVES_PAR_DEFAUT = `1. Participation
CLOVES est une expérience de rencontre organisée par CLANS aventures, ouverte aux personnes dont l’âge correspond à celui de l’édition. Chaque inscription est étudiée par l’équipe, qui peut la refuser. La participation est confirmée à réception du paiement, à régler avant l’ouverture de la sélection des profils : passé cette date, une inscription non réglée est annulée.

2. Anonymat
Jusqu’au rendez-vous, les autres participants ne te connaissent que par ton identifiant (CLV-…), ton âge, tes centres d’intérêt et ta présentation. Ne partage ni ton nom, ni ton numéro, ni tes réseaux sociaux : les coordonnées écrites dans les messages sont masquées automatiquement.

3. Respect
Les échanges restent courtois et bienveillants. Tu peux bloquer ou signaler un match à tout moment. Après un signalement, l’équipe peut exclure un participant : il perd l’accès aux profils, aux matchs et au choix final, et sa place au rendez-vous.

4. Ce que voit l’équipe CLANS
Les outils de l’équipe ne montrent ni tes choix de profils, ni ton choix final, ni tes conversations : seuls les messages signalés lui sont montrés (avec, pour le contexte, les 5 messages qui les précèdent dans la conversation). Avant la fermeture du choix final, ils ne montrent pas quel identifiant correspond à quelle personne. Ces données ne sont pas chiffrées dans la base : cette séparation est assurée par les outils de l’équipe, qui n’y donnent pas accès.

5. Conservation des données
Ton espace CLOVES reste consultable, en lecture seule, 30 jours après le rendez-vous. 90 jours après le rendez-vous, les messages, les choix, les présentations, les dates de naissance et les préférences sont supprimés ; CLANS garde ton identité, ton statut, tes paiements (comptabilité), les éventuelles exclusions et des statistiques globales de l’édition.

6. Paiement, annulation et remboursement
[À compléter par l’équipe : conditions d’annulation et de remboursement.]`;

/**
 * Texte des onglets Profils, Matchs et Final d'un participant exclu (spec 5.8) : l'onglet reste visible mais
 * fermé, sans rien promettre.
 */
export const ONGLET_FERME_EXCLU = "Ta participation a été interrompue : cet onglet n’est plus accessible.";

/**
 * Lancement d'un paiement possible : édition publiée, jusqu'à l'ouverture de la sélection, exclue (spec 5.11).
 * Une édition archivée (remplacée par la suivante) n'accepte plus aucun paiement.
 */
export function paiementsOuverts(edition: Pick<CalendrierEdition, "statut" | "selectionOuverteLe">, maintenant: Date) {
  return edition.statut === "publiee" && maintenant.getTime() < edition.selectionOuverteLe.getTime();
}

/** Phases où les matchs peuvent s'écrire. */
const PHASES_ECHANGES: readonly Phase[] = ["echanges", "choix_final", "rendez_vous"];

/**
 * Conversations ouvertes à l'écriture (spec 5.5) : de la révélation des matchs, incluse, à la fin du
 * rendez-vous, exclue (phases échanges, choix final et rendez-vous). Ensuite, pendant les 30 jours où l'espace
 * reste consultable (édition terminée, ou archivée), elles se relisent seulement.
 */
export function echangesOuverts(edition: CalendrierEdition, maintenant: Date): boolean {
  return PHASES_ECHANGES.includes(phaseEdition(edition, maintenant));
}

/**
 * Progression du participant dans l'aventure : les trois premières étapes suivent son statut (validation,
 * paiement, identifiant attribué), les suivantes le calendrier de l'édition. Une période est en cours de sa
 * date de début, incluse, à sa date de fin, exclue (comme phaseEdition) ; les échanges continuent pendant le
 * choix final, jusqu'au rendez-vous. `date` : la date affichée (pour le paiement, la limite) ; `fin` : la fin
 * d'une période. Le paiement n'est en cours que tant que les paiements sont ouverts ; dans une édition
 * archivée, dont l'aventure est terminée pour ses participants, rien n'est en cours. Un participant exclu
 * (spec 5.8) n'a plus que les trois étapes de sa participation : la suite de l'aventure ne le concerne plus.
 */
export function etapesParcours(
  participant: Pick<ParticipantCloves, "statut" | "identifiant">,
  edition: CalendrierEdition,
  maintenant: Date,
): EtapeParcours[] {
  const t = maintenant.getTime();
  const archivee = edition.statut === "archivee";
  const depuis = (date: Date) => t >= date.getTime();
  const selon = (faite: boolean, enCours = false): EtapeParcours["etat"] =>
    faite ? "faite" : enCours && !archivee ? "en_cours" : "a_venir";
  /** Période [debut, fin[ : faite à sa fin, en cours entre les deux. */
  const periode = (debut: Date, fin: Date): EtapeParcours["etat"] => selon(depuis(fin), depuis(debut));

  const { statut, identifiant } = participant;
  const participation: EtapeParcours[] = [
    {
      cle: "inscription",
      libelle: "Inscription validée",
      etat: selon(["valide", "confirme", "exclu"].includes(statut), statut === "en_attente"),
      date: null,
      fin: null,
    },
    {
      cle: "paiement",
      libelle: "Paiement",
      etat: selon(identifiant !== null, statut === "valide" && paiementsOuverts(edition, maintenant)),
      date: edition.selectionOuverteLe,
      fin: null,
    },
    { cle: "profil", libelle: "Profil anonyme créé", etat: selon(identifiant !== null), date: null, fin: null },
  ];
  if (statut === "exclu") return participation;
  return [
    ...participation,
    {
      cle: "selection",
      libelle: "Sélection des profils",
      etat: periode(edition.selectionOuverteLe, edition.matchsRevelesLe),
      date: edition.selectionOuverteLe,
      fin: edition.matchsRevelesLe,
    },
    {
      cle: "matchs",
      libelle: "Révélation des matchs",
      etat: selon(depuis(edition.matchsRevelesLe)),
      date: edition.matchsRevelesLe,
      fin: null,
    },
    {
      cle: "echanges",
      libelle: "Échanges",
      etat: periode(edition.matchsRevelesLe, edition.rendezVousLe),
      date: edition.matchsRevelesLe,
      fin: edition.rendezVousLe,
    },
    {
      cle: "choix_final",
      libelle: "Choix final",
      etat: periode(edition.choixFinalOuvertLe, edition.choixFinalFermeLe),
      date: edition.choixFinalOuvertLe,
      fin: edition.choixFinalFermeLe,
    },
    {
      cle: "rendez_vous",
      libelle: "Rendez-vous",
      etat: periode(edition.rendezVousLe, finRendezVous(edition)),
      date: edition.rendezVousLe,
      fin: finRendezVous(edition),
    },
  ];
}

/** Âge révolu à `date` (UTC, fuseau d'Abidjan) d'une personne née le `dateNaissance` (AAAA-MM-JJ). */
export function ageLe(dateNaissance: string, date: Date): number {
  const [annee, mois, jour] = dateNaissance.split("-").map(Number);
  const age = date.getUTCFullYear() - annee;
  const moisCourant = date.getUTCMonth() + 1;
  const anniversaireAtteint = moisCourant > mois || (moisCourant === mois && date.getUTCDate() >= jour);
  return anniversaireAtteint ? age : age - 1;
}

/**
 * Calendrier cohérent : les cinq premières dates strictement croissantes, choix final fermé au plus tard
 * au rendez-vous, fin (si fixée) après le rendez-vous et avant la fermeture de l'espace (finConsultationEspace,
 * rendez-vous + 30 jours) : une fin au-delà (faute de frappe sur le mois) garderait la messagerie ouverte et
 * l'édition en cours après la fermeture de l'espace, voire après la purge.
 */
export function ordreCalendrierValide(e: CalendrierEdition): boolean {
  const etapes = [
    e.inscriptionsFermeesLe,
    e.selectionOuverteLe,
    e.matchsRevelesLe,
    e.choixFinalOuvertLe,
    e.choixFinalFermeLe,
  ];
  const croissantes = etapes.every((date, i) => i === 0 || etapes[i - 1].getTime() < date.getTime());
  return (
    croissantes &&
    (e.inscriptionsOuvertesLe === null || e.inscriptionsOuvertesLe.getTime() < e.inscriptionsFermeesLe.getTime()) &&
    e.choixFinalFermeLe.getTime() <= e.rendezVousLe.getTime() &&
    (e.finLe === null ||
      (e.finLe.getTime() > e.rendezVousLe.getTime() && e.finLe.getTime() < finConsultationEspace(e).getTime()))
  );
}

/**
 * Date de naissance absente, incomplète ou qui n'existe pas (31/02…) : le champ du formulaire transmet alors une
 * valeur vide. Même message sous le champ (navigateur) et en retour du serveur.
 */
export const DATE_NAISSANCE_INVALIDE =
  "Date de naissance incomplète ou invalide : écris-la au format jj/mm/aaaa, par exemple 14/02/1995.";

/** Liste fixe des centres d'intérêt proposés à l'inscription (spec 5.2). */
export const INTERETS_CLOVES: readonly string[] = [
  "Nature",
  "Voyages",
  "Culture",
  "Musique",
  "Gastronomie",
  "Sport",
  "Danse",
  "Cinéma",
  "Lecture",
  "Entrepreneuriat",
  "Spiritualité",
  "Mode",
];

/**
 * Numéros d'identifiant d'une édition : CLV-001 à CLV-999. Un exclu ou un annulé garde le sien : une édition
 * compte donc au plus autant de places au total.
 */
export const IDENTIFIANTS_MAX = 999;

/** Identifiant anonyme d'un participant confirmé : 27 → « CLV-027 ». */
export function formaterIdentifiant(numero: number): string {
  return `CLV-${String(numero).padStart(3, "0")}`;
}

/** Une édition réunit femmes et hommes : chacun découvre les profils de l'autre genre. */
export function genreOppose(genre: GenreCloves): GenreCloves {
  return genre === "femme" ? "homme" : "femme";
}

/**
 * Routes de paiement CLOVES telles que le navigateur les appelle : sous /cloves, seul chemin où le cookie de
 * session CLOVES est envoyé (réécrites vers /api/cloves/paiement, voir next.config.ts).
 */
export const URL_PAIEMENT_CLOVES = "/cloves/api/paiement";

/**
 * Longueur maximale d'un message (spec 5.5), comptée sans les blancs de début et de fin, avant masquage,
 * un retour à la ligne (« \r\n » envoyé par le navigateur) comptant pour un caractère.
 */
export const LONGUEUR_MAX_MESSAGE = 1000;

/** Longueur maximale du motif d'un signalement, comptée comme celle d'un message. */
export const LONGUEUR_MAX_MOTIF_SIGNALEMENT = 500;

/** Forme d'un identifiant anonyme (CLV-001 à CLV-999) : toute autre valeur ne désigne personne, sans requête. */
export const FORME_IDENTIFIANT_CLV = /^CLV-\d{3}$/;

/**
 * Contrôles bidirectionnels (enchâssements, forçages, isolats) : ils retournent l'affichage du texte qu'ils
 * entourent (« \u202eissauok oaY\u202c » s'affiche « Yao Kouassi »). Retirés du texte saisi et du texte masqué,
 * qui s'affichent alors tels que le masquage les a lus.
 */
const CONTROLES_BIDI = /[\u202A-\u202E\u2066-\u2069]/gu;

/**
 * Texte libre saisi par un participant ou l'admin (présentation, message, motif, coordonnée) tel qu'il est
 * contrôlé, masqué puis enregistré : retours à la ligne « \r\n » envoyés par le navigateur ramenés à « \n » (un
 * caractère, comme dans le compteur du formulaire), sans caractère nul (PostgreSQL le refuse dans un texte, et il
 * ne s'affiche pas), sans contrôles bidirectionnels (un nom écrit à l'envers s'afficherait en clair), sans blancs
 * de début et de fin.
 */
export function texteSaisi(texte: string): string {
  return texte.replace(/\r\n?/g, "\n").replace(/\0/g, "").replace(CONTROLES_BIDI, "").trim();
}

// --- Masquage des coordonnées (spec 5.7 et 5.11) ---

/** Ce qui remplace chaque coordonnée trouvée, dans une présentation comme dans un message. */
const COORDONNEE_MASQUEE = "[coordonnée masquée]";

/**
 * Marque provisoire d'une coordonnée déjà trouvée (caractère d'usage privé, retiré du texte reçu) :
 * aucune famille suivante ne la reconnaît, et elle remplace la coordonnée sur une seule position.
 */
const MARQUE = "\uE000";

/**
 * Caractères qui ne s'affichent pas : formats (espace sans chasse, trait d'union conditionnel, gluon…)
 * et remplissages hangûl. « 07\u200b07 » s'affiche « 0707 », « Mari\u200bam » s'affiche « Mariam ».
 */
const INVISIBLE = /^[\p{Cf}\p{Default_Ignorable_Code_Point}]$/u;
/**
 * Braille vide et note nulle musicale (U+1D159) : s'affichent comme une espace, sans en être une pour \s ni
 * pour trim().
 */
const AFFICHE_VIDE = /^[\u2800\u{1D159}]$/u;

/**
 * Texte qui s'affiche vide : rien que des blancs et des caractères invisibles (présentation, message ou motif
 * refusés). La marque interne du masquage compte comme vide : elle est retirée du texte masqué.
 */
export function texteVide(texte: string): boolean {
  return [...texte].every((c) => INVISIBLE.test(c) || AFFICHE_VIDE.test(c) || c === MARQUE || c.trim() === "");
}

/**
 * Copie de travail d'un texte, où se font les recherches : sans caractères invisibles, braille vide et note
 * nulle lus comme une espace, et en NFKC (chiffres et lettres pleine chasse ou mathématiques, « ＠ »… ramenés
 * à l'ASCII).
 * `debuts[i]` et `fins[i]` : plage du texte d'origine d'où vient la position i, pour remplacer une coordonnée
 * là où elle est écrite, le reste du texte restant tel quel.
 */
type Copie = { texte: string; debuts: number[]; fins: number[] };

function copieDeTravail(source: string): Copie {
  const copie: Copie = { texte: "", debuts: [], fins: [] };
  let position = 0;
  for (const caractere of source) {
    const fin = position + caractere.length;
    const lu = INVISIBLE.test(caractere) ? "" : AFFICHE_VIDE.test(caractere) ? " " : caractere.normalize("NFKC");
    copie.texte += lu;
    for (let i = 0; i < lu.length; i++) {
      copie.debuts.push(position);
      copie.fins.push(fin);
    }
    position = fin;
  }
  return copie;
}

/**
 * Nouvelle copie où chaque passage trouvé par `motif` dans `recherche` (la copie, ou une version de même longueur)
 * est remplacé par ce que renvoie `remplacant` (null : passage gardé tel quel). Le remplaçant couvre toute la
 * plage d'origine du passage.
 */
function remplacer(
  copie: Copie,
  motif: RegExp,
  remplacant: (trouve: RegExpExecArray) => string | null,
  recherche = copie.texte,
): Copie {
  const nouvelle: Copie = { texte: "", debuts: [], fins: [] };
  const recopier = (de: number, a: number) => {
    nouvelle.texte += copie.texte.slice(de, a);
    for (let i = de; i < a; i++) {
      nouvelle.debuts.push(copie.debuts[i]);
      nouvelle.fins.push(copie.fins[i]);
    }
  };
  let depuis = 0;
  for (const trouve of recherche.matchAll(motif)) {
    const par = remplacant(trouve);
    if (par === null) continue;
    const fin = trouve.index + trouve[0].length;
    recopier(depuis, trouve.index);
    nouvelle.texte += par;
    for (let i = 0; i < par.length; i++) {
      nouvelle.debuts.push(copie.debuts[trouve.index]);
      nouvelle.fins.push(copie.fins[fin - 1]);
    }
    depuis = fin;
  }
  recopier(depuis, copie.texte.length);
  return nouvelle;
}

/** Texte d'origine où chaque plage marquée dans la copie est remplacée par « [coordonnée masquée] ». */
function texteMasque(source: string, copie: Copie): string {
  let resultat = "";
  let depuis = 0;
  for (let i = 0; i < copie.texte.length; i++) {
    if (copie.texte[i] !== MARQUE) continue;
    // Deux marques venues d'un même caractère d'origine (« ½ » lu « 1⁄2 ») : un seul remplacement.
    if (copie.debuts[i] >= depuis) resultat += source.slice(depuis, copie.debuts[i]) + COORDONNEE_MASQUEE;
    depuis = Math.max(depuis, copie.fins[i]);
  }
  return resultat + source.slice(depuis);
}

/** Lettre, chiffre ou « _ » : ce qui prolonge un mot, un pseudo ou un nom de domaine. */
const CARACTERE_MOT = String.raw`[\p{L}\p{N}_]`;
/** Jusqu'à l'espace suivant, sans avaler une coordonnée déjà marquée. */
const JUSQU_A_L_ESPACE = String.raw`[^\s\uE000]`;

/** Chiffre de toute écriture (arabe, devanagari…) ; pleine chasse et mathématiques sont déjà en 0-9 (NFKC). */
const CHIFFRE = String.raw`\p{Nd}`;
/**
 * Ponctuation admise entre deux chiffres d'un numéro : tiret (de toute sorte), . / _ , et les signes qui
 * servent aussi à grouper des chiffres (« 07*07*07… », « 07•07… », « 07|07… », « 07~07… »).
 */
const PONCTUATION_NUMERO = String.raw`[\p{Pd}./_,*•·∙⋅‧|¦~\\]`;
/** Entre deux chiffres : des blancs (retours à la ligne, tabulations), ou une ponctuation, entourée ou non. */
const SEPARATEUR = String.raw`(?:\s*${PONCTUATION_NUMERO}\s*|\s+)`;
/** Téléphone : 8 chiffres ou plus, séparés ou non, « + » initial compris. */
const TELEPHONE = String.raw`\+?${CHIFFRE}(?:${SEPARATEUR}?${CHIFFRE}){7,}`;
/** Chiffre écrit en toutes lettres, en mot entier. */
const MOT_CHIFFRE =
  String.raw`(?<!${CARACTERE_MOT})(?:z[ée]ro|une?|deux|trois|quatre|cinq|six|sept|huit|neuf)(?!${CARACTERE_MOT})`;
/** Numéro : 8 chiffres ou plus, en chiffres ou en lettres (« zéro sept zéro sept… »), mélangés ou non. */
const NUMERO = String.raw`\+?(?:${CHIFFRE}|${MOT_CHIFFRE})(?:${SEPARATEUR}?(?:${CHIFFRE}|${MOT_CHIFFRE})){7,}`;

/**
 * Montant rond avec séparateur de milliers : « 25 000 », « 1.500.000 », « 2 500 » (centaines rondes). Un numéro
 * regroupé comme des milliers (« 225 070 », « 707 070 707 ») n'en est pas un.
 */
const MONTANT = String.raw`[1-9]\d{0,2}(?:[ .,]\d{3})*[ .,]\d00`;
/**
 * Suites de 8 chiffres ou plus qui ne sont pas des numéros : fourchette ou liste de montants
 * (« 25 000 - 30 000 », « 15 000, 20 000 »), années (« 2019, 2021 »). Les dates, elles, sont mises de côté avant
 * la recherche (DATE).
 */
const PAS_UN_NUMERO = new RegExp(
  "^(?:" +
    [
      String.raw`${MONTANT}(?:\s*[\p{Pd}/,]\s*${MONTANT})+`,
      String.raw`(?:19|20)\d{2}(?:${SEPARATEUR}(?:19|20)\d{2})+`,
    ].join("|") +
    ")$",
  "u",
);

/** Jour, mois et année (19xx ou 20xx) d'une date. */
const JOUR = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const MOIS = String.raw`(?:0?[1-9]|1[0-2])`;
const ANNEE = String.raw`(?:19|20)\d{2}`;
/** Renvoi au groupe capturant numéro `n` : le même séparateur, écrit une seconde fois. */
const renvoi = (n: number) => `\\${n}`;
/**
 * Date « JJ.MM.AAAA », « JJ-MM-AAAA », « JJ/MM/AAAA » (même séparateur deux fois, capturé par le groupe `n`)
 * ou « AAAA-MM-JJ » (séparateur capturé par le groupe `n + 1`).
 */
const dateComplete = (n: number) =>
  String.raw`(?:${JOUR}\s*([\p{Pd}./])\s*${MOIS}\s*${renvoi(n)}\s*${ANNEE}` +
  String.raw`|${ANNEE}([\p{Pd}./])(?:0[1-9]|1[0-2])${renvoi(n + 1)}(?:0[1-9]|[12]\d|3[01]))`;
/** Heure : « 18h30 », « 18 h 30 », « 18:30 ». */
const HEURE = String.raw`(?:[01]?\d|2[0-3])\s*[hH:]\s*[0-5]\d(?!${CHIFFRE})`;

/**
 * Date « JJ.MM.AAAA », « JJ-MM-AAAA », « JJ/MM/AAAA » (même séparateur deux fois) ou « AAAA-MM-JJ », année
 * 19xx ou 20xx, seule ou en plage de deux dates (« 13/02/2027-14/02/2027 ») ; date à l'année sur deux chiffres
 * seulement suivie d'une heure (« 14/02/27 18h30 ») : mise de côté pendant la recherche des numéros, pour
 * qu'une heure ou une autre date écrite à côté (« le 13.02.2027 18.30 », « du 13.02.2027 - 14.02.2027 ») ne
 * forme pas un numéro avec elle. « 07.07.0707 » n'en est pas une ; collée à d'autres chiffres, directement ou
 * par une ponctuation (« 05.06.2007.89 », « 113.02.2027 »), ou précédée du « + » initial d'un numéro
 * (« +13.02.2027 »), non plus : c'est un numéro déguisé.
 */
const DATE = new RegExp(
  String.raw`(?<!\+|${CHIFFRE}${PONCTUATION_NUMERO}?)` +
    String.raw`(?:${dateComplete(1)}(?:\s*[\p{Pd}/]\s*${dateComplete(3)})?` +
    String.raw`|${JOUR}\s*([\p{Pd}./])\s*${MOIS}\s*${renvoi(5)}\s*\d{2}(?=\s+${HEURE}))` +
    String.raw`(?!${PONCTUATION_NUMERO}?${CHIFFRE})`,
  "gu",
);

/**
 * Ce qui remplace chaque caractère d'un passage mis de côté, dans le texte où l'on cherche seulement
 * (U+E001, caractère d'usage privé, écrit en échappement comme MARQUE) : aucune famille ne le reconnaît, ni
 * comme chiffre ni comme séparateur. Un seul caractère, pour que ce texte garde la longueur de la copie.
 */
const MIS_DE_COTE = "\uE001";

/** Identifiant de 3 caractères ou plus (lettres, chiffres, « _ », points internes). */
const PSEUDO = String.raw`${CARACTERE_MOT}(?:${CARACTERE_MOT}|\.(?=${CARACTERE_MOT})){2,}`;
/**
 * Identifiant qui n'est ni un mot ordinaire ni un simple nombre (« TikTok 2 heures », « Facebook 2010 ») :
 * 3 caractères ou plus, au moins une lettre ou un « _ », et un chiffre, un « _ » ou un point interne.
 */
const PSEUDO_MARQUE =
  String.raw`(?=(?:${CARACTERE_MOT}|\.(?=${CARACTERE_MOT}))*[\p{L}_])` +
  String.raw`(?=${CARACTERE_MOT}*(?:[\p{N}_]|\.${CARACTERE_MOT}))${PSEUDO}`;

const MOTS_RESEAUX =
  "whatsapp|instagram|insta|ig|snapchat|snap|facebook|fb|tiktok|telegram|twitter|linkedin|wa";

/** Apostrophe droite ou typographique (« c'est », « c’est »). */
const APOSTROPHE = "['’‘ʼ`´]";
/** Entre le réseau et l'identifiant, un signe net : « : », « = », « - », « @ » ou une flèche (« snap → kofi225 »). */
const APRES_RESEAU_NET = String.raw`\s*(?:->|=>|[:=@→⇒➜➡-])\s*@?`;
/**
 * Entre le réseau et l'identifiant, une tournure : « Mon snap c'est kofi225 », « Sur insta, je suis bel_ange »,
 * « Mon snap est kofi225 ».
 */
const APRES_RESEAU_TOURNURE =
  String.raw`(?:\s*,\s*|\s+)(?:c\s?${APOSTROPHE}?\s?est|je\s+suis|j\s?${APOSTROPHE}?\s?suis|est|suis)\s+@?`;
/** Entre le réseau et l'identifiant, des blancs ou une virgule seulement. */
const APRES_RESEAU_BLANC = String.raw`(?:\s*,\s*|\s+)@?`;

/** Nom du réseau et ce qui le sépare de l'identifiant, au début d'un passage « réseau suivi d'un identifiant ». */
const DEBUT_RESEAU = new RegExp(
  String.raw`^(?:${MOTS_RESEAUX})(?:${APRES_RESEAU_TOURNURE}|${APRES_RESEAU_NET}|${APRES_RESEAU_BLANC})`,
  "iu",
);
/** Date seule, du début à la fin (DATE n'a pas d'autre groupe capturant : ses renvois restent justes). */
const DATE_SEULE = new RegExp(String.raw`^(?:${DATE.source})$`, "u");
/** Ce qui prolongerait un identifiant : lettre, chiffre, « _ », ou point suivi de l'un d'eux. */
const SUITE_IDENTIFIANT = new RegExp(String.raw`\.?${CARACTERE_MOT}`, "uy");

/**
 * Réseau suivi d'une simple date (« Inscrite sur Facebook 12.03.2010. », « Live TikTok 13.02.2027 à 20h ? ») :
 * pas un identifiant. Une date que prolonge un pseudo (« insta 13.02.2027abc », « insta 13.02.2027.kofi »)
 * ou un numéro (« whatsapp 07.07.2007 07 ») reste masquée.
 */
function estUneDate(trouve: RegExpExecArray): boolean {
  SUITE_IDENTIFIANT.lastIndex = trouve.index + trouve[0].length;
  return DATE_SEULE.test(trouve[0].replace(DEBUT_RESEAU, "")) && !SUITE_IDENTIFIANT.test(trouve.input);
}

/** Extensions courantes : un domaine qui en porte une est masqué même écrit comme un mot (« Belange.Com »). */
const EXTENSIONS_COURANTES = new Set(
  "com net org fr ci io me co app info biz ly gl sn tv link site online".split(" "),
);
/**
 * Extensions de domaine réelles : celles des pays (deux lettres) et les génériques les plus répandues. Un
 * domaine nu n'est masqué qu'avec l'une d'elles : « Ok.merci », « Super.bonne nuit » n'en sont pas.
 */
const EXTENSIONS_DOMAINE = new Set([
  ...EXTENSIONS_COURANTES,
  ...(
    "ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo bq br bs bt bw by bz " +
    "ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm " +
    "fo fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it " +
    "je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn " +
    "mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps " +
    "pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj " +
    "tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw " +
    "com net org edu gov mil int info biz name pro mobi tel asia jobs travel xyz online site store shop app dev " +
    "page link live club top icu vip fun space tech blog cloud email world today life news one web wiki host " +
    "media studio design photo social art bio eco love sexy click help best buzz lol win work zone city land " +
    "guru ninja rocks agency global group ltd africa cash fund money bank bet loan market"
  ).split(" "),
]);
/**
 * Petits mots français courants qui sont aussi des extensions de pays : après un point collé, c'est une phrase
 * reprise sans espace (« On se voit.je t’écris », « Ça va.et toi ? »), pas un domaine nu.
 */
const PETITS_MOTS = new Set(
  "je il la le et au de ne sa se me ma ta te tu un on en es ce ou va vu du si ni".split(" "),
);
/** Abréviations suivies d'un point, sans espace : pas des noms de domaine (« M.Kone », « etc.je »). */
const ABREVIATIONS = new Set(
  "m mm mme mmes mlle mlles mr dr pr me st ste etc cf ex env av bd nb ps vs p n no".split(" "),
);

/**
 * Domaine nu (« belange.xyz », « linktr.ee/… ») plutôt qu'une phrase reprise sans espace après le point
 * (« voit.je », « Ok.merci », « la danse.Je »), une abréviation (« M.Kone ») ou un nombre (« 2.km ») : avec un
 * chemin, toujours ; sinon, extension réelle qui n'est pas un petit mot français, et extension courante, ou
 * premier mot qui n'est ni une abréviation ni un nombre et extension qui n'est pas un mot à majuscule initiale.
 */
function estUnDomaine([, mots, extension, chemin]: RegExpExecArray): boolean {
  if (chemin !== undefined) return true;
  const fin = extension.toLowerCase();
  if (!EXTENSIONS_DOMAINE.has(fin) || PETITS_MOTS.has(fin)) return false;
  if (EXTENSIONS_COURANTES.has(fin)) return true;
  const premier = mots.slice(0, mots.indexOf("."));
  return (
    !ABREVIATIONS.has(premier.toLowerCase()) && !/^[\p{N}.]+$/u.test(mots) && !/^\p{Lu}\p{Ll}+$/u.test(extension)
  );
}

/** Arobase déguisée : « (at) », « [at] », « arobase »…, blancs autour compris (« bel_ange arobase gmail »). */
const AROBASE_DEGUISEE = new RegExp(
  String.raw`(?:(?<=${CARACTERE_MOT})\s*)?` +
    String.raw`(?:[([{<]\s*(?:at|arobase)\s*[)\]}>]|(?<!${CARACTERE_MOT})arobase(?!${CARACTERE_MOT}))\s*`,
  "giu",
);
/** Point déguisé : « (dot) », « [.] », ou « point » / « dot » devant une extension courante. */
const POINT_DEGUISE = new RegExp(
  String.raw`(?:(?<=${CARACTERE_MOT})\s*)?[([{<]\s*(?:dot|point|\.)\s*[)\]}>]\s*` +
    String.raw`|(?<=${CARACTERE_MOT})\s+(?:point|dot)\s+(?=(?:com|net|org|fr|ci|sn|io)(?![\p{L}\p{N}_-]))`,
  "giu",
);

/**
 * Familles de coordonnées, dans l'ordre où elles sont cherchées (chaque trouvaille est marquée aussitôt) ;
 * `garder` écarte un passage trouvé qui n'est pas une coordonnée ; `sauf` : passages mis de côté pendant la
 * recherche de la famille, restitués tels quels.
 */
const FAMILLES_COORDONNEES: readonly {
  motif: RegExp;
  garder?: (trouve: RegExpExecArray) => boolean;
  sauf?: RegExp;
}[] = [
  // Emails, @ détaché compris (« bel_ange @ gmail.com »).
  {
    motif: new RegExp(
      String.raw`(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+`,
      "gu",
    ),
  },
  // Liens complets.
  { motif: new RegExp(String.raw`(?:https?:\/\/|www\.)${JUSQU_A_L_ESPACE}+`, "giu") },
  // Réseau suivi d'un identifiant, masqués ensemble : « snap : kofi225 », « Facebook = awa.kone »,
  // « snap → kofi225 ». Sans signe net entre les deux (tournure « c'est », « je suis », blancs, virgule),
  // l'identifiant doit trancher sur un mot ordinaire ou un nombre (« Fan de TikTok et… », « Mon insta c'est
  // privé », « Accro à TikTok 2 heures »). Une simple date n'est pas un identifiant.
  {
    motif: new RegExp(
      String.raw`(?<!${CARACTERE_MOT})(?:${MOTS_RESEAUX})` +
        String.raw`(?:${APRES_RESEAU_NET}(?:${TELEPHONE}|${PSEUDO})` +
        String.raw`|(?:${APRES_RESEAU_TOURNURE}|${APRES_RESEAU_BLANC})(?:${TELEPHONE}|${PSEUDO_MARQUE}))`,
      "giu",
    ),
    garder: estUneDate,
  },
  // Domaines nus (« awa.ci », « wa.me/225… », « linktr.ee/… », « belange.xyz »).
  {
    motif: new RegExp(
      String.raw`(?<![\p{L}\p{N}_.@-])((?:[\p{L}\p{N}-]+\.)+)([a-z]{2,6})(?![\p{L}\p{N}_-])(\/${JUSQU_A_L_ESPACE}*)?`,
      "giu",
    ),
    garder: (trouve) => !estUnDomaine(trouve),
  },
  // @pseudos (2 caractères ou plus), @ détaché compris.
  { motif: new RegExp(String.raw`@\s*${CARACTERE_MOT}(?:${CARACTERE_MOT}|\.(?=${CARACTERE_MOT}))+`, "gu") },
  // Numéros membre : « CLANS-000123 », « CLANS123 », « CLANS 000123 » (3 chiffres ou plus après un espace).
  {
    motif: new RegExp(
      String.raw`(?<!${CARACTERE_MOT})CLANS(?:-?${CHIFFRE}+|(?:\s*(?:[\p{Pd}:#]|n[°o]\.?)\s*|\s+)${CHIFFRE}{3,})`,
      "giu",
    ),
  },
  // Téléphones, en chiffres ou en lettres, dates mises de côté.
  { motif: new RegExp(NUMERO, "giu"), garder: ([trouve]) => PAS_UN_NUMERO.test(trouve), sauf: DATE },
];

/** Particules trop courantes dans un texte pour être masquées comme partie d'un nom (« Marie de la Croix »). */
const PARTICULES = new Set(["de", "des", "du", "la", "le", "les"]);

/** Apostrophes droite et typographiques, toutes ramenées à « ' » dans le texte plié. */
const APOSTROPHES = /[’‘ʼ`´]/u;

/**
 * Copie « pliée » de même longueur que `texte` : minuscules, sans accents, apostrophes unifiées.
 * Un caractère qui ne se plie pas en un seul (ligature, « İ »…) reste tel quel : les positions sont gardées.
 */
function plier(texte: string): string {
  let plie = "";
  for (const caractere of texte) {
    const simple = caractere.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(APOSTROPHES, "'");
    plie += simple.length === caractere.length ? simple : caractere;
  }
  return plie;
}

/**
 * Parties pliées du prénom et du nom à masquer : séparées par espace ou tiret, 2 lettres ou plus,
 * et chaque partie avec apostrophe aussi sans elle (« N’Guessan » → « n'guessan », « nguessan »).
 */
function partiesIdentite(identite: { prenom: string; nom: string }): string[] {
  const parties = new Set<string>();
  for (const brute of plier(copieDeTravail(`${identite.prenom} ${identite.nom}`).texte).split(/[\s-]+/u)) {
    const partie = brute.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    for (const variante of [partie, partie.replace(/'/g, "")]) {
      const lettres = variante.match(/\p{L}/gu)?.length ?? 0;
      if (lettres >= 2 && !PARTICULES.has(variante)) parties.add(variante);
    }
  }
  return [...parties];
}

/**
 * Remplace chaque coordonnée de `texte` (mis en NFC) par « [coordonnée masquée] » : emails, liens et domaines,
 * réseau suivi d'un identifiant, @pseudos, numéros membre, téléphones (en chiffres ou en lettres, coupés ou non
 * par des retours à la ligne ; une date n'est jamais prise pour un numéro) et, si `identite` est fournie, le
 * prénom et le nom de l'auteur en mots entiers, sans tenir compte de la casse ni des accents.
 * La recherche se fait sur une copie de travail (sans caractères invisibles, en NFKC, « (at) » et « [.] » lus
 * « @ » et « . ») ; le texte rendu garde tout le reste tel qu'il a été écrit, sauf les contrôles
 * bidirectionnels, retirés : il s'affiche dans l'ordre où il a été lu.
 * `masques` = nombre de remplacements (présentation refusée dès 1, compteur des messages).
 */
export function masquerCoordonnees(
  texte: string,
  identite?: { prenom: string; nom: string },
): { texte: string; masques: number } {
  let masques = 0;
  const marquer = () => {
    masques++;
    return MARQUE;
  };
  const source = texte.normalize("NFC").replace(/\uE000/gu, "").replace(CONTROLES_BIDI, "");
  let copie = copieDeTravail(source);
  copie = remplacer(copie, AROBASE_DEGUISEE, () => "@");
  copie = remplacer(copie, POINT_DEGUISE, () => ".");
  for (const { motif, garder, sauf } of FAMILLES_COORDONNEES) {
    // Passages mis de côté : neutralisés dans le texte où l'on cherche seulement, la copie les garde tels quels.
    const recherche = sauf ? copie.texte.replace(sauf, (passage) => MIS_DE_COTE.repeat(passage.length)) : copie.texte;
    copie = remplacer(copie, motif, (trouve) => (garder?.(trouve) ? null : marquer()), recherche);
  }

  const parties = identite ? partiesIdentite(identite) : [];
  if (parties.length > 0) {
    // Les plus longues d'abord : « n'guessan » avant « nguessan ».
    const alternatives = parties
      .sort((a, b) => b.length - a.length)
      .map((partie) => partie.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const motif = new RegExp(
      String.raw`(?<![\p{L}\p{M}\p{N}])(?:${alternatives.join("|")})(?![\p{L}\p{M}\p{N}])`,
      "gu",
    );
    // Cherché dans la copie pliée, remplacé aux mêmes positions.
    copie = remplacer(copie, motif, marquer, plier(copie.texte));
  }

  return { texte: texteMasque(source, copie), masques };
}
