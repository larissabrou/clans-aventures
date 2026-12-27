// Participants CLOVES : inscription, validation, refus, annulation, exclusion et listes de l'admin.
import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { aUnCompteAdmin } from "../admin";
import { db, type Transaction } from "../db";
import {
  clovesEditions,
  clovesExclusions,
  clovesParticipants,
  clovesSessions,
  clovesSignalements,
  genreCloves,
  membres,
  type GenreCloves,
  type Membre,
  type StatutParticipant,
} from "../db/schema";
import { programmerNotification } from "../jobs";
import { formaterDateHeure } from "../membres";
import { normaliserTelephone, telephoneValide } from "../telephone";
import { editionPubliee, ErreurCloves } from "./editions";
import { signalerPaiementsARembourser } from "./paiements";
import {
  ageLe,
  DATE_NAISSANCE_INVALIDE,
  finRendezVous,
  FORME_IDENTIFIANT_CLV,
  INTERETS_CLOVES,
  masquerCoordonnees,
  phaseEdition,
  texteSaisi,
  texteVide,
} from "./regles";

export type ParticipantCloves = typeof clovesParticipants.$inferSelect;

// Messages d'erreur en français pour tout ce qui n'a pas de message dédié.
z.config(z.locales.fr());

/**
 * Coordonnée facultative : nettoyée comme tout texte saisi (texteSaisi : sans caractère nul, refusé par
 * PostgreSQL, ni contrôles bidirectionnels, ni espaces autour), et absente si vide ou non envoyée (un membre
 * connecté ne la saisit pas, et FormData.get() renvoie alors null).
 */
const sansVide = (valeur: unknown) =>
  valeur === null ? undefined : typeof valeur === "string" ? texteSaisi(valeur) || undefined : valeur;

const NOMBRE_INTERETS = "Choisis entre 3 et 5 centres d’intérêt.";
const PRESENTATION_VIDE = "Présente-toi en quelques mots.";

/**
 * Formulaire d'inscription (/cloves/inscription). Les coordonnées y sont facultatives : celles d'un membre
 * connecté viennent de sa fiche, celles d'un non-membre sont exigées par inscrireParticipant.
 */
export const demandeInscriptionSchema = z.object({
  prenom: z.preprocess(sansVide, z.string().max(80).optional()),
  nom: z.preprocess(sansVide, z.string().max(80).optional()),
  email: z.preprocess(sansVide, z.email({ error: "Ton adresse email ne semble pas valide." }).max(200).optional()),
  telephone: z.preprocess(sansVide, z.string().max(30).optional()),
  dateNaissance: z.iso.date({ error: DATE_NAISSANCE_INVALIDE }),
  genre: z.enum(genreCloves.enumValues, { error: "Indique si tu es une femme ou un homme." }),
  interets: z
    .array(z.enum(INTERETS_CLOVES, { error: "Choisis tes centres d’intérêt dans la liste." }), {
      error: NOMBRE_INTERETS,
    })
    .min(3, NOMBRE_INTERETS)
    .max(5, NOMBRE_INTERETS)
    .refine((interets) => new Set(interets).size === interets.length, NOMBRE_INTERETS),
  presentation: z
    .string({ error: PRESENTATION_VIDE })
    // Comme un message (texteSaisi) : un retour à la ligne compte pour un caractère, comme dans le compteur du
    // formulaire (le navigateur l'envoie en « \r\n ») ; caractère nul (refusé par PostgreSQL) et contrôles
    // bidirectionnels (un nom écrit à l'envers s'afficherait en clair) retirés, ainsi que les blancs autour.
    .overwrite(texteSaisi)
    // texteSaisi laisse les caractères invisibles (espace sans chasse, braille vide, remplissage hangûl) :
    // une présentation qui n'en contient pas d'autres s'affiche vide.
    .refine((texte) => !texteVide(texte), PRESENTATION_VIDE)
    .max(300, "Ta présentation ne doit pas dépasser 300 caractères."),
  reglementAccepte: z.literal(true, { error: "Tu dois accepter le règlement de CLOVES." }),
});

export type DemandeInscription = z.infer<typeof demandeInscriptionSchema>;

/** Statuts d'une inscription qui ne compte plus : la même personne peut se réinscrire. */
const STATUTS_INACTIFS: ParticipantCloves["statut"][] = ["refuse", "annule"];

