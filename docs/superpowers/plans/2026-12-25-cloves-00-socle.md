# CLOVES — socle commun des plans

> Référence partagée par les cinq plans de phase (`2026-12-25-cloves-1-…` à `-5-…`). Chaque plan s'y
> conforme : mêmes tables, mêmes fichiers, mêmes noms et signatures. Un écart est un bug.

**Spec :** `docs/superpowers/specs/2026-12-25-cloves-design.md` (lire les sections 5 et 5.11).

## Contraintes globales (toutes les phases)

- Next.js 16 App Router avec `cacheComponents` : toute lecture de cookies, de `searchParams` ou de la base
  dans une page se fait dans un composant enfant enveloppé de `<Suspense>` (voir
  `src/app/admin/(gestion)/modeles-messages/page.tsx`). `new Date()` interdit au rendu statique : utiliser
  `sql\`now()\`` côté base, ou une date reçue en paramètre dans les fonctions pures.
- Avant d'utiliser une API Next.js nouvelle pour vous, lire `node_modules/next/dist/docs/` (règle AGENTS.md).
- Code, identifiants, textes et commentaires **en français**, tutoiement pour les participants, accents dans
  les textes. Commentaires au même niveau de densité que le code existant.
- Base : Drizzle ORM / PostgreSQL ; schéma dans `src/lib/db/schema.ts` ; migration générée par
  `npm run db:generate -- --name <nom>` puis SQL ajouté à la main en fin de fichier si besoin.
- Fuseau Abidjan = UTC. Dates affichées avec `formaterDate` / `formaterDateHeure` de `src/lib/membres.ts`.
- Montants en FCFA entiers, devise `XOF`. Minimum passerelle : `MONTANT_MINIMUM` (`src/lib/paiement/gateway.ts`).
- Tests : Vitest + PGlite (`npx vitest run tests/<fichier>`), patron de `tests/sorties-confirmation.test.ts`
  (`vi.hoisted` + `vi.mock("@/lib/db")`, mocks de `@/lib/jobs` et de la passerelle, imports dynamiques).
  Nouvelles tables de données : **pas** dans `TABLES_DE_REFERENCE` de `tests/setup/db.ts`.
- Vérifications avant chaque fin de tâche : `npx tsc --noEmit -p .` et `npx eslint src tests` sans erreur.
- **Commits** : l'utilisatrice autorise chaque commit et chaque push. Une étape « Commit » s'exécute
  seulement si elle l'a demandé pour cette exécution ; sinon, laisser les changements et le signaler.
- Charte : forêt `#123B2A` (`bg-foret`), sable/or `#D9C29A` (`text-sable`), terre, bordeaux, ivoire, charbon ;
  `font-titre` (Cormorant Garamond) et `font-sans` (Montserrat). Espace participant et page publique :
  fond charbon/noir, accents or, bandeau vert (maquettes de la spec).
- Anonymat (spec 2 et 5.11) : aucune page ou réponse destinée à un participant ne contient nom, prénom,
  email, téléphone, numéro membre ou `id` (uuid) d'un autre participant. Côté participant, on désigne un
  autre participant **uniquement par son `identifiant` CLV**.

## Tables (toutes créées en phase 1, migration `0017_cloves`)

Ajoutées à `src/lib/db/schema.ts` (helpers existants : `horodatage`, `octets`, `AnyPgColumn`).

```ts
export const genreCloves = pgEnum("genre_cloves", ["femme", "homme"]);
export const statutEditionCloves = pgEnum("statut_edition_cloves", ["brouillon", "publiee", "archivee"]);
export const statutParticipantCloves = pgEnum("statut_participant_cloves",
  ["en_attente", "refuse", "valide", "confirme", "exclu", "annule"]);
```

