//! Obal aplikace: okno, upozornění, soubory a odkazy. Poštu obsluhuje motor přímo v zařízení.
#[cfg(windows)]
mod taskbar;

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use mailpoint_engine::Engine;
use serde_json::{json, Value};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex}};
use tauri::{webview::NewWindowResponse, AppHandle, Emitter, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

struct Core {
    engine: Arc<Engine>,
    watchers: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    /// Odkazy mailto: přijaté dřív, než se načetlo rozhraní. None znamená, že už se posílají rovnou.
    mailto: Mutex<Option<Vec<String>>>,
    /// Po zavření okna běžet dál a hlídat poštu.
    background: AtomicBool,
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
async fn call(app: AppHandle, window: WebviewWindow, core: State<'_, Core>, method: String, params: Value) -> Res<Value> {
    let v = core.engine.call(&method, params).await.map_err(err)?;
    if matches!(method.as_str(), "accounts.add" | "accounts.remove" | "oauth.finish") { watch_accounts(&app); }
    // Ostatní okna si převezmou společný stav.
    if method == "state.put" && v["conflict"] != true { app.emit("state-changed", window.label()).ok(); }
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
async fn save_attachment(app: AppHandle, core: State<'_, Core>, id: String, index: usize, open: Option<bool>) -> Res<Value> {
    let v = core.engine.call("mail.attachment", json!({ "id": id, "index": index, "open": open })).await.map_err(err)?;
    let data = B64.decode(v["data"].as_str().unwrap_or("")).map_err(err)?;
    let path = save_new(&app.path().download_dir().map_err(err)?, v["name"].as_str().unwrap_or("priloha"), &data)?;
    Ok(json!({ "name": path.file_name().map(|n| n.to_string_lossy()), "path": path }))
}

/// Zprávy jako soubory .eml ve Stažených.
#[tauri::command]
async fn save_message(app: AppHandle, core: State<'_, Core>, id: String) -> Res<Value> {
    let (name, data) = core.engine.export(&id).await.map_err(err)?;
    let path = save_new(&app.path().download_dir().map_err(err)?, &name, &data)?;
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

/// Odkazy ze zpráv se otevírají v prohlížeči nebo v okně psaní, nikdy v okně s poštou.
fn outside(app: &AppHandle) -> impl Fn(Url, tauri::webview::NewWindowFeatures) -> NewWindowResponse<Wry> + Send + Sync + 'static {
    let app = app.clone();
    move |url, _| {
        match url.scheme() {
            "http" | "https" => { app.opener().open_url(url.as_str(), None::<&str>).ok(); }
            "mailto" => open_mailto(&app, url.to_string()),
            _ => {}
        }
        NewWindowResponse::Deny
    }
}
fn drafts(app: &AppHandle) -> Vec<WebviewWindow> { app.webview_windows().into_iter().filter(|(l, _)| l.starts_with("draft-")).map(|(_, w)| w).collect() }

#[tauri::command]
fn set_background(core: State<'_, Core>, on: bool) { core.background.store(on, Ordering::Relaxed); }
#[tauri::command]
fn autostart(app: AppHandle, on: Option<bool>) -> Res<bool> {
    use tauri_plugin_autostart::ManagerExt;
    let a = app.autolaunch();
    match on { Some(true) => a.enable().map_err(err)?, Some(false) if a.is_enabled().unwrap_or(false) => a.disable().map_err(err)?, _ => {} }
    a.is_enabled().map_err(err)
}
/// Barva ikon podle lišty: hned po startu a pak při každé změně nastavení Windows.
#[cfg(windows)]
struct Bar { files: (PathBuf, PathBuf), theme: Mutex<Option<taskbar::Theme>> }
#[cfg(windows)]
fn paint(window: &tauri::Window) {
    let Some(bar) = window.try_state::<Bar>() else { return };
    let theme = *bar.theme.lock().unwrap();
    if let (Some(t), Ok(h)) = (theme, window.hwnd()) { taskbar::window(h.0 as _, &bar.files, t) }
}
/// Připnout si aplikaci jde i za běhu, proto se zástupci srovnají i při zavření.
#[cfg(windows)]
fn repin(app: &AppHandle) {
    if let Some(bar) = app.try_state::<Bar>() { taskbar::shortcuts(&bar.files, taskbar::theme().bar_light); }
}
#[cfg(windows)]
fn follow_taskbar(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(Bar { files: taskbar::files(&app.path().app_local_data_dir()?.join("ikony"))?, theme: Mutex::new(None) });
    let app = app.clone();
    std::thread::spawn(move || loop {
        let (bar, t) = (app.state::<Bar>(), taskbar::theme());
        let old = bar.theme.lock().unwrap().replace(t);
        if old != Some(t) {
            for w in app.webview_windows().values() { paint(&w.as_ref().window()) }
            let png: &[u8] = if t.bar_light { include_bytes!("../icons/tray-cerna.png") } else { include_bytes!("../icons/tray-bila.png") };
            if let (Some(tray), Ok(i)) = (app.tray_by_id("main"), tauri::image::Image::from_bytes(png)) { tray.set_icon(Some(i)).ok(); }
            taskbar::shortcuts(&bar.files, t.bar_light);
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    });
    Ok(())
}
/// Ukončení, které počká na rozepsané zprávy a odcházející poštu.
#[cfg(not(target_os = "macos"))]
fn finish(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") { w.hide().ok(); }
    for d in drafts(app) { d.close().ok(); }
    app.emit("closing", "").ok();
    #[cfg(windows)]
    repin(app);
    let app = app.clone();
    std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(90)); quit_hidden(app) });
}
#[cfg(not(target_os = "macos"))]
fn tray_menu(app: &AppHandle, open: &str, new: &str, quit: &str) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let item = |id, text: &str| tauri::menu::MenuItemBuilder::with_id(id, text).build(app);
    tauri::menu::MenuBuilder::new(app).item(&item("open", open)?).item(&item("new", new)?).separator().item(&item("quit", quit)?).build()
}
/// Nabídka ikony u hodin v jiném jazyce.
#[tauri::command]
fn tray_texts(app: AppHandle, open: String, start: String, quit: String) {
    #[cfg(not(target_os = "macos"))]
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), tray_menu(&app, &open, &start, &quit)) { tray.set_menu(Some(menu)).ok(); }
    #[cfg(target_os = "macos")]
    let _ = (app, open, start, quit);
}
/// Ikona u hodin: ukáže okno, začne zprávu nebo aplikaci ukončí.
#[cfg(not(target_os = "macos"))]
fn tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::{tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent}};
    let menu = tray_menu(app, "Otevřít MailPoint", "Nová zpráva", "Ukončit")?;
    TrayIconBuilder::with_id("main").icon(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?).tooltip("MailPoint").menu(&menu).show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() { "open" => show(app), "new" => open_mailto(app, "mailto:".into()), "quit" => finish(app), _ => {} })
        .on_tray_icon_event(|t, e| if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e { show(t.app_handle()) })
        .build(app)?;
    Ok(())
}

