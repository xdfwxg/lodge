//! 通用一次性 CLI 驱动：参数、环境、MCP、技能、系统提示都由画像（`profiles.rs`）描述。
//!
//! 这里只认协议（`dialect`）和几个装配开关；别处不要再为某一台引擎写模块。
//! 沙箱、预算、取消、stderr 尾巴、进程组/看门人这些是所有引擎共用的机制，集中在这里。

use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
#[cfg(unix)]
use tokio::process::Command;

use super::profiles::{Dialect, McpMode, Profile, SkillsMode, SystemMode};
use super::{
    activity_message, stderr_reason, submission_of, thread_context_since, ClockExpiry,
    DriverContext, TurnClock,
};
use crate::events::message_frame;
use crate::model::{TurnOutcome, TurnUsage};
use crate::state::App;
use crate::turns::settle;

pub(crate) async fn run(app: Arc<App>, ctx: DriverContext, profile: &'static Profile) {
    turn_inner(&app, &ctx, profile).await;
    // 回合不管怎么结束，都把驱动进程组收掉；SIGKILL 兜底由看门人负责。
    ctx.cancel.stop();
    // 给看门人一点时间把子进程带走，再让 child 句柄析构。
    tokio::time::sleep(Duration::from_millis(300)).await;
}

async fn turn_inner(app: &Arc<App>, ctx: &DriverContext, profile: &'static Profile) {
    let Some(binary) = super::profile_binary(profile) else {
        settle_turn(
            app,
            ctx,
            profile,
            TurnOutcome::Failed,
            &format!("没找到 {} 命令；先安装并登录。", profile.display),
            &TurnUsage::default(),
        );
        return;
    };
    // 边界值由回合开始时一次性建好；没有它就没有这一回合（不猜、不裸跑）。
    let Some(sandbox) = ctx.sandbox.as_ref() else {
        settle_turn(
            app,
            ctx,
            profile,
            TurnOutcome::Failed,
            "这一回合没有边界值；驱动不起来。",
            &TurnUsage::default(),
        );
        return;
    };
    // 磁盘快满了就不开跑：写到一半撑满盘，坏的是整台机器，不只是这一回合。
    if let Some(free) = crate::sandbox::low_disk(sandbox.work()) {
        settle_turn(
            app,
            ctx,
            profile,
            TurnOutcome::Failed,
            &format!("磁盘余量不足（只剩 {} MB）；先腾出空间再跑。", free / (1024 * 1024)),
            &TurnUsage::default(),
        );
        return;
    }

    // Unix 外面套一层看门人：基座被 SIGKILL 时它会把整组子进程带走。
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

    let system = system_text(ctx, profile);
    // 接着上一回合说：同一线程、同一驱动留下的会话还在，就只补它没见过的消息。
    // 会话丢了（临时目录被清、CLI 换了版本）就不续，下一回合从完整上下文重来。
    let (resumed, session_reason) = resume_of(app, ctx, profile, sandbox);
    app.turns.record_session(
        &ctx.turn_id,
        json!({ "resumed": resumed.is_some(), "reason": session_reason }),
    );
    let resumed_id = resumed.as_ref().map(|row| row.session_id.clone());
    // 水位为空说明上一回合没有成功结算（失败、崩溃或还没跑完）：这一回合发完整上下文，
    // 重复几条比悄悄丢几条安全。
    let stored_watermark = resumed.as_ref().map(|row| row.watermark.clone()).unwrap_or_default();
    let after = if resumed_id.is_some() && !stored_watermark.is_empty() {
        Some(stored_watermark.as_str())
    } else {
        None
    };
    let (context, watermark) = thread_context_since(
        app,
        &ctx.thread_id,
        after,
        resumed_id.as_ref().map(|_| ctx.bot_id.as_str()),
        12,
    );
    let prompt = prompt_text(profile, &system, &context, &ctx.prompt);
    // 续跑有两种形状：一个旗标加 id（claude），或一整条子命令模板（codex 的 `exec resume <id>`）。
    // 后者不能和新建会话共用参数：codex 的 resume 子命令不接受 `--sandbox`。
    let uses_resume_args = resumed_id.is_some() && !profile.resume_args.is_empty();
    let resume_args: Vec<String> = match &resumed_id {
        Some(session_id) if !profile.resume_flag.is_empty() => {
            vec![profile.resume_flag.to_string(), session_id.clone()]
        }
        _ => Vec::new(),
    };
    let args_template = if uses_resume_args { profile.resume_args } else { profile.args };
    let mcp = mcp_args(ctx, profile, sandbox);
    let tool_args = tools_args(profile, ctx);
    let images = image_args(profile, ctx);
    let model = if ctx.model.trim().is_empty() {
        profile.default_model.to_string()
    } else {
        ctx.model.clone()
    };
    // 只有基座边界真的在生效时才让 codex 放开自己的沙箱；边界关着（显式关、或平台没有后端）
    // 就退回它自己的只读档，不把“没有边界”当成“边界由我兜底”。
    let sandbox_mode = if ctx.sandbox.is_some() && crate::sandbox::enabled() {
        "danger-full-access"
    } else {
        "read-only"
    };
    let scratch = sandbox.scratch().display().to_string();
    for arg in expand_args(
        args_template,
        &model,
        sandbox_mode,
        &scratch,
        &prompt,
        &system,
        &mcp,
        &tool_args,
        &images,
        &resume_args,
        resumed_id.as_deref().unwrap_or(""),
        sandbox.session_home(),
    ) {
        command.arg(arg);
    }
    if profile.skills == SkillsMode::CodexSkills && !ctx.skills.is_empty() {
        // 和 CODEX_HOME 同一份目录：技能每回合覆盖写，但会话文件要跨回合活着，不能放进一次性 scratch。
        let codex_home = sandbox
            .session_home()
            .map(|home| home.join("codex"))
            .unwrap_or_else(|| sandbox.scratch().join("codex"));
        let _ = std::fs::create_dir_all(&codex_home);
        let _ = crate::drivers::write_skill_dirs(&codex_home.join("skills"), &ctx.skills);
    }

    command
        .current_dir(sandbox.work())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    // 默认继承会把自己的凭据和平台变量一起交出去；只留声明过的那几样。
    crate::sandbox::scrub_env(&mut command);
    // 画像声明的环境变量在清扫之后注入，否则会被一起清掉。
    for (key, value) in profile.env {
        let expanded = replace_all(
            value,
            &model,
            sandbox_mode,
            &scratch,
            &prompt,
            &system,
            resumed_id.as_deref().unwrap_or(""),
            sandbox.session_home(),
        );
        // 画像里声明的目录（CODEX_HOME、CLAUDE_CONFIG_DIR 之类）先建出来：CLI 不会替我们建。
        if value.contains("{scratch}") || value.contains("{session_home}") {
            let _ = std::fs::create_dir_all(&expanded);
        }
        // 会话目录第一次用时把用户自己的设置带进来：CLI 从那里读端点和令牌。
        if value.contains("{session_home}") {
            if let Some(dir) = sandbox.session_home() {
                seed_session_home(dir);
            }
        }
        command.env(key, expanded);
    }
    for (env, file, file_env) in profile.credentials {
        let path = if !file_env.is_empty() {
            std::env::var(file_env).ok().filter(|value| !value.is_empty())
        } else {
            None
        };
        if let Some(value) = path.as_deref().and_then(credential) .or_else(|| credential(file)) {
            command.env(env, value);
        }
    }
    // 边界落到命令上：代理环境、平台包装。落不下来就不跑，不静默降级。
    // 回合标记必须在打包请求之前落进 env：助手读的是命令上的那一份。
    crate::sandbox::tag_turn(&mut command, &ctx.turn_id);
    let mut command = match sandbox.apply(command, Some(ctx.turn_id.as_str())) {
        Ok(command) => command,
        Err(reason) => {
            settle_turn(
                app,
                ctx,
                profile,
                TurnOutcome::Failed,
                &format!("这一回合需要沙箱，但{reason}；先修好再跑。"),
                &TurnUsage::default(),
            );
            return;
        }
    };
    // 回合标记：脱离进程树的子孙也认得出是谁的，收尾时一个不留。
    // 沙箱包装层默认把 stdin 接成管道；一次性 CLI 会等 stdin 的 EOF 才开跑。
    command.stdin(Stdio::null());
    #[cfg(windows)]
    crate::platform::hide_window(&mut command);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            // 续跑的会话连进程都没起来：丢掉句柄，下一回合从完整上下文重来，不反复撞同一堵墙。
            if resumed_id.is_some() {
                drop_session(app, ctx, profile, resumed_id.as_deref());
            }
            settle_turn(
                app,
                ctx,
                profile,
                TurnOutcome::Failed,
                &format!("{} 启动失败：{error}", profile.display),
                &TurnUsage::default(),
            );
            return;
        }
    };
    // 进程树看门人：数进程、采内存、读磁盘余量，超限整组停掉；理由进回执。
    let process_limit = ctx.sandbox.as_ref().map(|sandbox| sandbox.processes()).unwrap_or(128);
    let memory_limit = crate::sandbox::turn_memory_limit();
    let disk_limit = crate::sandbox::turn_disk_limit();
    let watch = {
        #[cfg(unix)]
        {
            match child.id() {
                Some(pid) => {
                    ctx.cancel.set_pid(pid);
                    if ctx.cancel.is_cancelled() {
                        ctx.cancel.cancel();
                    }
                    super::watch_tree(
                        pid,
                        super::WatchLimits {
                            processes: process_limit,
                            memory: memory_limit,
                            disk: disk_limit,
                        },
                        ctx.sandbox.as_ref().map(|sandbox| sandbox.scratch().to_path_buf()),
                        ctx.sandbox.as_ref().map(|sandbox| sandbox.work().to_path_buf()),
                        ctx.cancel.clone(),
                    )
                }
                None => super::WatchFlags::idle(),
            }
        }
        #[cfg(not(unix))]
        {
            super::WatchFlags::idle()
        }
    };

    let stderr_tail = Arc::new(std::sync::Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        super::spawn_stderr_reader(
            stderr,
            stderr_tail.clone(),
            app.clone(),
            ctx.thread_id.clone(),
            ctx.bot_id.clone(),
            ctx.turn_id.clone(),
        );
    }

    let Some(stdout) = child.stdout.take() else {
        if resumed_id.is_some() {
            drop_session(app, ctx, profile, resumed_id.as_deref());
        }
        settle_turn(
            app,
            ctx,
            profile,
            TurnOutcome::Failed,
            &format!("{} 没有可读的 stdout", profile.display),
            &TurnUsage::default(),
        );
        return;
    };
    match profile.dialect {
        Dialect::CodexExecJson => {
            read_codex_stream(
                app,
                ctx,
                profile,
                stdout,
                stderr_tail,
                watermark,
                resumed_id,
                resumed.is_some(),
                watch.processes.clone(),
                watch.memory.clone(),
                watch.disk.clone(),
                watch.limit.clone(),
            ).await;
        }
        Dialect::ClaudeStreamJson => {
            read_claude_stream(
                app,
                ctx,
                profile,
                stdout,
                stderr_tail,
                watermark,
                resumed_id,
                resumed.is_some(),
                watch.processes.clone(),
                watch.memory.clone(),
                watch.disk.clone(),
                watch.limit.clone(),
            ).await;
        }
        Dialect::PlainText => {
            read_plain_text(app, ctx, profile, stdout).await;
        }
    }
}

