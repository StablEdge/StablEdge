<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: ein KI-Agent, der auf deinem Computer tatsächlich Arbeit erledigt" width="880" />
</p>

<p align="center">
  Schreibe mit deinen eigenen Modellen Code, behebe Bugs und führe Tests aus, dazu Dateien, Browser und Office-Dokumente; große Aufgaben verteilst du auf ein Team aus Sub-Agenten, die jeweils einen eigenen Branch öffnen und parallel arbeiten.<br/>
  Kein Konto. Deine Daten laufen niemals über unsere Server.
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
  <a href="#get-started-in-three-steps">Loslegen</a> ·
  <a href="#how-it-works">So funktioniert's</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="CONTRIBUTING.md">Mitwirken</a>
</p>

## Warum StablEdge Me

**Deine Modelle, dein Rechner.**
Verbinde OpenAI, Anthropic, DeepSeek, Qwen, Kimi und weitere Anbieter, jede OpenAI- oder Anthropic-kompatible API oder lokale Modelle über Ollama, vLLM und LM Studio. Der Modellkern läuft als lokaler Prozess neben der App und schickt Anfragen direkt an den Anbieter. API-Schlüssel liegen im Anmeldeinformationsspeicher deines Systems und gelangen niemals in den Kontext des Modells. Jeder Schlüssel wird nur an die Adresse gesendet, für die er gespeichert wurde; ändert sich diese Adresse, wirst du vorher gefragt.

**Code schreiben wie mit einem Engineering-Team.**
Der Agent liest erst das ganze Repository, bevor er loslegt: Er ändert Code, führt Builds und Tests aus, liest die Fehler und behebt sie, bis alles durchläuft. Code-Editor und Terminal sind eingebaut; Commits, Branches und Konfliktlösung in Git beherrscht er ebenfalls; jede Unterhaltung kann einen eigenen Worktree öffnen, ohne deine laufenden Änderungen anzufassen. Wenn GitHub Actions oder GitLab CI fehlschlägt, liest er die Fehlerprotokolle, behebt das Problem und startet neu. Über SSH kann er auch auf entfernten Servern arbeiten. Leg eine Regeldatei ins Projekt, und er schreibt Code nach den Konventionen deines Teams.

**Und nicht nur Code.**
Dateien, Browser sowie Word-, Excel- und PowerPoint-Dateien lassen sich direkt bearbeiten. Jede Änderung wird pro Unterhaltung aufgezeichnet und kann vollständig oder teilweise rückgängig gemacht werden. Bei riskanten Aktionen fragt er vorher um deine Bestätigung.

**Ein Agent, ein ganzes Team.**
Verteile eine große Aufgabe auf Sub-Agenten, die parallel laufen. Recherche-Agenten arbeiten nur lesend und schreiben Berichte. Entwickler-Agenten ändern Code auf ihren eigenen isolierten Git-Branches, damit sie sich nie gegenseitig überschreiben, und ihre Arbeit wird nach der Prüfung in deinen Arbeitsbereich zusammengeführt.

**Er erweitert sich selbst.**
Skills, Plugins und MCP-Server werden alle unterstützt. Der Agent kann dir ein neues Plugin oder einen neuen Skill schreiben. Codeänderungen werden erst geladen, nachdem du sie genehmigt hast, und du kannst jederzeit auf die vorherige Version zurückrollen.

**Er merkt sich Dinge und findet sie wieder.**
Eine lokale Wissensbasis indexiert deine Dokumente, ohne sie hochzuladen. Das Langzeitgedächtnis speichert deine Vorlieben und Projektkonventionen. Unterhaltungen sind vollständig durchsuchbar und können nach Zeitplan laufen.

**Auch außerhalb deines Schreibtischs.**
Steuere deinen Computer zu Hause über IM-Kanäle.

**Wisse, was du ausgibst.**
Tokens und Kosten nach Tag, Modell und Unterhaltung. Gib die Preise selbst ein oder lass den Agenten sie aus der offiziellen Preisliste des Anbieters übernehmen.

## Demos

**Erster Start: Modell verbinden und mit dem Chatten loslegen**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Modellanbindung beim ersten Start" width="880" /></p>

**Sub-Agenten ändern Code parallel auf ihren eigenen Branches und werden nach der Prüfung zusammengeführt**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-Agenten arbeiten parallel" width="880" /></p>

**Einen Ordner mit Rechnungs-PDFs mit einem Satz in eine Excel-Zusammenfassung verwandeln**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Rechnungen in Excel zusammengefasst" width="880" /></p>

