// 每家 CLI Agent 的「专属设置页」字段定义（单一事实来源）。
//
// 设计原则：
// 1. 快传只暴露各家原生配置里的非敏感字段，绝不写死 --yolo / --auto 之类权限标志，
//    也不替用户决定权限模式；具体语义由各家 Agent 自己解释。
// 2. 字段定义放这里，手机端纯渲染；新增一家 = 加一条 profile + AGENTS + config_allowlist()。
// 3. 读写按格式精确定位，保留注释与密钥行；定位不到才按格式安全追加，绝不整文件覆盖。

#[derive(Clone, Copy)]
pub struct ProfileField {
    pub key: &'static str,
    pub label: &'static str,
    pub kind: &'static str, // "select" | "text" | "bool" | "int"
    pub path: &'static str, // 点分路径，最多两段，如 "permissions.defaultMode" / "model"
    pub options: &'static [&'static str],
    pub hint: &'static str,
}

#[derive(Clone, Copy)]
pub struct AgentProfile {
    pub id: &'static str,        // 与 AGENTS 里的名称一致
    pub config_id: &'static str, // 对应 config_allowlist().id，供「原始配置」兜底
    pub summary: &'static str,
    pub fields: &'static [ProfileField],
}

pub fn profiles() -> Vec<AgentProfile> {
    vec![
        AgentProfile {
            id: "Claude Code",
            config_id: "claude-settings",
            summary: "权限模式与界面设置写在 .claude/settings.json，改动在下一次提问生效。",
            fields: &[
                ProfileField { key: "defaultMode", label: "权限模式", kind: "select", path: "permissions.defaultMode",
                    options: &["default", "acceptEdits", "plan", "bypassPermissions"],
                    hint: "由 Claude Code 自身执行；bypassPermissions 为跳过确认，请自行选择" },
                ProfileField { key: "includeCoAuthoredBy", label: "写入 Co-Authored-By", kind: "bool",
                    path: "includeCoAuthoredBy", options: &[], hint: "提交信息里是否附带 AI 署名" },
                ProfileField { key: "theme", label: "主题", kind: "select", path: "theme",
                    options: &["dark", "light"], hint: "终端界面主题" },
            ],
        },
        AgentProfile {
            id: "Codex CLI",
            config_id: "codex-config",
            summary: "审批与沙箱策略写在 .codex/config.toml，快传不注入任何权限标志。",
            fields: &[
                ProfileField { key: "approval_policy", label: "命令审批", kind: "select", path: "approval_policy",
                    options: &["untrusted", "on-failure", "on-request", "never"],
                    hint: "Codex 原生审批策略；never 表示不弹确认" },
                ProfileField { key: "sandbox_mode", label: "沙箱模式", kind: "select", path: "sandbox_mode",
                    options: &["read-only", "workspace-write", "danger-full-access"],
                    hint: "Codex 原生沙箱级别" },
                ProfileField { key: "model", label: "默认模型", kind: "text", path: "model",
                    options: &[], hint: "留空则沿用 Codex 自身默认" },
                ProfileField { key: "model_reasoning_effort", label: "推理强度", kind: "select",
                    path: "model_reasoning_effort", options: &["minimal", "low", "medium", "high"], hint: "" },
            ],
        },
        AgentProfile {
            id: "Kimi Code",
            config_id: "kimi-config",
            summary: "Kimi Code 的权限与模型写在 ~/.kimi-code/config.toml；-p 模式与 yolo 参数互斥，故快传只改配置。",
            fields: &[
                ProfileField { key: "default", label: "权限模式", kind: "select", path: "permissions.default",
                    options: &["default", "yolo", "plan"], hint: "Kimi Code 原生权限模式，由用户自行选择" },
                ProfileField { key: "model", label: "默认模型", kind: "text", path: "model",
                    options: &[], hint: "例如 kimi-k2-thinking 等官方模型名" },
            ],
        },
        AgentProfile {
            id: "Qoder CLI",
            config_id: "qoder-settings",
            summary: "用户设置写在 ~/.qoder/settings.json，权限模式由 Qoder 自己执行。",
            fields: &[
                ProfileField { key: "defaultMode", label: "权限模式", kind: "select", path: "permissions.defaultMode",
                    options: &["default", "acceptEdits", "plan", "bypassPermissions"], hint: "Qoder 原生模式" },
                ProfileField { key: "model", label: "默认模型", kind: "text", path: "model",
                    options: &[], hint: "" },
            ],
        },
        AgentProfile {
            id: "OpenCode",
            config_id: "opencode-config",
            summary: "配置在 ~/.config/opencode/opencode.json（或 .jsonc），支持注释。",
            fields: &[
                ProfileField { key: "model", label: "默认模型", kind: "text", path: "model",
                    options: &[], hint: "格式 provider/model" },
                ProfileField { key: "edit", label: "文件编辑权限", kind: "select", path: "permission.edit",
                    options: &["allow", "ask", "deny"], hint: "OpenCode 原生权限规则" },
            ],
        },
        AgentProfile {
            id: "Antigravity",
            config_id: "agy-settings",
            summary: "配置在 ~/.gemini/antigravity-cli/settings.json，权限模式由 agy 自己执行。",
            fields: &[
                ProfileField { key: "defaultMode", label: "权限模式", kind: "select", path: "permissions.defaultMode",
                    options: &["default", "acceptEdits", "plan", "bypassPermissions"], hint: "Antigravity 原生模式" },
                ProfileField { key: "model", label: "默认模型", kind: "text", path: "model",
                    options: &[], hint: "" },
            ],
        },
        AgentProfile {
            id: "ZCode",
            config_id: "zcode-config",
            summary: "ZCode 自带 build/edit/plan/yolo/guarded 五种模式，默认 yolo；在此选择你想要的模式。",
            fields: &[
                ProfileField { key: "mode", label: "运行模式", kind: "select", path: "mode",
                    options: &["build", "edit", "plan", "yolo", "guarded"],
                    hint: "ZCode 原生 --mode 对应的配置项" },
                ProfileField { key: "model", label: "默认模型", kind: "text", path: "model",
                    options: &[], hint: "" },
            ],
        },
        AgentProfile {
            id: "Hermes",
            config_id: "hermes-config",
            summary: "配置在 %LOCALAPPDATA%\\hermes\\config.yaml，支持嵌套缩进。",
            fields: &[
                ProfileField { key: "default", label: "默认模型", kind: "text", path: "model.default",
                    options: &[], hint: "例如 provider/model" },
                ProfileField { key: "reasoning_effort", label: "推理强度", kind: "select",
                    path: "agent.reasoning_effort", options: &["low", "medium", "high"], hint: "" },
                ProfileField { key: "max_turns", label: "最大轮次", kind: "int", path: "agent.max_turns",
                    options: &[], hint: "" },
            ],
        },
        AgentProfile {
            id: "Gemini CLI",
            config_id: "gemini-settings",
            summary: "设置写在 ~/.gemini/settings.json；权限模式由 Gemini CLI 自身决定，快传不注入 --yolo 等标志。",
            fields: &[
                ProfileField { key: "name", label: "默认模型", kind: "text", path: "model.name",
                    options: &[], hint: "例如 gemini-2.5-pro；CLI 的 --model 可临时覆盖" },
                ProfileField { key: "disableYoloMode", label: "禁用 YOLO 模式", kind: "bool",
                    path: "security.disableYoloMode", options: &[],
                    hint: "开启后即使通过 --yolo 也不放行，由 Gemini CLI 执行" },
                ProfileField { key: "format", label: "输出格式", kind: "select", path: "output.format",
                    options: &["text", "json"], hint: "" },
                ProfileField { key: "theme", label: "主题", kind: "text", path: "ui.theme",
                    options: &[], hint: "Gemini CLI 主题名，留空沿用默认" },
                ProfileField { key: "vimMode", label: "Vim 键位", kind: "bool", path: "general.vimMode",
                    options: &[], hint: "" },
            ],
        },
        AgentProfile {
            id: "Aider",
            config_id: "aider-conf",
            summary: "配置在 ~/.aider.conf.yml；所有开关都是 Aider 原生选项，快传不替你自动放行。",
            fields: &[
                ProfileField { key: "model", label: "主模型", kind: "text", path: "model",
                    options: &[], hint: "例如 gpt-5 / claude-sonnet-4" },
                ProfileField { key: "weak-model", label: "辅助模型", kind: "text", path: "weak-model",
                    options: &[], hint: "用于提交信息与聊天历史摘要" },
                ProfileField { key: "edit-format", label: "编辑格式", kind: "text", path: "edit-format",
                    options: &[], hint: "如 whole / diff / architect；留空按模型默认" },
                ProfileField { key: "auto-commits", label: "自动提交", kind: "bool", path: "auto-commits",
                    options: &[], hint: "Aider 原生 Git 自动提交开关" },
                ProfileField { key: "yes-always", label: "总是自动确认", kind: "bool", path: "yes-always",
                    options: &[], hint: "对应原生 --yes-always；请自行决定是否开启" },
            ],
        },
        AgentProfile {
            id: "Cursor CLI",
            config_id: "cursor-cli-config",
            summary: "配置在 ~/.cursor/cli-config.json；模型由 CLI 的 /model 管理，此处只改原生设置。",
            fields: &[
                ProfileField { key: "approvalMode", label: "审批模式", kind: "select", path: "approvalMode",
                    options: &["allowlist", "auto-review", "unrestricted"],
                    hint: "Cursor 原生审批档位；unrestricted 放开全部工具调用" },
                ProfileField { key: "mode", label: "沙箱模式", kind: "select", path: "sandbox.mode",
                    options: &["disabled", "enabled"], hint: "" },
                ProfileField { key: "vimMode", label: "Vim 键位", kind: "bool", path: "editor.vimMode",
                    options: &[], hint: "" },
                ProfileField { key: "maxMode", label: "最大模式", kind: "bool", path: "maxMode",
                    options: &[], hint: "更高 responses 质量，消耗更多额度" },
                ProfileField { key: "notifications", label: "完成提醒", kind: "bool", path: "notifications",
                    options: &[], hint: "结束后发送终端通知" },
                ProfileField { key: "hints", label: "CLI 提示", kind: "bool", path: "hints",
                    options: &[], hint: "" },
            ],
        },
    ]
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(c),
        }
    }
    out
}