/// 提示词：角色 + 技能清单 + 房间上下文 + 这一轮。前缀式和系统提示参数共用同一份正文。
/// 这个线程上这个驱动留下的会话句柄；范围、指纹、工作目录或文件任何一项对不上就不续。
/// 不续的时候把旧句柄和文件一起清掉，别让下一回合再撞一次。
fn resume_of(
    app: &App,
    ctx: &DriverContext,
    profile: &Profile,
    sandbox: &crate::sandbox::TurnSandbox,
) -> (Option<crate::store::SessionRow>, &'static str) {
    if !profile.supports_resume() {
        return (None, "unsupported");
    }
    let Some(dir) = sandbox.session_home() else {
        return (None, "unsupported");
    };
    let row = app
        .store
        .session_of(&ctx.thread_id, &ctx.bot_id, profile.id)
        .ok()
        .flatten();
    let file_exists = row
        .as_ref()
        .map(|row| session_file_exists(dir, &row.session_id))
        .unwrap_or(false);
    match crate::session::choose(row.as_ref(), &ctx.session, file_exists) {
        crate::session::SessionChoice::Resume(row) => (Some(row.clone()), "resumed"),
        crate::session::SessionChoice::Fresh(miss) => {
            if let Some(row) = row.as_ref() {
                let _ = app.store.clear_session(&ctx.thread_id, &ctx.bot_id, profile.id);
                delete_session_file(dir, &row.session_id);
            }
            (None, miss.reason())
        }
    }
}

fn session_row(ctx: &DriverContext, profile: &Profile, session_id: &str, watermark: &str) -> crate::store::SessionRow {
    crate::store::SessionRow {
        thread_id: ctx.thread_id.clone(),
        bot_id: ctx.bot_id.clone(),
        driver: profile.id.to_string(),
        session_id: session_id.to_string(),
        watermark: watermark.to_string(),
        scope: ctx.session.scope.clone(),
        fingerprint: ctx.session.fingerprint.clone(),
        work_dir: ctx.session.work_dir.clone(),
    }
}

/// 句柄先落盘，水位留空：回合没跑完就崩了，下一回合也会发完整上下文，不会跳过失败那一段。
fn mark_session_pending(app: &App, ctx: &DriverContext, profile: &Profile, session_id: Option<&str>) {
    let Some(session_id) = session_id.filter(|value| !value.is_empty()) else { return };
    let _ = app.store.put_session(&session_row(ctx, profile, session_id, ""));
}

/// 只有成功结算才推进水位；重复几条比丢几条安全。
fn commit_session(
    app: &App,
    ctx: &DriverContext,
    profile: &Profile,
    session_id: Option<&str>,
    watermark: Option<&str>,
) {
    let Some(session_id) = session_id.filter(|value| !value.is_empty()) else { return };
    let _ = app.store.put_session(&session_row(ctx, profile, session_id, watermark.unwrap_or("")));
}

/// 续跑的会话坏了：句柄和文件一起丢，下一回合从零开始。
fn drop_session(app: &App, ctx: &DriverContext, profile: &Profile, session_id: Option<&str>) {
    let _ = app.store.clear_session(&ctx.thread_id, &ctx.bot_id, profile.id);
    let Some(dir) = ctx.sandbox.as_ref().and_then(|sandbox| sandbox.session_home()) else { return };
    if let Some(session_id) = session_id.filter(|value| !value.is_empty()) {
        delete_session_file(dir, session_id);
    }
}

