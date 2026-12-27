import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { exigerAdmin } from "@/lib/admin";
import { editionChoisie, listeEditions } from "@/lib/cloves/editions";
import { listeSignalements, type LigneSignalementAdmin } from "@/lib/cloves/messagerie";
import { formaterDateHeure } from "@/lib/membres";
import { BoutonEnvoi, FormulaireAdmin } from "../../formulaire";
import { Carte, Champ, ChargementPage, EnTete, Vide, champClasses } from "../../ui";
import { actionClasserSignalementCloves, actionExclureParticipantCloves } from "../actions";
import { NavigationCloves } from "../navigation-cloves";
import { SelecteurEdition } from "../selecteur-edition";

export const metadata: Metadata = { title: "CLOVES — signalements" };

const TITRE = "CLOVES — messagerie et signalements";

const TEXTE =
  "Seuls les messages signalés sont visibles ici, avec les 5 messages qui les précèdent. Les participants " +
  "n’apparaissent que par leur identifiant CLV : l’équipe ne lit pas les autres conversations.";

/** Décision prise sur un signalement traité (classerSignalement, exclureParIdentifiant). */
const DECISIONS: Record<string, string> = { exclu: "Décision : Exclusion", classe: "Classé sans suite" };

/** Identifiant CLV d'un participant (toujours attribué à un participant confirmé, et gardé ensuite). */
const clv = (identifiant: string | null) => identifiant ?? "—";

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js), et cette page montre des messages signalés. Les lectures dynamiques
// restent dans <Suspense>, sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function SignalementsClovesAdmin({ searchParams }: PageProps<"/admin/cloves/signalements">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu searchParams={searchParams} />
    </Suspense>
  );
}

