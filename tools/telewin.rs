// telewin.exe —— 原生提词器窗口
// 特点：常驻置顶 + 对录屏隐身（WDA_EXCLUDEFROMCAPTURE，自己创建的窗口才有权限）
// 用法：telewin.exe [提词稿文件路径]
// 快捷键：空格 播放/暂停   ← → 上/下段   ↑ ↓ 调字号   Esc 退出   鼠标左键拖动窗口

#![windows_subsystem = "windows"]

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::ptr;
use std::time::Instant;

type Hwnd = isize;
type Hdc = isize;
type Hfont = isize;
type Hbrush = isize;
type Hinstance = isize;

const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;
const WS_POPUP: u32 = 0x8000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_EX_TOPMOST: u32 = 0x0000_0008;
const WM_DESTROY: u32 = 0x0002;
const WM_PAINT: u32 = 0x000F;
const WM_TIMER: u32 = 0x0113;
const WM_KEYDOWN: u32 = 0x0100;
const WM_LBUTTONDOWN: u32 = 0x0201;
const WM_LBUTTONUP: u32 = 0x0202;
const WM_MOUSEMOVE: u32 = 0x0200;
const WM_MOUSEWHEEL: u32 = 0x020A;
const WM_NCLBUTTONDOWN: u32 = 0x00A1;
const SWP_NOSIZE: u32 = 0x0001;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const WM_GETMINMAXINFO: u32 = 0x0024;
const WM_ERASEBKGND: u32 = 0x0014;
const HTCAPTION: usize = 2;
const SW_SHOW: i32 = 5;
const SM_CXSCREEN: i32 = 0;
const SM_CYSCREEN: i32 = 1;
const DT_WORDBREAK: u32 = 0x0010;
const DT_CALCRECT: u32 = 0x0400;
const DT_NOPREFIX: u32 = 0x0800;
const TRANSPARENT: i32 = 1;

const VK_SPACE: usize = 0x20;
const VK_LEFT: usize = 0x25;
const VK_UP: usize = 0x26;
const VK_RIGHT: usize = 0x27;
const VK_DOWN: usize = 0x28;
const VK_ESCAPE: usize = 0x1B;

#[repr(C)]
#[derive(Clone, Copy)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}
#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}
#[repr(C)]
struct PaintStruct {
    hdc: Hdc,
    f_erase: i32,
    rc_paint: Rect,
    f_restore: i32,
    f_inc_update: i32,
    reserved: [u8; 32],
}
#[repr(C)]
struct Msg {
    hwnd: Hwnd,
    message: u32,
    w_param: usize,
    l_param: isize,
    time: u32,
    pt_x: i32,
    pt_y: i32,
}
#[repr(C)]
struct WndClassW {
    style: u32,
    lpfn_wnd_proc: usize,
    cb_cls_extra: i32,
    cb_wnd_extra: i32,
    h_instance: Hinstance,
    h_icon: isize,
    h_cursor: isize,
    hbr_background: isize,
    lpsz_menu_name: *const u16,
    lpsz_class_name: *const u16,
}

