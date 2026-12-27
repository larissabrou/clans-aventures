// Paiements CLOVES (références CLANS-CLV-…) : tarif, lancement depuis l'espace participant, confirmation
// (identifiant CLV, email, Meta) et suivi des paiements en attente.
import "server-only";
import { randomInt } from "node:crypto";
import { and, count, desc, eq, exists, isNotNull, isNull, notExists, notInArray, or, sql } from "drizzle-orm";
import { db, type Transaction } from "../db";
import {
  clovesEditions,
  clovesPaiements,
  clovesParticipants,
  clovesTachesFaites,
  membres,
  type GenreCloves,
} from "../db/schema";
import { programmerNotification } from "../jobs";
import { formaterDateHeure } from "../membres";
import { signalerAMeta } from "../meta-conversions";
import { DEVISE, MONTANT_MINIMUM } from "../paiement/gateway";
import { DELAI_RESERVATION_MINUTES } from "../sorties";
import { editionParId, ErreurCloves, type EditionCloves } from "./editions";
import type { ParticipantCloves } from "./participants";
import { formaterIdentifiant, IDENTIFIANTS_MAX, phaseEdition } from "./regles";

export { PREFIXE_REFERENCE_CLOVES } from "../paiement/gateway";

type TarifCloves = "membre" | "non_membre";

/** Paiements encore en attente depuis moins de DELAI_RESERVATION_MINUTES (même délai que les sorties). */
const enAttenteRecent = sql`${clovesPaiements.statut} = 'en_attente' and ${clovesPaiements.creeLe} > now() - make_interval(mins => ${DELAI_RESERVATION_MINUTES})`;

/**
 * Paiements encore en attente et encore relus auprès de la passerelle (moins de 24 h : relecture automatique,
 * paiementsClovesEnAttente) : leur issue peut encore arriver (webhook tardif, relecture).
 */
const enAttenteRelu = sql`${clovesPaiements.statut} = 'en_attente' and ${clovesPaiements.creeLe} > now() - interval '24 hours'`;

/**
 * Tarif du participant, calculé au lancement du paiement (spec 5.11) : tarif membre si sa fiche rattachée,
 * son email ou son téléphone correspond à ce moment à un membre actif (un membre suspendu paie le tarif
 * non-membre). `membreId` : la fiche à rattacher au participant, sa fiche déjà rattachée d'abord.
 */
export async function tarifPour(
  participant: ParticipantCloves,
): Promise<{ tarif: TarifCloves; montant: number; membreId: string | null }> {
  const [edition, trouves] = await Promise.all([
    editionParId(participant.editionId),
    db
      .select({ id: membres.id })
      .from(membres)
      .where(
        and(
          eq(membres.statut, "membre"),
          or(
            participant.membreId ? eq(membres.id, participant.membreId) : undefined,
            sql`lower(${membres.email}) = ${participant.email.toLowerCase()}`,
            eq(membres.telephone, participant.telephone),
          ),
        ),
      ),
  ]);
  if (!edition) throw new ErreurCloves("Cette édition n’existe plus.");

  const membre = trouves.find((m) => m.id === participant.membreId) ?? trouves[0];
  return membre
    ? { tarif: "membre", montant: edition.prixMembre, membreId: membre.id }
    : { tarif: "non_membre", montant: edition.prixNonMembre, membreId: null };
}

/**
 * Places prises dans un genre, lues dans la transaction qui verrouille l'édition : même règle que
 * placesRestantes (editions.ts) tant que les paiements sont ouverts, participants confirmés ou dont un paiement
 * est en attente depuis moins de DELAI_RESERVATION_MINUTES, sauf s'ils ont été annulés, refusés ou exclus
 * entre-temps.
 */
async function placesPrises(tx: Transaction, editionId: number, genre: GenreCloves): Promise<number> {
  // Un participant ne compte qu'une fois, même avec plusieurs paiements lancés.
  const [{ nombre }] = await tx
    .select({ nombre: count() })
    .from(clovesParticipants)
    .where(
      and(
        eq(clovesParticipants.editionId, editionId),
        eq(clovesParticipants.genre, genre),
        or(eq(clovesParticipants.statut, "confirme"), reserveParUnPaiement(tx)),
      ),
    );
  return nombre;
}

