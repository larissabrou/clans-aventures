import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { Pencil, Plus } from "lucide-react";
import { exigerAdmin } from "@/lib/admin";
import { editionChoisie, listeEditions } from "@/lib/cloves/editions";
import { DATES_EDITION, LIBELLES_PHASE, phaseEdition } from "@/lib/cloves/regles";
import { statistiquesEdition, statistiquesFigeesDe } from "@/lib/cloves/statistiques";
import { formaterDateHeure } from "@/lib/membres";
import { Carte, ChargementPage, EnTete, Vide } from "../ui";
import { StatutEdition } from "./editions/champs-edition";
import { NavigationCloves } from "./navigation-cloves";
import { SelecteurEdition } from "./selecteur-edition";

export const metadata: Metadata = { title: "CLOVES" };

const TEXTE = "Rencontres anonymes : suis le calendrier, les inscriptions et le remplissage de chaque édition.";

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js). Les lectures dynamiques restent dans <Suspense>,
// sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function TableauDeBordCloves({ searchParams }: PageProps<"/admin/cloves">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu searchParams={searchParams} />
    </Suspense>
  );
}

async function Contenu({ searchParams }: Pick<PageProps<"/admin/cloves">, "searchParams">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  await connection(); // phase et dates passées selon l'heure de la requête : jamais prérendue
  const [parametres, editions] = await Promise.all([searchParams, listeEditions()]);
  const edition = editionChoisie(editions, parametres.edition);

  if (!edition) {
    return (
      <>
        <EnTete titre="CLOVES" texte={TEXTE} />
        <NavigationCloves actif="tableau" editionId={null} />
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

  // Édition purgée (J+90) : relevé figé avant la purge, jamais recalculé sur des données effacées. Sauf les deux
  // compteurs d'action, lus en direct (leur calcul ne lit rien d'effacé) : les paiements sont conservés et toujours
  // remboursables, les signalements non traités sont supprimés par la purge (la tuile mènerait à une liste vide).
  const releve = statistiquesFigeesDe(edition);
  const direct = await statistiquesEdition(edition.id);
  const { places, confirmes, valides, enAttente, remplissage, matchs, aRembourser, signalementsEnAttente } = releve
    ? { ...releve.edition, aRembourser: direct.aRembourser, signalementsEnAttente: direct.signalementsEnAttente }
    : direct;
  const maintenant = new Date();
  // La barre s'arrête à 100 % si des places ont été retirées après des paiements.
  const largeur = Math.min(remplissage, 100);

  return (
    <>
      <EnTete titre="CLOVES" texte={TEXTE} />
      {releve && (
        <p className="-mt-5 mb-8 text-sm text-ivoire/75">
          Données d’affinité purgées 90 jours après le rendez-vous : chiffres figés au moment de la purge.
        </p>
      )}
      {/* Le sélecteur ne reçoit que ce qu'il affiche (pas le règlement ni le lieu de chaque édition). */}
      <SelecteurEdition
        editions={editions.map(({ id, titre, statut }) => ({ id, titre, statut }))}
        editionId={edition.id}
        chemin="/admin/cloves"
      />
      <NavigationCloves actif="tableau" editionId={edition.id} />

      {/* PHASE ET CALENDRIER */}
      <Carte>
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <p className="flex flex-wrap items-center gap-3 text-sm text-ivoire/75">
            <StatutEdition statut={edition.statut} />
            {/* Hors publication, phaseEdition vaut toujours « Bientôt » : la pastille suffit. */}
            {edition.statut === "publiee" && (
              <>
                Phase : <strong className="text-ivoire">{LIBELLES_PHASE[phaseEdition(edition, maintenant)]}</strong>
              </>
            )}
          </p>
          <Link
            href={`/admin/cloves/editions/${edition.id}`}
            className="inline-flex items-center gap-2 text-sm font-semibold text-sable hover:text-ivoire"
          >
            <Pencil className="size-4" />
            Modifier l’édition
          </Link>
        </div>
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          {DATES_EDITION.map(({ champ, libelle }) => {
            const date = edition[champ];
            const passee = date !== null && date.getTime() <= maintenant.getTime();
            return (
              <div key={champ}>
                <dt className="text-[0.65rem] font-semibold tracking-[1.5px] text-sable/90 uppercase">{libelle}</dt>
                <dd className={`mt-1 text-sm ${passee ? "text-ivoire/50" : "text-ivoire"}`}>
                  {/* Seul le début des enregistrements peut être vide : dès la publication. */}
                  {date ? formaterDateHeure(date) : "Dès la publication"}
                  {passee && " — passée"}
                </dd>
              </div>
            );
          })}
        </dl>
      </Carte>

      {/* COMPTEURS */}
      <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Tuile label="Inscriptions payées" valeur={`${confirmes.total} / ${places.total}`} />
        <Tuile label="Femmes" valeur={`${confirmes.femmes} / ${places.femmes}`} />
        <Tuile label="Hommes" valeur={`${confirmes.hommes} / ${places.hommes}`} />
        <Tuile label="Profils validés" valeur={valides.total} />
        <Tuile label="En attente de validation" valeur={enAttente.total} />
        <Tuile
          label="Matchs générés"
          valeur={matchs}
          aide="Compteur seulement : le matching est automatique."
          href={`/admin/cloves/matching?edition=${edition.id}`}
        />
        <Tuile
          label="Paiements à rembourser"
          valeur={aRembourser}
          href={`/admin/cloves/paiements?edition=${edition.id}`}
        />
        <Tuile
          label="Signalements en attente"
          valeur={signalementsEnAttente}
          aide="Voir les signalements"
          href={`/admin/cloves/signalements?edition=${edition.id}`}
        />
      </div>

      <Carte className="mt-6">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="font-titre text-2xl font-semibold">Remplissage</h2>
          <p className="font-titre text-3xl leading-none font-semibold text-sable">{remplissage} %</p>
        </div>
        <div
          role="progressbar"
          aria-label="Remplissage"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={largeur}
          className="h-2.5 overflow-hidden rounded-full bg-white/15"
        >
          <div className="h-full rounded-full bg-sable" style={{ width: `${largeur}%` }} />
        </div>
        <p className="mt-2 text-xs text-ivoire/60">
          Places payées : {confirmes.total} sur {places.total}.
        </p>
      </Carte>
    </>
  );
}

/** Compteur du tableau de bord ; avec `href`, toute la tuile mène à la rubrique qui le détaille. */
function Tuile({ label, valeur, aide, href }: { label: string; valeur: number | string; aide?: string; href?: string }) {
  const contenu = (
    <>
      <p className="font-titre text-4xl leading-none font-semibold text-sable">{valeur}</p>
      <p className="mt-2 text-xs text-ivoire/70">{label}</p>
      {aide && <p className="mt-1 text-xs text-ivoire/50">{aide}</p>}
    </>
  );
  return href ? (
    <Link href={href} className="rounded-2xl border border-white/80 p-5 transition hover:border-sable">
      {contenu}
    </Link>
  ) : (
    <div className="rounded-2xl border border-white/80 p-5">{contenu}</div>
  );
}
