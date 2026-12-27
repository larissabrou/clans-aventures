"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleCheck, LoaderCircle, MessageCircle, Ticket } from "lucide-react";
import { PaiementMobileMoney } from "@/app/inscription/paiement-mobile-money";
import { URL_PAIEMENT_CLOVES } from "@/lib/cloves/regles";
import { PAYS, type Operateur, type Pays, type ResultatPaiement } from "@/lib/paiement/operateurs";

// Relecture du statut toutes les 3 s, pendant 3 minutes (comme les sorties et l'adhésion).
const INTERVALLE_STATUT_MS = 3000;
const MAX_TENTATIVES = 60;

type Suivi =
  | { etat: "inactif" }
  | { etat: "en-cours"; reference: string; instruction: string }
  | { etat: "paye" };

/**
 * Règlement de la participation CLOVES par Mobile Money, depuis l'Accueil de l'espace. Même déroulé que le
 * paiement d'une sortie (src/components/sorties/paiement-sortie.tsx) ; les routes sont appelées sous /cloves
 * (URL_PAIEMENT_CLOVES), seul chemin où le cookie de session CLOVES est envoyé. Aucune coordonnée à saisir :
 * le serveur reconnaît le participant par sa session. `referenceEnCours` : paiement déjà lancé (retour de
 * Wave, page rechargée), dont le suivi reprend dès l'affichage. `relancePossible` faux (paiements clos, suivi
 * d'un paiement lancé avant l'ouverture de la sélection) : aucun bouton pour en lancer un autre.
 * `contactWhatsapp` : numéro de l'équipe (chiffres), pour le bouton « Écrire à l'équipe sur WhatsApp » qui
 * accompagne tout message renvoyant vers WhatsApp (référence du paiement préremplie).
 */
