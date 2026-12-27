// Profils anonymes de CLOVES : ce qu'un participant confirmé découvre des participants de l'autre genre
// (onglet Profils, spec 5.5), et ses choix d'un cœur (sélections, spec 5.6). Un autre participant n'y est
// désigné que par son identifiant CLV.
import "server-only";
import { and, count, eq, isNotNull, ne, sql } from "drizzle-orm";
import { db, type Transaction } from "../db";
import { clovesParticipants, clovesSelections } from "../db/schema";
import { ErreurCloves } from "./editions";
import { ageLe, genreOppose, masquerCoordonnees, phaseEdition } from "./regles";
import type { ParticipantConnecte } from "./sessions";

/** Carte d'un profil : rien qui permette de reconnaître la personne (ni nom, ni contact, ni id). */
export type ProfilAnonyme = {
  identifiant: string;
  /** Âge au jour du rendez-vous, comme à l'inscription. */
  age: number;
  interets: string[];
  /** Coordonnées masquées (presentationAnonyme). */
  presentation: string | null;
  /** Ce profil fait partie de mes choix ; un choix reçu n'apparaît jamais. */
  selectionne: boolean;
};

/**
 * Présentation telle qu'un autre participant la lit : coordonnées masquées, par défense en profondeur.
 * L'inscription refuse déjà une présentation qui en contient, mais une présentation acceptée avant un
 * durcissement des règles de masquage, ou écrite hors du formulaire, ne part jamais en clair. Le prénom et
 * le nom de l'auteur ne sont pas cherchés : l'identité d'un autre participant n'est jamais lue.
 */
export function presentationAnonyme(presentation: string | null): string | null {
  return presentation === null ? null : masquerCoordonnees(presentation).texte;
}

/**
 * Profil compatible avec `p` (condition sur `clovesParticipants`) : même édition, autre genre, confirmé (ni
 * exclu ni annulé), jamais lui-même, avec un identifiant et une date de naissance (effacée par la purge J+90 :
 * plus d'âge à montrer). La même règle choisit les profils montrés, ceux qu'on peut choisir et les choix qui
 * comptent dans la limite.
 */
function profilCompatible(p: Pick<ParticipantConnecte, "id" | "editionId" | "genre">) {
  return and(
    eq(clovesParticipants.editionId, p.editionId),
    eq(clovesParticipants.genre, genreOppose(p.genre)),
    eq(clovesParticipants.statut, "confirme"),
    ne(clovesParticipants.id, p.id),
    isNotNull(clovesParticipants.identifiant),
    isNotNull(clovesParticipants.dateNaissance),
  );
}

/**
 * Profils compatibles avec `p` : même édition, autre genre, confirmés (ni exclus ni annulés), jamais lui-même.
 * Aucun avant l'ouverture de la sélection, ni pour un participant qui n'est pas (ou plus) confirmé ; après
 * la révélation des matchs, ils restent lisibles. Colonnes choisies une à une : l'identité réelle d'un autre
 * participant n'est jamais lue, et sa présentation est rendue coordonnées masquées. Ordre mélangé, stable
 * pour un même participant et propre à chacun (empreinte de la paire), pour qu'aucun profil ne soit
 * toujours en tête.
 */
export async function profilsVisibles(p: ParticipantConnecte): Promise<ProfilAnonyme[]> {
  if (p.statut !== "confirme" || new Date() < p.edition.selectionOuverteLe) return [];

  const lignes = await db
    .select({
      identifiant: clovesParticipants.identifiant,
      dateNaissance: clovesParticipants.dateNaissance,
      interets: clovesParticipants.interets,
      presentation: clovesParticipants.presentation,
      selectionne: sql<boolean>`${clovesSelections.id} is not null`,
    })
    .from(clovesParticipants)
    // Mon choix vers ce profil, s'il existe (au plus un : la paire auteur → cible est unique). Une jointure
    // plutôt qu'un « exists » : Drizzle ne préfixe pas les colonnes d'une requête sur une seule table, et
    // l'« id » du profil s'y confondrait avec celui de la sélection.
    .leftJoin(
      clovesSelections,
      and(eq(clovesSelections.auteurId, p.id), eq(clovesSelections.cibleId, clovesParticipants.id)),
    )
    .where(profilCompatible(p))
    .orderBy(sql`md5(${p.id}::text || ${clovesParticipants.id}::text)`);

  return lignes.flatMap(({ identifiant, dateNaissance, interets, presentation, selectionne }) =>
    identifiant && dateNaissance
      ? [
          {
            identifiant,
            age: ageLe(dateNaissance, p.edition.rendezVousLe),
            interets,
            presentation: presentationAnonyme(presentation),
            selectionne,
          },
        ]
      : [],
  );
}

