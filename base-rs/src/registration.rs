//! 自动注册：扫描到一台本机 Agent，跑一次冒烟回合认出它怎么说话，写出一份画像。
//!
//! 认不出来也照样登记成最低档（只会说话）：发现即可用，能力分级，不因为“我们还没支持”而排除。
//! 冒烟只用一次、在临时目录里、带超时；它不碰房间、不花基座以外的编排。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use crate::drivers::profiles::{self, Dialect};
use crate::store::Store;

/// 一句最小回合：既要一段正文，也请它跑一条无害命令，用来看有没有工具事件。
const SMOKE_PROMPT: &str =
    "Run the shell command `echo lodge-ok`, then reply with exactly: lodge-ok";

/// 注册冒烟用的最小 MCP 服务器：只提供 ping，用来证明这台引擎能挂 MCP 并真的调用工具。
const PROBE_MCP: &str = include_str!("probe-mcp.mjs");

/// 常见的一次性调用形状，按“最像官方”到“最原始”的顺序试。
/// 只试能把提示词放在参数里的形状：基座的一次性回合按 argv 交提示词；
/// stdin 形状的 CLI 现在驱动不了，登记进来也跑不动，不如不列。
const TRANSPORTS: &[&[&str]] = &[
    &["-p", "{prompt}"],
    &["--print", "{prompt}"],
    &["--message", "{prompt}"],
    &["{prompt}"],
];

const SMOKE_TIMEOUT: Duration = Duration::from_secs(25);

/// ACP 的启动参数：不同实现叫法不同，按最可能的顺序试一遍（握手成功才算数）。
const ACP_ARGS: &[&[&str]] = &[&["--experimental-acp"], &["--acp"], &["acp"]];

pub struct Registration {
    pub instance: Value,
}

