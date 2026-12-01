//! 驱动：假驱动（契约探针）、真实 pi / claude / codex（外部 CLI，最小 runtime 契约）。
//! 基座不认识房型和角色；驱动只回答一次回合怎么跑、怎么停。
//!
//! claude v1 刻意不带内置工具（`--tools ""`），技能正文由一个只有 `use_skill` 的 MCP 服务器现取；
//! codex 用基座沙箱当边界（`--sandbox danger-full-access`），技能写进每回合的 `CODEX_HOME/skills`。
//! 两者都只用于聊天成员；工作室请用 pi。

pub mod acp;
pub mod exec_json;
pub mod fake;
pub mod pi;
pub mod profiles;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::AsyncBufReadExt;
use tokio::sync::oneshot;

use crate::events::message_frame;
use crate::model::{Lease, TurnOutcome, TurnUsage};
use crate::state::App;
use crate::store::{now, CardRow};
use crate::turns::{settle, Decision};
use crate::sandbox::denial::DenialWatch;

// 驱动的工具活动与提交号：pi 和 claude 共用一份，活动消息的形状只写一次。
pub(crate) fn step_of(name: &str, input: &str) -> Value {
    let parsed: Value = serde_json::from_str(input).unwrap_or(Value::Null);
    let text = |key: &str| {
        parsed
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string()
    };
    let clip = |value: String, limit: usize| -> String {
        let chars: Vec<char> = value.chars().collect();
        if chars.len() <= limit {
            value
        } else {
            format!("{}…", chars[..limit].iter().collect::<String>())
        }
    };
    let command = text("command");
    if !command.is_empty() {
        let first = command.lines().next().unwrap_or("").trim().to_string();
        return json!({
            "activity": "command",
            "target": clip(first, 200),
            "detail": clip(command, 400),
        });
    }
    let path = {
        let path = text("path");
        if path.is_empty() { text("file_path") } else { path }
    };
    let pattern = text("pattern");
    match (path.is_empty(), pattern.is_empty()) {
        (false, _) => json!({ "activity": "file", "target": clip(path, 240) }),
        (true, false) => json!({ "activity": "search", "target": clip(pattern, 120), "detail": clip(name.to_string(), 40) }),
        _ => Value::Null,
    }
}

/// 从工具结果里找判定提交号：形状由 runtime 决定，键名是平台约定的。
pub(crate) fn submission_of(output: &str) -> Option<String> {
    fn find(value: &serde_json::Value) -> Option<String> {
        match value {
            serde_json::Value::Object(map) => {
                if let Some(serde_json::Value::String(id)) = map.get("submissionId") {
                    if !id.is_empty() {
                        return Some(id.clone());
                    }
                }
                map.values().find_map(find)
            }
            serde_json::Value::Array(items) => items.iter().find_map(find),
            serde_json::Value::String(text) => serde_json::from_str::<serde_json::Value>(text).ok().and_then(|inner| find(&inner)),
            _ => None,
        }
    }
    serde_json::from_str::<serde_json::Value>(output).ok().and_then(|value| find(&value))
}


/// 工具活动的消息形状：Lodge 的房间判定靠它取回执，界面拿它显示这一回合做了什么。
pub(crate) fn activity_message(
    ctx: &DriverContext,
    item_id: &str,
    name: &str,
    input: &str,
    output: Option<&str>,
    ok: Option<bool>,
    duration_ms: Option<u64>,
) -> Value {
    let mut tool = json!({
        "itemId": item_id,
        "name": name,
        "label": name,
        "input": input,
    });
    // 刚开始的调用没有结论：不写 ok，房间才知道它还在跑。
    if let Some(ok) = ok {
        tool["ok"] = json!(ok);
    }
    let step = step_of(name, input);
    if !step.is_null() {
        tool["step"] = step;
    }
    if let Some(output) = output {
        tool["output"] = json!(output);
    }
    if let Some(ms) = duration_ms {
        tool["durationMs"] = json!(ms);
    }
    json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "at": crate::store::now(),
        "role": "agent",
        "kind": "activity",
        "turnId": ctx.turn_id,
        "from": { "botId": ctx.bot_id },
        "tool": tool,
    })
}



#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DriverKind {
    Fake,
    Pi,
    /// 画像驱动的一次性 CLI：参数、方言、MCP、技能都写在画像里。
    ExecJson(&'static str),
    /// 画像驱动的 ACP Agent：常驻会话、工具调用与权限请求走协议本身。
    Acp(&'static str),
    Unsupported,
}

/// 一台引擎能表达多细、能做哪些事；由驱动声明，发现时验证过才对外生效。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Capabilities {
    /// 引擎自己的审批通道：它会为工具调用停下来等人（pi 的扩展、ACP 的权限请求）。
    pub approval_review: bool,
    /// 外部 MCP 工具调用会先问人：引擎自己没有通道时，由基座网关在转发前问
    /// （`mcp_gate`）；有原生通道的（pi / ACP）走原生这条，不重复问。
    /// 它说的是“这类调用会交给人决定”，不是“引擎原生支持审批”。
    pub mcp_approval: bool,
    pub streaming: bool,
    pub tools: bool,
    /// 能不能把房间声明的契约工具（gate）挂进这一回合。
    /// 挂不上，工作室里就交不回方案或判定——这不是“不会先问人”，是交不出活。
    pub contracts: bool,
    /// "exact" | "coarse" | "off"：这具身体能多准地表达一个角色面。
    pub scope: &'static str,
    /// 引擎自己的控制面：它启动或续跑时一定要连的自家服务（codex 的 chatgpt.com）。
    /// 这不是干活要去的网站；房间等级决定放不放它进来。
    pub control_hosts: &'static [&'static str],
}

