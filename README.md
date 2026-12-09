# 💌 마니또 우편함

실명으로 로그인하면 내 우편함이 생기고, 참여자들의 우편함에 **익명**으로 편지를 남길 수 있는 사이트입니다.
편지 내용은 **우편함 주인만**, **공개일 이후에만** 읽을 수 있어요. 관리자는 발신·수신 **실명**을 확인할 수 있습니다.

## 실행

```bash
npm install
npm start        # http://localhost:3000
```

- Node.js 22.5 이상 필요 (내장 SQLite 사용, 별도 DB 설치 불필요)
- 환경변수: `PORT`(기본 3000), `DB_PATH`(기본 ./manito.db), `BACKUP_DIR`(기본 DB 옆 `backups`), `BACKUP_KEEP`(기본 48), `BACKUP_INTERVAL_MS`(기본 15분), `DEFAULT_REVEAL`(기본 공개일, 2026-12-25)
- 회원, 편지, 관리자 비밀번호는 바뀔 때마다 `backups/latest.json`에 바로 저장되고, SQLite 스냅샷도 같이 남습니다. DB 파일이 없거나 비면 서버가 그 백업으로 되돌립니다. 관리자 화면에서 백업 파일을 받을 수 있습니다.

## 기능
- 실명 + 비밀번호로 로그인 / 최초 등록 시 우편함 자동 생성
- 로그인한 참여자는 모든 참여자 우편함 목록 확인
- 목록 정렬: **내 우편함 맨 앞** → 최근 로그인 순
- 익명 편지 쓰기 (봉투 색·우표 선택)
- 주인 로그인 후 공개일이 지나면 봉투를 눌러 편지 읽기 (발신자 비공개)
- 관리자(`/admin`): 모든 편지의 발신자/수신자 실명 확인, 비밀번호 설정·변경

## 배포 (고정 주소 · 상시 접속)

이 저장소의 `render.yaml` 로 [Render](https://render.com)에 올리면
`https://manito-mailbox.onrender.com` 형태의 **고정 URL**로 언제든 접속할 수 있습니다.

1. GitHub에 이 프로젝트를 push
2. [Render Dashboard → Blueprints](https://dashboard.render.com/blueprints)에서 저장소 연결
3. `render.yaml` 그대로 배포 (싱가포르 리전, SQLite용 Disk 포함)

- 환경변수: `PORT`(자동), `DB_PATH=/var/data/manito.db`, `BACKUP_DIR=/var/data/backups`, `DEFAULT_REVEAL`
- SQLite와 백업이 같은 Disk(`/var/data`)에 있어야 재배포 후에도 남습니다. Disk가 없는 Free 인스턴스는 파일이 지워지면 백업도 함께 사라집니다.
