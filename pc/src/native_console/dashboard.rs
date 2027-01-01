//! Double-buffered, DPI-scaled painting for the standard dialog controls.
use super::{Hwnd, Model, AGENTS, BODY, HEADER, HINT, LOGS, NEXT, OVERVIEW, PAGE_SIZE, PREV};

// 与手机端 src/styles/tokens.wxss 同一套浅色令牌（Apple 极简黑白灰）：
// 灰底 + 纯白卡片；强调色就是黑本身；警告降级为灰，不靠彩色区分层级。
const BG: u32 = 0xf5f5f7;
const CARD: u32 = 0xffffff;
const LINE: u32 = 0xe8e8ed;
const TEXT: u32 = 0x1d1d1f;
const SUB: u32 = 0x6e6e73;
const ACCENT: u32 = 0x1d1d1f;
const ACCENT_SOFT: u32 = 0xebebf0;
const INFO: u32 = 0x424245;
const WARN: u32 = 0x6e6e73;
const ON_ACCENT: u32 = 0xffffff;
const PRESS: u32 = 0xe5e5ea;
const DISABLED: u32 = 0xaeaeb2;
const SURFACE_3: u32 = 0xf0f0f2;
const LEFT: u32 = 0;
const CENTER: u32 = 1;
const RIGHT: u32 = 2;

