import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { exigerAdmin } from "@/lib/admin";
import { editionChoisie, listeEditions } from "@/lib/cloves/editions";
import { statistiquesFigeesDe, statistiquesProfils } from "@/lib/cloves/statistiques";
import { Carte, ChargementPage, EnTete, Vide } from "../../ui";
import { NavigationCloves } from "../navigation-cloves";
import { SelecteurEdition } from "../selecteur-edition";

export const metadata: Metadata = { title: "CLOVES — profils" };

const TEXTE = "Statistiques agrégées des participants confirmés. Les choix des participants ne sont jamais visibles.";

/** « 0 femme », « 1 femme », « 2 femmes ». */
const accorder = (nombre: number, mot: string) => `${nombre} ${mot}${nombre > 1 ? "s" : ""}`;

const enTeteTableau = "border-b border-white/20 text-left text-[0.65rem] tracking-[1px] text-sable uppercase";

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js). Les lectures dynamiques restent dans <Suspense>,
// sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function ProfilsClovesAdmin({ searchParams }: PageProps<"/admin/cloves/profils">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu searchParams={searchParams} />
    </Suspense>
  );
}

async function Contenu({ searchParams }: Pick<PageProps<"/admin/cloves/profils">, "searchParams">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const [parametres, editions] = await Promise.all([searchParams, listeEditions()]);
  const edition = editionChoisie(editions, parametres.edition);

  if (!edition) {
    return (
      <>
        <EnTete titre="CLOVES — profils" texte={TEXTE} />
        <NavigationCloves actif="profils" editionId={null} />
        <Vide texte="Aucune édition CLOVES : crée la première." />
        <Link
          href="/admin/cloves/editions/nouveau"
          className="mt-6 inline-flex items-center gap-2 rounded-full bg-terre px-5 py-2.5 text-xs font-bold tracking-[1px] text-white uppercase transition hover:bg-sable hover:text-charbon"
        >
          <Plus className="size-4" />
          Nouvelle édition
        </Link>
      </>
    );
  }

  // Compteurs seulement : ni identifiant, ni nom, ni sélection (spec 5.8). Édition purgée (J+90) : relevé figé
  // avant la purge, les dates de naissance et les intérêts ayant été effacés.
  const releve = statistiquesFigeesDe(edition);
  const { genres, ages, interets } = releve?.profils ?? (await statistiquesProfils(edition.id));

  return (
    <>
      <EnTete titre="CLOVES — profils" texte={TEXTE} />
      {releve && (
        <p className="-mt-5 mb-8 text-sm text-ivoire/75">
          Données d’affinité purgées 90 jours après le rendez-vous : chiffres figés au moment de la purge.
        </p>
      )}
      {/* Le sélecteur ne reçoit que ce qu'il affiche (pas le règlement ni le lieu de chaque édition). */}
      <SelecteurEdition
        editions={editions.map(({ id, titre, statut }) => ({ id, titre, statut }))}
        editionId={edition.id}
        chemin="/admin/cloves/profils"
      />
      <NavigationCloves actif="profils" editionId={edition.id} />

      {genres.total === 0 ? (
        <Vide texte="Aucun participant confirmé pour cette édition." />
      ) : (
        <div className="grid gap-6">
          <Carte titre="Genres">
            <p className="text-ivoire/85">
              {accorder(genres.femmes, "femme")} · {accorder(genres.hommes, "homme")} · {genres.total} au total
            </p>
          </Carte>

          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Carte titre="Âges au jour du rendez-vous">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className={enTeteTableau}>
                      <th className="py-3 pr-4 font-semibold">Tranche</th>
                      <th className="py-3 pr-4 text-right font-semibold">Femmes</th>
                      <th className="py-3 text-right font-semibold">Hommes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {ages.map(({ tranche, femmes, hommes }) => (
                      <tr key={tranche}>
                        <td className="py-3 pr-4 whitespace-nowrap">{tranche}</td>
                        <td className="py-3 pr-4 text-right">{femmes}</td>
                        <td className="py-3 text-right">{hommes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Carte>

            <Carte titre="Centres d’intérêt">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className={enTeteTableau}>
                      <th className="py-3 pr-4 font-semibold">Intérêt</th>
                      <th className="py-3 pr-4 text-right font-semibold">Femmes</th>
                      <th className="py-3 pr-4 text-right font-semibold">Hommes</th>
                      <th className="py-3 text-right font-semibold">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {interets.map(({ interet, femmes, hommes, total }) => (
                      <tr key={interet}>
                        <td className="py-3 pr-4">{interet}</td>
                        <td className="py-3 pr-4 text-right">{femmes}</td>
                        <td className="py-3 pr-4 text-right">{hommes}</td>
                        <td className="py-3 text-right font-semibold text-sable">{total}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Carte>
          </div>
        </div>
      )}
    </>
  );
}
