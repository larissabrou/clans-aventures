// Tables de la base PostgreSQL, décrites en TypeScript avec Drizzle.
// Après une modification : `npm run db:generate` crée la migration SQL dans /drizzle.
import {
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const horodatage = (nom: string) =>
  timestamp(nom, { withTimezone: true, mode: "date" });

/** Numéros membres CLANS-000001, CLANS-000002… attribués au paiement. */
export const numeroMembreSeq = pgSequence("numero_membre_seq", { startWith: 1 });

/** Clans CLANS, enregistrés depuis l'administration et proposés à l'inscription. */
export const clans = pgTable("clans", {
  id: serial("id").primaryKey(),
  nom: text("nom").notNull().unique(),
  description: text("description"),
  // Un clan inactif n'est plus proposé à l'inscription mais reste sur les cartes existantes.
  actif: boolean("actif").notNull().default(true),
  // Position dans les listes (inscription, admin), réglée par glisser-déposer dans l'admin.
  ordre: integer("ordre").notNull().default(0),
  // Mot d'accueil du clan (« AKWABA »), variable {salutation} des messages de bienvenue.
  salutation: text("salutation"),
  // Lien d'invitation du groupe WhatsApp du clan, variable {lien_whatsapp_clan} des messages de bienvenue.
  lienWhatsapp: text("lien_whatsapp"),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

/** Univers culturels proposés à l'inscription (« Univers que tu souhaites découvrir »), gérés dans l'admin. */
export const universCulturels = pgTable("univers_culturels", {
  id: serial("id").primaryKey(),
  nom: text("nom").notNull().unique(),
  actif: boolean("actif").notNull().default(true),
  ordre: integer("ordre").notNull().default(0),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

/** Actions qui rapportent des étoiles (camping, excursion…), avec leur barème fixé dans l'admin. */
export const typesActions = pgTable("types_actions", {
  id: serial("id").primaryKey(),
  nom: text("nom").notNull(),
  etoiles: integer("etoiles").notNull().default(0),
  // Action attribuée automatiquement par le site : "parrainage" (adhésion payée d'un filleul).
  code: text("code").unique(),
  actif: boolean("actif").notNull().default(true),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

/** Réglages modifiables depuis l'admin (ex. « prix_adhesion »), stockés en texte. */
export const parametres = pgTable("parametres", {
  cle: text("cle").primaryKey(),
  valeur: text("valeur").notNull(),
  modifieLe: horodatage("modifie_le").notNull().defaultNow(),
});

export const statutMembre = pgEnum("statut_membre", [
  "en_attente", // formulaire rempli, paiement pas encore confirmé
  "membre", // adhésion payée
  "suspendu",
]);

export const membres = pgTable(
  "membres",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    numero: text("numero").unique(),
    statut: statutMembre("statut").notNull().default("en_attente"),

    prenom: text("prenom").notNull(),
    nom: text("nom").notNull(),
    email: text("email").notNull(),
    // Numéro WhatsApp international, chiffres uniquement (ex. 2250700000000).
    telephone: text("telephone").notNull(),
    ville: text("ville"),
    trancheAge: text("tranche_age"),

    interets: text("interets").array().notNull().default([]),
    appartenance: text("appartenance"),
    appartenanceAutre: text("appartenance_autre"),
    // Nom de l'univers culturel choisi (conservé tel quel même si l'univers est supprimé ensuite).
    universADecouvrir: text("univers_a_decouvrir"),
    attente: text("attente"),

    // Choisi à l'inscription ou attribué par l'admin ; vide = « À définir ».
    clanId: integer("clan_id").references(() => clans.id, { onDelete: "set null" }),
    parrainId: uuid("parrain_id").references((): AnyPgColumn => membres.id, {
      onDelete: "set null",
    }),
    pinRemis: boolean("pin_remis").notNull().default(false),
    // Empreinte scrypt du mot de passe envoyé par email à l'adhésion (voir lib/mot-de-passe.ts).
    motDePasseHash: text("mot_de_passe_hash"),

    charteAccepteeLe: horodatage("charte_acceptee_le").notNull(),
    adhereLe: horodatage("adhere_le"),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
    modifieLe: horodatage("modifie_le").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("membres_telephone_idx").on(t.telephone), index("membres_email_idx").on(t.email)],
);

export const statutPaiement = pgEnum("statut_paiement", [
  "en_attente",
  "reussi",
  "echoue",
  "annule",
]);

export const paiements = pgTable(
  "paiements",
  {
    // order_id envoyé à la passerelle (CLANS-ADH-…)
    reference: text("reference").primaryKey(),
    membreId: uuid("membre_id")
      .notNull()
      .references(() => membres.id, { onDelete: "cascade" }),
    montant: integer("montant").notNull(),
    devise: text("devise").notNull(),
    operateur: text("operateur").notNull(),
    pays: text("pays").notNull(),
    telephone: text("telephone").notNull(),
    statut: statutPaiement("statut").notNull().default("en_attente"),
    derniereReponse: jsonb("derniere_reponse"),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
    confirmeLe: horodatage("confirme_le"),
  },
  (t) => [index("paiements_membre_idx").on(t.membreId)],
);

/**
 * Types de messages (Information, Événement, Rappel…), créés depuis l'admin.
 * `cle` est stockée dans chaque message ; les 4 types « systeme » sont utilisés par le site
 * (bienvenue, étoiles, parrainage) et ne peuvent pas être supprimés.
 */
export const typesMessages = pgTable("types_messages", {
  cle: text("cle").primaryKey(),
  nom: text("nom").notNull(),
  // Clés de la palette et des icônes définies dans src/lib/apparence-messages.ts.
  couleur: text("couleur").notNull().default("neutre"),
  icone: text("icone").notNull().default("info"),
  systeme: boolean("systeme").notNull().default(false),
  actif: boolean("actif").notNull().default(true),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

// Type d'un message : supprimer un type fait repasser ses messages en « Information ».
const typeDeMessage = () =>
  text("type")
    .notNull()
    .default("info")
    .references(() => typesMessages.cle, { onDelete: "set default", onUpdate: "cascade" });

/** Message envoyé depuis l'admin : une ligne ici, puis un message par destinataire. */
export const envois = pgTable("envois", {
  id: serial("id").primaryKey(),
  titre: text("titre").notNull(),
  contenu: text("contenu").notNull(),
  type: typeDeMessage(),
  // Destinataires, en clair pour l'historique : « Tous les membres », « Clan X », « CLANS-000012 ».
  cible: text("cible").notNull(),
  destinataires: integer("destinataires").notNull().default(0),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

/**
 * Messages reçus par chaque nouveau membre à la confirmation de son adhésion, dans l'ordre choisi.
 * Titre et contenu acceptent des variables ({prenom}, {clan}, {salutation}… : voir lib/messages-bienvenue.ts).
 */
export const messagesBienvenue = pgTable("messages_bienvenue", {
  id: serial("id").primaryKey(),
  titre: text("titre").notNull(),
  contenu: text("contenu").notNull(),
  type: text("type")
    .notNull()
    .default("info")
    .references(() => typesMessages.cle, { onDelete: "set default", onUpdate: "cascade" }),
  ordre: integer("ordre").notNull().default(0),
  actif: boolean("actif").notNull().default(true),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

/**
 * Modèles de messages choisis par l'admin quand il attribue des étoiles à un membre.
 * Mêmes variables que les messages de bienvenue, plus {action}, {etoiles}, {precision} et {solde}.
 */
export const modelesMessages = pgTable("modeles_messages", {
  id: serial("id").primaryKey(),
  titre: text("titre").notNull(),
  contenu: text("contenu").notNull(),
  type: text("type")
    .notNull()
    .default("star")
    .references(() => typesMessages.cle, { onDelete: "set default", onUpdate: "cascade" }),
  actif: boolean("actif").notNull().default(true),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    membreId: uuid("membre_id")
      .notNull()
      .references(() => membres.id, { onDelete: "cascade" }),
    // Envoi de l'admin à l'origine du message (vide pour les messages automatiques du site).
    envoiId: integer("envoi_id").references((): AnyPgColumn => envois.id, { onDelete: "cascade" }),
    titre: text("titre").notNull(),
    contenu: text("contenu").notNull(),
    type: typeDeMessage(),
    lu: boolean("lu").notNull().default(false),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [index("messages_membre_idx").on(t.membreId)],
);

/** Chaque gain ou perte d'étoiles ; le solde est la somme des variations. */
export const mouvementsEtoiles = pgTable(
  "mouvements_etoiles",
  {
    id: serial("id").primaryKey(),
    membreId: uuid("membre_id")
      .notNull()
      .references(() => membres.id, { onDelete: "cascade" }),
    libelle: text("libelle").notNull(),
    variation: integer("variation").notNull(),
    typeActionId: integer("type_action_id").references(() => typesActions.id, {
      onDelete: "set null",
    }),
    // Présence validée à l'origine des étoiles : décocher la présence retire le mouvement.
    participationId: integer("participation_id")
      .unique()
      .references((): AnyPgColumn => participations.id, { onDelete: "cascade" }),
    // Filleul dont l'adhésion a rapporté ces étoiles : une seule fois par filleul.
    filleulId: uuid("filleul_id")
      .unique()
      .references(() => membres.id, { onDelete: "cascade" }),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [index("mouvements_membre_idx").on(t.membreId)],
);

export const evenements = pgTable("evenements", {
  id: serial("id").primaryKey(),
  titre: text("titre").notNull(),
  description: text("description"),
  // Conditions de participation affichées dans « Bon plan » (âge, tenue, matériel, paiement…).
  conditions: text("conditions"),
  // Type d'action : fixe les étoiles gagnées par chaque participant présent.
  typeActionId: integer("type_action_id").references(() => typesActions.id, {
    onDelete: "set null",
  }),
  date: horodatage("date").notNull(),
  lieu: text("lieu"),
  // Prix en FCFA (vide = gratuit) et nombre de places (vide = sans limite).
  prix: integer("prix"),
  places: integer("places"),
  obligatoire: boolean("obligatoire").notNull().default(false),
  // Étoiles retirées en cas d'absence non justifiée à un événement obligatoire.
  penalite: integer("penalite").notNull().default(0),
  // Visible sur la page publique /sorties (et payable par les non-membres) ; sinon réservée aux membres.
  publique: boolean("publique").notNull().default(true),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

/** Octets bruts (PostgreSQL bytea) : le pilote pg les renvoie sous forme de Buffer. */
const octets = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/**
 * Image d'un événement, stockée en base : le disque du conteneur Coolify est effacé à chaque
 * déploiement, la base est conservée. Table séparée : lister les événements ne charge pas les octets.
 */
export const imagesEvenements = pgTable("images_evenements", {
  evenementId: integer("evenement_id")
    .primaryKey()
    .references(() => evenements.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // image/jpeg, image/png ou image/webp
  donnees: octets("donnees").notNull(),
  taille: integer("taille").notNull(),
  // Sert aussi de version dans l'URL de l'image (cache du navigateur).
  modifieLe: horodatage("modifie_le").notNull().defaultNow(),
});

/** Photo de profil d'un membre (stockée en base, servie uniquement au membre et à l'administration). */
export const photosMembres = pgTable("photos_membres", {
  membreId: uuid("membre_id")
    .primaryKey()
    .references(() => membres.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  donnees: octets("donnees").notNull(),
  taille: integer("taille").notNull(),
  // Sert aussi de version dans l'URL de la photo (cache du navigateur).
  modifieLe: horodatage("modifie_le").notNull().defaultNow(),
});

/**
 * Inscriptions aux sorties. Un membre (membre_id) ou un non-membre (membre_id vide, avec ses
 * coordonnées), inscrit par l'admin ou par un paiement en ligne (paiement_reference).
 */
export const participations = pgTable(
  "participations",
  {
    id: serial("id").primaryKey(),
    membreId: uuid("membre_id").references(() => membres.id, { onDelete: "cascade" }),
    evenementId: integer("evenement_id")
      .notNull()
      .references(() => evenements.id, { onDelete: "cascade" }),
    // Coordonnées d'un non-membre (vides pour un membre).
    prenom: text("prenom"),
    nom: text("nom"),
    telephone: text("telephone"),
    email: text("email"),
    paiementReference: text("paiement_reference"),
    present: boolean("present").notNull().default(false),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  // Les membre_id vides ne se gênent pas entre eux : un non-membre peut payer plusieurs places.
  (t) => [uniqueIndex("participations_unique_idx").on(t.membreId, t.evenementId)],
);

/**
 * Paiements des sorties (références CLANS-EVT-…), séparés des paiements d'adhésion.
 * Conservés si la sortie ou le membre est supprimé : titre et date de la sortie y sont recopiés.
 */
export const paiementsSorties = pgTable(
  "paiements_sorties",
  {
    reference: text("reference").primaryKey(),
    evenementId: integer("evenement_id").references(() => evenements.id, { onDelete: "set null" }),
    membreId: uuid("membre_id").references(() => membres.id, { onDelete: "set null" }),
    // Personne inscrite si ce n'est pas un membre.
    prenom: text("prenom"),
    nom: text("nom"),
    telephone: text("telephone"),
    email: text("email"),
    evenementTitre: text("evenement_titre").notNull(),
    evenementDate: horodatage("evenement_date").notNull(),
    montant: integer("montant").notNull(),
    devise: text("devise").notNull(),
    operateur: text("operateur").notNull(),
    pays: text("pays").notNull(),
    telephoneDebite: text("telephone_debite").notNull(),
    statut: statutPaiement("statut").notNull().default("en_attente"),
    derniereReponse: jsonb("derniere_reponse"),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
    confirmeLe: horodatage("confirme_le"),
  },
  (t) => [index("paiements_sorties_evenement_idx").on(t.evenementId, t.statut)],
);

/** Groupes WhatsApp proposés après l'adhésion, selon les univers choisis. */
export const groupesWhatsapp = pgTable("groupes_whatsapp", {
  id: serial("id").primaryKey(),
  nom: text("nom").notNull(),
  lien: text("lien").notNull(),
  // Univers (aventure, rencontres, culture, reseau) ; vide = groupe proposé à tous.
  univers: text("univers"),
  actif: boolean("actif").notNull().default(true),
});

export const sessions = pgTable(
  "sessions",
  {
    // Empreinte SHA-256 du jeton du cookie : le jeton lui-même n'est jamais stocké.
    id: text("id").primaryKey(),
    membreId: uuid("membre_id")
      .notNull()
      .references(() => membres.id, { onDelete: "cascade" }),
    expireLe: horodatage("expire_le").notNull(),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [index("sessions_membre_idx").on(t.membreId)],
);

/** Codes de connexion à usage unique (stockés signés, jamais en clair). */
export const codesConnexion = pgTable(
  "codes_connexion",
  {
    id: serial("id").primaryKey(),
    // Destinataire du code : email pour l'instant, téléphone quand WhatsApp sera branché.
    email: text("email"),
    telephone: text("telephone"),
    empreinte: text("empreinte").notNull(),
    tentatives: integer("tentatives").notNull().default(0),
    expireLe: horodatage("expire_le").notNull(),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [index("codes_telephone_idx").on(t.telephone), index("codes_email_idx").on(t.email)],
);

export const roleAdmin = pgEnum("role_admin", [
  "super_admin", // tout, y compris les administrateurs et les réglages
  "admin", // tout sauf les administrateurs et les réglages
]);

/**
 * Comptes de l'administration, indépendants des membres (connexion sur /admin/connexion).
 * Les emails listés dans ADMIN_EMAILS sont toujours super admins (voir lib/admin.ts).
 */
export const administrateurs = pgTable("administrateurs", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  prenom: text("prenom").notNull(),
  nom: text("nom").notNull().default(""),
  role: roleAdmin("role").notNull().default("admin"),
  motDePasseHash: text("mot_de_passe_hash"),
  actif: boolean("actif").notNull().default(true),
  derniereConnexion: horodatage("derniere_connexion"),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

export const sessionsAdmin = pgTable(
  "sessions_admin",
  {
    // Empreinte SHA-256 du jeton du cookie, comme pour les sessions des membres.
    id: text("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => administrateurs.id, { onDelete: "cascade" }),
    expireLe: horodatage("expire_le").notNull(),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [index("sessions_admin_admin_idx").on(t.adminId)],
);

/**
 * Liste des anciens membres (ont payé hors du site), chargée par l'admin : à l'inscription, un
 * ancien reconnu par son e-mail ou son téléphone devient membre sans paiement. Une ligne sert une fois.
 * Séparée de `membres` : ces lignes n'apparaissent ni dans les statistiques ni dans les envois.
 */
export const ancienMembres = pgTable(
  "anciens_membres",
  {
    id: serial("id").primaryKey(),
    prenom: text("prenom").notNull(),
    nom: text("nom").notNull(),
    email: text("email"), // minuscules
    telephone: text("telephone"), // normalisé (2250707070707)
    numero: text("numero"), // ancien numéro CLANS-000000, conservé à l'inscription
    adhereLe: horodatage("adhere_le"),
    chargeLe: horodatage("charge_le").notNull().defaultNow(),
    // Inscription faite avec cette ligne : quand, par quel membre, reconnu comment, avec quel e-mail.
    utiliseLe: horodatage("utilise_le"),
    membreId: uuid("membre_id").references(() => membres.id, { onDelete: "set null" }),
    reconnuPar: text("reconnu_par"), // "email" | "telephone"
    emailSaisi: text("email_saisi"),
  },
  (t) => [index("anciens_membres_email_idx").on(t.email), index("anciens_membres_telephone_idx").on(t.telephone)],
);

// --- CLOVES : rencontres anonymes (voir docs/superpowers/specs/2026-12-25-cloves-design.md) ---

export const genreCloves = pgEnum("genre_cloves", ["femme", "homme"]);
export const statutEditionCloves = pgEnum("statut_edition_cloves", ["brouillon", "publiee", "archivee"]);
export const statutParticipantCloves = pgEnum("statut_participant_cloves", [
  "en_attente", // demande envoyée, profil pas encore étudié par l'équipe
  "refuse",
  "valide", // profil validé, participation pas encore réglée
  "confirme", // participation payée : identifiant CLV attribué
  "exclu",
  "annule",
]);

/**
 * Éditions CLOVES. Une seule est publiée à la fois (contrôle applicatif) ; ses dates fixent les phases
 * (inscriptions, validation, sélection, échanges, choix final, rendez-vous : voir lib/cloves/regles.ts).
 */
export const clovesEditions = pgTable("cloves_editions", {
  id: serial("id").primaryKey(),
  titre: text("titre").notNull(),
  accroche: text("accroche").notNull(),
  description: text("description"),
  rendezVousLe: horodatage("rendez_vous_le").notNull(),
  // Fin du rendez-vous ; vide = rendez-vous + 6 h.
  finLe: horodatage("fin_le"),
  // Affiché seulement aux participants confirmés.
  lieu: text("lieu"),
  placesFemmes: integer("places_femmes").notNull().default(20),
  placesHommes: integer("places_hommes").notNull().default(20),
  // Âge contrôlé à la date du rendez-vous, bornes comprises.
  ageMin: integer("age_min").notNull().default(25),
  ageMax: integer("age_max").notNull().default(45),
  // Prix en FCFA.
  prixMembre: integer("prix_membre").notNull(),
  prixNonMembre: integer("prix_non_membre").notNull(),
  reglement: text("reglement").notNull(),
  // Nombre maximal de profils sélectionnés par participant.
  selectionsMax: integer("selections_max").notNull().default(5),
  // Début des enregistrements ; vide = dès la publication.
  inscriptionsOuvertesLe: horodatage("inscriptions_ouvertes_le"),
  inscriptionsFermeesLe: horodatage("inscriptions_fermees_le").notNull(),
  selectionOuverteLe: horodatage("selection_ouverte_le").notNull(),
  matchsRevelesLe: horodatage("matchs_reveles_le").notNull(),
  choixFinalOuvertLe: horodatage("choix_final_ouvert_le").notNull(),
  choixFinalFermeLe: horodatage("choix_final_ferme_le").notNull(),
  statut: statutEditionCloves("statut").notNull().default("brouillon"),
  // Relevé des statistiques agrégées, écrit une seule fois par la purge J+90 (vide avant).
  statistiquesFigees: jsonb("statistiques_figees"),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
  modifieLe: horodatage("modifie_le").notNull().defaultNow(),
});

/** Affiche d'une édition, stockée en base comme les images des événements. */
export const imagesEditionsCloves = pgTable("images_editions_cloves", {
  editionId: integer("edition_id")
    .primaryKey()
    .references(() => clovesEditions.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // image/jpeg, image/png ou image/webp
  donnees: octets("donnees").notNull(),
  taille: integer("taille").notNull(),
  // Sert aussi de version dans l'URL de l'image (cache du navigateur).
  modifieLe: horodatage("modifie_le").notNull().defaultNow(),
});

/**
 * Participants d'une édition (membre ou non-membre). L'identité réelle n'est visible que de
 * l'administration ; entre participants, chacun n'est désigné que par son identifiant CLV.
 */
export const clovesParticipants = pgTable(
  "cloves_participants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    editionId: integer("edition_id")
      .notNull()
      .references(() => clovesEditions.id, { onDelete: "cascade" }),
    // Fiche du membre inscrit (ou reconnu au paiement) ; vide pour un non-membre.
    membreId: uuid("membre_id").references(() => membres.id, { onDelete: "set null" }),
    // Fiche membre dont la session a fait l'inscription (Bon plan) : seule cette session membre ouvre l'espace
    // CLOVES sans code. Jamais posée par le rattachement au paiement (même email ou même téléphone) : l'adresse
    // d'une fiche n'est pas vérifiée, une adhésion faite avec l'email d'un autre n'ouvre donc pas son espace.
    inscritParMembreId: uuid("inscrit_par_membre_id").references(() => membres.id, { onDelete: "set null" }),
    prenom: text("prenom").notNull(),
    nom: text("nom").notNull(),
    email: text("email").notNull(), // minuscules
    telephone: text("telephone").notNull(), // normalisé (2250707070707)
    // AAAA-MM-JJ ; effacée par la purge J+90.
    dateNaissance: date("date_naissance", { mode: "string" }),
    genre: genreCloves("genre").notNull(),
    interets: text("interets").array().notNull().default([]),
    presentation: text("presentation"),
    statut: statutParticipantCloves("statut").notNull().default("en_attente"),
    // CLV-027, attribué à la confirmation du paiement.
    identifiant: text("identifiant"),
    motifRefus: text("motif_refus"),
    motifExclusion: text("motif_exclusion"),
    // Coordonnées masquées dans ses messages (signal pour l'administration).
    masquages: integer("masquages").notNull().default(0),
    reglementAccepteLe: horodatage("reglement_accepte_le").notNull(),
    valideLe: horodatage("valide_le"),
    confirmeLe: horodatage("confirme_le"),
    exclureLe: horodatage("exclure_le"),
    annuleLe: horodatage("annule_le"),
    // Dernier email « nouveau message » : au plus un toutes les 6 heures.
    dernierEmailMessageLe: horodatage("dernier_email_message_le"),
    purgeLe: horodatage("purge_le"),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  // Les identifiants vides ne se gênent pas entre eux : l'identifiant n'est attribué qu'au paiement confirmé
  // (et reste après une exclusion ou une annulation).
  (t) => [
    uniqueIndex("cloves_participants_identifiant_idx").on(t.editionId, t.identifiant),
    index("cloves_participants_statut_idx").on(t.editionId, t.statut),
    index("cloves_participants_email_idx").on(t.email),
  ],
);

/** Paiements des participations CLOVES (références CLANS-CLV-…), séparés des sorties et des adhésions. */
export const clovesPaiements = pgTable(
  "cloves_paiements",
  {
    reference: text("reference").primaryKey(),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    editionId: integer("edition_id")
      .notNull()
      .references(() => clovesEditions.id, { onDelete: "cascade" }),
    montant: integer("montant").notNull(),
    // Tarif calculé au lancement du paiement.
    tarif: text("tarif").$type<"membre" | "non_membre">().notNull(),
    devise: text("devise").notNull(),
    operateur: text("operateur").notNull(),
    pays: text("pays").notNull(),
    telephoneDebite: text("telephone_debite").notNull(),
    statut: statutPaiement("statut").notNull().default("en_attente"),
    derniereReponse: jsonb("derniere_reponse"),
    // Paiement reçu sans place à attribuer (complet, déjà réglé…) : remboursé à la main.
    aRembourser: boolean("a_rembourser").notNull().default(false),
    motifRemboursement: text("motif_remboursement"),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
    confirmeLe: horodatage("confirme_le"),
  },
  (t) => [index("cloves_paiements_edition_idx").on(t.editionId, t.statut)],
);

/** « Je choisis ce profil » : une sélection réciproque forme un match (pas de table de matchs). */
export const clovesSelections = pgTable(
  "cloves_selections",
  {
    id: serial("id").primaryKey(),
    editionId: integer("edition_id")
      .notNull()
      .references(() => clovesEditions.id, { onDelete: "cascade" }),
    auteurId: uuid("auteur_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    cibleId: uuid("cible_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("cloves_selections_paire_idx").on(t.auteurId, t.cibleId)],
);

/** Blocages entre participants : la conversation se ferme dans les deux sens. */
export const clovesBlocages = pgTable(
  "cloves_blocages",
  {
    id: serial("id").primaryKey(),
    editionId: integer("edition_id")
      .notNull()
      .references(() => clovesEditions.id, { onDelete: "cascade" }),
    auteurId: uuid("auteur_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    cibleId: uuid("cible_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("cloves_blocages_paire_idx").on(t.auteurId, t.cibleId)],
);

/** Messages entre participants ayant matché ; seul le texte masqué est conservé. */
export const clovesMessages = pgTable(
  "cloves_messages",
  {
    id: serial("id").primaryKey(),
    editionId: integer("edition_id")
      .notNull()
      .references(() => clovesEditions.id, { onDelete: "cascade" }),
    expediteurId: uuid("expediteur_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    destinataireId: uuid("destinataire_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    contenu: text("contenu").notNull(),
    lu: boolean("lu").notNull().default(false),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [index("cloves_messages_conversation_idx").on(t.expediteurId, t.destinataireId, t.creeLe)],
);

/** Signalements d'un participant (ou d'un de ses messages), traités par l'administration. */
export const clovesSignalements = pgTable("cloves_signalements", {
  id: serial("id").primaryKey(),
  editionId: integer("edition_id")
    .notNull()
    .references(() => clovesEditions.id, { onDelete: "cascade" }),
  // Message désigné (vide : la conversation entière est signalée).
  messageId: integer("message_id").references(() => clovesMessages.id, { onDelete: "set null" }),
  auteurId: uuid("auteur_id")
    .notNull()
    .references(() => clovesParticipants.id, { onDelete: "cascade" }),
  cibleId: uuid("cible_id")
    .notNull()
    .references(() => clovesParticipants.id, { onDelete: "cascade" }),
  motif: text("motif").notNull(),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
  traiteLe: horodatage("traite_le"),
  decision: text("decision"), // "exclu" | "classe"
});

/** Choix final de chaque participant (un seul, modifiable jusqu'à la fermeture du choix final). */
export const clovesChoixFinaux = pgTable("cloves_choix_finaux", {
  participantId: uuid("participant_id")
    .primaryKey()
    .references(() => clovesParticipants.id, { onDelete: "cascade" }),
  editionId: integer("edition_id")
    .notNull()
    .references(() => clovesEditions.id, { onDelete: "cascade" }),
  cibleId: uuid("cible_id")
    .notNull()
    .references(() => clovesParticipants.id, { onDelete: "cascade" }),
  modifieLe: horodatage("modifie_le").notNull().defaultNow(),
});

/** Duos (choix finaux réciproques), figés à la fermeture du choix final. */
export const clovesDuos = pgTable(
  "cloves_duos",
  {
    id: serial("id").primaryKey(),
    editionId: integer("edition_id")
      .notNull()
      .references(() => clovesEditions.id, { onDelete: "cascade" }),
    femmeId: uuid("femme_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    hommeId: uuid("homme_id")
      .notNull()
      .references(() => clovesParticipants.id, { onDelete: "cascade" }),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("cloves_duos_femme_idx").on(t.femmeId), uniqueIndex("cloves_duos_homme_idx").on(t.hommeId)],
);

/**
 * Sessions de l'espace CLOVES ouvertes par code email (tout participant, membre ou non ; un membre connecté entre
 * aussi par sa session membre).
 */
export const clovesSessions = pgTable(
  "cloves_sessions",
  {
    // Empreinte SHA-256 du jeton du cookie, comme pour les sessions des membres.
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    expireLe: horodatage("expire_le").notNull(),
    creeLe: horodatage("cree_le").notNull().defaultNow(),
  },
  (t) => [index("cloves_sessions_email_idx").on(t.email)],
);

/** Exclusions prononcées : liste durable, jamais purgée, rappelée à l'admin lors des validations suivantes. */
export const clovesExclusions = pgTable("cloves_exclusions", {
  id: serial("id").primaryKey(),
  editionId: integer("edition_id").references(() => clovesEditions.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  telephone: text("telephone").notNull(),
  motif: text("motif").notNull(),
  creeLe: horodatage("cree_le").notNull().defaultNow(),
});

/** Tâches de phase déjà faites pour une édition (emails, annulations, duos, purge) : une seule fois chacune. */
export const clovesTachesFaites = pgTable(
  "cloves_taches_faites",
  {
    editionId: integer("edition_id")
      .notNull()
      .references(() => clovesEditions.id, { onDelete: "cascade" }),
    cle: text("cle").notNull(),
    faiteLe: horodatage("faite_le").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.editionId, t.cle] })],
);

export type Membre = typeof membres.$inferSelect;
export type Administrateur = typeof administrateurs.$inferSelect;
export type Clan = typeof clans.$inferSelect;
export type TypeAction = typeof typesActions.$inferSelect;
export type Evenement = typeof evenements.$inferSelect;
export type Envoi = typeof envois.$inferSelect;
export type TypeMessage = typeof typesMessages.$inferSelect;
export type MessageBienvenue = typeof messagesBienvenue.$inferSelect;
export type ModeleMessage = typeof modelesMessages.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type GenreCloves = (typeof genreCloves.enumValues)[number];
export type StatutParticipant = (typeof statutParticipantCloves.enumValues)[number];
