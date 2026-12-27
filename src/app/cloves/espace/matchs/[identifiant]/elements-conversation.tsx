"use client";

import { startTransition, useActionState, useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Flag, LoaderCircle, Send } from "lucide-react";
import { LONGUEUR_MAX_MESSAGE, LONGUEUR_MAX_MOTIF_SIGNALEMENT } from "@/lib/cloves/regles";
import { bloquerAction, envoyerMessageAction, signalerAction } from "./actions";

const champClasses =
  "w-full rounded-2xl border border-white/20 bg-white/5 px-4 py-3 text-sm leading-6 text-ivoire placeholder:text-ivoire/40 focus:border-sable focus:ring-2 focus:ring-sable/20 focus:outline-none";
const boutonPrincipal =
  "inline-flex items-center justify-center gap-2 rounded-full bg-sable px-6 py-2.5 text-xs font-bold tracking-[1.5px] text-charbon uppercase transition hover:bg-ivoire disabled:cursor-wait disabled:opacity-60";
const boutonDiscret =
  "inline-flex items-center gap-1.5 text-xs text-ivoire/55 underline-offset-4 transition hover:text-ivoire hover:underline disabled:cursor-wait disabled:opacity-60";

/** Rafraîchissement de la conversation : pas de temps réel (spec 5.5), la page est relue toutes les 10 s. */
const INTERVALLE_RAFRAICHISSEMENT_MS = 10_000;

function MessageErreur({ erreur }: { erreur: string | null | undefined }) {
  if (!erreur) return null;
  return (
    <p role="alert" className="text-sm font-medium text-[#F2A7A0]">
      {erreur}
    </p>
  );
}

/**
 * Zone d'écriture d'une conversation ouverte. Après un envoi réussi, le champ et son compteur se vident et la
 * page est relue par la Server Function (le message apparaît). Le champ n'est lié à aucune clé des messages :
 * le rafraîchissement de la page, toutes les 10 s, garde un message en cours de saisie ; il est aussi gardé
 * après un refus, affiché dessous.
 */
