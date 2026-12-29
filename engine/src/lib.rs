//! Poštovní motor MailPointu. Rozhraní je jediná metoda `call`.
mod crypt;
mod dav;
mod extra;
mod imap;
mod share;
mod oauth;
mod openpgp;
mod smime;
mod spell;
pub mod vault;

use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use futures::TryStreamExt;
use imap::{Imap, Secret};
use lettre::{message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart}, transport::smtp::authentication::{Credentials, Mechanism},
    Address, AsyncSmtpTransport, AsyncTransport, Tokio1Executor};
use mail_parser::MessageParser;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashMap, HashSet}, path::Path, sync::{Arc, Mutex}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};
use vault::Vault;

/// Kolik nejnovějších zpráv se napoprvé stáhne z každé složky a o kolik se rozsah zvětší na požádání.
const WINDOW: u32 = 300;
const OLDER: u32 = 500;
/// Větší zprávy se při synchronizaci stáhnou jen zčásti, zbytek při otevření.
const PARTIAL: u32 = 512 * 1024;
const SNIPPET: usize = 300;
const SCHEMA: i64 = 2;
pub(crate) const ROLES: [&str; 5] = ["inbox", "sent", "archive", "spam", "trash"];
const MICROSOFT: &str = "https://login.microsoftonline.com/common/oauth2/v2.0";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub full_name: String,
    pub address: String,
    pub color: String,
    pub username: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    #[serde(default)]
    pub signature: String,
    /// Vyplněné jen u účtů přihlašovaných přes Microsoft.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub insecure_local: bool,
}

#[derive(Deserialize)]
struct Patch { ids: Vec<String>, unread: Option<bool>, flagged: Option<bool>, folder: Option<String> }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Outgoing {
    account_id: String, #[serde(default)] to: String, #[serde(default)] cc: String, #[serde(default)] bcc: String, subject: String, body: String, html: Option<String>,
    #[serde(default)] files: Vec<OutFile>, reply_to: Option<String>, forward_of: Option<String>,
    /// Odpověď na pozvánku (iTIP).
    #[serde(default)] calendar: Option<String>,
    /// Automatická odpověď; označí se, aby na ni jiný robot neodpovídal.
    #[serde(default)] auto: bool,
    /// Podpis a šifrování: „pgp“ nebo „smime“.
    #[serde(default)] crypt: Option<String>, #[serde(default)] sign: bool, #[serde(default)] encrypt: bool,
    /// Přeposílaná zpráva se má nejdřív dešifrovat.
    #[serde(default)] opened: bool,
}
#[derive(Deserialize)]
struct OutFile { name: String, data: String }

struct Row { id: String, role: String, uid: Option<u32> }
struct Scan { key: String, name: String, fresh: Vec<u32>, last: u32 }
type Slot = Arc<tokio::sync::Mutex<Option<(Imap, Instant)>>>;

pub struct Engine {
    db: Mutex<Connection>,
    vault: Arc<dyn Vault>,
    /// Zámek účtu drží i otevřené spojení, aby se kvůli každé změně znovu nepřihlašoval.
    slots: Mutex<HashMap<String, Slot>>,
    tokens: Mutex<HashMap<String, (String, i64)>>,
    /// Jen pro testy: nešifrovaný server a náhradní přihlašovací adresa v tomto počítači.
    allow_insecure_local: bool,
    oauth_base: String,
}

fn new_id() -> String { vault::random::<16>().iter().map(|b| format!("{b:02x}")).collect() }
pub(crate) fn now_ms() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0) }
fn fold(s: &str) -> String { s.nfd().filter(|c| !is_combining_mark(*c)).collect::<String>().to_lowercase() }

