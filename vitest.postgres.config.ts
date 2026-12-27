import path from "node:path";
import { defineConfig } from "vitest/config";

// Tests opt-in sur une VRAIE base PostgreSQL (npm run test:postgres), hors de la suite par défaut : verrous,
// interblocages, contraintes uniques sous concurrence, migrations. PGlite (suite par défaut) exécute les
// transactions l'une après l'autre et ne prouve rien sur ces points. Base : TEST_POSTGRES_URL (voir
// tests-postgres/setup.ts), recréée à chaque fichier ; les fichiers passent l'un après l'autre.
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // « server-only » refuse d'être importé hors de Next.js : module vide pour les tests.
      "server-only": path.resolve(__dirname, "tests/setup/server-only.ts"),
    },
  },
  test: {
    include: ["tests-postgres/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
