import { ChampFichier } from "@/components/champ-fichier";
import type { EditionCloves } from "@/lib/cloves/editions";
import { DATES_EDITION, DATES_FACULTATIVES, finRendezVous, REGLEMENT_CLOVES_PAR_DEFAUT, type ChampDateEdition } from "@/lib/cloves/regles";
import { formaterDateHeure } from "@/lib/membres";
import { MONTANT_MINIMUM } from "@/lib/paiement/gateway";
import { ChampDateHeureFr } from "../../champ-date";
import { Champ, Pastille, champClasses, etiquetteClasses } from "../../ui";

/** « AAAA-MM-JJTHH:MM » à l'heure d'Abidjan, qui est l'heure UTC. */
const versChampDate = (date: Date) => date.toISOString().slice(0, 16);

/** Statut d'une édition : une seule publiée (sur /cloves), les autres en brouillon ou archivées. */
export function StatutEdition({ statut }: { statut: EditionCloves["statut"] }) {
  return <Pastille actif={statut === "publiee"} oui="Publiée" non={statut === "archivee" ? "Archivée" : "Brouillon"} />;
}

/** Aides sous certaines dates du calendrier. */
const AIDES_DATES: Partial<Record<ChampDateEdition, string>> = {
  inscriptionsOuvertesLe: "Facultatif : vide, les inscriptions s’ouvrent dès la publication.",
  choixFinalFermeLe: "Conseil : 7 jours avant le rendez-vous.",
};

/**
 * Champs communs à la création et à la modification d'une édition CLOVES. En modification, `maintenant`
 * fige les dates déjà passées (spec 5.11) : affichées en texte et renvoyées telles quelles, à la minute.
 */
