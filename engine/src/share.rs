//! Synchronizace nastavení mezi počítači přes složku ve vlastní schránce uživatele.
//! Každá zpráva ve složce je celý zašifrovaný snímek. Nový se nejdřív uloží a až potom se smažou ty, ze kterých vznikl,
//! takže při souběhu dvou počítačů zůstanou snímky oba a příští čtení je sloučí.
use crate::{imap::{self, Imap}, vault, Account, Engine};
use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chacha20poly1305::{aead::{Aead, KeyInit, Payload}, Key, XChaCha20Poly1305, XNonce};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use futures::TryStreamExt;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{io::{Read, Write}, time::Instant};

/// Ostatní programy složku uvidí, MailPoint ji schová.
pub const FOLDER: &str = "MailPoint-sync";
/// Konec Message-ID; ničeho jiného se ve složce nedotkneme.
pub const MARK: &str = "@mailpoint.sync";
const SECRET: &str = "share";
const MAGIC: &[u8] = b"MPS1";
const LIMIT: u64 = 64 << 20;

struct Lock { salt: [u8; 16], key: [u8; 32] }
impl Lock {
    fn derive(password: &str, salt: [u8; 16]) -> Result<Self> {
        let p = argon2::Params::new(64 * 1024, 3, 1, Some(32)).map_err(|e| anyhow!("{e}"))?;
        let mut key = [0u8; 32];
        argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, p).hash_password_into(password.as_bytes(), &salt, &mut key).map_err(|e| anyhow!("{e}"))?;
        Ok(Lock { salt, key })
    }
    fn text(&self) -> String { B64.encode([&self.salt[..], &self.key[..]].concat()) }
    fn parse(s: &str) -> Result<Self> {
        let b = B64.decode(s)?;
        if b.len() != 48 { bail!("Klíč synchronizace je poškozený") }
        Ok(Lock { salt: b[..16].try_into()?, key: b[16..].try_into()? })
    }
    fn seal(&self, doc: &str) -> Result<Vec<u8>> {
        let mut z = GzEncoder::new(vec![], Compression::default());
        z.write_all(doc.as_bytes())?;
        let (head, nonce) = ([MAGIC, &self.salt].concat(), vault::random::<24>());
        let body = XChaCha20Poly1305::new(Key::from_slice(&self.key)).encrypt(XNonce::from_slice(&nonce), Payload { msg: &z.finish()?, aad: &head }).map_err(|_| anyhow!("Šifrování selhalo"))?;
        Ok([&head[..], &nonce, &body].concat())
    }
    fn open(&self, b: &[u8]) -> Result<String> {
        if salt_of(b)? != self.salt { bail!("Synchronizace ve schránce má jiné heslo. Vypni ji a zapni znovu.") }
        let plain = XChaCha20Poly1305::new(Key::from_slice(&self.key)).decrypt(XNonce::from_slice(&b[20..44]), Payload { msg: &b[44..], aad: &b[..20] }).map_err(|_| anyhow!("Heslo k synchronizaci nesedí"))?;
        let mut out = String::new();
        GzDecoder::new(&plain[..]).take(LIMIT).read_to_string(&mut out).context("Data synchronizace jsou poškozená")?;
        Ok(out)
    }
}
fn salt_of(b: &[u8]) -> Result<[u8; 16]> {
    if b.len() < 60 || !b.starts_with(MAGIC) { bail!("Data synchronizace jsou z novější verze MailPointu nebo jsou poškozená") }
    Ok(b[4..20].try_into()?)
}

fn wrap(a: &Account, id: &str, sealed: &[u8]) -> String {
    let body = B64.encode(sealed).as_bytes().chunks(76).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("\r\n");
    format!("From: MailPoint <{0}>\r\nTo: {0}\r\nSubject: MailPoint: synchronizace (nemazat)\r\nMessage-ID: <{id}>\r\nMIME-Version: 1.0\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\n\r\n{body}\r\n", a.address)
}
fn unwrap(raw: &[u8]) -> Result<Vec<u8>> {
    let text = String::from_utf8_lossy(raw);
    let body = text.split_once("\r\n\r\n").or_else(|| text.split_once("\n\n")).context("Data synchronizace jsou poškozená")?.1;
    Ok(B64.decode(body.split_whitespace().collect::<String>())?)
}
fn id_of(head: &[u8]) -> Option<String> {
    let id = mail_parser::MessageParser::default().parse(head)?.message_id()?.to_string();
    id.ends_with(MARK).then_some(id)
}