async fn update(app: &AppHandle) -> Res<Option<tauri_plugin_updater::Update>> {
    use tauri_plugin_updater::UpdaterExt;
    let b = app.updater_builder().timeout(std::time::Duration::from_secs(300));
    // Zkouška aktualizace proti místnímu serveru jde jen v ladicím sestavení.
    #[cfg(debug_assertions)]
    let b = match std::env::var("MP_TEST_UPDATE") { Ok(u) => b.endpoints(vec![u.parse().map_err(err)?]).map_err(err)?, _ => b };
    b.build().map_err(err)?.check().await.map_err(|e| match e {
        tauri_plugin_updater::Error::ReleaseNotFound => "Seznam verzí teď není dostupný.".into(),
        e => format!("Novou verzi se nepodařilo ověřit: {e}"),
    })
}
#[tauri::command]
async fn update_check(app: AppHandle) -> Res<Option<Value>> { Ok(update(&app).await?.map(|u| json!({ "version": u.version, "notes": u.body }))) }
/// Stáhne novou verzi, ověří její podpis, vymění aplikaci a znovu ji spustí.
#[tauri::command]
async fn update_install(app: AppHandle) -> Res<()> {
    if !drafts(&app).is_empty() { return Err("Nejdřív zavři okna s rozepsanou zprávou.".into()) }
    let u = update(&app).await?.ok_or("Nová verze už není k dispozici.")?;
    u.download_and_install(|_, _| {}, || {}).await.map_err(|e| format!("Aktualizace se nepovedla, zůstává současná verze: {e}"))?;
    app.restart()
}