export function PaiementCloves({
  montantTexte,
  tarif,
  complet,
  referenceEnCours,
  relancePossible = true,
  contactWhatsapp = null,
}: {
  montantTexte: string;
  tarif: "membre" | "non_membre";
  complet: string | null;
  referenceEnCours: string | null;
  relancePossible?: boolean;
  contactWhatsapp?: string | null;
}) {
  const router = useRouter();

  const [ouvert, setOuvert] = useState(false);
  const [pays, setPays] = useState<Pays>("CI");
  const [operateur, setOperateur] = useState<Operateur>(PAYS.CI.operateurs[0]);
  const [telephonePaiement, setTelephonePaiement] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [suivi, setSuivi] = useState<Suivi>(
    referenceEnCours ? { etat: "en-cours", reference: referenceEnCours, instruction: "" } : { etat: "inactif" },
  );
  // Dernier paiement suivi : sa référence accompagne le message WhatsApp prérempli.
  const [derniereReference, setDerniereReference] = useState<string | null>(referenceEnCours);
  const libelleTarif = tarif === "membre" ? "Tarif membre" : "Tarif non-membre";

  async function payer(evenement: React.FormEvent) {
    evenement.preventDefault();
    if (telephonePaiement.replace(/\D/g, "").length < 8) {
      setErreur("Indique le numéro Mobile Money à débiter.");
      return;
    }
    setErreur(null);
    setEnvoi(true);
    try {
      const reponse = await fetch(URL_PAIEMENT_CLOVES, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pays, operateur, telephonePaiement }),
      });
      const resultat = (await reponse.json().catch(() => null)) as ResultatPaiement | null;

      if (resultat?.statut === "redirect") {
        window.location.assign(resultat.url);
        return;
      }
      if (resultat?.statut === "paid") {
        terminer();
        return;
      }
      if (resultat?.statut === "pending") {
        setSuivi({ etat: "en-cours", reference: resultat.reference, instruction: resultat.instruction });
        setDerniereReference(resultat.reference);
        return;
      }
      setErreur(
        (resultat && "message" in resultat && resultat.message) ||
          "Le paiement n’a pas pu être lancé. Réessaie ou choisis un autre opérateur.",
      );
    } catch {
      setErreur("Connexion impossible. Vérifie ton réseau et réessaie.");
    } finally {
      setEnvoi(false);
    }
  }

  function terminer() {
    setSuivi({ etat: "paye" });
    setErreur(null);
    router.refresh(); // statut, identifiant et progression de l'espace à jour
  }

  // Tant que le paiement est en cours, relit son statut jusqu'à confirmation, refus ou délai dépassé.
  useEffect(() => {
    if (suivi.etat !== "en-cours") return;
    const { reference } = suivi;
    let tentatives = 0;
    let actif = true;

    const minuteur = setInterval(async () => {
      tentatives += 1;
      if (tentatives > MAX_TENTATIVES) {
        clearInterval(minuteur);
        setSuivi({ etat: "inactif" });
        setErreur(
          `Nous n’avons pas encore reçu la confirmation. Si tu as validé le paiement, écris-nous sur WhatsApp avec la référence ${reference} ; sinon, relance-le.`,
        );
        return;
      }
      try {
        const reponse = await fetch(`${URL_PAIEMENT_CLOVES}/${encodeURIComponent(reference)}`, { cache: "no-store" });
        if (!reponse.ok || !actif) return; // erreur passagère : on réessaie
        const resultat = (await reponse.json()) as ResultatPaiement;
        if (!actif) return;
        if (resultat.statut === "paid") {
          clearInterval(minuteur);
          terminer();
        } else if (resultat.statut === "failed" || resultat.statut === "error") {
          clearInterval(minuteur);
          setSuivi({ etat: "inactif" });
          setErreur(resultat.message);
        }
      } catch {
        // réseau instable : on réessaie au prochain tour
      }
    }, INTERVALLE_STATUT_MS);

    return () => {
      actif = false;
      clearInterval(minuteur);
    };
    // terminer() ne dépend que du routeur : relancer l'effet à chaque rendu serait inutile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suivi]);

  if (suivi.etat === "paye") {
    return (
      <div className="flex gap-3 rounded-2xl border border-sable bg-sable/15 p-5 text-sm leading-6" role="status">
        <CircleCheck className="mt-0.5 size-5 shrink-0 text-sable" />
        <p>
          <strong className="text-sable">Paiement confirmé : ta place est réservée !</strong>
          <br />
          Ton identifiant et un email de confirmation arrivent.
        </p>
      </div>
    );
  }

  if (suivi.etat === "en-cours") {
    return (
      <div className="flex gap-3 rounded-2xl border border-white/30 p-5 text-sm leading-6" role="status">
        <LoaderCircle className="mt-0.5 size-5 shrink-0 animate-spin text-sable" />
        <p>
          <strong>Paiement en cours…</strong>
          <br />
          {suivi.instruction || "Valide le paiement sur ton téléphone si ce n’est pas déjà fait."}
          <br />
          <span className="text-white/50">Référence : {suivi.reference}</span>
        </p>
      </div>
    );
  }

  // Message d'erreur (role="alert" : un refus arrivé pendant le suivi est annoncé par les lecteurs d'écran), et
  // le bouton WhatsApp quand il renvoie vers l'équipe.
  const blocErreur = (classes: string) =>
    erreur ? (
      <div className={classes}>
        <p role="alert">{erreur}</p>
        {contactWhatsapp && erreur.includes("WhatsApp") && (
          <a
            href={`https://wa.me/${contactWhatsapp}?text=${encodeURIComponent(
              derniereReference
                ? `Bonjour, CLOVES : mon paiement (référence ${derniereReference}).`
                : "Bonjour, CLOVES : une question sur le règlement de ma participation.",
            )}`}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-2 rounded-full border border-current px-4 py-2 text-xs font-semibold tracking-[1px] uppercase"
          >
            <MessageCircle className="size-4" />
            Écrire à l’équipe sur WhatsApp
          </a>
        )}
      </div>
    ) : null;

  if (!relancePossible) return blocErreur("text-sm text-red-300");

  if (!ouvert) {
    return (
      <div>
        {complet ? (
          <p className="text-sm font-semibold text-ivoire/80">{complet}</p>
        ) : (
          <>
            {/* Pleine largeur sur mobile ; le montant sur sa propre ligne, sous le bouton. */}
            <button
              type="button"
              onClick={() => setOuvert(true)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-sable px-6 py-3 text-sm font-semibold tracking-[1px] text-charbon uppercase transition hover:bg-ivoire sm:w-auto"
            >
              <Ticket className="size-4" />
              Régler ma participation
            </button>
            <p className="mt-2 text-sm text-ivoire/80">
              <strong className="text-sable">{montantTexte}</strong> · {libelleTarif}
            </p>
          </>
        )}
        {blocErreur("mt-3 text-sm text-red-300")}
      </div>
    );
  }

  return (
    // Fond clair : mêmes champs et logos que le paiement de l'adhésion et des sorties.
    <form onSubmit={payer} className="rounded-2xl bg-white p-5 text-charbon sm:p-6">
      <p className="font-titre text-2xl font-semibold">Régler ma participation</p>
      <p className="mt-1 text-sm text-charbon/70">
        CLOVES · <strong>{montantTexte}</strong> · {libelleTarif.toLowerCase()}
      </p>

      <PaiementMobileMoney
        pays={pays}
        operateur={operateur}
        telephone={telephonePaiement}
        onPays={setPays}
        onOperateur={setOperateur}
        onTelephone={setTelephonePaiement}
      />

      {blocErreur("mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800")}

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <button
          type="submit"
          disabled={envoi}
          className="inline-flex items-center gap-2 rounded-full bg-foret px-6 py-3 text-sm font-semibold tracking-[1px] text-ivoire uppercase transition hover:bg-charbon disabled:opacity-60"
        >
          {envoi && <LoaderCircle className="size-4 animate-spin" />}
          Payer {montantTexte}
        </button>
        <button type="button" onClick={() => setOuvert(false)} className="text-sm text-charbon/60 hover:text-charbon">
          Annuler
        </button>
      </div>
    </form>
  );
}
