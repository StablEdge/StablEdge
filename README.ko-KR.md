<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: 실제로 내 컴퓨터에서 일을 해내는 AI 에이전트" width="880" />
</p>

<p align="center">
  원하는 모델로 코드를 쓰고 버그를 고치고 테스트를 돌리며, 파일과 브라우저, Office 문서도 다룹니다. 큰 작업은 서브 에이전트 팀이 각자 브랜치를 열어 병렬로 처리합니다.<br/>
  계정이 필요 없습니다. 데이터는 저희 서버를 거치지 않습니다.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <b>한국어</b> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="StablEdge Me 메인 창" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>웹사이트</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>다운로드</b></a> ·
  <a href="#get-started-in-three-steps">시작하기</a> ·
  <a href="#how-it-works">작동 방식</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="CONTRIBUTING.md">기여하기</a>
</p>

## StablEdge Me를 선택하는 이유

**내 모델, 내 컴퓨터에서.**
OpenAI, Anthropic, DeepSeek, Qwen, Kimi 등 여러 제공업체나 OpenAI 호환·Anthropic 호환 API에 연결하거나, Ollama, vLLM, LM Studio를 통해 로컬 모델을 사용할 수 있습니다. 모델 코어는 앱과 함께 로컬 프로세스로 실행되며 요청을 제공업체로 바로 보냅니다. API 키는 운영체제 자격 증명 저장소에 저장되고 모델의 컨텍스트에 들어가지 않습니다. 각 키는 저장할 때 지정한 주소로만 전송되며, 주소가 바뀌면 먼저 확인을 받습니다.

**엔지니어링 팀을 이끌듯 코드를 씁니다.**
에이전트는 저장소 전체를 먼저 읽고 나서 움직입니다. 코드를 고치고, 빌드와 테스트를 돌리고, 오류를 읽으며 통과할 때까지 계속 고칩니다. 코드 편집기와 터미널이 들어 있고, Git 커밋, 브랜치, 충돌 해결도 합니다. 대화마다 자체 워크트리를 열 수 있어 작업 중인 변경 사항을 건드리지 않습니다. GitHub Actions나 GitLab CI가 실패하면 실패 로그를 읽고 고친 뒤 다시 실행합니다. SSH로 원격 서버에서 작업할 수도 있습니다. 프로젝트에 규칙 파일을 두면 팀의 규약대로 코드를 씁니다.

**코드만 쓰는 건 아닙니다.**
파일, 브라우저, Word, Excel, PowerPoint도 직접 편집합니다. 모든 변경은 대화별로 기록되며 전체 또는 일부를 되돌릴 수 있습니다. 위험한 작업은 먼저 승인을 요청합니다.

**에이전트 하나로, 팀 전체를.**
큰 작업을 병렬로 실행되는 서브 에이전트에게 나눠 맡길 수 있습니다. 리서처는 읽기 전용으로 조사해 보고서를 쓰고, 빌더는 각자의 분리된 git 브랜치에서 코드를 바꾸므로 서로 덮어쓰지 않으며, 작업은 리뷰 후 작업 공간으로 병합됩니다.

**스스로 기능을 확장합니다.**
스킬, 플러그인, MCP 서버를 모두 지원합니다. 에이전트가 새 플러그인이나 스킬을 만들 수 있습니다. 코드 변경은 승인한 뒤에만 로드되며, 언제든 이전 버전으로 되돌릴 수 있습니다.

**기억하고, 찾아냅니다.**
로컬 지식 베이스는 문서를 업로드하지 않고도 색인을 만듭니다. 장기 기억은 선호도와 프로젝트 규칙을 보관합니다. 대화는 전체 검색이 가능하고 예약 실행도 할 수 있습니다.

**자리를 비울 때도.**
IM 채널로 집 컴퓨터를 제어할 수 있습니다.

**지출을 알 수 있습니다.**
날짜별, 모델별, 대화별 토큰과 비용을 보여 줍니다. 가격은 직접 입력하거나, 에이전트가 제공업체의 공식 가격표에서 대신 채워 넣게 할 수 있습니다.

## 데모

**첫 실행: 모델 연결하고 대화 시작하기**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="첫 실행 시 모델 연결" width="880" /></p>

**서브 에이전트가 각자 브랜치에서 병렬로 코드를 바꾸고, 리뷰 후 병합**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="병렬로 작업하는 서브 에이전트" width="880" /></p>

