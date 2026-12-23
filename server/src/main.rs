//! Webová verze: přihlášení, API nad společným motorem a soubory rozhraní.
//! Je určená jednomu vlastníkovi. Mimo tento počítač musí běžet za HTTPS.
use anyhow::{bail, Context, Result};
use axum::{extract::{DefaultBodyLimit, Request, State}, http::{header, HeaderMap, HeaderValue, StatusCode}, middleware::{self, Next},
    response::{IntoResponse, Response}, routing::{get, post}, Json, Router};
use mailpoint_engine::{vault::{random, FileVault}, Engine};
use serde_json::{json, Value};
use std::{collections::HashMap, path::PathBuf, sync::{Arc, Mutex}, time::{Duration, Instant}};
use subtle::ConstantTimeEq;
use tower_http::services::ServeDir;

const SESSION: Duration = Duration::from_secs(30 * 24 * 3600);
const CSP: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

struct App { engine: Engine, password: String, sessions: Mutex<HashMap<String, Instant>>, gate: tokio::sync::Mutex<()> }
type Shared = Arc<App>;

fn fail(code: StatusCode, text: impl ToString) -> Response { (code, Json(json!({ "error": text.to_string() }))).into_response() }

fn token(h: &HeaderMap) -> Option<String> {
    if let Some(t) = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")) { return Some(t.into()) }
    h.get(header::COOKIE)?.to_str().ok()?.split(';').find_map(|c| c.trim().strip_prefix("mailpoint=")).map(str::to_owned)
}
fn signed_in(app: &App, h: &HeaderMap) -> bool {
    let mut s = app.sessions.lock().unwrap();
    s.retain(|_, t| t.elapsed() < SESSION);
    token(h).is_some_and(|t| s.contains_key(&t))
}
/// Vlastní hlavička znemožní jiným webům posílat požadavky jménem uživatele.
fn own_client(h: &HeaderMap) -> bool { h.contains_key("x-mailpoint") }
fn cookie(h: &HeaderMap, value: &str, age: u64) -> String {
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    let local = host.starts_with("localhost") || host.starts_with("127.0.0.1");
    format!("mailpoint={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{}", if local { "" } else { "; Secure" })
}

async fn session(State(app): State<Shared>, h: HeaderMap) -> Json<Value> { Json(json!({ "server": "mailpoint", "signedIn": signed_in(&app, &h) })) }

async fn login(State(app): State<Shared>, h: HeaderMap, Json(p): Json<Value>) -> Response {
    if !own_client(&h) { return fail(StatusCode::FORBIDDEN, "Nepovolený požadavek") }
    // Pokusy jdou po jednom a chybný stojí vteřinu, takže heslo nejde rychle zkoušet.
    let _gate = app.gate.lock().await;
    let ok: bool = p["password"].as_str().unwrap_or("").as_bytes().ct_eq(app.password.as_bytes()).into();
    if !ok { tokio::time::sleep(Duration::from_secs(1)).await; return fail(StatusCode::UNAUTHORIZED, "Nesprávné heslo") }
    let t: String = random::<32>().iter().map(|b| format!("{b:02x}")).collect();
    app.sessions.lock().unwrap().insert(t.clone(), Instant::now());
    // Token v odpovědi dostane jen aplikace, prohlížeč má cookie nedostupnou skriptům.
    let body = if p["app"] == true { json!({ "token": t }) } else { json!({}) };
    ([(header::SET_COOKIE, cookie(&h, &t, SESSION.as_secs()))], Json(body)).into_response()
}

async fn logout(State(app): State<Shared>, h: HeaderMap) -> Response {
    if !own_client(&h) { return fail(StatusCode::FORBIDDEN, "Nepovolený požadavek") }
    if let Some(t) = token(&h) { app.sessions.lock().unwrap().remove(&t); }
    ([(header::SET_COOKIE, cookie(&h, "", 0))], Json(json!({}))).into_response()
}

async fn call(State(app): State<Shared>, h: HeaderMap, Json(p): Json<Value>) -> Response {
    if !own_client(&h) { return fail(StatusCode::FORBIDDEN, "Nepovolený požadavek") }
    if !signed_in(&app, &h) { return fail(StatusCode::UNAUTHORIZED, "Přihlas se") }
    // Rozpracovaná změna na poště se dokončí, i když klient spojení zavře.
    let work = tokio::spawn(async move { app.engine.call(p["method"].as_str().unwrap_or(""), p["params"].clone()).await });
    match work.await {
        Ok(Ok(v)) => Json(json!({ "result": v })).into_response(),
        Ok(Err(e)) => fail(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(_) => fail(StatusCode::INTERNAL_SERVER_ERROR, "Vnitřní chyba serveru"),
    }
}

async fn headers(r: Request, next: Next) -> Response {
    let api = r.uri().path().starts_with("/api/");
    let mut res = next.run(r).await;
    let h = res.headers_mut();
    for (k, v) in [("content-security-policy", CSP), ("x-content-type-options", "nosniff"), ("x-frame-options", "DENY"), ("referrer-policy", "no-referrer")] {
        h.insert(k, HeaderValue::from_static(v));
    }
    if api { h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store")); }
    res
}

#[tokio::main]
async fn main() -> Result<()> {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let password = env("MAILPOINT_PASSWORD").context("Nastav heslo serveru v proměnné MAILPOINT_PASSWORD")?;
    if password.chars().count() < 12 { bail!("Heslo serveru musí mít aspoň 12 znaků") }
    let data = PathBuf::from(env("MAILPOINT_DATA").unwrap_or("./data".into()));
    let web = env("MAILPOINT_WEB").unwrap_or("./dist".into());
    let listen = env("MAILPOINT_LISTEN").unwrap_or("127.0.0.1:8787".into());
    std::fs::create_dir_all(&data)?;
    let vault = Arc::new(FileVault::open(&data.join("hesla.json"), &password)?);
    let engine = Engine::open(&data.join("posta.db"), vault, env("MAILPOINT_TEST_LOCAL").is_some())?;
    let app = Arc::new(App { engine, password, sessions: Default::default(), gate: Default::default() });
    let router = Router::new()
        .route("/api/session", get(session)).route("/api/login", post(login)).route("/api/logout", post(logout)).route("/api/call", post(call))
        .layer(DefaultBodyLimit::max(40 * 1024 * 1024)).with_state(app)
        .fallback_service(ServeDir::new(web)).layer(middleware::from_fn(headers));
    let l = tokio::net::TcpListener::bind(&listen).await?;
    if !l.local_addr()?.ip().is_loopback() { eprintln!("Pozor: server je dostupný ze sítě. Používej ho jen za HTTPS.") }
    println!("MailPoint běží na http://{}", l.local_addr()?);
    axum::serve(l, router).with_graceful_shutdown(async { tokio::signal::ctrl_c().await.ok(); }).await?;
    Ok(())
}