/** Participant encore en lice dont un paiement est en attente depuis moins de DELAI_RESERVATION_MINUTES. */
function reserveParUnPaiement(tx: Transaction) {
  const paiementEnAttente = tx
    .select({ un: sql`1` })
    .from(clovesPaiements)
    .where(and(eq(clovesPaiements.participantId, clovesParticipants.id), enAttenteRecent));
  return and(notInArray(clovesParticipants.statut, ["annule", "refuse", "exclu"]), exists(paiementEnAttente));
}

/**
 * Numéros CLV de l'édition déjà pris ou promis, lus sous le verrou de l'édition : identifiants attribués (un
 * exclu ou un annulé garde le sien) et participants sans identifiant dont un paiement réserve la place.
 */
async function identifiantsReserves(tx: Transaction, editionId: number): Promise<number> {
  const [{ nombre }] = await tx
    .select({ nombre: count() })
    .from(clovesParticipants)
    .where(
      and(
        eq(clovesParticipants.editionId, editionId),
        or(isNotNull(clovesParticipants.identifiant), reserveParUnPaiement(tx)),
      ),
    );
  return nombre;
}

/**
 * Vérifie que le participant peut régler sa place puis enregistre le paiement « en attente » au tarif du
 * moment ; un membre reconnu à cette occasion est rattaché à sa fiche. Lève ErreurCloves (message
 * affichable) si le paiement ne peut pas être lancé.
 */
export async function enregistrerPaiementCloves(
  participantId: string,
  paiement: { reference: string; operateur: string; pays: string; telephoneDebite: string },
): Promise<{ montant: number; tarif: TarifCloves }> {
  // Lus avant la transaction : une lecture par `db` pendant la transaction attendrait sa fin (PGlite,
  // une seule connexion). Tout ce qui décide du paiement est relu ensuite sous le verrou de l'édition.
  const [lu] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, participantId)).limit(1);
  if (!lu) throw new ErreurCloves("Inscription introuvable.");
  const { tarif, membreId } = await tarifPour(lu);

  return db.transaction(async (tx) => {
    // Verrou sur l'édition : deux paiements simultanés comptent les places l'un après l'autre, et une
    // confirmation (qui la verrouille aussi) passe entièrement avant ou après. L'ouverture de la sélection
    // est jugée à l'horloge de la base : dans la transaction, now() est l'heure qu'aura le `creeLe` du
    // paiement, donc un paiement accepté a toujours creeLe < selectionOuverteLe (« lancé avant l'ouverture »
    // à sa confirmation, spec 5.11), même si l'horloge du serveur est décalée. FOR NO KEY UPDATE, comme à la
    // confirmation : sérialise lancements et confirmations sans bloquer les clés étrangères vers l'édition.
    const [verrouillee] = await tx
      .select({
        edition: clovesEditions,
        selectionOuverte: sql<boolean>`${clovesEditions.selectionOuverteLe} <= now()`,
      })
      .from(clovesEditions)
      .where(eq(clovesEditions.id, lu.editionId))
      .for("no key update")
      .limit(1);
    const edition = verrouillee?.edition;
    const [participant] = await tx
      .select()
      .from(clovesParticipants)
      .where(eq(clovesParticipants.id, participantId))
      .limit(1);
    if (!participant) throw new ErreurCloves("Inscription introuvable.");

    if (participant.statut === "en_attente") {
      throw new ErreurCloves("Ton profil doit d’abord être validé par l’équipe.");
    }
    if (participant.statut === "confirme") throw new ErreurCloves("Ta participation est déjà confirmée.");
    if (participant.statut !== "valide") throw new ErreurCloves("Cette inscription ne peut plus être réglée.");

    // Lancement possible jusqu'à l'ouverture de la sélection, exclue (spec 5.11).
    if (!edition || edition.statut !== "publiee" || verrouillee.selectionOuverte) {
      throw new ErreurCloves("Les paiements sont clos pour cette édition.");
    }

    // Un seul paiement en cours à la fois : une place n'est réservée qu'une fois par participant.
    const [enCours] = await tx
      .select({ reference: clovesPaiements.reference })
      .from(clovesPaiements)
      .where(and(eq(clovesPaiements.participantId, participantId), enAttenteRecent))
      .limit(1);
    if (enCours) {
      throw new ErreurCloves("Un paiement est déjà en cours : valide-le sur ton téléphone ou attends quelques minutes.");
    }

    // « Complet » par genre (spec 5.3) : refusé avant d'être lancé.
    const femme = participant.genre === "femme";
    const places = femme ? edition.placesFemmes : edition.placesHommes;
    if (places - (await placesPrises(tx, edition.id, participant.genre)) <= 0) {
      throw new ErreurCloves(femme ? "Complet pour les femmes." : "Complet pour les hommes.");
    }
    // Une place payée reçoit un identifiant CLV parmi 999 : sans numéro libre pour elle, l'argent serait reçu
    // sans place à attribuer. Refusé avant d'être lancé.
    if ((await identifiantsReserves(tx, edition.id)) >= IDENTIFIANTS_MAX) {
      throw new ErreurCloves("Cette édition est complète.");
    }

    // Prix lus sur l'édition verrouillée : une modification des tarifs par l'admin ne se glisse pas entre
    // la lecture et l'enregistrement.
    const montant = tarif === "membre" ? edition.prixMembre : edition.prixNonMembre;
    // La passerelle refuse les petits montants. Le prix a été contrôlé à l'enregistrement de l'édition, mais
    // le minimum (PAYMENT_GATEWAY_MIN_AMOUNT) a pu être relevé depuis : aucun paiement lancé en dessous.
    if (montant < MONTANT_MINIMUM) {
      throw new ErreurCloves(
        "Le paiement en ligne n’est pas possible pour ce montant : contacte l’équipe CLANS sur WhatsApp pour régler ta participation.",
      );
    }
    await tx.insert(clovesPaiements).values({
      reference: paiement.reference,
      participantId,
      editionId: edition.id,
      montant,
      tarif,
      devise: DEVISE,
      operateur: paiement.operateur,
      pays: paiement.pays,
      telephoneDebite: paiement.telephoneDebite,
    });
    if (membreId) {
      await tx.update(clovesParticipants).set({ membreId }).where(eq(clovesParticipants.id, participantId));
    }

    return { montant, tarif };
  });
}

