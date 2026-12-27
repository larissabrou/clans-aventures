# CLOVES phase 3 — profils anonymes, sélection, matchs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pendant la période de sélection, chaque participant confirmé découvre les profils anonymes de l'autre genre et en choisit jusqu'à 5 d'un cœur ; à `matchsRevelesLe`, les choix réciproques deviennent des matchs dans l'onglet Matchs, et l'admin n'en voit que des compteurs.

**Architecture:** `src/lib/cloves/profils.ts` (vue anonyme des profils, bascule d'une sélection sous verrou du participant) et `src/lib/cloves/matchs.ts` (matchs calculés à la lecture à partir des sélections réciproques, jamais stockés). Les onglets Profils et Matchs de `/cloves/espace` ne lisent que ces vues anonymes ; le cœur passe par une Server Function. La tâche périodique `avancerEditionsCloves` gagne les emails `cloves-phase` (sélection, matchs) ; l'admin gagne « Profils et préférences » (statistiques agrégées) et « Matching et sélections » (compteurs).

**Tech Stack:** Next.js 16.4 (App Router, `cacheComponents`), React 19, Drizzle ORM + PostgreSQL, pg-boss, Tailwind 4, lucide-react ; tests Vitest + PGlite.

**Spec:** docs/superpowers/specs/2026-12-25-cloves-design.md (et le socle docs/superpowers/plans/2026-12-25-cloves-00-socle.md) — sections utiles : 2 (anti-buts), 5.5 « Profils » et « Matchs », 5.6, 5.7, 5.8 (tableau de bord, profils, matching), 5.9.

## Global Constraints

Toutes les contraintes du socle s'appliquent (Suspense, `await connection()` avant `new Date()` dans une page, français et tutoiement, patron de tests, `tsc` + `eslint` avant chaque fin de tâche, commits seulement sur autorisation, anonymat). Propres à cette phase :

- **Aucune migration** : `cloves_selections`, `cloves_blocages`, `cloves_messages` existent depuis `0017_cloves`. Pages nouvelles : `npx next typegen` avant `npx tsc --noEmit -p .`.
- **Profil compatible** : même édition, « de l'autre genre » (`genreOppose`), « confirmés, non exclus » (statut `confirme`), jamais soi-même. Celui qui regarde ou choisit doit lui-même être `confirme`.
- **Vue anonyme** : « identifiant, âge, intérêts, présentation ». Âge = `ageLe(dateNaissance, edition.rendezVousLe)` (comme l'inscription et l'admin). Colonnes lues une à une (jamais `select()` complet de `clovesParticipants` pour un autre participant) ; jamais `id`, prénom, nom, email, téléphone, `membreId`.
- **Ordre des profils** « mélangé de façon stable par participant » : tri SQL sur `md5(<id de celui qui regarde> || <id du profil>)`.
- **Sélection** : « unique par paire orientée, limitée au maximum de l'édition » (`selectionsMax`, 5 par défaut), « seulement pendant la phase sélection » (`phaseEdition(…) === "selection"`), « seulement vers un profil compatible ». « Après `matchs_reveles_le`, les sélections sont figées (lecture seule) » ; les profils restent lisibles à partir de `selectionOuverteLe`. Une sélection vers un profil devenu non `confirme` ne compte plus (ni total, ni limite).
- **Match** = « sélection réciproque entre deux participants confirmés non exclus. Calculé à la lecture (pas de table de matchs) », visible « à partir de `matchs_reveles_le` » (`maintenant >= matchsRevelesLe`). « Personne ne voit qui l'a choisi sans réciprocité » : `selectionne` ne reflète que ses propres choix ; aucune fonction ni page n'expose une sélection reçue.
- **Admin** : « aucune action admin ne crée, modifie ou supprime une sélection, un match » ; « Profils et préférences : statistiques agrégées (âges, intérêts, genres) — jamais les sélections » ; « Matching et sélections : compteurs seulement (sélections faites, matchs, participants sans match) et la mention « le matching est automatique » » ; tableau de bord : « matchs générés (compteur seulement) ».
- **Emails de phase** (« ouverture de la sélection · matchs révélés ») : « partent une seule fois par édition, via une tâche pg-boss périodique (toutes les 15 min) qui note ce qui a été envoyé » ; destinataires : participants `confirme` ; bouton `${urlSite()}/cloves/espace` ; un email dont la phase est passée n'est plus envoyé.
- **Conversation** : chaque carte Matchs pointe vers `/cloves/espace/matchs/{identifiant}`, page créée en phase 4 ; la phase 4 doit être en ligne avant le `matchsRevelesLe` de l'édition.
- Réutiliser ce que les phases 1 et 2 fournissent hors socle : `editionChoisie` (`editions.ts`), `CompteParGenre` / `StatistiquesEdition` / `statistiquesEdition` (`statistiques.ts`), `NavigationCloves` / `SelecteurEdition` (admin), `OngletsCloves` et `src/app/cloves/espace/actions.ts` (espace), `TacheCloves` / `TACHES_CLOVES` / `annulerNonPayes` (`taches.ts`).

## Review Focus

1. Profil choisi puis annulé ou exclu pendant la sélection → son cœur ne compte plus : le compteur redescend et un autre choix reste possible (pas de « 5 / 5 » bloqué par un cœur invisible). Épinglé : Task 2, « un choix vers un profil devenu indisponible ne compte plus dans la limite ».
2. Deuxième édition : `CLV-500` existe aussi dans l'édition archivée → le cœur vise seulement le `CLV-500` de l'édition du participant ; un identifiant présent seulement ailleurs est refusé. Épinglé : Task 2, « même identifiant dans une autre édition : seul le profil de mon édition compte ».
3. Tâche périodique arrêtée, ou phase 3 mise en ligne, après `matchsRevelesLe` → pas d'email « la sélection est ouverte » périmé ; seul « les matchs sont révélés » part. Épinglé : Task 4, « en retard après la révélation des matchs : pas d'e-mail de sélection périmé ».
4. Participant exclu qui revient par sa session membre (fermer ses sessions CLOVES ne la ferme pas), ou dont la page était ouverte avant l'exclusion → aucun profil, aucun match, cœur refusé. Épinglé : Task 1 « participant exclu : aucun profil », Task 2 « statut relu en base : exclu après l'ouverture de la page, choix refusé », Task 3 « participant exclu : aucun match ».
5. Deux onglets ouverts à 4 / 5, deux cœurs cliqués presque ensemble → jamais 6 sélections. Épinglé : Task 2, « deux choix simultanés à 4 / 5 : un seul passe ».

---

### Task 1: Profils anonymes visibles

**Files:**
- Create: `src/lib/cloves/profils.ts`
- Test: `tests/cloves-profils.test.ts`

**Interfaces:**
- Consumes (socle) : tables `clovesEditions`, `clovesParticipants`, `clovesSelections` ; `type EditionCloves` (`editions.ts`) ; `type ParticipantCloves` (`participants.ts`) ; `type ParticipantConnecte = ParticipantCloves & { edition: EditionCloves }` (`sessions.ts`, `import type` seulement) ; `ageLe(dateNaissance: string, date: Date): number`, `genreOppose(genre: GenreCloves): GenreCloves` (`regles.ts`) ; `type StatutParticipant` (`schema.ts`, phase 1) ; fabriques `creerEditionCloves(db, valeurs?)`, `creerParticipantCloves(db, editionId, valeurs?)` (femme confirmée de 30 ans par défaut).
- Produces (socle) :
  - `type ProfilAnonyme = { identifiant: string; age: number; interets: string[]; presentation: string | null; selectionne: boolean }`
  - `profilsVisibles(p: ParticipantConnecte): Promise<ProfilAnonyme[]>` — `[]` si `p.statut !== "confirme"` ou `new Date() < p.edition.selectionOuverteLe` ; sinon les profils compatibles, `selectionne` = p a choisi ce profil.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-profils.test.ts`, en-tête du patron `tests/sorties-confirmation.test.ts` (`base` `vi.hoisted`, `vi.mock("@/lib/db")`, `creerBaseDeTest` dans `beforeAll`), sans autre mock ; import dynamique `profilsVisibles` de `@/lib/cloves/profils` (la Task 2 ajoute `basculerSelection`). Aides, recopiées dans `tests/cloves-matchs.test.ts` (Task 3) :

```ts
const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const AVANT_SELECTION = { inscriptionsFermeesLe: dans(20), selectionOuverteLe: dans(25), matchsRevelesLe: dans(35),
  choixFinalOuvertLe: dans(40), choixFinalFermeLe: dans(43), rendezVousLe: dans(50) };
const EN_SELECTION = { inscriptionsFermeesLe: dans(-10), selectionOuverteLe: dans(-1), matchsRevelesLe: dans(10),
  choixFinalOuvertLe: dans(15), choixFinalFermeLe: dans(18), rendezVousLe: dans(25) };
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-10), matchsRevelesLe: dans(-1),
  choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15) };

