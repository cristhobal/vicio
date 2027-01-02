//! libmpv, loaded from the DLL that ships next to the app. Only what the player uses, and never waiting for it: every
//! command and property goes through mpv's asynchronous calls, so the window's thread can't stall on a slow disk.

use std::{
    ffi::{CStr, CString, c_char, c_int, c_void},
    path::Path,
    ptr,
};

use libloading::{Library, Symbol};

type Handle = *mut c_void;

const FORMAT_STRING: c_int = 1;
const FORMAT_FLAG: c_int = 3;
const FORMAT_DOUBLE: c_int = 5;

#[repr(C)]
struct RawEvent {
    id: c_int,
    error: c_int,
    reply: u64,
    data: *mut c_void,
}

#[repr(C)]
struct RawProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct RawEnd {
    reason: c_int,
    error: c_int,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// A command was taken (or refused): the number it was sent with.
    Reply { number: u64, error: Option<String> },
    Start,
    /// The file stopped. With an error, it couldn't be played.
    End { error: Option<String> },
    Seek,
    /// The first picture after opening a file or jumping within it.
    Restart,
    /// `None` while there is no value: no file, or not known yet.
    Number { name: &'static str, value: Option<f64> },
    Flag { name: &'static str, value: bool },
    Closed,
}

/// Functions of the DLL, taken out once. They live as long as `_library`.
struct Api {
    command: unsafe extern "C" fn(Handle, u64, *const *const c_char) -> c_int,
    set: unsafe extern "C" fn(Handle, u64, *const c_char, c_int, *mut c_void) -> c_int,
    get: unsafe extern "C" fn(Handle, *const c_char, c_int, *mut c_void) -> c_int,
    get_text: unsafe extern "C" fn(Handle, *const c_char) -> *mut c_char,
    free: unsafe extern "C" fn(*mut c_void),
    observe: unsafe extern "C" fn(Handle, u64, *const c_char, c_int) -> c_int,
    wait: unsafe extern "C" fn(Handle, f64) -> *mut RawEvent,
    error: unsafe extern "C" fn(c_int) -> *const c_char,
    destroy: unsafe extern "C" fn(Handle),
    _library: Library,
}

pub struct Mpv {
    api: Api,
    handle: Handle,
    numbers: &'static [&'static str],
    flags: &'static [&'static str],
}

// mpv's client functions may be called from any thread.
unsafe impl Send for Mpv {}
unsafe impl Sync for Mpv {}

fn text(value: &str) -> CString {
    CString::new(value.replace('\0', "")).unwrap_or_default()
}