/**
 * Référence du paiement en attente depuis moins de DELAI_RESERVATION_MINUTES (le plus récent), pour reprendre
 * son suivi quand la page est rechargée (retour de l'appli Mobile Money) ; null sinon.
 */
export async function paiementEnCours(participantId: string): Promise<string | null> {
  const [enCours] = await db
    .select({ reference: clovesPaiements.reference })
    .from(clovesPaiements)
    .where(and(eq(clovesPaiements.participantId, participantId), enAttenteRecent))
    .orderBy(desc(clovesPaiements.creeLe))
    .limit(1);
  return enCours?.reference ?? null;
}

/** Vrai si ce paiement a été lancé par ce participant (relecture du suivi : rien sur le paiement d'un autre). */
export async function paiementAppartientA(reference: string, participantId: string): Promise<boolean> {
  const [paiement] = await db
    .select({ reference: clovesPaiements.reference })
    .from(clovesPaiements)
    .where(and(eq(clovesPaiements.reference, reference), eq(clovesPaiements.participantId, participantId)))
    .limit(1);
  return paiement !== undefined;
}

export type ConfirmationCloves =
  | { resultat: "confirme" | "deja_confirme"; participantId: string }
  // Argent reçu sans place à attribuer : à rembourser à la main par l'équipe (journalisé en erreur).
  | { resultat: "a_rembourser"; participantId: string }
  | { resultat: "introuvable" | "montant_incorrect" };

/** Motifs affichés à l'équipe sur un paiement à rembourser (rubrique Gestion des paiements). */
export type MotifRemboursement =
  | "Complet pour les femmes"
  | "Complet pour les hommes"
  | "Plus aucun identifiant libre"
  | "Participant exclu ou annulé"
  | "Participation déjà réglée";

/** Clé de la tâche périodique (taches.ts) qui annule les inscriptions non réglées à l'ouverture de la sélection. */
export const CLE_ANNULATION_NON_PAYES = "annulation_non_payes";
/** Clé de la tâche périodique (taches.ts) qui envoie aux confirmés l'email « la sélection des profils est ouverte ». */
const CLE_EMAIL_SELECTION = "email_selection";

