import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ChevronRight, HeartHandshake, LoaderCircle, Sparkles, UserRoundSearch } from "lucide-react";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { AfficheCloves, CLASSE_BOUTON_OR, horaireAffiche } from "@/components/cloves/affiche-cloves";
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
      <main className="flex-1 bg-linear-to-b from-black to-charbon px-4 pt-28 pb-20 text-ivoire sm:px-9">
        <div className="mx-auto w-full max-w-4xl">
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
      <AfficheCloves
        imageUrl={null}
        titre="CLOVES"
        accroche="Là où les belles histoires commencent."
        horaire={null}
        participants={null}
        action={
          <p className="mx-auto max-w-md leading-7 text-ivoire/80">
            La prochaine édition de CLOVES se prépare. Reviens très vite !
          </p>
        }
        conditions={<span>Sur validation du profil</span>}
      />
    );
  }

  const [places, dateImage] = await Promise.all([placesRestantes(edition.id), dateImageEdition(edition.id)]);
  const imageUrl = urlImageEdition(edition.id, dateImage);
  const phase = phaseEdition(edition, new Date());
  const inscriptionsOuvertes = phase === "inscriptions";
  // Édition annoncée, enregistrements pas encore ouverts (phaseEdition : « a_venir » pour une édition publiée).
  const ouvertureAVenir = phase === "a_venir" ? edition.inscriptionsOuvertesLe : null;

  return (
    <article className="text-center">
      <AfficheCloves
        imageUrl={imageUrl}
        titre={edition.titre}
        accroche={edition.accroche}
        horaire={horaireAffiche(edition.rendezVousLe, edition.finLe)}
        participants={edition.placesFemmes + edition.placesHommes}
        action={
          inscriptionsOuvertes ? (
            <Link href="/cloves/inscription" className={CLASSE_BOUTON_OR}>
              Tenter l’expérience
              <ChevronRight className="size-6" strokeWidth={2.5} aria-hidden />
            </Link>
          ) : (
            <p className="inline-block rounded-full border border-[#e3c582]/60 px-6 py-3 text-sm text-[#e3c582]">
              {ouvertureAVenir
                ? `Inscriptions à partir du ${formaterDateHeure(ouvertureAVenir)}`
                : "Les inscriptions sont closes pour cette édition."}
            </p>
          )
        }
        conditions={
          <>
            <span>
              De {edition.ageMin} à {edition.ageMax} ans
            </span>
            <span aria-hidden className="hidden h-4 w-px bg-[#e3c582]/60 sm:block" />
            <span>Sur validation du profil</span>
          </>
        }
      />

      {/* TARIFS ET PLACES RESTANTES (par genre) */}
      <div className="mx-auto mt-12 grid max-w-3xl gap-4 text-left sm:grid-cols-2">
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
