<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me : un Agent IA qui travaille vraiment sur votre ordinateur" width="880" />
</p>

<p align="center">
  StablEdge Me est un assistant IA qui tourne sur votre ordinateur. Connectez vos propres modèles et demandez-lui de modifier du code, de lancer des tests, de piloter le navigateur ou de ranger des fichiers Word, Excel et PowerPoint ; les grosses tâches peuvent être réparties entre des sous-Agent qui travaillent en parallèle.<br/>
  Aucun compte StablEdge à créer : les requêtes de modèle partent directement de votre ordinateur vers le fournisseur ou le modèle local que vous choisissez.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <b>Français</b> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="Fenêtre principale de StablEdge Me" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>Site web</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>Télécharger</b></a> ·
  <a href="#get-started-in-three-steps">Commencer</a> ·
  <a href="#how-it-works">Comment ça marche</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="CONTRIBUTING.md">Contribuer</a>
</p>

## Pourquoi StablEdge Me

**Vos modèles, votre ordinateur.**
Connectez OpenAI, Anthropic, DeepSeek, Qwen, Kimi et d'autres fournisseurs, toute API compatible OpenAI ou Anthropic, ou des modèles locaux via Ollama, vLLM et LM Studio. Le cœur de modèle démarre comme un processus local avec l'application, et les requêtes partent directement vers le fournisseur. Les API Key sont stockées par défaut dans le gestionnaire d'identifiants du système, sans jamais entrer dans le contexte du modèle ; de plus, une API Key n'est envoyée qu'à l'adresse à laquelle vous l'avez enregistrée, et si l'adresse change, vous devez donner votre accord.

**Écrire du code, comme avec une équipe d'ingénieurs.**
L'Agent lit d'abord tout le dépôt avant d'agir : il modifie le code, lance les builds et les tests, lit les erreurs et continue de corriger jusqu'à ce que tout passe. Éditeur de code et terminal intégrés ; commits Git, branches et résolution de conflits sont aussi gérés ; chaque conversation peut ouvrir son propre worktree sans toucher à vos modifications en cours. Si GitHub Actions ou GitLab CI tombe, il lit les journaux d'échec, corrige et relance. Il peut aussi travailler en SSH sur des serveurs distants. Placez un fichier de règles dans le projet et il écrira du code selon les conventions de votre équipe.

**Pas que du code.**
Fichiers, navigateur, Word, Excel et PowerPoint se modifient aussi directement. Chaque modification est enregistrée par conversation et peut être annulée entièrement ou en partie. Les actions à risque vous demandent d'abord confirmation.

**Un Agent, toute une équipe.**
Une grosse tâche peut être répartie entre des sous-Agent qui travaillent en parallèle : ceux chargés de la recherche lisent seulement et rédigent des rapports ; ceux chargés de l'exécution modifient le code sur leurs propres branches git, sans s'écraser mutuellement, et après relecture le tout est fusionné dans votre espace de travail.

**Il s'étend lui-même.**
Prend en charge Skill, plugins et serveurs MCP. L'Agent peut vous écrire un nouveau plugin ou un nouveau Skill. Les modifications de code ne sont chargées qu'après votre confirmation, et vous pouvez revenir à la version précédente à tout moment.

**Il retient et retrouve tout.**
Une base de connaissances locale indexe vos documents sans les envoyer. La mémoire à long terme retient vos préférences et les conventions de vos projets. Les conversations sont entièrement consultables par recherche et peuvent aussi s'exécuter automatiquement à heure fixe.

**Utilisable même loin de votre ordinateur.**
Pilotez l'ordinateur de la maison à distance via des canaux IM.

**Ce que vous dépensez, en un coup d'œil.**
Tokens et coûts par jour, par modèle et par conversation. Vous pouvez saisir les tarifs vous-même, ou demander à l'Agent de les remplir d'après la grille tarifaire officielle.

## Démonstrations

**Premier démarrage : connecter un modèle et discuter tout de suite**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Connexion d'un modèle au premier démarrage" width="880" /></p>

**Les sous-Agent ouvrent chacun leur branche et modifient le code en parallèle, puis fusion après relecture**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Des sous-Agent modifient le code en parallèle" width="880" /></p>