| Table (export Drizzle) | Colonnes (nom TS → SQL) | Contraintes |
|---|---|---|
| `clovesEditions` (`cloves_editions`) | `id` serial pk · `titre` text · `accroche` text · `description` text? · `rendezVousLe` ts · `finLe` ts? · `lieu` text? · `placesFemmes` int def 20 · `placesHommes` int def 20 · `ageMin` int def 25 · `ageMax` int def 45 · `prixMembre` int · `prixNonMembre` int · `reglement` text · `selectionsMax` int def 5 · `inscriptionsFermeesLe` ts · `selectionOuverteLe` ts · `matchsRevelesLe` ts · `choixFinalOuvertLe` ts · `choixFinalFermeLe` ts · `statut` statutEditionCloves def `brouillon` · `statistiquesFigees` jsonb? (relevé des statistiques agrégées, écrit une seule fois par la purge J+90 de la phase 5 ; null avant) · `creeLe` · `modifieLe` | une seule `publiee` (contrôle applicatif) |
| `imagesEditionsCloves` (`images_editions_cloves`) | `editionId` int pk → editions (cascade) · `type` · `donnees` octets · `taille` int · `modifieLe` | comme `imagesEvenements` |
| `clovesParticipants` (`cloves_participants`) | `id` uuid pk defaultRandom · `editionId` → editions (cascade) · `membreId` uuid? → membres (set null) · `prenom` · `nom` · `email` (minuscules) · `telephone` (chiffres internationaux) · `dateNaissance` date (mode string, `AAAA-MM-JJ`)? · `genre` genreCloves · `interets` text[] def `{}` · `presentation` text? · `statut` statutParticipantCloves def `en_attente` · `identifiant` text? (`CLV-027`) · `motifRefus` text? · `motifExclusion` text? · `masquages` int def 0 · `reglementAccepteLe` ts · `valideLe` ts? · `confirmeLe` ts? · `exclureLe` ts? · `annuleLe` ts? · `dernierEmailMessageLe` ts? · `purgeLe` ts? · `creeLe` | unique (`editionId`, `identifiant`) ; index (`editionId`, `statut`) ; index (`email`) |
| `clovesPaiements` (`cloves_paiements`) | `reference` text pk (`CLANS-CLV-…`) · `participantId` → participants (cascade) · `editionId` → editions (cascade) · `montant` int · `tarif` text (`membre`/`non_membre`) · `devise` · `operateur` · `pays` · `telephoneDebite` · `statut` statutPaiement (enum existant) def `en_attente` · `derniereReponse` jsonb? · `aRembourser` bool def false · `motifRemboursement` text? · `creeLe` · `confirmeLe` ts? | index (`editionId`, `statut`) |
| `clovesSelections` (`cloves_selections`) | `id` serial · `editionId` · `auteurId` → participants (cascade) · `cibleId` → participants (cascade) · `creeLe` | unique (`auteurId`, `cibleId`) |
| `clovesBlocages` (`cloves_blocages`) | `id` serial · `editionId` · `auteurId` · `cibleId` (cascade) · `creeLe` | unique (`auteurId`, `cibleId`) |
| `clovesMessages` (`cloves_messages`) | `id` serial · `editionId` · `expediteurId` · `destinataireId` (cascade) · `contenu` text (déjà masqué) · `lu` bool def false · `creeLe` | index (`expediteurId`, `destinataireId`, `creeLe`) |
| `clovesSignalements` (`cloves_signalements`) | `id` serial · `editionId` · `messageId` → messages (set null)? · `auteurId` · `cibleId` (cascade) · `motif` text · `creeLe` · `traiteLe` ts? · `decision` text? (`exclu`/`classe`) | |
| `clovesChoixFinaux` (`cloves_choix_finaux`) | `participantId` uuid pk → participants (cascade) · `editionId` · `cibleId` → participants (cascade) · `modifieLe` | |
| `clovesDuos` (`cloves_duos`) | `id` serial · `editionId` · `femmeId` · `hommeId` (cascade) · `creeLe` | unique (`femmeId`), unique (`hommeId`) — figés à la fermeture du choix final |
| `clovesSessions` (`cloves_sessions`) | `id` text pk (empreinte sha256 du jeton) · `email` text · `expireLe` ts · `creeLe` | index (`email`) |
| `clovesExclusions` (`cloves_exclusions`) | `id` serial · `editionId`? → editions (set null) · `email` · `telephone` · `motif` · `creeLe` | liste durable, jamais purgée |
| `clovesTachesFaites` (`cloves_taches_faites`) | `editionId` → editions (cascade) · `cle` text · `faiteLe` ts | pk (`editionId`, `cle`) |

