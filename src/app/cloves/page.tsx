import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { CalendarHeart, HeartHandshake, LoaderCircle, Sparkles, UserRoundSearch } from "lucide-react";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { TexteAvecLiens } from "@/components/texte-avec-liens";
import { formatFcfa } from "@/lib/adhesion";
import { dateImageEdition, editionPubliee, placesRestantes, urlImageEdition } from "@/lib/cloves/editions";
import { phaseEdition } from "@/lib/cloves/regles";
import { formaterDateHeure } from "@/lib/membres";

export const metadata: Metadata = {
  title: "CLOVES",
  description:
    "Rencontres anonymes signées CLANS aventures : des profils sans nom ni photo, des choix réciproques, puis le rendez-vous.",
};

/** « Comment fonctionne CLOVES ? » : les trois temps de l'aventure. */
const ETAPES = [
  {
    titre: "Découvrir",
    texte: "Des profils anonymes : un identifiant, un âge, des centres d’intérêt, quelques mots. Ni nom, ni photo.",
    Icone: UserRoundSearch,
  },
  {
    titre: "Se choisir",
    texte: "Tu choisis les profils qui te plaisent. Quand le choix est réciproque, c’est un match : vous pouvez vous écrire.",
    Icone: Sparkles,
  },
  {
    titre: "Se rencontrer",
    texte: "Une semaine avant le rendez-vous, chacun fait son choix final. Le jour J, CLANS organise la rencontre.",
    Icone: HeartHandshake,
  },
];