#[link(name = "user32")]
extern "system" {
    fn RegisterClassW(wc: *const WndClassW) -> u16;
    fn CreateWindowExW(
        ex: u32, cls: *const u16, name: *const u16, style: u32,
        x: i32, y: i32, w: i32, h: i32,
        parent: Hwnd, menu: isize, inst: Hinstance, param: *mut u8,
    ) -> Hwnd;
    fn DefWindowProcW(h: Hwnd, m: u32, w: usize, l: isize) -> isize;
    fn ShowWindow(h: Hwnd, cmd: i32) -> i32;
    fn UpdateWindow(h: Hwnd) -> i32;
    fn GetMessageW(msg: *mut Msg, h: Hwnd, min: u32, max: u32) -> i32;
    fn TranslateMessage(msg: *const Msg) -> i32;
    fn DispatchMessageW(msg: *const Msg) -> isize;
    fn SetTimer(h: Hwnd, id: usize, ms: u32, cb: usize) -> usize;
    fn GetClientRect(h: Hwnd, r: *mut Rect) -> i32;
    fn InvalidateRect(h: Hwnd, r: *const Rect, erase: i32) -> i32;
    fn BeginPaint(h: Hwnd, ps: *mut PaintStruct) -> Hdc;
    fn EndPaint(h: Hwnd, ps: *const PaintStruct) -> i32;
    fn FillRect(hdc: Hdc, r: *const Rect, br: Hbrush) -> i32;
    fn DrawTextW(hdc: Hdc, s: *const u16, n: i32, r: *mut Rect, fmt: u32) -> i32;
    fn GetSystemMetrics(i: i32) -> i32;
    fn SendMessageW(h: Hwnd, m: u32, w: usize, l: isize) -> isize;
    fn SetWindowDisplayAffinity(h: Hwnd, a: u32) -> i32;
    fn GetWindowDisplayAffinity(h: Hwnd, a: *mut u32) -> i32;
    fn SetProcessDPIAware() -> i32;
    fn ReleaseCapture() -> i32;
    fn MessageBoxW(h: Hwnd, text: *const u16, cap: *const u16, flags: u32) -> i32;
    fn PostQuitMessage(code: i32);
    fn DestroyWindow(h: Hwnd) -> i32;
    fn SetCapture(h: Hwnd) -> Hwnd;
    fn GetCursorPos(p: *mut Point) -> i32;
    fn GetWindowRect(h: Hwnd, r: *mut Rect) -> i32;
    fn SetWindowPos(h: Hwnd, after: Hwnd, x: i32, y: i32, w: i32, hh: i32, flags: u32) -> i32;
    fn GetDC(h: Hwnd) -> Hdc;
    fn ReleaseDC(h: Hwnd, hdc: Hdc) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> Hinstance;
}
#[link(name = "gdi32")]
extern "system" {
    fn CreateSolidBrush(c: u32) -> Hbrush;
    fn DeleteObject(o: isize) -> i32;
    fn CreateFontW(
        h: i32, w: i32, esc: i32, orient: i32, weight: i32,
        italic: u32, under: u32, strike: u32, charset: u32,
        outp: u32, clipp: u32, quality: u32, pitch: u32, face: *const u16,
    ) -> Hfont;
    fn SelectObject(hdc: Hdc, o: isize) -> isize;
    fn SetBkMode(hdc: Hdc, mode: i32) -> i32;
    fn SetTextColor(hdc: Hdc, c: u32) -> u32;
}

// ---------- 数据 ----------
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Op,
    Body,
    Warn,
}
struct Item {
    kind: Kind,
    utf16: Vec<u16>,
}
struct Seg {
    name: String,
    time: String,
    items: Vec<Item>,
}

struct State {
    segs: Vec<Seg>,
    cur: usize,
    playing: bool,
    speed: f32,
    body_px: i32,
    scroll: f32,
    max_scroll: f32,
    dbg_done: bool,
    drag: bool,
    drag_dx: i32,
    drag_dy: i32,
    last: Instant,
    started: Option<Instant>,
    f_body: Hfont,
    f_op: Hfont,
    f_head: Hfont,
    f_warn: Hfont,
    br_bg: Hbrush,
    br_bar: Hbrush,
}

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}
fn u16z(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().collect()
}

fn parse(text: &str) -> Vec<Seg> {
    let mut segs: Vec<Seg> = Vec::new();
    for raw in text.lines() {
        let line = raw.trim_end();
        if line.trim().is_empty() {
            continue;
        }
        let t = line.trim_start();
        if let Some(rest) = t.strip_prefix('#') {
            let rest = rest.trim();
            let (name, time) = match rest.split_once('|') {
                Some((a, b)) => (a.trim().to_string(), b.trim().to_string()),
                None => (rest.to_string(), String::new()),
            };
            segs.push(Seg { name, time, items: Vec::new() });
        } else if let Some(rest) = t.strip_prefix('@') {
            if let Some(s) = segs.last_mut() {
                let txt = format!("· {}", rest.trim());
                s.items.push(Item { kind: Kind::Op, utf16: u16z(&txt) });
            }
        } else if let Some(rest) = t.strip_prefix('!') {
            if let Some(s) = segs.last_mut() {
                s.items.push(Item { kind: Kind::Warn, utf16: u16z(rest.trim()) });
            }
        } else if let Some(rest) = t.strip_prefix('>') {
            if let Some(s) = segs.last_mut() {
                s.items.push(Item { kind: Kind::Body, utf16: u16z(rest.trim()) });
            }
        }
    }
    segs
}

