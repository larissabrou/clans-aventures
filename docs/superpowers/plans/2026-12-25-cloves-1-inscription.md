# CLOVES phase 1 — éditions, page publique, inscription, validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** L'équipe crée et publie une édition CLOVES dans l'admin ; le public la découvre sur `/cloves`, s'inscrit sur `/cloves/inscription`, et l'admin valide, refuse ou annule les inscriptions en voyant les compteurs de l'édition.

**Architecture:** Module `src/lib/cloves/` : règles pures (`regles.ts`), éditions, participants, statistiques ; la migration `0017_cloves` crée d'un coup les 13 tables du socle. Pages publiques `/cloves` et `/cloves/inscription` (Server Function), administration `/admin/cloves/*` avec ses propres Server Functions ; emails via `programmerNotification`. L'identité réelle n'apparaît que dans l'admin, et jamais à côté d'un identifiant `CLV-…`.

**Tech Stack:** Next.js 16.4 (App Router, `cacheComponents`), React 19, Drizzle ORM + PostgreSQL, zod 4, Tailwind 4, pg-boss (via `programmerNotification`), Vitest + PGlite.

**Spec:** docs/superpowers/specs/2026-12-25-cloves-design.md (et le socle docs/superpowers/plans/2026-12-25-cloves-00-socle.md)

## Global Constraints

Toutes les contraintes du socle s'appliquent (tables, fichiers, noms, signatures, commits, charte, anonymat). En plus, pour cette phase :

- **Dates dans les pages** : dans le composant enfant sous `<Suspense>`, `await connection()` (`next/server`) avant tout `new Date()` (lire `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/connection.md`). Les Server Functions et les fonctions de domaine qu'elles appellent utilisent `new Date()` librement.
- **Nouvelles routes** : après la création d'une page ou d'une route, `npx next typegen` avant `npx tsc --noEmit -p .` (types `PageProps` / `RouteContext`). Lire `node_modules/next/dist/docs/01-app/01-getting-started/07-mutating-data.md` avant les Server Functions.
- **Âge** : contrôlé à la date du rendez-vous (`rendezVousLe`), bornes `ageMin`–`ageMax` incluses (25–45 par défaut). L'admin ne peut pas fixer `ageMin` sous 18.
- **Inscription** : seulement pendant la phase `inscriptions` de l'édition publiée. Intérêts : 3 à 5 valeurs distinctes de `INTERETS_CLOVES`. Présentation : 1 à 300 caractères, refusée dès que `masquerCoordonnees(presentation, { prenom, nom })` masque quelque chose.
- **Doublons** : une inscription est « active » si son statut n'est ni `refuse` ni `annule`. Une seule inscription active par édition pour un même email (minuscules) **ou** un même téléphone (`normaliserTelephone`).
- **Membre déguisé** : un non-membre dont l'email (casse ignorée) ou le téléphone normalisé est celui d'un membre au statut `membre` reçoit « connecte-toi ». Un email pour lequel `aUnCompteAdmin(email)` est vrai est refusé (spec 5.11).
- **Validation** possible jusqu'à `selectionOuverteLe` (exclu) ; refus seulement d'une inscription `en_attente` (motif facultatif) ; annulation d'une inscription `en_attente`, `valide` ou `confirme`, sans email en phase 1.
- **Places** : 20 / 20 par défaut ; places restantes = places − (confirmés + paiements `en_attente` de moins de `DELAI_RESERVATION_MINUTES` = 15 min), par genre, jamais sous 0.
- **Éditions** : une seule `publiee` (publier archive l'autre). Prix ≥ `MONTANT_MINIMUM`, prix non-membre ≥ prix membre. Dates : une date passée ne change plus (comparaison à la minute), une date modifiée doit être dans le futur, le rendez-vous ne se déplace plus une fois `selectionOuverteLe` passée, l'ordre des phases reste valide.
- **Cloisonnement admin** : `listeInscriptions` et les pages Inscriptions ne lisent ni n'affichent jamais `identifiant`.
- **Page publique** : n'affiche jamais `lieu` (réservé aux confirmés, spec 5.1) ; affiche les deux tarifs et les places restantes par genre.
- **Suivi d'audience** : pixel Meta et GTM désactivés sur `/cloves/espace…` et `/cloves/connexion…`, actifs sur `/cloves` et `/cloves/inscription` (spec 5.11). `estPageSuivie` (Task 10) ne suffit pas : `GoogleTagManager` et `FacebookPixel` (`src/components/google-tag-manager.tsx`, `src/components/facebook-pixel.tsx`) ne renvoient `null` qu'à l'arrivée directe sur la page ; un script déjà chargé reste actif et GTM suit les changements d'historique (déclencheur « Modification de l'historique »). Une navigation douce (`next/link`) depuis une page suivie enverrait donc ces pages à GTM, puis les onglets de l'espace (ex. `/cloves/espace/matchs/CLV-027`).
- **Liens vers l'espace et la connexion CLOVES** : tout lien depuis une page suivie vers `/cloves/espace…` ou `/cloves/connexion…` est un `<a>` (chargement complet), jamais un `Link`. Juste au-dessus, le commentaire `{/* eslint-disable-next-line @next/next/no-html-link-for-pages -- chargement complet : GTM et le pixel ne doivent pas rester chargés, voir estPageSuivie */}` : la règle `no-html-link-for-pages` est en erreur dans `eslint-config-next/core-web-vitals` dès que la page cible existe (phase 2) ; en phase 1, ESLint signale seulement la directive comme inutilisée (avertissement attendu, la garder). Liens concernés en phase 1 : « J'ai déjà un espace CLOVES » de `/cloves` et « Mon espace CLOVES » de `CarteCloves` (Task 11). La même règle vaut en sens inverse pour la phase 2 (lien de l'espace ou de la connexion vers une page suivie : sinon le retour arrière du navigateur ramène dans l'espace avec GTM chargé).
- **Liens vers la phase 2** : le bouton de l'email `cloves-valide` (`${urlSite()}/cloves/espace`) le lien « J'ai déjà un espace CLOVES » (`/cloves/connexion`) et le lien « Mon espace CLOVES » de Bon plan (`/cloves/espace`) mènent à des pages créées en phase 2. Ne pas valider d'inscription en production avant la mise en ligne de la phase 2.

## Review Focus

1. Un non-membre saisit son numéro ou son email sous une autre forme (`+225 07-07-07-07-07`, `07 07 07 07 07`, `AWA@Example.com`) → comparaison après normalisation : « connecte-toi » s'il est membre, « déjà en cours » s'il est déjà inscrit (tests Task 7).
2. Double clic sur « Envoyer ma demande » (deux envois simultanés) → une seule inscription, le second envoi reçoit « déjà en cours » (test Task 7).
3. Présentation sans coordonnée mais avec des nombres ou un nom de réseau (« J’ai 2 enfants et 10 ans de salsa », « Fan de TikTok et de danse », « J’aime Facebook. ») → acceptée, rien de masqué (test Task 3).
4. Prénom ou nom écrit sans accent ou en capitales dans la présentation (« aicha » pour Aïcha, « KONE » pour Koné, « nguessan » pour N’Guessan) → masqué, donc présentation refusée (tests Tasks 3 et 7).
5. L'admin réenregistre une édition dont des dates sont passées (valeurs renvoyées tronquées à la minute par le formulaire) → accepté, les dates passées gardent leur valeur enregistrée (tests Tasks 5 et 13).
6. Clic sur « J'ai déjà un espace CLOVES » (`/cloves`) ou « Mon espace CLOVES » (Bon plan) → chargement complet de la page (`<a>`, pas `Link`) : GTM et le pixel ne restent pas chargés dans l'espace ni sur la connexion CLOVES (vérification Task 11 Step 4).

---

### Task 1: Schéma CLOVES et migration 0017

**Files:**
- Modify: `src/lib/db/schema.ts`
- Create (générés) : `drizzle/0017_cloves.sql`, `drizzle/meta/0017_snapshot.json` ; Modify (généré) : `drizzle/meta/_journal.json`
- Create: `src/lib/cloves/editions.ts` (début), `src/lib/cloves/participants.ts` (début)
- Test: `tests/cloves-schema.test.ts`

**Interfaces:**
- Consumes: `horodatage`, `octets` (privés de `schema.ts`), enum `statutPaiement`, table `membres`.
- Produces:
  - `schema.ts` : enums `genreCloves`, `statutEditionCloves`, `statutParticipantCloves` et les 13 tables du socle avec exactement ses exports (`clovesEditions`, `imagesEditionsCloves`, `clovesParticipants`, `clovesPaiements`, `clovesSelections`, `clovesBlocages`, `clovesMessages`, `clovesSignalements`, `clovesChoixFinaux`, `clovesDuos`, `clovesSessions`, `clovesExclusions`, `clovesTachesFaites`) ; `export type GenreCloves = (typeof genreCloves.enumValues)[number]` ; `export type StatutParticipant = (typeof statutParticipantCloves.enumValues)[number]`.
  - `editions.ts` : `export class ErreurCloves extends Error {}` ; `export type EditionCloves = typeof clovesEditions.$inferSelect`.
  - `participants.ts` : `export type ParticipantCloves = typeof clovesParticipants.$inferSelect`.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-schema.test.ts` :

```ts
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clovesDuos, clovesEditions, clovesParticipants } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";

let db: BaseDeTest;
let fermer: () => Promise<void>;
beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
});
afterAll(() => fermer());
beforeEach(() => viderBase(db));

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
const edition = async () =>
  (
    await db
      .insert(clovesEditions)
      .values({
        titre: "Édition février 2027",
        accroche: "Là où les belles histoires commencent.",
        rendezVousLe: dans(50),
        prixMembre: 15_000,
        prixNonMembre: 25_000,
        reglement: "Règlement.",
        inscriptionsFermeesLe: dans(20),
        selectionOuverteLe: dans(25),
        matchsRevelesLe: dans(35),
        choixFinalOuvertLe: dans(40),
        choixFinalFermeLe: dans(43),
      })
      .returning()
  )[0];
const participant = (editionId: number, valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}) =>
  db
    .insert(clovesParticipants)
    .values({ editionId, prenom: "Awa", nom: "Koné", email: "awa@example.com", telephone: "2250707070707",
      genre: "femme", reglementAccepteLe: new Date(), ...valeurs })
    .returning();