/// Snímky ve složce: UID a Message-ID. Složka po volání zůstane otevřená.
async fn heads(s: &mut Imap, folder: &str, write: bool) -> Result<Vec<(u32, String)>> {
    let mbox = if write { s.select(folder).await? } else { s.examine(folder).await? };
    if mbox.exists == 0 { return Ok(vec![]) }
    let uids = imap::search(s, "UNDELETED").await?;
    if uids.is_empty() { return Ok(vec![]) }
    let got: Vec<_> = s.uid_fetch(imap::uid_set(&uids), "(UID BODY.PEEK[HEADER])").await?.try_collect().await?;
    Ok(got.iter().filter_map(|m| Some((m.uid?, id_of(m.header()?)?))).collect())
}
async fn read(s: &mut Imap, uid: u32) -> Result<Vec<u8>> {
    let got: Vec<_> = s.uid_fetch(uid.to_string(), "(UID BODY.PEEK[])").await?.try_collect().await?;
    unwrap(got.iter().find_map(|m| m.body()).context("Data synchronizace zmizela, zkusím to znovu")?)
}
/// Smaže jen uvedené snímky. Gmail by je jinak nechal navždy ve Všech zprávách, proto jdou do koše.
async fn drop_old(s: &mut Imap, a: &Account, uids: &[u32]) -> Result<()> {
    if uids.is_empty() { return Ok(()) }
    let set = imap::uid_set(uids);
    if a.imap_host.ends_with("gmail.com") {
        if let Some(t) = imap::folders(s).await?.name("trash") { return imap::move_uids(s, &set, t).await }
    }
    imap::store_flag(s, &set, true, "\\Deleted").await?;
    imap::purge_uids(s, &set).await.ok();
    Ok(())
}

