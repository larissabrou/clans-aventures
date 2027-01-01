import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ArrowRight, CalendarHeart, Circle, CircleCheck, CircleDot, LoaderCircle, MapPin, MessageCircle } from "lucide-react";
import { formatFcfa } from "@/lib/adhesion";
import { placesRestantes } from "@/lib/cloves/editions";
import {
  PREFIXE_REFERENCE_CLOVES,
  paiementAppartientA,
  paiementEnCours,
  paiementEnSuspens,
  tarifPour,
} from "@/lib/cloves/paiements";
import {
  LIBELLES_PHASE,
  etapesParcours,
  etatEspace,
  paiementsOuverts,
  phaseEdition,
  type EtapeParcours,
  type Phase,
} from "@/lib/cloves/regles";
import { exigerParticipant, type ParticipantConnecte } from "@/lib/cloves/sessions";
import { lienWhatsapp, numeroWhatsappEquipe } from "@/lib/contact-whatsapp";
import { formaterDateHeure } from "@/lib/membres";
import { PaiementCloves } from "./paiement-cloves";

// Accueil de l'espace CLOVES (spec 5.5) : progression du participant, phase en cours et ses dates, rendez-vous,
// et le règlement de la participation tant que la place n'est pas réglée. Lu à chaque requête, derrière <Suspense>.
export default function AccueilCloves({ searchParams }: PageProps<"/cloves/espace">) {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-20 text-ivoire/60">
          <LoaderCircle className="size-6 animate-spin" aria-label="Chargement de ton espace CLOVES" />
        </div>
      }
    >
      <Accueil searchParams={searchParams} />
    </Suspense>
  );
}

const ETATS_ETAPE: Record<EtapeParcours["etat"], string> = {
  faite: "étape franchie",
  en_cours: "en cours",
  a_venir: "à venir",
};

