//! Track the native window directly on Windows, and loopback documents elsewhere.
#[cfg(not(windows))]
use std::io::{Read, Write};
#[cfg(not(windows))]
use std::net::TcpStream;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const GRACE: Duration = Duration::from_secs(4);
const STARTUP: Duration = Duration::from_secs(60);
#[cfg(not(windows))]
pub const SCRIPT: &str = r#"
<div style="color:#a6b6cc;font-size:13px;margin:12px 0">关闭最后一个控制台窗口后，快传将退出并断开终端。要保持连接，请最小化。</div>
<script>
(() => {
  const token = new URLSearchParams(location.search).get('t');
  if (!token) return;
  let connection;
  function open() {
    if (connection) return;
    connection = new EventSource('/console/window?t=' + encodeURIComponent(token));
  }
  window.addEventListener('pagehide', () => {
    if (connection) connection.close();
    connection = null;
  });
  window.addEventListener('pageshow', open);
  open();
})();
</script>"#;

struct State {
    count: usize,
    deadline: Option<Instant>,
    stopping: bool,
}

pub struct Windows(Mutex<State>);

impl Windows {
    pub fn new() -> Self {
        Self(Mutex::new(State {
            count: 0,
            deadline: Some(Instant::now() + STARTUP),
            stopping: false,
        }))
    }

    pub(super) fn attach(&self) -> Option<Lease<'_>> {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.stopping {
            return None;
        }
        state.count += 1;
        state.deadline = None;
        Some(Lease(self))
    }

    pub(super) fn expired(&self, now: Instant) -> bool {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.deadline.is_some_and(|t| now >= t) {
            state.stopping = true;
        }
        state.stopping
    }
}

pub(super) struct Lease<'a>(&'a Windows);

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let windows = self.0;
        let mut state = windows.0.lock().unwrap_or_else(|e| e.into_inner());
        state.count -= 1;
        if state.count == 0 {
            state.deadline = Some(Instant::now() + GRACE);
        }
    }
}

#[cfg(not(windows))]
pub fn serve(mut stream: TcpStream, windows: &Windows) {
    let Some(_lease) = windows.attach() else {
        return;
    };
    if stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .is_err()
        || stream
            .set_read_timeout(Some(Duration::from_secs(1)))
            .is_err()
    {
        return;
    }
    let header = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nretry: 600\n\n";
    if stream.write_all(header).is_err() {
        return;
    }
    // A minimized browser can throttle JS timers; only a closed socket
    // relinquishes the lease. A dropped connection reconnects during GRACE.
    let mut buf = [0; 1];
    loop {
        match stream.read(&mut buf) {
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                ) =>
            {
                if stream.write_all(b": alive\n\n").is_err() {
                    break;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            _ => break,
        }
    }
}

pub fn watch(windows: Arc<Windows>) {
    thread::spawn(move || {
        while !windows.expired(Instant::now()) {
            thread::sleep(Duration::from_millis(100));
        }
        super::klog("[console] 控制台已全部关闭或启动超时，快传退出");
        // 退出前先通知云端「我下线了」：手机端立刻看到离线，不用等心跳过期。
        // 最多等 2 秒（gw_call_timeout），网络不通也不能拖住退出。
        let offline = thread::spawn(super::send_offline);
        // Do not wait for a blocked terminal write or cloud long poll.
        thread::spawn(|| {
            for (sid, _) in super::terminal_sessions::list() {
                let _ = super::terminal_sessions::close(&sid);
            }
            super::agent_run_stop();
            super::agent_pty_reset();
            super::term_reset();
        });
        let _ = offline.join();
        thread::sleep(Duration::from_millis(350));
        std::process::exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_minimize_and_multiple_windows() {
        let windows = Windows::new();
        let first = windows.attach().unwrap();
        let second = windows.attach().unwrap();
        drop(first);
        assert!(!windows.expired(Instant::now() + STARTUP));
        drop(second);
        assert!(!windows.expired(Instant::now() + Duration::from_secs(2)));
        let reloaded = windows.attach().unwrap();
        assert!(!windows.expired(Instant::now() + STARTUP));
        drop(reloaded);
        assert!(windows.expired(Instant::now() + GRACE));
        assert!(windows.attach().is_none());
    }

    #[test]
    fn missing_browser_is_not_a_permanent_background_service() {
        let windows = Windows::new();
        assert!(!windows.expired(Instant::now() + GRACE));
        assert!(windows.expired(Instant::now() + STARTUP));
    }
}
