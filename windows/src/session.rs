//! What is going on with the film, told the way the page expects it (native-video.ts): as a <video> would.
//! It only follows mpv's events, so it can be tested without mpv.

use std::time::{Duration, Instant};

use serde::Serialize;

use crate::mpv::Event;

/// What mpv reports on while it plays.
pub const NUMBERS: &[&str] = &[
    "time-pos",
    "duration",
    "demuxer-cache-time",
    "speed",
    "dwidth",
    "dheight",
    "frame-drop-count",
];
pub const FLAGS: &[&str] = &["pause", "core-idle", "paused-for-cache", "eof-reached"];

/// A jump mpv took but never said it was making: there was nothing to do.
const LOST: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Load,
    Seek,
}

/// Opening a file or jumping in it: sent, taken by mpv, under way. Only then does the next picture belong to it, and
/// not to what was playing before.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Step {
    Sent,
    Taken,
    Underway,
}

#[derive(Debug, Clone, Copy)]
struct Pending {
    kind: Kind,
    step: Step,
    since: Instant,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Report {
    State {
        state: &'static str,
        position: f64,
        duration: f64,
        buffered: f64,
        play_when_ready: bool,
        playing: bool,
        rate: f64,
        width: u32,
        height: u32,
        dropped: u32,
    },
    Metrics {
        reason: &'static str,
        first_frame_ms: u64,
        stalls: u32,
        stall_ms: u64,
        dropped_frames: u32,
        seek_ms: Vec<u64>,
        video_decoder: String,
        audio_decoder: String,
        bandwidth_bps: u64,
        java_heap_mb: u32,
    },
    Error {
        code: &'static str,
        message: String,
    },
}

/// What the player has to do about an event.
#[derive(Debug, PartialEq)]
pub enum Next {
    Nothing,
    /// The file is open and its first picture is on screen.
    Opened,
    /// A jump has landed.
    Landed,
    /// The page asked for a jump while the file was still opening: it's time.
    Jump(f64),
    Failed(String),
}

#[derive(Debug, Default)]
pub struct Session {
    /// The last file opened or jump made, as the page counts them: it drops what is about an earlier one.
    pub turn: u64,
    is_open: bool,
    pending: Option<Pending>,
    jump: Option<f64>,
    position: f64,
    duration: f64,
    buffered: f64,
    rate: f64,
    width: f64,
    height: f64,
    dropped: f64,
    is_paused: bool,
    is_idle: bool,
    is_starved: bool,
    is_over: bool,
    first_frame: Duration,
    stalls: u32,
    stalled: Duration,
    stalled_since: Option<Instant>,
    jumps: Vec<u64>,
}

impl Session {
    /// The page opens a file.
    pub fn load(&mut self, turn: u64, at: f64, now: Instant) {
        *self = Self {
            turn,
            position: at,
            rate: if self.rate > 0.0 { self.rate } else { 1.0 },
            is_open: true,
            is_idle: true,
            pending: Some(Pending { kind: Kind::Load, step: Step::Sent, since: now }),
            ..Self::default()
        };
    }

    /// The page jumps. `false`: not yet, the file is still opening.
    pub fn seek(&mut self, turn: u64, to: f64, now: Instant) -> bool {
        self.turn = turn;
        self.position = to;
        self.is_over = false;
        if matches!(self.pending, Some(Pending { kind: Kind::Load, .. })) {
            self.jump = Some(to);
            return false;
        }
        self.pending = Some(Pending { kind: Kind::Seek, step: Step::Sent, since: now });
        true
    }

    pub fn stop(&mut self, turn: u64) {
        *self = Self { turn, rate: self.rate, ..Self::default() };
    }

    pub fn is_open(&self) -> bool {
        self.is_open
    }

    pub fn hear(&mut self, event: &Event, now: Instant) -> Next {
        match event {
            Event::Reply { number, error } if *number == self.turn && *number > 0 => {
                if let Some(pending) = &mut self.pending {
                    if let Some(error) = error {
                        return match pending.kind {
                            Kind::Load => self.fail(error),
                            // Nowhere to jump to: it stays where it was.
                            Kind::Seek => self.settle(now),
                        };
                    }
                    if pending.step == Step::Sent {
                        pending.step = Step::Taken;
                    }
                }
            }
            Event::Start => self.advance(Kind::Load),
            Event::Seek => self.advance(Kind::Seek),
            Event::Restart if matches!(self.pending, Some(Pending { step: Step::Underway, .. })) => {
                return self.settle(now);
            }
            // The file before this one also ends, when this one takes its place.
            Event::End { error: Some(error) } if !matches!(self.pending, Some(Pending { step: Step::Sent, .. })) => {
                return self.fail(error);
            }
            Event::Number { name, value } => self.measure(name, *value),
            Event::Flag { name, value } => self.flag(name, *value, now),
            _ => {}
        }
        Next::Nothing
    }

