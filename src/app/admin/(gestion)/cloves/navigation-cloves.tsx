import Link from "next/link";

type Rubrique =
  | "tableau"
  | "editions"
  | "inscriptions"
  | "paiements"
  | "profils"
  | "matching"
  | "signalements"
  | "cadeaux"
  | "rendez-vous"
  | "parametres";

/**
 * Rubriques de l'administration CLOVES (noms de la spec 5.8), en onglets. `editionId` : édition affichée,
 * gardée par le tableau de bord, les inscriptions, les paiements, les profils, le matching, les signalements
 * et le rendez-vous (null : la publiée, sinon la plus récente).
 */
export function NavigationCloves({ actif, editionId }: { actif: Rubrique; editionId: number | null }) {
  const edition = editionId === null ? "" : `?edition=${editionId}`;
  const rubriques: { cle: Rubrique; label: string; href: string }[] = [
    { cle: "tableau", label: "Tableau de bord", href: `/admin/cloves${edition}` },
    { cle: "editions", label: "Gestion des éditions", href: "/admin/cloves/editions" },
    { cle: "inscriptions", label: "Inscriptions et validations", href: `/admin/cloves/inscriptions${edition}` },
    { cle: "paiements", label: "Gestion des paiements", href: `/admin/cloves/paiements${edition}` },
    { cle: "profils", label: "Profils et préférences", href: `/admin/cloves/profils${edition}` },
    { cle: "matching", label: "Matching et sélections", href: `/admin/cloves/matching${edition}` },
    { cle: "signalements", label: "Messagerie et signalements", href: `/admin/cloves/signalements${edition}` },
    { cle: "cadeaux", label: "Cadeaux et attentions", href: "/admin/cloves/cadeaux" },
    { cle: "rendez-vous", label: "Choix finaux et rendez-vous", href: `/admin/cloves/rendez-vous${edition}` },
    { cle: "parametres", label: "Paramètres CLOVES", href: "/admin/cloves/parametres" },
  ];

  return (
    <nav aria-label="Rubriques CLOVES" className="mb-8 flex flex-wrap gap-2">
      {rubriques.map(({ cle, label, href }) => (
        <Link
          key={cle}
          href={href}
          aria-current={cle === actif ? "page" : undefined}
          className={`rounded-full px-4 py-2 text-xs font-semibold transition ${
            cle === actif ? "bg-terre/35 text-ivoire" : "text-sable hover:bg-terre/20 hover:text-ivoire"
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
