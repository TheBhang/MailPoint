//! Import a export zpráv a automatická odpověď v nepřítomnosti.
use super::*;
use mail_parser::Message;

/// Větší zprávu poštovní servery nepřijmou.
const BIGGEST: usize = 50 << 20;

/// Důvod, proč na zprávu automaticky neodpovídat (RFC 3834). Roboti a konference by si jinak odpovídali dokola.
fn silent(m: &Message, own: &[String], account: &str) -> Option<&'static str> {
    let head = |k: &'static str| m.headers().get(k).map(|h| String::from_utf8_lossy(h.raw_value()).trim().to_lowercase());
    let has = |k: &'static str| head(k).is_some();
    let from = m.from().and_then(|l| l.first()).and_then(|f| f.address()).unwrap_or("").to_lowercase();
    let user = from.split('@').next().unwrap_or("");
    if from.parse::<Address>().is_err() || own.contains(&from) { return Some("vlastní nebo neplatná adresa") }
    if head("Auto-Submitted").is_some_and(|v| !v.starts_with("no")) || has("X-Auto-Response-Suppress") || has("X-Autoreply") || has("X-Autorespond") { return Some("automatická zpráva") }
    if ["List-Id", "List-Unsubscribe", "List-Post", "List-Help", "Feedback-ID"].into_iter().any(has) || head("Precedence").is_some_and(|v| ["bulk", "list", "junk"].contains(&v.as_str())) { return Some("hromadná zpráva") }
    if head("Return-Path").is_some_and(|v| v == "<>") || ["mailer-daemon", "postmaster", "bounce", "bounces", "root"].contains(&user) || user.contains("noreply") || user.contains("no-reply") || user.contains("donotreply") || user.contains("do-not-reply") || user.starts_with("owner-") || user.ends_with("-request") { return Some("robot") }
    let mine = [m.to(), m.cc()].into_iter().flatten().flat_map(|l| l.mailboxes()).filter_map(|x| x.address()).any(|a| a.eq_ignore_ascii_case(account));
    if !mine { return Some("zpráva není přímo pro mě") }
    None
}

/// Konce řádků podle pravidel pošty.
pub(crate) fn crlf(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len() + raw.len() / 40);
    for (i, b) in raw.iter().enumerate() {
        if *b == b'\n' && (i == 0 || raw[i - 1] != b'\r') { out.push(b'\r'); }
        out.push(*b);
    }
    out
}

impl Engine {
    /// Hlavička zprávy ze serveru, bez textu a příloh.
    pub(crate) async fn head(&self, id: &str) -> Result<Vec<u8>> {
        let a = self.account(&self.account_of(id)?)?;
        let slot = self.slot(&a.id);
        let mut slot = slot.lock().await;
        let row = self.located(&a, &mut slot, &[id.to_string()]).await?.remove(0);
        let mut s = self.session(&a, &mut slot).await?;
        self.open_folder(&mut s, &a, &row.role, false).await?;
        let got: Vec<_> = s.uid_fetch(row.uid.unwrap_or(0).to_string(), "(UID BODY.PEEK[HEADER])").await?.try_collect().await?;
        let raw = got.iter().find_map(|m| m.header()).context("Zpráva už na serveru není")?.to_vec();
        *slot = Some((s, Instant::now()));
        Ok(raw)
    }

    /// Celá zpráva jako soubor .eml.
    pub async fn export(&self, id: &str) -> Result<(String, Vec<u8>)> {
        let raw = self.raw(id).await?;
        let subject = MessageParser::default().parse_headers(&raw[..]).and_then(|m| m.subject().map(str::to_owned)).unwrap_or_default();
        let name = file_name(Some(subject.chars().take(80).collect::<String>().as_str()).filter(|s| !s.trim().is_empty()).or(Some("zprava")), 0);
        Ok((format!("{name}.eml"), raw))
    }

