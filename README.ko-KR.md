<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: 실제로 내 컴퓨터에서 일을 해내는 AI Agent" width="880" />
</p>

<p align="center">
  StablEdge Me는 내 컴퓨터에서 실행되는 AI 어시스턴트입니다. 자체 모델을 연결해 코드를 수정하고, 테스트를 돌리고, 브라우저를 조작하거나 Word, Excel, PowerPoint 파일을 정리하게 하세요. 큰 작업은 서브 Agent에 나눠 병렬로 처리할 수 있습니다.<br/>
  StablEdge 계정을 등록할 필요 없이, 모델 요청은 내 컴퓨터에서 선택한 제공업체나 로컬 모델로 바로 전송됩니다.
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
OpenAI, Anthropic, DeepSeek, Qwen, Kimi 등의 제공업체, OpenAI 또는 Anthropic 호환 API, 또는 로컬의 Ollama, vLLM, LM Studio에 연결할 수 있습니다. 모델 코어는 앱과 함께 로컬 프로세스로 시작되고 요청은 제공업체로 바로 전송됩니다. API Key는 기본적으로 시스템 자격 증명 저장소에 저장되고 모델의 컨텍스트에 들어가지 않습니다. 또한 API Key는 저장했을 때의 주소로만 전송되며, 주소가 바뀌면 먼저 확인을 받습니다.

**엔지니어링 팀을 거느리듯 코드를 씁니다.**
Agent는 저장소 전체를 먼저 읽고 나서 움직입니다. 코드를 고치고 빌드와 테스트를 돌리고 오류를 보며 통과할 때까지 계속 고칩니다. 코드 편집기와 터미널이 들어 있고 Git 커밋, 브랜치, 충돌 해결도 합니다. 대화마다 자체 worktree를 열 수 있어 작업 중인 변경 사항을 건드리지 않습니다. GitHub Actions나 GitLab CI가 멈추면 실패 로그를 읽고 고친 뒤 다시 실행합니다. SSH로 원격 서버에서 작업할 수도 있습니다. 프로젝트에 규칙 파일을 두면 팀의 규약대로 코드를 씁니다.

**코드만은 아닙니다.**
파일, 브라우저, Word, Excel, PowerPoint도 바로 편집합니다. 모든 변경은 대화별로 기록되며 전체 또는 일부를 되돌릴 수 있습니다. 위험한 작업은 먼저 승인을 요청합니다.

**Agent 하나로 팀 전체를.**
큰 작업은 병렬로 도는 서브 Agent에게 나눠 맡길 수 있습니다. 조사형은 읽기 전용으로 보고서를 쓰고, 실행형은 각자 독립된 git 브랜치에서 코드를 고쳐 서로 덮어쓰지 않으며, 검토 후 작업 공간으로 병합됩니다.

**스스로 확장합니다.**
Skill, 플러그인, MCP 서버를 지원합니다. Agent가 새 플러그인이나 Skill을 써 줄 수 있습니다. 코드 변경은 승인한 뒤에만 로드되며, 언제든 이전 버전으로 되돌릴 수 있습니다.

**기억하고, 찾아냅니다.**
로컬 지식 베이스가 문서를 업로드하지 않고 색인을 만듭니다. 장기 기억은 선호도와 프로젝트 규칙을 기억합니다. 대화는 전체 검색이 가능하고 정해진 시간에 자동 실행도 됩니다.

**컴퓨터를 떠나 있어도.**
IM 채널로 집 컴퓨터를 원격으로 지휘합니다.

**얼마 썼는지 한눈에.**
날짜별, 모델별, 대화별로 토큰과 비용을 집계합니다. 단가는 직접 입력하거나 Agent가 제공업체의 공식 가격표대로 채우게 할 수 있습니다.

## 데모

**첫 실행: 모델을 연결하고 바로 대화 시작**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="첫 실행에서 모델 연결" width="880" /></p>

**서브 Agent가 각자 브랜치에서 병렬로 코드를 고치고, 검토 후 병합**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="서브 Agent가 병렬로 코드 수정" width="880" /></p>

**한 문장으로 청구서 PDF를 Excel로 정리**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="청구서를 Excel로 정리" width="880" /></p>

**플러그인 제작 모드를 켜면 Agent가 스스로 플러그인을 쓰고, 승인해야 로드**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="Agent가 플러그인 작성" width="880" /></p>

**Agent가 브라우저를 열어 대신 자료를 찾음**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="Agent가 브라우저 조작" width="880" /></p>

