// 按 PID 最小化顶层窗口（带诊断）：minwin.exe <pid> [pid...]
use std::collections::HashSet;

type Hwnd = isize;

const SW_MINIMIZE: i32 = 6;
const SW_SHOWMINIMIZED: i32 = 2;
const SW_FORCEMINIMIZE: i32 = 11;
const GW_OWNER: u32 = 4;

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(cb: extern "system" fn(Hwnd, isize) -> i32, p: isize) -> i32;
    fn GetWindowThreadProcessId(h: Hwnd, pid: *mut u32) -> u32;
    fn ShowWindow(h: Hwnd, cmd: i32) -> i32;
    fn IsWindowVisible(h: Hwnd) -> i32;
    fn IsIconic(h: Hwnd) -> i32;
    fn GetWindow(h: Hwnd, cmd: u32) -> Hwnd;
    fn GetWindowTextW(h: Hwnd, buf: *mut u16, n: i32) -> i32;
    fn SendMessageW(h: Hwnd, m: u32, w: usize, l: isize) -> isize;
    fn PostMessageW(h: Hwnd, m: u32, w: usize, l: isize) -> i32;
    fn ShowWindowAsync(h: Hwnd, cmd: i32) -> i32;
}

struct Ctx {
    targets: HashSet<u32>,
    hit: i32,
    ok: i32,
    lines: Vec<String>,
}

static mut CTX: Option<Ctx> = None;

extern "system" fn cb(h: Hwnd, _p: isize) -> i32 {
    unsafe {
        if IsWindowVisible(h) == 0 {
            return 1;
        }
        if GetWindow(h, GW_OWNER) != 0 {
            return 1; // 跳过 owned 窗口
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(h, &mut pid);
        let ctx = (&mut *std::ptr::addr_of_mut!(CTX)).as_mut().unwrap();
        if !ctx.targets.contains(&pid) {
            return 1;
        }
        let mut buf = [0u16; 256];
        let n = GetWindowTextW(h, buf.as_mut_ptr(), 255);
        let title = String::from_utf16_lossy(&buf[..n.max(0) as usize]);

        let before = IsIconic(h);
        let ret = ShowWindow(h, SW_MINIMIZE);
        let mut step = format!("ShowWindow={}", ret);
        if IsIconic(h) == 0 {
            // Chromium/Electron 窗口往往不吃 ShowWindow，改用系统命令
            SendMessageW(h, 0x0112, 0xF020, 0); // WM_SYSCOMMAND / SC_MINIMIZE
            step.push_str(&format!(" syscmd->{}", IsIconic(h)));
        }
        if IsIconic(h) == 0 {
            PostMessageW(h, 0x0112, 0xF020, 0);
            step.push_str(&format!(" post->{}", IsIconic(h)));
        }
        if IsIconic(h) == 0 {
            ShowWindowAsync(h, SW_MINIMIZE);
            step.push_str(&format!(" async->{}", IsIconic(h)));
        }
        ctx.hit += 1;
        if IsIconic(h) != 0 {
            ctx.ok += 1;
        }
        ctx.lines.push(format!(
            "  pid={} h={:#x} 「{}」 之前iconic={} {} 最终iconic={}",
            pid, h, title, before, step, IsIconic(h)
        ));
        1
    }
}

fn main() {
    let pids: HashSet<u32> = std::env::args()
        .skip(1)
        .filter_map(|a| a.parse::<u32>().ok())
        .collect();
    if pids.is_empty() {
        println!("用法: minwin.exe <pid> [pid...]");
        return;
    }
    unsafe {
        CTX = Some(Ctx {
            targets: pids,
            hit: 0,
            ok: 0,
            lines: Vec::new(),
        });
        EnumWindows(cb, 0);
        let ctx = (&mut *std::ptr::addr_of_mut!(CTX)).as_mut().unwrap();
        for l in &ctx.lines {
            println!("{}", l);
        }
        println!("匹配窗口 {} 个，成功最小化 {} 个", ctx.hit, ctx.ok);
    }
}
