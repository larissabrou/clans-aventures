# CLOVES phase 5 — choix final, duos, rendez-vous, emails de phase, purge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Une semaine avant le rendez-vous, chaque participant confirmé choisit une seule personne parmi ses matchs ; à la fermeture, les choix réciproques deviennent des duos figés, chacun reçoit son résultat puis un rappel la veille, l'admin obtient la liste des duos et d'accueil, l'espace passe en lecture seule pour 30 jours et les données d'affinité sont purgées à J+90, après que les statistiques agrégées de l'édition ont été figées pour l'admin.

**Architecture:** `src/lib/cloves/final.ts` (choix final sous verrou d'édition, duos figés une seule fois grâce à une marque dans `cloves_taches_faites`, résultat anonyme, vue admin du jour J) et `src/lib/cloves/purge.ts` (relevé des statistiques agrégées figé dans `cloves_editions.statistiques_figees`, puis purge J+90 en une transaction ; tableau de bord, Profils, Matching et Rendez-vous de l'admin lisent ce relevé pour une édition purgée). La tâche périodique `avancerEditionsCloves` gagne quatre tâches (email d'ouverture, résultats, rappel, purge). L'onglet Final de `/cloves/espace` ne lit que la vue anonyme ; `exigerParticipant` renvoie vers `/cloves/terminee` 30 jours après le rendez-vous ; l'admin gagne « Choix finaux et rendez-vous » et l'archivage d'une édition.

**Tech Stack:** Next.js 16.4 (App Router, `cacheComponents`), React 19, Drizzle ORM 0.45 + PostgreSQL, pg-boss, Tailwind 4 ; tests Vitest + PGlite.

**Spec:** docs/superpowers/specs/2026-12-25-cloves-design.md (et le socle docs/superpowers/plans/2026-12-25-cloves-00-socle.md) — sections utiles : 5.1 (statut), 5.5 « Final », 5.6, 5.8 « Choix finaux et rendez-vous » (et tableau de bord, Profils, Matching pour une édition purgée), 5.9, 5.11 « Choix final », « Après le rendez-vous, conservation », « Ce que l'admin voit ».

## Global Constraints

Toutes les contraintes du socle s'appliquent (Suspense, `await connection()` avant `new Date()` dans une page, français et tutoiement, patron de tests, `tsc` + `eslint` avant chaque fin de tâche, commits seulement sur autorisation, anonymat). Propres à cette phase :

- **Aucune migration** : `cloves_choix_finaux`, `cloves_duos`, `cloves_blocages`, `cloves_taches_faites`, `cloves_participants.purge_le` et `cloves_editions.statistiques_figees` (jsonb facultatif, socle) existent depuis `0017_cloves`. Seule `purgerEdition` (Task 5) écrit `statistiquesFigees` ; aucun formulaire ni aucune action admin ne le renseigne (facultatif dans `DonneesEdition`, il n'y est jamais rempli). Pages nouvelles : `npx next typegen` avant `npx tsc --noEmit -p .`.
- **Choix final** : « choisir une seule personne parmi ses matchs (modifiable jusqu'à `choix_final_ferme_le`) », seulement en phase `choix_final` (`phaseEdition(…) === "choix_final"`). Options = `matchsDe(p)` dont `bloque` est faux : « Un participant peut bloquer un match : […] ce match disparaît des options du choix final des deux. » Un choix vers un match devenu bloqué ou non `confirme` ne compte plus (ni affiché, ni duo).
- **Duo** = « choix final réciproque » entre deux participants `confirme` sans blocage entre eux. « À `choix_final_ferme_le`, les duos sont figés (table de résultats) : une exclusion ou un blocage ultérieur ne change pas l'affichage automatiquement ; l'admin gère ces cas à la main. » Figés une seule fois par édition (marque `duos_figes` dans `cloves_taches_faites`), par la tâche ou par la première lecture qui suit la fermeture.
- **Onglet Final** : « Après la fermeture : « Vous vous êtes choisis mutuellement » (duo) ou un message bienveillant ; tous les participants confirmés viennent au rendez-vous. Les identités ne sont **pas** révélées en ligne » : l'autre est désigné par son seul `identifiant`. Lieu et heure du rendez-vous affichés aux participants `confirme` seulement.
- **Emails** (spec 5.9) : « ouverture du choix final · résultat du choix final · rappel la veille du rendez-vous (lieu et heure) » ; ils « partent une seule fois par édition, via une tâche pg-boss périodique (toutes les 15 min) qui note ce qui a été envoyé ». Aucun email périmé (ouverture après la fermeture, résultat ou rappel après `rendezVousLe`) ; aucun email pour une édition non `publiee`. « La veille » = `rendezVousLe − 24 h`.
- **Lecture seule et accès** : « L'espace reste consultable en lecture seule **30 jours** après le rendez-vous » ; au-delà, « Cette édition est terminée ». Lecture seule dès la fin du rendez-vous (`finLe`, à défaut `rendezVousLe + 6 h`, comme `phaseEdition` : la messagerie de la phase 4 reste ouverte le soir du rendez-vous) ; fermeture à `rendezVousLe + 30 jours`.
- **Purge** : « **90 jours** après le rendez-vous, une tâche supprime messages, sélections, choix finaux, présentations, dates de naissance et préférences ; on garde l'identité, le statut, les paiements (comptabilité), les exclusions » — ici : messages, signalements, sélections, blocages, choix finaux **et duos** supprimés ; `presentation` et `dateNaissance` à null, `interets` à `{}`, `purgeLe` renseigné. « Une inscription refusée ou annulée est purgée de la même façon. » « On garde […] des statistiques agrégées de l'édition » : avant toute suppression, le relevé `{ edition, matching, profils, duos }` (compteurs du tableau de bord, du Matching, des Profils, nombre de duos) est écrit **une seule fois** dans `cloves_editions.statistiques_figees` (jamais remplacé, même par un second passage) ; il ne contient que des nombres et des libellés, aucun identifiant ni nom. Pour une édition purgée, le tableau de bord, Profils, Matching et Rendez-vous affichent ce relevé au lieu de recalculer sur des données effacées.
- **Admin** : « Avant la fermeture du choix final, l'admin ne voit **jamais** la correspondance `CLV-…` ↔ identité » ; elle « n'apparaît que dans « Choix finaux et rendez-vous » après `choix_final_ferme_le` ». « Aucune action admin ne crée, modifie ou supprime une sélection, un match ou un choix final. » Droits : admin et super admin.
- **Archivage** : statut `archivee` ; « Une seule édition publiée à la fois ». Une édition publiée qui a des inscriptions actives (statut ni `refuse` ni `annule`) ne quitte le statut `publiee` (archivage, ou publication d'une autre) qu'une fois en phase `terminee` : sinon `phaseEdition` la passe `a_venir` et choix final, résultats et rappel s'arrêtent.
- Réutiliser ce que les phases précédentes fournissent hors socle : `type GenreCloves`, `type StatutParticipant` (`schema.ts`), `editionChoisie`, `NavigationCloves`, `SelecteurEdition`, l'utilitaire privé de `src/app/admin/(gestion)/cloves/actions.ts` (phase 1) ; `OngletsCloves`, `src/app/cloves/espace/actions.ts`, `type TacheCloves`, `TACHES_CLOVES` (phase 2) ; `TacheCloves.executer(edition, maintenant)`, `emailsDePhase`, le modèle `cloves-phase` dont le texte `choix_final` est déjà écrit (phase 3) ; `statistiquesEdition` / `type StatistiquesEdition` (phase 1, `aRembourser` en phase 2, `signalementsEnAttente` en phase 4), `statistiquesProfils` / `type StatistiquesProfils` (phase 3, `statistiques.ts`), `compteursMatching` / `type CompteursMatching` (phase 3, `matchs.ts`) et les pages admin `cloves/page.tsx` (tableau de bord), `cloves/profils/page.tsx`, `cloves/matching/page.tsx`. Les tâches de cette phase s'ajoutent **à la fin** de `TACHES_CLOVES`.

## Review Focus

1. Participant qui ouvre l'onglet Final juste après `choixFinalFermeLe`, avant le passage de la tâche (jusqu'à 15 min) → son vrai résultat (duo si réciproque), jamais un « pas de duo » provisoire. Épinglé : Task 2, « après la fermeture, avant la tâche périodique : duos figés et duo affiché ».
2. Match choisi puis bloqué (par l'un ou l'autre) pendant le choix final → plus affiché comme choix en cours, un autre choix reste possible, et pas de duo même si les deux choix étaient réciproques. Épinglé : Task 2, « un choix vers un match bloqué ou exclu ensuite n'est plus le choix en cours » et « choix réciproques mais blocage ou exclusion : pas de duo ».
3. Participant sans match disponible (aucun match, ou seulement bloqués) à l'ouverture du choix final → aucun email « choisis une seule personne parmi tes matchs » ; il reçoit à la fermeture le résultat bienveillant. Épinglé : Task 4, « ouverture du choix final : e-mail aux seuls participants qui ont un match disponible ».
4. Admin qui ouvre « Choix finaux et rendez-vous » avant `choixFinalFermeLe` → message d'attente, aucune correspondance `CLV` ↔ identité, rien de figé. Épinglé : Task 7, « avant la fermeture du choix final : indisponible, rien n'est figé ».
5. L'équipe publie l'édition suivante (ou archive) alors que l'édition en cours n'a pas eu son rendez-vous → refusé, l'édition en cours reste publiée. Épinglé : Task 8, « publier pendant qu'une autre édition est en cours avec des inscriptions : refusé ».
6. Admin qui ouvre le tableau de bord, Profils, Matching ou Rendez-vous d'une édition purgée (J+90 passé) → les chiffres d'avant la purge (relevé figé : matchs, sélections, âges, intérêts, nombre de duos), jamais des zéros ni une erreur sur une date de naissance effacée ; un second passage de la purge ne remplace pas le relevé. Épinglé : Task 5, « supprime affinités et profils, […] ; relevé des statistiques figé avant », « une seule fois : un second passage ne change rien (relevé compris, jamais remplacé par des zéros) » et « statistiquesProfils : participant purgé (date de naissance effacée) ignoré, sans erreur ».

---

### Task 1: Choix final d'un participant

**Files:**
- Create: `src/lib/cloves/final.ts`
- Test: `tests/cloves-final.test.ts`

**Interfaces:**
- Consumes (socle) : tables `clovesEditions`, `clovesParticipants`, `clovesSelections`, `clovesBlocages`, `clovesChoixFinaux` ; `ErreurCloves`, `type EditionCloves` (`editions.ts`) ; `type ParticipantCloves` (`participants.ts`) ; `type ParticipantConnecte = ParticipantCloves & { edition: EditionCloves }` (`sessions.ts`, `import type`) ; `phaseEdition(edition: CalendrierEdition, maintenant: Date): Phase` (`regles.ts`) ; `sontMatches(editionId: number, aId: string, bId: string): Promise<boolean>` (`matchs.ts`, phase 3) ; `type StatutParticipant` (`schema.ts`, phase 1) ; fabriques `creerEditionCloves(db, valeurs?)`, `creerParticipantCloves(db, editionId, valeurs?)` (femme confirmée de 30 ans par défaut).
- Produces (socle) : `choisirFinal(p: ParticipantConnecte, identifiantCible: string): Promise<void>` — enregistre ou remplace l'unique choix de p (clé `participantId`, `modifieLe = now()`). Erreurs (`ErreurCloves`), dans cet ordre :
  1. `phaseEdition(p.edition, new Date()) !== "choix_final"` → « Le choix final n’est pas ouvert en ce moment. »
  2. statut de p **relu en base** ≠ `confirme` → « Ta participation doit être confirmée pour faire ton choix final. »
  3. aucun participant `confirme` de `p.editionId` avec cet `identifiant`, ou `sontMatches` faux, ou blocage entre eux dans un sens ou dans l'autre → « Ce match n’est plus disponible pour le choix final. »
  4. dans la transaction, édition relue `for("update")` et `new Date() >= choixFinalFermeLe` → message 1.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-final.test.ts`, en-tête du patron `tests/sorties-confirmation.test.ts` (`base` `vi.hoisted`, `vi.mock("@/lib/db")`, `creerBaseDeTest` dans `beforeAll`), sans autre mock ; import dynamique `choisirFinal` de `@/lib/cloves/final` (les Tasks 2 et 7 ajoutent `figerDuos`, `resultatFinal`, `rendezVousAdmin`). Aides partagées par les Tasks 1, 2 et 7 :

```ts
const JOUR = 86_400_000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR);
const EN_ECHANGES = { inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-5),
  choixFinalOuvertLe: dans(2), choixFinalFermeLe: dans(5), rendezVousLe: dans(12) };
const EN_CHOIX_FINAL = { inscriptionsFermeesLe: dans(-25), selectionOuverteLe: dans(-20), matchsRevelesLe: dans(-10),
  choixFinalOuvertLe: dans(-1), choixFinalFermeLe: dans(2), rendezVousLe: dans(9) };
const APRES_FERMETURE = { inscriptionsFermeesLe: dans(-30), selectionOuverteLe: dans(-25), matchsRevelesLe: dans(-15),
  choixFinalOuvertLe: dans(-5), choixFinalFermeLe: dans(-1), rendezVousLe: dans(6) };

let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  edition = await creerEditionCloves(db, EN_CHOIX_FINAL);
});
async function changerEdition(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
}
type Valeurs = Partial<typeof clovesParticipants.$inferInsert>;
const femme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, valeurs);
const homme = (valeurs: Valeurs = {}) => creerParticipantCloves(db, edition.id, { genre: "homme", ...valeurs });
const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const choisir = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesSelections).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
const matcher = async (a: ParticipantCloves, b: ParticipantCloves) => {
  await choisir(a, b);
  await choisir(b, a);
};
const bloquer = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
/** Choix final inséré directement (hors des règles de choisirFinal). */
const choixFinal = (auteur: ParticipantCloves, cible: ParticipantCloves) =>
  db.insert(clovesChoixFinaux).values({ participantId: auteur.id, editionId: edition.id, cibleId: cible.id });
