//! Kalendáře a kontakty přes CalDAV a CardDAV. Slučování změn dělá rozhraní, tady je jen spojení se serverem.
use anyhow::{anyhow, bail, Context, Result};
use reqwest::{header::HeaderMap, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeSet, HashMap}, time::Duration};

const LIMIT: usize = 64 * 1024 * 1024;
const BATCH: usize = 40;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub username: String,
    pub urls: Vec<String>,
    /// Poštovní účet, jehož uložené heslo se použije.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}
pub struct Dav { http: reqwest::Client, user: String, pass: String, base: Vec<Url>, local: bool }
#[derive(Default, Debug)]
struct Item { href: String, missing: bool, etag: String, data: Option<String>, name: String, color: String, types: Vec<String>, comps: Vec<String>, rights: Option<Vec<String>>, principal: Option<String>, homes: Vec<String> }
struct Reply { url: Url, status: StatusCode, headers: HeaderMap, body: String }

/// Heslo smí jen na stejný web; iCloud třeba přesměrovává na p42-caldav.icloud.com.
fn site(u: &Url) -> String { let h = u.host_str().unwrap_or(""); let l: Vec<_> = h.split('.').collect(); if h.parse::<std::net::IpAddr>().is_ok() || l.len() < 3 { h.into() } else { l[l.len() - 2..].join(".") } }
fn plain(s: &str) -> String {
    let (b, mut out, mut i) = (s.as_bytes(), vec![], 0);
    while i < b.len() {
        match (b[i], s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())) { (b'%', Some(c)) => { out.push(c); i += 3 } (c, _) => { out.push(c); i += 1 } }
    }
    String::from_utf8_lossy(&out).into_owned()
}
fn escape(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") }

fn parse(xml: &str) -> Result<Vec<Item>> {
    let doc = roxmltree::Document::parse(xml).map_err(|_| anyhow!("Server kalendáře odpověděl nesrozumitelně"))?;
    let kids = |n: roxmltree::Node, name: &str| -> Vec<String> { n.descendants().filter(|x| x.tag_name().name() == name).map(|x| x.text().unwrap_or("").trim().to_string()).collect() };
    let mut out = vec![];
    for r in doc.descendants().filter(|n| n.tag_name().name() == "response") {
        let mut it = Item::default();
        for c in r.children() {
            match c.tag_name().name() {
                "href" => it.href = c.text().unwrap_or("").trim().into(),
                "status" => it.missing = c.text().is_some_and(|t| t.contains(" 404")),
                "propstat" => {
                    if !c.children().any(|s| s.tag_name().name() == "status" && s.text().is_some_and(|t| t.contains(" 200"))) { continue }
                    for p in c.children().filter(|p| p.tag_name().name() == "prop").flat_map(|p| p.children()) {
                        let text = || p.text().unwrap_or("").trim().to_string();
                        match p.tag_name().name() {
                            "getetag" => it.etag = text(),
                            "displayname" => it.name = text(),
                            "calendar-color" => it.color = text(),
                            "calendar-data" | "address-data" => it.data = Some(p.descendants().filter(|x| x.is_text()).filter_map(|x| x.text()).collect()),
                            "resourcetype" => it.types = p.children().filter(|x| x.is_element()).map(|x| x.tag_name().name().to_string()).collect(),
                            "supported-calendar-component-set" => it.comps = p.children().filter_map(|x| x.attribute("name")).map(Into::into).collect(),
                            "current-user-privilege-set" => it.rights = Some(p.descendants().filter(|x| x.tag_name().name() == "privilege").flat_map(|x| x.children()).filter(|x| x.is_element()).map(|x| x.tag_name().name().to_string()).collect()),
                            "current-user-principal" => it.principal = kids(p, "href").into_iter().next(),
                            "calendar-home-set" | "addressbook-home-set" => it.homes.extend(kids(p, "href")),
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
        }
        out.push(it);
    }
    Ok(out)
}

impl Dav {
    pub fn new(s: &Source, pass: String, local: bool) -> Result<Self> {
        let base = s.urls.iter().map(|u| {
            let u = u.trim(); let u = if u.contains("://") { u.to_string() } else { format!("https://{u}") };
            u.parse::<Url>().map_err(|_| anyhow!("Neplatná adresa serveru"))
        }).collect::<Result<Vec<_>>>()?;
        if base.is_empty() { bail!("Chybí adresa serveru") }
        let http = reqwest::Client::builder().timeout(Duration::from_secs(60)).connect_timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).user_agent("MailPoint").build()?;
        let d = Dav { http, user: s.username.clone(), pass, base, local };
        for u in &d.base { d.allowed(u)?; }
        Ok(d)
    }
    fn allowed(&self, u: &Url) -> Result<()> {
        let safe = u.scheme() == "https" || self.local && u.scheme() == "http" && u.host_str() == Some("127.0.0.1");
        if !safe { bail!("Server musí používat zabezpečené spojení (https)") }
        if !self.base.iter().any(|b| site(b) == site(u)) { bail!("Server odkazuje na cizí adresu {}", u.host_str().unwrap_or("")) }
        Ok(())
    }
    fn url(&self, href: &str) -> Result<Url> { let u = self.base[0].join(href)?; self.allowed(&u)?; Ok(u) }

    async fn send(&self, method: &str, url: &Url, headers: &[(&str, &str)], body: String) -> Result<Reply> {
        let mut url = url.clone();
        for _ in 0..6 {
            self.allowed(&url)?;
            let mut r = self.http.request(Method::from_bytes(method.as_bytes())?, url.clone()).basic_auth(&self.user, Some(&self.pass)).body(body.clone());
            for (k, v) in headers { r = r.header(*k, *v); }
            let mut r = r.send().await.map_err(|_| anyhow!("Server {} neodpovídá", url.host_str().unwrap_or("")))?;
            let (status, headers) = (r.status(), r.headers().clone());
            if status.is_redirection() {
                let to = headers.get("location").and_then(|l| l.to_str().ok()).context("Server přesměroval nikam")?;
                url = url.join(to)?; continue
            }
            if status == StatusCode::UNAUTHORIZED { bail!("Server {} odmítl jméno nebo heslo", url.host_str().unwrap_or("")) }
            let mut data = vec![];
            while let Some(c) = r.chunk().await? { data.extend_from_slice(&c); if data.len() > LIMIT { bail!("Odpověď serveru je příliš velká") } }
            return Ok(Reply { url, status, headers, body: String::from_utf8_lossy(&data).into_owned() })
        }
        bail!("Server přesměrovává pořád dokola")
    }
    async fn xml(&self, method: &str, url: &Url, depth: &str, body: String) -> Result<(Url, StatusCode, Vec<Item>)> {
        let r = self.send(method, url, &[("depth", depth), ("content-type", "application/xml; charset=utf-8")], body).await?;
        let items = if r.status == StatusCode::MULTI_STATUS { parse(&r.body)? } else { vec![] };
        Ok((r.url, r.status, items))
    }

    /// Najde kalendáře a adresáře, ke kterým má uživatel přístup.
    pub async fn collections(&self) -> Result<Value> {
        let ask = r#"<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:prop><d:current-user-principal/><d:resourcetype/><c:calendar-home-set/><a:addressbook-home-set/></d:prop></d:propfind>"#;
        let list = r#"<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:i="http://apple.com/ns/ical/"><d:prop><d:resourcetype/><d:displayname/><d:current-user-privilege-set/><c:supported-calendar-component-set/><i:calendar-color/></d:prop></d:propfind>"#;
        let (mut homes, mut failed, mut found) = (BTreeSet::<Url>::new(), None, HashMap::<String, Value>::new());
        for base in &self.base {
            for path in ["", "/.well-known/caldav", "/.well-known/carddav"] {
                let start = if path.is_empty() { base.clone() } else { base.join(path)? };
                let (at, items) = match self.xml("PROPFIND", &start, "0", ask.into()).await { Ok((u, _, i)) => (u, i), Err(e) => { let denied = e.to_string().contains("odmítl"); failed = Some(e); if denied { break } continue } };
                let mut next = vec![];
                for i in &items {
                    if i.types.iter().any(|t| t == "calendar" || t == "addressbook") { homes.insert(at.clone()); }
                    for h in &i.homes { homes.insert(at.join(h)?); }
                    if let Some(p) = &i.principal { next.push(at.join(p)?); }
                }
                for p in next {
                    if let Ok((at, _, items)) = self.xml("PROPFIND", &p, "0", ask.into()).await { for h in items.iter().flat_map(|i| &i.homes) { homes.insert(at.join(h)?); } }
                }
            }
        }
        for h in homes {
            let (at, _, items) = match self.xml("PROPFIND", &h, "1", list.into()).await { Ok(x) => x, Err(e) => { failed = Some(e); continue } };
            for i in items {
                let kind = if i.types.iter().any(|t| t == "calendar") { "events" } else if i.types.iter().any(|t| t == "addressbook") { "people" } else { continue };
                let holds = |c: &str| i.comps.is_empty() || i.comps.iter().any(|x| x.eq_ignore_ascii_case(c));
                // Jeden kalendář může nést události i úkoly, v MailPointu jsou to dvě položky.
                let kinds: &[&str] = match kind { "events" if holds("VEVENT") && holds("VTODO") => &["events", "tasks"], "events" if holds("VEVENT") => &["events"], "events" if holds("VTODO") => &["tasks"], "events" => &[], _ => &["people"] };
                let url = at.join(&i.href)?;
                if self.allowed(&url).is_err() { continue }
                let last = plain(url.path().trim_end_matches('/').rsplit('/').next().unwrap_or(""));
                let color = Some(i.color.get(..7).unwrap_or("")).filter(|c| c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()));
                let (name, writable) = (if i.name.is_empty() { last } else { i.name }, i.rights.is_none_or(|r| r.iter().any(|x| matches!(x.as_str(), "all" | "write" | "write-content" | "bind"))));
                for kind in kinds { found.insert(format!("{url} {kind}"), json!({ "href": url.as_str(), "kind": kind, "name": name, "color": color, "writable": writable })); }
            }
        }
        if found.is_empty() { return Err(failed.unwrap_or_else(|| anyhow!("Na serveru není žádný kalendář ani adresář"))) }
        let mut l: Vec<Value> = found.into_values().collect();
        l.sort_by_key(|x| (x["kind"].to_string(), x["name"].to_string(), x["href"].to_string()));
        Ok(json!(l))
    }

    /// Co se od posledně změnilo; `known` jsou známé položky a jejich verze.
    pub async fn changes(&self, href: &str, kind: &str, known: &HashMap<String, String>) -> Result<Value> {
        let url = self.url(href)?;
        let (at, status, items) = self.xml("PROPFIND", &url, "1", r#"<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:resourcetype/></d:prop></d:propfind>"#.into()).await?;
        if status != StatusCode::MULTI_STATUS { bail!("Kalendář nejde načíst ({})", status.as_u16()) }
        let mut now: HashMap<String, (String, String)> = HashMap::new();
        for i in items { if i.missing || i.etag.is_empty() || i.types.iter().any(|t| t == "collection") { continue } now.insert(at.join(&i.href)?.to_string(), (i.etag, i.href)); }
        let gone: Vec<&String> = known.keys().filter(|k| !now.contains_key(*k)).collect();
        let want: Vec<(&String, &(String, String))> = now.iter().filter(|(k, v)| known.get(*k) != Some(&v.0)).collect();
        let (ns, tag, prop) = if kind == "people" { ("carddav", "addressbook-multiget", "address-data") } else { ("caldav", "calendar-multiget", "calendar-data") };
        let mut changed = vec![];
        for part in want.chunks(BATCH) {
            let hrefs: String = part.iter().map(|(_, v)| format!("<d:href>{}</d:href>", escape(&v.1))).collect();
            let body = format!(r#"<x:{tag} xmlns:d="DAV:" xmlns:x="urn:ietf:params:xml:ns:{ns}"><d:prop><d:getetag/><x:{prop}/></d:prop>{hrefs}</x:{tag}>"#);
            let (_, _, items) = self.xml("REPORT", &url, "1", body).await?;
            let mut got: HashMap<String, Item> = items.into_iter().filter(|i| i.data.is_some()).filter_map(|i| Some((plain(at.join(&i.href).ok()?.path()), i))).collect();
            for (full, (etag, _)) in part {
                let (etag, data) = match got.remove(&plain(full.parse::<Url>()?.path())) {
                    Some(i) => (if i.etag.is_empty() { etag.clone() } else { i.etag }, i.data.unwrap_or_default()),
                    None => { let v = self.get(full).await?; if v.is_null() { continue } (v["etag"].as_str().filter(|e| !e.is_empty()).unwrap_or(etag).into(), v["data"].as_str().unwrap_or("").into()) }
                };
                changed.push(json!({ "href": full, "etag": etag, "data": data }));
            }
        }
        Ok(json!({ "changed": changed, "gone": gone, "total": now.len() }))
    }
    pub async fn get(&self, href: &str) -> Result<Value> {
        let r = self.send("GET", &self.url(href)?, &[], String::new()).await?;
        if matches!(r.status.as_u16(), 404 | 410) { return Ok(Value::Null) }
        if !r.status.is_success() { bail!("Položku nejde načíst ({})", r.status.as_u16()) }
        Ok(json!({ "etag": etag(&r.headers), "data": r.body }))
    }
    /// Zapíše jen tehdy, když položku mezitím nezměnil nikdo jiný. Bez `etag` zakládá novou.
    pub async fn put(&self, href: &str, kind: &str, data: String, version: Option<&str>) -> Result<Value> {
        let url = self.url(href)?;
        let kind = if kind == "people" { "text/vcard; charset=utf-8" } else { "text/calendar; charset=utf-8" };
        let guard = version.map_or(("if-none-match", "*"), |v| ("if-match", v));
        let r = self.send("PUT", &url, &[("content-type", kind), guard], data).await?;
        if matches!(r.status.as_u16(), 409 | 412) { return Ok(json!({ "conflict": true })) }
        if !r.status.is_success() { bail!("Server změnu nepřijal ({})", r.status.as_u16()) }
        let mut e = etag(&r.headers);
        if e.is_empty() {
            let (_, _, i) = self.xml("PROPFIND", &url, "0", r#"<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>"#.into()).await?;
            e = i.into_iter().next().map(|i| i.etag).unwrap_or_default();
        }
        Ok(json!({ "etag": e }))
    }
    pub async fn delete(&self, href: &str, version: &str) -> Result<Value> {
        let r = self.send("DELETE", &self.url(href)?, &[("if-match", version)], String::new()).await?;
        match r.status.as_u16() { 200..=299 | 404 | 410 => Ok(json!({})), 409 | 412 => Ok(json!({ "conflict": true })), s => bail!("Server smazání nepřijal ({s})") }
    }
}
fn etag(h: &HeaderMap) -> String { h.get("etag").and_then(|e| e.to_str().ok()).unwrap_or("").to_string() }

#[cfg(test)]
mod tests {
    use super::*;
    fn dav(url: &str) -> Result<Dav> { Dav::new(&Source { id: String::new(), name: String::new(), username: "u".into(), urls: vec![url.into()], account: None }, "p".into(), false) }
    #[test]
    fn password_stays_on_the_same_site() {
        let d = dav("caldav.icloud.com").unwrap();
        assert!(d.url("https://p42-caldav.icloud.com/1/").is_ok()); assert!(d.url("/1/").is_ok());
        for bad in ["https://icloud.com.zly.example/", "https://zly.example/", "http://caldav.icloud.com/"] { assert!(d.url(bad).is_err(), "{bad}"); }
        assert!(dav("http://127.0.0.1:5232").is_err()); assert!(dav("http://muj.example").is_err());
    }
    #[test]
    fn reads_multistatus() {
        let l = parse(r##"<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:I="http://apple.com/ns/ical/"><response><href>/a%20b/</href><propstat><prop><displayname>Práce &amp; dům</displayname><resourcetype><collection/><C:calendar/></resourcetype><I:calendar-color>#FF0000FF</I:calendar-color><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set><current-user-privilege-set><privilege><read/></privilege></current-user-privilege-set></prop><status>HTTP/1.1 200 OK</status></propstat><propstat><prop><getetag>x</getetag></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>"##).unwrap();
        assert_eq!((l[0].name.as_str(), l[0].etag.as_str(), l[0].comps[0].as_str(), l[0].types.len()), ("Práce & dům", "", "VEVENT", 2));
        assert_eq!(l[0].rights.as_deref().unwrap(), ["read"]); assert_eq!(plain("/a%20b/%C4%8D%"), "/a b/č%");
    }
}