/**
 * Choix de `p` qui comptent : ceux vers un profil encore compatible. Un profil choisi puis exclu ou annulé
 * disparaît de l'onglet et libère sa place dans la limite (son cœur ne bloque pas un autre choix).
 */
async function selectionsComptees(tx: Transaction, p: ParticipantConnecte): Promise<number> {
  const [{ total }] = await tx
    .select({ total: count() })
    .from(clovesSelections)
    .innerJoin(clovesParticipants, eq(clovesParticipants.id, clovesSelections.cibleId))
    .where(and(eq(clovesSelections.auteurId, p.id), profilCompatible(p)));
  return total;
}

/**
 * Cœur sur le profil `identifiantCible` : ajoute le choix de `p` s'il n'existe pas, le retire sinon.
 * `total` : choix de `p` qui comptent après l'opération (compteur « 3 / 5 sélections »). Lève ErreurCloves
 * (message affichable) hors de la phase sélection (avant, rien à choisir ; après la révélation des matchs, les
 * choix sont figés), si `p` n'est plus confirmé, si le profil n'est pas (ou plus) compatible, ou si un ajout
 * dépasserait la limite de l'édition.
 */
export async function basculerSelection(
  p: ParticipantConnecte,
  identifiantCible: string,
): Promise<{ selectionne: boolean; total: number }> {
  if (phaseEdition(p.edition, new Date()) !== "selection") {
    throw new ErreurCloves("La sélection des profils n’est pas ouverte en ce moment.");
  }

  // Toutes les lectures passent par `tx` : une requête par `db` pendant la transaction attendrait sa fin
  // (PGlite, une seule connexion).
  return db.transaction(async (tx) => {
    // Statut relu en base, ligne verrouillée : une exclusion après l'ouverture de la page est vue, et deux
    // cœurs du même participant (deux onglets) passent l'un après l'autre, chacun comptant les choix laissés
    // par le précédent : jamais plus que la limite. FOR NO KEY UPDATE : sérialise les cœurs d'un même
    // participant sans bloquer le contrôle de clé étrangère (FOR KEY SHARE) d'un cœur qui le vise ; avec
    // FOR UPDATE, deux cœurs croisés simultanés s'attendraient l'un l'autre (interblocage, erreur 40P01).
    const [moi] = await tx
      .select({ statut: clovesParticipants.statut })
      .from(clovesParticipants)
      .where(eq(clovesParticipants.id, p.id))
      .for("no key update");
    if (moi?.statut !== "confirme") {
      throw new ErreurCloves("Ta participation doit être confirmée pour choisir des profils.");
    }

    // Cherché dans l'édition de `p` seulement : le même CLV-… d'une autre édition n'est jamais visé.
    const [cible] = await tx
      .select({ id: clovesParticipants.id })
      .from(clovesParticipants)
      .where(and(profilCompatible(p), eq(clovesParticipants.identifiant, identifiantCible)))
      .limit(1);
    if (!cible) throw new ErreurCloves("Ce profil n’est plus disponible.");

    const retires = await tx
      .delete(clovesSelections)
      .where(and(eq(clovesSelections.auteurId, p.id), eq(clovesSelections.cibleId, cible.id)))
      .returning({ id: clovesSelections.id });
    const selectionne = retires.length === 0;
    if (selectionne) {
      const max = p.edition.selectionsMax;
      if ((await selectionsComptees(tx, p)) >= max) {
        throw new ErreurCloves(`Limite atteinte (${max} / ${max}) : retire un cœur pour en choisir un autre.`);
      }
      await tx.insert(clovesSelections).values({ editionId: p.editionId, auteurId: p.id, cibleId: cible.id });
    }

    return { selectionne, total: await selectionsComptees(tx, p) };
  });
}