describe("schéma CLOVES", () => {
  it("la migration 0017 crée les treize tables", async () => {
    const { rows } = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public' and (tablename like 'cloves_%' or tablename = 'images_editions_cloves')`,
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual(
      ["cloves_blocages", "cloves_choix_finaux", "cloves_duos", "cloves_editions", "cloves_exclusions",
        "cloves_messages", "cloves_paiements", "cloves_participants", "cloves_selections", "cloves_sessions",
        "cloves_signalements", "cloves_taches_faites", "images_editions_cloves"],
    );
  });

  it("une édition a 20 / 20 places, 25–45 ans, 5 sélections et naît en brouillon", async () => {
    expect(await edition()).toMatchObject({
      placesFemmes: 20, placesHommes: 20, ageMin: 25, ageMax: 45, selectionsMax: 5, statut: "brouillon",
    });
  });

  it("un participant naît en attente, sans intérêt ni masquage ; sa date de naissance reste une chaîne", async () => {
    const [p] = await participant((await edition()).id, { dateNaissance: "1996-05-04" });
    expect(p).toMatchObject({ statut: "en_attente", interets: [], masquages: 0, identifiant: null, dateNaissance: "1996-05-04" });
  });

  it("un identifiant CLV est unique dans une édition ; plusieurs participants sans identifiant cohabitent", async () => {
    const { id } = await edition();
    await participant(id);
    await participant(id);
    await participant(id, { identifiant: "CLV-027" });
    await expect(participant(id, { identifiant: "CLV-027" })).rejects.toThrow();
  });

  it("une même femme ne figure que dans un seul duo", async () => {
    const { id } = await edition();
    const [femme] = await participant(id);
    const [h1] = await participant(id, { genre: "homme" });
    const [h2] = await participant(id, { genre: "homme" });
    await db.insert(clovesDuos).values({ editionId: id, femmeId: femme.id, hommeId: h1.id });
    await expect(db.insert(clovesDuos).values({ editionId: id, femmeId: femme.id, hommeId: h2.id })).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-schema.test.ts -t "schéma CLOVES"` → FAIL (`clovesEditions` n'est pas exporté par `@/lib/db/schema`).
- [ ] **Step 3: Implémenter** les enums et tables du socle dans `src/lib/db/schema.ts` :
  - noms SQL = noms TS en snake_case (`rendezVousLe` → `rendez_vous_le` ; `exclureLe` → `exclure_le`, nom du socle conservé) ;
  - `dateNaissance: date("date_naissance", { mode: "string" })` (ajouter `date` et `primaryKey` aux imports de `drizzle-orm/pg-core`) ; `interets: text("interets").array().notNull().default([])` ;
  - tout `editionId` : `notNull`, → `clovesEditions.id` `cascade`, sauf `clovesExclusions.editionId` facultatif `set null` ; `participantId`, `auteurId`, `cibleId`, `expediteurId`, `destinataireId`, `femmeId`, `hommeId` : uuid `notNull` → `clovesParticipants.id` `cascade` ; `clovesSignalements.messageId` facultatif → `clovesMessages.id` `set null` ; `membreId` → `membres.id` `set null` ;
  - `creeLe` / `modifieLe` / `faiteLe` : `notNull().defaultNow()` ; `reglementAccepteLe` `notNull` ; colonnes texte de `clovesPaiements` `notNull` (sauf `motifRemboursement`) ;
  - index et uniques du socle (`uniqueIndex` sur (`editionId`, `identifiant`), (`auteurId`, `cibleId`) des sélections et des blocages, `femmeId`, `hommeId` ; `index` sur (`editionId`, `statut`), `email`, (`expediteurId`, `destinataireId`, `creeLe`)) ; `clovesTachesFaites` : `primaryKey({ columns: [t.editionId, t.cle] })` ;
  - types `GenreCloves` et `StatutParticipant` avec les autres types en fin de fichier.
  Puis `npm run db:generate -- --name cloves` et relire `drizzle/0017_cloves.sql` : 3 `CREATE TYPE`, 13 `CREATE TABLE`, aucun `ALTER`/`DROP` sur une table existante. Créer `src/lib/cloves/editions.ts` et `src/lib/cloves/participants.ts` (`import "server-only"`) avec seulement les exports de **Produces**.
- [ ] **Step 4: Relancer** — même commande → PASS (5 tests).
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests` : aucune erreur.
- [ ] **Step 6: Commit** (seulement si l'utilisatrice l'a autorisé) — `CLOVES : schéma complet et migration 0017`.

### Task 2: Règles pures (phase, âge, calendrier, intérêts, identifiant)

**Files:**
- Create: `src/lib/cloves/regles.ts`
- Test: `tests/cloves-regles.test.ts`

**Interfaces:**
- Consumes: `type EditionCloves` (Task 1, `import type` depuis `./editions`), `type GenreCloves` (Task 1, `import type` depuis `@/lib/db/schema`).
- Produces (socle, signatures exactes) : `Phase`, `CalendrierEdition`, `phaseEdition(edition: CalendrierEdition, maintenant: Date): Phase`, `ageLe(dateNaissance: string, date: Date): number`, `ordreCalendrierValide(e: CalendrierEdition): boolean`, `INTERETS_CLOVES: readonly string[]`, `formaterIdentifiant(numero: number): string`, `genreOppose(genre: GenreCloves): GenreCloves`.
- Produces (hors socle) :
  - `export type ChampDateEdition = "inscriptionsFermeesLe" | "selectionOuverteLe" | "matchsRevelesLe" | "choixFinalOuvertLe" | "choixFinalFermeLe" | "rendezVousLe" | "finLe"`
  - `export const DATES_EDITION: readonly { champ: ChampDateEdition; libelle: string }[]` — dans l'ordre du calendrier : « Fin des inscriptions », « Ouverture de la sélection », « Révélation des matchs », « Ouverture du choix final », « Fermeture du choix final », « Rendez-vous », « Fin du rendez-vous ».
  - `export const LIBELLES_PHASE: Record<Phase, string>` — `a_venir` « Bientôt », `inscriptions` « Inscriptions ouvertes », `validation` « Validation des profils », `selection` « Sélection des profils », `echanges` « Échanges », `choix_final` « Choix final », `rendez_vous` « Rendez-vous », `terminee` « Aventure terminée » (mêmes libellés que l'espace participant de la phase 2, qui les réutilise).

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-regles.test.ts` (aucune base) :

```ts
import { describe, expect, it } from "vitest";
import {
  DATES_EDITION, INTERETS_CLOVES, ageLe, formaterIdentifiant, genreOppose, ordreCalendrierValide, phaseEdition,
  type CalendrierEdition,
} from "@/lib/cloves/regles";

const j = (jours: number, heures = 0) => new Date(Date.UTC(2027, 0, 1) + jours * 86_400_000 + heures * 3_600_000);
const calendrier: CalendrierEdition = {
  statut: "publiee", inscriptionsFermeesLe: j(10), selectionOuverteLe: j(15), matchsRevelesLe: j(25),
  choixFinalOuvertLe: j(30), choixFinalFermeLe: j(33), rendezVousLe: j(40), finLe: null,
};

describe("phaseEdition", () => {
  it.each([
    [j(0), "inscriptions"], [j(10), "validation"], [j(15), "selection"], [j(25), "echanges"],
    [j(30), "choix_final"], [j(33), "rendez_vous"], [j(40, 5), "rendez_vous"], [j(40, 6), "terminee"],
  ])("à %s : %s", (maintenant, phase) => expect(phaseEdition(calendrier, maintenant)).toBe(phase));

  it("finLe remplace rendezVousLe + 6 h", () => {
    expect(phaseEdition({ ...calendrier, finLe: j(40, 4) }, j(40, 4))).toBe("terminee");
  });

  it("une édition non publiée est à venir", () => {
    expect(phaseEdition({ ...calendrier, statut: "brouillon" }, j(0))).toBe("a_venir");
    expect(phaseEdition({ ...calendrier, statut: "archivee" }, j(20))).toBe("a_venir");
  });
});

describe("ageLe", () => {
  const rdv = new Date("2027-02-13T18:00:00Z");
  it.each([["2002-02-14", 24], ["2002-02-13", 25], ["1981-02-14", 45], ["1981-02-13", 46]])(
    "né le %s : %i ans le jour du rendez-vous", (naissance, age) => expect(ageLe(naissance, rdv)).toBe(age),
  );
});

describe("ordreCalendrierValide", () => {
  it("accepte des dates croissantes et un choix final fermé au plus tard au rendez-vous", () => {
    expect(ordreCalendrierValide(calendrier)).toBe(true);
    expect(ordreCalendrierValide({ ...calendrier, choixFinalFermeLe: j(40) })).toBe(true);
  });
  it.each([
    [{ selectionOuverteLe: j(10) }], [{ matchsRevelesLe: j(14) }], [{ choixFinalOuvertLe: j(25) }],
    [{ choixFinalFermeLe: j(29) }], [{ choixFinalFermeLe: j(41) }], [{ finLe: j(40) }],
  ])("refuse %o", (valeurs) => expect(ordreCalendrierValide({ ...calendrier, ...valeurs })).toBe(false));
});

describe("constantes et petites règles", () => {
  it("liste fixe des centres d'intérêt (spec 5.2)", () => {
    expect(INTERETS_CLOVES).toEqual(["Nature", "Voyages", "Culture", "Musique", "Gastronomie", "Sport", "Danse",
      "Cinéma", "Lecture", "Entrepreneuriat", "Spiritualité", "Mode"]);
  });
  it("dates de l'édition dans l'ordre du calendrier", () => {
    expect(DATES_EDITION.map((d) => d.champ)).toEqual(["inscriptionsFermeesLe", "selectionOuverteLe",
      "matchsRevelesLe", "choixFinalOuvertLe", "choixFinalFermeLe", "rendezVousLe", "finLe"]);
  });
  it("identifiant sur trois chiffres et genre opposé", () => {
    expect([formaterIdentifiant(1), formaterIdentifiant(27), formaterIdentifiant(999)]).toEqual(["CLV-001", "CLV-027", "CLV-999"]);
    expect([genreOppose("femme"), genreOppose("homme")]).toEqual(["homme", "femme"]);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-regles.test.ts -t "phaseEdition"` → FAIL (module `@/lib/cloves/regles` introuvable).
- [ ] **Step 3: Implémenter** dans `src/lib/cloves/regles.ts` les exports de **Produces** : fichier sans `server-only` ni import de valeur depuis la base (`import type` seulement : il sera importé par un composant client). « Avant » = strictement avant (`maintenant < date`) ; `ageLe` lit `AAAA-MM-JJ` et compare en UTC (âge révolu : années écoulées, moins 1 si le jour anniversaire n'est pas atteint) ; `ordreCalendrierValide` : les cinq premières dates strictement croissantes, `choixFinalFermeLe ≤ rendezVousLe`, `finLe` (si présente) `> rendezVousLe`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-regles.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : règles pures (phase, âge, calendrier)`.

### Task 3: Masquage des coordonnées

**Files:**
- Modify: `src/lib/cloves/regles.ts`
- Test: `tests/cloves-masquage.test.ts`

**Interfaces:**
- Produces (socle) : `masquerCoordonnees(texte: string, identite?: { prenom: string; nom: string }): { texte: string; masques: number }` — chaque coordonnée trouvée est remplacée par `[coordonnée masquée]`, `masques` = nombre de remplacements. Réutilisé tel quel par la phase 4 (messages).

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-masquage.test.ts` :

```ts
import { describe, expect, it } from "vitest";
import { masquerCoordonnees } from "@/lib/cloves/regles";

describe("masquerCoordonnees", () => {
  it("remplace chaque coordonnée et compte les masquages", () => {
    expect(masquerCoordonnees("Appelle-moi au 07 07 07 07 07 ou awa.kone@gmail.com")).toEqual({
      texte: "Appelle-moi au [coordonnée masquée] ou [coordonnée masquée]", masques: 2,
    });
  });

  it.each([
    "+225 07-07-07-07-07", "07.07.07.07.07", "0707070707", "07 07 07 07",
    "https://exemple.com/awa", "www.awa-kone.ci", "awa.ci", "wa.me/2250707070707",
    "@awa_k", "snap : kofi225", "insta: awa.k", "tiktok awa_225", "whatsapp 0707070707", "Facebook = awa.kone",
    "CLANS-000123",
  ])("masque « %s » d'un seul tenant", (coordonnee) => {
    expect(masquerCoordonnees(`Mon contact : ${coordonnee} !`)).toEqual({ texte: "Mon contact : [coordonnée masquée] !", masques: 1 });
  });

  // Review Focus 3 : pas de faux positif sur une présentation ordinaire.
  it.each([
    "J’ai 2 enfants et 10 ans de salsa.",
    "Fan de TikTok et de danse.",
    "J’aime Facebook.",
    "Facebook me sert à garder le lien avec ma famille.",
    "Rendez-vous vers 18 h 30, budget 25 000 FCFA.",
    "Née en 1994, j’aime la mode et le cinéma.",
  ])("laisse intact « %s »", (texte) => expect(masquerCoordonnees(texte)).toEqual({ texte, masques: 0 }));

  // Review Focus 4 : le prénom et le nom, sans accents ni capitales, en mots entiers.
  it("masque le prénom et le nom de l'auteur", () => {
    const identite = { prenom: "Aïcha", nom: "Koné" };
    expect(masquerCoordonnees("Ici aicha, alias KONE.", identite)).toEqual({
      texte: "Ici [coordonnée masquée], alias [coordonnée masquée].", masques: 2,
    });
    expect(masquerCoordonnees("Une konéphile ? Non, j’aime la danse.", identite).masques).toBe(0);
    expect(masquerCoordonnees("Marie et Claire", { prenom: "Marie-Claire", nom: "Ba" }).masques).toBe(2);
    expect(masquerCoordonnees("Signé nguessan", { prenom: "Awa", nom: "N’Guessan" }).masques).toBe(1);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-masquage.test.ts -t "masquerCoordonnees"` → FAIL (`masquerCoordonnees` n'est pas exporté).
- [ ] **Step 3: Implémenter** `masquerCoordonnees` dans `regles.ts` : texte mis en NFC, puis une expression régulière par famille, appliquées dans cet ordre (spec 5.7 et 5.11) :
  1. emails ;
  2. liens `http://`, `https://`, `www.` jusqu'à l'espace suivant, puis domaines nus `xxx.tld` (tld ∈ com, net, org, fr, ci, io, me, co, app, info, biz, ly, gl, sn, tv, link, site, online), chemin éventuel compris (`wa.me/…`) ;
  3. réseaux : mot-clé entier, casse ignorée (whatsapp, wa, insta, instagram, snap, snapchat, facebook, fb, tiktok, telegram), suivi soit de `:`, `=`, `-` ou `@` puis d'un identifiant de 3 caractères ou plus, soit (après des espaces) d'un identifiant contenant un chiffre, un `_` ou un point interne ; mot-clé et identifiant masqués ensemble ;
  4. `@pseudo` (au moins 2 caractères lettres, chiffres, `.`, `_`) ;
  5. numéro membre `CLANS-` (ou `CLANS`) suivi de chiffres ;
  6. téléphone : 8 chiffres ou plus, séparés ou non par espaces, points ou tirets, `+` initial compris ;
  7. identité : chaque partie de 2 lettres ou plus du prénom et du nom (séparées par espace ou tiret ; une partie avec apostrophe compte aussi sans elle), en mot entier, sans tenir compte de la casse ni des accents — chercher dans une copie « pliée » (NFD, diacritiques retirés, minuscules) qui garde la longueur du texte NFC, et remplacer aux mêmes positions.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-masquage.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : masquage des coordonnées`.

### Task 4: Fabriques de test

**Files:**
- Modify: `tests/setup/fabriques.ts`
- Test: `tests/cloves-schema.test.ts` (ajout)

**Interfaces:**
- Consumes: `EditionCloves`, `ParticipantCloves` (Task 1, `import type`), `formaterIdentifiant` (Task 2).
- Produces (socle) : `creerEditionCloves(db: BaseDeTest, valeurs?: Partial<typeof clovesEditions.$inferInsert>): Promise<EditionCloves>` et `creerParticipantCloves(db: BaseDeTest, editionId: number, valeurs?: Partial<typeof clovesParticipants.$inferInsert>): Promise<ParticipantCloves>`.

- [ ] **Step 1: Écrire le test qui échoue** — ajouter à `tests/cloves-schema.test.ts` (imports : `creerEditionCloves`, `creerParticipantCloves` de `./setup/fabriques` ; `ageLe`, `ordreCalendrierValide`, `phaseEdition` de `@/lib/cloves/regles`) :

```ts
describe("fabriques CLOVES", () => {
  it("creerEditionCloves : publiée, ouverte aux inscriptions, calendrier dans l'ordre", async () => {
    const e = await creerEditionCloves(db);
    expect(e).toMatchObject({ statut: "publiee", titre: "Édition février 2027", placesFemmes: 20, placesHommes: 20,
      prixMembre: 15_000, prixNonMembre: 25_000, ageMin: 25, ageMax: 45, selectionsMax: 5 });
    expect(ordreCalendrierValide(e)).toBe(true);
    expect(phaseEdition(e, new Date())).toBe("inscriptions");
  });

  it("creerParticipantCloves : femme confirmée de 30 ans, identifiants distincts", async () => {
    const e = await creerEditionCloves(db);
    const a = await creerParticipantCloves(db, e.id);
    const b = await creerParticipantCloves(db, e.id, { genre: "homme" });
    expect(a).toMatchObject({ statut: "confirme", genre: "femme" });
    expect(a.identifiant).toMatch(/^CLV-\d{3}$/);
    expect(a.identifiant).not.toBe(b.identifiant);
    expect(ageLe(a.dateNaissance!, new Date())).toBe(30);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-schema.test.ts -t "fabriques CLOVES"` → FAIL (`creerEditionCloves` n'est pas exporté).
- [ ] **Step 3: Implémenter** les deux fabriques dans `tests/setup/fabriques.ts`, valeurs par défaut du socle ; en plus : titre « Édition février 2027 », accroche « Là où les belles histoires commencent. », règlement « Règlement CLOVES de test. », `lieu` « Abidjan », `finLe` null. Participant : prénom « Awa », nom « Koné », email `cloves${compteur}@example.com`, téléphone `22505000000${compteur sur 2 chiffres}`, identifiant `formaterIdentifiant(compteur)` (compteur du fichier, partagé avec `creerMembre`), date de naissance = aujourd'hui moins 30 ans (UTC, `AAAA-MM-JJ`), intérêts `["Nature", "Musique", "Danse"]`, présentation « J’aime la nature et les soirées entre amis. », `reglementAccepteLe` et `confirmeLe` = maintenant.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-schema.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : fabriques de test`.

### Task 5: Éditions (CRUD, publication, places, affiche)

**Files:**
- Modify: `src/lib/cloves/editions.ts`
- Create: `src/app/api/cloves/editions/[id]/image/route.ts`
- Test: `tests/cloves-editions.test.ts`

**Interfaces:**
- Consumes: `ordreCalendrierValide`, `DATES_EDITION` (Task 2) ; `MONTANT_MINIMUM` (`src/lib/paiement/gateway.ts`) ; `DELAI_RESERVATION_MINUTES` (`src/lib/sorties.ts`, même délai de réservation que les sorties) ; fabriques (Task 4).
- Produces (socle, signatures exactes) : `editionPubliee`, `editionParId`, `listeEditions` (rendez-vous le plus récent d'abord), `DonneesEdition`, `creerEdition`, `modifierEdition`, `publierEdition`, `placesRestantes`, `enregistrerImageEdition`, `urlImageEdition`.
- Produces (hors socle) :
  - `editionChoisie(editions: EditionCloves[], parametre: string | string[] | undefined): EditionCloves | null` — pur : l'édition dont l'id est la (première) valeur de `?edition=`, sinon la publiée, sinon la première de la liste, sinon null.
  - `imageEdition(editionId: number): Promise<{ type: string; donnees: Buffer } | null>`
  - `dateImageEdition(editionId: number): Promise<Date | null>` — `modifieLe` de l'affiche (sert à `urlImageEdition`).
  - Route `GET /api/cloves/editions/[id]/image` : `GET(_requete: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response>`.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-editions.test.ts`. En-tête : patron de `tests/sorties-confirmation.test.ts` (`base` `vi.hoisted`, `vi.mock("@/lib/db")`, `creerBaseDeTest` / `viderBase`), sans autre mock ; imports dynamiques `creerEdition, dateImageEdition, editionChoisie, editionPubliee, enregistrerImageEdition, ErreurCloves, modifierEdition, placesRestantes, publierEdition, urlImageEdition` de `@/lib/cloves/editions` et `GET as image` de `@/app/api/cloves/editions/[id]/image/route` ; imports statiques `clovesEditions`, `clovesPaiements` (`@/lib/db/schema`), `MONTANT_MINIMUM`, types `DonneesEdition` / `EditionCloves`, fabriques.

```ts
const JOUR = 86_400_000;
/** Dans `jours` jours, à la minute près (comme le formulaire de l'admin). */
const dans = (jours: number) => new Date(Math.floor((Date.now() + jours * JOUR) / 60_000) * 60_000);
const donnees = (valeurs: Partial<DonneesEdition> = {}): DonneesEdition => ({
  titre: "Édition février 2027", accroche: "Là où les belles histoires commencent.", description: null, lieu: "Abidjan",
  rendezVousLe: dans(50), finLe: new Date(dans(50).getTime() + 6 * 3_600_000), placesFemmes: 20, placesHommes: 20,
  ageMin: 25, ageMax: 45, prixMembre: 15_000, prixNonMembre: 25_000, reglement: "Règlement CLOVES.", selectionsMax: 5,
  inscriptionsFermeesLe: dans(20), selectionOuverteLe: dans(25), matchsRevelesLe: dans(35), choixFinalOuvertLe: dans(40),
  choixFinalFermeLe: dans(43), ...valeurs,
});
/** Champs renvoyés par le formulaire de modification. */
const formulaireDe = (e: EditionCloves): DonneesEdition => ({
  titre: e.titre, accroche: e.accroche, description: e.description, lieu: e.lieu, rendezVousLe: e.rendezVousLe,
  finLe: e.finLe, placesFemmes: e.placesFemmes, placesHommes: e.placesHommes, ageMin: e.ageMin, ageMax: e.ageMax,
  prixMembre: e.prixMembre, prixNonMembre: e.prixNonMembre, reglement: e.reglement, selectionsMax: e.selectionsMax,
  inscriptionsFermeesLe: e.inscriptionsFermeesLe, selectionOuverteLe: e.selectionOuverteLe,
  matchsRevelesLe: e.matchsRevelesLe, choixFinalOuvertLe: e.choixFinalOuvertLe, choixFinalFermeLe: e.choixFinalFermeLe,
});
const lireEdition = async (id: number) => (await db.select().from(clovesEditions).where(eq(clovesEditions.id, id)))[0];
let n = 0;
const paiement = (participantId: string, editionId: number, creeLe: Date) =>
  db.insert(clovesPaiements).values({ reference: `CLANS-CLV-TEST${++n}`, participantId, editionId, montant: 15_000,
    tarif: "membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "0101010101", creeLe });

describe("creerEdition", () => {
  it("crée une édition en brouillon", async () => {
    expect(await lireEdition(await creerEdition(donnees()))).toMatchObject({ statut: "brouillon", prixMembre: 15_000 });
  });
  it.each([
    [{ selectionOuverteLe: dans(19) }, /se suivre/],
    [{ choixFinalFermeLe: dans(51) }, /se suivre/],
    [{ prixMembre: MONTANT_MINIMUM - 1 }, /au moins/],
    [{ prixNonMembre: 14_000 }, /non-membre/],
    [{ ageMin: 17 }, /âge minimum/],
    [{ ageMin: 46 }, /âge minimum/],
  ])("refuse %o", async (valeurs, message) => {
    await expect(creerEdition(donnees(valeurs))).rejects.toThrow(message);
  });
  it("lève une ErreurCloves (message affichable)", async () => {
    await expect(creerEdition(donnees({ ageMin: 17 }))).rejects.toBeInstanceOf(ErreurCloves);
  });
});

describe("modifierEdition", () => {
  it("accepte une date passée renvoyée tronquée à la minute et garde sa valeur (Review Focus 5)", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 2 * JOUR - 17_000) });
    const tronquee = new Date(Math.floor(e.inscriptionsFermeesLe.getTime() / 60_000) * 60_000);
    await modifierEdition(e.id, { ...formulaireDe(e), titre: "Édition février 2027 — complet", inscriptionsFermeesLe: tronquee });
    const apres = await lireEdition(e.id);
    expect(apres.titre).toBe("Édition février 2027 — complet");
    expect(apres.inscriptionsFermeesLe).toEqual(e.inscriptionsFermeesLe);
  });
  it("refuse de changer une date déjà passée", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-2) });
    await expect(modifierEdition(e.id, { ...formulaireDe(e), inscriptionsFermeesLe: dans(-1) }))
      .rejects.toThrow(/Fin des inscriptions.*déjà passée/);
  });
  it("refuse de placer une date future dans le passé", async () => {
    const e = await creerEditionCloves(db);
    await expect(modifierEdition(e.id, { ...formulaireDe(e), inscriptionsFermeesLe: dans(-1) })).rejects.toThrow(/dans le futur/);
  });
  it("le rendez-vous se déplace avant l'ouverture de la sélection, plus après", async () => {
    const avant = await creerEditionCloves(db);
    const nouveauRdv = dans(55);
    await modifierEdition(avant.id, { ...formulaireDe(avant), rendezVousLe: nouveauRdv });
    expect((await lireEdition(avant.id)).rendezVousLe).toEqual(nouveauRdv);
    const apres = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1) });
    await expect(modifierEdition(apres.id, { ...formulaireDe(apres), rendezVousLe: dans(55) })).rejects.toThrow(/rendez-vous/);
  });
  it("refuse un calendrier dans le désordre", async () => {
    const e = await creerEditionCloves(db);
    await expect(modifierEdition(e.id, { ...formulaireDe(e), matchsRevelesLe: dans(24) })).rejects.toThrow(/se suivre/);
  });
});

describe("publication et choix de l'édition", () => {
  it("publier une édition archive celle qui était publiée", async () => {
    const a = await creerEditionCloves(db);
    const b = await creerEditionCloves(db, { statut: "brouillon" });
    await publierEdition(b.id);
    expect((await editionPubliee())?.id).toBe(b.id);
    expect((await lireEdition(a.id)).statut).toBe("archivee");
  });
  it("editionChoisie : ?edition=, sinon la publiée, sinon la première", async () => {
    const publiee = await creerEditionCloves(db);
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const editions = [brouillon, publiee];
    expect(editionChoisie(editions, String(brouillon.id))?.id).toBe(brouillon.id);
    expect(editionChoisie(editions, [String(brouillon.id), "x"])?.id).toBe(brouillon.id);
    expect(editionChoisie(editions, undefined)?.id).toBe(publiee.id);
    expect(editionChoisie(editions, "999")?.id).toBe(publiee.id);
    expect(editionChoisie([brouillon], "abc")?.id).toBe(brouillon.id);
    expect(editionChoisie([], undefined)).toBeNull();
  });
});

describe("placesRestantes", () => {
  it("places − (confirmés + paiements en attente de moins de 15 min), par genre", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id);
    const homme = await creerParticipantCloves(db, e.id, { genre: "homme", statut: "valide", identifiant: null });
    const femme = await creerParticipantCloves(db, e.id, { statut: "valide", identifiant: null });
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "en_attente", identifiant: null });
    await paiement(homme.id, e.id, new Date());
    await paiement(femme.id, e.id, new Date(Date.now() - 20 * 60_000));
    expect(await placesRestantes(e.id)).toEqual({ femmes: 18, hommes: 19 });
  });
  it("ne descend pas sous zéro", async () => {
    const e = await creerEditionCloves(db, { placesFemmes: 1 });
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id);
    expect((await placesRestantes(e.id)).femmes).toBe(0);
  });
});

describe("affiche de l'édition", () => {
  it("se sert par /api/cloves/editions/[id]/image avec son type et une URL versionnée", async () => {
    const e = await creerEditionCloves(db);
    expect(await dateImageEdition(e.id)).toBeNull();
    await enregistrerImageEdition(e.id, { type: "image/png", donnees: Buffer.from([1, 2, 3]), taille: 3 });
    const reponse = await image(new Request("http://localhost"), { params: Promise.resolve({ id: String(e.id) }) });
    expect(reponse.status).toBe(200);
    expect(reponse.headers.get("Content-Type")).toBe("image/png");
    expect([...new Uint8Array(await reponse.arrayBuffer())]).toEqual([1, 2, 3]);
    const date = await dateImageEdition(e.id);
    expect(urlImageEdition(e.id, date)).toBe(`/api/cloves/editions/${e.id}/image?v=${date!.getTime()}`);
    expect(urlImageEdition(e.id, null)).toBeNull();
  });
  it("404 sans affiche ou pour un identifiant invalide", async () => {
    const e = await creerEditionCloves(db);
    for (const id of [String(e.id), "abc", "-1"]) {
      expect((await image(new Request("http://localhost"), { params: Promise.resolve({ id }) })).status).toBe(404);
    }
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-editions.test.ts -t "creerEdition"` → FAIL (`creerEdition` n'est pas exporté ; la route n'existe pas).
- [ ] **Step 3: Implémenter** dans `editions.ts` les fonctions de **Produces**. Une vérification commune à `creerEdition` et `modifierEdition` lève `ErreurCloves` avec ces textes :
  - ordre : « Les dates doivent se suivre : fin des inscriptions, ouverture de la sélection, révélation des matchs, ouverture puis fermeture du choix final, rendez-vous, fin. »
  - prix : « Les prix doivent être d’au moins ${MONTANT_MINIMUM} FCFA (paiement Mobile Money). » ; « Le prix non-membre ne peut pas être inférieur au prix membre. »
  - âges : « L’âge minimum est de 18 ans. » ; « L’âge minimum ne peut pas dépasser l’âge maximum. »

  `modifierEdition` (édition absente → « Cette édition n’existe plus. ») parcourt `DATES_EDITION` et compare à la minute (`Math.floor(t / 60_000)`) : date enregistrée passée et changée → « La date « ${libelle} » est déjà passée : elle ne peut plus être modifiée. » ; date passée inchangée → on garde la valeur enregistrée ; date changée hors futur → « La nouvelle date « ${libelle} » doit être dans le futur. » ; `rendezVousLe` changé alors que `selectionOuverteLe` enregistrée est passée → « Le rendez-vous ne peut plus être déplacé : la sélection a commencé. » ; puis `modifieLe = now()`. `publierEdition` : une transaction archive la publiée puis publie celle-ci. `placesRestantes` : une requête groupée par genre (`statut = 'confirme'` + paiements `en_attente` dont `creeLe > now() - make_interval(mins => DELAI_RESERVATION_MINUTES)`), `Math.max(0, …)`. Affiche : même logique que `enregistrerImageEvenement` / `imageEvenement` / `urlImageEvenement` de `src/lib/images.ts` sur `imagesEditionsCloves`. La route copie `src/app/api/evenements/[id]/image/route.ts` (mêmes en-têtes) avec `imageEdition` et le type de `params` écrit explicitement.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-editions.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : éditions, publication, places restantes et affiche`.

### Task 6: Emails « inscription reçue », « profil validé », « non retenue »

**Files:**
- Modify: `src/lib/notifications.ts`
- Test: `tests/cloves-emails.test.ts`

**Interfaces:**
- Consumes: `envoyerEmail` (`src/lib/email.ts`), `urlSite()` (`src/lib/env.ts`), `echapper` et `gabarit` (privés de `notifications.ts`).
- Produces : trois variantes de l'union `Notification` (programmables : `TacheNotification` les inclut sans changement) :
  - `{ modele: "cloves-inscription"; email: string; prenom: string; titre: string }`
  - `{ modele: "cloves-valide"; email: string; prenom: string; titre: string }`
  - `{ modele: "cloves-refuse"; email: string; prenom: string; titre: string; motif: string | null }`

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-emails.test.ts` :

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const envoi = () => vi.mocked(envoyerEmail).mock.calls[0][0];
const personne = { email: "awa@example.com", prenom: "Awa", titre: "Édition février 2027" };
beforeEach(() => vi.mocked(envoyerEmail).mockReset());

describe("emails CLOVES", () => {
  it("inscription reçue", async () => {
    await envoyerNotification({ modele: "cloves-inscription", ...personne });
    expect(envoi()).toMatchObject({ a: "awa@example.com", sujet: "CLOVES : ta demande d’inscription est bien reçue" });
    expect(envoi().html).toContain("Édition février 2027");
  });
  it("profil validé : bouton « Régler ma participation » vers l'espace CLOVES", async () => {
    await envoyerNotification({ modele: "cloves-valide", ...personne });
    expect(envoi().sujet).toBe("Ton profil CLOVES est validé");
    expect(envoi().html).toContain("Régler ma participation");
    expect(envoi().texte).toMatch(/Régler ma participation : https?:\/\/\S+\/cloves\/espace/);
  });
  it("non retenue : motif échappé s'il existe, absent sinon", async () => {
    await envoyerNotification({ modele: "cloves-refuse", ...personne, motif: "<b>Profil incomplet</b>" });
    expect(envoi().sujet).toBe("Ton inscription à CLOVES n’a pas été retenue");
    expect(envoi().html).toContain("&#60;b&#62;Profil incomplet");
    vi.mocked(envoyerEmail).mockReset();
    await envoyerNotification({ modele: "cloves-refuse", ...personne, motif: null });
    expect(envoi().html).not.toContain("Motif");
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-emails.test.ts -t "emails CLOVES"` → FAIL (erreur de type / contenu indéfini pour le modèle).
- [ ] **Step 3: Implémenter** les trois cas de `contenu()` (prénom, titre et motif passés par `echapper`) :
  - `cloves-inscription` — sujet ci-dessus ; « Bonjour {prenom}, » · « Ta demande pour <strong>CLOVES · {titre}</strong> est bien reçue. » · « L’équipe étudie chaque profil avec attention. Tu recevras un email dès que le tien sera validé, avec le lien pour régler ta participation. » · « Ton inscription reste confidentielle : les autres participants ne connaîtront jamais ton nom. » ; pas de bouton.
  - `cloves-valide` — sujet ci-dessus ; « Bonjour {prenom}, » · « Bonne nouvelle : ton profil est validé pour <strong>CLOVES · {titre}</strong>. » · « Il ne te reste qu’à régler ta participation pour réserver ta place. Les places sont limitées : elles reviennent aux premiers qui paient. » ; bouton « Régler ma participation » → `${urlSite()}/cloves/espace`.
  - `cloves-refuse` — sujet ci-dessus ; « Bonjour {prenom}, » · « Merci pour ton intérêt pour <strong>CLOVES · {titre}</strong>. Ton inscription n’a pas été retenue pour cette édition. » · si motif : « Motif : {motif} » · « Les aventures CLANS continuent : à très vite sur nos prochaines sorties. » ; pas de bouton.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-emails.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : emails d'inscription, de validation et de refus`.

### Task 7: Inscription d'un participant

**Files:**
- Modify: `src/lib/cloves/participants.ts`
- Test: `tests/cloves-inscription.test.ts`

**Interfaces:**
- Consumes: `editionPubliee()`, `ErreurCloves` (Tasks 1, 5) ; `phaseEdition`, `ageLe`, `INTERETS_CLOVES`, `masquerCoordonnees` (Tasks 2–3) ; `aUnCompteAdmin(email: string): Promise<boolean>` (`src/lib/admin.ts`) ; `normaliserTelephone(saisie: string): string`, `telephoneValide(chiffres: string): boolean` (`src/lib/telephone.ts`) ; `programmerNotification(tache: TacheNotification)` (`src/lib/jobs.ts`) ; `type Membre` (`src/lib/db/schema.ts`) ; notification `cloves-inscription` (Task 6).
- Produces :
  - `demandeInscriptionSchema: z.ZodType<DemandeInscription>` (socle) et `export type DemandeInscription = z.infer<typeof demandeInscriptionSchema>`, c'est-à-dire `{ prenom?: string; nom?: string; email?: string; telephone?: string; dateNaissance: string; genre: GenreCloves; interets: string[]; presentation: string; reglementAccepte: true }` — coordonnées facultatives (chaîne vide = absente), exigées par `inscrireParticipant` pour un non-membre.
  - `inscrireParticipant(demande: DemandeInscription, membre: Membre | null): Promise<{ participantId: string }>` (socle) — inscrit sur l'édition publiée.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-inscription.test.ts`. En-tête : patron de `tests/sorties-confirmation.test.ts` avec `vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }))` (remis à zéro dans `beforeEach`) ; imports dynamiques `demandeInscriptionSchema`, `inscrireParticipant` ; imports statiques `administrateurs`, `clovesParticipants`, `creerEditionCloves`, `creerMembre`.

```ts
/** AAAA-MM-JJ : `annees` ans avant `date`, décalé de `jours`. */
const neLe = (date: Date, annees: number, jours = 0) => {
  const d = new Date(date);
  d.setUTCFullYear(d.getUTCFullYear() - annees);
  d.setUTCDate(d.getUTCDate() + jours);
  return d.toISOString().slice(0, 10);
};
const saisie = {
  prenom: "Awa", nom: "Koné", email: "Awa@Example.com", telephone: "07 07 07 07 07", dateNaissance: neLe(new Date(), 30),
  genre: "femme", interets: ["Nature", "Musique", "Danse"],
  presentation: "J’aime les randonnées, la salsa et les longues discussions.", reglementAccepte: true,
};
const demande = (valeurs: Record<string, unknown> = {}) => demandeInscriptionSchema.parse({ ...saisie, ...valeurs });
const inscrits = () => db.select().from(clovesParticipants);

describe("demandeInscriptionSchema", () => {
  it.each([
    [{ interets: ["Nature", "Musique"] }, "Choisis entre 3 et 5 centres d’intérêt."],
    [{ interets: ["Nature", "Musique", "Danse", "Sport", "Mode", "Lecture"] }, "Choisis entre 3 et 5 centres d’intérêt."],
    [{ interets: ["Nature", "Nature", "Nature"] }, "Choisis entre 3 et 5 centres d’intérêt."],
    [{ interets: ["Nature", "Musique", "Poker"] }, "Choisis tes centres d’intérêt dans la liste."],
    [{ presentation: "   " }, "Présente-toi en quelques mots."],
    [{ presentation: "a".repeat(301) }, "Ta présentation ne doit pas dépasser 300 caractères."],
    [{ reglementAccepte: false }, "Tu dois accepter le règlement de CLOVES."],
    [{ genre: "autre" }, "Indique si tu es une femme ou un homme."],
    [{ dateNaissance: "2001-02-30" }, "Indique ta date de naissance."],
    [{ email: "awa@" }, "Ton adresse email ne semble pas valide."],
  ])("refuse %o", (valeurs, message) => {
    const resultat = demandeInscriptionSchema.safeParse({ ...saisie, ...valeurs });
    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(message);
  });
  it("les coordonnées sont facultatives (membre connecté)", () => {
    expect(demandeInscriptionSchema.safeParse({ ...saisie, prenom: "", nom: undefined, email: "", telephone: undefined }).success).toBe(true);
  });
});

describe("inscrireParticipant", () => {
  it("inscrit un non-membre en attente, coordonnées normalisées, et lui écrit", async () => {
    await creerEditionCloves(db);
    const { participantId } = await inscrireParticipant(demande(), null);
    const [p] = await inscrits();
    expect(p).toMatchObject({ id: participantId, statut: "en_attente", membreId: null, identifiant: null,
      email: "awa@example.com", telephone: "2250707070707", genre: "femme" });
    expect(p.reglementAccepteLe).toBeInstanceOf(Date);
    expect(programmerNotification).toHaveBeenCalledWith({ modele: "cloves-inscription", email: "awa@example.com", prenom: "Awa", titre: "Édition février 2027" });
  });

  it("un membre connecté s'inscrit avec les coordonnées de sa fiche", async () => {
    const edition = await creerEditionCloves(db);
    const membre = await creerMembre(db, { prenom: "Yao", nom: "Kouassi" });
    await inscrireParticipant(demande({ prenom: undefined, nom: undefined, email: undefined, telephone: undefined, genre: "homme" }), membre);
    const [p] = await inscrits();
    expect(p).toMatchObject({ editionId: edition.id, membreId: membre.id, prenom: "Yao", nom: "Kouassi", email: membre.email, telephone: membre.telephone });
  });

  it("exige les coordonnées d'un non-membre", async () => {
    await creerEditionCloves(db);
    await expect(inscrireParticipant(demande({ email: "" }), null)).rejects.toThrow(/Indique ton prénom/);
  });

  it("contrôle l'âge à la date du rendez-vous, bornes comprises", async () => {
    const { rendezVousLe: rdv } = await creerEditionCloves(db);
    // 24 ans aujourd'hui, 25 le jour du rendez-vous : accepté.
    await inscrireParticipant(demande({ dateNaissance: neLe(rdv, 25) }), null);
    await expect(inscrireParticipant(demande({ email: "b@example.com", telephone: "0505050501", dateNaissance: neLe(rdv, 25, 1) }), null))
      .rejects.toThrow(/de 25 à 45 ans/);
    await expect(inscrireParticipant(demande({ email: "c@example.com", telephone: "0505050502", dateNaissance: neLe(rdv, 46) }), null))
      .rejects.toThrow(/de 25 à 45 ans/);
    await inscrireParticipant(demande({ email: "d@example.com", telephone: "0505050503", dateNaissance: neLe(rdv, 46, 1) }), null);
    expect(await inscrits()).toHaveLength(2);
  });

  it("une seule inscription active par email ou par téléphone, quelle qu'en soit l'écriture (Review Focus 1)", async () => {
    await creerEditionCloves(db);
    await inscrireParticipant(demande(), null);
    await expect(inscrireParticipant(demande({ email: "AWA@example.com", telephone: "0505050501" }), null)).rejects.toThrow(/déjà en cours/);
    await expect(inscrireParticipant(demande({ email: "autre@example.com", telephone: "+225 07-07-07-07-07" }), null)).rejects.toThrow(/déjà en cours/);
  });

  it("une inscription annulée ou refusée n'empêche pas de recommencer", async () => {
    await creerEditionCloves(db);
    const { participantId } = await inscrireParticipant(demande(), null);
    await db.update(clovesParticipants).set({ statut: "annule" }).where(eq(clovesParticipants.id, participantId));
    await expect(inscrireParticipant(demande(), null)).resolves.toHaveProperty("participantId");
  });

  it("deux envois simultanés ne créent qu'une inscription (Review Focus 2)", async () => {
    await creerEditionCloves(db);
    const resultats = await Promise.allSettled([inscrireParticipant(demande(), null), inscrireParticipant(demande(), null)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await inscrits()).toHaveLength(1);
  });

  it("un non-membre qui est en fait membre doit se connecter (Review Focus 1)", async () => {
    await creerEditionCloves(db);
    await creerMembre(db, { email: "Awa.Kone@Example.com", telephone: "2250707070707" });
    await expect(inscrireParticipant(demande({ email: "autre@example.com" }), null)).rejects.toThrow(/connecte-toi/);
    await expect(inscrireParticipant(demande({ email: "awa.kone@example.com", telephone: "0505050501" }), null)).rejects.toThrow(/connecte-toi/);
  });

  it("refuse l'email d'un compte d'administration", async () => {
    await creerEditionCloves(db);
    await db.insert(administrateurs).values({ email: "awa@example.com", prenom: "Awa" });
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/administration/);
  });

  it("refuse une présentation avec une coordonnée ou son propre nom (Review Focus 4)", async () => {
    await creerEditionCloves(db);
    await expect(inscrireParticipant(demande({ presentation: "Écris-moi au 07 07 07 07 07" }), null)).rejects.toThrow(/présentation/);
    await expect(inscrireParticipant(demande({ prenom: "Aïcha", presentation: "Ici aicha, j’adore la danse." }), null)).rejects.toThrow(/présentation/);
    await expect(inscrireParticipant(demande({ presentation: "Signé : KONE." }), null)).rejects.toThrow(/présentation/);
    expect(await inscrits()).toHaveLength(0);
  });

  it("refuse quand les inscriptions sont fermées", async () => {
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/fermées/);
    await creerEditionCloves(db, { statut: "brouillon" });
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/fermées/);
    await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 60_000) });
    await expect(inscrireParticipant(demande(), null)).rejects.toThrow(/fermées/);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-inscription.test.ts -t "inscrireParticipant"` → FAIL (`inscrireParticipant` n'est pas exporté).
- [ ] **Step 3: Implémenter** `demandeInscriptionSchema` (messages exactement ceux du test ; `z.config(z.locales.fr())` comme `src/lib/adhesions.ts`) et `inscrireParticipant`, contrôles dans cet ordre, chacun levant `ErreurCloves` :
  1. pas d'édition publiée ou `phaseEdition(edition, new Date()) !== "inscriptions"` → « Les inscriptions à CLOVES sont fermées. »
  2. coordonnées : celles de la fiche si `membre` (prénom, nom, email, téléphone, `membreId`), sinon celles de la demande, toutes requises → « Indique ton prénom, ton nom, ton email et ton numéro WhatsApp. » ; email en minuscules, téléphone `normaliserTelephone` puis `telephoneValide` → « Ton numéro WhatsApp ne semble pas valide. »
  3. `aUnCompteAdmin(email)` → « Cette adresse email appartient à un compte d’administration CLANS : elle ne peut pas participer à CLOVES. »
  4. non-membre seulement : membre au statut `membre` de même téléphone ou de même email (`lower(email)`) → « Tu es déjà membre CLANS : connecte-toi à ton espace membre pour t’inscrire au tarif membre. »
  5. `ageLe(dateNaissance, edition.rendezVousLe)` hors `[ageMin, ageMax]` → « Cette édition est ouverte aux personnes de ${ageMin} à ${ageMax} ans le jour du rendez-vous. »
  6. `masquerCoordonnees(presentation, { prenom, nom }).masques > 0` → « Ta présentation ne doit contenir ni numéro, ni email, ni lien, ni pseudo, ni ton prénom ou ton nom : ton anonymat en dépend. »
  7. dans une transaction qui verrouille la ligne de l'édition (`for("update")`, comme `enregistrerPaiementSortie`) : inscription active de même email ou téléphone → « Une inscription est déjà en cours pour cette édition avec cet email ou ce numéro. » ; sinon insertion (`statut` `en_attente`, `reglementAccepteLe` = maintenant).
  Après la transaction : `programmerNotification({ modele: "cloves-inscription", email, prenom, titre })` dans un `try/catch` qui journalise (`console.error`) sans annuler l'inscription.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-inscription.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : inscription des participants`.

### Task 8: Validation, refus, annulation et liste admin

**Files:**
- Modify: `src/lib/cloves/participants.ts`
- Test: `tests/cloves-validation.test.ts`

**Interfaces:**
- Consumes: `editionParId`, `ErreurCloves` (Task 5) ; `ageLe` (Task 2) ; `programmerNotification` ; notifications `cloves-valide`, `cloves-refuse` (Task 6) ; `GenreCloves`, `StatutParticipant` (Task 1).
- Produces (socle) : `validerParticipant(participantId: string): Promise<void>`, `refuserParticipant(participantId: string, motif: string | null): Promise<void>`, `annulerParticipant(participantId: string): Promise<void>`, `listeInscriptions(editionId: number, filtre: { statut?: StatutParticipant; genre?: GenreCloves }): Promise<LigneInscriptionAdmin[]>`.
- Produces (hors socle) : `export type LigneInscriptionAdmin = Pick<ParticipantCloves, "id" | "membreId" | "prenom" | "nom" | "email" | "telephone" | "genre" | "interets" | "presentation" | "statut" | "motifRefus" | "creeLe" | "valideLe"> & { age: number | null }` — âge au jour du rendez-vous ; jamais `identifiant`.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-validation.test.ts`, même en-tête que Task 7 (mock `@/lib/jobs`) ; imports dynamiques `annulerParticipant, listeInscriptions, refuserParticipant, validerParticipant`.

```ts
const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
const enAttente = { statut: "en_attente", identifiant: null } as const;
const lire = async (id: string) => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];

describe("validerParticipant", () => {
  it("valide une inscription en attente et envoie le lien de paiement", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await validerParticipant(p.id);
    const apres = await lire(p.id);
    expect(apres.statut).toBe("valide");
    expect(apres.valideLe).toBeInstanceOf(Date);
    expect(programmerNotification).toHaveBeenCalledWith({ modele: "cloves-valide", email: p.email, prenom: p.prenom, titre: e.titre });
  });
  it("reste possible après la fin des inscriptions, avant l'ouverture de la sélection", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-1) });
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await validerParticipant(p.id);
    expect((await lire(p.id)).statut).toBe("valide");
  });
  it("est refusée une fois la sélection ouverte", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: dans(-2), selectionOuverteLe: dans(-1) });
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await expect(validerParticipant(p.id)).rejects.toThrow(/sélection/);
    expect((await lire(p.id)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
  });
  it("est refusée sur une édition qui n'est plus publiée, même avant l'ouverture de la sélection", async () => {
    // Archivée parce qu'une autre a été publiée : aucun paiement n'y est plus accepté (phase 2).
    const e = await creerEditionCloves(db, { statut: "archivee" });
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await expect(validerParticipant(p.id)).rejects.toThrow(/publiée/);
    expect((await lire(p.id)).statut).toBe("en_attente");
    expect(programmerNotification).not.toHaveBeenCalled();
  });
  it("ne valide qu'une inscription en attente", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "refuse" });
    await expect(validerParticipant(p.id)).rejects.toThrow(/en attente/);
  });
});

