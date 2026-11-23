import "server-only";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  ancienMembres,
  clans,
  membres,
  messages,
  mouvementsEtoiles,
  numeroMembreSeq,
  paiements,
  typesActions,
  type Membre,
} from "./db/schema";
import { programmerNotification } from "./jobs";
import { signalerAMeta, type EvenementMeta } from "./meta-conversions";
import { messagesBienvenuePour } from "./messages-bienvenue";
import { genererMotDePasse, hacherMotDePasse } from "./mot-de-passe";
import { prixAdhesion } from "./parametres";
import { estOperateur, estPays, PAYS } from "./paiement/operateurs";
import { normaliserTelephone, telephoneValide } from "./telephone";
import { UNIVERS } from "./univers";
import { nomUniversPropose } from "./univers-culturels";

// Règles métier de l'adhésion : enregistrement du formulaire, puis confirmation du paiement.

/** Cookie qui relie ce navigateur au paiement en cours (ouvre la session une fois payé). */
export const COOKIE_ADHESION = "clans_adhesion";

/**
 * Montant réellement débité : le prix réglé dans l'admin.
 * Phase de test : MONTANT_DEBITE (ex. 500) le remplace, sans changer le prix affiché.
 * Au lancement, supprimer MONTANT_DEBITE dans Coolify.
 */
export async function montantADebiter(): Promise<number> {
  const configure = Number(process.env.MONTANT_DEBITE);
  return Number.isFinite(configure) && configure > 0 ? configure : prixAdhesion();
}

/** « clans-000012 », « CLANS 12 » ou « 12 » → « CLANS-000012 » ; null si vide. */
export function normaliserCodeParrainage(saisie: string | null | undefined): string | null {
  const code = (saisie ?? "").toUpperCase().replace(/\s+/g, "");
  if (!code) return null;
  const chiffres = code.replace(/^CLANS-?/, "");
  return /^\d{1,6}$/.test(chiffres) ? `CLANS-${chiffres.padStart(6, "0")}` : code;
}

const DELAI_MESSAGE_BIENVENUE_SECONDES = 3 * 3600; // « Quelques heures après l'adhésion »

// Messages d'erreur en français pour tout ce qui n'a pas de message dédié.
z.config(z.locales.fr());

/** Texte obligatoire : le même message que le champ soit absent ou vide. */
const texteRequis = (message: string, max = 80) =>
  z.string({ error: message }).trim().min(1, message).max(max);

const texteOptionnel = z
  .string()
  .trim()
  .max(500)
  .optional()
  .transform((v) => v || null);

/** Corps attendu par POST /api/paiement : le profil du formulaire et le moyen de paiement. */
export const demandeAdhesionSchema = z.object({
  prenom: texteRequis("Indique ton prénom."),
  nom: texteRequis("Indique ton nom."),
  email: z.email({ error: "Ton adresse email ne semble pas valide." }).trim().max(200),
  telephone: texteRequis("Indique ton numéro WhatsApp.", 30),
  ville: texteOptionnel,
  age: texteRequis("Indique ta tranche d’âge.", 20),
  interets: z
    .array(z.enum(UNIVERS.map((u) => u.id) as [string, ...string[]]), {
      error: "Sélectionne au moins un univers.",
    })
    .min(1, "Sélectionne au moins un univers."),
  // Univers culturel choisi parmi ceux de l'admin (facultatif).
  universId: z.number().int().positive().nullable().optional().transform((v) => v ?? null),
  attente: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((v) => v || null),
  // Numéro membre du parrain (facultatif).
  codeParrainage: z.string().trim().max(30).optional().transform(normaliserCodeParrainage),
  // Clan choisi parmi ceux de l'admin ; vide = « À définir ».
  clanId: z.number().int().positive().nullable().optional().transform((v) => v ?? null),
  charteAcceptee: z.literal(true, { error: "Tu dois accepter la charte de CLANS aventures." }),
  pays: z.string({ error: "Choisis ton pays." }).refine(estPays, "Pays non pris en charge."),
  operateur: z
    .string({ error: "Choisis ton opérateur Mobile Money." })
    .refine(estOperateur, "Opérateur non pris en charge."),
  telephonePaiement: texteRequis("Indique le numéro Mobile Money à débiter.", 30),
});