fn mkfont(px: i32, bold: bool) -> Hfont {
    let face = wide("Microsoft YaHei");
    unsafe {
        CreateFontW(
            -px, 0, 0, 0,
            if bold { 700 } else { 400 },
            0, 0, 0, 1, 0, 0, 5, 0,
            face.as_ptr(),
        )
    }
}

fn build_fonts(st: &mut State) {
    unsafe {
        for f in [st.f_body, st.f_op, st.f_head, st.f_warn] {
            if f != 0 {
                DeleteObject(f);
            }
        }
    }
    st.f_body = mkfont(st.body_px, false);
    st.f_op = mkfont((st.body_px as f32 * 0.70) as i32, false);
    st.f_head = mkfont((st.body_px as f32 * 0.56) as i32, true);
    st.f_warn = mkfont((st.body_px as f32 * 0.60) as i32, false);
}

unsafe fn state_of(_h: Hwnd) -> &'static mut State {
    &mut *(STATE.with(|c| c.get()) as *mut State)
}

unsafe fn scale_win(h: Hwnd, f: f32) {
    let mut r = Rect { left: 0, top: 0, right: 0, bottom: 0 };
    GetWindowRect(h, &mut r);
    let cur_w = r.right - r.left;
    let cur_h = r.bottom - r.top;
    let scr_w = GetSystemMetrics(SM_CXSCREEN);
    let scr_h = GetSystemMetrics(SM_CYSCREEN);
    let w = ((cur_w as f32 * f) as i32).max(520).min(scr_w - 60);
    let hh = ((cur_h as f32 * f) as i32).max(360).min(scr_h - 60);
    let mut x = r.left;
    let mut y = r.top;
    if x + w > scr_w - 20 {
        x = (scr_w - w - 20).max(0);
    }
    if y + hh > scr_h - 20 {
        y = (scr_h - hh - 20).max(0);
    }
    SetWindowPos(h, 0, x, y, w, hh, SWP_NOZORDER | SWP_NOACTIVATE);
    InvalidateRect(h, ptr::null(), 0);
}

thread_local! {
    static STATE: std::cell::Cell<*mut State> = std::cell::Cell::new(ptr::null_mut());
}

