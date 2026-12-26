#!/bin/sh
# Zabalí MailPoint.app pro aktualizaci z aplikace: balik-mac.sh MailPoint.app vystup.tar.gz
# Bez COPYFILE_DISABLE přidá macOS do archivu soubory ._*, na kterých aktualizace selže.
set -e
COPYFILE_DISABLE=1 tar --no-xattrs -C "$(dirname "$1")" -czf "$2" "$(basename "$1")"
! tar -tzf "$2" | grep -q '/\._\|^\._'
