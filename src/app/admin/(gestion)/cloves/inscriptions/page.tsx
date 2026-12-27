import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Plus, X } from "lucide-react";
import { exigerAdmin } from "@/lib/admin";
import { editionChoisie, listeEditions } from "@/lib/cloves/editions";
import { listeInscriptions, type LigneInscriptionAdmin } from "@/lib/cloves/participants";
import { statistiquesEdition } from "@/lib/cloves/statistiques";
import { genreCloves, statutParticipantCloves, type GenreCloves, type StatutParticipant } from "@/lib/db/schema";
import { formaterDate, formaterDateHeure } from "@/lib/membres";
import { BoutonEnvoi, FormulaireAdmin } from "../../formulaire";
import { Champ, ChargementPage, EnTete, Vide, champClasses, etiquetteClasses } from "../../ui";
import {
  actionAnnulerParticipantCloves,
  actionRefuserParticipantCloves,
  actionValiderParticipantCloves,
} from "../actions";
import { NavigationCloves } from "../navigation-cloves";
import { SelecteurEdition } from "../selecteur-edition";

export const metadata: Metadata = { title: "CLOVES — inscriptions" };

const TEXTE = "Étudie chaque demande : une inscription validée reçoit le lien pour régler sa participation.";

/** Libellés des statuts, dans l'ordre du filtre. */
const STATUTS: Record<StatutParticipant, string> = {
  en_attente: "À valider",
  valide: "Validé · à payer",
  confirme: "Confirmé (payé)",
  refuse: "Refusé",
  exclu: "Exclu",
  annule: "Annulé",
};

const COULEURS_STATUT: Record<StatutParticipant, string> = {
  en_attente: "bg-terre/40 text-ivoire",
  valide: "bg-sable/20 text-sable",
  confirme: "bg-sable text-charbon",
  refuse: "bg-white/10 text-ivoire/60",
  exclu: "bg-[#F2A7A0]/15 text-[#F2A7A0]",
  annule: "bg-white/10 text-ivoire/60",
};

const GENRES: Record<GenreCloves, { fiche: string; filtre: string }> = {
  femme: { fiche: "Femme", filtre: "Femmes" },
  homme: { fiche: "Homme", filtre: "Hommes" },
};

/** Statuts que l'équipe peut encore annuler (comme annulerParticipant). */
const ANNULABLES: StatutParticipant[] = ["en_attente", "valide", "confirme"];

/**
 * Masqué tant qu'il ne montre ni bouton ni message : les formulaires d'une fiche restent montés
 * même sans action possible, pour garder le message de leur dernier envoi.
 */
const SI_CONTENU = "hidden has-[button,[role=status]]:flex";

/** Paramètre d'adresse retenu seulement s'il figure dans la liste : sinon, pas de filtre. */
function parmi<T extends string>(valeurs: readonly T[], parametre: string | string[] | undefined): T | undefined {
  return valeurs.find((valeur) => valeur === parametre);
}

/** « 0 femme », « 1 femme », « 2 femmes ». */
const accorder = (nombre: number, mot: string) => `${nombre} ${mot}${nombre > 1 ? "s" : ""}`;

// La session est vérifiée ici aussi : la mise en page n'est pas rendue de nouveau à chaque navigation
// (guide « authentication » de Next.js), et cette page montre l'identité des inscrits. Les lectures
// dynamiques restent dans <Suspense>, sinon la page bloque le rendu et ne s'hydrate pas lors d'un chargement direct.
export default function InscriptionsClovesAdmin({ searchParams }: PageProps<"/admin/cloves/inscriptions">) {
  return (
    <Suspense fallback={<ChargementPage />}>
      <Contenu searchParams={searchParams} />
    </Suspense>
  );
}