## Organisation des fichiers

| Fichier | Responsabilité | Phase |
|---|---|---|
| `src/lib/cloves/regles.ts` | **Pur, sans base ni `server-only`** : âge, phase, masquage, intérêts, identifiant | 1 (+3, +4) |
| `src/lib/cloves/editions.ts` | éditions (CRUD admin, édition publiée, places, image) | 1 |
| `src/lib/cloves/participants.ts` | inscription, validation, refus, annulation, exclusion, listes admin | 1 (+4) |
| `src/lib/cloves/paiements.ts` | tarif, lancement, confirmation, identifiant, échec | 2 |
| `src/lib/paiement/suivi-cloves.ts` | relecture passerelle (webhook, formulaire, pg-boss) | 2 |
| `src/lib/cloves/sessions.ts` | code email, session CLOVES, participant connecté | 2 |
| `src/lib/cloves/taches.ts` | tâche périodique des phases (`avancerEditionsCloves`) | 2 (+3, +4, +5) |
| `src/lib/cloves/profils.ts` | profils anonymes, sélections | 3 |
| `src/lib/cloves/matchs.ts` | matchs réciproques, compteurs | 3 |
| `src/lib/cloves/messagerie.ts` | messages, blocage, signalement | 4 |
| `src/lib/cloves/final.ts` | choix final, duos, résultat | 5 |
| `src/lib/cloves/purge.ts` | purge J+90 | 5 |
| `src/lib/cloves/statistiques.ts` | compteurs du tableau de bord admin | 1 (+2, +3, +4) |
| `src/app/cloves/…` | page publique, inscription, connexion, espace participant | 1–5 |
| `src/app/api/cloves/…` | paiement (POST, GET relecture), image d'édition | 1–2 |
| `src/app/admin/(gestion)/cloves/…` | administration CLOVES (+ `actions.ts` dédié) | 1–5 |
| `tests/cloves-*.test.ts` + `tests/setup/fabriques.ts` | tests de domaine | 1–5 |

## Signatures partagées

### `src/lib/cloves/regles.ts` (pur)

```ts
export type Phase = "a_venir" | "inscriptions" | "validation" | "selection" | "echanges"
  | "choix_final" | "rendez_vous" | "terminee";
export type CalendrierEdition = Pick<EditionCloves, "statut" | "inscriptionsFermeesLe" | "selectionOuverteLe"
  | "matchsRevelesLe" | "choixFinalOuvertLe" | "choixFinalFermeLe" | "rendezVousLe" | "finLe">;
export function phaseEdition(edition: CalendrierEdition, maintenant: Date): Phase;
// a_venir si statut ≠ publiee ; inscriptions avant inscriptionsFermeesLe ; validation avant
// selectionOuverteLe ; selection avant matchsRevelesLe ; echanges avant choixFinalOuvertLe ;
// choix_final avant choixFinalFermeLe ; rendez_vous jusqu'à finLe (ou rendezVousLe + 6 h) ; terminee ensuite.
export function ageLe(dateNaissance: string, date: Date): number;          // âge révolu en années
export function ordreCalendrierValide(e: CalendrierEdition): boolean;      // dates strictement croissantes, choix ≤ rdv
export const INTERETS_CLOVES: readonly string[];                           // liste fixe (spec 5.2)
export function masquerCoordonnees(texte: string, identite?: { prenom: string; nom: string })
  : { texte: string; masques: number };                                    // phase 1 (présentation) ; remplacement « [coordonnée masquée] »
export function formaterIdentifiant(numero: number): string;               // 27 → "CLV-027"
export function genreOppose(genre: GenreCloves): GenreCloves;
```

### `src/lib/cloves/editions.ts`

