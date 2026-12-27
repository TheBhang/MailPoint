#!/bin/sh
# Dva motory s oddělenými daty nad jednou zkušební schránkou, potom příkaz z argumentů.
# Spouštěj uvnitř test-mail.sh: scripts/test-mail.sh scripts/test-sync.sh npx vitest run src/core/share.live.test.ts
PY="${MP_PYTHON:-python3}" T="$(mktemp -d)"
"$PY" - <<'E'
import imaplib, os
c = imaplib.IMAP4('127.0.0.1', int(os.environ['MP_TEST_IMAP'])); c.login('demouser', 'demopass')
for i in range(3): c.append('INBOX', None, None, f'From: a@b.example\r\nTo: demo@a.example\r\nSubject: Zprava {i}\r\nMessage-ID: <sync{i}@b.example>\r\nDate: Mon, 2{i} Dec 2026 10:00:00 +0100\r\n\r\ntext'.encode())
E
export MAILPOINT_TEST_LOCAL=1 MAILPOINT_PASSWORD=zkusebni-heslo-123
MAILPOINT_DATA="$T/a" MAILPOINT_LISTEN=127.0.0.1:18791 target/debug/mailpoint-server >"$T/a.log" 2>&1 & A=$!
MAILPOINT_DATA="$T/b" MAILPOINT_LISTEN=127.0.0.1:18792 target/debug/mailpoint-server >"$T/b.log" 2>&1 & B=$!
trap 'kill $A $B 2>/dev/null' EXIT INT TERM
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do nc -z 127.0.0.1 18791 2>/dev/null && nc -z 127.0.0.1 18792 2>/dev/null && break; sleep 0.5; done
MP_A=http://127.0.0.1:18791 MP_B=http://127.0.0.1:18792 "$@"