**청구서 PDF 폴더를 한 문장으로 Excel 요약표로**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="청구서를 Excel로 정리" width="880" /></p>

**플러그인 제작 모드에서는 에이전트가 자기 플러그인을 직접 쓰고, 승인한 뒤에만 로드됩니다**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="플러그인을 만드는 에이전트" width="880" /></p>

**에이전트가 브라우저를 다뤄 필요한 정보를 찾아 줍니다**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="브라우저를 다루는 에이전트" width="880" /></p>

## 한눈에 보기

|                                                                                                                                   |                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="병렬 서브 에이전트" /> **병렬 서브 에이전트**: 브랜치를 분리해 진행하고 리뷰 후 병합 | <img src="docs/images/agent-office-en.png" alt="에이전트가 Excel을 편집" /> **Office 편집**: 스프레드시트에서 셀 단위로 바로 수정 |
| <img src="docs/images/providers-en.png" alt="모델과 제공업체" /> **모델과 제공업체**: 안내에 따른 설정, 키는 키체인에 저장        | <img src="docs/images/usage-en.png" alt="사용량과 비용" /> **사용량과 비용**: 날짜별·모델별·대화별                                |

## 기능

**에이전트**

- 여러 대화와 프로젝트 작업 공간; 대화끼리 메시지를 주고받으며 협업
- 리서치, 간단한 조회, 실제 코드 수정을 맡는 서브 에이전트; 백그라운드에서 병렬로 실행되고 자동으로 결과를 보고
- 정해진 시간에 대화를 시작하는 예약 작업
- 개인 선호도, 프로젝트 규칙, 배운 점을 보관하는 장기 기억

**코딩**

- 저장소 전체를 읽고 코드를 고치고 빌드와 테스트를 돌리며, 오류가 없어질 때까지 계속 고침
- 코드 편집기와 터미널 내장(PowerShell, CMD, bash); 오래 걸리는 작업은 백그라운드에서 실행되고 끝나면 알려 줌
- Git: 커밋, 브랜치, 충돌 해결; 대화마다 독립적인 워크트리를 열 수 있음
- 서브 에이전트가 각자 독립된 브랜치에서 고치고, diff를 리뷰한 뒤 작업 공간으로 병합
- CI: GitHub Actions, GitLab CI의 상태와 실패 로그를 확인하고, 고친 뒤 다시 실행
- SSH 원격 프로젝트: 서버에서 파일을 읽고 쓰고 명령 실행
- 프로젝트 규칙 파일: 팀 규약대로 코드 작성; 명령에 필요한 비밀 값은 환경 변수로 넘기고 대화에는 넣지 않음

**컴퓨터에서 하는 작업**

- 파일: 읽기, 쓰기, 검색, 실행 취소
- 브라우저: 에이전트 전용 백그라운드 브라우저를 가지고 있으며, 지금 보고 있는 페이지에서도 작업 가능
- Office: Word, Excel, PowerPoint 파일을 직접 읽고 편집, 버전 스냅샷 지원

**모델**

- 로컬: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- 클라우드: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, 그리고 모든 OpenAI 호환·Anthropic 호환 API(New API 같은 게이트웨이 포함)

- 입력, 출력, 캐시, 추론을 따로 계산하는 사용량 및 비용 추적

**확장**

- 스킬: Word, Excel, PowerPoint, PDF용 기본 스킬, 스킬 작성, 플러그인 작성, 테마 제작; URL, GitHub 또는 zip 파일에서 추가 설치
- 플러그인: 자체 UI와 창을 가질 수 있음
- MCP: 모든 MCP 서버 연결
- 테마: 직접 테마 팩 제작

**인터페이스**

- 15개 UI 언어
- 다중 창, 라이트 및 다크 테마

<a id="get-started-in-three-steps"></a>

## 세 단계로 시작하기

