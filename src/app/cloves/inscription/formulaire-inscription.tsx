"use client";

import Link from "next/link";
import { startTransition, useActionState, useState } from "react";
import { CircleCheck, LoaderCircle } from "lucide-react";
import { ChampDateFr } from "@/app/admin/(gestion)/champ-date";
import { champClasses, etiquetteClasses } from "@/app/admin/(gestion)/ui";
import { DATE_NAISSANCE_INVALIDE, INTERETS_CLOVES } from "@/lib/cloves/regles";
import { inscrireCloves } from "./actions";

const INTERETS_MAX = 5;
const PRESENTATION_MAX = 300;

const aideClasses = "mt-1.5 text-xs leading-5 text-ivoire/60";

/**
 * Formulaire d'inscription à CLOVES. Un membre connecté ne saisit pas son identité (sa fiche fait foi) ;
 * un non-membre donne ses coordonnées. Avec JavaScript, onSubmit annule l'envoi natif et lance la Server
 * Function par startTransition : l'action de React viderait sinon tous les champs au retour d'un refus
 * (âge, présentation…), à ressaisir en entier. L'attribut action reste nécessaire : avant l'hydratation ou
 * sans JavaScript, il fait partir le formulaire en POST vers la Server Function. Sans lui, le navigateur
 * l'enverrait en GET, coordonnées comprises dans l'URL (historique, journaux, PageView de Meta et Google).
 */
