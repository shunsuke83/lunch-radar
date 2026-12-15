# lunch-radar: 근거(collections) 없는 지역 장소 추적 — 2026-12-09 (12-15 갱신)

기준 커밋 39e8b27 → 12-15 기준 956052c(오피스 카탈로그·tags 크래시 수정만). 지역 9,847곳 중 collections 없는 곳 2,235곳(복구·라벨 파일은 아직 미적용).

## 원인
| 묶음 | 곳 | 경위 |
|---|---|---|
| 첫 import 테마 없는 폴더 | 2,022 | 7e9b69a(11-13) import-naver-folders 첫 실행. `.naver-folders.local`(gitignore)에서 테마 이름 없는 줄로 들어옴 |
| 라벨 유실 | 213 | 0e17be3(11-18)에 '모여라서울맛집'·'Eat my Seoul' 라벨 있었는데 26b8987(11-19) import-naver-folders 재실행 때 빠짐 |

- '모여라서울맛집' 502곳 → 0곳(501곳은 남아 있음). Eat my Seoul 33곳, GOAT 1곳도 유실. '백년가게 경남' 86곳은 이름만 바뀜.
- 2,022곳 특징: 전 지역 분포, 네이버 리뷰 중앙값 1,070(나머지 668), 한식 1,439.

## 구조적 위험
import-naver-folders.ts는 regions/*.json을 네이버 폴더만으로 통째로 다시 씀. 지금 다시 돌리면 kakao-/ext- 1,108곳, 다른 스크립트 라벨, 손 보정이 사라짐.

## 전달물 (outputs/lunch-radar-evidence)
- restore-lost-themes.json: 526곳 라벨 535개 복구.
- import-naver-folders-guard.patch: 테마 없으면 폴더 이름으로 라벨, 비-naver 행 있으면 `--rebuild` 없이 실행 거부.
- apply-list-themes.mjs: `places` 추가 + `rename` 범용, 멱등.
- list-themes-2026-12.json: 75곳 102개 라벨(서울미식 100선 2026 67, 미쉐린 스타 2026 34, 그린스타 1) + '미쉐린 서울 2026'→'미쉐린 빕 구르망 서울 2026'.
- list-match-review.csv, new-candidates-2026-12.csv(45곳).

## 공개 맛집 리스트 (12-09~10)
- 서울미식 100선 2026 100곳 중 64곳, 미쉐린 스타 46곳 중 서울 32곳 매칭. 2,022곳과 겹친 곳 0.
- 카탈로그 중복 행(강민철 레스토랑, 진진), 영동포차나 행 의심, 윤서울 [휴점].
- 일상 식당 공공 리스트는 흩어져 있고 작음(백년가게 1,511 등). data.go.kr 파일은 직접 못 받음.

## JMTguri 전체 수집 (12-15, outputs/lunch-radar-jmtguri)
- JMTguri(jmtguri.com): 리뷰어 신뢰도 보정 긍정률로 맛집/괜찮음 판정. 응답 `id`가 카카오 장소 ID. 페이지네이션 없음(최대 50) → 지역×판정×장르×키워드×역 슬라이싱, 약 15,900회 호출. 사용자 무료 키 사용(키는 파일·프로젝트에 저장 안 함).
- 수집 48,881곳(보고된 total 49,470의 98.8%). 맛집 16,917, 괜찮음 31,964.
- 중복 제거: 카카오 ID → 같은 이름 150m → 비슷한 이름 60m → 같은 도로명주소. 카카오 ID가 다르거나 'N호점·별관' 표시가 한쪽만 있으면 다른 지점으로 봄.
- 기존과 겹침 3,401건(카탈로그 3,385곳; 카카오 ID 2,724). 오피스 196곳 중 50곳.
- 신규 45,480곳(맛집 15,724 / 괜찮음 29,756). 서울 맛집 4,484, 경기 3,864.
- 근거 없는 카탈로그 2,235곳 중 1,000곳이 JMTguri에 있음(맛집 340, 괜찮음 660) → 근거 라벨 후보.
- 확인 표시: 신규 중 근처 같은 상호 38건, 카카오 ID 같은데 이름 다른 기존 17건(상호 변경 가능: 신촌꽃돼지↔형제갈비 등), JMTguri 내부 근접 중복 19쌍.
- 주의: 인용 시 "JMTguri(jmtguri.com) 데이터 판정" 표기. 좌표는 카카오 기반일 가능성 → repo 저장 시 공공 지오코딩으로 교체 권장(카카오 장소 ID·URL 저장은 허용).

## 전국 맛집 카탈로그 반영 (12-15)

- 스크립트: `lunch-spots/scripts/import-jmtguri-regions.mjs` (+ `jmtguri-office-candidates.mjs`, `fix-jmtguri-categories.mjs`).
- 신규 맛집 CSV **15,724** → regions 추가 **15,721**, 기존에 `JMTguri 맛집` 테마만 **3**.
- 반영 후 지역 합계 **25,568** (서울 9,520 / 경기 4,892 등). `collections: ["JMTguri 맛집"]`, slug `kakao-{id}`.
- 회사 근처 리포트: 강남 377 + 서초 238 = **615** (`office-gangnam-seocho-matjip.md`/`.csv`). 오피스 JSON 겹침 0.
- 「괜찮음」 반영(12-15 후속): 신규 **29,741** 추가(+테마 15). `category: 괜찮음`, `collections: ["JMTguri 괜찮음"]`, 음식 종류는 subcategory. 지역 합계 **55,309**.
- `import-naver-folders` 전체 재빌드 안 함.

## 남은 일
- 2,022곳 폴더 이름 → 라벨.
- JMTguri 판정으로 기존 1,000곳 근거 라벨 붙일지 결정.
- D1 전환 시 근거는 place_evidence 테이블로, import는 근거를 추가만.
