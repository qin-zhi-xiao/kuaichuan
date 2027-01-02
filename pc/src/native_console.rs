//! The Windows console owns the application lifetime without a browser.
use super::console_lifetime::Windows;
use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
#[cfg(test)]
use std::time::{Duration, Instant};
mod dashboard;

pub struct Launcher {
    windows: Arc<Windows>,
    code: String,
    port: u16,
    agents: Arc<Mutex<Vec<super::AgentInfo>>>,
    addr: String,
    opening: AtomicBool,
    restore: AtomicBool,
    #[cfg(test)]
    verified: AtomicBool,
}

impl Launcher {
    pub fn new(
        windows: Arc<Windows>,
        code: String,
        port: u16,
        agents: Arc<Mutex<Vec<super::AgentInfo>>>,
    ) -> Arc<Self> {
        let addr = super::local_ip()
            .map(|ip| format!("{}:{}", ip, port))
            .unwrap_or_default();
        Arc::new(Self {
            windows,
            code,
            port,
            agents,
            addr,
            opening: AtomicBool::new(false),
            restore: AtomicBool::new(false),
            #[cfg(test)]
            verified: AtomicBool::new(false),
        })
    }

    pub fn open(self: &Arc<Self>) {
        if self.opening.swap(true, Ordering::AcqRel) {
            self.restore.store(true, Ordering::Release);
            return;
        }
        let launcher = self.clone();
        thread::spawn(move || {
            launcher.run();
            launcher.opening.store(false, Ordering::Release);
        });
    }

    fn run(&self) {
        let Some(_lease) = self.windows.attach() else {
            return;
        };
        let dialog = Dialog {
            launcher: self,
            tab: Cell::new(OVERVIEW),
            page: Cell::new(0),
            model: RefCell::new(Model::default()),
            layout: RefCell::new(None),
            shown: Cell::new(false),
        };
        if let Err(e) = dialog.show() {
            super::klog(&format!("[console] 本机控制台无法创建：{e}"));
            #[cfg(test)]
            panic!("test dialog failed: {e}");
            #[cfg(not(test))]
            super::console_reopen::alert("快传本机控制台无法显示，请检查程序目录的 gw.log。");
        } else {
            super::klog("[console] Windows 本机控制台已关闭");
        }
    }
}

type Hwnd = isize;
type Proc = unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize;
#[link(name = "user32")]
extern "system" {
    fn DialogBoxIndirectParamW(
        module: isize,
        template: *const u32,
        parent: Hwnd,
        proc: Proc,
        data: isize,
    ) -> isize;
    fn EndDialog(hwnd: Hwnd, result: isize) -> i32;
    fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, value: isize) -> isize;
    fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
    fn SetDlgItemTextW(hwnd: Hwnd, id: i32, text: *const u16) -> i32;
    fn SetTimer(hwnd: Hwnd, id: usize, ms: u32, callback: usize) -> usize;
    fn ShowWindow(hwnd: Hwnd, mode: i32) -> i32;
    fn SetForegroundWindow(hwnd: Hwnd) -> i32;
    fn IsWindowVisible(hwnd: Hwnd) -> i32;
    fn SetThreadDpiAwarenessContext(context: isize) -> isize;
    fn GetDpiForWindow(hwnd: Hwnd) -> u32;
    fn GetWindowDpiAwarenessContext(hwnd: Hwnd) -> isize;
    fn AreDpiAwarenessContextsEqual(first: isize, second: isize) -> i32;
    fn GetDlgItem(hwnd: Hwnd, id: i32) -> Hwnd;
    fn InvalidateRect(hwnd: Hwnd, rect: *const std::ffi::c_void, erase: i32) -> i32;
    fn EnableWindow(hwnd: Hwnd, enabled: i32) -> i32;
    fn MoveWindow(hwnd: Hwnd, x: i32, y: i32, w: i32, h: i32, repaint: i32) -> i32;
    fn GetClientRect(hwnd: Hwnd, rect: *mut Rect) -> i32;
    fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> i32;
    fn MapWindowPoints(from: Hwnd, to: Hwnd, points: *mut i32, count: u32) -> i32;
    fn DefWindowProcW(hwnd: Hwnd, msg: u32, wp: usize, lp: isize) -> isize;
    #[cfg(test)]
    fn GetDlgItemTextW(hwnd: Hwnd, id: i32, buf: *mut u16, size: i32) -> u32;
}