/**
 * Paiement réussi : la participation est confirmée et reçoit un identifiant CLV tiré au hasard parmi les
 * numéros libres de l'édition. Idempotent (comme confirmerPaiementSortie) : le webhook, la relecture du
 * suivi et la relecture automatique peuvent l'appeler. `montantRecu` (si la passerelle l'indique) doit
 * couvrir le montant enregistré. Un paiement reçu sans place à attribuer (complet, plus aucun identifiant
 * libre, participant exclu ou annulé, place déjà réglée) est marqué à rembourser : ni identifiant, ni email,
 * ni Meta.
 */
export async function confirmerPaiementCloves(reference: string, montantRecu?: number): Promise<ConfirmationCloves> {
  const confirmation = await db.transaction(async (tx) => {
    const [paiement] = await tx
      .select()
      .from(clovesPaiements)
      .where(eq(clovesPaiements.reference, reference))
      .for("update")
      .limit(1);

    if (!paiement) return { resultat: "introuvable" } as const;
    if (paiement.statut === "reussi") {
      // Déjà traité : même réponse qu'à la première confirmation. Un paiement remboursé depuis par l'équipe
      // (plus « à rembourser », motif gardé) ou signalé après coup (place annulée) n'est jamais « payé ».
      return {
        resultat: paiement.aRembourser || paiement.motifRemboursement !== null ? "a_rembourser" : "deja_confirme",
        participantId: paiement.participantId,
      } as const;
    }
    if (montantRecu !== undefined && montantRecu < paiement.montant) {
      console.error("CLOVES : montant insuffisant", { reference, montantRecu, attendu: paiement.montant });
      return { resultat: "montant_incorrect" } as const;
    }

    // Verrou sur l'édition (comme au lancement) : places et identifiants sont comptés par une seule
    // confirmation à la fois. Participant verrouillé aussi : une annulation par l'équipe passe avant ou après.
    // FOR NO KEY UPDATE (comme choisirFinal et figerDuos) : il reste incompatible avec lui-même (autres
    // confirmations, lancements), avec le FOR UPDATE de l'inscription et avec le FOR SHARE de la validation,
    // mais ne bloque pas le contrôle de clé étrangère (FOR KEY SHARE) des écritures qui visent l'édition. Avec
    // FOR UPDATE, la confirmation tardive d'un second paiement s'attendrait avec une exclusion, un cœur ou un
    // signalement du même participant, qui le verrouille avant de viser l'édition (interblocage, erreur 40P01).
    const [edition] = await tx
      .select()
      .from(clovesEditions)
      .where(eq(clovesEditions.id, paiement.editionId))
      .for("no key update")
      .limit(1);
    const [participant] = await tx
      .select()
      .from(clovesParticipants)
      .where(eq(clovesParticipants.id, paiement.participantId))
      .for("update")
      .limit(1);
    // Les deux sont supprimés avec le paiement (cascade) : présents tant que le paiement existe.
    if (!edition || !participant) return { resultat: "introuvable" } as const;

    // Paiement lancé avant l'ouverture de la sélection et confirmé après (webhook tardif, relecture) :
    // accepté (spec 5.11), même si la clôture automatique a annulé l'inscription entre-temps. Seule
    // l'annulation faite par cette tâche est reprise, jamais celle décidée par l'équipe (faite avant son
    // passage) ni celle d'une place déjà confirmée (la tâche ne touche que les inscriptions sans identifiant).
    let relance = false;
    if (
      participant.statut === "annule" &&
      participant.identifiant === null &&
      participant.annuleLe !== null &&
      paiement.creeLe.getTime() < edition.selectionOuverteLe.getTime()
    ) {
      const [cloture] = await tx
        .select({ faiteLe: clovesTachesFaites.faiteLe })
        .from(clovesTachesFaites)
        .where(and(eq(clovesTachesFaites.editionId, edition.id), eq(clovesTachesFaites.cle, CLE_ANNULATION_NON_PAYES)))
        .limit(1);
      relance = cloture !== undefined && participant.annuleLe.getTime() >= cloture.faiteLe.getTime();
    }

    let motif: MotifRemboursement | null = null;
    if (participant.statut === "confirme") {
      motif = "Participation déjà réglée";
    } else if (participant.statut !== "valide" && !relance) {
      motif = "Participant exclu ou annulé";
    } else {
      // Places payées du genre (spec 5.3) : la place a pu être prise pendant la validation du paiement.
      const femme = participant.genre === "femme";
      const [{ confirmes }] = await tx
        .select({ confirmes: count() })
        .from(clovesParticipants)
        .where(
          and(
            eq(clovesParticipants.editionId, edition.id),
            eq(clovesParticipants.genre, participant.genre),
            eq(clovesParticipants.statut, "confirme"),
          ),
        );
      if (confirmes >= (femme ? edition.placesFemmes : edition.placesHommes)) {
        motif = femme ? "Complet pour les femmes" : "Complet pour les hommes";
      }
    }

    // Numéros libres de l'édition (un exclu ou un annulé garde le sien). Aucun : l'argent est reçu sans
    // identifiant à attribuer, il est rendu (jamais une erreur qui laisserait le paiement en attente).
    let libres: number[] = [];
    if (!motif) {
      const pris = await tx
        .select({ identifiant: clovesParticipants.identifiant })
        .from(clovesParticipants)
        .where(and(eq(clovesParticipants.editionId, edition.id), isNotNull(clovesParticipants.identifiant)));
      const occupes = new Set(pris.map((l) => l.identifiant));
      libres = Array.from({ length: IDENTIFIANTS_MAX }, (_, i) => i + 1).filter(
        (numero) => !occupes.has(formaterIdentifiant(numero)),
      );
      if (libres.length === 0) motif = "Plus aucun identifiant libre";
    }

    const maintenant = new Date();
    await tx
      .update(clovesPaiements)
      .set({ statut: "reussi", confirmeLe: maintenant, aRembourser: motif !== null, motifRemboursement: motif })
      .where(eq(clovesPaiements.reference, reference));

    if (motif) {
      console.error("CLOVES : paiement à rembourser", { reference, motif });
      return { resultat: "a_rembourser", participantId: participant.id } as const;
    }

    // Identifiant tiré uniformément parmi les numéros libres de l'édition.
    const identifiant = formaterIdentifiant(libres[randomInt(libres.length)]);

    await tx
      .update(clovesParticipants)
      .set({ statut: "confirme", identifiant, confirmeLe: maintenant, annuleLe: null })
      .where(eq(clovesParticipants.id, participant.id));

    return { resultat: "confirme", participantId: participant.id, participant, edition, identifiant, paiement } as const;
  });

  if (confirmation.resultat !== "confirme") return confirmation;

  const { participant, edition, identifiant, paiement } = confirmation;
  await prevenirParticipant(participant, edition, identifiant, reference);
  await prevenirSelectionOuverte(participant, edition);
  signalerConfirmationAMeta(participant, paiement);
  return { resultat: "confirme", participantId: participant.id };
}