/// 一台引擎的全部事实，只写一次：怎么找、怎么验、能表达什么。
/// 发现层只把这份声明跑一遍；加一家新引擎 = 加一个模块和一行注册。
pub struct DriverSpec {
    pub kind: &'static str,
    pub display: &'static str,
    /// 模型从哪来：`cli` / `pi-settings` / 空。
    pub model_source: &'static str,
    pub model_label: &'static str,
    /// 显式指定入口的环境变量（驱动和发现共用同一个入口）。
    pub binary_env: &'static str,
    /// 注册时写下的显式入口；空就按环境变量和 PATH 找。
    pub binary_path: &'static str,
    pub binaries: &'static [&'static str],
    /// 查参数时先跑哪个帮助：子命令形态（codex exec）与顶层不同。
    pub help_args: &'static [&'static str],
    /// 驱动真的依赖的长参数；缺一个就说明这个版本驱动不了。
    pub required_flags: &'static [&'static str],
    pub capabilities: Capabilities,
}

/// 能驱动、且参与发现的引擎：注册表里的每一份画像；fake 只用于契约测试，不在这张表里。

pub struct DriverContext {
    pub thread_id: String,
    pub bot_id: String,
    pub turn_id: String,
    pub prompt: String,
    /// 成员的职责与语气（Lodge 的 soul）；有就作为 pi 的 system prompt。
    pub system: String,
    /// 这个成员分到的技能（名字, 正文）。正文按需读：pi 由 use_skill 工具取，别的驱动直接拼。
    pub skills: Vec<(String, String)>,
    pub model: String,
    /// 这一回合的边界（工作目录、可写根、读隔离、出网）。只有落在进程里的驱动用得到；
    /// 建不起来时它就不存在，驱动必须让回合诚实失败。
    pub sandbox: Option<crate::sandbox::TurnSandbox>,
    /// bot 设置里声明的原生工具（read/write/edit/bash…）；空就是不给工具。
    pub native_tools: Vec<String>,
    /// 这回合挂上的 MCP 工具（按真名写的模式，如 `mcp__server__*`）。
    pub mcp_tools: Vec<String>,
    /// 平台契约工具的前缀（由 Lodge 声明）；基座不认具体产品名。
    pub contract_tools: Vec<String>,
    /// 工作区已经同意的 MCP 提供方：这些服务器的工具不再逐条问。
    pub auto_mcp_servers: Vec<String>,
    /// 这次回合要挂的 MCP 服务器（mcp.json 结构）；None 表示不挂。
    pub mcp_json: Option<String>,
    /// Lodge 的 deny 选择器翻成 pi 的排除名单。
    pub exclude_tools: Vec<String>,
    /// 这一回合的工具调用数与时长上限；到点就停，终态写清原因。
    pub budget: crate::model::TurnBudget,
    /// 回合开始时刻：等审批只等到这一回合的剩余预算，不会在卡上再借一份。
    pub started_at: std::time::Instant,
    /// 审批级别：ask 时写/执行和外部工具先问人；auto 直接放行。
    pub approval_mode: String,
    pub lease: Lease,
    pub cancel: Arc<crate::turns::CancelToken>,
}

/// 画像对应的可执行文件：显式环境变量优先，否则按 PATH 找。
pub fn profile_binary(profile: &profiles::Profile) -> Option<std::path::PathBuf> {
    crate::discovery::locate_profile(profile)
}

pub fn spawn(app: Arc<App>, kind: DriverKind, ctx: DriverContext) {
    let supervisor = app.clone();
    let thread_id = ctx.thread_id.clone();
    let bot_id = ctx.bot_id.clone();
    let turn_id = ctx.turn_id.clone();
    // 驱动任务被监督：它正常结案时会自己写终态；如果它提前退出（panic、被 abort、忘了收尾），
    // 这里补一个失败终态，线程不会永远停在 running 等到重启。
    tokio::spawn(async move {
        let driver = tokio::spawn(run_driver(app, kind, ctx));
        let reason = match driver.await {
            Ok(()) => "驱动在写终态之前就退出了；这一回合按失败收尾。",
            Err(error) if error.is_panic() => "驱动异常退出（panic）；这一回合按失败收尾。",
            Err(_) => "驱动被中止；这一回合按失败收尾。",
        };
        crate::turns::settle(
            &supervisor.turns,
            &supervisor.store,
            &supervisor.events,
            &thread_id,
            &bot_id,
            &turn_id,
            TurnOutcome::Failed,
            reason,
            &TurnUsage::default(),
        );
        // 驱动已经写好终态时 claim 失败，上面这次 settle 是空操作。
    });
}

