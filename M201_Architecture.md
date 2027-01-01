# M201_Architecture — MarkDownMap

> 기준: 현재 소스(`src/`, `src-tauri/`), `package.json`, `src-tauri/tauri.conf.json` (v0.1.8). 설계 배경과 단계별 진행은 [M204_Plan.md](M204_Plan.md), 요구사항은 [M205_PRD.md](M205_PRD.md)를 참고하세요.

## 1. 개요

하나의 마크다운 파일을 **Editor / Preview / MindMap** 세 모드로 보고 편집하는 Windows 데스크톱 앱입니다. 화면은 Windows 메모장처럼 글자 메뉴(`파일 · 편집 · 보기`)와 파일 탭으로 가볍게 구성하고(PRD C-15), 폴더 탐색기(기본 숨김)와 좌우 화면 분할을 지원합니다.

| 영역 | 사용 기술 |
| :-- | :-- |
| 데스크톱 셸 | Tauri 2 (Rust) — 플러그인: `fs`, `persisted-scope`, `dialog`, `opener` · 앱 명령: `read_image`(사진 읽기), `save_image`(md 옆 `images` 폴더에 사진 쓰기), `allow_parent_folder`(탐색기 상위 폴더) |
| UI | React 19 + TypeScript + Vite |
| Editor | CodeMirror 6 (`@codemirror/lang-markdown`) |
| 파싱·렌더링 | unified / remark (`remark-parse`, `remark-gfm`, `remark-rehype`), mdast/hast 유틸 |
| Preview 블록 편집 | Milkdown (`@milkdown/crepe`, `@milkdown/kit`) |
| MindMap | `simple-mind-map` |
| 테스트 | Vitest(단위·속성 기반 `fast-check`), Playwright(E2E, Microsoft Edge) |

## 2. 폴더 구조