const HEADER: i32 = 100;
const BODY: i32 = 101;
const HINT: i32 = 103;
const OVERVIEW: i32 = 104;
const AGENTS: i32 = 105;
const LOGS: i32 = 106;
const PREV: i32 = 107;
const NEXT: i32 = 108;
const PAGE_SIZE: usize = 6;
const CANCEL: i32 = 2;
const USER_DATA: i32 = -21;
const PER_MONITOR_V2: isize = -4;

fn text(words: &mut Vec<u16>, s: &str) {
    words.extend(s.encode_utf16().chain(Some(0)));
}

// Standard DLGTEMPLATE in dialog units. The dialog manager scales the
// layout with the font and provides keyboard navigation and system controls.
// Standard DLGTEMPLATE in dialog units. The 118 DLU column on the left is the
// persistent sidebar (brand + status + navigation); the right side is the page.
const CONTROLS: [(i32, u16, u16, u16, u16, &str); 8] = [
    (HEADER, 0, 0, 118, 200, "快传"),
    (OVERVIEW, 12, 104, 94, 26, "设备概览"),
    (AGENTS, 12, 134, 94, 26, "智能体"),
    (LOGS, 12, 164, 94, 26, "运行日志"),
    (BODY, 118, 16, 362, 152, ""),
    (HINT, 130, 174, 256, 18, ""),
    (PREV, 396, 174, 35, 18, "上一页"),
    (NEXT, 433, 174, 35, 18, "下一页"),
];

fn template() -> Vec<u32> {
    // Owner-drawn STATIC and BUTTON controls retain native focus and keyboard navigation.
    // 样式高 16 位原为 0x02ca（WS_CLIPCHILDREN|WS_CAPTION|WS_SYSMENU|WS_MINIMIZEBOX），
    // 补上 WS_THICKFRAME(0x40000) 变成 0x02ce，可拖动边框缩放。
    // 注意：不要加 WS_MAXIMIZEBOX，Win11 对话框管理器会因此把初始窗口放大到不可预期。
    // 低 16 位 0x0840 是 DS_CENTER | DS_SETFONT。
    let mut w = vec![
        0x0840,
        0x02ce,
        0,
        0,
        CONTROLS.len() as u16,
        0,
        0,
        480,
        200,
        0,
        0,
    ];
    text(&mut w, &format!("快传 · 本机控制台   {}", super::VERSION));
    w.push(10);
    text(&mut w, "Microsoft YaHei UI");
    for (id, x, y, width, height, label) in CONTROLS {
        if w.len() % 2 != 0 {
            w.push(0);
        }
        let (class, style, flags) = if matches!(id, HEADER | BODY | HINT) {
            (0x82, 0x000d, 0x5000) // SS_OWNERDRAW
        } else {
            (0x80, 0x000b, 0x5001) // BS_OWNERDRAW | WS_TABSTOP
        };
        w.extend([
            style, flags, 0, 0, x, y, width, height, id as u16, 0xffff, class,
        ]);
        text(&mut w, label);
        w.push(0);
    }
    if w.len() % 2 != 0 {
        w.push(0);
    }
    w.chunks_exact(2)
        .map(|p| u32::from(p[0]) | (u32::from(p[1]) << 16))
        .collect()
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    l: i32,
    t: i32,
    r: i32,
    b: i32,
}

#[repr(C)]
struct MinMaxInfo {
    reserved: [i32; 2],
    max_size: [i32; 2],
    max_pos: [i32; 2],
    min_track: [i32; 2],
    max_track: [i32; 2],
}