async fn run_driver(app: Arc<App>, kind: DriverKind, ctx: DriverContext) {
    // 越界事件：这一回合开着拒绝捕获时，先把日志流挂上，拒绝一出现就进时间线。
    let watch = match ctx.sandbox.as_ref().and_then(|sandbox| sandbox.denial_tag()) {
        Some(tag) => {
            DenialWatch::start(
                tag.to_string(),
                crate::platform::home_dir().map(|path| path.display().to_string()).unwrap_or_default(),
                app.clone(),
                ctx.thread_id.clone(),
                ctx.bot_id.clone(),
                ctx.turn_id.clone(),
            )
            .await
        }
        None => None,
    };
    // 回合的写授权按这一回合收回；helper 被外部停掉时它自己的 Drop 跑不到，这里是第二道。
    #[cfg(windows)]
    let revoke_scratch = ctx
        .sandbox
        .as_ref()
        .map(|sandbox| sandbox.scratch().to_path_buf());
    match kind {
        DriverKind::Fake => fake::run(app, ctx).await,
        DriverKind::Pi => pi::run(app, ctx).await,
        DriverKind::Acp(id) => match profiles::find(id) {
            Some(profile) => acp::run(app, ctx, profile).await,
            None => settle(
                &app.turns,
                &app.store,
                &app.events,
                &ctx.thread_id,
                &ctx.bot_id,
                &ctx.turn_id,
                TurnOutcome::Failed,
                "这个引擎的画像不在了；重新检查这台机器上的 Agent。",
                &TurnUsage::default(),
            ),
        },
        DriverKind::ExecJson(id) => match profiles::find(id) {
            Some(profile) => exec_json::run(app, ctx, profile).await,
            None => settle(
                &app.turns,
                &app.store,
                &app.events,
                &ctx.thread_id,
                &ctx.bot_id,
                &ctx.turn_id,
                TurnOutcome::Failed,
                "这个引擎的画像不在了；重新检查这台机器上的 Agent。",
                &TurnUsage::default(),
            ),
        },
        DriverKind::Unsupported => {
            settle(
                &app.turns,
                &app.store,
                &app.events,
                &ctx.thread_id,
                &ctx.bot_id,
                &ctx.turn_id,
                TurnOutcome::Failed,
                "这个成员用的驱动还没有接入；换一个模型或等驱动上线。",
                &TurnUsage::default(),
            );
        }
    }
    #[cfg(windows)]
    if let Some(scratch) = revoke_scratch.as_deref() {
        crate::sandbox::windows::revoke_turn(scratch);
    }
    if let Some(watch) = watch {
        watch.finish().await;
    }
}

/// 卡先落库再发事件：断线重连能看到同一张卡。落库失败返回 false，回合不能假装在等人。
/// 技能清单：名字 + 一句话。正文永远不进提示词，按需读由各引擎自己的机制负责。
pub fn skill_catalog(skills: &[(String, String)]) -> String {
    if skills.is_empty() {
        return String::new();
    }
    let mut out = String::from("可用的技能（需要时用 use_skill 读全文）：");
    for (name, text) in skills {
        out.push_str(&format!("\n- {}：{}", name, skill_summary(text)));
    }
    out
}

/// 技能正文写进回合目录：pi 的扩展、claude 的 use_skill 服务器都从这里读。
pub fn write_skill_files(dir: &std::path::Path, skills: &[(String, String)]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    for (name, text) in skills {
        std::fs::write(dir.join(format!("{name}.md")), text)?;
    }
    Ok(())
}

/// 技能文件夹形态（`<root>/<name>/SKILL.md`）：给按目录发现技能的引擎（codex）。
pub fn write_skill_dirs(root: &std::path::Path, skills: &[(String, String)]) -> std::io::Result<()> {
    for (name, text) in skills {
        let dir = root.join(name);
        std::fs::create_dir_all(&dir)?;
        std::fs::write(dir.join("SKILL.md"), text)?;
    }
    Ok(())
}

/// 不会自己读技能的引擎（claude）用它：一个只暴露 use_skill 的 stdio MCP 服务器。
/// codex 有原生技能目录，不用这一层。
pub const SKILL_MCP_SCRIPT: &str = include_str!("skill-mcp.mjs");

/// 给引擎的 MCP 配置：只有这一个服务器，正文从本回合的技能目录读。
pub fn skill_mcp_json(script: &std::path::Path, dir: &std::path::Path) -> String {
    serde_json::json!({
        "mcpServers": {
            "lodge_skills": {
                "command": "node",
                "args": [script.display().to_string(), dir.display().to_string()],
            }
        }
    })
    .to_string()
}

// 一句话摘要：跳过 frontmatter 和空行，取第一行正文，去掉标题符，最多 80 字。
fn skill_summary(text: &str) -> String {
    let mut in_front = false;
    let mut seen_front = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed == "---" {
            if !seen_front {
                in_front = true;
                seen_front = true;
                continue;
            }
            if in_front {
                in_front = false;
                continue;
            }
        }
        if in_front || trimmed.is_empty() {
            continue;
        }
        let body = trimmed.trim_start_matches('#').trim();
        if body.is_empty() {
            continue;
        }
        let mut summary: String = body.chars().take(80).collect();
        if body.chars().count() > 80 {
            summary.push('…');
        }
        return summary;
    }
    String::new()
}

/// 一张卡属于哪个回合：驱动手里有 `DriverContext`，网关的审批请求只有几个 id，
/// 两边都用这一份，卡的形状和落库不各写一遍。
pub(crate) struct AskTarget<'a> {
    pub thread_id: &'a str,
    pub bot_id: &'a str,
    pub turn_id: &'a str,
    pub lease_id: Option<&'a str>,
}

impl<'a> AskTarget<'a> {
    pub(crate) fn of(ctx: &'a DriverContext) -> Self {
        Self {
            thread_id: &ctx.thread_id,
            bot_id: &ctx.bot_id,
            turn_id: &ctx.turn_id,
            lease_id: Some(&ctx.lease.id),
        }
    }
}

pub(crate) fn emit_question(
    app: &App,
    ctx: &DriverContext,
    request_id: &str,
    tool: &str,
    text: &str,
    detail: &str,
    options: &[String],
) -> bool {
    ask_card(app, AskTarget::of(ctx), request_id, tool, text, detail, options, None)
}

