# CLOVES phase 2 — paiement, identifiant, connexion et espace participant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un participant validé règle sa place CLOVES par Mobile Money depuis son espace, reçoit un identifiant anonyme `CLV-NNN` et retrouve son aventure dans `/cloves/espace`, par sa session membre ou par un code reçu par email.

**Architecture:** Circuit de paiement calqué sur celui des sorties : `src/lib/cloves/paiements.ts` (tarif, lancement, confirmation idempotente sous verrou d'édition), `src/lib/paiement/suivi-cloves.ts` (relecture passerelle), routes `src/app/api/cloves/paiement/…` que le navigateur appelle par `/cloves/api/paiement…` (réécriture `next.config.ts`, pour que le cookie `clans_cloves` limité à `/cloves` soit envoyé), branche `CLANS-CLV-` du webhook. `src/lib/cloves/sessions.ts` ouvre les sessions CLOVES par code email ; l'espace `/cloves/espace` lit le participant par la session membre ou ce cookie. Une tâche pg-boss `cloves-phases` (`src/lib/cloves/taches.ts`) annule les inscriptions non réglées à l'ouverture de la sélection.

**Tech Stack:** Next.js 16.4 (App Router, `cacheComponents`), React 19, Drizzle ORM + PostgreSQL, pg-boss, zod 4, Tailwind 4 ; tests Vitest + PGlite.

**Spec:** docs/superpowers/specs/2026-12-25-cloves-design.md (et le socle docs/superpowers/plans/2026-12-25-cloves-00-socle.md) — sections utiles : 5.3, 5.4, 5.5 « Accueil », 5.8 « Gestion des paiements », 5.9, 5.11.

## Global Constraints

Toutes les contraintes du socle s'appliquent (Suspense et `new Date()`, français et tutoiement, patron de tests, `tsc` + `eslint` avant chaque fin de tâche, commits seulement sur autorisation, anonymat). Propres à cette phase :

- **Aucune migration** : `cloves_paiements`, `cloves_sessions`, `cloves_taches_faites` et les colonnes utilisées existent depuis `0017_cloves` (phase 1).
- Références : `PREFIXE_REFERENCE_CLOVES = "CLANS-CLV-"`, forme `CLANS-CLV-<6 hex>-<Date.now() base 36>` comme les sorties.
- Tarif « calculé au lancement du paiement : si l'email ou le téléphone du participant correspond à ce moment à un membre actif, tarif membre et rattachement à sa fiche (`membre_id`) ». Membre actif = `membres.statut = "membre"` (un membre suspendu paie le tarif non-membre) ; email comparé en minuscules ; `membreId` déjà renseigné compte aussi.
- « Validation et lancement d'un paiement possibles jusqu'à `selection_ouverte_le` (exclu) », édition `publiee`, participant `valide`. Un seul paiement `en_attente` de moins de 15 min (`DELAI_RESERVATION_MINUTES`) par participant.
- « Complet » par genre (20 / 20) : `placesFemmes` ou `placesHommes` − (participants `confirme` du genre + paiements `en_attente` de moins de 15 min de participants du genre) ≤ 0 → refus avant lancement : « Complet pour les femmes. » / « Complet pour les hommes. ». « Un paiement reçu malgré tout est signalé à rembourser. »
- Confirmation « idempotente (comme `confirmerPaiementSortie`) ; verrou sur l'édition » ; montant reçu ≥ montant enregistré ; « identifiant `CLV-NNN` tiré au hasard parmi les numéros libres de l'édition (001 à 999) » ; « un paiement lancé avant cette limite et confirmé après (webhook tardif, relecture) est accepté ».
- Email « Participation confirmée » avec l'identifiant ; un membre ne reçoit **rien** dans sa boîte `messages` (« email seulement »).
- Meta : `Purchase`, `contenu: "Expérience CLANS"`, `chemin: "/cloves"`, `personne: { idExterne }` uniquement (« seulement l'identifiant externe haché (pas d'email, téléphone ni nom) »).
- Relecture des paiements `en_attente` de moins de 24 h, dans le travailleur existant `FILE_RELECTURE_SORTIES` (toutes les 5 min).
- Connexion : `emettreCode("cloves:" + email)` / `validerCode` (mêmes limites anti-abus que les membres) ; même réponse que l'adresse soit inscrite ou non ; cookie `clans_cloves` `httpOnly`, `sameSite: "lax"`, `secure: enProduction`, `path: "/cloves"`, 30 jours ; `cloves_sessions.id` = `empreinteJeton(jeton)`. « L'espace CLOVES accepte toujours la connexion par code email pour tout participant (membre ou non, y compris un membre suspendu) ; un membre connecté y entre aussi par sa session membre. »
- Le navigateur n'appelle les routes de paiement que par `URL_PAIEMENT_CLOVES = "/cloves/api/paiement"` : un cookie limité à `/cloves` n'est jamais envoyé à `/api/…`.
- Pixel Meta et GTM coupés sur `/cloves/espace…` et `/cloves/connexion` : déjà fait par `estPageSuivie` en phase 1 (Task 10) ; ne pas y retoucher.
- Pages et routes nouvelles : `npx next typegen` avant `npx tsc --noEmit -p .` (types `PageProps` / `LayoutProps`), comme en phase 1.
- Réutiliser ce que la phase 1 fournit hors socle : `LIBELLES_PHASE` et `DATES_EDITION` (`regles.ts`), `editionChoisie` (`editions.ts`), `CompteParGenre` / `StatistiquesEdition` / `statistiquesEdition` (`statistiques.ts`), `NavigationCloves` et `SelecteurEdition` (admin). Les emails CLOVES nomment le titre de l'édition `titre`, comme `cloves-valide`.
- File `FILE_CLOVES = "cloves-phases"`, `*/15 * * * *` ; tâche `annulation_non_payes` à `selectionOuverteLe` : `en_attente` et `valide` → `annule` + email `cloves-annule`, une seule fois par édition (`cloves_taches_faites`).
- Admin : « les rubriques Inscriptions et Paiements montrent l'identité sans `CLV` » ; le `CLV` n'apparaît que sur un paiement **à rembourser**. Remboursements à la main.

## Review Focus

1. Non-membre connecté par code qui règle depuis `/cloves/espace` → la requête part vers `/cloves/api/paiement` (réécrite vers `/api/cloves/paiement`), le cookie `clans_cloves` est envoyé, pas de 401. Épinglé : Task 5, « le navigateur atteint les routes de paiement sous le chemin du cookie CLOVES ».
2. Page rechargée en revenant de l'appli Mobile Money pendant un paiement en attente → l'Accueil reprend le suivi de ce paiement (ni bouton « Régler », ni « Complet » causé par sa propre réservation). Épinglé : Task 1, « paiementEnCours : la référence en attente de moins de 15 minutes, puis plus rien ».
3. Paiement lancé à 23 h 58, sélection ouverte à minuit, clôture automatique passée avant le webhook → participation confirmée avec identifiant, pas « à rembourser ». Épinglé : Task 2, « lancé avant l'ouverture de la sélection, confirmé après la clôture automatique : accepté ».
4. Membre connecté dont l'inscription CLOVES date d'avant son adhésion (même email, `membreId` vide) → il entre dans `/cloves/espace` sans code. Épinglé : Task 4, « membre connecté inscrit avant son adhésion (même email, sans membreId) : reconnu ».
5. Admin sur `/admin/cloves/paiements` avant le choix final → identité réelle visible, jamais le `CLV`, sauf sur un paiement à rembourser. Épinglé : Task 9, « liste les paiements avec l'identité réelle et le tarif, sans identifiant CLV ».

---

### Task 1: Tarif et lancement d'un paiement CLOVES

**Files:**
- Modify: `src/lib/paiement/gateway.ts` (constante après `PREFIXE_REFERENCE_SORTIE`)
- Create: `src/lib/cloves/paiements.ts`
- Test: `tests/cloves-paiements.test.ts`

**Interfaces:**
- Consumes (socle) : tables `clovesEditions`, `clovesParticipants`, `clovesPaiements` ; `ErreurCloves`, `type EditionCloves`, `editionParId(id: number): Promise<EditionCloves | null>` (`editions.ts`) ; `type ParticipantCloves` (`participants.ts`) ; fabriques `creerEditionCloves(db, valeurs?)`, `creerParticipantCloves(db, editionId, valeurs?)`. Existant : `membres`, `DEVISE` (`gateway.ts`), `DELAI_RESERVATION_MINUTES` (`src/lib/sorties.ts`), `creerMembre(db, valeurs?)` (`tests/setup/fabriques.ts`).
- Produces :
  - `gateway.ts` : `export const PREFIXE_REFERENCE_CLOVES = "CLANS-CLV-";` (commentaire « Paiements CLOVES (voir lib/cloves/paiements.ts). »)
  - `paiements.ts` : `export { PREFIXE_REFERENCE_CLOVES } from "../paiement/gateway";`
  - `tarifPour(participant: ParticipantCloves): Promise<{ tarif: "membre" | "non_membre"; montant: number; membreId: string | null }>`
  - `enregistrerPaiementCloves(participantId: string, paiement: { reference: string; operateur: string; pays: string; telephoneDebite: string }): Promise<{ montant: number; tarif: "membre" | "non_membre" }>` — contrôles dans cet ordre, chacun lève `ErreurCloves` :
    1. participant absent → « Inscription introuvable. »
    2. statut `en_attente` → « Ton profil doit d’abord être validé par l’équipe. » ; `confirme` → « Ta participation est déjà confirmée. » ; `refuse`, `annule`, `exclu` → « Cette inscription ne peut plus être réglée. »
    3. édition non `publiee` ou `Date.now() >= selectionOuverteLe` → « Les paiements sont clos pour cette édition. »
    4. paiement `en_attente` de moins de 15 min pour ce participant → « Un paiement est déjà en cours : valide-le sur ton téléphone ou attends quelques minutes. »
    5. complet pour son genre → « Complet pour les femmes. » / « Complet pour les hommes. »
    puis insère le paiement (`statut` `en_attente`, `devise: DEVISE`, `tarif`, `montant`) et, si `tarifPour` a trouvé un membre, renseigne `clovesParticipants.membreId`.
  - Hors socle : `paiementEnCours(participantId: string): Promise<string | null>` (référence du paiement `en_attente` de moins de 15 min, le plus récent) ; `paiementAppartientA(reference: string, participantId: string): Promise<boolean>`.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-paiements.test.ts`, en-tête du patron `tests/sorties-lancement.test.ts` (`vi.hoisted` + `vi.mock("@/lib/db")`), import dynamique de `@/lib/cloves/paiements`. Aides réutilisées par les Tasks 2 et 3 (à recopier dans leur fichier) :

```ts
let edition: EditionCloves;
beforeEach(async () => {
  await viderBase(db);
  edition = await creerEditionCloves(db); // publiée, 20/20, 15 000 / 25 000 FCFA, sélection dans 25 j
});
let compteur = 0;
async function lancer(participantId: string) {
  compteur += 1;
  const reference = `CLANS-CLV-TEST${compteur}`;
  await enregistrerPaiementCloves(participantId, { reference, operateur: "orange", pays: "CI", telephoneDebite: "2250101010101" });
  return reference;
}
const valide = (valeurs: Partial<typeof clovesParticipants.$inferInsert> = {}) =>
  creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, confirmeLe: null, ...valeurs });