```ts
export class ErreurCloves extends Error {}                    // erreur métier affichable (toutes les phases)
export type EditionCloves = typeof clovesEditions.$inferSelect;
export async function editionPubliee(): Promise<EditionCloves | null>;
export async function editionParId(id: number): Promise<EditionCloves | null>;
export async function listeEditions(): Promise<EditionCloves[]>;
export type DonneesEdition = Omit<typeof clovesEditions.$inferInsert, "id" | "statut" | "creeLe" | "modifieLe">;
export async function creerEdition(d: DonneesEdition): Promise<number>;
export async function modifierEdition(id: number, d: DonneesEdition): Promise<void>;   // refuse une date passée modifiée (5.11)
export async function publierEdition(id: number): Promise<void>;                      // archive l'ancienne publiée
export async function placesRestantes(editionId: number): Promise<{ femmes: number; hommes: number }>;
// = places − (confirmés + paiements en_attente de moins de 15 min), par genre
export async function enregistrerImageEdition(editionId: number, image: { type: string; donnees: Buffer; taille: number }): Promise<void>;
export function urlImageEdition(editionId: number, modifieLe: Date | null): string | null; // /api/cloves/editions/{id}/image?v=…
```

### `src/lib/cloves/participants.ts`

```ts
export type ParticipantCloves = typeof clovesParticipants.$inferSelect;
export const demandeInscriptionSchema: z.ZodType<DemandeInscription>;  // prenom, nom, email, telephone (non-membre), dateNaissance, genre, interets (3–5 de INTERETS_CLOVES), presentation (≤ 300), reglementAccepte: true
export async function inscrireParticipant(demande: DemandeInscription, membre: Membre | null): Promise<{ participantId: string }>;
export async function validerParticipant(participantId: string): Promise<void>;
export async function refuserParticipant(participantId: string, motif: string | null): Promise<void>;
export async function annulerParticipant(participantId: string): Promise<void>;
export async function listeInscriptions(editionId: number, filtre: { statut?: StatutParticipant; genre?: GenreCloves }): Promise<LigneInscriptionAdmin[]>; // identité SANS identifiant CLV
export async function exclureParIdentifiant(editionId: number, identifiant: string, motif: string): Promise<void>; // phase 4
```

### `src/lib/cloves/paiements.ts` (phase 2)

```ts
export const PREFIXE_REFERENCE_CLOVES = "CLANS-CLV-";       // déclaré dans src/lib/paiement/gateway.ts, réexporté
export async function tarifPour(participant: ParticipantCloves): Promise<{ tarif: "membre" | "non_membre"; montant: number; membreId: string | null }>;
export async function enregistrerPaiementCloves(participantId: string, paiement: { reference: string; operateur: string; pays: string; telephoneDebite: string }): Promise<{ montant: number; tarif: "membre" | "non_membre" }>;
export type ConfirmationCloves = { resultat: "confirme" | "deja_confirme"; participantId: string }
  | { resultat: "a_rembourser"; participantId: string } | { resultat: "introuvable" | "montant_incorrect" };
export async function confirmerPaiementCloves(reference: string, montantRecu?: number): Promise<ConfirmationCloves>;
export async function marquerPaiementClovesEchoue(reference: string, statut: "echoue" | "annule"): Promise<void>;
export async function noterReponseCloves(reference: string, reponse: unknown): Promise<void>;
export async function paiementsClovesEnAttente(): Promise<string[]>;
```

### `src/lib/paiement/suivi-cloves.ts` (phase 2)

```ts
export type SuiviCloves = { etat: "paye" } | { etat: "en_attente" } | { etat: "echoue"; message: string };
export async function suivrePaiementCloves(reference: string): Promise<SuiviCloves>;
export async function relancerPaiementsClovesEnAttente(): Promise<number>;
```

### `src/lib/cloves/sessions.ts` (phase 2)

```ts
export type ParticipantConnecte = ParticipantCloves & { edition: EditionCloves };
export async function envoyerCodeCloves(email: string): Promise<{ ok: true } | { ok: false; message: string }>; // emettreCode("cloves:"+email)
export async function connexionCloves(email: string, code: string): Promise<boolean>;    // ouvre le cookie clans_cloves (path "/cloves", 30 j)
export async function fermerSessionCloves(): Promise<void>;
export const participantConnecte: () => Promise<ParticipantConnecte | null>;            // cache() ; session membre (membreId) ou cookie CLOVES (email) ; participation la plus récente non refusée/annulée
export async function exigerParticipant(): Promise<ParticipantConnecte>;                // redirect("/cloves/connexion")
```