describe("refuserParticipant", () => {
  it("enregistre le motif et l'écrit à la personne", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await refuserParticipant(p.id, "Profil incomplet");
    expect(await lire(p.id)).toMatchObject({ statut: "refuse", motifRefus: "Profil incomplet" });
    expect(programmerNotification).toHaveBeenCalledWith({ modele: "cloves-refuse", email: p.email, prenom: p.prenom, titre: e.titre, motif: "Profil incomplet" });
  });
  it("sans motif", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, enAttente);
    await refuserParticipant(p.id, null);
    expect(vi.mocked(programmerNotification).mock.calls[0][0]).toMatchObject({ modele: "cloves-refuse", motif: null });
  });
  it("ne refuse qu'une inscription en attente", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "valide" });
    await expect(refuserParticipant(p.id, null)).rejects.toThrow(/en attente/);
  });
});

describe("annulerParticipant", () => {
  it("annule une place confirmée, sans email", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id);
    await annulerParticipant(p.id);
    const apres = await lire(p.id);
    expect(apres.statut).toBe("annule");
    expect(apres.annuleLe).toBeInstanceOf(Date);
    expect(programmerNotification).not.toHaveBeenCalled();
  });
  it("refuse d'annuler une inscription refusée", async () => {
    const e = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, e.id, { ...enAttente, statut: "refuse" });
    await expect(annulerParticipant(p.id)).rejects.toThrow(/annulée/);
  });
});

