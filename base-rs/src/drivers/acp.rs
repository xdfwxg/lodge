//! ACP（Agent Client Protocol）驱动：一份协议，覆盖所有说 ACP 的本机 Agent。
//!
//! 形态与一次性 CLI 不同：先握手（initialize）、开一个会话（session/new，把房间的
//! MCP 服务器交给它），再用 session/prompt 要一次回答；期间 agent 用 session/update
//! 通知推正文和工具调用，用 session/request_permission 请求人点头。
//!
//! 这里只做协议转换与终态结算；房间、阶段、证据都不认识。

use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Child;
#[cfg(unix)]
use tokio::process::Command;

use super::profiles::Profile;
use super::{
    activity_message, emit_question, prepare_ask, stderr_reason, submission_of, thread_context,
    wait_ask, AskOutcome, ClockExpiry, DriverContext, TurnClock,
};
use crate::events::message_frame;
use crate::model::{TurnOutcome, TurnUsage};
use crate::state::App;
use crate::turns::settle;

pub(crate) async fn run(app: Arc<App>, ctx: DriverContext, profile: &'static Profile) {
    let outcome = turn(&app, &ctx, profile).await;
    ctx.cancel.stop();
    if let Some((outcome, text, usage)) = outcome {
        settle(
            &app.turns,
            &app.store,
            &app.events,
            &ctx.thread_id,
            &ctx.bot_id,
            &ctx.turn_id,
            outcome,
            &text,
            &usage,
        );
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
}

async fn turn(
    app: &Arc<App>,
    ctx: &DriverContext,
    profile: &'static Profile,
) -> Option<(TurnOutcome, String, TurnUsage)> {
    let Some(binary) = super::profile_binary(profile) else {
        return Some((
            TurnOutcome::Failed,
            format!("没找到 {} 命令；先安装并登录。", profile.display),
            TurnUsage::default(),
        ));
    };
    let Some(sandbox) = ctx.sandbox.as_ref() else {
        return Some((
            TurnOutcome::Failed,
            "这一回合没有边界值；驱动不起来。".to_string(),
            TurnUsage::default(),
        ));
    };
    if let Some(free) = crate::sandbox::low_disk(sandbox.work()) {
        return Some((
            TurnOutcome::Failed,
            format!("磁盘余量不足（只剩 {} MB）；先腾出空间再跑。", free / (1024 * 1024)),
            TurnUsage::default(),
        ));
    }

    #[cfg(unix)]
    let mut command = match std::env::current_exe() {
        Ok(exe) => {
            let mut command = Command::new(exe);
            command.arg("--supervise").arg(&binary);
            command
        }
        Err(_) => Command::new(&binary),
    };
    #[cfg(windows)]
    let mut command = crate::platform::command_for(&binary);
    for arg in profile.args {
        command.arg(arg);
    }
    command
        .current_dir(sandbox.work())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    crate::sandbox::scrub_env(&mut command);
    for (key, value) in profile.env {
        command.env(key, value.replace("{scratch}", &sandbox.scratch().display().to_string()));
    }
    let mut command = match sandbox.apply(command) {
        Ok(command) => command,
        Err(reason) => {
            return Some((
                TurnOutcome::Failed,
                format!("这一回合需要沙箱，但{reason}；先修好再跑。"),
                TurnUsage::default(),
            ));
        }
    };
    #[cfg(windows)]
    crate::platform::hide_window(&mut command);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return Some((
                TurnOutcome::Failed,
                format!("{} 启动失败：{error}", profile.display),
                TurnUsage::default(),
            ));
        }
    };
    if let Some(pid) = child.id() {
        ctx.cancel.set_pid(pid);
        if ctx.cancel.is_cancelled() {
            ctx.cancel.cancel();
        }
    }
    let stderr_tail = Arc::new(std::sync::Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let tail = stderr_tail.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(mut text) = tail.lock() {
                    text.push_str(&line);
                    text.push('\n');
                    if text.len() > 8_000 {
                        let keep = text.len() - 8_000;
                        *text = text[keep..].to_string();
                    }
                }
            }
        });
    }
    let Some(stdin) = child.stdin.take() else {
        return Some((TurnOutcome::Failed, "ACP 回合没有 stdin".to_string(), TurnUsage::default()));
    };
    let Some(stdout) = child.stdout.take() else {
        return Some((TurnOutcome::Failed, "ACP 回合没有 stdout".to_string(), TurnUsage::default()));
    };
    let mut rpc = Rpc {
        stdin,
        lines: BufReader::new(stdout).lines(),
        next_id: 1,
    };

    // 1. 握手：协议版本 + 客户端能力（我们不自带文件系统扩展，读写都由沙箱内的工具完成）。
    let init = rpc
        .call(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false } },
            }),
            ctx.budget.max_ms,
        )
        .await;
    if let Err(error) = init {
        let reason = stderr_reason(&stderr_tail, &format!("{} 没有完成 ACP 握手：{error}", profile.id));
        return Some((TurnOutcome::Failed, reason, TurnUsage::default()));
    }

    // 2. 开一个会话：工作目录和这一回合的 MCP 服务器一起交给 agent。
    let servers = acp_mcp_servers(ctx);
    let new_session = rpc
        .call(
            "session/new",
            json!({ "cwd": sandbox.work().display().to_string(), "mcpServers": servers }),
            ctx.budget.max_ms,
        )
        .await;
    let session_id = match new_session {
        Ok(result) => result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        Err(error) => {
            let reason = stderr_reason(&stderr_tail, &format!("{} 没能开 ACP 会话：{error}", profile.id));
            return Some((TurnOutcome::Failed, reason, TurnUsage::default()));
        }
    };

    // 3. 要一次回答：正文与工具通知都在读循环里。
    let system = ctx.system.clone();
    let mut prompt = String::new();
    if !system.is_empty() {
        prompt.push_str("【你的角色】\n");
        prompt.push_str(&system);
        prompt.push('\n');
        if !ctx.skills.is_empty() {
            prompt.push_str(&crate::drivers::skill_catalog(&ctx.skills));
            prompt.push('\n');
        }
        prompt.push('\n');
    }
    let context = thread_context(app, &ctx.thread_id);
    if !context.is_empty() {
        prompt.push_str("【房间最近的对话】\n");
        prompt.push_str(&context);
        prompt.push_str("\n\n");
    }
    prompt.push_str("【这一轮】\n");
    prompt.push_str(&ctx.prompt);
    let prompt_id = rpc.next_id;
    rpc.next_id += 1;
    rpc.send(json!({
        "jsonrpc": "2.0",
        "id": prompt_id,
        "method": "session/prompt",
        "params": { "sessionId": session_id, "prompt": [{ "type": "text", "text": prompt }] },
    }))
    .await;

    let mut clock = TurnClock::start(&ctx.budget);
    let mut text = String::new();
    let mut tool_calls: u64 = 0;
    let mut tool_names: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    // 工具在跑的时候 agent 不出声是正常的：按工具而不是按“没输出”计时。
    let mut open_tools: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut usage = TurnUsage::default();
    loop {
        if ctx.cancel.is_cancelled() {
            let _ = rpc
                .send(json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": session_id } }))
                .await;
            return None;
        }
        let line = match tokio::time::timeout_at(clock.wait_until(), rpc.lines.next_line()).await {
            Ok(Ok(Some(line))) => line,
            Ok(Ok(None)) => {
                let reason = stderr_reason(&stderr_tail, &format!("{} 没有给出终态就退出了", profile.id));
                return Some((TurnOutcome::Failed, reason, TurnUsage::default()));
            }
            Ok(Err(error)) => {
                return Some((TurnOutcome::Failed, format!("{} 输出中断：{error}", profile.id), TurnUsage::default()));
            }
            Err(_) => {
                let reason = match clock.expired(&ctx.budget) {
                    ClockExpiry::Idle(reason)
                    | ClockExpiry::Tool(reason)
                    | ClockExpiry::Wall(reason) => reason,
                };
                return Some((
                    TurnOutcome::Stopped,
                    reason,
                    usage,
                ));
            }
        };
        clock.touch(&ctx.budget);
        let Ok(frame) = serde_json::from_str::<Value>(&line) else { continue };
        let method = frame.get("method").and_then(Value::as_str).unwrap_or("");

        // 3a. 回答：session/prompt 的终态在这里。
        if frame.get("id").and_then(Value::as_u64) == Some(prompt_id) && method.is_empty() {
            if let Some(error) = frame.get("error") {
                let detail = error.get("message").and_then(Value::as_str).unwrap_or("没有说明");
                return Some((TurnOutcome::Failed, format!("{} 报告失败：{detail}", profile.id), usage));
            }
            let stop = frame
                .get("result")
                .and_then(|result| result.get("stopReason"))
                .and_then(Value::as_str)
                .unwrap_or("end_turn");
            let outcome = match stop {
                "end_turn" => TurnOutcome::Completed,
                "refusal" => TurnOutcome::Failed,
                "max_tokens" => TurnOutcome::Stopped,
                _ => TurnOutcome::Completed,
            };
            let reply = if text.trim().is_empty() && outcome == TurnOutcome::Failed {
                format!("{} 拒绝了这一回合。", profile.id)
            } else {
                text.clone()
            };
            return Some((outcome, reply, usage));
        }

        // 3b. agent 请求人点头：按租约回答，需要人时发审批卡。
        if method == "session/request_permission" {
            let request_id = frame
                .get("id")
                .cloned()
                .unwrap_or_else(|| json!(uuid::Uuid::new_v4().to_string()));
            let params = frame.get("params").cloned().unwrap_or_else(|| json!({}));
            let options: Vec<Value> = params
                .get("options")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let labels: Vec<String> = options
                .iter()
                .map(|option| option.get("name").and_then(Value::as_str).unwrap_or("选项").to_string())
                .collect();
            let tool = params
                .get("toolCall")
                .and_then(|call| call.get("title"))
                .and_then(Value::as_str)
                .unwrap_or("工具");
            // 放行用协议里的 kind（allow_once / allow_always），不去猜界面文案：
            // 选项名会被翻译，机器决定不能建立在一句话上。
            let allow_option = options
                .iter()
                .find(|option| {
                    option
                        .get("kind")
                        .and_then(Value::as_str)
                        .is_some_and(|kind| kind.starts_with("allow"))
                })
                .or_else(|| options.first());
            let option_id = if ctx.approval_mode == "auto" {
                allow_option.and_then(|option| option.get("optionId")).cloned()
            } else {
                // 卡上的选择用选项名匹配；deny 或没人回答就是取消这一次调用。
                let key = format!("acp-{request_id}");
                let rx = prepare_ask(app, &key);
                let detail = params.to_string();
                let asked = emit_question(app, ctx, &key, tool, &format!("允许 {tool} 吗？"), &detail, &labels);
                if !asked {
                    app.turns.drop_card(&key);
                    None
                } else {
                    match wait_ask(app, ctx, &key, rx, Some(&mut child)).await {
                        // 人点了允许：用选项自己的 kind 选放行的那条，不看它叫什么。
                        AskOutcome::Decision(decision) if decision.behavior != "deny" => {
                            allow_option.and_then(|option| option.get("optionId")).cloned()
                        }
                        _ => None,
                    }
                }
            };
            // 等人回答审批卡的时间不算“没动静”：人想多久都不该被当成模型卡住。
            clock.touch(&ctx.budget);
            let response = match option_id {
                Some(option_id) => json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": { "outcome": { "outcome": "selected", "optionId": option_id } },
                }),
                None => json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": { "outcome": { "outcome": "cancelled" } },
                }),
            };
            rpc.send(response).await;
            continue;
        }

        // 3c. 通知：正文和工具调用。
        if method == "session/update" {
            let update = frame.get("params").and_then(|params| params.get("update")).cloned().unwrap_or(Value::Null);
            match update.get("sessionUpdate").and_then(Value::as_str).unwrap_or("") {
                "agent_message_chunk" => {
                    if let Some(part) = update
                        .get("content")
                        .and_then(|content| content.get("text"))
                        .and_then(Value::as_str)
                    {
                        text.push_str(part);
                    }
                }
                "tool_call" | "tool_call_update" => {
                    let id = update.get("toolCallId").and_then(Value::as_str).unwrap_or("").to_string();
                    if id.is_empty() {
                        continue;
                    }
                    // tool_call 带标题，tool_call_update 只带 id：名字从第一次见到时记下。
                    let title = update
                        .get("title")
                        .and_then(Value::as_str)
                        .or_else(|| update.get("kind").and_then(Value::as_str))
                        .map(str::to_string);
                    let first_sight = !tool_names.contains_key(&id);
                    let name = title
                        .clone()
                        .unwrap_or_else(|| tool_names.get(&id).cloned().unwrap_or_else(|| "工具".to_string()));
                    if first_sight {
                        tool_calls += 1;
                        usage.tool_calls = tool_calls;
                        if tool_calls > ctx.budget.tool_calls {
                            return Some((
                                TurnOutcome::Stopped,
                                format!("工具调用到上限（{} 次）；这一回合停在半路。", ctx.budget.tool_calls),
                                usage,
                            ));
                        }
                        let stored = title.clone().unwrap_or_else(|| name.clone());
                        tool_names.insert(id.clone(), stored);
                    }
                    let status = update.get("status").and_then(Value::as_str).unwrap_or("pending");
                    let done = matches!(status, "completed" | "failed");
                    if done {
                        if open_tools.remove(&id) {
                            clock.close_tool(&ctx.budget);
                        }
                    } else if open_tools.insert(id.clone()) {
                        clock.open_tool(&ctx.budget);
                    }
                    let output = update
                        .get("rawOutput")
                        .map(Value::to_string)
                        .or_else(|| update.get("content").map(Value::to_string))
                        .unwrap_or_default();
                    let input = update.get("rawInput").map(Value::to_string).unwrap_or_default();
                    if done {
                        let submission = submission_of(&output);
                        app.turns.note_tool(
                            &ctx.turn_id,
                            &name,
                            status == "completed",
                            submission.as_deref(),
                            Some(&input),
                        );
                    }
                    app.events.emit(message_frame(
                        &ctx.thread_id,
                        activity_message(
                            ctx,
                            &id,
                            &name,
                            &input,
                            if done { Some(&output) } else { None },
                            if done { Some(status == "completed") } else { None },
                            None,
                        ),
                    ));
                }
                _ => {}
            }
        }
    }
}