/**
 * Email « Participation confirmée » avec l'identifiant. Un membre ne reçoit rien dans sa boîte de messages
 * CLANS, lisible par l'équipe sur sa fiche (spec 5.11) : email seulement.
 */
async function prevenirParticipant(
  participant: ParticipantCloves,
  edition: EditionCloves,
  identifiant: string,
  reference: string,
) {
  try {
    await programmerNotification({
      modele: "cloves-confirme",
      email: participant.email,
      prenom: participant.prenom,
      identifiant,
      titre: edition.titre,
      date: formaterDateHeure(edition.rendezVousLe),
      reference,
    });
  } catch (erreur) {
    // La participation est confirmée : un échec d'envoi ne doit pas la remettre en cause.
    console.error("CLOVES : email « participation confirmée » non programmé", { reference, erreur });
  }
}

/**
 * Participation confirmée pendant la sélection, après le passage de la tâche qui a prévenu les confirmés
 * (paiement lancé avant l'ouverture, confirmé ensuite par un webhook tardif ou une relecture, spec 5.11) :
 * l'email « la sélection des profils est ouverte » (spec 5.9) lui est envoyé ici, sinon il ne le recevrait
 * jamais. Clé relue après la transaction : si la tâche passe au même moment, l'email peut partir deux fois,
 * jamais zéro. Hors de la sélection, rien (un email périmé n'est pas envoyé). Un échec ne touche pas la
 * participation.
 */