const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const changerEdition = (valeurs: Partial<typeof clovesEditions.$inferInsert>) =>
  db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id));
const paiementDe = async (reference: string) =>
  (await db.select().from(clovesPaiements).where(eq(clovesPaiements.reference, reference)))[0];
```

```ts
describe("tarifPour", () => {
  it("non-membre : tarif non-membre, sans rattachement", async () => {
    expect(await tarifPour(await valide())).toEqual({ tarif: "non_membre", montant: 25000, membreId: null });
  });
  it("email d'un membre actif, casse comprise : tarif membre et fiche", async () => {
    const membre = await creerMembre(db, { email: "Awa.Kone@Example.com" });
    expect(await tarifPour(await valide({ email: "awa.kone@example.com" })))
      .toEqual({ tarif: "membre", montant: 15000, membreId: membre.id });
  });
  it("téléphone d'un membre actif : tarif membre", async () => {
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    expect((await tarifPour(await valide({ telephone: "2250707070707" }))).membreId).toBe(membre.id);
  });
  it("membre suspendu : tarif non-membre", async () => {
    await creerMembre(db, { email: "awa@example.com", statut: "suspendu" });
    expect((await tarifPour(await valide({ email: "awa@example.com" }))).tarif).toBe("non_membre");
  });
});

describe("enregistrerPaiementCloves", () => {
  it("enregistre un paiement en attente au tarif du moment et rattache la fiche membre", async () => {
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    const p = await valide({ telephone: "2250707070707", membreId: null });
    const reference = await lancer(p.id);
    expect(await paiementDe(reference)).toMatchObject({
      participantId: p.id, editionId: edition.id, montant: 15000, tarif: "membre",
      devise: "XOF", statut: "en_attente", aRembourser: false,
    });
    const [apres] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id));
    expect(apres.membreId).toBe(membre.id);
  });
  it.each([
    ["en_attente", "Ton profil doit d’abord être validé par l’équipe."],
    ["confirme", "Ta participation est déjà confirmée."],
    ["refuse", "Cette inscription ne peut plus être réglée."],
    ["annule", "Cette inscription ne peut plus être réglée."],
    ["exclu", "Cette inscription ne peut plus être réglée."],
  ] as const)("statut %s : refusé", async (statut, message) => {
    await expect(lancer((await valide({ statut })).id)).rejects.toThrow(message);
  });
  it("refusé à partir de l'ouverture de la sélection", async () => {
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(1) });
    await expect(lancer((await valide()).id)).rejects.toThrow("Les paiements sont clos pour cette édition.");
  });
  it("refusé pour une édition archivée", async () => {
    await changerEdition({ statut: "archivee" });
    await expect(lancer((await valide()).id)).rejects.toThrow("Les paiements sont clos pour cette édition.");
  });
  it("un seul paiement en attente par participant, libéré après 15 minutes", async () => {
    const p = await valide();
    const premier = await lancer(p.id);
    await expect(lancer(p.id)).rejects.toThrow("Un paiement est déjà en cours : valide-le sur ton téléphone ou attends quelques minutes.");
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, premier));
    await expect(lancer(p.id)).resolves.toMatch(/^CLANS-CLV-/);
  });
  it("complet par genre : confirmées + paiements en attente récents", async () => {
    await changerEdition({ placesFemmes: 2 });
    await creerParticipantCloves(db, edition.id);          // femme confirmée
    await lancer((await valide()).id);                       // femme en attente
    await expect(lancer((await valide()).id)).rejects.toThrow("Complet pour les femmes.");
    await expect(lancer((await valide({ genre: "homme" })).id)).resolves.toMatch(/^CLANS-CLV-/);
  });
  it("un paiement en attente depuis plus de 15 minutes ne réserve plus la place", async () => {
    await changerEdition({ placesHommes: 1 });
    const ancien = await lancer((await valide({ genre: "homme" })).id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, ancien));
    await expect(lancer((await valide({ genre: "homme" })).id)).resolves.toMatch(/^CLANS-CLV-/);
  });
  it("deux lancements simultanés pour la dernière place : un seul passe", async () => {
    await changerEdition({ placesHommes: 1 });
    const [a, b] = [await valide({ genre: "homme" }), await valide({ genre: "homme" })];
    const resultats = await Promise.allSettled([lancer(a.id), lancer(b.id)]);
    expect(resultats.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });
});

describe("paiementEnCours et paiementAppartientA", () => {
  it("paiementEnCours : la référence en attente de moins de 15 minutes, puis plus rien", async () => {
    const p = await valide();
    expect(await paiementEnCours(p.id)).toBeNull();
    const reference = await lancer(p.id);
    expect(await paiementEnCours(p.id)).toBe(reference);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, reference));
    expect(await paiementEnCours(p.id)).toBeNull();
  });
  it("une référence n'appartient qu'à son participant", async () => {
    const [a, b] = [await valide(), await valide({ genre: "homme" })];
    const reference = await lancer(a.id);
    expect(await paiementAppartientA(reference, a.id)).toBe(true);
    expect(await paiementAppartientA(reference, b.id)).toBe(false);
  });
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-paiements.test.ts` → échec : module `@/lib/cloves/paiements` introuvable.
- [ ] **Step 3: Implémenter** dans `src/lib/cloves/paiements.ts` (`import "server-only"`) :
  - `tarifPour` : une requête sur `membres` (`statut = 'membre'` et `id = participant.membreId` si renseigné, ou `lower(email) = participant.email`, ou `telephone = participant.telephone`), prix lus par `editionParId(participant.editionId)`.
  - `enregistrerPaiementCloves` : lire le participant et appeler `tarifPour` **avant** `db.transaction` (sous PGlite, une requête `db` lancée pendant une transaction attend sans fin) ; dans la transaction : `select … for update` sur l'édition, relecture du participant par `tx`, contrôles 2 à 5, insertion, rattachement. Le décompte « complet » se fait par `tx` dans la transaction (même règle que `placesRestantes`, qui lit par `db`) ; fragment SQL « en attente récent » identique à `enAttenteRecent` de `src/lib/sorties.ts`, sur `clovesPaiements`.
  - `paiementEnCours`, `paiementAppartientA` : une requête chacune.
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-paiements.test.ts` → tout passe.
- [ ] **Step 5: Vérifier** `npx tsc --noEmit -p .` et `npx eslint src tests` → aucune erreur.
- [ ] **Step 6: Commit** (si autorisé pour cette exécution) : `CLOVES : tarif et lancement d’un paiement`.

### Task 2: Confirmation, identifiant CLV et email « Participation confirmée »

**Files:**
- Modify: `src/lib/cloves/paiements.ts`, `src/lib/notifications.ts`
- Test: `tests/cloves-confirmation.test.ts`, `tests/meta-conversions.test.ts`

**Interfaces:**
- Consumes : Task 1 ; `formaterIdentifiant(numero: number): string` (`regles.ts`, socle) ; existants `programmerNotification(tache: TacheNotification, delaiSecondes?)` (`jobs.ts`), `signalerAMeta(...evenements: EvenementMeta[])` (`meta-conversions.ts`), `formaterDateHeure(date: Date)` (`membres.ts`), `urlSite()` (`env.ts`).
- Produces (socle) :
  - `type ConfirmationCloves = { resultat: "confirme" | "deja_confirme"; participantId: string } | { resultat: "a_rembourser"; participantId: string } | { resultat: "introuvable" | "montant_incorrect" }`
  - `confirmerPaiementCloves(reference: string, montantRecu?: number): Promise<ConfirmationCloves>`
  - `marquerPaiementClovesEchoue(reference: string, statut: "echoue" | "annule"): Promise<void>` (seulement si `en_attente`)
  - `noterReponseCloves(reference: string, reponse: unknown): Promise<void>` (`derniereReponse`)
  - `paiementsClovesEnAttente(): Promise<string[]>` (`en_attente` de moins de 24 h)
  - `Notification` : `| { modele: "cloves-confirme"; email: string; prenom: string; identifiant: string; titre: string; date: string; reference: string }`
- Motifs de remboursement (`clovesPaiements.motifRemboursement`) : « Complet pour les femmes », « Complet pour les hommes », « Participant exclu ou annulé », « Participation déjà réglée ».

Règle de décision (l'ordre des motifs n'est pas fixé par les tests) :

