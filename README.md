<div align="center">
  <img src="public/logo.svg" width="96" alt="">
  <h1>MailPoint</h1>
  <p><strong>Emailový klient pro Mac a Windows. Česky i anglicky, zdarma a celý ve tvém počítači.</strong></p>
  <p>
    <a href="https://github.com/TheBhang/MailPoint/releases/latest">Stáhnout</a> ·
    <a href="#přidání-účtu">Přidání účtu</a> ·
    <a href="#přechod-z-jiného-programu">Přechod z jiného programu</a> ·
    <a href="CHANGELOG.md">Co je nového</a> ·
    <a href="#english">English</a>
  </p>
</div>

![Hlavní okno se seznamem zpráv a otevřenou zprávou](docs/klasicky.png)

MailPoint se spojuje přímo s tvým poštovním serverem. Nemá vlastní server, registraci, reklamy ani sledování. Zprávy, kalendář i kontakty jsou uložené v počítači.

## Co umí

- **Pošta:** víc účtů, společná doručená pošta, složky, konverzace, štítky, pravidla s výjimkami, připnutí, odložení a hledání jako `od:klára má:příloha`.
- **Přílohy:** náhled PDF, obrázků a textu přímo v aplikaci.
- **Psaní:** samostatná okna, podpisy, šablony, naplánované odeslání, vzetí odeslání zpět a připomenutí, když nepřijde odpověď.
- **Úpravy textu:** oprava češtiny, přeformulování, prodloužení, zkrácení a změna tónu. Funguje bez internetu a bez jazykového modelu.
- **Kalendář:** měsíc, týden a den, opakování, úprava jednoho termínu, upozornění, pozvání lidí a odpovědi na pozvánky.
- **Kontakty:** skupiny, import a export `.vcf` a `.csv`.
- **Víc počítačů:** štítky, pravidla, podpisy, úkoly a volby se srovnávají přes tvou vlastní schránku, zašifrované heslem, které znáš jen ty.
- **Synchronizace** kalendáře a kontaktů se Seznamem, iCloudem, Nextcloudem a dalšími servery s CalDAV a CardDAV.
- **Na pozadí:** spuštění po přihlášení k počítači a hlídání pošty i se zavřeným oknem.
- **Doplňky, které zapneš jen když je chceš:** odpověď v nepřítomnosti, import a export zpráv, úkoly společné s telefonem a šifrované zprávy OpenPGP a S/MIME.
- **Čtyři motivy** s vlastním rozložením, světlé i tmavé, s volitelnými barvami.
- **Soukromí:** obrázky z internetu jsou skryté, dokud je nepovolíš, a odběr novinek odhlásíš jedním tlačítkem.

| | |
|---|---|
| ![Kalendář v týdenním zobrazení](docs/kalendar.png) | ![Čistý motiv ve světlých barvách](docs/cisty.png) |
| ![Technický motiv s tabulkou zpráv](docs/technicky.png) | ![Nastavení motivů a barev](docs/nastaveni.png) |

## Instalace

