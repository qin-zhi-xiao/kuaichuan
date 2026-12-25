// cap.exe —— 抓整屏存 BMP：cap.exe 输出.bmp
// 用 GDI BitBlt 抓屏，用来核对排版 + 验证「录屏隐身」窗口是否真的抓不到
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::ptr;

type Hdc = isize;

const SRCCOPY: u32 = 0x00CC_0020;
const DIB_RGB_COLORS: u32 = 0;

#[repr(C)]
struct BitmapInfoHeader {
    size: u32,
    width: i32,
    height: i32,
    planes: u16,
    bit_count: u16,
    compression: u32,
    size_image: u32,
    x_ppm: i32,
    y_ppm: i32,
    clr_used: u32,
    clr_important: u32,
}
#[repr(C)]
struct BitmapInfo {
    header: BitmapInfoHeader,
    colors: [u32; 1],
}

#[link(name = "user32")]
extern "system" {
    fn GetDC(h: isize) -> Hdc;
    fn ReleaseDC(h: isize, hdc: Hdc) -> i32;
    fn GetSystemMetrics(i: i32) -> i32;
    fn SetProcessDPIAware() -> i32;
}
#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: Hdc) -> Hdc;
    fn CreateCompatibleBitmap(hdc: Hdc, w: i32, h: i32) -> isize;
    fn SelectObject(hdc: Hdc, o: isize) -> isize;
    fn BitBlt(dst: Hdc, x: i32, y: i32, w: i32, h: i32, src: Hdc, sx: i32, sy: i32, rop: u32) -> i32;
    fn GetDIBits(hdc: Hdc, bmp: isize, start: u32, lines: u32, bits: *mut u8, bi: *mut BitmapInfo, usage: u32) -> i32;
    fn DeleteObject(o: isize) -> i32;
    fn DeleteDC(hdc: Hdc) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(n: *const u16) -> isize;
}

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

fn main() {
    let out = std::env::args().nth(1).unwrap_or_else(|| "cap.bmp".to_string());
    let argv: Vec<String> = std::env::args().collect();
    let num = |i: usize, d: i32| -> i32 { argv.get(i).and_then(|s| s.parse().ok()).unwrap_or(d) };
    let rx = num(2, 0);
    let ry = num(3, 0);
    let rw = num(4, 0);
    let rh = num(5, 0);
    unsafe {
        // 不设 DPI 感知，抓到的就是缩放后的逻辑像素；我们要物理像素，所以设成感知
        // SetProcessDPIAware 在 user32，直接复用 GetModuleHandleW 只是为了拿句柄（未用到）
        let _ = GetModuleHandleW(ptr::null());
        SetProcessDPIAware();

        let sw = GetSystemMetrics(0);
        let sh = GetSystemMetrics(1);
        let (w, h) = if rw > 0 && rh > 0 { (rw, rh) } else { (sw, sh) };
        let (x0, y0) = (rx, ry);
        println!("屏幕 {}x{}  抓取区域 {}x{}+{}+{}", sw, sh, w, h, x0, y0);

        let screen = GetDC(0);
        let mem = CreateCompatibleDC(screen);
        let bmp = CreateCompatibleBitmap(screen, w, h);
        SelectObject(mem, bmp);
        let ok = BitBlt(mem, 0, 0, w, h, screen, x0, y0, SRCCOPY);
        println!("BitBlt={}", ok);

        let mut bi = BitmapInfo {
            header: BitmapInfoHeader {
                size: 40,
                width: w,
                height: -h, // 负数 = 自上而下
                planes: 1,
                bit_count: 32,
                compression: 0,
                size_image: (w * h * 4) as u32,
                x_ppm: 0,
                y_ppm: 0,
                clr_used: 0,
                clr_important: 0,
            },
            colors: [0],
        };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let lines = GetDIBits(mem, bmp, 0, h as u32, buf.as_mut_ptr(), &mut bi, DIB_RGB_COLORS);
        println!("GetDIBits 行数={}", lines);

        // 写 BMP：文件头 14 + 信息头 40 + 像素
        let pix = (w * h * 4) as u32;
        let mut file: Vec<u8> = Vec::with_capacity((54 + pix) as usize);
        file.extend_from_slice(b"BM");
        file.extend_from_slice(&(54 + pix).to_le_bytes());
        file.extend_from_slice(&0u32.to_le_bytes());
        file.extend_from_slice(&54u32.to_le_bytes());
        file.extend_from_slice(&40u32.to_le_bytes());
        file.extend_from_slice(&w.to_le_bytes());
        file.extend_from_slice(&(-h).to_le_bytes());
        file.extend_from_slice(&1u16.to_le_bytes());
        file.extend_from_slice(&32u16.to_le_bytes());
        file.extend_from_slice(&0u32.to_le_bytes());
        file.extend_from_slice(&pix.to_le_bytes());
        file.extend_from_slice(&[0u8; 16]);
        file.extend_from_slice(&buf);

        match std::fs::write(&out, &file) {
            Ok(_) => println!("已保存 {} ({:.1} KB)", out, file.len() as f64 / 1024.0),
            Err(e) => println!("写入失败: {}", e),
        }

        DeleteObject(bmp);
        DeleteDC(mem);
        ReleaseDC(0, screen);
        let _ = wide(""); // silence
    }
}
