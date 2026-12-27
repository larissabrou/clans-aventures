import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { formatFcfa } from "@/lib/adhesion";
import { exigerAdmin } from "@/lib/admin";
import { editionChoisie, listeEditions } from "@/lib/cloves/editions";
import { listePaiementsCloves, type LignePaiementAdmin } from "@/lib/cloves/paiements";
import { formaterDateHeure } from "@/lib/membres";
import { estOperateur, OPERATEURS } from "@/lib/paiement/operateurs";
import { BoutonEnvoi, FormulaireAdmin } from "../../formulaire";
import { Carte, ChargementPage, EnTete, Vide, etiquetteClasses } from "../../ui";
import { actionMarquerRembourseCloves } from "../actions";
import { NavigationCloves } from "../navigation-cloves";
import { SelecteurEdition } from "../selecteur-edition";

export const metadata: Metadata = { title: "CLOVES — paiements" };

const TEXTE = "Paiements Mobile Money de l’édition. Les remboursements se font à la main, comme pour les sorties.";

const STATUTS: Record<LignePaiementAdmin["statut"], string> = {
  en_attente: "En attente",
  reussi: "Réussi",
  echoue: "Échoué",
  annule: "Annulé",
};

const COULEURS_STATUT: Record<LignePaiementAdmin["statut"], string> = {
  en_attente: "bg-terre/40 text-ivoire",
  reussi: "bg-sable text-charbon",
  echoue: "bg-white/10 text-ivoire/60",
  annule: "bg-white/10 text-ivoire/60",
};

const TARIFS: Record<LignePaiementAdmin["tarif"], string> = { membre: "Membre", non_membre: "Non-membre" };

/** Nom de l'opérateur Mobile Money (son code s'il n'est plus proposé). */
const operateur = (code: string) => (estOperateur(code) ? OPERATEURS[code].nom : code);

const montant = (ligne: LignePaiementAdmin) => `${formatFcfa(ligne.montant)} FCFA`;

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js), et cette page montre l'identité des participants. Les lectures
// dynamiques restent dans <Suspense>, sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function PaiementsClovesAdmin({ searchParams }: PageProps<"/admin/cloves/paiements">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu searchParams={searchParams} />
    </Suspense>
  );
}