async function Contenu({ searchParams }: Pick<PageProps<"/admin/cloves/signalements">, "searchParams">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const [parametres, editions] = await Promise.all([searchParams, listeEditions()]);
  const edition = editionChoisie(editions, parametres.edition);

  if (!edition) {
    return (
      <>
        <EnTete titre={TITRE} texte={TEXTE} />
        <NavigationCloves actif="signalements" editionId={null} />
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

  // Identifiants CLV et masquages seulement : aucun nom, email ni téléphone sur cette page (spec 5.11).
  const lignes = await listeSignalements(edition.id);
  const enAttente = lignes.filter((ligne) => ligne.traiteLe === null);
  const traites = lignes.filter((ligne) => ligne.traiteLe !== null);

  return (
    <>
      <EnTete titre={TITRE} texte={TEXTE} />
      {/* Le sélecteur ne reçoit que ce qu'il affiche (pas le règlement ni le lieu de chaque édition). */}
      <SelecteurEdition
        editions={editions.map(({ id, titre, statut }) => ({ id, titre, statut }))}
        editionId={edition.id}
        chemin="/admin/cloves/signalements"
      />
      <NavigationCloves actif="signalements" editionId={edition.id} />

      {lignes.length === 0 ? (
        <Vide texte="Aucun signalement pour cette édition." />
      ) : (
        <div className="grid gap-6">
          <Carte titre="En attente">
            {enAttente.length === 0 ? (
              <p className="text-sm text-ivoire/60">Aucun signalement en attente.</p>
            ) : (
              <ul className="grid gap-4">
                {enAttente.map((ligne) => (
                  <FicheSignalement key={ligne.id} ligne={ligne} editionId={edition.id} />
                ))}
              </ul>
            )}
          </Carte>
          {traites.length > 0 && (
            <Carte titre="Traités">
              <ul className="grid gap-4">
                {traites.map((ligne) => (
                  <FicheSignalement key={ligne.id} ligne={ligne} editionId={edition.id} />
                ))}
              </ul>
            </Carte>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Un signalement : qui a signalé qui (CLV), le motif, les masquages de coordonnées des deux participants (pour
 * repérer les tentatives répétées) et les messages montrés pour contexte ; en attente, les décisions de l'équipe.
 */
function FicheSignalement({ ligne, editionId }: { ligne: LigneSignalementAdmin; editionId: number }) {
  const auteur = clv(ligne.auteur.identifiant);
  const cible = clv(ligne.cible.identifiant);
  // Un message désigné figure toujours parmi les messages montrés (le dernier de la liste).
  const conversationEntiere = !ligne.messages.some((message) => message.designe);

  return (
    <li className="rounded-xl border border-white/25 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="font-semibold">{`${auteur} a signalé ${cible}`}</p>
        <p className="text-xs text-ivoire/60">{formaterDateHeure(ligne.creeLe)}</p>
      </div>
      <p className="mt-2 text-sm break-words whitespace-pre-line text-ivoire/85">{`Motif : ${ligne.motif}`}</p>
      <p className="mt-1 text-xs text-ivoire/60">
        {`Masquages de coordonnées : ${auteur} ${ligne.auteur.masquages} · ${cible} ${ligne.cible.masquages}`}
      </p>

      {conversationEntiere && <p className="mt-4 text-sm text-ivoire/70">La conversation entière est signalée.</p>}
      {ligne.messages.length === 0 ? (
        <p className="mt-2 text-sm text-ivoire/60">Aucun message dans cette conversation.</p>
      ) : (
        <ol className="mt-4 grid gap-2">
          {ligne.messages.map((message) => (
            <li
              key={message.id}
              className={`rounded-lg px-3 py-2 text-sm ${
                message.designe ? "border border-[#F2A7A0]/50 bg-[#F2A7A0]/5" : "bg-white/5"
              }`}
            >
              <p className="flex flex-wrap items-center gap-2 text-xs text-ivoire/60">
                <span className="font-semibold tracking-[1px] text-ivoire/85">{clv(message.expediteur)}</span>
                {formaterDateHeure(message.creeLe)}
                {message.designe && (
                  <span className="rounded-full bg-[#F2A7A0]/15 px-2 py-0.5 text-[0.7rem] font-semibold text-[#F2A7A0]">
                    Message signalé
                  </span>
                )}
              </p>
              <p className="mt-1 break-words whitespace-pre-line text-ivoire/90">{message.contenu}</p>
            </li>
          ))}
        </ol>
      )}

      {ligne.traiteLe ? (
        <p className="mt-4 border-t border-white/15 pt-3 text-sm text-ivoire/70">
          <strong className="text-ivoire">{DECISIONS[ligne.decision ?? ""] ?? "Traité"}</strong>
          {` · ${formaterDateHeure(ligne.traiteLe)}`}
          {/* Le message de l'action ne survit pas au passage de la fiche dans « Traités » : rappel durable. */}
          {ligne.decision === "exclu" && (
            <span className="block text-xs text-ivoire/60">
              Un éventuel remboursement se fait à la main : l’exclu figure dans Inscriptions (statut « Exclu ») et
              son paiement dans la Gestion des paiements (« À rembourser »).
            </span>
          )}
        </p>
      ) : (
        <div className="mt-5 flex flex-wrap items-end gap-3 border-t border-white/15 pt-4">
          {/* Exclusion par le CLV seulement : l'équipe ne voit pas l'identité de la cible (spec 5.11). */}
          {ligne.cible.statut === "confirme" && ligne.cible.identifiant ? (
            <FormulaireAdmin
              action={actionExclureParticipantCloves}
              confirmation={
                `Exclure ${cible} ? Ses sessions CLOVES seront fermées, ses conversations passeront en lecture ` +
                "seule et son identité apparaîtra dans Inscriptions (statut « Exclu »)."
              }
              className="flex w-full flex-wrap items-end gap-3"
            >
              <input type="hidden" name="editionId" value={editionId} />
              <input type="hidden" name="identifiant" value={ligne.cible.identifiant} />
              <Champ
                label="Motif de l’exclusion (gardé avec son email et son téléphone pour les éditions suivantes)"
                id={`motif-exclusion-${ligne.id}`}
                className="w-full"
              >
                <textarea
                  id={`motif-exclusion-${ligne.id}`}
                  name="motif"
                  required
                  maxLength={500}
                  rows={2}
                  className={champClasses}
                />
              </Champ>
              <BoutonEnvoi style="danger">{`Exclure ${cible}`}</BoutonEnvoi>
            </FormulaireAdmin>
          ) : (
            <p className="w-full text-sm text-ivoire/70">{`${cible} a déjà quitté l’expérience.`}</p>
          )}
          <FormulaireAdmin action={actionClasserSignalementCloves} className="flex flex-wrap items-center gap-3">
            <input type="hidden" name="signalementId" value={ligne.id} />
            <BoutonEnvoi style="secondaire">Classer sans suite</BoutonEnvoi>
          </FormulaireAdmin>
        </div>
      )}
    </li>
  );
}