/// 卡的唯一形状：落库 + 发事件。谁的通道开出来的都一样。
/// `host` 只给出口审批用（主机, 端口）；别的卡不写这两个字段。
pub(crate) fn ask_card(
    app: &App,
    target: AskTarget<'_>,
    request_id: &str,
    tool: &str,
    text: &str,
    detail: &str,
    options: &[String],
    host: Option<(&str, u16)>,
) -> bool {
    let mut payload = json!({
        "requestId": request_id,
        "requestType": "permission",
        "tool": tool,
        "subtitle": detail,
        "options": options,
    });
    if let Some((host, port)) = host {
        payload["host"] = json!(host);
        payload["port"] = json!(port);
    }
    if let Err(error) = app.store.save_card(&CardRow {
        request_id: request_id.to_string(),
        thread_id: target.thread_id.to_string(),
        bot_id: target.bot_id.to_string(),
        turn_id: target.turn_id.to_string(),
        tool: tool.to_string(),
        lease_id: target.lease_id.map(str::to_string),
        payload,
    }) {
        eprintln!("lodge-base-slice: 保存审批卡失败: {error}");
        return false;
    }
    let mut card = json!({
        "requestId": request_id,
        "requestType": "permission",
        "tool": tool,
        "subtitle": detail,
    });
    if let Some((host, port)) = host {
        card["host"] = json!(host);
        card["port"] = json!(port);
    }
    if !options.is_empty() {
        card["options"] = json!(options);
    }
    app.events.emit(message_frame(
        target.thread_id,
        json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "at": now(),
            "role": "agent",
            "kind": "question",
            "text": text,
            "turnId": target.turn_id,
            "from": { "botId": target.bot_id },
            "card": card,
        }),
    ));
    true
}

/// 先登记等待者，再发卡：客户端可能在事件到达的同一刻就回答。
pub(crate) fn prepare_ask(app: &App, request_id: &str, turn_id: &str) -> oneshot::Receiver<Decision> {
    let (tx, rx) = oneshot::channel();
    app.turns.register_card(request_id, turn_id, tx);
    rx
}

/// 等审批卡的结果。进程在等人时死了也要当场收口，不能干等到回合预算用完。
pub(crate) enum AskOutcome {
    Decision(Decision),
    Interrupted,
    /// 成员进程已经退出（被杀、崩溃）：卡作废，回合按“进程退出”收口。
    Exited,
}

async fn child_exited(child: Option<&mut tokio::process::Child>) {
    match child {
        Some(child) => {
            let _ = child.wait().await;
        }
        None => std::future::pending::<()>().await,
    }
}

pub(crate) async fn wait_ask(
    app: &App,
    ctx: &DriverContext,
    request_id: &str,
    rx: oneshot::Receiver<Decision>,
    child: Option<&mut tokio::process::Child>,
) -> AskOutcome {
    tokio::select! {
        _ = ctx.cancel.wait_cancelled() => {
            app.turns.drop_card(request_id);
            AskOutcome::Interrupted
        }
        // 进程没了，卡就没有人能回答：立刻收口，原因写“进程退出”。
        _ = child_exited(child) => {
            app.turns.drop_card(request_id);
            AskOutcome::Exited
        }
        // 等人回答可以等满这一回合的**剩余**预算；房间那边会先暂停并留卡，
        // 不能一到 15 分钟就把卡丢掉。剩余预算至少给一分钟，避免刚好到点就闪断。
        result = tokio::time::timeout(
            Duration::from_millis(
                ctx.budget
                    .max_ms
                    .saturating_sub(ctx.started_at.elapsed().as_millis() as u64)
                    .max(60_000),
            ),
            rx,
        ) => match result {
            Ok(Ok(decision)) => AskOutcome::Decision(decision),
            _ => {
                app.turns.drop_card(request_id);
                AskOutcome::Interrupted
            }
        }
    }
}

/// 驱动每轮把房间最近的对话带上：两个 CLI 驱动都靠这一条共享事实，
/// 不依赖 CLI 自己的会话，模型换代或会话结束都不影响房间记忆。
pub(crate) fn thread_context(app: &App, thread_id: &str) -> String {
    thread_context_since(app, thread_id, None, None, 12).0
}

