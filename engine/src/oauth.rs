//! Přihlášení k Microsoftu kódem zařízení. Heslo zadává uživatel jen na stránce Microsoftu.
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

const SCOPE: &str = "offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send";
pub struct Tokens { pub access: String, pub refresh: Option<String>, pub expires: i64 }

async fn form(url: String, fields: &[(&str, &str)]) -> Result<Value> {
    let body = fields.iter().map(|(k, v)| format!("{k}={}", encode(v))).collect::<Vec<_>>().join("&");
    let c = reqwest::Client::builder().timeout(std::time::Duration::from_secs(25)).redirect(reqwest::redirect::Policy::none()).build()?;
    c.post(url).header("content-type", "application/x-www-form-urlencoded").body(body).send().await
        .context("Přihlašovací server neodpovídá")?.json().await.context("Neplatná odpověď přihlašovacího serveru")
}
fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

pub async fn start(base: &str, client: &str) -> Result<Value> {
    let v = form(format!("{base}/devicecode"), &[("client_id", client), ("scope", SCOPE)]).await?;
    if v["device_code"].is_null() { bail!("Microsoft přihlášení odmítl: {}", v["error_description"].as_str().unwrap_or("neznámý důvod").lines().next().unwrap_or("")) }
    Ok(json!({ "userCode": v["user_code"], "url": v["verification_uri"], "deviceCode": v["device_code"], "interval": v["interval"].as_u64().unwrap_or(5) }))
}
fn tokens(v: &Value) -> Option<Tokens> {
    Some(Tokens { access: v["access_token"].as_str()?.into(), refresh: v["refresh_token"].as_str().map(Into::into),
        expires: crate::now_ms() + (v["expires_in"].as_i64().unwrap_or(3600) - 120) * 1000 })
}
/// None znamená, že uživatel přihlášení ještě nedokončil.
pub async fn poll(base: &str, client: &str, device: &str) -> Result<Option<Tokens>> {
    let v = form(format!("{base}/token"), &[("grant_type", "urn:ietf:params:oauth:grant-type:device_code"), ("client_id", client), ("device_code", device)]).await?;
    if let Some(t) = tokens(&v) { return Ok(Some(t)) }
    match v["error"].as_str() {
        Some("authorization_pending" | "slow_down") => Ok(None),
        Some("authorization_declined") => bail!("Přihlášení bylo zamítnuto"),
        Some("expired_token") => bail!("Kód vypršel, začni znovu"),
        _ => bail!("Přihlášení k Microsoftu selhalo: {}", v["error_description"].as_str().unwrap_or("neznámý důvod").lines().next().unwrap_or("")),
    }
}
pub async fn refresh(base: &str, client: &str, token: &str) -> Result<Tokens> {
    let v = form(format!("{base}/token"), &[("grant_type", "refresh_token"), ("client_id", client), ("refresh_token", token), ("scope", SCOPE)]).await?;
    tokens(&v).context("Přihlášení k Microsoftu vypršelo, odeber účet a přidej ho znovu")
}
