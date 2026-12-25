// hidecap.exe —— 让指定窗口「对录屏隐身」（Windows 10 2004+ / 11 原生支持）
// 用法：
//   hidecap.exe 拍摄提词器          把标题含该字的窗口设为「不出现在任何录屏/截图里」
//   hidecap.exe 拍摄提词器 off      恢复成正常可见
// 原理：SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE=0x11)
//      被设成 0x11 的窗口，人眼看着一切正常，但所有屏幕捕获 API（OBS 显示器采集、
//      DXGI/WGC 复制、Game Bar、截图工具、会议共享）都抓不到它，那块区域显示的是它背后的内容。

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::ptr;

type Hwnd = isize;

const WDA_NONE: u32 = 0x0000_0000;
const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(cb: extern "system" fn(Hwnd, isize) -> i32, lparam: isize) -> i32;
    fn GetWindowTextW(h: Hwnd, buf: *mut u16, max: i32) -> i32;
    fn IsWindowVisible(h: Hwnd) -> i32;
    fn SetWindowDisplayAffinity(h: Hwnd, affinity: u32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetLastError() -> u32;
}

struct Ctx {
    needle: String,
    affinity: u32,
    hit: usize,
    ok: usize,
    fail: usize,
    samples: Vec<String>,
}

extern "system" fn enum_cb(h: Hwnd, lparam: isize) -> i32 {
    let ctx = unsafe { &mut *(lparam as *mut Ctx) };
    unsafe {
        if IsWindowVisible(h) == 0 {
            return 1;
        }
        let mut buf = [0u16; 512];
        let n = GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32);
        if n <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..n as usize]);
        if !title.contains(&ctx.needle) {
            return 1;
        }
        ctx.hit += 1;
        if SetWindowDisplayAffinity(h, ctx.affinity) != 0 {
            ctx.ok += 1;
            ctx.samples.push(format!("  ✓ hwnd={:#x}  {}", h, title));
        } else {
            ctx.fail += 1;
            let err = GetLastError();
            ctx.samples.push(format!("  ✗ hwnd={:#x}  {}  (错误码 {})", h, title, err));
        }
    }
    1
}

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

fn main() {
    let mut args = std::env::args().skip(1);
    let needle = args.next().unwrap_or_else(|| "拍摄提词器".to_string());
    let mode = args.next().unwrap_or_else(|| "on".to_string());
    let affinity = match mode.to_ascii_lowercase().as_str() {
        "off" | "0" | "restore" | "恢复" => WDA_NONE,
        _ => WDA_EXCLUDEFROMCAPTURE,
    };
    let _ = wide(""); // keep helper referenced

    let mut ctx = Ctx { needle: needle.clone(), affinity, hit: 0, ok: 0, fail: 0, samples: Vec::new() };
    unsafe {
        EnumWindows(enum_cb, &mut ctx as *mut Ctx as isize);
    }

    let act = if affinity == WDA_NONE { "恢复可见" } else { "设为录屏隐身" };
    println!("动作: {}    匹配标题: 「{}」", act, needle);
    if ctx.hit == 0 {
        println!("没找到标题含「{}」的可见窗口。请确认提词器已打开，标题没变。", needle);
        std::process::exit(2);
    }
    for s in &ctx.samples {
        println!("{}", s);
    }
    println!("结果: 命中 {} 个，成功 {} 个，失败 {} 个", ctx.hit, ctx.ok, ctx.fail);
    if ctx.fail > 0 {
        println!("提示: 失败通常是系统版本低于 Windows 10 2004，或该窗口属于更高权限的进程。");
    }
    let _ = ptr::null::<u8>();
}