async function prevenirSelectionOuverte(participant: ParticipantCloves, edition: EditionCloves) {
  try {
    if (phaseEdition(edition, new Date()) !== "selection") return;
    const [envoye] = await db
      .select({ cle: clovesTachesFaites.cle })
      .from(clovesTachesFaites)
      .where(and(eq(clovesTachesFaites.editionId, edition.id), eq(clovesTachesFaites.cle, CLE_EMAIL_SELECTION)))
      .limit(1);
    if (!envoye) return; // la tâche ne l'a pas encore envoyé : elle le fera, à ce confirmé compris

    await programmerNotification({
      modele: "cloves-phase",
      email: participant.email,
      prenom: participant.prenom,
      titre: edition.titre,
      etape: "selection",
      dateLimite: formaterDateHeure(edition.matchsRevelesLe),
    });
  } catch (erreur) {
    console.error("CLOVES : email « sélection ouverte » non programmé", { participantId: participant.id, erreur });
  }
}

/**
 * Meta (API Conversions) : achat au libellé neutre, sans email, téléphone ni nom (spec 5.11) : seulement
 * l'identifiant externe haché, celui de la participation, jamais celui de la fiche membre (porté par les
 * événements d'adhésion avec email, téléphone et nom, il relierait l'achat CLOVES à la personne). En
 * arrière-plan ; une erreur ici ne touche pas la participation.
 */
function signalerConfirmationAMeta(participant: ParticipantCloves, paiement: typeof clovesPaiements.$inferSelect) {
  try {
    signalerAMeta({
      nom: "Purchase",
      idEvenement: `paiement-${paiement.reference}`,
      chemin: "/cloves",
      personne: { idExterne: participant.id },
      montant: paiement.montant,
      contenu: "Expérience CLANS",
    });
  } catch (erreur) {
    console.error("CLOVES : événement Meta non préparé", { reference: paiement.reference, erreur });
  }
}

/**
 * Motif d'un paiement à rembourser (null s'il n'est pas à rembourser) : adapte le message affiché au
 * participant, un second paiement d'une place déjà réglée n'étant pas une place refusée.
 */
export async function motifRemboursementCloves(reference: string): Promise<MotifRemboursement | null> {
  const [paiement] = await db
    .select({ motif: clovesPaiements.motifRemboursement })
    .from(clovesPaiements)
    .where(eq(clovesPaiements.reference, reference))
    .limit(1);
  // Colonne texte écrite seulement par confirmerPaiementCloves, avec un MotifRemboursement.
  return (paiement?.motif ?? null) as MotifRemboursement | null;
}

/**
 * Paiement refusé ou annulé par la personne (sans effet sur un paiement déjà traité). Après l'ouverture de la
 * sélection, une inscription qui n'a plus de paiement en suspens est aussitôt annulée (cloreApresEchec).
 */
export async function marquerPaiementClovesEchoue(reference: string, statut: "echoue" | "annule"): Promise<void> {
  const [marque] = await db
    .update(clovesPaiements)
    .set({ statut })
    .where(and(eq(clovesPaiements.reference, reference), eq(clovesPaiements.statut, "en_attente")))
    .returning({ editionId: clovesPaiements.editionId });
  if (marque) await cloreApresEchec(marque.editionId);
}

/** Dernière réponse de la passerelle, gardée pour l'équipe en cas de réclamation. */
export async function noterReponseCloves(reference: string, reponse: unknown): Promise<void> {
  await db.update(clovesPaiements).set({ derniereReponse: reponse }).where(eq(clovesPaiements.reference, reference));
}

/** Paiements encore en attente depuis moins de 24 h (relus automatiquement). */
export async function paiementsClovesEnAttente(): Promise<string[]> {
  const lignes = await db.select({ reference: clovesPaiements.reference }).from(clovesPaiements).where(enAttenteRelu);
  return lignes.map((l) => l.reference);
}

/**
 * Référence du paiement en suspens du participant (le plus récent) : en attente, lancé avant l'ouverture de la
 * sélection et encore relu (moins de 24 h). Après l'ouverture, il garde la place jusqu'à son issue (spec 5.11 :
 * un paiement lancé avant la limite et confirmé après est accepté) ; l'espace en reprend le suivi. null sinon.
 */
