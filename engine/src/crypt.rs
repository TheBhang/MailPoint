//! Podepsané a šifrované zprávy: klíče v databázi, rozbalení přijatých zpráv a zabalení odesílaných.
use super::*;
use chacha20poly1305::{aead::{Aead, KeyInit}, ChaCha20Poly1305, Key as Cipher, Nonce};
use lettre::message::{header::{ContentDisposition, ContentTransferEncoding}, MessageBuilder};
use mail_parser::Message;
use openpgp::Check;

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS keys(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, address TEXT NOT NULL, name TEXT NOT NULL, issuer TEXT NOT NULL, mark TEXT NOT NULL, expires INTEGER, public BLOB NOT NULL, secret BLOB, UNIQUE(kind,address,mark));";
struct New<'a> { kind: &'a str, address: &'a str, name: &'a str, issuer: &'a str, mark: &'a str, expires: Option<i64>, public: &'a [u8], secret: Option<&'a [u8]> }
#[derive(Default)]
pub(crate) struct Opened {
    /// Obsah po dešifrování nebo bez podpisu, jako samostatná zpráva.
    pub inner: Option<Vec<u8>>,
    /// Text šifrovaný nebo podepsaný přímo v těle.
    text: Option<String>,
    kind: &'static str, encrypted: bool, state: Option<&'static str>, name: String, issuer: String, mark: String, address: String,
    /// Klíč odesílatele, který se liší od uloženého.
    offer: Option<Vec<u8>>,
}

fn root(raw: &[u8]) -> Result<(Message<'_>, &[u8])> {
    let m = MessageParser::default().parse(raw).context("Zprávu nejde přečíst")?;
    let find = |w: &[u8]| raw.windows(w.len()).position(|x| x == w).map(|i| i + w.len());
    let at = if raw.starts_with(b"\r\n") { 2 } else { [find(b"\r\n\r\n"), find(b"\n\n")].into_iter().flatten().min().unwrap_or(raw.len()) };
    Ok((m, &raw[at..]))
}
/// Části zprávy přesně po bajtech. Konec řádku před oddělovačem k části nepatří.
fn parts<'a>(body: &'a [u8], boundary: &str) -> Vec<&'a [u8]> {
    let mark = format!("--{boundary}").into_bytes();
    let (mut out, mut start, mut i) = (vec![], None, 0);
    while i < body.len() {
        let end = body[i..].iter().position(|b| *b == b'\n').map_or(body.len(), |n| i + n + 1);
        let line = body[i..end].trim_ascii_end();
        if line.starts_with(&mark) && (line.len() == mark.len() || line == [&mark[..], b"--"].concat()) {
            if let Some(s) = start { let mut e = i; if e > s && body[e - 1] == b'\n' { e -= 1; if e > s && body[e - 1] == b'\r' { e -= 1; } } out.push(&body[s..e]); }
            if line.len() > mark.len() { return out }
            start = Some(end);
        }
        i = end;
    }
    out
}
fn decoded(part: &[u8]) -> Result<Vec<u8>> {
    let m = MessageParser::default().parse(part).context("Zprávu nejde přečíst")?;
    let data = m.root_part().decoded().into_owned();
    // Bez uvedeného kódování může být obsah i tak v base64.
    if data.first().is_some_and(|b| *b == b'M') { if let Ok(d) = B64.decode(data.iter().copied().filter(|b| !b.is_ascii_whitespace()).collect::<Vec<_>>()) { return Ok(d) } }
    Ok(data)
}
/// Podepisovaný obsah: poslední konec řádku patří oddělovači částí, ne podepsané zprávě.
fn signable(body: &MultiPart) -> Vec<u8> { let mut b = body.formatted(); if b.ends_with(b"\r\n") { b.truncate(b.len() - 2); } b }
fn is(m: &Message, kind: &str, subs: &[&str]) -> bool { m.content_type().is_some_and(|c| c.ctype().eq_ignore_ascii_case(kind) && c.subtype().is_some_and(|s| subs.iter().any(|x| s.eq_ignore_ascii_case(x)))) }