**Im Plugin-Erstellungsmodus schreibt der Agent sich selbst ein Plugin, das erst nach deiner Genehmigung geladen wird**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="Der Agent schreibt ein Plugin" width="880" /></p>

**Der Agent steuert einen Browser, um für dich etwas nachzuschlagen**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="Der Agent steuert einen Browser" width="880" /></p>

## Ein schneller Überblick

|                                                                                                                                                         |                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="Parallele Sub-Agenten" /> **Parallele Sub-Agenten**: getrennte Branches, nach der Prüfung zusammengeführt  | <img src="docs/images/agent-office-en.png" alt="Agent bearbeitet Excel" /> **Office-Bearbeitung**: Änderungen direkt in der Tabelle, Zelle für Zelle |
| <img src="docs/images/providers-en.png" alt="Modelle und Anbieter" /> **Modelle und Anbieter**: geführte Einrichtung, Schlüssel landen im Schlüsselbund | <img src="docs/images/usage-en.png" alt="Nutzung und Kosten" /> **Nutzung und Kosten**: nach Tag, Modell und Unterhaltung                            |

## Funktionen

**Agent**

- Mehrere Unterhaltungen und Projekt-Arbeitsbereiche; Unterhaltungen können sich gegenseitig Nachrichten schicken, um zusammenzuarbeiten
- Sub-Agenten für Recherche, schnelle Auskünfte und konkrete Codeänderungen; sie laufen parallel im Hintergrund und melden sich automatisch zurück
- Geplante Aufgaben, die eine Unterhaltung zu einer festgelegten Zeit starten
- Langzeitgedächtnis für persönliche Vorlieben, Projektkonventionen und Lehren aus der Vergangenheit

**Coding**

- Das ganze Repository lesen, Code ändern, Builds und Tests ausführen und weiterbeheben, bis die Fehler weg sind
- Eingebauter Code-Editor und Terminal (PowerShell, CMD, bash); lange Aufgaben laufen im Hintergrund und benachrichtigen dich, wenn sie fertig sind
- Git: Commits, Branches und Konfliktlösung; jede Unterhaltung kann einen eigenen Worktree öffnen
- Sub-Agenten ändern Code auf eigenen Branches; prüfe den Diff und führe ihn dann in deinen Arbeitsbereich zusammen
- CI: Status und Fehlerprotokolle von GitHub Actions und GitLab CI prüfen, nach dem Beheben neu starten
- SSH-Remoteprojekte: Dateien lesen und schreiben und Befehle auf einem Server ausführen
- Projekt-Regeldatei: Code folgt deinen Konventionen; Secrets für Befehle kommen aus Umgebungsvariablen und landen nie in der Unterhaltung

**Arbeiten auf deinem Computer**

- Dateien: lesen, schreiben und durchsuchen, mit Rückgängig-Funktion
- Browser: Der Agent hat seinen eigenen Hintergrund-Browser und kann auch auf der Seite arbeiten, die du gerade ansiehst
- Office: Word-, Excel- und PowerPoint-Dateien direkt lesen und bearbeiten, mit Versions-Snapshots

**Modelle**

- Lokal: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Cloud: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, plus jede OpenAI- oder Anthropic-kompatible API (einschließlich Gateways wie New API)

- Nutzungs- und Kostenübersicht mit getrennt berechneten Preisen für Eingabe, Ausgabe, Cache und Reasoning

**Erweiterungen**

- Skills: integrierte Skills für Word, Excel, PowerPoint, PDF, das Schreiben von Skills, das Erstellen von Plugins und das Gestalten von Themes; weitere per URL, GitHub oder ZIP-Datei installieren
- Plugins, die eine eigene Oberfläche und eigene Fenster haben können
- MCP: jeden MCP-Server verbinden
- Themes: baue dein eigenes Theme-Paket

**Oberfläche**

- 15 Sprachen in der Oberfläche
- Mehrere Fenster, helles und dunkles Theme

<a id="get-started-in-three-steps"></a>

## In drei Schritten loslegen