/** Coordonnées saisies par un non-membre : toutes exigées, email en minuscules, numéro normalisé. */
function coordonneesNonMembre(demande: DemandeInscription) {
  const { prenom, nom, email, telephone } = demande;
  if (!prenom || !nom || !email || !telephone) {
    throw new ErreurCloves("Indique ton prénom, ton nom, ton email et ton numéro WhatsApp.");
  }
  const chiffres = normaliserTelephone(telephone);
  if (!telephoneValide(chiffres)) throw new ErreurCloves("Ton numéro WhatsApp ne semble pas valide.");
  return { membreId: null, inscritParMembreId: null, prenom, nom, email: email.toLowerCase(), telephone: chiffres };
}

/**
 * Inscription déjà en cours sur l'édition avec cet email ou ce numéro. Le formulaire public ne la distingue pas
 * d'une inscription reçue (inscrireCloves) : sa réponse ne doit pas révéler qu'une autre personne participe.
 */
export class ErreurDoublonCloves extends ErreurCloves {}

/**
 * Inscrit une personne sur l'édition publiée, en attente de validation par l'équipe, puis lui écrit.
 * Un membre connecté s'inscrit avec les coordonnées de sa fiche ; un non-membre avec celles qu'il saisit.
 * Lève ErreurCloves (message affichable) si l'inscription n'est pas possible.
 */
export async function inscrireParticipant(
  demande: DemandeInscription,
  membre: Membre | null,
): Promise<{ participantId: string }> {
  const edition = await editionPubliee();
  if (!edition || phaseEdition(edition, new Date()) !== "inscriptions") {
    throw new ErreurCloves("Les inscriptions à CLOVES sont fermées.");
  }

  // Le numéro d'une fiche est déjà normalisé (indicatif du pays d'adhésion compris) : repris tel quel.
  // `inscritParMembreId` : inscription faite par la session de ce membre, qui seule ouvrira son espace sans code
  // (participantConnecte) ; un non-membre, même rattaché plus tard à une fiche, y entre par le code email.
  const personne = membre
    ? {
        membreId: membre.id,
        inscritParMembreId: membre.id,
        prenom: membre.prenom,
        nom: membre.nom,
        email: membre.email.toLowerCase(),
        telephone: membre.telephone,
      }
    : coordonneesNonMembre(demande);

  // L'admin voit les fiches à la validation : sa participation romprait l'anonymat des autres (spec 5.11).
  // Un compte désactivé compte aussi : il peut être réactivé à tout moment.
  if (await aUnCompteAdmin(personne.email, { memeDesactive: true })) {
    throw new ErreurCloves(
      "Cette adresse email appartient à un compte d’administration CLANS : elle ne peut pas participer à CLOVES.",
    );
  }

  if (!membre) {
    // Un membre qui passe par le formulaire public doit se connecter (tarif membre, fiche rattachée).
    const [dejaMembre] = await db
      .select({ id: membres.id })
      .from(membres)
      .where(
        and(
          eq(membres.statut, "membre"),
          or(eq(membres.telephone, personne.telephone), sql`lower(${membres.email}) = ${personne.email}`),
        ),
      )
      .limit(1);
    if (dejaMembre) {
      throw new ErreurCloves(
        "Tu es déjà membre CLANS : connecte-toi à ton espace membre pour t’inscrire au tarif membre.",
      );
    }
  }

  const age = ageLe(demande.dateNaissance, edition.rendezVousLe);
  if (age < edition.ageMin || age > edition.ageMax) {
    throw new ErreurCloves(
      `Cette édition est ouverte aux personnes de ${edition.ageMin} à ${edition.ageMax} ans le jour du rendez-vous.`,
    );
  }

  // La présentation est lue par les autres participants : rien qui permette de joindre ou d'identifier son auteur.
  // Contrôlée et enregistrée telle que texteSaisi la rend (déjà fait par demandeInscriptionSchema ; refait ici
  // pour un appel direct) : le masquage lit le texte qui sera affiché.
  const presentation = texteSaisi(demande.presentation);
  if (texteVide(presentation)) throw new ErreurCloves(PRESENTATION_VIDE);
  if (masquerCoordonnees(presentation, { prenom: personne.prenom, nom: personne.nom }).masques > 0) {
    throw new ErreurCloves(
      "Ta présentation ne doit contenir ni numéro, ni email, ni lien, ni pseudo, ni ton prénom ou ton nom : ton anonymat en dépend.",
    );
  }

  const participantId = await db.transaction(async (tx) => {
    // Verrou sur l'édition : deux envois simultanés (double clic) cherchent le doublon l'un après l'autre.
    // Elle est relue sous ce verrou : archivée entre-temps (une autre a été publiée), elle ne prend plus
    // d'inscription, qui ne pourrait plus être ni validée ni payée.
    const [verrouillee] = await tx
      .select()
      .from(clovesEditions)
      .where(eq(clovesEditions.id, edition.id))
      .for("update");
    if (!verrouillee || phaseEdition(verrouillee, new Date()) !== "inscriptions") {
      throw new ErreurCloves("Les inscriptions à CLOVES sont fermées.");
    }

    const [doublon] = await tx
      .select({ id: clovesParticipants.id })
      .from(clovesParticipants)
      .where(
        and(
          eq(clovesParticipants.editionId, edition.id),
          notInArray(clovesParticipants.statut, STATUTS_INACTIFS),
          or(eq(clovesParticipants.email, personne.email), eq(clovesParticipants.telephone, personne.telephone)),
        ),
      )
      .limit(1);
    if (doublon) {
      throw new ErreurDoublonCloves("Une inscription est déjà en cours pour cette édition avec cet email ou ce numéro.");
    }

    const [inscrit] = await tx
      .insert(clovesParticipants)
      .values({
        editionId: edition.id,
        ...personne,
        dateNaissance: demande.dateNaissance,
        genre: demande.genre,
        interets: demande.interets,
        presentation,
        statut: "en_attente",
        reglementAccepteLe: new Date(),
      })
      .returning({ id: clovesParticipants.id });
    return inscrit.id;
  });

  try {
    await programmerNotification({
      modele: "cloves-inscription",
      email: personne.email,
      prenom: personne.prenom,
      titre: edition.titre,
    });
  } catch (erreur) {
    // L'inscription est enregistrée : un email non programmé ne doit pas la faire échouer.
    console.error("CLOVES : email « inscription reçue » non programmé", { participantId, erreur });
  }
  return { participantId };
}

