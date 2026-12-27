import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { participantConnecte } from "@/lib/cloves/sessions";
import { destinationInterne } from "@/lib/redirection";
import { FormulaireConnexionCloves } from "./formulaire-connexion";

export const metadata: Metadata = {
  title: "Connexion CLOVES",
  robots: { index: false },
};

const lienClasses = "font-semibold text-sable underline decoration-sable/50 underline-offset-4 hover:decoration-sable";

// Connexion à l'espace CLOVES par code email (spec 5.11), ouverte à tout participant, membre ou non. Page non
// suivie (estPageSuivie) : ses liens vers les pages suivies sont des <a> (chargement complet), sinon GTM et le
// pixel, chargés par la page suivante, reviendraient ici au retour arrière du navigateur.
export default function ConnexionClovesPage({ searchParams }: PageProps<"/cloves/connexion">) {
  return (
    <main className="flex flex-1 flex-col items-center justify-center bg-charbon px-4 py-16 text-ivoire">
      {/* Session lue à chaque requête : le reste de la page s'affiche sans l'attendre. */}
      <Suspense fallback={null}>
        <DejaConnecte searchParams={searchParams} />
      </Suspense>

      <div className="w-full max-w-md">
        <p className="text-center text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">
          Une expérience signée CLANS
        </p>
        <h1 className="mt-3 mb-8 text-center font-titre text-[clamp(2.5rem,9vw,3.5rem)] leading-none font-semibold text-sable">
          Mon espace CLOVES
        </h1>

        <FormulaireConnexionCloves />

        <p className="mt-6 text-center text-sm leading-6 text-ivoire/75">
          {/* Seule une inscription faite depuis l'espace membre s'ouvre par la session membre (participantConnecte) ;
              toute autre, même au même email, s'ouvre par le code ci-dessus. */}
          Inscrit depuis ton espace membre CLANS ?{" "}
          {/* Après la connexion membre, retour direct sur l'espace CLOVES (connexion-form.tsx lit ?suite=). */}
          {/* <a>, chargement complet : GTM et le pixel ne doivent pas revenir sur cette page au retour arrière, voir estPageSuivie */}
          <a href="/connexion?suite=/cloves/espace" className={lienClasses}>
            Connecte-toi à ton espace membre
          </a>
        </p>
        <p className="mt-3 text-center text-sm text-ivoire/60">
          {/* <a>, chargement complet : GTM et le pixel ne doivent pas revenir sur cette page au retour arrière, voir estPageSuivie */}
          <a href="/cloves" className="underline-offset-4 hover:text-ivoire hover:underline">
            ← Découvrir CLOVES
          </a>
        </p>
      </div>
    </main>
  );
}

/**
 * Participant déjà connecté (session membre ou session CLOVES) : directement vers son espace, ou vers la page
 * de l'espace demandée par ?suite= (lien d'un email vers un onglet ; aucune autre page, destinationInterne).
 */
async function DejaConnecte({ searchParams }: Pick<PageProps<"/cloves/connexion">, "searchParams">) {
  if (!(await participantConnecte())) return null;
  const { suite } = await searchParams;
  redirect(
    destinationInterne(typeof suite === "string" ? suite : null, ORIGINE_FICTIVE, ESPACE, [ESPACE]),
  );
}

const ESPACE = "/cloves/espace";
/** Origine de résolution du chemin demandé côté serveur : seule compte qu'il reste sur la même origine. */
const ORIGINE_FICTIVE = "https://cloves.invalid";
