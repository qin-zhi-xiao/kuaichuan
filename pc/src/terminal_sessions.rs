//! Interactive terminals. Each ID owns its PTY and screen; old clients use "main".
use super::*;
use std::collections::{HashMap, HashSet};
use std::sync::{OnceLock, atomic::AtomicBool};

struct Session {
    writer: Box<dyn Write + Send>,
    screen: Arc<Mutex<(u64, String)>>,
    shell: String,
    running: Arc<AtomicBool>,
    exit_published: AtomicBool,
    /// 该会话 shell 的 PID。ConPTY 不支持原生 Ctrl+C，中断时据此找前台子进程树。
    pid: u32,
}
static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
static NEXT_FRAME: AtomicU64 = AtomicU64::new(0);
static CLOSED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
fn closed() -> &'static Mutex<HashSet<String>> { CLOSED.get_or_init(|| Mutex::new(HashSet::new())) }

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}
pub fn valid_sid(sid: &str) -> bool {
    !sid.is_empty() && sid.len() <= 64 &&
        sid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn check(sid: &str) -> Result<(), String> {
    if valid_sid(sid) { Ok(()) } else { Err("无效的终端会话编号".into()) }
}
fn next_frame() -> u64 {
    let now = now_ms() as u64;
    NEXT_FRAME.fetch_update(Ordering::SeqCst, Ordering::SeqCst,
        |v| Some(now.max(v + 1))).map(|old| now.max(old + 1)).unwrap()
}

// Pipe reads may end in the middle of a Chinese character.
fn decode(pending: &mut Vec<u8>, bytes: &[u8]) -> String {
    pending.extend_from_slice(bytes);
    let mut text = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => { text.push_str(s); pending.clear(); break; }
            Err(e) => {
                let n = e.valid_up_to();
                text.push_str(std::str::from_utf8(&pending[..n]).unwrap());
                pending.drain(..n);
                if let Some(bad) = e.error_len() {
                    text.push('\u{fffd}');
                    pending.drain(..bad);
                } else { break; }
            }
        }
    }
    text
}

#[cfg(windows)]
fn spawn(shell: &str) -> Result<Session, String> {
    let cmd = match shell {
        "cmd" => "cmd.exe /K".to_string(),
        "powershell" => "powershell.exe -NoLogo -NoProfile -NoExit -Command \"Import-Module PSReadLine -ErrorAction SilentlyContinue; if (Get-Module PSReadLine) { Set-PSReadLineOption -HistorySaveStyle SaveNothing }\"".to_string(),
        "gitbash" => format!("\"{}\" --norc --noprofile -i", bash_path()),
        _ => return Err("未知的终端环境".into()),
    };
    let p = pty::spawn(&cmd, TERM_COLS, TERM_ROWS)?;
    let screen = Arc::new(Mutex::new((0, String::new())));
    let output = screen.clone();
    let running = p.running;
    let reader_running = running.clone();
    let mut reader = p.reader;
    thread::spawn(move || {
        let mut vt = vt::Screen::new(TERM_COLS as usize, TERM_ROWS as usize);
        let mut buf = [0u8; 4096];
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    vt.feed(&decode(&mut pending, &buf[..n]));
                    if let Some(text) = vt.take_if_dirty() {
                        *output.lock().unwrap_or_else(|e| e.into_inner()) = (next_frame(), text);
                    }
                }
            }
        }
        reader_running.store(false, Ordering::SeqCst);
        // Publish a final frame even if EOF didn't change any character.
        let mut frame = output.lock().unwrap_or_else(|e| e.into_inner());
        frame.0 = next_frame();
        if frame.1.is_empty() { frame.1 = "终端进程已退出，请重启此窗口。".into(); }
    });
    Ok(Session { writer: Box::new(p.writer), screen, shell: shell.to_string(), running, exit_published: AtomicBool::new(false), pid: p.pid })
}
#[cfg(not(windows))]
fn spawn(_: &str) -> Result<Session, String> { Err("终端仅支持 Windows".into()) }

