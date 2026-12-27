import Link from "next/link";
import { connection } from "next/server";
import { ArrowRight } from "lucide-react";
import { CarteCloves } from "@/components/cloves/carte-cloves";
import { dateImageEdition, editionPubliee, urlImageEdition } from "@/lib/cloves/editions";
import { phaseEdition } from "@/lib/cloves/regles";
import { sortiesPubliques } from "@/lib/sorties";
import { versAffichage } from "@/lib/sorties-affichage";
import { CarrouselSorties } from "./carrousel-sorties";

/**
 * Section « Nos sorties » de l'accueil : carte CLOVES pendant les inscriptions de l'édition publiée, puis les
 * sorties publiques à venir. Rien n'est affiché s'il n'y a ni carte ni sortie. Avec la carte CLOVES seule, le
 * titre devient « Nos prochains plans » et le lien vers /sorties (qui serait vide) disparaît.
 */
export async function SortiesAccueil() {
  await connection(); // la phase de l'édition CLOVES dépend de l'heure de la requête
  const [lignes, edition] = await Promise.all([sortiesPubliques(), editionPubliee()]);
  const cloves = edition && phaseEdition(edition, new Date()) === "inscriptions" ? edition : null;
  if (lignes.length === 0 && !cloves) return null;
  const imageCloves = cloves ? urlImageEdition(cloves.id, await dateImageEdition(cloves.id)) : null;

  return (
    <section aria-labelledby="sorties-accueil-titre" className="overflow-hidden bg-ivoire px-6 py-16 text-charbon lg:py-20">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mb-3 text-xs tracking-[3px] uppercase opacity-70">Nos plans</p>
            <h2 id="sorties-accueil-titre" className="font-titre text-[clamp(2.25rem,4.5vw,3.5rem)] leading-tight font-semibold">
              {lignes.length > 0 ? "Nos prochaines sorties" : "Nos prochains plans"}
            </h2>
          </div>
          {lignes.length > 0 && (
            <Link
              href="/sorties"
              className="inline-flex items-center gap-2 text-sm font-semibold text-terre underline-offset-4 hover:underline"
            >
              Voir toutes les sorties
              <ArrowRight className="size-4" />
            </Link>
          )}
        </div>

        {cloves && (
          <div className="mt-6">
            <CarteCloves edition={cloves} imageUrl={imageCloves} />
          </div>
        )}

        {lignes.length > 0 && (
          <div className="mt-6">
            <CarrouselSorties sorties={lignes.map(versAffichage)} />
          </div>
        )}
      </div>
    </section>
  );
}
