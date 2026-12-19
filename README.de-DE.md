<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: ein KI-Agent, der wirklich auf deinem Rechner arbeitet" width="880" />
</p>

<p align="center">
  StablEdge Me ist ein KI-Assistent, der auf deinem Computer läuft. Verbinde deine eigenen Modelle und lass ihn Code ändern, Tests ausführen, den Browser bedienen oder Word-, Excel- und PowerPoint-Dateien aufräumen; große Aufgaben lassen sich auf Sub-Agenten aufteilen, die parallel arbeiten.<br/>
  Kein StablEdge-Konto nötig: Modellanfragen gehen direkt von deinem Computer an den Anbieter oder das lokale Modell, das du wählst.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <b>Deutsch</b> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="StablEdge Me Hauptfenster" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>Webseite</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>Herunterladen</b></a> ·
  <a href="#get-started-in-three-steps">In drei Schritten starten</a> ·
  <a href="#how-it-works">So funktioniert es</a> ·
  <a href="#faq">Häufige Fragen</a> ·
  <a href="CONTRIBUTING.md">Mitwirken</a>
</p>

## Warum StablEdge Me

**Deine Modelle, dein Rechner.**
Verbinde OpenAI, Anthropic, DeepSeek, Qwen, Kimi und andere Anbieter, jede OpenAI- oder Anthropic-kompatible Schnittstelle oder lokale Ollama-, vLLM- und LM Studio-Modelle. Der Modellkern startet als lokaler Prozess mit der App, und Anfragen gehen direkt an den Anbieter. API Key liegen standardmäßig im System-Schlüsselbund deines Systems und gelangen nie in den Kontext des Modells; außerdem geht ein API Key nur an die Adresse, unter der du ihn gespeichert hast. Ändert sich die Adresse, wirst du vorher gefragt.

**Code schreiben wie mit einem Engineering-Team.**
Der Agent liest erst das gesamte Repository, bevor er loslegt: Er ändert Code, führt Builds und Tests aus, liest Fehlermeldungen und repariert weiter, bis alles passt. Code-Editor und Terminal sind eingebaut; Git-Commits, Branches und Konfliktlösung klappen auch; jede Unterhaltung kann ihren eigenen worktree öffnen, ohne deine aktuellen Änderungen anzufassen. Wenn GitHub Actions oder GitLab CI ausfallen, liest er die Fehlerprotokolle, behebt das Problem und startet neu. Über SSH arbeitet er auch auf entfernten Servern. Leg eine Regeldatei ins Projekt, und er schreibt Code nach den Konventionen deines Teams.

**Nicht nur Code.**
Dateien, Browser, Word, Excel und PowerPoint lassen sich ebenfalls direkt bearbeiten. Jede Änderung wird pro Unterhaltung festgehalten und kann komplett oder teilweise rückgängig gemacht werden. Bei riskanten Aktionen fragt er vorher nach.

**Ein Agent und ein ganzes Team.**
Große Aufgaben kannst du an Sub-Agenten verteilen, die parallel arbeiten: Recherche-Agenten lesen nur und schreiben Berichte; Entwickler-Agenten ändern Code auf ihren eigenen Git-Branches, ohne sich gegenseitig zu überschreiben, und nach der Prüfung wird alles in deinen Arbeitsbereich zusammengeführt.

**Erweitere dich selbst.**
Unterstützt werden Skill, Plugins und MCP-Server. Der Agent kann dir ein neues Plugin oder einen neuen Skill schreiben. Codeänderungen werden erst nach deiner Bestätigung geladen, und du kannst jederzeit auf die vorherige Version zurückrollen.

**Merkt sich alles und findet es wieder.**
Eine lokale Wissensbasis indexiert deine Dokumente, ohne sie hochzuladen. Das Langzeitgedächtnis merkt sich deine Vorlieben und Projektkonventionen. Unterhaltungen sind vollständig durchsuchbar und können auch nach Zeitplan automatisch laufen.