async function Contenu({ searchParams }: Pick<PageProps<"/admin/cloves/paiements">, "searchParams">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const [parametres, editions] = await Promise.all([searchParams, listeEditions()]);
  const edition = editionChoisie(editions, parametres.edition);

  if (!edition) {
    return (
      <>
        <EnTete titre="CLOVES — paiements" texte={TEXTE} />
        <NavigationCloves actif="paiements" editionId={null} />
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

  // Identité réelle sans identifiant CLV, sauf sur un paiement à rembourser (cloisonnement, spec 5.11).
  const lignes = await listePaiementsCloves(edition.id);
  const aRembourser = lignes.filter((ligne) => ligne.aRembourser);

  return (
    <>
      <EnTete titre="CLOVES — paiements" texte={TEXTE} />
      {/* Le sélecteur ne reçoit que ce qu'il affiche (pas le règlement ni le lieu de chaque édition). */}
      <SelecteurEdition
        editions={editions.map(({ id, titre, statut }) => ({ id, titre, statut }))}
        editionId={edition.id}
        chemin="/admin/cloves/paiements"
      />
      <NavigationCloves actif="paiements" editionId={edition.id} />

      {/* À REMBOURSER : seul endroit de l'admin où l'identifiant CLV accompagne l'identité avant le jour J. */}
      {aRembourser.length > 0 && (
        <Carte titre="À rembourser" className="mb-6">
          <p className="mb-4 text-sm text-ivoire/70">
            Paiements reçus sans place à attribuer, ou dont la place a été annulée : rembourse chaque personne à la
            main, sur le numéro débité, puis note-le ici.
          </p>
          <ul className="grid gap-4">
            {aRembourser.map((ligne) => (
              <li key={ligne.reference} className="rounded-xl border border-white/25 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {ligne.participant.prenom} {ligne.participant.nom}
                      {ligne.identifiant && (
                        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[0.7rem] font-semibold tracking-[1px]">
                          {ligne.identifiant}
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-sm break-all text-ivoire/70">
                      {ligne.participant.email} · +{ligne.participant.telephone}
                    </p>
                  </div>
                  <p className="font-titre text-2xl leading-none font-semibold text-sable">{montant(ligne)}</p>
                </div>
                <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
                  <Info label="Motif">{ligne.motifRemboursement ?? "—"}</Info>
                  <Info label="Débité sur">
                    {operateur(ligne.operateur)} · +{ligne.telephoneDebite}
                  </Info>
                  <Info label="Reçu le">{ligne.confirmeLe ? formaterDateHeure(ligne.confirmeLe) : "—"}</Info>
                  <Info label="Référence" className="sm:col-span-3">
                    <span className="break-all">{ligne.reference}</span>
                  </Info>
                </dl>
                <FormulaireAdmin
                  action={actionMarquerRembourseCloves}
                  confirmation="Ce paiement a-t-il bien été remboursé ? Il quittera la liste « À rembourser »."
                  className="mt-4 flex flex-wrap items-center gap-3"
                >
                  <input type="hidden" name="reference" value={ligne.reference} />
                  <BoutonEnvoi style="secondaire">Marquer comme remboursé</BoutonEnvoi>
                </FormulaireAdmin>
              </li>
            ))}
          </ul>
        </Carte>
      )}

      {lignes.length === 0 ? (
        <Vide texte="Aucun paiement pour cette édition." />
      ) : (
        <Carte titre="Tous les paiements">
          {/* Aucun identifiant CLV ici, même sur une ligne à rembourser : il ne figure que dans la carte ci-dessus. */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-180 text-sm">
              <thead>
                <tr className="border-b border-white/20 text-left text-[0.65rem] tracking-[1px] text-sable uppercase">
                  <th className="py-3 pr-4 font-semibold">Date</th>
                  <th className="py-3 pr-4 font-semibold">Participant</th>
                  <th className="py-3 pr-4 font-semibold">Tarif</th>
                  <th className="py-3 pr-4 text-right font-semibold">Montant</th>
                  <th className="py-3 pr-4 font-semibold">Statut</th>
                  <th className="py-3 font-semibold">Référence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {lignes.map((ligne) => (
                  <tr key={ligne.reference}>
                    <td className="py-3 pr-4 whitespace-nowrap text-ivoire/70">{formaterDateHeure(ligne.creeLe)}</td>
                    <td className="py-3 pr-4">
                      <span className="font-semibold">
                        {ligne.participant.prenom} {ligne.participant.nom}
                      </span>
                      <span className="block text-xs break-all text-ivoire/60">{ligne.participant.email}</span>
                      <span className="block text-xs text-ivoire/60">+{ligne.participant.telephone}</span>
                    </td>
                    <td className="py-3 pr-4">{TARIFS[ligne.tarif]}</td>
                    <td className="py-3 pr-4 text-right whitespace-nowrap">{montant(ligne)}</td>
                    <td className="py-3 pr-4">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[0.7rem] font-semibold ${COULEURS_STATUT[ligne.statut]}`}
                        >
                          {STATUTS[ligne.statut]}
                        </span>
                        {ligne.aRembourser && (
                          <span className="rounded-full bg-[#F2A7A0]/15 px-2.5 py-0.5 text-[0.7rem] font-semibold text-[#F2A7A0]">
                            À rembourser
                          </span>
                        )}
                        {/* Ancien « à rembourser » noté remboursé par l'équipe : il garde son motif. */}
                        {!ligne.aRembourser && ligne.motifRemboursement && (
                          <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[0.7rem] font-semibold text-ivoire/70">
                            Remboursé
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="py-3 text-xs break-all text-ivoire/60">{ligne.reference}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Carte>
      )}
    </>
  );
}

function Info({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className={etiquetteClasses}>{label}</dt>
      <dd className="text-ivoire/85">{children}</dd>
    </div>
  );
}
