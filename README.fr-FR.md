<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me : un agent IA qui fait vraiment le travail sur votre ordinateur" width="880" />
</p>

<p align="center">
  Utilisez vos propres modèles pour écrire du code, corriger des bugs et lancer des tests, tout en gérant fichiers, navigateur et documents Office ; répartissez les grosses tâches sur une équipe de sous-agents qui travaillent en parallèle sur leurs propres branches.<br/>
  Aucun compte. Vos données ne transitent jamais par nos serveurs.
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

**Vos modèles, votre machine.**
Connectez OpenAI, Anthropic, DeepSeek, Qwen, Kimi et d'autres fournisseurs, toute API compatible OpenAI ou Anthropic, ou des modèles locaux via Ollama, vLLM et LM Studio. Le moteur de modèles tourne comme un processus local aux côtés de l'application et envoie les requêtes directement au fournisseur. Les clés API sont stockées dans le magasin d'identifiants de votre système, et elles n'entrent jamais dans le contexte du modèle. Chaque clé n'est envoyée qu'à l'adresse pour laquelle elle a été enregistrée ; si cette adresse change, vous devez d'abord confirmer.

**Écrire du code, comme avec une équipe d'ingénieurs.**
L'agent lit d'abord tout le dépôt avant de s'y mettre : il modifie le code, lance builds et tests, lit les erreurs et corrige jusqu'à ce que tout passe. Éditeur de code et terminal intégrés ; commits, branches et résolution des conflits Git sont gérés aussi ; chaque conversation peut ouvrir son propre worktree sans toucher à vos modifications en cours. Si GitHub Actions ou GitLab CI échoue, il lit les journaux d'échec, corrige et relance. Il peut aussi travailler sur des serveurs distants via SSH. Placez un fichier de règles dans le projet et il code selon les conventions de votre équipe.

**Et pas seulement du code.**
Fichiers, navigateur et fichiers Word, Excel et PowerPoint se modifient aussi directement. Chaque modification est enregistrée par conversation et peut être annulée en tout ou en partie. Les actions risquées demandent d'abord votre approbation.

**Un agent, toute une équipe.**
Répartissez une grosse tâche entre plusieurs sous-agents qui travaillent en parallèle. Les agents de recherche travaillent en lecture seule et rédigent des rapports. Les agents de développement modifient le code sur leurs propres branches Git isolées, sans jamais s'écraser les uns les autres, et leur travail est fusionné dans votre espace de travail après relecture.

**Il s'étend tout seul.**
Les Skills, les plugins et les serveurs MCP sont tous pris en charge. L'agent peut vous écrire un nouveau plugin ou un nouveau Skill. Les modifications de code ne sont chargées qu'après votre approbation, et vous pouvez revenir à la version précédente à tout moment.

**Il se souvient et il trouve les choses.**
Une base de connaissances locale indexe vos documents sans les téléverser. La mémoire à long terme conserve vos préférences et les conventions de vos projets. Vous pouvez rechercher dans toutes les conversations, et celles-ci peuvent se lancer selon un planning.

**Même loin de votre bureau.**
Pilotez votre ordinateur à la maison via des canaux de messagerie instantanée.

**Sachez ce que vous dépensez.**
Tokens et coûts par jour, par modèle et par conversation. Saisissez vous-même les prix, ou laissez l'agent les remplir à partir de la grille tarifaire officielle du fournisseur.

## Démos

**Premier lancement : connecter un modèle et commencer à discuter**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Connexion d'un modèle au premier lancement" width="880" /></p>

**Les sous-agents modifient le code en parallèle sur leurs propres branches, fusionnées après relecture**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sous-agents travaillant en parallèle" width="880" /></p>

**Transformer un dossier de PDF de factures en un récapitulatif Excel avec une seule phrase**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Factures résumées dans Excel" width="880" /></p>

**En mode création de plugin, l'agent s'écrit un plugin, chargé seulement après votre approbation**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="L'agent écrit un plugin" width="880" /></p>

**L'agent pilote un navigateur pour chercher des informations à votre place**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="L'agent pilotant un navigateur" width="880" /></p>

