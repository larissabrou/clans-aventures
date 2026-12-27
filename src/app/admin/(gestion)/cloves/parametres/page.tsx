import type { Metadata } from "next";
import { INTERETS_CLOVES } from "@/lib/cloves/regles";
import { Carte, EnTete } from "../../ui";
import { NavigationCloves } from "../navigation-cloves";

export const metadata: Metadata = { title: "CLOVES — paramètres" };

// Rubrique de la spec 5.8, minimale au départ (choix du concepteur) : les centres d'intérêt sont fixés dans le
// code (INTERETS_CLOVES), montrés ici en lecture seule. Aucune donnée lue en base.
export default function ParametresClovesAdmin() {
  return (
    <>
      <EnTete titre="CLOVES — paramètres" />
      <NavigationCloves actif="parametres" editionId={null} />
      <Carte titre="Centres d’intérêt" className="mb-6">
        <p className="mb-4 text-sm text-ivoire/70">Proposés à l’inscription, communs à toutes les éditions.</p>
        <ul className="flex flex-wrap gap-2">
          {INTERETS_CLOVES.map((interet) => (
            <li key={interet} className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold">
              {interet}
            </li>
          ))}
        </ul>
      </Carte>
      <p className="text-sm text-ivoire/70">Les textes des emails se modifient dans le code pour l’instant.</p>
    </>
  );
}
