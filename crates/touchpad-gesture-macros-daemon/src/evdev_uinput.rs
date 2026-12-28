// SPDX-License-Identifier: GPL-3.0-or-later

//! Linux evdev and uinput wrappers over libc ioctls.

use std::collections::HashSet;
use std::ffi::CString;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::mem;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::io::{AsRawFd, FromRawFd, RawFd};
use std::path::PathBuf;

use crate::keycodes::{
    build_virtual_keys, EV_KEY, EV_REL, EV_SYN, REL_HWHEEL, REL_WHEEL, REL_X, REL_Y, SYN_REPORT,
};

// Linux ioctl direction bits.
#[cfg(any(
    target_arch = "x86_64",
    target_arch = "aarch64",
    target_arch = "riscv64",
    target_arch = "arm",
    target_arch = "x86"
))]
const fn ioc(dir: u64, ty: u8, nr: u8, size: usize) -> libc::c_ulong {
    ((dir << 30) | ((ty as u64) << 8) | (nr as u64) | ((size as u64) << 16)) as libc::c_ulong
}

#[cfg(any(
    target_arch = "x86_64",
    target_arch = "aarch64",
    target_arch = "riscv64",
    target_arch = "arm",
    target_arch = "x86"
))]
const IOC_NONE: u64 = 0;
const IOC_WRITE: u64 = 1;
const IOC_READ: u64 = 2;

const fn io(ty: u8, nr: u8) -> libc::c_ulong {
    ioc(IOC_NONE, ty, nr, 0)
}
const fn iow<T>(ty: u8, nr: u8) -> libc::c_ulong {
    ioc(IOC_WRITE, ty, nr, mem::size_of::<T>())
}
const fn ior<T>(ty: u8, nr: u8) -> libc::c_ulong {
    ioc(IOC_READ, ty, nr, mem::size_of::<T>())
}

const fn eviocgname(len: usize) -> libc::c_ulong {
    ioc(IOC_READ, b'E', 0x06, len)
}
const fn eviocgbit(ev: u16, len: usize) -> libc::c_ulong {
    ioc(IOC_READ, b'E', 0x20 + ev as u8, len)
}
const fn eviocgabs(abs: u16) -> libc::c_ulong {
    ior::<InputAbsInfo>(b'E', 0x40 + abs as u8)
}
const EVIOCGRAB: libc::c_ulong = iow::<libc::c_int>(b'E', 0x90);

const UI_DEV_CREATE: libc::c_ulong = io(b'U', 1);
const UI_DEV_DESTROY: libc::c_ulong = io(b'U', 2);
const UI_DEV_SETUP: libc::c_ulong = iow::<UinputSetup>(b'U', 3);
const UI_SET_EVBIT: libc::c_ulong = iow::<libc::c_int>(b'U', 100);
const UI_SET_KEYBIT: libc::c_ulong = iow::<libc::c_int>(b'U', 101);
const UI_SET_RELBIT: libc::c_ulong = iow::<libc::c_int>(b'U', 102);