let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  edition = await creerEditionCloves(db, EN_SELECTION);
});
async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
}
type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
const femme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, valeurs);
const homme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, { genre: "homme", ...valeurs });
async function hommes(n: number) {
  const liste: ParticipantCloves[] = [];
  for (let i = 0; i < n; i += 1) liste.push(await homme());
  return liste;
}
const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: auteur.editionId, auteurId: auteur.id, cibleId: cible.id });
const changerStatut = (p: ParticipantCloves, statut: StatutParticipant) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
```

```ts
describe("profilsVisibles", () => {
  it("profils confirmés de l'autre genre de mon édition, en vue anonyme", async () => {
    const moi = await femme();
    const lui = await homme({ prenom: "Yao", nom: "Kouassi", interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche." });
    await femme();
    await homme({ statut: "exclu" });
    await homme({ statut: "annule" });
    await homme({ statut: "valide", identifiant: null });
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { genre: "homme" });
    const profils = await profilsVisibles(connecte(moi));
    expect(profils).toEqual([{ identifiant: lui.identifiant, age: 30, interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche.", selectionne: false }]);
    for (const valeur of [lui.id, "Yao", "Kouassi", lui.email, lui.telephone]) {
      expect(JSON.stringify(profils)).not.toContain(valeur);
    }
  });
  it("selectionne ne reflète que mes propres choix", async () => {
    const moi = await femme();
    const [choisi, quiMeChoisit] = await hommes(2);
    await choisir(moi, choisi);
    await choisir(quiMeChoisit, moi);
    const etat = Object.fromEntries((await profilsVisibles(connecte(moi))).map((p) => [p.identifiant, p.selectionne]));
    expect(etat).toEqual({ [choisi.identifiant!]: true, [quiMeChoisit.identifiant!]: false });
  });
  it("avant l'ouverture de la sélection : aucun profil", async () => {
    await changerEdition(AVANT_SELECTION);
    const moi = await femme();
    await homme();
    expect(await profilsVisibles(connecte(moi))).toEqual([]);
  });
  it("après la révélation des matchs : toujours lisibles", async () => {
    await changerEdition(EN_ECHANGES);
    const moi = await femme();
    await homme();
    expect(await profilsVisibles(connecte(moi))).toHaveLength(1);
  });
  it.each(["valide", "exclu", "annule"] as const)("participant %s : aucun profil (Review Focus 4)", async (statut) => {
    const moi = await femme({ statut });
    await homme();
    expect(await profilsVisibles(connecte(moi))).toEqual([]);
  });
  it("ordre mélangé, stable pour un participant, propre à chacun", async () => {
    const [a, b] = [await femme(), await femme()];
    await hommes(10);
    const ordre = async (p: ParticipantCloves) => (await profilsVisibles(connecte(p))).map((profil) => profil.identifiant);
    expect(await ordre(a)).toEqual(await ordre(a));
    expect(await ordre(a)).not.toEqual(await ordre(b));
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-profils.test.ts -t "profilsVisibles"` → FAIL (module `@/lib/cloves/profils` introuvable).
- [ ] **Step 3: Implémenter** `profilsVisibles` dans `src/lib/cloves/profils.ts` (`import "server-only"`) : une requête sur `clovesParticipants` (édition de p, `genreOppose(p.genre)`, `confirme`, `id ≠ p.id`, `identifiant` et `dateNaissance` non nuls) qui ne lit que `identifiant`, `dateNaissance`, `interets`, `presentation` et `selectionne` (`exists` sur `clovesSelections` auteur p → ce profil), triée par `md5(p.id || id)` ; `age` calculé ensuite par `ageLe`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-profils.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (seulement si l'utilisatrice l'a autorisé pour cette exécution) — `CLOVES : profils anonymes visibles`.

### Task 2: Sélection d'un profil (cœur)

**Files:**
- Modify: `src/lib/cloves/profils.ts`
- Test: `tests/cloves-profils.test.ts`

**Interfaces:**
- Consumes : Task 1 ; `ErreurCloves` (`editions.ts`) ; `phaseEdition(edition: CalendrierEdition, maintenant: Date): Phase` (`regles.ts`).
- Produces (socle) : `basculerSelection(p: ParticipantConnecte, identifiantCible: string): Promise<{ selectionne: boolean; total: number }>` — ajoute la sélection p → profil si elle n'existe pas, la retire sinon ; `total` = sélections de p vers des participants encore `confirme`. Erreurs (`ErreurCloves`), contrôlées dans cet ordre :
  1. `phaseEdition(p.edition, new Date()) !== "selection"` → « La sélection des profils n’est pas ouverte en ce moment. »
  2. statut de p **relu en base** ≠ `confirme` → « Ta participation doit être confirmée pour choisir des profils. »
  3. aucun profil compatible (règle de la Task 1) de cet `identifiant` dans `p.editionId` → « Ce profil n’est plus disponible. »
  4. ajout alors que `total >= p.edition.selectionsMax` → « Limite atteinte ({selectionsMax} / {selectionsMax}) : retire un cœur pour en choisir un autre. »

- [ ] **Step 1: Écrire les tests qui échouent** — à la suite de `tests/cloves-profils.test.ts` (import dynamique `basculerSelection` ajouté) :

```ts
describe("basculerSelection", () => {
  const choixDe = (p: ParticipantCloves) => db.select().from(clovesSelections).where(eq(clovesSelections.auteurId, p.id));
  const coeur = (p: ParticipantCloves, cible: ParticipantCloves | string) =>
    basculerSelection(connecte(p), typeof cible === "string" ? cible : cible.identifiant!);

  it("choisit puis retire un profil compatible", async () => {
    const [moi, lui] = [await femme(), await homme()];
    expect(await coeur(moi, lui)).toEqual({ selectionne: true, total: 1 });
    expect(await choixDe(moi)).toMatchObject([{ editionId: edition.id, cibleId: lui.id }]);
    expect(await coeur(moi, lui)).toEqual({ selectionne: false, total: 0 });
    expect(await choixDe(moi)).toEqual([]);
  });
  it("au plus 5 choix : le sixième est refusé, de nouveau possible après un retrait", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    for (const h of liste.slice(0, 5)) await coeur(moi, h);
    await expect(coeur(moi, liste[5])).rejects.toThrow("Limite atteinte (5 / 5) : retire un cœur pour en choisir un autre.");
    await coeur(moi, liste[0]);
    expect(await coeur(moi, liste[5])).toEqual({ selectionne: true, total: 5 });
  });
  it("la limite est celle de l'édition", async () => {
    await changerEdition({ selectionsMax: 1 });
    const moi = await femme();
    const [a, b] = await hommes(2);
    await coeur(moi, a);
    await expect(coeur(moi, b)).rejects.toThrow("Limite atteinte (1 / 1)");
  });
  it.each([["avant l'ouverture", AVANT_SELECTION], ["après la révélation des matchs", EN_ECHANGES]])(
    "%s : refusé, les choix restent figés", async (_, calendrier) => {
      const [moi, lui, autre] = [await femme(), await homme(), await homme()];
      await choisir(moi, lui);
      await changerEdition(calendrier);
      for (const cible of [lui, autre]) {
        await expect(coeur(moi, cible)).rejects.toThrow("La sélection des profils n’est pas ouverte en ce moment.");
      }
      expect(await choixDe(moi)).toHaveLength(1);
    });
  it("profil incompatible ou indisponible : refusé", async () => {
    const moi = await femme();
    for (const cible of [await femme(), await homme({ statut: "exclu" }), await homme({ statut: "valide" }), moi, "CLV-998"]) {
      await expect(coeur(moi, cible)).rejects.toThrow("Ce profil n’est plus disponible.");
    }
    expect(await choixDe(moi)).toEqual([]);
  });
  it("même identifiant dans une autre édition : seul le profil de mon édition compte (Review Focus 2)", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { genre: "homme", identifiant: "CLV-500" });
    const moi = await femme();
    await expect(coeur(moi, "CLV-500")).rejects.toThrow("Ce profil n’est plus disponible.");
    const ici = await homme({ identifiant: "CLV-500" });
    await coeur(moi, "CLV-500");
    expect((await choixDe(moi)).map((c) => c.cibleId)).toEqual([ici.id]);
  });
  it("statut relu en base : exclu après l'ouverture de la page, choix refusé (Review Focus 4)", async () => {
    const [moi, lui] = [await femme(), await homme()];
    const session = connecte(moi);
    await changerStatut(moi, "exclu");
    await expect(basculerSelection(session, lui.identifiant!))
      .rejects.toThrow("Ta participation doit être confirmée pour choisir des profils.");
  });
  it("un choix vers un profil devenu indisponible ne compte plus dans la limite (Review Focus 1)", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    for (const h of liste.slice(0, 5)) await coeur(moi, h);
    await changerStatut(liste[0], "annule");
    expect(await coeur(moi, liste[5])).toEqual({ selectionne: true, total: 5 });
    expect((await profilsVisibles(connecte(moi))).filter((p) => p.selectionne)).toHaveLength(5);
  });
  it("deux choix simultanés à 4 / 5 : un seul passe (Review Focus 5)", async () => {
    const moi = await femme();
    const liste = await hommes(6);
    for (const h of liste.slice(0, 4)) await coeur(moi, h);
    const resultats = await Promise.allSettled([coeur(moi, liste[4]), coeur(moi, liste[5])]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await choixDe(moi)).toHaveLength(5);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-profils.test.ts -t "basculerSelection"` → FAIL (`basculerSelection` n'est pas une fonction).
- [ ] **Step 3: Implémenter** `basculerSelection` dans `profils.ts` : contrôle 1 sur `p.edition`, puis `db.transaction` où **toutes** les requêtes passent par `tx` (sous PGlite, une requête `db` lancée pendant une transaction attend sans fin) : relecture de p `for("update")` (sérialise les clics d'un même participant), recherche du profil compatible, suppression, ou contrôle 4 puis insertion, et recomptage de `total` (jointure sur une cible `confirme`).
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-profils.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : sélection des profils, limite et phase`.

### Task 3: Matchs réciproques et compteur du tableau de bord

**Files:**
- Create: `src/lib/cloves/matchs.ts`
- Modify: `src/lib/cloves/statistiques.ts`
- Test: `tests/cloves-matchs.test.ts`

**Interfaces:**
- Consumes : Tasks 1–2 ; tables `clovesSelections`, `clovesBlocages`, `clovesMessages` ; `ageLe` ; phase 1 `statistiquesEdition(editionId: number): Promise<StatistiquesEdition>` (champ `matchs`, à 0 jusqu'ici).
- Produces (socle) :
  - `type MatchAnonyme = { identifiant: string; age: number; interets: string[]; presentation: string | null; bloque: boolean; nonLus: number }`
  - `matchsDe(p: ParticipantConnecte): Promise<MatchAnonyme[]>` — `[]` si `p.statut !== "confirme"` ou `new Date() < p.edition.matchsRevelesLe` ; sinon les participants `confirme` de `p.editionId` choisis par p et qui ont choisi p ; `bloque` = blocage de p vers lui **ou** de lui vers p ; `nonLus` = messages de lui à p avec `lu = false` ; tri par `identifiant`.
  - `sontMatches(editionId: number, aId: string, bId: string): Promise<boolean>` — sélections dans les deux sens, a et b `confirme` dans `editionId` ; ignore dates et blocages (la phase 4 contrôle la phase et le blocage).
  - `compterMatchs(editionId: number): Promise<number>` — paires réciproques entre confirmés, chacune comptée une fois.
  - `statistiquesEdition(editionId).matchs` vaut désormais `compterMatchs(editionId)`.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-matchs.test.ts` : même en-tête et mêmes aides que `tests/cloves-profils.test.ts` ; imports dynamiques `profilsVisibles` (`@/lib/cloves/profils`), `compterMatchs`, `matchsDe`, `sontMatches` (`@/lib/cloves/matchs`), `statistiquesEdition` (`@/lib/cloves/statistiques`) ; plus :

```ts
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await choisir(a, b);
  await choisir(b, a);
};
const bloquer = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
const ecrire = (de: ParticipantCloves, a: ParticipantCloves, lu = false) =>
  db.insert(clovesMessages).values({ editionId: edition.id, expediteurId: de.id, destinataireId: a.id, contenu: "Bonjour !", lu });

describe("matchsDe", () => {
  beforeEach(() => changerEdition(EN_ECHANGES));

  it("avant la révélation : aucun match, même réciproque", async () => {
    await changerEdition(EN_SELECTION);
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    expect(await matchsDe(connecte(a))).toEqual([]);
  });
  it("à partir de la révélation : seulement les choix réciproques, en vue anonyme", async () => {
    const a = await femme();
    const b = await homme({ prenom: "Yao", nom: "Kouassi", interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche." });
    const d = await homme();
    await matcher(a, b);
    await choisir(a, d);
    const matchs = await matchsDe(connecte(a));
    expect(matchs).toEqual([{ identifiant: b.identifiant, age: 30, interets: ["Sport", "Lecture", "Voyages"],
      presentation: "Marcheur du dimanche.", bloque: false, nonLus: 0 }]);
    for (const valeur of [b.id, "Yao", "Kouassi", b.email, b.telephone]) expect(JSON.stringify(matchs)).not.toContain(valeur);
    expect(await matchsDe(connecte(b))).toHaveLength(1);
    expect(await matchsDe(connecte(d))).toEqual([]);
  });
  it("être choisi sans réciprocité ne se voit nulle part", async () => {
    const [a, e] = [await femme(), await homme()];
    await choisir(e, a);
    expect(await matchsDe(connecte(a))).toEqual([]);
    expect(await matchsDe(connecte(e))).toEqual([]);
    expect(await profilsVisibles(connecte(a))).toEqual([expect.objectContaining({ identifiant: e.identifiant, selectionne: false })]);
    expect(await sontMatches(edition.id, a.id, e.id)).toBe(false);
  });
  it.each(["exclu", "annule"] as const)("un match %s disparaît des matchs de l'autre", async (statut) => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await changerStatut(b, statut);
    expect(await matchsDe(connecte(a))).toEqual([]);
  });
  it("participant exclu : aucun match (Review Focus 4)", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await changerStatut(a, "exclu");
    expect(await matchsDe({ ...connecte(a), statut: "exclu" })).toEqual([]);
  });
  it("bloque : blocage dans un sens ou dans l'autre ; tri par identifiant", async () => {
    const a = await femme();
    const [b, c, d] = await hommes(3);
    for (const h of [b, c, d]) await matcher(a, h);
    await bloquer(a, b);
    await bloquer(c, a);
    const matchs = await matchsDe(connecte(a));
    expect(matchs.map((m) => m.identifiant)).toEqual([b, c, d].map((h) => h.identifiant).sort());
    expect(Object.fromEntries(matchs.map((m) => [m.identifiant, m.bloque])))
      .toEqual({ [b.identifiant!]: true, [c.identifiant!]: true, [d.identifiant!]: false });
  });
  it("nonLus : messages non lus reçus de ce match seulement", async () => {
    const a = await femme();
    const [b, c] = await hommes(2);
    await matcher(a, b);
    await matcher(a, c);
    await ecrire(b, a);
    await ecrire(b, a);
    await ecrire(b, a, true);
    await ecrire(a, b);
    const nonLus = Object.fromEntries((await matchsDe(connecte(a))).map((m) => [m.identifiant, m.nonLus]));
    expect(nonLus).toEqual({ [b.identifiant!]: 2, [c.identifiant!]: 0 });
  });
});

describe("sontMatches", () => {
  it("vrai seulement pour un choix réciproque entre confirmés de l'édition", async () => {
    const a = await femme();
    const [b, c] = await hommes(2);
    await matcher(a, b);
    await choisir(a, c);
    expect([await sontMatches(edition.id, a.id, b.id), await sontMatches(edition.id, b.id, a.id)]).toEqual([true, true]);
    expect(await sontMatches(edition.id, a.id, c.id)).toBe(false);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    expect(await sontMatches(autre.id, a.id, b.id)).toBe(false);
    await changerStatut(b, "exclu");
    expect(await sontMatches(edition.id, a.id, b.id)).toBe(false);
  });
});

describe("compterMatchs", () => {
  it("chaque paire réciproque entre confirmés compte une fois ; le tableau de bord la reprend", async () => {
    const [a, c] = [await femme(), await femme()];
    const b = await homme();
    const x = await homme({ statut: "exclu" });
    await matcher(a, b);
    await matcher(c, x);
    await choisir(c, b);
    expect(await compterMatchs(edition.id)).toBe(1);
    expect((await statistiquesEdition(edition.id)).matchs).toBe(1);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-matchs.test.ts` → FAIL (module `@/lib/cloves/matchs` introuvable).
- [ ] **Step 3: Implémenter** `src/lib/cloves/matchs.ts` (`import "server-only"`) : `matchsDe` en une requête (sélections de p jointes à la sélection inverse par un `alias` de `clovesSelections`, puis au participant `confirme` de l'édition ; `bloque` et `nonLus` en sous-requêtes ; seules les colonnes de la vue anonyme sont lues) ; `sontMatches` et `compterMatchs` sur la même jointure (`compterMatchs` garde `s1.auteurId < s1.cibleId` pour compter chaque paire une fois). Dans `statistiques.ts`, `matchs: await compterMatchs(editionId)`. `tests/cloves-statistiques.test.ts` (phase 1, `matchs: 0` sans sélection) ne change pas.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-matchs.test.ts tests/cloves-statistiques.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : matchs réciproques calculés à la lecture`.

### Task 4: Emails « sélection ouverte » et « matchs révélés »

**Files:**
- Modify: `src/lib/notifications.ts`, `src/lib/cloves/taches.ts`, `src/lib/cloves/paiements.ts` (ajout après relecture, voir ci-dessous)
- Test: `tests/cloves-emails.test.ts` (phase 1), `tests/cloves-taches.test.ts` (phase 2 : attentes complétées + nouveaux tests), `tests/cloves-confirmation.test.ts` et `tests/cloves-phase2-adverse-1.test.ts` (confirmation tardive)

> Ajout après relecture : un paiement lancé avant `selectionOuverteLe` et confirmé après le passage de `email_selection` (webhook tardif, relecture, spec 5.11) ne recevrait jamais l'email de sélection. `confirmerPaiementCloves` l'envoie donc lui-même (`cloves-phase`, `etape: "selection"`, `dateLimite` = `matchsRevelesLe`), dans son propre `try/catch` journalisé, si la phase est encore `selection` et que la clé `email_selection` de l'édition figure dans `clovesTachesFaites` (lue après la transaction : au pire deux emails si la tâche passe au même moment, jamais zéro).

**Interfaces:**
- Consumes : phase 2 `avancerEditionsCloves(maintenant: Date): Promise<string[]>`, type interne `TacheCloves`, `TACHES_CLOVES`, `annulerNonPayes` (`taches.ts`) ; `phaseEdition`, `type Phase` ; `programmerNotification(tache: TacheNotification)` (`jobs.ts`) ; `formaterDateHeure(date: Date)` (`membres.ts`) ; `urlSite()` ; `echapper`, `gabarit` (privés de `notifications.ts`).
- Produces :
  - `Notification` : `| { modele: "cloves-phase"; email: string; prenom: string; titre: string; etape: "selection" | "matchs" | "choix_final"; dateLimite: string }` — union `etape` du socle ; le texte de `choix_final` est écrit ici parce que le type l'exige, la phase 5 n'ajoute que sa tâche.
  - `TacheCloves.executer` devient `(edition: EditionCloves, maintenant: Date) => Promise<void>` ; `avancerEditionsCloves` lui passe son `maintenant` (`annulerNonPayes` l'ignore).
  - Aide interne (réutilisable par la phase 5) : `emailsDePhase(etape: "selection" | "matchs" | "choix_final", phases: Phase[], dateLimite: (edition: EditionCloves) => Date): TacheCloves["executer"]` — si `phaseEdition(edition, maintenant)` n'est pas dans `phases`, ne fait rien (la clé reste notée faite) ; sinon un `cloves-phase` par participant `confirme` de l'édition, chaque envoi dans son `try/catch` journalisé.
  - `TACHES_CLOVES`, après `annulation_non_payes`, dans cet ordre :

    | cle | échéance | phases où l'email part encore | etape | dateLimite |
    |---|---|---|---|---|
    | `email_selection` | `selectionOuverteLe` | `selection` | `selection` | `matchsRevelesLe` |
    | `email_matchs` | `matchsRevelesLe` | `echanges`, `choix_final` | `matchs` | `rendezVousLe` |

- [ ] **Step 1: Écrire les tests qui échouent** — dans `tests/cloves-emails.test.ts` (aides `envoi()` et `personne` de la phase 1) :

```ts
it.each([
  ["selection", "CLOVES : la sélection des profils est ouverte", "Découvrir les profils"],
  ["matchs", "CLOVES : les matchs sont révélés", "Voir mes matchs"],
  ["choix_final", "CLOVES : le choix final est ouvert", "Faire mon choix final"],
] as const)("e-mail de phase %s : sujet, date limite, bouton vers l'espace", async (etape, sujet, bouton) => {
  await envoyerNotification({ modele: "cloves-phase", ...personne, etape, dateLimite: "04 février 2027 — 00:00" });
  expect(envoi().sujet).toBe(sujet);
  expect(envoi().html).toContain("04 février 2027 — 00:00");
  expect(envoi().texte).toMatch(new RegExp(`${bouton} : https?://\\S+/cloves/espace$`));
});
```

  Dans `tests/cloves-taches.test.ts`, attentes de la phase 2 à compléter (l'email de sélection part désormais au même moment que l'annulation) : les `toEqual(["annulation_non_payes"])` des tests « à l'ouverture de la sélection… » et « un e-mail en échec… » deviennent `toEqual(["annulation_non_payes", "email_selection"])` ; dans le premier, `envois` ne garde que `t.modele === "cloves-annule"` et le dernier `toHaveBeenCalledTimes(2)` devient `toHaveBeenCalledTimes(3)` (e-mail de sélection du participant confirmé). Puis, à la suite (imports : `formaterDateHeure` de `@/lib/membres`, `type TacheNotification` de `@/lib/jobs`, `type ParticipantCloves`) :

```ts
describe("e-mails de phase", () => {
  type EmailPhase = Extract<TacheNotification, { modele: "cloves-phase" }>;
  const phasesEnvoyees = () => vi.mocked(programmerNotification).mock.calls.map(([t]) => t)
    .filter((t): t is EmailPhase => t.modele === "cloves-phase");
  const juste = (date: Date) => new Date(date.getTime() + 60_000);

  it("ouverture de la sélection : un e-mail par participant confirmé, une seule fois", async () => {
    const edition = await creerEditionCloves(db);
    const femme = await creerParticipantCloves(db, edition.id);
    const homme = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    await creerParticipantCloves(db, edition.id, { genre: "homme", statut: "exclu" });
    expect(await avancerEditionsCloves(juste(edition.selectionOuverteLe))).toEqual(["annulation_non_payes", "email_selection"]);
    const attendu = (p: ParticipantCloves): EmailPhase => ({ modele: "cloves-phase", etape: "selection", email: p.email,
      prenom: p.prenom, titre: edition.titre, dateLimite: formaterDateHeure(edition.matchsRevelesLe) });
    expect(phasesEnvoyees()).toEqual(expect.arrayContaining([attendu(femme), attendu(homme)]));
    expect(phasesEnvoyees()).toHaveLength(2);
    await avancerEditionsCloves(juste(edition.selectionOuverteLe));
    expect(phasesEnvoyees()).toHaveLength(2);
  });
  it("révélation des matchs : chaque confirmé est prévenu, avec la date du rendez-vous", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id);
    await avancerEditionsCloves(juste(edition.selectionOuverteLe));
    vi.mocked(programmerNotification).mockClear();
    expect(await avancerEditionsCloves(juste(edition.matchsRevelesLe))).toEqual(["email_matchs"]);
    expect(phasesEnvoyees()).toEqual([{ modele: "cloves-phase", etape: "matchs", email: p.email, prenom: p.prenom,
      titre: edition.titre, dateLimite: formaterDateHeure(edition.rendezVousLe) }]);
  });
  it("en retard après la révélation des matchs : pas d'e-mail de sélection périmé (Review Focus 3)", async () => {
    const edition = await creerEditionCloves(db);
    await creerParticipantCloves(db, edition.id);
    expect(await avancerEditionsCloves(juste(edition.matchsRevelesLe)))
      .toEqual(["annulation_non_payes", "email_selection", "email_matchs"]);
    expect(phasesEnvoyees().map((t) => t.etape)).toEqual(["matchs"]);
  });
  it("édition archivée : aucun e-mail de phase", async () => {
    const edition = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, edition.id);
    await avancerEditionsCloves(juste(edition.matchsRevelesLe));
    expect(phasesEnvoyees()).toEqual([]);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-emails.test.ts tests/cloves-taches.test.ts` → FAIL (modèle `cloves-phase` inconnu, clé `email_selection` absente).
- [ ] **Step 3: Implémenter** — dans `taches.ts`, le paramètre `maintenant`, `emailsDePhase` et les deux tâches (`dateLimite` passée par `formaterDateHeure`). Dans `notifications.ts`, cas `cloves-phase` (prénom, titre et date passés par `echapper` ; « Bonjour {prénom}, » en premier paragraphe ; bouton → `${urlSite()}/cloves/espace`) :
  - `selection` — sujet « CLOVES : la sélection des profils est ouverte » ; « La sélection des profils de <strong>CLOVES · {titre}</strong> est ouverte. » · « Découvre les profils anonymes et choisis d’un cœur ceux qui te plaisent, jusqu’au <strong>{dateLimite}</strong>. Personne ne saura que tu l’as choisi, sauf si le choix est réciproque. » ; bouton « Découvrir les profils ».
  - `matchs` — sujet « CLOVES : les matchs sont révélés » ; « Les matchs de <strong>CLOVES · {titre}</strong> sont révélés : découvre dans ton espace si une affinité réciproque t’attend. » · « Les échanges restent ouverts jusqu’au rendez-vous du <strong>{dateLimite}</strong>, et tous les participants s’y retrouvent, avec ou sans match. » ; bouton « Voir mes matchs ».
  - `choix_final` — sujet « CLOVES : le choix final est ouvert » ; « Le moment du choix final est venu pour <strong>CLOVES · {titre}</strong> : choisis une seule personne parmi tes matchs, jusqu’au <strong>{dateLimite}</strong>. » · « Si votre choix est réciproque, vous formerez un duo le jour du rendez-vous. » ; bouton « Faire mon choix final ».
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-emails.test.ts tests/cloves-taches.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : e-mails d’ouverture de la sélection et de révélation des matchs`.

### Task 5: Onglet Profils (cœurs et compteur)

**Files:**
- Modify: `src/app/cloves/espace/actions.ts`, `src/app/cloves/espace/layout.tsx`
- Create: `src/app/cloves/espace/profils/page.tsx`, `src/app/cloves/espace/profils/profils-cloves.tsx`
- Test: `tests/cloves-profils-action.test.ts`

**Interfaces:**
- Consumes : Tasks 1–2 ; `exigerParticipant(): Promise<ParticipantConnecte>` (`sessions.ts`) ; `ErreurCloves` ; `phaseEdition` ; `formaterDateHeure` ; phase 2 `OngletsCloves({ onglets }: { onglets: { libelle: string; href: string; disponible: boolean }[] })`.
- Produces :
  - `basculerSelectionCloves(identifiantCible: string): Promise<{ ok: true; selectionne: boolean; total: number } | { ok: false; message: string }>` (`"use server"`, dans `src/app/cloves/espace/actions.ts`) — `exigerParticipant()` (jamais un participant venu du navigateur) ; identifiant hors `/^CLV-\d{3}$/` → `{ ok: false, message: "Ce profil n’est plus disponible." }` sans requête ; `ErreurCloves` → `{ ok: false, message }` ; autre erreur relancée.
  - `ProfilsCloves({ profils, selectionsMax, modifiable }: { profils: ProfilAnonyme[]; selectionsMax: number; modifiable: boolean })` (`"use client"`, `import type` de `ProfilAnonyme`).

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-profils-action.test.ts` : mock `@/lib/db` (patron) et

```ts
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => base.participant),
}));
const { basculerSelectionCloves } = await import("@/app/cloves/espace/actions");
// beforeEach : viderBase(db), base.participant = null ; EN_SELECTION recopié de tests/cloves-profils.test.ts
async function sessionDe(calendrier: Partial<typeof clovesEditions.$inferInsert> = EN_SELECTION) {
  const edition = await creerEditionCloves(db, calendrier);
  const moi = await creerParticipantCloves(db, edition.id);
  const lui = await creerParticipantCloves(db, edition.id, { genre: "homme" });
  base.participant = { ...moi, edition };
  return { moi, lui };
}

describe("basculerSelectionCloves", () => {
  it("choisit au nom du participant de la session", async () => {
    const { moi, lui } = await sessionDe();
    expect(await basculerSelectionCloves(lui.identifiant!)).toEqual({ ok: true, selectionne: true, total: 1 });
    expect(await db.select().from(clovesSelections)).toMatchObject([{ auteurId: moi.id, cibleId: lui.id }]);
  });
  it("identifiant mal formé : refusé, rien n'est enregistré", async () => {
    await sessionDe();
    expect(await basculerSelectionCloves("Yao Kouassi")).toEqual({ ok: false, message: "Ce profil n’est plus disponible." });
    expect(await db.select().from(clovesSelections)).toEqual([]);
  });
  it("erreur métier : son message est renvoyé", async () => {
    const { lui } = await sessionDe({}); // calendrier de la fabrique : sélection dans 25 jours
    expect(await basculerSelectionCloves(lui.identifiant!))
      .toEqual({ ok: false, message: "La sélection des profils n’est pas ouverte en ce moment." });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-profils-action.test.ts -t "basculerSelectionCloves"` → FAIL (`basculerSelectionCloves` n'est pas une fonction).
- [ ] **Step 3: Implémenter** la Server Function, puis l'interface (charte du socle : fond charbon, accents or, cartes à bord `border-white/15`) :
  - `layout.tsx` : onglets Profils et Matchs `disponible: p.statut === "confirme"` (Final reste indisponible, phase 5).
  - `profils/page.tsx` : `metadata = { title: "Profils — CLOVES" }` ; `<Suspense>` (même attente que l'Accueil) → composant async : `exigerParticipant()`, `await connection()`, `const maintenant = new Date()`. `statut !== "confirme"` → « Les profils s’ouvrent aux participants dont la participation est confirmée. » ; `maintenant < selectionOuverteLe` → « La sélection des profils ouvrira le {formaterDateHeure(selectionOuverteLe)}. » ; sinon titre `font-titre` « Les profils », `modifiable = phaseEdition(p.edition, maintenant) === "selection"`, texte : modifiable → « Choisis d’un cœur jusqu’à {selectionsMax} profils, jusqu’au {formaterDateHeure(matchsRevelesLe)}. Personne ne voit qui l’a choisi : seuls les choix réciproques deviennent des matchs. », sinon « La sélection est terminée : tes choix sont figés. » ; `profilsVisibles(p)` vide → « Aucun profil pour le moment. Reviens un peu plus tard ! », sinon `<ProfilsCloves profils={…} selectionsMax={p.edition.selectionsMax} modifiable={modifiable} />`.
  - `profils-cloves.tsx` : état des cœurs initialisé par `selectionne`, `total` initial = nombre de `selectionne`, un seul `useTransition` pour toute la liste (tous les cœurs inactifs pendant un envoi). En tête, compteur « {total} / {selectionsMax} sélections » et, si `modifiable && total >= selectionsMax`, « Retire un cœur pour en choisir un autre. ». Carte : « {identifiant} · {age} ans » (`font-titre text-sable`), intérêts en pastilles, présentation si non nulle, bouton cœur (`Heart` de `lucide-react`, plein si choisi) avec `aria-pressed` et `aria-label` « Choisir {identifiant} » / « Retirer {identifiant} de mes choix », désactivé si `!modifiable`, envoi en cours, ou `total >= selectionsMax` sur un profil non choisi. Clic : `basculerSelectionCloves(identifiant)` ; `ok` → état et `total` repris de la réponse ; sinon le message dans un `role="alert"`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-profils-action.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : onglet Profils de l’espace participant`.

### Task 6: Onglet Matchs

**Files:**
- Create: `src/app/cloves/espace/matchs/page.tsx`

**Interfaces:**
- Consumes : Task 3 (`matchsDe`, `type MatchAnonyme`) ; `exigerParticipant()` ; `formaterDate`, `formaterDateHeure` (`membres.ts`) ; `Link` (`next/link`).
- Produces : page `/cloves/espace/matchs` ; liens vers `/cloves/espace/matchs/{identifiant}` (page de conversation de la phase 4).

Couvert par `tests/cloves-matchs.test.ts` (Task 3).

- [ ] **Step 1: Implémenter** `matchs/page.tsx` : `metadata = { title: "Matchs — CLOVES" }` ; `<Suspense>` → composant async : `exigerParticipant()`, `await connection()`, `const maintenant = new Date()`. Dans cet ordre :
  - `statut !== "confirme"` → « Les matchs concernent les participants dont la participation est confirmée. »
  - `maintenant < matchsRevelesLe` → « Les matchs seront révélés le {formaterDateHeure(matchsRevelesLe)}. »
  - `matchsDe(p)` vide → « Pas d’affinité réciproque cette fois-ci, et ce n’est pas une fin : le {formaterDate(rendezVousLe)}, tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas. »
  - sinon titre `font-titre` « Tes matchs », « Vous vous êtes choisis mutuellement : vous pouvez vous écrire jusqu’au rendez-vous, en restant anonymes. », puis une carte par match : pastille or « Affinité réciproque », « {identifiant} · {age} ans », intérêts, présentation si non nulle ; `nonLus > 0` → « 1 nouveau message » / « {nonLus} nouveaux messages » ; `bloque` → « Conversation fermée » ; lien « Ouvrir la conversation » (« Voir la conversation » si `bloque`) → `/cloves/espace/matchs/${encodeURIComponent(identifiant)}`.
- [ ] **Step 2: Vérifier** — `npx vitest run tests/cloves-matchs.test.ts` (régression), `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 3: Commit** (si autorisé) — `CLOVES : onglet Matchs de l’espace participant`.

### Task 7: Admin — Profils et préférences

**Files:**
- Modify: `src/lib/cloves/statistiques.ts`, `src/app/admin/(gestion)/cloves/navigation-cloves.tsx`, `src/app/admin/(gestion)/cloves/selecteur-edition.tsx`
- Create: `src/app/admin/(gestion)/cloves/profils/page.tsx`
- Test: `tests/cloves-statistiques.test.ts` (phase 1)

**Interfaces:**
- Consumes : `ageLe`, `INTERETS_CLOVES` (`regles.ts`) ; `editionParId`, `ErreurCloves`, `listeEditions`, `editionChoisie` (`editions.ts`) ; `type CompteParGenre` ; `NavigationCloves({ actif, editionId })`, `SelecteurEdition({ editions, editionId, chemin })` ; `EnTete`, `Carte`, `Vide`, `ChargementPage` (`ui.tsx`).
- Produces :
  - `type StatistiquesProfils = { genres: CompteParGenre; ages: { tranche: string; femmes: number; hommes: number }[]; interets: { interet: string; femmes: number; hommes: number; total: number }[] }`
  - `statistiquesProfils(editionId: number): Promise<StatistiquesProfils>` — participants `confirme` seulement ; édition absente → `ErreurCloves` « Cette édition n’existe plus. ». Âges au rendez-vous, en `n = max(1, ⌊(ageMax − ageMin + 1) / 5⌋)` tranches de 5 ans à partir de `ageMin`, la dernière allant jusqu'à `ageMax` (un âge hors bornes compte dans la première ou la dernière), libellé « {début}–{fin} ans », toutes listées même vides. Intérêts : les 12 de `INTERETS_CLOVES`, par `total` décroissant, à égalité dans l'ordre de la liste.
  - `NavigationCloves` : `actif` accepte `"profils"`, lien « Profils et préférences » → `/admin/cloves/profils?edition={id}` ; `SelecteurEdition` : `chemin` accepte `"/admin/cloves/profils"`.

- [ ] **Step 1: Écrire le test qui échoue** — à la suite de `tests/cloves-statistiques.test.ts` (import dynamique `statistiquesProfils`) :

```ts
describe("statistiquesProfils", () => {
  /** AAAA-MM-JJ : `annees` ans tout juste le jour du rendez-vous. */
  const neLe = (rdv: Date, annees: number) => {
    const d = new Date(rdv);
    d.setUTCFullYear(d.getUTCFullYear() - annees);
    return d.toISOString().slice(0, 10);
  };
  it("genres, tranches d'âge au rendez-vous et intérêts des confirmés, sans identité", async () => {
    const e = await creerEditionCloves(db); // 25–45 ans
    await creerParticipantCloves(db, e.id, { dateNaissance: neLe(e.rendezVousLe, 25), interets: ["Danse", "Musique", "Voyages"] });
    await creerParticipantCloves(db, e.id, { dateNaissance: neLe(e.rendezVousLe, 29), interets: ["Danse", "Lecture", "Sport"] });
    await creerParticipantCloves(db, e.id, { genre: "homme", dateNaissance: neLe(e.rendezVousLe, 45), interets: ["Danse", "Sport", "Cinéma"] });
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "valide", identifiant: null, dateNaissance: neLe(e.rendezVousLe, 31) });
    const stats = await statistiquesProfils(e.id);
    expect(stats.genres).toEqual({ femmes: 2, hommes: 1, total: 3 });
    expect(stats.ages).toEqual([
      { tranche: "25–29 ans", femmes: 2, hommes: 0 }, { tranche: "30–34 ans", femmes: 0, hommes: 0 },
      { tranche: "35–39 ans", femmes: 0, hommes: 0 }, { tranche: "40–45 ans", femmes: 0, hommes: 1 },
    ]);
    expect(stats.interets).toHaveLength(12);
    expect(stats.interets.slice(0, 2)).toEqual([
      { interet: "Danse", femmes: 2, hommes: 1, total: 3 }, { interet: "Sport", femmes: 1, hommes: 1, total: 2 },
    ]);
    expect(JSON.stringify(stats)).not.toMatch(/CLV-|@example\.com|Koné/);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-statistiques.test.ts -t "statistiquesProfils"` → FAIL (`statistiquesProfils` n'est pas une fonction).
- [ ] **Step 3: Implémenter** `statistiquesProfils` (une requête : `genre`, `dateNaissance`, `interets` des confirmés ; agrégation en JS), puis :
  - `profils/page.tsx` : `metadata = { title: "CLOVES — profils" }` ; `ProfilsClovesAdmin({ searchParams }: PageProps<"/admin/cloves/profils">)` → `<Suspense fallback={<ChargementPage />}>` ; même ouverture que `paiements/page.tsx` (phase 2 : `listeEditions()`, `editionChoisie`, aucune édition → `Vide` « Aucune édition CLOVES : crée la première. ») ; `EnTete` « CLOVES — profils », texte « Statistiques agrégées des participants confirmés. Les choix des participants ne sont jamais visibles. » ; `SelecteurEdition` (`chemin="/admin/cloves/profils"`), `NavigationCloves actif="profils"`. `genres.total === 0` → `Vide` « Aucun participant confirmé pour cette édition. » ; sinon cartes « Genres » (« {femmes} femmes · {hommes} hommes · {total} au total »), « Âges au jour du rendez-vous » (tableau Tranche · Femmes · Hommes), « Centres d’intérêt » (tableau Intérêt · Femmes · Hommes · Total). Aucun identifiant ni nom.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-statistiques.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : statistiques agrégées des profils dans l’admin`.

### Task 8: Admin — Matching et sélections

**Files:**
- Modify: `src/lib/cloves/matchs.ts`, `src/app/admin/(gestion)/cloves/navigation-cloves.tsx`, `src/app/admin/(gestion)/cloves/selecteur-edition.tsx`, `src/app/admin/(gestion)/cloves/page.tsx`
- Create: `src/app/admin/(gestion)/cloves/matching/page.tsx`
- Test: `tests/cloves-matchs.test.ts`

**Interfaces:**
- Consumes : Task 3 (`compterMatchs`) ; Task 7 (même ouverture de page) ; `formaterDateHeure`.
- Produces :
  - `type CompteursMatching = { participants: number; selections: number; matchs: number; sansMatch: number }` — `participants` : confirmés ; `selections` : sélections dont l'auteur et la cible sont confirmés ; `matchs` : `compterMatchs` ; `sansMatch` : confirmés sans aucun match.
  - `compteursMatching(editionId: number): Promise<CompteursMatching>` (`matchs.ts`).
  - `NavigationCloves` : `actif` accepte `"matching"`, lien « Matching et sélections » → `/admin/cloves/matching?edition={id}` ; `SelecteurEdition` : `chemin` accepte `"/admin/cloves/matching"`.

- [ ] **Step 1: Écrire le test qui échoue** — à la suite de `tests/cloves-matchs.test.ts` (import dynamique `compteursMatching`) :

```ts
describe("compteursMatching", () => {
  it("compteurs seulement : confirmés, sélections faites, matchs, participants sans match", async () => {
    const [a, c] = [await femme(), await femme()];
    const b = await homme();
    await homme(); // aucun choix
    const x = await homme({ statut: "exclu" });
    await matcher(a, b);
    await choisir(c, b);
    await matcher(c, x);
    expect(await compteursMatching(edition.id)).toEqual({ participants: 4, selections: 3, matchs: 1, sansMatch: 2 });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-matchs.test.ts -t "compteursMatching"` → FAIL (`compteursMatching` n'est pas une fonction).
- [ ] **Step 3: Implémenter** `compteursMatching` (`count()` sur les confirmés, `count()` des sélections jointes à deux participants confirmés, `compterMatchs`, `count(distinct)` des confirmés ayant une sélection réciproque), puis :
  - `matching/page.tsx` : `metadata = { title: "CLOVES — matching" }` ; `MatchingClovesAdmin({ searchParams }: PageProps<"/admin/cloves/matching">)`, même ouverture que la Task 7 ; `EnTete` « CLOVES — matching », texte « Le matching est automatique : un match naît de deux choix réciproques. L’équipe ne voit ni ne modifie les choix des participants. » ; `SelecteurEdition` (`chemin="/admin/cloves/matching"`), `NavigationCloves actif="matching"` ; tuiles « Participants confirmés » `{participants}`, « Sélections faites » `{selections}`, « Matchs » `{matchs}`, « Participants sans match » `{sansMatch}` ; dessous « Les matchs sont révélés aux participants le {formaterDateHeure(matchsRevelesLe)}. ». Aucune liste, aucun identifiant.
  - Tableau de bord (`cloves/page.tsx`) : la tuile « Matchs générés » (phase 1) devient un lien vers `/admin/cloves/matching?edition={id}`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-matchs.test.ts` → PASS ; puis toute la suite `npx vitest run`.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : compteurs du matching dans l’admin`.