export function ChampsEdition({
  edition,
  imageUrl,
  maintenant,
}: {
  edition?: EditionCloves;
  // Affiche actuelle de l'édition (modification), ou null.
  imageUrl?: string | null;
  maintenant?: Date;
}) {
  const prefixe = edition ? `edition-${edition.id}` : "nouvelle-edition";

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Champ label="Titre" id={`${prefixe}-titre`} className="sm:col-span-2">
        <input
          id={`${prefixe}-titre`}
          name="titre"
          required
          maxLength={120}
          placeholder="Ex. Édition février 2027"
          defaultValue={edition?.titre}
          className={champClasses}
        />
      </Champ>
      <Champ label="Accroche" id={`${prefixe}-accroche`} className="sm:col-span-2">
        <input
          id={`${prefixe}-accroche`}
          name="accroche"
          required
          maxLength={200}
          defaultValue={edition?.accroche ?? "Là où les belles histoires commencent."}
          className={champClasses}
        />
      </Champ>

      <Champ label="Description (facultative)" id={`${prefixe}-description`} className="sm:col-span-2 lg:col-span-4">
        <textarea
          id={`${prefixe}-description`}
          name="description"
          rows={3}
          maxLength={2000}
          placeholder="Ce qui attend les participants, l’esprit de l’édition…"
          defaultValue={edition?.description ?? ""}
          className={champClasses}
        />
      </Champ>

      <fieldset className="grid min-w-0 gap-4 sm:col-span-2 sm:grid-cols-2 lg:col-span-4 lg:grid-cols-4">
        <legend className="mb-3 font-titre text-xl font-semibold">Calendrier (heure d’Abidjan)</legend>
        {DATES_EDITION.map(({ champ, libelle }) => {
          // Fin non saisie : la fin implicite (rendez-vous + 6 h), qui compte pour les phases. Renvoyée telle
          // quelle, elle laisse la fin non saisie (modifierEdition) ; passée, elle est figée comme les autres.
          const date = edition ? (champ === "finLe" ? finRendezVous(edition) : edition[champ]) : null;
          const aide = AIDES_DATES[champ];
          // Une date passée ne se modifie plus : renvoyée à la minute, elle garde sa valeur enregistrée.
          if (date && maintenant && date.getTime() <= maintenant.getTime()) {
            return (
              <div key={champ}>
                <p className={etiquetteClasses}>{libelle}</p>
                <p className="py-2.5 text-sm text-ivoire/70">{formaterDateHeure(date)} — passée, non modifiable</p>
                <input type="hidden" name={champ} value={versChampDate(date)} />
              </div>
            );
          }
          return (
            <Champ key={champ} label={libelle} id={`${prefixe}-${champ}`}>
              <ChampDateHeureFr
                id={`${prefixe}-${champ}`}
                name={champ}
                valeur={date ? versChampDate(date) : null}
                libelle={libelle}
                facultatif={DATES_FACULTATIVES.includes(champ)}
              />
              {aide && <span className="mt-1 block text-xs text-ivoire/55">{aide}</span>}
            </Champ>
          );
        })}
      </fieldset>

      <Champ label="Lieu (facultatif)" id={`${prefixe}-lieu`} className="sm:col-span-2">
        <input
          id={`${prefixe}-lieu`}
          name="lieu"
          maxLength={200}
          placeholder="Ex. Restaurant Le Jardin, Cocody"
          defaultValue={edition?.lieu ?? ""}
          className={champClasses}
        />
        <span className="mt-1 block text-xs text-ivoire/55">Affiché seulement aux participants confirmés.</span>
      </Champ>
      <Champ label="Places femmes" id={`${prefixe}-places-femmes`}>
        <input
          id={`${prefixe}-places-femmes`}
          name="placesFemmes"
          type="number"
          required
          min={1}
          max={500}
          step={1}
          defaultValue={edition?.placesFemmes ?? 20}
          className={champClasses}
        />
      </Champ>
      <Champ label="Places hommes" id={`${prefixe}-places-hommes`}>
        <input
          id={`${prefixe}-places-hommes`}
          name="placesHommes"
          type="number"
          required
          min={1}
          max={500}
          step={1}
          defaultValue={edition?.placesHommes ?? 20}
          className={champClasses}
        />
      </Champ>

      <Champ label="Âge minimum" id={`${prefixe}-age-min`}>
        <input
          id={`${prefixe}-age-min`}
          name="ageMin"
          type="number"
          required
          min={18}
          max={120}
          step={1}
          defaultValue={edition?.ageMin ?? 25}
          className={champClasses}
        />
        <span className="mt-1 block text-xs text-ivoire/55">Âge vérifié à la date du rendez-vous.</span>
      </Champ>
      <Champ label="Âge maximum" id={`${prefixe}-age-max`}>
        <input
          id={`${prefixe}-age-max`}
          name="ageMax"
          type="number"
          required
          min={18}
          max={120}
          step={1}
          defaultValue={edition?.ageMax ?? 45}
          className={champClasses}
        />
      </Champ>
      <div className="grid gap-4 sm:col-span-2 sm:grid-cols-2">
        <Champ label="Prix membre (FCFA)" id={`${prefixe}-prix-membre`}>
          <input
            id={`${prefixe}-prix-membre`}
            name="prixMembre"
            type="number"
            required
            min={MONTANT_MINIMUM}
            step={1}
            defaultValue={edition?.prixMembre ?? ""}
            className={champClasses}
          />
        </Champ>
        <Champ label="Prix non-membre (FCFA)" id={`${prefixe}-prix-non-membre`}>
          <input
            id={`${prefixe}-prix-non-membre`}
            name="prixNonMembre"
            type="number"
            required
            min={MONTANT_MINIMUM}
            step={1}
            defaultValue={edition?.prixNonMembre ?? ""}
            className={champClasses}
          />
        </Champ>
        <span className="-mt-3 block text-xs text-ivoire/55 sm:col-span-2">
          Au moins {MONTANT_MINIMUM} FCFA ; le prix non-membre est le plus élevé.
        </span>
      </div>

      {edition && maintenant && edition.selectionOuverteLe.getTime() <= maintenant.getTime() ? (
        // La limite ne change plus une fois la sélection ouverte (modifierEdition) : renvoyée telle quelle.
        <div>
          <p className={etiquetteClasses}>Sélections par participant</p>
          <p className="py-2.5 text-sm text-ivoire/70">{edition.selectionsMax} — sélection commencée, non modifiable</p>
          <input type="hidden" name="selectionsMax" value={edition.selectionsMax} />
        </div>
      ) : (
        <Champ label="Sélections par participant" id={`${prefixe}-selections`}>
          <input
            id={`${prefixe}-selections`}
            name="selectionsMax"
            type="number"
            required
            min={1}
            max={20}
            step={1}
            defaultValue={edition?.selectionsMax ?? 5}
            className={champClasses}
          />
          <span className="mt-1 block text-xs text-ivoire/55">Nombre maximum de profils choisis.</span>
        </Champ>
      )}

      <div className="flex flex-wrap items-start gap-5 sm:col-span-2 lg:col-span-4">
        {imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- image servie par /api (stockée en base)
          <img src={imageUrl} alt="Affiche actuelle de l’édition" className="h-40 w-28 rounded-xl border border-white/30 object-cover" />
        )}
        <div className="min-w-60 flex-1">
          <Champ label={imageUrl ? "Remplacer l’affiche" : "Affiche (image)"} id={`${prefixe}-image`}>
            <ChampFichier id={`${prefixe}-image`} name="image" accept="image/jpeg,image/png,image/webp" />
          </Champ>
          <p className="mt-1.5 text-xs text-ivoire/50">
            JPEG, PNG ou WebP, 4 Mo maximum. Affichée en tête de la page publique /cloves.
          </p>
        </div>
      </div>

      <Champ label="Règlement, affiché à l’inscription" id={`${prefixe}-reglement`} className="sm:col-span-2 lg:col-span-4">
        <textarea
          id={`${prefixe}-reglement`}
          name="reglement"
          required
          rows={10}
          maxLength={20_000}
          placeholder="Conditions de participation, respect des autres participants, annulation et remboursement…"
          defaultValue={edition?.reglement ?? REGLEMENT_CLOVES_PAR_DEFAUT}
          className={champClasses}
          aria-describedby={`${prefixe}-reglement-aide`}
        />
        <p id={`${prefixe}-reglement-aide`} className="mt-1.5 text-xs text-ivoire/50">
          {edition
            ? "Garde les mentions sur ce que voit l’équipe (pas de chiffrement en base) et sur la suppression des données 90 jours après le rendez-vous."
            : "Modèle à relire et compléter (partie entre crochets). Garde les mentions sur ce que voit l’équipe (pas de chiffrement en base) et sur la suppression des données 90 jours après le rendez-vous."}
        </p>
      </Champ>
    </div>
  );
}
