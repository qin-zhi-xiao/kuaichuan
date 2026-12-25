use super::*;
use std::sync::atomic::AtomicBool;

struct TestServer {
    cfg: Config,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl TestServer {
    fn start() -> Self {
        Self::with_windows(None)
    }
    fn with_windows(windows: Option<Arc<console_lifetime::Windows>>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let cfg = Config {
            port: listener.local_addr().unwrap().port(),
            token: "local-http-test".into(), lan: windows.is_none(), unsafe_mode: false,
            timeout_ms: 5000, cloud: false, env_id: String::new(),
            api_key: String::new(), device_code: "test".into(), project: String::new(),
            gw: windows.is_some(), gw_url: String::new(), gw_fast: false,
        };
        listener.set_nonblocking(true).unwrap();
        let app = App {
            cfg: Arc::new(cfg.clone()), agents: Arc::new(Mutex::new(Vec::new())),
            #[cfg(not(windows))]
            windows,
        };
        let stop = Arc::new(AtomicBool::new(false));
        let stop_worker = stop.clone();
        let worker = thread::spawn(move || {
            while !stop_worker.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        // Match the blocking production listener even on Windows,
                        // where accepted sockets can inherit nonblocking mode.
                        stream.set_nonblocking(false).unwrap();
                        let app = app.clone();
                        thread::spawn(move || handle_conn(stream, app));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(2)),
                    Err(e) => panic!("test listener: {}", e),
                }
            }
        });
        Self { cfg, stop, worker: Some(worker) }
    }
    fn request(&self, method: &str, path: &str, body: &str, token: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", self.cfg.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let request = format!("{} {} HTTP/1.1\r\nHost: localhost\r\nX-KC-Token: {}\r\nContent-Length: {}\r\n\r\n{}",
            method, path, token, body.len(), body);
        stream.write_all(request.as_bytes()).unwrap();
        let raw = read_local_response(&mut stream).unwrap_or_else(|e| panic!("{} {}: {}", method, path, e));
        let (header, body) = raw.split_once("\r\n\r\n").unwrap();
        (header.split_whitespace().nth(1).unwrap().parse().unwrap(), body.to_string())
    }
    fn call(&self, method: &str, path: &str, body: &str) -> String {
        let (status, result) = self.request(method, path, body, &self.cfg.token);
        assert_eq!(status, 200, "{}", result);
        result
    }
    #[cfg(not(windows))]
    fn open_window(&self) -> TcpStream {
        let mut stream = TcpStream::connect(("127.0.0.1", self.cfg.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        write!(stream, "GET /console/window?t={} HTTP/1.1\r\nHost: localhost\r\n\r\n", self.cfg.token).unwrap();
        let mut data = Vec::new();
        while !data.ends_with(b"\n\n") {
            let mut byte = [0];
            stream.read_exact(&mut byte).unwrap();
            data.push(byte[0]);
            assert!(data.len() < 1024);
        }
        assert!(data.starts_with(b"HTTP/1.1 200 OK"));
        assert!(String::from_utf8(data).unwrap().contains("text/event-stream"));
        stream
    }
    fn wait_line(&self, sid: &str, expected: &str) {
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let r = self.call("GET", &format!("/screen?sid={}", sid), "");
            let screen = json_str(&r, "screen").unwrap();
            if screen.lines().any(|l| l.trim() == expected) { break; }
            assert!(Instant::now() < until, "missing {}: {}", expected, screen);
            thread::sleep(Duration::from_millis(10));
        }
    }
}
impl Drop for TestServer {
    fn drop(&mut self) {
        let _ = terminal_sessions::close("http_test_a");
        let _ = terminal_sessions::close("http_test_b");
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() { worker.join().unwrap(); }
    }
}