fn draw(h: Hwnd, st: &mut State) {
    unsafe {
        let mut ps = PaintStruct { hdc: 0, f_erase: 0, rc_paint: Rect { left: 0, top: 0, right: 0, bottom: 0 }, f_restore: 0, f_inc_update: 0, reserved: [0; 32] };
        let hdc = BeginPaint(h, &mut ps);
        let mut rc = Rect { left: 0, top: 0, right: 0, bottom: 0 };
        GetClientRect(h, &mut rc);
        let w = rc.right - rc.left;
        let ht = rc.bottom - rc.top;

        // 背景
        let all = Rect { left: 0, top: 0, right: w, bottom: ht };
        FillRect(hdc, &all, st.br_bg);
        // 顶栏
        let bar = Rect { left: 0, top: 0, right: w, bottom: BAR_H };
        FillRect(hdc, &bar, st.br_bar);

        SetBkMode(hdc, TRANSPARENT);

        // 顶栏文字
        let seg = &st.segs[st.cur];
        let elapsed = match st.started {
            Some(t) => t.elapsed().as_secs(),
            None => 0,
        };
        let head = format!(
            "{}/{}   {}   {}   ▸ {:02}:{:02}",
            st.cur + 1, st.segs.len(), seg.name, seg.time,
            elapsed / 60, elapsed % 60
        );
        let head_u = u16z(&head);
        SetTextColor(hdc, 0x00A3_938B);
        SelectObject(hdc, st.f_head);
        let mut r = Rect { left: PAD, top: 12, right: w - PAD, bottom: BAR_H };
        DrawTextW(hdc, head_u.as_ptr(), head_u.len() as i32, &mut r, DT_NOPREFIX);

        // 内容
        let area_top = BAR_H + 10;
        let content_h = ht - area_top - PAD;
        let width = w - PAD * 2;
        let mut y = area_top - st.scroll as i32;
        let mut total = 0f32;

        for it in &st.segs[st.cur].items {
            let (font, color, extra) = match it.kind {
                Kind::Op => (st.f_op, 0x0020B0FFu32, 6),
                Kind::Warn => (st.f_warn, 0x0080_80FF, 12),
                Kind::Body => (st.f_body, 0x00F2ECE9, 18),
            };
            SelectObject(hdc, font);
            SetTextColor(hdc, color);
            let mut m = Rect { left: PAD + extra, top: 0, right: PAD + width - extra, bottom: 0 };
            DrawTextW(hdc, it.utf16.as_ptr(), it.utf16.len() as i32, &mut m, DT_WORDBREAK | DT_CALCRECT | DT_NOPREFIX);
            let hh = m.bottom - m.top;
            total += (hh + LINE_GAP) as f32;

            if y + hh > area_top && y < ht {
                let mut d = Rect { left: PAD + extra, top: y, right: PAD + width - extra, bottom: y + hh + 200 };
                DrawTextW(hdc, it.utf16.as_ptr(), it.utf16.len() as i32, &mut d, DT_WORDBREAK | DT_NOPREFIX);
            }
            y += hh + LINE_GAP;
        }

        st.max_scroll = if total as i32 > content_h { total - content_h as f32 } else { 0.0 };
        if st.scroll > st.max_scroll {
            st.scroll = st.max_scroll;
        }

        if !st.dbg_done {
            st.dbg_done = true;
            let first = st.segs[st.cur].items.first();
            let info = match first {
                Some(it) => {
                    let mut m = Rect { left: PAD, top: 0, right: PAD + width, bottom: 0 };
                    SelectObject(hdc, st.f_body);
                    DrawTextW(hdc, it.utf16.as_ptr(), it.utf16.len() as i32, &mut m, DT_WORDBREAK | DT_CALCRECT | DT_NOPREFIX);
                    format!(
                        "项数={}\n首个长度={} 计算高度={} (top={}, bottom={})\nw={} h={} area_top={} content_h={} total={}\n字体 body={:#x} op={:#x} head={:#x}\n",
                        st.segs[st.cur].items.len(),
                        it.utf16.len(),
                        m.bottom - m.top,
                        m.top,
                        m.bottom,
                        w, ht, area_top, content_h, total,
                        st.f_body, st.f_op, st.f_head
                    )
                }
                None => "段内没有条目！\n".to_string(),
            };
            let _ = std::fs::write("draw-debug.log", info);
        }

        EndPaint(h, &ps);
    }
}

const PAD: i32 = 26;
const BAR_H: i32 = 54;
const LINE_GAP: i32 = 18;