pub fn open(sid: &str) -> Result<(), String> {
    check(sid)?;
    let mut m = sessions().lock().map_err(|_| "terminal lock")?;
    if closed().lock().map_err(|_| "terminal lock")?.contains(sid) {
        return Err("此终端已关闭，请新建窗口".into());
    }
    if !m.contains_key(sid) {
        if m.len() >= 16 { return Err("最多同时打开 16 个终端，请先关闭不用的窗口".into()); }
        m.insert(sid.to_string(), spawn(&exec_shell_kind())?);
    }
    Ok(())
}
pub fn set_shell(sid: &str, shell: &str) -> Result<(), String> {
    check(sid)?;
    let mut m = sessions().lock().map_err(|_| "terminal lock")?;
    if !m.contains_key(sid) && m.len() >= 16 { return Err("终端数量已达上限".into()); }
    // Build first so failure doesn't destroy the working session.
    let new = spawn(shell)?;
    m.insert(sid.to_string(), new);
    closed().lock().map_err(|_| "terminal lock")?.remove(sid);
    Ok(())
}
// ConPTY 不是真正的控制台：AttachConsole 附加不进去（ERROR_ACCESS_DENIED），
// GenerateConsoleCtrlEvent 对它无效，往输入管道写 0x03 也只是个普通字符。
// 这是 Windows ConPTY 的已知限制，也是项目里 Ctrl+C 透传一直不生效的原因。
// 退而求其次：收到 Ctrl+C 时终止该会话 shell 派生的前台子进程树，
// 让 shell 回到提示符，效果等价于「中断当前命令」（对外部命令有效）。
#[repr(C)]
struct ProcessEntryW {
    dw_size: u32,
    cnt_usage: u32,
    process_id: u32,
    default_heap_id: usize,
    module_id: u32,
    cnt_threads: u32,
    parent_process_id: u32,
    pri_class_base: i32,
    flags: u32,
    exe_file: [u16; 260],
}
type RawHandle = *mut core::ffi::c_void;
#[link(name = "kernel32")]
extern "system" {
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> RawHandle;
    fn Process32FirstW(snap: RawHandle, entry: *mut ProcessEntryW) -> i32;
    fn Process32NextW(snap: RawHandle, entry: *mut ProcessEntryW) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> RawHandle;
    fn TerminateProcess(h: RawHandle, code: u32) -> i32;
    fn CloseHandle(h: RawHandle) -> i32;
}
const TH32CS_SNAPPROCESS: u32 = 0x2;
const PROCESS_TERMINATE: u32 = 0x1;
const STATUS_CONTROL_C_EXIT: u32 = 0xC000_013A;

/// 终止以 `root`（会话 shell）为根的整个子进程树，返回成功终止的个数。
fn interrupt_foreground(root: u32) -> u32 {
    if root == 0 { return 0; }
    let size = std::mem::size_of::<ProcessEntryW>() as u32;
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap as isize == -1 { return 0; }
        let mut list: Vec<(u32, u32)> = Vec::new();
        let mut e: ProcessEntryW = std::mem::zeroed();
        e.dw_size = size;
        if Process32FirstW(snap, &mut e) != 0 {
            loop {
                list.push((e.process_id, e.parent_process_id));
                e = std::mem::zeroed();
                e.dw_size = size;
                if Process32NextW(snap, &mut e) == 0 { break; }
            }
        }
        CloseHandle(snap);
        // 逐层找后代；shell 自己（root）绝不杀，否则整个会话就没了。
        let mut found: Vec<u32> = Vec::new();
        let mut frontier = vec![root];
        while !frontier.is_empty() {
            let mut next = Vec::new();
            for (pid, ppid) in &list {
                if frontier.contains(ppid) && *pid != root && !found.contains(pid) {
                    found.push(*pid);
                    next.push(*pid);
                }
            }
            frontier = next;
        }
        let mut killed = 0;
        for pid in found {
            let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if h.is_null() { continue; }
            if TerminateProcess(h, STATUS_CONTROL_C_EXIT) != 0 { killed += 1; }
            CloseHandle(h);
        }
        killed
    }
}