impl Engine {
    pub fn open(path: &Path, vault: Arc<dyn Vault>, allow_insecure_local: bool) -> Result<Self> {
        if let Some(d) = path.parent() { std::fs::create_dir_all(d)?; }
        let db = Connection::open(path)?;
        #[cfg(unix)]
        std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;
            CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, config TEXT NOT NULL);")?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > SCHEMA { bail!("Data vytvořila novější verze MailPointu") }
        // Zprávy jsou jen kopie ze serveru, při změně schématu se stáhnou znovu.
        if version < SCHEMA { db.execute_batch(&format!("DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS folders; PRAGMA user_version={SCHEMA};"))?; }
        db.execute_batch("
            CREATE TABLE IF NOT EXISTS folders(account TEXT, key TEXT, name TEXT, title TEXT, validity INTEGER DEFAULT -1, last_uid INTEGER DEFAULT 0,
              lim INTEGER NOT NULL, more INTEGER DEFAULT 0, pos INTEGER, PRIMARY KEY(account, key));
            CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, account TEXT NOT NULL, role TEXT NOT NULL, uid INTEGER, message_id TEXT NOT NULL,
              refs TEXT NOT NULL, thread TEXT NOT NULL, from_name TEXT, from_address TEXT, to_ TEXT, cc TEXT, subject TEXT, text TEXT, html TEXT, date INTEGER,
              seen INTEGER, flagged INTEGER, attachments TEXT, search TEXT, complete INTEGER, gone INTEGER DEFAULT 0);
            CREATE UNIQUE INDEX IF NOT EXISTS by_uid ON messages(account, role, uid);
            CREATE INDEX IF NOT EXISTS by_mid ON messages(account, message_id);
            CREATE TABLE IF NOT EXISTS contacts(address TEXT PRIMARY KEY, name TEXT, n INTEGER);
            CREATE TABLE IF NOT EXISTS dav(id TEXT PRIMARY KEY, config TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS share(id INTEGER PRIMARY KEY CHECK(id=1), account TEXT NOT NULL, json TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1), rev INTEGER NOT NULL, json TEXT NOT NULL);")?;
        db.execute_batch(crypt::TABLE)?;
        // Sloupec přibyl později; starší data zůstanou a u starších zpráv se hlavička dočte při otevření.
        if db.prepare("SELECT unsub FROM messages LIMIT 0").is_err() { db.execute_batch("ALTER TABLE messages ADD COLUMN unsub TEXT;")?; }
        let oauth_base = std::env::var("MP_TEST_OAUTH").ok().filter(|_| allow_insecure_local).unwrap_or(MICROSOFT.into());
        Ok(Engine { db: Mutex::new(db), vault, slots: Default::default(), tokens: Default::default(), allow_insecure_local, oauth_base })
    }

    pub async fn call(&self, method: &str, p: Value) -> Result<Value> {
        let text = |k: &str| p[k].as_str().map(str::to_owned).with_context(|| format!("Chybí údaj {k}"));
        let ids = || -> Result<Vec<String>> { Ok(serde_json::from_value(p["ids"].clone())?) };
        match method {
            "accounts.list" => Ok(serde_json::to_value(self.accounts()?)?),
            "accounts.discover" => Ok(discover(&text("address")?)),
            "accounts.add" => self.add_account(serde_json::from_value(p["account"].clone())?, Secret::Password(text("password")?), &text("password")?).await,
            "accounts.update" => self.update_account(&text("id")?, &p),
            "accounts.remove" => self.remove_account(&text("id")?).await,
            // Účty, u kterých v tomto počítači chybí heslo.
            "accounts.locked" => Ok(json!(self.accounts()?.into_iter().filter(|a| self.locked(a)).map(|a| a.id).collect::<Vec<_>>())),
            "accounts.password" => self.change_password(&text("id")?, &text("password")?).await,
            "oauth.start" => oauth::start(&self.oauth_base, &text("clientId")?).await,
            "oauth.finish" => {
                let mut a: Account = serde_json::from_value(p["account"].clone())?;
                let client = text("clientId")?;
                let Some(t) = oauth::poll(&self.oauth_base, &client, &text("deviceCode")?).await? else { return Ok(json!({ "pending": true })) };
                a.client_id = Some(client);
                self.add_account(a, Secret::Token(t.access), &t.refresh.context("Microsoft neposlal trvalé přihlášení")?).await
            }
            "folders.list" => self.folder_list(),
            "folders.create" => self.create_folder(&text("account")?, &text("name")?).await,
            "mail.sync" => self.sync(p["full"].as_bool().unwrap_or(true), p["account"].as_str()).await,
            "mail.older" => self.older(&text("account")?, &text("folder")?).await,
            "mail.list" => self.list(),
            "mail.search" => self.search(&text("text")?),
            "mail.searchServer" => self.search_server(&text("text")?).await,
            "mail.body" => self.body(&text("id")?).await,
            "mail.update" => self.update(serde_json::from_value(p)?).await,
            "mail.purge" => self.purge(ids()?).await,
            "mail.send" => self.send(serde_json::from_value(p)?).await,
            "mail.unsubscribe" => Ok(self.unsubscribe_info(&text("id")?).await?.map_or(Value::Null, |u| json!({ "kind": u.kind(), "target": u.target(), "url": u.url() }))),
            "mail.export" => { let (name, data) = self.export(&text("id")?).await?; Ok(json!({ "name": name, "data": B64.encode(data) })) }
            "mail.import" => self.import(&text("account")?, &text("folder")?, serde_json::from_value(p["messages"].clone())?).await,
            "mail.away" => self.away(&text("id")?, &text("subject")?, &text("text")?).await,
            "mail.open" => self.open_mail(&text("id")?).await,
            "crypt.list" => self.keys(),
            "crypt.create" => self.key_create(&text("account")?),
            "crypt.import" => self.key_import(&B64.decode(text("data")?).context("Poškozený soubor")?, p["password"].as_str()),
            "crypt.export" => self.key_export(p["id"].as_i64().context("Klíč nenalezen")?, p["password"].as_str()),
            "crypt.remove" => { self.db.lock().unwrap().execute("DELETE FROM keys WHERE id=?", [p["id"].as_i64()])?; Ok(Value::Null) }
            "mail.unsubscribeNow" => self.unsubscribe(&text("id")?).await,
            "mail.attachment" => {
                let index = p["index"].as_u64().context("Chybí příloha")? as usize;
                let f = self.files(&text("id")?, p["open"] == true).await?.into_iter().nth(index).context("Příloha nenalezena")?;
                Ok(json!({ "name": f.0, "data": B64.encode(f.1) }))
            }
            "contacts.list" => {
                let db = self.db.lock().unwrap();
                let mut q = db.prepare("SELECT address, name FROM contacts ORDER BY n DESC LIMIT 3000")?;
                let rows = q.query_map([], |r| Ok(json!({ "address": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)? })))?.collect::<Result<Vec<_>, _>>()?;
                Ok(Value::Array(rows))
            }
            // Kalendáře a kontakty na serveru
            "dav.list" => Ok(serde_json::to_value(self.dav_sources()?)?),
            "dav.add" => self.dav_add(serde_json::from_value(p["source"].clone())?, p["password"].as_str()).await,
            "dav.remove" => { let id = text("id")?; self.db.lock().unwrap().execute("DELETE FROM dav WHERE id=?", [&id])?; self.vault.delete(&format!("dav-{id}")).ok(); Ok(Value::Null) }
            "dav.collections" => self.dav(&text("id")?)?.collections().await,
            "dav.changes" => self.dav(&text("id")?)?.changes(&text("href")?, &text("kind")?, &serde_json::from_value(p["known"].clone())?).await,
            "dav.get" => self.dav(&text("id")?)?.get(&text("href")?).await,
            "dav.put" => self.dav(&text("id")?)?.put(&text("href")?, &text("kind")?, text("data")?, p["etag"].as_str()).await,
            "dav.delete" => self.dav(&text("id")?)?.delete(&text("href")?, &text("etag")?).await,
            "share.load" => self.share_load(),
            "share.save" => self.share_save(&p["data"]),
            "share.look" => self.share_look(&text("accountId")?).await,
            "share.join" => self.share_join(&text("accountId")?, &text("password")?, p["fresh"] == true).await,
            "share.pull" => self.share_pull(&serde_json::from_value::<Vec<String>>(p["known"].clone())?).await,
            "share.push" => self.share_push(&p["doc"], &serde_json::from_value::<Vec<String>>(p["old"].clone())?).await,
            "share.leave" => self.share_leave(p["wipe"] == true).await,
            "state.get" => self.state_get(),
            "state.put" => self.state_put(p["rev"].as_i64().context("Chybí verze")?, &p["state"]),
            "spell.check" => { let words: Vec<String> = serde_json::from_value(p["words"].clone())?; Ok(tokio::task::spawn_blocking(move || spell::check(&words)).await?) }
            _ => bail!("Neznámá operace"),
        }
    }

    // Účty a spojení

    pub fn accounts(&self) -> Result<Vec<Account>> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT config FROM accounts ORDER BY rowid")?;
        let rows = q.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
        rows.iter().map(|c| Ok(serde_json::from_str(c)?)).collect()
    }
    fn account(&self, id: &str) -> Result<Account> { self.accounts()?.into_iter().find(|a| a.id == id).context("Účet nenalezen") }
    fn slot(&self, id: &str) -> Slot { self.slots.lock().unwrap().entry(id.into()).or_default().clone() }

    fn dav_sources(&self) -> Result<Vec<dav::Source>> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT config FROM dav ORDER BY rowid")?;
        let l = q.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        l.iter().map(|c| Ok(serde_json::from_str(c)?)).collect()
    }
    fn dav(&self, id: &str) -> Result<dav::Dav> {
        let s = self.dav_sources()?.into_iter().find(|s| s.id == id).context("Synchronizace nenalezena")?;
        let pass = self.vault.get(&s.account.clone().unwrap_or(format!("dav-{id}")))?;
        dav::Dav::new(&s, pass, self.allow_insecure_local)
    }
    /// Přidá server až po úspěšném přihlášení. Bez hesla použije to z poštovního účtu.
    async fn dav_add(&self, mut s: dav::Source, password: Option<&str>) -> Result<Value> {
        s.id = new_id();
        let pass = match (password, &s.account) {
            (Some(p), _) => { s.account = None; p.to_string() }
            (None, Some(a)) => { let a = self.account(a)?; if a.client_id.is_some() { bail!("Účet Microsoft kalendář tímto způsobem nenabízí") } self.vault.get(&a.id)? }
            _ => bail!("Chybí heslo"),
        };
        let collections = dav::Dav::new(&s, pass.clone(), self.allow_insecure_local)?.collections().await?;
        if s.account.is_none() { self.vault.set(&format!("dav-{}", s.id), &pass)?; }
        self.db.lock().unwrap().execute("INSERT INTO dav VALUES(?,?)", params![s.id, serde_json::to_string(&s)?])?;
        Ok(json!({ "id": s.id, "collections": collections }))
    }

    async fn secret(&self, a: &Account) -> Result<Secret> {
        let stored = self.vault.get(&a.id)?;
        let Some(client) = &a.client_id else { return Ok(Secret::Password(stored)) };
        if let Some((t, until)) = self.tokens.lock().unwrap().get(&a.id) { if *until > now_ms() { return Ok(Secret::Token(t.clone())) } }
        let t = oauth::refresh(&self.oauth_base, client, &stored).await?;
        if let Some(r) = t.refresh.filter(|r| *r != stored) { self.vault.set(&a.id, &r)?; }
        self.tokens.lock().unwrap().insert(a.id.clone(), (t.access.clone(), t.expires));
        Ok(Secret::Token(t.access))
    }

    /// Vezme otevřené spojení, pokud ještě žije, jinak se přihlásí znovu.
    async fn session(&self, a: &Account, slot: &mut Option<(Imap, Instant)>) -> Result<Imap> {
        if let Some((mut s, at)) = slot.take() {
            if at.elapsed() < Duration::from_secs(240) && imap::alive(&mut s).await { return Ok(s) }
        }
        imap::connect(a, &self.secret(a).await?).await
    }

    fn locked(&self, a: &Account) -> bool { self.vault.get(&a.id).is_err_and(|e| e.is::<vault::Missing>()) }
    async fn add_account(&self, mut a: Account, secret: Secret, stored: &str) -> Result<Value> {
        a.insecure_local &= self.allow_insecure_local;
        a.address.parse::<Address>().context("Neplatná emailová adresa")?;
        let known = self.accounts()?.into_iter().find(|x| x.address.eq_ignore_ascii_case(&a.address));
        if known.as_ref().is_some_and(|x| !self.locked(x)) { bail!("Tento účet už je přidaný") }
        self.verify(&a, &secret).await?;
        // Účet bez uloženého hesla se jen znovu přihlásí, pošta i nastavení mu zůstanou.
        if let Some(x) = known { self.vault.set(&x.id, stored)?; return Ok(serde_json::to_value(x)?) }
        a.id = new_id();
        self.vault.set(&a.id, stored)?;
        self.db.lock().unwrap().execute("INSERT INTO accounts VALUES(?,?)", params![a.id, serde_json::to_string(&a)?])?;
        Ok(serde_json::to_value(a)?)
    }
    async fn verify(&self, a: &Account, secret: &Secret) -> Result<()> {
        let mut s = imap::connect(a, secret).await?;
        imap::folders(&mut s).await?;
        s.logout().await.ok();
        let ok = tokio::time::timeout(Duration::from_secs(25), smtp(a, secret)?.test_connection()).await
            .map_err(|_| anyhow!("Server {} neodpověděl včas", a.smtp_host))?.map_err(|e| anyhow!("Příjem funguje, ale přihlášení k odesílání selhalo: {e}"))?;
        if !ok { bail!("Server pro odesílání odmítl spojení") }
        Ok(())
    }
    async fn change_password(&self, id: &str, password: &str) -> Result<Value> {
        let a = self.account(id)?;
        if a.client_id.is_some() { bail!("Účet Microsoft se přihlašuje bez hesla") }
        self.verify(&a, &Secret::Password(password.into())).await?;
        *self.slot(id).lock().await = None;
        self.vault.set(id, password)?;
        Ok(Value::Null)
    }
    fn update_account(&self, id: &str, p: &Value) -> Result<Value> {
        let mut a = self.account(id)?;
        for (key, field) in [("name", &mut a.name), ("fullName", &mut a.full_name), ("color", &mut a.color), ("signature", &mut a.signature)] {
            if let Some(v) = p[key].as_str() { *field = v.into(); }
        }
        self.db.lock().unwrap().execute("UPDATE accounts SET config=? WHERE id=?", params![serde_json::to_string(&a)?, id])?;
        Ok(serde_json::to_value(a)?)
    }
    /// Odebere účet jen z MailPointu, na poštovním serveru nic nemaže.
    async fn remove_account(&self, id: &str) -> Result<Value> {
        let slot = self.slot(id);
        *slot.lock().await = None;
        self.share_off(Some(id))?;
        self.vault.delete(id)?;
        self.tokens.lock().unwrap().remove(id);
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        for sql in ["DELETE FROM messages WHERE account=?", "DELETE FROM folders WHERE account=?", "DELETE FROM accounts WHERE id=?"] { tx.execute(sql, [id])?; }
        tx.commit()?;
        Ok(Value::Null)
    }

    /// Dokud běží, hlídá doručenou poštu účtu a při změně zavolá `changed`.
    pub async fn watch(&self, id: &str, changed: impl Fn() + Send + Sync) {
        let mut pause = 5;
        while let Ok(a) = self.account(id) {
            let r = async { imap::wait_for_change(imap::connect(&a, &self.secret(&a).await?).await?).await }.await;
            match r {
                Ok(true) => { pause = 5; changed(); }
                Ok(false) => pause = 5,
                Err(_) => { tokio::time::sleep(Duration::from_secs(pause)).await; pause = (pause * 2).min(300); }
            }
        }
    }

    // Synchronizace

    async fn sync(&self, full: bool, only: Option<&str>) -> Result<Value> {
        let accounts: Vec<_> = self.accounts()?.into_iter().filter(|a| only.is_none_or(|o| o == a.id)).collect();
        let results = futures::future::join_all(accounts.iter().map(|a| async move {
            let slot = self.slot(&a.id);
            let mut slot = slot.lock().await;
            tokio::time::timeout(Duration::from_secs(600), self.sync_account(a, &mut slot, full)).await
                .unwrap_or_else(|_| Err(anyhow!("Synchronizace trvala příliš dlouho")))
        })).await;
        let (mut new, mut errors, mut changed) = (vec![], vec![], false);
        for (a, r) in accounts.iter().zip(results) {
            match r {
                Ok((ids, c)) => { new.extend(ids); changed |= c; }
                Err(e) => {
                    changed = true;
                    self.db.lock().unwrap().execute("UPDATE messages SET gone=0 WHERE account=?", [&a.id])?;
                    errors.push(json!({ "account": a.address, "error": format!("{e:#}") }));
                }
            }
        }
        Ok(json!({ "newIds": new, "errors": errors, "changed": changed }))
    }

    async fn sync_account(&self, a: &Account, slot: &mut Option<(Imap, Instant)>, full: bool) -> Result<(Vec<String>, bool)> {
        let mut s = self.session(a, slot).await?;
        let f = imap::folders(&mut s).await?;
        let mut changed = self.save_folders(a, &f)?;
        let gmail = f.archive_is_all && s.capabilities().await?.has_str("X-GM-EXT-1");
        let (mut quick, mut rest): (Vec<_>, Vec<_>) = f.list.iter().filter(|x| x.key != "archive" || !f.archive_is_all || gmail)
            .partition(|x| full || x.key == "inbox" || x.key == "sent");
        // 1. Zjistit změny. Když něco zmizelo, projít všechny složky: přesunutou zprávu tak poznáme a necháme jí štítky.
        let mut scans = vec![];
        loop {
            for x in quick.drain(..) {
                let query = if x.key == "archive" && gmail { "X-GM-RAW \"-in:inbox -in:sent -in:trash -in:spam -in:drafts has:nouserlabels\"" } else { "NOT DELETED" };
                let (scan, c) = self.scan(&mut s, a, x, query).await?;
                changed |= c;
                scans.push(scan);
            }
            let missing: bool = self.db.lock().unwrap().query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE account=? AND (gone=1 OR uid IS NULL))", [&a.id], |r| r.get(0))?;
            if !missing || rest.is_empty() { break }
            quick.append(&mut rest);
        }
        // 2. Stáhnout nové zprávy.
        let mut new = vec![];
        for x in &scans {
            if x.fresh.is_empty() { continue }
            changed = true;
            s.examine(&x.name).await?;
            for (id, uid, inserted) in self.fetch(&mut s, a, &x.key, &x.fresh).await? {
                if inserted && x.key == "inbox" && x.last > 0 && uid > x.last { new.push(id) }
            }
        }
        // 3. Uklidit, co ze serveru opravdu zmizelo.
        {
            let mut db = self.db.lock().unwrap();
            let tx = db.transaction()?;
            changed |= tx.execute("DELETE FROM messages WHERE account=? AND gone=1", [&a.id])? > 0;
            for x in &scans {
                changed |= tx.execute("DELETE FROM messages WHERE account=? AND role=? AND uid IS NULL", params![a.id, x.key])? > 0;
                let top = x.fresh.iter().copied().max().unwrap_or(0).max(x.last).max(1);
                tx.execute("UPDATE folders SET last_uid=? WHERE account=? AND key=?", params![top, a.id, x.key])?;
            }
            tx.commit()?;
        }
        *slot = Some((s, Instant::now()));
        Ok((new, changed))
    }

    async fn create_folder(&self, account: &str, name: &str) -> Result<Value> {
        let name = name.trim();
        if name.is_empty() || name.chars().any(|c| c.is_control() || "/\\.%*\"".contains(c)) { bail!("Název složky obsahuje nepovolené znaky") }
        let a = self.account(account)?;
        let slot = self.slot(account);
        let mut slot = slot.lock().await;
        let mut s = self.session(&a, &mut slot).await?;
        let raw = imap::encode_name(name);
        // Některé servery dovolí složky jen uvnitř doručené pošty.
        if let Err(e) = s.create(&raw).await { if s.create(format!("INBOX.{raw}")).await.is_err() { bail!("Složku nejde vytvořit: {e}") } }
        let f = imap::folders(&mut s).await?;
        self.save_folders(&a, &f)?;
        *slot = Some((s, Instant::now()));
        Ok(Value::Null)
    }

    fn save_folders(&self, a: &Account, f: &imap::Folders) -> Result<bool> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let old: HashSet<String> = tx.prepare("SELECT key FROM folders WHERE account=?")?.query_map([&a.id], |r| r.get(0))?.collect::<Result<_, _>>()?;
        for (i, x) in f.list.iter().enumerate() {
            tx.execute("INSERT INTO folders(account,key,name,title,lim,pos) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT DO UPDATE SET name=?3, title=?4, pos=?6", params![a.id, x.key, x.name, x.title, WINDOW, i as i64])?;
        }
        let now: HashSet<String> = f.list.iter().map(|x| x.key.clone()).collect();
        for key in old.difference(&now) {
            tx.execute("DELETE FROM folders WHERE account=? AND key=?", params![a.id, key])?;
            tx.execute("UPDATE messages SET uid=NULL, gone=1 WHERE account=? AND role=?", params![a.id, key])?;
        }
        tx.commit()?;
        Ok(old != now)
    }

    async fn scan(&self, s: &mut Imap, a: &Account, x: &imap::Folder, query: &str) -> Result<(Scan, bool)> {
        let mbox = s.examine(&x.name).await?;
        let validity = mbox.uid_validity.unwrap_or(0);
        let mut on_server = if mbox.exists == 0 { vec![] } else { imap::search(s, query).await? };
        let present: HashSet<u32> = on_server.iter().copied().collect();
        let mut changed = false;
        let (known, last, window) = {
            let mut db = self.db.lock().unwrap();
            let tx = db.transaction()?;
            let (old, mut last, lim): (i64, u32, u32) = tx.query_row("SELECT validity, last_uid, lim FROM folders WHERE account=? AND key=?", params![a.id, x.key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            if old != validity as i64 {
                changed |= tx.execute("UPDATE messages SET uid=NULL, gone=1 WHERE account=? AND role=?", params![a.id, x.key])? > 0;
                last = 0;
            }
            let more = on_server.len() > lim as usize;
            let window = on_server.split_off(on_server.len().saturating_sub(lim as usize));
            tx.execute("UPDATE folders SET validity=?, last_uid=?, more=? WHERE account=? AND key=?", params![validity, last, more, a.id, x.key])?;
            let known: HashSet<u32> = tx.prepare("SELECT uid FROM messages WHERE account=? AND role=? AND uid IS NOT NULL")?.query_map(params![a.id, x.key], |r| r.get(0))?.collect::<Result<_, _>>()?;
            for uid in known.difference(&present) {
                changed = true;
                tx.execute("UPDATE messages SET uid=NULL, gone=1 WHERE account=? AND role=? AND uid=?", params![a.id, x.key, uid])?;
            }
            tx.commit()?;
            (known, last, window)
        };
        let refresh: Vec<u32> = known.intersection(&present).copied().collect();
        for chunk in refresh.chunks(500) {
            let got: Vec<_> = s.uid_fetch(imap::uid_set(chunk), "(UID FLAGS)").await?.try_collect().await?;
            let mut db = self.db.lock().unwrap();
            let tx = db.transaction()?;
            for m in &got {
                let (seen, flagged) = flags(m);
                changed |= tx.execute("UPDATE messages SET seen=?1, flagged=?2 WHERE account=?3 AND role=?4 AND uid=?5 AND (seen<>?1 OR flagged<>?2)", params![seen, flagged, a.id, x.key, m.uid])? > 0;
            }
            tx.commit()?;
        }
        let fresh = window.into_iter().filter(|u| !known.contains(u)).rev().collect();
        Ok((Scan { key: x.key.clone(), name: x.name.clone(), fresh, last }, changed))
    }

    /// Stáhne zprávy z právě otevřené složky.
    async fn fetch(&self, s: &mut Imap, a: &Account, key: &str, uids: &[u32]) -> Result<Vec<(String, u32, bool)>> {
        let mut out = vec![];
        for uids in uids.chunks(200) {
            let sizes: Vec<_> = s.uid_fetch(imap::uid_set(uids), "(UID RFC822.SIZE)").await?.try_collect().await?;
            let big: HashSet<u32> = sizes.iter().filter(|m| m.size.unwrap_or(0) > PARTIAL).filter_map(|m| m.uid).collect();
            let (large, small): (Vec<u32>, Vec<u32>) = uids.iter().partition(|u| big.contains(u));
            for (list, query) in [(small, "(UID FLAGS INTERNALDATE BODY.PEEK[])".to_string()), (large, format!("(UID FLAGS INTERNALDATE BODY.PEEK[]<0.{PARTIAL}>)"))] {
                for chunk in list.chunks(20) {
                    let got: Vec<_> = s.uid_fetch(imap::uid_set(chunk), &query).await?.try_collect().await?;
                    let mut db = self.db.lock().unwrap();
                    let tx = db.transaction()?;
                    for m in &got {
                        let (Some(uid), Some(raw)) = (m.uid, m.body()) else { continue };
                        let received = m.internal_date().map(|d| d.timestamp_millis());
                        let (id, inserted) = store(&tx, a, key, uid, raw, !big.contains(&uid), flags(m), received)?;
                        out.push((id, uid, inserted));
                    }
                    tx.commit()?;
                }
            }
        }
        Ok(out)
    }

    async fn older(&self, account: &str, key: &str) -> Result<Value> {
        self.db.lock().unwrap().execute("UPDATE folders SET lim=lim+? WHERE account=? AND key=?", params![OLDER, account, key])?;
        self.sync(true, Some(account)).await
    }

    /// Hledá ve všech složkách na serverech a nalezené zprávy stáhne.
    async fn search_server(&self, text: &str) -> Result<Value> {
        let words: Vec<String> = text.split_whitespace().filter(|w| !w.contains(':')).map(|w| w.replace(['"', '\\', '\r', '\n'], "")).filter(|w| !w.is_empty()).collect();
        if words.is_empty() { bail!("Zadej hledaný text") }
        let term = words.iter().map(|w| format!("TEXT \"{w}\"")).collect::<Vec<_>>().join(" ");
        let term = if term.is_ascii() { term } else { format!("CHARSET UTF-8 {term}") };
        let accounts = self.accounts()?;
        let term = &term;
        let results = futures::future::join_all(accounts.iter().map(|a| async move {
            let slot = self.slot(&a.id);
            let mut slot = slot.lock().await;
            tokio::time::timeout(Duration::from_secs(120), async {
                let mut s = self.session(a, &mut slot).await?;
                let f = imap::folders(&mut s).await?;
                self.save_folders(a, &f)?;
                let mut found = 0;
                for x in f.list.iter().filter(|x| x.key != "archive" || !f.archive_is_all) {
                    let mbox = s.examine(&x.name).await?;
                    // Bez předchozí synchronizace složky nevíme, že UID platí.
                    let validity: i64 = self.db.lock().unwrap().query_row("SELECT validity FROM folders WHERE account=? AND key=?", params![a.id, x.key], |r| r.get(0))?;
                    if mbox.exists == 0 || validity != mbox.uid_validity.unwrap_or(0) as i64 { continue }
                    let mut uids = imap::search(&mut s, term).await?;
                    uids.reverse();
                    uids.truncate(100);
                    let known: HashSet<u32> = self.db.lock().unwrap().prepare("SELECT uid FROM messages WHERE account=? AND role=? AND uid IS NOT NULL")?.query_map(params![a.id, x.key], |r| r.get(0))?.collect::<Result<_, _>>()?;
                    uids.retain(|u| !known.contains(u));
                    found += self.fetch(&mut s, a, &x.key, &uids).await?.len();
                }
                *slot = Some((s, Instant::now()));
                Ok::<_, anyhow::Error>(found)
            }).await.unwrap_or_else(|_| Err(anyhow!("hledání trvalo příliš dlouho")))
        })).await;
        let mut errors = vec![];
        let mut found = 0;
        for (a, r) in accounts.iter().zip(results) { match r { Ok(n) => found += n, Err(e) => errors.push(format!("{}: {e:#}", a.address)) } }
        Ok(json!({ "found": found, "errors": errors }))
    }

    // Čtení

    fn folder_list(&self) -> Result<Value> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT account, key, title, more FROM folders ORDER BY pos")?;
        let rows = q.query_map([], |r| Ok(json!({ "accountId": r.get::<_, String>(0)?, "key": r.get::<_, String>(1)?, "title": r.get::<_, String>(2)?, "more": r.get::<_, bool>(3)? })))?.collect::<Result<Vec<_>, _>>()?;
        Ok(Value::Array(rows))
    }

    fn list(&self) -> Result<Value> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT id, account, role, from_name, from_address, to_, cc, subject, substr(text,1,?), date, seen, flagged, attachments, thread, message_id FROM messages WHERE gone=0 AND message_id NOT LIKE '%@mailpoint.sync'")?;
        let rows = q.query_map([SNIPPET as i64], |r| {
            let files: String = r.get(12)?;
            Ok(json!({
                "id": r.get::<_, String>(0)?, "accountId": r.get::<_, String>(1)?, "folder": r.get::<_, String>(2)?,
                "fromName": r.get::<_, String>(3)?, "fromAddress": r.get::<_, String>(4)?, "to": r.get::<_, String>(5)?, "cc": r.get::<_, String>(6)?,
                "subject": r.get::<_, String>(7)?, "body": r.get::<_, String>(8)?, "date": r.get::<_, i64>(9)?,
                "unread": !r.get::<_, bool>(10)?, "flagged": r.get::<_, bool>(11)?,
                "attachments": serde_json::from_str::<Value>(&files).unwrap_or(json!([])), "thread": r.get::<_, String>(13)?, "mid": r.get::<_, String>(14)?,
            }))
        })?.collect::<Result<Vec<_>, _>>()?;
        Ok(Value::Array(rows))
    }

    fn search(&self, text: &str) -> Result<Value> {
        let words: Vec<String> = fold(text).split_whitespace().map(str::to_owned).collect();
        // Slovo s minusem zprávu naopak vyloučí.
        let (words, tests): (Vec<&str>, Vec<&str>) = words.iter().map(|w| match w.strip_prefix('-') { Some(x) if !x.is_empty() => (x, " AND instr(search, ?)=0"), _ => (w.as_str(), " AND instr(search, ?)>0") }).unzip();
        let sql = format!("SELECT id FROM messages WHERE gone=0{}", tests.concat());
        let db = self.db.lock().unwrap();
        let ids = db.prepare(&sql)?.query_map(rusqlite::params_from_iter(&words), |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
        Ok(json!(ids))
    }

    async fn body(&self, id: &str) -> Result<Value> {
        let load = || -> Result<(String, Option<String>, bool)> {
            self.db.lock().unwrap().query_row("SELECT text, html, complete FROM messages WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?.context("Zpráva už neexistuje")
        };
        let (mut text, mut html, complete) = load()?;
        let mut note = None;
        if !complete {
            match self.raw(id).await {
                Ok(raw) => {
                    let c = content(&MessageParser::default().parse(&raw).context("Zprávu nejde přečíst")?);
                    self.db.lock().unwrap().execute("UPDATE messages SET text=?, html=?, search=search||?, attachments=?, complete=1 WHERE id=?", params![c.text, c.html, fold(&c.text), c.files, id])?;
                    (text, html, _) = load()?;
                }
                Err(e) => note = Some(format!("Zobrazená je jen část zprávy: {e:#}")),
            }
        }
        Ok(json!({ "text": text, "html": html, "note": note }))
    }

    async fn raw(&self, id: &str) -> Result<Vec<u8>> {
        let a = self.account(&self.account_of(id)?)?;
        let slot = self.slot(&a.id);
        let mut slot = slot.lock().await;
        let row = self.located(&a, &mut slot, &[id.to_string()]).await?.remove(0);
        let mut s = self.session(&a, &mut slot).await?;
        self.open_folder(&mut s, &a, &row.role, false).await?;
        let got: Vec<_> = s.uid_fetch(row.uid.unwrap_or(0).to_string(), "(UID BODY.PEEK[])").await?.try_collect().await?;
        let raw = got.iter().find_map(|m| m.body()).context("Zpráva už na serveru není")?.to_vec();
        *slot = Some((s, Instant::now()));
        Ok(raw)
    }

    /// Název, obsah a zda jde o obrázek vložený do textu.
    async fn files(&self, id: &str, open: bool) -> Result<Vec<(String, Vec<u8>, bool)>> {
        let mut raw = self.raw(id).await?;
        if open { if let Some(inner) = self.unwrap(&raw)?.inner { raw = inner; } }
        let m = MessageParser::default().parse(&raw).context("Zprávu nejde přečíst")?;
        let html = html_of(&m).unwrap_or_default();
        Ok(m.attachments().enumerate().map(|(i, p)| (file_name(p.attachment_name(), i), p.decoded().into_owned(), is_inline(&p, &html))).collect())
    }

    /// Odhlášení, které odesílatel nabízí v hlavičce zprávy.
    async fn unsubscribe_info(&self, id: &str) -> Result<Option<Unsub>> {
        let saved: Option<String> = self.db.lock().unwrap().query_row("SELECT unsub FROM messages WHERE id=?", [id], |r| r.get(0)).optional()?.context("Zpráva už neexistuje")?;
        let head = match saved {
            Some(h) => h,
            None => {
                let raw = self.head(id).await?;
                let h = unsub_head(&MessageParser::default().parse(&raw).unwrap_or_default());
                self.db.lock().unwrap().execute("UPDATE messages SET unsub=? WHERE id=?", params![h, id])?;
                h
            }
        };
        Ok(Unsub::parse(&head))
    }
    async fn unsubscribe(&self, id: &str) -> Result<Value> {
        match self.unsubscribe_info(id).await?.context("Odesílatel odhlášení nenabízí")? {
            Unsub::Click(url) => {
                let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).redirect(reqwest::redirect::Policy::none()).build()?;
                let r = http.post(url).header("content-type", "application/x-www-form-urlencoded").body("List-Unsubscribe=One-Click").send().await.map_err(|_| anyhow!("Server odesílatele neodpověděl"))?;
                if !r.status().is_success() { bail!("Server odesílatele odhlášení nepřijal ({})", r.status().as_u16()) }
                Ok(Value::Null)
            }
            Unsub::Mail { to, subject, body } => {
                self.send(serde_json::from_value(json!({ "accountId": self.account_of(id)?, "to": to, "subject": subject, "body": body }))?).await
            }
            Unsub::Web(_) => bail!("Odhlášení se dokončuje na stránce odesílatele"),
        }
    }

    // Změny

    fn account_of(&self, id: &str) -> Result<String> {
        self.db.lock().unwrap().query_row("SELECT account FROM messages WHERE id=?", [id], |r| r.get(0)).optional()?.context("Zpráva už neexistuje")
    }

    /// Řádky s platným UID; po přesunu je nejdřív potřeba synchronizace.
    async fn located(&self, a: &Account, slot: &mut Option<(Imap, Instant)>, ids: &[String]) -> Result<Vec<Row>> {
        let load = || -> Result<Vec<Row>> {
            let db = self.db.lock().unwrap();
            ids.iter().map(|id| db.query_row("SELECT id, role, uid FROM messages WHERE id=? AND account=?", params![id, a.id],
                |r| Ok(Row { id: r.get(0)?, role: r.get(1)?, uid: r.get(2)? })).optional()?.context("Zpráva už neexistuje")).collect()
        };
        let mut rows = load()?;
        if rows.iter().any(|r| r.uid.is_none()) { self.sync_account(a, slot, true).await?; rows = load()?; }
        if rows.iter().any(|r| r.uid.is_none()) { bail!("Zprávu zatím nejde na serveru dohledat") }
        Ok(rows)
    }

    async fn open_folder(&self, s: &mut Imap, a: &Account, key: &str, write: bool) -> Result<imap::Folders> {
        let f = imap::folders(s).await?;
        let name = f.name(key).context("Složka na serveru neexistuje")?;
        let mbox = if write { s.select(name).await? } else { s.examine(name).await? };
        let known: Option<i64> = self.db.lock().unwrap().query_row("SELECT validity FROM folders WHERE account=? AND key=?", params![a.id, key], |r| r.get(0)).optional()?;
        if known != Some(mbox.uid_validity.unwrap_or(0) as i64) { bail!("Složka se na serveru změnila, obnov poštu") }
        Ok(f)
    }

    fn by_account(&self, ids: &[String]) -> Result<BTreeMap<String, Vec<String>>> {
        let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for id in ids { groups.entry(self.account_of(id)?).or_default().push(id.clone()); }
        Ok(groups)
    }

    async fn update(&self, p: Patch) -> Result<Value> {
        let groups = self.by_account(&p.ids)?;
        if let Some(t) = &p.folder {
            if !ROLES.contains(&t.as_str()) && !t.starts_with("x:") { bail!("Neplatná složka") }
            if t.starts_with("x:") && groups.len() > 1 { bail!("Do vlastní složky jde přesunout jen zprávy ze stejného účtu") }
        }
        for (account, ids) in groups {
            let a = self.account(&account)?;
            let slot = self.slot(&account);
            let mut slot = slot.lock().await;
            let mut by_role: BTreeMap<String, Vec<Row>> = BTreeMap::new();
            for r in self.located(&a, &mut slot, &ids).await? { by_role.entry(r.role.clone()).or_default().push(r); }
            let mut s = self.session(&a, &mut slot).await?;
            for (role, rows) in by_role {
                let f = self.open_folder(&mut s, &a, &role, true).await?;
                let uids = imap::uid_set(&rows.iter().filter_map(|r| r.uid).collect::<Vec<_>>());
                for (value, flag, column) in [(p.unread.map(|u| !u), "\\Seen", "seen"), (p.flagged, "\\Flagged", "flagged")] {
                    let Some(on) = value else { continue };
                    imap::store_flag(&mut s, &uids, on, flag).await?;
                    let db = self.db.lock().unwrap();
                    for r in &rows { db.execute(&format!("UPDATE messages SET {column}=? WHERE id=?"), params![on, r.id])?; }
                }
                let Some(target) = p.folder.as_deref().filter(|t| *t != role) else { continue };
                let name = match f.name(target) {
                    Some(n) => n.to_string(),
                    None if target.starts_with("x:") => bail!("Cílová složka na serveru neexistuje"),
                    None => {
                        let n = match target { "archive" => "Archive", "spam" => "Junk", "trash" => "Trash", _ => "Sent" };
                        s.create(n).await.context("Složku nejde vytvořit")?;
                        n.to_string()
                    }
                };
                imap::move_uids(&mut s, &uids, &name).await.context("Přesun selhal")?;
                let db = self.db.lock().unwrap();
                for r in &rows { db.execute("UPDATE messages SET role=?, uid=NULL WHERE id=?", params![target, r.id])?; }
            }
            *slot = Some((s, Instant::now()));
        }
        Ok(Value::Null)
    }

    /// Nevratné smazání. Povolené jen z koše a nevyžádané pošty.
    async fn purge(&self, ids: Vec<String>) -> Result<Value> {
        for (account, ids) in self.by_account(&ids)? {
            let a = self.account(&account)?;
            let slot = self.slot(&account);
            let mut slot = slot.lock().await;
            let mut by_role: BTreeMap<String, Vec<Row>> = BTreeMap::new();
            for r in self.located(&a, &mut slot, &ids).await? { by_role.entry(r.role.clone()).or_default().push(r); }
            if by_role.keys().any(|r| r != "trash" && r != "spam") { bail!("Trvale smazat jde jen zprávy v koši a nevyžádané poště") }
            let mut s = self.session(&a, &mut slot).await?;
            for (role, rows) in by_role {
                self.open_folder(&mut s, &a, &role, true).await?;
                imap::purge_uids(&mut s, &imap::uid_set(&rows.iter().filter_map(|r| r.uid).collect::<Vec<_>>())).await?;
                let db = self.db.lock().unwrap();
                for r in &rows { db.execute("DELETE FROM messages WHERE id=?", [&r.id])?; }
            }
            *slot = Some((s, Instant::now()));
        }
        Ok(Value::Null)
    }

    async fn send(&self, o: Outgoing) -> Result<Value> {
        let a = self.account(&o.account_id)?;
        let mut files: Vec<(String, Vec<u8>)> = vec![];
        if let Some(id) = &o.forward_of { files = self.files(id, o.opened).await?.into_iter().filter(|f| !f.2).map(|f| (f.0, f.1)).collect(); }
        for f in o.files { files.push((f.name, B64.decode(f.data).context("Poškozená příloha")?)); }
        let mine = format!("{}@{}", new_id(), a.address.rsplit('@').next().unwrap_or("mailpoint"));
        let from = Mailbox::new(Some(a.full_name.clone()).filter(|n| !n.is_empty()), a.address.parse()?);
        let mut b = lettre::Message::builder().from(from).subject(o.subject.replace(['\r', '\n'], " "))
            .message_id(Some(format!("<{mine}>")));
        let parse = |x: &str| x.parse::<Mailbox>().with_context(|| format!("Neplatná adresa {x}"));
        for x in split(&o.to) { b = b.to(parse(x)?); }
        for x in split(&o.cc) { b = b.cc(parse(x)?); }
        for x in split(&o.bcc) { b = b.bcc(parse(x)?); }
        if o.auto {
            let h = |k: &'static str, v: &str| lettre::message::header::HeaderValue::new(lettre::message::header::HeaderName::new_from_ascii_str(k), v.into());
            b = b.raw_header(h("Auto-Submitted", "auto-replied")).raw_header(h("X-Auto-Response-Suppress", "All")).raw_header(h("Precedence", "bulk"));
        }
        let mut thread = mine.clone();
        if let Some(id) = &o.reply_to {
            let found: Option<(String, String)> = self.db.lock().unwrap().query_row("SELECT message_id, refs FROM messages WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            if let Some((mid, refs)) = found.filter(|f| !f.0.is_empty()) {
                thread = refs.split_whitespace().next().unwrap_or(&mid).trim_matches(['<', '>']).to_string();
                b = b.in_reply_to(format!("<{mid}>")).references(format!("{refs} <{mid}>").trim().to_string());
            }
        }
        let plain = SinglePart::plain(o.body);
        let body = match o.html {
            None => match o.calendar {
                Some(ics) => { let method = ["REQUEST", "CANCEL"].into_iter().find(|m| ics.lines().any(|l| l.trim_end() == format!("METHOD:{m}"))).unwrap_or("REPLY"); MultiPart::mixed().multipart(MultiPart::alternative().singlepart(plain).singlepart(SinglePart::builder().header(ContentType::parse(&format!("text/calendar; method={method}; charset=UTF-8"))?).body(ics))) }
                None => MultiPart::mixed().singlepart(plain),
            },
            Some(html) => {
                let (html, images) = extract_images(&html);
                let mut related = MultiPart::related().singlepart(SinglePart::html(html));
                for (cid, kind, data) in images { related = related.singlepart(Attachment::new_inline(cid).body(data, ContentType::parse(&kind)?)); }
                MultiPart::mixed().multipart(MultiPart::alternative().singlepart(plain).multipart(related))
            }
        };
        let body = files.into_iter().try_fold(body, |m, (name, data)| Ok::<_, anyhow::Error>(m.singlepart(Attachment::new(name).body(data, ContentType::parse("application/octet-stream")?))))?;
        let message = match &o.crypt {
            Some(kind) if o.sign || o.encrypt => self.protect(b, body, kind, &a, (o.sign, o.encrypt), split(&o.to).chain(split(&o.cc)), split(&o.bcc))?,
            _ => b.multipart(body).context("Chybí příjemce")?,
        };
        let secret = self.secret(&a).await?;
        tokio::time::timeout(Duration::from_secs(180), smtp(&a, &secret)?.send(message.clone())).await
            .map_err(|_| anyhow!("Odesílání trvalo příliš dlouho. Než to zkusíš znovu, ověř složku Odeslané."))?
            .map_err(|e| anyhow!("Odeslání selhalo: {e}"))?;
        // Gmail a Microsoft ukládají odeslané samy. Chyba uložení nesmí vypadat jako neodeslaná zpráva.
        let mut warning = None;
        if !a.smtp_host.ends_with("gmail.com") && a.client_id.is_none() {
            let slot = self.slot(&a.id);
            let mut slot = slot.lock().await;
            let saved: Result<()> = async {
                let mut s = self.session(&a, &mut slot).await?;
                let f = imap::folders(&mut s).await?;
                let name = match f.name("sent") { Some(n) => n.to_string(), None => { s.create("Sent").await?; "Sent".into() } };
                s.append(name, Some("(\\Seen)"), None, message.formatted()).await?;
                *slot = Some((s, Instant::now()));
                Ok(())
            }.await;
            warning = saved.err().map(|e| format!("Zpráva odešla, ale kopii se nepodařilo uložit: {e:#}"));
        }
        Ok(json!({ "warning": warning, "thread": thread }))
    }

    // Štítky, pravidla, kalendář, úkoly a koncepty

    fn state_get(&self) -> Result<Value> {
        let row: Option<(i64, String)> = self.db.lock().unwrap().query_row("SELECT rev, json FROM state", [], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        Ok(match row { Some((rev, j)) => json!({ "rev": rev, "state": serde_json::from_str::<Value>(&j)? }), None => json!({ "rev": 0, "state": null }) })
    }

    /// Uloží stav jen tehdy, když ho mezitím nezměnilo jiné zařízení.
    fn state_put(&self, rev: i64, state: &Value) -> Result<Value> {
        let changed = {
            let db = self.db.lock().unwrap();
            if rev == 0 { db.execute("INSERT OR IGNORE INTO state VALUES(1,1,?)", [state.to_string()])? }
            else { db.execute("UPDATE state SET rev=rev+1, json=? WHERE rev=?", params![state.to_string(), rev])? }
        };
        if changed == 1 { return Ok(json!({ "rev": rev + 1 })) }
        let mut current = self.state_get()?;
        current["conflict"] = json!(true);
        Ok(current)
    }
}

fn split(s: &str) -> impl Iterator<Item = &str> { s.split(',').map(str::trim).filter(|x| !x.is_empty()) }

fn flags(m: &async_imap::types::Fetch) -> (bool, bool) {
    let (mut seen, mut flagged) = (false, false);
    for f in m.flags() {
        match f { async_imap::types::Flag::Seen => seen = true, async_imap::types::Flag::Flagged => flagged = true, _ => {} }
    }
    (seen, flagged)
}

fn file_name(name: Option<&str>, i: usize) -> String {
    let clean: String = name.unwrap_or("").chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c }).take(150).collect();
    let clean = clean.trim_matches(|c: char| c == '.' || c.is_whitespace()).to_string();
    if clean.is_empty() { format!("priloha-{}", i + 1) } else { clean }
}