// 初始客户区大小与每个子控件的像素矩形；窗口缩放时按同一比例重排。
struct Layout {
    width: i32,
    height: i32,
    min_track: (i32, i32),
    children: [(i32, Rect); CONTROLS.len()],
}

fn capture_layout(hwnd: Hwnd) -> Option<Layout> {
    let (mut client, mut window) = (Rect::default(), Rect::default());
    unsafe {
        if GetClientRect(hwnd, &mut client) == 0 || GetWindowRect(hwnd, &mut window) == 0 {
            return None;
        }
    }
    let (width, height) = (client.r - client.l, client.b - client.t);
    if width <= 0 || height <= 0 {
        return None;
    }
    let mut children = [(0, Rect::default()); CONTROLS.len()];
    for (slot, (id, ..)) in children.iter_mut().zip(CONTROLS) {
        let child = unsafe { GetDlgItem(hwnd, id) };
        if child == 0 {
            return None;
        }
        let mut r = Rect::default();
        unsafe {
            if GetWindowRect(child, &mut r) == 0 {
                return None;
            }
            MapWindowPoints(0, hwnd, &mut r as *mut Rect as *mut i32, 2);
        }
        *slot = (id, r);
    }
    let frame_w = (window.r - window.l) - width;
    let frame_h = (window.b - window.t) - height;
    // 最小约 80% 初始尺寸，再往下文字就难以辨认了。
    let min_track = (frame_w + width * 4 / 5, frame_h + height * 4 / 5);
    Some(Layout {
        width,
        height,
        min_track,
        children,
    })
}

fn scale_rect(r: Rect, base_w: i32, base_h: i32, width: i32, height: i32) -> Rect {
    let scale = |v: i32, base: i32, target: i32| -> i32 {
        if base <= 0 {
            return v;
        }
        ((v as i64 * target as i64) as f64 / base as f64).round() as i32
    };
    Rect {
        l: scale(r.l, base_w, width),
        t: scale(r.t, base_h, height),
        r: scale(r.r, base_w, width),
        b: scale(r.b, base_h, height),
    }
}

#[derive(Default, PartialEq)]
struct Model {
    tab: i32,
    code: String,
    addr: String,
    elapsed: u64,
    device: String,
    port: u16,
    agents: Vec<(String, String, bool)>,
    logs: Vec<String>,
    hint: String,
}

impl Model {
    fn pages(&self, tab: i32) -> usize {
        let n = match tab {
            AGENTS => self.agents.len(),
            LOGS => self.logs.len(),
            _ => 0,
        };
        n.div_ceil(PAGE_SIZE).max(1)
    }

    fn status(&self) -> &'static str {
        "局域网就绪"
    }

    fn uptime(&self) -> String {
        let t = self.elapsed;
        format!("{:02}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60)
    }
}

// The native log only reads the bounded tail of the local diagnostic file.
fn recent_logs() -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(super::exe_dir().join("gw.log")) else {
        return Vec::new();
    };
    let start = file
        .metadata()
        .map(|m| m.len().saturating_sub(16384))
        .unwrap_or(0);
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(start)).is_err()
        || file.take(16384).read_to_end(&mut bytes).is_err()
    {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let full = if start == 0 {
        &text[..]
    } else {
        text.split_once('\n').map(|p| p.1).unwrap_or("")
    };
    full.lines()
        .rev()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .take(60)
        .map(|line| super::mask_secrets(super::truncate_bytes(line, 400)))
        .collect()
}

struct Dialog<'a> {
    launcher: &'a Launcher,
    tab: Cell<i32>,
    page: Cell<usize>,
    model: RefCell<Model>,
    layout: RefCell<Option<Layout>>,
    shown: Cell<bool>,
}

