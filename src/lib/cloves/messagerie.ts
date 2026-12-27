// Messagerie anonyme de CLOVES (spec 5.5 « Conversation » et 5.11) : deux participants qui ont matché
// s'écrivent après la révélation des matchs. L'autre n'y est désigné que par son identifiant CLV ; une
// sélection sans réciprocité, un CLV inconnu et un match pas encore révélé donnent la même réponse.
// Chacun peut y bloquer l'autre et le signaler à l'équipe CLOVES, qui ne lit que les messages signalés.
import "server-only";
import { and, asc, desc, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import {
  clovesBlocages,
  clovesMessages,
  clovesParticipants,
  clovesSelections,
  clovesSignalements,
  type StatutParticipant,
} from "../db/schema";
import { programmerNotification } from "../jobs";
import { ErreurCloves } from "./editions";
import type { ParticipantCloves } from "./participants";
import {
  FORME_IDENTIFIANT_CLV,
  LONGUEUR_MAX_MESSAGE,
  LONGUEUR_MAX_MOTIF_SIGNALEMENT,
  echangesOuverts,
  masquerCoordonnees,
  texteSaisi,
  texteVide,
} from "./regles";
import type { ParticipantConnecte } from "./sessions";

/** Message tel que son lecteur le voit : jamais l'id ni l'identité d'un participant, seulement « de moi ». */
export type MessageAnonyme = { id: number; deMoi: boolean; contenu: string; creeLe: Date };

// Une seule erreur pour toute conversation hors d'accès : personne ne devine qui l'a choisi sans réciprocité.
const INTROUVABLE = "Conversation introuvable.";

/**
 * Relation de `p` avec le participant `identifiantCible` de son édition. Lève ErreurCloves « Conversation
 * introuvable. » si `identifiantCible` n'a pas la forme d'un CLV (adresse trafiquée : aucune requête), si `p`
 * n'est pas (ou plus) confirmé (statut relu en base), si l'autre n'existe pas dans
 * l'édition (ou est `p` lui-même), si les deux choix réciproques n'existent pas, avant la révélation des
 * matchs ou si l'autre est parti (exclu, annulé) avant cette révélation : il n'a alors jamais été un match.
 * `motifFermeture` (null : conversation ouverte) donne la raison de la lecture seule, dans cet ordre :
 * l'autre a quitté l'expérience, `p` l'a bloqué, l'autre a bloqué `p` (sans le dire), échanges terminés.
 * Pas de sontMatches (phase 3) : elle exige deux confirmés, alors qu'une conversation avec un exclu reste
 * lisible en lecture seule. `cible` reste côté serveur : rien de son identité ne part vers le navigateur.
 */
async function relationAvec(
  p: ParticipantConnecte,
  identifiantCible: string,
): Promise<{ cible: ParticipantCloves; motifFermeture: string | null }> {
  const maintenant = new Date();
  if (!FORME_IDENTIFIANT_CLV.test(identifiantCible) || maintenant < p.edition.matchsRevelesLe) {
    throw new ErreurCloves(INTROUVABLE);
  }

  const [[moi], [cible]] = await Promise.all([
    // Statut relu en base : une exclusion après l'ouverture de la page est vue.
    db.select({ statut: clovesParticipants.statut }).from(clovesParticipants).where(eq(clovesParticipants.id, p.id)),
    // Cherché dans l'édition de `p` seulement : le même CLV-… d'une autre édition n'est jamais visé.
    db
      .select()
      .from(clovesParticipants)
      .where(
        and(
          eq(clovesParticipants.editionId, p.editionId),
          eq(clovesParticipants.identifiant, identifiantCible),
          ne(clovesParticipants.id, p.id),
        ),
      )
      .limit(1),
  ]);
  if (moi?.statut !== "confirme" || !cible) throw new ErreurCloves(INTROUVABLE);

  // Les deux sens de la paire, pour les sélections comme pour les blocages.
  const paire = (table: typeof clovesSelections | typeof clovesBlocages) =>
    or(
      and(eq(table.auteurId, p.id), eq(table.cibleId, cible.id)),
      and(eq(table.auteurId, cible.id), eq(table.cibleId, p.id)),
    );
  const [selections, blocages] = await Promise.all([
    db.select({ auteurId: clovesSelections.auteurId }).from(clovesSelections).where(paire(clovesSelections)),
    db.select({ auteurId: clovesBlocages.auteurId }).from(clovesBlocages).where(paire(clovesBlocages)),
  ]);
  // Une ligne par sens (paire auteur → cible unique) : deux lignes, c'est un choix réciproque.
  if (selections.length < 2) throw new ErreurCloves(INTROUVABLE);
  // Parti avant la révélation (pendant la sélection) : jamais un match (spec 5.6), son choix reste caché.
  // Un départ sans date compte comme fait maintenant.
  if (cible.statut !== "confirme" && (cible.exclureLe ?? cible.annuleLe ?? maintenant) < p.edition.matchsRevelesLe) {
    throw new ErreurCloves(INTROUVABLE);
  }

  const motifFermeture =
    cible.statut !== "confirme"
      ? "Ce participant a quitté l’expérience."
      : blocages.some((b) => b.auteurId === p.id)
        ? "Tu as bloqué ce participant : la conversation est fermée."
        : blocages.length > 0
          ? "Cette conversation est fermée."
          : echangesOuverts(p.edition, maintenant)
            ? null
            : "Les échanges sont terminés.";
  return { cible, motifFermeture };
}

/**
 * Conversation de `p` avec son match `identifiantCible` : messages de la paire dans l'ordre d'envoi, et si
 * l'on peut encore y écrire (sinon `motifFermeture`, affiché tel quel). L'ouvrir marque comme lus les messages
 * reçus de l'autre (compteur `nonLus` de l'onglet Matchs). Lève ErreurCloves hors des conditions d'accès
 * (relationAvec).
 */
export async function conversation(
  p: ParticipantConnecte,
  identifiantCible: string,
): Promise<{ messages: MessageAnonyme[]; ouverte: boolean; motifFermeture: string | null }> {
  const { cible, motifFermeture } = await relationAvec(p, identifiantCible);

  await db
    .update(clovesMessages)
    .set({ lu: true })
    .where(and(eq(clovesMessages.expediteurId, cible.id), eq(clovesMessages.destinataireId, p.id), eq(clovesMessages.lu, false)));

  // Colonnes choisies une à une : l'expéditeur ne sert qu'à savoir si le message est de moi.
  const lignes = await db
    .select({
      id: clovesMessages.id,
      expediteurId: clovesMessages.expediteurId,
      contenu: clovesMessages.contenu,
      creeLe: clovesMessages.creeLe,
    })
    .from(clovesMessages)
    .where(
      or(
        and(eq(clovesMessages.expediteurId, p.id), eq(clovesMessages.destinataireId, cible.id)),
        and(eq(clovesMessages.expediteurId, cible.id), eq(clovesMessages.destinataireId, p.id)),
      ),
    )
    .orderBy(asc(clovesMessages.id));

  return {
    messages: lignes.map(({ id, expediteurId, contenu, creeLe }) => ({ id, deMoi: expediteurId === p.id, contenu, creeLe })),
    ouverte: motifFermeture === null,
    motifFermeture,
  };
}

/**
 * Message de `p` à son match `identifiantCible`. Le texte (texteSaisi : sans blancs de début et de fin ni
 * caractère nul) doit s'afficher non vide et tenir en 1 000 caractères, comptés avant masquage, un retour à la
 * ligne pour un (enregistré en « \n »). Seul le texte masqué est enregistré (coordonnées, prénom et nom de
 * `p`), et les masquages s'ajoutent au compteur de `p` (spec 5.11).
 * Le destinataire est prévenu par email, au plus une fois toutes les 6 heures. Lève ErreurCloves hors des
 * conditions d'accès (relationAvec) et, conversation fermée, avec son motif : rien n'est alors enregistré.
 */
export async function envoyerMessageCloves(p: ParticipantConnecte, identifiantCible: string, texte: string): Promise<void> {
  // Un retour à la ligne compte pour un caractère, comme dans le compteur du formulaire (le navigateur l'envoie
  // en « \r\n ») ; un caractère nul, refusé par PostgreSQL, est retiré.
  const message = texteSaisi(texte);
  // Comme pour la présentation : des caractères invisibles seuls ne font pas un message.
  if (texteVide(message)) throw new ErreurCloves("Écris ton message avant de l’envoyer.");
  if (message.length > LONGUEUR_MAX_MESSAGE) throw new ErreurCloves("Ton message ne doit pas dépasser 1 000 caractères.");

  const { cible, motifFermeture } = await relationAvec(p, identifiantCible);
  if (motifFermeture) throw new ErreurCloves(motifFermeture);

  const { texte: contenu, masques } = masquerCoordonnees(message, { prenom: p.prenom, nom: p.nom });
  // Tout passe par `tx` : une requête par `db` pendant la transaction attendrait sa fin (PGlite).
  await db.transaction(async (tx) => {
    await tx.insert(clovesMessages).values({ editionId: p.editionId, expediteurId: p.id, destinataireId: cible.id, contenu });
    if (masques > 0) {
      await tx
        .update(clovesParticipants)
        .set({ masquages: sql`${clovesParticipants.masquages} + ${masques}` })
        .where(eq(clovesParticipants.id, p.id));
    }
  });

  // Un confirmé a toujours un identifiant. Le message est enregistré : l'email ne doit pas faire échouer l'envoi.
  if (!p.identifiant) return;
  try {
    await prevenirDestinataire(cible.id, p.identifiant, p.edition.titre);
  } catch (erreur) {
    console.error("CLOVES : email « nouveau message » non programmé", { participantId: cible.id, erreur });
  }
}

/**
 * Email « nouveau message » au participant `destinataireId`, au plus un toutes les 6 heures quel que soit
 * l'expéditeur (`dernierEmailMessageLe`) : la date est vérifiée et posée par une seule requête, deux messages
 * simultanés n'en programment qu'un. Jamais le contenu, seulement l'identifiant CLV de l'expéditeur. Si la
 * programmation échoue, la date est effacée : l'email repartira au message suivant, pas 6 heures plus tard.
 */
async function prevenirDestinataire(destinataireId: string, expediteur: string, titre: string) {
  const [destinataire] = await db
    .update(clovesParticipants)
    .set({ dernierEmailMessageLe: sql`now()` })
    .where(
      and(
        eq(clovesParticipants.id, destinataireId),
        or(
          isNull(clovesParticipants.dernierEmailMessageLe),
          lte(clovesParticipants.dernierEmailMessageLe, sql`now() - interval '6 hours'`),
        ),
      ),
    )
    .returning({ email: clovesParticipants.email, prenom: clovesParticipants.prenom });
  if (!destinataire) return; // déjà prévenu il y a moins de 6 heures

  try {
    await programmerNotification({ modele: "cloves-message", ...destinataire, titre, expediteur });
  } catch (erreur) {
    await db.update(clovesParticipants).set({ dernierEmailMessageLe: null }).where(eq(clovesParticipants.id, destinataireId));
    throw erreur;
  }
}

// Choix réciproques (une sélection jointe à la sélection inverse), avec les deux participants de la paire.
const inverse = alias(clovesSelections, "inverse");
const demandeur = alias(clovesParticipants, "demandeur");
const autre = alias(clovesParticipants, "autre");

/**
 * Identifiants CLV, triés, des matchs de `p` qui ont quitté l'expérience (exclus ou annulés) après la
 * révélation des matchs : ils sortent de l'onglet Matchs (matchsDe), mais leur conversation reste lisible en
 * lecture seule (« Ce participant a quitté l’expérience. »). Un départ antérieur n'y figure pas : la personne
 * n'a jamais été un match (spec 5.6). Aucun avant la révélation des matchs, ni pour un participant qui n'est
 * pas (ou plus) confirmé (statut relu en base), comme pour l'accès à une conversation.
 */
export async function conversationsFermees(p: ParticipantConnecte): Promise<string[]> {
  if (p.statut !== "confirme" || new Date() < p.edition.matchsRevelesLe) return [];

  const lignes = await db
    .select({ identifiant: autre.identifiant })
    .from(clovesSelections)
    .innerJoin(inverse, and(eq(inverse.auteurId, clovesSelections.cibleId), eq(inverse.cibleId, clovesSelections.auteurId)))
    .innerJoin(demandeur, eq(demandeur.id, clovesSelections.auteurId))
    .innerJoin(autre, eq(autre.id, clovesSelections.cibleId))
    .where(
      and(
        eq(clovesSelections.auteurId, p.id),
        eq(demandeur.statut, "confirme"),
        eq(autre.editionId, p.editionId),
        ne(autre.statut, "confirme"),
        // Départ après la révélation seulement (même règle que relationAvec) ; sans date, compté comme fait maintenant.
        sql`coalesce(${autre.exclureLe}, ${autre.annuleLe}, now()) >= ${p.edition.matchsRevelesLe}`,
      ),
    )
    .orderBy(autre.identifiant);

  return lignes.flatMap(({ identifiant }) => (identifiant ? [identifiant] : []));
}

/**
 * `p` bloque son match `identifiantCible` : la conversation se ferme pour les deux (relationAvec) et ce match
 * sort des options du choix final des deux (phase 5). Possible conversation déjà fermée ; bloquer de nouveau
 * ne change rien. Lève ErreurCloves hors des conditions d'accès (relationAvec).
 */
export async function bloquer(p: ParticipantConnecte, identifiantCible: string): Promise<void> {
  const { cible } = await relationAvec(p, identifiantCible);
  // Une ligne par paire auteur → cible (index unique) : un second blocage n'en crée pas d'autre.
  await db.insert(clovesBlocages).values({ editionId: p.editionId, auteurId: p.id, cibleId: cible.id }).onConflictDoNothing();
}

/**
 * Signalement par `p` de son match `identifiantCible`, lu par l'équipe CLOVES : un message reçu de lui
 * (`messageId`) ou toute la conversation (`null`), avec un motif enregistré sans les blancs de début et de
 * fin (500 caractères au plus, comptés comme ceux d'un message), et, si `aussiBloquer`, le blocage dans la
 * foulée (spec 5.11 : « Signaler » propose de bloquer en même temps). Possible conversation fermée : un
 * blocage ou une exclusion n'efface pas ce qui a été écrit. Un signalement encore en attente de `p` contre
 * l'autre pour le même message (ou pour toute la conversation) n'est pas répété : un double envoi ou un renvoi
 * n'en crée pas un second pour l'équipe (le blocage demandé est fait). Lève ErreurCloves sur le motif, hors des
 * conditions d'accès (relationAvec) et pour un message qui n'est pas un message reçu de l'autre (absent,
 * envoyé par `p` ou d'une autre conversation) : rien n'est alors enregistré.
 */
export async function signaler(
  p: ParticipantConnecte,
  identifiantCible: string,
  messageId: number | null,
  motif: string,
  aussiBloquer: boolean,
): Promise<void> {
  // Comme pour un message : un retour à la ligne de la zone de texte (« \r\n » envoyé par le navigateur)
  // compte pour un caractère, un caractère nul est retiré, et des caractères invisibles seuls ne font pas un motif.
  const texte = texteSaisi(motif);
  if (texteVide(texte)) throw new ErreurCloves("Indique le motif du signalement.");
  if (texte.length > LONGUEUR_MAX_MOTIF_SIGNALEMENT) throw new ErreurCloves("Le motif ne doit pas dépasser 500 caractères.");

  const { cible } = await relationAvec(p, identifiantCible);
  if (messageId !== null) {
    // Un identifiant qui n'est pas un `integer` PostgreSQL (NaN, 1.5, au-delà de 2 147 483 647 : champ caché
    // trafiqué) ne désigne aucun message : refusé ici plutôt qu'en erreur de la base.
    if (!Number.isInteger(messageId) || messageId < 1 || messageId > 2_147_483_647) throw new ErreurCloves("Message introuvable.");
    // Seulement un message de l'autre à `p` : jamais un message d'une conversation dont `p` n'est pas destinataire.
    const [message] = await db
      .select({ id: clovesMessages.id })
      .from(clovesMessages)
      .where(
        and(
          eq(clovesMessages.id, messageId),
          eq(clovesMessages.expediteurId, cible.id),
          eq(clovesMessages.destinataireId, p.id),
        ),
      );
    if (!message) throw new ErreurCloves("Message introuvable.");
  }

  // Tout passe par `tx` : une requête par `db` pendant la transaction attendrait sa fin (PGlite).
  await db.transaction(async (tx) => {
    // Verrou sur l'auteur : deux envois simultanés du même signalement (double clic) cherchent le doublon l'un
    // après l'autre. FOR NO KEY UPDATE (comme basculerSelection) : il sérialise les signalements d'un même
    // auteur sans bloquer le contrôle de clé étrangère (FOR KEY SHARE) d'un signalement ou d'un blocage qui le
    // vise ; avec FOR UPDATE, A qui signale B pendant que B signale A s'attendraient l'un l'autre
    // (interblocage, erreur 40P01 : un des deux signalements perdu).
    await tx
      .select({ id: clovesParticipants.id })
      .from(clovesParticipants)
      .where(eq(clovesParticipants.id, p.id))
      .for("no key update");
    const [enAttente] = await tx
      .select({ id: clovesSignalements.id })
      .from(clovesSignalements)
      .where(
        and(
          eq(clovesSignalements.auteurId, p.id),
          eq(clovesSignalements.cibleId, cible.id),
          messageId === null ? isNull(clovesSignalements.messageId) : eq(clovesSignalements.messageId, messageId),
          isNull(clovesSignalements.traiteLe),
        ),
      )
      .limit(1);
    if (!enAttente) {
      await tx
        .insert(clovesSignalements)
        .values({ editionId: p.editionId, messageId, auteurId: p.id, cibleId: cible.id, motif: texte });
    }
    if (aussiBloquer) {
      await tx.insert(clovesBlocages).values({ editionId: p.editionId, auteurId: p.id, cibleId: cible.id }).onConflictDoNothing();
    }
  });
}

/**
 * Signalement tel que l'équipe CLOVES le lit (spec 5.8 « Messagerie et signalements ») : les deux participants
 * n'y figurent que par leur identifiant CLV et leurs masquages de coordonnées, plus le statut de la cible pour
 * l'exclure depuis le signalement. Aucune autre donnée d'un participant, jamais son id.
 */
export type LigneSignalementAdmin = {
  id: number;
  creeLe: Date;
  motif: string;
  traiteLe: Date | null;
  /** "exclu" ou "classe" une fois traité. */
  decision: string | null;
  auteur: { identifiant: string | null; masquages: number };
  cible: { identifiant: string | null; masquages: number; statut: StatutParticipant };
  /** Messages de la conversation montrés pour contexte, dans l'ordre d'envoi ; `expediteur` : son identifiant CLV. */
  messages: { id: number; expediteur: string | null; contenu: string; creeLe: Date; designe: boolean }[];
};

/** Messages montrés pour un signalement : le message désigné (ou le dernier avant le signalement) et les 5 précédents. */
const MESSAGES_PAR_SIGNALEMENT = 6;

const DEJA_TRAITE = "Ce signalement est déjà traité.";

// Auteur et cible d'un signalement, expéditeur d'un message montré.
const auteurSignalement = alias(clovesParticipants, "auteur_signalement");
const cibleSignalement = alias(clovesParticipants, "cible_signalement");
const expediteurMessage = alias(clovesParticipants, "expediteur_message");

/**
 * Signalements de l'édition `editionId` : en attente d'abord (du plus ancien au plus récent), puis traités (le
 * dernier traité d'abord). L'équipe ne lit que les messages signalés (spec 5.8) : pour chacun, le message
 * désigné et, pour contexte, les 5 messages précédents de la même conversation ; une conversation signalée sans
 * message désigné montre ses 6 derniers messages envoyés avant le signalement. Jamais les messages suivants ni
 * ceux échangés avec d'autres participants.
 */
export async function listeSignalements(editionId: number): Promise<LigneSignalementAdmin[]> {
  const signalements = await db
    .select({
      id: clovesSignalements.id,
      messageId: clovesSignalements.messageId,
      auteurId: clovesSignalements.auteurId,
      cibleId: clovesSignalements.cibleId,
      creeLe: clovesSignalements.creeLe,
      motif: clovesSignalements.motif,
      traiteLe: clovesSignalements.traiteLe,
      decision: clovesSignalements.decision,
      auteurIdentifiant: auteurSignalement.identifiant,
      auteurMasquages: auteurSignalement.masquages,
      cibleIdentifiant: cibleSignalement.identifiant,
      cibleMasquages: cibleSignalement.masquages,
      cibleStatut: cibleSignalement.statut,
    })
    .from(clovesSignalements)
    .innerJoin(auteurSignalement, eq(auteurSignalement.id, clovesSignalements.auteurId))
    .innerJoin(cibleSignalement, eq(cibleSignalement.id, clovesSignalements.cibleId))
    .where(eq(clovesSignalements.editionId, editionId))
    // Sans traitement d'abord (« false » avant « true »), puis les traités du plus récent au plus ancien.
    .orderBy(
      sql`${clovesSignalements.traiteLe} is not null`,
      desc(clovesSignalements.traiteLe),
      asc(clovesSignalements.creeLe),
      asc(clovesSignalements.id),
    );

  return Promise.all(
    signalements.map(async (s) => {
      const messages = await db
        .select({
          id: clovesMessages.id,
          expediteur: expediteurMessage.identifiant,
          contenu: clovesMessages.contenu,
          creeLe: clovesMessages.creeLe,
        })
        .from(clovesMessages)
        .innerJoin(expediteurMessage, eq(expediteurMessage.id, clovesMessages.expediteurId))
        // Date du signalement comparée en base : lue en JavaScript, elle serait tronquée à la milliseconde.
        .innerJoin(clovesSignalements, eq(clovesSignalements.id, s.id))
        .where(
          and(
            // Les deux sens de la paire signalée seulement.
            or(
              and(eq(clovesMessages.expediteurId, s.auteurId), eq(clovesMessages.destinataireId, s.cibleId)),
              and(eq(clovesMessages.expediteurId, s.cibleId), eq(clovesMessages.destinataireId, s.auteurId)),
            ),
            s.messageId !== null
              ? lte(clovesMessages.id, s.messageId)
              : lte(clovesMessages.creeLe, clovesSignalements.creeLe),
          ),
        )
        .orderBy(desc(clovesMessages.id))
        .limit(MESSAGES_PAR_SIGNALEMENT);

      return {
        id: s.id,
        creeLe: s.creeLe,
        motif: s.motif,
        traiteLe: s.traiteLe,
        decision: s.decision,
        auteur: { identifiant: s.auteurIdentifiant, masquages: s.auteurMasquages },
        cible: { identifiant: s.cibleIdentifiant, masquages: s.cibleMasquages, statut: s.cibleStatut },
        // Les plus récents ont été lus d'abord : remis dans l'ordre d'envoi.
        messages: messages.reverse().map((m) => ({ ...m, designe: m.id === s.messageId })),
      };
    }),
  );
}

/**
 * Classe sans suite le signalement `signalementId` (décision « classe »). Lève ErreurCloves s'il n'existe plus
 * ou s'il est déjà traité (classé, ou sa cible exclue) : l'écriture, conditionnée à l'absence de traitement,
 * ne garde qu'une décision même pour deux clics simultanés.
 */
export async function classerSignalement(signalementId: number): Promise<void> {
  // Un identifiant qui n'est pas un `integer` PostgreSQL (champ caché trafiqué) ne désigne aucun signalement :
  // refusé ici plutôt qu'en erreur de la base.
  if (!Number.isInteger(signalementId) || signalementId < 1 || signalementId > 2_147_483_647) {
    throw new ErreurCloves("Ce signalement n’existe plus.");
  }
  const [signalement] = await db
    .select({ traiteLe: clovesSignalements.traiteLe })
    .from(clovesSignalements)
    .where(eq(clovesSignalements.id, signalementId));
  if (!signalement) throw new ErreurCloves("Ce signalement n’existe plus.");
  if (signalement.traiteLe) throw new ErreurCloves(DEJA_TRAITE);

  const [classe] = await db
    .update(clovesSignalements)
    .set({ traiteLe: new Date(), decision: "classe" })
    .where(and(eq(clovesSignalements.id, signalementId), isNull(clovesSignalements.traiteLe)))
    .returning({ id: clovesSignalements.id });
  if (!classe) throw new ErreurCloves(DEJA_TRAITE);
}