/**
 * `email` participe à une édition dont le rendez-vous n'est pas fini : inscription ni refusée ni annulée,
 * faite sous cette adresse ou rattachée à la fiche membre qui la porte (sa session membre ouvre aussi
 * l'espace CLOVES). Sens inverse du refus à l'inscription (spec 5.11) : un compte d'administration lui est
 * refusé (creerAdministrateur), sinon il verrait l'identité et la présentation des inscrits dans l'admin, et
 * les mêmes présentations sous leur CLV dans son espace. Toute édition compte, même archivée.
 */
export async function participeACloves(email: string): Promise<boolean> {
  const adresse = email.trim().toLowerCase();
  const editions = await db
    .select({ rendezVousLe: clovesEditions.rendezVousLe, finLe: clovesEditions.finLe })
    .from(clovesParticipants)
    .innerJoin(clovesEditions, eq(clovesEditions.id, clovesParticipants.editionId))
    .where(
      and(
        notInArray(clovesParticipants.statut, STATUTS_INACTIFS),
        or(
          eq(clovesParticipants.email, adresse),
          inArray(
            clovesParticipants.membreId,
            db.select({ id: membres.id }).from(membres).where(sql`lower(${membres.email}) = ${adresse}`),
          ),
        ),
      ),
    );
  const maintenant = Date.now();
  return editions.some((edition) => finRendezVous(edition).getTime() > maintenant);
}

// ---------- Décisions de l'équipe (admin) ----------

/** Statuts d'une inscription que l'équipe peut encore annuler. */
const STATUTS_ANNULABLES: StatutParticipant[] = ["en_attente", "valide", "confirme"];

/** Inscription sur laquelle l'équipe décide, avec le titre de son édition. */
async function inscriptionLue(participantId: string) {
  const [inscription] = await db
    .select({
      statut: clovesParticipants.statut,
      email: clovesParticipants.email,
      prenom: clovesParticipants.prenom,
      editionId: clovesParticipants.editionId,
      titre: clovesEditions.titre,
    })
    .from(clovesParticipants)
    .innerJoin(clovesEditions, eq(clovesEditions.id, clovesParticipants.editionId))
    .where(eq(clovesParticipants.id, participantId))
    .limit(1);
  if (!inscription) throw new ErreurCloves("Cette inscription n’existe plus.");
  return inscription;
}