    /// Nahraje zprávy do složky na serveru. Ty, které v ní už jsou, přeskočí.
    pub(crate) async fn import(&self, account: &str, key: &str, messages: Vec<String>) -> Result<Value> {
        let a = self.account(account)?;
        let slot = self.slot(account);
        let mut slot = slot.lock().await;
        let mut s = self.session(&a, &mut slot).await?;
        let f = imap::folders(&mut s).await?;
        self.save_folders(&a, &f)?;
        let name = f.name(key).context("Složka na serveru neexistuje")?.to_string();
        let (mut added, mut same, mut bad) = (0, 0, 0);
        for m in messages {
            let raw = crlf(&B64.decode(m).context("Poškozený soubor")?);
            let head = MessageParser::default().parse_headers(&raw[..]).filter(|m| raw.len() <= BIGGEST && (m.from().is_some() || m.date().is_some() || m.message_id().is_some()));
            let Some(head) = head else { bad += 1; continue };
            if let Some(id) = head.message_id().filter(|i| i.is_ascii() && !i.contains(['"', '\\', '\r', '\n'])) {
                s.examine(&name).await?;
                if !imap::search(&mut s, &format!("HEADER Message-ID \"{id}\"")).await?.is_empty() { same += 1; continue }
            }
            let date = head.date().filter(|d| d.is_valid() && d.year >= 1970).map(|d| {
                let month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.month as usize - 1];
                format!("\"{:02}-{month}-{} {:02}:{:02}:{:02} {}{:02}{:02}\"", d.day, d.year, d.hour, d.minute, d.second, if d.tz_before_gmt { '-' } else { '+' }, d.tz_hour, d.tz_minute)
            });
            s.append(&name, Some("(\\Seen)"), date.as_deref(), &raw).await.context("Server zprávu nepřijal")?;
            added += 1;
        }
        *slot = Some((s, Instant::now()));
        Ok(json!({ "added": added, "same": same, "bad": bad }))
    }

    /// Odpoví na zprávu textem o nepřítomnosti, pokud ji nenapsal robot nebo konference.
    pub(crate) async fn away(&self, id: &str, subject: &str, text: &str) -> Result<Value> {
        let a = self.account(&self.account_of(id)?)?;
        let own: Vec<String> = self.accounts()?.into_iter().map(|a| a.address.to_lowercase()).collect();
        let raw = self.head(id).await?;
        let m = MessageParser::default().parse_headers(&raw[..]).context("Zprávu nejde přečíst")?;
        if let Some(why) = silent(&m, &own, &a.address) { return Ok(json!({ "sent": false, "why": why })) }
        let to = m.reply_to().or(m.from()).and_then(|l| l.first()).and_then(|x| x.address()).unwrap_or("").to_string();
        if to.parse::<Address>().is_err() || own.contains(&to.to_lowercase()) { return Ok(json!({ "sent": false, "why": "vlastní nebo neplatná adresa" })) }
        let r = self.send(serde_json::from_value(json!({ "accountId": a.id, "to": to, "subject": subject, "body": text, "replyTo": id, "auto": true }))?).await?;
        Ok(json!({ "sent": true, "warning": r["warning"] }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn away_never_answers_robots() {
        let own = ["ja@a.example".to_string()];
        let why = |h: &str| silent(&MessageParser::default().parse_headers(format!("{h}\r\n\r\n").as_bytes()).unwrap(), &own, "ja@a.example").is_some();
        let base = "From: Petr <petr@b.example>\r\nTo: Ja <JA@a.example>";
        assert!(!why(base)); assert!(!why(&format!("{base}\r\nAuto-Submitted: no")));
        for h in ["Auto-Submitted: auto-replied", "Precedence: bulk", "List-Id: <x.b.example>", "List-Unsubscribe: <https://b.example>", "Return-Path: <>", "X-Auto-Response-Suppress: All"] { assert!(why(&format!("{base}\r\n{h}")), "{h}"); }
        for f in ["noreply@b.example", "MAILER-DAEMON@b.example", "ja@a.example", "klub-request@b.example"] { assert!(why(&format!("From: {f}\r\nTo: ja@a.example")), "{f}"); }
        assert!(why("From: petr@b.example\r\nTo: nekdo@b.example"));
    }
    #[test]
    fn line_ends() { assert_eq!(crlf(b"a\nb\r\nc\n"), b"a\r\nb\r\nc\r\n"); }
}