const changerStatut = (p: ParticipantCloves, statut: StatutParticipant) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
const duos = () => db.select().from(clovesDuos);
```

```ts
describe("choisirFinal", () => {
  const tousLesChoix = () => db.select().from(clovesChoixFinaux);

  it("choisit un de ses matchs, puis change d'avis : un seul choix, le dernier", async () => {
    const moi = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(moi, b);
    await matcher(moi, c);
    await choisirFinal(connecte(moi), b.identifiant!);
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, editionId: edition.id, cibleId: b.id }]);
    await choisirFinal(connecte(moi), c.identifiant!);
    expect(await tousLesChoix()).toMatchObject([{ participantId: moi.id, cibleId: c.id }]);
  });
  it.each([["avant l'ouverture", EN_ECHANGES], ["après la fermeture", APRES_FERMETURE]])(
    "%s : refusé", async (_, calendrier) => {
      const [moi, b] = [await femme(), await homme()];
      await matcher(moi, b);
      await changerEdition(calendrier);
      await expect(choisirFinal(connecte(moi), b.identifiant!)).rejects.toThrow("Le choix final n’est pas ouvert en ce moment.");
      expect(await tousLesChoix()).toEqual([]);
    });
  it("seulement parmi ses matchs : choix unilatéral, choisi sans réciprocité, autre édition, inconnu", async () => {
    const moi = await femme();
    const [jeLaiChoisi, ilMaChoisie] = [await homme(), await homme()];
    await choisir(moi, jeLaiChoisi);
    await choisir(ilMaChoisie, moi);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const ailleurs = await creerParticipantCloves(db, autre.id, { genre: "homme" });
    for (const cible of [jeLaiChoisi.identifiant!, ilMaChoisie.identifiant!, ailleurs.identifiant!, "CLV-998", moi.identifiant!]) {
      await expect(choisirFinal(connecte(moi), cible)).rejects.toThrow("Ce match n’est plus disponible pour le choix final.");
    }
    expect(await tousLesChoix()).toEqual([]);
  });
  it("match bloqué dans un sens ou dans l'autre, ou devenu indisponible : refusé", async () => {
    const moi = await femme();
    const [b, c, d] = [await homme(), await homme(), await homme()];
    for (const h of [b, c, d]) await matcher(moi, h);
    await bloquer(moi, b);
    await bloquer(c, moi);
    await changerStatut(d, "exclu");
    for (const h of [b, c, d]) {
      await expect(choisirFinal(connecte(moi), h.identifiant!)).rejects.toThrow("Ce match n’est plus disponible pour le choix final.");
    }
  });
  it("statut relu en base : exclu après l'ouverture de la page, choix refusé", async () => {
    const [moi, b] = [await femme(), await homme()];
    await matcher(moi, b);
    const session = connecte(moi);
    await changerStatut(moi, "exclu");
    await expect(choisirFinal(session, b.identifiant!))
      .rejects.toThrow("Ta participation doit être confirmée pour faire ton choix final.");
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-final.test.ts -t "choisirFinal"` → FAIL (module `@/lib/cloves/final` introuvable).
- [ ] **Step 3: Implémenter** `choisirFinal` dans `src/lib/cloves/final.ts` (`import "server-only"`) : contrôles 1 à 3 par `db` **avant** la transaction (sous PGlite, une requête `db` lancée pendant une transaction attend sans fin, et `sontMatches` lit par `db`) ; cible lue par colonnes (`id`, `statut`), jamais `select()` complet ; puis `db.transaction` : édition `for("update")` (sérialise avec `figerDuos`), contrôle 4, `insert … onConflictDoUpdate` sur `participantId` par `tx`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-final.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (seulement si l'utilisatrice l'a autorisé pour cette exécution) — `CLOVES : choix final parmi ses matchs`.

### Task 2: Duos figés et résultat du choix final

**Files:**
- Modify: `src/lib/cloves/final.ts`
- Test: `tests/cloves-final.test.ts`

**Interfaces:**
- Consumes : Task 1 ; tables `clovesDuos`, `clovesTachesFaites` ; `editionParId(id: number): Promise<EditionCloves | null>` (`editions.ts`).
- Produces (socle) :
  - `figerDuos(editionId: number): Promise<number>` — nombre de duos créés par cet appel (0 si déjà figés). Édition absente → `ErreurCloves` « Cette édition n’existe plus. » ; `new Date() < choixFinalFermeLe` → `ErreurCloves` « Le choix final n’est pas encore fermé. » sans rien marquer. Duo = choix réciproques entre deux participants `confirme` de l'édition, sans blocage dans un sens ni dans l'autre ; `femmeId` / `hommeId` selon le genre. Une seule fois par édition : marque `{ editionId, cle: "duos_figes" }` dans `clovesTachesFaites`.
  - `type ResultatFinal = { etat: "ouvert"; choix: string | null } | { etat: "duo"; identifiant: string } | { etat: "sans_duo" } | { etat: "pas_encore" }`
  - `resultatFinal(p: ParticipantConnecte): Promise<ResultatFinal>` — dans cet ordre : `p.statut !== "confirme"` ou `maintenant < choixFinalOuvertLe` → `pas_encore` ; `maintenant < choixFinalFermeLe` → `ouvert`, `choix` = identifiant de la cible du choix de p si elle est `confirme` et sans blocage entre eux, sinon `null` ; sinon `await figerDuos(p.editionId)` puis `duo` (identifiant de l'autre membre du duo de p) ou `sans_duo`. Dates seulement (pas `phaseEdition`) : le résultat reste lisible une fois l'édition archivée.

- [ ] **Step 1: Écrire les tests qui échouent** — à la suite de `tests/cloves-final.test.ts` (imports dynamiques `figerDuos`, `resultatFinal`) :

```ts
describe("figerDuos", () => {
  it("fige les choix réciproques entre matchs, une seule fois", async () => {
    const [a, c] = [await femme(), await femme()];
    const [b, d] = [await homme(), await homme()];
    await matcher(a, b);
    await matcher(c, d);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await choixFinal(c, d);
    await changerEdition(APRES_FERMETURE);
    expect(await figerDuos(edition.id)).toBe(1);
    expect(await duos()).toMatchObject([{ editionId: edition.id, femmeId: a.id, hommeId: b.id }]);
    await choixFinal(d, c); // arrivé après coup
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await duos()).toHaveLength(1);
  });
  it("choix réciproques mais blocage ou exclusion : pas de duo (Review Focus 2)", async () => {
    const [a, c] = [await femme(), await femme()];
    const [b, d] = [await homme(), await homme()];
    for (const [x, y] of [[a, b], [c, d]]) await matcher(x, y);
    for (const [x, y] of [[a, b], [b, a], [c, d], [d, c]]) await choixFinal(x, y);
    await bloquer(b, a);
    await changerStatut(d, "exclu");
    await changerEdition(APRES_FERMETURE);
    expect(await figerDuos(edition.id)).toBe(0);
    expect(await duos()).toEqual([]);
  });
  it("avant la fermeture : refusé, rien n'est figé", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await expect(figerDuos(edition.id)).rejects.toThrow("Le choix final n’est pas encore fermé.");
    await changerEdition(APRES_FERMETURE);
    expect(await figerDuos(edition.id)).toBe(1);
  });
  it("deux appels simultanés : un seul fige", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await changerEdition(APRES_FERMETURE);
    expect((await Promise.all([figerDuos(edition.id), figerDuos(edition.id)])).sort()).toEqual([0, 1]);
    expect(await duos()).toHaveLength(1);
  });
});

