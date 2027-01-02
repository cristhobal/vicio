//! Vicio's own server (scripts/pc-server.mjs): the page and the library. It is Node, started by the app and ended with
//! it, and they talk over its input and output.

use std::{
    fs::File,
    io::{BufRead, BufReader, Write},
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Mutex,
        mpsc::{Receiver, RecvTimeoutError, channel},
    },
    thread,
    time::{Duration, Instant},
};

use windows::{
    Win32::{
        Foundation::HANDLE,
        System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
        },
    },
    core::PCWSTR,
};

pub const PORT: u16 = 4331;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// What it answers with is already known to it: longer than this, something is wrong.
const PATIENCE: Duration = Duration::from_secs(3);

pub struct Server {
    orders: Mutex<ChildStdin>,
    answers: Mutex<Receiver<String>>,
}

impl Server {
    /// `home` is Vicio's folder, with its .env and its data; `inside`, what the app carries. `ready` is told when the
    /// page can be opened, or why not.
    pub fn start(
        home: &Path,
        inside: &Path,
        log: Option<PathBuf>,
        ready: impl FnOnce(Result<(), String>) + Send + 'static,
    ) -> Result<Self, String> {
        let mut child = Command::new("node")
            .arg(inside.join("server.mjs"))
            .current_dir(home)
            .env("VICIO_PC_PORT", PORT.to_string())
            .env("VICIO_PC_PAGE", inside.join("page"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(log.and_then(|log| File::create(log).ok()).map_or_else(Stdio::null, Into::into))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|error| format!("Vicio necesita Node.js y no lo encuentra ({error})."))?;
        end_with_us(&child);
        let orders = child.stdin.take().ok_or("sin entrada")?;
        let output = child.stdout.take().ok_or("sin salida")?;
        let (tell, answers) = channel();
        thread::spawn(move || {
            let mut ready = Some(ready);
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let Some(said) = line.strip_prefix("vicio: ") else { continue };
                let outcome = match said {
                    "ready" => Ok(()),
                    "taken" => Err(format!("Otro programa está usando el puerto {PORT}.")),
                    _ if said.starts_with("failed ") => Err(said[7..].to_owned()),
                    _ => {
                        let _ = tell.send(said.to_owned());
                        continue;
                    }
                };
                if let Some(ready) = ready.take() {
                    ready(outcome);
                }
            }
            if let Some(ready) = ready.take() {
                ready(Err("El servidor de Vicio se ha cerrado al empezar.".into()));
            }
            let _ = child.wait();
        });
        Ok(Self { orders: Mutex::new(orders), answers: Mutex::new(answers) })
    }

    /// The film's file on the disk, for an address of the page's. From now on it is being watched.
    pub fn open(&self, address: &str) -> Option<String> {
        let answers = self.answers.lock().unwrap();
        // One that came too late for whoever asked.
        while answers.try_recv().is_ok() {}
        self.order(&format!("open {}", address.replace(['\r', '\n'], "")));
        answer(&answers, Instant::now() + PATIENCE)?.strip_prefix("file ").map(ToOwned::to_owned)
    }

    /// Nobody is watching it any more.
    pub fn close(&self) {
        self.order("close");
    }

    fn order(&self, line: &str) {
        let _ = writeln!(self.orders.lock().unwrap(), "{line}");
    }
}

fn answer(answers: &Receiver<String>, until: Instant) -> Option<String> {
    match answers.recv_timeout(until.saturating_duration_since(Instant::now())) {
        Ok(answer) => Some(answer),
        Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => None,
    }
}

/// Windows ends it, and the ffmpeg it has at work, when the app goes, even if it is closed from the Task Manager.
fn end_with_us(child: &Child) {
    let result = (|| unsafe {
        // Never closed: that is what ends them.
        let job = CreateJobObjectW(None, PCWSTR::null())?;
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = size_of_val(&limits) as u32;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size)?;
        AssignProcessToJobObject(job, HANDLE(child.as_raw_handle()))
    })();
    if let Err(error) = result {
        eprintln!("server's job: {error}");
    }
}
