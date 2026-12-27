# CLOVES phase 4 — messagerie anonyme, blocage, signalements, exclusion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deux participants qui ont matché s'écrivent anonymement dans `/cloves/espace/matchs/[identifiant]`, coordonnées masquées, avec blocage et signalement ; l'admin ne lit que les messages signalés et exclut un participant par son identifiant CLV.

**Architecture:** `src/lib/cloves/messagerie.ts` porte les règles (accès à une conversation, envoi masqué, email limité à un par 6 h, blocage, signalement, lecture des signalements par l'admin) ; `masquerCoordonnees` (`regles.ts`) est durci pour les messages ; `exclureParIdentifiant` (`participants.ts`) exclut, ferme les sessions CLOVES et garde l'exclusion, signalée ensuite à la validation. Côté participant : une page serveur rafraîchie toutes les 10 s par `router.refresh()` et trois Server Functions postées sous `/cloves` (le cookie `clans_cloves` part avec) ; côté admin : rubriques « Messagerie et signalements » et « Cadeaux et attentions ».

**Tech Stack:** Next.js 16.4 (App Router, `cacheComponents`), React 19, Drizzle ORM + PostgreSQL, zod 4, Tailwind 4, pg-boss (via `programmerNotification`), Vitest + PGlite.

**Spec:** docs/superpowers/specs/2026-12-25-cloves-design.md (et le socle docs/superpowers/plans/2026-12-25-cloves-00-socle.md) — sections utiles : 5.5 « Conversation », 5.6, 5.7, 5.8 « Messagerie et signalements » et « Cadeaux et attentions », 5.9, 5.11 « Messagerie, blocage, signalement ».

## Global Constraints

Toutes les contraintes du socle s'appliquent (tables, fichiers, noms, signatures, Suspense et `new Date()`, français et tutoiement, patron de tests, `tsc` + `eslint` avant chaque fin de tâche, commits seulement sur autorisation, anonymat). Propres à cette phase :

- **Aucune migration** : `cloves_messages`, `cloves_blocages`, `cloves_signalements`, `cloves_exclusions`, `cloves_sessions` et les colonnes `masquages`, `dernierEmailMessageLe`, `motifExclusion`, `exclureLe` existent depuis `0017_cloves`.
- **Accès à une conversation** (lecture, blocage, signalement) : le demandeur est `confirme` (statut **relu en base**, comme `basculerSelection` en phase 3) ; l'autre est un participant de la même édition désigné par son identifiant CLV ; les deux sélections réciproques existent dans `cloves_selections` ; `maintenant ≥ matchsRevelesLe`. Sinon, toujours la même erreur « Conversation introuvable. » : une sélection unilatérale, un CLV inconnu et un match pas encore révélé ne se distinguent pas (anti-but « Quelqu'un voit qui l'a choisi sans réciprocité »).
- **Écriture** : « messages texte (1 000 caractères max), seulement entre deux personnes ayant matché, pendant la phase d'échanges (jusqu'au rendez-vous) » = phase `echanges`, `choix_final` ou `rendez_vous`, l'autre `confirme`, aucun blocage dans un sens ou dans l'autre. Motifs de lecture seule, dans cet ordre : l'autre n'est plus `confirme` (exclu, annulé) → « Ce participant a quitté l’expérience. » ; blocage par le demandeur → « Tu as bloqué ce participant : la conversation est fermée. » ; blocage par l'autre → « Cette conversation est fermée. » (on ne dit pas qui a bloqué) ; toute autre phase → « Les échanges sont terminés. »
- **Masquage** : coordonnées « remplacé[es] par « [coordonnée masquée] » », y compris « le prénom et le nom de l'expéditeur » ; « Seul le texte masqué est conservé ; on compte par participant les masquages déclenchés » (`masquages += masques`). Longueur contrôlée après `trim()`, avant masquage.
- **Lu** : ouvrir une conversation marque `lu` les messages reçus de l'autre (le `nonLus` de `MatchAnonyme`, phase 3, en dépend).
- **Rafraîchissement** : « toutes les 10 s quand la page est ouverte », pas de temps réel : `router.refresh()` seulement si l'onglet est visible (lire `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/use-router.md`). Server Functions de la conversation : argument lié par `.bind(null, identifiant)` (lire `node_modules/next/dist/docs/01-app/02-guides/forms.md`) et `refresh()` de `next/cache` après succès (`node_modules/next/dist/docs/01-app/03-api-reference/04-functions/refresh.md`). Elles sont postées à l'URL de la page, sous `/cloves` : le cookie `clans_cloves` est envoyé ; aucune route `/api` pour la messagerie.
- **Email `cloves-message`** : au plus un par **destinataire** et par 6 h (`dernierEmailMessageLe`, socle) ; jamais le contenu du message ; bouton vers `${urlSite()}/cloves/espace`.
- **Blocage** : « la conversation se ferme pour les deux et ce match disparaît des options du choix final des deux » (la phase 5 lit `cloves_blocages`). **Signalement** : « « Signaler » propose de bloquer en même temps » ; motif de 1 à 500 caractères ; un message désigné est un message **reçu** de l'autre ; signaler reste possible conversation fermée.
- **Admin** : « L'admin voit seulement les messages signalés (le message désigné et, pour contexte, les 5 messages précédents de la même conversation) » ; conversation signalée sans message désigné → les 6 derniers messages de la paire envoyés avant le signalement. « La rubrique Signalements montre les CLV sans identité, et l'exclusion se fait depuis le signalement (par CLV) », avec les masquages des deux participants.
- **Exclusion** : statut `exclu`, `motifExclusion`, `exclureLe` ; sessions CLOVES de son email supprimées ; ligne `cloves_exclusions` (édition, email, téléphone, motif) ; signalements en attente contre lui → `traiteLe`, `decision = "exclu"`. « les conversations de l'exclu passent en lecture seule pour l'autre » ; remboursement à la main. À la validation, avertissement pour une exclusion d'une **autre** édition (ou sans édition) au même email ou au même téléphone (dans la même édition, le statut « Exclu » est déjà affiché).
- **Cloisonnement (spec 5.11)** : Exception assumée : l’exclusion révèle à l’admin la correspondance CLV ↔ identité de la seule personne exclue (statut « Exclu » dans Inscriptions, remboursement). La confirmation de « Exclure {identifiant} » (Task 8) le rappelle : « son identité apparaîtra dans Inscriptions ».
- **Cadeaux et attentions** : « Bientôt disponible, avec la boutik clan ».
- Pages : `npx next typegen` avant `npx tsc --noEmit -p .` ; dans une page, `await connection()` avant d'appeler `conversation` (elle lit `new Date()`).
- Sous PGlite, aucune requête `db` à l'intérieur d'un `db.transaction` (attente sans fin) : tout passe par `tx`, et l'email part après la transaction.

## Review Focus

1. Deux matchs différents écrivent à la même personne en moins de 6 h → un seul email ; le second message attend dans l'espace (Task 3, « deux matchs différents écrivent dans les 6 heures : un seul email au destinataire »).
2. La conversation continue après le message signalé et la cible écrit aussi à d'autres → l'admin ne voit que le message désigné et ses 5 précédents de cette paire (Task 6, « le message signalé et ses 5 précédents dans cette conversation »).
3. Une date ou une heure dans un message (« On se voit le 13.02.2027 à 18h30 ? ») → rien n'est masqué ni compté (Task 1, « laisse intact »).
4. File d'emails indisponible au moment d'un message → le message est enregistré et l'email repart au message suivant, pas 6 h de silence (Task 3, « email en échec »).
5. Une personne exclue d'une édition précédente se réinscrit avec une autre adresse email mais le même numéro → avertissement à la validation (Task 5, « signale une exclusion d'une autre édition par email ou par téléphone »).

---

### Task 1: Masquage des coordonnées dans les messages

**Files:**
- Modify: `src/lib/cloves/regles.ts`
- Test: `tests/cloves-masquage.test.ts` (ajout)

**Interfaces:**
- Consumes: `masquerCoordonnees(texte: string, identite?: { prenom: string; nom: string }): { texte: string; masques: number }` (phase 1, Task 3).
- Produces: même signature ; en plus, un numéro coupé par des retours à la ligne est masqué d'un seul tenant, et les dates ne sont jamais prises pour des numéros (vaut aussi pour la présentation de la phase 1).

- [ ] **Step 1: Écrire le test qui échoue** — à la suite de `tests/cloves-masquage.test.ts` :