impl Engine {
    fn vault_cipher(&self) -> Result<ChaCha20Poly1305> {
        let key = match self.vault.get("crypt") {
            Ok(k) => B64.decode(k)?,
            Err(e) if e.is::<vault::Missing>() => { let k = vault::random::<32>(); self.vault.set("crypt", &B64.encode(k))?; k.to_vec() }
            Err(e) => return Err(e),
        };
        if key.len() != 32 { bail!("Klíč je poškozený") }
        Ok(ChaCha20Poly1305::new(Cipher::from_slice(&key)))
    }
    fn store_key(&self, k: New) -> Result<()> {
        let secret = k.secret.map(|s| -> Result<Vec<u8>> {
            let nonce = vault::random::<12>();
            let body = self.vault_cipher()?.encrypt(Nonce::from_slice(&nonce), s).map_err(|_| anyhow!("Šifrování selhalo"))?;
            Ok([&nonce[..], &body].concat())
        }).transpose()?;
        let mut db = self.db.lock().unwrap();
        let t = db.transaction()?;
        // Ke každé adrese platí jeden klíč protistrany, ten naposledy přidaný. Vlastní klíče zůstávají kvůli starým zprávám.
        if secret.is_none() { t.execute("DELETE FROM keys WHERE kind=? AND address=? AND secret IS NULL", [k.kind, k.address])?; }
        t.execute("INSERT INTO keys(kind,address,name,issuer,mark,expires,public,secret) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET name=excluded.name, expires=excluded.expires, public=excluded.public, secret=COALESCE(excluded.secret,secret)",
            params![k.kind, k.address, k.name, k.issuer, k.mark, k.expires, k.public, secret])?;
        t.commit()?;
        Ok(())
    }
    fn secrets(&self, kind: &str, address: Option<&str>) -> Result<Vec<Vec<u8>>> {
        let rows: Vec<Vec<u8>> = { let db = self.db.lock().unwrap(); let mut q = db.prepare("SELECT secret FROM keys WHERE kind=?1 AND secret IS NOT NULL AND (?2 IS NULL OR address=?2) ORDER BY id DESC")?; let l = q.query_map(params![kind, address], |r| r.get(0))?.collect::<Result<_, _>>()?; l };
        if rows.is_empty() { return Ok(vec![]) }
        let c = self.vault_cipher()?;
        rows.iter().map(|b| c.decrypt(Nonce::from_slice(b.get(..12).context("Klíč je poškozený")?), &b[12..]).map_err(|_| anyhow!("Klíč nejde otevřít, přidej ho znovu"))).collect()
    }
    fn publics(&self, kind: &str, address: &str) -> Result<Vec<Vec<u8>>> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT public FROM keys WHERE kind=? AND address=? ORDER BY id DESC")?;
        let l = q.query_map([kind, &address.to_lowercase()], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(l)
    }
    pub(crate) fn keys(&self) -> Result<Value> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT id,kind,address,name,issuer,mark,expires,secret IS NOT NULL FROM keys ORDER BY address, id DESC")?;
        let l = q.query_map([], |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?, "address": r.get::<_, String>(2)?, "name": r.get::<_, String>(3)?, "issuer": r.get::<_, String>(4)?, "mark": r.get::<_, String>(5)?, "expires": r.get::<_, Option<i64>>(6)?, "own": r.get::<_, bool>(7)? })))?.collect::<Result<Vec<_>, _>>()?;
        Ok(Value::Array(l))
    }
    pub(crate) fn key_create(&self, account: &str) -> Result<Value> {
        let a = self.account(account)?;
        let data = openpgp::generate(&a.full_name, &a.address)?;
        self.key_import(&data, None)
    }
    /// Přidá klíče nebo certifikáty ze souboru. Když soubor chce heslo, vrátí `locked`.
    pub(crate) fn key_import(&self, data: &[u8], password: Option<&str>) -> Result<Value> {
        let has = |w: &[u8]| data.windows(w.len()).any(|x| x == w);
        let mut added = vec![];
        if has(b"-----BEGIN CERTIFICATE") || (!has(b"-----BEGIN ") && smime::certificate(data).is_ok()) {
            let der = smime::certificate(data)?;
            added = self.store_cert(&der, None)?;
        } else if has(b"-----BEGIN PGP") || !matches!(data.first(), Some(0x30)) {
            let keys = match openpgp::parse(data, password)? { Some(l) => l, None => return Ok(json!({ "locked": true })) };
            for k in &keys {
                let i = &k.info;
                self.store_key(New { kind: "pgp", address: &i.address, name: &i.name, issuer: "", mark: &i.mark, expires: i.expires, public: &k.public, secret: k.secret.as_deref() })?;
                added.push(i.address.clone());
            }
        } else {
            let (der, own) = match smime::p12(data, password.unwrap_or("")) { Ok(x) => x, Err(_) if password.is_none() => return Ok(json!({ "locked": true })), Err(e) => return Err(e) };
            added = self.store_cert(&der, Some(&serde_json::to_vec(&own)?))?;
        }
        if added.is_empty() { bail!("V souboru není žádný použitelný klíč") }
        Ok(json!({ "added": added }))
    }
    fn store_cert(&self, der: &[u8], secret: Option<&[u8]>) -> Result<Vec<String>> {
        let i = smime::info(der)?;
        if i.addresses.is_empty() { bail!("Klíč nemá emailovou adresu") }
        for a in &i.addresses { self.store_key(New { kind: "smime", address: a, name: &i.name, issuer: &i.issuer, mark: &i.mark, expires: Some(i.expires), public: der, secret })?; }
        Ok(i.addresses)
    }
    /// Veřejný klíč k předání, s heslem záloha soukromého.
    pub(crate) fn key_export(&self, id: i64, password: Option<&str>) -> Result<Value> {
        let (kind, address, public): (String, String, Vec<u8>) = self.db.lock().unwrap().query_row("SELECT kind,address,public FROM keys WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?.context("Klíč nenalezen")?;
        let name = address.replace('@', "_");
        if kind == "smime" {
            let body: Vec<String> = B64.encode(&public).as_bytes().chunks(64).map(|c| String::from_utf8_lossy(c).into_owned()).collect();
            return Ok(json!({ "name": format!("{name}.pem"), "text": format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n", body.join("\n")) }))
        }
        let Some(p) = password else { return Ok(json!({ "name": format!("{name}.asc"), "text": openpgp::armor(&public)? })) };
        if p.chars().count() < 8 { bail!("Heslo zálohy musí mít aspoň 8 znaků") }
        let mark = openpgp::parse(&public, None)?.and_then(|l| l.into_iter().next()).map(|k| k.info.mark);
        for s in self.secrets("pgp", Some(&address))? {
            if openpgp::parse(&s, None)?.and_then(|l| l.into_iter().next()).map(|k| k.info.mark) == mark { return Ok(json!({ "name": format!("{name}-soukromy.asc"), "text": openpgp::backup(&s, p)? })) }
        }
        bail!("Klíč nenalezen")
    }

    fn judged(&self, o: &mut Opened, check: Check, from: &str) -> Result<()> {
        let (state, mark) = match check { Check::Good(m) => ("good", m), Check::Bad => ("bad", String::new()), Check::Unknown => ("unknown", String::new()) };
        o.state = Some(state);
        if state == "good" {
            o.name = self.db.lock().unwrap().query_row("SELECT name FROM keys WHERE kind='pgp' AND mark=? AND address=?", [&mark, from], |r| r.get(0)).optional()?.unwrap_or_default();
            (o.mark, o.address) = (mark, from.into());
        }
        Ok(())
    }
    fn judged_cert(&self, o: &mut Opened, s: &smime::Signed, from: &str) -> Result<()> {
        o.state = Some(if s.good { "good" } else { "bad" });
        let Some(der) = &s.cert else { o.state = Some("unknown"); return Ok(()) };
        let i = smime::info(der)?;
        (o.name, o.issuer, o.mark, o.address) = (i.name, i.issuer, i.mark, i.addresses.join(", "));
        if !s.good { return Ok(()) }
        // Platný podpis někoho jiného nesmí vypadat jako podpis odesílatele.
        if !i.addresses.iter().any(|a| a == from) { o.state = Some("other"); return Ok(()) }
        match self.publics("smime", from)?.first() {
            None => { self.store_cert(der, None)?; }
            Some(k) if k != der => o.offer = Some(der.clone()),
            _ => {}
        }
        Ok(())
    }
    /// Klíč, který odesílatel posílá v hlavičce Autocrypt. Uloží se jen napoprvé.
    fn learn(&self, m: &Message, from: &str, o: &mut Opened) -> Result<()> {
        let Some(h) = m.headers().get("Autocrypt").map(|h| String::from_utf8_lossy(h.raw_value()).into_owned()) else { return Ok(()) };
        let get = |k: &str| h.split(';').find_map(|p| p.trim().split_once('=').filter(|x| x.0.trim().eq_ignore_ascii_case(k)).map(|x| x.1.split_whitespace().collect::<String>()));
        if get("addr").is_none_or(|a| !a.eq_ignore_ascii_case(from)) { return Ok(()) }
        let Some(data) = get("keydata").and_then(|d| B64.decode(d).ok()) else { return Ok(()) };
        let Ok(Some(l)) = openpgp::parse(&data, None) else { return Ok(()) };
        let Some(k) = l.into_iter().find(|k| k.info.address == from && k.secret.is_none()) else { return Ok(()) };
        let had: Vec<String> = { let db = self.db.lock().unwrap(); let mut q = db.prepare("SELECT mark FROM keys WHERE kind='pgp' AND address=?")?; let l = q.query_map([from], |r| r.get(0))?.collect::<Result<_, _>>()?; l };
        if had.is_empty() { self.store_key(New { kind: "pgp", address: from, name: &k.info.name, issuer: "", mark: &k.info.mark, expires: k.info.expires, public: &k.public, secret: None })?; }
        else if !had.contains(&k.info.mark) { o.offer = Some(k.public); }
        Ok(())
    }
    /// Dešifruje a ověří zprávu. Podepsaná a šifrovaná zpráva má víc vrstev.
    pub(crate) fn unwrap(&self, raw: &[u8]) -> Result<Opened> {
        let mut o = Opened::default();
        let from = { let m = MessageParser::default().parse_headers(raw).context("Zprávu nejde přečíst")?; let f = m.from().and_then(|l| l.first()).and_then(|f| f.address()).unwrap_or("").to_lowercase(); f };
        let mut now = raw.to_vec();
        for layer in 0..4 {
            let (m, body) = root(&now)?;
            let boundary = m.content_type().and_then(|c| c.attribute("boundary")).unwrap_or("").to_string();
            let smime_type = m.content_type().and_then(|c| c.attribute("smime-type")).unwrap_or("").to_lowercase();
            let next: Vec<u8>;
            if is(&m, "multipart", &["signed"]) {
                let l = parts(body, &boundary);
                let [data, sig] = l[..] else { bail!("Zprávu nejde přečíst") };
                let sig = decoded(sig)?;
                if sig.starts_with(b"-----BEGIN PGP") || m.content_type().and_then(|c| c.attribute("protocol")).is_some_and(|p| p.to_lowercase().contains("pgp")) {
                    if layer == 0 { self.learn(&m, &from, &mut o)?; }
                    o.kind = "pgp";
                    let check = openpgp::verify(&self.publics("pgp", &from)?, data, &sig).unwrap_or(Check::Bad);
                    self.judged(&mut o, check, &from)?;
                } else {
                    o.kind = "smime";
                    match smime::verify(Some(data), &sig) { Ok(s) => self.judged_cert(&mut o, &s, &from)?, Err(_) => o.state = Some("bad") }
                }
                next = data.to_vec();
            } else if is(&m, "multipart", &["encrypted"]) {
                (o.kind, o.encrypted) = ("pgp", true);
                if layer == 0 { self.learn(&m, &from, &mut o)?; }
                let l = parts(body, &boundary);
                let (data, check) = openpgp::decrypt(&self.secrets("pgp", None)?, &self.publics("pgp", &from)?, &decoded(l.get(1).context("Zprávu nejde přečíst")?)?)?;
                if let Some(c) = check { self.judged(&mut o, c, &from)?; }
                next = data;
            } else if is(&m, "application", &["pkcs7-mime", "x-pkcs7-mime"]) {
                o.kind = "smime";
                let data = decoded(&now)?;
                if smime_type.contains("enveloped") || smime::is_enveloped(&data)? {
                    o.encrypted = true;
                    let own = self.secrets("smime", None)?.iter().map(|s| Ok(serde_json::from_slice(s)?)).collect::<Result<Vec<smime::Own>>>()?;
                    next = smime::decrypt(&own, &data)?;
                } else {
                    let s = smime::verify(None, &data)?;
                    self.judged_cert(&mut o, &s, &from)?;
                    next = s.content.context("Zprávu nejde přečíst")?;
                }
            } else {
                // Starší způsob: text zašifrovaný nebo podepsaný přímo v těle.
                let text = m.body_text(0).unwrap_or_default().replace("\r\n", "\n");
                let cut = |a: &str, b: &str| text.find(a).and_then(|i| text[i..].find(b).map(|j| text[i..i + j + b.len()].to_string()));
                if let Some(block) = cut("-----BEGIN PGP MESSAGE-----", "-----END PGP MESSAGE-----") {
                    let (data, check) = openpgp::decrypt(&self.secrets("pgp", None)?, &self.publics("pgp", &from)?, block.as_bytes())?;
                    (o.kind, o.encrypted, o.text) = ("pgp", true, Some(String::from_utf8_lossy(&data).into_owned()));
                    if let Some(c) = check { self.judged(&mut o, c, &from)?; }
                } else if let (Some(block), None) = (cut("-----BEGIN PGP SIGNED MESSAGE-----", "-----END PGP SIGNATURE-----"), o.state) {
                    let (text, check) = openpgp::cleartext(&self.publics("pgp", &from)?, &block)?;
                    (o.kind, o.text) = ("pgp", Some(text));
                    self.judged(&mut o, check, &from)?;
                }
                break
            }
            drop(m);
            o.inner = Some(next.clone());
            now = next;
        }
        Ok(o)
    }
    pub(crate) async fn open_mail(&self, id: &str) -> Result<Value> {
        let raw = self.raw(id).await?;
        let o = match self.unwrap(&raw) { Ok(o) => o, Err(e) => return Ok(json!({ "error": format!("{e:#}") })) };
        if o.kind.is_empty() { return Ok(Value::Null) }
        let mut v = json!({ "kind": o.kind, "encrypted": o.encrypted, "signed": o.state, "name": o.name, "issuer": o.issuer, "mark": o.mark, "address": o.address, "offer": o.offer.map(|d| B64.encode(d)) });
        if let Some(inner) = &o.inner {
            let m = MessageParser::default().parse(&inner[..]).context("Zprávu nejde přečíst")?;
            let c = content(&m);
            v["text"] = json!(c.text); v["html"] = json!(c.html); v["files"] = serde_json::from_str(&c.files)?;
            // Některé programy skrývají i předmět a skutečný dají dovnitř.
            if o.encrypted { v["subject"] = json!(m.subject()); }
        }
        if let Some(t) = o.text { v["text"] = json!(t); v["html"] = Value::Null; }
        Ok(v)
    }

    /// Podepíše a zašifruje odesílanou zprávu.
    pub(crate) fn protect<'a>(&self, b: MessageBuilder, body: MultiPart, kind: &str, a: &Account, (sign, encrypt): (bool, bool), to: impl Iterator<Item = &'a str>, bcc: impl Iterator<Item = &'a str>) -> Result<lettre::Message> {
        let me = a.address.to_lowercase();
        let own = self.secrets(kind, Some(&me))?.into_iter().next();
        if sign && own.is_none() { bail!("K účtu není vlastní klíč") }
        let mut to_keys = vec![];
        if encrypt {
            let address = |x: &str| x.parse::<Mailbox>().map(|m| m.email.to_string().to_lowercase()).with_context(|| format!("Neplatná adresa {x}"));
            // Ze šifrované zprávy jde poznat, pro koho je, skrytí příjemci by skrytí nezůstali.
            for x in bcc { if address(x)? != me { bail!("Šifrovanou zprávu nejde poslat skrytým příjemcům") } }
            let mut all = to.map(address).collect::<Result<Vec<_>>>()?;
            all.push(me.clone()); all.sort(); all.dedup();
            for x in &all { to_keys.push(self.publics(kind, x)?.into_iter().next().with_context(|| format!("Chybí klíč pro {x}"))?); }
        }
        let missing = "Chybí příjemce";
        if kind == "pgp" {
            let mut b = b;
            if let Some(k) = self.publics("pgp", &me)?.first() {
                let data: Vec<String> = B64.encode(k).as_bytes().chunks(74).map(|c| String::from_utf8_lossy(c).into_owned()).collect();
                b = b.raw_header(lettre::message::header::HeaderValue::dangerous_new_pre_encoded(lettre::message::header::HeaderName::new_from_ascii_str("Autocrypt"), String::new(), format!("addr={me}; keydata=\r\n {}", data.join("\r\n "))));
            }
            if encrypt {
                let text = openpgp::encrypt(&to_keys, own.as_deref().filter(|_| sign), &body.formatted())?;
                return b.multipart(MultiPart::encrypted("application/pgp-encrypted".into())
                    .singlepart(SinglePart::builder().header(ContentType::parse("application/pgp-encrypted")?).body("Version: 1\r\n".to_string()))
                    .singlepart(SinglePart::builder().header(ContentType::parse("application/octet-stream; name=\"encrypted.asc\"")?).header(ContentDisposition::inline_with_name("encrypted.asc")).body(text))).context(missing)
            }
            let sig = openpgp::sign(&own.context("K účtu není vlastní klíč")?, &signable(&body))?;
            return b.multipart(MultiPart::signed("application/pgp-signature".into(), "pgp-sha256".into()).multipart(body)
                .singlepart(SinglePart::builder().header(ContentType::parse("application/pgp-signature; name=\"signature.asc\"")?).body(sig))).context(missing)
        }
        let file = |kind: &str, name: &str, data: Vec<u8>| -> Result<SinglePart> { Ok(SinglePart::builder().header(ContentType::parse(kind)?).header(ContentDisposition::attachment(name)).header(ContentTransferEncoding::Base64).body(data)) };
        let mut body = body;
        if sign {
            let own: smime::Own = serde_json::from_slice(&own.context("K účtu není vlastní klíč")?)?;
            let sig = smime::sign(&own, &signable(&body))?;
            body = MultiPart::signed("application/pkcs7-signature".into(), "sha-256".into()).multipart(body).singlepart(file("application/pkcs7-signature; name=\"smime.p7s\"", "smime.p7s", sig)?);
        }
        if !encrypt { return b.multipart(body).context(missing) }
        b.singlepart(file("application/pkcs7-mime; smime-type=enveloped-data; name=\"smime.p7m\"", "smime.p7m", smime::encrypt(&to_keys, &body.formatted())?)?).context(missing)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::FileVault;

    /// Dva lidé, každý se svým MailPointem.
    fn person(address: &str) -> (Engine, Account, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("mp-crypt-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let e = Engine::open(&dir.join("m.db"), Arc::new(FileVault::open(&dir.join("v"), "test-heslo-serveru").unwrap()), true).unwrap();
        let a: Account = serde_json::from_value(json!({"id":"x","name":"T","fullName":"Žofie <Test>","address":address,"color":"","username":"u","imapHost":"127.0.0.1","imapPort":1,"smtpHost":"127.0.0.1","smtpPort":1})).unwrap();
        e.db.lock().unwrap().execute("INSERT INTO accounts VALUES('x',?)", [serde_json::to_string(&a).unwrap()]).unwrap();
        (e, a, dir)
    }
    fn mail(e: &Engine, a: &Account, kind: &str, how: (bool, bool), to: &str) -> Result<Vec<u8>> {
        let b = lettre::Message::builder().from(a.address.parse()?).to(to.parse()?).subject("Věc");
        let body = MultiPart::mixed().singlepart(SinglePart::plain("Dobrý den,\n\nFrom tady  \npříliš žluťoučký kůň\n.\n".to_string())).singlepart(Attachment::new("tajné.txt".into()).body(vec![0u8, 1, 2, 250], ContentType::parse("application/octet-stream")?));
        Ok(e.protect(b, body, kind, a, how, [to].into_iter(), [].into_iter())?.formatted())
    }
    fn exchange(kind: &str, a: &(Engine, Account, std::path::PathBuf), b: &(Engine, Account, std::path::PathBuf)) {
        for how in [(true, false), (false, true), (true, true)] {
            let raw = mail(&a.0, &a.1, kind, how, &b.1.address).unwrap();
            if let Ok(d) = std::env::var("MP_CRYPT_OUT") { std::fs::write(format!("{d}/{kind}-{}-{}.eml", how.0, how.1), &raw).unwrap(); }
            let o = b.0.unwrap(&raw).unwrap();
            assert_eq!((o.kind, o.encrypted, o.state), (kind, how.1, how.0.then_some("good")), "{how:?}");
            let inner = o.inner.unwrap();
            let m = MessageParser::default().parse(&inner[..]).unwrap();
            assert!(m.body_text(0).unwrap().contains("příliš žluťoučký kůň"));
            assert_eq!(m.attachments().next().unwrap().decoded().as_ref(), [0u8, 1, 2, 250]);
            if how.1 { assert!(!String::from_utf8_lossy(&raw).contains("Dobr")); assert_eq!(a.0.unwrap(&raw).unwrap().state, how.0.then_some("good"), "odesílatel svou zprávu přečte"); }
            else {
                // Změněný obsah nesmí projít.
                let bad = String::from_utf8(raw).unwrap().replacen("Dobr", "Zlob", 1);
                if bad.contains("Zlob") { assert_eq!(b.0.unwrap(bad.as_bytes()).unwrap().state, Some("bad")); }
            }
        }
    }
    #[test]
    fn pgp_messages_between_two_people() {
        let (a, b) = (person("jan@a.example"), person("petr@b.example"));
        assert!(mail(&a.0, &a.1, "pgp", (true, false), "petr@b.example").is_err());
        a.0.key_create("x").unwrap(); b.0.key_create("x").unwrap();
        assert_eq!(mail(&a.0, &a.1, "pgp", (false, true), "petr@b.example").unwrap_err().to_string(), "Chybí klíč pro petr@b.example");
        // Klíč dorazí v hlavičce podepsané zprávy.
        let hello = mail(&b.0, &b.1, "pgp", (true, false), "jan@a.example").unwrap();
        assert_eq!(a.0.unwrap(&hello).unwrap().state, Some("good"));
        exchange("pgp", &a, &b);
        // Podvržený klíč se neuloží sám, jen se nabídne.
        let c = person("petr@b.example"); c.0.key_create("x").unwrap();
        let o = a.0.unwrap(&mail(&c.0, &c.1, "pgp", (true, false), "jan@a.example").unwrap()).unwrap();
        assert_eq!((o.state, o.offer.is_some()), (Some("unknown"), true));
        assert!(c.0.unwrap(&mail(&a.0, &a.1, "pgp", (true, true), "petr@b.example").unwrap()).is_err());
        // Záloha soukromého klíče a její načtení.
        let id = a.0.keys().unwrap().as_array().unwrap().iter().find(|k| k["own"] == true).unwrap()["id"].as_i64().unwrap();
        assert!(!a.0.key_export(id, None).unwrap()["text"].as_str().unwrap().contains("PRIVATE"));
        let text = a.0.key_export(id, Some("dlouhé heslo")).unwrap()["text"].as_str().unwrap().to_string();
        assert!(text.contains("PRIVATE KEY"));
        let d = person("jan@a.example");
        assert_eq!(d.0.key_import(text.as_bytes(), None).unwrap()["locked"], true);
        assert!(d.0.key_import(text.as_bytes(), Some("jiné")).is_err());
        assert_eq!(d.0.key_import(text.as_bytes(), Some("dlouhé heslo")).unwrap()["added"][0], "jan@a.example");
        assert!(d.0.unwrap(&mail(&b.0, &b.1, "pgp", (false, true), "jan@a.example").unwrap()).unwrap().encrypted);
        for p in [a, b, c, d] { std::fs::remove_dir_all(p.2).unwrap(); }
    }
    #[test]
    fn smime_messages_between_two_people() {
        let (a, b) = (person("jan@a.example"), person("petr@b.example"));
        let (jan, petr) = (include_bytes!("../tests/samples/jan.p12"), include_bytes!("../tests/samples/petr.p12"));
        assert_eq!(a.0.key_import(jan, None).unwrap()["locked"], true);
        assert!(a.0.key_import(jan, Some("jiné")).is_err());
        a.0.key_import(jan, Some("test")).unwrap(); b.0.key_import(petr, Some("test")).unwrap();
        assert!(mail(&a.0, &a.1, "smime", (false, true), "petr@b.example").is_err());
        assert_eq!(a.0.unwrap(&mail(&b.0, &b.1, "smime", (true, false), "jan@a.example").unwrap()).unwrap().state, Some("good"));
        exchange("smime", &a, &b);
        // Platný podpis pod cizí adresou.
        let raw = String::from_utf8(mail(&a.0, &a.1, "smime", (true, false), "petr@b.example").unwrap()).unwrap().replacen("From: jan@a.example", "From: sef@a.example", 1);
        assert_eq!(b.0.unwrap(raw.as_bytes()).unwrap().state, Some("other"));
        for p in [a, b] { std::fs::remove_dir_all(p.2).unwrap(); }
    }
    /// Zprávy a klíče vytvořené v OpenSSL a PGPy.
    #[test]
    fn reads_messages_from_other_programs() {
        let a = person("jan@a.example");
        a.0.key_import(include_bytes!("../tests/samples/jan.p12"), Some("test")).unwrap();
        a.0.key_import(include_bytes!("../tests/samples/jan.asc"), Some("heslo")).unwrap();
        a.0.key_import(include_bytes!("../tests/samples/petr.asc"), None).unwrap();
        let list: [(&str, &[u8], &str, bool, Option<&str>); 7] = [
            ("podpis", include_bytes!("../tests/samples/cizi-podpis.eml"), "smime", false, Some("good")), ("uvnitř", include_bytes!("../tests/samples/cizi-uvnitr.eml"), "smime", false, Some("good")),
            ("BER", include_bytes!("../tests/samples/cizi-ber.eml"), "smime", false, Some("good")), ("šifra", include_bytes!("../tests/samples/cizi-sifra.eml"), "smime", true, None),
            ("3DES", include_bytes!("../tests/samples/cizi-des.eml"), "smime", true, None), ("pgp", include_bytes!("../tests/samples/cizi-pgp.eml"), "pgp", true, Some("good")),
            ("text", include_bytes!("../tests/samples/cizi-text.eml"), "pgp", false, Some("good"))];
        for (name, raw, kind, encrypted, state) in list {
            let o = a.0.unwrap(&extra::crlf(raw)).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!((o.kind, o.encrypted, o.state), (kind, encrypted, state), "{name}");
            let text = o.text.unwrap_or_else(|| MessageParser::default().parse(&o.inner.unwrap()[..]).unwrap().body_text(0).unwrap().into_owned());
            assert!(text.contains("Odjinud: příliš") || text.contains("Ahoj"), "{name}: {text}");
        }
        a.0.key_create("x").unwrap();
        let raw = mail(&a.0, &a.1, "pgp", (true, true), "petr@b.example").unwrap();
        if let Ok(d) = std::env::var("MP_CRYPT_OUT") { std::fs::write(format!("{d}/pro-pgpy.eml"), raw).unwrap(); std::fs::write(format!("{d}/jan.asc"), openpgp::armor(&a.0.publics("pgp", "jan@a.example").unwrap()[0]).unwrap()).unwrap(); }
        std::fs::remove_dir_all(a.2).unwrap();
    }
    #[test]
    fn plain_mail_stays_plain() {
        let a = person("jan@a.example");
        let o = a.0.unwrap(b"From: x@y.example\r\nSubject: a\r\n\r\nAhoj\r\n").unwrap();
        assert!(o.kind.is_empty() && o.inner.is_none());
        std::fs::remove_dir_all(a.2).unwrap();
    }
}
