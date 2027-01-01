# 점심맛집 (Lunch Radar)

저장된 음식점을 검색하고 지도에서 비교하는 정적 웹 앱입니다. 지도 링크 신청과 회사 주변 자동 발견으로 후보를 모읍니다. 관리자가 승인한 매장만 게시합니다. Slack 연동은 사용하지 않습니다.

[GitHub Pages](https://shunsuke83.github.io/lunch-radar/) · [Cloudflare Pages](https://lunch-radar.pages.dev/)

[웹 앱 안내](web/README.md)에는 필터와 지도 설정이, [카탈로그 관리](lunch-spots/README.md)에는 갱신 조건과 확인 방법이 있습니다.

## 지도 링크로 맛집 등록

[맛집 등록](https://lunch-radar.pages.dev/add/)에서 네이버지도·카카오맵 링크를 한 번에 20개까지 확인하고 선택해 제출합니다. [관리자 승인](https://lunch-radar.pages.dev/add/#review)과 [게시 절차](docs/map-submissions.md)를 확인하세요. 대기 목록은 Cloudflare D1에 분리하고 승인된 매장만 기존 JSON에 추가합니다.

## 회사 주변 자동 발견

매일 한국 시간 09:23에 회사 반경 800m의 음식점을 탐색합니다. [관리자 승인](https://lunch-radar.pages.dev/add/#review)에서 **접수 경로**를 **주변 자동 발견**, **신규 개업 후보**, **이전 상호 · 인허가 변경**, **일반 발견**으로 좁힐 수 있습니다. 평일 점심 영업 여부와 매장 교체 단서를 확인하고 1인 식사 메뉴와 가격을 제안합니다. [판정 기준 및 한도](docs/map-submissions.md#회사-주변-자동-발견)를 확인하세요.

## 웹에서 할 수 있는 것

- **범위**: 회사 근처 / 전국(시·도 → 시·군·구). 필터는 URL·localStorage에 남아 공유 가능.
- **퀵 칩**: 도보 5분 이내, 지금 영업 중, 브레이크 없음, 식대 상한(8천·1만·1.2만·1.5만), 안 가본 곳만. 도보 조건은 표시 시간과 동일하게 카카오 경로 시간을 우선하고, 시간이 없을 때만 80m당 1분으로 올림합니다. 지역 목록은 메뉴 상세를 받기 전에도 숫자형 메뉴 최저가로 식대 조건을 적용합니다.
- **영업·휴무**: Asia/Seoul 요일·시간. `hours.closedDays`(예: 월 휴무) 반영. 점심 가능은 11:30–13:30. 공휴일은 미반영.
- **테마**: 상황·메뉴·모음(기본 접힘). 비 오면 Open-Meteo 배너 + 「비 오는 날」제안.
- **정렬**: 리뷰 많은 순(기본), 평점 높은 순(Bayesian), 가까운 순, 내 주변 가까운 순(전국·위치 권한), 저렴한 순.
- **목록·지도·상세**: 행/핀 클릭 → 메뉴·휴무·평판·가봤어요/별로. 회사 핀은 **주소 지오코딩** 좌표, 가게 핀 색은 영업 상태.
- **오늘 뭐 먹지**는 필터와 영업 상태에 맞는 후보를 최대 3곳까지 뽑습니다. 영업 중으로 확인된 매장이 없을 때만 사용자가 영업시간 미확인 매장을 별도로 선택할 수 있습니다.

도보 거리(`walkMeters`·`walkMinutes`)는 카카오 도보 길찾기로 채우고, 계산 기준점(`WALK_ORIGIN`)은 기존 도보 거리 기록에서 역산한 지점입니다. **지도 회사 핀과는 ~170m 다를 수 있습니다.**

## 1. 사전 준비

| 도구 | 버전 | 확인 명령 |
| --- | --- | --- |
| Git | 아무 버전 | `git --version` |
| Node.js | **22.13 이상 권장** (웹만 쓸 경우 20 이상도 가능) | `node -v` |
| npm | Node.js에 포함 | `npm -v` |

```powershell
# Windows (PowerShell)
winget install OpenJS.NodeJS.LTS
```

```bash
# macOS
brew install node@22
```

또는 [nodejs.org](https://nodejs.org/) LTS. **설치 후 터미널을 다시 열어** `npm`이 잡히는지 확인합니다.

## 2. 클론

```bash
git clone https://github.com/shunsuke83/lunch-radar.git
cd lunch-radar
git config core.hooksPath .githooks   # 커밋 전 민감정보 검사
```

## 3. 웹 앱 실행

```bash
cd web
npm ci
npm run dev
```

http://127.0.0.1:3847

> PowerShell 5에서는 `&&` 대신 한 줄씩 실행하거나 `;`를 쓰세요.

```bash
cd web
npm ci
npm run build
npm run start
```

서버 모드에서 `GET /api/restaurants`로 목록을 조회할 수 있습니다. 지도 등록 요청은 별도의 Cloudflare Pages 함수에서 처리합니다.

맛집 목록은 빌드 시점의 `web/data/restaurants.json`(·`public/regions/`)을 읽습니다. `npm run start`에서는 데이터가 바뀌면 `npm run build`를 다시 해야 합니다.

```bash
cd web
npm run build:pages   # 결과물: web/out/
```

`build:pages`는 정적 export에서 안 되는 API 라우트를 빌드 동안만 잠시 치웁니다. 하위 경로 배포 시 `NEXT_PUBLIC_BASE_PATH=/lunch-radar`를 줍니다.

## 4. 기존 매장 정보 갱신

회사 근처 매장은 `web/data/restaurants.json`에 저장합니다. 매일 한국 시간 00:17과 14:43에 기존 매장의 카카오·네이버 정보와 도보 경로를 확인합니다. 실제 시작 시각은 GitHub Actions 대기 시간에 따라 늦어질 수 있습니다.

- 기존 지도 ID는 유지하고, 지도 정보가 없는 경우에는 상호와 위치로 매칭합니다. 후보가 여러 곳이면 연결을 보류합니다.
- 자동 갱신 전후에 매장 ID, 상호, 별칭, 수동 검증 정보와 보류 매장을 비교합니다. 목록이 달라지면 커밋을 중단합니다.
- 카카오와 네이버에서 확인한 정보를 [항목별로 검증](lunch-spots/README.md#갱신-오류-대응)합니다. 특정 항목에서 조회 오류가 5%를 초과하거나 조기 중단으로 건너뛴 요청이 있으면 그 항목의 기존 값을 보존합니다. 다른 항목의 검증된 변경은 반영할 수 있습니다.
- 비어 있는 영업시간은 검증 가능한 정규 시간표만 채웁니다. 이미 입력된 영업시간과 다른 내용은 오전 갱신 작업의 요약에서 검토할 수 있습니다.
- 전국 17개 지역의 기존 목록은 그대로 제공합니다. 정기 갱신 작업은 이 파일들을 수정하지 않습니다.

예약이 늦어져도 오전에 확인할 수 있도록 매일 DB 검증이 끝날 때 한 번 더 실행을 요청합니다. 이미 완료한 오전 작업은 건너뜁니다. 외부 타이머, 재처리, 결과 파일의 사용법은 [운영 점검](docs/reliability.md)을 참고하세요.

## 정적 사이트 배포

| 워크플로 | 트리거 | 하는 일 |
| --- | --- | --- |
| [discover-restaurants.yml](.github/workflows/discover-restaurants.yml) | 매일 09:23, 배포 후 최초 접수, 소유자 수동 실행 | 지도와 서울시 인허가 자료 대조 후 중복 없는 후보만 승인 대기 |
| [manage-submissions.yml](.github/workflows/manage-submissions.yml) | 소유자 수동 실행, 정기 갱신 종료, Cloudflare 배포 성공 | 관리자 연결, 승인 건 게시 또는 운영 연결 점검 |
| [refresh-lunch.yml](.github/workflows/refresh-lunch.yml) | 매일 2회 또는 main에서 수동 실행 | 기존 매장 갱신·검증 후 변경이 있을 때만 커밋하고 두 사이트 배포 요청 |
| [d1-shadow.yml](.github/workflows/d1-shadow.yml) | 매일 00:30 또는 수동 실행 | 기존 JSON의 SQLite 미러 검증 |
| [`deploy-pages.yml`](.github/workflows/deploy-pages.yml) | `main`의 `web/**` 푸시, 수동 | `build:pages` → GitHub Pages (`/lunch-radar` base path) |
| [`deploy-cf-pages.yml`](.github/workflows/deploy-cf-pages.yml) | `main`의 `web/**` 푸시, 수동 | `build:pages` → Cloudflare Pages (`https://lunch-radar.pages.dev/`, root path) |
| [`ci.yml`](.github/workflows/ci.yml) | PR, `main` 푸시 | 웹 빌드·타입체크, 갱신 스크립트와 회귀 테스트, 민감정보 검사 |

로컬에서 CF에만 다시 올릴 때:

```bash
cd web
# Windows에서 api rename EPERM이면 api를 잠깐 옮긴 뒤 STATIC_EXPORT=true npx next build
npm run build:pages
cd ..
npm ci --ignore-scripts --prefix registration
npx wrangler pages deploy web/out --project-name=lunch-radar --branch=main
```

### GitHub Actions 설정

| Secret | 용도 |
| --- | --- |
| `KAKAO_REST_API_KEY` | (선택) Kakao REST 키. 좌표·지도 링크·**도보 길찾기**. 앱에서 **카카오맵** 제품 ON |
| `CLOUDFLARE_API_TOKEN` | (CF Pages 배포) Account → Cloudflare Pages Edit 권한 토큰 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 계정 ID (D1과 동일 계정) |

**Variable** (Variables 탭, Secret 아님):

| Variable | 값 |
| --- | --- |
| `KAKAO_MAP_JS_KEY` | JavaScript 키. Web 도메인에 `https://<user>.github.io`, `https://lunch-radar.pages.dev`, `http://127.0.0.1:3847` 등록 |

회사 기본 주소는 `서울 강남구 남부순환로 2621`(플래그원). `LUNCH_OFFICE_ADDRESS` / `LUNCH_OFFICE_NAME`으로 변경. 지도 JS 키가 없으면 지도 대신 안내 문구, 가게별 네이버·카카오 버튼은 키 없이 동작합니다.

### 최초 1회 설정

1. Settings → Pages → Source → **GitHub Actions**
2. `main` 푸시 또는 Actions → Deploy web to GitHub Pages → Run workflow
3. `https://<user>.github.io/<repo>/` — basePath는 `configure-pages`가 맞춤

### 주의

- Pages는 **공개**입니다(비공개 저장소도 일반 플랜이면 사이트는 공개).
- 정적 배포본은 빌드 시점의 JSON을 사용합니다. 외부 API 키를 정적 파일에 넣지 마세요.

### 운영 회귀 테스트

저장소 루트에서 Node.js 22.13 이상으로 실행합니다. 지역별 목록 파일을 생성한 후 도보 조건, 전국 예산 필터, 양재 두 음식점의 DB 매핑과 정보 보강 경계값을 검사합니다. CI는 정적 빌드 직후에 같은 테스트를 실행합니다.

```bash
node web/scripts/build-region-assets.mjs --check
node --experimental-strip-types --test tests/*.test.mjs
```

## 민감정보 검사

`node scripts/check-sensitive.mjs`가 추적 파일에서 다음을 찾으면 실패합니다.

- Slack 사용자·채널·팀 ID, 토큰, 메시지 링크, Google API 키
- `.env.example`이 아닌 `.env*`
- `restaurants.json`의 `channelId`·`lastMessageTs` / 가게 `source`·`countedMessages`·`author`·`messageTs`·`permalink`·`channelId`

| 시점 | 동작 |
| --- | --- |
| 커밋 전 (`.githooks/pre-commit`) | 스테이징 검사, 위반 시 거부 |
| CI / Pages 배포 / 자동 갱신 | 위반 시 실패·배포·푸시 중단 |

GitHub 웹 업로드는 로컬 훅을 건너뜁니다. 데이터 파일은 로컬에서 커밋하세요.

## 문제 해결

| 증상 | 원인 / 해결 |
| --- | --- |
| `npm` 인식 안 됨 | Node 미설치·PATH. 1단계 후 터미널 재시작 |
| `npm ci` lockfile 불일치 | `npm install` |
| 갱신 스크립트 `EBADENGINE` | Node 22.13+ 필요 |
| Port 3847 in use | 기존 dev 종료 또는 다른 포트 |
| 목록 비어 있음 / 빌드 실패 | `web/data/restaurants.json` 복구 |
| Pages CSS/JS 404 | Pages Source = GitHub Actions, `BASE_PATH` 확인 |
| Windows `build:pages` EPERM | `npm run dev` 종료 후 재시도 |
| `build:pages` 중단 후 API 사라짐 | `web/.api-parked` → `web/src/app/api` |
| 회사 핀이 건물과 어긋남 | enrich가 주소 지오코딩을 쓰는지 확인. 도보 기준점(`WALK_ORIGIN`)과 혼동하지 말 것 |

## 참고

- UI는 [Admin Design System](https://genonai.github.io/admin-design-system) 토큰·컴포넌트 모양. 폰트는 `pretendard`(SIL OFL) 번들. → [web/README 디자인](web/README.md#디자인)
- Next.js 15.2.4에는 [CVE-2025-66478](https://nextjs.org/blog/CVE-2025-66478) 권고가 있습니다. 외부 배포 시 패치 버전으로 올리세요.
