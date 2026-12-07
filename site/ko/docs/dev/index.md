---
sourceHash: 6b038ffb4866
---

# 확장이란

NoteDeck은 들어 있는 기능을 쓰는 데 그치지 않고, 직접 기능을 더할 수 있습니다. 더할 수 있는 것은 5종류이며, 각각 역할과 쓰는 언어가 다릅니다.

| 종류 | 무엇을 하는가 | 쓰는 것 |
|---|---|---|
| [플러그인 만들기](/ko/docs/dev/plugin) | 노트와 유저에 대한 조작을 더합니다. 게시물 고쳐 쓰기, 명령 추가 | AiScript |
| [위젯 만들기](/ko/docs/dev/widget) | 작은 UI를 둡니다. 시계, 집계, 외부 데이터 표시 | AiScript |
| [테마 만들기](/ko/docs/dev/theme) | 색 구성을 바꿉니다 | JSON5 |
| [칼럼 쿼리 작성하기](/ko/docs/dev/query) | 칼럼에 흘러오는 노트를 걸러 냅니다 | AiScript의 부분 집합 |
| [스킬 작성하기](/ko/docs/dev/skill) | AI의 행동을 정합니다 | Markdown |

헷갈릴 때는 "무엇을 바꾸고 싶은가"로 고릅니다. **외관**이라면 테마, **흘러오는 것**이라면 칼럼 쿼리, **조작**이라면 플러그인, **화면에 둘 것**이라면 위젯, **AI의 응답**이라면 스킬입니다.

::: tip 작성과 편집은 개발자 모드
5종류 모두 스토어에서 설치하기, 켜고 끄기, 지우기는 누구나 할 수 있지만, **새로 만들기와 내용 편집**의 입구는 [개발자 모드](/ko/docs/#개발자-모드)에서 열립니다. 새로 설치하면 기본적으로 꺼져 있습니다.
:::

## 세 가지 만드는 방법

**AI에게 만들게 하기** — 가장 빠른 방법입니다. 먼저 [MisStore](https://store.notedeck.io)에서 작성자 스킬 (플러그인 / 위젯 / 테마 / 쿼리 / 스킬의 각 author 스킬. AiScript 문법 레퍼런스 등 짝이 되는 스킬도 함께)을 설치해 두고, AI 칼럼에서 "○○하는 플러그인을 만들어 줘"라고 부탁하면 AI가 쓰고 검증한 뒤 저장합니다. 쓰는 법을 몰라도 동작하는 것을 얻을 수 있습니다. 테마를 만들게 하려면 [권한](/ko/docs/ai/guide#권한)에서 테마 쓰기를 허용해 둡니다 (기본값은 꺼짐).

**직접 쓰기** — "파일 → 설정 폴더 열기" (ファイル → 設定フォルダを開く)로 설정 폴더를 열고 텍스트 에디터로 직접 쓸 수 있습니다. 개발자 모드라면 앱 안의 에디터에서도 편집할 수 있습니다. VS Code를 쓴다면 [notedeck-vscode](https://github.com/notedeck-dev/notedeck-vscode)로 설정 폴더 열기·NoteDeck으로 검증·편집을 실행 중인 NoteDeck에 보내기·capability 실행을 VS Code에서 할 수 있습니다 (AiScript 하이라이트는 공식 [aiscript-vscode](https://github.com/aiscript-dev/aiscript-vscode)를 설치합니다).

**스토어에서 설치해서 고치기** — [스토어](/ko/docs/guide/store)에서 설치한 것은 그대로 편집할 수 있습니다. 동작하는 것을 출발점으로 삼는 편이 처음부터 쓰는 것보다 확실합니다. 편집한 것에는 이력이 남아 이전 버전으로 되돌릴 수 있습니다.

## 어디에 놓이는가

확장은 모두 설정 폴더 안의 파일입니다. 계정 정보와는 따로 저장되며, [백업하기](/ko/docs/config/backup) 대상이 됩니다. 파일 위치와 역할은 [설정 파일 읽고 쓰기](/ko/docs/config/files)을 참고하세요. 플러그인과 위젯이 `Mk:save`로 남기는 값만은 파일이 아니라 앱 안의 저장 영역에 있으며, 백업에는 들어가지 않습니다.

5종류 모두 설치한 것은 **모든 계정용**과 **계정별** 풀로 나눠 관리합니다 (라이브러리에 두기만 하고 어디에서도 쓰지 않는 상태도 있습니다). 특정 서버에서만 쓰는 플러그인을 다른 계정에 영향을 주지 않고 활성화할 수 있습니다.

## 배포하기

만든 것은 [MisStore](https://store.notedeck.io)에서 배포할 수 있습니다. 제출 절차와 큐레이션 기준은 MisStore 쪽 문서 ([제출 방법](https://github.com/notedeck-dev/misstore/blob/main/CONTRIBUTING.md) / [형식 레퍼런스](https://github.com/notedeck-dev/misstore/blob/main/docs/registry-format.md))를 참고하세요. 테마는 NoteDeck 고유의 형식이 아니므로, 일반 Misskey에도 그대로 배포할 수 있습니다.

## 앱 본체 개발에 참여하기

확장이 아니라 NoteDeck 본체(Vue 3 + TypeScript / Rust)를 고치고 싶다면 저장소의 [CONTRIBUTING](https://github.com/notedeck-dev/notedeck/blob/main/CONTRIBUTING.md)부터 읽어 보세요. 전체 구성은 [ARCHITECTURE](https://github.com/notedeck-dev/notedeck/blob/main/ARCHITECTURE.md), 일상적인 개발 안내는 [DEVELOPMENT](https://github.com/notedeck-dev/notedeck/blob/main/DEVELOPMENT.md)에 있습니다(모두 일본어).