export type DemandeAdhesion = z.infer<typeof demandeAdhesionSchema>;

export class ErreurAdhesion extends Error {}

/** Inscription d'un ancien membre (liste préchargée) : le profil, sans moyen de paiement. */
export const demandeAncienSchema = demandeAdhesionSchema.omit({ pays: true, operateur: true, telephonePaiement: true });

/** Profil saisi à l'inscription ; le pays (du paiement) sert à lire le numéro WhatsApp, Côte d'Ivoire sinon. */
export type DemandeProfil = Omit<DemandeAdhesion, "pays" | "operateur" | "telephonePaiement"> & { pays?: string };

/**
 * Crée (ou met à jour) la fiche « en attente » et le paiement associé.
 * Une personne déjà membre avec ce numéro WhatsApp ne peut pas payer une seconde fois.
 */
export async function enregistrerDemande(
  demande: DemandeAdhesion,
  paiement: { reference: string; montant: number; devise: string; telephone: string },
) {
  return db.transaction(async (tx) => {
    const { membreId, telephone } = await enregistrerFiche(tx, demande);
    await tx.insert(paiements).values({
      reference: paiement.reference,
      membreId,
      montant: paiement.montant,
      devise: paiement.devise,
      operateur: demande.operateur,
      pays: demande.pays,
      telephone: paiement.telephone,
    });
    return { membreId, telephone };
  });
}

/**
 * Fiche « en attente » de l'inscription (créée, ou mise à jour si la personne avait déjà commencé) :
 * profil, refus des personnes déjà membres, parrain et clan vérifiés. Partagée par l'inscription
 * payante et l'inscription des anciens membres.
 */
export async function enregistrerFiche(
  tx: Transaction,
  demande: DemandeProfil,
): Promise<{ membreId: string; telephone: string }> {
  const indicatif = demande.pays && estPays(demande.pays) ? PAYS[demande.pays].indicatif : "225";
  const telephone = normaliserTelephone(demande.telephone, indicatif);
  if (!telephoneValide(telephone)) {
    throw new ErreurAdhesion("Ton numéro WhatsApp ne semble pas valide.");
  }

  const profil = {
    prenom: demande.prenom,
    nom: demande.nom,
    email: demande.email.toLowerCase(),
    telephone,
    ville: demande.ville,
    trancheAge: demande.age,
    interets: demande.interets,
    // Question « univers culturel de rattachement » retirée : colonnes conservées pour les anciennes fiches.
    appartenance: null,
    appartenanceAutre: null,
    // Le nom est enregistré (et non l'identifiant) : il reste lisible même si l'univers est supprimé.
    universADecouvrir: demande.universId ? await nomUniversPropose(demande.universId) : null,
    attente: demande.attente,
    charteAccepteeLe: new Date(),
    modifieLe: new Date(),
  };

  {
    const [existant] = await tx
      .select({ id: membres.id, statut: membres.statut })
      .from(membres)
      .where(eq(membres.telephone, telephone))
      .for("update")
      .limit(1);

    if (existant && existant.statut !== "en_attente") {
      throw new ErreurAdhesion(
        "Ce numéro WhatsApp est déjà membre de CLANS. Connecte-toi à ton espace membre.",
      );
    }

    // L'email sert à se connecter : il ne peut appartenir qu'à un seul membre.
    const [emailPris] = await tx
      .select({ id: membres.id })
      .from(membres)
      .where(and(eq(membres.email, profil.email), eq(membres.statut, "membre")))
      .limit(1);
    if (emailPris) {
      throw new ErreurAdhesion(
        "Cette adresse email est déjà utilisée par un membre. Connecte-toi à ton espace membre.",
      );
    }

    let parrainId: string | null = null;
    if (demande.codeParrainage) {
      const [parrain] = await tx
        .select({ id: membres.id })
        .from(membres)
        .where(and(eq(membres.numero, demande.codeParrainage), eq(membres.statut, "membre")))
        .limit(1);
      if (!parrain) {
        throw new ErreurAdhesion(
          "Ce code de parrainage n’existe pas. Vérifie-le auprès de ton parrain ou laisse le champ vide.",
        );
      }
      parrainId = parrain.id;
    }

    let clanId: number | null = null;
    if (!demande.clanId) {
      // Obligatoire dès qu'un clan est proposé (sinon l'inscription reste possible, clan « À définir »).
      const [unClan] = await tx.select({ id: clans.id }).from(clans).where(eq(clans.actif, true)).limit(1);
      if (unClan) throw new ErreurAdhesion("Choisis ton clan.");
    } else {
      const [clan] = await tx
        .select({ id: clans.id })
        .from(clans)
        .where(and(eq(clans.id, demande.clanId), eq(clans.actif, true)))
        .limit(1);
      if (!clan) throw new ErreurAdhesion("Ce clan n’est plus proposé. Choisis-en un autre.");
      clanId = clan.id;
    }

    const fiche = { ...profil, parrainId, clanId };
    let membreId: string;
    if (existant) {
      await tx.update(membres).set(fiche).where(eq(membres.id, existant.id));
      membreId = existant.id;
    } else {
      const [cree] = await tx.insert(membres).values(fiche).returning({ id: membres.id });
      membreId = cree.id;
    }

    return { membreId, telephone };
  }
}

