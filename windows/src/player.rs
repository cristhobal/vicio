//! The film: mpv drawing on a window of its own, under the page. The page is see-through while it plays (global.css,
//! html.vicio-native-video), so its controls and subtitles go on top, and nothing copies the picture on its way.

use std::{
    path::Path,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        Graphics::Gdi::{BLACK_BRUSH, GetStockObject, HBRUSH},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, GetClientRect, HTTRANSPARENT, HWND_BOTTOM, RegisterClassW, SW_HIDE,
            SWP_NOACTIVATE, SWP_SHOWWINDOW, SetWindowPos, ShowWindow, WINDOW_EX_STYLE, WM_NCHITTEST, WNDCLASSW,
            WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
        },
    },
    core::{PCWSTR, w},
};

use crate::{
    mpv::{Event, Mpv},
    session::{self, Next, Report, Session},
};

const CLASS: PCWSTR = w!("VicioFilm");
/// How often the page is told where the film is. In between it counts on its own.
const REPORT: Duration = Duration::from_millis(250);

/// What the page asks for (bridge.js).
#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Action {
    Load { url: String, at: f64, audio: i32, play: bool },
    Play,
    Pause,
    Seek { to: f64 },
    Rate { rate: f64 },
    Volume { volume: f64 },
    Audio { index: i32 },
    /// Where the picture goes, as the page measures it, and how wide the page is.
    Rect { x: f64, y: f64, width: f64, height: f64, page: f64 },
    Fullscreen { on: bool },
    /// The page's color, for what is seen behind it where there is no film.
    Background { color: [u8; 3] },
    Stop,
}

pub struct Player {
    mpv: Arc<Mpv>,
    session: Arc<Mutex<Session>>,
    window: isize,
    surface: isize,
}

impl Player {
    /// Has to be called from the window's thread. `tell` takes what there is to say to the page, and about which turn.
    pub fn open(window: isize, dll: &Path, tell: impl Fn(u64, Report) + Send + 'static) -> Result<Self, String> {
        let surface = surface(window).map_err(|error| error.to_string())?;
        let mut options: Vec<(&str, String)> = [
            ("wid", surface.to_string()),
            ("vo", "gpu-next".into()),
            ("gpu-api", "d3d11".into()),
            // On the graphics card, and without copying the picture back from it.
            ("hwdec", "d3d11va,auto-safe".into()),
            // The film's pace is the screen's: no frame stays longer than the next one.
            ("video-sync", "display-resample".into()),
            ("keep-open", "yes".into()),
            ("keep-open-pause", "no".into()),
            ("idle", "yes".into()),
            ("cache", "yes".into()),
            ("demuxer-max-bytes", "256MiB".into()),
            ("demuxer-max-back-bytes", "96MiB".into()),
            // The page draws the subtitles and the controls.
            ("sid", "no".into()),
            ("osc", "no".into()),
            ("osd-level", "0".into()),
            ("input-default-bindings", "no".into()),
            ("input-vo-keyboard", "no".into()),
            ("input-cursor", "no".into()),
            ("cursor-autohide", "no".into()),
            ("load-scripts", "no".into()),
            ("ytdl", "no".into()),
            ("config", "no".into()),
            ("audio-client-name", "Vicio".into()),
            ("title", "Vicio".into()),
        ]
        .into();
        if let Ok(log) = std::env::var("VICIO_MPV_LOG") {
            options.push(("log-file", log));
        }
        if crate::is_hidden() {
            options.push(("mute", "yes".into()));
        }
        let mpv = Arc::new(Mpv::open(dll, &options, session::NUMBERS, session::FLAGS)?);
        let session = Arc::new(Mutex::new(Session::default()));
        thread::spawn({
            let (mpv, session) = (mpv.clone(), session.clone());
            move || follow(&mpv, &session, tell)
        });
        Ok(Self { mpv, session, window, surface })
    }

    /// Everything but the full screen and the background, which are the window's business.
    pub fn take(&self, turn: u64, action: Action) {
        let mpv = &self.mpv;
        match action {
            Action::Load { url, at, audio, play } => {
                self.session.lock().unwrap().load(turn, at, Instant::now());
                mpv.set("pause", if play { "no" } else { "yes" });
                let track = if audio < 0 { "auto".into() } else { (audio + 1).to_string() };
                let options = format!("start={at:.3},aid={track}");
                mpv.command(turn, &["loadfile", &url, "replace", "-1", &options]);
            }
            Action::Seek { to } => {
                if self.session.lock().unwrap().seek(turn, to, Instant::now()) {
                    jump(mpv, turn, to);
                }
            }
            Action::Play => mpv.set("pause", "no"),
            Action::Pause => mpv.set("pause", "yes"),
            Action::Rate { rate } => mpv.set("speed", &format!("{:.3}", rate.clamp(0.1, 8.0))),
            // The page's volume is the sound's strength; mpv's, how loud it is heard: the cube root of it.
            Action::Volume { volume } => mpv.set("volume", &format!("{:.2}", volume.clamp(0.0, 1.0).cbrt() * 100.0)),
            Action::Audio { index } => mpv.set("aid", &(index + 1).to_string()),
            Action::Rect { x, y, width, height, page } => self.place(x, y, width, height, page),
            Action::Stop => {
                self.session.lock().unwrap().stop(turn);
                mpv.command(0, &["stop"]);
                let _ = unsafe { ShowWindow(HWND(self.surface as _), SW_HIDE) };
            }
            Action::Fullscreen { .. } | Action::Background { .. } => {}
        }
    }