/// 接着上一回合说时只补它没见过的消息：`after` 是上一回合提示词里最后带上的一条消息 id。
/// 返回（正文, 水位）：水位是这次看到的最后一条消息，下次接着往前推。
/// `self_id` 是正在说话的成员：续跑时它自己的话不再重复带给它；`limit` 是带几条成员文本。
pub(crate) fn thread_context_since(
    app: &App,
    thread_id: &str,
    after: Option<&str>,
    self_id: Option<&str>,
    limit: usize,
) -> (String, Option<String>) {
    // 活动与 digest 也占行数，所以多取一些，再只留最近 12 条成员文本。
    let Ok(messages) = app.store.thread_messages(thread_id, 60) else {
        return (String::new(), None);
    };
    // 水位：这一回合提示词里最后带上的一条消息；下一回合只补它之后的。
    let watermark = messages
        .iter()
        .filter_map(|message| message.get("id").and_then(serde_json::Value::as_str))
        .next_back()
        .map(str::to_string);
    let start = after.and_then(|id| messages.iter().position(|message| {
        message.get("id").and_then(serde_json::Value::as_str) == Some(id)
    })).map(|index| index + 1).unwrap_or(0);
    let messages = messages.into_iter().skip(start).collect::<Vec<_>>();
    let names: std::collections::HashMap<String, String> = app
        .store
        .bots()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|bot| {
            Some((
                bot.get("id")?.as_str()?.to_string(),
                bot.get("name")?.as_str()?.to_string(),
            ))
        })
        .collect();
    let mut lines = Vec::new();
    for message in messages {
        if message.get("kind").and_then(serde_json::Value::as_str) != Some("text") {
            continue;
        }
        let text = message
            .get("text")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        if text.is_empty() {
            continue;
        }
        let bot_id = message
            .get("from")
            .and_then(|from| from.get("botId"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        // 接着自己上一回合说时，自己的话已经在那段会话里，不再重复带。
        if self_id.is_some() && Some(bot_id) == self_id {
            continue;
        }
        let name = names.get(bot_id).map(String::as_str).unwrap_or("成员");
        let text: String = text.chars().take(400).collect();
        lines.push(format!("{name}：{text}"));
    }
    let text = lines.into_iter().rev().take(limit).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    (text, watermark)
}

/// 引擎自己会说“在重试”（网关没回、限流、超时）：把它变成一条事实给房间看。
/// 只展示，不参与判定——重试的上限和策略归引擎，基座只管把发生的事报出来。
pub(crate) fn retry_notice(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    if !(lower.contains("retrying") || lower.contains("no response from the gateway")) {
        return None;
    }
    // 尝试次数：`(6/9)` 或 `6/9`。
    let attempt = {
        let mut found = None;
        let bytes = line.as_bytes();
        let mut index = 0;
        while index + 2 < bytes.len() {
            if bytes[index].is_ascii_digit() && bytes[index + 1] == b'/' && bytes[index + 2].is_ascii_digit() {
                let mut start = index;
                while start > 0 && bytes[start - 1].is_ascii_digit() {
                    start -= 1;
                }
                let mut end = index + 2;
                while end + 1 < bytes.len() && bytes[end + 1].is_ascii_digit() {
                    end += 1;
                }
                found = Some(format!("{}", &line[start..=end]));
                break;
            }
            index += 1;
        }
        found
    };
    // 原因：去掉“重试”那一段和分隔符，只留人话；没有原因就只说次数。
    let reason = {
        let head = line.split('·').next().unwrap_or(line).trim();
        let cut = head.to_ascii_lowercase().find("retrying");
        let trimmed = cut.map(|at| head[..at].trim()).unwrap_or(head);
        trimmed.trim_end_matches(['.', ',', ' ']).to_string()
    };
    let reason: String = reason.chars().take(160).collect();
    let text = match (&attempt, reason.is_empty()) {
        (Some(attempt), false) => format!("引擎在重试 {attempt}：{reason}"),
        (Some(attempt), true) => format!("引擎在重试 {attempt}"),
        (None, false) => format!("引擎在重试：{reason}"),
        (None, true) => "引擎在重试".to_string(),
    };
    Some(text)
}

/// 收集 stderr 尾巴；顺便把引擎的重试报成 notice 帧（同一条只报一次）。
pub(crate) fn spawn_stderr_reader(
    stderr: tokio::process::ChildStderr,
    tail: Arc<std::sync::Mutex<String>>,
    app: Arc<App>,
    thread_id: String,
    bot_id: String,
    turn_id: String,
) {
    tokio::spawn(async move {
        let mut last_notice = String::new();
        let mut lines = tokio::io::BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(mut text) = tail.lock() {
                text.push_str(&line);
                text.push('\n');
                if text.len() > 8_000 {
                    *text = crate::text::tail_bytes(&text, 8_000).to_string();
                }
            }
            // 回执尾部：脱敏后有界地留几行，引擎挂住时看得出来它在等什么。
            app.turns.note_output(&turn_id, "stderr", &line);
            if let Some(notice) = retry_notice(&line) {
                if notice == last_notice {
                    continue;
                }
                last_notice = notice.clone();
                let message = json!({
                    "id": uuid::Uuid::new_v4().to_string(),
                    "threadId": thread_id,
                    "at": now(),
                    "role": "agent",
                    "authorRef": bot_id,
                    "kind": "notice",
                    "text": notice,
                    "turnId": turn_id,
                });
                app.events.emit(message_frame(&thread_id, message));
            }
        }
    });
}

/// 一次回合的资源上限。保险丝，不是产品旋钮：到线就停，理由进回执。
pub(crate) struct WatchLimits {
    pub processes: u32,
    pub memory: u64,
    pub disk: u64,
}

/// 看门狗量到的越界事实；驱动收尾时读它写理由。
pub(crate) struct WatchFlags {
    pub processes: Arc<AtomicBool>,
    pub memory: Arc<AtomicBool>,
    pub disk: Arc<AtomicBool>,
    /// 内存越界那一刻占得最多的几个进程（名字和大小）；只写一次，供回执说清是谁。
    pub memory_detail: Arc<std::sync::Mutex<Option<String>>>,
}

impl WatchFlags {
    /// 没有看门狗可挂时（没有 pid、非 Unix）用这一份：永远不越界。
    pub(crate) fn idle() -> Self {
        Self {
            processes: Arc::new(AtomicBool::new(false)),
            memory: Arc::new(AtomicBool::new(false)),
            disk: Arc::new(AtomicBool::new(false)),
            memory_detail: Arc::new(std::sync::Mutex::new(None)),
        }
    }
}

/// 内存保险丝断了的理由：上限之外再带上“占得最多的是谁”，回执里能直接看出是引擎、浏览器还是校验脚本。
pub(crate) fn memory_fuse_reason(limit_mb: u64, detail: &Arc<std::sync::Mutex<Option<String>>>) -> String {
    let hogs = detail
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .unwrap_or_default();
    let tail = if hogs.is_empty() {
        String::new()
    } else {
        format!("{hogs}。")
    };
    format!("这一回合的进程树超过内存上限（{limit_mb} MB）；已整组停掉。{tail}")
}

