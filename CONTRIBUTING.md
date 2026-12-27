# Jak přispět

Chyby a nápady patří do [Issues](https://github.com/TheBhang/MailPoint/issues). Větší změnu tam nejdřív popiš, ať se domluvíme.

## Kde co je

- `src/`: rozhraní v Reactu, `src/core/` je logika bez závislosti na oknech.
- `engine/`: motor v Rustu, tedy pošta, databáze, hesla, kalendářové servery a pravopis.
- `src-tauri/`: okna, oznámení, soubory a aktualizace.
- `server/`: jen pomůcka ke zkoušení rozhraní v prohlížeči.

Texty v aplikaci jsou česky, tykají a mají být krátké. Kód musí fungovat i v Safari 14, například bez zpětného pohledu v regulárních výrazech.

## Testy

```bash
npm test
npx tsc --noEmit
cargo test -p mailpoint-engine
```

Zkoušky proti místním serverům potřebují Python 3.11 nebo novější:

```bash
python3 -m venv .venv
.venv/bin/pip install pymap aiosmtpd radicale
MP_PYTHON=.venv/bin/python scripts/test-mail.sh cargo test -p mailpoint-engine
cargo build -p mailpoint-server
MP_PYTHON=.venv/bin/python scripts/test-dav.sh npx vitest run src/core/dav.live.test.ts
MP_PYTHON=.venv/bin/python sh scripts/test-mail.sh sh scripts/test-sync.sh npx vitest run src/core/share.live.test.ts
```

Nikdy nezkoušej na skutečném účtu. Ladicí sestavení umí běžet nad vlastní složkou: `MP_TEST_DIR=/cesta target/debug/mailpoint`.

## Vydání verze

1. Zvedni verzi v `package.json`, `src-tauri/tauri.conf.json` a `src-tauri/Cargo.toml` a doplň `CHANGELOG.md`.
2. Spusť ručně pracovní postupy Windows a Mac Intel. Verzi pro Apple Silicon sestaví `npm run tauri build -- --bundles app`.
3. Pro aktualizace zabal aplikace pro Mac přes `scripts/balik-mac.sh` a podepiš je i instalátor pro Windows příkazem `npx tauri signer sign`. Klíč do repozitáře nepatří.
4. K vydání přilož soubory ke stažení, balíčky pro aktualizaci a `latest.json`.