#[cfg(test)]
thread_local! {
    static RENDERED: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
pub(super) fn controls_painted() -> bool {
    let painted = RENDERED.with(|bits| bits.replace(0));
    [HEADER, OVERVIEW, AGENTS, LOGS, BODY, HINT]
        .iter()
        .all(|id| painted & (1 << (id - HEADER)) != 0)
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Rect {
    l: i32,
    t: i32,
    r: i32,
    b: i32,
}

#[repr(C)]
struct DrawItem {
    kind: u32,
    id: u32,
    item: u32,
    action: u32,
    state: u32,
    hwnd: Hwnd,
    dc: isize,
    rect: Rect,
    data: usize,
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(hwnd: Hwnd, attr: u32, value: *const u32, size: u32) -> i32;
}
#[link(name = "user32")]
extern "system" {
    fn DrawTextW(dc: isize, text: *const u16, length: i32, rect: *mut Rect, format: u32) -> i32;
    fn DrawFocusRect(dc: isize, rect: *const Rect) -> i32;
}
#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(dc: isize) -> isize;
    fn CreateCompatibleBitmap(dc: isize, w: i32, h: i32) -> isize;
    fn SelectObject(dc: isize, obj: isize) -> isize;
    fn DeleteObject(obj: isize) -> i32;
    fn DeleteDC(dc: isize) -> i32;
    fn SetBkMode(dc: isize, mode: i32) -> i32;
    fn GetStockObject(id: i32) -> isize;
    fn SetDCBrushColor(dc: isize, color: u32) -> u32;
    fn SetDCPenColor(dc: isize, color: u32) -> u32;
    fn SetTextColor(dc: isize, color: u32) -> u32;
    fn RoundRect(dc: isize, x: i32, y: i32, r: i32, b: i32, ew: i32, eh: i32) -> i32;
    fn BitBlt(
        dc: isize,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        src: isize,
        sx: i32,
        sy: i32,
        rop: u32,
    ) -> i32;
    fn CreateFontW(
        h: i32,
        w: i32,
        angle: i32,
        orientation: i32,
        weight: i32,
        italic: u32,
        underline: u32,
        strike: u32,
        charset: u32,
        precision: u32,
        clip: u32,
        quality: u32,
        pitch: u32,
        face: *const u16,
    ) -> isize;
}

fn bgr(rgb: u32) -> u32 {
    rgb.swap_bytes() >> 8
}

pub(super) unsafe fn light_title(hwnd: Hwnd) {
    // 浅色标题栏，与手机端浅色主题一致
    DwmSetWindowAttribute(hwnd, 20, &0, 4);
    DwmSetWindowAttribute(hwnd, 35, &bgr(BG), 4);
}

pub(super) unsafe fn background(dc: isize) -> isize {
    SetDCBrushColor(dc, bgr(BG));
    GetStockObject(18) // DC_BRUSH, owned by the system
}

struct Canvas {
    dc: isize,
    width: i32,
    height: i32,
    unit: f32,
    vertical: f32,
}

impl Canvas {
    fn px(&self, n: i32) -> i32 {
        (self.unit * n as f32).round() as i32
    }
    fn py(&self, n: i32) -> i32 {
        (self.vertical * n as f32).round() as i32
    }

    fn box_at(&self, x: i32, y: i32, w: i32, h: i32, radius: i32, fill: u32, edge: u32) {
        let d = self.px(radius * 2);
        unsafe {
            SetDCBrushColor(self.dc, bgr(fill));
            SetDCPenColor(self.dc, bgr(edge));
            RoundRect(
                self.dc,
                self.px(x),
                self.py(y),
                self.px(x + w),
                self.py(y + h),
                d,
                d,
            );
        }
    }

    fn label(
        &self,
        s: &str,
        x: i32,
        middle: i32,
        w: i32,
        size: i32,
        color: u32,
        weight: i32,
        align: u32,
    ) {
        if s.is_empty() {
            return;
        }
        let face = if size >= 28 || s.is_ascii() && s.contains(':') {
            "Consolas"
        } else {
            "Microsoft YaHei UI"
        };
        let name: Vec<u16> = face.encode_utf16().chain(Some(0)).collect();
        let text: Vec<u16> = s.encode_utf16().collect();
        let mut rect = Rect {
            l: self.px(x),
            t: self.py(middle - size),
            r: self.px(x + w),
            b: self.py(middle + size),
        };
        unsafe {
            let font = CreateFontW(
                -self.px(size),
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                1,
                0,
                0,
                5,
                0,
                name.as_ptr(),
            );
            let previous = SelectObject(self.dc, font);
            SetTextColor(self.dc, bgr(color));
            // Single line, vertically centered, literal ampersands, end ellipsis.
            DrawTextW(
                self.dc,
                text.as_ptr(),
                text.len() as i32,
                &mut rect,
                align | 0x8824,
            );
            SelectObject(self.dc, previous);
            DeleteObject(font);
        }
    }
}

impl Canvas {
    fn sidebar(&self, m: &Model) {
        // 左侧栏（236×440 虚拟像素）：品牌、状态、导航。导航按钮是叠在其上的独立控件。
        self.box_at(232, 0, 2, self.height, 0, LINE, LINE);
        self.box_at(20, 26, 42, 42, 12, ACCENT, ACCENT);
        self.label("快", 20, 47, 42, 24, ON_ACCENT, 700, CENTER);
        self.label("快传", 74, 47, 120, 26, TEXT, 700, LEFT);
        self.label("电脑控制台", 20, 92, 200, 14, SUB, 400, LEFT);
        self.label(
            &format!("v{}", crate::VERSION),
            20,
            116,
            200,
            12,
            SUB,
            400,
            LEFT,
        );
        let (ink, fill) = if m.bound || m.lan {
            (ACCENT, ACCENT_SOFT)
        } else {
            (WARN, SURFACE_3)
        };
        self.box_at(20, 146, 196, 34, 17, fill, fill);
        self.box_at(36, 159, 8, 8, 4, ink, ink);
        self.label(m.status(), 52, 163, 150, 14, ink, 600, LEFT);
        self.box_at(20, 200, 196, 2, 0, LINE, LINE);
    }

    fn overview(&self, m: &Model) {
        // The six-digit codes stay distinct even at a glance.
        self.box_at(24, 18, 329, 124, 14, CARD, LINE);
        self.box_at(367, 18, 329, 124, 14, SURFACE_3, LINE);
        self.label("设备配对码", 44, 43, 270, 14, SUB, 500, LEFT);
        let spaced = |s: &str| {
            if s.chars().count() == 6 {
                s.chars()
                    .map(|c| c.to_string())
                    .collect::<Vec<_>>()
                    .join("\u{2009}")
            } else {
                s.to_string()
            }
        };
        let code_size = if m.code.chars().count() > 6 { 20 } else { 40 };
        self.label(&spaced(&m.code), 43, 84, 290, code_size, TEXT, 700, LEFT);
        self.label(&m.device, 44, 120, 285, 13, SUB, 400, LEFT);
        if m.lan {
            self.label("局域网地址", 387, 43, 165, 14, SUB, 400, LEFT);
            if m.addr.is_empty() {
                self.label("未检测到本机 IP", 387, 84, 288, 22, WARN, 700, LEFT);
            } else {
                self.label(&m.addr, 387, 84, 288, 24, TEXT, 700, LEFT);
            }
            self.label("手机端选「直接连电脑（局域网）」", 387, 120, 285, 13, SUB, 400, LEFT);
        } else if !m.polled && !m.bound {
            self.label("设备归属", 387, 43, 268, 14, SUB, 400, LEFT);
            self.label("正在确认", 387, 83, 270, 25, TEXT, 700, LEFT);
            self.label(
                "正在查询已有绑定，请稍候",
                387,
                120,
                280,
                13,
                SUB,
                400,
                LEFT,
            );
        } else if !m.bound {
            self.label("动态确认码", 387, 43, 165, 14, ACCENT, 500, LEFT);
            let timer = format!("{:02}:{:02} 后刷新", m.left / 60, m.left % 60);
            self.label(&timer, 552, 43, 122, 13, SUB, 400, RIGHT);
            self.label(&spaced(&m.confirm), 386, 84, 288, 40, ACCENT, 700, LEFT);
            self.box_at(387, 119, 289, 5, 2, PRESS, PRESS);
            let seconds = crate::CONFIRM_TTL_MS / 1000;
            let width = (289 * m.left.min(seconds) / seconds) as i32;
            if width > 1 {
                self.box_at(387, 119, width, 5, 2, ACCENT, ACCENT);
            }
        } else {
            self.label("设备归属", 387, 43, 268, 14, SUB, 400, LEFT);
            self.label("已完成绑定", 387, 83, 270, 25, ACCENT, 700, LEFT);
            self.label("无需再次输入动态确认码", 387, 120, 280, 13, SUB, 400, LEFT);
        }
        let stats = [
            ("运行模式", if m.lan { "局域网直连" } else { "云端中转" }.to_owned()),
            ("本机端口", m.port.to_string()),
            ("运行时长", m.uptime()),
            ("已识别智能体", format!("{} 个", m.agents.iter().filter(|a| a.2).count())),
        ];
        for (i, (key, value)) in stats.iter().enumerate() {
            let x = 24 + i as i32 * 171;
            self.box_at(x, 156, 159, 81, 10, CARD, LINE);
            self.label(key, x + 16, 178, 130, 13, SUB, 400, LEFT);
            self.label(value, x + 16, 211, 133, 20, TEXT, 600, LEFT);
        }
        self.box_at(24, 252, 672, 78, 11, CARD, LINE);
        let (title, guide) = if m.lan {
            (
                "用手机连接这台电脑",
                "手机打开小程序，选「直接连电脑（局域网）」，填上方地址与配对码。",
            )
        } else if m.bound {
            (
                "连接这台电脑",
                "在手机小程序的设备列表中选择这台电脑，即可连接。",
            )
        } else if !m.polled {
            (
                "正在连接云端",
                "暂时无法确认绑定状态时会自动重试，无需重新配对。",
            )
        } else {
            (
                "用手机绑定这台电脑",
                "打开快传小程序，选择「添加设备 → 云端添加」，输入上方两个码，再点「连接」。",
            )
        };
        self.label(title, 44, 275, 628, 16, TEXT, 600, LEFT);
        self.label(guide, 44, 305, 630, 14, SUB, 400, LEFT);
    }

    fn list(&self, m: &Model, tab: i32, page: usize) {
        let (title, n, empty) = if tab == LOGS {
            ("最近日志", m.logs.len(), "还没有运行日志")
        } else {
            (
                "本机智能体",
                m.agents.len(),
                if m.elapsed < 8 {
                    "正在检测本机智能体…"
                } else {
                    "未检测到已知智能体"
                },
            )
        };
        self.label(title, 24, 31, 320, 17, TEXT, 600, LEFT);
        self.label(
            &format!(
                "共 {n} 项    /    第 {} 页，共 {} 页",
                page + 1,
                m.pages(tab)
            ),
            350,
            31,
            346,
            13,
            SUB,
            400,
            RIGHT,
        );
        if n == 0 {
            self.box_at(24, 60, 672, 266, 12, CARD, LINE);
            self.label(empty, 24, 193, 672, 16, SUB, 400, CENTER);
        }
        for row in 0..PAGE_SIZE {
            let i = page * PAGE_SIZE + row;
            if i >= n {
                break;
            }
            let y = 56 + row as i32 * 47;
            self.box_at(24, y, 672, 40, 9, CARD, LINE);
            if tab == LOGS {
                self.label(
                    &format!("{:02}", i + 1),
                    37,
                    y + 20,
                    29,
                    12,
                    INFO,
                    600,
                    LEFT,
                );
                self.label(&m.logs[i], 71, y + 20, 606, 13, TEXT, 400, LEFT);
            } else {
                let (name, version, available) = &m.agents[i];
                let color = if *available { ACCENT } else { WARN };
                self.box_at(42, y + 16, 8, 8, 4, color, color);
                self.label(name, 63, y + 20, 208, 15, TEXT, 600, LEFT);
                self.label(
                    if version.is_empty() {
                        "版本未知"
                    } else {
                        version
                    },
                    280,
                    y + 20,
                    313,
                    13,
                    SUB,
                    400,
                    LEFT,
                );
                self.label(
                    if *available { "已识别" } else { "未就绪" },
                    602,
                    y + 20,
                    74,
                    13,
                    color,
                    500,
                    RIGHT,
                );
            }
        }
    }

    fn button(&self, id: i32, state: u32, active: bool) {
        let label = match id {
            OVERVIEW => "设备概览",
            AGENTS => "智能体",
            LOGS => "运行日志",
            PREV => "上一页",
            NEXT => "下一页",
            _ => return,
        };
        let (fill, edge, ink) = if state & 4 != 0 {
            (BG, LINE, DISABLED)
        } else if state & 1 != 0 {
            (PRESS, PRESS, TEXT)
        } else if active {
            (ACCENT, ACCENT, ON_ACCENT)
        } else {
            (BG, BG, SUB)
        };
        self.box_at(0, 1, self.width, self.height - 2, 9, fill, edge);
        if matches!(id, OVERVIEW | AGENTS | LOGS) {
            // 侧栏导航：左对齐，像菜单项
            self.label(
                label,
                22,
                self.height / 2,
                self.width - 32,
                15,
                ink,
                if active { 600 } else { 400 },
                LEFT,
            );
        } else {
            self.label(
                label,
                1,
                self.height / 2,
                self.width - 2,
                14,
                ink,
                if active { 600 } else { 400 },
                CENTER,
            );
        }
        if state & 0x10 != 0 && state & 0x200 == 0 {
            unsafe {
                DrawFocusRect(
                    self.dc,
                    &Rect {
                        l: self.px(4),
                        t: self.py(4),
                        r: self.px(self.width - 4),
                        b: self.py(self.height - 4),
                    },
                );
            }
        }
    }
}

pub(super) unsafe fn paint(lp: isize, m: &Model, tab: i32, page: usize) {
    let item = &*(lp as *const DrawItem);
    let id = item.id as i32;
    let r = item.rect;
    let (w, h) = (r.r - r.l, r.b - r.t);
    if w <= 0 || h <= 0 {
        return;
    }
    let dc = CreateCompatibleDC(item.dc);
    if dc == 0 {
        return;
    }
    let bitmap = CreateCompatibleBitmap(item.dc, w, h);
    if bitmap == 0 {
        DeleteDC(dc);
        return;
    }
    let old = SelectObject(dc, bitmap);
    SelectObject(dc, GetStockObject(18)); // DC_BRUSH
    SelectObject(dc, GetStockObject(19)); // DC_PEN
    SetBkMode(dc, 1);
    let (width, height) = match id {
        HEADER => (236, 440),
        BODY => (720, 342),
        HINT => (512, 40),
        OVERVIEW | AGENTS | LOGS => (188, 56),
        _ => (70, 40),
    };
    let canvas = Canvas {
        dc,
        width,
        height,
        unit: w as f32 / width as f32,
        vertical: h as f32 / height as f32,
    };
    canvas.box_at(-1, -1, width + 2, height + 2, 0, BG, BG);
    match id {
        HEADER => canvas.sidebar(m),
        BODY if tab == OVERVIEW => canvas.overview(m),
        BODY => canvas.list(m, tab, page),
        HINT => canvas.label(&m.hint, 0, 20, 512, 13, SUB, 400, LEFT),
        _ => canvas.button(id, item.state, id == tab),
    }
    let _copied = BitBlt(item.dc, r.l, r.t, w, h, dc, 0, 0, 0x00cc0020);
    #[cfg(test)]
    if _copied != 0 && item.hwnd != 0 && (HEADER..=NEXT).contains(&id) {
        RENDERED.with(|bits| bits.set(bits.get() | (1 << (id - HEADER))));
    }
    SelectObject(dc, old);
    DeleteObject(bitmap);
    DeleteDC(dc);
}

#[cfg(test)]
#[test]
fn render_sample_dashboard() {
    // Exercise the production GDI painter offscreen, never the user's desktop.
    extern "system" {
        fn CreateDIBSection(
            dc: isize,
            info: *const i32,
            usage: u32,
            pixels: *mut *mut u32,
            section: isize,
            offset: u32,
        ) -> isize;
        fn GdiFlush() -> i32;
    }
    let model = Model::sample();
    let (w, h) = (1920, 1000);
    let info = [40, w, -h, 1 | 32 << 16, 0, 0, 0, 0, 0, 0];
    unsafe {
        let dc = CreateCompatibleDC(0);
        let mut pixels = std::ptr::null_mut();
        let bmp = CreateDIBSection(dc, info.as_ptr(), 0, &mut pixels, 0, 0);
        assert!(!pixels.is_null() && dc != 0 && bmp != 0);
        let old = SelectObject(dc, bmp);
        let len = (w * h) as usize;
        std::slice::from_raw_parts_mut(pixels, len).fill(BG);
        for (id, x, y, cw, ch, _) in super::CONTROLS {
            if matches!(id, PREV | NEXT) {
                continue;
            }
            let rect = Rect {
                l: x as i32 * 4,
                t: y as i32 * 5,
                r: (x + cw) as i32 * 4,
                b: (y + ch) as i32 * 5,
            };
            let item = DrawItem {
                kind: 0,
                id: id as u32,
                item: 0,
                action: 1,
                state: 0,
                hwnd: 0,
                dc,
                rect,
                data: 0,
            };
            paint(&item as *const _ as isize, &model, OVERVIEW, 0);
        }
        GdiFlush();
        let result = std::slice::from_raw_parts(pixels, len).to_vec();
        SelectObject(dc, old);
        DeleteObject(bmp);
        DeleteDC(dc);
        for color in [ACCENT, TEXT, CARD, BG] {
            assert!(
                result.iter().filter(|c| **c & 0xffffff == color).count() > 500,
                "missing {color:x}"
            );
        }
        if let Some(path) = std::env::var_os("KC_TEST_DASHBOARD_BGRA") {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .unwrap();
            std::io::Write::write_all(
                &mut file,
                std::slice::from_raw_parts(result.as_ptr().cast(), len * 4),
            )
            .unwrap();
        }
    }
}