export async function paiementEnSuspens(participantId: string): Promise<string | null> {
  const [enSuspens] = await db
    .select({ reference: clovesPaiements.reference })
    .from(clovesPaiements)
    .innerJoin(clovesEditions, eq(clovesEditions.id, clovesPaiements.editionId))
    .where(
      and(
        eq(clovesPaiements.participantId, participantId),
        enAttenteRelu,
        sql`${clovesPaiements.creeLe} < ${clovesEditions.selectionOuverteLe}`,
      ),
    )
    .orderBy(desc(clovesPaiements.creeLe))
    .limit(1);
  return enSuspens?.reference ?? null;
}

/**
 * Clôture des inscriptions non réglées de l'édition (spec 5.11), à l'ouverture de la sélection puis à chaque
 * passage de la tâche périodique : les inscriptions en attente de validation, et les inscriptions validées sans
 * paiement en suspens, passent en « annule », avec l'email « inscription annulée ». Un participant dont un
 * paiement lancé avant l'ouverture est encore en attente (et relu) garde sa place et son espace jusqu'à l'issue
 * de ce paiement : confirmé, il prend sa place ; refusé, annulé ou expiré (24 h sans réponse), il est annulé à ce
 * moment-là (marquerPaiementClovesEchoue, passage suivant de la tâche). Aucune place n'est revendue entre-temps :
 * aucun paiement ne se lance après l'ouverture. annuleLe à l'horloge de la base, comme le faiteLe de la clé de la
 * tâche : confirmerPaiementCloves reprend encore la place d'une annulation faite après cette clé (relance).
 * Une seule requête : deux passages simultanés n'annulent (et ne préviennent) chacun qu'une fois.
 */
export async function cloreInscriptionsNonReglees(edition: EditionCloves): Promise<number> {
  const paiementEnSuspensDuParticipant = db
    .select({ un: sql`1` })
    .from(clovesPaiements)
    .where(
      and(
        eq(clovesPaiements.participantId, clovesParticipants.id),
        enAttenteRelu,
        sql`${clovesPaiements.creeLe} < ${edition.selectionOuverteLe}`,
      ),
    );
  const annules = await db
    .update(clovesParticipants)
    .set({ statut: "annule", annuleLe: sql`now()` })
    .where(
      and(
        eq(clovesParticipants.editionId, edition.id),
        or(
          eq(clovesParticipants.statut, "en_attente"),
          and(eq(clovesParticipants.statut, "valide"), notExists(paiementEnSuspensDuParticipant)),
        ),
      ),
    )
    .returning({ id: clovesParticipants.id, email: clovesParticipants.email, prenom: clovesParticipants.prenom });

  for (const participant of annules) {
    try {
      await programmerNotification({
        modele: "cloves-annule",
        email: participant.email,
        prenom: participant.prenom,
        titre: edition.titre,
      });
    } catch (erreur) {
      // L'annulation est faite : un échec d'envoi ne la remet pas en cause et n'empêche pas les autres emails.
      console.error("CLOVES : email « inscription annulée » non programmé", { participantId: participant.id, erreur });
    }
  }
  return annules.length;
}

/**
 * Après l'échec d'un paiement : si la clôture des non-réglés de son édition est déjà passée (sélection ouverte),
 * le participant qui n'a plus de paiement en suspens est annulé tout de suite (cloreInscriptionsNonReglees), sans
 * attendre le passage suivant de la tâche. Un échec ici est journalisé : la tâche le rattrapera.
 */
async function cloreApresEchec(editionId: number): Promise<void> {
  try {
    const [cloture] = await db
      .select({ cle: clovesTachesFaites.cle })
      .from(clovesTachesFaites)
      .where(and(eq(clovesTachesFaites.editionId, editionId), eq(clovesTachesFaites.cle, CLE_ANNULATION_NON_PAYES)))
      .limit(1);
    if (!cloture) return;
    const edition = await editionParId(editionId);
    if (edition) await cloreInscriptionsNonReglees(edition);
  } catch (erreur) {
    console.error("CLOVES : clôture après l'échec d'un paiement impossible", { editionId, erreur });
  }
}