## Aperçu rapide

|                                                                                                                                                              |                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="Sous-agents en parallèle" /> **Sous-agents en parallèle** : branches séparées, fusionnées après relecture       | <img src="docs/images/agent-office-en.png" alt="Agent modifiant Excel" /> **Édition Office** : modifications directement dans la feuille de calcul, cellule par cellule |
| <img src="docs/images/providers-en.png" alt="Modèles et fournisseurs" /> **Modèles et fournisseurs** : configuration guidée, les clés vont dans le trousseau | <img src="docs/images/usage-en.png" alt="Utilisation et coûts" /> **Utilisation et coûts** : par jour, par modèle et par conversation                                   |

## Fonctionnalités

**Agent**

- Plusieurs conversations et espaces de travail de projet ; les conversations peuvent s'envoyer des messages pour collaborer
- Des sous-agents pour la recherche, les vérifications rapides et les modifications de code concrètes, qui tournent en arrière-plan en parallèle et rendent compte automatiquement
- Des tâches planifiées qui lancent une conversation à une heure définie
- Une mémoire à long terme pour les préférences personnelles, les conventions de projet et les leçons apprises

**Code**

- Lire tout le dépôt, modifier le code, lancer builds et tests et corriger jusqu'à ce que les erreurs disparaissent
- Éditeur de code et terminal intégrés (PowerShell, CMD, bash) ; les tâches longues s'exécutent en arrière-plan et vous préviennent à la fin
- Git : commits, branches et résolution des conflits ; chaque conversation peut ouvrir son propre worktree
- Les sous-agents modifient le code sur leurs propres branches ; relisez le diff, puis fusionnez dans votre espace de travail
- CI : consulter l'état et les journaux d'échec de GitHub Actions et GitLab CI, puis relancer après correction
- Projets distants en SSH : lire et écrire des fichiers et exécuter des commandes sur un serveur
- Fichier de règles du projet : le code suit vos conventions ; les secrets nécessaires aux commandes passent par des variables d'environnement et n'entrent pas dans la conversation

**Travailler sur votre ordinateur**

- Fichiers : lire, écrire et rechercher, avec annulation
- Navigateur : l'agent dispose de son propre navigateur en arrière-plan et peut aussi travailler sur la page que vous consultez
- Office : lire et modifier directement les fichiers Word, Excel et PowerPoint, avec des instantanés de version

**Modèles**

- En local : Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Cloud : OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, plus toute API compatible OpenAI ou Anthropic (y compris les passerelles comme New API)

- Suivi de l'utilisation et des coûts avec une tarification distincte pour l'entrée, la sortie, le cache et le raisonnement

**Extensions**

- Skills : des compétences intégrées pour Word, Excel, PowerPoint, PDF, pour écrire des skills, créer des plugins et faire des thèmes ; installez-en d'autres depuis une URL, GitHub ou un fichier zip
- Des plugins, qui peuvent avoir leur propre interface et leurs propres fenêtres
- MCP : connecter n'importe quel serveur MCP
- Thèmes : créez votre propre pack de thèmes

**Interface**

- 15 langues d'interface
- Plusieurs fenêtres, thèmes clair et sombre

<a id="get-started-in-three-steps"></a>

## Commencer en trois étapes