**Résumer les PDF de factures en un Excel en une phrase**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Factures résumées dans Excel" width="880" /></p>

**Ouvrir le mode de création de plugins : l'Agent s'écrit un plugin, chargé seulement après votre accord**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="L'Agent écrit un plugin" width="880" /></p>

**L'Agent ouvre un navigateur pour chercher des informations à votre place**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="L'Agent utilise un navigateur" width="880" /></p>

## En images

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="Sous-Agent en parallèle" /> **Sous-Agent en parallèle** : chacun sa branche, fusion après relecture | <img src="docs/images/agent-office-en.png" alt="L'Agent modifie Excel" /> **Modifier des documents Office** : directement dans le tableau, chaque cellule visible |
| <img src="docs/images/providers-en.png" alt="Modèles et fournisseurs" /> **Modèles et fournisseurs** : assistant de connexion, API Key dans le trousseau | <img src="docs/images/usage-en.png" alt="Consommation et coûts" /> **Consommation et coûts** : par jour, modèle et conversation |

## Vue des fonctionnalités

**Agent**

- Plusieurs conversations et espaces de travail par projet ; les conversations peuvent s'envoyer des messages pour collaborer
- Sous-Agent : rôles recherche, requête rapide et modification concrète du code, en parallèle en arrière-plan, résultats renvoyés automatiquement
- Tâches planifiées : lancer automatiquement un tour de conversation à l'heure prévue
- Mémoire à long terme : préférences personnelles, conventions de projet et expérience rangées par niveaux

**Écrire du code**

- Lire tout le dépôt, modifier le code, lancer builds et tests, lire les erreurs et continuer à corriger
- Éditeur de code et terminal intégrés (PowerShell, CMD, bash), tâches longues en arrière-plan avec notification à la fin
- Git : commits, branches, résolution des conflits ; chaque conversation peut ouvrir un worktree indépendant
- Les sous-Agent modifient chacun sur une branche indépendante ; relisez le diff puis fusionnez dans l'espace de travail
- CI : consulter l'état et les journaux d'échec de GitHub Actions et GitLab CI, relancer après correction
- Projets distants en SSH : lire et écrire des fichiers, exécuter des commandes sur le serveur
- Fichier de règles du projet : écrire du code selon vos conventions ; les secrets des commandes passent par des variables d'environnement et n'entrent jamais dans la conversation

**Travailler sur l'ordinateur**

- Fichiers : lire, écrire, rechercher, modifications annulables
- Navigateur : l'Agent a son propre navigateur en arrière-plan et peut aussi piloter la page que vous consultez
- Office : lire et écrire directement Word, Excel et PowerPoint, avec instantanés de version

**Modèles**

- Local : Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Cloud : OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, et toute API compatible OpenAI ou Anthropic (y compris les passerelles comme New API)

- Statistiques de consommation et de coûts, avec tarification multidimensionnelle entrée, sortie, cache, réflexion, etc.

**Extensions**

- Skill : intégré pour Word, Excel, PowerPoint, PDF, l'écriture de Skill, la création de plugins, la création de thèmes, etc. ; installation aussi depuis une URL, GitHub ou une archive
- Plugins : peuvent avoir leur propre interface et leurs propres fenêtres
- MCP : connecter n'importe quel serveur MCP
- Thèmes : créer vos propres packs de thèmes

**Interface**

- 15 langues d'interface
- Multi-fenêtres, thèmes clair et sombre

<a id="get-started-in-three-steps"></a>

## Commencer en trois étapes

