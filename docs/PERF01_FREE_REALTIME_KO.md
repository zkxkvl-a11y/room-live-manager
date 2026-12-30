# PERF-01: 무료 실시간 구조 개선

기준: `patch/multi-user-mvp`의 `917721b8a5c723e661dc0a5ae588ca452ca53b17`.
Firebase Spark, 기존 Auth/RTDB, Cloudflare Pages, 기존 UI와 업무 기능을 유지한다.
새 프로젝트나 유료 Functions를 만들지 않는다. 푸시 복구 PR #1은 별도 작업이다.

## 활성화 상태

코드 배포와 DB 전환은 별개다. `/roomLivePerf/control`이 없거나 `mode=legacy`면
기존 `/roomLive` 트랜잭션이 계속 사용된다. 새 규칙 배포 전 해당 설정의 읽기 거부도
기존 모드로 처리한다. 운영 데이터 전환을 확인하기 전 성능 구조 개선 전체를 완료로 보고하지 않는다.

## 즉시 적용되는 변경

- 상위 화면의 초 단위 렌더를 없애고 타이머 컴포넌트만 초 단위 갱신한다.
  상위 화면은 분 경계·3분/10분 경고·종료 시각·화면 복귀 때 갱신한다.
- 첫 로컬 캐시 파싱을 한 번만 수행하고, 확정 스냅샷 캐시 저장을 묶는다.
- 동일한 옵저버/직원 조회/장부 사본을 반복해서 전송하지 않는다.
- 모든 업무 저장을 동일한 큐에 넣고 트랜잭션 재시도 시 시각과 UUID를 재사용한다.
- 방 이동·마감·진행삭제·다중 OUT·직원 배치는 클릭 당시 상태와 최신 상태를 비교한다.
- RTDB가 생략하는 null 종료값을 복원해 진행 중인 세션·입실·출근 기록을 보호한다.

## 전환 후 데이터 경로

| 경로 | 내용 / 접근 |
|---|---|
| `roomLivePerf/control` | 모드, 전환 상태, epoch. 관리자만 수정 |
| `roomLivePerf/core` | 방, 출근부, 진행 기록, 배치 인덱스, 최소 옵저버 현황, revision |
| `roomLivePerf/outbox` | 본 저장과 함께 확정한 기록 및 작업 영수증. 보관 전 삭제 불가 |
| `roomLivePerf/archive/{kind}/{id}` | 종료 기록. ID별 불변 저장, day/subject 인덱스 |
| `roomLivePerf/finance` | 장부 및 금액을 포함하는 감사 기록. 조회는 관리자만 |

종료된 기록은 매번 방을 수정하는 데이터에서 빠진다. 진행 중인 방의 이전 입퇴실·로그는
그 방을 종료할 때까지 보존하여 기존 마감 집계가 유지된다. 진행기록 화면은 영업일별,
T/C 화면은 직원별 기록을 구독한다. 화면을 떠나면 구독을 해제한다.

## 원자성과 동시성

레거시 `runTransaction(..., {applyLocally:false})`는 유지한다. 새 경로는
RTDB Rules의 `revision=previous+1`, epoch, 사용자, 미사용 작업 ID 검사와
REST 다중 경로 PATCH를 조합한다. `core`와 신규 outbox, 결제 시 장부까지 한 번에
확정하거나 전부 거절한다. 단순 덮어쓰기나 낙관적 성공 표시는 하지 않는다.

계획의 작은 트랜잭션/내부 outbox 설계를 조정한 이유는 RTDB Rules가 임의 객체의
동등 비교와 `numChildren()`을 지원하지 않기 때문이다. 보관 확인 때문에 운영 상태의
revision을 다시 변경하지 않도록 outbox를 별도 경로에 둔다. 핵심 충돌 보호는 서버의
revision 검증으로 유지하며 에뮬레이터에서 충돌·부분 저장을 검사한다.

SDK `update()`의 미확정 로컬 이벤트를 피하기 위해 쓰기만 인증된 REST를 사용한다.
읽기는 기존 Firebase 실시간 연결이다. 요청 결과가 끊기면 pending/보관 영수증을
확인해 같은 작업을 중복 적용하지 않는다. 연결이 끊겼을 때 새 명령을 보내지 않는다.
충돌 시 최신 상태로 최대 25회 재평가하며, 처음 선택한 방/직원이 달라졌으면 중단한다.

기록 보관은 최대 64건씩 처리한다. 기록 원문을 포함한 모든 봉투 필드를 서버 규칙에서
대조한 뒤에만 pending을 지운다. 보관 실패·탭 종료 시 pending이 남고 다른 클라이언트가
이어 처리한다. 일반 조작과 보관 ACK가 동일 revision을 경쟁하지 않는다.