## 한눈에 보기

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="병렬 서브 Agent" /> **서브 Agent 병렬**: 각자 브랜치에서 작업하고 검토 후 병합 | <img src="docs/images/agent-office-en.png" alt="Agent가 Excel 편집" /> **Office 문서 편집**: 표에서 바로 수정, 셀 단위로 변경 확인 |
| <img src="docs/images/providers-en.png" alt="모델과 제공업체" /> **모델과 제공업체**: 마법사로 연결, Key는 키체인에 저장 | <img src="docs/images/usage-en.png" alt="사용량과 비용" /> **사용량과 비용**: 날짜·모델·대화별 통계 |

## 기능 한눈에 보기

**Agent**

- 여러 대화와 프로젝트 작업 공간; 대화끼리 메시지를 주고받으며 협업
- 서브 Agent: 조사, 빠른 조회, 실제 코드 수정 역할; 백그라운드에서 병렬로 돌고 결과가 자동으로 돌아옴
- 예약 작업: 정해진 시간에 대화를 자동으로 시작
- 장기 기억: 개인 선호도, 프로젝트 규약, 업무 경험을 계층으로 저장

**코드 작성**

- 저장소 전체를 읽고 코드를 고치고 빌드와 테스트를 돌리고, 오류를 보며 계속 고침
- 코드 편집기와 터미널 내장(PowerShell, CMD, bash); 오래 걸리는 작업은 백그라운드로 돌리고 끝나면 알림
- Git: 커밋, 브랜치, 충돌 해결; 대화마다 독립 worktree를 열 수 있음
- 서브 Agent가 각자 독립된 브랜치에서 고치고, diff를 검토한 뒤 작업 공간으로 병합
- CI: GitHub Actions, GitLab CI의 상태와 실패 로그를 확인하고 고친 뒤 다시 실행
- SSH 원격 프로젝트: 서버에서 파일을 읽고 쓰고 명령 실행
- 프로젝트 규칙 파일: 규약대로 코드 작성; 명령에 필요한 비밀 값은 환경 변수로 넘기고 대화에는 넣지 않음

**컴퓨터에서 하는 일**

- 파일: 읽기, 쓰기, 검색, 변경 되돌리기
- 브라우저: Agent에게 전용 백그라운드 브라우저가 있고, 보고 있는 페이지도 조작 가능
- Office: Word, Excel, PowerPoint를 직접 읽고 편집, 버전 스냅샷 포함

**모델**

- 로컬: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- 클라우드: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, 그리고 모든 OpenAI 또는 Anthropic 호환 API(New API 같은 게이트웨이 포함)

- 사용량과 비용 통계, 입력·출력·캐시·추론 등 다차원 요금 계산 지원

**확장**

- Skill: Word, Excel, PowerPoint, PDF, Skill 작성, 플러그인 작성, 테마 제작 등 내장; URL, GitHub 또는 압축 파일에서 추가 설치 가능
- 플러그인: 자체 UI와 창을 가질 수 있음
- MCP: 모든 MCP 서버 연결
- 테마: 직접 테마 팩 제작

**인터페이스**

- UI 언어 15개
- 다중 창, 라이트 및 다크 테마

<a id="get-started-in-three-steps"></a>

## 세 단계로 시작하기

