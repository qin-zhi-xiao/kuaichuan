//! A second launch notifies the existing instance in this Windows session.
//! Only an event crosses the process boundary; no pairing codes or URLs.
use std::io::Write;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::PathBuf;
use std::time::Duration;
use std::ptr;

#[link(name = "kernel32")]
extern "system" {
    fn CreateEventW(attrs: *mut std::ffi::c_void, manual: i32, initial: i32, name: *const u16) -> RawHandle;
    fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> RawHandle;
    fn SetEvent(event: RawHandle) -> i32;
    fn WaitForSingleObject(event: RawHandle, timeout: u32) -> u32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> RawHandle;
    fn QueryFullProcessImageNameW(process: RawHandle, flags: u32, path: *mut u16, len: *mut u32) -> i32;
}

#[link(name = "iphlpapi")]
extern "system" {
    fn GetExtendedTcpTable(data: *mut std::ffi::c_void, bytes: *mut u32, order: i32,
                           family: u32, class: u32, reserved: u32) -> u32;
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

// MIB_TCPTABLE_OWNER_PID: count followed by rows of six DWORDs.
fn listener_pid(table: &[u32], port: u16) -> Option<u32> {
    let (&count, rows) = table.split_first()?;
    let mut hits = rows.chunks_exact(6).take(count as usize).filter(|r| {
        let address = r[1].to_ne_bytes();
        (address == [0; 4] || address == [127, 0, 0, 1]) && u16::from_be(r[2] as u16) == port
    });
    let pid = hits.next()?[5];
    hits.next().is_none().then_some(pid)
}

fn listener_image(port: u16) -> Option<PathBuf> {
    const AF_INET: u32 = 2;
    const TCP_TABLE_OWNER_PID_LISTENER: u32 = 3;
    let mut table = vec![0u32; 1024];
    for _ in 0..3 {
        let mut size = (table.len() * 4) as u32;
        let status = unsafe {
            GetExtendedTcpTable(table.as_mut_ptr().cast(), &mut size, 0, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0)
        };
        if status == 122 {
            table.resize((size as usize + 3) / 4, 0);
            continue;
        }
        if status != 0 { return None; }
        let pid = listener_pid(&table, port)?;
        let raw = unsafe { OpenProcess(0x1000, 0, pid) }; // PROCESS_QUERY_LIMITED_INFORMATION
        if raw.is_null() { return None; }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut buf = vec![0u16; 32768];
        let mut len = buf.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buf.as_mut_ptr(), &mut len) } == 0 {
            return None;
        }
        return Some(PathBuf::from(String::from_utf16(&buf[..len as usize]).ok()?));
    }
    None
}

// RC.2 and earlier have no reopen event. Never send a token to an unknown
// listener. Verify the running binary, the local device identity and /ping.
fn same_device(cfg: &super::Config, image: &std::path::Path) -> bool {
    if !image.file_name().is_some_and(|f| f.eq_ignore_ascii_case("kuaichuan.exe")) {
        return false;
    }
    let Some(dir) = image.parent() else { return false };
    let Some(secret) = super::read_trim(&super::exe_dir().join(".device-secret")) else { return false };
    secret.len() >= 16
        && super::read_trim(&dir.join(".device-secret")).as_ref() == Some(&secret)
        && super::read_trim(&dir.join(".device-code")).as_ref() == Some(&cfg.device_code)
        && cfg.token == cfg.device_code && cfg.token.len() == 6
        && cfg.token.bytes().all(|b| b.is_ascii_digit())
}

pub fn legacy(cfg: &super::Config) -> bool {
    let Some(image) = listener_image(cfg.port) else { return false };
    if !same_device(cfg, &image) { return false; }
    let timeout = Duration::from_secs(2);
    let addr = ([127, 0, 0, 1], cfg.port).into();
    let Ok(mut socket) = std::net::TcpStream::connect_timeout(&addr, timeout) else { return false };
    if socket.set_read_timeout(Some(timeout)).is_err()
        || socket.set_write_timeout(Some(timeout)).is_err()
        || socket.write_all(b"GET /ping HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").is_err()
    { return false; }
    let Ok(reply) = super::read_local_response(&mut socket) else { return false };
    if !reply.starts_with("HTTP/1.1 200 ") || super::json_str(&reply, "app").as_deref() != Some("kuaichuan")
        || listener_image(cfg.port).as_ref() != Some(&image)
    { return false; }
    true
}

#[test]
fn matches_only_unique_local_listener_in_network_byte_order() {
    let mut table = [1, 2, 0, 8765u16.to_be() as u32, 0, 0, 123];
    assert_eq!(listener_pid(&table, 8765), Some(123));
    assert_eq!(listener_pid(&table, 8766), None);
    table[2] = u32::from_ne_bytes([192, 168, 1, 2]);
    assert_eq!(listener_pid(&table, 8765), None);
    table[2] = u32::from_ne_bytes([127, 0, 0, 1]);
    let mut dup = table.to_vec();
    dup.extend_from_slice(&table[1..]);
    dup[0] = 2;
    assert_eq!(listener_pid(&dup, 8765), None);
}

#[test]
fn resolves_current_test_listener_without_launching_a_browser() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    assert_eq!(listener_image(port).unwrap(), std::env::current_exe().unwrap());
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