Soubory jsou u [poslední verze](https://github.com/TheBhang/MailPoint/releases/latest). Další verze pak MailPoint nabídne sám.

| Počítač | Soubor |
|---|---|
| Mac s čipem Apple (M1 a novější) | `MailPoint-…-mac-apple-silicon.zip` |
| Mac s procesorem Intel | `MailPoint-…-mac-intel.zip` |
| Windows 10 a 11 | `MailPoint-…-windows-setup.exe` |

Aplikace nemá placený vývojářský certifikát, proto se systém při prvním spuštění zeptá:

- **Mac:** rozbal soubor a přetáhni MailPoint do Aplikací. Když ho Mac odmítne otevřít, jdi do Nastavení systému → Soukromí a zabezpečení a dole zvol Přesto otevřít.
- **Windows:** v modrém okně zvol Další informace → Přesto spustit.

## Přidání účtu

Při prvním spuštění se MailPoint zeptá sám. Další účet přidáš přes Více (tři tečky) → Účty.

| Služba | Co je potřeba |
|---|---|
| Seznam | V nastavení Emailu povolit IMAP. Při dvoufázovém ověření heslo pro aplikaci. |
| Gmail, iCloud | [Heslo aplikace u Googlu](https://myaccount.google.com/apppasswords) nebo [u Applu](https://account.apple.com). Běžné heslo nefunguje. |
| Vlastní doména | Adresy serverů jsou odhad. Když nesedí, opiš je z původního programu nebo od správce pošty. |
| Outlook, Hotmail, Microsoft 365 | Vlastní registrace aplikace, viz níže. |

<details>
<summary>Postup pro účty Microsoft</summary>

Stejný postup ukáže i MailPoint při přidávání účtu. Stačí jedna registrace, je k ní ale potřeba firemní nebo vlastní adresář Microsoft Entra. Samotný osobní účet Microsoft už nejspíš nestačí.

1. Na [entra.microsoft.com](https://entra.microsoft.com) otevři App registrations → New registration.
2. Typ účtů zvol který zahrnuje účty všech organizací i osobní účty Microsoft („personal Microsoft accounts“).
3. V Authentication povol „Allow public client flows“.
4. Do MailPointu vlož „Application (client) ID“.

Firma může takové přihlášení zakázat. Kdo sestavuje vlastní verzi, může ID vyplnit do `OUTLOOK_APP` v `src/Accounts.tsx` a jeho lidé se pak jen přihlásí.
</details>

### Kalendář a kontakty

Nastavení → Synchronizace → Připojit. U Seznamu a iCloudu se použije přihlášení, které už MailPoint zná z pošty. Odpojení na serveru nic nesmaže.

## Přechod z jiného programu

Pošta zůstává na serveru, takže se po přidání účtu stáhne sama a oba programy mohou běžet vedle sebe. Kontakty vyexportuj do `.vcf` nebo `.csv` a kalendář do `.ics`, potom je načti v MailPointu přes tři tečky v Kontaktech a Kalendáři. Zprávy z místních složek vyexportuj do `.eml` nebo `.mbox` a načti je po zapnutí v Nastavení → Doplňky. Pravidla a štítky se nepřenesou.

## Co zatím neumí

- Kalendář Googlu a Microsoftu, Exchange (EWS) a POP3.
- Ověřit, kdo vydal certifikát S/MIME, a šifrovat předmět zprávy.
- Z každé složky se napoprvé stáhne 300 nejnovějších zpráv. Starší jde donačíst nebo najít na serveru.

## Soukromí a bezpečnost

Synchronizace mezi počítači je dobrovolná. Data se šifrují už v počítači (Argon2id a XChaCha20-Poly1305) a leží ve složce MailPoint-sync ve tvé schránce, takže je nepřečte ani poskytovatel pošty. Zapomenuté heslo k ní nejde obnovit.

Hesla jsou na Windows ve správci hesel systému, na Macu v souboru přístupném jen tvému účtu. MailPoint se spojuje jen s tvými servery, u účtů Microsoft s jeho přihlášením a jednou denně s GitHubem kvůli nové verzi, což jde vypnout. Aktualizace se nainstaluje jen s platným podpisem. Chybu v zabezpečení nahlas podle [SECURITY.md](SECURITY.md).

## Vývoj

    rozhraní (React, src/) ── aplikace (Tauri, src-tauri/) ── motor (Rust, engine/) ── IMAP, SMTP, CalDAV, CardDAV

Potřebuješ Node.js 22 a [Rust](https://rustup.rs).

```bash
npm install
npm run tauri dev
npm run tauri build
```

Testy a pravidla pro příspěvky popisuje [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[GNU GPL 3](LICENSE) nebo novější. Součástí je český slovník pro Hunspell (Petr Kolář, Miroslav Pošta a další, GNU GPL), viz [engine/dict/LICENSE](engine/dict/LICENSE).

## English

MailPoint is a free, local-first email client for macOS and Windows with a Czech and English interface (switch it in Settings → General). It talks directly to your IMAP and SMTP servers, syncs calendars and contacts over CalDAV and CardDAV, and has no server, account or tracking of its own. Built with Tauri, Rust and React, licensed under GPL-3.0-or-later. Downloads are on the [releases page](https://github.com/TheBhang/MailPoint/releases/latest).