pub fn input(sid: &str, text: &str) -> Result<(), String> {
    open(sid)?;
    let mut m = sessions().lock().map_err(|_| "terminal lock")?;
    let s = m.get_mut(sid).ok_or("会话已关闭")?;
    if !s.running.load(Ordering::SeqCst) { return Err("终端进程已退出，请重启此窗口".into()); }
    // VT input preserves complete arrow-key sequences and control characters.
    // Ctrl+C (0x03) 单独处理：不写进管道，改为中断前台命令。
    let mut buf: Vec<u8> = Vec::with_capacity(text.len());
    for ch in text.chars() {
        if ch == '\u{3}' {
            if !buf.is_empty() {
                s.writer.write_all(&buf).map_err(|e| e.to_string())?;
                buf.clear();
            }
            s.writer.flush().map_err(|e| e.to_string())?;
            let n = interrupt_foreground(s.pid);
            klog(&format!("[term] Ctrl+C 中断会话 {} 的前台进程，终止 {} 个", sid, n));
        } else {
            let mut b = [0u8; 4];
            buf.extend_from_slice(ch.encode_utf8(&mut b).as_bytes());
        }
    }
    if !buf.is_empty() {
        s.writer.write_all(&buf).map_err(|e| e.to_string())?;
    }
    s.writer.flush().map_err(|e| e.to_string())
}
pub fn snapshot(sid: &str) -> Option<(u64, String)> {
    let m = sessions().lock().ok()?;
    let s = m.get(sid)?;
    let mut frame = s.screen.lock().ok()?;
    if !s.running.load(Ordering::SeqCst) && !s.exit_published.swap(true, Ordering::SeqCst) {
        frame.0 = next_frame();
        if frame.1.is_empty() { frame.1 = "终端进程已退出，请重启此窗口。".into(); }
    }
    Some(frame.clone())
}
pub fn close(sid: &str) -> Result<(), String> {
    check(sid)?;
    let mut m = sessions().lock().map_err(|_| "terminal lock")?;
    m.remove(sid);
    // A late screen poll or queued input must not recreate a closed terminal.
    closed().lock().map_err(|_| "terminal lock")?.insert(sid.to_string());
    Ok(())
}
pub fn running(sid: &str) -> bool {
    sessions().lock().ok().and_then(|m| m.get(sid).map(|s| s.running.load(Ordering::SeqCst))).unwrap_or(false)
}
pub fn list() -> Vec<(String, String)> {
    sessions().lock().unwrap_or_else(|e| e.into_inner()).iter()
        .map(|(id, s)| (id.clone(), s.shell.clone())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn utf8_survives_pipe_boundaries() {
        let bytes = "中文🙂".as_bytes();
        let mut pending = Vec::new();
        let mut text = String::new();
        for b in bytes { text.push_str(&decode(&mut pending, &[*b])); }
        assert_eq!(text, "中文🙂");
        assert!(pending.is_empty());
    }
    #[test]
    fn rejects_invalid_session_ids() {
        for sid in ["", "../x", "a b", "a&sid=b"] { assert!(!valid_sid(sid)); }
        assert!(valid_sid("s_test-123"));
    }
    fn wait_line(sid: &str, text: &str) {
        let until = Instant::now() + Duration::from_secs(12);
        loop {
            let frame = snapshot(sid).unwrap().1;
            if frame.lines().any(|l| l.trim() == text) { return; }
            assert!(Instant::now() < until, "terminal {} didn't print {:?}: {:?}", sid, text, frame);
            thread::sleep(Duration::from_millis(30));
        }
    }
    #[test]
    fn interactive_sessions_are_isolated_and_close_independently() {
        unsafe { pty::FreeConsole(); }
        let a = "test_isolation_a";
        let b = "test_isolation_b";
        set_shell(a, "cmd").unwrap();
        set_shell(b, "cmd").unwrap();
        input(a, "set KC_TEST=LEFT\r").unwrap();
        input(b, "set KC_TEST=RIGHT\r").unwrap();
        input(a, "echo %KC_TEST%\r").unwrap();
        input(b, "echo %KC_TEST%\r").unwrap();
        wait_line(a, "LEFT");
        wait_line(b, "RIGHT");
        assert!(!snapshot(a).unwrap().1.lines().any(|l| l.trim() == "RIGHT"));
        close(a).unwrap();
        assert!(snapshot(a).is_none());
        input(b, "echo STILL_ALIVE\r").unwrap();
        wait_line(b, "STILL_ALIVE");
        set_shell(b, "powershell").unwrap();
        input(b, "Write-Output ('POWER' + 'SHELL_OK')\r").unwrap();
        wait_line(b, "POWERSHELL_OK");
        close(b).unwrap();
    }
    #[test]
    fn ctrl_c_interrupts_running_command() {
        let sid = "test_ctrlc";
        set_shell(sid, "cmd").unwrap();
        input(sid, "ping -n 30 127.0.0.1\r").unwrap();
        thread::sleep(Duration::from_millis(1000));
        input(sid, "\u{3}").unwrap();
        thread::sleep(Duration::from_millis(200));
        input(sid, "echo INTERRUPTED\r").unwrap();
        wait_line(sid, "INTERRUPTED");
        close(sid).unwrap();
    }
}
