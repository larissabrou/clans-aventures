import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ArrowLeft } from "lucide-react";
import { exigerAdmin } from "@/lib/admin";
import { dateImageEdition, editionParId, IDENTIFIANT_EDITION_MAX, urlImageEdition } from "@/lib/cloves/editions";
import { LIBELLES_PHASE, phaseEdition } from "@/lib/cloves/regles";
import { formaterDateHeure } from "@/lib/membres";
import { BoutonEnvoi, FormulaireAdmin } from "../../../formulaire";
import { Carte, ChargementPage, EnTete } from "../../../ui";
import { actionArchiverEditionCloves, actionModifierEditionCloves, actionPublierEditionCloves } from "../../actions";
import { NavigationCloves } from "../../navigation-cloves";
import { ChampsEdition, StatutEdition } from "../champs-edition";

export const metadata: Metadata = { title: "Édition CLOVES" };

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js). Les lectures dynamiques restent dans <Suspense>,
// sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function EditionClovesAdmin({ params }: PageProps<"/admin/cloves/editions/[id]">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu params={params} />
    </Suspense>
  );
}

async function Contenu({ params }: Pick<PageProps<"/admin/cloves/editions/[id]">, "params">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0 || id > IDENTIFIANT_EDITION_MAX) notFound();

  await connection(); // dates figées et phase selon l'heure de la requête : jamais prérendue
  const [edition, dateImage] = await Promise.all([editionParId(id), dateImageEdition(id)]);
  if (!edition) notFound();
  const maintenant = new Date();

  return (
    <>
      <Link href="/admin/cloves/editions" className="mb-4 inline-flex items-center gap-2 text-sm text-sable hover:text-ivoire">
        <ArrowLeft className="size-4" />
        Toutes les éditions
      </Link>
      <EnTete titre={edition.titre} texte={`Rendez-vous : ${formaterDateHeure(edition.rendezVousLe)}`} />
      <p className="-mt-5 mb-8 flex flex-wrap items-center gap-3 text-sm text-ivoire/75">
        <StatutEdition statut={edition.statut} />
        {/* Hors publication, phaseEdition vaut toujours « Bientôt » : la pastille suffit. */}
        {edition.statut === "publiee" && <>Phase : {LIBELLES_PHASE[phaseEdition(edition, maintenant)]}</>}
      </p>
      <NavigationCloves actif="editions" editionId={edition.id} />

      {/* MODIFICATION */}
      <Carte titre="Modifier l’édition">
        <FormulaireAdmin action={actionModifierEditionCloves} className="grid gap-5">
          <input type="hidden" name="id" value={edition.id} />
          <ChampsEdition edition={edition} imageUrl={urlImageEdition(edition.id, dateImage)} maintenant={maintenant} />
          <div>
            <BoutonEnvoi>Enregistrer</BoutonEnvoi>
          </div>
        </FormulaireAdmin>
      </Carte>

      {/* PUBLICATION */}
      {edition.statut === "publiee" ? (
        <Carte titre="Publication" className="mt-8">
          <p className="text-sm leading-6 text-ivoire/75">Édition publiée : elle apparaît sur /cloves.</p>
        </Carte>
      ) : (
        <Carte titre="Publication" className="mt-8">
          <p className="mb-4 text-sm leading-6 text-ivoire/75">
            {edition.statut === "archivee" ? "Édition archivée" : "Brouillon"} : elle n’apparaît pas sur /cloves. Une
            seule édition est publiée à la fois : l’édition publiée actuelle ne peut être remplacée que si elle n’a
            aucune inscription en cours (seulement des inscriptions refusées ou annulées), ou une fois son rendez-vous
            terminé.
          </p>
          <FormulaireAdmin
            action={actionPublierEditionCloves}
            confirmation="Publier cette édition ? L’édition publiée actuelle sera archivée (refusé si elle a des inscriptions en cours et que son rendez-vous n’est pas passé)."
            className="flex flex-wrap items-center gap-3"
          >
            <input type="hidden" name="id" value={edition.id} />
            <BoutonEnvoi>Publier cette édition</BoutonEnvoi>
          </FormulaireAdmin>
        </Carte>
      )}

      {/* ARCHIVAGE */}
      {edition.statut !== "archivee" && (
        <Carte titre="Archivage" className="mt-8">
          <p className="mb-4 text-sm leading-6 text-ivoire/75">
            Une édition archivée n’apparaît plus sur /cloves. Une édition publiée qui a des inscriptions en cours ne
            s’archive qu’après la fin de son rendez-vous.
          </p>
          <FormulaireAdmin
            action={actionArchiverEditionCloves}
            confirmation="Archiver cette édition ? Elle disparaîtra de la page /cloves ; les participants gardent leur espace 30 jours après le rendez-vous."
            className="flex flex-wrap items-center gap-3"
          >
            <input type="hidden" name="id" value={edition.id} />
            <BoutonEnvoi style="secondaire">Archiver cette édition</BoutonEnvoi>
          </FormulaireAdmin>
        </Carte>
      )}
    </>
  );
}