fn human(n: usize) -> String {
    if n >= 1 << 20 { format!("{:.1} MB", n as f64 / 1048576.0).replace('.', ",") } else { format!("{} kB", n.div_ceil(1024)) }
}

fn html_of(m: &mail_parser::Message) -> Option<String> {
    m.html_body().any(|p| p.is_content_type("text", "html")).then(|| m.body_html(0).map(|h| h.into_owned())).flatten()
}
fn is_inline(p: &mail_parser::MessagePart, html: &str) -> bool { p.content_id().is_some_and(|c| !c.is_empty() && html.contains(&format!("cid:{c}"))) }

/// Hlavičky pro odhlášení uložené jako „1“ (umí jedno kliknutí) nebo „0“ a za tím seznam adres.
fn unsub_head(m: &mail_parser::Message) -> String {
    let get = |k: &'static str| m.headers().get(k).map(|h| String::from_utf8_lossy(h.raw_value()).into_owned());
    let Some(list) = get("List-Unsubscribe") else { return String::new() };
    let click = get("List-Unsubscribe-Post").is_some_and(|v| v.to_lowercase().replace(' ', "").contains("list-unsubscribe=one-click"));
    format!("{}{}", click as u8, list.split_whitespace().collect::<String>())
}
#[derive(Debug, PartialEq)]
enum Unsub { Click(String), Mail { to: String, subject: String, body: String }, Web(String) }
impl Unsub {
    fn parse(head: &str) -> Option<Unsub> {
        let click = head.starts_with('1');
        let links: Vec<reqwest::Url> = head.split('<').skip(1).filter_map(|x| x.split('>').next()?.parse().ok()).collect();
        // Adresa z cizí zprávy nesmí mířit do místní sítě.
        let web = links.iter().find(|u| u.scheme() == "https" && u.port().is_none() && u.username().is_empty()
            && u.domain().is_some_and(|d| { let d = d.trim_end_matches('.'); d.contains('.') && !["local", "localhost", "internal", "lan", "home", "arpa"].contains(&d.rsplit('.').next().unwrap_or("")) }));
        if let (true, Some(u)) = (click, web) { return Some(Unsub::Click(u.to_string())) }
        let mail = links.iter().find(|u| u.scheme() == "mailto").and_then(|u| {
            let to = format!("mailto:x?to={}", u.path()).parse::<reqwest::Url>().ok()?.query_pairs().next()?.1.replace(' ', "+");
            to.parse::<Address>().ok()?;
            let get = |k: &str| u.query_pairs().find(|p| p.0.eq_ignore_ascii_case(k)).map(|p| p.1.chars().take(2000).collect::<String>()).filter(|v| !v.is_empty());
            Some(Unsub::Mail { to, subject: get("subject").unwrap_or("unsubscribe".into()), body: get("body").unwrap_or("unsubscribe".into()) })
        });
        mail.or_else(|| web.map(|u| Unsub::Web(u.to_string())))
    }
    fn kind(&self) -> &str { match self { Unsub::Click(_) => "click", Unsub::Mail { .. } => "mail", Unsub::Web(_) => "web" } }
    fn target(&self) -> String { match self { Unsub::Mail { to, .. } => to.clone(), Unsub::Click(u) | Unsub::Web(u) => u.parse::<reqwest::Url>().ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default() } }
    fn url(&self) -> Option<&str> { if let Unsub::Web(u) = self { Some(u) } else { None } }
}

