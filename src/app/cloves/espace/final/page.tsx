import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { CalendarHeart, HeartHandshake, LoaderCircle, MapPin } from "lucide-react";
import { resultatFinal, type ResultatFinal } from "@/lib/cloves/final";
import { matchsDe } from "@/lib/cloves/matchs";
import { exigerParticipant, type ParticipantConnecte } from "@/lib/cloves/sessions";
import { ONGLET_FERME_EXCLU } from "@/lib/cloves/regles";
import { formaterDateHeure } from "@/lib/membres";
import { ChoixFinalCloves } from "./choix-final";

export const metadata: Metadata = { title: "Choix final — CLOVES" };

// Onglet Final de l'espace CLOVES (spec 5.5) : pendant la phase de choix final, une seule personne à choisir
// parmi ses matchs ; après la fermeture, le duo (choix réciproque) ou un message bienveillant, puis le
// rendez-vous où tous les participants confirmés se retrouvent. L'autre n'y est désigné que par son
// identifiant CLV : les identités se découvrent sur place. Lu à chaque requête, derrière <Suspense>.
export default function PageFinalCloves() {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-20 text-ivoire/60">
          <LoaderCircle className="size-6 animate-spin" aria-label="Chargement du choix final" />
        </div>
      }
    >
      <Final />
    </Suspense>
  );
}

const PAS_UNE_FIN =
  "et ce n’est pas une fin : tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas.";

/** Surtitre et titre de l'onglet en attente : chaque page de l'espace a son <h1>. */
function EnTeteAttente({ titre }: { titre: string }) {
  return (
    <>
      <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">CLOVES · {titre}</p>
      <h1 className="mt-2 font-titre text-4xl leading-tight font-semibold sm:text-5xl">Ton choix final</h1>
    </>
  );
}

async function Final() {
  // Participation des onglets : celle de l'édition précédente encore consultable, le cas échéant (sessions.ts).
  const participant = await exigerParticipant("onglets"); // renvoie vers /cloves/connexion si besoin
  await connection(); // choix final à venir, ouvert ou fermé selon l'heure de la requête
  const { edition } = participant;

  // Lieu du rendez-vous et choix final : participants confirmés seulement (spec 5.1).
  if (participant.statut !== "confirme") {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
        <EnTeteAttente titre={edition.titre} />
        <p className="mt-3 leading-7 text-ivoire/85">
          {participant.statut === "exclu"
            ? ONGLET_FERME_EXCLU
            : "Le choix final concerne les participants dont la participation est confirmée."}
        </p>
      </div>
    );
  }

  const resultat = await resultatFinal(participant);

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
      {await choixOuResultat(participant, resultat)}

      <section className="mt-12 rounded-2xl border border-sable/30 bg-white/5 p-6">
        <h2 className="font-titre text-3xl font-semibold text-sable">Le rendez-vous</h2>
        <p className="mt-3 flex items-center gap-2 text-ivoire/85">
          <CalendarHeart className="size-5 shrink-0 text-sable" strokeWidth={1.75} />
          {formaterDateHeure(edition.rendezVousLe)}
        </p>
        {edition.lieu && (
          <p className="mt-2 flex items-center gap-2 text-ivoire/85">
            <MapPin className="size-5 shrink-0 text-sable" strokeWidth={1.75} />
            Lieu : {edition.lieu}
          </p>
        )}
        <p className="mt-4 text-sm leading-6 text-ivoire/70">
          Tous les participants confirmés sont attendus au rendez-vous.
        </p>
      </section>
    </div>
  );
}

/** Choix final à venir, en cours (ses options), ou son résultat une fois fermé. */
async function choixOuResultat(participant: ParticipantConnecte, resultat: ResultatFinal): Promise<React.ReactNode> {
  const { edition } = participant;
  const enTete = (titre: string, contenu: string) => (
    <>
      <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">CLOVES · {edition.titre}</p>
      <h1 className="mt-2 font-titre text-4xl leading-tight font-semibold sm:text-5xl">{titre}</h1>
      <p className="mt-3 leading-7 text-ivoire/75">{contenu}</p>
    </>
  );

  switch (resultat.etat) {
    case "pas_encore":
      return (
        <>
          <EnTeteAttente titre={edition.titre} />
          <p className="mt-3 leading-7 text-ivoire/85">
            {`Le choix final ouvrira le ${formaterDateHeure(edition.choixFinalOuvertLe)} : tu pourras alors choisir une seule personne parmi tes matchs.`}
          </p>
        </>
      );
    case "ouvert": {
      // Un match bloqué, dans un sens ou dans l'autre, sort des options du choix final des deux (spec 5.11).
      const options = (await matchsDe(participant)).filter((match) => !match.bloque);
      return (
        <>
          {enTete(
            "Ton choix final",
            `Choisis une seule personne parmi tes matchs, jusqu’au ${formaterDateHeure(edition.choixFinalFermeLe)}. Tu peux changer d’avis jusque-là ; si votre choix est réciproque, vous formerez un duo le jour du rendez-vous.`,
          )}
          <div className="mt-8">
            {options.length === 0 ? (
              <p className="leading-7 text-ivoire/85">{`Aucun match n’est disponible pour ton choix final, ${PAS_UNE_FIN}`}</p>
            ) : (
              <ChoixFinalCloves options={options} choix={resultat.choix} />
            )}
          </div>
        </>
      );
    }
    case "duo":
      // Duo figé à la fermeture : l'autre n'est désigné que par son identifiant, jamais par son identité.
      return (
        <>
          {enTete(
            "Vous vous êtes choisis mutuellement",
            `Ton choix final et celui de ${resultat.identifiant} se rejoignent : vous formerez un duo le jour du rendez-vous. Vos identités se découvriront sur place.`,
          )}
          <p className="mt-8 inline-flex items-center gap-3 rounded-2xl border border-sable/40 bg-sable/10 px-5 py-4">
            <HeartHandshake className="size-7 shrink-0 text-sable" strokeWidth={1.75} />
            <span className="font-titre text-3xl leading-none font-semibold text-sable">{resultat.identifiant}</span>
          </p>
        </>
      );
    case "sans_duo":
      return enTete("Le choix final est fermé", `Pas de duo cette fois-ci, ${PAS_UNE_FIN}`);
  }
}
