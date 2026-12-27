//! Připojení k IMAP a rozpoznání složek.
use crate::Account;
use anyhow::{anyhow, bail, Context, Result};
use async_imap::{imap_proto::{MailboxDatum, Response, Status}, types::NameAttribute, Session};
use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine as _};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::{io::{AsyncRead, AsyncWrite}, net::TcpStream};
use tokio_rustls::{rustls::{pki_types::ServerName, ClientConfig, RootCertStore}, TlsConnector};

pub trait Io: AsyncRead + AsyncWrite + Unpin + Send + std::fmt::Debug {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + std::fmt::Debug> Io for T {}
pub type Imap = Session<Box<dyn Io>>;

/// Nešifrované spojení povolujeme jen pro testovací server v tomto počítači.
pub fn plain_allowed(a: &Account, host: &str) -> bool {
    a.insecure_local && matches!(host, "localhost" | "127.0.0.1")
}

pub enum Secret { Password(String), Token(String) }

struct Xoauth2(Option<String>);
impl async_imap::Authenticator for Xoauth2 {
    type Response = String;
    // Na chybovou výzvu se podle protokolu odpovídá prázdným řádkem.
    fn process(&mut self, _: &[u8]) -> String { self.0.take().unwrap_or_default() }
}

pub async fn connect(a: &Account, secret: &Secret) -> Result<Imap> {
    let work = async {
        let tcp = TcpStream::connect((a.imap_host.as_str(), a.imap_port)).await
            .with_context(|| format!("Server {} neodpovídá", a.imap_host))?;
        let io: Box<dyn Io> = if plain_allowed(a, &a.imap_host) { Box::new(tcp) } else {
            let mut roots = RootCertStore::empty();
            roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            #[allow(deprecated)] // stejný poskytovatel jako lettre
            let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
            let config = ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions()?
                .with_root_certificates(roots).with_no_client_auth();
            Box::new(TlsConnector::from(Arc::new(config)).connect(ServerName::try_from(a.imap_host.clone())?, tcp).await
                .with_context(|| format!("Zabezpečené spojení s {} selhalo", a.imap_host))?)
        };
        let mut client = async_imap::Client::new(io);
        client.read_response().await?.context("IMAP server ukončil spojení")?;
        match secret {
            Secret::Password(p) => client.login(&a.username, p).await,
            Secret::Token(t) => client.authenticate("XOAUTH2", Xoauth2(Some(format!("user={}\x01auth=Bearer {t}\x01\x01", a.username)))).await,
        }.map_err(|(e, _)| {
            let text = e.to_string();
            if text.to_uppercase().contains("AUTHENTICATIONFAILED") || text.to_lowercase().contains("credentials") { anyhow!("Server odmítl jméno nebo heslo") }
            else { anyhow!("Přihlášení k IMAP selhalo: {text}") }
        })
    };
    tokio::time::timeout(Duration::from_secs(25), work).await.map_err(|_| anyhow!("Server {} neodpověděl včas", a.imap_host))?
}

pub fn encode_name(name: &str) -> String {
    let (mut out, mut run) = (String::new(), Vec::<u16>::new());
    let flush = |run: &mut Vec<u16>, out: &mut String| {
        if run.is_empty() { return }
        let bytes: Vec<u8> = run.drain(..).flat_map(u16::to_be_bytes).collect();
        out.push_str(&format!("&{}-", base64::engine::general_purpose::STANDARD_NO_PAD.encode(bytes).replace('/', ",")));
    };
    for c in name.chars() {
        if (' '..='~').contains(&c) { flush(&mut run, &mut out); if c == '&' { out.push_str("&-") } else { out.push(c) } }
        else { run.extend(c.encode_utf16(&mut [0; 2]).iter()); }
    }
    flush(&mut run, &mut out);
    out
}

/// Názvy složek jsou v upraveném UTF-7 (RFC 3501).
fn decode_name(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let Some(end) = rest[i..].find('-') else { return s.into() };
        let code = &rest[i + 1..i + end];
        if code.is_empty() { out.push('&') } else {
            let Ok(b) = STANDARD_NO_PAD.decode(code.replace(',', "/")) else { return s.into() };
            out.push_str(&String::from_utf16_lossy(&b.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()));
        }
        rest = &rest[i + end + 1..];
    }
    out + rest
}

/// Klíč je role (inbox, sent…), u vlastních složek `x:` a název na serveru.
#[derive(Debug, Clone)]
pub struct Folder { pub key: String, pub name: String, pub title: String }
#[derive(Debug, Default)]
pub struct Folders { pub list: Vec<Folder>, pub archive_is_all: bool }
impl Folders {
    pub fn name(&self, key: &str) -> Option<&str> { self.list.iter().find(|f| f.key == key).map(|f| f.name.as_str()) }
}