describe("resultatFinal", () => {
  it("avant l'ouverture : pas_encore ; pendant : ouvert, avec mon choix en cours", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await changerEdition(EN_ECHANGES);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "pas_encore" });
    await changerEdition(EN_CHOIX_FINAL);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: null });
    await choisirFinal(connecte(a), b.identifiant!);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: b.identifiant });
  });
  it("un choix vers un match bloqué ou exclu ensuite n'est plus le choix en cours (Review Focus 2)", async () => {
    const a = await femme();
    const [b, c] = [await homme(), await homme()];
    await matcher(a, b);
    await matcher(a, c);
    await choisirFinal(connecte(a), b.identifiant!);
    await bloquer(b, a);
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: null });
    await choisirFinal(connecte(a), c.identifiant!);
    await changerStatut(c, "exclu");
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "ouvert", choix: null });
  });
  it("après la fermeture, avant la tâche périodique : duos figés et duo affiché (Review Focus 1)", async () => {
    const [a, c] = [await femme(), await femme()];
    const b = await homme({ prenom: "Yao", nom: "Kouassi" });
    await matcher(a, b);
    await matcher(c, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await choixFinal(c, b);
    await changerEdition(APRES_FERMETURE);
    const resultat = await resultatFinal(connecte(a));
    expect(resultat).toEqual({ etat: "duo", identifiant: b.identifiant });
    for (const valeur of [b.id, "Yao", "Kouassi", b.email, b.telephone]) expect(JSON.stringify(resultat)).not.toContain(valeur);
    expect(await resultatFinal(connecte(b))).toEqual({ etat: "duo", identifiant: a.identifiant });
    expect(await resultatFinal(connecte(c))).toEqual({ etat: "sans_duo" });
    expect(await duos()).toHaveLength(1);
  });
  it("exclusion ou blocage après la fermeture : le duo figé reste affiché", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await changerEdition(APRES_FERMETURE);
    await figerDuos(edition.id);
    await bloquer(b, a);
    await changerStatut(b, "exclu");
    expect(await resultatFinal(connecte(a))).toEqual({ etat: "duo", identifiant: b.identifiant });
  });
  it("participant non confirmé : pas_encore", async () => {
    await changerEdition(APRES_FERMETURE);
    expect(await resultatFinal(connecte(await femme({ statut: "exclu" })))).toEqual({ etat: "pas_encore" });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-final.test.ts -t "figerDuos|resultatFinal"` → FAIL (`figerDuos` n'est pas une fonction).
- [ ] **Step 3: Implémenter** dans `final.ts` :
  - `figerDuos` : si la marque `duos_figes` existe déjà (lecture simple), `return 0` sans transaction ; sinon `db.transaction` où tout passe par `tx` : édition `for("update")`, contrôles, `insert` de la marque `onConflictDoNothing().returning()` (rien → `return 0`), puis une requête des paires (`clovesChoixFinaux` joint au choix inverse par un `alias`, aux deux participants `confirme`, `not exists` sur `clovesBlocages` dans les deux sens, en ne gardant que la ligne dont l'auteur est la femme) et une insertion groupée dans `clovesDuos`.
  - `resultatFinal` : `maintenant = new Date()` ; une requête pour `ouvert` (choix de p joint à sa cible, colonnes `identifiant` et `statut`, blocage en sous-requête) ; une pour `duo` (`clovesDuos` où `femmeId` ou `hommeId` = p, jointure sur l'autre, seule la colonne `identifiant`).
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-final.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : duos figés à la fermeture et résultat du choix final`.

### Task 3: Onglet Final de l'espace participant

**Files:**
- Modify: `src/app/cloves/espace/actions.ts`, `src/app/cloves/espace/layout.tsx`
- Create: `src/app/cloves/espace/final/page.tsx`, `src/app/cloves/espace/final/choix-final.tsx`
- Test: `tests/cloves-final-action.test.ts`

**Interfaces:**
- Consumes : Tasks 1–2 (`choisirFinal`, `resultatFinal`, `type ResultatFinal`) ; `exigerParticipant(): Promise<ParticipantConnecte>` (`sessions.ts`) ; `matchsDe(p: ParticipantConnecte): Promise<MatchAnonyme[]>`, `type MatchAnonyme` (`matchs.ts`, phase 3) ; `ErreurCloves` ; `formaterDate(date: Date)`, `formaterDateHeure(date: Date)` (`membres.ts`) ; phase 2 `OngletsCloves({ onglets }: { onglets: { libelle: string; href: string; disponible: boolean }[] })` (layout).
- Produces :
  - `choisirFinalCloves(identifiantCible: string): Promise<{ ok: true } | { ok: false; message: string }>` (`"use server"`, `src/app/cloves/espace/actions.ts`) — `exigerParticipant()` (jamais un participant venu du navigateur) ; identifiant hors `/^CLV-\d{3}$/` → `{ ok: false, message: "Ce match n’est plus disponible pour le choix final." }` sans requête ; `ErreurCloves` → `{ ok: false, message }` ; autre erreur relancée.
  - `ChoixFinalCloves({ options, choix }: { options: MatchAnonyme[]; choix: string | null })` (`"use client"`, `import type` de `MatchAnonyme`).

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-final-action.test.ts` : mock `@/lib/db` (patron) et

```ts
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  exigerParticipant: vi.fn(async () => base.participant),
}));
const { choisirFinalCloves } = await import("@/app/cloves/espace/actions");
// beforeEach : viderBase(db), base.participant = null ; dans, EN_ECHANGES, EN_CHOIX_FINAL recopiés de tests/cloves-final.test.ts
async function sessionDe(calendrier: Partial<typeof clovesEditions.$inferInsert>) {
  const edition = await creerEditionCloves(db, calendrier);
  const moi = await creerParticipantCloves(db, edition.id);
  const lui = await creerParticipantCloves(db, edition.id, { genre: "homme" });
  await db.insert(clovesSelections).values([
    { editionId: edition.id, auteurId: moi.id, cibleId: lui.id }, { editionId: edition.id, auteurId: lui.id, cibleId: moi.id },
  ]);
  base.participant = { ...moi, edition };
  return { moi, lui };
}

