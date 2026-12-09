# 💌 마니또 우편함

실명으로 로그인하면 내 우편함이 생기고, 참여자들의 우편함에 **익명**으로 편지를 남길 수 있는 사이트입니다.
편지 내용은 **우편함 주인만**, **공개일 이후에만** 읽을 수 있어요. 관리자는 발신·수신 **실명**을 확인할 수 있습니다.

## 실행

```bash
npm install
DATABASE_URL='postgresql://...' npm start   # http://localhost:3000
```

- Node.js 22.5 이상 및 PostgreSQL 필요
- 환경변수: `DATABASE_URL`(필수), `PORT`(기본 3000), `DEFAULT_REVEAL`(기본 공개일, 2026-12-25)
- 서버 시작 시 PostgreSQL에 필요한 테이블과 인덱스를 생성합니다. 관리자는 `/api/admin/backup/download`에서 데이터 JSON을 내려받을 수 있습니다.
- 기존 SQLite 데이터를 옮길 때는 `DATABASE_URL`과 `DB_PATH`(기본 `./manito.db`)를 설정한 뒤 `npm run import:sqlite`를 한 번 실행합니다.

## 기능
- 실명 + 비밀번호로 로그인 / 최초 등록 시 우편함 자동 생성
- 로그인한 참여자는 모든 참여자 우편함 목록 확인
- 목록 정렬: **내 우편함 맨 앞** → 최근 로그인 순
- 익명 편지 쓰기 (봉투 색·우표 선택)
- 주인 로그인 후 공개일이 지나면 봉투를 눌러 편지 읽기 (발신자 비공개)
- 관리자(`/admin`): 모든 편지의 발신자/수신자 실명 확인 및 편지 삭제, 비밀번호 설정·변경

## 배포 (고정 주소 · 상시 접속)

이 저장소의 `render.yaml` 로 [Render](https://render.com)에 올리면
`https://manito-mailbox.onrender.com` 형태의 **고정 URL**로 언제든 접속할 수 있습니다.

1. GitHub에 이 프로젝트를 push
2. Supabase에서 프로젝트를 만들고 **Project Settings → Database → Connection string**에서 PostgreSQL URI를 복사
3. [Render Dashboard → Blueprints](https://dashboard.render.com/blueprints)에서 저장소 연결
4. Render가 요청하면 `DATABASE_URL`에 Supabase PostgreSQL URI를 입력하고 배포

- Supabase 연결 문자열에는 DB 비밀번호가 포함되므로 `DATABASE_URL`은 비밀 환경변수로 관리하고 저장소에 올리지 마세요.
- 앱은 시작할 때 스키마를 생성하므로 별도 수동 마이그레이션은 필요하지 않습니다. 기존 SQLite 파일은 Render에 자동 업로드되지 않으니, 먼저 로컬에서 `npm run import:sqlite`로 Supabase에 가져옵니다.
