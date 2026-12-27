// Destination après une connexion (paramètre ?suite=) : seulement une page de ce site. Partagé navigateur /
// serveur : ni base ni « server-only ».

/**
 * Chemin où aller après une connexion d'après `demandee` (valeur de ?suite=, déjà décodée), ou `parDefaut`.
 * L'adresse est résolue comme le fera window.location.assign (analyseur d'URL WHATWG, celui des navigateurs)
 * puis son origine comparée à `origine` : « /\hôte », « /<tabulation>/hôte » ou « /<retour à la ligne>/hôte »
 * passent un simple contrôle de préfixe (« / » sans « // ») mais mènent à un autre site, et sont refusés ici.
 * `prefixes` (facultatif) : chemins autorisés, eux-mêmes ou leurs sous-pages (ex. ["/cloves/espace"]).
 */
export function destinationInterne(
  demandee: string | null | undefined,
  origine: string,
  parDefaut: string,
  prefixes?: readonly string[],
): string {
  if (!demandee?.startsWith("/")) return parDefaut;
  let url: URL;
  try {
    url = new URL(demandee, origine);
  } catch {
    return parDefaut;
  }
  if (url.origin !== new URL(origine).origin) return parDefaut;
  if (prefixes && !prefixes.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return parDefaut;
  return `${url.pathname}${url.search}${url.hash}`;
}
