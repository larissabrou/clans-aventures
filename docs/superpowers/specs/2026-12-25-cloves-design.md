# CLOVES — conception

*Rencontres anonymes signées CLANS aventures. Document de conception, 25 décembre 2026.*

## 1. Intention

CLOVES est une expérience de rencontre amoureuse **anonyme**, organisée par **éditions** (première :
13 février 2027, 18 h – minuit, 40 participants, 25 à 45 ans, « sur validation du profil »).

Les participants s'inscrivent, sont validés par l'équipe, paient leur place, reçoivent un identifiant
anonyme (ex. `CLV-027`), découvrent des profils sans nom ni photo, choisissent ceux qui leur plaisent.
Les choix **réciproques** deviennent des matchs, automatiquement. Les personnes qui ont matché
s'écrivent anonymement. Une semaine avant le rendez-vous, chacun fait un **choix final** ; CLANS
organise le rendez-vous.

**Pourquoi :** lancer la première édition (13 février 2027) sans que l'équipe gère les affinités à la
main, et avec une expérience assez soignée pour la vendre (membres et non-membres).

## 2. Buts, non-buts, anti-buts

**Buts**
- Parcours complet en ligne : inscription → validation → paiement → identifiant → profils →
  sélection → matchs → échanges → choix final → rendez-vous.
- Ouvert aux **membres** et aux **non-membres**, avec un **tarif différent** (non-membre plus cher).
- Matching **entièrement automatique** sur les choix réciproques.
- Administration CLOVES dans l'admin existante (maquette fournie : tableau de bord d'édition et rubriques).

**Non-buts (cette fois-ci)**
- La **boutik clan** et les **cadeaux / attentions** : deuxième projet, une fois la boutique construite.
  La rubrique admin « Cadeaux et attentions » existe mais affiche « Bientôt disponible ».
- Photos de profil, appels audio ou vidéo, messagerie en temps réel (WebSocket).
- Remboursements automatiques (l'équipe les fait à la main, comme pour les sorties).

**Anti-buts (échec même si « ça marche »)**
- L'admin peut voir ou modifier **qui a choisi qui** (sélections) ou fabriquer un match.
- Une **identité fuit** avant le rendez-vous : nom, téléphone, email, réseau social, photo, numéro membre.
- Quelqu'un voit **qui l'a choisi** sans réciprocité.
- Un participant non validé, non payé ou exclu apparaît dans les profils d'autrui.

## 3. Contraintes

- Projet existant : Next.js 16 (App Router, `cacheComponents`), Drizzle / PostgreSQL, Tailwind 4,
  charte CLANS (forêt `#123B2A`, terre, sable/or, ivoire, charbon ; Cormorant Garamond / Montserrat).
- Paiement Mobile Money via la passerelle existante (`src/lib/paiement/gateway.ts`, webhook
  `src/app/webhooks/payment/route.ts`, relecture pg-boss). Montant minimum `MONTANT_MINIMUM` (500).
- Machine de développement très lente : privilégier les tests de domaine Vitest + PGlite
  (`tests/setup/db.ts`) aux vérifications dans le navigateur.
- Fuseau : Abidjan (UTC), comme le reste du site.

## 4. Approches envisagées

1. **Module CLOVES autonome dans le site actuel** *(retenue)* : tables `cloves_*`, pages publiques
   `/cloves`, espace participant `/cloves/espace`, admin `/admin/cloves`. Réutilise la passerelle de
   paiement, les codes par email (`emettreCode` / `validerCode`), les emails (`notifications.ts`), pg-boss.
   *Pour :* tout au même endroit, mêmes outils, même admin. *Contre :* le site grossit.
2. **CLOVES comme une « sortie » enrichie** (table `evenements` + champs) : moins de tables, mais les
   sorties n'ont ni profils, ni sélection, ni messagerie ; le mélange compliquerait les deux.
3. **Application séparée** (autre dépôt / sous-domaine) : isolation forte, mais double tout
   (paiement, emails, admin, déploiement) pour une équipe réduite.

L'utilisatrice a validé la conception proposée, qui correspond à l'approche 1.

## 5. Décisions de conception

*Ce qu'elle a validé :* page publique, inscription avec âge, genre (« qui je souhaite rencontrer » remplacé ensuite par une édition homme ↔ femme, 20 / 20),
intérêts et présentation ; validation admin puis paiement ; identifiant `CLV-…` tiré au hasard ;
espace à 4 onglets (Accueil, Profils, Matchs, Final) ; profils compatibles dans les deux sens ;
messagerie seulement entre personnes ayant matché, avec « Signaler » ; choix final unique ; duo si
choix final réciproque ; calendrier réglé dans l'admin ; admin sans accès aux préférences (compteurs
et messages signalés seulement) ; cadeaux plus tard.