pub fn profiles_json() -> String {
    let mut items: Vec<String> = Vec::new();
    for p in profiles() {
        let mut fs = Vec::new();
        for f in p.fields {
            let opts: Vec<String> = f.options.iter().map(|o| format!("\"{}\"", json_escape(o))).collect();
            fs.push(format!(
                "{{\"key\":\"{}\",\"label\":\"{}\",\"kind\":\"{}\",\"path\":\"{}\",\"options\":[{}],\"hint\":\"{}\"}}",
                json_escape(f.key), json_escape(f.label), json_escape(f.kind),
                json_escape(f.path), opts.join(","), json_escape(f.hint)
            ));
        }
        items.push(format!(
            "{{\"id\":\"{}\",\"configId\":\"{}\",\"summary\":\"{}\",\"fields\":[{}]}}",
            json_escape(p.id), json_escape(p.config_id), json_escape(p.summary), fs.join(",")
        ));
    }
    format!("{{\"ok\":true,\"profiles\":[{}]}}", items.join(","))
}

// ---------- 行级精确读写 ----------

#[derive(Clone, Copy, PartialEq)]
enum Style { Json, Toml, Yaml }

struct Hit {
    line: usize,
    start: usize, // 值在行内的字节起点
    end: usize,   // 值在行内的字节终点
    raw: String,
}

