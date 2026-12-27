// Outils de mesure d'audience (pixel Meta, Google Tag Manager) : l'espace d'administration, l'espace participant
// CLOVES, la connexion CLOVES et la page « Cette édition est terminée » (où l'espace renvoie 30 jours après le
// rendez-vous) ne sont pas suivis. estPageSuivie n'empêche que le chargement à l'arrivée directe sur la page : un
// script déjà chargé par une page suivie reste actif pendant les navigations sans rechargement. Les liens d'une
// page suivie vers l'espace ou la connexion CLOVES sont donc des <a> (chargement complet), jamais des Link.

/** Identifiant public du pixel Meta : pixel du navigateur et API Conversions (serveur) envoient au même. */
export const PIXEL_META_ID = "2505314090003466";

/** Chemins non suivis, avec tout ce qui est en dessous (« /admin » et « /admin/… », pas « /administration »). */
const CHEMINS_NON_SUIVIS = ["/admin", "/cloves/espace", "/cloves/connexion", "/cloves/terminee"];

export function estPageSuivie(pathname: string): boolean {
  return !CHEMINS_NON_SUIVIS.some((chemin) => pathname === chemin || pathname.startsWith(`${chemin}/`));
}
