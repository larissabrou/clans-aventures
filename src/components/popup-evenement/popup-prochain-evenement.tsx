import { connection } from "next/server";
import { dateImageEdition, editionPubliee, urlImageEdition } from "@/lib/cloves/editions";
import { phaseEdition } from "@/lib/cloves/regles";
import { formaterDateHeure } from "@/lib/membres";
import { sortiesPubliques } from "@/lib/sorties";
import { versAffichage } from "@/lib/sorties-affichage";
import { FenetreEvenement, type EvenementPopup } from "./fenetre-evenement";

/**
 * Prochain événement à mettre en avant à l'arrivée sur l'accueil : le plus proche par date entre l'édition CLOVES
 * ouverte aux inscriptions et la prochaine sortie publique. Rien s'il n'y a ni l'un ni l'autre.
 */
export async function prochainEvenement(maintenant: Date): Promise<EvenementPopup | null> {
  const [sorties, edition] = await Promise.all([sortiesPubliques(), editionPubliee()]);
  const candidats: (EvenementPopup & { quand: number })[] = [];

  if (edition && phaseEdition(edition, maintenant) === "inscriptions") {
    candidats.push({
      cle: `cloves-${edition.id}`,
      surtitre: "CLOVES · Rencontres",
      titre: edition.titre,
      date: formaterDateHeure(edition.rendezVousLe),
      image: urlImageEdition(edition.id, await dateImageEdition(edition.id)),
      // Partie CLOVES du site (suivi différent) : chargement complet, voir estPageSuivie.
      href: "/cloves",
      action: "Tenter l’expérience",
      quand: edition.rendezVousLe.getTime(),
    });
  }

  const sortie = sorties[0];
  if (sortie) {
    const affichee = versAffichage(sortie);
    candidats.push({
      cle: `sortie-${sortie.id}`,
      surtitre: "Prochaine sortie",
      titre: affichee.titre,
      date: affichee.date,
      image: affichee.image,
      href: `/sorties?sortie=${sortie.id}`,
      action: "Voir la sortie",
      quand: sortie.date.getTime(),
    });
  }

  if (candidats.length === 0) return null;
  const suivant = candidats.reduce((a, b) => (b.quand < a.quand ? b : a));
  return { cle: suivant.cle, surtitre: suivant.surtitre, titre: suivant.titre, date: suivant.date,
    image: suivant.image, href: suivant.href, action: suivant.action };
}

/** Popup de l'accueil : lue en base à chaque requête, derrière <Suspense>. */
export async function PopupProchainEvenement() {
  await connection(); // la phase de l'édition CLOVES dépend de l'heure de la requête
  const evenement = await prochainEvenement(new Date());
  return evenement ? <FenetreEvenement evenement={evenement} /> : null;
}