/// Každá rozepsaná zpráva má vlastní okno.
#[tauri::command]
async fn open_draft(app: AppHandle, id: String) -> Res<()> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { return Err("Neplatný koncept".into()) }
    let label = format!("draft-{id}");
    if let Some(w) = app.get_webview_window(&label) { w.unminimize().ok(); return w.set_focus().map_err(err) }
    let mut b = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(format!("index.html?draft={id}").into()))
        .title("Nová zpráva").inner_size(880.0, 700.0).min_inner_size(560.0, 420.0).disable_drag_drop_handler().accept_first_mouse(true).on_new_window(outside(&app));
    // Další okna se otevírají kousek vedle, aby se nepřekrývala.
    if let Some(main) = app.get_webview_window("main").filter(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)) {
        if let (Ok(p), Ok(k)) = (main.outer_position(), main.scale_factor()) { let (p, n) = (p.to_logical::<f64>(k), (drafts(&app).len() % 8) as f64 * 30.0); b = b.position(p.x + 220.0 + n, p.y + 50.0 + n); }
    }
    let w = b.build().map_err(err)?;
    #[cfg(debug_assertions)]
    test_script(&w);
    w.clone().on_window_event(move |e| match e {
        // Rozhraní nejdřív uloží koncept; kdyby neodpovědělo, okno se po chvíli zavře samo.
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            w.emit("close-draft", &id).ok();
            let w = w.clone();
            std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(5)); w.destroy().ok(); });
        }
        WindowEvent::Destroyed => { app.emit("draft-closed", &id).ok(); }
        _ => {}
    });
    Ok(())
}
#[tauri::command]
fn close_draft(window: WebviewWindow) -> Res<()> { if window.label().starts_with("draft-") { window.destroy().map_err(err)? } Ok(()) }
#[tauri::command]
fn set_title(window: WebviewWindow, title: String) -> Res<()> { window.set_title(&title).map_err(err) }
#[tauri::command]
fn show_main(app: AppHandle, page: Option<String>) { show(&app); if let Some(p) = page { app.emit("open-page", p).ok(); } }
/// Konec aplikace po zavření hlavního okna; když ho uživatel mezitím znovu otevřel, nic se nestane.
#[tauri::command]
fn quit_hidden(app: AppHandle) { if cfg!(not(target_os = "macos")) && !app.get_webview_window("main").is_some_and(|w| w.is_visible().unwrap_or(false)) { app.exit(0) } }
#[cfg(debug_assertions)]
fn test_script(w: &WebviewWindow) {
    let Some(js) = std::env::var("MP_TEST_JS").ok().and_then(|f| std::fs::read_to_string(f).ok()) else { return };
    let w = w.clone();
    std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(3)); w.eval(js).ok(); });
}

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
    if let Ok(test) = std::env::var("MP_TEST_DIR") {
        use mailpoint_engine::vault::FileVault;
        let test = PathBuf::from(test);
        let vault = match std::env::var("MAILPOINT_PASSWORD") { Ok(p) => FileVault::open(&test.join("hesla.json"), &p)?, _ => FileVault::local(&test)? };
        return Engine::open(&test.join("posta.db"), Arc::new(vault), true)
    }
    std::fs::create_dir_all(&dir)?;
    // Klíčenka na Macu se u aplikace bez placeného podpisu ptá po každé aktualizaci, proto se nepoužívá.
    #[cfg(target_os = "macos")]
    let vault = mailpoint_engine::vault::FileVault::local(&dir)?;
    #[cfg(not(target_os = "macos"))]
    let vault = mailpoint_engine::vault::Keychain;
    Engine::open(&dir.join("posta.db"), Arc::new(vault), false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| { show(app); for a in args.into_iter().skip(1) { open_mailto(app, a) } }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .on_window_event(|_window, _event| {
            #[cfg(windows)]
            if matches!(_event, WindowEvent::Focused(true) | WindowEvent::ScaleFactorChanged { .. }) { paint(_window) }
        })
        .invoke_handler(tauri::generate_handler![call, save_attachment, save_message, tray_texts, save_text, zoom, reveal, notify, badge, print_page, pending_mailto, open_draft, close_draft, set_title, show_main, quit_hidden, update_check, update_install, set_background, autostart, #[cfg(debug_assertions)] test_report])
        .setup(|app| {
            let engine = Arc::new(open_engine(app.path().app_data_dir()?)?);
            let first = std::env::args().skip(1).filter(|a| a.to_ascii_lowercase().starts_with("mailto:")).collect();
            // WebKit na Macu jinak pravopis podtrhává až po zapnutí v nabídce.
            #[cfg(target_os = "macos")]
            {
                let (d, key) = (objc2_foundation::NSUserDefaults::standardUserDefaults(), objc2_foundation::NSString::from_str("WebContinuousSpellCheckingEnabled"));
                if d.objectForKey(&key).is_none() { d.setBool_forKey(true, &key); }
            }
            app.manage(Core { engine, watchers: Default::default(), mailto: Mutex::new(Some(first)), background: AtomicBool::new(true) });
            let mut config = app.config().app.windows[0].clone();
            // Po startu počítače se okno neukazuje, jen se hlídá pošta.
            if std::env::args().any(|a| a == "--hidden") { config.visible = false; }
            let window = WebviewWindowBuilder::from_config(app.handle(), &config)?
                .on_new_window(outside(app.handle()))
                .build()?;
            // Na Macu zavření okna aplikaci neukončí, takže dál hlídá poštu.
            #[cfg(target_os = "macos")]
            window.on_window_event({ let w = window.clone(); move |e| if let tauri::WindowEvent::CloseRequested { api, .. } = e { api.prevent_close(); w.hide().ok(); } });
            // Jinde aplikace skončí, ale až se uloží rozepsané zprávy a odejde pošta čekající na odeslání.
            #[cfg(not(target_os = "macos"))]
            window.on_window_event({ let (w, app) = (window.clone(), app.handle().clone()); move |e| if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                if app.state::<Core>().background.load(Ordering::Relaxed) {
                    w.hide().ok();
                    app.emit("hidden", "").ok();
                    #[cfg(windows)]
                    repin(&app);
                } else { finish(&app) }
            } });
            #[cfg(not(target_os = "macos"))]
            tray(app.handle())?;
            // Kvůli barvě ikony se start nezastaví.
            #[cfg(windows)]
            if let Err(e) = follow_taskbar(app.handle()) { eprintln!("ikona: {e}") }
            watch_accounts(app.handle());
            #[cfg(debug_assertions)]
            test_script(&app.get_webview_window("main").unwrap());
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
