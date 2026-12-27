import Link from "next/link";
import { ArrowRight, CalendarHeart, Ticket } from "lucide-react";
import { formatFcfa } from "@/lib/adhesion";
import type { EditionCloves } from "@/lib/cloves/editions";
import { formaterDate } from "@/lib/membres";

const boutonClasses =
  "inline-flex items-center gap-2 rounded-full px-6 py-3 text-xs font-bold tracking-[1.5px] uppercase transition duration-300";

/**
 * Carte de l'édition CLOVES publiée : accueil (« Nos plans ») et Bon plan. Mène à la page publique /cloves
 * (Link : page suivie, comme celles qui affichent la carte). Le lieu n'y figure jamais : il est réservé aux
 * participants confirmés (spec 5.1). `niveauTitre` suit la page : h3 sous le h2 de l'accueil, h2 sous le h1 de
 * Bon plan (pas de niveau sauté). `lienEspace` (Bon plan, membre inscrit à cette édition) : lien « Mon espace
 * CLOVES » en plus, en <a> (chargement complet) : l'espace n'est pas suivi, voir estPageSuivie.
 */
export function CarteCloves({
  edition,
  imageUrl,
  niveauTitre,
  lienEspace,
}: {
  edition: Pick<EditionCloves, "titre" | "accroche" | "rendezVousLe" | "prixMembre" | "prixNonMembre">;
  imageUrl: string | null;
  niveauTitre?: "h2" | "h3";
  lienEspace?: boolean;
}) {
  const Titre = niveauTitre ?? "h3";
  return (
    <article
      className={`grid overflow-hidden rounded-2xl bg-charbon text-ivoire shadow-[0_20px_50px_rgba(0,0,0,0.25)] ring-1 ring-sable/50 ${
        imageUrl ? "sm:grid-cols-[14rem_minmax(0,1fr)]" : ""
      }`}
    >
      {imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- image servie par /api (stockée en base)
        <img src={imageUrl} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover sm:aspect-auto sm:h-full" />
      )}
      <div className="flex flex-col p-6 sm:p-7">
        <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">CLOVES · Rencontres anonymes</p>
        <Titre className="mt-2 font-titre text-3xl leading-tight font-semibold">{edition.titre}</Titre>
        <p className="mt-1 font-titre text-lg text-ivoire/80 italic">{edition.accroche}</p>

        <div className="mt-4 grid gap-1.5 text-sm text-ivoire/80">
          <p className="flex items-center gap-2">
            <CalendarHeart className="size-4 shrink-0 text-sable" strokeWidth={1.75} />
            {formaterDate(edition.rendezVousLe)}
          </p>
          <p className="flex items-center gap-2">
            <Ticket className="size-4 shrink-0 text-sable" strokeWidth={1.75} />
            Membre {formatFcfa(edition.prixMembre)} FCFA · Non-membre {formatFcfa(edition.prixNonMembre)} FCFA
          </p>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {lienEspace && (
            // <a>, chargement complet : GTM et le pixel ne doivent pas rester chargés, voir estPageSuivie
            <a href="/cloves/espace" className={`${boutonClasses} bg-sable text-charbon hover:bg-ivoire`}>
              Mon espace CLOVES
              <ArrowRight className="size-4" />
            </a>
          )}
          <Link
            href="/cloves"
            className={`${boutonClasses} ${
              lienEspace
                ? "text-sable ring-1 ring-sable/60 hover:bg-sable/10"
                : "bg-sable text-charbon hover:bg-ivoire"
            }`}
          >
            Découvrir CLOVES
            {!lienEspace && <ArrowRight className="size-4" />}
          </Link>
        </div>
      </div>
    </article>
  );
}
