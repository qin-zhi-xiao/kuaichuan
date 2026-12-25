//! Codex uses stdin for user text. Only the final answer may reach the client.
use super::*;

pub fn matches(exe: &str) -> bool {
    let name = Path::new(exe).file_name().unwrap_or_default().to_string_lossy();
    matches!(name.to_ascii_lowercase().as_str(), "codex" | "codex cli" | "codex.exe" | "codex.cmd" | "codex.bat")
}

fn command() -> Result<Command, String> {
    // Resolve from the installed agent list, not a caller-provided executable path.
    let shim = agent_bin("codex");
    let mut cmd = if let Some(js) = npm_cmd_entry(&shim) {
        let mut c = Command::new(node_near(&shim).ok_or("找不到 Node.js，请检查 Codex CLI 安装")?);
        c.arg(js);
        c
    } else {
        Command::new(which_exe("codex.exe").ok_or("找不到 Codex CLI，请检查电脑上的安装")?)
    };
    cmd.args(["exec", "--skip-git-repo-check", "--color", "never", "-"]);
    no_window(&mut cmd);
    Ok(cmd)
}

/// Probe the same filesystem and CLI installation as a real request, without
/// sending a prompt, printing credentials, or changing the user's permissions.
pub fn check() -> i32 {
    let Some(root) = env::var_os("CODEX_HOME").map(std::path::PathBuf::from)
        .or_else(|| env::var_os("USERPROFILE").map(|p| Path::new(&p).join(".codex"))) else { return 10 };
    let arg0 = root.join("tmp").join("arg0");
    if std::fs::create_dir_all(&arg0).is_err() { return 11; }
    let probe = arg0.join(format!("kc-check-{}-{}", std::process::id(), now_ms()));
    if std::fs::create_dir(&probe).is_err() { return 11; }
    if std::fs::remove_dir(&probe).is_err() { return 12; }
    let Ok(mut cmd) = command() else { return 13 };
    match cmd.arg("--help").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status() {
        Ok(status) if status.success() => 0,
        _ => 14,
    }
}

fn answer(success: bool, stdout: &[u8], stderr: &[u8]) -> Result<String, String> {
    if success {
        let reply = strip_ansi(&String::from_utf8_lossy(stdout));
        if !reply.trim().is_empty() {
            return Ok(reply.trim().to_owned());
        }
    }
    // stderr can contain the full conversation, paths and provider details.
    let diagnostic = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if diagnostic.contains("missing environment variable") {
        return Err("Codex CLI 未收到服务商所需环境变量。请从已配置的 Windows 用户桌面重新启动快传。".into());
    }
    if diagnostic.contains("os error 5") || diagnostic.contains("access is denied") || diagnostic.contains("拒绝访问") {
        return Err("Codex CLI 初始化被 Windows 拒绝。请从用户程序目录的快传快捷方式启动，检查 .codex 目录可写性。".into());
    }
    if diagnostic.contains("401 unauthorized") || diagnostic.contains("not logged in") {
        return Err("Codex CLI 认证失败，请在电脑端检查登录或服务商配置。".into());
    }
    if success { Err("Codex CLI 没有返回正文。".into()) }
    else { Err("Codex CLI 执行失败，请在电脑端检查服务商连接和配置。".into()) }
}

pub fn run(prompt: &str, timeout_ms: u64) -> Result<String, String> {
    run_with(command()?, prompt, timeout_ms)
}

fn run_with(mut cmd: Command, prompt: &str, timeout_ms: u64) -> Result<String, String> {
    if prompt.trim().is_empty() || prompt.len() > 256 * 1024 {
        return Err("Codex 消息为空或过长".into());
    }
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("Codex CLI 启动失败：{}", e))?;
    let mut input = child.stdin.take().ok_or("无法打开 Codex 输入")?;
    let prompt = prompt.to_owned();
    let writer = thread::spawn(move || input.write_all(prompt.as_bytes()));
    fn drain(mut pipe: impl Read + Send + 'static) -> thread::JoinHandle<std::io::Result<Vec<u8>>> {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            pipe.by_ref().take(2 * 1024 * 1024).read_to_end(&mut bytes)?;
            std::io::copy(&mut pipe, &mut std::io::sink())?;
            Ok(bytes)
        })
    }
    let out = drain(child.stdout.take().ok_or("无法打开 Codex 输出")?);
    let err = drain(child.stderr.take().ok_or("无法打开 Codex 诊断输出")?);
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < Duration::from_millis(timeout_ms) =>
                thread::sleep(Duration::from_millis(60)),
            other => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(if other.is_err() { "Codex CLI 等待失败" } else { "Codex CLI 响应超时" }.into());
            }
        }
    };
    if !matches!(writer.join(), Ok(Ok(()))) && status.success() {
        return Err("消息未完整送达 Codex CLI".into());
    }
    let stdout = out.join().ok().and_then(Result::ok).ok_or("读取 Codex 输出失败")?;
    let stderr = err.join().ok().and_then(Result::ok).ok_or("读取 Codex 诊断失败")?;
    answer(status.success(), &stdout, &stderr)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_npm_and_display_names() {
        for name in ["Codex CLI", "codex", "codex.exe", "codex.cmd"] {
            assert!(super::matches(name));
        }
        assert!(!super::matches("not-codex.cmd"));
    }
    #[test]
    fn separates_failures_and_warnings() {
        let err = answer(false, b"partial", b"private prompt\napp-server client: os error 5").unwrap_err();
        assert!(err.contains("Windows"));
        assert!(!err.contains("private"));
        assert!(answer(false, b"", b"Missing environment variable: example").unwrap_err().contains("环境变量"));
        assert_eq!(answer(true, b"hello\n", b"warning").unwrap(), "hello");
        assert!(answer(true, b"", b"diagnostics").is_err());
    }
    #[test]
    fn pipes_unicode_and_metacharacters_without_shell_interpretation() {
        let mut cmd = Command::new("node.exe");
        cmd.args(["-e", "process.stderr.write('warning');process.stdin.pipe(process.stdout)"]);
        no_window(&mut cmd);
        let input = "你好\n\"quoted\" & %USERPROFILE% | < >";
        assert_eq!(run_with(cmd, input, 5000).unwrap(), input);
    }
    #[test]
    fn nonzero_exit_rejects_partial_answer() {
        let mut cmd = Command::new("node.exe");
        cmd.args(["-e", "process.stdin.resume();process.stdout.write('partial');process.stderr.write('os error 5');process.exitCode=1"]);
        no_window(&mut cmd);
        assert!(run_with(cmd, "test", 5000).unwrap_err().contains("Windows"));
    }
}