export function FormulaireInscriptionCloves({
  edition,
  membre,
}: {
  edition: { titre: string; dateRendezVous: string; ageMin: number; ageMax: number; reglement: string };
  membre: { prenom: string; nom: string; email: string; telephone: string } | null;
}) {
  const [etat, envoyer, enCours] = useActionState(inscrireCloves, null);
  const [interets, setInterets] = useState<string[]>([]);
  const [presentation, setPresentation] = useState("");

  function basculerInteret(interet: string) {
    setInterets((choisis) =>
      choisis.includes(interet) ? choisis.filter((i) => i !== interet) : [...choisis, interet],
    );
  }

  function soumettre(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const donnees = new FormData(event.currentTarget);
    startTransition(() => envoyer(donnees));
  }

  if (etat?.ok) {
    return (
      <div role="status" className="rounded-3xl border border-sable/40 bg-white/5 px-6 py-12 text-center sm:px-10">
        <CircleCheck className="mx-auto size-10 text-sable" strokeWidth={1.5} />
        <h1 className="mt-4 font-titre text-4xl font-semibold text-sable">Demande envoyée !</h1>
        <p className="mx-auto mt-4 max-w-md leading-7 text-ivoire/80">
          L’équipe CLOVES étudie ton profil. Tu recevras un email et/ou un message WhatsApp dès qu’il sera validé, avec le lien pour régler ta
          participation.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="text-center">
        <h1 className="font-titre text-[clamp(2.75rem,8vw,4.5rem)] leading-none font-semibold text-sable">
          Tenter l’expérience
        </h1>
        <p className="mt-4 text-xs font-semibold tracking-[2px] text-ivoire/75 uppercase">
          CLOVES · {edition.titre} — {edition.dateRendezVous}
        </p>
      </div>

      <form
        action={envoyer}
        onSubmit={soumettre}
        className="mt-10 grid gap-7 rounded-3xl border border-sable/30 bg-white/5 p-6 sm:p-8"
      >
        {membre ? (
          <>
            {/* Si la session a disparu d'ici l'envoi, le serveur le dit au lieu de réclamer des champs absents. */}
            <input type="hidden" name="commeMembre" value="1" />
            <p className="rounded-2xl border border-sable/40 bg-sable/10 px-4 py-3 text-sm leading-6">
              Tu t’inscris en tant que membre CLANS :{" "}
              <strong>
                {membre.prenom} {membre.nom}
              </strong>{" "}
              · {membre.email}
            </p>
          </>
        ) : (
          <div className="grid gap-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label htmlFor="prenom" className={etiquetteClasses}>
                  Prénom
                </label>
                <input id="prenom" name="prenom" required maxLength={80} autoComplete="given-name" className={champClasses} />
              </div>
              <div>
                <label htmlFor="nom" className={etiquetteClasses}>
                  Nom
                </label>
                <input id="nom" name="nom" required maxLength={80} autoComplete="family-name" className={champClasses} />
              </div>
              <div>
                <label htmlFor="email" className={etiquetteClasses}>
                  Email
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  required
                  maxLength={200}
                  autoComplete="email"
                  className={champClasses}
                />
              </div>
              <div>
                <label htmlFor="telephone" className={etiquetteClasses}>
                  Téléphone WhatsApp
                </label>
                <input
                  id="telephone"
                  name="telephone"
                  type="tel"
                  required
                  maxLength={30}
                  autoComplete="tel"
                  className={champClasses}
                />
              </div>
            </div>
            <p className="text-sm text-ivoire/70">
              {/* Après la connexion, retour direct sur ce formulaire (connexion-form.tsx lit ?suite=). */}
              <Link
                href="/connexion?suite=/cloves/inscription"
                className="font-semibold text-sable underline decoration-sable/50 underline-offset-4 hover:decoration-sable"
              >
                Déjà membre ? Connecte-toi d’abord
              </Link>
            </p>
          </div>
        )}

        <div>
          <label htmlFor="dateNaissance" className={etiquetteClasses}>
            Date de naissance
          </label>
          <ChampDateFr
            id="dateNaissance"
            name="dateNaissance"
            valeur={null}
            autoComplete="bday"
            aideId="dateNaissance-aide"
            messageInvalide={DATE_NAISSANCE_INVALIDE}
          />
          <p id="dateNaissance-aide" className={aideClasses}>
            De {edition.ageMin} à {edition.ageMax} ans le jour du rendez-vous.
          </p>
        </div>

        <fieldset aria-describedby="genre-aide">
          <legend className={etiquetteClasses}>Je suis</legend>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["femme", "Femme"],
                ["homme", "Homme"],
              ] as const
            ).map(([valeur, libelle]) => (
              <label key={valeur} className="cursor-pointer">
                <input type="radio" name="genre" value={valeur} required className="peer sr-only" />
                <span className="inline-flex min-w-28 justify-center rounded-full border border-white/25 px-5 py-2 text-sm font-semibold text-ivoire/85 transition peer-checked:border-sable peer-checked:bg-sable/20 peer-checked:text-sable peer-focus-visible:ring-2 peer-focus-visible:ring-white hover:border-white/60">
                  {libelle}
                </span>
              </label>
            ))}
          </div>
          <p id="genre-aide" className={aideClasses}>
            CLOVES réunit des femmes et des hommes : tu découvriras les profils de l’autre genre.
          </p>
        </fieldset>

        <fieldset aria-describedby="interets-aide">
          <legend className={etiquetteClasses}>Centres d’intérêt</legend>
          <div className="flex flex-wrap gap-2">
            {INTERETS_CLOVES.map((interet) => {
              const choisi = interets.includes(interet);
              // Au-delà de cinq, les autres cases se bloquent : on décoche d'abord pour changer.
              const bloque = !choisi && interets.length >= INTERETS_MAX;
              return (
                <label key={interet} className={bloque ? "cursor-not-allowed opacity-40" : "cursor-pointer"}>
                  <input
                    type="checkbox"
                    name="interets"
                    value={interet}
                    checked={choisi}
                    disabled={bloque}
                    onChange={() => basculerInteret(interet)}
                    className="peer sr-only"
                  />
                  <span className="inline-flex rounded-full border border-white/25 px-4 py-1.5 text-sm text-ivoire/85 transition peer-checked:border-sable peer-checked:bg-sable/20 peer-checked:text-sable peer-focus-visible:ring-2 peer-focus-visible:ring-white hover:border-white/60">
                    {interet}
                  </span>
                </label>
              );
            })}
          </div>
          <p id="interets-aide" className={aideClasses}>
            Choisis de 3 à 5 centres d’intérêt.
          </p>
        </fieldset>

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="presentation" className={etiquetteClasses}>
              Présentation
            </label>
            <span className="text-xs text-ivoire/60 tabular-nums">
              {presentation.length} / {PRESENTATION_MAX}
            </span>
          </div>
          <textarea
            id="presentation"
            name="presentation"
            rows={4}
            required
            maxLength={PRESENTATION_MAX}
            value={presentation}
            onChange={(e) => setPresentation(e.target.value)}
            aria-describedby="presentation-aide"
            className={champClasses}
          />
          <p id="presentation-aide" className={aideClasses}>
            Quelques mots sur toi, sans nom, numéro, email, lien ni pseudo : ton profil reste anonyme.
          </p>
        </div>

        <div>
          <p className={etiquetteClasses}>Règlement de CLOVES</p>
          <div
            role="region"
            aria-label="Règlement de CLOVES"
            tabIndex={0}
            className="max-h-56 overflow-y-auto rounded-2xl border border-white/15 bg-black/30 p-4 text-sm leading-6 whitespace-pre-line text-ivoire/80 focus:ring-2 focus:ring-sable/40 focus:outline-none"
          >
            {edition.reglement}
          </div>
          <label className="mt-4 flex cursor-pointer gap-3 text-sm leading-6 text-ivoire/85">
            <input type="checkbox" name="reglementAccepte" required className="mt-1 size-4 shrink-0 accent-sable" />
            <span>J’ai lu et j’accepte le règlement de CLOVES.</span>
          </label>
        </div>

        <div>
          <button
            type="submit"
            disabled={enCours}
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-sable px-9 py-4 text-sm font-bold tracking-[2px] text-charbon uppercase transition duration-300 hover:bg-ivoire disabled:cursor-wait disabled:opacity-60 sm:w-auto"
          >
            {enCours && <LoaderCircle className="size-4 animate-spin" />}
            Envoyer ma demande
          </button>
          {etat && !etat.ok && (
            <p role="alert" className="mt-4 text-sm font-medium text-[#F2A7A0]">
              {etat.message}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
