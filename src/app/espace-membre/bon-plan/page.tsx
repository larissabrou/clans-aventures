import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { CarteCloves } from "@/components/cloves/carte-cloves";
import { ListeSorties } from "@/components/sorties/liste-sorties";
import { aUnCompteAdmin } from "@/lib/admin";
import { exigerMembre } from "@/lib/auth";
import { dateImageEdition, editionPubliee, urlImageEdition } from "@/lib/cloves/editions";
import { etatEspace, phaseEdition } from "@/lib/cloves/regles";
import { participantConnecte } from "@/lib/cloves/sessions";
import { bonsPlans } from "@/lib/evenements";
import { tableauDeBord } from "@/lib/membres";
import { lireParametresSorties, versAffichage } from "@/lib/sorties-affichage";
import { Chargement, PiedEspaceMembre, identite } from "../elements";
import { MemberShell } from "../member-shell";
import { MessagesProvider } from "../messages-context";

export const metadata: Metadata = { title: "Bon plan" };

// La page lit le cookie de session : elle est rendue à chaque requête, derrière <Suspense>.
export default function BonPlanPage({ searchParams }: PageProps<"/espace-membre/bon-plan">) {
  return (
    <Suspense fallback={<Chargement />}>
      <BonPlan searchParams={searchParams} />
    </Suspense>
  );
}

async function BonPlan({ searchParams }: Pick<PageProps<"/espace-membre/bon-plan">, "searchParams">) {
  const connecte = await exigerMembre(); // renvoie vers /connexion si besoin
  await connection(); // la phase de l'édition CLOVES dépend de l'heure de la requête
  // Le tableau de bord fournit aussi les messages du badge « non lus » du menu.
  const [donnees, plans, parametres, edition] = await Promise.all([
    tableauDeBord(connecte),
    bonsPlans(connecte.id),
    searchParams,
    editionPubliee(),
  ]);
  const { nomComplet, initiales } = identite(donnees.membre.prenom, donnees.membre.nom);
  const { selection, retour } = lireParametresSorties(parametres);

  // Carte CLOVES pendant toute l'aventure de l'édition publiée, pas seulement pendant les inscriptions.
  const maintenant = new Date();
  const phase = edition ? phaseEdition(edition, maintenant) : null;
  const enCours = phase !== null && phase !== "a_venir" && phase !== "terminee";
  // Après le rendez-vous, l'espace reste consultable 30 jours en lecture seule : Bon plan en reste l'accès direct.
  const consultable = edition !== null && phase === "terminee" && etatEspace(edition, maintenant) === "lecture_seule";
  const [imageCloves, participation] = edition && (enCours || consultable)
    ? await Promise.all([dateImageEdition(edition.id).then((date) => urlImageEdition(edition.id, date)), participantConnecte()])
    : [null, null];
  // « Mon espace CLOVES » seulement pour un membre inscrit à cette édition : les autres n'y trouveraient rien.
  const lienEspaceCloves = edition !== null && participation?.editionId === edition.id;
  // Une fois l'édition terminée, la carte ne reste que pour ses inscrits, le temps de la lecture seule.
  const cloves = enCours || (consultable && lienEspaceCloves) ? edition : null;

  const sorties = plans.map((plan) => ({
    ...versAffichage(plan),
    inscrit: plan.inscrit,
    etoiles: plan.etoiles,
    obligatoire: plan.obligatoire,
    penalite: plan.penalite,
  }));

  return (
    <MessagesProvider initialMessages={donnees.messages}>
      <MemberShell nomComplet={nomComplet} initiales={initiales} page="bon-plan" admin={await aUnCompteAdmin(connecte.email)}
        photo={donnees.membre.photo}>
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col">
          <div className="mb-8">
            <p className="text-[0.65rem] font-semibold tracking-[3px] text-sable uppercase">
              Le programme des sorties
            </p>
            <h1 className="mt-2 font-titre text-4xl font-semibold sm:text-5xl">Bon plan</h1>
            <p className="mt-2 max-w-2xl text-ivoire/70">
              Campings, excursions et activités culturelles à venir : choisis ta prochaine aventure.
            </p>
          </div>

          {cloves && (
            <div className="mb-8">
              <CarteCloves edition={cloves} imageUrl={imageCloves} niveauTitre="h2" lienEspace={lienEspaceCloves} />
            </div>
          )}

          {sorties.length === 0 ? (
            <p className="rounded-2xl border border-white p-6 text-sm text-white/70">
              Aucune sortie programmée pour le moment. Les prochains bons plans arrivent bientôt !
            </p>
          ) : (
            <ListeSorties sorties={sorties} mode="membre" selectionInitiale={selection} retour={retour} />
          )}

          <PiedEspaceMembre />
        </div>
      </MemberShell>
    </MessagesProvider>
  );
}