```
023_Git_MarkDownMap/
├── README.md, M201~M206 문서, S301_Environment_Setup.md, docs/
├── MarkDownMap_Run.bat / MarkDownMap_Install.bat   # 릴리스에서 실행 파일/설치 파일 받기 (scripts/install.ps1)
├── .github/workflows/  # ci.yml(테스트), release.yml(태그 푸시 → 설치 파일·latest.json 릴리스)
├── src-tauri/          # Tauri(Rust): 창, 파일 입출력·자동 업데이트 플러그인, GitHub 로그인·요청·노트 폴더(src/github.rs, PRD C-24), PDF 저장(src/pdf.rs, PRD C-26), 권한(capabilities/default.json)
├── e2e/                # Playwright 시나리오
└── src/
    ├── main.tsx, App.tsx        # 앱 시작, 탐색기 표시·테마 설정, Ctrl+E, 화면 확대·축소(Ctrl +/-/0, Ctrl+휠)
    ├── app/
    │   ├── Workspace.tsx        # 메뉴 내용, 화면(pane, 최대 2)별 탭 목록·활성 탭(항상 탭 1개 이상), 탐색기, 상태 표시줄
    │   ├── MenuBar.tsx          # 메모장식 글자 메뉴 줄 (파일·편집·보기·GitHub·도움말) (PRD C-15)
    │   ├── ModeSwitch.tsx       # 창 오른쪽에 세로로 놓인 Preview·MindMap·Plain text 버튼 (PRD C-2)
    │   ├── ShortcutsDialog.tsx  # 도움말 > 단축키 보기 (F1, PRD C-19)
    │   ├── TabBar.tsx           # 파일 탭 (전환·닫기·순서 이동·분할, + 새 탭)
    │   ├── explorer/            # 탐색기 사이드바, 폭 조절
    │   ├── modes/               # EditorView / PreviewView(BlockEditor·BlockMenu·tableEditing·milkdownColor 글자 색·줄바꿈·PreviewFind 찾기/바꾸기) / MindMapView(NodeInput·labelSchema 노드 이름 편집·mapLayout 배치·위치 옮기기·mapFrames 테두리·mapLinks 관계선·mapImage PNG·nodeImages/imageDrop 사진·nodeMarks 마커), 테마·제스처
    │   ├── ViewErrorBoundary.tsx # Preview·MindMap 그리기 오류를 그 자리에서 보여 주기 (창 전체가 비지 않게)
    │   ├── localImages.ts       # md 옆 사진을 디스크에서 읽어 보여 주기 (PRD P-16)
    │   ├── ConflictDialog.tsx   # 양쪽에서 고친 줄을 나란히 보고 고르는 창 (PRD C-22)
    │   ├── useGithub.ts, GithubDialog.tsx, githubText.ts # GitHub 메뉴·상태, 로그인 창, 오류 문구 (PRD C-24)
    │   ├── printPage.ts         # 인쇄할 때만 보이는 문서 쪽(.print-page) 만들기, 모양은 styles.css 의 @media print (PRD C-26)
    │   ├── outsideChanges.ts    # 열린 파일이 밖에서 바뀌었는지 확인하는 때 (PRD C-21)
    │   ├── updater.ts           # 시작 후 또는 도움말 메뉴에서 새 버전 확인 → 업데이트 묻기 (PRD C-14, C-23)
    │   ├── platform.ts, theme.ts, dom.ts
    ├── core/                    # UI 없는 순수 로직 (단위 테스트 집중)
    │   ├── github/              # 받고 합치고 물을 것(receive), 올릴 것과 한 번의 맞추기(sync) 정하기, tauriGithub(실제) / memoryGithub(브라우저 데모·시험) (PRD C-24, C-25)
    │   ├── merge/               # 줄 단위 3방향 합치기 (PRD C-22)
    │   ├── fs/                  # FileSystem 추상화: tauriFs(실제) / memoryFs(브라우저 데모), 드롭 처리, 밖에서 바뀐 파일 읽기(outside)
    │   ├── explorer/            # 항목 정렬·필터
    │   ├── markdown/            # 파싱, 렌더링, 블록 분할, 콜아웃, 표 셀·행·열 편집, 굵게 토글(bold), 노드 이름 ↔ 서식 글(labelRuns), `<br>` 줄바꿈(lineBreak), 글자 색 span(textColor), 편집기용 색 span·`<br>` 트리 변환(colorTree), 셀 서식 그대로 편집(richCell), 굵게·기울임이 굵게·기울임으로 읽히게 쓰기(attention), 셀 범위 복사 TSV·HTML(tableClipboard), Preview 찾기/바꾸기 원문 위치(findReplace), 사진 경로, HTML → 마크다운
    │   ├── outline/             # 마크다운 → OutlineTree, 접기, 탐색, 노드 스타일 주석
    │   ├── treeOps/             # 트리 조작 → 원문 텍스트 변경 (nodeExtras: 관계선·위치)
    │   └── zoom.ts              # 화면 확대·축소 단계, 키 판별 (PRD C-18)
    └── types/
```

## 3. 핵심 설계