/// 回合进程树的看门狗：每 2 秒数进程、采内存、查磁盘余量，每 10 秒量一次回合目录的增长。
/// 超限整组停掉，继续盯着——漏掉的（刚 fork 出来的）下一拍再收。
///
/// 采样都在阻塞线程里做：`ps`/`du` 不能让异步 worker 陪着等磁盘。
/// 工作目录只有在**不含回合临时目录**时才单算：没声明 cwd 时工作目录就是 TMPDIR，
/// 量它既慢、量的也不是这一回合的账。
#[cfg(unix)]
pub(crate) fn watch_tree(
    pid: u32,
    limits: WatchLimits,
    scratch: Option<PathBuf>,
    work: Option<PathBuf>,
    cancel: Arc<crate::turns::CancelToken>,
) -> WatchFlags {
    let flags = WatchFlags {
        processes: Arc::new(AtomicBool::new(false)),
        memory: Arc::new(AtomicBool::new(false)),
        disk: Arc::new(AtomicBool::new(false)),
        memory_detail: Arc::new(std::sync::Mutex::new(None)),
    };
    let over = flags.processes.clone();
    let over_mem = flags.memory.clone();
    let over_disk = flags.disk.clone();
    let memory_detail = flags.memory_detail.clone();
    let debug_memory = std::env::var("LODGE_DEBUG_MEMORY").ok().as_deref() == Some("1");
    tokio::spawn(async move {
        // 连续几拍数不出来才停：进程表最满的时候连 `ps` 都 fork 不出来；
        // 偶发一次读不到不该杀掉正常回合，一直读不到就是已经满了。
        let mut unreadable = 0u32;
        let mut ticks = 0u32;
        let mut disk_baseline: Option<u64> = None;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            ticks += 1;
            if cancel.is_cancelled() {
                break;
            }
            let measure_disk = disk_baseline.is_none() || ticks % 5 == 0;
            let scratch_for_sample = scratch.clone();
            let work_for_sample = work.clone();
            let sample = tokio::task::spawn_blocking(move || {
                let processes = crate::sandbox::descendant_count(pid);
                let memory = crate::sandbox::descendant_rss_bytes(pid);
                let disk_low = scratch_for_sample
                    .as_deref()
                    .map(|path| crate::sandbox::low_disk(path).is_some())
                    .unwrap_or(false);
                let disk = if measure_disk {
                    turn_disk_bytes(scratch_for_sample.as_deref(), work_for_sample.as_deref())
                } else {
                    None
                };
                (processes, memory, disk_low, disk)
            })
            .await
            .ok();
            let Some((processes, memory, disk_low, disk)) = sample else {
                continue;
            };
            // 排障用：设了 LODGE_DEBUG_MEMORY=1 就把每拍的实测值写进基座日志（默认不写）。
            if debug_memory {
                eprintln!(
                    "lodge-base-slice: memory {} MB · processes {}",
                    memory.map(|bytes| bytes / (1024 * 1024)).unwrap_or(0),
                    processes.unwrap_or(0),
                );
            }
            let too_many = match processes {
                Some(count) => {
                    unreadable = 0;
                    count > limits.processes as usize
                }
                None => {
                    unreadable += 1;
                    unreadable >= 2
                }
            };
            let too_much_memory = memory.map(|bytes| bytes > limits.memory).unwrap_or(false);
            let mut too_much_disk = disk_low;
            if let Some(total) = disk {
                match disk_baseline {
                    Some(baseline) if total.saturating_sub(baseline) > limits.disk => {
                        too_much_disk = true;
                    }
                    None => disk_baseline = Some(total),
                    _ => {}
                }
            }
            if too_many || too_much_memory || too_much_disk {
                if too_many {
                    over.store(true, Ordering::Relaxed);
                }
                if too_much_memory {
                    over_mem.store(true, Ordering::Relaxed);
                    // 断的那一拍读一次带名字的进程表：回执里说清是引擎、浏览器还是校验脚本吃满了。
                    // 只读一次；读不到就不写，不拿空清单冒充“没有大户”。
                    let needs_detail = memory_detail
                        .lock()
                        .map(|slot| slot.is_none())
                        .unwrap_or(false);
                    if needs_detail {
                        let measured = memory.map(crate::sandbox::memory_size_text);
                        let process_count = processes;
                        let groups = tokio::task::spawn_blocking(move || {
                            crate::sandbox::descendant_memory_groups(pid, 3)
                        })
                        .await
                        .ok()
                        .flatten();
                        let groups_text = groups
                            .map(|groups| crate::sandbox::memory_groups_text(&groups))
                            .unwrap_or_default();
                        // 量到的总量、进程数、占得最多的几组：各自读到才写，读不到不猜。
                        let mut parts = Vec::new();
                        if let Some(measured) = measured {
                            parts.push(format!("量到 {measured}"));
                        }
                        if let Some(count) = process_count {
                            parts.push(format!("共 {count} 个进程"));
                        }
                        if !groups_text.is_empty() {
                            parts.push(format!("占得最多：{groups_text}"));
                        }
                        let text = parts.join("；");
                        if !text.is_empty() {
                            if let Ok(mut slot) = memory_detail.lock() {
                                if slot.is_none() {
                                    *slot = Some(text);
                                }
                            }
                        }
                    }
                }
                if too_much_disk {
                    over_disk.store(true, Ordering::Relaxed);
                }
                crate::sandbox::kill_tree(pid);
            }
        }
    });
    flags
}

