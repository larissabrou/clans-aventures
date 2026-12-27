import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { JOURS_CONSULTATION_ESPACE } from "@/lib/cloves/regles";

export const metadata: Metadata = {
  title: "CLOVES — édition terminée",
  robots: { index: false },
};

// Page où l'espace CLOVES renvoie une fois fermé, 30 jours après le rendez-vous (exigerParticipant) : statique,
// sans données. Page non suivie (estPageSuivie) : son lien vers la page publique /cloves, suivie, est un <a>
// (chargement complet), sinon GTM et le pixel, chargés par /cloves, reviendraient ici au retour arrière.
export default function EditionClovesTerminee() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center bg-charbon px-4 py-16 text-ivoire">
      <div className="w-full max-w-md text-center">
        <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">Une expérience signée CLANS</p>
        <h1 className="mt-3 font-titre text-[clamp(2.5rem,9vw,3.5rem)] leading-none font-semibold text-sable">
          Cette édition est terminée
        </h1>
        <p className="mt-6 leading-7 text-ivoire/85">
          Merci d’avoir vécu l’aventure CLOVES. Ton espace est resté consultable {JOURS_CONSULTATION_ESPACE} jours
          après le rendez-vous : il est maintenant fermé.
        </p>
        {/* <a>, chargement complet : GTM et le pixel ne doivent pas revenir sur cette page au retour arrière, voir estPageSuivie */}
        <a
          href="/cloves"
          className="mt-8 inline-flex items-center gap-2 rounded-full bg-sable px-6 py-3 text-xs font-bold tracking-[1.5px] text-charbon uppercase transition duration-300 hover:bg-ivoire"
        >
          Découvrir CLOVES
          <ArrowRight className="size-4" />
        </a>
      </div>
    </main>
  );
}
