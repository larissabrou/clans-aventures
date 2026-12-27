// Accès à l'espace CLOVES : un membre connecté y entre par sa session membre (inscription faite depuis son
// espace membre) ; tout participant (membre ou non, même suspendu) peut aussi ouvrir une session CLOVES avec un
// code à 6 chiffres reçu par email.
import "server-only";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import { and, desc, eq, gt, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { emettreCode, empreinteJeton, membreConnecte, validerCode } from "../auth";
import { db } from "../db";
import { clovesEditions, clovesParticipants, clovesSessions } from "../db/schema";
import { enProduction } from "../env";
import { envoyerNotification } from "../notifications";
import type { EditionCloves } from "./editions";
import type { ParticipantCloves } from "./participants";
import { etatEspace } from "./regles";

const COOKIE_CLOVES = "clans_cloves";
const DUREE_SESSION_JOURS = 30;
/**
 * Le cookie n'est envoyé qu'aux pages de /cloves : le navigateur appelle donc les routes de paiement par
 * /cloves/api/paiement (réécrites vers /api/cloves/paiement), jamais directement sous /api.
 */
export const CHEMIN_COOKIE_CLOVES = "/cloves";

export type ParticipantConnecte = ParticipantCloves & { edition: EditionCloves };

const normaliser = (email: string) => email.trim().toLowerCase();
// Préfixe : un code demandé pour l'espace membre ne vaut pas ici, et inversement.
const identifiantCode = (email: string) => `cloves:${email}`;

/** Participations comptées : toutes sauf les inscriptions refusées ou annulées. */
const participationActive = notInArray(clovesParticipants.statut, ["refuse", "annule"]);

/** Participation la plus récente répondant à ce critère, avec son édition. */
async function participationOu(critere: SQL | undefined): Promise<ParticipantConnecte | null> {
  if (!critere) return null; // jamais « n'importe quelle participation »
  const [ligne] = await db
    .select({ participant: clovesParticipants, edition: clovesEditions })
    .from(clovesParticipants)
    .innerJoin(clovesEditions, eq(clovesParticipants.editionId, clovesEditions.id))
    .where(and(critere, participationActive))
    .orderBy(desc(clovesParticipants.creeLe))
    .limit(1);
  return ligne ? { ...ligne.participant, edition: ligne.edition } : null;
}

const participationDeEmail = (email: string) => participationOu(eq(clovesParticipants.email, email));

// ---------- Sessions ----------

async function ouvrirSessionCloves(email: string) {
  const jeton = randomBytes(32).toString("base64url");
  const expireLe = new Date(Date.now() + DUREE_SESSION_JOURS * 24 * 3600 * 1000);
  await db.insert(clovesSessions).values({ id: empreinteJeton(jeton), email, expireLe });

  (await cookies()).set(COOKIE_CLOVES, jeton, {
    httpOnly: true,
    secure: enProduction,
    sameSite: "lax",
    path: CHEMIN_COOKIE_CLOVES,
    expires: expireLe,
  });
}

export async function fermerSessionCloves(): Promise<void> {
  const magasin = await cookies();
  const jeton = magasin.get(COOKIE_CLOVES)?.value;
  if (jeton) await db.delete(clovesSessions).where(eq(clovesSessions.id, empreinteJeton(jeton)));
  magasin.delete({ name: COOKIE_CLOVES, path: CHEMIN_COOKIE_CLOVES });
}

/** Email de la session CLOVES ouverte dans ce navigateur (cookie, puis session non expirée), ou null. */
async function emailSessionCloves(): Promise<string | null> {
  const jeton = (await cookies()).get(COOKIE_CLOVES)?.value;
  if (!jeton) return null;
  const [session] = await db
    .select({ email: clovesSessions.email })
    .from(clovesSessions)
    // now() côté PostgreSQL : Next.js interdit new Date() pendant le pré-rendu des pages.
    .where(and(eq(clovesSessions.id, empreinteJeton(jeton)), gt(clovesSessions.expireLe, sql`now()`)))
    .limit(1);
  return session?.email ?? null;
}

/**
 * Critère des participations de la personne connectée dans ce navigateur, ou undefined : celles que sa session
 * membre a inscrites (`inscritParMembreId`, inscription depuis Bon plan), et celles de l'adresse de sa session
 * CLOVES (code reçu à cette adresse). Jamais d'après l'email ou le téléphone de la fiche membre : l'adresse d'une
 * fiche n'est pas vérifiée (une adhésion peut être payée avec l'email d'un autre, qui n'ouvre donc pas son
 * espace), et le rattachement fait au paiement (tarifPour, par le seul téléphone ou l'email) fixe le tarif sans
 * ouvrir l'espace. Une inscription faite hors de la session membre s'ouvre par le code envoyé à son adresse.
 */
const criterePersonneConnectee = cache(async (): Promise<SQL | undefined> => {
  const [membre, emailSession] = await Promise.all([membreConnecte(), emailSessionCloves()]);
  const criteres: SQL[] = [];
  if (membre) criteres.push(eq(clovesParticipants.inscritParMembreId, membre.id));
  if (emailSession) criteres.push(eq(clovesParticipants.email, emailSession));
  return criteres.length ? or(...criteres) : undefined;
});

/**
 * Partie de l'espace pour laquelle on lit le participant : « accueil » (Accueil, en-tête, paiement), ou
 * « onglets » (Profils, Matchs, Final, conversations et leurs actions), voir participantConnecte.
 */
export type PorteeEspace = "accueil" | "onglets";

/**
 * Participant connecté, lu une seule fois par requête, par la session membre et par la session CLOVES à la fois
 * (criterePersonneConnectee) : la participation la plus récente des deux qui n'est ni refusée ni annulée, avec
 * son édition. Une session membre ouverte ne masque donc pas une inscription plus récente faite sous une autre
 * adresse.
 *
 * Portée « onglets » : la même, sauf quand la personne s'est inscrite à l'édition suivante pendant la lecture
 * seule de la précédente (spec 5.11 : l'espace reste consultable 30 jours après le rendez-vous). Tant que la
 * sélection de la nouvelle édition n'est pas ouverte (ses onglets n'ont encore rien à montrer), Profils, Matchs,
 * Final et les conversations restent ceux de la participation confirmée précédente encore consultable.
 */
export const participantConnecte = cache(
  async (portee: PorteeEspace = "accueil"): Promise<ParticipantConnecte | null> => {
    const critere = await criterePersonneConnectee();
    const actuel = await participationOu(critere);
    if (portee === "accueil" || !actuel) return actuel;

    const maintenant = new Date();
    if (maintenant.getTime() >= actuel.edition.selectionOuverteLe.getTime()) return actuel;
    const [precedente] = await db
      .select({ participant: clovesParticipants, edition: clovesEditions })
      .from(clovesParticipants)
      .innerJoin(clovesEditions, eq(clovesParticipants.editionId, clovesEditions.id))
      .where(and(critere, ne(clovesParticipants.id, actuel.id), eq(clovesParticipants.statut, "confirme")))
      .orderBy(desc(clovesParticipants.creeLe))
      .limit(1);
    if (!precedente || etatEspace(precedente.edition, maintenant) !== "lecture_seule") return actuel;
    return { ...precedente.participant, edition: precedente.edition };
  },
);

/**
 * Pages et actions de l'espace CLOVES (participant de la portée `portee`, voir participantConnecte) : renvoie
 * vers /cloves/connexion si aucun participant n'est connecté, vers
 * /cloves/terminee une fois l'espace fermé (30 jours après le rendez-vous). Pas de connection() ici (elle lève
 * hors requête) : new Date() suit la lecture des cookies par participantConnecte, qui arrête déjà le pré-rendu.
 */
export async function exigerParticipant(portee: PorteeEspace = "accueil"): Promise<ParticipantConnecte> {
  const participant = await participantConnecte(portee);
  if (!participant) redirect("/cloves/connexion");
  if (etatEspace(participant.edition, new Date()) === "termine") redirect("/cloves/terminee");
  return participant;
}

// ---------- Connexion par code ----------

/**
 * Envoie un code à 6 chiffres à `email` s'il est celui d'un participant. Même réponse que l'adresse soit inscrite
 * ou non : on ne révèle pas qui participe à CLOVES. L'email part sans être attendu (envoyerSansAttendre) : la
 * réponse ne dure pas le temps d'un envoi SMTP, qui trahirait sinon une adresse inscrite. Le code est enregistré
 * avant la réponse ; un envoi en échec est journalisé.
 */
export async function envoyerCodeCloves(email: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const adresse = normaliser(email);
  if (!(await participationDeEmail(adresse))) return { ok: true };

  const emission = await emettreCode(identifiantCode(adresse));
  if (!emission.ok) return emission;
  // Envoi immédiat (pas de file d'attente : la personne attend le code devant l'écran), mais hors de la réponse.
  envoyerSansAttendre(envoyerNotification({ modele: "cloves-code", email: adresse, code: emission.code }));
  return { ok: true };
}

/**
 * Laisse `envoi` (déjà lancé) se terminer après la réponse : after() garde la requête Next.js en vie jusqu'à sa
 * fin ; hors requête (tâche, test), il se termine simplement en arrière-plan. Un échec est journalisé.
 */
function envoyerSansAttendre(envoi: Promise<unknown>) {
  const suivi = Promise.resolve(envoi).catch((erreur) => console.error("CLOVES : envoi du code impossible", erreur));
  try {
    after(suivi);
  } catch {
    // Hors requête Next.js : rien à prolonger.
  }
}

/** Vérifie le code et ouvre la session CLOVES (Server Function ou route uniquement : pose un cookie). */
export async function connexionCloves(email: string, code: string): Promise<boolean> {
  const adresse = normaliser(email);
  if (!(await participationDeEmail(adresse))) return false;
  if (!(await validerCode(identifiantCode(adresse), code))) return false;
  await ouvrirSessionCloves(adresse);
  return true;
}