async function Accueil({ searchParams }: Pick<PageProps<"/cloves/espace">, "searchParams">) {
  const participant = await exigerParticipant(); // renvoie vers /cloves/connexion si besoin
  await connection(); // phase et progression dépendent de l'heure de la requête
  const maintenant = new Date();
  const { edition } = participant;
  const etapes = etapesParcours(participant, edition, maintenant);
  // phaseEdition dit « Bientôt » pour toute édition non publiée ; une édition archivée (remplacée par la
  // suivante) reste consultable par ses participants, pour qui l'aventure est terminée. Après le rendez-vous
  // (espace en lecture seule), l'aventure est terminée quel que soit le statut de l'édition.
  const phase =
    edition.statut === "archivee" || etatEspace(edition, maintenant) !== "ouvert"
      ? "terminee"
      : phaseEdition(edition, maintenant);
  // Participant exclu (spec 5.8) : l'aventure s'est arrêtée pour lui, quelle que soit la phase de l'édition.
  const exclu = participant.statut === "exclu";

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
      <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">CLOVES · {edition.titre}</p>
      <h1 className="mt-2 font-titre text-4xl leading-tight font-semibold sm:text-5xl">Bienvenue dans l’aventure</h1>
      <p className="mt-3 text-ivoire/75">
        {exclu ? (
          <strong className="text-sable">Aventure interrompue</strong>
        ) : (
          <>
            Phase en cours : <strong className="text-sable">{LIBELLES_PHASE[phase]}</strong>
          </>
        )}
      </p>

      <div className="mt-8">{await situation(participant, maintenant, searchParams)}</div>

      <section className="mt-12">
        <h2 className="font-titre text-3xl font-semibold">Ta progression</h2>
        <ol className="mt-5 grid gap-3">
          {etapes.map((etape) => (
            <li
              key={etape.cle}
              aria-current={etape.etat === "en_cours" ? "step" : undefined}
              className={`flex items-start gap-3 rounded-2xl p-4 ring-1 ${
                etape.etat === "en_cours" ? "bg-sable/10 ring-sable/50" : "bg-white/5 ring-white/10"
              }`}
            >
              {etape.etat === "faite" ? (
                <CircleCheck className="mt-0.5 size-5 shrink-0 text-sable" />
              ) : etape.etat === "en_cours" ? (
                <CircleDot className="mt-0.5 size-5 shrink-0 text-sable" />
              ) : (
                <Circle className="mt-0.5 size-5 shrink-0 text-ivoire/30" />
              )}
              <div className="min-w-0 flex-1">
                <p className={`font-semibold ${etape.etat === "a_venir" ? "text-ivoire/60" : ""}`}>
                  {etape.libelle}
                  <span className="sr-only"> : {ETATS_ETAPE[etape.etat]}</span>
                </p>
                {etape.date && <p className="mt-0.5 text-sm text-ivoire/60">{datesEtape(etape)}</p>}
              </div>
              {etape.etat === "en_cours" && (
                <span aria-hidden className="shrink-0 rounded-full bg-sable px-2.5 py-0.5 text-[0.65rem] font-bold tracking-[1px] text-charbon uppercase">
                  En cours
                </span>
              )}
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-12 rounded-2xl border border-sable/30 bg-white/5 p-6">
        <h2 className="font-titre text-3xl font-semibold text-sable">Le rendez-vous</h2>
        <p className="mt-3 flex items-center gap-2 text-ivoire/85">
          <CalendarHeart className="size-5 shrink-0 text-sable" strokeWidth={1.75} />
          Rendez-vous le {formaterDateHeure(edition.rendezVousLe)}
        </p>
        {/* Lieu réservé aux participants confirmés (spec 5.1). */}
        {exclu && <p className="mt-2 text-sm text-ivoire/70">Ta place au rendez-vous est annulée.</p>}
        {participant.statut === "confirme" && edition.lieu && (
          <p className="mt-2 flex items-center gap-2 text-ivoire/85">
            <MapPin className="size-5 shrink-0 text-sable" strokeWidth={1.75} />
            {edition.lieu}
          </p>
        )}
      </section>
    </div>
  );
}

/**
 * Dates d'une étape : la limite du paiement, la période « du … au … » (en cours, sa fin d'abord : « jusqu'au
 * … »), ou la date d'une étape ponctuelle.
 */
function datesEtape(etape: EtapeParcours): string {
  if (!etape.date) return "";
  if (etape.cle === "paiement") return `Avant le ${formaterDateHeure(etape.date)}`;
  if (!etape.fin) return formaterDateHeure(etape.date);
  if (etape.etat === "en_cours") return `Jusqu’au ${formaterDateHeure(etape.fin)}`;
  return `Du ${formaterDateHeure(etape.date)} au ${formaterDateHeure(etape.fin)}`;
}

/** Lien de l'Accueil vers l'onglet de la phase en cours, pour un participant confirmé. */
const ACTIONS_PHASE: Partial<Record<Phase, { libelle: string; href: string }>> = {
  selection: { libelle: "Choisir mes profils", href: "/cloves/espace/profils" },
  echanges: { libelle: "Voir mes matchs", href: "/cloves/espace/matchs" },
  choix_final: { libelle: "Faire mon choix final", href: "/cloves/espace/final" },
};

/** Bouton « Écrire à l'équipe sur WhatsApp », si le numéro de l'équipe est configuré (WHATSAPP_CONTACT). */
function contactEquipe(message: string): React.ReactNode {
  const numero = numeroWhatsappEquipe();
  if (!numero) return null;
  return (
    <a
      href={lienWhatsapp(numero, message)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex w-fit items-center gap-2 rounded-full border border-sable/60 px-5 py-2.5 text-sm font-semibold text-sable transition hover:bg-sable hover:text-charbon"
    >
      <MessageCircle className="size-4" />
      Écrire à l’équipe sur WhatsApp
    </a>
  );
}

/** Ce que le participant a à faire, ou à savoir, selon son statut. */
async function situation(
  participant: ParticipantConnecte,
  maintenant: Date,
  searchParams: PageProps<"/cloves/espace">["searchParams"],
): Promise<React.ReactNode> {
  const { edition } = participant;
  const texte = (contenu: React.ReactNode) => <p className="leading-7 text-ivoire/85">{contenu}</p>;

  switch (participant.statut) {
    case "en_attente":
      return texte("Ton profil est en cours de validation par l’équipe. Tu recevras un email et/ou un message WhatsApp dès qu’il sera validé.");
    case "confirme": {
      // Phase en cours de l'édition (publiée, espace ouvert) : lien direct vers l'onglet où agir.
      const action =
        edition.statut === "publiee" && etatEspace(edition, maintenant) === "ouvert"
          ? ACTIONS_PHASE[phaseEdition(edition, maintenant)]
          : undefined;
      return (
        <div className="grid gap-5">
          {texte(
            <>
              Ta participation est confirmée. Ton identifiant :{" "}
              <strong className="font-titre text-xl text-sable">{participant.identifiant}</strong>.
            </>,
          )}
          {action && (
            <Link
              href={action.href}
              className="inline-flex w-fit items-center gap-2 rounded-full bg-sable px-6 py-3 text-sm font-semibold tracking-[1px] text-charbon uppercase transition hover:bg-ivoire"
            >
              {action.libelle}
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          )}
        </div>
      );
    }
    case "exclu":
      // Spec 5.8 : exclusion par l'équipe après un signalement ; plus d'accès aux profils, matchs ni choix final.
      return (
        <div className="grid gap-5">
          {texte(
            `Ta participation à CLOVES · ${edition.titre} a été interrompue par l’équipe à la suite d’un signalement. Tu n’as plus accès aux profils, aux matchs ni au choix final, et ta place au rendez-vous est annulée. Pour toute question, écris à l’équipe CLANS sur WhatsApp.`,
          )}
          {contactEquipe(`Bonjour, j’ai une question sur ma participation à CLOVES · ${edition.titre}.`)}
        </div>
      );
    case "valide":
      break;
    default:
      return null;
  }

  // Lancement d'un paiement possible jusqu'à l'ouverture de la sélection, exclue (spec 5.11). Un paiement lancé
  // avant et encore en attente garde la place jusqu'à son issue (cloreInscriptionsNonReglees) : son suivi reprend
  // ici, sans proposer d'en lancer un autre.
  if (!paiementsOuverts(edition, maintenant)) {
    const enSuspens = await paiementEnSuspens(participant.id);
    if (!enSuspens) return texte("Les paiements sont clos pour cette édition.");
    const { tarif, montant } = await tarifPour(participant);
    return (
      <div className="grid gap-5">
        {texte(
          "Ton paiement, lancé avant l’ouverture de la sélection, est en cours de confirmation : ta place t’est gardée jusqu’à sa réponse.",
        )}
        <PaiementCloves
          montantTexte={`${formatFcfa(montant)} FCFA`}
          tarif={tarif}
          complet={null}
          referenceEnCours={enSuspens}
          relancePossible={false}
          contactWhatsapp={numeroWhatsappEquipe()}
        />
      </div>
    );
  }

  const [{ tarif, montant }, places, parametres, enCours] = await Promise.all([
    tarifPour(participant),
    placesRestantes(participant.editionId),
    searchParams,
    paiementEnCours(participant.id),
  ]);
  // Suivi à reprendre : le paiement en attente (page rechargée au retour de l'appli Mobile Money), sinon celui
  // du retour de Wave, annulé ou non : la relecture dit s'il a abouti, et un paiement Wave annulé passe ainsi
  // en « annulé » au lieu de bloquer un nouvel essai pendant 15 minutes. La référence lue dans l'adresse n'est
  // suivie que si ce paiement est le sien : un lien fabriqué n'affiche rien dans son espace.
  const refRetour =
    parametres.paiement === "retour" && typeof parametres.ref === "string" && parametres.ref.startsWith(PREFIXE_REFERENCE_CLOVES)
      ? parametres.ref
      : null;
  const retourWave =
    enCours === null && refRetour !== null && (await paiementAppartientA(refRetour, participant.id)) ? refRetour : null;
  const referenceEnCours = enCours ?? retourWave;
  // Sa propre réservation en attente compte dans les places prises : jamais « complet » pendant ce paiement.
  // Un ancien paiement Wave (hors réservation) ne masque pas « complet », affiché si sa relecture échoue.
  const femme = participant.genre === "femme";
  const complet =
    (femme ? places.femmes : places.hommes) <= 0 && !enCours
      ? femme
        ? "Complet pour les femmes."
        : "Complet pour les hommes."
      : null;

  return (
    <div className="grid gap-5">
      {texte(
        <>
          Ton profil est validé ! Règle ta participation avant le {formaterDateHeure(edition.selectionOuverteLe)} pour
          réserver ta place et recevoir ton identifiant anonyme.
        </>,
      )}
      <PaiementCloves
        montantTexte={`${formatFcfa(montant)} FCFA`}
        tarif={tarif}
        complet={complet}
        referenceEnCours={referenceEnCours}
        contactWhatsapp={numeroWhatsappEquipe()}
      />
    </div>
  );
}