async function Contenu({ searchParams }: Pick<PageProps<"/admin/cloves/inscriptions">, "searchParams">) {
  await exigerAdmin(); // avant toute lecture (adminConnecte en cache : rien de plus si la mise en page l'a lue)
  const [parametres, editions] = await Promise.all([searchParams, listeEditions()]);
  const edition = editionChoisie(editions, parametres.edition);

  if (!edition) {
    return (
      <>
        <EnTete titre="CLOVES — inscriptions" texte={TEXTE} />
        <NavigationCloves actif="inscriptions" editionId={null} />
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

  const filtre = {
    statut: parmi(statutParticipantCloves.enumValues, parametres.statut),
    genre: parmi(genreCloves.enumValues, parametres.genre),
  };
  const filtreActif = Boolean(filtre.statut || filtre.genre);
  // Lignes sans identifiant CLV : l'admin ne relie jamais une identité à un CLV (spec 5.11).
  const [lignes, { places, confirmes, valides, enAttente }] = await Promise.all([
    listeInscriptions(edition.id, filtre),
    statistiquesEdition(edition.id),
  ]);

  return (
    <>
      <EnTete titre="CLOVES — inscriptions" texte={TEXTE} />
      {/* Le sélecteur ne reçoit que ce qu'il affiche (pas le règlement ni le lieu de chaque édition). */}
      <SelecteurEdition
        editions={editions.map(({ id, titre, statut }) => ({ id, titre, statut }))}
        editionId={edition.id}
        chemin="/admin/cloves/inscriptions"
      />
      <NavigationCloves actif="inscriptions" editionId={edition.id} />

      {/* ÉQUILIBRE DE L'ÉDITION : autant de femmes que d'hommes à valider et à payer. */}
      <ul className="mb-6 grid gap-2 rounded-2xl border border-white/80 p-5 text-sm text-ivoire/85 lg:grid-cols-3">
        <li>{`Validées : ${accorder(valides.femmes, "femme")} · ${accorder(valides.hommes, "homme")}`}</li>
        <li>{`À valider : ${accorder(enAttente.femmes, "femme")} · ${accorder(enAttente.hommes, "homme")}`}</li>
        <li>
          {`Payées : ${confirmes.femmes} / ${accorder(places.femmes, "femme")} · ` +
            `${confirmes.hommes} / ${accorder(places.hommes, "homme")}`}
        </li>
      </ul>

      {/* Filtres : formulaire GET, ils restent dans l'adresse avec l'édition choisie. */}
      <form className="mb-6 flex flex-wrap items-end gap-3">
        <input type="hidden" name="edition" value={edition.id} />
        <Champ label="Statut" id="statut" className="w-full sm:w-56">
          <select id="statut" name="statut" defaultValue={filtre.statut ?? ""} className={champClasses}>
            <option value="">Tous</option>
            {Object.entries(STATUTS).map(([valeur, libelle]) => (
              <option key={valeur} value={valeur}>
                {libelle}
              </option>
            ))}
          </select>
        </Champ>
        <Champ label="Genre" id="genre" className="w-full sm:w-44">
          <select id="genre" name="genre" defaultValue={filtre.genre ?? ""} className={champClasses}>
            <option value="">Tous</option>
            {genreCloves.enumValues.map((genre) => (
              <option key={genre} value={genre}>
                {GENRES[genre].filtre}
              </option>
            ))}
          </select>
        </Champ>
        <button
          type="submit"
          className="rounded-full bg-terre px-5 py-2.5 text-xs font-bold tracking-[1px] text-white uppercase transition hover:bg-sable hover:text-charbon"
        >
          Filtrer
        </button>
        {filtreActif && (
          <Link
            href={`/admin/cloves/inscriptions?edition=${edition.id}`}
            className="inline-flex items-center gap-1.5 py-2.5 text-sm text-sable hover:text-ivoire"
          >
            <X className="size-4" />
            Effacer les filtres
          </Link>
        )}
      </form>

      <p className="mb-3 text-sm text-ivoire/60">
        {lignes.length} inscription{lignes.length > 1 ? "s" : ""}
        {filtreActif ? " correspondant aux filtres" : ""}
      </p>

      {lignes.length === 0 ? (
        <Vide texte="Aucune inscription pour ces critères." />
      ) : (
        <ul className="grid gap-4">
          {lignes.map((ligne) => (
            <FicheInscription key={ligne.id} ligne={ligne} />
          ))}
        </ul>
      )}
    </>
  );
}

/** Fiche d'une inscription : identité réelle, profil, statut et décisions de l'équipe. */
function FicheInscription({ ligne }: { ligne: LigneInscriptionAdmin }) {
  const enAttente = ligne.statut === "en_attente";
  return (
    <li className="rounded-2xl border border-white/80 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-semibold">
            {ligne.prenom} {ligne.nom}
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[0.65rem] font-semibold tracking-[1px] uppercase">
              {ligne.membreId ? "Membre" : "Non-membre"}
            </span>
          </p>
          <p className="mt-1 text-sm break-all text-ivoire/70">
            {ligne.email} · +{ligne.telephone}
          </p>
        </div>
        <span className={`rounded-full px-2.5 py-0.5 text-[0.7rem] font-semibold ${COULEURS_STATUT[ligne.statut]}`}>
          {STATUTS[ligne.statut]}
        </span>
      </div>

      {/* Exclusion prononcée dans une autre édition sous le même email ou le même numéro (spec 5.11). */}
      {ligne.exclusion && (
        <p className="mt-4 rounded-xl border border-[#F2A7A0]/50 px-4 py-3 text-sm text-[#F2A7A0]">
          {`Attention : personne exclue d’une édition précédente le ${formaterDate(ligne.exclusion.le)} — ` +
            `motif : ${ligne.exclusion.motif}`}
        </p>
      )}

      <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
        {/* Âge inconnu une fois la date de naissance purgée (J+90). */}
        <Info label="Âge au rendez-vous">{ligne.age === null ? "Inconnu" : `${ligne.age} ans`}</Info>
        <Info label="Genre">{GENRES[ligne.genre].fiche}</Info>
        <Info label="Inscription">
          {formaterDateHeure(ligne.creeLe)}
          {ligne.valideLe && (
            <span className="block text-ivoire/60">Validée le {formaterDateHeure(ligne.valideLe)}</span>
          )}
        </Info>
        <Info label="Centres d’intérêt" className="sm:col-span-3">
          {ligne.interets.length > 0 ? ligne.interets.join(" · ") : "—"}
        </Info>
        <Info label="Présentation" className="sm:col-span-3">
          <span className="whitespace-pre-line">{ligne.presentation ?? "—"}</span>
        </Info>
        {ligne.motifRefus && (
          <Info label="Motif du refus" className="sm:col-span-3">
            {ligne.motifRefus}
          </Info>
        )}
      </dl>

      {/* Les trois formulaires restent montés, quel que soit le statut : refresh() renvoie la fiche à jour
          dans la même réponse que le résultat de l'action, et un formulaire démonté perdrait son message
          (état de useActionState), dont la confirmation de l'email de paiement. Seuls leurs boutons et
          le motif dépendent du statut. */}
      <div className={`${SI_CONTENU} mt-5 flex-wrap items-end gap-3 border-t border-white/15 pt-4`}>
        <FormulaireAdmin
          action={actionValiderParticipantCloves}
          confirmation={
            ligne.exclusion
              ? "Cette personne a été exclue d’une édition précédente. La valider quand même ?"
              : undefined
          }
          className={`${SI_CONTENU} flex-wrap items-center gap-3`}
        >
          <input type="hidden" name="participantId" value={ligne.id} />
          {enAttente && <BoutonEnvoi>Valider</BoutonEnvoi>}
        </FormulaireAdmin>
        <FormulaireAdmin
          action={actionRefuserParticipantCloves}
          confirmation={`Refuser l’inscription de ${ligne.prenom} ${ligne.nom} ? L’email « inscription non retenue » part tout de suite.`}
          className={`${SI_CONTENU} flex-1 flex-wrap items-end gap-3`}
        >
          <input type="hidden" name="participantId" value={ligne.id} />
          {enAttente && (
            <>
              <Champ
                label="Motif (facultatif, envoyé à la personne)"
                id={`motif-${ligne.id}`}
                className="w-full sm:w-auto sm:flex-1"
              >
                <input id={`motif-${ligne.id}`} name="motif" maxLength={500} className={champClasses} />
              </Champ>
              <BoutonEnvoi style="secondaire">Refuser</BoutonEnvoi>
            </>
          )}
        </FormulaireAdmin>
        <FormulaireAdmin
          action={actionAnnulerParticipantCloves}
          // Aucun email ne part à l'annulation (annulerParticipant) : la confirmation le dit.
          confirmation={`Annuler l’inscription de ${ligne.prenom} ${ligne.nom} ? Aucun email n’est envoyé : préviens la personne. Une place payée sera signalée « À rembourser ».`}
          className={`${SI_CONTENU} flex-wrap items-center gap-3`}
        >
          <input type="hidden" name="participantId" value={ligne.id} />
          {ANNULABLES.includes(ligne.statut) && <BoutonEnvoi style="danger">Annuler l’inscription</BoutonEnvoi>}
        </FormulaireAdmin>
      </div>
    </li>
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
