// Lance le paiement Mobile Money d'une place CLOVES depuis l'espace participant (/cloves/espace), au tarif
// calculé à ce moment. Le navigateur l'appelle par /cloves/api/paiement (réécriture, next.config.ts) : le
// cookie de session CLOVES, limité à /cloves, accompagne ainsi la requête.
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { ErreurCloves } from "@/lib/cloves/editions";
import {
  PREFIXE_REFERENCE_CLOVES,
  confirmerPaiementCloves,
  enregistrerPaiementCloves,
  marquerPaiementClovesEchoue,
  noterReponseCloves,
} from "@/lib/cloves/paiements";
import { participantConnecte } from "@/lib/cloves/sessions";
import { DEVISE, ErreurPasserelle, creerPayin, encoreEnCours, lienWave, type Payin } from "@/lib/paiement/gateway";
import {
  OPERATEURS,
  PAYS,
  telephonePasserelle,
  type Operateur,
  type Pays,
  type ResultatPaiement,
} from "@/lib/paiement/operateurs";
import { moyenPaiementSchema } from "@/lib/sorties";

function repondre(resultat: ResultatPaiement, statutHttp = 200) {
  return NextResponse.json(resultat, { status: statutHttp });
}

/** Réponse à un lancement de paiement en erreur (passerelle injoignable, mal configurée, réponse inattendue). */
const PASSERELLE_INDISPONIBLE =
  "Le paiement n’a pas pu être lancé : le service Mobile Money ne répond pas. Réessaie dans quelques minutes ou choisis un autre opérateur.";

export async function POST(request: Request) {
  const corps = await request.json().catch(() => null);
  const analyse = moyenPaiementSchema.safeParse(corps);
  if (!analyse.success) {
    return repondre({ statut: "error", message: analyse.error.issues[0]?.message ?? "Requête invalide." }, 422);
  }
  const demande = analyse.data;
  const pays = demande.pays as Pays;
  const operateur = demande.operateur as Operateur;
  if (!PAYS[pays].operateurs.includes(operateur)) {
    return repondre({ statut: "error", message: "Choisis un opérateur disponible dans ton pays." }, 422);
  }

  // Participant de la session membre ou de la session CLOVES : aucune coordonnée n'est lue dans le corps.
  const participant = await participantConnecte();
  if (!participant) {
    return repondre(
      { statut: "error", message: "Connecte-toi à ton espace CLOVES pour régler ta participation." },
      401,
    );
  }

  const reference = `${PREFIXE_REFERENCE_CLOVES}${randomBytes(3).toString("hex").toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const telephoneDebite = telephonePasserelle(pays, demande.telephonePaiement);

  let montant: number;
  let tarif: string;
  try {
    ({ montant, tarif } = await enregistrerPaiementCloves(participant.id, {
      reference,
      operateur,
      pays,
      telephoneDebite,
    }));
  } catch (erreur) {
    if (erreur instanceof ErreurCloves) return repondre({ statut: "error", message: erreur.message }, 409);
    console.error("CLOVES : enregistrement impossible", erreur);
    return repondre({ statut: "error", message: "Service momentanément indisponible. Réessaie dans un instant." }, 503);
  }

  // Ni nom, ni email, ni téléphone du participant (anonymat, spec 5.11) : l'équipe retrouve la personne par
  // la référence ou les identifiants.
  const payin: Payin = {
    order_id: reference,
    amount: montant,
    currency: DEVISE,
    country: pays,
    operator: operateur,
    phone_number: telephoneDebite,
    metadata: {
      clans_reference: reference,
      type: "cloves",
      edition_id: participant.editionId,
      participant_id: participant.id,
    },
  };

  // Wave : retour sur l'espace CLOVES, qui reprend le suivi. Wave refuse les adresses locales (rien en développement).
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "");
  if (operateur === "wave" && site && !/^https?:\/\/(127\.0\.0\.\d+|localhost)(:\d+)?$/.test(site)) {
    const retour = `${site}/cloves/espace?paiement=retour&ref=${encodeURIComponent(reference)}`;
    payin.success_url = retour;
    payin.cancel_url = `${retour}&annule=1`;
  }

  console.info("CLOVES : payin", { reference, operateur, pays, montant, tarif, editionId: participant.editionId });

  let reponse;
  try {
    reponse = await creerPayin(payin);
  } catch (erreur) {
    console.error("CLOVES : erreur payin", { reference, message: erreur instanceof Error ? erreur.message : erreur });
    await marquerPaiementClovesEchoue(reference, "echoue");
    // Jamais l'erreur brute de la passerelle (configuration, détails techniques) : son message rédigé pour la
    // personne s'il y en a un, sinon un texte fixe. Le détail reste dans le journal ci-dessus.
    const message =
      erreur instanceof ErreurPasserelle && erreur.messageLisible ? erreur.messageLisible : PASSERELLE_INDISPONIBLE;
    return repondre({ statut: "error", message }, erreur instanceof ErreurPasserelle && erreur.statutHttp === 500 ? 500 : 502);
  }
  await noterReponseCloves(reference, reponse);

  const statut = String(reponse.status ?? "").toUpperCase();

  if (operateur === "wave") {
    const url = lienWave(reponse);
    if (url) return repondre({ statut: "redirect", reference, url });
  }

  if (statut === "SUCCESS") {
    const confirmation = await confirmerPaiementCloves(reference);
    if (confirmation.resultat === "confirme" || confirmation.resultat === "deja_confirme") {
      return repondre({ statut: "paid", reference });
    }
  }

  if (encoreEnCours(reponse) && statut !== "CANCELLED") {
    return repondre({ statut: "pending", reference, instruction: OPERATEURS[operateur].instruction });
  }

  if (!reponse.success || statut === "FAILED" || statut === "CANCELLED") {
    await marquerPaiementClovesEchoue(reference, statut === "CANCELLED" ? "annule" : "echoue");
    return repondre({
      statut: "error",
      message: reponse.message ?? "Le paiement n’a pas pu être lancé. Réessaie ou choisis un autre opérateur.",
    });
  }

  return repondre({ statut: "pending", reference, instruction: OPERATEURS[operateur].instruction });
}