impl Engine {
    fn share_account(&self) -> Result<Account> {
        let id: Option<String> = self.db.lock().unwrap().query_row("SELECT account FROM share", [], |r| r.get(0)).optional()?;
        self.account(&id.context("Synchronizace je vypnutá")?)
    }
    pub(crate) fn share_load(&self) -> Result<Value> {
        let row: Option<(String, String)> = self.db.lock().unwrap().query_row("SELECT account, json FROM share", [], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        Ok(match row { Some((a, j)) => json!({ "account": a, "data": serde_json::from_str::<Value>(&j).unwrap_or(Value::Null) }), None => Value::Null })
    }
    pub(crate) fn share_save(&self, data: &Value) -> Result<Value> {
        self.db.lock().unwrap().execute("UPDATE share SET json=?", [data.to_string()])?;
        Ok(Value::Null)
    }
    pub(crate) async fn share_look(&self, account: &str) -> Result<Value> {
        let a = self.account(account)?;
        let slot = self.slot(&a.id);
        let mut slot = slot.lock().await;
        let mut s = self.session(&a, &mut slot).await?;
        let found = match imap::share_folder(&mut s).await? { Some(f) => !heads(&mut s, &f, false).await?.is_empty(), None => false };
        *slot = Some((s, Instant::now()));
        Ok(json!({ "found": found }))
    }
    /// Zapne synchronizaci. Když už ve schránce data jsou, heslo k nim musí sedět; `fresh` je nahradí.
    pub(crate) async fn share_join(&self, account: &str, password: &str, fresh: bool) -> Result<Value> {
        if password.chars().count() < 10 { bail!("Heslo k synchronizaci musí mít aspoň 10 znaků") }
        let a = self.account(account)?;
        let slot = self.slot(&a.id);
        let mut slot = slot.lock().await;
        let mut s = self.session(&a, &mut slot).await?;
        let mut blobs = vec![];
        if let Some(f) = imap::share_folder(&mut s).await? {
            let list = heads(&mut s, &f, fresh).await?;
            if fresh { drop_old(&mut s, &a, &list.iter().map(|x| x.0).collect::<Vec<_>>()).await?; }
            else { for (uid, _) in list { blobs.push(read(&mut s, uid).await?); } }
        }
        *slot = Some((s, Instant::now()));
        let salt = match blobs.first() { Some(b) => salt_of(b)?, None => vault::random::<16>() };
        let password = password.to_string();
        let lock = tokio::task::spawn_blocking(move || Lock::derive(&password, salt)).await??;
        for b in &blobs { lock.open(b)?; }
        self.vault.set(SECRET, &lock.text())?;
        let db = self.db.lock().unwrap();
        db.execute("DELETE FROM share", [])?;
        db.execute("INSERT INTO share VALUES(1,?,'null')", [&a.id])?;
        Ok(json!({ "found": !blobs.is_empty() }))
    }
    /// Vrátí seznam snímků a obsah těch, které volající ještě nezná.
    pub(crate) async fn share_pull(&self, known: &[String]) -> Result<Value> {
        let (a, lock) = (self.share_account()?, Lock::parse(&self.vault.get(SECRET)?)?);
        let slot = self.slot(&a.id);
        let mut slot = slot.lock().await;
        let mut s = self.session(&a, &mut slot).await?;
        let (mut ids, mut docs) = (vec![], vec![]);
        if let Some(f) = imap::share_folder(&mut s).await? {
            for (uid, id) in heads(&mut s, &f, false).await? {
                if !known.contains(&id) { docs.push(serde_json::from_str::<Value>(&lock.open(&read(&mut s, uid).await?)?)?); }
                ids.push(id);
            }
        }
        *slot = Some((s, Instant::now()));
        Ok(json!({ "heads": ids, "docs": docs }))
    }
    /// Uloží snímek a smaže jen ty, které jsou v něm už započítané.
    pub(crate) async fn share_push(&self, doc: &Value, old: &[String]) -> Result<Value> {
        let (a, lock) = (self.share_account()?, Lock::parse(&self.vault.get(SECRET)?)?);
        let sealed = lock.seal(&doc.to_string())?;
        let slot = self.slot(&a.id);
        let mut slot = slot.lock().await;
        let mut s = self.session(&a, &mut slot).await?;
        let folder = match imap::share_folder(&mut s).await? {
            Some(f) => f,
            None => {
                if s.create(FOLDER).await.is_err() { s.create(format!("INBOX.{FOLDER}")).await.context("Složku pro synchronizaci nejde vytvořit")?; }
                imap::share_folder(&mut s).await?.context("Složku pro synchronizaci nejde najít")?
            }
        };
        let id = format!("{}{MARK}", crate::new_id());
        s.append(&folder, Some("(\\Seen)"), None, wrap(&a, &id, &sealed)).await.context("Synchronizaci nejde uložit do schránky")?;
        // Nový snímek musí být na serveru vidět dřív, než staré zmizí.
        let now = heads(&mut s, &folder, true).await?;
        if !now.iter().any(|x| x.1 == id) { bail!("Server uložená data synchronizace neukázal") }
        drop_old(&mut s, &a, &now.iter().filter(|x| old.contains(&x.1)).map(|x| x.0).collect::<Vec<_>>()).await?;
        *slot = Some((s, Instant::now()));
        Ok(json!({ "head": id }))
    }
    /// Vypne synchronizaci v tomto počítači, s `wipe` smaže i data ve schránce.
    pub(crate) async fn share_leave(&self, wipe: bool) -> Result<Value> {
        if wipe {
            let a = self.share_account()?;
            let slot = self.slot(&a.id);
            let mut slot = slot.lock().await;
            let mut s = self.session(&a, &mut slot).await?;
            if let Some(f) = imap::share_folder(&mut s).await? {
                let list = heads(&mut s, &f, true).await?;
                drop_old(&mut s, &a, &list.iter().map(|x| x.0).collect::<Vec<_>>()).await?;
            }
            *slot = Some((s, Instant::now()));
        }
        self.share_off(None)?;
        Ok(Value::Null)
    }
    /// Zapomene klíč i stav; s účtem jen tehdy, když synchronizace běží přes něj.
    pub(crate) fn share_off(&self, account: Option<&str>) -> Result<()> {
        let n = { let db = self.db.lock().unwrap(); match account { Some(a) => db.execute("DELETE FROM share WHERE account=?", params![a])?, None => db.execute("DELETE FROM share", [])? } };
        if n > 0 { self.vault.delete(SECRET)?; }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_is_sealed_and_bound_to_password() {
        let a = Lock::derive("spravne heslo", [7; 16]).unwrap();
        let sealed = a.seal("{\"podpis\":\"Žluťoučký kůň\"}").unwrap();
        assert!(!String::from_utf8_lossy(&sealed).contains("podpis"));
        assert_ne!(sealed, a.seal("{\"podpis\":\"Žluťoučký kůň\"}").unwrap());
        assert_eq!(Lock::parse(&a.text()).unwrap().open(&sealed).unwrap(), "{\"podpis\":\"Žluťoučký kůň\"}");
        assert!(Lock::derive("spatne heslo!", [7; 16]).unwrap().open(&sealed).unwrap_err().to_string().contains("nesedí"));
        assert!(Lock::derive("spravne heslo", [8; 16]).unwrap().open(&sealed).unwrap_err().to_string().contains("jiné heslo"));
        for i in [0, 5, 30, sealed.len() - 1] { let mut b = sealed.clone(); b[i] ^= 1; assert!(a.open(&b).is_err(), "změna bajtu {i}"); }
        assert!(a.open(b"MPS1").is_err());
    }
}