/// 注册一台本机 Agent：`id` 是已知名单里的名字，`path` 可显式指定入口（测试与自定义路径）。
pub async fn register(
    store: &Store,
    id: &str,
    path: Option<&str>,
) -> Result<Registration, String> {
    // 已经有画像的引擎（codex / claude / pi）：手动点名只是“再用发现层的目录扫一次，
    // 然后探针”，不写第二份画像。找不到也说清，让用户可以改粘贴完整路径。
    if path.is_none() && crate::drivers::profiles::find(id).is_some() {
        let discovered = crate::discovery::probe(store, &[id.to_string()])
            .await
            .into_iter()
            .find(|item| item.kind == id)
            .ok_or_else(|| format!("没有 {id} 的引擎画像"))?;
        if discovered.binary.is_none() {
            return Err(format!(
                "没有在 PATH 和常见安装目录里找到 {id}；把可执行文件的完整路径粘贴进来。"
            ));
        }
        return Ok(Registration { instance: discovered.to_public_instance() });
    }
    let (kind, display, binary) = candidate(id, path)?;
    let work = store
        .dir()
        .join("registration")
        .join(format!("{kind}-{}", crate::store::now()));
    std::fs::create_dir_all(&work).map_err(|error| format!("临时目录建不起来：{error}"))?;

    // ACP 先试：它不说“一次调用”，而是握手后常驻会话；用 initialize 的回应来认。
    if let Some(args) = acp_handshake(&binary, &work).await {
        let profile = acp_profile(&kind, &display, &binary, args);
        profiles::register(&profile)?;
        crate::discovery::probe(store, &[kind.to_string()]).await;
        let _ = crate::discovery::vision(store, &kind).await;
        let _ = std::fs::remove_dir_all(&work);
        let discovered = crate::discovery::list(store)
            .into_iter()
            .find(|item| item.kind == kind)
            .ok_or_else(|| "画像写好了，但发现层还没有看到它".to_string())?;
        return Ok(Registration { instance: discovered.to_public_instance() });
    }

    let mut attempts = Vec::new();
    let mut chosen: Option<(&[&str], Value)> = None;
    for args in TRANSPORTS {
        match smoke(&binary, &work, args).await {
            Ok(Some(found)) => {
                chosen = Some((args, found));
                break;
            }
            Ok(None) => attempts.push(format!("{} 没有回应", render_args(args))),
            Err(error) => attempts.push(format!("{} {error}", render_args(args))),
        }
    }
    let Some((args, found)) = chosen else {
        let _ = std::fs::remove_dir_all(&work);
        return Err(format!(
            "这台程序没有给出可用的回应（{}）。先确认它能非交互运行（例如 `{} -p \"hi\"`）；\
             装好并登录后再点一次“检查并登记”。\n提示：Lodge 目前能接一次性 CLI 和 ACP；\
             如果它只支持别的协议，这一版还用不了。",
            attempts.join("；"),
            binary.display()
        ));
    };

    let dialect = found
        .get("dialect")
        .and_then(Value::as_str)
        .unwrap_or("plain-text");
    let tools_seen = found.get("tools").and_then(Value::as_bool).unwrap_or(false);
    // 能不能进工作室，取决于它能不能把结果交回房间：跑一次“挂 MCP、调用 ping”的回合，
    // 事件流里真的出现了这次工具调用才算数。认不出方言或调用不起来，就留在聊天档。
    let contracts = if dialect == "plain-text" {
        false
    } else {
        mcp_smoke(&binary, &work, dialect).await
    };
    let tools = tools_seen || contracts;
    let _ = std::fs::remove_dir_all(&work);
    // 画像要能在真实回合里跑：方言定了就用这个方言的标准参数，而不是冒烟时恰好能用的那条。
    // 认不出方言的留在最低档：冒烟认出的那条调用形状就是它能被调用的全部方式。
    let (args_json, tools_map, permission_mode, mcp_mode, system_mode): (
        Vec<String>,
        serde_json::Value,
        &str,
        &str,
        &str,
    ) = match dialect {
        "claude-stream-json" => (
            vec![
                "-p".into(),
                "--output-format".into(),
                "stream-json".into(),
                "--verbose".into(),
                "{tools}".into(),
                "--model".into(),
                "{model}".into(),
                "--append-system-prompt".into(),
                "{system}".into(),
                "{mcp}".into(),
                "--".into(),
                "{prompt}".into(),
            ],
            serde_json::json!({
                "read": ["Read", "Grep", "Glob"],
                "grep": ["Grep"],
                "find": ["Glob"],
                "write": ["Write"],
                "edit": ["Edit"],
                "bash": ["Bash"],
            }),
            "bypassPermissions",
            "json-file",
            "append-flag",
        ),
        "codex-exec-json" => (
            vec![
                "exec".into(),
                "--json".into(),
                "--skip-git-repo-check".into(),
                "{mcp}".into(),
                "--".into(),
                "{prompt}".into(),
            ],
            serde_json::json!({}),
            "",
            "codex-config",
            "prompt-prefix",
        ),
        _ => (
            args.iter().map(|arg| arg.to_string()).collect(),
            serde_json::json!({}),
            "",
            "none",
            "prompt-prefix",
        ),
    };
    // 最低档：没有接 gate（不能交回方案/判定），所以进不了工作室；
    // 有工具事件且认得方言的，可以当“能动手”的聊天成员，验收仍按文本。
    let profile = serde_json::json!({
        "id": kind,
        "display": display,
        "binary": {
            "env": "",
            "path": binary.display().to_string(),
            "names": [binary.file_name().and_then(|name| name.to_str()).unwrap_or(&kind)]
        },
        "helpArgs": ["--help"],
        "requiredFlags": [],
        "models": { "default": "", "source": "cli" },
        "capabilities": {
            "approvalReview": false,
            // 没有原生审批通道的一次性 CLI：能挂 MCP 时，外部工具由基座网关先问。
            "mcpApproval": mcp_mode != "none",
            "images": false,
            "tools": tools && dialect != "plain-text",
            "contracts": contracts,
            "scope": if dialect == "plain-text" { "off" } else { "coarse" }
        },
        "dialect": dialect,
        "args": args_json,
        "tools": { "flag": if dialect == "claude-stream-json" { "--tools" } else { "" }, "empty": "", "map": tools_map, "permissionMode": permission_mode },
        "mcp": mcp_mode,
        "skills": "none",
        "system": system_mode,
        "failurePrefix": format!("{display} 报告失败")
    });
    profiles::register(&profile)?;
    // 冒烟已经证明它能跑：顺手走一遍探针，把“可用 + 能力面”落成事实。
    crate::discovery::probe(store, &[kind.to_string()]).await;
    let _ = crate::discovery::vision(store, &kind).await;
    let discovered = crate::discovery::list(store)
        .into_iter()
        .find(|item| item.kind == kind)
        .ok_or_else(|| "画像写好了，但发现层还没有看到它".to_string())?;
    Ok(Registration {
        instance: discovered.to_public_instance(),
    })
}