/// 房间的 MCP 服务器翻成 ACP 的 `mcpServers`：名字、命令、参数和环境变量。
fn acp_mcp_servers(ctx: &DriverContext) -> Value {
    let Some(text) = ctx.mcp_json.as_deref() else { return json!([]) };
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(text) else { return json!([]) };
    let Some(Value::Object(servers)) = root.get("mcpServers") else { return json!([]) };
    let list: Vec<Value> = servers
        .iter()
        .filter_map(|(name, server)| {
            let command = server.get("command").and_then(Value::as_str)?;
            let args = server
                .get("args")
                .and_then(Value::as_array)
                .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>())
                .unwrap_or_default();
            let env: Vec<Value> = server
                .get("env")
                .and_then(Value::as_object)
                .map(|map| {
                    map.iter()
                        .filter_map(|(key, value)| Some(json!({ "name": key, "value": value.as_str()? })))
                        .collect()
                })
                .unwrap_or_default();
            Some(json!({ "name": name, "command": command, "args": args, "env": env }))
        })
        .collect();
    json!(list)
}

/// 最小 JSON-RPC 客户端：一行一条消息。
struct Rpc {
    stdin: tokio::process::ChildStdin,
    lines: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    next_id: u64,
}

impl Rpc {
    async fn send(&mut self, value: Value) {
        let _ = self.stdin.write_all(format!("{value}\n").as_bytes()).await;
        let _ = self.stdin.flush().await;
    }

    /// 发一个请求，等它自己的回答；期间别的通知先跳过（握手阶段没有工具调用）。
    async fn call(
        &mut self,
        method: &str,
        params: Value,
        budget_ms: u64,
    ) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await;
        let deadline = tokio::time::Instant::now() + Duration::from_millis(budget_ms);
        loop {
            let line = match tokio::time::timeout_at(deadline, self.lines.next_line()).await {
                Ok(Ok(Some(line))) => line,
                Ok(Ok(None)) => return Err("进程退出".to_string()),
                Ok(Err(error)) => return Err(format!("输出中断：{error}")),
                Err(_) => return Err("等回答超时".to_string()),
            };
            let Ok(frame) = serde_json::from_str::<Value>(&line) else { continue };
            if frame.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = frame.get("error") {
                return Err(error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("没有说明")
                    .to_string());
            }
            return Ok(frame.get("result").cloned().unwrap_or_else(|| json!({})));
        }
    }
}