```
transaction
  paiement ← select … for update par référence            ; absent → introuvable
  paiement.statut = reussi → aRembourser ? a_rembourser : deja_confirme
  montantRecu < paiement.montant → console.error, montant_incorrect
  édition ← select … for update ; participant ← select (tx)
  relance ← participant.statut = annule ET annuleLe ≥ édition.selectionOuverteLe
            ET paiement.creeLe < édition.selectionOuverteLe   (annulé par la clôture automatique)
  motif ← « Participation déjà réglée »    si participant.statut = confirme
          « Participant exclu ou annulé »   sinon si statut ≠ valide et non relance
          « Complet pour les … »            sinon si confirmés du genre ≥ places du genre
  paiement ← reussi, confirmeLe = now(), aRembourser = motif ≠ null, motifRemboursement = motif
  motif → console.error("CLOVES : paiement à rembourser", { reference, motif }) ; a_rembourser
  numéro ← tirage uniforme (randomInt de node:crypto) parmi 1…999 absents des identifiants de l'édition
  participant ← confirme, identifiant = formaterIdentifiant(numéro), confirmeLe = now(), annuleLe = null
après la transaction, si confirme seulement (chacun dans un try/catch journalisé) :
  programmerNotification(cloves-confirme) puis signalerAMeta({ nom: "Purchase", idEvenement: `paiement-${reference}`,
  chemin: "/cloves", personne: { idExterne: participant.membreId ?? participant.id }, montant, contenu: "Expérience CLANS" })
```

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-confirmation.test.ts`, en-tête du patron `tests/sorties-confirmation.test.ts` : mocks `@/lib/db`, `@/lib/jobs` (`programmerNotification: vi.fn()`), `@/lib/paiement/gateway` (`statutPaiement: vi.fn()`), `@/lib/meta-conversions` (`signalerAMeta: vi.fn()`), `@/lib/email` (`envoyerEmail: vi.fn()`), tous remis à zéro dans `beforeEach` ; imports dynamiques de ces mocks et de `@/lib/cloves/paiements` (la Task 3 ajoute celui de `@/lib/paiement/suivi-cloves`) ; `formaterIdentifiant` depuis `@/lib/cloves/regles` ; aides de la Task 1 recopiées ; `const participant = async (id: string) => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];`.

```ts
describe("confirmerPaiementCloves", () => {
  it("confirme : identifiant CLV-NNN, e-mail avec l'identifiant", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    expect(await confirmerPaiementCloves(reference, 25000)).toEqual({ resultat: "confirme", participantId: p.id });
    const apres = await participant(p.id);
    expect(apres.statut).toBe("confirme");
    expect(apres.identifiant).toMatch(/^CLV-\d{3}$/);
    expect(apres.identifiant).not.toBe("CLV-000");
    expect(apres.confirmeLe).not.toBeNull();
    expect((await paiementDe(reference)).statut).toBe("reussi");
    expect(vi.mocked(programmerNotification).mock.calls).toEqual([[expect.objectContaining({
      modele: "cloves-confirme", email: p.email, prenom: p.prenom, identifiant: apres.identifiant, reference,
    })]]);
  });
  it("membre : e-mail seulement, rien dans sa boîte de messages CLANS", async () => {
    const membre = await creerMembre(db, { telephone: "2250707070707" });
    await confirmerPaiementCloves(await lancer((await valide({ telephone: "2250707070707" })).id));
    expect(await db.select().from(messages).where(eq(messages.membreId, membre.id))).toHaveLength(0);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });
  it("l'identifiant est tiré parmi les numéros libres de l'édition", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { identifiant: "CLV-999" });
    await db.insert(clovesParticipants).values(Array.from({ length: 998 }, (_, i) => ({
      editionId: edition.id, prenom: "X", nom: "Y", email: `x${i}@example.com`,
      telephone: `22501${String(i).padStart(8, "0")}`, genre: "homme" as const, statut: "confirme" as const,
      identifiant: formaterIdentifiant(i + 1), reglementAccepteLe: new Date(),
    })));
    const p = await valide();
    await confirmerPaiementCloves(await lancer(p.id));
    expect((await participant(p.id)).identifiant).toBe("CLV-999");
  });
  it("deux confirmations simultanées du même paiement : un identifiant, un e-mail", async () => {
    const reference = await lancer((await valide()).id);
    const resultats = await Promise.all([confirmerPaiementCloves(reference), confirmerPaiementCloves(reference)]);
    expect(resultats.map((r) => r.resultat).sort()).toEqual(["confirme", "deja_confirme"]);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });
  it("deux participants confirmés en même temps : identifiants différents", async () => {
    const [a, b] = [await valide(), await valide({ genre: "homme" })];
    await Promise.all([confirmerPaiementCloves(await lancer(a.id)), confirmerPaiementCloves(await lancer(b.id))]);
    expect((await participant(a.id)).identifiant).not.toBe((await participant(b.id)).identifiant);
  });
  it("montant reçu insuffisant : montant_incorrect, participant toujours validé", async () => {
    const p = await valide();
    expect(await confirmerPaiementCloves(await lancer(p.id), 500)).toEqual({ resultat: "montant_incorrect" });
    expect((await participant(p.id)).statut).toBe("valide");
  });
  it("référence inconnue : introuvable", async () => {
    expect(await confirmerPaiementCloves("CLANS-CLV-INCONNU")).toEqual({ resultat: "introuvable" });
  });
  it("complet entre-temps : réussi à rembourser, sans identifiant, e-mail ni Meta ; rejouable", async () => {
    await changerEdition({ placesFemmes: 1 });
    const p = await valide();
    const reference = await lancer(p.id);
    await creerParticipantCloves(db, edition.id); // une autre femme confirmée entre-temps
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "a_rembourser", participantId: p.id });
    expect(await paiementDe(reference)).toMatchObject({ statut: "reussi", aRembourser: true, motifRemboursement: "Complet pour les femmes" });
    expect(await participant(p.id)).toMatchObject({ statut: "valide", identifiant: null });
    expect(programmerNotification).not.toHaveBeenCalled();
    expect(signalerAMeta).not.toHaveBeenCalled();
    expect(erreurs).toHaveBeenCalledWith(expect.stringContaining("à rembourser"), expect.anything());
    expect((await confirmerPaiementCloves(reference)).resultat).toBe("a_rembourser");
    erreurs.mockRestore();
  });
  it.each(["exclu", "annule"] as const)("participant %s avant l'ouverture de la sélection : à rembourser", async (statut) => {
    const p = await valide();
    const reference = await lancer(p.id);
    await db.update(clovesParticipants).set({ statut, annuleLe: new Date() }).where(eq(clovesParticipants.id, p.id));
    expect((await confirmerPaiementCloves(reference)).resultat).toBe("a_rembourser");
    expect((await paiementDe(reference)).motifRemboursement).toBe("Participant exclu ou annulé");
  });
  it("lancé avant l'ouverture de la sélection, confirmé après la clôture automatique : accepté", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(10) }).where(eq(clovesPaiements.reference, reference));
    await changerEdition({ inscriptionsFermeesLe: ilYA(120), selectionOuverteLe: ilYA(5) });
    await db.update(clovesParticipants).set({ statut: "annule", annuleLe: ilYA(2) }).where(eq(clovesParticipants.id, p.id));
    expect(await confirmerPaiementCloves(reference)).toEqual({ resultat: "confirme", participantId: p.id });
    expect(await participant(p.id)).toMatchObject({ statut: "confirme", annuleLe: null });
    expect((await participant(p.id)).identifiant).toMatch(/^CLV-\d{3}$/);
  });
  it("second paiement réussi d'un participant déjà confirmé : à rembourser, identifiant inchangé", async () => {
    const p = await valide();
    const premier = await lancer(p.id);
    await db.update(clovesPaiements).set({ creeLe: ilYA(16) }).where(eq(clovesPaiements.reference, premier));
    const second = await lancer(p.id);
    await confirmerPaiementCloves(premier);
    const identifiant = (await participant(p.id)).identifiant;
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await confirmerPaiementCloves(second)).resultat).toBe("a_rembourser");
    expect((await paiementDe(second)).motifRemboursement).toBe("Participation déjà réglée");
    expect((await participant(p.id)).identifiant).toBe(identifiant);
  });
  it("Meta : Purchase neutre avec seulement l'identifiant externe", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    await confirmerPaiementCloves(reference);
    expect(signalerAMeta).toHaveBeenCalledWith({
      nom: "Purchase", idEvenement: `paiement-${reference}`, chemin: "/cloves",
      personne: { idExterne: p.id }, montant: 25000, contenu: "Expérience CLANS",
    });
  });
});