/// 挂一个只有 ping 的 MCP 服务器，看事件流里有没有真的调用它。
async fn mcp_smoke(binary: &Path, work: &Path, dialect: &str) -> bool {
    let script = work.join("probe-mcp.mjs");
    if std::fs::write(&script, PROBE_MCP).is_err() {
        return false;
    }
    let config = work.join("probe-mcp.json");
    let json = serde_json::json!({
        "mcpServers": { "lodge_probe": { "command": "node", "args": [script.display().to_string()] } }
    });
    if std::fs::write(&config, json.to_string()).is_err() {
        return false;
    }
    const PROMPT: &str =
        "Call the MCP tool `ping` from server `lodge_probe`, then reply with exactly: lodge-ok";
    let mut args: Vec<String> = Vec::new();
    match dialect {
        "claude-stream-json" => {
            args.push("-p".into());
            args.extend(["--output-format".into(), "stream-json".into(), "--verbose".into()]);
            args.push(format!("--mcp-config={}", config.display()));
            args.push("--strict-mcp-config".into());
            args.extend(["--permission-mode".into(), "bypassPermissions".into()]);
            args.extend(["--".into(), PROMPT.into()]);
        }
        "codex-exec-json" => {
            args.extend([
                "exec".into(),
                "--json".into(),
                "--skip-git-repo-check".into(),
                "-c".into(),
                format!(
                    "mcp_servers.lodge_probe.command={}",
                    serde_json::to_string("node").unwrap_or_else(|_| "\"node\"".into())
                ),
                "-c".into(),
                format!(
                    "mcp_servers.lodge_probe.args=[{}]",
                    serde_json::to_string(&script.display().to_string())
                        .unwrap_or_else(|_| "\"\"".into())
                ),
                "--".into(),
                PROMPT.into(),
            ]);
        }
        _ => return false,
    }
    #[cfg(unix)]
    let mut command = tokio::process::Command::new(binary);
    #[cfg(windows)]
    let mut command = crate::platform::command_for(binary);
    command
        .args(&args)
        .current_dir(work)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    // 冒烟要像一次真实回合：宿主进程里的凭据和模型变量一概不交给它，
    // 否则注册看到的是被宿主污染的行为（本机 ANTHROPIC_* 会让 claude 直接拒答）。
    crate::sandbox::scrub_env(&mut command);
    let output = match tokio::time::timeout(SMOKE_TIMEOUT, {
        let child = match command.spawn() {
            Ok(child) => child,
            Err(_) => return false,
        };
        child.wait_with_output()
    })
    .await
    {
        Ok(Ok(output)) => output,
        _ => return false,
    };
    probe_call_seen(&String::from_utf8_lossy(&output.stdout))
}

/// 事件流里有没有一次打到 lodge_probe 的调用（两种方言的名字不同）。
fn probe_call_seen(stdout: &str) -> bool {
    stdout.lines().take(400).any(|line| {
        let Ok(frame) = serde_json::from_str::<Value>(line.trim()) else { return false };
        let named = |name: &str| name.contains("lodge_probe") && name.contains("ping");
        match frame.get("type").and_then(Value::as_str).unwrap_or("") {
            "assistant" => frame
                .get("message")
                .and_then(|message| message.get("content"))
                .and_then(Value::as_array)
                .is_some_and(|items| items.iter().any(|item|
                    item.get("type").and_then(Value::as_str) == Some("tool_use")
                        && named(item.get("name").and_then(Value::as_str).unwrap_or(""))
                )),
            "item.completed" | "item.started" => {
                let item = frame.get("item");
                item.map(|item| item.get("type").and_then(Value::as_str).unwrap_or("")) == Some("mcp_tool_call")
                    && named(&format!(
                        "{}{}",
                        item.and_then(|item| item.get("server")).and_then(Value::as_str).unwrap_or(""),
                        item.and_then(|item| item.get("tool")).and_then(Value::as_str).unwrap_or("")
                    ))
            }
            _ => false,
        }
    })
}