1. **단일 원천**: 마크다운 텍스트는 CodeMirror `EditorState` 하나에만 있습니다. 실행 취소 기록도 이것 하나라서 모든 모드에서 공통입니다.
2. **OutlineTree**: 텍스트가 바뀌면 remark로 파싱해 제목·목록 항목으로 트리(`core/outline`)를 만들고, 각 노드는 원문 위치(제목 범위, 섹션 범위)를 가집니다.
3. **모든 편집 = 원문 범위 교체**: Preview와 MindMap의 편집은 "원문의 어느 범위를 무엇으로 바꿀지"(TextEdit)로 바뀌어 CodeMirror 트랜잭션으로 적용됩니다. 편집하지 않은 부분은 원문 그대로 유지됩니다.
4. **Preview**: 평소에는 읽기 전용 렌더링이고, 제목 구역(가장 높은 단계 제목마다, 하위 제목 포함)을 클릭하면 그 구역을 Milkdown으로 편집합니다(콜아웃 안은 그 콜아웃만). 저장할 때 편집 전후를 블록 단위로 비교해 바뀐 블록만 반영하고, 나머지는 원문 그대로 둡니다.
5. **MindMap**: `simple-mind-map`을 어댑터로 감쌉니다. 라이브러리 이벤트(이동·이름 변경·추가·삭제)는 `core/treeOps`로 원문을 바꾼 뒤 다시 파싱한 트리로 그립니다.
6. **노드 스타일**: 노드 줄 끝의 `<!-- mm:{...} -->` 주석으로 파일에 저장합니다.
7. **GitHub 노트**: 토큰이 필요한 일은 모두 Rust(`src-tauri/src/github.rs`)가 하고, 화면 쪽은 파일 목록(경로 → git id)과 글만 받습니다. 파일마다 마지막으로 양쪽이 같았던 git id(localStorage `markdownmap.github.base:<레포>`)를 기준으로 어느 쪽이 바뀌었는지 판단합니다. 디스크의 파일은 예상한 내용 그대로일 때만 바꾸고, 열린 탭은 밖에서 바뀐 파일(C-21, C-22)로 알아챕니다. 올리기(C-25)는 받은 다음에 하고, 마지막으로 같았던 id와 다른 파일을 Git Data API(tree → commit → ref, `force: false`)로 커밋 하나에 담습니다. 브랜치가 그사이 움직였으면 다시 받고 올립니다. GitHub가 잠깐 옛 커밋으로 답해도 이미 지난 커밋은 새 소식으로 보지 않습니다.

## 4. 실행 흐름

```
App.tsx ─ Workspace ─ MenuBar (파일·편집·보기·GitHub·도움말, 모드 전환)
            ├─ pane 1~2 ─ TabBar ─ 탭 = 열린 파일(문서 상태)
            ├─ Explorer (기본 숨김) ─ core/fs (Tauri 파일 시스템 또는 메모리 데모)
            └─ 활성 모드 뷰
                 Editor ──┐
                 Preview ─┼─ TextEdit → CodeMirror 트랜잭션 → 재파싱 → OutlineTree → 각 뷰 갱신
                 MindMap ─┘
```

- 브라우저(`pnpm dev`)에서는 메모리 데모 폴더를, 데스크톱(`pnpm tauri dev`/설치본)에서는 실제 파일 시스템을 씁니다.
- 데스크톱 앱은 시작 3초 뒤 `latest.json`(GitHub Releases 최신 릴리스)으로 새 버전을 확인합니다. 서명은 `tauri.conf.json`의 공개 키로 검사하고, 설치하면 앱이 닫혔다 다시 켜집니다.
- 창에는 항상 탭이 하나 이상 있습니다. 다시 열 탭이 없거나 마지막 탭을 닫으면 빈 "제목 없음" 탭을 만들고, 입력하지 않은 빈 탭에서 파일을 열면 그 탭을 대신합니다.
- 앱 설정(테마, 마지막 폴더, 탐색기 표시 `markdownmap.explorerShown` 등)은 `%LOCALAPPDATA%\com.junfwang.markdownmap`에 저장됩니다.

## 5. 테스트와 수정 시 주의

- 단위 테스트는 `src/core/**/*.test.ts`(outline, treeOps 속성 기반 테스트 포함), E2E는 `e2e/*.spec.ts`입니다. CI는 `.github/workflows/ci.yml`이며, 성능 spec은 로컬에서만 실행합니다(`docs/performance.md`).
- e2e 테스트의 `PRD.md`, `README.md`는 앱 안 **데모 폴더의 파일 이름**입니다. 저장소 문서 이름과 관계없으니 바꾸지 마세요.
- `core/treeOps`, `core/outline`을 바꾸면 원문 보존 규칙(편집 안 한 부분은 그대로)과 실행 취소 1회 단위가 깨지지 않는지 테스트로 확인해야 합니다.