it("e-mail cloves-confirme : identifiant et bouton vers l'espace", async () => {
  const { envoyerNotification } = await import("@/lib/notifications");
  await envoyerNotification({ modele: "cloves-confirme", email: "awa@example.com", prenom: "Awa",
    identifiant: "CLV-027", titre: "Édition février 2027", date: "13 février 2027 — 18:00", reference: "CLANS-CLV-X" });
  const [{ sujet, html }] = vi.mocked(envoyerEmail).mock.calls[0];
  expect(sujet).toBe("CLOVES : ta participation est confirmée");
  expect(html).toContain("CLV-027");
  expect(html).toContain("/cloves/espace");
});
```

  Dans `tests/meta-conversions.test.ts`, bloc `donneesEvenementMeta` :

```ts
it("CLOVES : seulement l'identifiant externe quand la personne n'a ni email, ni téléphone, ni nom", () => {
  const donnees = donneesEvenementMeta({ ...achat, personne: { idExterne: "participant-1" }, contenu: "Expérience CLANS" });
  expect(donnees.user_data).toEqual({ external_id: [sha256("participant-1")] });
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-confirmation.test.ts` → échec : `confirmerPaiementCloves` n'est pas une fonction. `npx vitest run tests/meta-conversions.test.ts -t "CLOVES"` passe déjà : `donneesEvenementMeta` retire les champs absents, `src/lib/meta-conversions.ts` n'a pas à changer (le test épingle ce contrat).
- [ ] **Step 3: Implémenter** `confirmerPaiementCloves` (règle ci-dessus), `marquerPaiementClovesEchoue`, `noterReponseCloves`, `paiementsClovesEnAttente` dans `src/lib/cloves/paiements.ts`, sur le modèle de `src/lib/sorties.ts`. Dans `notifications.ts`, cas `cloves-confirme` : sujet « CLOVES : ta participation est confirmée » ; « Bonjour {prénom}, » ; paiement confirmé pour CLOVES · {titre} ; identifiant en grand (même style que le code : 32 px, couleur `#123B2A`) avec « C’est sous ce nom que les autres participants te découvriront : garde-le pour toi. » ; date du rendez-vous ; référence du paiement ; bouton « Mon aventure CLOVES » → `${urlSite()}/cloves/espace`. Valeurs saisies échappées par `echapper`. Données de l’email : `titre` = `edition.titre`, `date` = `formaterDateHeure(edition.rendezVousLe)`.
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-confirmation.test.ts tests/meta-conversions.test.ts tests/cloves-paiements.test.ts` → tout passe.
- [ ] **Step 5: Vérifier** `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : confirmation du paiement, identifiant CLV et e-mail`.

### Task 3: Suivi auprès de la passerelle et relecture automatique

**Files:**
- Create: `src/lib/paiement/suivi-cloves.ts`
- Modify: `src/lib/jobs.ts` (travailleur `FILE_RELECTURE_SORTIES`)
- Test: `tests/cloves-confirmation.test.ts`

**Interfaces:**
- Consumes : Task 2 ; `statutPaiement(orderId: string): Promise<ReponsePasserelle>`, `encoreEnCours(reponse)` (`gateway.ts`).
- Produces (socle) : `type SuiviCloves = { etat: "paye" } | { etat: "en_attente" } | { etat: "echoue"; message: string }` ; `suivrePaiementCloves(reference: string): Promise<SuiviCloves>` (lève si la passerelle est injoignable) ; `relancerPaiementsClovesEnAttente(): Promise<number>`.
- Messages : `a_rembourser` → « Ton paiement a bien été reçu, mais ta place n’a pas pu être confirmée (édition complète ou inscription annulée) : il te sera remboursé. Contacte-nous sur WhatsApp avec la référence {reference}. » ; `introuvable` / `montant_incorrect` → « Paiement reçu mais non validé. Contacte-nous sur WhatsApp avec la référence {reference}. » ; refus → `reponse.message ?? "Le paiement a été refusé ou annulé. Tu peux le relancer."`.

- [ ] **Step 1: Écrire les tests qui échouent** — à la suite de `tests/cloves-confirmation.test.ts` :

```ts
describe("suivrePaiementCloves", () => {
  const succes = { status: "SUCCESS", amount: 25000, is_terminal: true };
  it("SUCCESS : payé et participation confirmée", async () => {
    const p = await valide();
    const reference = await lancer(p.id);
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    expect(await suivrePaiementCloves(reference)).toEqual({ etat: "paye" });
    expect((await participant(p.id)).statut).toBe("confirme");
  });
  it("SUCCESS mais complet : échec affiché avec la référence et le remboursement", async () => {
    await changerEdition({ placesFemmes: 1 });
    const reference = await lancer((await valide()).id);
    await creerParticipantCloves(db, edition.id);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(statutPaiement).mockResolvedValue(succes);
    const suivi = await suivrePaiementCloves(reference);
    expect(suivi.etat).toBe("echoue");
    expect(suivi.etat === "echoue" && suivi.message).toContain(reference);
    expect(suivi.etat === "echoue" && suivi.message).toContain("remboursé");
  });
  it("FAILED encore en cours de traitement : toujours en attente", async () => {
    const reference = await lancer((await valide()).id);
    vi.mocked(statutPaiement).mockResolvedValue({ status: "FAILED", message: "Transaction en cours de traitement" });
    expect(await suivrePaiementCloves(reference)).toEqual({ etat: "en_attente" });
  });
  it("CANCELLED : échec et paiement annulé", async () => {
    const reference = await lancer((await valide()).id);
    vi.mocked(statutPaiement).mockResolvedValue({ status: "CANCELLED", is_terminal: true, message: "Annulé" });
    expect((await suivrePaiementCloves(reference)).etat).toBe("echoue");
    expect((await paiementDe(reference)).statut).toBe("annule");
  });
});

describe("relancerPaiementsClovesEnAttente", () => {
  it("relit les paiements en attente de moins de 24 h seulement", async () => {
    const recent = await lancer((await valide()).id);
    const ancien = await lancer((await valide({ genre: "homme" })).id);
    await db.update(clovesPaiements).set({ creeLe: new Date(Date.now() - 25 * 3600_000) }).where(eq(clovesPaiements.reference, ancien));
    vi.mocked(statutPaiement).mockResolvedValue({ status: "SUCCESS", amount: 25000, is_terminal: true });
    expect(await relancerPaiementsClovesEnAttente()).toBe(1);
    expect(statutPaiement).toHaveBeenCalledWith(recent);
    expect(statutPaiement).not.toHaveBeenCalledWith(ancien);
  });
  it("une erreur de la passerelle n'arrête pas la relecture des autres paiements", async () => {
    await lancer((await valide()).id);
    await lancer((await valide({ genre: "homme" })).id);
    vi.mocked(statutPaiement).mockRejectedValueOnce(new Error("passerelle injoignable"))
      .mockResolvedValueOnce({ status: "SUCCESS", amount: 25000, is_terminal: true });
    expect(await relancerPaiementsClovesEnAttente()).toBe(2);
  });
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-confirmation.test.ts -t "suivrePaiementCloves|relancerPaiementsClovesEnAttente"` → échec : module `@/lib/paiement/suivi-cloves` introuvable.
- [ ] **Step 3: Implémenter** `src/lib/paiement/suivi-cloves.ts` comme `suivi-sorties.ts` (même lecture du statut terminal, même aide `montant(reponse)`), avec les messages ci-dessus. Dans `jobs.ts`, travailleur `FILE_RELECTURE_SORTIES` : après les sorties, `const { relancerPaiementsClovesEnAttente } = await import("./paiement/suivi-cloves")` et journal `CLOVES : ${relus} paiement(s) en attente relu(s)` si > 0 ; mettre à jour le commentaire (« sorties et CLOVES »).
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-confirmation.test.ts` → tout passe.
- [ ] **Step 5: Vérifier** `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : suivi des paiements auprès de la passerelle et relecture automatique`.

### Task 4: Sessions CLOVES (code par email, cookie, participant connecté)

**Files:**
- Create: `src/lib/cloves/sessions.ts`
- Modify: `src/lib/notifications.ts` (`cloves-code`), `src/lib/jobs.ts` (`TacheNotification` exclut `cloves-code`)
- Test: `tests/cloves-sessions.test.ts`

**Interfaces:**
- Consumes : table `clovesSessions`, `clovesParticipants`, `clovesEditions` ; `type ParticipantCloves`, `type EditionCloves` ; existants `emettreCode(identifiant: string)`, `validerCode(identifiant: string, code: string): Promise<boolean>`, `empreinteJeton(jeton: string): string`, `membreConnecte(): Promise<Membre | null>` (`auth.ts`) ; `enProduction` (`env.ts`) ; `envoyerNotification(notification: Notification)` (`notifications.ts`).
- Produces (socle) : `type ParticipantConnecte = ParticipantCloves & { edition: EditionCloves }` ; `envoyerCodeCloves(email: string): Promise<{ ok: true } | { ok: false; message: string }>` ; `connexionCloves(email: string, code: string): Promise<boolean>` ; `fermerSessionCloves(): Promise<void>` ; `participantConnecte: () => Promise<ParticipantConnecte | null>` (`cache()` de React) ; `exigerParticipant(): Promise<ParticipantConnecte>` (`redirect("/cloves/connexion")`).
- Hors socle : `export const CHEMIN_COOKIE_CLOVES = "/cloves";` ; `Notification` : `| { modele: "cloves-code"; email: string; code: string }`.
- Règles : l'email est normalisé (`trim().toLowerCase()`) dans `envoyerCodeCloves` et `connexionCloves` ; une « participation » = ligne `clovesParticipants` de cet email au statut ni `refuse` ni `annule`. `envoyerCodeCloves` n'émet de code que si une participation existe (sinon `{ ok: true }` sans rien envoyer) ; `connexionCloves` renvoie `false` si `validerCode("cloves:" + email, code)` échoue ou si aucune participation n'existe, sinon ouvre la session et pose le cookie. `participantConnecte` : d'abord `membreConnecte()` → participation dont `membreId = membre.id` ou `email = lower(membre.email)` ; à défaut, cookie `clans_cloves` → session non expirée (`expireLe > now()` côté base) → participation de `session.email` ; toujours la plus récente (`creeLe` décroissant), jointe à son édition.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-sessions.test.ts` : mock `@/lib/db` (patron habituel), et :

```ts
const base = vi.hoisted(() => ({ db: undefined as unknown, membre: null as unknown }));
const pot = vi.hoisted(() => new Map<string, { valeur: string; options: Record<string, unknown> }>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nom: string) => (pot.has(nom) ? { name: nom, value: pot.get(nom)!.valeur } : undefined),
    set: (nom: string, valeur: string, options: Record<string, unknown>) => pot.set(nom, { valeur, options }),
    delete: (arg: string | { name: string }) => pot.delete(typeof arg === "string" ? arg : arg.name),
  }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn((url: string) => { throw new Error(`redirect:${url}`); }) }));
vi.mock("@/lib/notifications", () => ({ envoyerNotification: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  membreConnecte: vi.fn(async () => base.membre),
}));
// beforeEach : viderBase, pot.clear(), base.membre = null, envoyerNotification.mockReset(), edition = creerEditionCloves(db)
const connecter = async (email: string, expireLe = new Date(Date.now() + 86_400_000)) => {
  await db.insert(clovesSessions).values({ id: empreinteJeton("jeton-test"), email, expireLe });
  pot.set("clans_cloves", { valeur: "jeton-test", options: {} });
};
const codeEnvoye = () => (vi.mocked(envoyerNotification).mock.calls.at(-1)![0] as { code: string }).code;
```

```ts
describe("envoyerCodeCloves", () => {
  it("adresse inconnue : même réponse, aucun e-mail", async () => {
    expect(await envoyerCodeCloves("inconnu@example.com")).toEqual({ ok: true });
    expect(envoyerNotification).not.toHaveBeenCalled();
  });
  it("participant (même en attente de validation) : code à 6 chiffres, identifiant cloves:<email> en minuscules", async () => {
    await creerParticipantCloves(db, edition.id, { statut: "en_attente", identifiant: null, email: "awa@example.com" });
    expect(await envoyerCodeCloves(" Awa@Example.COM ")).toEqual({ ok: true });
    expect(vi.mocked(envoyerNotification).mock.calls[0][0])
      .toEqual({ modele: "cloves-code", email: "awa@example.com", code: expect.stringMatching(/^\d{6}$/) });
    expect((await db.select().from(codesConnexion))[0].email).toBe("cloves:awa@example.com");
  });
  it("inscriptions refusée et annulée seulement : aucun e-mail", async () => {
    await creerParticipantCloves(db, edition.id, { statut: "refuse", identifiant: null, email: "awa@example.com" });
    await creerParticipantCloves(db, edition.id, { statut: "annule", identifiant: null, email: "awa@example.com" });
    await envoyerCodeCloves("awa@example.com");
    expect(envoyerNotification).not.toHaveBeenCalled();
  });
});

describe("connexionCloves", () => {
  beforeEach(() => creerParticipantCloves(db, edition.id, { email: "awa@example.com" }));
  it("bon code : session par empreinte, cookie clans_cloves limité à /cloves pour 30 jours", async () => {
    await envoyerCodeCloves("awa@example.com");
    expect(await connexionCloves("awa@example.com", codeEnvoye())).toBe(true);
    const cookie = pot.get("clans_cloves")!;
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: CHEMIN_COOKIE_CLOVES });
    const jours = ((cookie.options.expires as Date).getTime() - Date.now()) / 86_400_000;
    expect(jours).toBeGreaterThan(29.9);
    expect(jours).toBeLessThanOrEqual(30);
    const [session] = await db.select().from(clovesSessions);
    expect(session).toMatchObject({ id: empreinteJeton(cookie.valeur), email: "awa@example.com" });
  });
  it("mauvais code : refusé, aucun cookie", async () => {
    await envoyerCodeCloves("awa@example.com");
    expect(await connexionCloves("awa@example.com", "000000" === codeEnvoye() ? "111111" : "000000")).toBe(false);
    expect(pot.has("clans_cloves")).toBe(false);
  });
  it("un code de connexion membre ne vaut pas pour CLOVES", async () => {
    const emission = await emettreCode("awa@example.com");
    expect(await connexionCloves("awa@example.com", emission.ok ? emission.code : "")).toBe(false);
  });
});

