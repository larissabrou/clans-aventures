import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Produit .next/standalone : un serveur Node minimal, utilisé par le Dockerfile (Coolify).
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  // Chargés tels quels depuis node_modules au lieu d'être empaquetés (file de tâches, emails).
  serverExternalPackages: ["pg-boss", "nodemailer"],
  experimental: {
    // Images des événements (4 Mo, voir lib/images.ts) et fichiers d'import des membres (5 Mo,
    // vérifiés par l'action avec un message clair) + marge de l'envoi du formulaire.
    serverActions: { bodySizeLimit: "6mb" },
  },
  async rewrites() {
    return [
      // La fiche partenaire de la passerelle a pu être saisie au singulier : même webhook.
      { source: "/webhook/payment", destination: "/webhooks/payment" },
      // Paiement CLOVES depuis l'espace participant : le cookie clans_cloves est limité à /cloves, il n'est
      // donc envoyé qu'aux routes appelées sous ce chemin (URL_PAIEMENT_CLOVES, lib/cloves/regles.ts).
      { source: "/cloves/api/paiement/:chemin*", destination: "/api/cloves/paiement/:chemin*" },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