/**
 * Paiements réussis d'un participant dont l'équipe annule la place (ou qu'elle exclut) : l'argent reçu est à
 * rendre, ils sont signalés à rembourser (rubrique Gestion des paiements, spec 5.8). Ceux qui le sont déjà, ou
 * l'ont été puis ont été remboursés, gardent leur motif. À appeler dans la transaction qui change son statut.
 */
export async function signalerPaiementsARembourser(tx: Transaction, participantId: string): Promise<number> {
  const motif: MotifRemboursement = "Participant exclu ou annulé";
  const signales = await tx
    .update(clovesPaiements)
    .set({ aRembourser: true, motifRemboursement: motif })
    .where(
      and(
        eq(clovesPaiements.participantId, participantId),
        eq(clovesPaiements.statut, "reussi"),
        eq(clovesPaiements.aRembourser, false),
        isNull(clovesPaiements.motifRemboursement),
      ),
    )
    .returning({ reference: clovesPaiements.reference });
  if (signales.length > 0) {
    console.info("CLOVES : place annulée ou exclue, paiement à rembourser", { references: signales.map((p) => p.reference) });
  }
  return signales.length;
}

/**
 * L'équipe a remboursé ce paiement à la main : il quitte la carte « À rembourser » et le compteur du tableau
 * de bord, et l'identifiant CLV n'est plus montré avec l'identité. Son motif reste (« Remboursé » dans la
 * liste) : une confirmation rejouée ne le dit donc jamais « payé ». Lève ErreurCloves s'il n'est pas (ou plus)
 * à rembourser.
 */
export async function marquerPaiementClovesRembourse(reference: string): Promise<void> {
  const [rembourse] = await db
    .update(clovesPaiements)
    .set({ aRembourser: false })
    .where(
      and(
        eq(clovesPaiements.reference, reference),
        eq(clovesPaiements.statut, "reussi"),
        eq(clovesPaiements.aRembourser, true),
      ),
    )
    .returning({ reference: clovesPaiements.reference });
  if (!rembourse) throw new ErreurCloves("Ce paiement n’est plus à rembourser : recharge la page.");
}

/** Ligne de la rubrique Gestion des paiements de l'admin. */
export type LignePaiementAdmin = {
  reference: string;
  creeLe: Date;
  confirmeLe: Date | null;
  montant: number;
  tarif: TarifCloves;
  statut: (typeof clovesPaiements.$inferSelect)["statut"];
  operateur: string;
  telephoneDebite: string;
  aRembourser: boolean;
  motifRemboursement: string | null;
  participant: Pick<ParticipantCloves, "prenom" | "nom" | "email" | "telephone" | "genre">;
  /** Identifiant CLV du participant, seulement sur un paiement à rembourser (null sinon). */
  identifiant: string | null;
};

/**
 * Paiements d'une édition pour l'admin, du plus récent au plus ancien, avec l'identité réelle du participant.
 * Cloisonnement (spec 5.11) : l'identifiant CLV n'est lu que pour un paiement à rembourser, le seul cas où
 * l'équipe voit la correspondance (remboursement à la main) ; il n'est jamais lu pour les autres lignes.
 */
export async function listePaiementsCloves(editionId: number): Promise<LignePaiementAdmin[]> {
  return db
    .select({
      reference: clovesPaiements.reference,
      creeLe: clovesPaiements.creeLe,
      confirmeLe: clovesPaiements.confirmeLe,
      montant: clovesPaiements.montant,
      tarif: clovesPaiements.tarif,
      statut: clovesPaiements.statut,
      operateur: clovesPaiements.operateur,
      telephoneDebite: clovesPaiements.telephoneDebite,
      aRembourser: clovesPaiements.aRembourser,
      motifRemboursement: clovesPaiements.motifRemboursement,
      participant: {
        prenom: clovesParticipants.prenom,
        nom: clovesParticipants.nom,
        email: clovesParticipants.email,
        telephone: clovesParticipants.telephone,
        genre: clovesParticipants.genre,
      },
      identifiant: sql<
        string | null
      >`case when ${clovesPaiements.aRembourser} then ${clovesParticipants.identifiant} end`,
    })
    .from(clovesPaiements)
    .innerJoin(clovesParticipants, eq(clovesParticipants.id, clovesPaiements.participantId))
    .where(eq(clovesPaiements.editionId, editionId))
    .orderBy(desc(clovesPaiements.creeLe));
}