describe("participantConnecte", () => {
  it("par le cookie CLOVES : participation avec son édition", async () => {
    const p = await creerParticipantCloves(db, edition.id, { email: "awa@example.com" });
    await connecter("awa@example.com");
    expect(await participantConnecte()).toMatchObject({ id: p.id, edition: { id: edition.id } });
  });
  it("session expirée : personne", async () => {
    await creerParticipantCloves(db, edition.id, { email: "awa@example.com" });
    await connecter("awa@example.com", new Date(Date.now() - 1000));
    expect(await participantConnecte()).toBeNull();
  });
  it("membre connecté : participation rattachée par membreId", async () => {
    const membre = await creerMembre(db);
    base.membre = membre;
    const p = await creerParticipantCloves(db, edition.id, { membreId: membre.id, email: "autre@example.com" });
    expect((await participantConnecte())?.id).toBe(p.id);
  });
  it("membre connecté inscrit avant son adhésion (même email, sans membreId) : reconnu", async () => {
    const membre = await creerMembre(db, { email: "Awa@Example.com" });
    base.membre = membre;
    const p = await creerParticipantCloves(db, edition.id, { membreId: null, email: "awa@example.com" });
    expect((await participantConnecte())?.id).toBe(p.id);
  });
  it("ignore les inscriptions refusées ou annulées et prend la plus récente", async () => {
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const ancienne = await creerParticipantCloves(db, autre.id, { email: "awa@example.com", creeLe: new Date("2026-01-01T00:00:00Z") });
    await creerParticipantCloves(db, edition.id, { email: "awa@example.com", statut: "annule", identifiant: null });
    await connecter("awa@example.com");
    expect((await participantConnecte())?.id).toBe(ancienne.id);
    const recente = await creerParticipantCloves(db, edition.id, { email: "awa@example.com", statut: "valide", identifiant: null });
    expect((await participantConnecte())?.id).toBe(recente.id);
  });
  it("fermerSessionCloves supprime la session et le cookie", async () => {
    await connecter("awa@example.com");
    await fermerSessionCloves();
    expect(await db.select().from(clovesSessions)).toHaveLength(0);
    expect(pot.has("clans_cloves")).toBe(false);
  });
  it("exigerParticipant renvoie vers /cloves/connexion", async () => {
    await expect(exigerParticipant()).rejects.toThrow("redirect:/cloves/connexion");
  });
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-sessions.test.ts` → échec : module `@/lib/cloves/sessions` introuvable.
- [ ] **Step 3: Implémenter** `src/lib/cloves/sessions.ts` (`import "server-only"`) sur le modèle de `src/lib/admin.ts` (ouverture de session, `fermerSessionAdmin` avec `delete({ name, path })`, `adminConnecte` en `cache()`) ; constantes `COOKIE_CLOVES = "clans_cloves"`, `DUREE_SESSION_JOURS = 30`, `CHEMIN_COOKIE_CLOVES`. `envoyerCodeCloves` envoie immédiatement (`envoyerNotification`, pas de file). Dans `notifications.ts`, cas `cloves-code` : sujet « Ton code CLOVES » ; « Voici ton code pour ouvrir ton espace CLOVES : » ; code (même style que `code`) ; « Il est valable 10 minutes. Si tu n’as rien demandé, ignore simplement cet email. » ; pas de bouton. Dans `jobs.ts` : `Exclude<Notification, { modele: "code" | "code-admin" | "cloves-code" }>`.
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-sessions.test.ts` → tout passe.
- [ ] **Step 5: Vérifier** `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : connexion par code et sessions participant`.

### Task 5: Routes de paiement CLOVES et branche du webhook

**Files:**
- Create: `src/app/api/cloves/paiement/route.ts`, `src/app/api/cloves/paiement/[reference]/route.ts`
- Modify: `next.config.ts` (réécriture), `src/app/webhooks/payment/route.ts`, `src/lib/cloves/regles.ts` (`URL_PAIEMENT_CLOVES`)
- Test: `tests/cloves-paiement-routes.test.ts`

**Interfaces:**
- Consumes : Tasks 1 à 4 (`enregistrerPaiementCloves`, `confirmerPaiementCloves`, `marquerPaiementClovesEchoue`, `noterReponseCloves`, `paiementAppartientA`, `PREFIXE_REFERENCE_CLOVES`, `suivrePaiementCloves`, `participantConnecte`, `CHEMIN_COOKIE_CLOVES`) ; existants `moyenPaiementSchema` (`src/lib/sorties.ts`), `creerPayin`, `encoreEnCours`, `lienWave`, `ErreurPasserelle`, `DEVISE`, `type Payin` (`gateway.ts`), `OPERATEURS`, `PAYS`, `telephonePasserelle`, `type ResultatPaiement` (`operateurs.ts`).
- Produces :
  - `regles.ts` (hors socle, pur) : `export const URL_PAIEMENT_CLOVES = "/cloves/api/paiement";`
  - `next.config.ts` : réécriture `{ source: "/cloves/api/paiement/:chemin*", destination: "/api/cloves/paiement/:chemin*" }` ajoutée au tableau existant (commentaire : le cookie `clans_cloves` est limité à `/cloves`).
  - `POST /api/cloves/paiement` — corps `moyenPaiementSchema` (`pays`, `operateur`, `telephonePaiement`) → `ResultatPaiement`. 422 : corps invalide ou opérateur absent du pays ; 401 sans participant : « Connecte-toi à ton espace CLOVES pour régler ta participation. » ; 409 : message de l'`ErreurCloves` ; 503 : erreur base ; 502/500 : passerelle (paiement marqué `echoue`). Métadonnées du payin : `{ clans_reference, type: "cloves", edition_id, participant_id }`, jamais nom, email ni téléphone du participant. Wave (site public non local, même test que les sorties) : `success_url = ${site}/cloves/espace?paiement=retour&ref=<référence encodée>`, `cancel_url = success_url + "&annule=1"`. Suite identique à `src/app/api/sorties/paiement/route.ts`.
  - `GET /api/cloves/paiement/[reference]` — `await connection()` ; préfixe ≠ `CLANS-CLV-` → 404 « Référence inconnue. » ; sans participant → 401 ; `paiementAppartientA` faux → 404 « Référence inconnue. » ; sinon comme la route des sorties avec `suivrePaiementCloves`.
  - Webhook : `CLANS-CLV-` → `suivrePaiementCloves` (commentaire d'aiguillage mis à jour).

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-paiement-routes.test.ts`, en-tête du patron `tests/sorties-routes.test.ts` (mocks `@/lib/db`, `@/lib/jobs`, `@/lib/meta-conversions`, passerelle `creerPayin` / `statutPaiement` / `signatureValide: () => true`, `next/server` avec `connection`, `@/lib/paiement/suivi` et `@/lib/paiement/suivi-sorties` en `vi.fn()`), plus :

```ts
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
// beforeEach : viderBase, base.participant = null, mocks remis à zéro, edition = await creerEditionCloves(db)
vi.mock("@/lib/cloves/sessions", async (original) => ({
  ...(await original<typeof import("@/lib/cloves/sessions")>()),
  participantConnecte: vi.fn(async () => base.participant),
}));
const { POST: lancer } = await import("@/app/api/cloves/paiement/route");
const { GET: relire } = await import("@/app/api/cloves/paiement/[reference]/route");
const { POST: webhook } = await import("@/app/webhooks/payment/route");
const moyen = { pays: "CI", operateur: "orange", telephonePaiement: "0101010101" };
const requete = (corps: unknown) => new Request("http://localhost/api/cloves/paiement", { method: "POST", body: JSON.stringify(corps) });
const relireRef = (reference: string) => relire(new Request("http://localhost"), { params: Promise.resolve({ reference }) });
const connecte = async (valeurs = {}) => {
  const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, confirmeLe: null, ...valeurs });
  base.participant = { ...p, edition };
  return p;
};
```

```ts
it("le navigateur atteint les routes de paiement sous le chemin du cookie CLOVES", async () => {
  expect(URL_PAIEMENT_CLOVES.startsWith(`${CHEMIN_COOKIE_CLOVES}/`)).toBe(true);
  const { default: config } = await import("../next.config");
  expect(await config.rewrites?.()).toContainEqual({
    source: `${URL_PAIEMENT_CLOVES}/:chemin*`, destination: "/api/cloves/paiement/:chemin*",
  });
});

describe("POST /api/cloves/paiement", () => {
  it("sans participant connecté : 401, aucun payin", async () => {
    expect((await lancer(requete(moyen))).status).toBe(401);
    expect(creerPayin).not.toHaveBeenCalled();
  });
  it("profil non validé : 409 avec le message du domaine", async () => {
    await connecte({ statut: "en_attente" });
    const reponse = await lancer(requete(moyen));
    expect(reponse.status).toBe(409);
    expect(await reponse.json()).toEqual({ statut: "error", message: "Ton profil doit d’abord être validé par l’équipe." });
  });
  it("opérateur absent du pays : 422", async () => {
    await connecte();
    expect((await lancer(requete({ ...moyen, pays: "TG", operateur: "orange" }))).status).toBe(422);
  });
  it("non-membre validé : payin au tarif non-membre, sans identité dans les métadonnées", async () => {
    const p = await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const corps = await (await lancer(requete(moyen))).json();
    expect(corps).toMatchObject({ statut: "pending", reference: expect.stringMatching(/^CLANS-CLV-/) });
    const payin = vi.mocked(creerPayin).mock.calls[0][0];
    expect(payin).toMatchObject({ amount: 25000, currency: "XOF", operator: "orange", phone_number: "2250101010101" });
    expect(payin.metadata).toMatchObject({ type: "cloves", edition_id: edition.id, participant_id: p.id });
    for (const valeur of [p.email, p.nom, p.prenom, p.telephone]) expect(JSON.stringify(payin.metadata)).not.toContain(valeur);
  });
  it("payé tout de suite : participation confirmée", async () => {
    const p = await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "SUCCESS" });
    expect((await (await lancer(requete(moyen))).json()).statut).toBe("paid");
    const [apres] = await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id));
    expect(apres.statut).toBe("confirme");
  });
  it("Wave : retour sur l'espace CLOVES", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://clans-aventures.com");
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING", provider_link: "https://pay.wave.com/x" });
    const corps = await (await lancer(requete({ ...moyen, operateur: "wave" }))).json();
    expect(corps).toMatchObject({ statut: "redirect", url: "https://pay.wave.com/x" });
    const payin = vi.mocked(creerPayin).mock.calls[0][0];
    expect(payin.success_url).toBe(`https://clans-aventures.com/cloves/espace?paiement=retour&ref=${encodeURIComponent(corps.reference)}`);
    expect(payin.cancel_url).toBe(`${payin.success_url}&annule=1`);
    vi.unstubAllEnvs();
  });
  it("passerelle injoignable : 502, paiement en échec", async () => {
    await connecte();
    vi.mocked(creerPayin).mockRejectedValue(new Error("Paiement indisponible."));
    expect((await lancer(requete(moyen))).status).toBe(502);
    expect((await db.select().from(clovesPaiements))[0].statut).toBe("echoue");
  });
});

