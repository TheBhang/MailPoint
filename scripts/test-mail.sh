#!/bin/sh
# Spustí testovací IMAP a SMTP server v paměti, příkaz z argumentů a servery zase ukončí.
# Vyžaduje Python 3.11+ s balíčky pymap a aiosmtpd; cestu k němu zadej v MP_PYTHON.
PY="${MP_PYTHON:-python3}"
export MP_TEST_IMAP="${MP_TEST_IMAP:-11143}" MP_TEST_SMTP="${MP_TEST_SMTP:-11025}"
"$PY" -c 'import socket; socket.getfqdn = lambda *a: "localhost"; from pymap.main import main; main()' --host 127.0.0.1 --port "$MP_TEST_IMAP" --no-tls dict >"${TMPDIR:-/tmp}/mp-imap.log" 2>&1 & A=$!
# Jméno serveru je dané předem: jeho zjišťování trvá na některých počítačích i půl minuty.
"$PY" -c 'import sys, threading
from aiosmtpd.controller import Controller
from aiosmtpd.handlers import Sink
Controller(Sink(), hostname="127.0.0.1", port=int(sys.argv[1]), server_hostname="localhost").start()
threading.Event().wait()' "$MP_TEST_SMTP" >"${TMPDIR:-/tmp}/mp-smtp.log" 2>&1 & B=$!
trap 'kill $A $B 2>/dev/null' EXIT INT TERM
for i in 1 2 3 4 5 6 7 8 9 10; do nc -z 127.0.0.1 "$MP_TEST_IMAP" 2>/dev/null && nc -z 127.0.0.1 "$MP_TEST_SMTP" 2>/dev/null && break; sleep 0.5; done
"$@"