impl Mpv {
    /// Starts mpv with those options, and reports on those properties.
    pub fn open(
        dll: &Path,
        options: &[(&str, String)],
        numbers: &'static [&'static str],
        flags: &'static [&'static str],
    ) -> Result<Self, String> {
        unsafe {
            let library = Library::new(dll).map_err(|error| format!("{}: {error}", dll.display()))?;
            macro_rules! take {
                ($name:literal) => {{
                    let symbol: Symbol<'_, _> = library.get($name).map_err(|error| error.to_string())?;
                    *symbol
                }};
            }
            let create: unsafe extern "C" fn() -> Handle = take!(b"mpv_create\0");
            let option: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int =
                take!(b"mpv_set_option_string\0");
            let initialize: unsafe extern "C" fn(Handle) -> c_int = take!(b"mpv_initialize\0");
            let api = Api {
                command: take!(b"mpv_command_async\0"),
                set: take!(b"mpv_set_property_async\0"),
                get: take!(b"mpv_get_property\0"),
                get_text: take!(b"mpv_get_property_string\0"),
                free: take!(b"mpv_free\0"),
                observe: take!(b"mpv_observe_property\0"),
                wait: take!(b"mpv_wait_event\0"),
                error: take!(b"mpv_error_string\0"),
                destroy: take!(b"mpv_terminate_destroy\0"),
                _library: library,
            };
            let handle = create();
            if handle.is_null() {
                return Err("mpv_create".into());
            }
            let mpv = Self { api, handle, numbers, flags };
            for (name, value) in options {
                let result = option(handle, text(name).as_ptr(), text(value).as_ptr());
                if result < 0 {
                    return Err(format!("{name}={value}: {}", mpv.reason(result)));
                }
            }
            let result = initialize(handle);
            if result < 0 {
                return Err(mpv.reason(result));
            }
            for (name, format) in numbers
                .iter()
                .map(|name| (name, FORMAT_DOUBLE))
                .chain(flags.iter().map(|name| (name, FORMAT_FLAG)))
            {
                (mpv.api.observe)(handle, 0, text(name).as_ptr(), format);
            }
            Ok(mpv)
        }
    }

    fn reason(&self, code: c_int) -> String {
        unsafe { CStr::from_ptr((self.api.error)(code)) }.to_string_lossy().into_owned()
    }

    /// `number` comes back in `Event::Reply` once mpv has taken it.
    pub fn command(&self, number: u64, words: &[&str]) {
        let words: Vec<CString> = words.iter().map(|word| text(word)).collect();
        let mut list: Vec<*const c_char> = words.iter().map(|word| word.as_ptr()).collect();
        list.push(ptr::null());
        // It copies what it is given before returning.
        unsafe { (self.api.command)(self.handle, number, list.as_ptr()) };
    }

    pub fn set(&self, name: &str, value: &str) {
        let value = text(value);
        let mut pointer = value.as_ptr();
        unsafe {
            (self.api.set)(self.handle, 0, text(name).as_ptr(), FORMAT_STRING, (&raw mut pointer).cast());
        }
    }

    pub fn number(&self, name: &str) -> Option<f64> {
        let mut value = 0f64;
        let result = unsafe { (self.api.get)(self.handle, text(name).as_ptr(), FORMAT_DOUBLE, (&raw mut value).cast()) };
        (result >= 0).then_some(value)
    }

    pub fn text(&self, name: &str) -> Option<String> {
        unsafe {
            let found = (self.api.get_text)(self.handle, text(name).as_ptr());
            if found.is_null() {
                return None;
            }
            let value = CStr::from_ptr(found).to_string_lossy().into_owned();
            (self.api.free)(found.cast());
            Some(value)
        }
    }

    /// The next thing that happened, or nothing in those seconds. Only one thread may call it.
    pub fn wait(&self, seconds: f64) -> Option<Event> {
        let event = unsafe { &*(self.api.wait)(self.handle, seconds) };
        let error = (event.error < 0).then(|| self.reason(event.error));
        match event.id {
            1 => Some(Event::Closed),
            5 => Some(Event::Reply { number: event.reply, error }),
            6 => Some(Event::Start),
            7 => {
                let end = unsafe { &*event.data.cast::<RawEnd>() };
                Some(Event::End { error: (end.reason == 4).then(|| self.reason(end.error)) })
            }
            20 => Some(Event::Seek),
            21 => Some(Event::Restart),
            22 => self.changed(unsafe { &*event.data.cast::<RawProperty>() }),
            _ => None,
        }
    }

    fn changed(&self, property: &RawProperty) -> Option<Event> {
        let name = unsafe { CStr::from_ptr(property.name) }.to_str().ok()?;
        if let Some(name) = self.numbers.iter().find(|known| **known == name) {
            let value = (property.format == FORMAT_DOUBLE).then(|| unsafe { *property.data.cast::<f64>() });
            return Some(Event::Number { name, value });
        }
        let name = self.flags.iter().find(|known| **known == name)?;
        let value = property.format == FORMAT_FLAG && unsafe { *property.data.cast::<c_int>() } != 0;
        Some(Event::Flag { name, value })
    }
}

impl Drop for Mpv {
    fn drop(&mut self) {
        unsafe { (self.api.destroy)(self.handle) };
    }
}