/// 这一回合量到的磁盘占用：临时目录一定算；工作目录只有不含临时目录时才单算。
fn turn_disk_bytes(scratch: Option<&std::path::Path>, work: Option<&std::path::Path>) -> Option<u64> {
    let scratch = scratch?;
    let scratch_bytes = crate::sandbox::tree_bytes(scratch)?;
    let work_bytes = match work {
        Some(work) if !scratch.starts_with(work) => crate::sandbox::tree_bytes(work)?,
        _ => 0,
    };
    Some(scratch_bytes + work_bytes)
}

/// 进程没有给出终态就退出时的原因：优先用 stderr 尾巴，没有才用兜底句。
pub(crate) fn stderr_reason(tail: &Arc<std::sync::Mutex<String>>, fallback: &str) -> String {
    let text = tail
        .lock()
        .map(|text| text.trim().to_string())
        .unwrap_or_default();
    if text.is_empty() {
        fallback.to_string()
    } else {
        let lines: Vec<String> = text.lines().map(crate::redact::line).collect();
        let start = lines.len().saturating_sub(8);
        format!("{fallback}：{}", lines[start..].join(" / "))
    }
}

/// 时间预算的写法：短预算说秒，长预算说分钟，不把 1.5 秒写成「1 分钟」。
pub(crate) fn time_limit_text(max_ms: u64) -> String {
    if max_ms >= 60_000 {
        format!("{} 分钟", max_ms / 60_000)
    } else {
        format!("{:.1} 秒", max_ms as f64 / 1000.0)
    }
}

/// 一回合到点的三种原因：整回合超时、连续没输出、还是某个工具一直没回音。
pub(crate) enum ClockExpiry {
    Idle(String),
    Tool(String),
    Wall(String),
}

/// 一条命令能安静地跑多久：由产品在租约里声明（`toolMs`），没声明时基座保持原来的五分钟。
/// 它和“模型没有动静”（`idleMs`）是两件事：工具在跑时的沉默不是模型卡住，判据也不同。
/// 真房：一条 `find /` 扫全盘，安静了五分钟，房间干等——产品把这条声明收到两分钟。
fn tool_grace_ms(budget: &crate::model::TurnBudget) -> u64 {
    budget.tool_ms
}

/// 一回合的时间闸：墙上时间、连续没输出、工具在跑三条，所有驱动读同一份规则。
/// 以前只有 pi 看空闲时间；claude / codex 挂住时要等墙上预算（四小时）才收口，
/// 房间的复核超时先到，只能替它收尸——一个静默的回合挂了一小时。
pub(crate) struct TurnClock {
    deadline: tokio::time::Instant,
    idle_deadline: tokio::time::Instant,
    tool_deadline: Option<tokio::time::Instant>,
    open_tools: usize,
}

impl TurnClock {
    pub(crate) fn start(budget: &crate::model::TurnBudget) -> Self {
        let now = tokio::time::Instant::now();
        Self {
            deadline: now + Duration::from_millis(budget.max_ms),
            idle_deadline: now + Duration::from_millis(budget.idle_ms),
            tool_deadline: None,
            open_tools: 0,
        }
    }

    /// 下一次读超时等哪一刻：工具在跑时只等工具的回音上限，不再按“模型没动静”算。
    pub(crate) fn wait_until(&self) -> tokio::time::Instant {
        match self.tool_deadline {
            Some(tool_deadline) => self.deadline.min(tool_deadline),
            None => self.deadline.min(self.idle_deadline),
        }
    }

    /// 读到一行输出：空闲计时重新开始，墙上时间不重置。
    /// 等人回答审批卡的时间不算“没动静”：等待结束后也要 touch 一次。
    pub(crate) fn touch(&mut self, budget: &crate::model::TurnBudget) {
        if self.open_tools == 0 {
            self.idle_deadline = tokio::time::Instant::now() + Duration::from_millis(budget.idle_ms);
        }
    }

    /// 一个工具开始了：这段时间里的安静是命令在跑，不是模型卡住；
    /// 但它同样有到期时间——和模型没动静共用一个窗口。
    pub(crate) fn open_tool(&mut self, budget: &crate::model::TurnBudget) {
        self.open_tools += 1;
        if self.tool_deadline.is_none() {
            self.tool_deadline =
                Some(tokio::time::Instant::now() + Duration::from_millis(tool_grace_ms(budget)));
        }
    }

    /// 工具回来了：最后一件工具收尾时重新开始空闲计时。
    pub(crate) fn close_tool(&mut self, budget: &crate::model::TurnBudget) {
        self.open_tools = self.open_tools.saturating_sub(1);
        if self.open_tools == 0 {
            self.tool_deadline = None;
            self.touch(budget);
        }
    }

    /// 到点了，说清是哪一条：把“模型卡住”写成“预算用完”，房间会按错的方法修。
    pub(crate) fn expired(&self, budget: &crate::model::TurnBudget) -> ClockExpiry {
        let now = tokio::time::Instant::now();
        if now >= self.deadline {
            return ClockExpiry::Wall(format!(
                "这一回合超过时间上限（{}）；停在半路。",
                time_limit_text(budget.max_ms)
            ));
        }
        if let Some(tool_deadline) = self.tool_deadline {
            if now >= tool_deadline {
                // 停的时候说清楚是一条命令卡住了，并给出下一步：长命令拆小，或者放后台再取结果。
                return ClockExpiry::Tool(if budget.tool_ms >= 60_000 {
                    format!(
                        "一条命令 {} 分钟没跑完；这一回合先停。长命令拆小，或者放后台再取结果。",
                        budget.tool_ms / 60_000
                    )
                } else {
                    format!(
                        "一条命令 {} 秒没跑完；这一回合先停。长命令拆小，或者放后台再取结果。",
                        budget.tool_ms as f64 / 1000.0
                    )
                });
            }
        }
        if budget.idle_ms >= 60_000 {
            return ClockExpiry::Idle(format!(
                "Agent {} 分钟没有动静；这一回合先停。",
                budget.idle_ms / 60_000
            ));
        }
        ClockExpiry::Idle(format!(
            "Agent {} 秒没有动静；这一回合先停。",
            budget.idle_ms as f64 / 1000.0
        ))
    }
}