describe("listeInscriptions", () => {
  it("montre l'identité et l'âge au rendez-vous, jamais l'identifiant CLV", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { identifiant: "CLV-027" });
    const lignes = await listeInscriptions(e.id, {});
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({ prenom: "Awa", nom: "Koné", statut: "confirme", age: 30 });
    expect(lignes[0]).not.toHaveProperty("identifiant");
    expect(JSON.stringify(lignes)).not.toContain("CLV-027");
  });
  it("filtre par statut et par genre, dans l'ordre d'inscription", async () => {
    const e = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "brouillon" });
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Awa", creeLe: dans(-3) });
    await creerParticipantCloves(db, e.id, { ...enAttente, prenom: "Yao", genre: "homme", creeLe: dans(-2) });
    await creerParticipantCloves(db, e.id, { prenom: "Koffi", genre: "homme", creeLe: dans(-1) });
    await creerParticipantCloves(db, autre.id, { ...enAttente, prenom: "Ali", genre: "homme" });
    expect((await listeInscriptions(e.id, { statut: "en_attente" })).map((l) => l.prenom)).toEqual(["Awa", "Yao"]);
    expect((await listeInscriptions(e.id, { statut: "en_attente", genre: "homme" })).map((l) => l.prenom)).toEqual(["Yao"]);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-validation.test.ts -t "validerParticipant"` → FAIL (`validerParticipant` n'est pas exporté).
- [ ] **Step 3: Implémenter** les fonctions de **Produces** ; participant absent → « Cette inscription n’existe plus. » ; textes d'erreur :
  - valider : statut ≠ `en_attente` → « Seule une inscription en attente peut être validée. » ; édition non `publiee` (archivée par la publication d'une autre : la phase 2 n'y accepte aucun paiement) → « Cette édition n’est plus publiée : il n’est plus possible de valider une inscription. » ; `new Date() >= edition.selectionOuverteLe` → « La sélection a commencé : il n’est plus possible de valider une inscription. »
  - refuser : statut ≠ `en_attente` → « Seule une inscription en attente peut être refusée. »
  - annuler : statut hors `en_attente` / `valide` / `confirme` → « Cette inscription ne peut plus être annulée. »
  Mises à jour conditionnées au statut lu (`where statut = …`) ; emails après la mise à jour, dans un `try/catch` journalisé comme en Task 7. `listeInscriptions` sélectionne explicitement les colonnes de `LigneInscriptionAdmin` (jamais `select()` complet), tri par `creeLe` croissant, `age` = `ageLe(dateNaissance, edition.rendezVousLe)` ou null.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-validation.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : validation, refus et annulation des inscriptions`.