impl Dialog<'_> {
    fn show(&self) -> std::io::Result<()> {
        let data = template();
        // Let the dialog manager lay out and rasterize the text on each monitor.
        let previous = unsafe { SetThreadDpiAwarenessContext(PER_MONITOR_V2) };
        // Modal, on its own thread. Both the template and self outlive all callbacks.
        let result = unsafe {
            DialogBoxIndirectParamW(0, data.as_ptr(), 0, procedure, self as *const _ as isize)
        };
        let error = std::io::Error::last_os_error();
        if previous != 0 {
            unsafe {
                SetThreadDpiAwarenessContext(previous);
            }
        }
        if result <= 0 {
            return Err(error);
        }
        Ok(())
    }

    // 按新客户区等比缩放全部子控件；绘制层本身按控件实际矩形自适应字体与留白。
    fn resize(&self, hwnd: Hwnd, width: i32, height: i32) {
        let layout = self.layout.borrow();
        let Some(layout) = layout.as_ref() else {
            return;
        };
        if width <= 0 || height <= 0 {
            return;
        }
        for (id, r) in layout.children {
            let scaled = scale_rect(r, layout.width, layout.height, width, height);
            let child = unsafe { GetDlgItem(hwnd, id) };
            if child != 0 {
                unsafe {
                    MoveWindow(
                        child,
                        scaled.l,
                        scaled.t,
                        (scaled.r - scaled.l).max(1),
                        (scaled.b - scaled.t).max(1),
                        1,
                    );
                    // 旧尺寸下画过的内容要整块擦掉重画，否则边缘会残留残影。
                    InvalidateRect(child, std::ptr::null(), 1);
                }
            }
        }
        unsafe {
            InvalidateRect(hwnd, std::ptr::null(), 1);
        }
    }

    fn update(&self, hwnd: Hwnd) {
        let app = self.launcher;
        let tab = self.tab.get();
        let agents = app
            .agents
            .try_lock()
            .map(|list| {
                list.iter()
                    .map(|a| {
                        (
                            a.name.clone(),
                            if a.ok {
                                a.version.clone()
                            } else {
                                a.note.clone()
                            },
                            a.ok,
                        )
                    })
                    .collect()
            })
            .unwrap_or_else(|_| self.model.borrow().agents.clone());
        let hint = "最小化可保持连接，关闭窗口将退出快传。";
        let model = Model {
            tab,
            code: app.code.clone(),
            addr: app.addr.clone(),
            device: super::hostname(),
            port: app.port,
            agents,
            elapsed: (super::now_ms() as u64)
                .saturating_sub(super::START_MS.load(Ordering::Relaxed))
                / 1000,
            logs: if tab == LOGS { recent_logs() } else { vec![] },
            hint: hint.to_string(),
        };
        #[cfg(test)]
        let model = Model {
            tab,
            hint: model.hint,
            ..Model::sample()
        };
        let pages = model.pages(tab);
        let page = self.page.get().min(pages - 1);
        self.page.set(page);
        let header_changed = self.model.borrow().status() != model.status();
        let hint_changed = self.model.borrow().hint != model.hint;
        let body_changed = *self.model.borrow() != model;
        let readable = match tab {
            AGENTS => model
                .agents
                .iter()
                .map(|a| a.0.as_str())
                .collect::<Vec<_>>()
                .join("、"),
            LOGS => format!("运行日志，共 {} 条", model.logs.len()),
            _ => format!(
                "配对码 {}，{}，局域网地址 {}，运行时间 {}，本机端口 {}",
                model.code,
                model.status(),
                model.addr,
                model.uptime(),
                model.port
            ),
        };
        self.model.replace(model);
        if header_changed {
            invalidate(hwnd, HEADER);
        }
        if hint_changed {
            set_text(hwnd, HINT, hint);
        }
        if body_changed {
            set_text(hwnd, BODY, &readable);
        }
        unsafe {
            for (id, enabled) in [(PREV, page > 0), (NEXT, page + 1 < pages)] {
                let button = GetDlgItem(hwnd, id);
                EnableWindow(button, enabled as i32);
                ShowWindow(button, if pages > 1 { 5 } else { 0 });
            }
        }
    }
}