```ts
describe("masquerCoordonnees dans les messages", () => {
  it.each(["07 07 07\n07 07", "07 07\r\n07 07 07", "0 7 0 7 0 7 0 7 0 7", "07.07.0707"])(
    "masque le numéro %j d'un seul tenant, même coupé par un retour à la ligne",
    (numero) => expect(masquerCoordonnees(`Note bien : ${numero} !`))
      .toEqual({ texte: "Note bien : [coordonnée masquée] !", masques: 1 }),
  );

  // Review Focus 3 : dates, heures et questions ordinaires d'une conversation.
  it.each([
    "On se voit le 13.02.2027 à 18h30 ?",
    "Le 13-02-2027 vers 18:30, ça te va ?",
    "Rendez-vous le 13/02/2027.",
    "Date : 2027-02-13",
    "Tu es sur Insta ?",
    "Tu as WhatsApp ? Moi je préfère parler ici.",
    "Snap ou insta, peu importe.",
  ])("laisse intact « %s »", (texte) => expect(masquerCoordonnees(texte)).toEqual({ texte, masques: 0 }));

  it("compte chaque coordonnée et masque le prénom de l'expéditeur", () => {
    expect(masquerCoordonnees("C’est Yao ! 07 07 07 07 07 ou 05 05 05 05 05", { prenom: "Yao", nom: "Kouassi" }))
      .toEqual({ texte: "C’est [coordonnée masquée] ! [coordonnée masquée] ou [coordonnée masquée]", masques: 3 });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-masquage.test.ts -t "dans les messages"` → FAIL sur les numéros coupés par `\n` / `\r\n` et sur `13.02.2027`, `13-02-2027`, `2027-02-13` (masqués comme des numéros).
- [ ] **Step 3: Implémenter** dans `masquerCoordonnees` : famille téléphone (règle 6 de la phase 1) avec, pour séparateurs, tout blanc (`\s` : espaces, tabulations, retours à la ligne), point et tiret ; juste avant cette famille, mettre de côté puis restituer telles quelles les dates `JJ.MM.AAAA`, `JJ-MM-AAAA`, `JJ/MM/AAAA` (jour 1–31, mois 1–12, année `19xx` ou `20xx`, même séparateur deux fois) et `AAAA-MM-JJ` — `07.07.0707` n'en est pas une.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-masquage.test.ts tests/cloves-inscription.test.ts` → PASS (la phase 1 ne régresse pas).
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (seulement si l'utilisatrice l'a autorisé) — `CLOVES : masquage des coordonnées dans les messages`.

### Task 2: Accès et lecture d'une conversation

**Files:**
- Create: `src/lib/cloves/messagerie.ts`
- Test: `tests/cloves-messagerie.test.ts`

**Interfaces:**
- Consumes (socle) : `type ParticipantConnecte = ParticipantCloves & { edition: EditionCloves }` (`sessions.ts`, phase 2, `import type`) ; `ErreurCloves` (`editions.ts`) ; `type ParticipantCloves` (`participants.ts`) ; `phaseEdition(edition: CalendrierEdition, maintenant: Date): Phase` (`regles.ts`) ; tables `clovesParticipants`, `clovesSelections`, `clovesBlocages`, `clovesMessages` ; fabriques `creerEditionCloves(db, valeurs?)`, `creerParticipantCloves(db, editionId, valeurs?)`.
- Produces :
  - (socle) `export type MessageAnonyme = { id: number; deMoi: boolean; contenu: string; creeLe: Date }`
  - (socle) `conversation(p: ParticipantConnecte, identifiantCible: string): Promise<{ messages: MessageAnonyme[]; ouverte: boolean; motifFermeture: string | null }>` — messages de la paire par `id` croissant ; marque `lu` ceux reçus de l'autre.
  - interne, non exporté (Tasks 3 et 4) : `relationAvec(p: ParticipantConnecte, identifiantCible: string): Promise<{ cible: ParticipantCloves; motifFermeture: string | null }>` — lève `ErreurCloves("Conversation introuvable.")` hors des conditions d'accès ; `motifFermeture === null` ⇔ conversation ouverte (règles et textes : Global Constraints).

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-messagerie.test.ts` (les Tasks 3 et 4 complètent l'import dynamique et ajoutent leurs `describe`) :

```ts
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionCloves } from "@/lib/cloves/editions";
import type { ParticipantCloves } from "@/lib/cloves/participants";
import type { ParticipantConnecte } from "@/lib/cloves/sessions";
import { clovesBlocages, clovesEditions, clovesMessages, clovesParticipants, clovesSelections } from "@/lib/db/schema";
import { creerBaseDeTest, viderBase, type BaseDeTest } from "./setup/db";
import { creerEditionCloves, creerParticipantCloves } from "./setup/fabriques";

const base = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
const { programmerNotification } = await import("@/lib/jobs");
const { conversation } = await import("@/lib/cloves/messagerie");

let db: BaseDeTest;
let fermer: () => Promise<void>;
beforeAll(async () => {
  ({ db, fermer } = await creerBaseDeTest());
  base.db = db;
});
afterAll(() => fermer());

const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
let edition: EditionCloves;
let awa: ParticipantConnecte;
let yao: ParticipantConnecte;

const connecte = (p: ParticipantCloves): ParticipantConnecte => ({ ...p, edition });
const relire = async (p: { id: string }) =>
  connecte((await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, p.id)))[0]);
const clv = (p: ParticipantCloves) => p.identifiant!;
const choisir = (auteur: { id: string }, cible: { id: string }) =>
  db.insert(clovesSelections).values({ editionId: edition.id, auteurId: auteur.id, cibleId: cible.id });
const ecrire = async (de: { id: string }, a: { id: string }, contenu: string) =>
  (await db.insert(clovesMessages).values({ editionId: edition.id, expediteurId: de.id, destinataireId: a.id, contenu }).returning())[0];
const changerStatut = (p: { id: string }, statut: ParticipantCloves["statut"]) =>
  db.update(clovesParticipants).set({ statut }).where(eq(clovesParticipants.id, p.id));
async function changerCalendrier(valeurs: Partial<typeof clovesEditions.$inferInsert>) {
  [edition] = await db.update(clovesEditions).set(valeurs).where(eq(clovesEditions.id, edition.id)).returning();
  [awa, yao] = [await relire(awa), await relire(yao)];
}

beforeEach(async () => {
  await viderBase(db);
  vi.mocked(programmerNotification).mockReset();
  // Phase d'échanges : matchs révélés hier, choix final dans 5 jours.
  edition = await creerEditionCloves(db, {
    inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-1),
    choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15),
  });
  awa = connecte(await creerParticipantCloves(db, edition.id, { prenom: "Awa", nom: "Koné" }));
  yao = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme", prenom: "Yao", nom: "Kouassi" }));
  await choisir(awa, yao);
  await choisir(yao, awa);
});

