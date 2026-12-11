<p align="center"><img src="design/logo/final/app-icon-512.png" width="128" alt="Icône SlashCode"></p>

# SlashCode

Organisateur de sessions [Claude Code](https://claude.com/claude-code) pour Mac Apple Silicon, habillé de la tête aux pieds en Windows XP (Luna).

Quand on jongle avec cinq ou six projets et plusieurs sessions Claude dans chacun, les fenêtres de terminal se perdent. SlashCode range tout par **dossier de travail** : chaque projet garde ses sessions (de vrais terminaux), ses tâches, ses notes et l'historique de ses conversations Claude, et l'app prévient quand une session a besoin de toi.

![Poste de travail](docs/captures/accueil.png)

## Ce qu'il fait

- **Projets rangés par groupes** repliables (Clients, Produits, Perso…), favoris, couleurs, archives. Glisser un projet d'un groupe à l'autre le déplace ; glisser un dossier du Finder sur un groupe crée un projet.
- **Import en un clic** : au premier lancement, SlashCode liste tous les dossiers où Claude Code a déjà servi (`~/.claude/projects`).
- **Sessions = vrais terminaux** (xterm.js + node-pty) qui lancent `claude` : toutes les fonctions du CLI restent disponibles. Les onglets survivent au changement de projet, et après un redémarrage « Tout reprendre » relance chaque conversation (`claude --resume`).
- **Chemins de fichiers cliquables** dans les conversations : un clic ouvre le fichier (une image dans Aperçu, un dossier dans le Finder), `⌘`-clic l'affiche dans le Finder. Cela marche avec les chemins absolus, `~/…` et `file://`, avec ou sans espaces, même coupés sur deux lignes. Seuls les fichiers qui existent deviennent des liens, et un fichier qui lancerait un programme (`.app`, script…) est seulement montré dans le Finder.
- **Choix du modèle en un clic** (Fable, Opus, Sonnet, Haiku), modèle et mode d'autorisation par défaut propres à chaque projet.
- **Écran partagé** : 1, 2, 3 ou 4 sessions du projet à l'écran (`⌥⌘1` … `⌥⌘4` ou les boutons de disposition). Chaque volet est une petite fenêtre avec sa barre de titre ; un clic lui donne le focus, et un onglet masqué choisi prend la place du volet actif.
- **Dictée** (`⌘D` ou le bouton micro) : tu parles, le texte s'affiche en direct, `↩` l'envoie à Claude, `⌘D` l'insère sans l'envoyer, et on peut le corriger avant. Reconnaissance vocale d'Apple sur le Mac (SpeechAnalyzer de macOS 26, sans Siri ni connexion), en français par défaut.
- **Mode sombre** façon Royale Noir, le thème noir de XP (Affichage > Mode sombre, ou Paramètres > Apparence : clair, sombre ou comme macOS). La console suit : noire en Royale Noir, claire en Luna (un thème fixe reste possible dans Paramètres > Console).
- **Slashy, l'assistant de bureau** : un dossier jaune animé, en bas à droite, qu'on peut déplacer. Un clic ouvre sa bulle : on lui parle comme à Claude (« répartis les tâches de ce projet », « qu'est-ce qui attend une réponse ? »). Il confie les tâches à de nouvelles sessions Claude, en onglets, sans changer l'écran, puis suit leur travail : quand une session finit son tour, il lit sa réponse, coche la tâche et lance la suivante si on le lui a demandé. Il reprend aussi une session interrompue. Les demandes d'autorisation restent pour toi : il les signale.
- **Tâches** par projet : le bouton ▶ lance une tâche comme premier message d'une nouvelle session, ➤ l'écrit dans la session active.
- **Notes** par projet, enregistrées automatiquement, envoyables à la session active.
- **Historique** des conversations Claude du dossier, reprise en un clic.
- **GitHub** sans quitter l'app : un onglet GitHub (pour les dossiers reliés à un dépôt GitHub) liste les pull requests ouvertes avec leurs checks et l'état de la revue, et les derniers workflows GitHub Actions. Un run se déplie pour montrer ses jobs et les étapes en échec. Le bouton ➤ envoie à Claude la fin du log d'un run en échec, ou les commentaires de revue d'une PR (ou lui demande de la relire) : c'est tapé dans la session active, ou une nouvelle session démarre dessus. On peut aussi relancer les jobs en échec. Une pastille dans la barre latérale montre l'état de la CI, et une bulle prévient quand un run se termine. Tout passe par le client `gh` déjà connecté (`brew install gh`, puis `gh auth login`), sans jeton à saisir.
- **Notifications** quand Claude demande une autorisation ou a fini son tour : notification macOS, bulle XP, bouton de la barre des tâches qui clignote, badge du Dock, et en option sur iPhone.
- **Accès à distance par Tailscale** : depuis l'iPhone, une page légère liste les sessions, montre leur écran, répond aux demandes d'autorisation et lance de nouvelles sessions ; avec ntfy, la notification porte les boutons Autoriser et Refuser. Depuis un autre Mac, SlashCode en « mode client » affiche les sessions du Mac principal comme si on y était, sans partage d'écran.
- **Peu de clics** : double-clic sur un projet pour lancer Claude, `⌘K` pour aller n'importe où, `⌘⇧A` pour sauter à la prochaine session qui attend.

![Vue projet](docs/captures/projet.png)

## Installation

Prérequis : macOS sur Apple Silicon, Node.js 22 ou plus, et le CLI [Claude Code](https://docs.claude.com/en/docs/claude-code) installé (`claude` dans le PATH).

```sh
git clone https://github.com/ArchSeraphin/slashcode.git
cd slashcode
npm install
npm run dist                                                # construit dist/mac-arm64/SlashCode.app
codesign --force --deep -s - dist/mac-arm64/SlashCode.app   # signature locale
cp -R dist/mac-arm64/SlashCode.app /Applications/
```

Avec npm 11, les scripts d'installation sont bloqués par défaut : `package.json` autorise déjà ceux d'`electron` et de `node-pty`. node-pty utilise ses binaires précompilés (N-API), aucune compilation native n'est nécessaire.

Pour développer : `npm run dev` (rechargement à chaud) et `npm run typecheck`.

## Raccourcis

| Raccourci | Action |
|---|---|
| `⌘K` | Exécuter… : aller à un projet ou une session (`⌘↩` ouvre et lance une session) |
| `⌘T` | Nouvelle session dans le projet ouvert |
| `⌘W` | Fermer la session active |
| `⌘⇧A` | Prochaine session qui attend |
| `⌘⇧[` / `⌘⇧]` | Session précédente / suivante |
| `⌘1` … `⌘9` | N-ième onglet du projet |
| `⌘J` | Afficher ou masquer Tâches & notes |
| `⇧↩` | Nouvelle ligne dans le prompt Claude |
| `⌥⌘1` … `⌥⌘4` | Afficher 1, 2, 3 ou 4 sessions à l'écran |
| `⌘D` | Dicter un prompt (`⌘D` à nouveau pour l'insérer) |

## Comment marchent les notifications

À chaque session, SlashCode passe à `claude` des hooks via `--settings` (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Notification`, `Stop`). Chaque hook envoie un petit `curl` vers un serveur local de l'app, protégé par un jeton aléatoire. Ta configuration Claude n'est jamais modifiée.

Le contenu dit ce qui se passe : pour une autorisation, l'outil et la commande ou le fichier visé ; pour une fin de tour, le début de la réponse de Claude, le modèle et la durée.

Fermer la fenêtre avec des sessions en cours propose de les garder en arrière-plan : les notifications continuent d'arriver.

## Comment marche Slashy

Slashy est une session Claude Code à part (`claude -p` en stream-json, Sonnet par défaut, réglable dans Paramètres > Assistant), lancée à la première question dans `~/Library/Application Support/SlashCode/assistant`. Elle n'a aucun outil de fichiers, ni les hooks ou plugins de ta configuration : seulement ceux de SlashCode, servis en MCP par le serveur local de l'app (protégé par le même jeton). Ces outils lisent les projets, tâches et sessions, lancent ou reprennent une session, lui écrivent, ajoutent ou cochent des tâches. Une conversation dure le temps d'un lancement de l'app (bouton ↻ pour repartir de zéro).

Une session lancée par Slashy valide toute seule l'écran « faire confiance à ce dossier ? » de Claude, puisque c'est un dossier que tu as ajouté comme projet. Chaque fois qu'elle finit son tour ou s'arrête, SlashCode prévient Slashy, ce qui lui coûte un tour de conversation.

## Comment marche l'onglet GitHub

SlashCode lit le remote GitHub du dossier (`git remote -v`) puis interroge GitHub avec `gh pr list` et `gh run list`. Seuls les projets en cours d'usage sont suivis : celui qui est à l'écran (toutes les minutes, toutes les 10 s pendant un run) et ceux qui ont une session ouverte (toutes les 3 min, toutes les 20 s pendant un run). On reste très loin du quota de l'API GitHub. La bulle de fin de run se coupe dans Paramètres > Notifications.

## Dictée

Le module `src/native/dictate.swift` est compilé par `npm run build` (il faut les outils Xcode, `swiftc`) en un petit bundle `SlashCodeDictee.app`, lancé par SlashCode le temps d'une dictée. Il se déclare responsable de ses propres autorisations : à la première dictée, macOS demande l'accès au micro (et, avant macOS 26, à la reconnaissance vocale) pour « SlashCode Dictée ». Sur macOS 26 et plus, le modèle de langue est téléchargé une seule fois, puis tout se passe sur le Mac. La langue se règle dans Paramètres > Dictée.

### Sur l'iPhone

Deux services au choix dans Paramètres > Sur l'iPhone :

- **[Bark](https://apps.apple.com/app/id1403753865)** (recommandé) : icône SlashCode sur chaque notification, regroupement par projet, demandes d'autorisation « urgentes » qui passent le mode Concentration. Le serveur officiel `https://api.day.app` fonctionne directement ; pour plus de confidentialité, héberge le tien avec [`deploy/bark/docker-compose.yml`](deploy/bark/docker-compose.yml) derrière un proxy HTTPS. Colle ensuite l'adresse donnée par l'app Bark dans « Clé de l'appareil ».
- **[ntfy](https://ntfy.sh)** : sans compte, mais pas d'icône personnalisée sur iPhone.

Par défaut, l'iPhone n'est prévenu que si tu n'es pas devant le Mac (écran verrouillé ou aucune activité depuis 2 minutes).

## Accès à distance

Paramètres > Accès à distance > « Piloter ce Mac depuis l'iPhone ou un autre Mac ». SlashCode ouvre alors un petit serveur (port 7474 par défaut) qui ne répond qu'aux appareils de ton réseau [Tailscale](https://tailscale.com) et à la machine elle-même : tout autre appareil reçoit un refus. Chaque appareil doit en plus présenter la clé de connexion (un cookie posé par le lien de connexion). « Nouvelle clé » déconnecte tout le monde.

- **iPhone** : « Envoyer le lien sur l'iPhone » envoie une notification ; la toucher ouvre la page SlashCode (à ajouter à l'écran d'accueil). Elle liste les sessions, affiche l'écran de chacune en texte, répond aux autorisations (Autoriser, Toujours, Refuser), envoie un message ou une touche (Échap, flèches, 1/2/3) et lance une session sur un projet. Tant qu'une session y est affichée, Claude se met en page à la largeur de l'iPhone ; le Mac reprend la sienne dès qu'on y tape, ou 15 s après le départ de l'iPhone (bouton ↔ pour garder la largeur du Mac). Si le Mac ne répond plus, la page le dit et se reconnecte seule.
- **Boutons sur l'écran verrouillé** : avec ntfy comme service, chaque demande d'autorisation porte les boutons Autoriser et Refuser (appui long sur la notification). Ils appellent le Mac par Tailscale avec une adresse à usage unique, valable pour cette demande-là : la clé de connexion ne passe jamais par le serveur de notifications, et un bouton resté dans le centre de notifications ne peut pas répondre à une question suivante.
- **Autre Mac** : « Copier le lien pour un autre Mac », puis sur l'autre Mac, Paramètres > Accès à distance > « Piloter un autre Mac ». SlashCode y redémarre en mode client : la fenêtre est celle du Mac principal, servie par lui, les terminaux arrivent en texte par WebSocket (quelques Ko/s), la dictée et les notifications macOS restent sur le Mac où tu es. Menu SlashCode > « Revenir en mode local » pour en sortir.

Pour du HTTPS, active les certificats dans la console Tailscale, lance `tailscale serve --bg --https=8443 http://127.0.0.1:7474` sur le Mac principal et colle l'adresse `https://…:8443` dans le champ Adresse.

## Pile technique

Electron, React, xterm.js, node-pty, electron-vite. Thème Luna écrit à la main (aucun élément graphique Microsoft) ; icônes dessinées en SVG. Les données sont dans `~/Library/Application Support/SlashCode/slashcode-data.json`. `SLASHCODE_USERDATA=/un/dossier` lance l'app sur un autre jeu de données (tests).

## Logo

Piste « Dossier-slash » : le dossier jaune de l'époque, la commande `/` taillée dedans. Sources dans [`design/logo/final/`](design/logo/final) : icône d'app, coupe petite taille (16–32 px), versions noire, blanche et monochrome, icônes de notification.

## Licence

SlashCode est publié sous [PolyForm Noncommercial 1.0.0](LICENSE.md) :

- **Autorisé gratuitement** : usage personnel, études, recherche, associations, organismes publics ; lire, modifier et partager le code, à condition de garder la licence et la mention de copyright.
- **Interdit sans accord** : tout usage commercial (utilisation dans une entreprise à but lucratif, revente, intégration dans un produit ou un service payant).

**Usage commercial : licence sur demande.** Ouvre une [issue](https://github.com/ArchSeraphin/slashcode/issues) ou contacte [@ArchSeraphin](https://github.com/ArchSeraphin) sur GitHub.

Les dépendances (Electron, React, xterm.js, node-pty…) gardent leurs propres licences, MIT pour la plupart.

SlashCode n'est affilié ni à Anthropic ni à Microsoft. Windows XP est une marque de Microsoft.