#[cfg(test)]
mod retry_notice_tests {
    use super::retry_notice;

    #[test]
    fn a_gateway_retry_line_becomes_a_plain_fact() {
        // 真实现场：客户端界面写着 "No response from the gateway · Retrying (6/9)"。
        assert_eq!(
            retry_notice("No response from the gateway · Retrying (6/9)"),
            Some("引擎在重试 6/9：No response from the gateway".to_string())
        );
        assert_eq!(retry_notice("Retrying (2/5)"), Some("引擎在重试 2/5".to_string()));
    }

    #[test]
    fn ordinary_stderr_does_not_enter_the_message_flow() {
        assert_eq!(retry_notice("npm WARN deprecated left-pad"), None);
        assert_eq!(retry_notice(""), None);
    }
}

#[cfg(test)]
mod clock_tests {
    use super::*;
    use crate::model::TurnBudget;

    fn budget(idle_ms: u64, tool_ms: u64) -> TurnBudget {
        TurnBudget {
            tool_calls: 100,
            max_ms: 60 * 60_000,
            idle_ms,
            tool_ms,
        }
    }

    // 真房：一条 `find /` 扫全盘，安静了五分钟，房间什么都不知道。
    // 工具的回音窗口由产品声明（toolMs），和“模型没动静”分开算。
    #[test]
    fn a_running_tool_gets_the_declared_tool_window() {
        let declared = budget(2 * 60_000, 2 * 60_000);
        let mut clock = TurnClock::start(&declared);
        clock.open_tool(&declared);
        let left = clock
            .wait_until()
            .saturating_duration_since(tokio::time::Instant::now());
        assert!(left <= std::time::Duration::from_millis(2 * 60_000));
        assert!(
            left > std::time::Duration::from_millis(110_000),
            "工具拿的是租约里的两分钟"
        );
    }

    // 产品不声明时用基座自己的默认（两分钟），和空闲窗口各算各的。
    #[test]
    fn a_tool_without_a_declaration_gets_the_base_default_window() {
        let undeclared = crate::model::budget_of(&serde_json::json!({}));
        let mut clock = TurnClock::start(&undeclared);
        clock.open_tool(&undeclared);
        let left = clock
            .wait_until()
            .saturating_duration_since(tokio::time::Instant::now());
        assert!(left > std::time::Duration::from_millis(110_000), "默认两分钟");
        assert!(left <= std::time::Duration::from_millis(2 * 60_000));
        // 空闲窗口再小也不影响工具：两件事各算各的。
        let narrow_idle = budget(30_000, 5 * 60_000);
        let mut clock = TurnClock::start(&narrow_idle);
        clock.open_tool(&narrow_idle);
        let left = clock
            .wait_until()
            .saturating_duration_since(tokio::time::Instant::now());
        assert!(left > std::time::Duration::from_millis(290_000), "工具不吃空闲窗口");
    }

    #[test]
    fn a_shorter_declared_tool_window_shortens_the_tool_ceiling() {
        let declared = budget(2 * 60_000, 30_000);
        let mut clock = TurnClock::start(&declared);
        clock.open_tool(&declared);
        let left = clock
            .wait_until()
            .saturating_duration_since(tokio::time::Instant::now());
        assert!(left <= std::time::Duration::from_millis(30_000));
    }

    #[test]
    fn a_shared_work_dir_is_not_counted_against_the_turn() {
        // 真事：没声明 cwd 时工作目录就是 TMPDIR，`du` 要把整个临时目录扫一遍，
        // 回合卡在启动前，`du` 自己在磁盘上等。临时目录在 work 里面时只量回合自己那一份。
        let root = std::env::temp_dir().join(format!("lodge-watch-{}", uuid::Uuid::new_v4()));
        let scratch = root.join("lodge-turns").join("turn");
        std::fs::create_dir_all(&scratch).unwrap();
        std::fs::write(scratch.join("small.bin"), vec![0u8; 256 * 1024]).unwrap();
        std::fs::write(root.join("shared.bin"), vec![0u8; 1024 * 1024]).unwrap();
        let counted = super::turn_disk_bytes(Some(&scratch), Some(&root)).expect("scratch is measurable");
        assert!(counted >= 256 * 1024, "the turn's own scratch counts: {counted}");
        assert!(counted < 1024 * 1024, "the shared work dir must not count: {counted}");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn the_tool_stop_text_names_the_command_and_the_next_step() {
        let declared = budget(2 * 60_000, 2 * 60_000);
        let mut clock = TurnClock::start(&declared);
        clock.open_tool(&declared);
        // 把工具到点时间拨到过去：只看措辞，不睡眠。
        clock.tool_deadline = Some(tokio::time::Instant::now() - std::time::Duration::from_millis(1));
        match clock.expired(&declared) {
            ClockExpiry::Tool(text) => {
                assert!(text.contains("一条命令 2 分钟没跑完"), "{text}");
                assert!(text.contains("拆小"), "{text}");
            }
            _ => panic!("工具到期要报 Tool，不报别的"),
        }
    }
}