/// Provede příkaz a ověří, že ho server opravdu potvrdil. Knihovna jinak zavřené spojení
/// i odmítnutí vydává za prázdný výsledek, což by vypadalo jako smazaná pošta.
pub async fn exec<T>(s: &mut Imap, command: &str, mut pick: impl FnMut(&Response<'_>) -> Vec<T>) -> Result<Vec<T>> {
    let id = s.run_command(command).await?;
    let mut out = vec![];
    loop {
        let r = s.read_response().await?.context("Server ukončil spojení")?;
        if let Response::Done { tag, status, outcome } = r.parsed() {
            if *tag != id { continue }
            if *status == Status::Ok { return Ok(out) }
            bail!("Server příkaz odmítl: {}", outcome.information.as_deref().unwrap_or("bez důvodu"))
        }
        out.extend(pick(r.parsed()));
    }
}
fn nothing(_: &Response<'_>) -> Vec<()> { vec![] }

pub async fn alive(s: &mut Imap) -> bool { matches!(tokio::time::timeout(Duration::from_secs(5), exec(s, "NOOP", nothing)).await, Ok(Ok(_))) }

pub async fn search(s: &mut Imap, query: &str) -> Result<Vec<u32>> {
    let mut uids = exec(s, &format!("UID SEARCH {query}"), |r| match r {
        Response::MailboxData(MailboxDatum::Search(ids)) => ids.clone(),
        _ => vec![],
    }).await?;
    uids.sort_unstable();
    uids.dedup();
    Ok(uids)
}

pub async fn store_flag(s: &mut Imap, uids: &str, on: bool, flag: &str) -> Result<()> {
    exec(s, &format!("UID STORE {uids} {}FLAGS.SILENT ({flag})", if on { '+' } else { '-' }), nothing).await.map(|_| ())
}

struct Listed { name: String, delimiter: Option<String>, attributes: Vec<NameAttribute<'static>> }
impl Listed {
    fn name(&self) -> &str { &self.name }
    fn delimiter(&self) -> Option<&str> { self.delimiter.as_deref() }
    fn attributes(&self) -> &[NameAttribute<'static>] { &self.attributes }
}

/// Složka se synchronizací nastavení; některé servery ji mají uvnitř doručené pošty.
pub async fn share_folder(s: &mut Imap) -> Result<Option<String>> {
    let all = exec(s, "LIST \"\" *", |r| match r { Response::MailboxData(MailboxDatum::List(l)) => vec![l.name.to_string()], _ => vec![] }).await?;
    Ok(all.into_iter().find(|n| is_share(n)))
}
fn is_share(name: &str) -> bool { name.strip_suffix(crate::share::FOLDER).is_some_and(|x| x.is_empty() || x.eq_ignore_ascii_case("INBOX.") || x.eq_ignore_ascii_case("INBOX/")) }

pub async fn folders(s: &mut Imap) -> Result<Folders> {
    let list: Vec<Listed> = exec(s, "LIST \"\" *", |r| match r {
        Response::MailboxData(MailboxDatum::List(l)) => vec![Listed { name: l.name.to_string(), delimiter: l.delimiter.as_ref().map(|d| d.to_string()),
            attributes: l.name_attributes.iter().map(|a| a.clone().into_owned()).collect() }],
        _ => vec![],
    }).await?;
    let list: Vec<Listed> = list.into_iter().filter(|n| !is_share(n.name())).collect();
    let mut roles: HashMap<&'static str, String> = HashMap::new();
    let (mut all, mut hidden, mut drafts) = (None, vec![], None);
    for n in &list {
        for a in n.attributes() {
            let role = match a {
                NameAttribute::Sent => "sent", NameAttribute::Trash => "trash", NameAttribute::Junk => "spam", NameAttribute::Archive => "archive",
                NameAttribute::Drafts => { drafts = Some(n.name()); continue }
                NameAttribute::All => { all = Some(n.name().to_string()); hidden.push(n.name()); continue }
                NameAttribute::NoSelect | NameAttribute::Flagged => { hidden.push(n.name()); continue }
                NameAttribute::Extension(x) if x.eq_ignore_ascii_case("\\Important") || x.eq_ignore_ascii_case("\\NonExistent") => { hidden.push(n.name()); continue }
                _ => continue,
            };
            roles.entry(role).or_insert_with(|| n.name().into());
        }
        if n.name().eq_ignore_ascii_case("inbox") { roles.insert("inbox", n.name().into()); }
    }
    for n in &list {
        if hidden.contains(&n.name()) || roles.values().any(|r| r == n.name()) { continue }
        let full = decode_name(n.name()).to_lowercase();
        let leaf = n.delimiter().and_then(|d| full.rsplit(d).next().map(str::to_owned)).unwrap_or(full);
        let role = match leaf.as_str() {
            "sent" | "sent items" | "sent messages" | "sent mail" | "odeslané" | "odeslaná pošta" => "sent",
            "trash" | "deleted" | "deleted items" | "deleted messages" | "koš" => "trash",
            "spam" | "junk" | "junk e-mail" | "junk email" | "nevyžádaná pošta" => "spam",
            "archive" | "archiv" => "archive",
            "drafts" | "koncepty" | "rozepsané" => { drafts = drafts.or(Some(n.name())); continue }
            _ => continue,
        };
        roles.entry(role).or_insert_with(|| n.name().into());
    }
    let mut f = Folders::default();
    if let (false, Some(all)) = (roles.contains_key("archive"), all.as_ref()) { roles.insert("archive", all.clone()); f.archive_is_all = true; }
    if !roles.contains_key("inbox") { bail!("Server nenabídl doručenou poštu") }
    for role in crate::ROLES {
        if let Some(name) = roles.get(role) { f.list.push(Folder { key: role.into(), name: name.clone(), title: String::new() }) }
    }
    let mut own: Vec<Folder> = list.iter().filter(|n| !hidden.contains(&n.name()) && !roles.values().any(|r| r == n.name())).map(|n| {
        let mut title = decode_name(n.name());
        if let Some(d) = n.delimiter().filter(|d| !d.is_empty()) {
            if title.to_uppercase().starts_with(&format!("INBOX{d}")) { title = title[5 + d.len()..].to_string(); }
            title = title.replace(d, " / ");
        }
        if drafts == Some(n.name()) { title = "Koncepty na serveru".into(); }
        Folder { key: format!("x:{}", n.name()), name: n.name().into(), title }
    }).collect();
    own.sort_by_key(|f| f.title.to_lowercase());
    own.dedup_by(|a, b| a.key == b.key);
    f.list.extend(own);
    Ok(f)
}

/// Trvale odstraní jen uvedené zprávy. Bez podpory UIDPLUS by server mohl smazat i jiné, proto odmítne.
pub async fn purge_uids(s: &mut Imap, uids: &str) -> Result<()> {
    if !s.capabilities().await?.has_str("UIDPLUS") { bail!("Server neumí bezpečně trvale smazat vybrané zprávy") }
    store_flag(s, uids, true, "\\Deleted").await?;
    exec(s, &format!("UID EXPUNGE {uids}"), nothing).await?;
    Ok(())
}

/// Čeká, až se v doručené poště něco stane. Vrací false, když jen vypršel čas.
pub async fn wait_for_change(mut s: Imap) -> Result<bool> {
    s.examine("INBOX").await?;
    if !s.capabilities().await?.has_str("IDLE") { tokio::time::sleep(Duration::from_secs(300)).await; return Ok(true) }
    let mut idle = s.idle();
    idle.init().await?;
    let (wait, _stop) = idle.wait_with_timeout(Duration::from_secs(20 * 60));
    let changed = matches!(wait.await?, async_imap::extensions::idle::IdleResponse::NewData(_));
    let mut s = tokio::time::timeout(Duration::from_secs(15), idle.done()).await??;
    s.logout().await.ok();
    Ok(changed)
}

/// Přesun nikdy nemaže nic jiného než uvedené zprávy.
pub async fn move_uids(s: &mut Imap, uids: &str, target: &str) -> Result<()> {
    let caps = s.capabilities().await?;
    if caps.has_str("MOVE") { return Ok(s.uid_mv(uids, target).await?) }
    s.uid_copy(uids, target).await?;
    store_flag(s, uids, true, "\\Deleted").await?;
    if caps.has_str("UIDPLUS") { exec(s, &format!("UID EXPUNGE {uids}"), nothing).await?; }
    Ok(())
}

pub fn uid_set(uids: &[u32]) -> String { uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",") }

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_czech_folder_names() {
        for n in ["Práce", "Žluťoučký & kůň", "abc", "účty 😀"] { assert_eq!(super::decode_name(&super::encode_name(n)), n); }
        assert_eq!(super::decode_name("Ko&AWE-"), "Koš");
        assert_eq!(super::decode_name("A&-B"), "A&B");
        assert_eq!(super::decode_name("x&bad"), "x&bad");
    }
}
