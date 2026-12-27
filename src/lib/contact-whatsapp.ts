// Contact WhatsApp de l'équipe CLANS (variable WHATSAPP_CONTACT, comme la page d'adhésion) : lu côté serveur
// seulement, puis passé aux composants qui en ont besoin.

/** Numéro WhatsApp de l'équipe, chiffres seulement (format wa.me), ou null s'il n'est pas configuré. */
export function numeroWhatsappEquipe(): string | null {
  return process.env.WHATSAPP_CONTACT?.replace(/\D/g, "") || null;
}

/** Lien wa.me vers l'équipe, avec `message` prérempli (facultatif). */
export function lienWhatsapp(numero: string, message?: string): string {
  return `https://wa.me/${numero}${message ? `?text=${encodeURIComponent(message)}` : ""}`;
}