extern "system" fn wnd_proc(h: Hwnd, m: u32, w: usize, l: isize) -> isize {
    unsafe {
        let ptr_state = STATE.with(|c| c.get());
        match m {
            WM_ERASEBKGND => 1,
            WM_PAINT => {
                if !ptr_state.is_null() {
                    draw(h, &mut *ptr_state);
                }
                0
            }
            WM_TIMER => {
                if !ptr_state.is_null() {
                    let st = &mut *ptr_state;
                    let dt = st.last.elapsed().as_secs_f32();
                    st.last = Instant::now();
                    if st.playing && st.scroll < st.max_scroll {
                        st.scroll += st.speed * dt;
                        if st.scroll > st.max_scroll {
                            st.scroll = st.max_scroll;
                        }
                    }
                    // 顶栏计时每秒都在跳，干脆一直重绘
                    InvalidateRect(h, ptr::null(), 0);
                }
                0
            }
            WM_KEYDOWN => {
                if !ptr_state.is_null() {
                    let st = &mut *ptr_state;
                    match w {
                        VK_SPACE => {
                            st.playing = !st.playing;
                            if st.started.is_none() {
                                st.started = Some(Instant::now());
                            }
                        }
                        VK_RIGHT => {
                            if st.cur + 1 < st.segs.len() {
                                st.cur += 1;
                                st.scroll = 0.0;
                            }
                        }
                        VK_LEFT => {
                            if st.cur > 0 {
                                st.cur -= 1;
                                st.scroll = 0.0;
                            }
                        }
                        VK_UP => {
                            st.body_px = (st.body_px + 2).min(96);
                            build_fonts(st);
                        }
                        VK_DOWN => {
                            st.body_px = (st.body_px - 2).max(24);
                            build_fonts(st);
                        }
                        VK_ESCAPE => {
                            DestroyWindow(h);
                        }
                        // [ 缩小窗口  ] 放大窗口（等比，左下角尽量不动）
                        0xDB => scale_win(h, 0.85),
                        0xDD => scale_win(h, 1.18),
                        _ => {}
                    }
                    InvalidateRect(h, ptr::null(), 0);
                }
                0
            }
            WM_LBUTTONDOWN => {
                // 自己实现拖拽：不依赖 DefWindowProc 的模态移动循环，避免被 capture 打断
                let mut pt = Point { x: 0, y: 0 };
                GetCursorPos(&mut pt);
                let mut r = Rect { left: 0, top: 0, right: 0, bottom: 0 };
                GetWindowRect(h, &mut r);
                if !ptr_state.is_null() {
                    let st = &mut *ptr_state;
                    st.drag = true;
                    st.drag_dx = pt.x - r.left;
                    st.drag_dy = pt.y - r.top;
                }
                SetCapture(h);
                0
            }
            WM_MOUSEMOVE => {
                if !ptr_state.is_null() {
                    let st = &mut *ptr_state;
                    if st.drag {
                        let mut pt = Point { x: 0, y: 0 };
                        GetCursorPos(&mut pt);
                        SetWindowPos(
                            h, 0,
                            pt.x - st.drag_dx, pt.y - st.drag_dy,
                            0, 0,
                            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                        );
                    }
                }
                0
            }
            WM_LBUTTONUP => {
                if !ptr_state.is_null() {
                    let st = &mut *ptr_state;
                    st.drag = false;
                }
                ReleaseCapture();
                0
            }
            WM_MOUSEWHEEL => {
                if !ptr_state.is_null() {
                    let st = &mut *ptr_state;
                    let delta = ((w >> 16) as u16 as i16) as i32;
                    st.scroll -= (delta as f32 / 120.0) * (st.body_px as f32 * 1.4);
                    if st.scroll < 0.0 {
                        st.scroll = 0.0;
                    }
                    if st.scroll > st.max_scroll {
                        st.scroll = st.max_scroll;
                    }
                    InvalidateRect(h, ptr::null(), 0);
                }
                0
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                0
            }
            WM_GETMINMAXINFO => DefWindowProcW(h, m, w, l),
            _ => DefWindowProcW(h, m, w, l),
        }
    }
}

fn fail(msg: &str) {
    unsafe {
        let t = wide(msg);
        let c = wide("提词器");
        MessageBoxW(0, t.as_ptr(), c.as_ptr(), 0x10);
    }
}