#[test]
#[ignore = "starts a loopback HTTP server in an isolated child process"]
fn console_exit_releases_listener() {
    // watch() exits the process, so keep it out of the main test runner.
    const CHILD: &str = "KC_TEST_WINDOW_CHILD";
    if env::var_os(CHILD).is_some() {
        let lan = TestServer::start();
        #[cfg(windows)]
        {
            assert_eq!(lan.request("GET", "/", "", &lan.cfg.token).0, 404);
            assert_eq!(lan.request("GET", "/console/window", "", &lan.cfg.token).0, 404);
        }
        #[cfg(not(windows))]
        {
            assert!(!lan.call("GET", "/", "").contains("new EventSource"));
            assert_eq!(lan.request("GET", "/console/window", "", &lan.cfg.token).0, 403);
        }
        drop(lan);

        let windows = Arc::new(console_lifetime::Windows::new());
        let server = TestServer::with_windows(Some(windows.clone()));
        console_lifetime::watch(windows.clone());
        *POLLED.lock().unwrap() = true; // Never query the live gateway.
        assert_eq!(server.request("GET", "/console/window", "", "").0, 401);
        assert!(!server.request("GET", "/", "", "").1.contains("new EventSource"));
        for bound in [false, true] {
            *IS_BOUND.lock().unwrap() = bound;
            let (status, html) = server.request("GET", "/?t=local-http-test", "", "");
            #[cfg(windows)]
            {
                assert_eq!(status, 404);
                assert!(html.is_empty());
                assert_eq!(server.request("GET", "/console/window", "", &server.cfg.token).0, 404);
            }
            #[cfg(not(windows))]
            assert!(status == 200 && html.contains("new EventSource"));
        }
        #[cfg(windows)]
        let open = || windows.attach().unwrap();
        #[cfg(not(windows))]
        let open = || server.open_window();
        let first = open();
        let second = open();
        drop(first);
        thread::sleep(Duration::from_secs(5));
        drop(second);
        thread::sleep(Duration::from_millis(500));
        let refreshed = open();
        thread::sleep(Duration::from_secs(5));
        assert_eq!(server.request("GET", "/ping", "", "").0, 200);
        println!("LAST_CLOSE {} {}", server.cfg.port, now_ms());
        std::io::stdout().flush().unwrap();
        drop(refreshed);
        thread::sleep(Duration::from_secs(8));
        panic!("process still running after last close");
    }
    let mut child = Command::new(env::current_exe().unwrap())
        .args(["--exact", "integration_tests::console_exit_releases_listener", "--ignored", "--nocapture"])
        .env(CHILD, "1").stdout(Stdio::piped()).spawn().unwrap();
    let start = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if start.elapsed() > Duration::from_secs(25) {
            let _ = child.kill();
            let _ = child.wait();
            panic!("window lifetime test timed out");
        }
        thread::sleep(Duration::from_millis(50));
    }
    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{stdout}");
    let mut fields = stdout.split_once("LAST_CLOSE ")
        .unwrap_or_else(|| panic!("premature exit after {:?}: {stdout}", start.elapsed()))
        .1.split_whitespace();
    let port = fields.next().unwrap().parse::<u16>().unwrap();
    let elapsed = now_ms() - fields.next().unwrap().parse::<u128>().unwrap();
    assert!((4000..8000).contains(&elapsed), "exit took {elapsed} ms");
    let _rebound = TcpListener::bind(("127.0.0.1", port)).unwrap();
    println!("last window closed → process exited and port rebound in {elapsed} ms");
}

#[test]
#[ignore = "starts loopback HTTP server and local Windows terminals"]
fn lan_terminal_and_config_rpc_use_authenticated_routes() {
    let server = TestServer::start();
    assert_eq!(server.request("GET", "/sessions", "", "wrong").0, 401);
    server.call("POST", "/shell", r#"{"sid":"http_test_a","shell":"cmd"}"#);
    server.call("POST", "/shell", r#"{"sid":"http_test_b","shell":"cmd"}"#);
    server.call("POST", "/input", r#"{"sid":"http_test_a","text":"set KC_ROUTE=HTTP_LEFT\r"}"#);
    server.call("POST", "/input", r#"{"sid":"http_test_b","text":"set KC_ROUTE=HTTP_RIGHT\r"}"#);
    let start = Instant::now();
    server.call("POST", "/input", r#"{"sid":"http_test_a","text":"echo %KC_ROUTE%\r"}"#);
    server.wait_line("http_test_a", "HTTP_LEFT");
    println!("local HTTP input-to-frame observed {} ms (10ms polling)", start.elapsed().as_millis());
    server.call("POST", "/input", r#"{"sid":"http_test_b","text":"echo %KC_ROUTE%\r"}"#);
    server.wait_line("http_test_b", "HTTP_RIGHT");
    let screen = server.call("GET", "/screen?sid=http_test_b", "");
    assert_eq!(json_num(&screen, "sessionProtocol"), Some(1));
    let denied = config_rpc(&server.cfg, r#"{"action":"config_write","id":"outside_allowlist","content":"test"}"#).unwrap();
    assert!(denied.contains("\"ok\":false"));
    assert!(config_rpc(&server.cfg, r#"{"action":"exec","cmd":"echo forbidden"}"#).is_err());
    server.call("POST", "/session_close", r#"{"sid":"http_test_a"}"#);
    assert!(!server.call("GET", "/sessions", "").contains("http_test_a"));
    assert_eq!(server.request("GET", "/screen?sid=http_test_a", "", &server.cfg.token).0, 400);
    server.call("POST", "/input", r#"{"sid":"http_test_b","text":"echo SURVIVOR\r"}"#);
    server.wait_line("http_test_b", "SURVIVOR");
    assert_eq!(server.request("POST", "/session_close", r#"{"sid":"main"}"#, &server.cfg.token).0, 400);
}
