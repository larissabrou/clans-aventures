import type { Metadata } from "next";
import { EnTete, Vide } from "../../ui";
import { NavigationCloves } from "../navigation-cloves";

export const metadata: Metadata = { title: "CLOVES — cadeaux et attentions" };

// Rubrique prévue par la spec 5.8, ouverte avec la boutik clan (deuxième projet) : aucune donnée lue ici.
export default function CadeauxClovesAdmin() {
  return (
    <>
      <EnTete titre="CLOVES — cadeaux et attentions" />
      <NavigationCloves actif="cadeaux" editionId={null} />
      <Vide texte="Bientôt disponible, avec la boutik clan." />
    </>
  );
}
