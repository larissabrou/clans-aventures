import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ArrowLeft, Heart, LoaderCircle, Lock } from "lucide-react";
import { ErreurCloves } from "@/lib/cloves/editions";
import { conversation } from "@/lib/cloves/messagerie";
import { exigerParticipant } from "@/lib/cloves/sessions";
import { formaterDateHeure } from "@/lib/membres";
import {
  BoutonBloquer,
  BoutonSignaler,
  FormulaireMessage,
  RafraichissementConversation,
} from "./elements-conversation";

export const metadata: Metadata = { title: "Conversation CLOVES", robots: { index: false } };

// Conversation anonyme de l'espace CLOVES (spec 5.5 « Conversation » et 5.11) entre deux participants qui ont
// matché : l'autre n'y est désigné que par son identifiant CLV. Lue à chaque requête, derrière <Suspense>, et
// relue toutes les 10 s tant que l'on peut y écrire. Les Server Functions (actions.ts) sont postées à cette
// URL, sous /cloves : le cookie de la session CLOVES part avec.
export default function ConversationCloves({ params }: PageProps<"/cloves/espace/matchs/[identifiant]">) {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-20 text-ivoire/60">
          <LoaderCircle className="size-6 animate-spin" aria-label="Chargement de la conversation" />
        </div>
      }
    >
      <Contenu params={params} />
    </Suspense>
  );
}

async function Contenu({ params }: Pick<PageProps<"/cloves/espace/matchs/[identifiant]">, "params">) {
  // Participation des onglets : celle de l'édition précédente encore consultable, le cas échéant (sessions.ts).
  const participant = await exigerParticipant("onglets"); // renvoie vers /cloves/connexion si besoin
  const { identifiant } = await params;
  await connection(); // conversation ouverte ou fermée selon l'heure de la requête

  let fil: Awaited<ReturnType<typeof conversation>>;
  try {
    fil = await conversation(participant, identifiant); // marque comme lus les messages reçus
  } catch (erreur) {
    // Sans réciprocité, CLV inconnu, matchs pas encore révélés : la même page introuvable pour tous.
    if (erreur instanceof ErreurCloves) notFound();
    throw erreur;
  }
  const { messages, ouverte, motifFermeture } = fil;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
      <Link
        href="/cloves/espace/matchs"
        className="inline-flex items-center gap-1.5 text-sm text-ivoire/70 underline-offset-4 hover:text-ivoire hover:underline"
      >
        <ArrowLeft className="size-4" />
        Mes matchs
      </Link>
      <h1 className="mt-4 font-titre text-4xl leading-tight font-semibold text-sable sm:text-5xl">{identifiant}</h1>
      <p className="mt-1 inline-flex items-center gap-1.5 text-sm text-ivoire/70">
        <Heart className="size-3.5 fill-current text-sable" />
        Affinité réciproque · conversation anonyme
      </p>

      {messages.length === 0 ? (
        <p className="mt-8 rounded-2xl border border-dashed border-white/15 px-5 py-6 text-center leading-7 text-ivoire/75">
          {/* Conversation fermée : plus d'invitation à écrire, le motif suit. */}
          {ouverte ? "Aucun message pour l’instant. Un centre d’intérêt commun est souvent un bon début !" : "Aucun message."}
        </p>
      ) : (
        // aria-live : un message reçu pendant la lecture (relecture toutes les 10 s) est annoncé.
        <ol className="mt-8 grid gap-4" aria-live="polite" aria-relevant="additions">
          {messages.map((message) => (
            <li key={message.id} className={`grid gap-1 ${message.deMoi ? "justify-items-end" : "justify-items-start"}`}>
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-3 ${
                  message.deMoi ? "rounded-br-md bg-sable/15" : "rounded-bl-md bg-white/5"
                }`}
              >
                <p className="sr-only">{message.deMoi ? "Toi :" : `${identifiant} :`}</p>
                <p className="text-sm leading-6 break-words whitespace-pre-line text-ivoire">{message.contenu}</p>
                <p className="mt-1 text-[0.7rem] text-ivoire/50">{formaterDateHeure(message.creeLe)}</p>
              </div>
              {!message.deMoi && (
                <BoutonSignaler
                  identifiant={identifiant}
                  messageId={message.id}
                  libelle="Signaler ce message"
                  precision={`du ${formaterDateHeure(message.creeLe)}`}
                />
              )}
            </li>
          ))}
        </ol>
      )}

      <div className="mt-8">
        {ouverte ? (
          <div className="grid gap-3">
            <FormulaireMessage identifiant={identifiant} />
            <p className="text-xs leading-5 text-ivoire/60">
              Les numéros, emails, liens, pseudos et noms sont masqués automatiquement : ton anonymat et celui de ton
              match en dépendent.
            </p>
            <RafraichissementConversation />
          </div>
        ) : (
          <p className="flex items-start gap-2.5 rounded-2xl border border-white/15 bg-white/5 px-5 py-4 leading-7 text-ivoire/85">
            <Lock className="mt-1.5 size-4 shrink-0 text-sable" />
            {motifFermeture}
          </p>
        )}
      </div>

      {/* Signaler reste possible conversation fermée : un blocage ou une exclusion n'efface pas ce qui a été écrit. */}
      <div className="mt-8 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-t border-white/10 pt-5">
        <BoutonSignaler identifiant={identifiant} messageId={null} libelle="Signaler la conversation" />
        {ouverte && <BoutonBloquer identifiant={identifiant} />}
      </div>
    </div>
  );
}