/// 试 ACP 握手：起进程、发 initialize、等一个带 protocolVersion 的回应。
async fn acp_handshake(binary: &Path, work: &Path) -> Option<&'static [&'static str]> {
    for args in ACP_ARGS {
        #[cfg(unix)]
        let mut command = tokio::process::Command::new(binary);
        #[cfg(windows)]
        let mut command = crate::platform::command_for(binary);
        command
            .args(*args)
            .current_dir(work)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        command.process_group(0);
        crate::sandbox::scrub_env(&mut command);
        let Ok(mut child) = command.spawn() else { continue };
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill().await;
            continue;
        };
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
        let _ = stdin
            .write_all(
                format!(
                    "{}\n",
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": { "protocolVersion": 1, "clientCapabilities": {} }
                    })
                )
                .as_bytes(),
            )
            .await;
        let _ = stdin.flush().await;
        let mut lines = tokio::io::BufReader::new(stdout).lines();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
        let mut ok = false;
        while let Ok(Ok(Some(line))) = tokio::time::timeout_at(deadline, lines.next_line()).await {
            let Ok(frame) = serde_json::from_str::<Value>(&line) else { continue };
            if frame.get("id").and_then(Value::as_u64) == Some(1)
                && frame
                    .get("result")
                    .and_then(|result| result.get("protocolVersion"))
                    .is_some()
            {
                ok = true;
                break;
            }
        }
        let _ = child.kill().await;
        if ok {
            return Some(args);
        }
    }
    None
}

/// ACP 画像：握手已经证明协议可用；工具、MCP、权限请求都是协议自带的。
fn acp_profile(kind: &str, display: &str, binary: &Path, args: &'static [&'static str]) -> Value {
    serde_json::json!({
        "id": kind,
        "display": display,
        "driver": "acp",
        "binary": {
            "env": "",
            "path": binary.display().to_string(),
            "names": [binary.file_name().and_then(|name| name.to_str()).unwrap_or(kind)]
        },
        "helpArgs": ["--help"],
        "requiredFlags": [],
        "models": { "source": "cli" },
        "capabilities": {
            "approvalReview": true,
            // ACP 的 session/request_permission 也覆盖 MCP 工具调用。
            "mcpApproval": true,
            "images": false,
            "tools": true,
            "contracts": true,
            "scope": "coarse"
        },
        "args": args,
        "env": {},
        "skills": "catalog-only",
        "system": "prompt-prefix"
    })
}

fn candidate(id: &str, path: Option<&str>) -> Result<(String, String, PathBuf), String> {
    if let Some(path) = path {
        let binary = PathBuf::from(path);
        if !binary.exists() {
            return Err(format!("找不到这个文件：{path}"));
        }
        // 已知 Agent 或旧画像已经说明了它叫什么；只有真正陌生的程序才退回文件名。
        let display = crate::discovery::known_agent_display(id)
            .map(str::to_string)
            .or_else(|| {
                crate::drivers::profiles::stale_user_profiles()
                    .into_iter()
                    .find(|profile| profile.id == id)
                    .map(|profile| profile.display)
            })
            .unwrap_or_else(|| {
                binary
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(id)
                    .to_string()
            });
        return Ok((id.to_string(), display, binary));
    }
    // 用户手输的是命令名：用发现层同一套目录再扫一次，不要求它已经进了 PATH。
    if let Some(found) = crate::discovery::find_in(&crate::discovery::search_dirs(), id) {
        let display = crate::discovery::known_agent_display(id)
            .map(str::to_string)
            .or_else(|| crate::drivers::profiles::find(id).map(|profile| profile.display.to_string()))
            .unwrap_or_else(|| id.to_string());
        return Ok((id.to_string(), display, found));
    }
    if let Some(found) = crate::discovery::known_agent_binary(id) {
        let display = crate::discovery::known_agent_display(id).unwrap_or(id).to_string();
        return Ok((id.to_string(), display, found));
    }
    Err(format!(
        "没有在 PATH 和常见安装目录里找到 {id}。先按官方文档安装它；装好后再点一次“检查并登记”。\
         也可以把可执行文件的完整路径粘贴进来。"
    ))
}

fn render_args(args: &[&str]) -> String {
    if args.is_empty() {
        return "<stdin>".to_string();
    }
    format!("`{}`", args.join(" "))
}

