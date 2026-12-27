import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { exigerAdmin } from "@/lib/admin";
import { editionChoisie, listeEditions } from "@/lib/cloves/editions";
import { compteursMatching } from "@/lib/cloves/matchs";
import { statistiquesFigeesDe } from "@/lib/cloves/statistiques";
import { formaterDateHeure } from "@/lib/membres";
import { ChargementPage, EnTete, Vide } from "../../ui";
import { NavigationCloves } from "../navigation-cloves";
import { SelecteurEdition } from "../selecteur-edition";

export const metadata: Metadata = { title: "CLOVES — matching" };

const TEXTE =
  "Le matching est automatique : un match naît de deux choix réciproques. L’équipe ne voit ni ne modifie les choix des participants.";

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js). Les lectures dynamiques restent dans <Suspense>,
// sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function MatchingClovesAdmin({ searchParams }: PageProps<"/admin/cloves/matching">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu searchParams={searchParams} />
    </Suspense>
  );
}

async function Contenu({ searchParams }: Pick<PageProps<"/admin/cloves/matching">, "searchParams">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const [parametres, editions] = await Promise.all([searchParams, listeEditions()]);
  const edition = editionChoisie(editions, parametres.edition);

  if (!edition) {
    return (
      <>
        <EnTete titre="CLOVES — matching" texte={TEXTE} />
        <NavigationCloves actif="matching" editionId={null} />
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

  // Compteurs seulement : ni liste, ni identifiant, ni sélection (spec 5.8). Aucune action : l'équipe ne crée,
  // ne modifie ni ne supprime aucune sélection ni aucun match (spec 5.6). Édition purgée (J+90) : relevé figé
  // avant la purge, les sélections ayant été supprimées.
  const releve = statistiquesFigeesDe(edition);
  const { participants, selections, matchs, sansMatch } = releve?.matching ?? (await compteursMatching(edition.id));

  return (
    <>
      <EnTete titre="CLOVES — matching" texte={TEXTE} />
      {releve && (
        <p className="-mt-5 mb-8 text-sm text-ivoire/75">
          Données d’affinité purgées 90 jours après le rendez-vous : chiffres figés au moment de la purge.
        </p>
      )}
      {/* Le sélecteur ne reçoit que ce qu'il affiche (pas le règlement ni le lieu de chaque édition). */}
      <SelecteurEdition
        editions={editions.map(({ id, titre, statut }) => ({ id, titre, statut }))}
        editionId={edition.id}
        chemin="/admin/cloves/matching"
      />
      <NavigationCloves actif="matching" editionId={edition.id} />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tuile label="Participants confirmés" valeur={participants} />
        <Tuile label="Sélections faites" valeur={selections} />
        <Tuile label="Matchs" valeur={matchs} />
        <Tuile label="Participants sans match" valeur={sansMatch} />
      </div>
      <p className="mt-6 text-sm text-ivoire/70">
        Les matchs sont révélés aux participants le {formaterDateHeure(edition.matchsRevelesLe)}.
      </p>
    </>
  );
}

/** Compteur de la rubrique, au style des tuiles du tableau de bord. */
function Tuile({ label, valeur }: { label: string; valeur: number }) {
  return (
    <div className="rounded-2xl border border-white/80 p-5">
      <p className="font-titre text-4xl leading-none font-semibold text-sable">{valeur}</p>
      <p className="mt-2 text-xs text-ivoire/70">{label}</p>
    </div>
  );
}
