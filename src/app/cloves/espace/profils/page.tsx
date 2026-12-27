import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { LoaderCircle } from "lucide-react";
import { profilsVisibles } from "@/lib/cloves/profils";
import { ONGLET_FERME_EXCLU, phaseEdition } from "@/lib/cloves/regles";
import { exigerParticipant } from "@/lib/cloves/sessions";
import { formaterDateHeure } from "@/lib/membres";
import { ProfilsCloves } from "./profils-cloves";

export const metadata: Metadata = { title: "Profils — CLOVES" };

// Onglet Profils de l'espace CLOVES (spec 5.5) : les profils anonymes de l'autre genre et les cœurs du
// participant pendant la phase sélection, en lecture seule ensuite. Lu à chaque requête, derrière <Suspense>.
export default function PageProfilsCloves() {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-20 text-ivoire/60">
          <LoaderCircle className="size-6 animate-spin" aria-label="Chargement des profils" />
        </div>
      }
    >
      <Profils />
    </Suspense>
  );
}

async function Profils() {
  // Participation des onglets : celle de l'édition précédente encore consultable, le cas échéant (sessions.ts).
  const participant = await exigerParticipant("onglets"); // renvoie vers /cloves/connexion si besoin
  await connection(); // profils et cœurs selon l'heure de la requête
  const maintenant = new Date();
  const { edition } = participant;
  // Surtitre et titre toujours présents, même en attente : chaque page de l'espace a son <h1>.
  const page = (contenu: React.ReactNode) => (
    <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
      <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">CLOVES · {edition.titre}</p>
      <h1 className="mt-2 font-titre text-4xl leading-tight font-semibold sm:text-5xl">Les profils</h1>
      {contenu}
    </div>
  );
  const message = (contenu: React.ReactNode) => page(<p className="mt-3 leading-7 text-ivoire/85">{contenu}</p>);

  if (participant.statut === "exclu") return message(ONGLET_FERME_EXCLU);
  if (participant.statut !== "confirme") {
    return message("Les profils s’ouvrent aux participants dont la participation est confirmée.");
  }
  if (maintenant < edition.selectionOuverteLe) {
    return message(`La sélection des profils ouvrira le ${formaterDateHeure(edition.selectionOuverteLe)}.`);
  }

  // Cœurs modifiables pendant la phase sélection seulement : après la révélation des matchs, choix figés.
  const modifiable = phaseEdition(edition, maintenant) === "selection";
  const profils = await profilsVisibles(participant);

  return page(
    <>
      <p className="mt-3 leading-7 text-ivoire/75">
        {modifiable
          ? `Choisis d’un cœur jusqu’à ${edition.selectionsMax} profils, jusqu’au ${formaterDateHeure(edition.matchsRevelesLe)}. Personne ne voit qui l’a choisi : seuls les choix réciproques deviennent des matchs.`
          : "La sélection est terminée : tes choix sont figés."}
      </p>

      <div className="mt-8">
        {profils.length === 0 ? (
          <p className="leading-7 text-ivoire/85">
            {/* Sélection terminée : plus rien à attendre ici, on ne promet pas de nouveaux profils. */}
            {modifiable
              ? "Aucun profil n’est disponible pour le moment. Reviens un peu plus tard !"
              : `Aucun profil n’a été proposé pendant cette sélection. Tous les participants se retrouvent au rendez-vous du ${formaterDateHeure(edition.rendezVousLe)}.`}
          </p>
        ) : (
          <ProfilsCloves profils={profils} selectionsMax={edition.selectionsMax} modifiable={modifiable} />
        )}
      </div>
    </>,
  );
}