describe("conversation", () => {
  it("entre deux participants qui ont matché : ouverte, messages dans l'ordre, sans identité de l'autre", async () => {
    await ecrire(awa, yao, "Bonjour !");
    await ecrire(yao, awa, "Salut, tu aimes la danse ?");
    const c = await conversation(awa, clv(yao));
    expect(c).toMatchObject({ ouverte: true, motifFermeture: null });
    expect(c.messages.map(({ deMoi, contenu }) => ({ deMoi, contenu }))).toEqual([
      { deMoi: true, contenu: "Bonjour !" },
      { deMoi: false, contenu: "Salut, tu aimes la danse ?" },
    ]);
    const envoye = JSON.stringify(c);
    for (const valeur of [yao.id, awa.id, "Yao", "Kouassi", yao.email, yao.telephone]) expect(envoye).not.toContain(valeur);
  });

  it("marque comme lus les messages reçus, pas ceux envoyés", async () => {
    const recu = await ecrire(yao, awa, "Coucou");
    const envoye = await ecrire(awa, yao, "Hello");
    await conversation(awa, clv(yao));
    const lus = Object.fromEntries((await db.select().from(clovesMessages)).map((m) => [m.id, m.lu]));
    expect(lus).toEqual({ [recu.id]: true, [envoye.id]: false });
  });

  it("même réponse sans réciprocité, pour un identifiant inconnu ou pour soi-même", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    const ali = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    await choisir(awa, kofi); // Awa a choisi Kofi, pas l'inverse
    await choisir(ali, awa); // Ali a choisi Awa, pas l'inverse
    const essais: [ParticipantConnecte, string][] = [
      [awa, clv(kofi)], [kofi, clv(awa)], [awa, clv(ali)], [ali, clv(awa)], [awa, "CLV-999"], [awa, clv(awa)],
    ];
    for (const [qui, cible] of essais) await expect(conversation(qui, cible)).rejects.toThrow("Conversation introuvable.");
  });

  it("avant la révélation des matchs : introuvable, même avec des choix réciproques", async () => {
    await changerCalendrier({ matchsRevelesLe: dans(1) });
    await expect(conversation(awa, clv(yao))).rejects.toThrow("Conversation introuvable.");
  });

  it("le demandeur doit être confirmé, statut relu en base", async () => {
    await changerStatut(awa, "exclu"); // `awa` garde statut « confirme » : page ouverte avant l'exclusion
    await expect(conversation(awa, clv(yao))).rejects.toThrow("Conversation introuvable.");
  });

  it("l'autre a quitté l'expérience : lecture seule, messages conservés", async () => {
    await ecrire(yao, awa, "À bientôt");
    await changerStatut(yao, "exclu");
    expect(await conversation(awa, clv(yao))).toMatchObject({
      ouverte: false, motifFermeture: "Ce participant a quitté l’expérience.", messages: [{ contenu: "À bientôt" }],
    });
  });

  it("blocage : fermée pour les deux, sans dire à l'autre qui a bloqué", async () => {
    await db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id });
    expect(await conversation(awa, clv(yao)))
      .toMatchObject({ ouverte: false, motifFermeture: "Tu as bloqué ce participant : la conversation est fermée." });
    expect(await conversation(yao, clv(awa))).toMatchObject({ ouverte: false, motifFermeture: "Cette conversation est fermée." });
  });

  it.each([
    ["pendant le choix final", true, { matchsRevelesLe: dans(-4), choixFinalOuvertLe: dans(-1), choixFinalFermeLe: dans(2) }],
    ["le soir du rendez-vous", true,
      { matchsRevelesLe: dans(-6), choixFinalOuvertLe: dans(-4), choixFinalFermeLe: dans(-2), rendezVousLe: new Date(Date.now() - 3_600_000) }],
    ["après le rendez-vous", false,
      { matchsRevelesLe: dans(-6), choixFinalOuvertLe: dans(-4), choixFinalFermeLe: dans(-2), rendezVousLe: dans(-1) }],
  ])("%s : ouverte = %s", async (_, ouverte, calendrier) => {
    await changerCalendrier(calendrier);
    const c = await conversation(awa, clv(yao));
    expect(c.ouverte).toBe(ouverte);
    expect(c.motifFermeture).toBe(ouverte ? null : "Les échanges sont terminés.");
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-messagerie.test.ts -t "conversation"` → FAIL (module `@/lib/cloves/messagerie` introuvable).
- [ ] **Step 3: Implémenter** `src/lib/cloves/messagerie.ts` (`import "server-only"`) : `relationAvec` relit le statut de p, lit la cible (`editionId = p.editionId`, `identifiant = identifiantCible`), compte les deux sélections réciproques et lit les blocages des deux sens ; phase par `phaseEdition(p.edition, new Date())`. Ne pas réutiliser `sontMatches` (phase 3) : elle exige deux participants `confirme`, alors qu'une conversation avec un exclu reste lisible en lecture seule. `conversation` : `relationAvec`, mise à jour `lu = true` des messages reçus de la cible, puis lecture de la paire dans les deux sens (seulement `id`, `expediteurId`, `contenu`, `creeLe` ; `deMoi = expediteurId === p.id`, jamais l'`id` d'un participant dans le résultat).
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-messagerie.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : accès et lecture des conversations`.

### Task 3: Envoi d'un message et email « nouveau message »

**Files:**
- Modify: `src/lib/cloves/messagerie.ts`, `src/lib/cloves/regles.ts`, `src/lib/notifications.ts`
- Test: `tests/cloves-messagerie.test.ts` (ajout), `tests/cloves-emails.test.ts` (ajout)

**Interfaces:**
- Consumes: `relationAvec` (Task 2) ; `masquerCoordonnees` (Task 1) ; `programmerNotification(tache: TacheNotification, delaiSecondes?: number): Promise<void>` (`src/lib/jobs.ts`) ; `urlSite()` (`src/lib/env.ts`), `echapper` et `gabarit` (privés de `notifications.ts`).
- Produces :
  - `regles.ts` (hors socle, pur, lu par le formulaire client) : `export const LONGUEUR_MAX_MESSAGE = 1000;`
  - (socle) `envoyerMessageCloves(p: ParticipantConnecte, identifiantCible: string, texte: string): Promise<void>` — lève `ErreurCloves` : « Écris ton message avant de l’envoyer. » (vide après `trim()`) ; « Ton message ne doit pas dépasser 1 000 caractères. » ; erreur de `relationAvec` ; conversation fermée → son `motifFermeture`.
  - `Notification` : `| { modele: "cloves-message"; email: string; prenom: string; titre: string; expediteur: string }` (`expediteur` = identifiant CLV ; programmable, `TacheNotification` l'inclut sans changement).

- [ ] **Step 1: Écrire les tests qui échouent** — dans `tests/cloves-messagerie.test.ts`, ajouter `envoyerMessageCloves` à l'import dynamique et :

```ts
describe("envoyerMessageCloves", () => {
  it("conserve seulement le texte masqué et ajoute les masquages au compteur de l'expéditeur", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Moi c’est Awa : 07 07 07 07 07 ou awa.kone@gmail.com");
    await envoyerMessageCloves(awa, clv(yao), "insta: awa.k");
    const enBase = await db.select().from(clovesMessages).orderBy(clovesMessages.id);
    expect(enBase.map((m) => m.contenu)).toEqual([
      "Moi c’est [coordonnée masquée] : [coordonnée masquée] ou [coordonnée masquée]",
      "[coordonnée masquée]",
    ]);
    expect(JSON.stringify(enBase)).not.toContain("07 07");
    expect((await relire(awa)).masquages).toBe(4);
    expect((await relire(yao)).masquages).toBe(0);
  });

  it("message vide refusé, 1 000 caractères au plus", async () => {
    await expect(envoyerMessageCloves(awa, clv(yao), "   ")).rejects.toThrow("Écris ton message avant de l’envoyer.");
    await expect(envoyerMessageCloves(awa, clv(yao), "a".repeat(1001))).rejects.toThrow("Ton message ne doit pas dépasser 1 000 caractères.");
    await envoyerMessageCloves(awa, clv(yao), ` ${"a".repeat(1000)} `);
    expect(await db.select().from(clovesMessages)).toHaveLength(1);
  });

  it("conversation fermée ou introuvable : refusé avec le motif, rien n'est enregistré ni envoyé", async () => {
    await db.insert(clovesBlocages).values({ editionId: edition.id, auteurId: yao.id, cibleId: awa.id });
    await expect(envoyerMessageCloves(awa, clv(yao), "Tu es là ?")).rejects.toThrow("Cette conversation est fermée.");
    await expect(envoyerMessageCloves(awa, "CLV-999", "Coucou")).rejects.toThrow("Conversation introuvable.");
    expect(await db.select().from(clovesMessages)).toHaveLength(0);
    expect(programmerNotification).not.toHaveBeenCalled();
  });

  it("le destinataire est prévenu par email, au plus une fois par 6 heures, sans le contenu", async () => {
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    await envoyerMessageCloves(awa, clv(yao), "Tu es là ?");
    expect(vi.mocked(programmerNotification).mock.calls).toEqual([[
      { modele: "cloves-message", email: yao.email, prenom: "Yao", titre: edition.titre, expediteur: clv(awa) },
    ]]);
    await db.update(clovesParticipants).set({ dernierEmailMessageLe: new Date(Date.now() - 6 * 3_600_000 - 60_000) })
      .where(eq(clovesParticipants.id, yao.id));
    await envoyerMessageCloves(awa, clv(yao), "Toujours partant ?");
    expect(programmerNotification).toHaveBeenCalledTimes(2);
  });

  // Review Focus 1
  it("deux matchs différents écrivent dans les 6 heures : un seul email au destinataire", async () => {
    const fatou = connecte(await creerParticipantCloves(db, edition.id));
    await choisir(fatou, yao);
    await choisir(yao, fatou);
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    await envoyerMessageCloves(fatou, clv(yao), "Hello !");
    expect(programmerNotification).toHaveBeenCalledTimes(1);
    expect(await db.select().from(clovesMessages)).toHaveLength(2);
  });

  it("deux messages simultanés : deux messages, un seul email", async () => {
    await Promise.all([envoyerMessageCloves(awa, clv(yao), "Un"), envoyerMessageCloves(awa, clv(yao), "Deux")]);
    expect(await db.select().from(clovesMessages)).toHaveLength(2);
    expect(programmerNotification).toHaveBeenCalledTimes(1);
  });

  // Review Focus 4
  it("email en échec : le message reste enregistré et l'email repart au message suivant", async () => {
    const erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(programmerNotification).mockRejectedValueOnce(new Error("file indisponible"));
    await envoyerMessageCloves(awa, clv(yao), "Bonjour !");
    expect(await db.select().from(clovesMessages)).toHaveLength(1);
    await envoyerMessageCloves(awa, clv(yao), "Tu es là ?");
    expect(programmerNotification).toHaveBeenCalledTimes(2);
    erreurs.mockRestore();
  });
});
```

  Dans `tests/cloves-emails.test.ts` (phase 1), dans le `describe("emails CLOVES")` :

```ts
it("nouveau message : identifiant de l'expéditeur et bouton vers l'espace", async () => {
  await envoyerNotification({ modele: "cloves-message", ...personne, expediteur: "CLV-027" });
  expect(envoi().sujet).toBe("CLOVES : tu as un nouveau message");
  expect(envoi().html).toContain("CLV-027");
  expect(envoi().texte).toMatch(/Lire mes messages : https?:\/\/\S+\/cloves\/espace/);
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-messagerie.test.ts -t "envoyerMessageCloves"` → FAIL (`envoyerMessageCloves` n'est pas une fonction) ; `npx vitest run tests/cloves-emails.test.ts -t "nouveau message"` → FAIL (contenu indéfini pour ce modèle).
- [ ] **Step 3: Implémenter** `LONGUEUR_MAX_MESSAGE`, puis `envoyerMessageCloves` selon cet ordre (la condition des 6 h doit rester atomique : deux envois simultanés, un seul email) :

```
texte ← trim(texte) ; vide ou > LONGUEUR_MAX_MESSAGE → ErreurCloves
{ cible, motifFermeture } ← relationAvec(p, identifiantCible) ; motifFermeture → ErreurCloves(motifFermeture)
{ texte: masque, masques } ← masquerCoordonnees(texte, { prenom: p.prenom, nom: p.nom })
transaction (tx) : insert clovesMessages (editionId, expediteurId p, destinataireId cible, contenu = masque)
                   si masques > 0 : p.masquages ← masquages + masques (sql)
après la transaction :
  ligne ← update clovesParticipants set dernierEmailMessageLe = now()
          where id = cible.id and (dernierEmailMessageLe is null or dernierEmailMessageLe <= now() - interval '6 hours')
          returning email, prenom
  si ligne : try programmerNotification({ modele: "cloves-message", email, prenom, titre: p.edition.titre, expediteur: p.identifiant })
             catch → console.error(…) puis dernierEmailMessageLe ← null (l'email repartira au message suivant)
```

  Dans `notifications.ts`, cas `cloves-message` (valeurs passées par `echapper`) : sujet « CLOVES : tu as un nouveau message » ; « Bonjour {prenom}, » · « <strong>{expediteur}</strong> t’a écrit dans CLOVES · {titre}. » · « Pour protéger l’anonymat de chacun, les messages se lisent uniquement dans ton espace CLOVES. » · « Tu ne recevras pas d’autre email de ce type pendant 6 heures, même si d’autres messages arrivent. » ; bouton « Lire mes messages » → `${urlSite()}/cloves/espace`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-messagerie.test.ts tests/cloves-emails.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : envoi des messages masqués et email « nouveau message »`.

### Task 4: Blocage et signalement

**Files:**
- Modify: `src/lib/cloves/messagerie.ts`, `src/lib/cloves/regles.ts`
- Test: `tests/cloves-messagerie.test.ts` (ajout)

**Interfaces:**
- Consumes: `relationAvec` (Task 2) ; tables `clovesBlocages`, `clovesSignalements`, `clovesMessages`.
- Produces :
  - `regles.ts` (hors socle, pur) : `export const LONGUEUR_MAX_MOTIF_SIGNALEMENT = 500;`
  - (socle) `bloquer(p: ParticipantConnecte, identifiantCible: string): Promise<void>` — idempotent.
  - (socle) `signaler(p: ParticipantConnecte, identifiantCible: string, messageId: number | null, motif: string, aussiBloquer: boolean): Promise<void>` — lève `ErreurCloves` : « Indique le motif du signalement. » ; « Le motif ne doit pas dépasser 500 caractères. » ; « Message introuvable. » (message absent, envoyé par `p`, ou d'une autre conversation) ; erreur de `relationAvec`. Le motif est enregistré après `trim()`.

- [ ] **Step 1: Écrire les tests qui échouent** — dans `tests/cloves-messagerie.test.ts`, ajouter `bloquer` et `signaler` à l'import dynamique, `clovesSignalements` à l'import du schéma, et :

```ts
describe("bloquer", () => {
  it("ferme la conversation pour les deux ; bloquer deux fois ne crée qu'un blocage", async () => {
    await bloquer(awa, clv(yao));
    await bloquer(awa, clv(yao));
    expect(await db.select().from(clovesBlocages))
      .toEqual([expect.objectContaining({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id })]);
    expect((await conversation(yao, clv(awa))).ouverte).toBe(false);
  });
  it("sans match : introuvable", async () => {
    await expect(bloquer(awa, "CLV-999")).rejects.toThrow("Conversation introuvable.");
  });
});

describe("signaler", () => {
  it("signale un message reçu avec son motif, sans bloquer", async () => {
    const message = await ecrire(yao, awa, "Donne-moi ton numéro !");
    await signaler(awa, clv(yao), message.id, "  Insiste pour avoir mon numéro  ", false);
    expect(await db.select().from(clovesSignalements)).toEqual([expect.objectContaining({
      editionId: edition.id, messageId: message.id, auteurId: awa.id, cibleId: yao.id,
      motif: "Insiste pour avoir mon numéro", traiteLe: null, decision: null,
    })]);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
  });

  it("signale la conversation entière et bloque en même temps", async () => {
    await signaler(awa, clv(yao), null, "Propos déplacés", true);
    expect((await db.select().from(clovesSignalements))[0].messageId).toBeNull();
    expect((await conversation(awa, clv(yao))).motifFermeture).toBe("Tu as bloqué ce participant : la conversation est fermée.");
  });

  it("reste possible une fois la conversation fermée", async () => {
    const message = await ecrire(yao, awa, "…");
    await bloquer(awa, clv(yao));
    await changerStatut(yao, "exclu");
    await signaler(awa, clv(yao), message.id, "Menaces", false);
    expect(await db.select().from(clovesSignalements)).toHaveLength(1);
  });

  it("seulement un message reçu de cette personne", async () => {
    const kofi = connecte(await creerParticipantCloves(db, edition.id, { genre: "homme" }));
    await choisir(awa, kofi);
    await choisir(kofi, awa);
    const mien = await ecrire(awa, yao, "Salut");
    const autreConversation = await ecrire(kofi, awa, "Hey");
    await expect(signaler(awa, clv(yao), mien.id, "Test", false)).rejects.toThrow("Message introuvable.");
    await expect(signaler(awa, clv(yao), autreConversation.id, "Test", true)).rejects.toThrow("Message introuvable.");
    expect(await db.select().from(clovesSignalements)).toHaveLength(0);
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
  });

  it("motif obligatoire, 500 caractères au plus ; sans match : introuvable", async () => {
    await expect(signaler(awa, clv(yao), null, "   ", false)).rejects.toThrow("Indique le motif du signalement.");
    await expect(signaler(awa, clv(yao), null, "a".repeat(501), false)).rejects.toThrow("Le motif ne doit pas dépasser 500 caractères.");
    await expect(signaler(awa, "CLV-999", null, "Motif", false)).rejects.toThrow("Conversation introuvable.");
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-messagerie.test.ts -t "bloquer|signaler"` → FAIL (`bloquer` n'est pas une fonction).
- [ ] **Step 3: Implémenter** `LONGUEUR_MAX_MOTIF_SIGNALEMENT`, `bloquer` (`relationAvec`, sans exiger une conversation ouverte, puis insertion `onConflictDoNothing`) et `signaler` (motif contrôlé avant tout ; `relationAvec`, conversation ouverte ou non ; si `messageId`, le message doit avoir `expediteurId = cible.id` et `destinataireId = p.id` ; puis une transaction : signalement, et blocage `onConflictDoNothing` si `aussiBloquer`).
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-messagerie.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : blocage et signalement`.

### Task 5: Exclusion par identifiant et avertissement à la validation

**Files:**
- Modify: `src/lib/cloves/participants.ts`, `src/app/admin/(gestion)/cloves/inscriptions/page.tsx`
- Test: `tests/cloves-exclusion.test.ts`

**Interfaces:**
- Consumes: `ErreurCloves` ; `listeInscriptions`, `type LigneInscriptionAdmin` (phase 1, Task 8) ; tables `clovesParticipants`, `clovesSessions`, `clovesExclusions`, `clovesSignalements` ; `formaterDate(date: Date)` (`src/lib/membres.ts`) ; `FormulaireAdmin` (prop `confirmation`).
- Produces :
  - (socle) `exclureParIdentifiant(editionId: number, identifiant: string, motif: string): Promise<void>` — lève `ErreurCloves` : « Indique le motif de l’exclusion. » (vide après `trim()`) ; « Participant introuvable. » (aucun participant de cette édition avec cet identifiant) ; « Seul un participant confirmé peut être exclu. »
  - `LigneInscriptionAdmin` gagne `exclusion: { motif: string; le: Date } | null` — la plus récente des exclusions d'une autre édition (ou sans édition) dont l'email ou le téléphone est celui de la ligne ; `le` = `creeLe` de l'exclusion.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-exclusion.test.ts`, en-tête du patron (mocks `@/lib/db` et `@/lib/jobs`) ; import dynamique `exclureParIdentifiant, listeInscriptions` de `@/lib/cloves/participants` :

```ts
const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
const lire = async (id: string) => (await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, id)))[0];

describe("exclureParIdentifiant", () => {
  it("exclut par le CLV : statut, motif, sessions CLOVES fermées, exclusion gardée, signalements traités", async () => {
    const edition = await creerEditionCloves(db);
    const awa = await creerParticipantCloves(db, edition.id);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme", email: "yao@example.com", telephone: "2250505050505" });
    await db.insert(clovesSessions).values([
      { id: "session-yao", email: "yao@example.com", expireLe: dans(10) },
      { id: "session-awa", email: awa.email, expireLe: dans(10) },
    ]);
    await db.insert(clovesSignalements).values({ editionId: edition.id, auteurId: awa.id, cibleId: yao.id, motif: "Insultes" });
    await exclureParIdentifiant(edition.id, yao.identifiant!, "  Insultes répétées  ");
    expect(await lire(yao.id)).toMatchObject({ statut: "exclu", motifExclusion: "Insultes répétées", exclureLe: expect.any(Date) });
    expect((await db.select().from(clovesSessions)).map((s) => s.email)).toEqual([awa.email]);
    expect(await db.select().from(clovesExclusions)).toEqual([expect.objectContaining({
      editionId: edition.id, email: "yao@example.com", telephone: "2250505050505", motif: "Insultes répétées",
    })]);
    expect((await db.select().from(clovesSignalements))[0]).toMatchObject({ decision: "exclu", traiteLe: expect.any(Date) });
  });

  it("refuse un CLV d'une autre édition, un motif vide, un participant déjà exclu", async () => {
    const edition = await creerEditionCloves(db);
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    await creerParticipantCloves(db, autre.id, { identifiant: "CLV-842" });
    await expect(exclureParIdentifiant(edition.id, "CLV-842", "Motif")).rejects.toThrow("Participant introuvable.");
    const p = await creerParticipantCloves(db, edition.id);
    await expect(exclureParIdentifiant(edition.id, p.identifiant!, "   ")).rejects.toThrow("Indique le motif de l’exclusion.");
    await exclureParIdentifiant(edition.id, p.identifiant!, "Motif");
    await expect(exclureParIdentifiant(edition.id, p.identifiant!, "Motif")).rejects.toThrow("Seul un participant confirmé peut être exclu.");
    expect(await db.select().from(clovesExclusions)).toHaveLength(1);
  });
});

describe("listeInscriptions : avertissement d'exclusion", () => {
  // Review Focus 5
  it("signale une exclusion d'une autre édition par email ou par téléphone", async () => {
    const ancienne = await creerEditionCloves(db, { statut: "archivee" });
    const le = new Date("2026-03-01T00:00:00Z");
    await db.insert(clovesExclusions).values([
      { editionId: ancienne.id, email: "yao@example.com", telephone: "2250505050505", motif: "Insultes", creeLe: le },
      { editionId: null, email: "ancien@example.com", telephone: "2250505050505", motif: "Ancien", creeLe: new Date("2025-06-01T00:00:00Z") },
    ]);
    const edition = await creerEditionCloves(db);
    const enAttente = { statut: "en_attente", identifiant: null } as const;
    await creerParticipantCloves(db, edition.id, { ...enAttente, prenom: "Yao", email: "nouveau@example.com", telephone: "2250505050505", creeLe: dans(-3) });
    await creerParticipantCloves(db, edition.id, { ...enAttente, prenom: "Koffi", email: "yao@example.com", telephone: "2250101010101", creeLe: dans(-2) });
    await creerParticipantCloves(db, edition.id, { ...enAttente, prenom: "Awa", creeLe: dans(-1) });
    expect((await listeInscriptions(edition.id, {})).map((l) => [l.prenom, l.exclusion])).toEqual([
      ["Yao", { motif: "Insultes", le }],
      ["Koffi", { motif: "Insultes", le }],
      ["Awa", null],
    ]);
  });

  it("une exclusion de la même édition n'est pas un avertissement (statut « Exclu » déjà visible)", async () => {
    const edition = await creerEditionCloves(db);
    const p = await creerParticipantCloves(db, edition.id);
    await exclureParIdentifiant(edition.id, p.identifiant!, "Motif");
    expect((await listeInscriptions(edition.id, {}))[0]).toMatchObject({ statut: "exclu", exclusion: null });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-exclusion.test.ts -t "exclureParIdentifiant"` → FAIL (`exclureParIdentifiant` n'est pas une fonction).
- [ ] **Step 3: Implémenter** :
  - `exclureParIdentifiant` : contrôles dans l'ordre de **Produces**, puis une transaction : statut `exclu` conditionné à `statut = 'confirme'` (aucune ligne → même erreur « Seul un participant confirmé… »), `motifExclusion`, `exclureLe` ; suppression des `clovesSessions` de son email ; insertion dans `clovesExclusions` ; signalements de l'édition visant ce participant et sans `traiteLe` → `traiteLe = now()`, `decision = "exclu"`.
  - `listeInscriptions` : après la requête existante (inchangée), une requête sur `clovesExclusions` (email dans les emails des lignes ou téléphone dans leurs téléphones, `editionId` nul ou différent, `creeLe` décroissant ; aucune requête si la liste est vide) ; chaque ligne reçoit la première qui correspond, sinon `null`.
  - `inscriptions/page.tsx` : si `ligne.exclusion`, encadré bordé `border-[#F2A7A0]/50` « Attention : personne exclue d’une édition précédente le {formaterDate(exclusion.le)} — motif : {exclusion.motif} » ; le `FormulaireAdmin` « Valider » reçoit alors `confirmation="Cette personne a été exclue d’une édition précédente. La valider quand même ?"`.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-exclusion.test.ts tests/cloves-validation.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : exclusion par identifiant et avertissement à la validation`.

### Task 6: Signalements lus par l'admin et compteur du tableau de bord

**Files:**
- Modify: `src/lib/cloves/messagerie.ts`, `src/lib/cloves/statistiques.ts`, `tests/cloves-statistiques.test.ts`
- Test: `tests/cloves-signalements.test.ts`

**Interfaces:**
- Consumes: tables `clovesSignalements`, `clovesMessages`, `clovesParticipants` ; `type StatutParticipant` (`schema.ts`) ; `statistiquesEdition(editionId: number): Promise<StatistiquesEdition>` (phase 1 Task 9, `aRembourser` ajouté en phase 2).
- Produces (hors socle, dans `messagerie.ts`) :
  - `export type LigneSignalementAdmin = { id: number; creeLe: Date; motif: string; traiteLe: Date | null; decision: string | null; auteur: { identifiant: string | null; masquages: number }; cible: { identifiant: string | null; masquages: number; statut: StatutParticipant }; messages: { id: number; expediteur: string | null; contenu: string; creeLe: Date; designe: boolean }[] }` — aucune autre donnée d'un participant ; `expediteur` = identifiant CLV.
  - `listeSignalements(editionId: number): Promise<LigneSignalementAdmin[]>` — en attente d'abord (`creeLe` puis `id` croissants), puis traités (`traiteLe` décroissant).
  - `classerSignalement(signalementId: number): Promise<void>` — lève `ErreurCloves` : « Ce signalement n’existe plus. » ; « Ce signalement est déjà traité. »
  - `StatistiquesEdition` gagne `signalementsEnAttente: number` (signalements de l'édition sans `traiteLe`).

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-signalements.test.ts`, en-tête du patron (mock `@/lib/db`) ; imports dynamiques `classerSignalement, listeSignalements` de `@/lib/cloves/messagerie` et `statistiquesEdition` de `@/lib/cloves/statistiques` :

```ts
let editionId: number;
const ecrire = async (de: { id: string }, a: { id: string }, contenu: string, creeLe = new Date()) =>
  (await db.insert(clovesMessages).values({ editionId, expediteurId: de.id, destinataireId: a.id, contenu, creeLe }).returning())[0];
const signalement = async (valeurs: Omit<typeof clovesSignalements.$inferInsert, "editionId">) =>
  (await db.insert(clovesSignalements).values({ editionId, ...valeurs }).returning())[0];

describe("listeSignalements", () => {
  // Review Focus 2
  it("le message signalé et ses 5 précédents dans cette conversation, identifiants CLV et masquages seulement", async () => {
    editionId = (await creerEditionCloves(db)).id;
    const awa = await creerParticipantCloves(db, editionId, { masquages: 2 });
    const yao = await creerParticipantCloves(db, editionId, { genre: "homme", prenom: "Yao", nom: "Kouassi", masquages: 5 });
    const kofi = await creerParticipantCloves(db, editionId, { genre: "homme" });
    const ids: number[] = [];
    for (let i = 1; i <= 7; i++) ids.push((await ecrire(i % 2 ? yao : awa, i % 2 ? awa : yao, `Message ${i}`)).id);
    await ecrire(kofi, yao, "Autre conversation de la cible");
    await signalement({ messageId: ids[6], auteurId: awa.id, cibleId: yao.id, motif: "Insistant" });
    await ecrire(yao, awa, "Message 8, après le signalé");
    const [ligne] = await listeSignalements(editionId);
    expect(ligne).toMatchObject({
      motif: "Insistant", traiteLe: null, decision: null,
      auteur: { identifiant: awa.identifiant, masquages: 2 },
      cible: { identifiant: yao.identifiant, masquages: 5, statut: "confirme" },
    });
    expect(ligne.messages.map((m) => [m.contenu, m.expediteur, m.designe])).toEqual([
      ["Message 2", awa.identifiant, false], ["Message 3", yao.identifiant, false], ["Message 4", awa.identifiant, false],
      ["Message 5", yao.identifiant, false], ["Message 6", awa.identifiant, false], ["Message 7", yao.identifiant, true],
    ]);
    const json = JSON.stringify(await listeSignalements(editionId));
    for (const valeur of [awa.id, awa.prenom, awa.nom, awa.email, awa.telephone, yao.id, "Yao", "Kouassi", yao.email, yao.telephone]) {
      expect(json).not.toContain(valeur);
    }
  });

  it("conversation signalée sans message désigné : les 6 derniers messages envoyés avant le signalement", async () => {
    editionId = (await creerEditionCloves(db)).id;
    const awa = await creerParticipantCloves(db, editionId);
    const yao = await creerParticipantCloves(db, editionId, { genre: "homme" });
    const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    for (let i = 1; i <= 7; i++) await ecrire(yao, awa, `Message ${i}`, ilYA(10 - i));
    await signalement({ messageId: null, auteurId: awa.id, cibleId: yao.id, motif: "Comportement", creeLe: ilYA(2) });
    await ecrire(yao, awa, "Après le signalement");
    const [ligne] = await listeSignalements(editionId);
    expect(ligne.messages.map((m) => m.contenu)).toEqual(["Message 2", "Message 3", "Message 4", "Message 5", "Message 6", "Message 7"]);
    expect(ligne.messages.some((m) => m.designe)).toBe(false);
  });
});

describe("classerSignalement et compteur", () => {
  it("classe un signalement une seule fois ; le tableau de bord compte ceux en attente de l'édition", async () => {
    editionId = (await creerEditionCloves(db)).id;
    const a = await creerParticipantCloves(db, editionId);
    const b = await creerParticipantCloves(db, editionId, { genre: "homme" });
    const premier = await signalement({ auteurId: a.id, cibleId: b.id, motif: "1" });
    await signalement({ auteurId: b.id, cibleId: a.id, motif: "2" });
    await signalement({ auteurId: a.id, cibleId: b.id, motif: "3" });
    const autre = await creerEditionCloves(db, { statut: "archivee" });
    const [c, d] = [await creerParticipantCloves(db, autre.id), await creerParticipantCloves(db, autre.id, { genre: "homme" })];
    await db.insert(clovesSignalements).values({ editionId: autre.id, auteurId: c.id, cibleId: d.id, motif: "4" });

    await classerSignalement(premier.id);
    expect((await db.select().from(clovesSignalements).where(eq(clovesSignalements.id, premier.id)))[0])
      .toMatchObject({ decision: "classe", traiteLe: expect.any(Date) });
    await expect(classerSignalement(premier.id)).rejects.toThrow("Ce signalement est déjà traité.");
    await expect(classerSignalement(99_999)).rejects.toThrow("Ce signalement n’existe plus.");
    expect((await statistiquesEdition(editionId)).signalementsEnAttente).toBe(2);
    expect((await listeSignalements(editionId)).map((l) => l.motif)).toEqual(["2", "3", "1"]);
  });
});
```

  Dans `tests/cloves-statistiques.test.ts`, ajouter `signalementsEnAttente: 0` à l'objet attendu par `toEqual`.
- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-signalements.test.ts` → FAIL (`listeSignalements` n'est pas une fonction).
- [ ] **Step 3: Implémenter** :
  - `listeSignalements` : une requête sur `clovesSignalements` de l'édition jointe deux fois à `clovesParticipants` (`alias` de `drizzle-orm/pg-core`) pour `identifiant`, `masquages`, `statut` seulement ; puis, par signalement, une requête des messages de la paire (dans les deux sens) jointe à l'expéditeur pour son `identifiant` : avec `messageId`, `id ≤ messageId` ; sans, `creeLe ≤ signalement.creeLe` ; tri `id` décroissant, 6 au plus, remis dans l'ordre chronologique ; `designe = id === messageId`.
  - `classerSignalement` : lecture, contrôles, puis mise à jour conditionnée à `traiteLe is null` (`traiteLe = now()`, `decision = "classe"`).
  - `statistiquesEdition` : un `count()` sur `clovesSignalements` (édition, `traiteLe is null`).
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-signalements.test.ts tests/cloves-statistiques.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx tsc --noEmit -p .` puis `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : signalements lus par l’admin et compteur`.

### Task 7: Page de conversation de l'espace participant

**Files:**
- Create: `src/app/cloves/espace/matchs/[identifiant]/page.tsx`, `src/app/cloves/espace/matchs/[identifiant]/actions.ts`, `src/app/cloves/espace/matchs/[identifiant]/elements-conversation.tsx`
- Test: `tests/cloves-conversation-action.test.ts`

**Interfaces:**
- Consumes: `conversation`, `envoyerMessageCloves`, `bloquer`, `signaler`, `type MessageAnonyme` (Tasks 2–4) ; `LONGUEUR_MAX_MESSAGE`, `LONGUEUR_MAX_MOTIF_SIGNALEMENT` (Tasks 3–4) ; `ErreurCloves` ; `participantConnecte`, `exigerParticipant()` (phase 2) ; `formaterDateHeure(date: Date)` (`src/lib/membres.ts`). L'onglet Matchs (phase 3, Task 6) : la Task 7 y ajoute sur chaque carte le lien « Ouvrir la conversation » (« Voir la conversation » si la conversation est fermée) vers `/cloves/espace/matchs/${encodeURIComponent(identifiant)}`, et sous les matchs la section « Conversations fermées » (conversationsFermees) — notes de contrôle, phases 3 et 4.
- Produces (hors socle) :
  - `actions.ts` (`"use server"`) : `export type EtatConversation = { ok: true } | { ok: false; message: string } | null` ; `envoyerMessageAction(identifiant: string, _etat: EtatConversation, formulaire: FormData): Promise<EtatConversation>` (champ `texte`) ; `signalerAction(identifiant: string, _etat: EtatConversation, formulaire: FormData): Promise<EtatConversation>` (champs `messageId` — vide → `null` —, `motif`, `aussiBloquer` = `"on"`) ; `bloquerAction(identifiant: string, _etat: EtatConversation, formulaire: FormData): Promise<EtatConversation>`. Chacune : `participantConnecte()` nul → `{ ok: false, message: "Ta session a expiré : reconnecte-toi à ton espace CLOVES." }` ; `ErreurCloves` → `{ ok: false, message }`, autre erreur relancée ; succès → `refresh()` puis `{ ok: true }`.
  - `elements-conversation.tsx` (`"use client"`) : `FormulaireMessage({ identifiant }: { identifiant: string })`, `BoutonSignaler({ identifiant, messageId, libelle }: { identifiant: string; messageId: number | null; libelle: string })`, `BoutonBloquer({ identifiant }: { identifiant: string })`, `RafraichissementConversation()`.
  - `src/lib/cloves/regles.ts` : `echangesOuverts(edition: CalendrierEdition, maintenant: Date): boolean` (phase `echanges`, `choix_final` ou `rendez_vous`), utilisée par relationAvec (« Les échanges sont terminés. ») et par l'onglet Matchs : une carte mène à « Voir la conversation » si `bloque` ou si les échanges sont terminés (espace consultable 30 jours après le rendez-vous, édition archivée).

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-conversation-action.test.ts` :

```ts
const base = vi.hoisted(() => ({ db: undefined as unknown, participant: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return base.db;
  },
}));
vi.mock("@/lib/jobs", () => ({ programmerNotification: vi.fn() }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/cloves/sessions", () => ({ participantConnecte: vi.fn(async () => base.participant) }));
const { refresh } = await import("next/cache");
const { bloquerAction, envoyerMessageAction, signalerAction } = await import("@/app/cloves/espace/matchs/[identifiant]/actions");
// … creerBaseDeTest / viderBase comme d'habitude
const dans = (jours: number) => new Date(Date.now() + jours * 86_400_000);
let awa: ParticipantCloves;
let yao: ParticipantCloves;
beforeEach(async () => {
  await viderBase(db);
  vi.mocked(refresh).mockReset();
  const edition = await creerEditionCloves(db, {
    inscriptionsFermeesLe: dans(-20), selectionOuverteLe: dans(-15), matchsRevelesLe: dans(-1),
    choixFinalOuvertLe: dans(5), choixFinalFermeLe: dans(8), rendezVousLe: dans(15),
  });
  awa = await creerParticipantCloves(db, edition.id);
  yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
  await db.insert(clovesSelections).values([
    { editionId: edition.id, auteurId: awa.id, cibleId: yao.id },
    { editionId: edition.id, auteurId: yao.id, cibleId: awa.id },
  ]);
  base.participant = { ...awa, edition };
});
const formulaire = (champs: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) f.set(cle, valeur);
  return f;
};

describe("actions de la conversation", () => {
  it("envoie le message du formulaire et rafraîchit la page", async () => {
    expect(await envoyerMessageAction(yao.identifiant!, null, formulaire({ texte: "Bonjour !" }))).toEqual({ ok: true });
    expect((await db.select().from(clovesMessages))[0]).toMatchObject({ expediteurId: awa.id, destinataireId: yao.id, contenu: "Bonjour !" });
    expect(refresh).toHaveBeenCalled();
  });
  it("signale un message et bloque quand la case est cochée", async () => {
    const [m] = await db.insert(clovesMessages)
      .values({ editionId: awa.editionId, expediteurId: yao.id, destinataireId: awa.id, contenu: "…" }).returning();
    expect(await signalerAction(yao.identifiant!, null, formulaire({ messageId: String(m.id), motif: "Insultes", aussiBloquer: "on" })))
      .toEqual({ ok: true });
    expect(await db.select().from(clovesSignalements)).toEqual([expect.objectContaining({ messageId: m.id, motif: "Insultes" })]);
    expect(await db.select().from(clovesBlocages)).toHaveLength(1);
  });
  it("signale la conversation sans bloquer, puis bloque", async () => {
    expect(await signalerAction(yao.identifiant!, null, formulaire({ messageId: "", motif: "Propos déplacés" }))).toEqual({ ok: true });
    expect((await db.select().from(clovesSignalements))[0].messageId).toBeNull();
    expect(await db.select().from(clovesBlocages)).toHaveLength(0);
    expect(await bloquerAction(yao.identifiant!, null, formulaire())).toEqual({ ok: true });
    expect(await db.select().from(clovesBlocages)).toHaveLength(1);
  });
  it("erreur métier : message affiché, pas de rafraîchissement", async () => {
    expect(await envoyerMessageAction("CLV-999", null, formulaire({ texte: "Hello" })))
      .toEqual({ ok: false, message: "Conversation introuvable." });
    expect(refresh).not.toHaveBeenCalled();
  });
  it("session expirée : rien n'est enregistré", async () => {
    base.participant = null;
    expect(await envoyerMessageAction(yao.identifiant!, null, formulaire({ texte: "Hello" })))
      .toEqual({ ok: false, message: "Ta session a expiré : reconnecte-toi à ton espace CLOVES." });
    expect(await db.select().from(clovesMessages)).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-conversation-action.test.ts` → FAIL (module `@/app/cloves/espace/matchs/[identifiant]/actions` introuvable).
- [ ] **Step 3: Implémenter** `actions.ts` (**Produces**), puis l'interface (charte de l'espace : fond charbon, accents or `text-sable`, `font-titre`) :
  - `page.tsx` : `metadata = { title: "Conversation CLOVES", robots: { index: false } }` ; `ConversationCloves({ params }: PageProps<"/cloves/espace/matchs/[identifiant]">)` → `<Suspense>` → `Contenu` : `exigerParticipant()`, `await connection()`, `conversation(p, identifiant)` (`ErreurCloves` → `notFound()`). Affiche : lien « ← Mes matchs » (`/cloves/espace/matchs`) ; titre `{identifiant}` et « Affinité réciproque · conversation anonyme » ; messages : les miens à droite (`bg-sable/15`), les siens à gauche (`bg-white/5`), `formaterDateHeure(creeLe)`, sous chaque message reçu `<BoutonSignaler messageId={m.id} libelle="Signaler" />` ; aucun message : « Aucun message pour l’instant. Un centre d’intérêt commun est souvent un bon début ! » ; si `ouverte` : `<FormulaireMessage>`, aide « Les numéros, emails, liens, pseudos et noms sont masqués automatiquement : ton anonymat et celui de ton match en dépendent. », `<RafraichissementConversation />` et `<BoutonBloquer>` ; sinon `motifFermeture` dans un encadré ; toujours `<BoutonSignaler messageId={null} libelle="Signaler la conversation" />`.
  - `FormulaireMessage` : `useActionState(envoyerMessageAction.bind(null, identifiant), null)` ; `textarea` `name="texte"`, `maxLength={LONGUEUR_MAX_MESSAGE}`, placeholder « Écris ton message… », compteur « {n} / 1 000 » ; bouton « Envoyer » désactivé pendant l'envoi ; erreur dessous ; champ et compteur vidés après un envoi réussi. Aucune `key` liée aux messages : le rafraîchissement ne doit pas effacer un message en cours de saisie.
  - `BoutonSignaler` : bouton `{libelle}` qui déplie un formulaire (`signalerAction.bind(null, identifiant)`) : `messageId` caché (`""` si `null`), `textarea` `motif` (`maxLength={LONGUEUR_MAX_MOTIF_SIGNALEMENT}`, libellé « Motif du signalement »), case `aussiBloquer` « Bloquer aussi ce participant », boutons « Envoyer le signalement » et « Annuler », mention « Seule l’équipe CLOVES lit les messages signalés. » ; succès : « Merci : ton signalement a été transmis à l’équipe CLOVES. » Envoi par `onSubmit` (`preventDefault`, `new FormData(…)`, `startTransition`) et non par la prop `action` : React réinitialise le formulaire après chaque action, réussie ou non, et décocherait `aussiBloquer` après un refus (test client `tests/cloves-conversation-signaler.test.ts`).
  - `BoutonBloquer` : formulaire (`bloquerAction.bind(null, identifiant)`) précédé de `window.confirm("Bloquer {identifiant} ? Vous ne pourrez plus vous écrire et ce match disparaîtra de ton choix final.")`, bouton « Bloquer ».
  - `RafraichissementConversation` : toutes les 10 000 ms, `router.refresh()` (`useRouter` de `next/navigation`) si `document.visibilityState === "visible"` ; nettoyage au démontage ; ne rend rien.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-conversation-action.test.ts tests/cloves-messagerie.test.ts` → PASS.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : page de conversation de l’espace participant`.

### Task 8: Admin — signalements, exclusion, cadeaux

**Files:**
- Create: `src/app/admin/(gestion)/cloves/signalements/page.tsx`, `src/app/admin/(gestion)/cloves/cadeaux/page.tsx`
- Modify: `src/app/admin/(gestion)/cloves/actions.ts`, `src/app/admin/(gestion)/cloves/navigation-cloves.tsx`, `src/app/admin/(gestion)/cloves/selecteur-edition.tsx`, `src/app/admin/(gestion)/cloves/page.tsx`
- Test: `tests/cloves-admin-signalements.test.ts`

**Interfaces:**
- Consumes: `listeSignalements`, `classerSignalement`, `type LigneSignalementAdmin`, `statistiquesEdition` (Task 6) ; `exclureParIdentifiant` (Task 5) ; `listeEditions`, `editionChoisie` (phase 1) ; `NavigationCloves({ actif, editionId })`, `SelecteurEdition({ editions, editionId, chemin })`, utilitaire privé de `cloves/actions.ts` (phase 1, Task 13) ; `type EtatAction` ; `FormulaireAdmin`, `BoutonEnvoi` ; `Carte`, `Champ`, `ChargementPage`, `EnTete`, `Vide`, `champClasses` (`ui.tsx`) ; `formaterDateHeure`.
- Produces (hors socle) :
  - `cloves/actions.ts` : `actionExclureParticipantCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (`editionId` entier positif, `identifiant` conforme à `/^CLV-\d{3}$/` — « Identifiant CLV invalide. » —, `motif` 1–500 « Indique le motif de l’exclusion. » ; succès : « {identifiant} est exclu : ses sessions CLOVES sont fermées et ses conversations passent en lecture seule. Un éventuel remboursement se fait à la main. ») ; `actionClasserSignalementCloves(_: EtatAction, formulaire: FormData): Promise<EtatAction>` (`signalementId` entier positif ; « Signalement classé. »).
  - `NavigationCloves` : `actif` accepte aussi `"signalements" | "cadeaux"` ; rubriques « Messagerie et signalements » (`/admin/cloves/signalements?edition=…`) et « Cadeaux et attentions » (`/admin/cloves/cadeaux`), ajoutées après les rubriques existantes.
  - `SelecteurEdition` : `chemin` accepte aussi `"/admin/cloves/signalements"`.

- [ ] **Step 1: Écrire le test qui échoue** — `tests/cloves-admin-signalements.test.ts`, mêmes mocks que `tests/cloves-admin-editions.test.ts` (phase 1 : `@/lib/db`, `@/lib/admin` avec `verifierAdmin` résolu, `next/cache`) plus `@/lib/jobs` ; import dynamique `actionClasserSignalementCloves, actionExclureParticipantCloves` de `@/app/admin/(gestion)/cloves/actions` ; `formulaire(champs)` comme en Task 7 :

```ts
describe("actions des signalements", () => {
  it("exclut depuis le signalement, par l'identifiant CLV", async () => {
    const edition = await creerEditionCloves(db);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    expect(await actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: yao.identifiant!, motif: "Insultes" })))
      .toEqual({ ok: true, message: `${yao.identifiant} est exclu : ses sessions CLOVES sont fermées et ses conversations passent en lecture seule. Un éventuel remboursement se fait à la main.` });
    expect((await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, yao.id)))[0].statut).toBe("exclu");
  });
  it("motif manquant : message du formulaire, personne n'est exclu", async () => {
    const edition = await creerEditionCloves(db);
    const yao = await creerParticipantCloves(db, edition.id, { genre: "homme" });
    expect(await actionExclureParticipantCloves(null, formulaire({ editionId: String(edition.id), identifiant: yao.identifiant!, motif: "" })))
      .toEqual({ ok: false, message: "Indique le motif de l’exclusion." });
    expect((await db.select().from(clovesParticipants).where(eq(clovesParticipants.id, yao.id)))[0].statut).toBe("confirme");
  });
  it("classe un signalement ; une seconde fois, l'erreur métier est affichée", async () => {
    const edition = await creerEditionCloves(db);
    const [a, b] = [await creerParticipantCloves(db, edition.id), await creerParticipantCloves(db, edition.id, { genre: "homme" })];
    const [s] = await db.insert(clovesSignalements).values({ editionId: edition.id, auteurId: a.id, cibleId: b.id, motif: "Test" }).returning();
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: String(s.id) }))).toEqual({ ok: true, message: "Signalement classé." });
    expect(await actionClasserSignalementCloves(null, formulaire({ signalementId: String(s.id) })))
      .toEqual({ ok: false, message: "Ce signalement est déjà traité." });
  });
});
```

- [ ] **Step 2: Lancer et constater l'échec** — `npx vitest run tests/cloves-admin-signalements.test.ts` → FAIL (`actionExclureParticipantCloves` n'est pas une fonction).
- [ ] **Step 3: Implémenter** les deux actions (utilitaire privé du fichier), puis :
  - `signalements/page.tsx` : `metadata = { title: "CLOVES — signalements" }` ; `SignalementsClovesAdmin({ searchParams }: PageProps<"/admin/cloves/signalements">)` → `<Suspense fallback={<ChargementPage />}>` ; même ouverture que le tableau de bord (`listeEditions()`, `editionChoisie`, aucune édition → `Vide` « Aucune édition CLOVES : crée la première. ») ; `EnTete` « CLOVES — messagerie et signalements », texte « Seuls les messages signalés sont visibles ici, avec les 5 messages qui les précèdent. Les participants n’apparaissent que par leur identifiant CLV : l’équipe ne lit pas les autres conversations. » ; `SelecteurEdition` (`chemin="/admin/cloves/signalements"`), `NavigationCloves actif="signalements"`. Cartes « En attente » puis « Traités » (`listeSignalements(edition.id)`) ; pour chaque ligne : « {auteur.identifiant} a signalé {cible.identifiant} » · `formaterDateHeure(creeLe)` · « Motif : {motif} » · « Masquages de coordonnées : {auteur.identifiant} {n} · {cible.identifiant} {n} » ; messages (expéditeur CLV, date, contenu), le désigné marqué « Message signalé » ; sans message désigné : « La conversation entière est signalée. » ; aucun message : « Aucun message dans cette conversation. ». En attente : si `cible.statut === "confirme"`, `FormulaireAdmin` `actionExclureParticipantCloves` (`editionId` et `identifiant` cachés, `textarea` `motif` libellé « Motif de l’exclusion (gardé avec son email et son téléphone pour les éditions suivantes) », `BoutonEnvoi style="danger"` « Exclure {identifiant} », `confirmation="Exclure {identifiant} ? Ses sessions CLOVES seront fermées et ses conversations passeront en lecture seule."`), sinon « {identifiant} a déjà quitté l’expérience. » ; et `FormulaireAdmin` `actionClasserSignalementCloves` (`signalementId` caché, `BoutonEnvoi style="secondaire"` « Classer sans suite »). Traités : « Décision : Exclusion » (`exclu`) ou « Classé sans suite » (`classe`), `formaterDateHeure(traiteLe)`. Aucun signalement : `Vide` « Aucun signalement pour cette édition. » **Aucun nom, email ni téléphone sur cette page.**
  - `cadeaux/page.tsx` : `metadata = { title: "CLOVES — cadeaux et attentions" }` ; `EnTete` « CLOVES — cadeaux et attentions », `NavigationCloves actif="cadeaux" editionId={null}`, `Vide` « Bientôt disponible, avec la boutik clan. »
  - Tableau de bord (`cloves/page.tsx`) : tuile « Signalements en attente » `{signalementsEnAttente}`, lien « Voir les signalements » → `/admin/cloves/signalements?edition={id}`.
  - `navigation-cloves.tsx` et `selecteur-edition.tsx` : **Produces**.
- [ ] **Step 4: Relancer** — `npx vitest run tests/cloves-admin-signalements.test.ts tests/cloves-signalements.test.ts` → PASS ; puis toute la suite `npx vitest run`.
- [ ] **Step 5: Vérifier** — `npx next typegen`, `npx tsc --noEmit -p .`, `npx eslint src tests`.
- [ ] **Step 6: Commit** (si autorisé) — `CLOVES : rubriques Signalements et Cadeaux de l’admin`.