/** Garde la dernière réponse de la passerelle, utile pour le support. */
export async function noterReponsePasserelle(reference: string, reponse: unknown) {
  await db
    .update(paiements)
    .set({ derniereReponse: reponse as object })
    .where(eq(paiements.reference, reference));
}

/** Paiement refusé ou annulé (sans effet s'il a déjà été confirmé). */
export async function marquerPaiementEchoue(reference: string, statut: "echoue" | "annule") {
  await db
    .update(paiements)
    .set({ statut })
    .where(and(eq(paiements.reference, reference), eq(paiements.statut, "en_attente")));
}

export type Confirmation =
  | { resultat: "confirme" | "deja_confirme"; membreId: string }
  | { resultat: "introuvable" | "montant_incorrect" };

/**
 * Paiement réussi : la personne devient membre (numéro, date d'adhésion, messages de bienvenue).
 * Idempotent : le webhook et la relecture du statut peuvent l'appeler tous les deux.
 * `montantRecu` (si la passerelle l'indique) doit couvrir le montant attendu.
 */
export async function confirmerPaiement(
  reference: string,
  montantRecu?: number,
): Promise<Confirmation> {
  // Mot de passe envoyé par email ; seule son empreinte est conservée en base.
  const motDePasse = genererMotDePasse();

  const confirmation = await db.transaction(async (tx) => {
    const [paiement] = await tx
      .select()
      .from(paiements)
      .where(eq(paiements.reference, reference))
      .for("update")
      .limit(1);

    if (!paiement) return { resultat: "introuvable" } as const;
    if (paiement.statut === "reussi") {
      return { resultat: "deja_confirme", membreId: paiement.membreId } as const;
    }
    if (montantRecu !== undefined && montantRecu < paiement.montant) {
      console.error("Adhésion : montant insuffisant", { reference, montantRecu, attendu: paiement.montant });
      return { resultat: "montant_incorrect" } as const;
    }

    await tx
      .update(paiements)
      .set({ statut: "reussi", confirmeLe: new Date() })
      .where(eq(paiements.reference, reference));

    // Déjà membre (ancien membre importé pendant que ce paiement était en cours) : on ne réactive
    // pas le compte (mot de passe, e-mails, étoiles du parrain) ; l'équipe rembourse ce paiement.
    const [actuel] = await tx
      .select({ statut: membres.statut })
      .from(membres)
      .where(eq(membres.id, paiement.membreId))
      .limit(1);
    if (actuel?.statut === "membre") {
      console.error("Adhésion : paiement reçu pour une personne déjà membre, à rembourser", {
        reference,
        membreId: paiement.membreId,
        montant: paiement.montant,
      });
      return { resultat: "deja_confirme", membreId: paiement.membreId } as const;
    }

    const membre = await activerMembre(tx, paiement.membreId, motDePasse, { recompenserParrain: true });
    return { resultat: "confirme", membreId: membre.id, membre, montant: paiement.montant } as const;
  });

  if (confirmation.resultat !== "confirme") return confirmation;

  await programmerEmailsAdhesion(confirmation.membre, motDePasse, reference);
  // Meta (API Conversions) : nouvelle inscription et paiement de l'adhésion, en arrière-plan.
  signalerAMeta(
    evenementInscriptionMeta(confirmation.membre),
    {
      nom: "Purchase",
      idEvenement: `paiement-${reference}`,
      chemin: "/inscription",
      personne: personneMeta(confirmation.membre),
      montant: confirmation.montant,
      contenu: "Adhésion CLANS",
    },
  );
  return { resultat: "confirme", membreId: confirmation.membre.id };
}