    /// Call it now and then: a jump that gives no sign of life is over.
    pub fn check(&mut self, now: Instant) -> Next {
        match self.pending {
            Some(Pending { kind: Kind::Seek, step: Step::Sent | Step::Taken, since }) if now - since > LOST => {
                self.settle(now)
            }
            _ => Next::Nothing,
        }
    }

    fn advance(&mut self, kind: Kind) {
        if let Some(pending) = &mut self.pending
            && pending.kind == kind
            && pending.step == Step::Taken
        {
            pending.step = Step::Underway;
        }
    }

    fn settle(&mut self, now: Instant) -> Next {
        let Some(pending) = self.pending.take() else {
            return Next::Nothing;
        };
        let took = now - pending.since;
        if pending.kind == Kind::Seek {
            self.jumps.push(took.as_millis() as u64);
            return Next::Landed;
        }
        self.first_frame = took;
        match self.jump.take() {
            Some(to) => Next::Jump(to),
            None => Next::Opened,
        }
    }

    fn fail(&mut self, error: &str) -> Next {
        if !self.is_open {
            return Next::Nothing;
        }
        self.pending = None;
        self.is_open = false;
        Next::Failed(error.to_owned())
    }

    fn measure(&mut self, name: &str, value: Option<f64>) {
        match name {
            // Until the jump lands, mpv still says where it was.
            "time-pos" if self.pending.is_none() => self.position = value.unwrap_or(self.position),
            "duration" => self.duration = value.unwrap_or(0.0),
            "demuxer-cache-time" => self.buffered = value.unwrap_or(0.0),
            "speed" => self.rate = value.unwrap_or(1.0),
            "dwidth" => self.width = value.unwrap_or(0.0),
            "dheight" => self.height = value.unwrap_or(0.0),
            "frame-drop-count" => self.dropped = value.unwrap_or(0.0),
            _ => {}
        }
    }

    fn flag(&mut self, name: &str, value: bool, now: Instant) {
        match name {
            "pause" => self.is_paused = value,
            "core-idle" => self.is_idle = value,
            "eof-reached" => self.is_over = value && self.pending.is_none(),
            "paused-for-cache" => {
                if value && !self.is_starved && self.pending.is_none() {
                    self.stalls += 1;
                    self.stalled_since = Some(now);
                } else if !value && let Some(since) = self.stalled_since.take() {
                    self.stalled += now - since;
                }
                self.is_starved = value;
            }
            _ => {}
        }
    }

    /// Everything mpv reports on, asked for now. It only says what changes, and a file as long, as wide or as paused as
    /// the one before it has nothing to say.
    pub fn catch_up(&mut self, number: impl Fn(&str) -> Option<f64>, flag: impl Fn(&str) -> bool, now: Instant) {
        for name in NUMBERS {
            self.measure(name, number(name));
        }
        for name in FLAGS {
            self.flag(name, flag(name), now);
        }
    }

    /// Where the film is, straight from mpv: right after a jump the last thing it reported is older than that.
    pub fn stand(&mut self, position: Option<f64>) {
        self.position = position.unwrap_or(self.position);
    }

    pub fn state(&self) -> Report {
        let state = if !self.is_open {
            "idle"
        } else if self.pending.is_some() || self.is_starved {
            "buffering"
        } else if self.is_over {
            "ended"
        } else {
            "ready"
        };
        Report::State {
            state,
            position: self.position,
            duration: self.duration,
            buffered: self.buffered.max(self.position),
            play_when_ready: !self.is_paused,
            playing: state == "ready" && !self.is_paused && !self.is_idle,
            rate: self.rate,
            width: self.width as u32,
            height: self.height as u32,
            dropped: self.dropped as u32,
        }
    }

