"use client";

import { useLayoutEffect, useState, useTransition } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { Heart } from "lucide-react";
import type { MatchAnonyme } from "@/lib/cloves/matchs";
import { choisirFinalCloves } from "../actions";

/**
 * Cartes du choix final (spec 5.5) : une seule personne parmi ses matchs disponibles, modifiable jusqu'à la
 * fermeture. Le choix affiché est celui que confirme le serveur ; un seul envoi à la fois : tous les boutons
 * sont inactifs pendant qu'un choix part.
 */
export function ChoixFinalCloves({ options, choix: choixRecu }: { options: MatchAnonyme[]; choix: string | null }) {
  const router = useRouter();
  const [choix, setChoix] = useState(choixRecu);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, demarrer] = useTransition();

  // Avec cacheComponents, une page quittée reste montée dans <Activity> : à son retour, le serveur renvoie de
  // nouvelles options (match bloqué entre-temps, choix fait dans un autre onglet) sans réinitialiser l'état.
  // Chaque réponse du serveur est un nouveau tableau : le choix repart alors de la base.
  const [recues, setRecues] = useState(options);
  if (options !== recues) {
    setRecues(options);
    setChoix(choixRecu);
  }

  // Page masquée par <Activity> (onglet quitté) : un ancien refus ne s'affiche plus au retour.
  useLayoutEffect(() => () => setErreur(null), []);

  function choisir(identifiant: string) {
    setErreur(null);
    demarrer(async () => {
      let resultat: Awaited<ReturnType<typeof choisirFinalCloves>>;
      try {
        resultat = await choisirFinalCloves(identifiant);
      } catch (echec) {
        // Redirection de l'action (session expirée → /cloves/connexion) : laissée au routeur de Next.js.
        unstable_rethrow(echec);
        // Réseau coupé ou erreur du serveur : un message plutôt que l'écran d'erreur de toute la page.
        setErreur("Connexion impossible. Vérifie ton réseau et réessaie.");
        return;
      }
      if (!resultat.ok) {
        setErreur(resultat.message);
        router.refresh(); // options et choix relus : match devenu indisponible, choix final fermé entre-temps
        return;
      }
      setChoix(identifiant);
    });
  }

  return (
    <div>
      <div className="rounded-2xl border border-sable/30 bg-sable/5 px-5 py-4">
        <p aria-live="polite" className="text-sm font-semibold text-sable">
          {choix ? `Ton choix : ${choix}` : "Tu n’as pas encore fait ton choix."}
        </p>
        {erreur && (
          <p role="alert" className="mt-2 text-sm text-red-300">
            {erreur}
          </p>
        )}
      </div>

      <ul aria-busy={enCours} className="mt-5 grid gap-4 sm:grid-cols-2">
        {options.map(({ identifiant, age, interets, presentation }) => {
          const choisi = identifiant === choix;
          return (
            <li
              key={identifiant}
              className={`rounded-2xl border p-5 ${choisi ? "border-sable bg-sable/10" : "border-white/15 bg-white/5"}`}
            >
              <p className="font-titre text-2xl leading-tight font-semibold text-sable">
                {identifiant} · {age} ans
              </p>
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
              <div className="mt-4">
                {choisi ? (
                  <p className="inline-flex items-center gap-1.5 rounded-full bg-sable px-2.5 py-0.5 text-[0.65rem] font-bold tracking-[1px] text-charbon uppercase">
                    <Heart className="size-3 fill-current" />
                    Mon choix final
                  </p>
                ) : (
                  <button
                    type="button"
                    disabled={enCours}
                    onClick={() => choisir(identifiant)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-sable/60 px-4 py-2 text-xs font-bold tracking-[1px] text-sable uppercase transition enabled:hover:bg-sable enabled:hover:text-charbon disabled:cursor-wait disabled:opacity-60"
                  >
                    <Heart className="size-4" />
                    {choix ? `Choisir plutôt ${identifiant}` : `Choisir ${identifiant}`}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