/** Coordonnées d'un membre pour l'API Conversions de Meta (hachées à l'envoi). */
export function personneMeta(membre: Membre): EvenementMeta["personne"] {
  return {
    email: membre.email,
    telephone: membre.telephone,
    prenom: membre.prenom,
    nom: membre.nom,
    ville: membre.ville,
    idExterne: membre.id,
  };
}

/** « Inscription terminée » pour Meta : un seul événement par membre, quel que soit le parcours. */
export function evenementInscriptionMeta(membre: Membre): EvenementMeta {
  return {
    nom: "CompleteRegistration",
    idEvenement: `adhesion-${membre.id}`,
    chemin: "/inscription",
    personne: personneMeta(membre),
    contenu: "Adhésion CLANS",
  };
}

/**
 * La personne devient membre : statut, numéro (conservé, sinon le suivant de la séquence), date
 * d'adhésion, mot de passe, messages de bienvenue de l'admin et, si demandé, récompense du parrain.
 * Partagé par l'adhésion en ligne et l'import des anciens membres.
 */
export async function activerMembre(
  tx: Transaction,
  membreId: string,
  motDePasse: string,
  options: {
    numero?: string | null;
    adhereLe?: Date | null;
    recompenserParrain: boolean;
    /** Empreinte déjà calculée (import : hachage hors du fil principal, avant la transaction). */
    empreinte?: string;
  },
): Promise<Membre> {
  const numero = options.numero ?? (await numeroPour(tx, membreId));
  const [membre] = await tx
    .update(membres)
    .set({
      statut: "membre",
      numero,
      adhereLe: options.adhereLe ? options.adhereLe : sql`coalesce(${membres.adhereLe}, now())`,
      motDePasseHash: options.empreinte ?? hacherMotDePasse(motDePasse),
      modifieLe: new Date(),
    })
    .where(eq(membres.id, membreId))
    .returning();

  // Messages de bienvenue réglés dans l'admin, dans l'ordre, variables remplacées pour ce membre.
  const bienvenue = await messagesBienvenuePour(tx, membre);
  if (bienvenue.length > 0) {
    await tx.insert(messages).values(bienvenue.map((message) => ({ ...message, membreId: membre.id })));
  }

  if (options.recompenserParrain && membre.parrainId) await recompenserParrain(tx, membre);
  return membre;
}

/**
 * Numéro du membre : le sien s'il en a déjà un, sinon le prochain numéro libre de la séquence.
 * Les numéros déjà pris (anciens membres importés, séquence en retard) sont sautés.
 */