**Auch ohne deinen Computer in Reichweite.**
Steuere den Rechner zu Hause über IM-Kanäle aus der Ferne.

**Was du ausgegeben hast, siehst du sofort.**
Token und Kosten nach Tag, Modell und Unterhaltung. Preise kannst du selbst eintragen oder den Agenten nach der offiziellen Preisliste eintragen lassen.

## Demos

**Erster Start: Modell verbinden und gleich loschatten**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Modell beim ersten Start verbinden" width="880" /></p>

**Sub-Agenten öffnen eigene Branches und ändern parallel Code, nach Prüfung zusammenführen**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-Agenten ändern parallel Code" width="880" /></p>

**Rechnungs-PDFs mit einem Satz in Excel zusammenfassen**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Rechnungen in Excel zusammengefasst" width="880" /></p>

**Plugin-Erstellungsmodus öffnen: Der Agent schreibt sich selbst ein Plugin, geladen wird erst nach deiner Bestätigung**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="Der Agent schreibt ein Plugin" width="880" /></p>

**Der Agent öffnet einen Browser und sucht für dich Informationen**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="Der Agent bedient einen Browser" width="880" /></p>

## Ein Blick darauf

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="Parallele Sub-Agenten" /> **Parallele Sub-Agenten**: eigene Branches, nach der Prüfung zusammengeführt | <img src="docs/images/agent-office-en.png" alt="Der Agent bearbeitet Excel" /> **Office-Dokumente bearbeiten**: direkt in der Tabelle ändern, jede Zelle ist sichtbar |
| <img src="docs/images/providers-en.png" alt="Modelle und Anbieter" /> **Modelle und Anbieter**: Assistent zum Verbinden, API Key landet im Schlüsselbund | <img src="docs/images/usage-en.png" alt="Nutzung und Kosten" /> **Nutzung und Kosten**: nach Tag, Modell und Unterhaltung |

## Funktionsübersicht

**Agent**

- Mehrere Unterhaltungen und Projekt-Arbeitsbereiche; Unterhaltungen können sich gegenseitig Nachrichten für die Zusammenarbeit schicken
- Sub-Agenten: Rollen für Recherche, schnelle Nachfragen und konkrete Codeänderungen, parallel im Hintergrund, Ergebnisse kommen automatisch zurück
- Geplante Aufgaben: starten zu festgelegter Zeit automatisch eine Unterhaltung
- Langzeitgedächtnis: persönliche Vorlieben, Projektkonventionen und Erfahrungen werden in Schichten gespeichert

**Code schreiben**

- Das ganze Repository lesen, Code ändern, Builds und Tests ausführen und nach Fehlern weiter reparieren
- Eingebauter Code-Editor und Terminal (PowerShell, CMD, bash); lange Aufgaben laufen im Hintergrund und melden sich, wenn sie fertig sind
- Git: Commits, Branches, Konfliktlösung; jede Unterhaltung kann einen eigenen worktree öffnen
- Sub-Agenten arbeiten auf eigenen Branches; prüfe den diff und führe ihn dann in den Arbeitsbereich zurück zusammen
- CI: Status und Fehlerprotokolle von GitHub Actions und GitLab CI ansehen, nach der Reparatur neu starten
- SSH-Remoteprojekte: Dateien auf dem Server lesen und schreiben, Befehle ausführen
- Projekt-Regeldatei: Code nach deinen Konventionen schreiben; Secrets für Befehle kommen aus Umgebungsvariablen und nie in die Unterhaltung

**Auf dem Computer arbeiten**

- Dateien: lesen, schreiben, durchsuchen, Änderungen rückgängig machen
- Browser: Der Agent hat einen eigenen Hintergrund-Browser und kann auch die Seite bedienen, die du gerade ansiehst
- Office: Word, Excel und PowerPoint direkt lesen und bearbeiten, mit Versions-Snapshots

**Modelle**

- Lokal: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Cloud: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter sowie jede OpenAI- oder Anthropic-kompatible Schnittstelle (einschließlich Gateways wie New API)

