# MailPoint

Emailový klient pro Mac a Windows. Běží celý v počítači: zprávy jsou v místní databázi, hesla na Windows ve správci hesel systému, na Macu v souboru přístupném jen tvému účtu, a spojení jde přímo na poštovní server.

    rozhraní (React, src/) ── aplikace (Tauri, src-tauri/) ── motor (engine/) ── IMAP a SMTP

## Přidání účtu

Při prvním spuštění se aplikace zeptá sama. Další účet přidáš přes Více (tři tečky) → Účty → Přidat účet. Heslo zadávej jen tam.

- **Seznam:** v nastavení Emailu povol IMAP. Při dvoufázovém ověření použij heslo pro aplikaci.
- **Gmail, iCloud:** vytvoř heslo pro aplikaci, běžné heslo nefunguje.
- **Vlastní doména:** adresy serverů jsou odhad. Pokud nesedí, opiš je z eM Clientu (Nastavení → Účty → IMAP a SMTP).
- **Outlook, Hotmail, Microsoft 365:** na portal.azure.com → App registrations → New registration. Typ účtů „any organizational directory and personal Microsoft accounts“. V Authentication povol „Allow public client flows“. Do MailPointu vlož „Application (client) ID“. Firma může takové přihlášení zakázat.

## Motivy

Více → Motiv a barvy. Každý motiv má jiné rozložení i ovládání a pamatuje si vlastní barvy.

- **Klasický:** lišta se všemi akcemi a tři sloupce.
- **Čistý:** bez lišty, akce jsou u zprávy.
- **Technický:** hustá tabulka, zpráva pod ní, zkratky a stavový řádek.
- **Soustředěný:** seznam přes celé okno, zpráva se otevře místo něj.

⌘K nebo Ctrl+K otevře ve všech motivech seznam všech příkazů.

## Nastavení a podpisy

⌘, nebo Více → Nastavení. Podpisů může být víc a každý účet si zvlášť vybírá podpis pro nové zprávy a pro odpovědi.

- Nová zpráva se otevírá v samostatném okně. V Nastavení → Psaní a odesílání to jde vypnout, v Obecném se mění velikost tlačítek.
- Odeslání jde vzít zpět (výchozí je 5 sekund) nebo naplánovat šipkou u tlačítka Odeslat. V naplánovaný čas musí MailPoint běžet, jinak zpráva odejde po dalším spuštění.
- Záloha nastavení neobsahuje zprávy ani hesla.

## Úpravy textu

Tlačítko Úpravy při psaní opraví chyby, nebo text přeformuluje, prodlouží, zkrátí či změní jeho tón. Bere označený text, bez označení celou zprávu, a výsledek vloží až po potvrzení.
Funguje podle českého slovníku a pravidel přímo v aplikaci, bez jazykového modelu. Slovník `engine/dict` má licenci GNU GPL 2, na což je potřeba myslet při šíření aplikace.

## Přechod z eM Clientu

Pošta zůstává na serveru, takže se po přidání účtu stáhne sama. Oba programy mohou běžet vedle sebe.
Přes server nepřejdou místní složky, pravidla, štítky a kontakty. Kontakty vyexportuj z eM Clientu do .vcf nebo .csv a načti je v MailPointu (Kontakty → … → Importovat). Kalendář přeneseš souborem .ics (Kalendář → … → Importovat).

## Sestavení

- `npm install`, potom `npm run tauri build`. Výsledek je v `target/release/bundle`.
- Windows: ručně spustit `.github/workflows/windows.yml`, nebo totéž na počítači s Windows (`--bundles nsis`).

Aplikace není podepsaná vývojářským certifikátem. Na jiném počítači proto macOS i Windows při prvním spuštění zobrazí varování.

## Testy

- `npm test`
- `MP_PYTHON=/cesta/k/python scripts/test-mail.sh cargo test -p mailpoint-engine` (Python 3.11+ s `pymap` a `aiosmtpd`)
- `scripts/app-test.js` běží uvnitř okna ladicího sestavení (`MP_TEST_JS`, `MP_TEST_DIR`, `MAILPOINT_PASSWORD`), stejně tak `scripts/settings-test.js`, který se pouští dvakrát po sobě.
- `server/` je jen vývojová pomůcka ke zkoušení rozhraní v prohlížeči proti testovací poště.

## Co neumí

Synchronizaci kalendáře a kontaktů se serverem, šifrování S/MIME a PGP, Exchange (EWS) a POP3. Výtah zprávy funguje podle pravidel, ne přes AI.
Z každé složky se napoprvé stáhne 300 nejnovějších zpráv, starší jde donačíst nebo najít na serveru.
