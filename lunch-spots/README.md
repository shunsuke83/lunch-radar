# 기존 매장 정보 관리

[회사 근처 목록](../web/data/restaurants.json)이 갱신의 기준입니다. Slack 연동과 새 매장 수집은 종료했습니다. 과거 자료 파일은 보관하며 자동 실행에서 읽지 않습니다. 전국 지역별 파일은 기존 검색·지도·필터에서 계속 사용합니다.

## 실행

저장소 루트에서 Node.js 22.13 이상으로 실행합니다. 로컬 카카오 REST 키는 필요할 때만 `lunch-spots/.env.local`에 `KAKAO_REST_API_KEY`로 설정합니다.

```bash
cd lunch-spots
npm ci
npm run check
npm test
npm run catalog:quality
npm run catalog:enrich -- --dry-run
```

| 명령 | 동작 |
| --- | --- |
| `npm run catalog:enrich` | 기존 목록의 지도·도보·평점·리뷰·누락된 영업시간과 메뉴를 갱신합니다. |
| `npm run catalog:enrich -- --hours --dry-run` | 네이버 ID가 있고 시간이 비어 있는 매장만 조회합니다. 파일은 그대로 둡니다. |
| `npm run catalog:enrich -- --walk` | 카카오 키로 기존 매장의 도보 경로를 계산합니다. |
| `npm run catalog:quality` | 가격·영업시간·좌표·분류 누락과 중복, 검토 보류를 표시합니다. |
| `npm run catalog:quality -- --review-hours` | 요일별로 나눈 매장의 정규 시간표를 비교해 변경 후보를 보고합니다. |
| `npm run catalog:structure -- --check` | 기존 메모에서 추출한 분류·시간·가격을 확인합니다. |
| `npm run catalog:validate` | 전국 지역별 파일을 검증합니다. |

## 자동 갱신 범위

[Refresh existing lunch spots](../.github/workflows/refresh-lunch.yml)는 한국 시간 매일 11:17, 14:43 및 main 브랜치의 수동 실행을 지원합니다.

- 기존 매장의 이름과 좌표로 반경 100m 이내에서 일치하는 지점을 확인합니다. 기존 지도 ID를 변경하지 않으며 중복 ID와 복수 후보는 연결하지 않습니다. 카카오 REST 키가 없으면 키가 필요한 위치 검색과 도보 경로 조회를 건너뜁니다.
- 평점과 리뷰는 기본 7일 간격으로 재확인합니다. 영업시간이 비어 있으면 상호·위치가 일치하는 네이버 상세 정보에서 정규 시간표와 누락된 메뉴를 확인합니다. 기존 시간표와 다른 내용은 첫 예약 작업에서 검토 후보로 표시합니다.
- 영업 여부가 불분명하거나 폐업 기록이 있는 매장은 자동 갱신에서 제외합니다. 매장 추가·삭제·교체, 기존 지도 ID 변경, 별칭·검증한 메뉴·영업시간 변경은 저장 전과 커밋 전에 검사합니다.
- 조회한 매장 중 오류가 발생한 비율이 5%를 넘으면 저장을 중단합니다. 검색 결과가 없는 경우와 요청 오류는 별도로 집계합니다.
- 유효한 변경이 있으면 회사 근처 파일만 커밋합니다. GitHub Pages와 Cloudflare Pages에 각각 배포를 요청하고 실행 요약에 결과를 기록합니다.

데이터베이스 미러와 검증 절차는 [db/README.md](db/README.md)를 참고하세요. DB 동기화는 저장된 카탈로그를 대상으로 하며, 정기 갱신의 입력은 Git의 JSON 파일입니다.