struct Content { text: String, html: Option<String>, files: String }

/// Text, HTML s vloženými obrázky a seznam skutečných příloh.
fn content(m: &mail_parser::Message) -> Content {
    let original = html_of(m).unwrap_or_default();
    let mut html = original.clone();
    let mut files = vec![];
    for (i, p) in m.attachments().enumerate() {
        let data = p.decoded();
        if is_inline(&p, &original) {
            let kind = ["png", "jpeg", "gif", "webp", "bmp"].into_iter().find(|k| p.is_content_type("image", k)).or(p.is_content_type("image", "jpg").then_some("jpeg"));
            if let (Some(k), true) = (kind, data.len() < 8 << 20) { html = html.replace(&format!("cid:{}", p.content_id().unwrap_or("")), &format!("data:image/{k};base64,{}", B64.encode(&data))); }
            continue
        }
        // Pozvánky do kalendáře chodí často beze jména.
        let name = p.attachment_name().or(p.is_content_type("text", "calendar").then_some("pozvanka.ics"));
        files.push(json!({ "name": file_name(name, i), "size": human(data.len()), "index": i }));
    }
    Content { text: m.body_text(0).map(|t| t.into_owned()).unwrap_or_default(), html: Some(html).filter(|h| !h.is_empty()), files: Value::Array(files).to_string() }
}