- Nutzungs- und Kostenstatistik mit mehrdimensionaler Preisberechnung für Eingabe, Ausgabe, Cache, Denken und mehr

**Erweiterungen**

- Skill: integriert für Word, Excel, PowerPoint, PDF, Skill schreiben, Plugin schreiben, Themes erstellen und mehr; Installieren auch per URL, GitHub oder ZIP-Archiv
- Plugins: können eine eigene Oberfläche und eigene Fenster haben
- MCP: beliebige MCP-Server anbinden
- Themes: eigene Theme-Pakete erstellen

**Oberfläche**

- 15 Oberflächensprachen
- Mehrere Fenster, helles und dunkles Theme

<a id="get-started-in-three-steps"></a>

## In drei Schritten loslegen

1. **Herunterladen und installieren**: Lade dir auf [Releases](https://github.com/stabledge/stabledge/releases/latest) das Paket für deine Plattform herunter.
2. **Modell verbinden**: Wähle im Assistenten beim ersten Start einen Anbieter, füge deinen API Key ein, teste ihn und wähle ein Standardmodell. Bei lokalen Modellen kannst du den API Key leer lassen, wenn beim lokalen Dienst keine Authentifizierung aktiviert ist. Die Windows-Version kann sich derzeit möglicherweise nicht mit lokalen Diensten verbinden; unter Linux und macOS tritt dieses Problem nicht auf.
3. **Gib ihm eine Aufgabe**, zum Beispiel:
   - „Schau, warum dieses Projekt nicht kompiliert, repariere es und beschreibe klar, was du geändert hast“
   - „Fasse die Rechnungs-PDFs in diesem Ordner in einer Excel-Tabelle zusammen, mit einem Blatt pro Monat“
   - „Recherchiere die Preise von drei Wettbewerbern, schreibe eine Seite Vergleich mit Quellenangaben“

## Unternehmensteam? Probier die offizielle Version von StablEdge

Die offizielle Version von StablEdge wird von uns betrieben und ist **nur für Unternehmenskunden gedacht, nicht für Privatpersonen**. Nach der Freischaltung für das Unternehmen melden sich Mitarbeitende an und können loslegen: Modelle richten wir ein, und das Unternehmen rechnet einheitlich ab, sodass niemand selbst Anbieter suchen oder einen API Key beantragen muss. Dazu kommen Teamfunktionen: Aufgaben an KI-Mitarbeitende verteilen, auf einem Board abnehmen, mit Kolleginnen und Kollegen zusammenarbeiten, eine gemeinsame Wissensbasis nutzen, ein Admin-Backend. Private Bereitstellung ist in Planung; wenden Sie sich bei Interesse an uns.

<p>
  <a href="https://www.stabledge.com/product/"><b>Die offizielle Version ansehen</b></a> ·
  <a href="https://www.stabledge.com/download/">Herunterladen</a> ·
  <a href="mailto:support@stabledge.com">Kontakt aufnehmen und freischalten</a>
</p>

## Unterstützte Plattformen

| Plattform | Desktop-Version | Terminal-Version (TUI) |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11 (x64) | `.exe` | Dateiname enthält `-tui`, als `.zip` |
| Linux (x64) | `.deb`, `.rpm` | Dateiname enthält `-tui`, als `.deb` und `.rpm` |
| macOS 12+ (Apple Silicon, Intel) | `.pkg` | noch nicht veröffentlicht |

- Die Desktop-Version prüft automatisch auf Updates, und jedes Update-Paket wird per Signatur überprüft. Die Terminal-Version aktualisiert sich noch nicht automatisch; zum Upgrade lädst du die neue Version herunter.
- Unter Linux kannst du nur entweder die Desktop- oder die Terminal-Version installieren. Installiere mit `sudo apt install ./<file>.deb` oder `sudo dnf install ./<file>.rpm`; Abhängigkeiten werden automatisch mitinstalliert.
- Das Windows-Installationspaket ist noch die 0.4.6-Erstveröffentlichung; die Pakete für Linux und macOS sind neuer und enthalten ein paar zusätzliche Fixes, siehe [Versionshinweise](https://github.com/stabledge/stabledge/releases/tag/v0.4.6).
- Das Datenverzeichnis und der Schlüsselbund-Eintrag von Me sind von StablEdge Team getrennt, sodass sich beide auf demselben Rechner installieren lassen.

<a id="how-it-works"></a>

## So funktioniert es

```mermaid
flowchart LR
  UI["Oberfläche<br/>React"] <--> Host["Host<br/>Rust · Tauri"]
  Host <--> Agent["Agent-Engine<br/>Python"]
  Agent --> Core["Modellkern<br/>lokaler Prozess · mh/"]
  Core --> P1["Cloud-Anbieter"]
  Core --> P2["Lokale Modelle"]
  Host --- KC[("Systemschlüsselbund")]
  Host --- FS[("Dateien · Terminal · Browser")]
```

- **Host (Rust)**: Alle Datei-, Terminal- und Netzwerkoperationen laufen darüber. Er prüft Pfade, schützt Produktverzeichnisse, genehmigt riskante Aktionen und liest und schreibt den Schlüsselbund; der Agent kann ihn nicht umgehen.
- **Agent-Engine (Python)**: Zuständig für Unterhaltungen, Tool-Aufrufe, Sub-Agenten, Gedächtnis und Wissensbasis.
- **Modellkern (`mh/`)**: Vereinheitlicht die Schnittstellen der Anbieter und berechnet Nutzung und Kosten für jeden Aufruf. Er läuft nur auf deinem Rechner; API Key übergibt der Host an ihn, der Agent sieht sie nie.

## Datenschutz und Netzwerkzugriff

Me braucht kein Konto. Unterhaltungen, Dateien, Wissensbasis und API Key bleiben alle auf deinem Computer.

Me verbindet sich nur mit folgenden Stellen:

| Verbindung | Wann | Was gesendet wird |
| --- | --- | --- |
| Die von dir konfigurierten Modellanbieter | Bei jedem Modellaufruf | Der Inhalt der jeweiligen Anfrage, direkt an den Anbieter gesendet |
| `github.com` (und GitHubs Download-Server) | Update-Prüfungen und Update-Downloads | Nichts über dich; es werden nur Update-Liste, Update-Hinweis und signierte Installationspakete heruntergeladen |
| `stabledge.cn` | Update-Prüfungen und Update-Downloads; Backup-Adresse für Festlandchina, nur verbunden, wenn GitHub nicht erreichbar ist | Wie bei github.com: nichts über dich; es werden nur Update-Liste, Update-Hinweis und signierte Installationspakete heruntergeladen |
| `stats.stabledge.com` | In 0.4.6 nicht verbunden; ab der nächsten Version höchstens einmal pro Tag | Anonyme Nutzungsstatistiken, siehe unten |
| `stats.stabledge.com` | In 0.4.6 nicht verbunden; ab der nächsten Version nur, wenn du Feedback sendest | Dein eingegebenes Feedback, siehe [PRIVACY.md](PRIVACY.md#feedback-window-notice) |
| `relay.stabledge.com` | In 0.4.6 noch nicht online (bis dahin lassen sich Handys nur im selben lokalen Netzwerk koppeln; nach dem Online-Gehen ist kein Update nötig). Verbunden wird erst nach dem Koppeln eines Handys: während des Koppelns oder solange ein gekoppeltes Handy verbunden ist (dann wird eine Steuerverbindung gehalten). Die Handyfunktion ist standardmäßig an; ohne gekoppeltes Handy wird keine Verbindung hergestellt. | Nachrichten zwischen Handy und Computer, verschlüsselt weitergeleitet, ohne Daten zu speichern |
| Dein lokales Netzwerk (eingehend) | Nach dem Koppeln eines Handys, solange die Handyfunktion an ist | Lauscht im lokalen Netzwerk auf einem TLS-Port, den nur gekoppelte Handys nutzen können; sendet Computernamen und Unterhaltungsinhalt an das gekoppelte Handy |

Wenn diese Dienste nicht erreichbar sind (kein Netz, isoliertes Intranet), läuft Me normal weiter und zeigt keinen Fehler. Wenn du alle Handyverbindungen trennen willst, schalte im Panel „StablEdge Handy“ die Option „Handyverbindungen zulassen“ aus; dann werden alle Handys sofort getrennt und der Port im lokalen Netzwerk wird nicht mehr abgehört.

Funktionen wie Websuche, Skill von Drittanbietern, Chatkanäle und Plugins mit lokalen Modellen verbinden sich nur dann mit der jeweiligen Adresse, wenn du sie nutzt; die vollständige Liste steht in [PRIVACY.md](PRIVACY.md).

### Anonyme Nutzungsstatistiken

**0.4.6 sendet keine Nutzungsstatistiken und hat kein Feedback-Fenster; beides kommt in der nächsten Version.**

Ab der nächsten Version sendet die App höchstens einmal pro Tag anonyme Statistiken, **standardmäßig aktiviert und in den Einstellungen nicht abschaltbar**; auch selbst aus dem Quellcode kompilierte Builds senden sie. Enthalten ist nur: eine zufällige Installations-ID, Produktform, Build-Linie, Versionsnummer, Betriebssystemtyp, Prozessorarchitektur, Herkunft des Installationspakets, ob es der erste Start ist und die Versionsnummer vor dem Upgrade; Land oder Region leitet der Server aus der Netzwerkadresse ab und verwirft die Netzwerkadresse danach sofort.

**Keine persönlichen Informationen**: Es werden weder Konto, E-Mail, Telefonnummer, Geräte-ID, Computer- oder Benutzername, Hardware-Informationen, Dateien, Pfade, Unterhaltungen noch irgendetwas, das du eingibst, erfasst.

Protokollnamen und Beispiele der Felder, Aufbewahrungsfrist und wie Server innerhalb und außerhalb Chinas mit den Daten umgehen: siehe [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Roadmap

- [x] Desktop-App und Terminal-Version für Windows und Linux (0.4.6)
- [x] Desktop-App für macOS (0.4.6)
- [ ] Terminal-Version für macOS
- [ ] Sprachtranskription, Bilder- und Videoerzeugung mit deinem eigenen Anbieter (0.4.7)
- [ ] Eigenständiges Kommandozeilenprogramm (nicht dasselbe wie die Terminal-Version)
- [ ] Mobile Begleit-App (Auf dem Computer lassen sich Handys schon koppeln und verbinden, standardmäßig aktiviert; die Handy-App ist noch nicht veröffentlicht)

Wenn du eine Funktion vermisst, schreib uns gerne ein [Issue](https://github.com/stabledge/stabledge/issues).

<a id="faq"></a>

## Häufige Fragen

**Ist das Open-Source-Software?**
Es ist [Fair Source](https://fair.io): Der Quellcode ist vollständig öffentlich, du darfst ihn frei nutzen, ändern und weitergeben, nur darfst du damit kein kommerzielles Produkt oder keinen Dienst bauen, das oder der mit uns konkurriert. Zwei Jahre nach der Veröffentlichung einer Version wird diese automatisch zu Apache-2.0, einer Standard-Open-Source-Lizenz.

**Kann man es im Unternehmen nutzen? Kostet es etwas?**
Ja, kostenlos. Die Nutzung innerhalb eines Unternehmens ist von der Lizenz ausdrücklich erlaubt.

**Muss ich ein Konto registrieren?**
Nein. Me hat kein Kontosystem; installieren, Modell verbinden und loslegen.

**Läuft es komplett offline?**
Mit lokalen Modellen (Ollama, vLLM usw.) brauchen Unterhaltungen kein Internet. Nur Update-Prüfungen brauchen Internet; 0.4.6 sendet keine Nutzungsstatistiken, ab der nächsten Version werden Statistiken ebenfalls beim Online-Sein gesendet.

**Sind API Key sicher?**
API Key liegen standardmäßig im Schlüsselbund des Betriebssystems, nicht in Konfigurationsdateien und nicht im Kontext des Modells. Ein API Key wird nur an die Adresse gesendet, die du beim Speichern bestätigt hast. Das ist aber keine harte Isolierung: Programme, die auf deinem Rechner unter deiner Identität laufen, einschließlich der Befehle, die der Agent ausführt, könnten sie theoretisch lesen. Wenn die Linux-Terminal-Version (auch im Headless-Modus) keinen verfügbaren Schlüsselbund findet oder die Windows-Anmeldesitzung keinen Anmeldeinformationssatz hat (etwa bei manchen SSH- oder WinRM-Sitzungen), werden API Key stattdessen in einer unverschlüsselten lokalen Datei gespeichert; die Terminal-Version weist dich darauf hin; siehe [PRIVACY.md](PRIVACY.md).

**Lässt es sich neben der Team-Version auf demselben Computer installieren?**
Ja, die Daten beider Versionen sind vollständig getrennt.

## Lizenz

StablEdge Me steht unter der [Functional Source License 1.1 (ALv2 Future License)](LICENSE).

- Du darfst es für jeden Zweck nutzen, kopieren, ändern und weitergeben, **die einzige Ausnahme ist konkurrierende Nutzung**: es oder etwas funktional im Wesentlichen Gleiches als kommerzielles Produkt oder als Service an andere anzubieten.
- Eigennutzung, Nutzung innerhalb eines Unternehmens, nicht-kommerzielle Lehre und Forschung sowie professionelle Dienstleistungen für Lizenznehmer sind ausdrücklich erlaubt.
- **Zwei Jahre nach der Veröffentlichung einer Version wird diese Version zusätzlich unter [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) angeboten**, und die oben genannte Einschränkung entfällt.

Drittanbieterdateien im Repository (z. B. FFmpeg, Schriftarten, Icons, geänderter Drittanbieter-Code) stehen unter ihren eigenen Lizenzen; FSL gilt für sie nicht, und sie werden auch nicht zu Apache-2.0. Die Liste steht in [NOTICE](NOTICE).

Die Namen und Logos „StablEdge“, „StablEdge Me“ und „稳定岛“ sind Marken und fallen nicht unter die oben genannten Lizenzen. Verteilte geänderte Versionen dürfen den Namen und die Icons von StablEdge weiterverwenden, wenn auf der Über-Seite, der Download- oder Shop-Seite und in den Versionshinweisen „Geändert auf Basis von StablEdge Me, keine offizielle Version“ steht, die Änderer genannt werden, auf dieses Repository verlinkt wird und sie sich nicht als offizielle Version ausgeben. Die vollständigen Bedingungen stehen in [TRADEMARKS.md](TRADEMARKS.md).

## Mitwirken

Issues, Reproduktionsschritte und Design-Diskussionen sind willkommen. Derzeit **nehmen wir noch keine PRs an**: Das wird erst nach Inkrafttreten der Contributor License Agreement (CLA) geöffnet. Details stehen in [CONTRIBUTING.md](CONTRIBUTING.md).

Wenn du ein Sicherheitsproblem entdeckst, melde es bitte privat gemäß [SECURITY.md](SECURITY.md) und öffne kein öffentliches Issue.

## Kontakt

<img src="docs/images/wechat-qr.png" alt="WeChat-QR-Code" width="180" align="right" />

- Webseite: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: Scan den QR-Code rechts, um Freund zu werden
- E-Mail: [iout@live.com](mailto:iout@live.com)
- Fragen und Vorschläge: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Star-Verlauf

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Star-Verlauf-Diagramm" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Danksagungen

StablEdge Me steht auf den Schultern dieser Projekte: [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org).

---

© 2026 杭州外脑知能科技有限公司
