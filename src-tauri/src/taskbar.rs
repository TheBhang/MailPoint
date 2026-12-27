//! Ikona ve Windows: bílý obrys na tmavé liště, černý na světlé. Systém ji sám nepřebarví,
//! proto se mění u oken i u připnutého zástupce, který lišta ukazuje, když aplikace neběží.
use std::{path::{Path, PathBuf}, sync::Mutex};
use windows::{
    core::{Interface, Result, HSTRING, PCWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        System::{
            Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE},
            Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD},
        },
        UI::{
            HiDpi::GetDpiForWindow,
            Shell::{IShellLinkW, SHChangeNotify, ShellLink, SHCNE_UPDATEITEM, SHCNF_FLUSH, SHCNF_PATHW},
            WindowsAndMessaging::{LoadImageW, SendMessageW, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_LOADFROMFILE, WM_SETICON},
        },
    },
};

const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Theme { pub bar_light: bool, pub app_light: bool }
fn flag(name: &str, missing: bool) -> bool {
    let (mut v, mut n) = (0u32, 4u32);
    let r = unsafe { RegGetValueW(HKEY_CURRENT_USER, &HSTRING::from(KEY), &HSTRING::from(name), RRF_RT_REG_DWORD, None, Some(&mut v as *mut u32 as _), Some(&mut n)) };
    if r.is_ok() { v != 0 } else { missing }
}
/// Lišta a okna mají ve Windows každé vlastní nastavení.
pub fn theme() -> Theme { Theme { bar_light: flag("SystemUsesLightTheme", false), app_light: flag("AppsUseLightTheme", true) } }

/// Soubory, na které může ukazovat zástupce. Vrací bílou a černou.
pub fn files(dir: &Path) -> std::io::Result<(PathBuf, PathBuf)> {
    std::fs::create_dir_all(dir)?;
    let put = |name: &str, data: &[u8]| { let p = dir.join(name); if std::fs::read(&p).map_or(true, |d| d != data) { std::fs::write(&p, data)?; } Ok::<_, std::io::Error>(p) };
    Ok((put("obrys-bily.ico", include_bytes!("../icons/obrys-bily.ico"))?, put("obrys-cerny.ico", include_bytes!("../icons/obrys-cerny.ico"))?))
}

type Loaded = (bool, u32, isize);
/// Načtené ikony se drží po celý běh, okna si je jen půjčují.
static ICONS: Mutex<Vec<Loaded>> = Mutex::new(Vec::new());
fn icon(file: &Path, light: bool, size: u32) -> Option<isize> {
    let mut all = ICONS.lock().unwrap();
    if let Some(x) = all.iter().find(|x| (x.0, x.1) == (light, size)) { return Some(x.2) }
    let h = unsafe { LoadImageW(None, &HSTRING::from(file.as_os_str()), IMAGE_ICON, size as i32, size as i32, LR_LOADFROMFILE) }.ok()?.0 as isize;
    all.push((light, size, h));
    Some(h)
}
/// Lišta kreslí ikonu 24 bodů velkou a titulek 16; přesná velikost zůstane ostrá.
pub fn window(hwnd: *mut std::ffi::c_void, (white, black): &(PathBuf, PathBuf), t: Theme) {
    let hwnd = HWND(hwnd);
    let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
    for (kind, light, points) in [(ICON_BIG, t.bar_light, 24), (ICON_SMALL, t.app_light, 16)] {
        if let Some(h) = icon(if light { black } else { white }, light, (points * dpi + 48) / 96) {
            unsafe { SendMessageW(hwnd, WM_SETICON, Some(WPARAM(kind as usize)), Some(LPARAM(h))); }
        }
    }
}

/// Přebarví zástupce na liště a v nabídce Start, pokud vedou na tuhle aplikaci. Jiných se nedotkne.
pub fn shortcuts((white, black): &(PathBuf, PathBuf), light: bool) -> usize {
    let (Some(roaming), Ok(exe)) = (std::env::var_os("APPDATA").map(PathBuf::from), std::env::current_exe()) else { return 0 };
    let icon = if light { black } else { white };
    let mut n = 0;
    unsafe {
        let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        for dir in [r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar", r"Microsoft\Windows\Start Menu\Programs"] {
            for f in std::fs::read_dir(roaming.join(dir)).into_iter().flatten().flatten().map(|f| f.path()) {
                if f.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")) && recolor(&f, &exe, icon).unwrap_or(false) { n += 1; }
            }
        }
        if com.is_ok() { CoUninitialize(); }
    }
    n
}
unsafe fn recolor(link: &Path, exe: &Path, icon: &Path) -> Result<bool> {
    let l: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
    let file: IPersistFile = l.cast()?;
    let path = HSTRING::from(link.as_os_str());
    file.Load(&path, STGM_READWRITE)?;
    let text = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())]);
    let mut b = [0u16; 1024];
    l.GetPath(&mut b, std::ptr::null_mut(), 0)?;
    if !text(&b).eq_ignore_ascii_case(&exe.to_string_lossy()) { return Ok(false) }
    let (mut b, mut i) = ([0u16; 1024], 0);
    l.GetIconLocation(&mut b, &mut i)?;
    if text(&b).eq_ignore_ascii_case(&icon.to_string_lossy()) { return Ok(false) }
    l.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)?;
    file.Save(PCWSTR(path.as_ptr()), true)?;
    SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH, Some(path.as_ptr() as _), None);
    Ok(true)
}