### Phases 3–5 (définies dans leur plan, consommées ensuite)

```ts
// profils.ts
export type ProfilAnonyme = { identifiant: string; age: number; interets: string[]; presentation: string | null; selectionne: boolean };
export async function profilsVisibles(p: ParticipantConnecte): Promise<ProfilAnonyme[]>;
export async function basculerSelection(p: ParticipantConnecte, identifiantCible: string): Promise<{ selectionne: boolean; total: number }>;
// matchs.ts
export type MatchAnonyme = { identifiant: string; age: number; interets: string[]; presentation: string | null; bloque: boolean; nonLus: number };
export async function matchsDe(p: ParticipantConnecte): Promise<MatchAnonyme[]>;
export async function sontMatches(editionId: number, aId: string, bId: string): Promise<boolean>;
export async function compterMatchs(editionId: number): Promise<number>;
// messagerie.ts
export type MessageAnonyme = { id: number; deMoi: boolean; contenu: string; creeLe: Date };
export async function conversation(p: ParticipantConnecte, identifiantCible: string): Promise<{ messages: MessageAnonyme[]; ouverte: boolean; motifFermeture: string | null }>;
export async function envoyerMessageCloves(p: ParticipantConnecte, identifiantCible: string, texte: string): Promise<void>;
export async function bloquer(p: ParticipantConnecte, identifiantCible: string): Promise<void>;
export async function signaler(p: ParticipantConnecte, identifiantCible: string, messageId: number | null, motif: string, aussiBloquer: boolean): Promise<void>;
// final.ts
export async function choisirFinal(p: ParticipantConnecte, identifiantCible: string): Promise<void>;
export type ResultatFinal = { etat: "ouvert"; choix: string | null } | { etat: "duo"; identifiant: string } | { etat: "sans_duo" } | { etat: "pas_encore" };
export async function resultatFinal(p: ParticipantConnecte): Promise<ResultatFinal>;
export async function figerDuos(editionId: number): Promise<number>;
// taches.ts
export async function avancerEditionsCloves(maintenant: Date): Promise<string[]>; // clés de tâches faites ; chaque tâche une seule fois via clovesTachesFaites
```

## Emails (`src/lib/notifications.ts`, union `Notification`)

`cloves-code` (immédiat, exclu de `TacheNotification`) · `cloves-inscription` · `cloves-valide` ·
`cloves-refuse` · `cloves-confirme` (avec `identifiant`) · `cloves-annule` · `cloves-phase`
(`etape: "selection" | "matchs" | "choix_final"`) · `cloves-message` · `cloves-resultat` (`duo: boolean`) ·
`cloves-rappel` (lieu, heure). Lien des boutons : `${urlSite()}/cloves/espace`.

## File pg-boss

`FILE_CLOVES = "cloves-phases"` dans `src/lib/jobs.ts`, planifiée toutes les 15 min
(`*/15 * * * *`), qui appelle `avancerEditionsCloves(new Date())` (import différé, comme la relecture des
sorties). La relecture des paiements CLOVES s'ajoute au travailleur `FILE_RELECTURE_SORTIES` existant
(appel de `relancerPaiementsClovesEnAttente()` à la suite).

## Fabriques de test (`tests/setup/fabriques.ts`, phase 1)

```ts
export async function creerEditionCloves(db: BaseDeTest, valeurs?: Partial<typeof clovesEditions.$inferInsert>): Promise<EditionCloves>;
// publiée, rdv dans 50 j, inscriptions fermées dans 20 j, sélection dans 25 j, matchs dans 35 j,
// choix final dans 40 j → 43 j ; 20/20 places ; prix 15 000 / 25 000 ; 25–45 ans ; 5 sélections
export async function creerParticipantCloves(db: BaseDeTest, editionId: number, valeurs?: Partial<typeof clovesParticipants.$inferInsert>): Promise<ParticipantCloves>;
// statut confirme, identifiant CLV unique, né il y a 30 ans, genre "femme" par défaut
```