Les points marqués **[choix du concepteur]** ont été tranchés en rédigeant ; ils peuvent être corrigés.

### 5.1 Éditions

Une édition a :
- titre (« Édition février 2027 »), accroche (« Là où les belles histoires commencent. »),
  description, image de l'affiche (stockée en base, comme les images d'événements) ;
- date et heure du rendez-vous, heure de fin, lieu (affiché aux participants confirmés seulement)
  **[choix du concepteur]** ;
- nombre de places **par genre** (20 femmes, 20 hommes : 40 au total), âge minimum / maximum (25 / 45) ;
- **prix membre** et **prix non-membre** (FCFA) ;
- règlement (texte rédigé dans l'admin, affiché à l'inscription) ;
- nombre maximum de sélections par participant (par défaut 5) **[choix du concepteur]** — rend chaque
  choix significatif ;
- calendrier :
  - `inscriptions_fermees_le` (fin des inscriptions),
  - `selection_ouverte_le` → `matchs_reveles_le` (période de sélection ; les sélections sont figées
    ensuite),
  - échanges : de `matchs_reveles_le` jusqu'au rendez-vous,
  - choix final : de `choix_final_ouvert_le` à `choix_final_ferme_le` (par défaut 7 jours avant le
    rendez-vous) ;
- statut : brouillon / publiée / archivée. Une seule édition publiée à la fois **[choix du concepteur]**
  (la page `/cloves` montre celle-là).

La **phase en cours** se calcule à partir des dates (côté serveur, `now()` de PostgreSQL) :
inscriptions → sélection → échanges → choix final → (échanges jusqu'au) rendez-vous → terminée.

### 5.2 Participants et inscription

Page `/cloves/inscription` (bouton « Tenter l'expérience »).
- **Membre connecté** : nom, email, téléphone repris de sa fiche ; tarif membre.
- **Non-membre** : prénom, nom, email, téléphone WhatsApp. Si l'email ou le téléphone correspond à un
  membre, on lui demande de se connecter à son espace membre (même règle que les sorties).
- Pour tous : **date de naissance** (âge contrôlé à la date du rendez-vous, entre min et max), **genre**
  (homme / femme). **Décidé par l'utilisatrice : l'édition est homme ↔ femme** — pas de champ « je souhaite
  rencontrer » ; une femme rencontre des hommes et inversement. **Centres d'intérêt** (3 à 5 parmi une liste fixe : nature, voyages,
  culture, musique, gastronomie, sport, danse, cinéma, lecture, entrepreneuriat, spiritualité, mode…)
  **[choix du concepteur]**, **présentation** (300 caractères max), acceptation du **règlement**.
- Une seule inscription active par personne et par édition (email et téléphone).
- **Dates de la première édition : non fixées** au moment de la rédaction ; elles se règlent dans l'admin.
  La construction suit l'ordre des phases (section 8) pour que chaque partie soit en ligne avant d'être utilisée.
- La présentation est **contrôlée** : refus si elle contient un numéro de téléphone, un email, un lien
  ou un @pseudo (voir 5.7).
- Email « Inscription reçue ».

Statuts d'un participant : `en_attente` (à valider) → `refuse` ou `valide` (à payer) → `confirme`
(payé, identifiant attribué) ; `exclu` (après signalement) ; `annule`.

### 5.3 Validation et paiement

- L'admin voit les inscriptions en attente (identité réelle, âge, genre, présentation) et
  **valide** ou **refuse** (motif facultatif). Compteurs par genre pour équilibrer l'édition.
- Validé → email « Ton profil est validé » avec le bouton « Régler ma participation », qui mène à l'espace.
- Paiement Mobile Money dans l'espace, au **tarif membre ou non-membre** selon le profil.
  - Table de paiements à part, préfixe de référence **`CLANS-CLV-`** ; nouvelle branche dans le webhook
    et dans la relecture automatique pg-boss.
  - Confirmation **idempotente** (comme `confirmerPaiementSortie`) ; verrou sur l'édition. **Décidé par
    l'utilisatrice : « complet » par genre (20 / 20)** : si les places payées (et les paiements en cours de
    moins de 15 min) atteignent le maximum du genre, le paiement est refusé avant d'être lancé
    (« Complet pour les hommes / les femmes ») ; un paiement reçu malgré tout est signalé à rembourser.
    La page publique affiche les places restantes par genre.
  - À la confirmation : statut `confirme`, **identifiant `CLV-NNN`** tiré au hasard parmi les numéros
    libres de l'édition (001 à 999), email « Participation confirmée » (avec l'identifiant),
    événement Meta `Purchase` (API Conversions existante).
