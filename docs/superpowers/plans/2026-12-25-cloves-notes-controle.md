# CLOVES — points mineurs relevés par le contrôle des plans

À traiter par les tâches concernées pendant la construction (les points importants ont déjà été corrigés dans les plans).

## 2026-12-25-cloves-5-final-rendezvous.md
- **Problème :** La rubrique admin « Paramètres CLOVES » de la spec 5.8 n'apparaît dans aucun plan. Elle peut rester minimale (« liste d'intérêts dans le code au départ »), mais elle doit exister.
- **Correction :** Task 7 : créer src/app/admin/(gestion)/cloves/parametres/page.tsx. EnTete « CLOVES — paramètres », NavigationCloves actif="parametres" editionId={null}, liste en lecture seule de INTERETS_CLOVES, mention « Les textes des emails se modifient dans le code pour l'instant. ». Ajouter "parametres" à l'union `actif` de NavigationCloves et le lien « Paramètres CLOVES » en dernière position, comme dans la spec.

## 2026-12-25-cloves-1-inscription.md
- **Problème :** La phase 1 pose des liens vers des pages qui n'arrivent qu'en phase 2 : « J'ai déjà un espace CLOVES » (/cloves/connexion) sur la page publique, visible dès qu'une édition est publiée, et « Mon espace CLOVES » dans Bon plan. Entre les deux mises en ligne, ces liens mènent à une 404. La consigne actuelle (« ne pas valider d'inscription ») ne l'empêche pas. De plus, Bon plan montre « Mon espace CLOVES » à tous les membres, même non inscrits. Ils arrivent alors sur la connexion par code et ne reçoivent aucun code.
- **Correction :** Retirer ces deux liens du plan 1 (Task 11 : CarteCloves sans `lienEspace`). Les ajouter au plan 2 : Task 6 pour « J'ai déjà un espace CLOVES » sur /cloves, Task 7 pour le prop `lienEspace` dans Bon plan. Dans Bon plan, n'afficher « Mon espace CLOVES » que si `participantConnecte()` trouve une participation, sinon « Découvrir CLOVES ». Garder dans le plan 1 la consigne sur l'email cloves-valide, imposé par le socle.

## 2026-12-25-cloves-3-profils-matchs.md
- **Problème :** La phase 3 dépend de la phase 4. La Task 6 pose sur chaque carte un lien « Ouvrir la conversation » vers /cloves/espace/matchs/{identifiant}, page créée seulement en phase 4. Si les matchs sont révélés avant la mise en ligne de la phase 4, ces liens mènent à une 404.
- **Correction :** Task 6 : afficher les cartes sans lien vers la conversation. Plan 4, Task 7 : ajouter « Ouvrir la conversation » / « Voir la conversation » dans src/app/cloves/espace/matchs/page.tsx. La phrase « rien à y changer » de cette Task 7 est alors à remplacer.

## 2026-12-25-cloves-4-messagerie.md
- **Problème :** Les phases 3 et 4 se contredisent sur ce point. En phase 3, matchsDe ne garde que les participants `confirme`, donc un match exclu ou annulé disparaît de l'onglet Matchs de l'autre. Or la phase 4 veut que la conversation reste en lecture seule avec « Ce participant a quitté l'expérience. » (spec 5.11). Faute de lien, cette conversation ne s'ouvre plus qu'en tapant l'URL à la main.
- **Correction :** Task 2 : ajouter à messagerie.ts `conversationsFermees(p: ParticipantConnecte): Promise<string[]>`. Elle renvoie les identifiants CLV des sélections réciproques dont l'autre n'est plus `confirme`, seulement après matchsRevelesLe. Task 7 : la page Matchs affiche sous les matchs une section « Conversations fermées » (CLV, « Ce participant a quitté l'expérience. », lien « Voir la conversation »). Ajouter un test : l'exclu n'est pas dans matchsDe mais figure dans conversationsFermees.

## 2026-12-25-cloves-1-inscription.md
- **Problème :** Task 12 : le lien « Déjà membre ? Connecte-toi d'abord » pointe vers /connexion. Après sa connexion, le membre arrive sur /espace-membre et non sur le formulaire CLOVES. Pourtant connexion-form.tsx gère déjà le paramètre ?suite=.
- **Correction :** Remplacer la cible du lien par `/connexion?suite=/cloves/inscription`.

## 2026-12-25-cloves-2-paiement-espace.md
- **Problème :** Les noms de rubriques ne sont pas cohérents. La Task 9 ajoute à NavigationCloves une rubrique « Paiements ». Or le plan 1 nomme les rubriques comme la spec 5.8, et les phases 3 à 5 aussi (« Profils et préférences », « Messagerie et signalements »…). La spec dit « Gestion des paiements ».
- **Correction :** Task 9 : nommer le lien « Gestion des paiements » (→ /admin/cloves/paiements?edition=…).

## 2026-12-25-cloves-1-inscription.md
- **Problème :** Task 13 : rien n'indique de placer sous <Suspense> la lecture de listeEditions() dans editions/page.tsx. Les autres pages de la phase le précisent. Le socle l'exige, et les pages admin existantes (evenements/page.tsx) le font pour que la page s'hydrate lors d'un chargement direct.
- **Correction :** Écrire pour editions/page.tsx : « `<Suspense fallback={<ChargementPage />}>` autour d'un composant enfant qui lit listeEditions() ». Même patron que src/app/admin/(gestion)/evenements/page.tsx.

## 2026-12-25-cloves-1-inscription.md
- **Problème :** Task 7 : le plan reprend du socle l'annotation `demandeInscriptionSchema: z.ZodType<DemandeInscription>` et définit `DemandeInscription = z.infer<typeof demandeInscriptionSchema>`. Écrites telles quelles, ces deux lignes forment une référence circulaire et tsc refuse le fichier.
- **Correction :** Préciser : « ne pas annoter la constante. Déclarer `export const demandeInscriptionSchema = z.object(…)` puis `export type DemandeInscription = z.infer<typeof demandeInscriptionSchema>`. Le type du socle est satisfait par inférence. »

## 2026-12-25-cloves-2-paiement-espace.md
- **Problème :** Task 7 : OngletsCloves trouve l'onglet actif « par usePathname », sans dire comment. Accueil (/cloves/espace) est le préfixe de toutes les pages. Une comparaison par préfixe le rendrait donc toujours actif. Une comparaison exacte n'activerait plus Matchs sur /cloves/espace/matchs/CLV-… (phase 4).
- **Correction :** Préciser : Accueil est actif si pathname === "/cloves/espace". Les autres onglets sont actifs si pathname === href ou si pathname commence par `${href}/`.

## 2026-12-25-cloves-4-messagerie.md
- **Problème :** Le plan contredit la règle de cloisonnement de la spec 5.11 (« avant la fermeture du choix final, l'admin ne voit jamais la correspondance CLV ↔ identité »). L'admin exclut CLV-xxx depuis Signalements, puis la page Inscriptions (phase 1), filtrée sur « Exclu », affiche l'identité réelle de la personne exclue. Il voit aussi cette identité pour faire le remboursement à la main. Le plan ne signale pas cette exception.
- **Correction :** Ajouter aux Global Constraints : « Exception assumée : l'exclusion révèle à l'admin la correspondance CLV ↔ identité de la seule personne exclue (statut « Exclu » dans Inscriptions, remboursement). » Le texte de confirmation de « Exclure {identifiant} » (Task 8) le rappelle aussi : « son identité apparaîtra dans Inscriptions ».

## 2026-12-25-cloves-2-paiement-espace.md
- **Problème :** Task 2 : la condition de relance (`statut = annule ET annuleLe ≥ selectionOuverteLe ET paiement.creeLe < selectionOuverteLe`) ne distingue pas l'annulation décidée par l'admin de la clôture automatique. `annulerParticipant` (phase 1, Task 8) écrit `annuleLe = new Date()` à toute date. Exemple : l'admin annule une inscription `valide` juste après selectionOuverteLe, avant le passage de la tâche périodique (toutes les 15 min) ; un paiement lancé avant l'ouverture est confirmé ensuite. La personne est alors reconfirmée, reçoit un CLV et entre dans la sélection malgré l'annulation de l'admin.
- **Correction :** Task 2 : remplacer la condition de relance par `statut = annule ET identifiant = null ET paiement.creeLe < édition.selectionOuverteLe ET la tâche « annulation_non_payes » de l'édition figure dans clovesTachesFaites ET annuleLe ≥ son faiteLe` (ligne `clovesTachesFaites` lue dans la transaction). Une annulation faite par l'admin avant le passage de la tâche n'est donc jamais relancée. `identifiant = null` écarte aussi une place confirmée que l'admin annule après le passage de la tâche alors qu'un second paiement, lancé avant l'ouverture, est encore en attente (cas du test « second paiement réussi… ») : la clôture automatique ne touche que des inscriptions sans identifiant. Task 8 : `annulerNonPayes` écrit `annuleLe: sql\`now()\`` (horloge de la base, celle du `defaultNow()` de `faiteLe`) et non `new Date()`, sinon un décalage d'horloge entre le serveur et la base peut placer `annuleLe` avant `faiteLe` et refuser la relance. Tests de la Task 2 : dans « lancé avant l'ouverture de la sélection, confirmé après la clôture automatique : accepté », insérer la ligne `clovesTachesFaites` correspondante (`{ editionId: edition.id, cle: "annulation_non_payes", faiteLe: ilYA(3) }`, avant l'`annuleLe: ilYA(2)` du participant). Ajouter le cas inverse : paiement lancé avant selectionOuverteLe, annulation par l'admin après selectionOuverteLe sans ligne `clovesTachesFaites`, puis paiement confirmé → `a_rembourser`, motif « Participant exclu ou annulé », participant toujours `annule` sans identifiant.