describe("GET /api/cloves/paiement/[reference]", () => {
  it("référence de sortie : 404", async () => {
    await connecte();
    expect((await relireRef("CLANS-EVT-123")).status).toBe(404);
  });
  it("sans connexion : 401", async () => {
    expect((await relireRef("CLANS-CLV-123")).status).toBe(401);
  });
  it("paiement d'un autre participant : 404, la passerelle n'est pas interrogée", async () => {
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const { reference } = await (await lancer(requete(moyen))).json();
    await connecte({ genre: "homme" });
    expect((await relireRef(reference)).status).toBe(404);
    expect(statutPaiement).not.toHaveBeenCalled();
  });
  it("son propre paiement réussi : paid", async () => {
    await connecte();
    vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
    const { reference } = await (await lancer(requete(moyen))).json();
    vi.mocked(statutPaiement).mockResolvedValue({ status: "SUCCESS", amount: 25000, is_terminal: true });
    expect(await (await relireRef(reference)).json()).toEqual({ statut: "paid", reference });
  });
});

it("webhook : une référence CLOVES est suivie par le circuit CLOVES", async () => {
  await connecte();
  vi.mocked(creerPayin).mockResolvedValue({ success: true, status: "PENDING" });
  const { reference } = await (await lancer(requete(moyen))).json();
  vi.mocked(statutPaiement).mockResolvedValue({ status: "SUCCESS", amount: 25000, is_terminal: true });
  const reponse = await webhook(new Request("http://localhost/webhooks/payment", { method: "POST", body: JSON.stringify({ order_id: reference }) }));
  expect(await reponse.json()).toEqual({ received: true, found: true, etat: "paye" });
  expect(suivrePaiementSortie).not.toHaveBeenCalled();
  expect(suivrePaiement).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-paiement-routes.test.ts` → échec : module `@/app/api/cloves/paiement/route` introuvable.
- [ ] **Step 3: Implémenter** les deux routes en copiant la structure de `src/app/api/sorties/paiement/route.ts` et `…/[reference]/route.ts` (participant à la place du payeur, pas de coordonnées dans le corps), la constante, la réécriture et la branche du webhook.
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-paiement-routes.test.ts tests/sorties-routes.test.ts` → tout passe (les sorties ne bougent pas).
- [ ] **Step 5: Vérifier** `npx next typegen`, `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : routes de paiement et branche du webhook`.

### Task 6: Page de connexion `/cloves/connexion`

**Files:**
- Create: `src/app/cloves/connexion/page.tsx`, `src/app/cloves/connexion/actions.ts`, `src/app/cloves/connexion/formulaire-connexion.tsx`
- Test: `tests/cloves-connexion.test.ts`

**Interfaces:**
- Consumes : Task 4 (`envoyerCodeCloves`, `connexionCloves`, `participantConnecte`).
- Produces (hors socle) :
  - Server Functions (`"use server"`, `actions.ts`) : `demanderCodeCloves(saisie: string): Promise<{ ok: true; emailMasque: string } | { ok: false; message: string }>` ; `entrerEspaceCloves(saisie: string, code: string): Promise<{ ok: true } | { ok: false; message: string }>`. Mêmes validations, messages et `try/catch` que `demanderCode` / `verifierCode` de `src/app/connexion/actions.ts` (email : `z.email()` après `trim().toLowerCase()` ; code : chiffres seuls, exactement 6), sauf email invalide : « Indique l’adresse email utilisée pour ton inscription CLOVES. ». Masquage comme `masquer` de ce fichier (non exporté : le recopier).
  - `FormulaireConnexionCloves()` (`formulaire-connexion.tsx`, client, sans props).

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-connexion.test.ts` (sans base) :

```ts
vi.mock("@/lib/cloves/sessions", () => ({
  envoyerCodeCloves: vi.fn(async () => ({ ok: true })),
  connexionCloves: vi.fn(async () => true),
}));
const { envoyerCodeCloves, connexionCloves } = await import("@/lib/cloves/sessions");
const { demanderCodeCloves, entrerEspaceCloves } = await import("@/app/cloves/connexion/actions");
beforeEach(() => { vi.mocked(envoyerCodeCloves).mockClear(); vi.mocked(connexionCloves).mockClear(); });

describe("demanderCodeCloves", () => {
  it("normalise l'adresse et renvoie l'email masqué", async () => {
    expect(await demanderCodeCloves("  Awa@Example.com ")).toEqual({ ok: true, emailMasque: "a•••@example.com" });
    expect(envoyerCodeCloves).toHaveBeenCalledWith("awa@example.com");
  });
  it("adresse invalide : message CLOVES, rien n'est envoyé", async () => {
    expect(await demanderCodeCloves("pas-un-email"))
      .toEqual({ ok: false, message: "Indique l’adresse email utilisée pour ton inscription CLOVES." });
    expect(envoyerCodeCloves).not.toHaveBeenCalled();
  });
  it("limite anti-abus : le message du domaine est transmis", async () => {
    vi.mocked(envoyerCodeCloves).mockResolvedValueOnce({ ok: false, message: "Trop de demandes. Réessaie dans une heure." });
    expect(await demanderCodeCloves("awa@example.com")).toEqual({ ok: false, message: "Trop de demandes. Réessaie dans une heure." });
  });
});

describe("entrerEspaceCloves", () => {
  it("garde les seuls chiffres du code", async () => {
    expect(await entrerEspaceCloves("awa@example.com", "12 34 56")).toEqual({ ok: true });
    expect(connexionCloves).toHaveBeenCalledWith("awa@example.com", "123456");
  });
  it("code de moins de 6 chiffres : refusé sans essai", async () => {
    expect(await entrerEspaceCloves("awa@example.com", "123")).toEqual({ ok: false, message: "Le code contient 6 chiffres." });
    expect(connexionCloves).not.toHaveBeenCalled();
  });
  it("code faux ou expiré", async () => {
    vi.mocked(connexionCloves).mockResolvedValueOnce(false);
    expect(await entrerEspaceCloves("awa@example.com", "123456"))
      .toEqual({ ok: false, message: "Code incorrect ou expiré. Vérifie-le ou demande un nouveau code." });
  });
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-connexion.test.ts` → échec : module `@/app/cloves/connexion/actions` introuvable.
- [ ] **Step 3: Implémenter** `actions.ts`, puis l'interface :
  - `page.tsx` : `metadata = { title: "Connexion CLOVES", robots: { index: false } }` ; fond `bg-charbon`, accents or (`text-sable`) ; sur-titre « Une expérience signée CLANS », titre `font-titre` « Mon espace CLOVES » ; `<Suspense fallback={null}><DejaConnecte /></Suspense>` (`if (await participantConnecte()) redirect("/cloves/espace")`) puis `<FormulaireConnexionCloves />` ; sous le formulaire, lien « Tu es membre CLANS ? Connecte-toi à ton espace membre » → `/connexion?suite=/cloves/espace`.
  - `formulaire-connexion.tsx` : étape « email » (libellé « Adresse email de ton inscription », bouton « Recevoir mon code ») puis étape « code » (« Un code à 6 chiffres vient d’être envoyé à {emailMasque}. Il est valable 10 minutes. », libellé « Code reçu par email », bouton « Entrer dans mon espace », lien « Changer d’adresse »). Succès : `window.location.assign("/cloves/espace")` (chargement complet, pour la raison décrite dans `src/app/connexion/connexion-form.tsx`). Erreurs sous le champ, `useTransition` comme ce formulaire.
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-connexion.test.ts` → tout passe.
- [ ] **Step 5: Vérifier** `npx next typegen`, `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : page de connexion par code`.

### Task 7: Espace participant — en-tête, onglets et Accueil

**Files:**
- Modify: `src/lib/cloves/regles.ts`
- Create: `src/app/cloves/espace/layout.tsx`, `src/app/cloves/espace/onglets.tsx`, `src/app/cloves/espace/page.tsx`, `src/app/cloves/espace/paiement-cloves.tsx`, `src/app/cloves/espace/actions.ts`
- Test: `tests/cloves-espace.test.ts`

**Interfaces:**
- Consumes : socle `type Phase`, `type CalendrierEdition`, `phaseEdition(edition: CalendrierEdition, maintenant: Date): Phase` (`regles.ts`), `placesRestantes(editionId: number): Promise<{ femmes: number; hommes: number }>` (`editions.ts`) ; phase 1 hors socle `LIBELLES_PHASE: Record<Phase, string>` (`regles.ts`) ; Task 1 (`tarifPour`, `paiementEnCours`, `PREFIXE_REFERENCE_CLOVES`), Task 4 (`exigerParticipant`, `fermerSessionCloves`), Task 5 (`URL_PAIEMENT_CLOVES`) ; existants `PaiementMobileMoney({ pays, operateur, telephone, onPays, onOperateur, onTelephone })` (`src/app/inscription/paiement-mobile-money.tsx`), `formatFcfa` (`src/lib/adhesion.ts`), `formaterDateHeure` (`src/lib/membres.ts`), `fermerSession()` (`auth.ts`).
- Produces (hors socle ; les deux premiers dans `regles.ts`, pur) :
  - `type EtapeParcours = { cle: "inscription" | "paiement" | "profil" | "selection" | "matchs" | "echanges" | "choix_final" | "rendez_vous"; libelle: string; etat: "faite" | "en_cours" | "a_venir"; date: Date | null }`
  - `etapesParcours(participant: Pick<ParticipantCloves, "statut" | "identifiant">, edition: CalendrierEdition, maintenant: Date): EtapeParcours[]` (import de type seulement) :

    | cle | libellé | date | faite si | en_cours si |
    |---|---|---|---|---|
    | inscription | Inscription validée | null | statut ∈ valide, confirme, exclu | statut = en_attente |
    | paiement | Paiement | selectionOuverteLe | identifiant ≠ null | statut = valide |
    | profil | Profil anonyme créé | null | identifiant ≠ null | jamais |
    | selection | Sélection des profils | selectionOuverteLe | maintenant ≥ matchsRevelesLe | selectionOuverteLe ≤ maintenant < matchsRevelesLe |
    | matchs | Révélation des matchs | matchsRevelesLe | maintenant ≥ matchsRevelesLe | jamais |
    | echanges | Échanges | matchsRevelesLe | maintenant ≥ rendezVousLe | matchsRevelesLe ≤ maintenant < rendezVousLe |
    | choix_final | Choix final | choixFinalOuvertLe | maintenant ≥ choixFinalFermeLe | choixFinalOuvertLe ≤ maintenant < choixFinalFermeLe |
    | rendez_vous | Rendez-vous | rendezVousLe | maintenant ≥ fin | rendezVousLe ≤ maintenant < fin |

    (fin = `finLe ?? rendezVousLe + 6 h`, comme `phaseEdition`) ; sinon `a_venir`.
  - `deconnexionCloves(): Promise<void>` (`actions.ts`, `"use server"`) : `fermerSessionCloves()`, `fermerSession()`, `redirect("/cloves")`.
  - `onglets.tsx` : `OngletsCloves({ onglets }: { onglets: { libelle: string; href: string; disponible: boolean }[] })` (client, onglet actif par `usePathname`, onglet indisponible rendu en texte atténué, non cliquable).
  - `paiement-cloves.tsx` : `PaiementCloves({ montantTexte, tarif, complet, referenceEnCours }: { montantTexte: string; tarif: "membre" | "non_membre"; complet: string | null; referenceEnCours: string | null })` (client ; `referenceEnCours` non nul → démarre directement en relecture de ce paiement).

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-espace.test.ts` (pur, sans base ; imports `etapesParcours`, `type CalendrierEdition` de `@/lib/cloves/regles`, `type ParticipantCloves` de `@/lib/cloves/participants`) :

```ts
const calendrier: CalendrierEdition = {
  statut: "publiee",
  inscriptionsFermeesLe: new Date("2027-01-20T23:59:00Z"),
  selectionOuverteLe: new Date("2027-01-25T00:00:00Z"),
  matchsRevelesLe: new Date("2027-02-01T00:00:00Z"),
  choixFinalOuvertLe: new Date("2027-02-04T00:00:00Z"),
  choixFinalFermeLe: new Date("2027-02-06T00:00:00Z"),
  rendezVousLe: new Date("2027-02-13T18:00:00Z"),
  finLe: new Date("2027-02-14T00:00:00Z"),
};
const etats = (statut: ParticipantCloves["statut"], identifiant: string | null, quand: string) =>
  etapesParcours({ statut, identifiant }, calendrier, new Date(quand)).map((e) => e.etat);

describe("etapesParcours", () => {
  it("huit étapes, libellés de la spec et dates du calendrier", () => {
    const etapes = etapesParcours({ statut: "valide", identifiant: null }, calendrier, new Date("2027-01-10T00:00:00Z"));
    expect(etapes.map((e) => e.libelle)).toEqual(["Inscription validée", "Paiement", "Profil anonyme créé",
      "Sélection des profils", "Révélation des matchs", "Échanges", "Choix final", "Rendez-vous"]);
    expect(etapes.map((e) => e.date)).toEqual([null, calendrier.selectionOuverteLe, null, calendrier.selectionOuverteLe,
      calendrier.matchsRevelesLe, calendrier.matchsRevelesLe, calendrier.choixFinalOuvertLe, calendrier.rendezVousLe]);
  });
  it("en attente de validation", () => {
    expect(etats("en_attente", null, "2027-01-10T00:00:00Z")).toEqual(["en_cours", ...Array(7).fill("a_venir")]);
  });
  it("validé : paiement à faire", () => {
    expect(etats("valide", null, "2027-01-10T00:00:00Z")).toEqual(["faite", "en_cours", ...Array(6).fill("a_venir")]);
  });
  it("confirmé pendant la sélection", () => {
    expect(etats("confirme", "CLV-027", "2027-01-28T00:00:00Z"))
      .toEqual(["faite", "faite", "faite", "en_cours", "a_venir", "a_venir", "a_venir", "a_venir"]);
  });
  it("pendant le choix final, les échanges continuent", () => {
    expect(etats("confirme", "CLV-027", "2027-02-05T00:00:00Z"))
      .toEqual(["faite", "faite", "faite", "faite", "faite", "en_cours", "en_cours", "a_venir"]);
  });
  it("le soir du rendez-vous, puis après", () => {
    expect(etats("confirme", "CLV-027", "2027-02-13T20:00:00Z")).toEqual([...Array(7).fill("faite"), "en_cours"]);
    expect(etats("confirme", "CLV-027", "2027-02-15T00:00:00Z")).toEqual(Array(8).fill("faite"));
  });
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-espace.test.ts` → échec : `etapesParcours` n'est pas exporté.
- [ ] **Step 3: Implémenter** `etapesParcours` dans `regles.ts`, puis l'interface (charte du socle : fond charbon, accents or, bandeau vert `bg-foret`) :
  - `layout.tsx` : `metadata = { title: "Mon aventure CLOVES", robots: { index: false } }` ; `EspaceClovesLayout({ children }: LayoutProps<"/cloves/espace">)` → conteneur `min-h-svh bg-charbon text-ivoire`, `<Suspense>` autour de `EnTeteEspace` (async : `exigerParticipant()`), puis `<main>{children}</main>`. En-tête : bandeau vert « CLOVES · Mon aventure personnelle » ; lien retour « Bon plan » → `/espace-membre/bon-plan` si `membreId`, sinon « Accueil » → `/` ; à droite, `identifiant` en `font-titre text-sable` s'il existe ; pastille de statut (en_attente « Profil en cours de validation », valide « Profil validé · participation à régler », confirme « Participation confirmée », exclu « Participation interrompue », refuse « Inscription non retenue », annule « Inscription annulée ») ; `<OngletsCloves>` avec Accueil `/cloves/espace` (disponible), Profils `/cloves/espace/profils`, Matchs `/cloves/espace/matchs`, Final `/cloves/espace/final` (indisponibles : les phases 3 et 5 les ouvrent en créant leur page) ; formulaire `action={deconnexionCloves}` bouton « Se déconnecter ». Jamais le nom, l'email ni le téléphone dans l'en-tête.
  - `page.tsx` : `AccueilCloves({ searchParams }: PageProps<"/cloves/espace">)` → `<Suspense>` → `Accueil` : `exigerParticipant()`, `await connection()` puis `const maintenant = new Date()` ; titre « Bienvenue dans l’aventure » ; « Phase en cours : {LIBELLES_PHASE[phaseEdition(p.edition, maintenant)]} » ; liste des étapes (`etapesParcours`) avec `formaterDateHeure(date)` (étape `paiement` : « Avant le … ») ; rendez-vous le {date}, lieu seulement si `statut === "confirme"` et `lieu` renseigné. Selon le statut : `en_attente` → « Ton profil est en cours de validation par l’équipe. Tu recevras un email dès qu’il sera validé. » ; `valide` et paiements ouverts (`edition.statut === "publiee"` et `maintenant < selectionOuverteLe`) → `<PaiementCloves>` ; `valide` sinon → « Les paiements sont clos pour cette édition. » ; `confirme` → « Ta participation est confirmée. Ton identifiant : {identifiant}. ». Données de `PaiementCloves` : `tarifPour(p)` (`montantTexte = ${formatFcfa(montant)} FCFA`), `placesRestantes(p.editionId)` (`complet = « Complet pour les femmes. » / « Complet pour les hommes. »` si la valeur du genre ≤ 0 **et** aucun paiement en cours), `referenceEnCours` = la référence du retour Wave (`await searchParams` : `paiement === "retour"` et `ref` commençant par `PREFIXE_REFERENCE_CLOVES`, annulé ou non : la relecture dit si le paiement a abouti, et un paiement Wave annulé passe ainsi en `annule` au lieu de bloquer un nouvel essai pendant 15 min), à défaut `paiementEnCours(p.id)`.
  - `paiement-cloves.tsx` : même machine d'états et mêmes délais que `src/components/sorties/paiement-sortie.tsx` (relecture toutes les 3 s, 60 tentatives, `router.refresh()` une fois payé) — ce composant n'est pas réutilisable tel quel (lié à `SortieAffichee` et `/api/sorties`) : on réutilise `PaiementMobileMoney`. `fetch(URL_PAIEMENT_CLOVES)` en POST, relecture `${URL_PAIEMENT_CLOVES}/${encodeURIComponent(reference)}`. Textes : bouton « Régler ma participation · {montantTexte} » et dessous « Tarif membre » / « Tarif non-membre » ; formulaire « Régler ma participation », bouton « Payer {montantTexte} », « Annuler » ; en cours « Paiement en cours… » + instruction + « Référence : … » ; payé « Paiement confirmé : ta place est réservée ! Ton identifiant et un email de confirmation arrivent. » ; échec : le message renvoyé par la route ; `complet` affiché à la place du bouton.
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-espace.test.ts` → tout passe.
- [ ] **Step 5: Vérifier** `npx next typegen`, `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : espace participant, en-tête, onglets et accueil`.

### Task 8: Tâche périodique et annulation des inscriptions non réglées

**Files:**
- Create: `src/lib/cloves/taches.ts`
- Modify: `src/lib/jobs.ts` (`FILE_CLOVES`), `src/lib/notifications.ts` (`cloves-annule`)
- Test: `tests/cloves-taches.test.ts`

**Interfaces:**
- Consumes : tables `clovesEditions`, `clovesParticipants`, `clovesTachesFaites` ; `type EditionCloves` ; `programmerNotification`.
- Produces :
  - `avancerEditionsCloves(maintenant: Date): Promise<string[]>` (socle) — pour chaque édition au statut ≠ `brouillon`, pour chaque tâche dont `echeance(edition) <= maintenant` : réserver la clé (`insert … onConflictDoNothing().returning()` dans `clovesTachesFaites`) ; si réservée, `executer(edition)` ; en cas d'erreur, supprimer la réservation (nouvel essai au prochain passage) et journaliser ; renvoie les clés exécutées.
  - Interne (non exporté, complété par les phases 3 à 5) : `type TacheCloves = { cle: string; echeance: (edition: EditionCloves) => Date; executer: (edition: EditionCloves) => Promise<void> }` et `const TACHES_CLOVES: TacheCloves[] = [{ cle: "annulation_non_payes", echeance: (e) => e.selectionOuverteLe, executer: annulerNonPayes }]`.
  - `annulerNonPayes` : un `update … returning` (`statut` `en_attente` ou `valide` → `annule`, `annuleLe = now()`) puis un `cloves-annule` par personne, chaque envoi dans son `try/catch` journalisé.
  - `jobs.ts` : `export const FILE_CLOVES = "cloves-phases";` créée dans `boss()`, planifiée `*/15 * * * *`, travailleur : `const { avancerEditionsCloves } = await import("./cloves/taches")` puis `avancerEditionsCloves(new Date())`, journal des clés faites.
  - `Notification` : `| { modele: "cloves-annule"; email: string; prenom: string; titre: string }`.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-taches.test.ts` (mocks `@/lib/db` et `@/lib/jobs`) :

```ts
const statutDe = async (id: string) => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];
const apres = (edition: EditionCloves) => new Date(edition.selectionOuverteLe.getTime() + 60_000);

it("à l'ouverture de la sélection : annule les non réglés, prévient par e-mail, une seule fois", async () => {
  const edition = await creerEditionCloves(db);
  const enAttente = await creerParticipantCloves(db, edition.id, { statut: "en_attente", identifiant: null });
  const valide = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, genre: "homme" });
  const confirme = await creerParticipantCloves(db, edition.id);
  const refuse = await creerParticipantCloves(db, edition.id, { statut: "refuse", identifiant: null });
  expect(await avancerEditionsCloves(apres(edition))).toEqual(["annulation_non_payes"]);
  expect(await statutDe(enAttente.id)).toMatchObject({ statut: "annule", annuleLe: expect.any(Date) });
  expect((await statutDe(valide.id)).statut).toBe("annule");
  expect((await statutDe(confirme.id)).statut).toBe("confirme");
  expect((await statutDe(refuse.id)).statut).toBe("refuse");
  const envois = vi.mocked(programmerNotification).mock.calls.map(([t]) => t);
  expect(envois).toEqual(expect.arrayContaining([
    { modele: "cloves-annule", email: enAttente.email, prenom: enAttente.prenom, titre: edition.titre },
    { modele: "cloves-annule", email: valide.email, prenom: valide.prenom, titre: edition.titre },
  ]));
  expect(envois).toHaveLength(2);
  expect(await avancerEditionsCloves(apres(edition))).toEqual([]);
  expect(programmerNotification).toHaveBeenCalledTimes(2);
});
it("avant l'ouverture de la sélection : rien", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null });
  expect(await avancerEditionsCloves(new Date(edition.selectionOuverteLe.getTime() - 60_000))).toEqual([]);
  expect((await statutDe(p.id)).statut).toBe("valide");
});
it("édition en brouillon : ignorée", async () => {
  const edition = await creerEditionCloves(db, { statut: "brouillon" });
  expect(await avancerEditionsCloves(apres(edition))).toEqual([]);
});
it("un e-mail en échec n'empêche ni l'annulation ni les autres e-mails", async () => {
  const edition = await creerEditionCloves(db);
  const [a, b] = [
    await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null }),
    await creerParticipantCloves(db, edition.id, { statut: "valide", identifiant: null, genre: "homme" }),
  ];
  vi.mocked(programmerNotification).mockRejectedValueOnce(new Error("file indisponible"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await avancerEditionsCloves(apres(edition))).toEqual(["annulation_non_payes"]);
  expect([(await statutDe(a.id)).statut, (await statutDe(b.id)).statut]).toEqual(["annule", "annule"]);
  expect(programmerNotification).toHaveBeenCalledTimes(2);
});
```

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-taches.test.ts` → échec : module `@/lib/cloves/taches` introuvable.
- [ ] **Step 3: Implémenter** `src/lib/cloves/taches.ts` (`import "server-only"`), `FILE_CLOVES` dans `jobs.ts`, et le cas `cloves-annule` de `notifications.ts` : sujet « CLOVES : ton inscription est annulée » ; « Bonjour {prénom}, » ; « La sélection des profils de CLOVES · {titre} a commencé : ton inscription, qui n’avait pas été finalisée (validation ou paiement), est annulée. » ; « Nous espérons te retrouver à une prochaine édition ! » ; pas de bouton. Note : un paiement lancé avant la clôture et confirmé ensuite rend la place (Task 2) ; la personne reçoit alors aussi « Participation confirmée ».
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-taches.test.ts` → tout passe.
- [ ] **Step 5: Vérifier** `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : tâche périodique et annulation des inscriptions non réglées`.

### Task 9: Administration — gestion des paiements et paiements à rembourser

**Files:**
- Modify: `src/lib/cloves/paiements.ts`, `src/lib/cloves/statistiques.ts`, `tests/cloves-statistiques.test.ts` (attente complétée), `src/app/admin/(gestion)/cloves/page.tsx`, `src/app/admin/(gestion)/cloves/navigation-cloves.tsx`, `src/app/admin/(gestion)/cloves/selecteur-edition.tsx`
- Create: `src/app/admin/(gestion)/cloves/paiements/page.tsx`
- Test: `tests/cloves-admin-paiements.test.ts`

**Interfaces:**
- Consumes : socle `listeEditions(): Promise<EditionCloves[]>` ; phase 1 hors socle `editionChoisie(editions: EditionCloves[], parametre: string | string[] | undefined): EditionCloves | null` (`editions.ts`), `type CompteParGenre`, `type StatistiquesEdition`, `statistiquesEdition(editionId: number): Promise<StatistiquesEdition>` (`statistiques.ts`), `NavigationCloves({ actif, editionId })`, `SelecteurEdition({ editions, editionId, chemin })` ; existants `EnTete`, `Carte`, `Vide`, `ChargementPage` (`ui.tsx`), `formatFcfa`, `formaterDateHeure`.
- Produces (hors socle) :
  - `paiements.ts` : `type LignePaiementAdmin = { reference: string; creeLe: Date; confirmeLe: Date | null; montant: number; tarif: "membre" | "non_membre"; statut: (typeof clovesPaiements.$inferSelect)["statut"]; operateur: string; telephoneDebite: string; aRembourser: boolean; motifRemboursement: string | null; participant: { prenom: string; nom: string; email: string; telephone: string; genre: ParticipantCloves["genre"] }; identifiant: string | null }` — `identifiant` renseigné **seulement** si `aRembourser`. `listePaiementsCloves(editionId: number): Promise<LignePaiementAdmin[]>`, `creeLe` décroissant.
  - `StatistiquesEdition` gagne `aRembourser: number` (paiements `reussi` marqués à rembourser de l'édition). « Payées » par genre reste `confirmes` de la phase 1 : en phase 2, seul `confirmerPaiementCloves` fait passer un participant en `confirme`.
  - `NavigationCloves` : `actif` accepte aussi `"paiements"`, lien « Paiements » → `/admin/cloves/paiements?edition=…` ; `SelecteurEdition` : `chemin` accepte aussi `"/admin/cloves/paiements"`.

- [ ] **Step 1: Écrire les tests qui échouent** — `tests/cloves-admin-paiements.test.ts` (mock `@/lib/db` seulement) ; paiements insérés directement :

```ts
let n = 0;
const paiement = (participantId: string, editionId: number, valeurs: Partial<typeof clovesPaiements.$inferInsert> = {}) =>
  db.insert(clovesPaiements).values({ reference: `CLANS-CLV-T${++n}`, participantId, editionId, montant: 25000,
    tarif: "non_membre", devise: "XOF", operateur: "orange", pays: "CI", telephoneDebite: "2250101010101",
    statut: "reussi", ...valeurs }).returning().then(([l]) => l);

