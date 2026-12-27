"use client";

import { useState, useTransition } from "react";
import { ArrowRight, LoaderCircle, Mail } from "lucide-react";
import { champClasses, etiquetteClasses } from "@/app/admin/(gestion)/ui";
import { destinationInterne } from "@/lib/redirection";
import { demanderCodeCloves, entrerEspaceCloves } from "./actions";

const ESPACE = "/cloves/espace";

const boutonClasses =
  "inline-flex w-full items-center justify-center gap-2 rounded-full bg-sable px-9 py-4 text-sm font-bold tracking-[2px] text-charbon uppercase transition duration-300 hover:bg-ivoire disabled:cursor-not-allowed disabled:opacity-60";
const lienSecondaire = "text-sm text-ivoire/65 underline-offset-4 hover:text-ivoire hover:underline";

// Deux écrans : "email" (adresse de l'inscription, envoi d'un code) puis "code" (code reçu, ouverture de la
// session). Les champs n'ont pas d'attribut name : envoyé avant l'hydratation, le formulaire ne met rien dans l'URL.
export function FormulaireConnexionCloves() {
  const [etape, setEtape] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [emailMasque, setEmailMasque] = useState("");
  const [code, setCode] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, demarrer] = useTransition();

  function envoyerCode(event: React.FormEvent) {
    event.preventDefault();
    setErreur(null);
    demarrer(async () => {
      const resultat = await demanderCodeCloves(email);
      if (resultat.ok) {
        setEmailMasque(resultat.emailMasque);
        setCode("");
        setEtape("code");
      } else {
        setErreur(resultat.message);
      }
    });
  }

  function entrer(event: React.FormEvent) {
    event.preventDefault();
    setErreur(null);
    demarrer(async () => {
      const resultat = await entrerEspaceCloves(email, code);
      // Session ouverte : chargement complet de l'espace, qui reçoit ainsi le nouveau cookie. Volontairement
      // pas router.push() : la navigation douce pourrait réutiliser une version préchargée avant la connexion
      // (qui renvoie vers /cloves/connexion), comme pour l'espace membre (src/app/connexion/connexion-form.tsx).
      // ?suite= (lien d'un email vers un onglet) : seulement une page de l'espace CLOVES (destinationInterne).
      const suite = new URLSearchParams(window.location.search).get("suite");
      const destination = destinationInterne(suite, window.location.origin, ESPACE, [ESPACE]);
      if (resultat.ok) window.location.assign(destination);
      else setErreur(resultat.message);
    });
  }

  function changerAdresse() {
    setEtape("email");
    setCode("");
    setErreur(null);
  }

  return (
    <div className="rounded-3xl border border-sable/30 bg-white/5 p-6 sm:p-8">
      {etape === "email" ? (
        <form onSubmit={envoyerCode} className="grid gap-5">
          <p className="flex gap-3 text-sm leading-6 text-ivoire/75">
            <Mail className="mt-1 size-4 shrink-0 text-sable" />
            Pour retrouver ton aventure, nous t’envoyons un code à 6 chiffres par email.
          </p>
          <div>
            <label htmlFor="email" className={etiquetteClasses}>
              Adresse email de ton inscription
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              className={champClasses}
              placeholder="ton@email.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <MessageErreur erreur={erreur} />
          </div>
          <button type="submit" disabled={enCours} className={boutonClasses}>
            {enCours ? <LoaderCircle className="size-4 animate-spin" /> : null}
            Recevoir mon code
            {!enCours && <ArrowRight className="size-4" />}
          </button>
        </form>
      ) : (
        <form onSubmit={entrer} className="grid gap-5">
          {/* Même réponse que l'adresse soit inscrite ou non (on ne révèle pas qui participe) : le texte ne
              promet donc pas un envoi qui n'a pas eu lieu. */}
          <p className="text-sm leading-6 text-ivoire/80">
            Si cette adresse est celle de ton inscription CLOVES, un code à 6 chiffres vient d’y être envoyé (
            <strong className="break-all text-sable">{emailMasque}</strong>). Il est valable 10 minutes. Pense à
            vérifier tes courriers indésirables.
          </p>
          <div>
            <label htmlFor="code" className={etiquetteClasses}>
              Code reçu par email
            </label>
            {/* Chiffres seulement, six au plus : un code collé avec des espaces (« 12 34 56 ») reste entier. */}
            <input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              className={`${champClasses} text-center text-2xl font-semibold tracking-[0.5em]`}
              placeholder="••••••"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              autoFocus
            />
            <MessageErreur erreur={erreur} />
          </div>
          <button type="submit" disabled={enCours || code.length !== 6} className={boutonClasses}>
            {enCours ? <LoaderCircle className="size-4 animate-spin" /> : null}
            Entrer dans mon espace
            {!enCours && <ArrowRight className="size-4" />}
          </button>
          <p className="text-center text-xs leading-5 text-ivoire/60">
            Rien reçu ? Vérifie que c’est bien l’adresse utilisée pour t’inscrire à CLOVES.
          </p>
          <button type="button" onClick={changerAdresse} className={lienSecondaire}>
            Changer d’adresse ou renvoyer un code
          </button>
        </form>
      )}
    </div>
  );
}

function MessageErreur({ erreur }: { erreur: string | null }) {
  if (!erreur) return null;
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-[#F2A7A0]">
      {erreur}
    </p>
  );
}