const INSCRIPTION_CHANGEE = "Cette inscription vient de changer : recharge la page pour voir son nouvel état.";

/**
 * Enregistre la décision seulement si le statut est encore celui qui a été lu : deux décisions simultanées
 * (double clic, paiement confirmé entre-temps) ne s'écrasent pas, et un seul email part.
 */
async function changerStatut(
  participantId: string,
  statutLu: StatutParticipant,
  changements: Partial<typeof clovesParticipants.$inferInsert>,
  executant: Pick<Transaction, "update"> = db,
) {
  const [modifiee] = await executant
    .update(clovesParticipants)
    .set(changements)
    .where(and(eq(clovesParticipants.id, participantId), eq(clovesParticipants.statut, statutLu)))
    .returning({ id: clovesParticipants.id });
  if (!modifiee) throw new ErreurCloves(INSCRIPTION_CHANGEE);
}

/**
 * Valide une inscription en attente et envoie à la personne le lien pour régler sa participation.
 * Possible jusqu'à l'ouverture de la sélection (exclue, spec 5.11), et sur l'édition publiée seulement : après,
 * les inscriptions non payées sont annulées, et une édition archivée ou en brouillon n'accepte aucun paiement
 * (l'email promettrait un règlement que le site refuse).
 */
export async function validerParticipant(participantId: string): Promise<void> {
  const inscription = await inscriptionLue(participantId);
  if (inscription.statut !== "en_attente") {
    throw new ErreurCloves("Seule une inscription en attente peut être validée.");
  }
  // Limite de paiement (ouverture de la sélection), reprise dans l'email.
  const limitePaiement = await db.transaction(async (tx) => {
    // Édition relue sous verrou partagé : une publication ou un archivage qui l'archiverait (publierEdition et
    // archiverEdition la verrouillent avant de chercher ses inscriptions en cours) passe entièrement avant ou
    // après cette validation.
    const [edition] = await tx
      .select({ statut: clovesEditions.statut, selectionOuverteLe: clovesEditions.selectionOuverteLe })
      .from(clovesEditions)
      .where(eq(clovesEditions.id, inscription.editionId))
      .for("share");
    if (edition?.statut !== "publiee") {
      throw new ErreurCloves("Cette édition n’est plus publiée : il n’est plus possible de valider une inscription.");
    }
    const maintenant = new Date();
    if (maintenant.getTime() >= edition.selectionOuverteLe.getTime()) {
      throw new ErreurCloves("La sélection a commencé : il n’est plus possible de valider une inscription.");
    }
    // Écriture conditionnée à l'état lu : inscription encore en attente (deux décisions simultanées ne
    // s'écrasent pas), édition encore publiée et sélection pas encore ouverte.
    const [validee] = await tx
      .update(clovesParticipants)
      .set({ statut: "valide", valideLe: maintenant })
      .where(
        and(
          eq(clovesParticipants.id, participantId),
          eq(clovesParticipants.statut, "en_attente"),
          inArray(
            clovesParticipants.editionId,
            tx
              .select({ id: clovesEditions.id })
              .from(clovesEditions)
              .where(and(eq(clovesEditions.statut, "publiee"), gt(clovesEditions.selectionOuverteLe, maintenant))),
          ),
        ),
      )
      .returning({ id: clovesParticipants.id });
    if (!validee) throw new ErreurCloves(INSCRIPTION_CHANGEE);
    return edition.selectionOuverteLe;
  });

  try {
    await programmerNotification({
      modele: "cloves-valide",
      email: inscription.email,
      prenom: inscription.prenom,
      titre: inscription.titre,
      dateLimite: formaterDateHeure(limitePaiement),
    });
  } catch (erreur) {
    // La validation est enregistrée : un email non programmé ne doit pas la faire échouer.
    console.error("CLOVES : email « profil validé » non programmé", { participantId, erreur });
  }
}

/**
 * Refuse une inscription en attente ; le motif (facultatif) est repris dans l'email à la personne, enregistré
 * comme celui d'une exclusion (texteSaisi) : un motif qui s'affiche vide n'en est pas un.
 */
