"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ACCUEIL = "/cloves/espace";

/**
 * Onglets de l'espace CLOVES (Accueil, Profils, Matchs, Final). Accueil n'est actif que sur sa propre page
 * (toutes les autres sont en dessous) ; un autre onglet l'est aussi sur ses sous-pages (une conversation
 * sous Matchs). Un onglet indisponible reste visible, atténué et non cliquable, avec sa `raison` (pas encore
 * confirmé, ou accès fermé pour un participant exclu). Sur mobile, les quatre onglets se partagent la largeur.
 */
export function OngletsCloves({
  onglets,
}: {
  onglets: { libelle: string; href: string; disponible: boolean; raison: string }[];
}) {
  const chemin = usePathname();
  const estActif = (href: string) => chemin === href || (href !== ACCUEIL && chemin.startsWith(`${href}/`));

  return (
    <nav aria-label="Mon aventure CLOVES" className="-mb-px">
      <ul className="grid grid-cols-4 sm:flex sm:gap-1">
        {onglets.map(({ libelle, href, disponible, raison }) => {
          const actif = estActif(href);
          return (
            <li key={href}>
              {disponible ? (
                <Link
                  href={href}
                  aria-current={actif ? "page" : undefined}
                  className={`block border-b-2 px-1 py-3 text-center text-xs font-semibold tracking-[1px] uppercase transition sm:px-4 sm:tracking-[2px] ${
                    actif ? "border-sable text-sable" : "border-transparent text-ivoire/70 hover:text-ivoire"
                  }`}
                >
                  {libelle}
                </Link>
              ) : (
                <span
                  aria-disabled="true"
                  title={raison}
                  className="block cursor-not-allowed border-b-2 border-transparent px-1 py-3 text-center text-xs font-semibold tracking-[1px] text-ivoire/30 uppercase sm:px-4 sm:tracking-[2px]"
                >
                  {libelle}
                  <span className="sr-only"> ({raison})</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
