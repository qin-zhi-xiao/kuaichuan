//! A second launch notifies the existing instance in this Windows session.
//! Only an event crosses the process boundary; no pairing codes or URLs.
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::ptr;

#[link(name = "kernel32")]
extern "system" {
    fn CreateEventW(attrs: *mut std::ffi::c_void, manual: i32, initial: i32, name: *const u16) -> RawHandle;
    fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> RawHandle;
    fn SetEvent(event: RawHandle) -> i32;
    fn WaitForSingleObject(event: RawHandle, timeout: u32) -> u32;
}

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: RawHandle, text: *const u16, title: *const u16, flags: u32) -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn alert(text: &str) {
    unsafe { MessageBoxW(ptr::null_mut(), wide(text).as_ptr(), wide("快传").as_ptr(), 0x00050030); }
}

fn name(port: u16) -> Vec<u16> {
    format!("Local\\Kuaichuan.OpenConsole.{port}\0").encode_utf16().collect()
}

fn create(port: u16) -> Option<OwnedHandle> {
    let raw = unsafe { CreateEventW(ptr::null_mut(), 0, 0, name(port).as_ptr()) };
    (!raw.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub fn request(port: u16) -> bool {
    const EVENT_MODIFY_STATE: u32 = 2;
    let raw = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name(port).as_ptr()) };
    if raw.is_null() { return false; }
    let event = unsafe { OwnedHandle::from_raw_handle(raw) };
    unsafe { SetEvent(event.as_raw_handle()) != 0 }
}

pub fn listen(port: u16, reopen: impl Fn() + Send + 'static) {
    let Some(event) = create(port) else {
        super::klog("控制台唤起通知初始化失败");
        return;
    };
    std::thread::spawn(move || {
        while unsafe { WaitForSingleObject(event.as_raw_handle(), u32::MAX) } == 0 {
            reopen();
        }
    });
}

#[test]
fn duplicate_launch_notifies_only_a_live_listener() {
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let event = create(port).unwrap();
    assert!(request(port));
    assert_eq!(unsafe { WaitForSingleObject(event.as_raw_handle(), 500) }, 0);
    assert_eq!(unsafe { WaitForSingleObject(event.as_raw_handle(), 0) }, 258);
    drop(event);
    assert!(!request(port));
}