1. **Installer** : téléchargez le paquet correspondant à votre plateforme depuis [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Connecter un modèle** : dans l'assistant de premier démarrage, choisissez un fournisseur, collez votre clé API, lancez le test et choisissez un modèle par défaut. Les modèles locaux n'ont pas besoin de clé.
3. **Donnez-lui une tâche**, par exemple :
   - « Trouvez pourquoi ce projet ne se compile pas, corrigez-le et expliquez ce que vous avez changé. »
   - « Résumez les PDF de factures de ce dossier dans un seul fichier Excel, une feuille par mois. »
   - « Recherchez les tarifs de ces trois concurrents et rédigez une comparaison d'une page avec sources. »

## Vous ne voulez pas configurer les modèles vous-même ? Essayez StablEdge

StablEdge est l'édition que nous exploitons pour vous, **disponible pour les entreprises comme pour les particuliers**. Inscrivez-vous et commencez à travailler : les modèles sont déjà connectés et facturés à l'usage, vous n'avez donc aucun fournisseur à choisir et aucune clé API à gérer. Elle propose aussi des fonctionnalités d'équipe : attribuez des tâches à des collaborateurs IA, examinez-les sur un tableau, collaborez avec vos collègues et partagez une base de connaissances. Les entreprises peuvent également la déployer en interne.

<p>
  <a href="https://www.stabledge.com/download/"><b>Télécharger StablEdge</b></a> ·
  <a href="https://www.stabledge.com/product/">Découvrir ce qu'elle sait faire</a> ·
  <a href="https://www.stabledge.com/pricing/">Tarifs</a>
</p>

## Plateformes

| Plateforme                   | Paquet                           | Disponible depuis           |
| ---------------------------- | -------------------------------- | --------------------------- |
| Windows 10 / 11 (x64)        | `.exe`                           | 0.4.6                       |
| Linux (x64)                  | `.deb`, `.rpm`                   | 0.4.6                       |
| macOS (Apple silicon, Intel) | `.dmg`                           | ajouté à la 0.4.6 plus tard |
| Terminal uniquement (TUI)    | fichiers avec `-tui` dans le nom | une version ultérieure      |

L'application de bureau vérifie automatiquement les mises à jour, et chaque mise à jour est vérifiée par signature. Me conserve son répertoire de données et ses entrées de trousseau séparés de ceux de StablEdge Team, de sorte que les deux peuvent être installés sur le même ordinateur.

<a id="how-it-works"></a>

## Comment ça marche

```mermaid
flowchart LR
  UI["Interface<br/>React"] <--> Host["Hôte<br/>Rust · Tauri"]
  Host <--> Agent["Moteur d'agent<br/>Python"]
  Agent --> Core["Moteur de modèles<br/>processus local · mh/"]
  Core --> P1["Fournisseurs cloud"]
  Core --> P2["Modèles locaux"]
  Host --- KC[("Trousseau système")]
  Host --- FS[("Fichiers · terminal · navigateur")]
```

- **Hôte (Rust)** : chaque opération sur les fichiers, le terminal et le réseau passe par lui. Il valide les chemins, protège les répertoires de l'application, n'autorise les actions risquées qu'après votre approbation et gère le trousseau. L'agent ne peut pas le contourner.
- **Moteur d'agent (Python)** : conversations, appels d'outils, sous-agents, mémoire et base de connaissances.
- **Moteur de modèles (`mh/`)** : une interface unique pour tous les fournisseurs, plus l'utilisation et le coût de chaque appel. Il tourne uniquement sur votre machine ; l'hôte lui transmet les clés API, et l'agent ne les voit jamais.

## Confidentialité et accès réseau

Me n'a pas besoin de compte. Vos conversations, fichiers, base de connaissances et clés API restent sur votre ordinateur.

Me se connecte uniquement à :

| Destination                                                | Quand                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Ce qui est envoyé                                                                                                                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Les fournisseurs de modèles que vous configurez            | À chaque appel de modèle                                                                                                                                                                                                                                                                                                                                                                                                                                               | Cette requête, envoyée directement au fournisseur                                                                                                                      |
| `github.com` (et les serveurs de téléchargement de GitHub) | Vérifications de mise à jour et téléchargements                                                                                                                                                                                                                                                                                                                                                                                                                        | Rien sur vous ; seuls le manifeste de mise à jour, l'avis de mise à jour et l'installateur signé sont téléchargés                                                      |
| `stabledge.cn`                                             | Vérifications de mise à jour et téléchargements ; miroir pour la Chine continentale, utilisé uniquement lorsque GitHub est inaccessible                                                                                                                                                                                                                                                                                                                                | Comme pour github.com : rien sur vous ; seuls le manifeste de mise à jour, l'avis de mise à jour et l'installateur signé sont téléchargés                              |
| `stats.stabledge.com`                                      | Pas dans la 0.4.6. À partir de la prochaine version : au plus une fois par jour                                                                                                                                                                                                                                                                                                                                                                                        | Statistiques d'utilisation anonymes, voir ci-dessous                                                                                                                   |
| `stats.stabledge.com`                                      | Pas dans la 0.4.6. À partir de la prochaine version : uniquement lorsque vous envoyez un commentaire                                                                                                                                                                                                                                                                                                                                                                   | Le commentaire que vous rédigez, voir [PRIVACY.md](PRIVACY.md#feedback-window-notice)                                                                                  |
| `relay.stabledge.com`                                      | Pas encore en service dans la 0.4.6 (d'ici là, un téléphone ne peut être associé que sur le même réseau local ; aucune mise à jour nécessaire une fois le service lancé). Uniquement après l'association d'un téléphone : pendant l'association, ou tant qu'un téléphone associé est connecté (l'application garde alors une connexion de contrôle ouverte). La fonction téléphone est activée par défaut ; rien ne se connecte tant qu'aucun téléphone n'est associé. | Messages entre votre téléphone et votre ordinateur, via un relais chiffré qui ne conserve aucune donnée                                                                |
| Votre réseau local (entrant)                               | Après avoir associé un téléphone, tant que la fonction téléphone est activée                                                                                                                                                                                                                                                                                                                                                                                           | L'application écoute sur un port TLS que seuls les téléphones associés peuvent utiliser et envoie le nom de votre ordinateur et vos conversations au téléphone associé |

Si l'un de ces services est inaccessible (hors ligne, réseau isolé), Me continue de fonctionner et n'affiche pas d'erreur. Pour couper toutes les connexions téléphone, désactivez « Autoriser la connexion des téléphones » dans le panneau « StablEdge Mobile » ; tous les téléphones sont déconnectés immédiatement et l'application cesse d'écouter sur le port du réseau local.

Des fonctions comme la recherche web, les Skills tierces, les canaux de chat et les plugins utilisant des modèles locaux ne se connectent à leurs propres adresses que lorsque vous les utilisez. La liste complète se trouve dans [PRIVACY.md](PRIVACY.md).

### Statistiques d'utilisation anonymes

**StablEdge Me 0.4.6 n'envoie aucune statistique d'utilisation et n'a pas de fenêtre de commentaires. Les deux arrivent dans la prochaine version.**

À partir de la prochaine version, l'application envoie au plus un ping anonyme par jour. **Il est activé par défaut et ne peut pas être désactivé dans les Paramètres** ; les builds que vous compilez vous-même l'envoient aussi. Il contient uniquement : un identifiant d'installation aléatoire, le produit, la ligne de build, la version, le type de système d'exploitation, l'architecture du processeur, la source du paquet, s'il s'agit du premier lancement, et la version précédente juste après une mise à niveau. Le serveur déduit le pays ou la région à partir de l'adresse réseau, puis efface cette adresse.

**Aucune donnée personnelle** : pas de comptes, d'adresses e-mail, de numéros de téléphone, d'identifiants d'appareil, de noms d'ordinateur ou d'utilisateur, d'identifiants matériels, de fichiers, de chemins, de conversations, ni rien de ce que vous saisissez.

Noms des champs du protocole et exemples, durée de conservation, et traitement des données par les serveurs situés en Chine et à l'étranger : voir [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Feuille de route

- [x] Application de bureau pour Windows et Linux (0.4.6)
- [ ] Application de bureau pour macOS (ajoutée à la 0.4.6)
- [ ] Transcription vocale, génération d'images et de vidéos avec vos propres fournisseurs (0.4.7)
- [ ] Outil en ligne de commande `seme`
- [ ] TUI en terminal uniquement
- [ ] Application mobile compagnon (l'application de bureau permet déjà d'associer et de connecter un téléphone, et cette fonction est activée par défaut ; l'application mobile n'est pas encore publiée)

Quelque chose vous manque ? Dites-le-nous dans une [issue](https://github.com/stabledge/stabledge/issues).

<a id="faq"></a>

## Questions fréquentes

**Est-ce open source ?**
C'est du [Fair Source](https://fair.io) : le code source est entièrement public et vous pouvez l'utiliser, le modifier et le redistribuer librement, tant que vous ne vous en servez pas pour créer un produit ou un service commercial concurrent. Deux ans après chaque version, celle-ci passe automatiquement sous Apache-2.0, une licence open source standard.

**Puis-je l'utiliser au travail ? Est-ce payant ?**
Oui, et c'est gratuit. L'utilisation en interne dans une entreprise est explicitement autorisée par la licence.

**Ai-je besoin d'un compte ?**
Non. Me n'a pas de comptes : installez-le, connectez un modèle et c'est parti.

**Peut-il fonctionner entièrement hors ligne ?**
Avec des modèles locaux (Ollama, vLLM, etc.), les conversations n'ont pas besoin d'Internet. Seules les vérifications de mise à jour ont besoin d'Internet ; la 0.4.6 n'envoie aucune statistique d'utilisation, et à partir de la prochaine version, elles sont aussi envoyées lorsque vous êtes en ligne.

**Mes clés API sont-elles en sécurité ?**
Les clés sont stockées dans le magasin d'identifiants de votre système d'exploitation, jamais dans des fichiers de configuration, et elles n'entrent jamais dans le contexte du modèle. Chaque clé n'est envoyée qu'à l'adresse que vous avez confirmée lors de l'enregistrement. Ce n'est toutefois pas une cloison étanche : les programmes qui s'exécutent en tant que votre utilisateur, y compris les commandes lancées par l'agent, pourraient en principe lire le magasin d'identifiants. Avec Me via SSH ou WinRM, les clés retombent dans des fichiers en clair ; voir [PRIVACY.md](PRIVACY.md).

**Puis-je l'installer à côté de StablEdge Team ?**
Oui. Leurs données sont totalement séparées.

## Licence

StablEdge Me est distribué sous la [Functional Source License 1.1, ALv2 Future License](LICENSE).

- Vous pouvez l'utiliser, le copier, le modifier et le redistribuer à toute fin, **sauf pour un usage concurrentiel (Competing Use)** : le proposer à d'autres, ou proposer quelque chose de substantiellement similaire, en tant que produit ou service commercial.
- L'utilisation personnelle, l'utilisation interne dans votre entreprise, l'éducation et la recherche non commerciales, ainsi que les services professionnels destinés aux titulaires de licence sont explicitement autorisés.
- **Deux ans après chaque version, cette version est également disponible sous [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, sans la restriction ci-dessus.

Les fichiers tiers de ce dépôt (comme FFmpeg, les polices, les icônes et le code tiers modifié) relèvent de leurs propres licences. La FSL ne s'y applique pas et ils ne passent pas à Apache-2.0. La liste se trouve dans [NOTICE](NOTICE).

« StablEdge », « StablEdge Me », « 稳定岛 » et les logos sont des marques et ne sont pas couverts par ces licences. Les versions modifiées peuvent conserver le nom et l'icône StablEdge si la page À propos, la page de téléchargement ou de boutique et les notes de version indiquent « Modifié à partir de StablEdge Me — version non officielle » (Modified from StablEdge Me — not an official build), nomment l'auteur des modifications, renvoient vers ce dépôt et ne se présentent pas comme officielles. Voir les conditions complètes dans [TRADEMARKS.md](TRADEMARKS.md).

## Contribuer

Les issues, les cas de reproduction et les discussions de conception sont les bienvenus. **Les pull requests ne sont pas encore acceptées** ; elles seront ouvertes dès que notre Contributor License Agreement (CLA) sera en vigueur. Voir [CONTRIBUTING.md](CONTRIBUTING.md).

Pour signaler un problème de sécurité, suivez [SECURITY.md](SECURITY.md). Veuillez ne pas ouvrir d'issue publique.

## Contact

<img src="docs/images/wechat-qr.png" alt="Code QR WeChat" width="180" align="right" />

- Site web : [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat : scannez le code QR à droite
- E-mail : [iout@live.com](mailto:iout@live.com)
- Bugs et idées : [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Historique des étoiles

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Graphique de l'historique des étoiles" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Remerciements

StablEdge Me s'appuie sur [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), le [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org) et [Git for Windows](https://gitforwindows.org).

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
