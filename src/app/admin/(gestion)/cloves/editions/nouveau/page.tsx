import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { BoutonEnvoi, FormulaireAdmin } from "../../../formulaire";
import { Carte, EnTete } from "../../../ui";
import { actionCreerEditionCloves } from "../../actions";
import { ChampsEdition } from "../champs-edition";

export const metadata: Metadata = { title: "Nouvelle édition CLOVES" };

export default function NouvelleEditionCloves() {
  return (
    <>
      <Link href="/admin/cloves/editions" className="mb-4 inline-flex items-center gap-2 text-sm text-sable hover:text-ivoire">
        <ArrowLeft className="size-4" />
        Toutes les éditions
      </Link>
      <EnTete
        titre="Nouvelle édition CLOVES"
        texte="Elle est créée en brouillon : relis-la, ajoute l’affiche si besoin, puis publie-la depuis sa page."
      />

      <Carte>
        <FormulaireAdmin action={actionCreerEditionCloves} className="grid gap-5">
          <ChampsEdition />
          <div>
            <BoutonEnvoi>Créer l’édition</BoutonEnvoi>
          </div>
        </FormulaireAdmin>
      </Carte>
    </>
  );
}