    /// Behind the page, where its <video> is.
    fn place(&self, x: f64, y: f64, width: f64, height: f64, page: f64) {
        let mut client = Default::default();
        if page <= 0.0 || unsafe { GetClientRect(HWND(self.window as _), &mut client) }.is_err() {
            return;
        }
        // The page's pixels aren't the screen's: Windows' scale, and the page's own zoom.
        let scale = f64::from(client.right) / page;
        let [x, y, width, height] = [x, y, width, height].map(|value| (value * scale).round() as i32);
        let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        let _ = unsafe { SetWindowPos(HWND(self.surface as _), Some(HWND_BOTTOM), x, y, width, height, flags) };
    }
}

fn jump(mpv: &Mpv, turn: u64, to: f64) {
    mpv.command(turn, &["seek", &format!("{to:.3}"), "absolute+exact"]);
}

/// Passes on to the page what mpv says.
fn follow(mpv: &Mpv, session: &Mutex<Session>, tell: impl Fn(u64, Report)) {
    let mut told = None;
    let mut last = Instant::now();
    loop {
        let event = mpv.wait(0.1);
        if event == Some(Event::Closed) {
            return;
        }
        let now = Instant::now();
        let mut session = session.lock().unwrap();
        let next = match &event {
            Some(event) => session.hear(event, now),
            None => session.check(now),
        };
        let mut extra = None;
        match next {
            Next::Nothing => {}
            Next::Opened | Next::Landed => {
                if next == Next::Opened {
                    session.catch_up(|name| mpv.number(name), |name| mpv.text(name).as_deref() == Some("yes"), now);
                }
                session.stand(mpv.number("time-pos"));
                let reason = if next == Next::Opened { "start" } else { "seek" };
                if crate::is_hidden() {
                    eprintln!("so far: {}", pace(mpv));
                }
                extra = Some(session.metrics(reason, video(mpv), audio(mpv)));
            }
            Next::Jump(to) => {
                session.catch_up(|name| mpv.number(name), |name| mpv.text(name).as_deref() == Some("yes"), now);
                let turn = session.turn;
                session.seek(turn, to, now);
                jump(mpv, turn, to);
            }
            Next::Failed(message) => extra = Some(Report::Error { code: "MPV", message }),
        }
        let turn = session.turn;
        let state = session.state();
        let is_open = session.is_open();
        drop(session);
        // At once if it changed in something; if only time went by, now and then.
        if (is_open || extra.is_some()) && (said(&state) != told || now - last >= REPORT) {
            told = said(&state);
            last = now;
            tell(turn, state);
        }
        if let Some(extra) = extra {
            tell(turn, extra);
        }
    }
}

/// What the page has to know at once when it changes.
fn said(report: &Report) -> Option<(&'static str, bool, bool, u64, u32, u32, u64)> {
    match report {
        Report::State { state, play_when_ready, playing, rate, width, height, duration, .. } => {
            Some((state, *play_when_ready, *playing, rate.to_bits(), *width, *height, duration.to_bits()))
        }
        _ => None,
    }
}

/// For the tests: how well it has kept up with the screen.
fn pace(mpv: &Mpv) -> String {
    let counts = ["frame-drop-count", "decoder-frame-drop-count", "mistimed-frame-count", "vo-delayed-frame-count"];
    let counts = counts.map(|name| format!("{name} {}", mpv.number(name).unwrap_or(-1.0)));
    format!("{} at {:.2} Hz", counts.join(", "), mpv.number("estimated-display-fps").unwrap_or(-1.0))
}

fn video(mpv: &Mpv) -> String {
    let codec = mpv.text("video-codec").unwrap_or_default();
    let decoder = mpv.text("hwdec-current").filter(|name| name != "no");
    format!("{codec} ({})", decoder.as_deref().unwrap_or("software"))
}

fn audio(mpv: &Mpv) -> String {
    mpv.text("audio-codec").unwrap_or_default()
}

/// A black window inside the app's, below the page. mpv puts its own inside this one and follows its size.
fn surface(parent: isize) -> windows::core::Result<isize> {
    unsafe {
        let module = GetModuleHandleW(None)?;
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(attend),
            hInstance: module.into(),
            hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
            lpszClassName: CLASS,
            ..Default::default()
        });
        let style = WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;
        let parent = Some(HWND(parent as _));
        let window =
            CreateWindowExW(WINDOW_EX_STYLE(0), CLASS, w!(""), style, 0, 0, 16, 9, parent, None, Some(module.into()), None)?;
        Ok(window.0 as isize)
    }
}

/// The mouse belongs to the page.
unsafe extern "system" fn attend(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if message == WM_NCHITTEST {
        return LRESULT(HTTRANSPARENT as isize);
    }
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}