fn set_text(hwnd: Hwnd, id: i32, label: &str) {
    let mut wide = Vec::new();
    text(&mut wide, label);
    unsafe {
        SetDlgItemTextW(hwnd, id, wide.as_ptr());
    }
    invalidate(hwnd, id);
}

fn invalidate(hwnd: Hwnd, id: i32) {
    let child = unsafe { GetDlgItem(hwnd, id) };
    if child != 0 {
        unsafe {
            InvalidateRect(child, std::ptr::null(), 0);
        }
    }
}

unsafe extern "system" fn procedure(hwnd: Hwnd, msg: u32, wp: usize, lp: isize) -> isize {
    const INIT: u32 = 0x110;
    const COMMAND: u32 = 0x111;
    const TIMER: u32 = 0x113;
    const CLOSE: u32 = 0x10;
    const SIZE: u32 = 0x5;
    const GETMINMAXINFO: u32 = 0x24;
    if msg == INIT {
        SetWindowLongPtrW(hwnd, USER_DATA, lp);
    }
    let ptr = GetWindowLongPtrW(hwnd, USER_DATA) as *const Dialog<'_>;
    if ptr.is_null() {
        return 0;
    }
    let dialog = &*ptr;
    let app = dialog.launcher;
    match msg {
        INIT => {
            *dialog.layout.borrow_mut() = capture_layout(hwnd);
            dashboard::light_title(hwnd);
            dialog.update(hwnd);
            if SetTimer(hwnd, 1, 500, 0) == 0 {
                EndDialog(hwnd, -1);
            }
        }
        SIZE => {
            let width = (lp as usize & 0xffff) as i32;
            let height = ((lp as usize >> 16) & 0xffff) as i32;
            dialog.resize(hwnd, width, height);
            return 1;
        }
        GETMINMAXINFO => {
            unsafe {
                DefWindowProcW(hwnd, msg, wp, lp);
            }
            if lp != 0 {
                if let Some(layout) = dialog.layout.borrow().as_ref() {
                    let info = unsafe { &mut *(lp as *mut MinMaxInfo) };
                    info.min_track = [layout.min_track.0, layout.min_track.1];
                }
            }
            return 1;
        }
        0x136 => return dashboard::background(wp as isize), // WM_CTLCOLORDLG
        0x2b if lp != 0 => {
            // WM_DRAWITEM
            dashboard::paint(
                lp,
                &dialog.model.borrow(),
                dialog.tab.get(),
                dialog.page.get(),
            );
        }
        TIMER => {
            if app.restore.swap(false, Ordering::AcqRel) {
                ShowWindow(hwnd, 9); // SW_RESTORE
                SetForegroundWindow(hwnd);
            }
            dialog.update(hwnd);
            if !dialog.shown.get() && IsWindowVisible(hwnd) != 0 {
                dialog.shown.set(true);
                let dpi = GetDpiForWindow(hwnd);
                let pmv2 = AreDpiAwarenessContextsEqual(
                    GetWindowDpiAwarenessContext(hwnd),
                    PER_MONITOR_V2,
                ) != 0;
                super::klog(&format!(
                    "[console] Windows 本机控制台已显示，DPI={dpi} PMv2={pmv2}"
                ));
            }
            #[cfg(test)]
            {
                let read = |id| {
                    let mut buf = [0u16; 256];
                    let n = GetDlgItemTextW(hwnd, id, buf.as_mut_ptr(), buf.len() as i32);
                    String::from_utf16_lossy(&buf[..n as usize])
                };
                let mut valid = dialog.shown.get()
                    && dashboard::controls_painted()
                    && AreDpiAwarenessContextsEqual(
                        GetWindowDpiAwarenessContext(hwnd),
                        PER_MONITOR_V2,
                    ) != 0
                    && GetDlgItem(hwnd, 102) == 0
                    && [HEADER, BODY, HINT, OVERVIEW, AGENTS, LOGS]
                        .into_iter()
                        .all(|id| !read(id).is_empty());
                procedure(hwnd, COMMAND, AGENTS as usize, 0);
                valid &= dialog.tab.get() == AGENTS && dialog.page.get() == 0;
                procedure(hwnd, COMMAND, NEXT as usize, 0);
                valid &= dialog.page.get() == 1;
                procedure(hwnd, COMMAND, PREV as usize, 0);
                valid &= dialog.page.get() == 0;
                procedure(hwnd, COMMAND, LOGS as usize, 0);
                valid &= read(BODY).contains("运行日志");
                procedure(hwnd, COMMAND, OVERVIEW as usize, 0);
                valid &= read(BODY).contains("局域网地址") && read(BODY).contains("本机端口");
                valid &= IsWindowVisible(hwnd) != 0;
                app.verified.store(valid, Ordering::Release);
                return procedure(hwnd, CLOSE, 0, 0);
            }
        }
        COMMAND if matches!(wp as u16 as i32, OVERVIEW | AGENTS | LOGS | PREV | NEXT) => {
            match wp as u16 as i32 {
                PREV => dialog.page.set(dialog.page.get().saturating_sub(1)),
                NEXT => dialog.page.set(dialog.page.get() + 1),
                id => {
                    let old = dialog.tab.replace(id);
                    dialog.page.set(0);
                    invalidate(hwnd, old);
                    invalidate(hwnd, id);
                }
            }
            dialog.update(hwnd);
            invalidate(hwnd, BODY);
        }
        CLOSE => {
            EndDialog(hwnd, 1);
        }
        COMMAND if wp as u16 == CANCEL as u16 => {
            EndDialog(hwnd, 1);
        }
        _ => return 0,
    }
    1
}