1. **다운로드 및 설치**: [Releases](https://github.com/stabledge/stabledge/releases/latest)에서 내 플랫폼에 맞는 설치 파일을 내려받습니다.
2. **모델 연결**: 첫 실행 마법사에서 제공업체를 고르고 API Key를 붙여 넣은 뒤 테스트를 통과하면 기본 모델을 선택합니다. 로컬 모델이면 로컬 서비스에서 인증이 활성화되지 않은 경우 Key를 비워 둬도 됩니다. Windows 버전은 현재 로컬 서비스에 연결되지 않을 수 있지만, Linux와 macOS 버전에는 이 문제가 없습니다.
3. **일을 하나 맡기기**, 예를 들면:
   - "이 프로젝트가 왜 빌드되지 않는지 살펴보고 고친 다음, 뭘 바꿨는지 분명히 써 줘"
   - "이 폴더의 청구서 PDF를 한 장의 Excel로 정리해 줘. 월별로 시트를 나눠서"
   - "경쟁사 세 곳의 가격을 조사해서, 출처를 붙인 한 페이지 비교로 써 줘"

## 기업 팀인가요? StablEdge 공식판을 써 보세요

StablEdge 공식판은 저희가 운영하며, **기업 고객 전용이고 개인에게는 개방하지 않습니다**. 기업이 가입하면 구성원은 로그인해서 바로 쓸 수 있습니다. 모델은 저희가 연결하고 기업이 일괄 정산하므로, 각자가 제공업체를 찾거나 API Key를 신청할 필요가 없습니다. 팀 기능도 있습니다. AI 직원에게 작업 배정, 보드에서 검수, 동료와 협업, 지식 베이스 공유, 관리 콘솔. 프라이빗 배포는 계획 중입니다. 필요하시면 문의해 주세요.

<p>
  <a href="https://www.stabledge.com/product/"><b>공식판 알아보기</b></a> ·
  <a href="https://www.stabledge.com/download/">다운로드</a> ·
  <a href="mailto:support@stabledge.com">도입 문의하기</a>
</p>

## 지원 플랫폼

| 플랫폼 | 그래픽 버전 | 터미널 버전(TUI) |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11 (x64) | `.exe` | 이름에 `-tui`가 포함된 `.zip` |
| Linux (x64) | `.deb`, `.rpm` | 이름에 `-tui`가 포함된 `.deb`, `.rpm` |
| macOS 12+(Apple 실리콘, Intel) | `.pkg` | 아직 출시 전 |

- 그래픽 버전은 업데이트를 자동으로 확인하며, 모든 업데이트 패키지는 서명으로 검증됩니다. 터미널 버전은 아직 자동으로 업데이트하지 않으며, 업그레이드할 때 새 버전을 다운로드합니다.
- Linux에서는 그래픽 버전과 터미널 버전을 하나만 설치할 수 있습니다. `sudo apt install ./<file>.deb` 또는 `sudo dnf install ./<file>.rpm`으로 설치하면 의존성도 자동으로 설치됩니다.
- Windows 설치 파일은 현재도 0.4.6 최초 출시 버전입니다. Linux와 macOS 패키지는 더 최신이며 몇 가지 수정이 포함되어 있습니다. [릴리스 노트](https://github.com/stabledge/stabledge/releases/tag/v0.4.6)를 참고하세요.
- Me의 데이터 디렉터리와 키체인 항목은 StablEdge 팀 버전과 분리되어 있어 둘 다 같은 컴퓨터에 설치할 수 있습니다.

<a id="how-it-works"></a>

## 작동 방식

```mermaid
flowchart LR
  UI["UI<br/>React"] <--> Host["호스트<br/>Rust · Tauri"]
  Host <--> Agent["Agent 엔진<br/>Python"]
  Agent --> Core["모델 코어<br/>로컬 프로세스 · mh/"]
  Core --> P1["클라우드 제공업체"]
  Core --> P2["로컬 모델"]
  Host --- KC[("시스템 키체인")]
  Host --- FS[("파일 · 터미널 · 브라우저")]
```

- **호스트(Rust)**: 모든 파일, 터미널, 네트워크 작업이 이를 거칩니다. 경로 검증, 제품 디렉터리 보호, 위험한 작업 승인, 키체인 읽기/쓰기를 담당하며 Agent는 이를 우회할 수 없습니다.
- **Agent 엔진(Python)**: 대화, 도구 호출, 서브 Agent, 기억, 지식 베이스를 담당합니다.
- **모델 코어(`mh/`)**: 각 제공업체의 인터페이스를 하나로 통일하고 호출별 사용량과 비용을 계산합니다. 내 컴퓨터에서만 실행되며, API Key는 호스트가 넘겨주므로 Agent는 볼 수 없습니다.

## 개인정보 보호와 네트워크 연결

Me는 계정이 필요 없습니다. 대화, 파일, 지식 베이스, API Key는 모두 내 컴퓨터에 남습니다.

Me가 연결하는 곳은 다음뿐입니다:

| 연결 대상 | 시점 | 전송 내용 |
| --- | --- | --- |
| 설정한 모델 제공업체 | 모델을 호출할 때마다 | 해당 요청 내용을 제공업체로 직접 전송 |
| `github.com`(및 GitHub 다운로드 서버) | 업데이트 확인, 업데이트 다운로드 | 사용자에 관한 정보는 보내지 않고, 업데이트 목록, 업데이트 알림, 서명된 설치 파일만 내려받음 |
| `stabledge.cn` | 업데이트 확인, 업데이트 다운로드; 중국 본토용 대체 주소로 GitHub에 연결할 수 없을 때만 연결 | github.com과 같음: 사용자에 관한 정보는 보내지 않고, 업데이트 목록, 업데이트 알림, 서명된 설치 파일만 내려받음 |
| `stats.stabledge.com` | 0.4.6에서는 연결 안 함; 다음 버전부터 하루 최대 1회 | 익명 사용 통계, 아래 참조 |
| `stats.stabledge.com` | 0.4.6에서는 연결 안 함; 다음 버전부터 피드백을 제출할 때만 | 작성한 피드백, [PRIVACY.md](PRIVACY.md#feedback-window-notice) 참조 |
| `relay.stabledge.com` | 0.4.6에서는 아직 출시 전(그전까지 휴대폰은 같은 로컬 네트워크에서만 페어링 가능, 출시 후에는 업그레이드 필요 없음). 휴대폰을 페어링한 뒤에만 연결: 페어링 중이거나, 페어링한 휴대폰이 연결되어 있는 동안(이때 제어 연결 하나를 유지). 휴대폰 기능은 기본으로 켜져 있고, 휴대폰을 페어링한 적 없으면 연결하지 않음. | 휴대폰과 컴퓨터 사이 메시지, 암호화 중계를 거치며 데이터는 보관하지 않음 |
| 내 로컬 네트워크(수신) | 휴대폰을 페어링한 뒤 휴대폰 기능이 켜져 있는 동안 | 로컬 네트워크에서 페어링한 휴대폰만 쓸 수 있는 TLS 포트를 열고, 컴퓨터 이름과 대화 내용을 페어링한 휴대폰으로 보냄 |

이런 서비스에 연결할 수 없을 때(오프라인, 격리된 네트워크)도 Me는 평소처럼 작동하고 오류도 표시하지 않습니다. 모든 휴대폰 연결을 끊으려면 "StablEdge 모바일" 패널에서 "휴대폰 연결 허용"을 끄세요. 모든 휴대폰 연결이 즉시 끊기고 로컬 네트워크 포트 수신도 멈춥니다.

웹 검색, 서드파티 Skill, 채팅 채널, 로컬 모델을 쓰는 플러그인 같은 기능은 사용할 때만 해당 주소에 연결합니다. 전체 목록은 [PRIVACY.md](PRIVACY.md)를 참조하세요.

### 익명 사용 통계

**0.4.6은 사용 통계를 보내지 않으며 피드백 창도 없습니다. 둘 다 다음 버전부터 제공됩니다.**

다음 버전부터 앱은 하루 최대 한 번 익명 통계를 보냅니다. **기본으로 켜져 있고 설정에서 끌 수 없으며**, 소스에서 직접 빌드한 버전도 보냅니다. 내용은 무작위 설치 번호, 제품 형태, 빌드 라인, 버전 번호, 운영체제 유형, 프로세서 아키텍처, 설치 파일 출처, 첫 실행 여부, 업그레이드 전 버전 번호뿐입니다. 국가나 지역은 서버가 네트워크 주소로 환산하고 네트워크 주소는 곧바로 폐기합니다.

**개인정보는 전혀 없습니다**: 계정, 이메일, 휴대폰 번호, 기기 번호, 컴퓨터 이름, 사용자 이름, 하드웨어 정보, 파일, 경로, 대화, 입력한 내용은 받지 않습니다.

필드의 프로토콜 이름과 예, 보관 기간, 국내외 서버 처리 방식은 [PRIVACY.md](PRIVACY.md#usage-statistics-fields)를 참조하세요.

## 로드맵

- [x] Windows, Linux 그래픽 버전 및 터미널 버전 (0.4.6)
- [x] macOS 그래픽 버전 (0.4.6)
- [ ] macOS 터미널 버전
- [ ] 음성 전사, 이미지 및 동영상 생성, 원하는 제공업체 연결 (0.4.7)
- [ ] 독립된 명령줄 소형 도구 (터미널 버전과는 별개)
- [ ] 모바일 컴패니언 앱(컴퓨터 쪽에서 이미 휴대폰 페어링과 연결이 되고 기본으로 켜져 있음; 휴대폰 앱은 아직 공개되지 않음)

원하는 기능이 있으면 [Issue](https://github.com/stabledge/stabledge/issues)로 알려 주세요.

<a id="faq"></a>

## 자주 묻는 질문

**오픈 소스 소프트웨어인가요?**
[Fair Source](https://fair.io)입니다. 소스는 전부 공개되어 있고 자유롭게 사용, 수정, 재배포할 수 있지만, 저희와 경쟁하는 상용 제품이나 서비스에 쓰는 것만은 안 됩니다. 각 버전은 출시 2년이 지나면 자동으로 Apache-2.0으로 전환되어 표준 오픈 소스 라이선스가 됩니다.

**회사에서 쓸 수 있나요? 돈을 내야 하나요?**
쓸 수 있고 무료입니다. 회사 내부 사용은 라이선스에서 명시적으로 허용합니다.

**계정을 꼭 만들어야 하나요?**
아니요. Me에는 계정 체계가 없습니다. 설치하고 모델을 연결하면 바로 쓸 수 있습니다.

**완전히 오프라인으로 쓸 수 있나요?**
로컬 모델(Ollama, vLLM 등)을 쓰면 대화에 인터넷이 필요 없습니다. 인터넷이 필요한 건 업데이트 확인뿐입니다. 0.4.6은 사용 통계를 보내지 않고, 다음 버전부터는 통계도 온라인일 때 보냅니다.

**API Key는 안전한가요?**
Key는 기본적으로 운영체제 자격 증명 저장소에 저장되고 설정 파일에 쓰이지 않으며 모델 컨텍스트에도 들어가지 않습니다. Key는 저장할 때 확인한 주소로만 전송됩니다. 다만 이는 강한 격리가 아닙니다. 내 권한으로 실행되는 프로그램, 즉 Agent가 실행하는 명령도 이론상 읽을 수 있습니다. Linux 터미널 버전(헤드리스 모드 포함)에서 사용할 수 있는 키체인을 찾지 못하거나, Windows 로그온 세션에 자격 증명 집합이 없는 경우(일부 SSH, WinRM 세션 등), Key는 암호화되지 않은 로컬 파일에 대신 저장되며 터미널 버전이 이를 알려 줍니다. [PRIVACY.md](PRIVACY.md)를 참조하세요.

**Team 버전과 같은 컴퓨터에 설치할 수 있나요?**
네. 둘의 데이터는 완전히 분리됩니다.

## 라이선스

StablEdge Me는 [Functional Source License 1.1（ALv2 Future License）](LICENSE)을 따릅니다.

- 어떤 목적으로든 사용, 복사, 수정, 재배포할 수 있으며, **유일한 예외는 경쟁적 이용(Competing Use)**입니다. 그것 또는 기능상 실질적으로 같은 것을 상용 제품이나 서비스로 다른 사람에게 제공하는 경우입니다.
- 개인 사용, 회사 내부 사용, 비상업적 교육 및 연구, 라이선시를 위한 전문 서비스는 모두 명시적으로 허용합니다.
- **각 버전은 출시 2년이 지나면 같은 버전이 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)으로도 제공되며**, 위 제한이 사라집니다.

저장소의 서드파티 파일(FFmpeg, 폰트, 아이콘, 수정한 서드파티 코드 등)은 각자의 라이선스를 따르며 FSL이 적용되지 않고 Apache-2.0으로도 전환되지 않습니다. 목록은 [NOTICE](NOTICE)에 있습니다.

"StablEdge", "StablEdge Me", "稳定岛" 이름과 Logo는 상표이며 위 라이선스 범위에 들지 않습니다. 수정한 버전을 배포할 때도 StablEdge 이름과 아이콘을 계속 쓸 수 있지만, 조건이 있습니다: About 페이지, 다운로드 페이지 또는 스토어 페이지, 릴리스 노트에 "StablEdge Me 기반 수정, 비공식 버전"(Modified from StablEdge Me — not an official build)이라고 밝히고, 수정자를 적고, 이 저장소로 링크를 걸고, 공식 버전이라고 자칭하지 않아야 합니다. 전체 조건은 [TRADEMARKS.md](TRADEMARKS.md)를 참조하세요.

## 기여하기

Issue, 재현 단계, 설계 논의를 환영합니다. 현재 **PR은 받지 않습니다**: Contributor License Agreement(CLA)가 시행된 뒤에 열립니다. 자세한 내용은 [CONTRIBUTING.md](CONTRIBUTING.md)를 참조하세요.

보안 문제를 발견하면 [SECURITY.md](SECURITY.md)에 따라 비공개로 신고하고, 공개 Issue는 열지 마세요.

## 연락처

<img src="docs/images/wechat-qr.png" alt="위챗 QR 코드" width="180" align="right" />

- 웹사이트: [www.stabledge.com](https://www.stabledge.com/en/)
- 위챗: 오른쪽 QR 코드를 스캔해 친구 추가
- 이메일: [iout@live.com](mailto:iout@live.com)
- 질문과 제안: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## 스타 트렌드

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="스타 트렌드 그래프" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## 감사의 말

StablEdge Me는 [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org) 위에 서 있습니다.

---

© 2026 杭州外脑知能科技有限公司