/// 跑一次冒烟回合；没有任何输出返回 Ok(None)，起不来返回 Err 原因。
async fn smoke(binary: &Path, work: &Path, args: &[&str]) -> Result<Option<Value>, String> {
    #[cfg(unix)]
    let mut command = tokio::process::Command::new(binary);
    #[cfg(windows)]
    let mut command = crate::platform::command_for(binary);
    for arg in args {
        if *arg == "{prompt}" {
            command.arg(SMOKE_PROMPT);
        } else {
            command.arg(arg);
        }
    }
    command
        .current_dir(work)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    // 与真实回合同一套边界：宿主的环境变量（凭据、模型、代理）都不进来，
    // 只按引擎自己的配置说话。探针标记在清空之后再加。
    crate::sandbox::scrub_env(&mut command);
    command.env("LODGE_REGISTRATION_PROBE", "1");

    let child = command.spawn().map_err(|error| format!("起不来：{error}"))?;
    let output = match tokio::time::timeout(SMOKE_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(format!("退出时出错：{error}")),
        Err(_) => return Ok(None),
    };
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    Ok(classify(&stdout, &String::from_utf8_lossy(&output.stderr)))
}

/// 认方言与工具面：看得懂事件流就按事件流，否则按正文。
fn classify(stdout: &str, stderr: &str) -> Option<Value> {
    let mut dialect: Option<Dialect> = None;
    let mut tools = false;
    for line in stdout.lines().take(400) {
        let Ok(frame) = serde_json::from_str::<Value>(line.trim()) else { continue };
        match frame.get("type").and_then(Value::as_str).unwrap_or("") {
            "turn.completed" | "item.completed" | "item.started" | "thread.started" => {
                dialect = Some(Dialect::CodexExecJson);
                if frame.get("type").and_then(Value::as_str) == Some("item.completed")
                    && frame
                        .get("item")
                        .and_then(|item| item.get("type"))
                        .and_then(Value::as_str)
                        .is_some_and(|kind| kind == "command_execution" || kind == "mcp_tool_call")
                {
                    tools = true;
                }
            }
            "result" | "assistant" => {
                if dialect.is_none() {
                    dialect = Some(Dialect::ClaudeStreamJson);
                }
                if frame.get("type").and_then(Value::as_str) == Some("assistant")
                    && frame
                        .get("message")
                        .and_then(|message| message.get("content"))
                        .and_then(Value::as_array)
                        .is_some_and(|items| items.iter().any(|item| item.get("type").and_then(Value::as_str) == Some("tool_use")))
                {
                    tools = true;
                }
            }
            _ => {}
        }
    }
    let said = stdout.contains("lodge-ok") || stderr.contains("lodge-ok");
    if dialect.is_none() && !said {
        return None;
    }
    let name = match dialect {
        Some(Dialect::CodexExecJson) => "codex-exec-json",
        Some(Dialect::ClaudeStreamJson) => "claude-stream-json",
        _ => "plain-text",
    };
    Some(serde_json::json!({ "dialect": name, "tools": tools }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_codex_shaped_stream_is_recognised_with_tools() {
        let stdout = r#"{"type":"thread.started"}
{"type":"item.completed","item":{"id":"i1","type":"command_execution","command":"echo lodge-ok","status":"completed"}}
{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"lodge-ok"}}
{"type":"turn.completed","usage":{}}"#;
        let found = classify(stdout, "").unwrap();
        assert_eq!(found["dialect"], "codex-exec-json");
        assert_eq!(found["tools"], true);
    }

    #[test]
    fn a_claude_shaped_stream_is_recognised() {
        let stdout = r#"{"type":"system","subtype":"init"}
{"type":"assistant","message":{"content":[{"type":"text","text":"lodge-ok"}]}}
{"type":"result","result":"lodge-ok","usage":{}}"#;
        let found = classify(stdout, "").unwrap();
        assert_eq!(found["dialect"], "claude-stream-json");
        assert_eq!(found["tools"], false);
    }

    #[test]
    fn plain_text_is_the_lowest_tier_and_still_counts() {
        let found = classify("lodge-ok\n", "").unwrap();
        assert_eq!(found["dialect"], "plain-text");
        assert_eq!(found["tools"], false);
        assert!(classify("", "").is_none());
    }
}