async function numeroPour(tx: Transaction, membreId: string): Promise<string> {
  const [actuel] = await tx.select({ numero: membres.numero }).from(membres).where(eq(membres.id, membreId)).limit(1);
  if (actuel?.numero) return actuel.numero;
  for (let essai = 0; essai < 1000; essai += 1) {
    const { rows } = await tx.execute<{ numero: string }>(
      sql`select 'CLANS-' || lpad(nextval(${numeroMembreSeq.seqName})::text, 6, '0') as numero`,
    );
    const candidat = rows[0].numero;
    const [pris] = await tx.select({ id: membres.id }).from(membres).where(eq(membres.numero, candidat)).limit(1);
    // Numéro réservé à un ancien membre de la liste qui ne s'est pas encore inscrit.
    const [reserve] = await tx
      .select({ id: ancienMembres.id })
      .from(ancienMembres)
      .where(and(eq(ancienMembres.numero, candidat), isNull(ancienMembres.utiliseLe)))
      .limit(1);
    if (!pris && !reserve) return candidat;
  }
  throw new Error("Aucun numéro membre libre trouvé après 1 000 essais.");
}

/** Après l'activation : e-mail d'accès tout de suite, e-mail de bienvenue quelques heures plus tard (via la file). */
export async function programmerEmailsAdhesion(membre: Membre, motDePasse: string, reference?: string) {
  try {
    await programmerNotification({
      modele: "acces",
      email: membre.email,
      prenom: membre.prenom,
      numero: membre.numero ?? "",
      motDePasse,
    });
    await programmerNotification(
      { modele: "bienvenue", email: membre.email, prenom: membre.prenom },
      DELAI_MESSAGE_BIENVENUE_SECONDES,
    );
  } catch (erreur) {
    // L'adhésion est enregistrée : un échec d'envoi ne doit pas la faire échouer.
    console.error("Adhésion : emails non programmés", { reference, membreId: membre.id, erreur });
  }
}

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Parrainage : une étoile (barème « Parrainage membre ») toutes les deux adhésions confirmées.
 * Après la première, l'étoile est « chargée à moitié » ; à la deuxième, elle est gagnée.
 */
async function recompenserParrain(
  tx: Transaction,
  filleul: { id: string; prenom: string; nom: string; parrainId: string | null },
) {
  if (!filleul.parrainId) return;
  const parrainId = filleul.parrainId;
  const [action] = await tx
    .select()
    .from(typesActions)
    .where(and(eq(typesActions.code, "parrainage"), eq(typesActions.actif, true)))
    .limit(1);
  if (!action || action.etoiles === 0) return;

  // Verrou sur le parrain : deux adhésions confirmées en même temps ne forment pas deux fois la même paire.
  await tx.select({ id: membres.id }).from(membres).where(eq(membres.id, parrainId)).for("update");
  const [{ total }] = await tx
    .select({ total: count() })
    .from(membres)
    .where(and(eq(membres.parrainId, parrainId), eq(membres.statut, "membre")));

  const nomFilleul = `${filleul.prenom} ${filleul.nom[0] ?? ""}.`.trim();
  const pluriel = Math.abs(action.etoiles) > 1 ? "s" : "";

  if (total % 2 === 1) {
    await tx.insert(messages).values({
      membreId: parrainId,
      titre: "Ton filleul a rejoint CLANS !",
      contenu: `${nomFilleul} vient de confirmer son adhésion avec ton code de parrainage. Ton étoile est chargée à moitié : encore une adhésion et elle est à toi. Merci de faire grandir l’aventure !`,
      type: "star",
    });
    return;
  }

  // Deuxième adhésion de la paire : l'étoile est gagnée (une seule fois par filleul, même si l'appel est rejoué).
  const ajoute = await tx
    .insert(mouvementsEtoiles)
    .values({
      membreId: parrainId,
      libelle: `Parrainage — 2 adhésions confirmées (dont ${nomFilleul})`,
      variation: action.etoiles,
      typeActionId: action.id,
      filleulId: filleul.id,
    })
    .onConflictDoNothing()
    .returning({ id: mouvementsEtoiles.id });

  if (ajoute.length > 0) {
    await tx.insert(messages).values({
      membreId: parrainId,
      titre: `+${action.etoiles} étoile${pluriel} grâce au parrainage !`,
      contenu: `${nomFilleul} vient de confirmer son adhésion avec ton code de parrainage : c’est ta deuxième adhésion, ton étoile est complète. Tu gagnes ${action.etoiles} étoile${pluriel}. Merci de faire grandir l’aventure !`,
      type: "star",
    });
  }
}