    pub fn metrics(&self, reason: &'static str, video_decoder: String, audio_decoder: String) -> Report {
        Report::Metrics {
            reason,
            first_frame_ms: self.first_frame.as_millis() as u64,
            stalls: self.stalls,
            stall_ms: self.stalled.as_millis() as u64,
            dropped_frames: self.dropped as u32,
            seek_ms: self.jumps.clone(),
            video_decoder,
            audio_decoder,
            bandwidth_bps: 0,
            java_heap_mb: 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn taken(number: u64) -> Event {
        Event::Reply { number, error: None }
    }

    fn at(seconds: f64) -> Event {
        Event::Number { name: "time-pos", value: Some(seconds) }
    }

    fn told(session: &Session) -> (&'static str, f64) {
        match session.state() {
            Report::State { state, position, .. } => (state, position),
            _ => unreachable!(),
        }
    }

    #[test]
    fn a_film_just_like_the_one_before_has_its_size_too() {
        let now = Instant::now();
        let mut session = opened();
        for (name, value) in [("dwidth", 3840.0), ("dheight", 1600.0), ("duration", 90.0)] {
            session.hear(&Event::Number { name, value: Some(value) }, now);
        }
        session.load(2, 0.0, now);
        session.hear(&taken(2), now);
        session.hear(&Event::Start, now);
        assert_eq!(session.hear(&Event::Restart, now), Next::Opened);
        let number = |name: &str| match name {
            "dwidth" => Some(3840.0),
            "dheight" => Some(1600.0),
            "duration" => Some(90.0),
            _ => None,
        };
        session.catch_up(number, |name| name == "pause", now);
        let Report::State { width, height, duration, play_when_ready, .. } = session.state() else { unreachable!() };
        assert_eq!((width, height, duration, play_when_ready), (3840, 1600, 90.0, false));
    }

    fn opened() -> Session {
        let now = Instant::now();
        let mut session = Session::default();
        session.load(1, 0.0, now);
        for event in [taken(1), Event::Start] {
            assert_eq!(session.hear(&event, now), Next::Nothing);
        }
        assert_eq!(session.hear(&Event::Restart, now), Next::Opened);
        session
    }

    #[test]
    fn a_file_is_ready_with_its_own_first_picture() {
        let now = Instant::now();
        let mut session = opened();
        session.load(2, 30.0, now);
        // Left over from the one before.
        session.hear(&Event::Restart, now);
        session.hear(&at(99.0), now);
        session.hear(&Event::End { error: None }, now);
        assert_eq!(told(&session), ("buffering", 30.0));
        session.hear(&taken(2), now);
        session.hear(&Event::Restart, now);
        assert_eq!(told(&session), ("buffering", 30.0));
        session.hear(&Event::Start, now);
        assert_eq!(session.hear(&Event::Restart, now), Next::Opened);
        assert_eq!(told(&session), ("ready", 30.0));
    }

    #[test]
    fn two_jumps_in_a_row_end_with_the_second() {
        let now = Instant::now();
        let mut session = opened();
        assert!(session.seek(2, 100.0, now));
        session.hear(&taken(2), now);
        session.hear(&Event::Seek, now);
        assert!(session.seek(3, 200.0, now));
        // The first one lands when the second is already on its way.
        assert_eq!(session.hear(&Event::Restart, now), Next::Nothing);
        session.hear(&at(100.0), now);
        assert_eq!(told(&session), ("buffering", 200.0));
        session.hear(&taken(3), now);
        assert_eq!(session.hear(&Event::Restart, now), Next::Nothing);
        session.hear(&Event::Seek, now);
        assert_eq!(session.hear(&Event::Restart, now), Next::Landed);
        session.stand(Some(200.02));
        assert_eq!(told(&session), ("ready", 200.02));
    }

    #[test]
    fn a_jump_asked_for_while_opening_waits_for_the_file() {
        let now = Instant::now();
        let mut session = Session::default();
        session.load(1, 0.0, now);
        session.hear(&taken(1), now);
        assert!(!session.seek(2, 50.0, now));
        session.hear(&Event::Start, now);
        assert_eq!(session.hear(&Event::Restart, now), Next::Jump(50.0));
    }

    #[test]
    fn it_ends_and_can_start_again() {
        let now = Instant::now();
        let mut session = opened();
        session.hear(&Event::Flag { name: "eof-reached", value: true }, now);
        assert_eq!(told(&session).0, "ended");
        assert!(session.seek(2, 0.0, now));
        assert_eq!(told(&session), ("buffering", 0.0));
    }

    #[test]
    fn a_file_that_cannot_be_played_says_so_once() {
        let now = Instant::now();
        let mut session = Session::default();
        session.load(1, 0.0, now);
        session.hear(&taken(1), now);
        session.hear(&Event::Start, now);
        let end = Event::End { error: Some("unrecognized file format".into()) };
        assert_eq!(session.hear(&end, now), Next::Failed("unrecognized file format".into()));
        assert_eq!(session.hear(&end, now), Next::Nothing);
    }

    #[test]
    fn a_jump_that_goes_nowhere_does_not_hang() {
        let now = Instant::now();
        let mut session = opened();
        session.seek(2, 10.0, now);
        session.hear(&taken(2), now);
        assert_eq!(session.check(now + Duration::from_secs(2)), Next::Nothing);
        assert_eq!(session.check(now + Duration::from_secs(9)), Next::Landed);
    }

    #[test]
    fn it_is_told_as_the_page_reads_it() {
        let told = serde_json::to_value(opened().state()).unwrap();
        for name in ["type", "state", "playWhenReady", "buffered", "dropped", "rate"] {
            assert!(told.get(name).is_some(), "{name}: {told}");
        }
        assert_eq!(told["type"], "state");
    }
}