fn delete_session_file(dir: &std::path::Path, session_id: &str) {
    for path in session_files(dir, session_id) {
        let _ = std::fs::remove_file(path);
    }
}

/// 各引擎把会话落在自己的一份布局里，只用“文件名以会话 id 结尾”这一条认：
/// claude 是 `<CLAUDE_CONFIG_DIR>/projects/<工作目录的编码>/<会话>.jsonl`，
/// codex 是 `<CODEX_HOME>/sessions/<年>/<月>/<日>/rollout-<时间>-<会话>.jsonl`。
/// 路径编码和目录层级都不归我们定，只找这个名字，不自己拼。
fn session_files(dir: &std::path::Path, session_id: &str) -> Vec<std::path::PathBuf> {
    let mut found = Vec::new();
    collect_session_files(dir, &format!("{session_id}.jsonl"), &mut found);
    found
}

fn collect_session_files(dir: &std::path::Path, suffix: &str, found: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_session_files(&path, suffix, found);
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.ends_with(suffix))
        {
            found.push(path);
        }
    }
}

fn session_file_exists(dir: &std::path::Path, session_id: &str) -> bool {
    !session_files(dir, session_id).is_empty()
}

/// 第一次用会话目录时，把用户自己的设置和凭据带进来：CLI 从配置目录读端点和令牌。
/// 已经有了就不覆盖——那是 CLI 自己维护的那一份。
fn seed_session_home(dir: &std::path::Path) {
    let Some(home) = crate::platform::home_dir() else {
        return;
    };
    for (from, to) in [
        (home.join(".claude").join("settings.json"), dir.join("settings.json")),
        (home.join(".claude").join(".credentials.json"), dir.join(".credentials.json")),
    ] {
        if from.is_file() && !to.exists() {
            let _ = std::fs::copy(&from, &to);
        }
    }
}

fn system_text(ctx: &DriverContext, profile: &Profile) -> String {
    match profile.system {
        SystemMode::PromptPrefix => {
            // 技能正文由 CLI 自己按目录发现时，提示词里不再重复一份清单；
            // 没有内存里技能通道的引擎（最低档）才把清单写进角色那一段。
            format!(
                "{}{}",
                ctx.system,
                if profile.skills == SkillsMode::CatalogOnly {
                    crate::drivers::skill_catalog(&ctx.skills)
                } else {
                    String::new()
                }
            )
        }
        SystemMode::AppendFlag => {
            format!("{}{}", ctx.system, crate::drivers::skill_catalog(&ctx.skills))
        }
    }
}

fn prompt_text(profile: &Profile, system: &str, context: &str, turn: &str) -> String {
    let mut prompt = String::new();
    // 系统提示走参数的引擎：角色不进正文，正文只有房间上下文和这一轮。
    if profile.system == SystemMode::PromptPrefix && !system.is_empty() {
        prompt.push_str("【你的角色】\n");
        prompt.push_str(system);
        prompt.push('\n');
    }
    if !context.is_empty() {
        prompt.push_str("【上下文】\n");
        prompt.push_str(context);
        prompt.push_str("\n\n");
    }
    prompt.push_str("【这一轮】\n");
    prompt.push_str(turn);
    prompt
}

#[allow(clippy::too_many_arguments)]
fn expand_args(
    template: &[&str],
    model: &str,
    sandbox_mode: &str,
    scratch: &str,
    prompt: &str,
    system: &str,
    mcp: &[String],
    tools: &[String],
    images: &[String],
    resume: &[String],
    session_id: &str,
    session_home: Option<&std::path::Path>,
) -> Vec<String> {
    let mut args = Vec::new();
    for template in template {
        match *template {
            "{mcp}" => args.extend(mcp.iter().cloned()),
            "{tools}" => args.extend(tools.iter().cloned()),
            "{images}" => args.extend(images.iter().cloned()),
            // 续跑旗标加会话 id；没有会话就整条丢掉，不留一个悬空参数。
            "{resume}" => args.extend(resume.iter().cloned()),
            other => {
                // 没指定模型时（模型由 CLI 自己的配置决定）`--model` 整条丢掉。
                if other == "{model}" && model.is_empty() {
                    if args.last().map(String::as_str) == Some("-m") || args.last().map(String::as_str) == Some("--model") {
                        args.pop();
                    }
                    continue;
                }
                args.push(replace_all(other, model, sandbox_mode, scratch, prompt, system, session_id, session_home));
            }
        }
    }
    args
}

fn replace_all(
    template: &str,
    model: &str,
    sandbox_mode: &str,
    scratch: &str,
    prompt: &str,
    system: &str,
    session_id: &str,
    session_home: Option<&std::path::Path>,
) -> String {
    template
        .replace("{model}", model)
        .replace("{sandbox}", sandbox_mode)
        .replace("{scratch}", scratch)
        .replace("{prompt}", prompt)
        .replace("{system}", system)
        .replace("{session}", session_id)
        .replace(
            "{session_home}",
            &session_home.map(|dir| dir.display().to_string()).unwrap_or_default(),
        )
}

/// 租约里的原生工具翻成这台引擎的工具名；没声明就是空档（不是“全部工具”）。
fn tools_args(profile: &Profile, ctx: &DriverContext) -> Vec<String> {
    if profile.tools_flag.is_empty() {
        return Vec::new();
    }
    let mut names: Vec<&'static str> = Vec::new();
    for tool in &ctx.native_tools {
        for (key, mapped) in profile.tools_map {
            if key != tool {
                continue;
            }
            for name in *mapped {
                if !names.contains(name) {
                    names.push(name);
                }
            }
        }
    }
    if names.is_empty() {
        return vec![profile.tools_flag.to_string(), profile.tools_empty.to_string()];
    }
    let mut args = vec![format!("{}={}", profile.tools_flag, names.join(","))];
    if !profile.permission_mode.is_empty() {
        args.push("--permission-mode".to_string());
        args.push(profile.permission_mode.to_string());
    }
    args
}

/// 图片原生附件：只给声明了旗标的引擎；路径标签仍由产品写在提示词里，
/// 模型既能看图，也能用文件工具打开原图。没有旗标就不伪造 image block。
fn image_args_for(flag: &str, inputs: &[crate::inputs::InputFile]) -> Vec<String> {
    if flag.is_empty() {
        return Vec::new();
    }
    let mut args = Vec::new();
    for file in inputs {
        if !file.mime.starts_with("image/") {
            continue;
        }
        args.push(flag.to_string());
        args.push(file.path.display().to_string());
    }
    args
}

fn image_args(profile: &Profile, ctx: &DriverContext) -> Vec<String> {
    image_args_for(profile.image_flag, &ctx.inputs)
}