/// Vložené obrázky odesílá jako součást zprávy; adresy data: většina příjemců nezobrazí.
fn extract_images(html: &str) -> (String, Vec<(String, String, Vec<u8>)>) {
    let (mut out, mut images, mut rest) = (String::new(), vec![], html);
    while let Some(i) = rest.find("\"data:image/") {
        let start = i + 1;
        let Some(len) = rest[start..].find('"') else { break };
        let uri = &rest[start..start + len];
        out.push_str(&rest[..start]);
        match uri[5..].split_once(";base64,").and_then(|(k, d)| Some((k.to_string(), B64.decode(d).ok()?))) {
            Some((kind, data)) => { let cid = format!("obrazek{}@mailpoint", images.len() + 1); out.push_str(&format!("cid:{cid}")); images.push((cid, kind, data)); }
            None => out.push_str(uri),
        }
        rest = &rest[start + len..];
    }
    (out + rest, images)
}

/// Uloží zprávu. Vrací její stálé ID a zda jde o dosud neznámou zprávu.
#[allow(clippy::too_many_arguments)]
fn store(db: &Connection, a: &Account, role: &str, uid: u32, raw: &[u8], complete: bool, (seen, flagged): (bool, bool), received: Option<i64>) -> Result<(String, bool)> {
    let m = MessageParser::default().parse(raw).unwrap_or_default();
    let mid = m.message_id().unwrap_or("").to_string();
    if !mid.is_empty() {
        let moved: Option<String> = db.query_row("SELECT id FROM messages WHERE account=? AND message_id=? AND uid IS NULL ORDER BY role=? DESC LIMIT 1", params![a.id, mid, role], |r| r.get(0)).optional()?;
        if let Some(id) = moved {
            db.execute("UPDATE messages SET role=?, uid=?, seen=?, flagged=?, gone=0 WHERE id=?", params![role, uid, seen, flagged, id])?;
            return Ok((id, false));
        }
    }
    let from = m.from().and_then(|l| l.first());
    let address = from.and_then(|f| f.address()).unwrap_or("").to_string();
    let name = from.and_then(|f| f.name()).filter(|n| !n.is_empty()).unwrap_or(&address).to_string();
    let join = |l: Option<mail_parser::AddressList>| l.map(|l| l.mailboxes().filter_map(|x| x.address()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
    let (to, cc, subject) = (join(m.to()), join(m.cc()), m.subject().unwrap_or("").to_string());
    let c = content(&m);
    let refs: Vec<&str> = m.references().map(|r| r.iter().collect()).unwrap_or_default();
    let thread = refs.first().copied().or(m.in_reply_to().and_then(|r| r.first())).unwrap_or(&mid).to_string();
    let now = now_ms();
    let date = m.date().map(|d| d.to_timestamp() * 1000).filter(|d| *d > 0 && *d <= now + 86_400_000).or(received).unwrap_or(now);
    let search = fold(&[&name, &address, &to, &cc, &subject, &c.text].map(String::as_str).join(" "));
    // Odeslané adresy mají v našeptávání přednost, spam se do něj nedostane.
    if role == "sent" {
        for x in m.to().iter().flat_map(|l| l.mailboxes()).chain(m.cc().iter().flat_map(|l| l.mailboxes())) {
            if let Some(ad) = x.address() { contact(db, ad, x.name().unwrap_or(""), 10)?; }
        }
    } else if role != "spam" && role != "trash" && !address.to_lowercase().contains("reply") { contact(db, &address, from.and_then(|f| f.name()).unwrap_or(""), 1)?; }
    let id = new_id();
    db.execute("INSERT INTO messages(id,account,role,uid,message_id,refs,thread,from_name,from_address,to_,cc,subject,text,html,date,seen,flagged,attachments,search,complete,unsub) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![id, a.id, role, uid, mid, refs.iter().map(|x| format!("<{x}>")).collect::<Vec<_>>().join(" "), thread, name, address, to, cc, subject, c.text, c.html, date, seen, flagged, c.files, search, complete, unsub_head(&m)])?;
    Ok((id, true))
}
fn contact(db: &Connection, address: &str, name: &str, n: i64) -> Result<()> {
    if address.parse::<Address>().is_err() { return Ok(()) }
    db.execute("INSERT INTO contacts VALUES(lower(?1),?2,?3) ON CONFLICT DO UPDATE SET n=n+?3, name=CASE WHEN ?2='' THEN name ELSE ?2 END", params![address, name, n])?;
    Ok(())
}

fn smtp(a: &Account, secret: &Secret) -> Result<AsyncSmtpTransport<Tokio1Executor>> {
    type T = AsyncSmtpTransport<Tokio1Executor>;
    let b = if imap::plain_allowed(a, &a.smtp_host) { return Ok(T::builder_dangerous(&a.smtp_host).port(a.smtp_port).build()) }
        else if a.smtp_port == 465 { T::relay(&a.smtp_host)? } else { T::starttls_relay(&a.smtp_host)? };
    let b = match secret {
        Secret::Password(p) => b.credentials(Credentials::new(a.username.clone(), p.clone())),
        Secret::Token(t) => b.credentials(Credentials::new(a.username.clone(), t.clone())).authentication(vec![Mechanism::Xoauth2]),
    };
    Ok(b.port(a.smtp_port).timeout(Some(Duration::from_secs(60))).build())
}

fn discover(address: &str) -> Value {
    let domain = address.rsplit('@').next().unwrap_or("").to_lowercase();
    let (imap, smtp, port, note) = match domain.as_str() {
        "seznam.cz" | "email.cz" | "post.cz" | "spoluzaci.cz" => ("imap.seznam.cz".into(), "smtp.seznam.cz".into(), 465, "V nastavení Seznam Emailu musí být povolený přístup přes IMAP. Při dvoufázovém ověření použij heslo pro aplikaci."),
        "gmail.com" | "googlemail.com" => ("imap.gmail.com".into(), "smtp.gmail.com".into(), 465, "Google vyžaduje dvoufázové ověření a heslo aplikace. Běžné heslo nefunguje."),
        "icloud.com" | "me.com" | "mac.com" => ("imap.mail.me.com".into(), "smtp.mail.me.com".into(), 587, "Apple vyžaduje heslo pro konkrétní aplikaci."),
        "outlook.com" | "hotmail.com" | "live.com" | "msn.com" => ("outlook.office365.com".into(), "smtp-mail.outlook.com".into(), 587, "Microsoft vyžaduje přihlášení na své stránce."),
        _ => (format!("imap.{domain}"), format!("smtp.{domain}"), 465, "Adresy serverů jsou odhad, ověř je u svého poskytovatele."),
    };
    json!({ "imapHost": imap, "imapPort": 993, "smtpHost": smtp, "smtpPort": port, "note": note, "auth": if smtp.contains("outlook") { "microsoft" } else { "password" } })
}

#[cfg(test)]
mod tests {
    use super::*;
    use vault::{FileVault, Vault};

    #[test]
    fn vault_encrypts_and_rejects_wrong_password() {
        let p = std::env::temp_dir().join(format!("mp-{}.json", super::new_id()));
        FileVault::open(&p, "spravne-heslo").unwrap().set("a", "tajemstvi").unwrap();
        assert!(!std::fs::read_to_string(&p).unwrap().contains("tajemstvi"));
        assert_eq!(FileVault::open(&p, "spravne-heslo").unwrap().get("a").unwrap(), "tajemstvi");
        assert!(FileVault::open(&p, "spatne-heslo").is_err());
        std::fs::remove_file(p).unwrap();
    }
    #[test]
    fn unsubscribe_picks_safe_way() {
        let read = |h: &str| Unsub::parse(&unsub_head(&MessageParser::default().parse(format!("From: a@b.example\r\n{h}\r\n\r\nx").as_bytes()).unwrap()));
        assert_eq!(read("Subject: nic"), None);
        assert_eq!(read("List-Unsubscribe: <mailto:off@b.example?subject=stop%20it>,\r\n <https://b.example/u?x=1>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click"), Some(Unsub::Click("https://b.example/u?x=1".into())));
        assert_eq!(read("List-Unsubscribe: <https://b.example/u>, <mailto:off+1@b.example?subject=stop%20it>"), Some(Unsub::Mail { to: "off+1@b.example".into(), subject: "stop it".into(), body: "unsubscribe".into() }));
        assert_eq!(read("List-Unsubscribe: <https://b.example/u>"), Some(Unsub::Web("https://b.example/u".into())));
        for bad in ["http://b.example/u", "https://127.0.0.1/u", "https://[::1]/u", "https://localhost/u", "https://router.local/u", "https://b.example:8443/u", "file:///etc/passwd", "mailto:a@b.example,c@d.example"] {
            assert_eq!(read(&format!("List-Unsubscribe: <{bad}>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click")), None, "{bad}");
        }
    }
    #[test]
    fn file_names_cannot_escape_folder() {
        assert_eq!(file_name(Some("../../x.pdf"), 0), "_.._x.pdf");
        assert_eq!(file_name(Some(".."), 1), "priloha-2");
    }
    #[test]
    fn search_ignores_accents_and_images_become_parts() {
        assert_eq!(fold("Žluťoučký KŮŇ"), "zlutoucky kun");
        let (h, i) = extract_images("<img src=\"data:image/png;base64,QUJD\"><img src=\"data:image/x\">");
        assert_eq!((h.as_str(), i.len(), i[0].2.as_slice()), ("<img src=\"cid:obrazek1@mailpoint\"><img src=\"data:image/x\">", 1, b"ABC".as_slice()));
    }

    #[test]
    fn local_vault_survives_restart_and_damage() {
        let dir = std::env::temp_dir().join(format!("mp-hesla-{}", super::new_id())); std::fs::create_dir_all(&dir).unwrap();
        FileVault::local(&dir).unwrap().set("a", "tajne-heslo").unwrap();
        assert_eq!(FileVault::local(&dir).unwrap().get("a").unwrap(), "tajne-heslo");
        assert!(!std::fs::read_to_string(dir.join("hesla.json")).unwrap().contains("tajne-heslo"));
        #[cfg(unix)]
        for f in ["klic", "hesla.json"] { assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(dir.join(f)).unwrap().permissions()) & 0o777, 0o600); }
        std::fs::remove_file(dir.join("klic")).unwrap();
        let v = FileVault::local(&dir).unwrap();
        assert!(v.get("a").unwrap_err().is::<vault::Missing>()); v.set("a", "nove").unwrap();
        assert_eq!(FileVault::local(&dir).unwrap().get("a").unwrap(), "nove");
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(feature = "keychain")]
    #[test]
    #[ignore = "sahá do systémové klíčenky"]
    fn keychain_round_trip() {
        let (k, id) = (vault::Keychain, format!("test-{}", super::new_id()));
        k.set(&id, "zkouška").unwrap(); assert_eq!(k.get(&id).unwrap(), "zkouška");
        k.set(&id, "dva").unwrap(); assert_eq!(k.get(&id).unwrap(), "dva");
        k.delete(&id).unwrap(); assert!(k.get(&id).is_err());
    }

    #[tokio::test]
    #[ignore = "potřebuje internet; nepřihlašuje se"]
    async fn real_smtp_servers_accept_tls() {
        for (host, port) in [("smtp.seznam.cz", 465), ("smtp.gmail.com", 465), ("smtp-mail.outlook.com", 587), ("smtp.mail.me.com", 587)] {
            use super::*; type T = AsyncSmtpTransport<Tokio1Executor>;
            let b = if port == 465 { T::relay(host) } else { T::starttls_relay(host) }.unwrap();
            println!("{host} {:?}", b.port(port).timeout(Some(Duration::from_secs(15))).build::<Tokio1Executor>().test_connection().await);
        }
    }
}
