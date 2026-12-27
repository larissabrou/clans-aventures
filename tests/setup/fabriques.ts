import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import { formaterIdentifiant } from "@/lib/cloves/regles";
import { clovesEditions, clovesParticipants, evenements, membres } from "@/lib/db/schema";
import type { BaseDeTest } from "./db";

let compteur = 0;

const dans = (jours: number) => new Date(Date.now() + jours * 24 * 3600 * 1000);

/** Date de naissance (AAAA-MM-JJ, UTC) de quelqu'un qui a `ans` ans aujourd'hui. */
function neIlYa(ans: number): string {
  const maintenant = new Date();
  const naissance = new Date(
    Date.UTC(maintenant.getUTCFullYear() - ans, maintenant.getUTCMonth(), maintenant.getUTCDate()),
  );
  // Un 29 février tombe au 1er mars d'une année non bissextile : on revient au 28 février.
  if (naissance.getUTCMonth() !== maintenant.getUTCMonth()) naissance.setUTCDate(0);
  return naissance.toISOString().slice(0, 10);
}

/** Membre actif (adhésion payée), avec un téléphone et un e-mail uniques. */
export async function creerMembre(db: BaseDeTest, valeurs: Partial<typeof membres.$inferInsert> = {}) {
  compteur += 1;
  const [membre] = await db
    .insert(membres)
    .values({
      prenom: "Olly",
      nom: "Angba",
      email: `membre${compteur}@example.com`,
      telephone: `22507000000${String(compteur).padStart(2, "0")}`,
      statut: "membre",
      numero: `CLANS-${String(compteur).padStart(6, "0")}`,
      charteAccepteeLe: new Date(),
      ...valeurs,
    })
    .returning();
  return membre;
}

/** Sortie publique payante à venir (dans 30 jours), 20 000 FCFA et 30 places par défaut. */
export async function creerSortie(db: BaseDeTest, valeurs: Partial<typeof evenements.$inferInsert> = {}) {
  const [sortie] = await db
    .insert(evenements)
    .values({
      titre: "Notre Night Clans",
      date: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      lieu: "Abidjan, Cocody",
      prix: 20000,
      places: 30,
      ...valeurs,
    })
    .returning();
  return sortie;
}

/**
 * Édition CLOVES publiée, ouverte aux inscriptions : rendez-vous dans 50 jours, inscriptions fermées dans 20,
 * sélection dans 25, matchs dans 35, choix final du 40e au 43e jour ; 20 / 20 places, 15 000 / 25 000 FCFA,
 * 25–45 ans, 5 sélections.
 */
export async function creerEditionCloves(
  db: BaseDeTest,
  valeurs: Partial<typeof clovesEditions.$inferInsert> = {},
): Promise<EditionCloves> {
  const [edition] = await db
    .insert(clovesEditions)
    .values({
      titre: "Édition février 2027",
      accroche: "Là où les belles histoires commencent.",
      rendezVousLe: dans(50),
      finLe: null,
      lieu: "Abidjan",
      placesFemmes: 20,
      placesHommes: 20,
      ageMin: 25,
      ageMax: 45,
      prixMembre: 15_000,
      prixNonMembre: 25_000,
      reglement: "Règlement CLOVES de test.",
      selectionsMax: 5,
      inscriptionsFermeesLe: dans(20),
      selectionOuverteLe: dans(25),
      matchsRevelesLe: dans(35),
      choixFinalOuvertLe: dans(40),
      choixFinalFermeLe: dans(43),
      statut: "publiee",
      ...valeurs,
    })
    .returning();
  return edition;
}

/**
 * Participante CLOVES confirmée (paiement reçu) de 30 ans, avec un identifiant CLV, un e-mail et un téléphone uniques.
 * Avec un `membreId`, l'inscription est faite par la session de ce membre (Bon plan : `inscritParMembreId`, qui ouvre
 * son espace sans code), sauf `inscritParMembreId` donné (null : rattachée au paiement seulement).
 */
export async function creerParticipantCloves(
  db: BaseDeTest,
  editionId: number,
  valeurs: Partial<typeof clovesParticipants.$inferInsert> = {},
): Promise<ParticipantCloves> {
  compteur += 1;
  const [participant] = await db
    .insert(clovesParticipants)
    .values({
      editionId,
      prenom: "Awa",
      nom: "Koné",
      email: `cloves${compteur}@example.com`,
      telephone: `22505000000${String(compteur).padStart(2, "0")}`,
      dateNaissance: neIlYa(30),
      genre: "femme",
      interets: ["Nature", "Musique", "Danse"],
      presentation: "J’aime la nature et les soirées entre amis.",
      statut: "confirme",
      identifiant: formaterIdentifiant(compteur),
      reglementAccepteLe: new Date(),
      confirmeLe: new Date(),
      inscritParMembreId: valeurs.membreId ?? null,
      ...valeurs,
    })
    .returning();
  return participant;
}