1. **Installieren**: Lade das Paket für deine Plattform von [Releases](https://github.com/stabledge/stabledge/releases/latest) herunter.
2. **Modell verbinden**: Wähle im Assistenten für den ersten Start einen Anbieter, füge deinen API-Schlüssel ein, führe den Test aus und wähle ein Standardmodell. Lokale Modelle brauchen keinen Schlüssel.
3. **Gib ihm eine Aufgabe**, zum Beispiel:
   - "Finde heraus, warum sich dieses Projekt nicht bauen lässt, behebe es und erkläre, was du geändert hast."
   - "Fasse die Rechnungs-PDFs in diesem Ordner in einer Excel-Datei zusammen, ein Blatt pro Monat."
   - "Recherchiere die Preise dieser drei Wettbewerber und schreibe einen einseitigen Vergleich mit Quellen."

## Du willst keine Modelle selbst einrichten? Probier StablEdge

StablEdge ist die Edition, die wir für dich betreiben – **für Unternehmen und Privatpersonen verfügbar**. Registriere dich und leg los: Die Modelle sind bereits verbunden und werden nach Nutzung abgerechnet, du musst also keine Anbieter auswählen und keine API-Schlüssel verwalten. Sie hat außerdem Teamfunktionen: Aufgaben an KI-Mitarbeitende zuweisen, sie auf einem Board prüfen, mit Kolleginnen und Kollegen zusammenarbeiten und eine Wissensbasis teilen. Unternehmen können sie auch im eigenen Haus betreiben.

<p>
  <a href="https://www.stabledge.com/download/"><b>StablEdge herunterladen</b></a> ·
  <a href="https://www.stabledge.com/product/">Sieh dir an, was es kann</a> ·
  <a href="https://www.stabledge.com/pricing/">Preise</a>
</p>

## Plattformen

| Plattform                    | Paket                       | Verfügbar ab                |
| ---------------------------- | --------------------------- | --------------------------- |
| Windows 10 / 11 (x64)        | `.exe`                      | 0.4.6                       |
| Linux (x64)                  | `.deb`, `.rpm`              | 0.4.6                       |
| macOS (Apple silicon, Intel) | `.dmg`                      | später zu 0.4.6 hinzugefügt |
| Nur Terminal (TUI)           | Dateien mit `-tui` im Namen | ein späteres Release        |

Die Desktop-App sucht automatisch nach Updates, und jedes Update wird per Signatur überprüft. Me hält sein Datenverzeichnis und seine Schlüsselbund-Einträge getrennt von StablEdge Team, sodass beide auf demselben Computer installiert werden können.

<a id="how-it-works"></a>

## So funktioniert's

```mermaid
flowchart LR
  UI["UI<br/>React"] <--> Host["Host<br/>Rust · Tauri"]
  Host <--> Agent["Agent-Engine<br/>Python"]
  Agent --> Core["Modellkern<br/>lokaler Prozess · mh/"]
  Core --> P1["Cloud-Anbieter"]
  Core --> P2["Lokale Modelle"]
  Host --- KC[("Systemschlüsselbund")]
  Host --- FS[("Dateien · Terminal · Browser")]
```

- **Host (Rust)**: Jede Datei-, Terminal- und Netzwerkoperation läuft darüber. Er prüft Pfade, schützt die eigenen Verzeichnisse der App, lässt riskante Aktionen erst nach deiner Genehmigung zu und verwaltet den Schlüsselbund. Der Agent kann ihn nicht umgehen.
- **Agent-Engine (Python)**: Unterhaltungen, Tool-Aufrufe, Sub-Agenten, Gedächtnis und die Wissensbasis.
- **Modellkern (`mh/`)**: eine Schnittstelle für alle Anbieter, plus Nutzung und Kosten für jeden Aufruf. Er läuft nur auf deinem Rechner; der Host übergibt ihm die API-Schlüssel, und der Agent sieht sie nie.

## Datenschutz und Netzwerkzugriff

Me braucht kein Konto. Deine Unterhaltungen, Dateien, Wissensbasis und API-Schlüssel bleiben auf deinem Computer.

Me verbindet sich nur mit:

| Wohin                                      | Wann                                                                                                                                                                                                                                                                                                                                                                                                            | Was gesendet wird                                                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Die von dir konfigurierten Modellanbieter  | Bei jedem Modellaufruf                                                                                                                                                                                                                                                                                                                                                                                          | Diese Anfrage, direkt an den Anbieter gesendet                                                                                                                    |
| `github.com` (und GitHubs Download-Server) | Update-Prüfungen und Downloads                                                                                                                                                                                                                                                                                                                                                                                  | Nichts über dich; es werden nur das Update-Manifest, der Update-Hinweis und der signierte Installer heruntergeladen                                               |
| `stabledge.cn`                             | Update-Prüfungen und Downloads; Spiegel für Festlandchina, der nur verwendet wird, wenn GitHub nicht erreichbar ist                                                                                                                                                                                                                                                                                             | Wie bei github.com: nichts über dich; es werden nur das Update-Manifest, der Update-Hinweis und der signierte Installer heruntergeladen                           |
| `stats.stabledge.com`                      | Nicht in 0.4.6. Ab der nächsten Version: höchstens einmal pro Tag                                                                                                                                                                                                                                                                                                                                               | Anonyme Nutzungsstatistiken, siehe unten                                                                                                                          |
| `stats.stabledge.com`                      | Nicht in 0.4.6. Ab der nächsten Version: nur wenn du Feedback sendest                                                                                                                                                                                                                                                                                                                                           | Das Feedback, das du schreibst, siehe [PRIVACY.md](PRIVACY.md#feedback-window-notice)                                                                             |
| `relay.stabledge.com`                      | In 0.4.6 noch nicht in Betrieb (bis dahin lassen sich Telefone nur im selben lokalen Netzwerk koppeln; sobald er läuft, ist kein Update nötig). Erst nach dem Koppeln eines Telefons: während des Koppelns oder solange ein gekoppeltes Telefon verbunden ist (die App hält dann eine Steuerverbindung offen). Die Telefonfunktion ist standardmäßig aktiv; bis du ein Telefon koppelst, wird nichts verbunden. | Nachrichten zwischen deinem Telefon und deinem Computer, über ein verschlüsseltes Relay, das keine Daten speichert                                                |
| Dein lokales Netzwerk (eingehend)          | Nach dem Koppeln eines Telefons, solange die Telefonfunktion aktiv ist                                                                                                                                                                                                                                                                                                                                          | Die App lauscht auf einem TLS-Port, den nur gekoppelte Telefone nutzen können, und sendet deinen Computernamen und deine Unterhaltungen an das gekoppelte Telefon |

Wenn einer dieser Dienste nicht erreichbar ist (offline, abgeschottetes Netzwerk), arbeitet Me weiter und zeigt keine Fehler an. Um alle Telefonverbindungen zu trennen, schalte im Panel "StablEdge für Smartphone" die Option "Smartphone-Verbindungen zulassen" aus; alle Telefone werden dann sofort getrennt und die App lauscht nicht mehr auf dem Port im lokalen Netzwerk.

Funktionen wie Websuche, Drittanbieter-Skills, Chatkanäle und Plugins mit lokalen Modellen verbinden sich nur dann mit ihren eigenen Adressen, wenn du sie nutzt. Die vollständige Liste steht in [PRIVACY.md](PRIVACY.md).

### Anonyme Nutzungsstatistiken

**StablEdge Me 0.4.6 sendet keine Nutzungsstatistiken und hat kein Feedback-Fenster. Beides kommt in der nächsten Version.**

Ab der nächsten Version sendet die App höchstens einmal pro Tag einen anonymen Ping. **Er ist standardmäßig aktiv und kann in den Einstellungen nicht deaktiviert werden**; selbst kompilierte Builds senden ihn ebenfalls. Er enthält nur: eine zufällige Installations-ID, Produkt, Build-Linie, Version, Betriebssystemtyp, Prozessorarchitektur, Paketquelle, ob dies der erste Start ist und die vorherige Version direkt nach einem Upgrade. Der Server leitet das Land oder die Region aus der Netzwerkadresse ab und verwirft die Adresse danach.

**Keine persönlichen Daten**: keine Konten, E-Mail-Adressen, Telefonnummern, Geräte-IDs, Computer- oder Benutzernamen, Hardware-Kennungen, Dateien, Pfade, Unterhaltungen oder irgendetwas, das du eingibst.

Protokoll-Feldnamen und Beispiele, Aufbewahrung und wie die Server innerhalb und außerhalb Chinas mit den Daten umgehen: siehe [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Roadmap

- [x] Desktop-App für Windows und Linux (0.4.6)
- [ ] Desktop-App für macOS (später zu 0.4.6 hinzugefügt)
- [ ] Sprachtranskription, Bild- und Videoerzeugung mit deinen eigenen Anbietern (0.4.7)
- [ ] Kommandozeilenwerkzeug `seme`
- [ ] Reine Terminal-TUI
- [ ] Mobile Begleit-App (Koppeln und Verbinden von Telefonen sind in der Desktop-App bereits eingebaut und standardmäßig aktiv; die Telefon-App ist noch nicht öffentlich erschienen)

Dir fehlt etwas? Sag es uns in einem [Issue](https://github.com/stabledge/stabledge/issues).

<a id="faq"></a>

## Häufige Fragen

**Ist das Open Source?**
Es ist [Fair Source](https://fair.io): Der Quellcode ist vollständig öffentlich, und du kannst ihn frei nutzen, verändern und weitergeben, solange du damit kein konkurrierendes kommerzielles Produkt oder keinen konkurrierenden kommerziellen Dienst baust. Zwei Jahre nach jeder Veröffentlichung wird diese automatisch zu Apache-2.0, einer Standard-Open-Source-Lizenz.

**Kann ich es bei der Arbeit verwenden? Kostet es etwas?**
Ja, und es ist kostenlos. Die interne Nutzung in einem Unternehmen ist von der Lizenz ausdrücklich erlaubt.

**Brauche ich ein Konto?**
Nein. Me hat keine Konten: Installieren, Modell verbinden und loslegen.

**Kann es vollständig offline laufen?**
Mit lokalen Modellen (Ollama, vLLM und so weiter) brauchen Unterhaltungen kein Internet. Nur Update-Prüfungen brauchen das Internet; 0.4.6 sendet keine Nutzungsstatistiken, und ab der nächsten Version werden sie auch gesendet, wenn du online bist.

**Sind meine API-Schlüssel sicher?**
Schlüssel werden im Anmeldeinformationsspeicher deines Betriebssystems gespeichert, nie in Konfigurationsdateien, und sie gelangen nie in den Kontext des Modells. Jeder Schlüssel wird nur an die Adresse gesendet, die du beim Speichern bestätigt hast. Das ist aber keine harte Isolierung: Programme, die als dein Benutzer laufen, einschließlich der Befehle, die der Agent ausführt, könnten den Anmeldeinformationsspeicher grundsätzlich lesen. Bei Nutzung über SSH oder WinRM fallen die Schlüssel auf Klartextdateien zurück; siehe [PRIVACY.md](PRIVACY.md).

**Kann ich es neben StablEdge Team installieren?**
Ja. Ihre Daten werden vollständig getrennt gehalten.

## Lizenz

StablEdge Me wird unter der [Functional Source License 1.1, ALv2 Future License](LICENSE) lizenziert.

- Du darfst es für jeden Zweck nutzen, kopieren, verändern und weitergeben, **außer für eine Wettbewerbsnutzung (Competing Use)**: es anderen als kommerzielles Produkt oder als kommerziellen Dienst anzubieten, sei es unverändert oder in einer im Wesentlichen ähnlichen Form.
- Persönliche Nutzung, interne Nutzung in deinem Unternehmen, nicht-kommerzielle Bildung und Forschung sowie professionelle Dienstleistungen für Lizenznehmer sind ausdrücklich erlaubt.
- **Zwei Jahre nach jeder Veröffentlichung ist diese Veröffentlichung auch unter [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) verfügbar**, ohne die obige Einschränkung.

Drittanbieter-Dateien in diesem Repository (etwa FFmpeg, Schriftarten, Icons und veränderter Drittanbieter-Code) stehen unter ihren eigenen Lizenzen. Die FSL gilt nicht für sie, und sie wechseln auch nicht zu Apache-2.0. Die Liste steht in [NOTICE](NOTICE).

"StablEdge", "StablEdge Me", "稳定岛" und die Logos sind Marken und nicht von diesen Lizenzen abgedeckt. Geänderte Builds dürfen den Namen und das Symbol von StablEdge behalten, wenn die About-Seite, die Download- oder Store-Seite und die Versionshinweise "Modifizierte Version von StablEdge Me — kein offizieller Build" (Modified from StablEdge Me — not an official build) angeben, wer die Änderungen gemacht hat, auf dieses Repository verlinken und sich nicht als offiziell bezeichnen. Die vollständigen Bedingungen stehen in [TRADEMARKS.md](TRADEMARKS.md).

## Mitwirken

Issues, Reproduktionsbeispiele und Design-Diskussionen sind willkommen. **Pull Requests werden noch nicht angenommen**; sie werden geöffnet, sobald unsere Contributor License Agreement (CLA) in Kraft ist. Siehe [CONTRIBUTING.md](CONTRIBUTING.md).

Um ein Sicherheitsproblem zu melden, folge [SECURITY.md](SECURITY.md). Bitte öffne kein öffentliches Issue.

## Kontakt

<img src="docs/images/wechat-qr.png" alt="WeChat-QR-Code" width="180" align="right" />

- Webseite: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: Scanne den QR-Code rechts
- E-Mail: [iout@live.com](mailto:iout@live.com)
- Bugs und Ideen: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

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

StablEdge Me steht auf den Schultern von [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), dem [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org) und [Git for Windows](https://gitforwindows.org).

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