const BUS_VIRTUAL: u16 = 0x06;
const UINPUT_MAX_NAME_SIZE: usize = 80;

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct InputId {
    pub bustype: u16,
    pub vendor: u16,
    pub product: u16,
    pub version: u16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct InputAbsInfo {
    pub value: i32,
    pub minimum: i32,
    pub maximum: i32,
    pub fuzz: i32,
    pub flat: i32,
    pub resolution: i32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct InputEvent {
    pub time: libc::timeval,
    pub kind: u16,
    pub code: u16,
    pub value: i32,
}

impl InputEvent {
    pub fn new(kind: u16, code: u16, value: i32) -> Self {
        Self {
            time: libc::timeval {
                tv_sec: 0,
                tv_usec: 0,
            },
            kind,
            code,
            value,
        }
    }
}

#[repr(C)]
struct UinputSetup {
    id: InputId,
    name: [u8; UINPUT_MAX_NAME_SIZE],
    ff_effects_max: u32,
}

fn bit_is_set(bytes: &[u8], bit: u16) -> bool {
    let idx = (bit as usize) / 8;
    let shift = (bit as usize) % 8;
    bytes.get(idx).is_some_and(|b| (b & (1 << shift)) != 0)
}

/// Lists readable `/dev/input/event*` device paths sorted numerically.
pub fn list_event_devices() -> io::Result<Vec<String>> {
    let mut found = Vec::new();
    for entry in fs::read_dir("/dev/input")? {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let fname = entry.file_name();
        let Some(name_str) = fname.to_str() else {
            continue;
        };
        if !name_str.starts_with("event") {
            continue;
        }
        let path: PathBuf = entry.path();
        if let Ok(cpath) = CString::new(path.as_os_str().as_bytes()) {
            let rc = unsafe { libc::access(cpath.as_ptr(), libc::R_OK) };
            if rc == 0 {
                if let Some(pstr) = path.to_str() {
                    found.push(pstr.to_string());
                }
            }
        }
    }
    found.sort();
    Ok(found)
}

/// Open Linux evdev input device.
pub struct EvdevDevice {
    file: File,
    pub path: String,
    pub name: String,
}

impl EvdevDevice {
    pub fn open(path: &str) -> io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(path)?;
        let fd = file.as_raw_fd();
        let mut buf = [0u8; 256];
        let name = unsafe {
            let rc = libc::ioctl(fd, eviocgname(buf.len()), buf.as_mut_ptr());
            if rc > 0 {
                let end = buf[..rc as usize]
                    .iter()
                    .position(|&b| b == 0)
                    .unwrap_or(rc as usize);
                String::from_utf8_lossy(&buf[..end]).into_owned()
            } else {
                String::new()
            }
        };
        Ok(Self {
            file,
            path: path.to_string(),
            name,
        })
    }

    pub fn raw_fd(&self) -> RawFd {
        self.file.as_raw_fd()
    }

    pub fn key_bits(&self) -> HashSet<u16> {
        let mut bytes = [0u8; (0x300 / 8) + 1];
        let rc = unsafe {
            libc::ioctl(
                self.file.as_raw_fd(),
                eviocgbit(EV_KEY, bytes.len()),
                bytes.as_mut_ptr(),
            )
        };
        let mut out = HashSet::new();
        if rc >= 0 {
            for code in 0..0x2ff_u16 {
                if bit_is_set(&bytes, code) {
                    out.insert(code);
                }
            }
        }
        out
    }

    pub fn abs_info(&self, code: u16) -> Option<InputAbsInfo> {
        let mut abs_bits = [0u8; 16];
        let rc_bits = unsafe {
            libc::ioctl(
                self.file.as_raw_fd(),
                eviocgbit(3, abs_bits.len()),
                abs_bits.as_mut_ptr(),
            )
        };
        if rc_bits < 0 || !bit_is_set(&abs_bits, code) {
            return None;
        }
        let mut info = InputAbsInfo::default();
        let rc = unsafe {
            libc::ioctl(
                self.file.as_raw_fd(),
                eviocgabs(code),
                &mut info as *mut InputAbsInfo,
            )
        };
        if rc >= 0 {
            Some(info)
        } else {
            None
        }
    }

    pub fn set_grab(&self, grab: bool) -> io::Result<()> {
        let flag: libc::c_int = if grab { 1 } else { 0 };
        let rc = unsafe { libc::ioctl(self.file.as_raw_fd(), EVIOCGRAB, flag) };
        if rc < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    /// Reads all currently queued input events without blocking.
    pub fn read_events(&mut self) -> io::Result<Vec<InputEvent>> {
        let ev_size = mem::size_of::<InputEvent>();
        let mut raw = [0u8; 64 * mem::size_of::<InputEvent>()];
        let mut events = Vec::new();
        loop {
            let n = unsafe {
                libc::read(
                    self.file.as_raw_fd(),
                    raw.as_mut_ptr() as *mut libc::c_void,
                    raw.len(),
                )
            };
            if n < 0 {
                let err = io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::EAGAIN) {
                    break;
                }
                return Err(err);
            }
            if n == 0 {
                break;
            }
            let count = (n as usize) / ev_size;
            for i in 0..count {
                let ev = unsafe {
                    let ptr = raw.as_ptr().add(i * ev_size) as *const InputEvent;
                    std::ptr::read_unaligned(ptr)
                };
                events.push(ev);
            }
            if (n as usize) < raw.len() {
                break;
            }
        }
        Ok(events)
    }
}

/// Virtual keyboard + mouse device backed by `/dev/uinput`.
pub struct UinputDevice {
    file: File,
}

impl UinputDevice {
    pub fn create(name: &str) -> io::Result<Self> {
        let cpath = CString::new("/dev/uinput").unwrap();
        let fd = unsafe {
            libc::open(
                cpath.as_ptr(),
                libc::O_WRONLY | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_fd(fd) };

        let rc = unsafe { libc::ioctl(fd, UI_SET_EVBIT, EV_KEY as libc::c_int) };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }
        let rc = unsafe { libc::ioctl(fd, UI_SET_EVBIT, EV_REL as libc::c_int) };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }
        let rc = unsafe { libc::ioctl(fd, UI_SET_EVBIT, EV_SYN as libc::c_int) };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }

        for code in build_virtual_keys() {
            let rc = unsafe { libc::ioctl(fd, UI_SET_KEYBIT, code as libc::c_int) };
            if rc < 0 {
                return Err(io::Error::last_os_error());
            }
        }

        for rel in [REL_X, REL_Y, REL_WHEEL, REL_HWHEEL] {
            let rc = unsafe { libc::ioctl(fd, UI_SET_RELBIT, rel as libc::c_int) };
            if rc < 0 {
                return Err(io::Error::last_os_error());
            }
        }

        let mut name_bytes = [0u8; UINPUT_MAX_NAME_SIZE];
        let src = name.as_bytes();
        let copy_len = src.len().min(UINPUT_MAX_NAME_SIZE - 1);
        name_bytes[..copy_len].copy_from_slice(&src[..copy_len]);

        let setup = UinputSetup {
            id: InputId {
                bustype: BUS_VIRTUAL,
                vendor: 0x1234,
                product: 0x5678,
                version: 1,
            },
            name: name_bytes,
            ff_effects_max: 0,
        };
        let rc = unsafe { libc::ioctl(fd, UI_DEV_SETUP, &setup as *const UinputSetup) };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }
        let rc = unsafe { libc::ioctl(fd, UI_DEV_CREATE) };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }

        Ok(Self { file })
    }

    pub fn write_event(&mut self, kind: u16, code: u16, value: i32) -> io::Result<()> {
        let ev = InputEvent::new(kind, code, value);
        let bytes = unsafe {
            std::slice::from_raw_parts(
                &ev as *const InputEvent as *const u8,
                mem::size_of::<InputEvent>(),
            )
        };
        let written = unsafe {
            libc::write(
                self.file.as_raw_fd(),
                bytes.as_ptr() as *const libc::c_void,
                bytes.len(),
            )
        };
        if written < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub fn syn(&mut self) -> io::Result<()> {
        self.write_event(EV_SYN, SYN_REPORT, 0)
    }
}

impl Drop for UinputDevice {
    fn drop(&mut self) {
        unsafe {
            libc::ioctl(self.file.as_raw_fd(), UI_DEV_DESTROY);
        }
    }
}
