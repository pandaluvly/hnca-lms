#!/usr/bin/env bash
# L3 — chạy test bất biến `tests/invariants/*.test.mjs`. Nguồn duy nhất cho cả `scripts/verify.sh`
# và job `rao-cung` của CI: danh sách file chạy riêng chỉ khai ở đây.
#
# Biến môi trường các test `db-*` đòi (thiếu thì test THROW, không skip): `DATABASE_URL` (superuser, DB test),
# `TEST_HNCA_API_USER_URL` (db-zoom-058, db-zoom-065, db-zoom-069, db-thu-vien-072, db-thu-vien-073, db-thu-vien-076),
# `TEST_HNCA_WORKER_USER_URL` (db-zoom-065, db-zoom-069, db-thu-vien-072, db-thu-vien-073, db-thu-vien-076),
# `PRODLIKE_DATABASE_URL` (db-pii-column-grants, db-migration-role-reapply). Script này chỉ chuyển tiếp môi trường.
#
# Dùng: bash scripts/run-l3-invariants.sh [file ...]   (không truyền file ⇒ mọi file trong tests/invariants)
#
# File trong ISOLATED dựng lại schema legacy trong một transaction rollback để thử upgrade. DDL
# rollback vẫn giữ lock tới cuối transaction, nên các file này chạy từng file một SAU batch song
# song — không test DB nào khác quan sát hay deadlock với schema giữa chừng.
set -uo pipefail

ISOLATED=(db-auth-account-084.test.mjs db-assistant-turns-028.test.mjs db-programs-037.test.mjs db-session-staff-053.test.mjs db-zoom-058.test.mjs db-zoom-060.test.mjs db-zoom-061.test.mjs db-zoom-065.test.mjs db-zoom-069.test.mjs db-thu-vien-072.test.mjs db-knowledge-documents-075.test.mjs db-thu-vien-073.test.mjs db-thu-vien-076.test.mjs db-thu-vien-078.test.mjs db-thu-vien-082.test.mjs)

if [[ $# -gt 0 ]]; then FILES=("$@"); else FILES=(tests/invariants/*.test.mjs); fi

PARALLEL=()
SERIAL=()
for f in "${FILES[@]}"; do
  ten="$(basename "$f")"
  la_rieng=0
  for i in "${ISOLATED[@]}"; do [[ "$ten" == "$i" ]] && la_rieng=1; done
  if [[ $la_rieng -eq 1 ]]; then SERIAL+=("$f"); else PARALLEL+=("$f"); fi
done

if [[ ${#PARALLEL[@]} -gt 0 ]]; then node --test "${PARALLEL[@]}" || exit 1; fi
for f in ${SERIAL[@]+"${SERIAL[@]}"}; do
  printf '\n▶ L3 chạy riêng: %s\n' "$f"
  node --test "$f" || exit 1
done