struct Parsed {
    style: Style,
    lines: Vec<String>,
    hits: Vec<(Vec<String>, Hit)>,
    sections: Vec<(Vec<String>, usize)>, // 段路径 → 打开该段的行号
    closes: Vec<usize>,                  // 容器结束行号（JSON 的 }）
}

fn detect_style(text: &str, file: &str) -> Style {
    // 空文件/新文件按扩展名决定格式，避免把刚创建的 .json 当成 YAML
    if let Some(ext) = std::path::Path::new(file).extension().and_then(|s| s.to_str()) {
        match ext.to_lowercase().as_str() {
            "json" | "jsonc" => return Style::Json,
            "toml" => return Style::Toml,
            "yaml" | "yml" => return Style::Yaml,
            _ => {}
        }
    }
    let has_toml = text.lines().any(|l| {
        let t = l.trim();
        t.starts_with('[') && t.ends_with(']') && !t.contains('=') && !t.contains(':')
    });
    if has_toml { return Style::Toml; }
    if text.contains('{') && text.contains('"') { return Style::Json; }
    Style::Yaml
}

fn strip_inline_comment(s: &str) -> &str {
    let b = s.as_bytes();
    let mut quote = false;
    for i in 0..b.len() {
        let c = b[i];
        if c == b'"' || c == b'\'' {
            if i == 0 || b[i - 1] != b'\\' { quote = !quote; }
            continue;
        }
        if quote { continue; }
        if c == b'/' && i + 1 < b.len() && b[i + 1] == b'/' && i > 0 && (b[i - 1] == b' ' || b[i - 1] == b'\t') {
            return s[..i].trim_end();
        }
        if c == b'#' && i > 0 && (b[i - 1] == b' ' || b[i - 1] == b'\t') {
            return s[..i].trim_end();
        }
    }
    s.trim_end()
}

