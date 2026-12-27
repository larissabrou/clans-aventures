import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { Plus } from "lucide-react";
import { exigerAdmin } from "@/lib/admin";
import { editionChoisie, listeEditions } from "@/lib/cloves/editions";
import { rendezVousAdmin, type PersonneRendezVous } from "@/lib/cloves/final";
import { statistiquesFigeesDe } from "@/lib/cloves/statistiques";
import type { GenreCloves, StatutParticipant } from "@/lib/db/schema";
import { formaterDate, formaterDateHeure } from "@/lib/membres";
import { Carte, ChargementPage, EnTete, Vide, etiquetteClasses } from "../../ui";
import { NavigationCloves } from "../navigation-cloves";
import { SelecteurEdition } from "../selecteur-edition";

export const metadata: Metadata = { title: "CLOVES — rendez-vous" };

const TITRE = "CLOVES — choix finaux et rendez-vous";

const TEXTE =
  "Les duos et la liste d’accueil du jour J. La correspondance entre identifiants et identités n’apparaît " +
  "qu’après la fermeture du choix final.";

const GENRES: Record<GenreCloves, string> = { femme: "Femme", homme: "Homme" };

/**
 * Statut d'un membre de duo qui n'est plus confirmé : exclu ou annulé après la fermeture du choix final, le duo
 * figé reste affiché tel quel et l'équipe gère ces cas à la main (spec 5.11).
 */
const STATUTS: Record<StatutParticipant, string> = {
  en_attente: "À valider",
  valide: "Validé · à payer",
  confirme: "Confirmé",
  refuse: "Refusé",
  exclu: "Exclu",
  annule: "Annulé",
};

/** Identifiant CLV d'un participant (toujours attribué à un participant confirmé, et gardé ensuite). */
const clv = (identifiant: string | null) => identifiant ?? "—";

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js), et cette page montre l'identité des participants avec leur CLV. Les
// lectures dynamiques restent dans <Suspense>, sinon la page bloque le rendu et ne s'hydrate pas lors d'un
// chargement direct.
export default function RendezVousClovesAdmin({ searchParams }: PageProps<"/admin/cloves/rendez-vous">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu searchParams={searchParams} />
    </Suspense>
  );
}

async function Contenu({ searchParams }: Pick<PageProps<"/admin/cloves/rendez-vous">, "searchParams">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const [parametres, editions] = await Promise.all([searchParams, listeEditions()]);
  const edition = editionChoisie(editions, parametres.edition);

  if (!edition) {
    return (
      <>
        <EnTete titre={TITRE} texte={TEXTE} />
        <NavigationCloves actif="rendez-vous" editionId={null} />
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

  await connection(); // fermeture du choix final jugée à l'heure de la requête : jamais prérendue
  // Avant la fermeture du choix final : aucun participant lu, rien de figé (cloisonnement, spec 5.11).
  const vue = await rendezVousAdmin(edition.id);
  // Édition purgée (J+90) : duos supprimés, seul leur nombre reste dans le relevé figé avant la purge.
  const releve = statistiquesFigeesDe(edition);

  return (
    <>
      <EnTete titre={TITRE} texte={TEXTE} />
      {/* Le sélecteur ne reçoit que ce qu'il affiche (pas le règlement ni le lieu de chaque édition). */}
      <SelecteurEdition
        editions={editions.map(({ id, titre, statut }) => ({ id, titre, statut }))}
        editionId={edition.id}
        chemin="/admin/cloves/rendez-vous"
      />
      <NavigationCloves actif="rendez-vous" editionId={edition.id} />

      <Carte titre="Rendez-vous" className="mb-6">
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Info label="Date et heure">{formaterDateHeure(edition.rendezVousLe)}</Info>
          <Info label="Lieu">{edition.lieu ?? "Lieu non renseigné"}</Info>
        </dl>
      </Carte>

      {!vue.disponible ? (
        <Vide texte={`Disponible après la fermeture du choix final, le ${formaterDateHeure(vue.ouvertLe)}.`} />
      ) : (
        <>
          {releve ? (
            <Carte titre={`Duos (${releve.duos})`} className="mb-6">
              <p className="text-sm text-ivoire/70">
                Données d’affinité purgées{vue.purgeeLe ? ` le ${formaterDate(vue.purgeeLe)}` : ""}, 90 jours après
                le rendez-vous : seul le nombre de duos est conservé.
              </p>
            </Carte>
          ) : (
            <Carte titre={`Duos (${vue.duos.length})`} className="mb-6">
              {vue.duos.length === 0 ? (
                <p className="text-sm text-ivoire/70">Aucun duo pour cette édition.</p>
              ) : (
                <ul className="grid gap-4">
                  {vue.duos.map(({ femme, homme }) => (
                    <li key={`${femme.identifiant}-${homme.identifiant}`} className="rounded-xl border border-white/25 p-4">
                      <LigneDuo personne={femme} />
                      <LigneDuo personne={homme} />
                    </li>
                  ))}
                </ul>
              )}
            </Carte>
          )}

          <Carte titre={`Participants confirmés (${vue.confirmes.length}) — accueil du jour J`}>
            {vue.confirmes.length === 0 ? (
              <p className="text-sm text-ivoire/70">Aucun participant confirmé.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-180 text-sm">
                  <thead>
                    <tr className="border-b border-white/20 text-left text-[0.65rem] tracking-[1px] text-sable uppercase">
                      <th className="py-3 pr-4 font-semibold">Identifiant</th>
                      <th className="py-3 pr-4 font-semibold">Prénom et nom</th>
                      <th className="py-3 pr-4 font-semibold">Genre</th>
                      <th className="py-3 pr-4 font-semibold">Téléphone</th>
                      <th className="py-3 font-semibold">Email</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {vue.confirmes.map((p) => (
                      <tr key={`${p.identifiant}-${p.email}`}>
                        <td className="py-3 pr-4 font-semibold whitespace-nowrap">{clv(p.identifiant)}</td>
                        <td className="py-3 pr-4">
                          {p.prenom} {p.nom}
                        </td>
                        <td className="py-3 pr-4">{GENRES[p.genre]}</td>
                        <td className="py-3 pr-4 whitespace-nowrap">+{p.telephone}</td>
                        <td className="py-3 break-all text-ivoire/70">{p.email}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Carte>
        </>
      )}
    </>
  );
}

/** Une personne d'un duo : « {identifiant} · {prénom} {nom} · {téléphone} · {email} », et son statut s'il a changé. */
function LigneDuo({ personne }: { personne: PersonneRendezVous }) {
  return (
    <p className="flex flex-wrap items-center gap-2 py-1 text-sm">
      <span className="break-all">
        <span className="font-semibold">{clv(personne.identifiant)}</span>
        {` · ${personne.prenom} ${personne.nom} · +${personne.telephone} · ${personne.email}`}
      </span>
      {personne.statut !== "confirme" && (
        <span className="rounded-full bg-[#F2A7A0]/15 px-2.5 py-0.5 text-[0.7rem] font-semibold text-[#F2A7A0]">
          {STATUTS[personne.statut]}
        </span>
      )}
    </p>
  );
}

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className={etiquetteClasses}>{label}</dt>
      <dd className="text-ivoire/85">{children}</dd>
    </div>
  );
}