## 전환 절차

1. 최신 운영 브랜치·열린 PR·실제 배포 SHA를 재확인한다. 현재 live rules 전체를
   백업하고 저장소 규칙과 대조한다. 예상하지 못한 차이가 있으면 병합한다.
2. 아래 검증을 통과한 호환 앱을 먼저 배포한다. `/roomLivePerf/control`은 아직 만들지 않는다.
3. 규칙을 배포한다. 기존 클라이언트가 전환 설정 없는 상태에서 정상 동작하는지 확인한다.
4. 백업 내보내기와 복원 수단이 확보된 상태에서만 `control={mode:'legacy',status:'frozen',epoch:1}`을 저장한다.
   이때부터 구 앱과 새 앱의 기존 경로 쓰기가 서버에서 차단된다. 운영자는 수정 불가 시간을 사전 인지해야 한다.
5. 동결 이후 전체 DB JSON을 보관한다. V2 active가 false인지 재확인한다.
6. `node scripts/prepare-perf-migration.mjs stage frozen-export.json PRIVATE_DIR 1` 실행.
   중복 ID, 직원 중복 배치, 원본↔복원 불일치는 전환을 중단시킨다.
7. 생성한 `perf-staging.json`을 **`/roomLivePerf`에만** 가져온다. 루트에 가져오지 않는다.
   원본 `/roomLive`, 기존 V2, 접근권한, 프로필은 수정하지 않는다.
8. 가져온 데이터를 다시 내보내서 `restoreMigration`/`assertEquivalent`로 원본과 대조한다.
   ID·건수·금액 합계뿐 아니라 정규화한 레코드 전체가 같아야 한다.
9. `control={mode:'perf',status:'ready',epoch:1}`로 전환한다.
   앱 빌드 확인, 관리자/직원/옵저버 읽기, 방 상태, 출근부, 기존 기록을 대조한다.
10. 승인된 업무 조작으로 실제 기기 간 반영을 측정한다. 2/5/10명 환경에서 큐 대기,
    저장 확인, 상대 기기 화면 반영 p50/p95를 분리한다. 합성 데이터를 운영 DB에 만들지 않는다.

CLI 자격증명 또는 콘솔의 백업/가져오기 기능이 확보되지 않으면 4번 이전에서 멈춘다.
데이터 안전을 확인하지 못한 상태에서 모드만 변경하지 않는다. 자격증명은 커밋하지 않는다.

## 되돌리기

- 새 모드에서 쓰기가 없었던 경우: 원본 확인 후 control을 legacy/ready로 복귀한다.
- 새 모드에서 쓰기가 있었던 경우: perf/frozen으로 동결하고 최신 전체 DB를 백업한다.
  `node scripts/prepare-perf-migration.mjs rollback frozen-export.json PRIVATE_DIR`로
  **최신 core + archive + 아직 보관되지 않은 outbox + finance**를 합친다.
  결과를 `/roomLive`에만 복원하고 전체 대조한 뒤 legacy/ready로 복귀한다.
- 과거 백업만 복원하거나 단순 feature flag만 되돌리면 전환 후 기록이 누락되므로 금지한다.
- 보존한 원본과 보관 기록을 이 패치에서 삭제하지 않는다. 재전환은 새 epoch와 별도 검증이 필요하다.

## 검증 및 측정의 범위

`npm ci`, `npm test`, `npm run lint`, `npm run test:emulator`, `npm run build`.
CI는 PR과 운영 브랜치 push에서 실행된다. Firebase CLI 15와 Java 21을 사용한다.

테스트 범위: 누락된 null 복원, 5만 종료 세션의 현재 데이터 크기 분리, 마감 기록 보존,
복원 왕복, 전환 후 기록 포함 rollback, 재시도 ID 고정, 큐 오류 복구, 오래된 마감/OUT 차단,
서버 배치 중복 거절, 보관 전 ACK 거절, 위조 보관 거절, 작업 재실행 차단, freeze/구 앱 차단,
2/5/10/20 클라이언트 동시 증가, 실제 REST 저장 경로, 응답 유실 복구, 원자적 결제.

`performanceSnapshot()`은 메모리에 최대 200건의 큐 대기/실행 시간/재시도/동일 클라이언트
수신 시간을 보관한다. `outcome=returned`는 함수 반환을 뜻하며 서버 성공 증명이 아니다.
다른 휴대폰까지의 지연은 별도 실측해야 한다. 이 수치나 에뮬레이터 실행 시간을
실제 운영 p95 또는 몇 % 개선 보장으로 보고하지 않는다.

공식 REST 다중 경로 쓰기: https://firebase.google.com/docs/database/rest/save-data