1. **Télécharger et installer** : téléchargez le paquet correspondant à votre plateforme depuis [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Connecter un modèle** : dans l'assistant du premier démarrage, choisissez un fournisseur, collez votre API Key, lancez le test puis choisissez un modèle par défaut. Avec un modèle local, l'API Key peut rester vide si le service local n'active pas l'authentification. La version Windows peut actuellement ne pas réussir à se connecter aux services locaux ; les versions Linux et macOS n'ont pas ce problème.
3. **Confiez-lui une tâche**, par exemple :
   - « Regardez pourquoi ce projet ne compile pas, corrigez-le et expliquez clairement ce que vous avez changé »
   - « Résumez les PDF de factures de ce dossier en une seule feuille Excel, avec un onglet par mois »
   - « Étudiez les tarifs de trois concurrents et rédigez une page de comparaison avec les sources »

## Entreprise ? Essayez la version officielle de StablEdge

La version officielle de StablEdge est exploitée par nous et **réservée aux entreprises, pas aux particuliers**. Une fois l'entreprise activée, ses membres peuvent se connecter et s'en servir : nous connectons les modèles et l'entreprise règle en une seule facture, sans que chacun doive chercher un fournisseur ni demander une API Key. En plus, des fonctions d'équipe : attribuer des tâches à des employés IA, valider sur un tableau, collaborer entre collègues, partager une base de connaissances, un back-office d'administration. Le déploiement privé est prévu ; contactez-nous si vous êtes intéressé.

<p>
  <a href="https://www.stabledge.com/product/"><b>Découvrir la version officielle</b></a> ·
  <a href="https://www.stabledge.com/download/">Télécharger</a> ·
  <a href="mailto:support@stabledge.com">Nous contacter pour l'activer</a>
</p>

## Plateformes prises en charge

| Plateforme | Version graphique | Version terminal (TUI) |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11 (x64) | `.exe` | nom de fichier avec `-tui`, en `.zip` |
| Linux (x64) | `.deb`, `.rpm` | nom de fichier avec `-tui`, en `.deb`, `.rpm` |
| macOS 12+ (puce Apple, Intel) | `.pkg` | pas encore publié |

- La version graphique vérifie automatiquement les mises à jour, et chaque paquet de mise à jour est vérifié par signature. La version terminal ne se met pas encore à jour automatiquement ; pour mettre à niveau, téléchargez la nouvelle version.
- Sous Linux, on ne peut installer qu'une seule des deux versions, graphique ou terminal. Installez avec `sudo apt install ./<file>.deb` ou `sudo dnf install ./<file>.rpm` ; les dépendances s'installent automatiquement.
- Le paquet Windows reste la version initiale 0.4.6 ; les paquets Linux et macOS sont plus récents et comportent quelques correctifs en plus, voir les [notes de version](https://github.com/stabledge/stabledge/releases/tag/v0.4.6).
- Le répertoire de données et l'entrée de trousseau de Me sont séparés de StablEdge Team, les deux peuvent donc être installés sur le même ordinateur.

<a id="how-it-works"></a>

## Comment ça marche

```mermaid
flowchart LR
  UI["Interface<br/>React"] <--> Host["Hôte<br/>Rust · Tauri"]
  Host <--> Agent["Moteur Agent<br/>Python"]
  Agent --> Core["Cœur du modèle<br/>processus local · mh/"]
  Core --> P1["Fournisseurs cloud"]
  Core --> P2["Modèles locaux"]
  Host --- KC[("Trousseau système")]
  Host --- FS[("Fichiers · Terminal · Navigateur")]
```

- **Hôte (Rust)** : toutes les opérations de fichiers, de terminal et de réseau passent par lui. Il gère la validation des chemins, la protection des répertoires du produit, l'approbation des actions à risque et la lecture/écriture du trousseau ; l'Agent ne peut pas le contourner.
- **Moteur Agent (Python)** : responsable des conversations, des appels d'outils, des sous-Agent, de la mémoire et de la base de connaissances.
- **Cœur du modèle (`mh/`)** : unifie les interfaces des différents fournisseurs et calcule la consommation et le coût de chaque appel. Il ne tourne que sur votre ordinateur ; l'Hôte lui transmet les API Key, et l'Agent ne les voit jamais.

## Confidentialité et réseau

Me n'a pas besoin de compte. Conversations, fichiers, base de connaissances et API Key restent sur votre ordinateur.

Me ne se connecte qu'aux endroits suivants :

| Connexion | Quand | Ce qui est envoyé |
| --- | --- | --- |
| Fournisseurs de modèles que vous configurez | À chaque appel de modèle | Le contenu de la requête, envoyé directement au fournisseur |
| `github.com` (et les serveurs de téléchargement de GitHub) | Vérification et téléchargement des mises à jour | Aucune information sur vous ; télécharge uniquement la liste de mises à jour, les avis de mise à jour et les paquets signés |
| `stabledge.cn` | Vérification et téléchargement des mises à jour ; adresse de secours pour la Chine continentale, utilisée seulement si GitHub est inaccessible | Comme github.com : aucune information sur vous ; télécharge uniquement la liste de mises à jour, les avis de mise à jour et les paquets signés |
| `stats.stabledge.com` | Non connecté en 0.4.6 ; à partir de la version suivante, au plus une fois par jour | Statistiques d'utilisation anonymes, voir ci-dessous |
| `stats.stabledge.com` | Non connecté en 0.4.6 ; à partir de la version suivante, uniquement quand vous envoyez un retour | Le retour que vous rédigez, voir [PRIVACY.md](PRIVACY.md#feedback-window-notice) |
| `relay.stabledge.com` | Pas encore en service en 0.4.6 (d'ici là, un téléphone ne peut s'apparier que sur le même réseau local ; une fois en service, aucune mise à jour ne sera nécessaire). Connexion seulement après appairage d'un téléphone : pendant l'appairage, ou tant que le téléphone apparié est connecté (une connexion de contrôle est alors maintenue). La fonction téléphone est activée par défaut ; sans téléphone apparié, aucune connexion n'est faite. | Messages entre votre téléphone et votre ordinateur, relayés de façon chiffrée, sans conservation des données |
| Votre réseau local (entrant) | Après appairage d'un téléphone, tant que la fonction téléphone est activée | Écoute sur le réseau local un port TLS réservé aux téléphones appariés ; envoie le nom de l'ordinateur et le contenu des conversations au téléphone apparié |

Quand ces services sont inaccessibles (hors ligne, intranet isolé), Me fonctionne normalement sans afficher d'erreur. Pour couper toutes les connexions téléphone, désactivez « Autoriser la connexion du téléphone » dans le panneau « StablEdge Téléphone » : tous les téléphones sont déconnectés immédiatement et l'écoute du port local s'arrête.

La recherche web, les Skill tiers, les canaux de chat, les plugins avec modèle local et d'autres fonctions ne se connectent à l'adresse correspondante que lorsque vous les utilisez ; la liste complète est dans [PRIVACY.md](PRIVACY.md).

### Statistiques d'utilisation anonymes

**0.4.6 n'envoie pas de statistiques d'utilisation et n'a pas de fenêtre de retour ; les deux arrivent dans la version suivante.**

À partir de la version suivante, l'application envoie au plus une fois par jour des statistiques anonymes, **activées par défaut et non désactivables dans les paramètres** ; les versions compilées depuis le code source les envoient aussi. Contenu uniquement : identifiant d'installation aléatoire, forme du produit, ligne de build, numéro de version, type de système d'exploitation, architecture du processeur, source du paquet d'installation, s'il s'agit du premier démarrage, numéro de version avant mise à niveau ; le pays ou la région est déduit par le serveur à partir de l'adresse réseau, puis l'adresse réseau est immédiatement supprimée.

**Aucune information personnelle** : ni compte, ni e-mail, ni numéro de téléphone, ni identifiant d'appareil, ni nom d'ordinateur, ni nom d'utilisateur, ni informations matérielles, ni fichiers, ni chemins, ni conversations, ni aucun contenu que vous saisissez.

Noms de protocole et exemples des champs, durée de conservation, traitement par les serveurs en Chine et à l'étranger : voir [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Feuille de route

- [x] Version graphique et version terminal pour Windows et Linux (0.4.6)
- [x] Version graphique pour macOS (0.4.6)
- [ ] Version terminal pour macOS
- [ ] Transcription vocale, génération d'images et de vidéos, avec votre propre fournisseur (0.4.7)
- [ ] Outil en ligne de commande autonome (différent de la version terminal)
- [ ] Application mobile compagnon (côté ordinateur, l'appairage et la connexion du téléphone sont déjà possibles et activés par défaut ; l'application mobile n'est pas encore publiée)

Vous voulez une fonctionnalité ? Ouvrez un [Issue](https://github.com/stabledge/stabledge/issues) pour nous le dire.

<a id="faq"></a>

## Questions fréquentes

**Est-ce un logiciel open source ?**
C'est du [Fair Source](https://fair.io) : le code source est entièrement public, vous pouvez librement l'utiliser, le modifier et le redistribuer, sauf que vous ne pouvez pas en faire un produit ou un service commercial concurrent du nôtre. Deux ans après la publication d'une version, cette version passe automatiquement sous Apache-2.0, une licence open source standard.

**Peut-on l'utiliser en entreprise ? Faut-il payer ?**
Oui, gratuitement. L'utilisation en interne dans une entreprise est expressément autorisée par la licence.

**Faut-il créer un compte ?**
Non. Me n'a pas de système de comptes : installez-le, connectez un modèle et c'est parti.

**Peut-on l'utiliser entièrement hors ligne ?**
Avec un modèle local (Ollama, vLLM, etc.), les conversations n'ont pas besoin d'Internet. Seule la vérification des mises à jour a besoin d'Internet ; 0.4.6 n'envoie pas de statistiques, et à partir de la version suivante les statistiques seront aussi envoyées quand vous êtes en ligne.

**Les API Key sont-elles sûres ?**
Les API Key sont stockées par défaut dans le gestionnaire d'identifiants du système, jamais dans les fichiers de configuration, et n'entrent jamais dans le contexte du modèle. Une API Key n'est envoyée qu'à l'adresse que vous avez confirmée lors de l'enregistrement. Mais ce n'est pas une isolation stricte : les programmes qui s'exécutent sur votre machine sous votre identité, y compris les commandes exécutées par l'Agent, peuvent théoriquement les lire. Si la version terminal Linux (y compris en mode sans interface) ne trouve pas de trousseau disponible, ou si la session d'ouverture de session Windows n'a pas de jeu d'identifiants (par exemple certaines sessions SSH ou WinRM), les API Key sont plutôt enregistrées dans un fichier local non chiffré ; la version terminal vous le signale ; voir [PRIVACY.md](PRIVACY.md).

**Peut-on l'installer sur le même ordinateur que la version Team ?**
Oui, les données des deux sont entièrement séparées.

## Licence

StablEdge Me est publié sous la [Functional Source License 1.1 (ALv2 Future License)](LICENSE).

- Vous pouvez l'utiliser, le copier, le modifier et le redistribuer pour n'importe quel usage, **à une seule exception près, l'usage concurrent** : le proposer à autrui comme produit ou service commercial, lui-même ou une chose aux fonctions essentiellement identiques.
- L'usage personnel, l'usage interne en entreprise, l'enseignement et la recherche non commerciaux, ainsi que les services professionnels fournis aux licenciés sont expressément autorisés.
- **Deux ans après la publication d'une version, cette version est aussi proposée sous [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, sans la restriction ci-dessus.

Les fichiers tiers du dépôt (par exemple FFmpeg, polices, icônes, code tiers modifié) restent sous leurs propres licences ; FSL ne s'applique pas à eux et ils ne passent pas non plus sous Apache-2.0. La liste est dans [NOTICE](NOTICE).

Les noms et logos « StablEdge », « StablEdge Me » et « 稳定岛 » sont des marques, hors du champ des licences ci-dessus. Une version modifiée distribuée peut continuer à utiliser le nom et les icônes de StablEdge, à condition d'indiquer « Basé sur StablEdge Me, version non officielle » dans la page À propos, la page de téléchargement ou de boutique et les notes de version, de nommer les personnes ayant modifié, de renvoyer vers ce dépôt et de ne pas se présenter comme version officielle. Les conditions complètes sont dans [TRADEMARKS.md](TRADEMARKS.md).

## Contribuer

Les Issue, les étapes de reproduction et les discussions de conception sont bienvenues. Pour l'instant, **nous n'acceptons pas encore de PR** : cela s'ouvrira une fois le Contributor License Agreement (CLA) en vigueur. Détails dans [CONTRIBUTING.md](CONTRIBUTING.md).

Si vous découvrez un problème de sécurité, signalez-le en privé selon [SECURITY.md](SECURITY.md), sans ouvrir d'Issue publique.

## Nous contacter

<img src="docs/images/wechat-qr.png" alt="QR code WeChat" width="180" align="right" />

- Site web : [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat : scannez le QR code à droite pour ajouter un contact
- E-mail : [iout@live.com](mailto:iout@live.com)
- Questions et suggestions : [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Tendance des étoiles

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Graphique de tendance des étoiles" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Remerciements

StablEdge Me s'appuie sur ces projets : [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org).

---

© 2026 杭州外脑知能科技有限公司
