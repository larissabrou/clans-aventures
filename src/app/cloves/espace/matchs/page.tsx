import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Heart, LoaderCircle, Lock, MessageCircle } from "lucide-react";
import { matchsDe } from "@/lib/cloves/matchs";
import { conversationsFermees } from "@/lib/cloves/messagerie";
import { echangesOuverts, finConsultationEspace, ONGLET_FERME_EXCLU } from "@/lib/cloves/regles";
import { exigerParticipant } from "@/lib/cloves/sessions";
import { formaterDate, formaterDateHeure } from "@/lib/membres";

export const metadata: Metadata = { title: "Matchs — CLOVES" };

// Onglet Matchs de l'espace CLOVES (spec 5.5) : les choix réciproques du participant, en vue anonyme, à partir
// de la révélation des matchs, chacun avec le lien vers sa conversation ; dessous, les conversations des matchs
// partis depuis (exclus, annulés), en lecture seule (spec 5.11). Un choix reçu sans réciprocité n'y apparaît
// jamais. Lu à chaque requête, derrière <Suspense>.
export default function PageMatchsCloves() {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-20 text-ivoire/60">
          <LoaderCircle className="size-6 animate-spin" aria-label="Chargement des matchs" />
        </div>
      }
    >
      <Matchs />
    </Suspense>
  );
}

async function Matchs() {
  // Participation des onglets : celle de l'édition précédente encore consultable, le cas échéant (sessions.ts).
  const participant = await exigerParticipant("onglets"); // renvoie vers /cloves/connexion si besoin
  await connection(); // matchs révélés ou non selon l'heure de la requête
  const maintenant = new Date();
  const { edition } = participant;
  // Surtitre et titre toujours présents, même en attente : chaque page de l'espace a son <h1>.
  const enTete = (
    <>
      <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">CLOVES · {edition.titre}</p>
      <h1 className="mt-2 font-titre text-4xl leading-tight font-semibold sm:text-5xl">Tes matchs</h1>
    </>
  );
  const message = (contenu: React.ReactNode) => (
    <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
      {enTete}
      <p className="mt-3 leading-7 text-ivoire/85">{contenu}</p>
    </div>
  );

  if (participant.statut === "exclu") return message(ONGLET_FERME_EXCLU);
  if (participant.statut !== "confirme") {
    return message("Les matchs concernent les participants dont la participation est confirmée.");
  }
  if (maintenant < edition.matchsRevelesLe) {
    return message(`Les matchs seront révélés le ${formaterDateHeure(edition.matchsRevelesLe)}.`);
  }

  const [matchs, fermees] = await Promise.all([matchsDe(participant), conversationsFermees(participant)]);
  // Échanges terminés (espace consultable 30 jours après le rendez-vous, édition archivée) : tout se relit seulement.
  const ecritureOuverte = echangesOuverts(edition, maintenant);
  if (matchs.length === 0 && fermees.length === 0) {
    return message(
      `Pas d’affinité réciproque cette fois-ci, et ce n’est pas une fin : le ${formaterDate(edition.rendezVousLe)}, tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas.`,
    );
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
      {enTete}
      <p className="mt-3 leading-7 text-ivoire/75">
        {/* Échanges terminés (lecture seule) : on ne propose plus d'écrire. */}
        {!ecritureOuverte
          ? `Les échanges sont terminés : tes conversations restent consultables jusqu’au ${formaterDate(finConsultationEspace(edition))}.`
          : matchs.length > 0
            ? `Ces choix sont réciproques : vous pouvez vous écrire jusqu’au rendez-vous du ${formaterDateHeure(edition.rendezVousLe)}, en restant anonymes.`
            : `Aucun match en cours. Le ${formaterDate(edition.rendezVousLe)}, tous les participants se retrouvent au rendez-vous : les plus belles rencontres arrivent souvent là où on ne les attend pas.`}
      </p>

      {matchs.length > 0 && (
        <ul className="mt-8 grid gap-4 sm:grid-cols-2">
          {matchs.map(({ identifiant, age, interets, presentation, bloque, nonLus }) => (
            <li key={identifiant} className="rounded-2xl border border-white/15 bg-white/5 p-5">
              <p className="inline-flex items-center gap-1.5 rounded-full bg-sable px-2.5 py-0.5 text-[0.65rem] font-bold tracking-[1px] text-charbon uppercase">
                <Heart className="size-3 fill-current" />
                Affinité réciproque
              </p>
              <p className="mt-3 font-titre text-2xl leading-tight font-semibold text-sable">
                {identifiant} · {age} ans
              </p>
              {interets.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {interets.map((interet) => (
                    <li key={interet} className="rounded-full border border-sable/40 px-2.5 py-0.5 text-xs text-ivoire/85">
                      {interet}
                    </li>
                  ))}
                </ul>
              )}
              {presentation && (
                <p className="mt-3 text-sm leading-6 whitespace-pre-line text-ivoire/80">{presentation}</p>
              )}
              {(nonLus > 0 || bloque) && (
                <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-white/10 pt-3 text-sm">
                  {nonLus > 0 && (
                    <p className="inline-flex items-center gap-1.5 font-semibold text-sable">
                      <MessageCircle className="size-4" />
                      {nonLus === 1 ? "1 nouveau message" : `${nonLus} nouveaux messages`}
                    </p>
                  )}
                  {bloque && (
                    <p className="inline-flex items-center gap-1.5 text-ivoire/60">
                      <Lock className="size-4" />
                      Conversation fermée
                    </p>
                  )}
                </div>
              )}
              {/* Conversation fermée par un blocage ou par la fin des échanges : elle se relit seulement. */}
              <Link
                href={lienConversation(identifiant)}
                className={`mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold tracking-[1px] uppercase transition ${
                  bloque || !ecritureOuverte
                    ? "border border-white/25 text-ivoire/80 hover:border-sable hover:text-sable"
                    : "bg-sable text-charbon hover:bg-ivoire"
                }`}
              >
                <MessageCircle className="size-4" aria-hidden />
                {bloque || !ecritureOuverte ? "Voir la conversation" : "Ouvrir la conversation"}
                {/* Nom de lien distinct pour chaque carte (liste des liens d'un lecteur d'écran). */}
                <span className="sr-only"> avec {identifiant}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {fermees.length > 0 && (
        <section className="mt-10">
          <h2 className="font-titre text-2xl leading-tight font-semibold">Conversations fermées</h2>
          <ul className="mt-4 grid gap-4 sm:grid-cols-2">
            {fermees.map((identifiant) => (
              <li key={identifiant} className="rounded-2xl border border-white/10 p-5">
                <p className="font-titre text-2xl leading-tight font-semibold text-ivoire/80">{identifiant}</p>
                <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-ivoire/60">
                  <Lock className="size-4" />
                  Ce participant a quitté l’expérience.
                </p>
                <div>
                  <Link
                    href={lienConversation(identifiant)}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-white/25 px-4 py-2 text-xs font-bold tracking-[1px] text-ivoire/80 uppercase transition hover:border-sable hover:text-sable"
                  >
                    <MessageCircle className="size-4" aria-hidden />
                    Voir la conversation
                    <span className="sr-only"> avec {identifiant}</span>
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Page de la conversation avec le match `identifiant`. */
function lienConversation(identifiant: string) {
  return `/cloves/espace/matchs/${encodeURIComponent(identifiant)}`;
}