fn unquote(s: &str) -> String {
    let t = s.trim().trim_end_matches(',').trim();
    if t.len() >= 2 && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\''))) {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

/// 在一段文本里找第一个引号外的 ':' 或 '='，返回 (key, 值起点, 值终点, 值原串)
fn key_val(seg: &str, sep_chars: &[u8]) -> Option<(String, usize, usize, String)> {
    let b = seg.as_bytes();
    let mut quote = false;
    let mut sep = None;
    for i in 0..b.len() {
        let c = b[i];
        if c == b'"' || c == b'\'' {
            if i == 0 || b[i - 1] != b'\\' { quote = !quote; }
            continue;
        }
        if !quote && sep_chars.contains(&c) { sep = Some(i); break; }
    }
    let i = sep?;
    let raw_key = seg[..i].trim().trim_matches('"').trim_matches('\'').trim();
    if raw_key.is_empty() { return None; }
    let rest = seg[i + 1..].trim_start();
    let val_start = seg.len() - rest.len();
    let mut val = strip_inline_comment(rest).trim_end_matches(',').trim_end().to_string();
    if val.is_empty() { return None; }
    if val.starts_with('"') || val.starts_with('\'') {
        let q = val.chars().next().unwrap();
        if let Some(end) = val[1..].find(q) {
            val = val[..end + 2].to_string();
        }
    }
    Some((raw_key.to_string(), val_start, val_start + val.len(), val))
}

fn parse(text: &str, file: &str) -> Parsed {
    let style = detect_style(text, file);
    let lines: Vec<String> = text.lines().map(|s| s.to_string()).collect();
    let mut hits: Vec<(Vec<String>, Hit)> = Vec::new();
    let mut sections: Vec<(Vec<String>, usize)> = Vec::new();
    let mut closes: Vec<usize> = Vec::new();

    match style {
        Style::Toml => {
            let mut sec: Vec<String> = Vec::new();
            for (i, raw) in lines.iter().enumerate() {
                let lead = raw.len() - raw.trim_start_matches(' ').len();
                let t = raw.trim();
                if t.is_empty() || t.starts_with('#') { continue; }
                if t.starts_with('[') && t.ends_with(']') && !t.contains('=') && !t.contains(':') {
                    sec = t[1..t.len() - 1].trim().split('.')
                        .map(|s| s.trim().trim_matches('"').to_string()).collect();
                    sections.push((sec.clone(), i));
                } else if let Some((k, a, b, v)) = key_val(t, &[b'=']) {
                    let mut p = sec.clone();
                    p.push(k);
                    hits.push((p, Hit { line: i, start: a + lead, end: b + lead, raw: v }));
                }
            }
        }
        Style::Json => {
            let mut stack: Vec<(String, usize)> = Vec::new(); // (容器键, 打开行)
            for (i, raw) in lines.iter().enumerate() {
                let lead = raw.len() - raw.trim_start_matches(' ').len();
                let t = raw.trim();
                if t.is_empty() || t.starts_with("//") { continue; }
                if (t.starts_with('}') || t.starts_with(']')) && !t.starts_with('{') {
                    stack.pop();
                    closes.push(i);
                    continue;
                }
                if let Some((k, a, b, v)) = key_val(t, &[b':']) {
                    let mut path: Vec<String> = stack.iter().map(|(s, _)| s.clone()).collect();
                    path.push(k.clone());
                    let after = t[a..].trim_start();
                    if after.starts_with('{') {
                        if after[1..].contains(':') {
                            // 单行内联对象：如 "permissions": { "defaultMode": "default" },
                            let inner = &after[1..];
                            if let Some((ck, ca, cb, cv)) = key_val(inner, &[b':']) {
                                let mut sub = path.clone();
                                sub.push(ck);
                                let base = lead + a + 1;
                                hits.push((sub, Hit { line: i, start: base + ca, end: base + cb, raw: cv }));
                            }
                            closes.push(i);
                        } else {
                            sections.push((path.clone(), i));
                            stack.push((k, i));
                        }
                    } else {
                        hits.push((path, Hit { line: i, start: a + lead, end: b + lead, raw: v }));
                    }
                }
            }
        }
        Style::Yaml => {
            let mut stack: Vec<(usize, String)> = Vec::new();
            for (i, raw) in lines.iter().enumerate() {
                let lead = raw.len() - raw.trim_start_matches(' ').len();
                let t = raw.trim();
                if t.is_empty() || t.starts_with('#') { continue; }
                while stack.last().map(|(ind, _)| *ind >= lead).unwrap_or(false) { stack.pop(); }
                let kv = match key_val(t, &[b':']) {
                    Some(x) => x,
                    None if t.ends_with(':') => (t[..t.len() - 1].trim().to_string(), t.len(), t.len(), String::new()),
                    None => continue,
                };
                if let (k, a, b, v) = kv {
                    let mut path: Vec<String> = stack.iter().map(|(_, s)| s.clone()).collect();
                    path.push(k.clone());
                    if v.is_empty() || v == "{}" {
                        sections.push((path.clone(), i));
                        stack.push((lead, k));
                    } else {
                        hits.push((path, Hit { line: i, start: a + lead, end: b + lead, raw: v }));
                    }
                }
            }
        }
    }
    Parsed { style, lines, hits, sections, closes }
}

fn format_value(kind: &str, value: &str) -> String {
    let v = value.trim();
    if v.is_empty() { return "\"\"".into(); }
    if kind == "bool" || kind == "int" { return v.to_string(); }
    if v.starts_with('"') || v.starts_with('\'') || v.starts_with('{') || v.starts_with('[')
        || v == "true" || v == "false" || v.parse::<i64>().is_ok() {
        return v.to_string();
    }
    format!("\"{}\"", json_escape(v))
}

fn path_matches(hit_path: &[String], target: &[&str]) -> bool {
    hit_path.len() == target.len() && hit_path.iter().zip(target).all(|(a, b)| a == b)
}

pub fn field_get(text: &str, path: &str) -> Option<String> {
    field_get_file(text, path, "")
}

pub fn field_get_file(text: &str, path: &str, file: &str) -> Option<String> {
    let segs: Vec<&str> = path.split('.').collect();
    if segs.is_empty() || segs.len() > 2 { return None; }
    let p = parse(text, file);
    p.hits.iter().find(|(hp, _)| path_matches(hp, &segs)).map(|(_, h)| unquote(&h.raw))
}

fn comma_fix(lines: &mut [String], before: usize) {
    if before == 0 { return; }
    let prev = lines[before - 1].trim_end();
    if prev.is_empty() || prev.starts_with("//") || prev.starts_with('#')
        || prev.ends_with('{') || prev.ends_with('[') || prev.ends_with(',') { return; }
    let trimmed = lines[before - 1].trim_end().to_string();
    lines[before - 1] = format!("{},", trimmed);
}

/// 精确改一个字段；不存在则按文件格式安全追加一行，保留注释与其他字段。
pub fn field_set(text: &str, path: &str, value: &str, kind: &str) -> Result<String, String> {
    field_set_file(text, path, value, kind, "")
}

pub fn field_set_file(text: &str, path: &str, value: &str, kind: &str, file: &str) -> Result<String, String> {
    let segs: Vec<&str> = path.split('.').collect();
    if segs.is_empty() || segs.len() > 2 { return Err("字段路径不合法".into()); }
    let val = format_value(kind, value);
    let mut p = parse(text, file);

    // 1) 已存在：只替换值，保留行尾逗号与注释
    if let Some((_, h)) = p.hits.iter().find(|(hp, _)| path_matches(hp, &segs)) {
        let (i, a, b) = (h.line, h.start, h.end);
        if a <= b && b <= p.lines[i].len() {
            p.lines[i].replace_range(a..b, &val);
            return Ok(p.lines.join("\n"));
        }
    }

    // 2) 不存在：按格式安全追加
    let last = segs[segs.len() - 1];
    match p.style {
        Style::Json => {
            let (insert_at, indent, new_line) = if segs.len() == 1 {
                let at = *p.closes.last().unwrap_or(&p.lines.len());
                (at, 2, format!("  \"{}\": {}", last, val))
            } else {
                let parent = segs[0];
                if let Some((_, open)) = p.sections.iter().find(|(s, _)| s.len() == 1 && s[0] == parent) {
                    // 已有父对象：插到该对象结束行前
                    let end = p.closes.iter().copied().find(|c| *c > *open).unwrap_or(p.lines.len());
                    (end, 4, format!("    \"{}\": {}", last, val))
                } else {
                    // 父对象不存在：追加一个新对象
                    let at = *p.closes.last().unwrap_or(&p.lines.len());
                    (at, 2, format!("  \"{}\": {{ \"{}\": {} }}", parent, last, val))
                }
            };
            let at = insert_at.min(p.lines.len());
            comma_fix(&mut p.lines, at);
            p.lines.insert(at, new_line);
        }
        Style::Toml => {
            if segs.len() == 1 {
                let at = p.sections.first().map(|(_, i)| *i).unwrap_or(p.lines.len());
                p.lines.insert(at, format!("{} = {}", last, val));
            } else {
                let parent = segs[0];
                if let Some((_, at)) = p.sections.iter().find(|(s, _)| s.len() == 1 && s[0] == parent) {
                    p.lines.insert(at + 1, format!("{} = {}", last, val));
                } else {
                    p.lines.push(String::new());
                    p.lines.push(format!("[{}]", parent));
                    p.lines.push(format!("{} = {}", last, val));
                }
            }
        }
        Style::Yaml => {
            if segs.len() == 1 {
                p.lines.push(format!("{}: {}", last, val));
            } else {
                let parent = segs[0];
                if let Some((_, at)) = p.sections.iter().find(|(s, _)| s.len() == 1 && s[0] == parent) {
                    p.lines.insert(at + 1, format!("  {}: {}", last, val));
                } else {
                    p.lines.push(format!("{}:", parent));
                    p.lines.push(format!("  {}: {}", last, val));
                }
            }
        }
    }
    let out = p.lines.join("\n");
    // 新建的 JSON 文件还没有外层大括号时补上
    if p.style == Style::Json && p.closes.is_empty() {
        return Ok(format!("{{\n{}\n}}", out));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_have_unique_ids_and_valid_paths() {
        let ps = profiles();
        assert!(ps.len() >= 11);
        let mut seen = std::collections::HashSet::new();
        for p in ps {
            assert!(seen.insert(p.id), "重复的 agent id");
            assert!(!p.fields.is_empty());
            for f in p.fields {
                let segs: Vec<&str> = f.path.split('.').collect();
                assert!(segs.len() <= 2, "路径最多两段: {}", f.path);
                assert_eq!(*segs.last().unwrap(), f.key);
                for o in f.options { assert!(!o.is_empty()); }
            }
        }
        assert!(profiles_json().contains("\"profiles\""));
    }

    #[test]
    fn json_replace_keeps_comments_and_secrets() {
        let orig = "{\n  // 权限设置\n  \"permissions\": {\n    \"defaultMode\": \"default\"\n  },\n  \"ANTHROPIC_AUTH_TOKEN\": \"sk-secret\",\n  \"includeCoAuthoredBy\": false\n}";
        let got = field_set(orig, "permissions.defaultMode", "plan", "select").unwrap();
        assert!(got.contains("\"defaultMode\": \"plan\""));
        assert!(got.contains("// 权限设置"));
        assert!(got.contains("sk-secret"));
        assert!(got.contains("\"includeCoAuthoredBy\": false"));
        assert_eq!(field_get(&got, "permissions.defaultMode").as_deref(), Some("plan"));
    }

    #[test]
    fn json_single_line_nested_object() {
        let orig = "{\n  \"permissions\": { \"defaultMode\": \"default\" },\n  \"theme\": \"dark\"\n}";
        assert_eq!(field_get(orig, "permissions.defaultMode").as_deref(), Some("default"));
        let got = field_set(orig, "permissions.defaultMode", "plan", "select").unwrap();
        assert!(got.contains("\"defaultMode\": \"plan\""));
        assert_eq!(field_get(&got, "permissions.defaultMode").as_deref(), Some("plan"));
    }

    #[test]
    fn json_append_top_level_and_nested() {
        let orig = "{\n  \"theme\": \"dark\"\n}";
        let got = field_set(orig, "includeCoAuthoredBy", "true", "bool").unwrap();
        assert!(got.contains("\"theme\": \"dark\","));
        assert!(got.contains("\"includeCoAuthoredBy\": true"));
        let got2 = field_set(&got, "permissions.defaultMode", "acceptEdits", "select").unwrap();
        assert!(got2.contains("\"permissions\": { \"defaultMode\": \"acceptEdits\" }"));
        assert_eq!(field_get(&got2, "permissions.defaultMode").as_deref(), Some("acceptEdits"));
        assert_eq!(field_get(&got2, "includeCoAuthoredBy").as_deref(), Some("true"));
    }

    #[test]
    fn toml_replace_and_append() {
        let orig = "# comment\nmodel = \"old\"\n\n[shell_environment_policy]\ninherit = \"core\"\n";
        let got = field_set(orig, "model", "new-model", "text").unwrap();
        assert!(got.contains("model = \"new-model\""));
        assert!(got.contains("# comment"));
        assert_eq!(field_get(&got, "model").as_deref(), Some("new-model"));
        let got2 = field_set(&got, "approval_policy", "on-request", "select").unwrap();
        assert!(got2.contains("approval_policy = \"on-request\""));
        assert_eq!(field_get(&got2, "approval_policy").as_deref(), Some("on-request"));
        let got3 = field_set(&got, "permissions.default", "yolo", "select").unwrap();
        assert!(got3.contains("[permissions]"));
        assert_eq!(field_get(&got3, "permissions.default").as_deref(), Some("yolo"));
    }

    #[test]
    fn yaml_nested_replace_and_append() {
        let orig = "model:\n  default: anthropic/claude\nagent:\n  max_turns: 500\n";
        let got = field_set(orig, "model.default", "openai/gpt", "text").unwrap();
        assert!(got.contains("  default: \"openai/gpt\""));
        assert!(got.contains("  max_turns: 500"));
        assert_eq!(field_get(&got, "model.default").as_deref(), Some("openai/gpt"));
        let got2 = field_set(&got, "agent.reasoning_effort", "high", "select").unwrap();
        assert!(got2.contains("  reasoning_effort: \"high\""));
        assert_eq!(field_get(&got2, "agent.reasoning_effort").as_deref(), Some("high"));
    }

    #[test]
    fn inline_comment_after_value_survives_replace() {
        let orig = "{\n  \"theme\": \"dark\" // 外观\n}";
        let got = field_set(orig, "theme", "light", "select").unwrap();
        assert!(got.contains("\"theme\": \"light\" // 外观"));
        assert_eq!(field_get(&got, "theme").as_deref(), Some("light"));
    }

    #[test]
    fn open_nested_section_appends_inside() {
        let orig = "{\n  \"permissions\": {\n    \"defaultMode\": \"default\"\n  }\n}";
        let got = field_set(orig, "permissions.extra", "ask", "text").unwrap();
        assert!(got.contains("    \"extra\": \"ask\""));
        assert_eq!(field_get(&got, "permissions.extra").as_deref(), Some("ask"));
    }
}