export async function refuserParticipant(participantId: string, motif: string | null): Promise<void> {
  const inscription = await inscriptionLue(participantId);
  if (inscription.statut !== "en_attente") {
    throw new ErreurCloves("Seule une inscription en attente peut être refusée.");
  }
  const saisi = motif === null ? "" : texteSaisi(motif);
  const motifRefus = texteVide(saisi) ? null : saisi;
  await changerStatut(participantId, "en_attente", { statut: "refuse", motifRefus });

  try {
    await programmerNotification({
      modele: "cloves-refuse",
      email: inscription.email,
      prenom: inscription.prenom,
      titre: inscription.titre,
      motif: motifRefus,
    });
  } catch (erreur) {
    // Le refus est enregistré : un email non programmé ne doit pas le faire échouer.
    console.error("CLOVES : email « inscription non retenue » non programmé", { participantId, erreur });
  }
}

/**
 * Annule une inscription en attente, validée ou payée, sans email. Une place payée se rembourse à la main :
 * son paiement est signalé à rembourser (rubrique Gestion des paiements), dans la même transaction.
 */
export async function annulerParticipant(participantId: string): Promise<void> {
  const inscription = await inscriptionLue(participantId);
  if (!STATUTS_ANNULABLES.includes(inscription.statut)) {
    throw new ErreurCloves("Cette inscription ne peut plus être annulée.");
  }
  await db.transaction(async (tx) => {
    await changerStatut(participantId, inscription.statut, { statut: "annule", annuleLe: new Date() }, tx);
    await signalerPaiementsARembourser(tx, participantId);
  });
}

const SEUL_CONFIRME_EXCLU = "Seul un participant confirmé peut être exclu.";

/**
 * Exclut un participant confirmé, désigné par son identifiant CLV depuis un signalement : l'admin ne voit
 * pas son identité (spec 5.11). Ses sessions CLOVES sont fermées, ses conversations passent en lecture seule
 * pour les autres (« Ce participant a quitté l’expérience. ») et les signalements en attente contre lui sont
 * traités. L'exclusion est gardée (email, téléphone, motif), sans limite de durée, pour avertir l'admin
 * d'une inscription à une autre édition. Le remboursement éventuel se fait à la main : comme pour une
 * annulation, ses paiements réussis sont signalés à rembourser (rubrique Gestion des paiements), dans la même
 * transaction. Motif enregistré comme celui d'un signalement (texteSaisi). Lève ErreurCloves.
 */
export async function exclureParIdentifiant(editionId: number, identifiant: string, motif: string): Promise<void> {
  const motifExclusion = texteSaisi(motif);
  if (texteVide(motifExclusion)) throw new ErreurCloves("Indique le motif de l’exclusion.");
  // Une valeur qui n'a pas la forme d'un CLV ne désigne personne : refusée sans requête.
  if (!FORME_IDENTIFIANT_CLV.test(identifiant)) throw new ErreurCloves("Participant introuvable.");

  // Cherché dans cette édition seulement : le même CLV-… d'une autre édition n'est jamais visé.
  const [participant] = await db
    .select({ id: clovesParticipants.id, statut: clovesParticipants.statut })
    .from(clovesParticipants)
    .where(and(eq(clovesParticipants.editionId, editionId), eq(clovesParticipants.identifiant, identifiant)))
    .limit(1);
  if (!participant) throw new ErreurCloves("Participant introuvable.");
  if (participant.statut !== "confirme") throw new ErreurCloves(SEUL_CONFIRME_EXCLU);

  await db.transaction(async (tx) => {
    const maintenant = new Date();
    // Écriture conditionnée au statut lu : deux exclusions simultanées (double clic) ou une annulation
    // entre-temps ne gardent qu'une décision, et une seule ligne d'exclusion.
    const [exclu] = await tx
      .update(clovesParticipants)
      .set({ statut: "exclu", motifExclusion, exclureLe: maintenant })
      .where(and(eq(clovesParticipants.id, participant.id), eq(clovesParticipants.statut, "confirme")))
      .returning({ email: clovesParticipants.email, telephone: clovesParticipants.telephone });
    if (!exclu) throw new ErreurCloves(SEUL_CONFIRME_EXCLU);

    // Sessions CLOVES ouvertes par le code envoyé à son adresse : fermées sur tous ses appareils.
    await tx.delete(clovesSessions).where(eq(clovesSessions.email, exclu.email));
    await tx
      .insert(clovesExclusions)
      .values({ editionId, email: exclu.email, telephone: exclu.telephone, motif: motifExclusion });
    await tx
      .update(clovesSignalements)
      .set({ traiteLe: maintenant, decision: "exclu" })
      .where(
        and(
          eq(clovesSignalements.editionId, editionId),
          eq(clovesSignalements.cibleId, participant.id),
          isNull(clovesSignalements.traiteLe),
        ),
      );
    await signalerPaiementsARembourser(tx, participant.id);
  });
}

