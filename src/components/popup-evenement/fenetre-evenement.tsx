"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays, X } from "lucide-react";

export type EvenementPopup = {
  /** Identifie l'événement : la popup fermée ne revient pas pour lui pendant la visite. */
  cle: string;
  surtitre: string;
  titre: string;
  date: string;
  image: string | null;
  href: string;
  action: string;
};

const CLE_STOCKAGE = "clans-popup-evenement";
const DELAI_MS = 1500;

/**
 * Fenêtre modale du prochain événement, ouverte peu après l'arrivée sur l'accueil, une seule fois par visite
 * (onglet) et par événement. Échap, le bouton « Plus tard », la croix ou un clic hors de la fenêtre la ferment.
 */
export function FenetreEvenement({ evenement }: { evenement: EvenementPopup }) {
  const dialogue = useRef<HTMLDialogElement>(null);
  const [ouverte, setOuverte] = useState(false);

  useEffect(() => {
    let dejaVue = false;
    try {
      dejaVue = sessionStorage.getItem(CLE_STOCKAGE) === evenement.cle;
    } catch {
      // Stockage indisponible (navigation privée stricte) : la popup s'affiche à chaque visite de l'accueil.
    }
    if (dejaVue) return;
    const minuteur = setTimeout(() => {
      dialogue.current?.showModal();
      setOuverte(true);
    }, DELAI_MS);
    return () => clearTimeout(minuteur);
  }, [evenement.cle]);

  function memoriser() {
    try {
      sessionStorage.setItem(CLE_STOCKAGE, evenement.cle);
    } catch {
      // Sans stockage, rien à mémoriser.
    }
  }

  function fermer() {
    dialogue.current?.close();
  }

  return (
    <dialog
      ref={dialogue}
      aria-labelledby="popup-evenement-titre"
      onClose={() => {
        memoriser();
        setOuverte(false);
      }}
      // Clic sur le voile (hors du contenu) : fermeture.
      onClick={(e) => {
        if (e.target === e.currentTarget) fermer();
      }}
      className="m-auto w-[min(92vw,26rem)] overflow-hidden rounded-2xl bg-charbon p-0 text-ivoire shadow-[0_30px_90px_rgba(0,0,0,0.6)] ring-1 ring-sable/50 backdrop:bg-black/70"
    >
      {ouverte && (
        <div>
          <div className="relative">
            {evenement.image ? (
              // eslint-disable-next-line @next/next/no-img-element -- image servie par /api (stockée en base)
              <img src={evenement.image} alt="" className="aspect-[16/10] w-full object-cover" />
            ) : (
              <div className="aspect-[16/10] w-full bg-linear-to-br from-foret to-charbon" />
            )}
            <button
              type="button"
              onClick={fermer}
              aria-label="Fermer"
              className="absolute top-3 right-3 flex size-9 items-center justify-center rounded-full bg-black/60 text-ivoire transition hover:bg-black/80"
            >
              <X className="size-5" />
            </button>
          </div>
          <div className="p-6 text-center">
            <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">{evenement.surtitre}</p>
            <h2 id="popup-evenement-titre" className="mt-2 font-titre text-3xl leading-tight font-semibold">
              {evenement.titre}
            </h2>
            <p className="mt-3 inline-flex items-center gap-2 text-sm text-ivoire/80">
              <CalendarDays className="size-4 text-sable" strokeWidth={1.75} aria-hidden />
              {evenement.date}
            </p>
            <div className="mt-6 grid gap-3">
              {/* <a>, chargement complet : GTM et le pixel suivent la page d'arrivée (voir estPageSuivie). */}
              <a
                href={evenement.href}
                onClick={memoriser}
                className="inline-flex items-center justify-center rounded-full bg-sable px-6 py-3.5 text-sm font-bold tracking-[1.5px] text-charbon uppercase transition hover:bg-ivoire"
              >
                {evenement.action}
              </a>
              <button
                type="button"
                onClick={fermer}
                className="text-sm text-ivoire/70 underline-offset-4 transition hover:text-ivoire hover:underline"
              >
                Plus tard
              </button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