fn main() {
    let path = std::env::args().nth(1).unwrap_or_else(|| {
        let exe = std::env::current_exe().unwrap_or_default();
        let dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_default();
        dir.join("提词稿.txt").to_string_lossy().to_string()
    });
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) => {
            fail(&format!("读不到提词稿：\n{}\n\n{}", path, e));
            return;
        }
    };
    let mut segs = parse(&text);
    if segs.is_empty() {
        fail("提词稿里没有内容（需要 # 段落头、@ 操作、> 台词 三种行）");
        return;
    }

    unsafe {
        SetProcessDPIAware();
    }
    let scr_w = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let scr_h = unsafe { GetSystemMetrics(SM_CYSCREEN) };

    let win_w = (scr_w as f32 * 0.36) as i32;
    let win_h = (scr_h as f32 * 0.46) as i32;
    let win_x = 30;
    let win_y = (scr_h - win_h - 50).max(20);

    let mut st = State {
        segs: std::mem::take(&mut segs),
        cur: 0,
        playing: false,
        speed: 34.0,
        body_px: 38,
        scroll: 0.0,
        max_scroll: 0.0,
        dbg_done: false,
        drag: false,
        drag_dx: 0,
        drag_dy: 0,
        last: Instant::now(),
        started: None,
        f_body: 0,
        f_op: 0,
        f_head: 0,
        f_warn: 0,
        br_bg: unsafe { CreateSolidBrush(0x0016_110Fu32) },
        br_bar: unsafe { CreateSolidBrush(0x0021_1A17u32) },
    };
    build_fonts(&mut st);

    let boxed = Box::into_raw(Box::new(st));
    STATE.with(|c| c.set(boxed));

    unsafe {
        let inst = GetModuleHandleW(ptr::null());
        let cls_name = wide("KcTeleWin");
        let wc = WndClassW {
            style: 0x0003, // CS_HREDRAW | CS_VREDRAW
            lpfn_wnd_proc: wnd_proc as usize,
            cb_cls_extra: 0,
            cb_wnd_extra: 0,
            h_instance: inst,
            h_icon: 0,
            h_cursor: 0,
            hbr_background: 0,
            lpsz_menu_name: ptr::null(),
            lpsz_class_name: cls_name.as_ptr(),
        };
        if RegisterClassW(&wc) == 0 {
            fail("注册窗口类失败");
            return;
        }
        let title = wide("提词器（录屏不可见）");
        let h = CreateWindowExW(
            WS_EX_TOPMOST,
            cls_name.as_ptr(),
            title.as_ptr(),
            WS_POPUP | WS_VISIBLE,
            win_x, win_y, win_w, win_h,
            0, 0, inst, ptr::null_mut(),
        );
        if h == 0 {
            fail("创建窗口失败");
            return;
        }

        // 关键：让这个窗口对录屏隐身（加 show 参数可临时关闭，仅用于自检）
        let hide = !std::env::args().any(|a| a == "show");
        let ok = if hide { SetWindowDisplayAffinity(h, WDA_EXCLUDEFROMCAPTURE) } else { -1 };
        let mut aff: u32 = 0xFFFF_FFFF;
        let got = GetWindowDisplayAffinity(h, &mut aff);
        let log_path = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("telewin.log")))
            .unwrap_or_else(|| std::path::PathBuf::from("telewin.log"));
        let _ = std::fs::write(
            &log_path,
            format!(
                "hwnd={:#x}\nSetWindowDisplayAffinity return={} (1=成功)\nGetWindowDisplayAffinity return={} affinity={:#x} (0x11=录屏隐身, 0x0=正常)\n窗口={}x{}+{}+{} 屏幕={}x{}\n",
                h, ok, got, aff, win_w, win_h, win_x, win_y, scr_w, scr_h
            ),
        );

        ShowWindow(h, SW_SHOW);
        UpdateWindow(h);
        // 保险：强制再刷一遍，避免首帧在窗口还没最终尺寸时画成空白
        InvalidateRect(h, ptr::null(), 0);
        UpdateWindow(h);
        SetTimer(h, 1, 33, 0);

        let mut msg = Msg { hwnd: 0, message: 0, w_param: 0, l_param: 0, time: 0, pt_x: 0, pt_y: 0 };
        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = ok;
    }
}
