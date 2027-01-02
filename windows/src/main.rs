// No console window behind the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Vicio for Windows: the same page as the browser's, and the films played by mpv under it.

mod mpv;
mod player;
mod server;
mod session;

use std::path::{Path, PathBuf};

use player::{Action, Player};
use server::Server;
use tauri::{Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, webview::NewWindowResponse, window::Color};
use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_COLOR, ICoreWebView2Controller2, ICoreWebView2Settings3};
use windows::{
    Win32::{
        Foundation::HWND,
        UI::{
            Shell::ShellExecuteW,
            WindowsAndMessaging::{
                GWL_EXSTYLE, GetWindowLongPtrW, SW_SHOWNORMAL, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW,
                SetWindowLongPtrW, SetWindowPos, WS_EX_TRANSPARENT,
            },
        },
    },
    core::{HSTRING, Interface, w},
};

const BLACK: Color = Color(9, 9, 11, 255);

/// Off the window's thread: it may have to wait for the server's answer. The page asks for one thing at a time.
#[tauri::command(async)]
fn player(window: WebviewWindow, player: State<'_, Player>, server: State<'_, Option<Server>>, turn: u64, mut action: Action) {
    match &mut action {
        Action::Fullscreen { on } => {
            if is_hidden() {
                eprintln!("full screen: {on}");
            } else {
                let _ = window.set_fullscreen(*on);
            }
            return;
        }
        // The window's, not the page's: that one is see-through.
        Action::Background { color: [red, green, blue] } => {
            if is_hidden() {
                eprintln!("background: {red} {green} {blue}");
            }
            let _ = window.as_ref().window().set_background_color(Some(Color(*red, *green, *blue, 255)));
            return;
        }
        // From the disk itself, without going through the server.
        Action::Load { url, .. } => {
            if let Some(server) = &*server {
                let file = server.open(url);
                *url = file.unwrap_or_else(|| format!("http://127.0.0.1:{}{url}", server::PORT));
            }
        }
        Action::Stop => {
            if let Some(server) = &*server {
                server.close();
            }
        }
        _ => {}
    }
    player.take(turn, action);
}

/// Everything mpv can play, which is everything there is in the library: what the card can't decode goes to the
/// processor.
fn capabilities() -> String {
    let videos = ["video/avc", "video/hevc", "video/x-vnd.on2.vp9", "video/av01", "video/mpeg2", "video/mp4v-es"];
    let audios = [
        "audio/mp4a-latm",
        "audio/mpeg",
        "audio/opus",
        "audio/vorbis",
        "audio/flac",
        "audio/alac",
        "audio/ac3",
        "audio/eac3",
        "audio/vnd.dts",
        "audio/true-hd",
        "audio/raw",
    ];
    let decoder = serde_json::json!([{
        "name": "mpv", "hardware": true, "maxWidth": 8192, "maxHeight": 8192, "fps1080": 0, "fps2160": 0, "tenBit": true,
    }]);
    let video: serde_json::Map<_, _> = videos.iter().map(|mime| ((*mime).to_owned(), decoder.clone())).collect();
    let audio = serde_json::json!({ "platform": [], "ffmpeg": audios, "passthrough": [] });
    serde_json::json!({ "video": video, "audio": audio, "sdk": 0, "model": "PC" }).to_string()
}

/// The page lets what is under it show: where it paints nothing, the film is seen.
fn see_through(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        let controller = webview.controller();
        let clear = COREWEBVIEW2_COLOR { A: 0, R: 0, G: 0, B: 0 };
        let result = (|| unsafe {
            controller.cast::<ICoreWebView2Controller2>()?.SetDefaultBackgroundColor(clear)?;
            // Without this Windows cuts out of the film what the page's window covers, which is all of it.
            let mut page = HWND::default();
            controller.ParentWindow(&mut page)?;
            SetWindowLongPtrW(page, GWL_EXSTYLE, GetWindowLongPtrW(page, GWL_EXSTYLE) | WS_EX_TRANSPARENT.0 as isize);
            // An app, not a browser: no "Save as…" nor printing, and F5 doesn't start it again.
            let settings = controller.CoreWebView2()?.Settings()?;
            settings.SetAreDefaultContextMenusEnabled(cfg!(debug_assertions))?;
            settings.SetIsStatusBarEnabled(false)?;
            settings.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(cfg!(debug_assertions))?;
            windows::core::Result::Ok(())
        })();
        if let Err(error) = result {
            eprintln!("see-through page: {error}");
        }
    })
}

/// Vicio's folder, with its .env and its data: the one this was built from, or VICIO_HOME.
fn home() -> PathBuf {
    std::env::var_os("VICIO_HOME").map_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."), Into::into)
}

/// Vicio's page, or the one the app was opened with: `vicio.exe /watch/movie/…`, as in the browser.
fn page_for(arguments: impl IntoIterator<Item = String>) -> String {
    let path = arguments.into_iter().skip(1).find(|argument| argument.starts_with('/') && !argument.starts_with("//"));
    format!("http://127.0.0.1:{}{}", server::PORT, path.as_deref().unwrap_or("/"))
}

fn go(window: &WebviewWindow, address: &str) {
    if let Ok(address) = address.parse() {
        let _ = window.navigate(address);
    }
}

