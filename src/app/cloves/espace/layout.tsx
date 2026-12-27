import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { ArrowLeft, Eye, LogOut } from "lucide-react";
import type { StatutParticipant } from "@/lib/db/schema";
import { etatEspace, finConsultationEspace, paiementsOuverts } from "@/lib/cloves/regles";
import { paiementEnSuspens } from "@/lib/cloves/paiements";
import { exigerParticipant } from "@/lib/cloves/sessions";
import { formaterDate } from "@/lib/membres";
import { deconnexionCloves } from "./actions";
import { OngletsCloves } from "./onglets";

export const metadata: Metadata = {
  title: "Mon aventure CLOVES",
  robots: { index: false },
};

/** Pastille de statut de l'en-tête. */
const STATUTS: Record<StatutParticipant, string> = {
  en_attente: "Profil en cours de validation",
  valide: "Profil validé · participation à régler",
  confirme: "Participation confirmée",
  exclu: "Participation interrompue",
  refuse: "Inscription non retenue",
  annule: "Inscription annulée",
};

const lienRetourClasses =
  "inline-flex items-center gap-1.5 text-sm text-ivoire/70 underline-offset-4 hover:text-ivoire hover:underline";

// Espace participant CLOVES (spec 5.4) : en-tête et onglets communs à toutes ses pages. Le participant est
// lu à chaque requête (session membre ou cookie CLOVES), derrière <Suspense> ; sans participant connecté,
// retour à /cloves/connexion, et 30 jours après le rendez-vous, à /cloves/terminee. Entre la fin du rendez-vous
// et cette date, un bandeau dit l'espace en lecture seule. Page non suivie (estPageSuivie) : ses liens vers les
// pages suivies sont des <a>.
export default function EspaceClovesLayout({ children }: LayoutProps<"/cloves/espace">) {
  return (
    <div className="flex min-h-svh flex-1 flex-col bg-charbon text-ivoire">
      <Suspense fallback={<Bandeau />}>
        <EnTeteEspace />
      </Suspense>
      <main className="flex-1">{children}</main>
    </div>
  );
}

function Bandeau() {
  return (
    <p className="bg-foret px-4 py-2.5 text-center text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">
      CLOVES · Mon aventure personnelle
    </p>
  );
}

/** En-tête : jamais le nom, l'email ni le téléphone du participant, seulement son identifiant CLV. */
async function EnTeteEspace() {
  // Participant de l'Accueil (statut, identifiant), et celui des onglets : la participation précédente encore
  // consultable quand la personne s'est réinscrite à l'édition suivante (sessions.ts, portée « onglets »).
  const [participant, desOnglets] = await Promise.all([exigerParticipant(), exigerParticipant("onglets")]);
  await connection(); // paiements ouverts ou clos, espace en lecture seule : selon l'heure de la requête
  const maintenant = new Date();
  // Profil validé dont les paiements sont clos (sélection ouverte, édition archivée) : plus rien « à régler »,
  // sauf le suivi d'un paiement lancé avant l'ouverture et encore en attente (il garde la place).
  const statut =
    participant.statut === "valide" && !paiementsOuverts(participant.edition, maintenant)
      ? (await paiementEnSuspens(participant.id))
        ? "Profil validé · paiement en cours de confirmation"
        : "Profil validé · paiements clos"
      : STATUTS[participant.statut];
  // Après le rendez-vous : sélection, messagerie et choix final sont déjà fermés côté serveur ; le bandeau le dit.
  const lectureSeule = etatEspace(participant.edition, maintenant) === "lecture_seule";
  // Onglets d'une participation précédente encore consultable (réinscription à l'édition suivante).
  const ongletsPrecedents =
    desOnglets.id !== participant.id && etatEspace(desOnglets.edition, maintenant) === "lecture_seule" ? desOnglets : null;

  // Profils, Matchs et Final : participants confirmés seulement (chaque page dit ensuite quand elle s'ouvre). Pour
  // un exclu, ils restent visibles mais fermés, sans rien promettre (spec 5.8).
  const confirme = desOnglets.statut === "confirme";
  const raison = desOnglets.statut === "exclu" ? "Accès fermé" : "Disponible une fois ta participation confirmée";
  const onglets = [
    { libelle: "Accueil", href: "/cloves/espace", disponible: true, raison },
    { libelle: "Profils", href: "/cloves/espace/profils", disponible: confirme, raison },
    { libelle: "Matchs", href: "/cloves/espace/matchs", disponible: confirme, raison },
    { libelle: "Final", href: "/cloves/espace/final", disponible: confirme, raison },
  ];

  return (
    <header>
      <Bandeau />
      <div className="border-b border-white/10">
        <div className="mx-auto w-full max-w-4xl px-4 pt-5 sm:px-6">
          <div className="flex items-start justify-between gap-4">
            <div className="grid justify-items-start gap-3">
              {/* Retour : Bon plan pour un membre, l'accueil du site sinon. */}
              {participant.membreId ? (
                // <a>, chargement complet : GTM et le pixel ne doivent pas revenir dans l'espace au retour arrière, voir estPageSuivie
                <a href="/espace-membre/bon-plan" className={lienRetourClasses}>
                  <ArrowLeft className="size-4" />
                  Bon plan
                </a>
              ) : (
                // eslint-disable-next-line @next/next/no-html-link-for-pages -- chargement complet : GTM et le pixel ne doivent pas revenir dans l'espace au retour arrière, voir estPageSuivie
                <a href="/" className={lienRetourClasses}>
                  <ArrowLeft className="size-4" />
                  Accueil
                </a>
              )}
              <p className="rounded-2xl border border-sable/50 bg-sable/10 px-3 py-1 text-xs font-semibold text-sable">
                {statut}
              </p>
            </div>
            <div className="grid justify-items-end gap-2">
              {participant.identifiant && (
                <p className="font-titre text-3xl leading-none font-semibold text-sable sm:text-4xl">
                  {participant.identifiant}
                </p>
              )}
              <form action={deconnexionCloves}>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 text-xs text-ivoire/60 underline-offset-4 hover:text-ivoire hover:underline"
                >
                  <LogOut className="size-3.5" />
                  Se déconnecter
                </button>
              </form>
            </div>
          </div>
          <div className="mt-5">
            <OngletsCloves onglets={onglets} />
          </div>
        </div>
      </div>
      {ongletsPrecedents && (
        <p className="flex items-center justify-center gap-2 border-b border-white/10 bg-sable/10 px-4 py-3 text-sm text-ivoire/85">
          <Eye className="size-4 shrink-0 text-sable" strokeWidth={1.75} />
          <span>
            Ton aventure CLOVES · {ongletsPrecedents.edition.titre} reste consultable, en lecture seule, dans les onglets
            Profils, Matchs et Final jusqu’au {formaterDate(finConsultationEspace(ongletsPrecedents.edition))}.
          </span>
        </p>
      )}
      {lectureSeule && (
        <p className="flex items-center justify-center gap-2 border-b border-white/10 bg-sable/10 px-4 py-3 text-sm text-ivoire/85">
          <Eye className="size-4 shrink-0 text-sable" strokeWidth={1.75} />
          <span>
            Le rendez-vous a eu lieu : ton espace reste consultable, en lecture seule, jusqu’au{" "}
            {formaterDate(finConsultationEspace(participant.edition))}.
          </span>
        </p>
      )}
    </header>
  );
}