export function FormulaireMessage({ identifiant }: { identifiant: string }) {
  const [etat, envoyer, enCours] = useActionState(envoyerMessageAction.bind(null, identifiant), null);
  const [texte, setTexte] = useState("");
  const id = useId();

  // Chaque réponse du serveur est un nouvel objet : comparée à la dernière traitée, elle n'agit qu'une fois.
  const [etatTraite, setEtatTraite] = useState(etat);
  if (etat !== etatTraite) {
    setEtatTraite(etat);
    if (etat?.ok) setTexte("");
  }

  return (
    <form action={envoyer} className="grid gap-2">
      <label htmlFor={id} className="sr-only">
        Ton message
      </label>
      {/* Champ contrôlé : React le garde tel quel à la réinitialisation du formulaire qui suit chaque envoi.
          En lecture seule pendant l'envoi : rien de ce qui serait tapé alors ne se perd au vidage. */}
      <textarea
        id={id}
        name="texte"
        rows={3}
        maxLength={LONGUEUR_MAX_MESSAGE}
        placeholder="Écris ton message…"
        value={texte}
        onChange={(e) => setTexte(e.target.value)}
        readOnly={enCours}
        className={`${champClasses} resize-y`}
      />
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs text-ivoire/55">{texte.length} / 1 000</p>
        <button type="submit" disabled={enCours} className={boutonPrincipal}>
          {enCours ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
          Envoyer
        </button>
      </div>
      <MessageErreur erreur={etat?.ok === false ? etat.message : null} />
    </form>
  );
}

/**
 * Bouton « Signaler » d'un message reçu (`messageId`) ou de toute la conversation (`messageId` null) : il
 * déplie le formulaire de signalement (motif, blocage dans la foulée, spec 5.11). Après l'envoi, le formulaire
 * se replie sur un remerciement ; après un refus, affiché dessous, motif et case restent tels quels.
 * `precision` : complément lu par les lecteurs d'écran seulement (la date du message), pour des boutons distincts.
 */
export function BoutonSignaler({
  identifiant,
  messageId,
  libelle,
  precision,
}: {
  identifiant: string;
  messageId: number | null;
  libelle: string;
  precision?: string;
}) {
  const [etat, envoyer, enCours] = useActionState(signalerAction.bind(null, identifiant), null);
  const [ouvert, setOuvert] = useState(false);
  const [motif, setMotif] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [merci, setMerci] = useState(false);
  const id = useId();

  // Chaque réponse du serveur est un nouvel objet : comparée à la dernière traitée, elle n'agit qu'une fois.
  const [etatTraite, setEtatTraite] = useState(etat);
  if (etat !== etatTraite) {
    setEtatTraite(etat);
    if (etat?.ok) {
      setOuvert(false);
      setMotif("");
      setErreur(null);
      setMerci(true);
    } else {
      setErreur(etat?.message ?? null);
    }
  }

  function basculer(ouvrir: boolean) {
    setOuvert(ouvrir);
    setErreur(null);
    setMerci(false);
    if (!ouvrir) setMotif("");
  }

  // Envoi par onSubmit, pas par la prop `action` : React réinitialise un formulaire après chacune de ses
  // actions, réussie ou non, et la case « Bloquer aussi », non contrôlée, se décocherait sans prévenir après un
  // refus (motif manquant, session expirée). Ce formulaire ne s'ouvre que par un clic : le JavaScript est là.
  function soumettre(evenement: React.SubmitEvent<HTMLFormElement>) {
    evenement.preventDefault();
    const formulaire = new FormData(evenement.currentTarget);
    startTransition(() => envoyer(formulaire));
  }

  // Zone role="status" toujours montée, à la même place (bouton ou formulaire au-dessus) : le remerciement qui
  // y apparaît après l'envoi est annoncé par les lecteurs d'écran.
  return (
    <div className="grid justify-items-start gap-1">
      {ouvert ? (
        <form onSubmit={soumettre} className="mt-1 grid w-full max-w-md gap-3 rounded-2xl border border-white/15 bg-charbon p-4">
          <input type="hidden" name="messageId" value={messageId ?? ""} />
          <div>
            <label htmlFor={id} className="mb-1.5 block text-[0.65rem] font-semibold tracking-[1.5px] text-sable/90 uppercase">
              Motif du signalement
            </label>
            <textarea
              id={id}
              name="motif"
              rows={3}
              maxLength={LONGUEUR_MAX_MOTIF_SIGNALEMENT}
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
              readOnly={enCours}
              className={champClasses}
            />
          </div>
          <label className="flex items-center gap-2 text-sm text-ivoire/85">
            <input type="checkbox" name="aussiBloquer" className="size-4 accent-sable" />
            Bloquer aussi ce participant
          </label>
          <p className="text-xs text-ivoire/55">Seule l’équipe CLOVES lit les messages signalés.</p>
          <MessageErreur erreur={erreur} />
          <div className="flex flex-wrap items-center gap-4">
            <button type="submit" disabled={enCours} className={boutonPrincipal}>
              {enCours && <LoaderCircle className="size-3.5 animate-spin" />}
              Envoyer le signalement
            </button>
            <button type="button" disabled={enCours} onClick={() => basculer(false)} className={boutonDiscret}>
              Annuler
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => basculer(true)} className={boutonDiscret}>
          <Flag className="size-3.5" aria-hidden />
          {libelle}
          {precision && <span className="sr-only"> {precision}</span>}
        </button>
      )}
      <p role="status" className="text-xs font-medium text-sable empty:hidden">
        {merci ? "Merci : ton signalement a été transmis à l’équipe CLOVES." : ""}
      </p>
    </div>
  );
}

/**
 * Bouton « Bloquer » d'une conversation ouverte, après confirmation : la conversation se ferme pour les deux.
 * Bouton simple plutôt qu'un envoi de formulaire : avant le chargement du JavaScript, un appui ne bloque pas
 * sans la confirmation.
 */
export function BoutonBloquer({ identifiant }: { identifiant: string }) {
  const [etat, envoyer, enCours] = useActionState(bloquerAction.bind(null, identifiant), null);

  function bloquer() {
    const question = `Bloquer ${identifiant} ? Vous ne pourrez plus vous écrire et ce match disparaîtra de ton choix final.`;
    if (window.confirm(question)) startTransition(() => envoyer(new FormData()));
  }

  return (
    <div className="grid justify-items-end gap-1">
      <button type="button" disabled={enCours} onClick={bloquer} className={`${boutonDiscret} hover:text-[#F2A7A0]`}>
        {enCours ? <LoaderCircle className="size-3.5 animate-spin" /> : <Ban className="size-3.5" />}
        Bloquer
      </button>
      <MessageErreur erreur={etat?.ok === false ? etat.message : null} />
    </div>
  );
}

/**
 * Relit la conversation toutes les 10 s (nouveaux messages, conversation fermée par l'autre), seulement quand
 * l'onglet du navigateur est visible. S'arrête quand la page est quittée ; ne rend rien.
 */
export function RafraichissementConversation() {
  const router = useRouter();

  useEffect(() => {
    const minuterie = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, INTERVALLE_RAFRAICHISSEMENT_MS);
    return () => window.clearInterval(minuterie);
  }, [router]);

  return null;
}
