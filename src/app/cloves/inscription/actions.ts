"use server";

import { membreConnecte } from "@/lib/auth";
import { ErreurCloves } from "@/lib/cloves/editions";
import { demandeInscriptionSchema, ErreurDoublonCloves, inscrireParticipant } from "@/lib/cloves/participants";

// Server Function du formulaire /cloves/inscription. Ouverte à tous (non-membres compris) : les droits se
// résument à la session membre, relue ici, et aux contrôles de inscrireParticipant.

export type EtatInscriptionCloves = { ok: true } | { ok: false; message: string } | null;

/** Envoie la demande d'inscription à l'édition publiée ; renvoie le message à afficher en cas de refus. */
export async function inscrireCloves(
  _etat: EtatInscriptionCloves,
  formulaire: FormData,
): Promise<EtatInscriptionCloves> {
  const membre = await membreConnecte();
  // Formulaire affiché à un membre dont la session a disparu depuis (déconnexion dans un autre onglet,
  // expiration) : il n'a aucun champ d'identité, le traiter en non-membre réclamerait des champs absents.
  if (!membre && formulaire.get("commeMembre") === "1") {
    return { ok: false, message: "Ta session membre a expiré : reconnecte-toi pour t’inscrire au tarif membre." };
  }

  const resultat = demandeInscriptionSchema.safeParse({
    // Un membre connecté s'inscrit avec sa fiche : les coordonnées éventuellement envoyées sont ignorées.
    ...(membre
      ? {}
      : {
          prenom: formulaire.get("prenom"),
          nom: formulaire.get("nom"),
          email: formulaire.get("email"),
          telephone: formulaire.get("telephone"),
        }),
    dateNaissance: formulaire.get("dateNaissance"),
    genre: formulaire.get("genre"),
    interets: formulaire.getAll("interets"),
    presentation: formulaire.get("presentation"),
    reglementAccepte: formulaire.get("reglementAccepte") === "on",
  });
  if (!resultat.success) {
    return { ok: false, message: resultat.error.issues[0]?.message ?? "Vérifie les informations saisies." };
  }

  try {
    await inscrireParticipant(resultat.data, membre);
    return { ok: true };
  } catch (erreur) {
    // Formulaire public : un email ou un numéro déjà inscrit reçoit la même réponse qu'une inscription reçue,
    // sans quoi n'importe qui saurait si une autre personne participe à CLOVES (anonymat, spec 5.7). Un membre
    // connecté s'inscrit avec sa propre fiche : le message lui est utile et ne révèle que sa propre inscription.
    if (erreur instanceof ErreurDoublonCloves && !membre) return { ok: true };
    if (erreur instanceof ErreurCloves) return { ok: false, message: erreur.message };
    throw erreur;
  }
}
