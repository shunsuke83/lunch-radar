# 지도 링크 등록과 관리자 승인

## 등록하기

[Cloudflare Pages](https://lunch-radar.pages.dev/add/)와 [GitHub Pages](https://shunsuke83.github.io/lunch-radar/add/)의 **맛집 등록** 화면은 같은 대기 목록을 사용합니다. 제출자는 GitHub 계정이 없어도 됩니다.

1. 네이버지도 또는 카카오맵의 매장 상세 화면에서 링크를 복사합니다. 한 번에 1~20개를 한 줄에 하나씩 붙여넣고 **중복 확인**을 누릅니다.
2. 결과에서 등록할 매장을 선택하고 **등록 요청**을 누릅니다. 이미 등록된 매장, 기존 접수, 잘못된 주소와 중복 입력은 각각 표시합니다. 일부 행이 실패해도 나머지 행은 처리할 수 있습니다.
3. **승인 대기**와 접수 번호를 확인합니다. 확인 단계만으로는 제출되지 않습니다. 매장 번호를 확인했지만 상세 조회가 실패한 경우 관리자가 원본 링크를 열어 보완할 수 있습니다.

지원 형식은 네이버 PC·모바일 매장 상세, 카카오 장소 상세·장소 번호가 있는 지도 링크, `naver.me`와 `kko.to` 단축 링크입니다. 공유 주소가 앱 전용이거나 지도 검색·좌표만 포함하면 매장 상세 주소로 다시 시도하세요. 링크 추적 파라미터와 제출자 이름은 저장하지 않습니다.

## 승인하기

[관리자 승인 화면](https://lunch-radar.pages.dev/add/#review)에서 저장소 소유자만 다음 순서로 연결합니다.

1. **연결 코드 만들기**를 누르고 본인 화면에 생성된 코드를 복사합니다. 다른 사람이 보낸 코드는 사용하지 마세요. 현재 탭을 유지하세요.
2. [Manage map submissions](https://github.com/shunsuke83/lunch-radar/actions/workflows/manage-submissions.yml)에서 **Run workflow**를 누르고 `main`을 선택한 뒤 코드를 입력해 실행합니다. 로그인 비밀번호나 GitHub 토큰을 입력할 필요가 없습니다.
3. `connect`가 성공하면 원래 탭에서 **연결 확인**을 누릅니다. 세션은 1시간 뒤 만료됩니다. 작업을 마치면 **로그아웃**을 누릅니다.
4. **지도 원본**에서 음식점과 지점을 확인합니다. 목록, 상호, 주소, 위도·경도, 종류를 검토하고 대표 메뉴와 가격은 근거가 있을 때만 입력합니다. 메뉴를 수정할 때는 가격도 확인하세요. 지점 확인을 체크하고 **승인**을 누르거나 사유를 적고 **반려**합니다.
5. **게시 대기** 항목은 정기 매장 갱신 작업이 종료된 뒤 최대 50건씩 게시합니다. 바로 게시하려면 같은 워크플로에서 **코드를 비워 두고** `main`으로 실행합니다. **저장소 반영**은 GitHub 커밋과 배포 요청이 완료된 상태입니다. 두 사이트의 실제 배포 결과는 [Actions](https://github.com/shunsuke83/lunch-radar/actions)에서 확인합니다.

승인 대기 중인 매장, 반려 사유와 관리자 검토 기록은 정적 배포 파일에 포함하지 않습니다. 반려된 링크는 자동으로 다시 접수하지 않습니다. 게시 직전에 새 중복이 발견되면 **재검토**로 돌려보냅니다. 기존 매장을 덮어쓰거나 삭제하지 않습니다.

## 운영 구조

- 웹 빌드가 기존 회사 근처·전국 목록의 지도 ID, 기존 별칭과 상호 색인을 만듭니다. 매장 ID가 같거나 공백·문장부호를 제외한 상호가 같고 주소가 일치하거나 거리가 50m 이내이면 중복으로 처리합니다. 이름과 위치를 확인할 수 없는 교차 지도 중복은 관리자 보완 후 다시 검사합니다.
- Cloudflare Pages의 `/api/submissions`만 함수가 처리합니다. 운영 D1의 `lr_submissions`, `lr_sessions`, `lr_limits`를 처음 요청할 때 생성합니다. 기존 D1 카탈로그 테이블, 정기 갱신 보호 규칙, Slack 설정은 변경하지 않습니다.
- 공개 요청은 동일 IP 기준 10분당 100회까지 허용합니다. IP 원문 대신 시간 구간과 함께 계산한 해시를 짧게 보관하고, 대기 목록은 500건까지 받습니다. 공개 접수 API는 승인 권한이 없습니다.
- 브라우저의 임의 세션 값은 GitHub로 보내지 않습니다. 연결 코드는 그 값의 SHA-256 해시입니다. Pages 함수는 GitHub OIDC 서명, 발급자, 대상, 저장소·소유자 ID, 워크플로 파일, 브랜치, 이벤트와 실행자를 검사합니다. 다른 저장소로 이전하면 `registration/auth.mjs`와 배포 설정을 함께 바꿉니다.
- 승인만으로 정적 사이트가 바뀌지 않습니다. 게시 작업이 `main`에서 두 목록을 다시 확인하고 회사 근처 JSON 또는 지역 원본·요약·색인을 갱신합니다. 검증·푸시·배포 요청 실패 시 다음 실행에서 재시도합니다. 이미 푸시한 승인 번호는 다시 추가하지 않습니다.
- Cloudflare 배포 후 `verify`가 운영 D1 연결, GitHub 실행 신원과 두 지도 중복 판별을 읽기 전용으로 점검합니다. 신규 매장을 자동 탐색하지 않습니다.

## 로컬 검증

저장소 루트에서 Node.js 22.13 이상을 사용합니다.

```bash
npm ci --ignore-scripts --prefix registration
node --experimental-strip-types --test registration/*.test.mjs
npm ci --prefix web
npm run build:pages --prefix web
node --experimental-strip-types --test tests/*.test.mjs
```

`registration` 테스트는 격리된 SQLite와 합성 지도 응답을 사용합니다. Cloudflare 배포 전 루트에서 `npm ci --ignore-scripts --prefix registration`을 실행합니다. `wrangler.toml`의 바인딩은 production 환경에만 적용합니다. 로컬 D1은 `wrangler pages dev web/out --d1 DB=local-test`로 별도 실행할 수 있습니다. 운영 API는 두 공개 사이트의 출처만 허용합니다.