/** Ligne de la rubrique Inscriptions de l'admin : l'identité réelle, jamais l'identifiant CLV (spec 5.11). */
export type LigneInscriptionAdmin = Pick<
  ParticipantCloves,
  | "id"
  | "membreId"
  | "prenom"
  | "nom"
  | "email"
  | "telephone"
  | "genre"
  | "interets"
  | "presentation"
  | "statut"
  | "motifRefus"
  | "creeLe"
  | "valideLe"
> & {
  /** Âge au jour du rendez-vous ; inconnu une fois la date de naissance purgée. */
  age: number | null;
  /**
   * Exclusion la plus récente prononcée dans une autre édition (ou dont l'édition a été supprimée) sous le
   * même email ou le même téléphone, rappelée avant la validation (spec 5.11) ; `le` : date de l'exclusion.
   * Celle de cette édition n'y figure pas : son statut « Exclu » est déjà affiché.
   */
  exclusion: { motif: string; le: Date } | null;
};

/**
 * Inscriptions d'une édition, dans l'ordre d'arrivée, filtrées par statut et par genre, avec les exclusions
 * d'autres éditions sous leur email ou leur téléphone. Colonnes choisies une à une : l'identifiant CLV n'est
 * jamais lu ici (cloisonnement de l'admin, spec 5.11).
 */
export async function listeInscriptions(
  editionId: number,
  filtre: { statut?: StatutParticipant; genre?: GenreCloves },
): Promise<LigneInscriptionAdmin[]> {
  const lignes = await db
    .select({
      id: clovesParticipants.id,
      membreId: clovesParticipants.membreId,
      prenom: clovesParticipants.prenom,
      nom: clovesParticipants.nom,
      email: clovesParticipants.email,
      telephone: clovesParticipants.telephone,
      genre: clovesParticipants.genre,
      interets: clovesParticipants.interets,
      presentation: clovesParticipants.presentation,
      statut: clovesParticipants.statut,
      motifRefus: clovesParticipants.motifRefus,
      creeLe: clovesParticipants.creeLe,
      valideLe: clovesParticipants.valideLe,
      dateNaissance: clovesParticipants.dateNaissance,
      rendezVousLe: clovesEditions.rendezVousLe,
    })
    .from(clovesParticipants)
    .innerJoin(clovesEditions, eq(clovesEditions.id, clovesParticipants.editionId))
    .where(
      and(
        eq(clovesParticipants.editionId, editionId),
        filtre.statut ? eq(clovesParticipants.statut, filtre.statut) : undefined,
        filtre.genre ? eq(clovesParticipants.genre, filtre.genre) : undefined,
      ),
    )
    .orderBy(asc(clovesParticipants.creeLe), asc(clovesParticipants.id));

  // Une seule requête pour toute la liste, la plus récente d'abord : chaque ligne garde la première qui
  // la concerne. Une personne exclue revient souvent sous une autre adresse avec le même numéro.
  const exclusions =
    lignes.length === 0
      ? []
      : await db
          .select({
            email: clovesExclusions.email,
            telephone: clovesExclusions.telephone,
            motif: clovesExclusions.motif,
            le: clovesExclusions.creeLe,
          })
          .from(clovesExclusions)
          .where(
            and(
              or(
                inArray(clovesExclusions.email, [...new Set(lignes.map((ligne) => ligne.email))]),
                inArray(clovesExclusions.telephone, [...new Set(lignes.map((ligne) => ligne.telephone))]),
              ),
              or(isNull(clovesExclusions.editionId), ne(clovesExclusions.editionId, editionId)),
            ),
          )
          .orderBy(desc(clovesExclusions.creeLe), desc(clovesExclusions.id));

  return lignes.map(({ dateNaissance, rendezVousLe, ...ligne }) => {
    const exclusion = exclusions.find((e) => e.email === ligne.email || e.telephone === ligne.telephone);
    return {
      ...ligne,
      age: dateNaissance ? ageLe(dateNaissance, rendezVousLe) : null,
      exclusion: exclusion ? { motif: exclusion.motif, le: exclusion.le } : null,
    };
  });
}