1. **설치**: [Releases](https://github.com/stabledge/stabledge/releases/latest)에서 내 플랫폼에 맞는 패키지를 내려받습니다.
2. **모델 연결**: 첫 실행 마법사에서 제공업체를 고르고 API 키를 붙여 넣은 다음 테스트를 실행하고 기본 모델을 선택합니다. 로컬 모델은 키가 필요 없습니다.
3. **작업 맡기기**, 예를 들면:
   - "이 프로젝트가 빌드되지 않는 이유를 찾아서 고치고, 뭘 바꿨는지 설명해 줘."
   - "이 폴더의 청구서 PDF를 하나의 Excel 파일로 정리해 줘. 시트는 월별로 나눠서."
   - "이 세 경쟁사의 가격을 조사해서 출처가 있는 한 페이지 비교표를 써 줘."

## 모델 설정이 귀찮다면? StablEdge를 사용해 보세요

StablEdge는 저희가 대신 운영해 주는 에디션이며, **기업과 개인 모두 사용할 수 있습니다**. 가입하면 바로 작업을 시작할 수 있습니다. 모델이 이미 연결되어 있고 사용한 만큼만 과금되므로 제공업체를 고르거나 API 키를 관리할 필요가 없습니다. 팀 기능도 있습니다. AI 워커에게 작업을 배정하고 보드에서 검토하며, 동료와 협업하고 지식 베이스를 공유할 수 있습니다. 기업용 비공개 배포도 지원합니다.

<p>
  <a href="https://www.stabledge.com/download/"><b>StablEdge 다운로드</b></a> ·
  <a href="https://www.stabledge.com/product/">할 수 있는 일 보기</a> ·
  <a href="https://www.stabledge.com/pricing/">요금</a>
</p>

## 플랫폼

| 플랫폼                       | 패키지                      | 제공 시작           |
| ---------------------------- | --------------------------- | ------------------- |
| Windows 10 / 11 (x64)        | `.exe`                      | 0.4.6               |
| Linux (x64)                  | `.deb`, `.rpm`              | 0.4.6               |
| macOS (Apple silicon, Intel) | `.dmg`                      | 0.4.6에서 추후 추가 |
| 터미널 전용 (TUI)            | 이름에 `-tui`가 포함된 파일 | 이후 릴리스         |

데스크톱 앱은 자동으로 업데이트를 확인하고, 모든 업데이트는 서명으로 검증됩니다. Me는 데이터 디렉터리와 키체인 항목을 StablEdge Team과 분리해서 보관하므로 한 컴퓨터에 둘 다 설치할 수 있습니다.

<a id="how-it-works"></a>

## 작동 방식

```mermaid
flowchart LR
  UI["UI<br/>React"] <--> Host["호스트<br/>Rust · Tauri"]
  Host <--> Agent["에이전트 엔진<br/>Python"]
  Agent --> Core["모델 코어<br/>로컬 프로세스 · mh/"]
  Core --> P1["클라우드 제공업체"]
  Core --> P2["로컬 모델"]
  Host --- KC[("시스템 키체인")]
  Host --- FS[("파일 · 터미널 · 브라우저")]
```

- **호스트(Rust)**: 모든 파일, 터미널, 네트워크 작업이 이곳을 거칩니다. 경로를 검증하고, 앱 자체 디렉터리를 보호하고, 위험한 작업을 승인 절차 뒤에 두고, 키체인을 다룹니다. 에이전트는 이를 우회할 수 없습니다.
- **에이전트 엔진(Python)**: 대화, 도구 호출, 서브 에이전트, 기억, 지식 베이스.
- **모델 코어(`mh/`)**: 모든 제공업체를 하나의 인터페이스로 묶고, 호출마다 사용량과 비용을 계산합니다. 내 컴퓨터에서만 실행되며 API 키는 호스트가 넘겨주므로 에이전트는 키를 볼 수 없습니다.

## 개인정보 보호와 네트워크 접속

Me는 계정이 필요 없습니다. 대화, 파일, 지식 베이스, API 키는 내 컴퓨터에만 남습니다.

Me가 연결하는 곳은 다음과 같습니다:

| 연결 대상                               | 시점                                                                                                                                                                                                                                                                                                                                                       | 전송 내용                                                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 직접 설정한 모델 제공업체               | 모든 모델 호출                                                                                                                                                                                                                                                                                                                                             | 해당 요청을 제공업체로 직접 전송                                                                                           |
| `github.com`(및 GitHub의 다운로드 서버) | 업데이트 확인 및 다운로드                                                                                                                                                                                                                                                                                                                                  | 사용자에 관한 정보는 전송하지 않음. 업데이트 매니페스트, 업데이트 알림, 서명된 설치 프로그램만 내려받음                    |
| `stabledge.cn`                          | 업데이트 확인 및 다운로드; 중국 본토용 미러, GitHub에 연결할 수 없을 때만 사용                                                                                                                                                                                                                                                                             | github.com과 동일: 사용자에 관한 정보는 전송하지 않음. 업데이트 매니페스트, 업데이트 알림, 서명된 설치 프로그램만 내려받음 |
| `stats.stabledge.com`                   | 0.4.6에는 없음. 다음 버전부터 최대 하루 1회                                                                                                                                                                                                                                                                                                                | 익명 사용 통계, 아래 참조                                                                                                  |
| `stats.stabledge.com`                   | 0.4.6에는 없음. 다음 버전부터 피드백을 보낼 때만                                                                                                                                                                                                                                                                                                           | 작성한 피드백, [PRIVACY.md](PRIVACY.md#feedback-window-notice) 참조                                                        |
| `relay.stabledge.com`                   | 0.4.6에서는 아직 운영 전입니다(그전까지 휴대폰은 같은 로컬 네트워크에서만 페어링할 수 있으며, 운영이 시작되면 업그레이드 없이 연결됩니다). 휴대폰을 페어링한 뒤에만 연결합니다: 페어링 중이거나, 페어링한 휴대폰이 연결되어 있는 동안(이때 제어 연결 하나를 유지합니다). 휴대폰 기능은 기본으로 켜져 있으며, 휴대폰을 페어링하기 전에는 연결하지 않습니다. | 휴대폰과 컴퓨터 사이의 메시지. 데이터를 보관하지 않는 암호화 중계 서버를 거침                                              |
| 로컬 네트워크(수신)                     | 휴대폰을 페어링한 뒤 휴대폰 기능이 켜져 있는 동안                                                                                                                                                                                                                                                                                                          | 페어링한 휴대폰만 사용할 수 있는 TLS 포트를 로컬 네트워크에서 열고, 컴퓨터 이름과 대화 내용을 페어링한 휴대폰으로 보냅니다 |

이 서비스 중 하나에 연결할 수 없어도(오프라인, 격리된 네트워크 등) Me는 계속 작동하며 오류를 표시하지 않습니다. 모든 휴대폰 연결을 끊으려면 "StablEdge 모바일" 패널에서 "휴대폰 연결 허용"을 끄세요. 그러면 모든 휴대폰 연결이 즉시 끊기고 로컬 네트워크 포트의 수신 대기도 멈춥니다.

웹 검색, 서드파티 스킬, 채팅 채널, 로컬 모델을 쓰는 플러그인 같은 기능은 실제로 사용할 때만 각자의 주소에 연결합니다. 전체 목록은 [PRIVACY.md](PRIVACY.md)를 참조하세요.

### 익명 사용 통계

**StablEdge Me 0.4.6은 사용 통계를 보내지 않으며 피드백 창도 없습니다. 둘 다 다음 버전에 추가됩니다.**

다음 버전부터 앱은 하루 최대 한 번 익명 핑을 보냅니다. **기본으로 켜져 있으며 설정에서 끌 수 없습니다**. 직접 빌드한 것도 보냅니다. 포함되는 내용은 무작위 설치 ID, 제품, 빌드 라인, 버전, 운영체제 유형, 프로세서 아키텍처, 패키지 출처, 첫 실행 여부, 업그레이드 직후의 이전 버전뿐입니다. 서버는 네트워크 주소에서 국가나 지역을 판별한 뒤 주소를 폐기합니다.

**개인 데이터는 없습니다**: 계정, 이메일 주소, 전화번호, 기기 ID, 컴퓨터나 사용자 이름, 하드웨어 식별자, 파일, 경로, 대화, 입력한 내용 등은 전혀 보내지 않습니다.

프로토콜 필드 이름과 예시, 보관 기간, 중국 국내외 서버의 데이터 처리 방식은 [PRIVACY.md](PRIVACY.md#usage-statistics-fields)를 참조하세요.

## 로드맵

- [x] Windows 및 Linux 데스크톱 앱 (0.4.6)
- [ ] macOS 데스크톱 앱 (0.4.6에 추가)
- [ ] 원하는 제공업체로 하는 음성 인식, 이미지 및 동영상 생성 (0.4.7)
- [ ] 명령줄 도구 `seme`
- [ ] 터미널 전용 TUI
- [ ] 모바일 컴패니언 앱(데스크톱 앱에서 이미 휴대폰 페어링과 연결을 할 수 있고 기본으로 켜져 있습니다. 휴대폰 앱은 아직 공개되지 않았습니다)

빠진 기능이 있나요? [issue](https://github.com/stabledge/stabledge/issues)에서 알려 주세요.

<a id="faq"></a>

## 자주 묻는 질문

**오픈 소스인가요?**
[Fair Source](https://fair.io)입니다. 소스는 전부 공개되어 있고, 경쟁 상용 제품이나 서비스를 만드는 데 쓰지만 않으면 자유롭게 사용, 수정, 재배포할 수 있습니다. 각 릴리스는 2년 후에 표준 오픈 소스 라이선스인 Apache-2.0으로 자동 전환됩니다.

**회사에서 써도 되나요? 비용이 드나요?**
네, 무료입니다. 회사 내부 사용은 라이선스에서 명시적으로 허용합니다.

**계정이 필요한가요?**
아니요. Me에는 계정이 없습니다. 설치하고 모델을 연결하면 바로 시작할 수 있습니다.

**완전 오프라인으로 돌아가나요?**
로컬 모델(Ollama, vLLM 등)을 쓰면 대화에는 인터넷이 필요 없습니다. 인터넷이 필요한 건 업데이트 확인뿐입니다. 0.4.6은 사용 통계를 보내지 않으며, 다음 버전부터는 온라인일 때에도 통계를 보냅니다.

**API 키는 안전한가요?**
키는 운영체제 자격 증명 저장소에 저장되고 설정 파일에는 저장되지 않으며, 모델의 컨텍스트에도 들어가지 않습니다. 각 키는 저장할 때 확인한 주소로만 전송됩니다. 다만 이것은 강한 격리는 아닙니다. 사용자 권한으로 실행되는 프로그램, 즉 에이전트가 실행하는 명령도 이론적으로는 자격 증명 저장소를 읽을 수 있습니다. SSH나 WinRM으로 접속해 사용할 때는 키가 평문 파일로 저장되는 방식으로 돌아갑니다. [PRIVACY.md](PRIVACY.md)를 참조하세요.

**StablEdge Team과 함께 설치할 수 있나요?**
네. 데이터를 완전히 분리해서 보관합니다.

## 라이선스

StablEdge Me는 [Functional Source License 1.1, ALv2 Future License](LICENSE)에 따라 라이선스됩니다.

- **경쟁적 이용(Competing Use)**을 제외한 모든 목적으로 사용, 복사, 수정, 재배포할 수 있습니다. 경쟁적 이용이란 이 제품 또는 실질적으로 유사한 것을 상용 제품이나 서비스로 타인에게 제공하는 것입니다.
- 개인적 사용, 회사 내부 사용, 비상업적 교육 및 연구, 라이선시를 위한 전문 서비스는 명시적으로 허용됩니다.
- **각 릴리스는 2년 후 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)으로도 사용할 수 있으며**, 위 제한이 적용되지 않습니다.

이 저장소의 서드파티 파일(FFmpeg, 폰트, 아이콘, 수정된 서드파티 코드 등)은 각자의 라이선스를 따릅니다. FSL이 적용되지 않으며 Apache-2.0으로 바뀌지도 않습니다. 목록은 [NOTICE](NOTICE)에 있습니다.

"StablEdge", "StablEdge Me", "稳定岛" 및 로고는 상표이며 이 라이선스에 포함되지 않습니다. 수정한 빌드는 About 페이지, 다운로드 또는 스토어 페이지, 릴리스 노트에 "StablEdge Me에서 수정한 비공식 빌드"(Modified from StablEdge Me — not an official build)라고 밝히고, 수정한 사람을 적고, 이 저장소로 돌아가는 링크를 넣고, 공식이라고 자칭하지 않는 경우에 한해 StablEdge 이름과 아이콘을 계속 사용할 수 있습니다. 전체 조건은 [TRADEMARKS.md](TRADEMARKS.md)를 참조하세요.

## 기여하기

이슈, 재현 방법, 설계 논의는 언제나 환영합니다. **풀 리퀘스트는 아직 받지 않습니다**; Contributor License Agreement(CLA)가 시행되면 열겠습니다. [CONTRIBUTING.md](CONTRIBUTING.md)를 참조하세요.

보안 문제를 신고하려면 [SECURITY.md](SECURITY.md)를 따르세요. 공개 이슈는 열지 말아 주세요.

## 연락처

<img src="docs/images/wechat-qr.png" alt="위챗 QR 코드" width="180" align="right" />

- 웹사이트: [www.stabledge.com](https://www.stabledge.com/en/)
- 위챗: 오른쪽 QR 코드를 스캔
- 이메일: [iout@live.com](mailto:iout@live.com)
- 버그와 아이디어: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## 스타 히스토리

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="스타 히스토리 차트" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## 감사의 말

StablEdge Me는 [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org) 위에 서 있습니다.

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
