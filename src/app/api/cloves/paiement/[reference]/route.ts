// Relecture du statut d'un paiement CLOVES par l'espace participant (toutes les quelques secondes), appelée
// par /cloves/api/paiement/<référence> (réécriture, next.config.ts) : seulement pour un paiement du
// participant connecté.
import { NextResponse, connection } from "next/server";
import { PREFIXE_REFERENCE_CLOVES, paiementAppartientA } from "@/lib/cloves/paiements";
import { participantConnecte } from "@/lib/cloves/sessions";
import type { ResultatPaiement } from "@/lib/paiement/operateurs";
import { suivrePaiementCloves } from "@/lib/paiement/suivi-cloves";

const REFERENCE_INCONNUE = { statut: "error", message: "Référence inconnue." } satisfies ResultatPaiement;

export async function GET(_request: Request, { params }: { params: Promise<{ reference: string }> }) {
  await connection(); // toujours à la demande : jamais prérendu
  const { reference } = await params;

  if (!reference.startsWith(PREFIXE_REFERENCE_CLOVES)) {
    return NextResponse.json(REFERENCE_INCONNUE, { status: 404 });
  }

  const participant = await participantConnecte();
  if (!participant) {
    return NextResponse.json(
      { statut: "error", message: "Connecte-toi à ton espace CLOVES pour suivre ton paiement." } satisfies ResultatPaiement,
      { status: 401 },
    );
  }
  // Le paiement d'un autre : même réponse qu'une référence inexistante, et la passerelle n'est pas interrogée.
  if (!(await paiementAppartientA(reference, participant.id))) {
    return NextResponse.json(REFERENCE_INCONNUE, { status: 404 });
  }

  let suivi;
  try {
    suivi = await suivrePaiementCloves(reference);
  } catch (erreur) {
    console.warn("CLOVES : statut indisponible", { reference, message: erreur instanceof Error ? erreur.message : erreur });
    // Erreur passagère : l'espace réessaiera au prochain tour.
    return NextResponse.json({ statut: "pending", reference, instruction: "" } satisfies ResultatPaiement);
  }

  if (suivi.etat === "en_attente") {
    return NextResponse.json({ statut: "pending", reference, instruction: "" } satisfies ResultatPaiement);
  }
  if (suivi.etat === "echoue") {
    return NextResponse.json({ statut: "failed", message: suivi.message } satisfies ResultatPaiement);
  }
  return NextResponse.json({ statut: "paid", reference } satisfies ResultatPaiement);
}
