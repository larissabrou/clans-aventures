"use client";

import { useId, useLayoutEffect, useState, useTransition } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { Heart } from "lucide-react";
import type { ProfilAnonyme } from "@/lib/cloves/profils";
import { basculerSelectionCloves } from "../actions";

/** Identifiants des profils choisis, d'après la liste envoyée par le serveur. */
const choisisDe = (profils: ProfilAnonyme[]) =>
  new Set(profils.filter((profil) => profil.selectionne).map((profil) => profil.identifiant));

/**
 * Cartes de l'onglet Profils et leurs cœurs (spec 5.5). Un clic choisit le profil ou retire ce choix ; l'état
 * du cœur et le compteur sont ceux que renvoie le serveur, qui ne compte que les choix encore valables. Un seul
 * envoi à la fois : tous les cœurs sont inactifs pendant qu'un choix part. `modifiable` faux (sélection
 * terminée) : cœurs figés, en lecture seule.
 */
export function ProfilsCloves({
  profils,
  selectionsMax,
  modifiable,
}: {
  profils: ProfilAnonyme[];
  selectionsMax: number;
  modifiable: boolean;
}) {
  const router = useRouter();
  const [choisis, setChoisis] = useState(() => choisisDe(profils));
  const [total, setTotal] = useState(() => choisisDe(profils).size);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, demarrer] = useTransition();
  const limiteAtteinte = total >= selectionsMax;
  const idLimite = useId();

  // Avec cacheComponents, une page quittée reste montée dans <Activity> : à son retour, le serveur renvoie une
  // nouvelle liste (profil choisi exclu entre-temps, cœurs donnés dans un autre onglet) sans réinitialiser
  // l'état. Chaque réponse du serveur est un nouveau tableau : cœurs et compteur repartent alors de la base.
  // Entre deux réponses, l'état reste celui que renvoie basculerSelectionCloves.
  const [recus, setRecus] = useState(profils);
  if (profils !== recus) {
    setRecus(profils);
    setChoisis(choisisDe(profils));
    setTotal(choisisDe(profils).size);
  }

  // Page masquée par <Activity> (onglet quitté) : un ancien refus ne s'affiche plus au retour.
  useLayoutEffect(() => () => setErreur(null), []);

  function basculer(identifiant: string) {
    setErreur(null);
    demarrer(async () => {
      let resultat: Awaited<ReturnType<typeof basculerSelectionCloves>>;
      try {
        resultat = await basculerSelectionCloves(identifiant);
      } catch (echec) {
        // Redirection de l'action (session expirée → /cloves/connexion) : laissée au routeur de Next.js.
        unstable_rethrow(echec);
        // Réseau coupé ou erreur du serveur : un message plutôt que l'écran d'erreur de toute la page.
        setErreur("Connexion impossible. Vérifie ton réseau et réessaie.");
        return;
      }
      if (!resultat.ok) {
        setErreur(resultat.message);
        router.refresh(); // profils et compteur relus : profil devenu indisponible, limite atteinte ailleurs
        return;
      }
      setChoisis((avant) => {
        const apres = new Set(avant);
        if (resultat.selectionne) apres.add(identifiant);
        else apres.delete(identifiant);
        return apres;
      });
      setTotal(resultat.total);
    });
  }

  return (
    <div>
      {/* Compteur toujours visible pendant le défilement des cartes, avec le refus éventuel. */}
      <div className="sticky top-0 z-10 -mx-4 border-b border-white/10 bg-charbon/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <p aria-live="polite" className="text-sm font-semibold text-sable">
          {total} / {selectionsMax} sélections
        </p>
        {modifiable && limiteAtteinte && (
          <p id={idLimite} className="mt-1 text-xs text-ivoire/70">
            Retire un cœur pour en choisir un autre.
          </p>
        )}
        {erreur && (
          <p role="alert" className="mt-2 text-sm text-red-300">
            {erreur}
          </p>
        )}
      </div>

      <ul aria-busy={enCours} className="mt-5 grid gap-4 sm:grid-cols-2">
        {profils.map(({ identifiant, age, interets, presentation }) => {
          const choisi = choisis.has(identifiant);
          // Estompé : rien à faire sur ce cœur (choix figés, ou limite atteinte pour un profil non choisi).
          const estompe = !choisi && (!modifiable || limiteAtteinte);
          return (
            <li key={identifiant} className="rounded-2xl border border-white/15 bg-white/5 p-5">
              <div className="flex items-start justify-between gap-4">
                <p className="font-titre text-2xl leading-tight font-semibold text-sable">
                  {identifiant} · {age} ans
                </p>
                {/* Nom stable, l'état passe par aria-pressed (lu « Choisir CLV-012, bouton, activé ») ; un cœur
                    désactivé par la limite dit pourquoi (aria-describedby). */}
                <button
                  type="button"
                  aria-pressed={choisi}
                  aria-label={`Choisir ${identifiant}`}
                  aria-describedby={modifiable && !choisi && limiteAtteinte ? idLimite : undefined}
                  disabled={!modifiable || enCours || (!choisi && limiteAtteinte)}
                  onClick={() => basculer(identifiant)}
                  className={`inline-flex size-11 shrink-0 items-center justify-center rounded-full border transition disabled:cursor-not-allowed ${
                    choisi
                      ? "border-sable bg-sable/15 text-sable"
                      : "border-white/25 text-ivoire/70 enabled:hover:border-sable enabled:hover:text-sable"
                  } ${estompe ? "opacity-40" : ""}`}
                >
                  <Heart className={`size-5 ${choisi ? "fill-current" : ""}`} />
                </button>
              </div>
              {interets.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {interets.map((interet) => (
                    <li key={interet} className="rounded-full border border-sable/40 px-2.5 py-0.5 text-xs text-ivoire/85">
                      {interet}
                    </li>
                  ))}
                </ul>
              )}
              {presentation && (
                <p className="mt-3 text-sm leading-6 whitespace-pre-line text-ivoire/80">{presentation}</p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
