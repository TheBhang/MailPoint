//! Obal aplikace: okno, upozornění, soubory a odkazy. Poštu obsluhuje motor přímo v zařízení.
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use mailpoint_engine::{vault::Keychain, Engine};
use serde_json::{json, Value};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use tauri::{webview::NewWindowResponse, AppHandle, Emitter, Manager, State, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

struct Core {
    engine: Arc<Engine>,
    watchers: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    /// Odkazy mailto: přijaté dřív, než se načetlo rozhraní. None znamená, že už se posílají rovnou.
    mailto: Mutex<Option<Vec<String>>>,
}
type Res<T> = Result<T, String>;
fn err(e: impl std::fmt::Display) -> String { format!("{e:#}") }

/// Každý účet má jedno spojení, které hlídá novou poštu.
fn watch_accounts(app: &AppHandle) {
    let core = app.state::<Core>();
    let Ok(accounts) = core.engine.accounts() else { return };
    let mut w = core.watchers.lock().unwrap();
    w.retain(|id, task| { let keep = accounts.iter().any(|a| a.id == *id); if !keep { task.abort() } keep });
    for a in accounts {
        w.entry(a.id.clone()).or_insert_with(|| {
            let (engine, app) = (core.engine.clone(), app.clone());
            tauri::async_runtime::spawn(async move { engine.watch(&a.id, || { app.emit("mail-changed", ()).ok(); }).await })
        });
    }
}

#[tauri::command]
async fn call(app: AppHandle, core: State<'_, Core>, method: String, params: Value) -> Res<Value> {
    let v = core.engine.call(&method, params).await.map_err(err)?;
    if matches!(method.as_str(), "accounts.add" | "accounts.remove" | "oauth.finish") { watch_accounts(&app); }
    Ok(v)
}

/// Uloží data do složky a nikdy nepřepíše existující soubor.
fn save_new(dir: &Path, name: &str, data: &[u8]) -> Res<PathBuf> {
    let name = name.replace(['/', '\\'], "_");
    let name = match name.trim_start_matches('.') { "" => "priloha", n => n };
    let (stem, ext) = name.rsplit_once('.').map(|(a, b)| (a, format!(".{b}"))).unwrap_or((name, String::new()));
    for n in 0..1000 {
        let path = dir.join(if n == 0 { format!("{stem}{ext}") } else { format!("{stem} ({n}){ext}") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut f) => { std::io::Write::write_all(&mut f, data).map_err(err)?; return Ok(path) }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Přílohu nejde uložit: {e}")),
        }
    }
    Err("Přílohu nejde uložit".into())
}

#[tauri::command]
async fn save_attachment(app: AppHandle, core: State<'_, Core>, id: String, index: usize) -> Res<Value> {
    let v = core.engine.call("mail.attachment", json!({ "id": id, "index": index })).await.map_err(err)?;
    let data = B64.decode(v["data"].as_str().unwrap_or("")).map_err(err)?;
    let path = save_new(&app.path().download_dir().map_err(err)?, v["name"].as_str().unwrap_or("priloha"), &data)?;
    Ok(json!({ "name": path.file_name().map(|n| n.to_string_lossy()), "path": path }))
}

/// Záloha nastavení; jméno i umístění hlídá stejná funkce jako u příloh.
#[tauri::command]
fn save_text(app: AppHandle, name: String, text: String) -> Res<Value> {
    let path = save_new(&app.path().download_dir().map_err(err)?, &name, text.as_bytes())?;
    Ok(json!({ "name": path.file_name().map(|n| n.to_string_lossy()), "path": path }))
}

#[tauri::command]
fn zoom(window: WebviewWindow, percent: f64) -> Res<()> { window.set_zoom(percent.clamp(80.0, 160.0) / 100.0).map_err(err) }

#[tauri::command]
fn reveal(app: AppHandle, path: PathBuf) -> Res<()> {
    if path.parent() != Some(&app.path().download_dir().map_err(err)?) { return Err("Nepovolená cesta".into()) }
    app.opener().reveal_item_in_dir(path).map_err(err)
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) -> Res<()> { app.notification().builder().title(title).body(body).show().map_err(err) }

#[tauri::command]
fn badge(window: WebviewWindow, count: i64) { window.set_badge_count((count > 0).then_some(count)).ok(); }

#[tauri::command]
fn print_page(window: WebviewWindow) -> Res<()> { window.print().map_err(err) }

#[tauri::command]
fn pending_mailto(core: State<'_, Core>) -> Vec<String> { core.mailto.lock().unwrap().take().unwrap_or_default() }

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") { w.show().ok(); w.unminimize().ok(); w.set_focus().ok(); }
}
fn open_mailto(app: &AppHandle, url: String) {
    if !url.to_ascii_lowercase().starts_with("mailto:") { return }
    show(app);
    match app.state::<Core>().mailto.lock().unwrap().as_mut() { Some(queue) => queue.push(url), None => { app.emit("mailto", url).ok(); } }
}

/// Hlášení automatického testu běžícího uvnitř okna; ve vydané aplikaci není.
#[cfg(debug_assertions)]
#[tauri::command]
fn test_report(window: WebviewWindow, name: String, value: Value, hide: bool) { println!("TEST {name}: {value}"); if hide { window.close().ok(); } }

fn open_engine(dir: PathBuf) -> anyhow::Result<Engine> {
    // Jen ladicí sestavení umí běžet nad zkušební složkou a místním serverem bez šifrování.
    #[cfg(debug_assertions)]
    if let (Ok(test), Ok(password)) = (std::env::var("MP_TEST_DIR"), std::env::var("MAILPOINT_PASSWORD")) {
        let test = PathBuf::from(test);
        return Engine::open(&test.join("posta.db"), Arc::new(mailpoint_engine::vault::FileVault::open(&test.join("hesla.json"), &password)?), true)
    }
    Engine::open(&dir.join("posta.db"), Arc::new(Keychain), false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| { show(app); for a in args.into_iter().skip(1) { open_mailto(app, a) } }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![call, save_attachment, save_text, zoom, reveal, notify, badge, print_page, pending_mailto, #[cfg(debug_assertions)] test_report])
        .setup(|app| {
            let engine = Arc::new(open_engine(app.path().app_data_dir()?)?);
            let first = std::env::args().skip(1).filter(|a| a.to_ascii_lowercase().starts_with("mailto:")).collect();
            app.manage(Core { engine, watchers: Default::default(), mailto: Mutex::new(Some(first)) });
            // Odkazy ze zpráv se otevírají v prohlížeči nebo v okně psaní, nikdy v okně s poštou.
            let handle = app.handle().clone();
            let config = app.config().app.windows[0].clone();
            let window = WebviewWindowBuilder::from_config(app.handle(), &config)?
                .on_new_window(move |url, _| {
                    match url.scheme() {
                        "http" | "https" => { handle.opener().open_url(url.as_str(), None::<&str>).ok(); }
                        "mailto" => open_mailto(&handle, url.to_string()),
                        _ => {}
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            // Na Macu zavření okna aplikaci neukončí, takže dál hlídá poštu.
            #[cfg(target_os = "macos")]
            window.on_window_event({ let w = window.clone(); move |e| if let tauri::WindowEvent::CloseRequested { api, .. } = e { api.prevent_close(); w.hide().ok(); } });
            #[cfg(not(target_os = "macos"))]
            drop(window);
            watch_accounts(app.handle());
            #[cfg(debug_assertions)]
            if let Some(js) = std::env::var("MP_TEST_JS").ok().and_then(|f| std::fs::read_to_string(f).ok()) {
                let w = app.get_webview_window("main").unwrap();
                std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(3)); w.eval(js).ok(); });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("MailPoint se nepodařilo spustit")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Reopen { .. } => show(app),
                tauri::RunEvent::Opened { urls } => for u in urls { open_mailto(app, u.to_string()) },
                _ => {}
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn attachments_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("mp-save-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let name = |d: &[u8]| super::save_new(&dir, "a.b.pdf", d).unwrap().file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!((name(b"1"), name(b"2")), ("a.b.pdf".into(), "a.b (1).pdf".into()));
        assert_eq!(std::fs::read(dir.join("a.b.pdf")).unwrap(), b"1");
        assert_eq!(super::save_new(&dir, "../../x", b"").unwrap().parent().unwrap(), dir);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
