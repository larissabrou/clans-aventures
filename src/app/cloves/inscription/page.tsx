import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { LoaderCircle } from "lucide-react";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { membreConnecte } from "@/lib/auth";
import { editionPubliee } from "@/lib/cloves/editions";
import { phaseEdition } from "@/lib/cloves/regles";
import { formaterDateHeure } from "@/lib/membres";
import { FormulaireInscriptionCloves } from "./formulaire-inscription";

export const metadata: Metadata = {
  title: "Inscription CLOVES",
  description: "Tente l’expérience CLOVES : des rencontres anonymes signées CLANS aventures.",
};

// Inscription à l'édition publiée de CLOVES (spec 5.2), aux couleurs de la page publique : fond noir, accents
// or. L'édition et la session membre sont lues à chaque requête, derrière <Suspense>.
export default function InscriptionClovesPage() {
  return (
    <>
      <SiteHeader variant="retour" fond="sombre" />
      <main className="flex-1 bg-linear-to-b from-black to-charbon px-4 pt-32 pb-20 text-ivoire sm:px-9">
        <div className="mx-auto w-full max-w-2xl">
          <Suspense
            fallback={
              <div className="flex justify-center py-20 text-ivoire/60">
                <LoaderCircle className="size-6 animate-spin" aria-label="Chargement du formulaire" />
              </div>
            }
          >
            <InscriptionCloves />
          </Suspense>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

async function InscriptionCloves() {
  await connection(); // la phase dépend de l'heure de la requête : jamais prérendue
  const [edition, membre] = await Promise.all([editionPubliee(), membreConnecte()]);

  const phase = edition ? phaseEdition(edition, new Date()) : null;
  if (!edition || phase !== "inscriptions") {
    const ouverture = phase === "a_venir" ? edition?.inscriptionsOuvertesLe : null;
    return (
      <div className="py-12 text-center">
        <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">CLOVES</p>
        <p className="mx-auto mt-4 max-w-md leading-7 text-ivoire/80">
          {ouverture
            ? `Les inscriptions à CLOVES ouvrent le ${formaterDateHeure(ouverture)}.`
            : "Les inscriptions à CLOVES sont fermées pour le moment."}
        </p>
        <Link
          href="/cloves"
          className="mt-8 inline-flex items-center justify-center rounded-full border border-sable/60 px-7 py-3 text-xs font-bold tracking-[1.5px] text-sable uppercase transition hover:bg-sable hover:text-charbon"
        >
          Retour à CLOVES
        </Link>
      </div>
    );
  }

  return (
    <FormulaireInscriptionCloves
      edition={{
        titre: edition.titre,
        dateRendezVous: formaterDateHeure(edition.rendezVousLe),
        ageMin: edition.ageMin,
        ageMax: edition.ageMax,
        reglement: edition.reglement,
      }}
      // Seulement ces quatre champs : la fiche complète (empreinte du mot de passe…) ne part jamais au navigateur.
      membre={
        membre ? { prenom: membre.prenom, nom: membre.nom, email: membre.email, telephone: membre.telephone } : null
      }
    />
  );
}
