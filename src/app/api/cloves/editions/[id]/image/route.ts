import { adminConnecte } from "@/lib/admin";
import { IDENTIFIANT_EDITION_MAX, imageEdition } from "@/lib/cloves/editions";

// Affiche d'une édition CLOVES (stockée en base). L'URL porte ?v=<date de modification> :
// le navigateur peut la garder en cache longtemps, une nouvelle affiche change l'adresse. L'affiche d'une
// édition en brouillon n'est pas publique : servie seulement à un administrateur connecté, sans cache partagé.
export async function GET(_requete: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const id = Number((await params).id);
  // Hors des entiers PostgreSQL, la requête échouerait : aucune édition ne porte cet identifiant.
  if (!Number.isInteger(id) || id <= 0 || id > IDENTIFIANT_EDITION_MAX) return new Response(null, { status: 404 });

  const image = await imageEdition(id);
  if (!image) return new Response(null, { status: 404 });
  const brouillon = image.statut === "brouillon";
  if (brouillon && !(await adminConnecte())) return new Response(null, { status: 404 });

  return new Response(new Uint8Array(image.donnees), {
    headers: {
      "Content-Type": image.type,
      "Content-Length": String(image.donnees.length),
      "Cache-Control": brouillon ? "private, no-store" : "public, max-age=31536000, immutable",
      // Le type annoncé a été vérifié à l'envoi : le navigateur ne doit pas en deviner un autre.
      "X-Content-Type-Options": "nosniff",
    },
  });
}