### Task 9: Statistiques du tableau de bord

**Files:**
- Create: `src/lib/cloves/statistiques.ts`
- Test: `tests/cloves-statistiques.test.ts`

**Interfaces:**
- Consumes: `editionParId`, `ErreurCloves` (Task 5).
- Produces (hors socle ; étendu en phases 2–4) :
  - `export type CompteParGenre = { femmes: number; hommes: number; total: number }`
  - `export type StatistiquesEdition = { places: CompteParGenre; confirmes: CompteParGenre; valides: CompteParGenre; enAttente: CompteParGenre; remplissage: number; matchs: number }` — `valides` = statuts `valide` + `confirme` ; `remplissage` = `Math.round(100 × confirmes.total / places.total)` ; `matchs` vaut 0 en phase 1 (emplacement : la phase 3 y met `compterMatchs(editionId)`).
  - `statistiquesEdition(editionId: number): Promise<StatistiquesEdition>`

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-statistiques.test.ts`, en-tête Task 5 (mock `@/lib/db` seulement) :

```ts
describe("statistiquesEdition", () => {
  it("compte places, payés, validés et en attente par genre ; matchs à 0 avant la phase 3", async () => {
    const e = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "brouillon" });
    const sansId = { identifiant: null } as const;
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id, { genre: "homme" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "valide" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "en_attente", genre: "homme" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "en_attente" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "refuse" });
    await creerParticipantCloves(db, e.id, { ...sansId, statut: "annule", genre: "homme" });
    await creerParticipantCloves(db, autre.id);
    expect(await statistiquesEdition(e.id)).toEqual({
      places: { femmes: 20, hommes: 20, total: 40 },
      confirmes: { femmes: 2, hommes: 1, total: 3 },
      valides: { femmes: 3, hommes: 1, total: 4 },
      enAttente: { femmes: 1, hommes: 1, total: 2 },
      remplissage: 8,
      matchs: 0,
    });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-statistiques.test.ts -t "statistiquesEdition"` → FAIL (module introuvable).
- [ ] **Step 3: Implémenter** `statistiquesEdition` : une requête `count()` groupée par (`genre`, `statut`) sur l'édition, places lues sur l'édition (absente → `ErreurCloves` « Cette édition n’existe plus. »). Fichier `import "server-only"`.
- [ ] **Step 4: Relancer** — même commande → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : compteurs du tableau de bord`.

### Task 10: Mesure d'audience hors de l'espace participant

**Files:**
- Modify: `src/lib/suivi.ts`
- Test: `tests/suivi.test.ts`

**Interfaces:**
- Produces : `estPageSuivie(pathname: string): boolean` (signature inchangée) — faux pour `/admin…`, `/cloves/espace…`, `/cloves/connexion…` (chemin égal ou suivi de `/`).

**Limite** : `estPageSuivie` empêche seulement le chargement de GTM et du pixel à l'arrivée directe sur une page non suivie ; un script déjà chargé par une page suivie reste actif pendant les navigations douces. Les liens depuis une page suivie vers ces pages sont donc des `<a>` (Global Constraints, Task 11). Ne pas modifier `src/components/google-tag-manager.tsx` ni `src/components/facebook-pixel.tsx`.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/suivi.test.ts` :

```ts
import { describe, expect, it } from "vitest";
import { estPageSuivie } from "@/lib/suivi";

describe("estPageSuivie", () => {
  it.each([
    ["/", true], ["/sorties", true], ["/cloves", true], ["/cloves/inscription", true],
    ["/cloves/espace", false], ["/cloves/espace/profils", false], ["/cloves/connexion", false],
    ["/admin", false], ["/admin/cloves", false],
  ])("%s → %s", (chemin, suivie) => expect(estPageSuivie(chemin)).toBe(suivie));
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/suivi.test.ts -t "estPageSuivie"` → FAIL sur `/cloves/espace` et `/cloves/connexion`.
- [ ] **Step 3: Implémenter** dans `src/lib/suivi.ts` une liste de préfixes non suivis (`/admin`, `/cloves/espace`, `/cloves/connexion`) ; mettre à jour le commentaire d'en-tête (il rappelle que les liens depuis une page suivie vers l'espace ou la connexion CLOVES sont des `<a>`, chargement complet).
- [ ] **Step 4: Relancer** — même commande → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : pas de pixel ni de GTM dans l'espace participant`.