fn mcp_args(ctx: &DriverContext, profile: &Profile, sandbox: &crate::sandbox::TurnSandbox) -> Vec<String> {
    match profile.mcp {
        McpMode::CodexConfig => ctx
            .mcp_json
            .as_deref()
            .map(codex_mcp_settings)
            .unwrap_or_default(),
        McpMode::JsonFile => {
            let mut servers = ctx
                .mcp_json
                .as_deref()
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .and_then(|value| value.get("mcpServers").and_then(Value::as_object).cloned())
                .unwrap_or_default();
            // 技能正文按需读：一个只有 use_skill 的 stdio 服务器挂进同一份配置。
            if profile.skills == SkillsMode::SkillMcp && !ctx.skills.is_empty() {
                let skills_dir = sandbox.scratch().join("skills");
                let _ = std::fs::write(
                    sandbox.scratch().join("skill-mcp.mjs"),
                    crate::drivers::SKILL_MCP_SCRIPT,
                );
                let _ = crate::drivers::write_skill_files(&skills_dir, &ctx.skills);
                if let Ok(Value::Object(extra)) = serde_json::from_str::<Value>(
                    &crate::drivers::skill_mcp_json(&sandbox.scratch().join("skill-mcp.mjs"), &skills_dir),
                ) {
                    if let Some(Value::Object(with_skills)) = extra.get("mcpServers") {
                        for (name, server) in with_skills {
                            servers.insert(name.clone(), server.clone());
                        }
                    }
                }
            }
            if servers.is_empty() {
                return Vec::new();
            }
            let path = sandbox.scratch().join("mcp.json");
            let json = serde_json::json!({ "mcpServers": servers });
            if std::fs::write(&path, json.to_string()).is_err() {
                return Vec::new();
            }
            vec![
                format!("--mcp-config={}", path.display()),
                "--strict-mcp-config".to_string(),
            ]
        }
        McpMode::None => Vec::new(),
    }
}

/// 把房间的 `{"mcpServers": {...}}` 翻成 codex 的 `-c mcp_servers.<name>.<key>=<toml>`。
pub(crate) fn codex_mcp_settings(mcp_json: &str) -> Vec<String> {
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(mcp_json) else { return Vec::new() };
    let Some(Value::Object(servers)) = root.get("mcpServers") else { return Vec::new() };
    let key = |name: &str| {
        let plain = !name.is_empty()
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if plain { name.to_string() } else { format!("\"{}\"", name.replace('"', "\\\"")) }
    };
    let mut settings = Vec::new();
    for (name, server) in servers {
        let Some(server) = server.as_object() else { continue };
        let base = format!("mcp_servers.{}", key(name));
        // exec 模式没有人在场，审批策略恒为 never；不声明“自动批准”的话，MCP 工具一律被拒
        // （MCP tool call requires approval）。服务器是我们自己交给这一回合的，按可信处理。
        settings.push("-c".to_string());
        settings.push(format!("{base}.default_tools_approval_mode=\"approve\""));
        if let Some(command) = server.get("command").and_then(Value::as_str) {
            settings.push("-c".to_string());
            settings.push(format!("{base}.command={}", toml_string(command)));
        }
        if let Some(Value::Array(args)) = server.get("args") {
            let args: Vec<String> = args.iter().filter_map(Value::as_str).map(toml_string).collect();
            settings.push("-c".to_string());
            settings.push(format!("{base}.args=[{}]", args.join(",")));
        }
        if let Some(Value::Object(env)) = server.get("env") {
            for (name, value) in env {
                if let Some(value) = value.as_str() {
                    settings.push("-c".to_string());
                    settings.push(format!("{base}.env.{name}={}", toml_string(value)));
                }
            }
        }
    }
    settings
}

/// TOML 基本字符串和 JSON 字符串的转义几乎一致（引号、反斜杠、控制字符）。
fn toml_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

fn credential(file: &str) -> Option<String> {
    if file.is_empty() {
        return None;
    }
    let home = std::env::var("HOME").ok()?;
    let path = file.replace('~', &home);
    let text = std::fs::read_to_string(path).ok()?;
    let key = text.trim();
    if key.is_empty() { None } else { Some(key.to_string()) }
}

fn settle_turn(
    app: &App,
    ctx: &DriverContext,
    _profile: &Profile,
    outcome: TurnOutcome,
    text: &str,
    usage: &TurnUsage,
) {
    if ctx.cancel.is_cancelled() {
        return;
    }
    // 终态帧的用量是准数；流式累计到这里就作废，不留第二份。
    app.turns.clear_usage(&ctx.turn_id);
    settle(
        &app.turns,
        &app.store,
        &app.events,
        &ctx.thread_id,
        &ctx.bot_id,
        &ctx.turn_id,
        outcome,
        text,
        usage,
    );
}

async fn read_plain_text(
    app: &App,
    ctx: &DriverContext,
    profile: &Profile,
    stdout: tokio::process::ChildStdout,
) {
    let mut lines = BufReader::new(stdout).lines();
    let mut text = String::new();
    let mut clock = TurnClock::start(&ctx.budget);
    loop {
        if ctx.cancel.is_cancelled() {
            return;
        }
        match tokio::time::timeout_at(clock.wait_until(), lines.next_line()).await {
            Ok(Ok(Some(line))) => {
                clock.touch(&ctx.budget);
                text.push_str(&line);
                text.push('\n');
            }
            Ok(Ok(None)) => break,
            Ok(Err(_)) => break,
            // 到点就是到点：不能把“卡住了”收成“完成”。
            Err(_) => {
                let expiry = clock.expired(&ctx.budget);
                app.turns.note_stop_detail(&ctx.turn_id, expiry.detail(&ctx.budget));
                let ClockExpiry::Wall(reason) = expiry;
                settle_turn(app, ctx, profile, TurnOutcome::Stopped, &reason, &TurnUsage::default());
                return;
            }
        }
    }
    settle_turn(app, ctx, profile, TurnOutcome::Completed, text.trim_end(), &TurnUsage::default());
}

/// 看门狗停了这一回合：只回答“保险丝断没断”，事实随 digest 走，句子由产品写。
fn limit_reached(
    over: &Arc<std::sync::atomic::AtomicBool>,
    over_mem: &Arc<std::sync::atomic::AtomicBool>,
    over_disk: &Arc<std::sync::atomic::AtomicBool>,
) -> bool {
    use std::sync::atomic::Ordering;
    over.load(Ordering::Relaxed) || over_mem.load(Ordering::Relaxed) || over_disk.load(Ordering::Relaxed)
}

/// 把保险丝事实交给回执；取走一次就清掉。
fn note_limit(app: &App, ctx: &DriverContext, limit: &Arc<std::sync::Mutex<Option<serde_json::Value>>>) {
    if let Some(facts) = limit.lock().ok().and_then(|mut slot| slot.take()) {
        app.turns.note_limit(&ctx.turn_id, facts);
    }
}

/// 连续三次“等待网络”且一次工具都没用，才算起不来；偶发一次重连不打断。
fn network_wait_is_fatal(count: u32, tool_calls: u64, elapsed: std::time::Duration) -> bool {
    count >= 3 && tool_calls == 0 && elapsed <= std::time::Duration::from_secs(60)
}

