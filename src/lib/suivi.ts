// Outils de mesure d'audience (pixel Meta, Google Tag Manager) : l'espace d'administration n'est pas suivi.

/** Identifiant public du pixel Meta : pixel du navigateur et API Conversions (serveur) envoient au même. */
export const PIXEL_META_ID = "2505314090003466";

export function estPageSuivie(pathname: string) {
  return !pathname.startsWith("/admin");
}