describe("choisirFinalCloves", () => {
  it("choisit au nom du participant de la session", async () => {
    const { moi, lui } = await sessionDe(EN_CHOIX_FINAL);
    expect(await choisirFinalCloves(lui.identifiant!)).toEqual({ ok: true });
    expect(await db.select().from(clovesChoixFinaux)).toMatchObject([{ participantId: moi.id, cibleId: lui.id }]);
  });
  it("identifiant mal formé : refusé, rien n'est enregistré", async () => {
    await sessionDe(EN_CHOIX_FINAL);
    expect(await choisirFinalCloves("Yao Kouassi")).toEqual({ ok: false, message: "Ce match n’est plus disponible pour le choix final." });
    expect(await db.select().from(clovesChoixFinaux)).toEqual([]);
  });
  it("erreur métier : son message est renvoyé", async () => {
    const { lui } = await sessionDe(EN_ECHANGES);
    expect(await choisirFinalCloves(lui.identifiant!)).toEqual({ ok: false, message: "Le choix final n’est pas ouvert en ce moment." });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-final-action.test.ts -t "choisirFinalCloves"` → FAIL (`choisirFinalCloves` n'est pas une fonction).
- [ ] **Step 3: Implémenter** la Server Function, puis l'interface (charte du socle : fond charbon, accents or, cartes `border-white/15`) :
  - `layout.tsx` : onglet Final `disponible: p.statut === "confirme"`.
  - `final/page.tsx` : `metadata = { title: "Choix final — CLOVES" }` ; `<Suspense>` (même attente que l'Accueil) → composant async : `exigerParticipant()`, `await connection()`. Dans cet ordre :
    - `statut !== "confirme"` → « Le choix final concerne les participants dont la participation est confirmée. »
    - `resultatFinal(p)` = `pas_encore` → « Le choix final ouvrira le {formaterDateHeure(choixFinalOuvertLe)} : tu pourras alors choisir une seule personne parmi tes matchs. »
    - `ouvert` → titre `font-titre` « Ton choix final » ; « Choisis une seule personne parmi tes matchs, jusqu’au {formaterDateHeure(choixFinalFermeLe)}. Tu peux changer d’avis jusque-là ; si votre choix est réciproque, vous formerez un duo le jour du rendez-vous. » ; options = `(await matchsDe(p)).filter((m) => !m.bloque)` ; vides → « Aucun match n’est disponible pour ton choix final, et ce n’est pas une fin : tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas. » ; sinon `<ChoixFinalCloves options={options} choix={resultat.choix} />`.
    - `duo` → titre « Vous vous êtes choisis mutuellement » ; « Ton choix final et celui de {identifiant} se rejoignent : vous formerez un duo le jour du rendez-vous. Vos identités se découvriront sur place. »
    - `sans_duo` → titre « Le choix final est fermé » ; « Pas de duo cette fois-ci, et ce n’est pas une fin : tous les participants se retrouvent au rendez-vous. Les plus belles rencontres arrivent souvent là où on ne les attend pas. »
    - puis, pour tout participant confirmé, encadré « Le rendez-vous » : `formaterDateHeure(rendezVousLe)`, « Lieu : {lieu} » si renseigné, « Tous les participants confirmés sont attendus au rendez-vous. »
  - `final/choix-final.tsx` : état `choix` initialisé par la prop, un seul `useTransition` ; en tête « Ton choix : {choix} » ou « Tu n’as pas encore fait ton choix. » ; une carte par option : « {identifiant} · {age} ans » (`font-titre text-sable`), intérêts en pastilles, présentation si non nulle ; l'option choisie porte la pastille or « Mon choix final » sans bouton ; les autres un bouton « Choisir {identifiant} » (« Choisir plutôt {identifiant} » si un choix existe), désactivé pendant l'envoi. Clic : `choisirFinalCloves(identifiant)` ; `ok` → `choix` mis à jour ; sinon le message dans un `role="alert"`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-final-action.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : onglet Final de l’espace participant`.

### Task 4: Emails d'ouverture, de résultat et de rappel (tâche périodique)

**Files:**
- Modify: `src/lib/notifications.ts`, `src/lib/cloves/taches.ts`, `src/lib/cloves/final.ts`
- Test: `tests/cloves-emails.test.ts` (phase 1), `tests/cloves-taches.test.ts` (phases 2–3)

**Interfaces:**
- Consumes : Task 2 (`figerDuos`) ; `avancerEditionsCloves(maintenant: Date): Promise<string[]>`, type interne `TacheCloves` (`executer(edition, maintenant)`), `TACHES_CLOVES`, `emailsDePhase(etape, phases, dateLimite)` (`taches.ts`, phases 2–3) ; `programmerNotification(tache: TacheNotification, delaiSecondes?)` (`jobs.ts`) ; `formaterDateHeure` ; `urlSite()` ; `echapper`, `gabarit` (privés de `notifications.ts`) ; modèle `cloves-phase` (`etape: "choix_final"`, texte écrit en phase 3).
- Produces :
  - `Notification` : `| { modele: "cloves-resultat"; email: string; prenom: string; titre: string; duo: boolean; date: string }` et `| { modele: "cloves-rappel"; email: string; prenom: string; titre: string; date: string; lieu: string | null }` (programmables : `TacheNotification` les inclut sans changement).
  - `final.ts` : `destinatairesChoixFinal(editionId: number): Promise<{ email: string; prenom: string }[]>` — participants `confirme` qui ont au moins un match (sélections réciproques avec un `confirme` de l'édition) sans blocage entre eux.
  - `taches.ts` : `emailsDePhase` gagne un 4ᵉ paramètre facultatif `destinataires: (edition: EditionCloves) => Promise<{ email: string; prenom: string }[]>` ; par défaut, les participants `confirme` (lecture actuelle de la phase 3, extraite en aide interne `confirmesDe(edition)`, qui renvoie aussi `id`).
  - `TACHES_CLOVES`, à la fin, dans cet ordre :

    | cle | échéance | executer |
    |---|---|---|
    | `email_choix_final` | `choixFinalOuvertLe` | `emailsDePhase("choix_final", ["choix_final"], (e) => e.choixFinalFermeLe, (e) => destinatairesChoixFinal(e.id))` |
    | `resultats_choix_final` | `choixFinalFermeLe` | `figerDuos(edition.id)` toujours ; puis, si `statut === "publiee"` et `maintenant < rendezVousLe`, un `cloves-resultat` par participant `confirme` (`duo` = il figure dans `clovesDuos`, `date` = `formaterDateHeure(rendezVousLe)`) |
    | `rappel_veille` | `rendezVousLe − 24 h` | si `statut === "publiee"` et `maintenant < rendezVousLe`, un `cloves-rappel` par participant `confirme` (`date` = `formaterDateHeure(rendezVousLe)`, `lieu`) |

    Chaque envoi dans son `try/catch` journalisé, comme `emailsDePhase`.

- [ ] **Step 1: Écrire les tests qui échouent** — dans `tests/cloves-emails.test.ts` (aides `envoi()` et `personne` de la phase 1) :

```ts
describe("e-mails CLOVES de fin d'aventure", () => {
  const date = "13 février 2027 — 18:00";
  it("résultat : duo", async () => {
    await envoyerNotification({ modele: "cloves-resultat", ...personne, duo: true, date });
    expect(envoi().sujet).toBe("CLOVES : vous vous êtes choisis mutuellement");
    expect(envoi().html).toContain(date);
    expect(envoi().texte).toMatch(/Voir mon résultat : https?:\/\/\S+\/cloves\/espace$/);
  });
  it("résultat : sans duo, message bienveillant et rendez-vous pour tous", async () => {
    await envoyerNotification({ modele: "cloves-resultat", ...personne, duo: false, date });
    expect(envoi().sujet).toBe("CLOVES : le résultat de ton choix final");
    expect(envoi().texte).toContain(`Tous les participants se retrouvent au rendez-vous du ${date}`);
    expect(envoi().texte).not.toContain("mutuellement");
  });
  it("rappel la veille : date, heure et lieu échappé ; sans lieu, pas de ligne « Lieu »", async () => {
    await envoyerNotification({ modele: "cloves-rappel", ...personne, date, lieu: "Cocody <Riviera>" });
    expect(envoi().sujet).toBe("CLOVES : rendez-vous demain !");
    expect(envoi().html).toContain(date);
    expect(envoi().html).toContain("Cocody &#60;Riviera&#62;");
    vi.mocked(envoyerEmail).mockReset();
    await envoyerNotification({ modele: "cloves-rappel", ...personne, date, lieu: null });
    expect(envoi().html).not.toContain("Lieu");
  });
});
```

  Dans `tests/cloves-taches.test.ts` (imports ajoutés : `clovesBlocages`, `clovesChoixFinaux`, `clovesDuos`, `clovesSelections`). Ces tests utilisent des dates **réelles** (`figerDuos` compare à l'heure du serveur) et appellent `avancerEditionsCloves(new Date())` :

```ts
describe("fin d'aventure", () => {
  const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
  /** Sélection passée ; choix final ouvert, fermé et rendez-vous à `n` jours d'ici. */
  const calendrier = (ouverture: number, fermeture: number, rdv: number) => ({
    inscriptionsFermeesLe: dans(-40), selectionOuverteLe: dans(-35), matchsRevelesLe: dans(-25),
    choixFinalOuvertLe: dans(ouverture), choixFinalFermeLe: dans(fermeture), rendezVousLe: dans(rdv),
  });
  type Envoi<M extends TacheNotification["modele"]> = Extract<TacheNotification, { modele: M }>;
  const envois = <M extends TacheNotification["modele"]>(modele: M) =>
    vi.mocked(programmerNotification).mock.calls.map(([t]) => t).filter((t): t is Envoi<M> => t.modele === modele);
  const matcher = (a: ParticipantCloves, b: ParticipantCloves) => db.insert(clovesSelections).values([
    { editionId: a.editionId, auteurId: a.id, cibleId: b.id }, { editionId: a.editionId, auteurId: b.id, cibleId: a.id },
  ]);
  const choixFinal = (a: ParticipantCloves, b: ParticipantCloves) =>
    db.insert(clovesChoixFinaux).values({ participantId: a.id, editionId: a.editionId, cibleId: b.id });

  it("ouverture du choix final : e-mail aux seuls participants qui ont un match disponible (Review Focus 3)", async () => {
    const e = await creerEditionCloves(db, calendrier(-0.01, 3, 10));
    const [a, c] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id)];
    const [b, d] = [await creerParticipantCloves(db, e.id, { genre: "homme" }), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await creerParticipantCloves(db, e.id, { genre: "homme" }); // aucun match
    await matcher(a, b);
    await matcher(c, d);
    await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: d.id, cibleId: c.id });
    expect(await avancerEditionsCloves(new Date())).toContain("email_choix_final");
    const ouverture = () => envois("cloves-phase").filter((t) => t.etape === "choix_final");
    expect(ouverture().map((t) => t.email).sort()).toEqual([a.email, b.email].sort());
    expect(ouverture()[0]).toMatchObject({ titre: e.titre, dateLimite: formaterDateHeure(e.choixFinalFermeLe) });
    await avancerEditionsCloves(new Date());
    expect(ouverture()).toHaveLength(2);
  });
  it("fermeture du choix final : duos figés, résultat à chaque confirmé, une seule fois", async () => {
    const e = await creerEditionCloves(db, calendrier(-5, -0.01, 6));
    const [a, c] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id)];
    const b = await creerParticipantCloves(db, e.id, { genre: "homme" });
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "exclu" });
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    expect(await avancerEditionsCloves(new Date())).toContain("resultats_choix_final");
    expect(await db.select().from(clovesDuos)).toHaveLength(1);
    const resultat = (p: ParticipantCloves, duo: boolean): Envoi<"cloves-resultat"> => ({ modele: "cloves-resultat",
      email: p.email, prenom: p.prenom, titre: e.titre, duo, date: formaterDateHeure(e.rendezVousLe) });
    expect(envois("cloves-resultat")).toEqual(expect.arrayContaining([resultat(a, true), resultat(b, true), resultat(c, false)]));
    expect(envois("cloves-resultat")).toHaveLength(3);
    await avancerEditionsCloves(new Date());
    expect(envois("cloves-resultat")).toHaveLength(3);
  });
  it("la veille du rendez-vous : rappel avec date, heure et lieu aux participants confirmés", async () => {
    const e = await creerEditionCloves(db, { ...calendrier(-8, -4, 0.5), lieu: "Abidjan, Cocody" });
    const p = await creerParticipantCloves(db, e.id);
    await creerParticipantCloves(db, e.id, { genre: "homme", statut: "exclu" });
    expect(await avancerEditionsCloves(new Date())).toContain("rappel_veille");
    expect(envois("cloves-rappel")).toEqual([{ modele: "cloves-rappel", email: p.email, prenom: p.prenom, titre: e.titre,
      date: formaterDateHeure(e.rendezVousLe), lieu: "Abidjan, Cocody" }]);
  });
  it("en retard après le rendez-vous : duos figés, mais ni résultat ni rappel périmé", async () => {
    const e = await creerEditionCloves(db, calendrier(-8, -4, -0.1));
    const [a, b] = [await creerParticipantCloves(db, e.id), await creerParticipantCloves(db, e.id, { genre: "homme" })];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    expect(await avancerEditionsCloves(new Date())).toEqual(expect.arrayContaining(["resultats_choix_final", "rappel_veille"]));
    expect(await db.select().from(clovesDuos)).toHaveLength(1);
    expect([...envois("cloves-resultat"), ...envois("cloves-rappel")]).toEqual([]);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-emails.test.ts tests/cloves-taches.test.ts -t "fin d'aventure"` → FAIL (modèles `cloves-resultat` / `cloves-rappel` inconnus, clé `email_choix_final` absente).
- [ ] **Step 3: Implémenter** `destinatairesChoixFinal` (une requête : `exists` sur deux sélections réciproques avec un `confirme`, `not exists` sur les blocages dans les deux sens), le 4ᵉ paramètre de `emailsDePhase`, les trois tâches (exécuteurs internes `annoncerResultats` et `rappelerRendezVous` ; journal `CLOVES : {n} duo(s) figé(s)`), et les deux cas de `notifications.ts` (prénom, titre, date, lieu passés par `echapper` ; « Bonjour {prénom}, » en premier paragraphe ; bouton → `${urlSite()}/cloves/espace`) :
  - `cloves-resultat`, `duo` vrai — sujet « CLOVES : vous vous êtes choisis mutuellement » ; « Le choix final de <strong>CLOVES · {titre}</strong> est fermé, et votre choix est réciproque : vous vous êtes choisis mutuellement ! » · « Vous formerez un duo le jour du rendez-vous, le <strong>{date}</strong>. Vos identités se découvriront sur place : d’ici là, garde le secret. » ; bouton « Voir mon résultat ».
  - `cloves-resultat`, `duo` faux — sujet « CLOVES : le résultat de ton choix final » ; « Le choix final de <strong>CLOVES · {titre}</strong> est fermé. Pas de duo cette fois-ci, et ce n’est pas une fin. » · « Tous les participants se retrouvent au rendez-vous du <strong>{date}</strong> : les plus belles rencontres arrivent souvent là où on ne les attend pas. » ; bouton « Voir mon espace ».
  - `cloves-rappel` — sujet « CLOVES : rendez-vous demain ! » ; « C’est demain : le rendez-vous de <strong>CLOVES · {titre}</strong> t’attend le <strong>{date}</strong>. » · si `lieu` : « Lieu : <strong>{lieu}</strong> » · « L’équipe CLANS t’accueille sur place. Jusqu’à la rencontre, ton identifiant reste ton seul nom. » ; bouton « Mon aventure CLOVES ».
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-emails.test.ts tests/cloves-taches.test.ts` → PASS (les tests des phases 2 et 3 restent verts : leurs échéances simulées précèdent `choixFinalOuvertLe`).
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : e-mails d’ouverture du choix final, de résultat et de rappel`.

### Task 5: Purge 90 jours après le rendez-vous et statistiques figées

**Files:**
- Create: `src/lib/cloves/purge.ts`
- Modify: `src/lib/cloves/taches.ts`, `src/lib/cloves/statistiques.ts`, `src/app/admin/(gestion)/cloves/page.tsx`, `src/app/admin/(gestion)/cloves/profils/page.tsx`, `src/app/admin/(gestion)/cloves/matching/page.tsx`
- Test: `tests/cloves-purge.test.ts`, `tests/cloves-statistiques.test.ts` (phases 1 et 3)

**Interfaces:**
- Consumes : tables `clovesEditions` (dont la colonne du socle `statistiquesFigees`, jsonb facultatif, typée `unknown` par Drizzle), `clovesParticipants`, `clovesMessages`, `clovesSignalements`, `clovesSelections`, `clovesBlocages`, `clovesChoixFinaux`, `clovesDuos`, `clovesPaiements`, `clovesExclusions` ; `ErreurCloves`, `editionParId`, `type EditionCloves` ; Task 4 (`TACHES_CLOVES`) ; `statistiquesEdition(editionId: number): Promise<StatistiquesEdition>`, `statistiquesProfils(editionId: number): Promise<StatistiquesProfils>`, `type StatistiquesEdition`, `type StatistiquesProfils` (`statistiques.ts`, phases 1–4) ; `compteursMatching(editionId: number): Promise<CompteursMatching>`, `type CompteursMatching` (`matchs.ts`, phase 3) ; fabriques `creerEditionCloves`, `creerParticipantCloves`.
- Produces (hors socle, fichiers du socle) :
  - `purge.ts` : `export const JOURS_AVANT_PURGE = 90;`
  - `statistiques.ts` : `export type StatistiquesFigees = { edition: StatistiquesEdition; matching: CompteursMatching; profils: StatistiquesProfils; duos: number }` (`import type { CompteursMatching } from "./matchs"`) ; `statistiquesFigeesDe(edition: Pick<EditionCloves, "statistiquesFigees">): StatistiquesFigees | null` — lecture typée de la colonne (`null` tant que l'édition n'est pas purgée), sans requête.
  - `purgerEdition(editionId: number): Promise<number>` — nombre de participants marqués par cet appel. Édition absente → `ErreurCloves` « Cette édition n’existe plus. » ; `new Date() < rendezVousLe + 90 j` → `ErreurCloves` « Les données d’une édition ne se purgent que 90 jours après son rendez-vous. » (rien n'est touché, aucun relevé écrit). Si `statistiquesFigees` de l'édition est null : relevé calculé **avant** la transaction, par `db` : `{ edition: statistiquesEdition(id), matching: compteursMatching(id), profils: statistiquesProfils(id), duos: nombre de lignes de clovesDuos de l'édition }`. Une transaction : d'abord, si un relevé a été calculé, `statistiquesFigees = relevé` **seulement si la colonne est encore null** (un second passage ou un appel concurrent ne l'écrase jamais) ; puis suppression des signalements, messages, sélections, blocages, choix finaux et duos de l'édition, puis participants de l'édition dont `purgeLe` est null : `presentation = null`, `dateNaissance = null`, `interets = {}`, `purgeLe = now()`. Identité, `statut`, `identifiant`, paiements, exclusions et `cloves_taches_faites` intacts.
  - `statistiquesProfils` (phase 3, signature inchangée) : ignore les participants dont `dateNaissance` est null (participants purgés) — jamais `ageLe` sur une date absente, jamais de `!` sur `dateNaissance`.
  - `TACHES_CLOVES`, en dernier : clé `purge`, échéance `rendezVousLe` + `JOURS_AVANT_PURGE` jours, exécuteur qui appelle `purgerEdition(edition.id)` et journalise `CLOVES : édition {id} purgée ({n} participant(s))`.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-purge.test.ts`, en-tête du patron (mocks `@/lib/db` et `@/lib/jobs` : `programmerNotification: vi.fn()`) ; imports dynamiques `purgerEdition` (`@/lib/cloves/purge`), `avancerEditionsCloves` (`@/lib/cloves/taches`) ; import statique `clovesEditions` en plus des tables utilisées :

```ts
const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
/** Calendrier entièrement passé, rendez-vous il y a `jours` jours. */
const passee = (jours: number) => ({ inscriptionsFermeesLe: dans(-jours - 40), selectionOuverteLe: dans(-jours - 35),
  matchsRevelesLe: dans(-jours - 25), choixFinalOuvertLe: dans(-jours - 10), choixFinalFermeLe: dans(-jours - 7),
  rendezVousLe: dans(-jours) });
async function remplir(e: EditionCloves) {
  const a = await creerParticipantCloves(db, e.id);
  const b = await creerParticipantCloves(db, e.id, { genre: "homme" });
  const refuse = await creerParticipantCloves(db, e.id, { statut: "refuse", identifiant: null });
  await db.insert(clovesSelections).values([{ editionId: e.id, auteurId: a.id, cibleId: b.id }, { editionId: e.id, auteurId: b.id, cibleId: a.id }]);
  await db.insert(clovesBlocages).values({ editionId: e.id, auteurId: a.id, cibleId: b.id });
  const [m] = await db.insert(clovesMessages).values({ editionId: e.id, expediteurId: a.id, destinataireId: b.id, contenu: "Bonjour !" }).returning();
  await db.insert(clovesSignalements).values({ editionId: e.id, messageId: m.id, auteurId: b.id, cibleId: a.id, motif: "Insistant" });
  await db.insert(clovesChoixFinaux).values([{ participantId: a.id, editionId: e.id, cibleId: b.id }, { participantId: b.id, editionId: e.id, cibleId: a.id }]);
  await db.insert(clovesDuos).values({ editionId: e.id, femmeId: a.id, hommeId: b.id });
  await db.insert(clovesPaiements).values({ reference: `CLANS-CLV-P${e.id}`, participantId: a.id, editionId: e.id, montant: 25000,
    tarif: "non_membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "2250101010101", statut: "reussi" });
  await db.insert(clovesExclusions).values({ editionId: e.id, email: "exclu@example.com", telephone: "2250909090909", motif: "Insultes" });
  return { a, b, refuse };
}
const affinites = async (editionId: number) => Promise.all([clovesSelections, clovesBlocages, clovesMessages,
  clovesSignalements, clovesChoixFinaux, clovesDuos].map((t) => db.$count(t, eq(t.editionId, editionId))));
const participantsDe = (editionId: number) => db.select().from(clovesParticipants).where(eq(clovesParticipants.editionId, editionId));
const releveDe = async (editionId: number) =>
  (await db.select({ releve: clovesEditions.statistiquesFigees }).from(clovesEditions).where(eq(clovesEditions.id, editionId)))[0].releve;

describe("purgerEdition", () => {
  it("supprime affinités et profils, garde identité, statut, paiements et exclusions ; refusés compris ; relevé des statistiques figé avant (Review Focus 6)", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    const { a, refuse } = await remplir(e);
    const autre = await creerEditionCloves(db, passee(10));
    await remplir(autre);
    expect(await purgerEdition(e.id)).toBe(3);
    expect(await releveDe(e.id)).toMatchObject({
      edition: { confirmes: { femmes: 1, hommes: 1, total: 2 }, matchs: 1 },
      matching: { participants: 2, selections: 2, matchs: 1, sansMatch: 0 },
      profils: { genres: { femmes: 1, hommes: 1, total: 2 } },
      duos: 1,
    });
    expect(JSON.stringify(await releveDe(e.id))).not.toMatch(/CLV-|@example\.com|Koné/);
    expect(await releveDe(autre.id)).toBeNull();
    expect(await affinites(e.id)).toEqual([0, 0, 0, 0, 0, 0]);
    const apres = await participantsDe(e.id);
    for (const p of apres) expect(p).toMatchObject({ presentation: null, dateNaissance: null, interets: [], purgeLe: expect.any(Date) });
    expect(apres.find((p) => p.id === a.id)).toMatchObject({ prenom: a.prenom, nom: a.nom, email: a.email,
      telephone: a.telephone, statut: "confirme", identifiant: a.identifiant });
    expect(apres.find((p) => p.id === refuse.id)?.statut).toBe("refuse");
    expect(await db.$count(clovesPaiements, eq(clovesPaiements.editionId, e.id))).toBe(1);
    expect(await db.$count(clovesExclusions)).toBe(2);
    expect(await affinites(autre.id)).toEqual([2, 1, 1, 1, 2, 1]);
    expect((await participantsDe(autre.id)).every((p) => p.purgeLe === null && p.dateNaissance !== null)).toBe(true);
  });
  it("une seule fois : un second passage ne change rien (relevé compris, jamais remplacé par des zéros)", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
    await remplir(e);
    await purgerEdition(e.id);
    const dates = (await participantsDe(e.id)).map((p) => p.purgeLe);
    const releve = await releveDe(e.id);
    expect(releve).toMatchObject({ matching: { matchs: 1 }, duos: 1 });
    expect(await purgerEdition(e.id)).toBe(0);
    expect((await participantsDe(e.id)).map((p) => p.purgeLe)).toEqual(dates);
    expect(await releveDe(e.id)).toEqual(releve);
  });
  it("moins de 90 jours après le rendez-vous : refusé, rien n'est supprimé ni figé", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee", ...passee(89) });
    await remplir(e);
    await expect(purgerEdition(e.id)).rejects.toThrow("Les données d’une édition ne se purgent que 90 jours après son rendez-vous.");
    expect(await affinites(e.id)).toEqual([2, 1, 1, 1, 2, 1]);
    expect(await releveDe(e.id)).toBeNull();
  });
});

it("tâche périodique : purge à J+90, même une édition archivée ; pas avant", async () => {
  const vieille = await creerEditionCloves(db, { statut: "archivee", ...passee(91) });
  const recente = await creerEditionCloves(db, { statut: "archivee", ...passee(60) });
  await remplir(vieille);
  await remplir(recente);
  expect(await avancerEditionsCloves(new Date())).toContain("purge");
  expect((await affinites(vieille.id))[2]).toBe(0);
  expect((await affinites(recente.id))[2]).toBe(1);
  expect(await releveDe(vieille.id)).toMatchObject({ matching: { matchs: 1 }, duos: 1 });
  expect(await releveDe(recente.id)).toBeNull();
});
```

  Dans `tests/cloves-statistiques.test.ts`, à la suite du `describe("statistiquesProfils")` de la phase 3 :

```ts
it("statistiquesProfils : participant purgé (date de naissance effacée) ignoré, sans erreur (Review Focus 6)", async () => {
  const e = await creerEditionCloves(db);
  await creerParticipantCloves(db, e.id, { interets: ["Danse", "Musique", "Voyages"] });
  await creerParticipantCloves(db, e.id, { genre: "homme", dateNaissance: null, interets: [], presentation: null, purgeLe: new Date() });
  const stats = await statistiquesProfils(e.id);
  expect(stats.genres).toEqual({ femmes: 1, hommes: 0, total: 1 });
  expect(stats.ages.reduce((n, t) => n + t.femmes + t.hommes, 0)).toBe(1);
  expect(stats.interets.find((i) => i.interet === "Danse")).toEqual({ interet: "Danse", femmes: 1, hommes: 0, total: 1 });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-purge.test.ts tests/cloves-statistiques.test.ts -t "purg"` → FAIL (module `@/lib/cloves/purge` introuvable ; `statistiquesProfils` compte le participant purgé ou plante sur `ageLe(null, …)` — si la phase 3 l'ignorait déjà, ce test-là est vert d'emblée et le reste sans changement).
- [ ] **Step 3: Implémenter** :
  - `statistiques.ts` : `type StatistiquesFigees`, `statistiquesFigeesDe` (`edition.statistiquesFigees as StatistiquesFigees | null`, seul transtypage de la colonne) ; dans l'agrégation de `statistiquesProfils`, une ligne dont `dateNaissance` est null est ignorée entièrement (genre, âge, intérêts) par `if (dateNaissance === null) continue;` avant `ageLe` — aucun `!` sur `dateNaissance`.
  - `src/lib/cloves/purge.ts` (`import "server-only"`) : édition lue et contrôles par `db` ; si `edition.statistiquesFigees === null`, relevé calculé par `db` **avant** la transaction (sous PGlite, une requête `db` lancée pendant une transaction attend sans fin, et `statistiquesEdition`, `compteursMatching`, `statistiquesProfils` lisent par `db`) : `{ edition: await statistiquesEdition(id), matching: await compteursMatching(id), profils: await statistiquesProfils(id), duos: await db.$count(clovesDuos, eq(clovesDuos.editionId, id)) }` ; puis `db.transaction` où tout passe par `tx` : `update(clovesEditions).set({ statistiquesFigees: releve }).where(and(eq(clovesEditions.id, id), isNull(clovesEditions.statistiquesFigees)))` en premier (seulement si un relevé a été calculé), puis les suppressions (signalements avant messages) ; `update … returning({ id })` pour le décompte. Ajouter la tâche `purge` en fin de `TACHES_CLOVES`.
  - Pages admin d'une édition purgée — dans chacune, `const releve = statistiquesFigeesDe(edition);` (l'édition vient déjà de `editionChoisie`) et, si `releve` n'est pas nul, ligne sous l'`EnTete` : « Données d’affinité purgées 90 jours après le rendez-vous : chiffres figés au moment de la purge. » :
    - tableau de bord `cloves/page.tsx` : tuiles lues dans `releve?.edition ?? await statistiquesEdition(edition.id)` (les tuiles et liens des phases 1 à 4 ne changent pas) ;
    - `profils/page.tsx` : `releve?.profils ?? await statistiquesProfils(edition.id)` (même affichage, même `Vide` si `genres.total === 0`) ;
    - `matching/page.tsx` : `releve?.matching ?? await compteursMatching(edition.id)` (mêmes tuiles).
    La page Rendez-vous (créée en Task 7) lit le même relevé.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-purge.test.ts tests/cloves-taches.test.ts tests/cloves-statistiques.test.ts tests/cloves-matchs.test.ts` → PASS (tests des phases 1 à 4 compris).
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : purge des données 90 jours après le rendez-vous, statistiques de l’édition figées`.

### Task 6: Espace après le rendez-vous (lecture seule, 30 jours)

**Files:**
- Modify: `src/lib/cloves/regles.ts`, `src/lib/cloves/sessions.ts`, `src/lib/suivi.ts`, `src/app/cloves/espace/layout.tsx`, `src/app/cloves/espace/page.tsx`
- Create: `src/app/cloves/terminee/page.tsx`
- Test: `tests/cloves-espace.test.ts` (phase 2), `tests/cloves-sessions.test.ts` (phase 2), `tests/suivi.test.ts` (phase 1)

**Interfaces:**
- Consumes : `type CalendrierEdition` (`regles.ts`) ; `participantConnecte`, `exigerParticipant(): Promise<ParticipantConnecte>` (`sessions.ts`, phase 2) ; `estPageSuivie(pathname: string): boolean` (`suivi.ts`) ; aides `connecter`, `pot`, mock de `redirect` de `tests/cloves-sessions.test.ts` (phase 2) ; `formaterDate`.
- Produces :
  - `regles.ts` (hors socle, pur) : `export const JOURS_CONSULTATION_ESPACE = 30;` ; `export type EtatEspace = "ouvert" | "lecture_seule" | "termine";` ; `finConsultationEspace(edition: Pick<CalendrierEdition, "rendezVousLe">): Date` (= `rendezVousLe` + 30 jours) ; `etatEspace(edition: Pick<CalendrierEdition, "rendezVousLe" | "finLe">, maintenant: Date): EtatEspace` — `ouvert` avant la fin du rendez-vous (`finLe ?? rendezVousLe + 6 h`, même règle que `phaseEdition`), `lecture_seule` avant `finConsultationEspace`, `termine` ensuite.
  - `exigerParticipant()` (signature du socle inchangée) : après le participant trouvé, `etatEspace(p.edition, new Date()) === "termine"` → `redirect("/cloves/terminee")`. Pas de `connection()` ici (elle lève hors requête, donc dans les tests) : `new Date()` suit la lecture des cookies par `participantConnecte`, qui arrête déjà le pré-rendu.
  - `estPageSuivie` : faux aussi pour `/cloves/terminee`.
  - Page `/cloves/terminee`.

- [ ] **Step 1: Écrire les tests qui échouent** — dans `tests/cloves-espace.test.ts` (imports `etatEspace`, `finConsultationEspace`) :

```ts
describe("etatEspace", () => {
  const edition = { rendezVousLe: new Date("2027-02-13T18:00:00Z"), finLe: new Date("2027-02-14T01:00:00Z") };
  it.each([
    ["2027-02-13T20:00:00Z", "ouvert"], ["2027-02-14T00:59:00Z", "ouvert"], ["2027-02-14T01:00:00Z", "lecture_seule"],
    ["2027-03-15T17:59:00Z", "lecture_seule"], ["2027-03-15T18:00:00Z", "termine"],
  ])("à %s : %s", (quand, etat) => expect(etatEspace(edition, new Date(quand))).toBe(etat));
  it("sans heure de fin : lecture seule 6 heures après le début du rendez-vous", () => {
    const sansFin = { ...edition, finLe: null };
    expect(etatEspace(sansFin, new Date("2027-02-13T23:59:00Z"))).toBe("ouvert");
    expect(etatEspace(sansFin, new Date("2027-02-14T00:00:00Z"))).toBe("lecture_seule");
  });
  it("consultable jusqu'à 30 jours après le rendez-vous", () => {
    expect(finConsultationEspace(edition)).toEqual(new Date("2027-03-15T18:00:00Z"));
  });
});
```

  Dans `tests/cloves-sessions.test.ts` :

```ts
describe("exigerParticipant après le rendez-vous", () => {
  const rendezVousIlYA = (jours: number) =>
    creerEditionCloves(db, { statut: "archivee", rendezVousLe: new Date(Date.now() - jours * 86_400_000) });
  it("29 jours après le rendez-vous : l'espace reste ouvert", async () => {
    const p = await creerParticipantCloves(db, (await rendezVousIlYA(29)).id, { email: "awa@example.com" });
    await connecter("awa@example.com");
    expect((await exigerParticipant()).id).toBe(p.id);
  });
  it("au-delà de 30 jours : renvoie vers « Cette édition est terminée »", async () => {
    await creerParticipantCloves(db, (await rendezVousIlYA(31)).id, { email: "awa@example.com" });
    await connecter("awa@example.com");
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/terminee");
  });
});
```

  Dans `tests/suivi.test.ts`, ajouter `["/cloves/terminee", false]` au tableau.
- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-espace.test.ts tests/cloves-sessions.test.ts tests/suivi.test.ts -t "etatEspace|après le rendez-vous|estPageSuivie"` → FAIL (`etatEspace` non exporté, pas de redirection, `/cloves/terminee` suivie).
- [ ] **Step 3: Implémenter** les fonctions, la redirection, le préfixe non suivi (et le commentaire d'en-tête de `suivi.ts`), puis :
  - `src/app/cloves/terminee/page.tsx` (statique, sans données) : `metadata = { title: "CLOVES — édition terminée", robots: { index: false } }` ; fond charbon, accents or ; « Une expérience signée CLANS » ; titre `font-titre` « Cette édition est terminée » ; « Merci d’avoir vécu l’aventure CLOVES. Ton espace est resté consultable 30 jours après le rendez-vous : il est maintenant fermé. » ; lien « Découvrir CLOVES » → `/cloves`.
  - `layout.tsx` (`EnTeteEspace`) : après `exigerParticipant()`, `await connection()` ; si `etatEspace(p.edition, new Date()) === "lecture_seule"`, bandeau sous les onglets : « Le rendez-vous a eu lieu : ton espace reste consultable, en lecture seule, jusqu’au {formaterDate(finConsultationEspace(p.edition))}. »
  - `page.tsx` (Accueil) : la ligne « Phase en cours : … » ne s'affiche que si `etatEspace(p.edition, maintenant) === "ouvert"` (une édition archivée après son rendez-vous afficherait sinon « Bientôt »).
  - Rien à changer dans les autres onglets : après le rendez-vous, sélection (phase 3), messagerie (phase 4, « Les échanges sont terminés. ») et choix final (Task 1) sont déjà fermés côté serveur.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-espace.test.ts tests/cloves-sessions.test.ts tests/suivi.test.ts` → PASS (tests des phases 1 et 2 compris).
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : espace en lecture seule après le rendez-vous, fermé au bout de 30 jours`.

### Task 7: Admin — Choix finaux et rendez-vous

**Files:**
- Modify: `src/lib/cloves/final.ts`, `src/app/admin/(gestion)/cloves/navigation-cloves.tsx`, `src/app/admin/(gestion)/cloves/selecteur-edition.tsx`
- Create: `src/app/admin/(gestion)/cloves/rendez-vous/page.tsx`
- Test: `tests/cloves-final.test.ts`

**Interfaces:**
- Consumes : Task 2 (`figerDuos`) ; Task 5 (`statistiquesFigeesDe(edition): StatistiquesFigees | null`, `statistiques.ts`) ; `editionParId`, `listeEditions(): Promise<EditionCloves[]>`, `ErreurCloves` (`editions.ts`) ; phase 1 `editionChoisie(editions: EditionCloves[], parametre: string | string[] | undefined): EditionCloves | null`, `NavigationCloves({ actif, editionId })`, `SelecteurEdition({ editions, editionId, chemin })`, `type GenreCloves`, `type StatutParticipant` ; `EnTete`, `Carte`, `Vide`, `ChargementPage` (`ui.tsx`) ; `formaterDate`, `formaterDateHeure`.
- Produces :
  - `type PersonneRendezVous = { identifiant: string | null; prenom: string; nom: string; email: string; telephone: string; genre: GenreCloves; statut: StatutParticipant }`
  - `type RendezVousAdmin = { disponible: false; ouvertLe: Date } | { disponible: true; duos: { femme: PersonneRendezVous; homme: PersonneRendezVous }[]; confirmes: PersonneRendezVous[]; purgeeLe: Date | null }`
  - `rendezVousAdmin(editionId: number): Promise<RendezVousAdmin>` — édition absente → `ErreurCloves` « Cette édition n’existe plus. » ; `new Date() < choixFinalFermeLe` → `{ disponible: false, ouvertLe: choixFinalFermeLe }` **sans lire aucun participant ni figer** ; sinon `figerDuos(editionId)`, puis duos (identités réelles et `identifiant` des deux, triés par identifiant de la femme), participants `confirme` triés par `nom` puis `prenom`, `purgeeLe` = plus grand `purgeLe` des participants de l'édition.
  - `NavigationCloves` : `actif` accepte `"rendez-vous"`, lien « Choix finaux et rendez-vous » → `/admin/cloves/rendez-vous?edition={id}`, après les rubriques existantes ; `SelecteurEdition` : `chemin` accepte `"/admin/cloves/rendez-vous"`.

- [ ] **Step 1: Écrire les tests qui échouent** — à la suite de `tests/cloves-final.test.ts` (import dynamique `rendezVousAdmin`) :

```ts
describe("rendezVousAdmin", () => {
  it("avant la fermeture du choix final : indisponible, rien n'est figé (Review Focus 4)", async () => {
    const [a, b] = [await femme(), await homme()];
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    expect(await rendezVousAdmin(edition.id)).toEqual({ disponible: false, ouvertLe: edition.choixFinalFermeLe });
    expect(await duos()).toEqual([]);
  });
  it("après la fermeture : duos avec identités réelles et CLV, confirmés de l'édition pour l'accueil", async () => {
    const a = await femme({ prenom: "Ama", nom: "Yao" });
    const b = await homme({ prenom: "Koffi", nom: "Bamba" });
    await femme({ statut: "exclu" });
    await homme({ statut: "annule", identifiant: null });
    const autre = await creerEditionCloves(db, { statut: "archivee", ...APRES_FERMETURE });
    await creerParticipantCloves(db, autre.id, { nom: "Autre" });
    await matcher(a, b);
    await choixFinal(a, b);
    await choixFinal(b, a);
    await changerEdition(APRES_FERMETURE);
    const personne = (p: ParticipantCloves) => ({ identifiant: p.identifiant, prenom: p.prenom, nom: p.nom,
      email: p.email, telephone: p.telephone, genre: p.genre, statut: "confirme" as const });
    expect(await rendezVousAdmin(edition.id)).toEqual({ disponible: true, duos: [{ femme: personne(a), homme: personne(b) }],
      confirmes: [personne(b), personne(a)], purgeeLe: null });
  });
  it("édition inconnue : erreur", async () => {
    await expect(rendezVousAdmin(999_999)).rejects.toThrow("Cette édition n’existe plus.");
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-final.test.ts -t "rendezVousAdmin"` → FAIL (`rendezVousAdmin` n'est pas une fonction).
- [ ] **Step 3: Implémenter** `rendezVousAdmin` (duos : `clovesDuos` joint deux fois à `clovesParticipants` par `alias`, colonnes de `PersonneRendezVous` seulement), puis :
  - `rendez-vous/page.tsx` : `metadata = { title: "CLOVES — rendez-vous" }` ; `RendezVousClovesAdmin({ searchParams }: PageProps<"/admin/cloves/rendez-vous">)` → `<Suspense fallback={<ChargementPage />}>` ; même ouverture que `paiements/page.tsx` (phase 2 : `listeEditions()`, `editionChoisie`, aucune édition → `Vide` « Aucune édition CLOVES : crée la première. ») ; `await connection()` avant `rendezVousAdmin` ; `EnTete` « CLOVES — choix finaux et rendez-vous », texte « Les duos et la liste d’accueil du jour J. La correspondance entre identifiants et identités n’apparaît qu’après la fermeture du choix final. » ; `SelecteurEdition` (`chemin="/admin/cloves/rendez-vous"`), `NavigationCloves actif="rendez-vous"`. Carte « Rendez-vous » : `formaterDateHeure(rendezVousLe)`, `lieu` ou « Lieu non renseigné ». `disponible` faux → `Vide` « Disponible après la fermeture du choix final, le {formaterDateHeure(ouvertLe)}. ». Sinon, édition purgée (`statistiquesFigeesDe(edition)` non nul, Task 5) → carte « Duos ({releve.duos}) » avec « Données d’affinité purgées{purgeeLe ? ` le ${formaterDate(purgeeLe)}` : ""}, 90 jours après le rendez-vous : seul le nombre de duos est conservé. » ; sinon carte « Duos ({n}) » : par duo, deux lignes « {identifiant} · {prénom} {nom} · {téléphone} · {email} », mention « Exclu » / « Annulé » si `statut` ≠ `confirme` (l'équipe gère ces cas à la main) ; aucun duo → « Aucun duo pour cette édition. ». Carte « Participants confirmés ({n}) — accueil du jour J » : tableau Identifiant · Prénom et nom · Genre (« Femme » / « Homme ») · Téléphone · Email ; vide → « Aucun participant confirmé. »
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-final.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : choix finaux et rendez-vous dans l’admin`.

### Task 8: Archivage d'une édition

**Files:**
- Modify: `src/lib/cloves/editions.ts`, `src/app/admin/(gestion)/cloves/actions.ts`, `src/app/admin/(gestion)/cloves/editions/[id]/page.tsx`
- Test: `tests/cloves-editions.test.ts` (phase 1)

**Interfaces:**
- Consumes : `publierEdition(id: number): Promise<void>` (socle, phase 1) ; `phaseEdition` ; `ErreurCloves` ; table `clovesParticipants` ; phase 1 : utilitaire privé de `cloves/actions.ts`, `type EtatAction` (`src/app/admin/(gestion)/actions.ts`), `FormulaireAdmin({ action, children, className?, confirmation?, discret? })`, `BoutonEnvoi({ children, style?, className? })` (`formulaire.tsx`) ; aides `dans`, `lireEdition` de `tests/cloves-editions.test.ts`.
- Produces :
  - `archiverEdition(id: number): Promise<void>` (hors socle, `editions.ts`) — erreurs `ErreurCloves`, dans cet ordre : absente → « Cette édition n’existe plus. » ; déjà `archivee` → « Cette édition est déjà archivée. » ; `publiee` avec au moins une inscription active (statut ni `refuse` ni `annule`) et `phaseEdition(edition, new Date()) !== "terminee"` → « Cette édition a des inscriptions en cours : elle ne peut être archivée qu’après la fin de son rendez-vous. » ; sinon `statut = "archivee"`, `modifieLe = now()`.
  - `publierEdition` (signature inchangée) : dans sa transaction, avant d'archiver l'édition publiée actuelle (relue `for("update")`), même garde → « L’édition « {titre} » a des inscriptions en cours : publie la suivante après la fin de son rendez-vous. » (rien ne change).
  - `actionArchiverEditionCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (`cloves/actions.ts`) — `{ id }`, « Édition archivée : elle n’apparaît plus sur /cloves. »

- [ ] **Step 1: Écrire les tests qui échouent** — à la suite de `tests/cloves-editions.test.ts` (import dynamique `archiverEdition` ajouté) :

```ts
describe("archivage", () => {
  const TERMINEE = { inscriptionsFermeesLe: dans(-40), selectionOuverteLe: dans(-35), matchsRevelesLe: dans(-25),
    choixFinalOuvertLe: dans(-20), choixFinalFermeLe: dans(-15), rendezVousLe: dans(-8) };
  it("archive une édition publiée dont le rendez-vous est passé", async () => {
    const e = await creerEditionCloves(db, TERMINEE);
    await creerParticipantCloves(db, e.id);
    await archiverEdition(e.id);
    expect((await lireEdition(e.id)).statut).toBe("archivee");
  });
  it("refuse d'archiver une édition publiée en cours qui a des inscriptions actives", async () => {
    const e = await creerEditionCloves(db);
    await creerParticipantCloves(db, e.id, { statut: "en_attente", identifiant: null });
    await expect(archiverEdition(e.id))
      .rejects.toThrow("Cette édition a des inscriptions en cours : elle ne peut être archivée qu’après la fin de son rendez-vous.");
    expect((await lireEdition(e.id)).statut).toBe("publiee");
  });
  it("sans inscription active (brouillon, ou seulement refus et annulations) : archivée à tout moment", async () => {
    const brouillon = await creerEditionCloves(db, { statut: "brouillon" });
    const publiee = await creerEditionCloves(db);
    await creerParticipantCloves(db, publiee.id, { statut: "refuse", identifiant: null });
    await creerParticipantCloves(db, publiee.id, { statut: "annule", identifiant: null });
    await archiverEdition(brouillon.id);
    await archiverEdition(publiee.id);
    expect([(await lireEdition(brouillon.id)).statut, (await lireEdition(publiee.id)).statut]).toEqual(["archivee", "archivee"]);
  });
  it("déjà archivée ou inexistante : refusé", async () => {
    const e = await creerEditionCloves(db, { statut: "archivee" });
    await expect(archiverEdition(e.id)).rejects.toThrow("Cette édition est déjà archivée.");
    await expect(archiverEdition(999_999)).rejects.toThrow("Cette édition n’existe plus.");
  });
  it("publier pendant qu'une autre édition est en cours avec des inscriptions : refusé (Review Focus 5)", async () => {
    const enCours = await creerEditionCloves(db);
    await creerParticipantCloves(db, enCours.id);
    const suivante = await creerEditionCloves(db, { statut: "brouillon" });
    await expect(publierEdition(suivante.id))
      .rejects.toThrow("L’édition « Édition février 2027 » a des inscriptions en cours : publie la suivante après la fin de son rendez-vous.");
    expect([(await lireEdition(enCours.id)).statut, (await lireEdition(suivante.id)).statut]).toEqual(["publiee", "brouillon"]);
    await db.update(clovesEditions).set(TERMINEE).where(eq(clovesEditions.id, enCours.id));
    await publierEdition(suivante.id);
    expect((await lireEdition(enCours.id)).statut).toBe("archivee");
  });
});
```

  Le test de phase 1 « publier une édition archive celle qui était publiée » reste vert (l'édition archivée n'y a aucune inscription).
- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-editions.test.ts -t "archivage"` → FAIL (`archiverEdition` n'est pas une fonction).
- [ ] **Step 3: Implémenter** `archiverEdition` et la garde de `publierEdition` (aide privée commune : inscriptions actives comptées par `tx` dans la transaction), `actionArchiverEditionCloves` avec l'utilitaire privé de la phase 1, puis dans `editions/[id]/page.tsx`, si `statut !== "archivee"` : `FormulaireAdmin action={actionArchiverEditionCloves}` avec `confirmation="Archiver cette édition ? Elle disparaîtra de la page /cloves ; les participants gardent leur espace 30 jours après le rendez-vous."`, champ caché `id`, `BoutonEnvoi style="secondaire"` « Archiver cette édition ».
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-editions.test.ts` → PASS ; puis toute la suite `npx vitest run`.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : archivage d’une édition depuis l’admin`.