- Refus → email « Ton inscription n'a pas été retenue » (motif s'il est renseigné).

### 5.4 Accès à l'espace participant

Espace unique **`/cloves/espace`** pour tous **[choix du concepteur]** :
- un **membre** connecté à son espace y accède directement (lien depuis Bon plan) ;
- un **non-membre** se connecte avec son **email + code à 6 chiffres** (`emettreCode("cloves:"+email)`,
  mêmes limites anti-abus), qui ouvre une **session CLOVES** (nouvelle table de sessions, cookie
  `clans_cloves` limité au chemin `/cloves`, 30 jours) — même modèle que les sessions admin.

L'en-tête de l'espace reprend la maquette : bandeau vert « CLOVES · Mon aventure personnelle », lien
retour (Bon plan pour un membre, accueil sinon), statut (« Participation confirmée »), identifiant
`CLV-…` en haut à droite. Onglets : **Accueil, Profils, Matchs, Final**.

### 5.5 Onglets

**Accueil** — « Bienvenue dans l'aventure » : progression (inscription validée, paiement, profil anonyme
créé, sélection des profils, révélation des matchs, échanges, choix final, rendez-vous), avec la phase en
cours et ses dates ; le bouton de paiement tant que la place n'est pas réglée.

**Profils** (phase sélection) — les profils **de l'autre genre**, confirmés, non exclus. Chaque carte : identifiant, âge, intérêts,
présentation. Bouton cœur pour sélectionner / retirer, compteur « 3 / 5 sélections ». Ordre des profils
mélangé de façon stable par participant **[choix du concepteur]** (pas d'avantage à être en tête).
Après `matchs_reveles_le`, les sélections sont figées (lecture seule).

**Matchs** (à partir de `matchs_reveles_le`) — la liste des **choix réciproques** : identifiant, âge,
intérêts, « Affinité réciproque », accès à la **conversation**. Personne ne voit qui l'a choisi sans
réciprocité. Aucun match → message bienveillant.

**Conversation** — messages texte (1 000 caractères max), seulement entre deux personnes ayant matché,
pendant la phase d'échanges (jusqu'au rendez-vous). Rafraîchissement toutes les 10 s quand la page est
ouverte **[choix du concepteur : pas de temps réel]**. Bouton **Signaler** (motif) par message ou
conversation. Les coordonnées sont masquées automatiquement (5.7).

**Final** (phase choix final) — choisir **une seule** personne parmi ses matchs (modifiable jusqu'à
`choix_final_ferme_le`). Après la fermeture : « Vous vous êtes choisis mutuellement » (duo) ou un
message bienveillant ; tous les participants confirmés viennent au rendez-vous. Les identités ne sont
**pas** révélées en ligne : la rencontre se fait au rendez-vous **[choix du concepteur]**.

### 5.6 Matching

