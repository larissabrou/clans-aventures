import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { CalendarDays, Plus, Users } from "lucide-react";
import { formatFcfa } from "@/lib/adhesion";
import { exigerAdmin } from "@/lib/admin";
import { listeEditions } from "@/lib/cloves/editions";
import { formaterDateHeure } from "@/lib/membres";
import { ChargementPage, EnTete, Vide } from "../../ui";
import { NavigationCloves } from "../navigation-cloves";
import { StatutEdition } from "./champs-edition";

export const metadata: Metadata = { title: "CLOVES — éditions" };

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js). Les lectures dynamiques restent dans <Suspense>,
// sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function EditionsClovesAdmin() {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu />
    </Suspense>
  );
}

async function Contenu() {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const editions = await listeEditions();

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <EnTete
          titre="CLOVES — éditions"
          texte="Crée une édition, règle son calendrier, ses places, ses tarifs et son règlement, puis publie-la : elle apparaît sur /cloves."
        />
        <Link
          href="/admin/cloves/editions/nouveau"
          className="mb-8 inline-flex items-center gap-2 rounded-full bg-terre px-5 py-2.5 text-xs font-bold tracking-[1px] text-white uppercase transition hover:bg-sable hover:text-charbon"
        >
          <Plus className="size-4" />
          Nouvelle édition
        </Link>
      </div>
      <NavigationCloves actif="editions" editionId={null} />

      {editions.length === 0 ? (
        <Vide texte="Aucune édition CLOVES : crée la première." />
      ) : (
        <ul className="grid gap-3">
          {editions.map((e) => (
            <li key={e.id}>
              <Link
                href={`/admin/cloves/editions/${e.id}`}
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/80 p-5 transition hover:border-sable"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-3 font-semibold">
                    {e.titre}
                    <StatutEdition statut={e.statut} />
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ivoire/70">
                    <span className="flex items-center gap-1.5">
                      <CalendarDays className="size-4" strokeWidth={1.75} />
                      {formaterDateHeure(e.rendezVousLe)}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Users className="size-4" strokeWidth={1.75} />
                      {e.placesFemmes} femmes · {e.placesHommes} hommes
                    </span>
                  </p>
                </div>
                <p className="text-right text-sm">
                  Membre {formatFcfa(e.prixMembre)} FCFA
                  <span className="block text-ivoire/70">Non-membre {formatFcfa(e.prixNonMembre)} FCFA</span>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