/// The page's own addresses stay in the window; the rest is for the browser.
fn is_ours(url: &Url) -> bool {
    url.scheme() != "https" && matches!(url.host_str(), Some("127.0.0.1" | "tauri.localhost" | "localhost")) || url.scheme() == "about"
}

fn browse(url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(url.as_str()), None, None, SW_SHOWNORMAL) };
    }
}

/// On the first page, still without a server behind it.
fn explain(window: &WebviewWindow, problem: &str) {
    let problem = serde_json::to_string(problem).unwrap_or_default();
    let _ = window.eval(format!("document.querySelector('#problem').textContent = {problem}"));
}

/// What wry asks for by default, and that the page's timers don't run once a minute with the window minimized or
/// covered: the film goes on, and an assistant may ask for it to stop, or where it is.
const BROWSER: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,IntensiveWakeUpThrottling \
                       --autoplay-policy=no-user-gesture-required";

/// For the tests: out of sight, silent, and without the keyboard.
fn is_hidden() -> bool {
    std::env::var_os("VICIO_PC_HIDDEN").is_some()
}

/// For the tests: shown, so it draws as always, but where there is no screen.
fn show_out_of_sight(window: isize) {
    let window = HWND(window as _);
    unsafe {
        let _ = SetWindowPos(window, None, -6000, 0, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE);
        let _ = SetWindowPos(window, None, -6000, 0, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, arguments, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
                // Opened again without saying what to see: it stays where it was.
                if arguments.len() > 1 {
                    go(&window, &page_for(arguments));
                }
            }
        }))
        .invoke_handler(tauri::generate_handler![player])
        .setup(|app| {
            // For the tests: another page instead of Vicio's.
            let other = std::env::var("VICIO_PC_URL").ok();
            let address = match &other {
                Some(address) => WebviewUrl::External(address.parse()?),
                None => WebviewUrl::default(),
            };
            let bridge = include_str!("bridge.js").replace("__CAPABILITIES__", &serde_json::to_string(&capabilities())?);
            let mut builder = WebviewWindowBuilder::new(app, "main", address)
                .title("Vicio")
                .inner_size(1280.0, 800.0)
                .min_inner_size(940.0, 600.0)
                .background_color(BLACK)
                .initialization_script(bridge)
                .on_navigation(|url| {
                    let stays = is_ours(url);
                    if !stays {
                        browse(url);
                    }
                    stays
                })
                .on_new_window(|url, _| {
                    browse(&url);
                    NewWindowResponse::Deny
                });
            // For the tests: out of sight, and without taking the keyboard from whoever is using the PC.
            if is_hidden() {
                builder = builder
                    .visible(false)
                    .focused(false)
                    .skip_taskbar(true)
                    .additional_browser_args(&format!("{BROWSER} --remote-debugging-port=4399"));
            } else {
                builder = builder.center().maximized(true).additional_browser_args(BROWSER);
            }
            let window = builder.build()?;
            see_through(&window)?;
            if is_hidden() {
                show_out_of_sight(window.hwnd()?.0 as isize);
            }
            let inside = match std::env::var_os("VICIO_PC_INSIDE") {
                Some(folder) => folder.into(),
                None => app.path().resource_dir()?.join("dist"),
            };
            let dll = std::env::var_os("VICIO_MPV").map_or_else(|| inside.join("libmpv-2.dll"), Into::into);
            let page = window.clone();
            let player = Player::open(window.hwnd()?.0 as isize, &dll, move |turn, report| {
                if let Ok(report) = serde_json::to_string(&report) {
                    let _ = page.eval(format!("window.VicioPC?.deliver({turn},{report})"));
                }
            })?;
            app.manage(player);
            let server = if other.is_some() {
                None
            } else {
                let log = app.path().app_log_dir().ok().filter(|folder| std::fs::create_dir_all(folder).is_ok());
                let page = window.clone();
                let started = Server::start(&home(), &inside, log.map(|folder| folder.join("server.log")), move |outcome| {
                    match outcome {
                        Ok(()) => go(&page, &page_for(std::env::args())),
                        Err(problem) => explain(&page, &problem),
                    }
                });
                started.inspect_err(|problem| explain(&window, problem)).ok()
            };
            app.manage(server);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("vicio");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opened_with(arguments: &[&str]) -> String {
        page_for(arguments.iter().map(|argument| (*argument).to_owned()))
    }

    #[test]
    fn it_opens_on_the_page_it_is_asked_for() {
        assert_eq!(opened_with(&["vicio.exe"]), "http://127.0.0.1:4331/");
        assert_eq!(opened_with(&["vicio.exe", "/watch/movie/1-a"]), "http://127.0.0.1:4331/watch/movie/1-a");
        assert_eq!(opened_with(&["vicio.exe", "//elsewhere.com"]), "http://127.0.0.1:4331/");
        assert_eq!(opened_with(&["vicio.exe", "https://elsewhere.com"]), "http://127.0.0.1:4331/");
    }

    #[test]
    fn only_its_own_pages_stay_in_the_window() {
        let ours = |url: &str| is_ours(&url.parse().unwrap());
        assert!(ours("http://127.0.0.1:4331/movie"));
        assert!(ours("http://tauri.localhost/"));
        assert!(!ours("https://www.youtube.com/watch?v=1"));
        assert!(!ours("http://example.com/"));
        assert!(!ours("https://127.0.0.1.example.com/"));
    }
}