async fn read_codex_stream(
    app: &App,
    ctx: &DriverContext,
    profile: &Profile,
    stdout: tokio::process::ChildStdout,
    stderr_tail: Arc<std::sync::Mutex<String>>,
    watermark: Option<String>,
    session_id: Option<String>,
    resumed: bool,
    over: Arc<std::sync::atomic::AtomicBool>,
    over_mem: Arc<std::sync::atomic::AtomicBool>,
    over_disk: Arc<std::sync::atomic::AtomicBool>,
    limit: Arc<std::sync::Mutex<Option<serde_json::Value>>>,
) {
    let mut lines = BufReader::new(stdout).lines();
    let mut text = String::new();
    let mut last_error = String::new();
    let mut last_item_error = String::new();
    let mut tool_calls: u64 = 0;
    let mut tool_items: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut usage = TurnUsage::default();
    let mut clock = TurnClock::start(&ctx.budget);
    // 和 claude 一样：会话句柄随回合落盘，续跑时才有一个可靠的 id 可用。
    let mut active_session = session_id;
    let mut swapped = false;
    // 引擎连不上网络时会一直重连；等空闲窗口会白等两分钟。连续几次、一次工具都没动，
    // 就按“这一回合起不来”收口，并如实说原因（真房：出口代理被拒/TLS 不可用）。
    let mut network_waits: Option<(u32, std::time::Instant)> = None;

    loop {
        if ctx.cancel.is_cancelled() {
            return;
        }
        let line = match tokio::time::timeout_at(clock.wait_until(), lines.next_line()).await {
            Ok(Ok(Some(line))) => {
                // 原始行进回执尾部（脱敏在基座一处做）：引擎挂住时能看到它最后在说什么。
                app.turns.note_output(&ctx.turn_id, "stdout", &line);
                line
            }
            Ok(Ok(None)) => break,
            Ok(Err(error)) => {
                let reason = format!("{} 输出中断：{error}", profile.display);
                if resumed {
                    drop_session(app, ctx, profile, active_session.as_deref());
                }
                settle_turn(app, ctx, profile, TurnOutcome::Failed, &reason, &TurnUsage::default());
                return;
            }
            Err(_) => {
                let expiry = clock.expired(&ctx.budget);
                app.turns.note_stop_detail(&ctx.turn_id, expiry.detail(&ctx.budget));
                let ClockExpiry::Wall(reason) = expiry;
                // 停下不是失败：句柄留着，但水位清空，下一回合把上下文重发一遍再接着做。
                mark_session_pending(app, ctx, profile, active_session.as_deref());
                settle_turn(app, ctx, profile, TurnOutcome::Stopped, &reason, &TurnUsage::default());
                return;
            }
        };
        clock.touch(&ctx.budget);
        let Ok(frame) = serde_json::from_str::<Value>(&line) else { continue };
        match frame.get("type").and_then(Value::as_str).unwrap_or("") {
            "thread.started" => {
                // codex 在开跑时告诉我们会话 id；记下来，下一回合才能用 `exec resume` 接着讲。
                if let Some(thread) = frame
                    .get("thread_id")
                    .and_then(Value::as_str)
                    .filter(|value| !value.is_empty())
                {
                    if should_log_session(active_session.as_deref(), thread) {
                        eprintln!("lodge-base-slice: {} thread {thread}", profile.id);
                    }
                    // 引擎没按旧句柄走、自己开了新会话：旧文件不再被引用，顺手删掉。
                    if let Some(previous) = active_session.as_deref().filter(|id| *id != thread) {
                        if let Some(dir) = ctx.sandbox.as_ref().and_then(|sandbox| sandbox.session_home()) {
                            delete_session_file(dir, previous);
                        }
                        swapped = true;
                        ctx.turns.record_session(
                            &ctx.turn_id,
                            json!({ "resumed": true, "reason": "session-swapped" }),
                        );
                    }
                    active_session = Some(thread.to_string());
                    // 句柄先落盘、水位留空：回合中途失败或崩溃时，下一回合会把上下文重发一遍。
                    mark_session_pending(app, ctx, profile, active_session.as_deref());
                }
            }
            "item.started" => {
                let Some(item) = frame.get("item") else { continue };
                let Some(tool) = tool_item_of(item) else { continue };
                if !count_tool(app, ctx, profile, &mut tool_calls, &mut usage, &mut tool_items, &tool.id) {
                    return;
                }
                // 命令在跑的时候不出声是正常的；这段时间不按“模型没动静”计时。
                clock.open_tool(&ctx.budget);
                app.events.emit(message_frame(
                    &ctx.thread_id,
                    activity_message(ctx, &tool.id, &tool.name, &tool.input, None, None, None),
                ));
            }
            "item.completed" => {
                let item = frame.get("item");
                if let Some(tool) = item.and_then(tool_item_of) {
                    if !count_tool(app, ctx, profile, &mut tool_calls, &mut usage, &mut tool_items, &tool.id) {
                        return;
                    }
                    let submission = submission_of(&tool.output);
                    clock.close_tool(&ctx.budget);
                    app.turns.note_tool(&ctx.turn_id, &tool.name, tool.ok, submission.as_deref(), Some(&tool.input));
                    app.events.emit(message_frame(
                        &ctx.thread_id,
                        activity_message(ctx, &tool.id, &tool.name, &tool.input, Some(&tool.output), Some(tool.ok), None),
                    ));
                    continue;
                }
                match item.and_then(|item| item.get("type")).and_then(Value::as_str).unwrap_or("") {
                    "agent_message" => {
                        if let Some(part) = item.and_then(|item| item.get("text")).and_then(Value::as_str) {
                            text.push_str(part);
                        }
                    }
                    "error" => {
                        if let Some(message) = item
                            .and_then(|item| item.get("message"))
                            .and_then(Value::as_str)
                            .filter(|message| !message.trim().is_empty())
                        {
                            last_item_error = message.chars().take(300).collect();
                        }
                    }
                    _ => {}
                }
            }
            "turn.completed" => {
                let mut usage = usage_of(&frame);
                usage.tool_calls = tool_calls;
                // 结束在中途换了会话：不回传水位，下一回合发完整上下文把缺口补上。
                if swapped {
                    mark_session_pending(app, ctx, profile, active_session.as_deref());
                } else {
                    commit_session(app, ctx, profile, active_session.as_deref(), watermark.as_deref());
                }
                settle_turn(app, ctx, profile, TurnOutcome::Completed, &text, &usage);
                return;
            }
            "turn.failed" => {
                let detail = frame
                    .get("error")
                    .and_then(|error| error.get("message"))
                    .and_then(Value::as_str)
                    .filter(|message| !message.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        if !last_error.is_empty() {
                            last_error.clone()
                        } else if !last_item_error.is_empty() {
                            last_item_error.clone()
                        } else {
                            stderr_reason(&stderr_tail, "没有给出原因")
                        }
                    });
                // 续跑的会话没能接上（CLI 说找不到会话）：丢掉句柄和文件，下一回合从完整上下文重来。
                if resumed {
                    drop_session(app, ctx, profile, active_session.as_deref());
                }
                settle_turn(app, ctx, profile, TurnOutcome::Failed, &failure_reason(profile, &detail), &TurnUsage::default());
                return;
            }
            "error" => {
                if let Some(message) = frame.get("message").and_then(Value::as_str) {
                    if !message.trim().is_empty() {
                        last_error = message.chars().take(300).collect();
                    }
                    if message.contains("waiting for network") || message.contains("Reconnecting") {
                        let now = std::time::Instant::now();
                        let (count, since) = network_waits.unwrap_or((0, now));
                        let count = count + 1;
                        network_waits = Some((count, since));
                        if network_wait_is_fatal(count, tool_calls, now.duration_since(since)) {
                            settle_turn(
                                app,
                                ctx,
                                profile,
                                TurnOutcome::Failed,
                                "引擎连不上网络：它一直在重连（出口代理或 TLS 没有就绪）；这一回合先停下，检查这台机器的边界后再试。",
                                &TurnUsage::default(),
                            );
                            return;
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if ctx.cancel.is_cancelled() {
        return;
    }
    if limit_reached(&over, &over_mem, &over_disk) {
        note_limit(app, ctx, &limit);
        mark_session_pending(app, ctx, profile, active_session.as_deref());
        settle_turn(app, ctx, profile, TurnOutcome::Stopped, "", &TurnUsage::default());
        return;
    }
    let reason = if !last_error.is_empty() {
        failure_reason(profile, &last_error)
    } else if !last_item_error.is_empty() {
        failure_reason(profile, &last_item_error)
    } else {
        stderr_reason(&stderr_tail, &format!("{} 没有给出终态就退出了", profile.id))
    };
    if resumed {
        drop_session(app, ctx, profile, active_session.as_deref());
    }
    settle_turn(app, ctx, profile, TurnOutcome::Failed, &reason, &TurnUsage::default());
}

async fn read_claude_stream(
    app: &App,
    ctx: &DriverContext,
    profile: &Profile,
    stdout: tokio::process::ChildStdout,
    stderr_tail: Arc<std::sync::Mutex<String>>,
    watermark: Option<String>,
    session_id: Option<String>,
    resumed: bool,
    over: Arc<std::sync::atomic::AtomicBool>,
    over_mem: Arc<std::sync::atomic::AtomicBool>,
    over_disk: Arc<std::sync::atomic::AtomicBool>,
    limit: Arc<std::sync::Mutex<Option<serde_json::Value>>>,
) {
    let mut lines = BufReader::new(stdout).lines();
    let mut text = String::new();
    let mut tool_calls: u64 = 0;
    let mut tool_items: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    // 判定提交的全量入参随回执走：按下标记住每次调用的入参。
    let mut tool_inputs: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut usage = TurnUsage::default();
    // 流式累计：assistant 帧各自报一次用量，回合被外部停下时用它补齐“已用掉的部分”。
    let mut partial = TurnUsage::default();
    let mut clock = TurnClock::start(&ctx.budget);
    // 这一回合实际在用的会话：续跑时是旧句柄；引擎中途换了会话就跟着换。
    let mut active_session = session_id;
    // 引擎没按旧句柄走、自己开了新会话：这一回合的上下文只补了增量，新会话缺前面的历史。
    // 不回传水位，下一回合发完整上下文，把缺口补上。
    let mut swapped = false;

    loop {
        if ctx.cancel.is_cancelled() {
            return;
        }
        let line = match tokio::time::timeout_at(clock.wait_until(), lines.next_line()).await {
            Ok(Ok(Some(line))) => {
                // 原始行进回执尾部（脱敏在基座一处做）：引擎挂住时能看到它最后在说什么。
                app.turns.note_output(&ctx.turn_id, "stdout", &line);
                line
            }
            Ok(Ok(None)) => break,
            Ok(Err(error)) => {
                let reason = format!("{} 输出中断：{error}", profile.id);
                if resumed {
                    drop_session(app, ctx, profile, active_session.as_deref());
                }
                settle_turn(app, ctx, profile, TurnOutcome::Failed, &reason, &partial);
                return;
            }
            Err(_) => {
                let expiry = clock.expired(&ctx.budget);
                app.turns.note_stop_detail(&ctx.turn_id, expiry.detail(&ctx.budget));
                let ClockExpiry::Wall(reason) = expiry;
                // 停下不是失败：句柄留着，但水位清空，下一回合把上下文重发一遍再接着做。
                mark_session_pending(app, ctx, profile, active_session.as_deref());
                settle_turn(app, ctx, profile, TurnOutcome::Stopped, &reason, &partial);
                return;
            }
        };
        clock.touch(&ctx.budget);
        let Ok(frame) = serde_json::from_str::<Value>(&line) else { continue };
        match frame.get("type").and_then(Value::as_str).unwrap_or("") {
            "system" => {
                // 引擎自己报它用的是哪个模型：房间拿这条事实核对“写着的”和“实际跑的”。
                if let Some(model) = frame.get("model").and_then(Value::as_str) {
                    if !model.is_empty() {
                        usage.model = Some(model.to_string());
                    }
                }
                if let Some(session) = frame.get("session_id").and_then(Value::as_str) {
                    // 只在会话真的换了的时候说一句：续跑同一个会话的每一回合都打一行，
                    // 日志会被自己的话淹没，真出错时反而看不见（真房排障时就是这样）。
                    if !session.is_empty() {
                        if should_log_session(active_session.as_deref(), session) {
                            eprintln!("lodge-base-slice: {} session {session}", profile.id);
                        }
                        // 引擎没按旧句柄走，自己开了新会话：旧文件不再被引用，顺手删掉。
                        if let Some(previous) = active_session.as_deref().filter(|id| *id != session) {
                            if let Some(dir) = ctx.sandbox.as_ref().and_then(|sandbox| sandbox.session_home()) {
                                delete_session_file(dir, previous);
                            }
                            swapped = true;
                            ctx.turns.record_session(
                                &ctx.turn_id,
                                json!({ "resumed": true, "reason": "session-swapped" }),
                            );
                        }
                        active_session = Some(session.to_string());
                    }
                    // 句柄先落盘、水位留空：回合中途失败或崩溃时，下一回合会把上下文重发一遍。
                    mark_session_pending(app, ctx, profile, active_session.as_deref());
                }
            }
            "assistant" => {
                text.push_str(&assistant_text(&frame));
                // 每条 assistant 消息都带这一轮的 usage：先累计，外部停下时才有数可报。
                if let Some(next) = claude_message_usage_of(&frame) {
                    partial.merge(&next);
                    app.turns.note_usage(&ctx.turn_id, &partial);
                }
                for call in tool_uses_of(&frame) {
                    if !count_tool(app, ctx, profile, &mut tool_calls, &mut usage, &mut tool_items, &call.id) {
                        return;
                    }
                    tool_items.insert(call.id.clone(), call.name.clone());
                    tool_inputs.insert(call.id.clone(), call.input.clone());
                    // 命令在跑的时候不出声是正常的；这段时间不按“模型没动静”计时。
                    clock.open_tool(&ctx.budget);
                    app.events.emit(message_frame(
                        &ctx.thread_id,
                        activity_message(ctx, &call.id, &call.name, &call.input, None, None, None),
                    ));
                }
            }
            "user" => {
                for result in tool_results_of(&frame) {
                    let name = tool_items
                        .get(&result.id)
                        .cloned()
                        .unwrap_or_else(|| "工具".to_string());
                    let input = tool_inputs.remove(&result.id).unwrap_or_default();
                    let submission = submission_of(&result.output);
                    clock.close_tool(&ctx.budget);
                    app.turns.note_tool(&ctx.turn_id, &name, !result.is_error, submission.as_deref(), Some(&input));
                    app.events.emit(message_frame(
                        &ctx.thread_id,
                        activity_message(
                            ctx,
                            &result.id,
                            &name,
                            &input,
                            Some(&result.output),
                            Some(!result.is_error),
                            None,
                        ),
                    ));
                }
            }
            "result" => {
                // 用量从 result 帧取，但模型是 init 帧报的：换一份用量时把模型带过来。
                let reported_model = usage.model.clone();
                let mut usage = claude_usage_of(&frame);
                usage.model = reported_model;
                usage.tool_calls = tool_calls;
                match claude_failure_of(&frame) {
                    Some(detail) => {
                        // 续跑的会话没能接上（CLI 说找不到会话）：丢掉句柄和文件，下一回合从完整上下文重来。
                        if resumed {
                            drop_session(app, ctx, profile, active_session.as_deref());
                        }
                        settle_turn(app, ctx, profile, TurnOutcome::Failed, &failure_reason(profile, &detail), &usage);
                    }
                    None => {
                        let reply = if text.is_empty() {
                            frame.get("result").and_then(Value::as_str).unwrap_or("").to_string()
                        } else {
                            text.clone()
                        };
                        // 结束在中途换了会话：不回传水位，下一回合发完整上下文把缺口补上。
                        if swapped {
                            mark_session_pending(app, ctx, profile, active_session.as_deref());
                        } else {
                            commit_session(app, ctx, profile, active_session.as_deref(), watermark.as_deref());
                        }
                        settle_turn(app, ctx, profile, TurnOutcome::Completed, &reply, &usage);
                    }
                }
                return;
            }
            _ => {}
        }
    }

    if ctx.cancel.is_cancelled() {
        return;
    }
    if limit_reached(&over, &over_mem, &over_disk) {
        note_limit(app, ctx, &limit);
        mark_session_pending(app, ctx, profile, active_session.as_deref());
        settle_turn(app, ctx, profile, TurnOutcome::Stopped, "", &partial);
        return;
    }
    let reason = stderr_reason(&stderr_tail, &format!("{} 没有给出终态就退出了", profile.id));
    if resumed {
        drop_session(app, ctx, profile, active_session.as_deref());
    }
    settle_turn(app, ctx, profile, TurnOutcome::Failed, &reason, &partial);
}

/// assistant 帧里的正文；thinking 是中间推理，不进房间。
fn assistant_text(frame: &Value) -> String {
    frame
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|item| item.get("text").and_then(Value::as_str))
                .collect::<String>()
        })
        .unwrap_or_default()
}

struct ToolCall {
    id: String,
    name: String,
    input: String,
}

struct ToolResult {
    id: String,
    output: String,
    is_error: bool,
}

fn content_blocks(frame: &Value) -> Vec<&Value> {
    frame
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(Value::as_array)
        .map(|items| items.iter().collect())
        .unwrap_or_default()
}

fn tool_uses_of(frame: &Value) -> Vec<ToolCall> {
    content_blocks(frame)
        .into_iter()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("tool_use"))
        .filter_map(|item| {
            Some(ToolCall {
                id: item.get("id").and_then(Value::as_str).filter(|id| !id.is_empty())?.to_string(),
                name: item.get("name").and_then(Value::as_str).unwrap_or("工具").to_string(),
                input: item.get("input").map(Value::to_string).unwrap_or_default(),
            })
        })
        .collect()
}

fn tool_results_of(frame: &Value) -> Vec<ToolResult> {
    content_blocks(frame)
        .into_iter()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("tool_result"))
        .filter_map(|item| {
            Some(ToolResult {
                id: item.get("tool_use_id").and_then(Value::as_str).filter(|id| !id.is_empty())?.to_string(),
                output: block_text(item.get("content")),
                is_error: item.get("is_error").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect()
}

/// 工具结果的正文：可能是字符串，也可能是 `[{type:text,text}]`；两种形状都收。
fn block_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<String>(),
        _ => String::new(),
    }
}

/// 会话 id 只在换会话时说一次：续跑同一个会话的每一回合都打一行，日志会被自己淹没。
fn should_log_session(prior: Option<&str>, session: &str) -> bool {
    prior != Some(session)
}

fn claude_usage_of(frame: &Value) -> TurnUsage {
    let usage = frame.get("usage");
    let count = |key: &str| usage.and_then(|usage| usage.get(key)).and_then(Value::as_u64).unwrap_or(0);
    TurnUsage {
        input: count("input_tokens"),
        output: count("output_tokens"),
        cache_read: count("cache_read_input_tokens"),
        tool_calls: 0,
        model: None,
    }
}

/// assistant 帧：`message.usage` 是这一次模型调用的用量；没有就当作未报，不编 0。
fn claude_message_usage_of(frame: &Value) -> Option<TurnUsage> {
    let usage = frame.get("message").and_then(|message| message.get("usage"))?;
    let count = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
    Some(TurnUsage {
        input: count("input_tokens"),
        output: count("output_tokens"),
        cache_read: count("cache_read_input_tokens"),
        tool_calls: 0,
        model: None,
    })
}

/// result 帧的失败判定：CLI 自己说 is_error、subtype 以 error 开头，或 stop_reason=error。
fn claude_failure_of(frame: &Value) -> Option<String> {
    let subtype = frame.get("subtype").and_then(Value::as_str).unwrap_or("");
    let stop = frame.get("stop_reason").and_then(Value::as_str).unwrap_or("");
    let failed = frame.get("is_error").and_then(Value::as_bool) == Some(true)
        || subtype.starts_with("error")
        || stop == "error";
    if !failed {
        return None;
    }
    let detail = ["result", "error", "subtype"]
        .iter()
        .find_map(|key| {
            frame
                .get(*key)
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
        })
        .unwrap_or("没有给出原因");
    Some(format!("{}", detail.chars().take(300).collect::<String>()))
}

fn count_tool(
    app: &App,
    ctx: &DriverContext,
    profile: &Profile,
    tool_calls: &mut u64,
    usage: &mut TurnUsage,
    seen: &mut std::collections::HashMap<String, String>,
    id: &str,
) -> bool {
    if seen.contains_key(id) {
        return true;
    }
    *tool_calls += 1;
    usage.tool_calls = *tool_calls;
    ctx.turns.note_tool_call(&ctx.turn_id, *tool_calls);
    if *tool_calls > ctx.budget.tool_calls {
        let reason = format!(
            "工具调用到上限（{} 次）；这一回合停在半路。",
            ctx.budget.tool_calls
        );
        settle_turn(app, ctx, profile, TurnOutcome::Stopped, &reason, usage);
        return false;
    }
    seen.insert(id.to_string(), String::new());
    true
}

pub(crate) struct ToolItem {
    pub id: String,
    pub name: String,
    pub input: String,
    pub output: String,
    pub ok: bool,
}

/// codex 的工具 item：shell 命令、文件改动、MCP 调用三件事都算工具。
pub(crate) fn tool_item_of(item: &Value) -> Option<ToolItem> {
    let id = item.get("id").and_then(Value::as_str)?.to_string();
    match item.get("type").and_then(Value::as_str).unwrap_or("") {
        "command_execution" => Some(ToolItem {
            id,
            name: "bash".to_string(),
            input: item
                .get("command")
                .and_then(Value::as_str)
                .map(|command| serde_json::json!({ "command": command }).to_string())
                .unwrap_or_default(),
            output: item.get("aggregated_output").and_then(Value::as_str).unwrap_or("").to_string(),
            ok: item.get("status").and_then(Value::as_str) == Some("completed"),
        }),
        "file_change" => Some(ToolItem {
            id,
            name: "apply_patch".to_string(),
            input: item.get("changes").map(Value::to_string).unwrap_or_default(),
            output: item.get("status").and_then(Value::as_str).unwrap_or("").to_string(),
            ok: item.get("status").and_then(Value::as_str) == Some("completed"),
        }),
        "mcp_tool_call" => {
            let server = item.get("server").and_then(Value::as_str).unwrap_or("");
            let tool = item.get("tool").and_then(Value::as_str).unwrap_or("");
            let name = if server.is_empty() || tool.is_empty() {
                "mcp".to_string()
            } else {
                format!("mcp__{server}__{tool}")
            };
            let error = item
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("");
            Some(ToolItem {
                id,
                name,
                input: item.get("arguments").map(Value::to_string).unwrap_or_default(),
                output: item.get("result").map(Value::to_string).unwrap_or_else(|| error.to_string()),
                ok: error.is_empty() && item.get("status").and_then(Value::as_str) != Some("failed"),
            })
        }
        _ => None,
    }
}

fn usage_of(frame: &Value) -> TurnUsage {
    let usage = frame.get("usage");
    let count = |key: &str| usage.and_then(|usage| usage.get(key)).and_then(Value::as_u64).unwrap_or(0);
    TurnUsage {
        input: count("input_tokens"),
        output: count("output_tokens"),
        cache_read: count("cached_input_tokens"),
        tool_calls: 0,
        model: None,
    }
}

fn failure_reason(profile: &Profile, detail: &str) -> String {
    format!(
        "{}：{}",
        profile.failure_prefix,
        detail.chars().take(300).collect::<String>()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_network_waits_without_a_single_tool_call_are_fatal() {
        use std::time::Duration;
        assert!(!network_wait_is_fatal(1, 0, Duration::from_secs(1)));
        assert!(!network_wait_is_fatal(3, 1, Duration::from_secs(1)), "已经在动就不算起不来");
        assert!(network_wait_is_fatal(3, 0, Duration::from_secs(10)));
        assert!(!network_wait_is_fatal(3, 0, Duration::from_secs(120)), "慢慢重连不算");
    }

    #[test]
    fn a_tool_item_is_recognised_by_its_type() {
        let mcp = serde_json::json!({
            "id": "item_1",
            "type": "mcp_tool_call",
            "server": "files",
            "tool": "list",
            "arguments": { "path": "." },
            "result": { "submissionId": "s-1" },
            "status": "completed"
        });
        let tool = tool_item_of(&mcp).expect("mcp call is a tool");
        assert_eq!(tool.name, "mcp__files__list");
        assert!(tool.ok);
        assert_eq!(submission_of(&tool.output).as_deref(), Some("s-1"));
        let shell = serde_json::json!({
            "id": "item_2",
            "type": "command_execution",
            "command": "node check.mjs",
            "aggregated_output": "ok",
            "status": "completed"
        });
        assert_eq!(tool_item_of(&shell).map(|tool| tool.name), Some("bash".to_string()));
        assert!(tool_item_of(&serde_json::json!({ "id": "x", "type": "agent_message", "text": "hi" })).is_none());
    }

    #[test]
    fn native_images_are_only_passed_when_the_profile_declares_a_channel() {
        let image = crate::inputs::InputFile {
            group: "g1".into(),
            name: "a.png".into(),
            mime: "image/png".into(),
            path: std::path::PathBuf::from("/inputs/a.png"),
            sha256: "hash-a".into(),
            bytes: 1,
        };
        assert!(image_args_for("", std::slice::from_ref(&image)).is_empty());
        assert_eq!(
            image_args_for("-i", std::slice::from_ref(&image)),
            vec!["-i".to_string(), "/inputs/a.png".to_string()]
        );
        let text = crate::inputs::InputFile {
            name: "a.txt".into(),
            mime: "text/plain".into(),
            path: std::path::PathBuf::from("/inputs/a.txt"),
            ..image
        };
        assert!(image_args_for("-i", &[text]).is_empty());
    }

    #[test]
    fn a_resume_template_replaces_the_fresh_args() {
        // codex 的 resume 子命令不接受 `--sandbox`：续跑用整条模板，`{session}` 换成会话 id。
        let template = ["exec", "resume", "{session}", "--json", "--", "{prompt}"];
        let args = expand_args(
            &template, "", "danger-full-access", "/tmp", "hi", "", &[], &[], &[], &[], "s-1", None,
        );
        assert_eq!(args, vec!["exec", "resume", "s-1", "--json", "--", "hi"]);
    }

    #[test]
    fn a_resume_flag_still_expands_to_flag_and_id() {
        // claude 的形状不变：`{resume}` 展开成旗标加 id，没有会话就整条丢掉。
        let template = ["exec", "{resume}", "{prompt}"];
        let resumed = expand_args(
            &template, "", "read-only", "/tmp", "hi", "", &[], &[], &[],
            &["--resume".to_string(), "s-1".to_string()], "", None,
        );
        assert_eq!(resumed, vec!["exec", "--resume", "s-1", "hi"]);
        let fresh = expand_args(&template, "", "read-only", "/tmp", "hi", "", &[], &[], &[], &[], "", None);
        assert_eq!(fresh, vec!["exec", "hi"]);
    }

    #[test]
    fn a_codex_session_file_is_found_by_its_id_in_the_rollout_name() {
        let dir = std::env::temp_dir().join(format!("lodge-session-files-{}", std::process::id()));
        // 真实布局：CODEX_HOME 在成员会话目录下的 `codex/`，rollout 再按年月日分层。
        let nested = dir.join("codex").join("sessions").join("2026").join("12").join("05");
        std::fs::create_dir_all(&nested).unwrap();
        let rollout = nested.join("rollout-2026-12-05T10-00-00-abc-123.jsonl");
        std::fs::write(&rollout, "{}\n").unwrap();
        // claude 的布局也仍然认。
        let projects = dir.join("projects").join("-tmp-work");
        std::fs::create_dir_all(&projects).unwrap();
        let claude = projects.join("claude-1.jsonl");
        std::fs::write(&claude, "{}\n").unwrap();
        assert!(session_file_exists(&dir, "abc-123"));
        assert!(session_file_exists(&dir, "claude-1"));
        assert!(!session_file_exists(&dir, "abc"), "前缀不算同一个会话");
        assert!(!session_file_exists(&dir, "not-there"));
        delete_session_file(&dir, "abc-123");
        delete_session_file(&dir, "claude-1");
        assert!(!rollout.exists());
        assert!(!claude.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn group_mcp_servers_become_codex_config_overrides() {
        let text = r#"{"mcpServers":{"probe":{"command":"node","args":["server.mjs"],"env":{"ID":"r-1"}},"odd.name":{"command":"x","args":[]}}}"#;
        let settings = codex_mcp_settings(text);
        assert!(settings.contains(&"mcp_servers.probe.command=\"node\"".to_string()));
        assert!(settings.contains(&"mcp_servers.probe.args=[\"server.mjs\"]".to_string()));
        assert!(settings.contains(&"mcp_servers.probe.env.ID=\"r-1\"".to_string()));
        assert!(settings.contains(&"mcp_servers.\"odd.name\".command=\"x\"".to_string()));
        assert!(codex_mcp_settings("not json").is_empty());
    }
}

#[cfg(test)]
mod session_log_tests {
    use super::should_log_session;

    #[test]
    fn the_session_id_is_logged_only_when_it_changes() {
        assert!(should_log_session(None, "s-1"), "第一次见到要打");
        assert!(!should_log_session(Some("s-1"), "s-1"), "同一个会话续跑不再打");
        assert!(should_log_session(Some("s-1"), "s-2"), "换了会话要打");
    }
}