- **Sélection** = « je choisis ce profil » (table de sélections, unique par paire orientée, limitée au
  maximum de l'édition, seulement pendant la phase sélection, seulement vers un profil compatible).
- **Match** = sélection réciproque entre deux participants confirmés non exclus. Calculé à la lecture
  (pas de table de matchs) **[choix du concepteur]**, donc impossible à « fabriquer ».
- **Duo** = choix final réciproque.
- Aucune action admin ne crée, modifie ou supprime une sélection, un match ou un choix final. Exclure un
  participant le retire des profils et des matchs des autres (effet de bord de sa sortie, pas une
  modification d'affinité).

### 5.7 Anonymat et sécurité

- L'identité réelle (nom, email, téléphone, numéro membre) n'est jamais envoyée au navigateur d'un autre
  participant : les pages participant ne lisent que des **vues anonymisées** (identifiant, âge, intérêts,
  présentation).
- **Masquage des coordonnées** dans la présentation (refus à l'inscription) et dans les messages (remplacé
  par « [coordonnée masquée] ») : numéros de téléphone (8 chiffres et plus, espaces ou tirets compris),
  emails, liens (`http`, `www.`, domaines), `@pseudos`, mots « whatsapp / insta / snap / facebook / tiktok »
  suivis d'un identifiant **[choix du concepteur]**.
- Toutes les actions de l'espace (sélection, message, choix final, paiement) revérifient côté serveur la
  session, le statut, la phase, la compatibilité et le match.
- Signalement → visible par l'admin ; l'admin peut **exclure** un participant (motif) ; ses sessions
  CLOVES sont fermées ; remboursement éventuel à la main.

### 5.8 Administration CLOVES (`/admin/cloves`)

Entrée « CLOVES » dans le menu admin. Sélecteur d'édition en haut. Rubriques (maquette) :
- **Tableau de bord** : inscriptions (payées / places, et par genre : femmes x / 20, hommes y / 20), profils
  validés, en attente, **matchs générés (compteur seulement)**, barre de remplissage.
- **Gestion des éditions** : création, modification, publication, calendrier, tarifs, règlement, image.
- **Inscriptions et validations** : liste filtrable (statut, genre), fiche, valider / refuser / annuler.
- **Gestion des paiements** : liste des paiements CLOVES (statut, montant, tarif membre / non-membre),
  paiements à rembourser signalés.
- **Profils et préférences** : statistiques agrégées (âges, intérêts, genres) — **jamais les sélections**.
- **Matching et sélections** : compteurs seulement (sélections faites, matchs, participants sans match) et
  la mention « le matching est automatique ».
- **Messagerie et signalements** : uniquement les messages **signalés** (contenu, identifiants anonymes,
  motif) ; action « exclure ». L'admin ne lit pas les autres conversations.
- **Cadeaux et attentions** : « Bientôt disponible, avec la boutik clan ».
- **Choix finaux et rendez-vous** : après la fermeture du choix final, la liste des **duos** avec les
  identités réelles (nécessaire pour organiser le rendez-vous), et la liste des participants confirmés
  (pour l'accueil le jour J).
- **Paramètres CLOVES** : liste des centres d'intérêt, textes des emails si besoin plus tard
  **[choix du concepteur : liste d'intérêts dans le code au départ ; la rubrique peut rester minimale]**.

Droits : admin et super admin (même règle que le reste de l'admin, hors Administrateurs / Réglages).

### 5.9 Emails et notifications

Inscription reçue · profil validé (payer) · inscription non retenue · participation confirmée (avec
`CLV-…`) · ouverture de la sélection · matchs révélés · nouveau message (au plus un email par conversation
et par 6 h **[choix du concepteur]**) · ouverture du choix final · résultat du choix final · rappel la
veille du rendez-vous (lieu et heure). Les emails liés aux phases partent une seule fois par édition, via
une tâche pg-boss périodique (toutes les 15 min) qui note ce qui a été envoyé **[choix du concepteur]**.

### 5.10 Page publique `/cloves`

Reprend l'affiche : image de l'édition, « Une expérience signée CLANS », CLOVES, accroche, date et heure,
« 40 participants. Des inconnus. Des affinités. Et peut-être le début d'une belle histoire. », bouton
« Tenter l'expérience », « De 25 à 45 ans · Sur validation du profil », les **deux tarifs**, « Comment
fonctionne CLOVES ? » (Découvrir · Se choisir · Se rencontrer), places restantes, et un lien « J'ai déjà
un espace CLOVES » vers la connexion. Charte sombre et or comme l'affiche. Lien depuis Bon plan (membres)
et une entrée sur l'accueil du site **[choix du concepteur : carte dans « Nos plans »]**.

### 5.11 Règles précisées après relecture **[choix du concepteur, tous corrigeables]**

**Calendrier et paiement**
- Inscriptions jusqu'à `inscriptions_fermees_le`. Validation et **lancement d'un paiement** possibles
  jusqu'à `selection_ouverte_le` (exclu). Un paiement lancé avant cette limite et confirmé après
  (webhook tardif, relecture) est **accepté** : le profil apparaît en cours de sélection.
- À `selection_ouverte_le`, la tâche périodique passe les inscriptions `en_attente` et `valide`
  (non payées) en `annule`, avec un email. Aucune place n'est revendue après l'ouverture de la sélection.
- Dans l'admin, une date **déjà passée** ne peut plus être modifiée ; les dates futures peuvent l'être tant
  que l'ordre des phases est respecté. Le rendez-vous ne peut être reporté qu'avant `selection_ouverte_le`
  (le contrôle d'âge déjà fait reste acquis).

**Tarif et accès**
- Le tarif est calculé **au lancement du paiement** : si l'email ou le téléphone du participant
  correspond à ce moment à un membre actif, tarif membre et rattachement à sa fiche (`membre_id`).
- L'espace CLOVES accepte toujours la connexion **par code email** pour tout participant (membre ou non,
  y compris un membre suspendu) ; un membre connecté y entre aussi par sa session membre.
- Un email appartenant à un **compte administrateur** ne peut pas s'inscrire (l'admin voit les fiches à la
  validation : sa participation romprait l'anonymat des autres).

**Ce que l'admin voit (cloisonnement)**
- Avant la fermeture du choix final, l'admin ne voit **jamais** la correspondance `CLV-…` ↔ identité :
  les rubriques Inscriptions et Paiements montrent l'identité sans `CLV` ; la rubrique Signalements montre
  les `CLV` sans identité, et l'exclusion se fait depuis le signalement (par `CLV`).
- La correspondance n'apparaît que dans « Choix finaux et rendez-vous » après `choix_final_ferme_le`
  (organisation du jour J) et pour un paiement **à rembourser**.
- La confirmation CLOVES d'un membre n'est **pas** déposée dans sa boîte de messages CLANS (lisible par
  l'admin sur sa fiche) : email seulement.
- L'interdiction porte sur les **outils de l'admin** (aucun écran ni requête ne lit sélections, choix ou
  conversations non signalées) ; pas de chiffrement en base. Le règlement le dit ainsi.

**Messagerie, blocage, signalement**
- Un participant peut **bloquer** un match : la conversation se ferme pour les deux et ce match disparaît
  des options du choix final des deux. « Signaler » propose de bloquer en même temps.
- L'admin voit **seulement les messages signalés** (le message désigné et, pour contexte, les 5 messages
  précédents de la même conversation).
- Seul le texte **masqué** est conservé ; on compte par participant les masquages déclenchés (visible
  avec les signalements, pour repérer les tentatives répétées).
- Le masquage couvre aussi les numéros membre (`CLANS-` suivi de chiffres) et, dans la présentation et les
  messages, le **prénom et le nom de l'expéditeur**.
- Exclusion : les conversations de l'exclu passent en lecture seule pour l'autre (« Ce participant a quitté
  l'expérience »). Les exclusions sont gardées (email, téléphone, motif) et **signalées à l'admin** lors
  d'une inscription à une édition suivante.

**Choix final**
- À `choix_final_ferme_le`, les duos sont **figés** (table de résultats) : une exclusion ou un blocage
  ultérieur ne change pas l'affichage automatiquement ; l'admin gère ces cas à la main.

**Après le rendez-vous, conservation**
- L'espace reste consultable en lecture seule **30 jours** après le rendez-vous.
- **90 jours** après le rendez-vous, une tâche supprime messages, sélections, choix finaux, présentations,
  dates de naissance et préférences ; on garde l'identité, le statut, les paiements (comptabilité), les
  exclusions et des statistiques agrégées de l'édition. Le règlement l'indique.
- Une inscription refusée ou annulée est purgée de la même façon.

**Mesure d'audience**
- Pixel Meta et Google Tag Manager **désactivés** sur l'espace participant et la connexion CLOVES
  (`estPageSuivie`), actifs sur la page publique `/cloves`.
- Événement `Purchase` CLOVES envoyé à Meta avec un **libellé neutre** (« Expérience CLANS ») et
  seulement l'identifiant externe haché (pas d'email, téléphone ni nom).

**Maquettes**
- Les captures partagées le 25 décembre 2026 (tableau de bord admin d'édition, onglets Accueil / Profils /
  Matchs de l'espace, affiche et page publique) sont la référence visuelle ; à déposer dans
  `maquettes/cloves/`.

## 6. Données (aperçu)

Nouvelles tables (migration 0017 et suivantes) : `cloves_editions`, `cloves_participants`,
`cloves_paiements`, `cloves_selections`, `cloves_messages` (+ signalements), `cloves_choix_finaux`,
`cloves_sessions`, image d'édition (comme `images_evenements`), suivi des notifications de phase.
Le schéma exact est laissé au constructeur dans ce cadre.

## 7. Tests attendus

Tests de domaine Vitest + PGlite : éligibilité (âge à la date du rendez-vous, doublons, membre déguisé en
non-membre), tarif membre / non-membre, confirmation de paiement idempotente et attribution d'identifiant
unique, complet, compatibilité, limite et phase de sélection, matchs réciproques et non-visibilité des
sélections unilatérales, permission de messagerie, masquage des coordonnées, choix final et duos,
exclusion, routes de paiement et webhook (préfixe `CLANS-CLV-`), absence d'identité réelle dans les
données envoyées aux pages participant.

## 8. Laissé au constructeur

Noms exacts des tables et colonnes, découpage des composants, textes des emails dans l'esprit CLANS
(tutoiement), détails visuels dans la charte et les maquettes, ordre d'implémentation (par phases livrables :
1. éditions + page publique + inscription + admin validation ; 2. paiement + identifiant + espace ;
3. profils + sélection + matchs ; 4. messagerie + signalements ; 5. choix final + rendez-vous + emails de phase).