### Task 11: Page publique `/cloves` et points d'entrée (accueil, Bon plan)

**Files:**
- Create: `src/app/cloves/page.tsx`, `src/components/cloves/carte-cloves.tsx`
- Modify: `src/components/sorties/sorties-accueil.tsx`, `src/app/espace-membre/bon-plan/page.tsx`

**Interfaces:**
- Consumes: `editionPubliee`, `placesRestantes`, `dateImageEdition`, `urlImageEdition` (Task 5) ; `phaseEdition` (Task 2) ; `formaterDate`, `formaterDateHeure` (`src/lib/membres.ts`) ; `formatFcfa` (`src/lib/adhesion.ts`) ; `SiteHeader`, `SiteFooter`.
- Produces : `CarteCloves({ edition, imageUrl, lienEspace }: { edition: Pick<EditionCloves, "titre" | "accroche" | "rendezVousLe" | "prixMembre" | "prixNonMembre">; imageUrl: string | null; lienEspace?: boolean })` — composant serveur (sans `"use client"`) ; `lienEspace` ajoute le lien « Mon espace CLOVES » → `/cloves/espace` (accès direct d'un membre connecté, spec 5.4), rendu en `<a href>` simple, jamais en `Link` (Global Constraints : chargement complet).

Couvert par les tests de `editionPubliee`, `placesRestantes`, l'affiche (Task 5) et `phaseEdition` (Task 2).

- [ ] **Step 1: Implémenter `src/app/cloves/page.tsx`** — `metadata` : titre « CLOVES », description « Rencontres anonymes signées CLANS aventures : des profils sans nom ni photo, des choix réciproques, puis le rendez-vous. » ; `SiteHeader fond="sombre"`, fond charbon/noir et accents or (charte de l'affiche) ; contenu sous `<Suspense>` (spinner comme `src/app/sorties/page.tsx`) dans un composant qui fait `await connection()`, lit `editionPubliee()` puis `placesRestantes`, `dateImageEdition` et `phaseEdition(edition, new Date())`. Ordre d'affichage (spec 5.10) : affiche (`<img>` avec commentaire `eslint-disable-next-line @next/next/no-img-element` comme les événements, alt « Affiche CLOVES — {titre} ») ; « Une expérience signée CLANS » ; « CLOVES » ; accroche ; `formaterDateHeure(rendezVousLe)` ; « {placesFemmes + placesHommes} participants. Des inconnus. Des affinités. Et peut-être le début d’une belle histoire. » ; si phase `inscriptions` : bouton « Tenter l’expérience » → `/cloves/inscription`, sinon « Les inscriptions sont closes pour cette édition. » ; « De {ageMin} à {ageMax} ans · Sur validation du profil » ; tarifs « Membre CLANS : {formatFcfa(prixMembre)} FCFA » et « Non-membre : {formatFcfa(prixNonMembre)} FCFA » ; places restantes « Femmes : {n} places · Hommes : {n} places » (« complet » quand 0) ; description si présente ; « Comment fonctionne CLOVES ? » : **Découvrir** « Des profils anonymes : un identifiant, un âge, des centres d’intérêt, quelques mots. Ni nom, ni photo. » · **Se choisir** « Tu choisis les profils qui te plaisent. Quand le choix est réciproque, c’est un match : vous pouvez vous écrire. » · **Se rencontrer** « Une semaine avant le rendez-vous, chacun fait son choix final. Le jour J, CLANS organise la rencontre. » ; lien « J’ai déjà un espace CLOVES » → `/cloves/connexion`, en `<a href="/cloves/connexion">` simple, **jamais en `Link`**, précédé de `{/* eslint-disable-next-line @next/next/no-html-link-for-pages -- chargement complet : GTM et le pixel ne doivent pas rester chargés, voir estPageSuivie */}`. **Ne jamais afficher `lieu`.** Sans édition publiée : « La prochaine édition de CLOVES se prépare. Reviens très vite ! »
- [ ] **Step 2: Implémenter `CarteCloves`** — image si `imageUrl`, petite mention « CLOVES · Rencontres anonymes », titre, accroche, `formaterDate(rendezVousLe)`, « Membre {prix} FCFA · Non-membre {prix} FCFA », lien « Découvrir CLOVES » → `/cloves` (`Link` : `/cloves` est suivie) ; si `lienEspace`, lien « Mon espace CLOVES » en `<a href="/cloves/espace">` simple, **jamais en `Link`**, précédé de `{/* eslint-disable-next-line @next/next/no-html-link-for-pages -- chargement complet : GTM et le pixel ne doivent pas rester chargés, voir estPageSuivie */}` (la carte est affichée sur Bon plan, page suivie).
- [ ] **Step 3: Brancher les points d'entrée** — `SortiesAccueil` : `await connection()`, lit en parallèle `sortiesPubliques()` et `editionPubliee()` ; la carte s'affiche si la phase est `inscriptions` ; la section (« Nos plans ») ne disparaît que s'il n'y a ni sortie ni carte ; carte au-dessus du carrousel, carrousel seulement s'il y a des sorties. Bon plan (`BonPlan`) : `await connection()`, `editionPubliee()` ajouté au `Promise.all` ; `CarteCloves` avec `lienEspace` au-dessus de la liste des sorties tant que la phase n'est ni `a_venir` ni `terminee` (un membre inscrit y retrouve son espace pendant toute l'aventure).
- [ ] **Step 4: Vérifier** — `npx vitest run tests/cloves-editions.test.ts` (régression), `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests` (seul avertissement attendu : les deux directives `no-html-link-for-pages` inutilisées tant que les pages de la phase 2 n'existent pas) ; puis `git grep -n -B2 -E "/cloves/(espace|connexion)" -- src/app/cloves/page.tsx src/components/cloves` → chaque occurrence est l'attribut `href` d'un `<a`, sous son commentaire, aucune dans un `Link`.
- [ ] **Step 5: Commit** (si autorisé) — `CLOVES : page publique et entrées depuis l'accueil et Bon plan`.

### Task 12: Page d'inscription `/cloves/inscription`

**Files:**
- Create: `src/app/cloves/inscription/page.tsx`, `src/app/cloves/inscription/formulaire-inscription.tsx`, `src/app/cloves/inscription/actions.ts`
- Test: `tests/cloves-inscription-action.test.ts`

**Interfaces:**
- Consumes: `demandeInscriptionSchema`, `inscrireParticipant` (Task 7) ; `ErreurCloves` ; `editionPubliee` (Task 5) ; `phaseEdition`, `INTERETS_CLOVES` (Task 2) ; `membreConnecte(): Promise<Membre | null>` (`src/lib/auth.ts`) ; `ChampDateFr({ id, name, valeur })` (`src/app/admin/(gestion)/champ-date.tsx`, saisie jj/mm/aaaa, envoie `AAAA-MM-JJ`) ; `formaterDateHeure`.
- Produces :
  - `actions.ts` (`"use server"`) : `export type EtatInscriptionCloves = { ok: true } | { ok: false; message: string } | null` ; `inscrireCloves(_etat: EtatInscriptionCloves, formulaire: FormData): Promise<EtatInscriptionCloves>` — lit `membreConnecte()`, construit l'objet (`interets` = `getAll("interets")`, `reglementAccepte` = `get("reglementAccepte") === "on"`), `safeParse` (échec → premier message), `inscrireParticipant(demande, membre)` ; `ErreurCloves` → `{ ok: false, message }`, autre erreur relancée.
  - `FormulaireInscriptionCloves({ edition, membre }: { edition: { titre: string; dateRendezVous: string; ageMin: number; ageMax: number; reglement: string }; membre: { prenom: string; nom: string; email: string; telephone: string } | null })` (`"use client"`).

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-inscription-action.test.ts`. Mocks : `@/lib/db` (patron), `@/lib/jobs`, et `@/lib/auth` en gardant le module réel (`admin.ts` l'importe) :

```ts
const base = vi.hoisted(() => ({ db: undefined as unknown, membre: null as unknown }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  membreConnecte: vi.fn(async () => base.membre),
}));
// … mocks @/lib/db et @/lib/jobs, setup ; beforeEach : viderBase + base.membre = null
const { inscrireCloves } = await import("@/app/cloves/inscription/actions");

const naissance = () => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - 30);
  return d.toISOString().slice(0, 10);
};
function formulaire(valeurs: Record<string, string> = {}, interets = ["Nature", "Musique", "Danse"]) {
  const f = new FormData();
  const champs = { prenom: "Awa", nom: "Koné", email: "awa@example.com", telephone: "07 07 07 07 07", dateNaissance: naissance(),
    genre: "femme", presentation: "J’aime la randonnée et la salsa.", reglementAccepte: "on", ...valeurs };
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  for (const interet of interets) f.append("interets", interet);
  return f;
}

describe("inscrireCloves", () => {
  it("un non-membre envoie le formulaire : demande en attente", async () => {
    await creerEditionCloves(db);
    expect(await inscrireCloves(null, formulaire())).toEqual({ ok: true });
    const [p] = await db.select().from(clovesParticipants);
    expect(p).toMatchObject({ statut: "en_attente", email: "awa@example.com", interets: ["Nature", "Musique", "Danse"] });
  });
  it("un membre connecté : la fiche fait foi, pas les champs envoyés", async () => {
    await creerEditionCloves(db);
    const membre = await creerMembre(db, { prenom: "Yao", nom: "Kouassi" });
    base.membre = membre;
    expect(await inscrireCloves(null, formulaire({ prenom: "Faux", email: "faux@example.com", genre: "homme" }))).toEqual({ ok: true });
    const [p] = await db.select().from(clovesParticipants);
    expect(p).toMatchObject({ membreId: membre.id, prenom: "Yao", email: membre.email });
  });
  it("renvoie le premier message d'un formulaire invalide", async () => {
    await creerEditionCloves(db);
    expect(await inscrireCloves(null, formulaire({}, ["Nature", "Musique"]))).toEqual({ ok: false, message: "Choisis entre 3 et 5 centres d’intérêt." });
  });
  it("renvoie le message d'une erreur métier", async () => {
    expect(await inscrireCloves(null, formulaire())).toEqual({ ok: false, message: "Les inscriptions à CLOVES sont fermées." });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-inscription-action.test.ts -t "inscrireCloves"` → FAIL (module `@/app/cloves/inscription/actions` introuvable).
- [ ] **Step 3: Implémenter** `actions.ts` (**Produces**), puis :
  - `page.tsx` — `metadata` titre « Inscription CLOVES » ; `SiteHeader variant="retour" fond="sombre"` ; sous `<Suspense>` : `await connection()`, `editionPubliee()` et `membreConnecte()` en parallèle ; phase ≠ `inscriptions` → « Les inscriptions à CLOVES sont fermées pour le moment. » + lien « Retour à CLOVES » (`/cloves`) ; sinon `FormulaireInscriptionCloves` avec `dateRendezVous = formaterDateHeure(rendezVousLe)` et, pour un membre, **seulement** `{ prenom, nom, email, telephone }` (jamais l'objet `Membre` : il contient l'empreinte du mot de passe).
  - `formulaire-inscription.tsx` — `useActionState(inscrireCloves, null)` ; titre « Tenter l’expérience » et sous-titre « CLOVES · {titre} — {dateRendezVous} » ; membre : encadré « Tu t’inscris en tant que membre CLANS : {prenom} {nom} · {email} », sans champs d'identité ; non-membre : champs `prenom`, `nom`, `email`, `telephone` (« Téléphone WhatsApp ») et lien « Déjà membre ? Connecte-toi d’abord » → `/connexion` ; `ChampDateFr` `name="dateNaissance"` (« Date de naissance », aide « De {ageMin} à {ageMax} ans le jour du rendez-vous. ») ; radios `genre` « Je suis » : Femme / Homme, aide « CLOVES réunit des femmes et des hommes : tu découvriras les profils de l’autre genre. » ; cases `interets` (les 12 de `INTERETS_CLOVES`), aide « Choisis de 3 à 5 centres d’intérêt. » ; `textarea` `presentation` `maxLength={300}` avec compteur « n / 300 », aide « Quelques mots sur toi, sans nom, numéro, email, lien ni pseudo : ton profil reste anonyme. » ; règlement de l'édition dans un cadre défilant + case `reglementAccepte` « J’ai lu et j’accepte le règlement de CLOVES. » ; bouton « Envoyer ma demande » (attente pendant l'envoi) ; erreur sous le formulaire ; succès : le formulaire laisse place à « Demande envoyée ! L’équipe CLOVES étudie ton profil. Tu recevras un email dès qu’il sera validé, avec le lien pour régler ta participation. »
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-inscription-action.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : formulaire d'inscription`.

### Task 13: Admin — gestion des éditions

**Files:**
- Create: `src/app/admin/(gestion)/cloves/actions.ts`, `src/app/admin/(gestion)/cloves/navigation-cloves.tsx`, `src/app/admin/(gestion)/cloves/editions/champs-edition.tsx`, `src/app/admin/(gestion)/cloves/editions/page.tsx`, `src/app/admin/(gestion)/cloves/editions/nouveau/page.tsx`, `src/app/admin/(gestion)/cloves/editions/[id]/page.tsx`
- Test: `tests/cloves-admin-editions.test.ts`

**Interfaces:**
- Consumes: `creerEdition`, `modifierEdition`, `publierEdition`, `editionParId`, `listeEditions`, `enregistrerImageEdition`, `dateImageEdition`, `urlImageEdition`, `ErreurCloves` (Task 5) ; `DATES_EDITION`, `LIBELLES_PHASE`, `phaseEdition` (Task 2) ; `verifierAdmin()` (`src/lib/admin.ts`) ; `lireImageEnvoyee(fichier: FormDataEntryValue | null)`, `ErreurImage` (`src/lib/images.ts`) ; `type EtatAction` (`src/app/admin/(gestion)/actions.ts`) ; `FormulaireAdmin`, `BoutonEnvoi` (`formulaire.tsx`) ; `Carte`, `Champ`, `ChargementPage`, `EnTete`, `Pastille`, `Vide`, `champClasses` (`ui.tsx`) ; `ChampDateHeureFr` (`champ-date.tsx`) ; `ChampFichier` (`src/components/champ-fichier.tsx`) ; `MONTANT_MINIMUM`.
- Produces :
  - `cloves/actions.ts` (`"use server"`) : `actionCreerEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (redirige vers `/admin/cloves/editions/{id}`), `actionModifierEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (« Édition enregistrée. »), `actionPublierEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (« Édition publiée : elle apparaît sur /cloves. »). Un utilitaire privé (même rôle que `executer` de `../actions.ts`, qui n'est pas exporté) vérifie les droits, valide, exécute, appelle `refresh()` et transforme `ErreurCloves` / `ErreurImage` en `{ ok: false, message }`. Les actions des participants s'y ajoutent en Task 15.
  - `NavigationCloves({ actif, editionId }: { actif: "tableau" | "editions" | "inscriptions"; editionId: number | null })` — rubriques aux noms de la spec 5.8 : « Tableau de bord » (`/admin/cloves?edition=…`), « Gestion des éditions » (`/admin/cloves/editions`), « Inscriptions et validations » (`/admin/cloves/inscriptions?edition=…`) ; les phases suivantes étendent l'union et la liste (la phase 2 repère ce fichier par le texte « Inscriptions et validations »).
  - `ChampsEdition({ edition, imageUrl, maintenant }: { edition?: EditionCloves; imageUrl?: string | null; maintenant?: Date })`.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-admin-editions.test.ts`. Mocks : `@/lib/db` (patron), `vi.mock("@/lib/admin", async (original) => ({ ...(await original<typeof import("@/lib/admin")>()), verifierAdmin: vi.fn(async () => ({ id: "admin" })) }))`, `vi.mock("next/cache", () => ({ refresh: vi.fn() }))` ; import dynamique `actionModifierEditionCloves`.

```ts
/** Valeur d'un champ date du formulaire (heure d'Abidjan = UTC), comme ChampsEdition. */
const champ = (d: Date) => d.toISOString().slice(0, 16);
function formulaire(e: EditionCloves, valeurs: Record<string, string> = {}) {
  const f = new FormData();
  const champs = {
    id: String(e.id), titre: e.titre, accroche: e.accroche, description: e.description ?? "", lieu: e.lieu ?? "",
    rendezVousLe: champ(e.rendezVousLe), finLe: champ(new Date(e.rendezVousLe.getTime() + 6 * 3_600_000)),
    inscriptionsFermeesLe: champ(e.inscriptionsFermeesLe), selectionOuverteLe: champ(e.selectionOuverteLe),
    matchsRevelesLe: champ(e.matchsRevelesLe), choixFinalOuvertLe: champ(e.choixFinalOuvertLe),
    choixFinalFermeLe: champ(e.choixFinalFermeLe), placesFemmes: String(e.placesFemmes), placesHommes: String(e.placesHommes),
    ageMin: String(e.ageMin), ageMax: String(e.ageMax), prixMembre: String(e.prixMembre),
    prixNonMembre: String(e.prixNonMembre), selectionsMax: String(e.selectionsMax), reglement: e.reglement, ...valeurs,
  };
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
}

describe("actionModifierEditionCloves", () => {
  it("enregistre le formulaire renvoyé tel quel après la fin des inscriptions (Review Focus 5)", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 2 * 86_400_000 - 17_000) });
    expect(await actionModifierEditionCloves(null, formulaire(e, { titre: "Édition février 2027 — complet" })))
      .toEqual({ ok: true, message: "Édition enregistrée." });
    const [apres] = await db.select().from(clovesEditions).where(eq(clovesEditions.id, e.id));
    expect(apres.titre).toBe("Édition février 2027 — complet");
  });
  it("affiche l'erreur métier quand une date passée est changée", async () => {
    const e = await creerEditionCloves(db, { inscriptionsFermeesLe: new Date(Date.now() - 2 * 86_400_000) });
    const etat = await actionModifierEditionCloves(null, formulaire(e, { inscriptionsFermeesLe: champ(new Date(Date.now() - 3_600_000)) }));
    expect(etat).toMatchObject({ ok: false, message: expect.stringMatching(/déjà passée/) });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-admin-editions.test.ts -t "actionModifierEditionCloves"` → FAIL (module `@/app/admin/(gestion)/cloves/actions` introuvable).
- [ ] **Step 3: Implémenter** :
  - `actions.ts` — schéma zod du formulaire, messages en français : `titre` (≤ 120, « Indique le titre de l’édition. »), `accroche` (≤ 200, « Indique l’accroche. »), `description` et `lieu` facultatifs (vide → null), les 7 dates de `DATES_EDITION` requises au format `AAAA-MM-JJTHH:MM` → `new Date(\`${v}:00Z\`)` (« Indique la date et l’heure : {libellé}. », comme `schemaEvenement`), `placesFemmes` / `placesHommes` entiers 1–500, `ageMin` / `ageMax` / `prixMembre` / `prixNonMembre` entiers, `selectionsMax` entier 1–20, `reglement` (≤ 20 000, « Rédige le règlement de l’édition. »). Création : affiche lue par `lireImageEnvoyee(formulaire.get("image"))` **avant** `creerEdition`, puis `enregistrerImageEdition`, puis `redirect`. Modification : même ordre que `actionModifierEvenement`. Publication : `{ id }`.
  - `navigation-cloves.tsx` — composant serveur, onglets en pastilles (actif `bg-terre/35`, autres `text-sable`).
  - `champs-edition.tsx` — grille comme `champs-evenement.tsx` ; valeurs par défaut à la création : titre (exemple « Édition février 2027 »), accroche « Là où les belles histoires commencent. », 20 / 20 places, 25 / 45 ans, 5 sélections ; une date `d` de `DATES_EDITION` est **figée** si `edition && maintenant && edition[d.champ] <= maintenant` : texte « {formaterDateHeure(date)} — passée, non modifiable » + `<input type="hidden" name={d.champ} value={date.toISOString().slice(0, 16)}>`, sinon `ChampDateHeureFr` ; aide sous « Fermeture du choix final » : « Conseil : 7 jours avant le rendez-vous. » ; aide sous « Lieu » : « Affiché seulement aux participants confirmés. » ; prix : « Au moins {MONTANT_MINIMUM} FCFA ; le prix non-membre est le plus élevé. » ; `ChampFichier` `name="image"` (« Affiche (image) » / « Remplacer l’affiche ») ; `textarea` `reglement` (« Règlement, affiché à l’inscription »).
  - `editions/page.tsx` — `EnTete` « CLOVES — éditions », `NavigationCloves actif="editions"`, lien « Nouvelle édition » ; liste (`listeEditions()`) : titre, `Pastille` statut (« Publiée » / « Brouillon » / « Archivée »), `formaterDateHeure(rendezVousLe)`, « {placesFemmes} femmes · {placesHommes} hommes », prix membre / non-membre ; chaque ligne → `/admin/cloves/editions/{id}` ; vide : « Aucune édition CLOVES : crée la première. »
  - `editions/nouveau/page.tsx` — `FormulaireAdmin action={actionCreerEditionCloves}` + `ChampsEdition` + « Créer l’édition ».
  - `editions/[id]/page.tsx` — sous `<Suspense>` : `await connection()`, `editionParId` (absente → `notFound()`), affiche ; en-tête avec statut et `LIBELLES_PHASE[phaseEdition(edition, maintenant)]` ; formulaire de modification (`ChampsEdition` avec `maintenant`) ; si non publiée, `FormulaireAdmin` « Publier cette édition » avec `confirmation="Publier cette édition ? L’édition publiée actuelle sera archivée."`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-admin-editions.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : gestion des éditions dans l'admin`.

### Task 14: Admin — menu et tableau de bord `/admin/cloves`

**Files:**
- Create: `src/app/admin/(gestion)/cloves/page.tsx`, `src/app/admin/(gestion)/cloves/selecteur-edition.tsx`
- Modify: `src/app/admin/(gestion)/admin-shell.tsx`

**Interfaces:**
- Consumes: `listeEditions`, `editionChoisie` (Task 5) ; `statistiquesEdition` (Task 9) ; `phaseEdition`, `LIBELLES_PHASE`, `DATES_EDITION` (Task 2) ; `NavigationCloves` (Task 13) ; `ui.tsx`.
- Produces : `SelecteurEdition({ editions, editionId, chemin }: { editions: { id: number; titre: string; statut: EditionCloves["statut"] }[]; editionId: number; chemin: "/admin/cloves" | "/admin/cloves/inscriptions" })` (`"use client"`) — `<select>` dont le changement fait `router.push(\`${chemin}?edition=${id}\`)` (`useRouter` de `next/navigation`).

Couvert par les tests de `statistiquesEdition` (Task 9) et `editionChoisie` (Task 5).

- [ ] **Step 1: Menu** — dans `RUBRIQUES` de `admin-shell.tsx`, après « Événements » : `{ label: "CLOVES", Icone: Heart, href: "/admin/cloves" }` (`Heart` de `lucide-react`) ; admin et super admin.
- [ ] **Step 2: Tableau de bord** — `page.tsx` : sous `<Suspense fallback={<ChargementPage />}>`, `await exigerAdmin()` en premier (une navigation ne rend pas de nouveau la mise en page : sans cette ligne, la page se lit sans session), `await connection()`, `searchParams`, `listeEditions()`, `editionChoisie(editions, parametres.edition)` ; aucune édition → `Vide` « Aucune édition CLOVES : crée la première. » + lien `/admin/cloves/editions/nouveau` ; sinon `EnTete` « CLOVES », `SelecteurEdition` (`chemin="/admin/cloves"`), `NavigationCloves actif="tableau"`, phase `LIBELLES_PHASE[phaseEdition(edition, new Date())]` (seulement si l'édition est publiée : hors publication, elle vaut toujours « Bientôt » et la pastille de statut suffit) et les dates de `DATES_EDITION`, puis les tuiles de `statistiquesEdition(edition.id)` : « Inscriptions payées » `{confirmes.total} / {places.total}`, « Femmes » `{confirmes.femmes} / {places.femmes}`, « Hommes » `{confirmes.hommes} / {places.hommes}`, « Profils validés » `{valides.total}`, « En attente de validation » `{enAttente.total}`, « Matchs générés » `{matchs}` avec « Compteur seulement : le matching est automatique. », barre « Remplissage » à `{remplissage} %`.
- [ ] **Step 3: Vérifier** — `npx vitest run tests/cloves-statistiques.test.ts tests/cloves-editions.test.ts` (régression), `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 4: Commit** (si autorisé) — `CLOVES : tableau de bord de l'admin`.

### Task 15: Admin — inscriptions et validations

**Files:**
- Create: `src/app/admin/(gestion)/cloves/inscriptions/page.tsx`
- Modify: `src/app/admin/(gestion)/cloves/actions.ts`

**Interfaces:**
- Consumes: `listeInscriptions`, `validerParticipant`, `refuserParticipant`, `annulerParticipant`, `LigneInscriptionAdmin` (Task 8) ; `statistiquesEdition` (Task 9) ; `listeEditions`, `editionChoisie` (Task 5) ; `SelecteurEdition` (Task 14) ; `NavigationCloves` (Task 13) ; `genreCloves.enumValues`, `statutParticipantCloves.enumValues` (Task 1).
- Produces (dans `cloves/actions.ts`) : `actionValiderParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (`{ participantId }`, « Inscription validée : l’email « Régler ma participation » est parti. »), `actionRefuserParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (`{ participantId, motif? }`, motif facultatif ≤ 500, « Inscription refusée. »), `actionAnnulerParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (`{ participantId }`, « Inscription annulée. ») ; `participantId` validé par `z.uuid()`.

Couvert par `tests/cloves-validation.test.ts` (Task 8).

- [ ] **Step 1: Actions** — ajouter les trois actions à `cloves/actions.ts` avec l'utilitaire privé de Task 13.
- [ ] **Step 2: Page** — sous `<Suspense>` : `await exigerAdmin()` en premier, comme le tableau de bord (Task 14) — la page montre les identités ; ajouter le cas « sans session » à `tests/cloves-admin-pages.test.ts` —, `searchParams` (`edition`, `statut`, `genre` ; `statut` / `genre` retenus seulement s'ils figurent dans les `enumValues`), `editionChoisie`, `listeInscriptions(edition.id, filtre)`, `statistiquesEdition(edition.id)`. Affiche : `EnTete` « CLOVES — inscriptions », `SelecteurEdition` (`chemin="/admin/cloves/inscriptions"`), `NavigationCloves actif="inscriptions"`, compteurs pour équilibrer l'édition « Validées : {valides.femmes} femmes · {valides.hommes} hommes — À valider : {enAttente.femmes} femmes · {enAttente.hommes} hommes — Payées : {confirmes.femmes} / {places.femmes} femmes · {confirmes.hommes} / {places.hommes} hommes » ; filtres en formulaire GET (`edition` caché ; Statut : Tous, À valider, Validé · à payer, Confirmé (payé), Refusé, Exclu, Annulé ; Genre : Tous, Femmes, Hommes ; bouton « Filtrer ») ; une carte par ligne : prénom nom, « Membre » / « Non-membre », email, téléphone, âge au rendez-vous, genre, intérêts, présentation, statut, date d'inscription (`formaterDateHeure(creeLe)`), motif de refus ; actions : si `en_attente`, « Valider » et « Refuser » (champ « Motif (facultatif, envoyé à la personne) ») ; si `en_attente` / `valide` / `confirme`, « Annuler » avec `confirmation="Annuler cette inscription ? Une place payée se rembourse à la main."`. Liste vide : « Aucune inscription pour ces critères. » **Aucun identifiant CLV** sur cette page.
- [ ] **Step 3: Vérifier** — `npx vitest run tests/cloves-validation.test.ts` (régression), `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 4: Commit** (si autorisé) — `CLOVES : inscriptions et validations dans l'admin`.