// Page publique de CLOVES (spec 5.10), aux couleurs de l'affiche : fond noir, accents or. L'édition publiée
// est lue en base à chaque requête, derrière <Suspense>. Le lieu n'y figure jamais (participants confirmés).
export default function ClovesPage() {
  return (
    <>
      <SiteHeader fond="sombre" />
      <main className="flex-1 bg-linear-to-b from-black to-charbon px-4 pt-32 pb-20 text-ivoire sm:px-9">
        <div className="mx-auto w-full max-w-3xl">
          <Suspense
            fallback={
              <div className="flex justify-center py-20 text-ivoire/60">
                <LoaderCircle className="size-6 animate-spin" aria-label="Chargement de CLOVES" />
              </div>
            }
          >
            <PresentationCloves />
          </Suspense>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

function textePlaces(restantes: number) {
  if (restantes === 0) return "complet";
  return `${restantes} place${restantes > 1 ? "s" : ""}`;
}

async function PresentationCloves() {
  await connection(); // la phase dépend de l'heure de la requête : jamais prérendue
  const edition = await editionPubliee();

  if (!edition) {
    return (
      <div className="py-12 text-center">
        <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">Une expérience signée CLANS</p>
        <h1 className="mt-3 font-titre text-[clamp(3.5rem,12vw,6rem)] leading-none font-semibold tracking-[0.15em] text-sable">
          CLOVES
        </h1>
        <p className="mx-auto mt-6 max-w-md leading-7 text-ivoire/75">
          La prochaine édition de CLOVES se prépare. Reviens très vite !
        </p>
      </div>
    );
  }

  const [places, dateImage] = await Promise.all([placesRestantes(edition.id), dateImageEdition(edition.id)]);
  const imageUrl = urlImageEdition(edition.id, dateImage);
  const inscriptionsOuvertes = phaseEdition(edition, new Date()) === "inscriptions";

  return (
    <article className="text-center">
      {imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- image servie par /api (stockée en base)
        <img
          src={imageUrl}
          alt={`Affiche CLOVES — ${edition.titre}`}
          className="mx-auto mb-10 w-full max-w-md rounded-2xl shadow-[0_30px_80px_rgba(0,0,0,0.5)] ring-1 ring-sable/40"
        />
      )}

      <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">Une expérience signée CLANS</p>
      <h1 className="mt-3 font-titre text-[clamp(3.5rem,12vw,6rem)] leading-none font-semibold tracking-[0.15em] text-sable">
        CLOVES
      </h1>
      <p className="mt-4 font-titre text-2xl text-ivoire/90 italic sm:text-3xl">{edition.accroche}</p>
      <p className="mt-6 inline-flex items-center gap-2 text-sm font-semibold tracking-[1px] uppercase">
        <CalendarHeart className="size-4 text-sable" strokeWidth={1.75} />
        {formaterDateHeure(edition.rendezVousLe)}
      </p>
      <p className="mx-auto mt-6 max-w-xl leading-8 text-ivoire/80">
        {edition.placesFemmes + edition.placesHommes} participants. Des inconnus. Des affinités. Et peut-être le début
        d’une belle histoire.
      </p>

      <div className="mt-8">
        {inscriptionsOuvertes ? (
          <Link
            href="/cloves/inscription"
            className="inline-flex items-center justify-center rounded-full bg-sable px-9 py-4 text-sm font-bold tracking-[2px] text-charbon uppercase shadow-[0_10px_40px_rgba(217,194,154,0.25)] transition duration-300 hover:-translate-y-1 hover:bg-ivoire"
          >
            Tenter l’expérience
            <span className="ml-3 text-xl" aria-hidden>
              →
            </span>
          </Link>
        ) : (
          <p className="inline-block rounded-full border border-sable/50 px-6 py-3 text-sm text-sable">
            Les inscriptions sont closes pour cette édition.
          </p>
        )}
      </div>
      <p className="mt-4 text-xs tracking-[2px] text-ivoire/60 uppercase">
        De {edition.ageMin} à {edition.ageMax} ans · Sur validation du profil
      </p>

      {/* TARIFS ET PLACES RESTANTES (par genre) */}
      <div className="mt-12 grid gap-4 text-left sm:grid-cols-2">
        <div className="rounded-2xl border border-sable/40 p-5">
          <p className="text-[0.65rem] font-semibold tracking-[2px] text-sable uppercase">Tarifs</p>
          <p className="mt-2 text-sm">
            Membre CLANS : <strong>{formatFcfa(edition.prixMembre)} FCFA</strong>
          </p>
          <p className="mt-1 text-sm">
            Non-membre : <strong>{formatFcfa(edition.prixNonMembre)} FCFA</strong>
          </p>
        </div>
        <div className="rounded-2xl border border-sable/40 p-5">
          <p className="text-[0.65rem] font-semibold tracking-[2px] text-sable uppercase">Places restantes</p>
          <p className="mt-2 text-sm">
            Femmes : <strong>{textePlaces(places.femmes)}</strong> · Hommes : <strong>{textePlaces(places.hommes)}</strong>
          </p>
        </div>
      </div>

      {edition.description && (
        <p className="mt-10 text-left leading-7 whitespace-pre-line text-ivoire/80">
          <TexteAvecLiens texte={edition.description} />
        </p>
      )}

      <section aria-labelledby="cloves-fonctionnement" className="mt-16">
        <h2 id="cloves-fonctionnement" className="font-titre text-3xl font-semibold sm:text-4xl">
          Comment fonctionne CLOVES ?
        </h2>
        <ol className="mt-8 grid gap-4 text-left sm:grid-cols-3">
          {ETAPES.map(({ titre, texte, Icone }) => (
            <li key={titre} className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10">
              <Icone className="size-7 text-sable" strokeWidth={1.5} />
              <h3 className="mt-3 font-titre text-2xl font-semibold text-sable">{titre}</h3>
              <p className="mt-2 text-sm leading-6 text-ivoire/75">{texte}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Participants déjà inscrits : connexion à leur espace par code email. */}
      <p className="mt-12 text-sm text-ivoire/75">
        {/* <a>, chargement complet : GTM et le pixel ne doivent pas rester chargés, voir estPageSuivie */}
        <a
          href="/cloves/connexion"
          className="font-semibold text-sable underline decoration-sable/50 underline-offset-4 hover:decoration-sable"
        >
          J’ai déjà un espace CLOVES
        </a>
      </p>
    </article>
  );
}