#[cfg(test)]
impl Model {
    fn sample() -> Self {
        Self {
            tab: OVERVIEW,
            code: "123456".into(),
            addr: "192.168.1.18:8765".into(),
            elapsed: 2584,
            device: "DESKTOP-DEMO".into(),
            port: 8765,
            agents: (1..=7)
                .map(|i| (format!("Agent {i}"), "1.0".into(), true))
                .collect(),
            logs: vec!["[console] 控制台已显示".into()],
            hint: "最小化可保持连接，关闭窗口将退出快传。".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_app(windows: Arc<Windows>) -> Arc<Launcher> {
        Launcher::new(
            windows,
            "TEST".into(),
            8765,
            Arc::new(Mutex::new(Vec::new())),
        )
    }

    #[test]
    #[ignore = "opens an isolated native dialog with test data for 500 ms"]
    fn native_dialog_is_dpi_aware_and_navigates_offline() {
        let windows = Arc::new(Windows::new());
        let app = test_app(windows.clone());
        app.run();
        assert!(
            app.verified.load(Ordering::Acquire),
            "DPI, controls or navigation failed"
        );
        assert!(!windows.expired(Instant::now()));
        assert!(windows.expired(Instant::now() + Duration::from_secs(5)));
    }

    #[test]
    fn scale_rect_keeps_proportional_edges() {
        let r = Rect {
            l: 10,
            t: 20,
            r: 110,
            b: 70,
        };
        let s = scale_rect(r, 1000, 500, 1500, 750);
        assert_eq!((s.l, s.t, s.r, s.b), (15, 30, 165, 105));
        let same = scale_rect(r, 1000, 500, 1000, 500);
        assert_eq!((same.l, same.t, same.r, same.b), (10, 20, 110, 70));
    }

    #[test]
    fn resizable_dialog_template_declares_frame_styles() {
        let t = template();
        let style = t[0];
        assert!(style & 0x0004_0000 != 0, "WS_THICKFRAME");
        assert!(style & 0x0002_0000 != 0, "WS_MINIMIZEBOX");
        assert!(style & 0x0001_0000 == 0, "WS_MAXIMIZEBOX must stay off");
    }

    #[test]
    fn duplicate_launch_requests_restore_instead_of_another_browser() {
        let app = test_app(Arc::new(Windows::new()));
        app.opening.store(true, Ordering::Release);
        app.open();
        assert!(app.restore.load(Ordering::Acquire));
    }
}