it("liste les paiements avec l'identité réelle et le tarif, sans identifiant CLV", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-027" });
  await paiement(p.id, edition.id);
  const [ligne] = await listePaiementsCloves(edition.id);
  expect(ligne).toMatchObject({ tarif: "non_membre", statut: "reussi", montant: 25000, aRembourser: false, identifiant: null,
    participant: { prenom: p.prenom, nom: p.nom, email: p.email, telephone: p.telephone, genre: "femme" } });
  expect(JSON.stringify(await listePaiementsCloves(edition.id))).not.toContain("CLV-027");
});
it("paiement à rembourser : identifiant CLV visible avec l'identité et le motif", async () => {
  const edition = await creerEditionCloves(db);
  const p = await creerParticipantCloves(db, edition.id, { identifiant: "CLV-027" });
  await paiement(p.id, edition.id, { aRembourser: true, motifRemboursement: "Participation déjà réglée" });
  expect((await listePaiementsCloves(edition.id))[0])
    .toMatchObject({ identifiant: "CLV-027", motifRemboursement: "Participation déjà réglée", participant: { email: p.email } });
});
it("n'inclut pas les paiements d'une autre édition", async () => {
  const [a, b] = [await creerEditionCloves(db), await creerEditionCloves(db, { statut: "archivee" })];
  await paiement((await creerParticipantCloves(db, b.id)).id, b.id);
  expect(await listePaiementsCloves(a.id)).toEqual([]);
});
it("statistiquesEdition : payées par genre et paiements à rembourser", async () => {
  const edition = await creerEditionCloves(db);
  const femme = await creerParticipantCloves(db, edition.id);
  const homme = await creerParticipantCloves(db, edition.id, { genre: "homme", statut: "valide", identifiant: null });
  await paiement(femme.id, edition.id);
  await paiement(homme.id, edition.id, { aRembourser: true, motifRemboursement: "Complet pour les hommes" });
  await paiement(homme.id, edition.id, { statut: "en_attente" });
  expect(await statistiquesEdition(edition.id)).toMatchObject({
    confirmes: { femmes: 1, hommes: 0, total: 1 }, aRembourser: 1,
  });
});
```

  Dans `tests/cloves-statistiques.test.ts` (phase 1), ajouter `aRembourser: 0` à l'objet attendu par `toEqual`.

- [ ] **Step 2: Constater l'échec** — `npx vitest run tests/cloves-admin-paiements.test.ts` → échec : `listePaiementsCloves` n'est pas une fonction.
- [ ] **Step 3: Implémenter** `listePaiementsCloves` (une requête, jointure `clovesParticipants`) et `aRembourser` (un `count()` sur `clovesPaiements` ajouté à `statistiquesEdition`), puis l'interface :
  - `paiements/page.tsx` : `metadata = { title: "CLOVES — paiements" }` ; `PaiementsClovesAdmin({ searchParams }: PageProps<"/admin/cloves/paiements">)` → `<Suspense fallback={<ChargementPage />}>` ; même ouverture que le tableau de bord de la phase 1 (`listeEditions()`, `editionChoisie(editions, parametres.edition)`, aucune édition → `Vide` « Aucune édition CLOVES : crée la première. ») ; `EnTete` « CLOVES — paiements », texte « Paiements Mobile Money de l’édition. Les remboursements se font à la main, comme pour les sorties. » ; `SelecteurEdition` (`chemin="/admin/cloves/paiements"`), `NavigationCloves actif="paiements"`. Carte « À rembourser » (si au moins une ligne) : prénom nom, email, téléphone, `identifiant`, motif, montant, opérateur et numéro débité, référence. Carte « Tous les paiements » : date (`formaterDateHeure(creeLe)`), prénom nom, email, téléphone, tarif (« Membre » / « Non-membre »), montant (`formatFcfa` + « FCFA »), statut (« En attente », « Réussi », « Échoué », « Annulé »), référence, mention « À rembourser » le cas échéant ; **aucun `CLV`** hors de la carte « À rembourser ». Liste vide : « Aucun paiement pour cette édition. »
  - Tableau de bord (`cloves/page.tsx`) : tuile « Paiements à rembourser » `{aRembourser}` avec lien vers `/admin/cloves/paiements?edition={id}` ; les tuiles « Inscriptions payées », « Femmes », « Hommes » de la phase 1 restent sur `confirmes`.
- [ ] **Step 4: Relancer** `npx vitest run tests/cloves-admin-paiements.test.ts tests/cloves-statistiques.test.ts` → tout passe ; puis toute la suite `npx vitest run`.
- [ ] **Step 5: Vérifier** `npx next typegen`, `npx tsc --noEmit -p .` et `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) : `CLOVES : gestion des paiements dans l’admin, paiements à rembourser`.
