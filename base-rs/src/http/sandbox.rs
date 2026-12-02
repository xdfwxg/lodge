//! 受限执行：agent 写的命令（证明、反例）在同一个沙箱里跑。
//! 入口是窄的：work 必须在声明过的根下、整轮不出网、超时杀进程组、输出原样带回。

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::AsyncReadExt;

use super::{fail, ApiError};
use crate::sandbox::{self, Network, TurnInputs, TurnSandbox};
use crate::state::App;

#[derive(Deserialize)]
pub struct RunRequest {
    pub work: String,
    pub command: String,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub max_processes: Option<u32>,
    /// 这次调用要碰的目录：调用方自己的副本由它声明，和 git/截图同一条规则。
    #[serde(default)]
    pub roots: Vec<String>,
}

/// 可执行的工作根由启动方声明；没声明就不执行，不猜。
fn declared_roots() -> Vec<PathBuf> {
    crate::platform::work_roots()
}

/// 启动时的根，加上这次调用自己声明的根（最多 8 个；每个都要是已存在的绝对目录）。
/// 三个沙箱动作（跑命令、git、截图）共用这一份规则，少一个入口就少一种漏法。
fn roots_with_declared(extra: &[String]) -> Result<Vec<PathBuf>, String> {
    if extra.len() > 8 {
        return Err("一次最多声明 8 个根".into());
    }
    let mut roots = declared_roots();
    for raw in extra {
        if !std::path::Path::new(raw).is_absolute() {
            return Err("声明的根要给绝对路径".into());
        }
        let path = std::fs::canonicalize(raw)
            .map_err(|_| format!("声明的根不存在：{raw}"))?;
        if !path.is_dir() {
            return Err(format!("声明的根不是目录：{raw}"));
        }
        roots.push(PathBuf::from(raw));
        roots.push(path);
    }
    roots.sort();
    roots.dedup();
    Ok(roots)
}

pub async fn run(
    State(app): State<Arc<App>>,
    Json(body): Json<RunRequest>,
) -> Result<Json<Value>, ApiError> {
    if body.command.trim().is_empty() {
        return Err(fail(StatusCode::BAD_REQUEST, "命令不能为空"));
    }
    let roots = roots_with_declared(&body.roots).map_err(|reason| fail(StatusCode::BAD_REQUEST, &reason))?;
    if roots.is_empty() {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "没有声明可执行的工作根；先设 LODGE_WORK_ROOTS 或这次带上 roots",
        ));
    }
    let work = std::fs::canonicalize(&body.work)
        .map_err(|_| fail(StatusCode::BAD_REQUEST, "工作目录不存在"))?;
    if !work.is_dir() {
        return Err(fail(StatusCode::BAD_REQUEST, "工作目录不是一个目录"));
    }
    if !roots.iter().any(|root| crate::platform::path_under(&work, root)) {
        // 拒绝要说清允许哪些根：只写“不在范围内”，人得去翻代码才知道该声明什么。
        let allowed = roots
            .iter()
            .map(|root| root.display().to_string())
            .collect::<Vec<_>>()
            .join("、");
        return Err(fail(
            StatusCode::FORBIDDEN,
            &format!("工作目录不在声明范围内；允许的根：{allowed}"),
        ));
    }
    let timeout = Duration::from_millis(body.timeout_ms.unwrap_or(120_000).clamp(1_000, 600_000));

    let other_worktrees = app
        .store
        .bots()
        .map_err(|error| fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("读成员目录失败：{error}")))?
        .iter()
        .filter_map(|bot| {
            bot.get("settings")
                .and_then(|settings| settings.get("cwd"))
                .and_then(Value::as_str)
                .filter(|path| !path.is_empty())
                .map(str::to_string)
        })
        .collect();
    let boundary = TurnSandbox::plan(TurnInputs {
        turn_id: uuid::Uuid::new_v4().to_string(),
        work: work.display().to_string(),
        other_worktrees,
        base_dir: app.store.dir().display().to_string(),
        home: crate::platform::home_dir(),
        network: Network::None,
        file_bytes: None,
        processes: body.max_processes,
        strict: false,
        // 平台自己重跑证明/反例：在一次性的副本里跑，可写的是这份副本。
        allow_work_write: true,
        engine_binary: None,
        mcp_reads: Vec::new(),
        local_ports: Vec::new(),
        // 平台自己跑检查，不带引擎会话。
        session_home: None,
    })
    .map_err(|reason| {
        fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("沙箱建立不起来：{reason}"),
        )
    })?;

    if let Some(free) = crate::sandbox::low_disk(boundary.work()) {
        return Err(fail(
            StatusCode::INSUFFICIENT_STORAGE,
            &format!("磁盘余量不足（只剩 {} MB）", free / (1024 * 1024)),
        ));
    }

    let mut command = crate::platform::shell_command(&body.command);
    command
        .current_dir(&work)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    crate::platform::hide_window(&mut command);
    sandbox::scrub_env(&mut command);
    command.env("CI", "1").env("LODGE_PROOF", "1");
    execute(boundary, command, timeout).await
}

/// 受限执行的唯一内核：同一套进程树看门人、输出收集和超时收口。
/// `/api/sandbox/run`（shell 命令）和 `/api/sandbox/git`（受控 git）都从这里出去。
async fn execute(
    boundary: TurnSandbox,
    command: tokio::process::Command,
    timeout: Duration,
) -> Result<Json<Value>, ApiError> {
    let mut command = boundary.apply(command, None).map_err(|reason| {
        fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("这一条命令需要沙箱，但{reason}"),
        )
    })?;

    let started = Instant::now();
    let mut child = command
        .spawn()
        .map_err(|error| fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("命令启动失败：{error}")))?;
    let pid = child.id().unwrap_or(0);
    // 进程数看门人：只数这一组；超限整组停掉。Windows 用 Job Object 计数和收树。
    let over_processes = Arc::new(AtomicBool::new(false));
    let finished = Arc::new(AtomicBool::new(false));
    #[cfg(windows)]
    let job = Arc::new(match crate::platform::Job::create(boundary.processes()) {
        Ok(job) => Some(job),
        Err(error) => {
            eprintln!("lodge-base-slice: 受限执行没有 Job（{error}）；只能按进程树兜底");
            None
        }
    });
    if pid > 0 {
        #[cfg(windows)]
        if let Some(job) = job.as_ref().as_ref() {
            if let Err(error) = job.assign(pid) {
                eprintln!("lodge-base-slice: 受限执行没有进 Job（{error}）；只能按进程树兜底");
            }
        }
        let over = over_processes.clone();
        let finished = finished.clone();
        let limit = boundary.processes() as usize;
        #[cfg(windows)]
        let job_for_watch = job.clone();
        tokio::spawn(async move {
            // 连续几拍数不出来才停：进程表最满的时候连 `ps` 都 fork 不出来；
            // 偶发一次读不到不该杀掉正常命令，一直读不到就是已经满了。
            let mut unreadable = 0u32;
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if finished.load(Ordering::Relaxed) {
                    break;
                }
                #[cfg(unix)]
                let too_many = match crate::sandbox::descendant_count(pid) {
                    Some(count) => {
                        unreadable = 0;
                        count > limit
                    }
                    None => {
                        unreadable += 1;
                        unreadable >= 2
                    }
                };
                #[cfg(windows)]
                let too_many = job_for_watch
                    .as_ref()
                    .as_ref()
                    .map(|job| job.active_processes() > limit)
                    .unwrap_or(false);
                if too_many {
                    over.store(true, Ordering::Relaxed);
                    #[cfg(unix)]
                    crate::sandbox::kill_tree(pid);
                    #[cfg(windows)]
                    if let Some(job) = job_for_watch.as_ref().as_ref() {
                        job.kill();
                    }
                    // 不停手：杀了再来一轮，漏掉的（刚 fork 出来的）下一拍继续收。
                    continue;
                }
            }
        });
    }
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let out_task = tokio::spawn(async move {
        let mut buffer = Vec::new();
        if let Some(stream) = stdout.as_mut() {
            let _ = stream.read_to_end(&mut buffer).await;
        }
        buffer
    });
    let err_task = tokio::spawn(async move {
        let mut buffer = Vec::new();
        if let Some(stream) = stderr.as_mut() {
            let _ = stream.read_to_end(&mut buffer).await;
        }
        buffer
    });
    // 超时连整个进程组一起杀：只杀 shell 会留下它拉起的子进程。
    let status = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) => Some(status),
        _ => {
            if pid > 0 {
                #[cfg(unix)]
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
                #[cfg(windows)]
                if let Some(job) = job.as_ref().as_ref() {
                    job.kill();
                }
            }
            let _ = child.wait().await;
            None
        }
    };
    finished.store(true, Ordering::Relaxed);
    let stdout = out_task.await.unwrap_or_default();
    let stderr = err_task.await.unwrap_or_default();
    let killed = if over_processes.load(Ordering::Relaxed) {
        Some("processes")
    } else {
        None
    };
    Ok(Json(json!({
        "code": status.and_then(|status| status.code()),
        "timedOut": status.is_none(),
        "killed": killed,
        "stdout": String::from_utf8_lossy(&stdout).to_string(),
        "stderr": String::from_utf8_lossy(&stderr).to_string(),
        "durationMs": started.elapsed().as_millis(),
    })))
}

/// 截图渲染：平台登记的第二个执行者。产品只给“截哪份页面、放哪里”；
/// 读、写、网边界由这里的声明定死（见 `render.rs`）。
#[derive(Deserialize)]
pub struct CaptureRequest {
    pub file: String,
    pub out: String,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default, rename = "timeoutMs")]
    pub timeout_ms: Option<u64>,
    /// 这次调用要碰的目录：页面和输出都在调用方自己的副本里时由它声明。
    #[serde(default)]
    pub roots: Vec<String>,
}

pub async fn capture(
    State(app): State<Arc<App>>,
    Json(body): Json<CaptureRequest>,
) -> Result<Json<Value>, ApiError> {
    let roots = roots_with_declared(&body.roots).map_err(|reason| fail(StatusCode::BAD_REQUEST, &reason))?;
    if roots.is_empty() {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "没有声明可执行的工作根；先设 LODGE_WORK_ROOTS",
        ));
    }
    if !std::path::Path::new(&body.file).is_absolute() || !std::path::Path::new(&body.out).is_absolute() {
        return Err(fail(StatusCode::BAD_REQUEST, "页面和输出都要给绝对路径"));
    }
    let file = std::fs::canonicalize(&body.file)
        .map_err(|_| fail(StatusCode::BAD_REQUEST, "要截的页面不存在"))?;
    if !file.is_file() {
        return Err(fail(StatusCode::BAD_REQUEST, "要截的页面不是一个文件"));
    }
    if !roots.iter().any(|root| crate::platform::path_under(&file, root)) {
        return Err(fail(StatusCode::FORBIDDEN, "要截的页面不在声明范围内"));
    }
    let out = std::path::PathBuf::from(&body.out);
    let out_dir = out
        .parent()
        .ok_or_else(|| fail(StatusCode::BAD_REQUEST, "输出路径缺少目录"))?;
    let out_dir = std::fs::canonicalize(out_dir)
        .map_err(|_| fail(StatusCode::BAD_REQUEST, "输出目录不存在"))?;
    if !roots.iter().any(|root| crate::platform::path_under(&out_dir, root)) {
        return Err(fail(StatusCode::FORBIDDEN, "输出目录不在声明范围内"));
    }
    let out = match out.file_name() {
        Some(name) if !name.is_empty() => out_dir.join(name),
        _ => return Err(fail(StatusCode::BAD_REQUEST, "输出路径缺少文件名")),
    };
    let width = body.width.unwrap_or(1200).clamp(200, 3840);
    let height = body.height.unwrap_or(900).clamp(200, 3840);
    let timeout = Duration::from_millis(body.timeout_ms.unwrap_or(30_000).clamp(5_000, 120_000));
    // 没有浏览器不是错误：如实说没有图，视觉证据跳过。
    let Some(browser) = crate::render::browser() else {
        return Ok(Json(json!({ "out": null, "reason": "本机没有浏览器" })));
    };
    let profile = std::env::temp_dir().join(format!("lodge-render-{}", uuid::Uuid::new_v4()));
    if let Err(error) = std::fs::create_dir_all(&profile) {
        return Ok(Json(json!({ "out": null, "reason": format!("渲染目录建不起来：{error}") })));
    }
    let boundary = match TurnSandbox::plan_platform(
        &out_dir,
        std::slice::from_ref(&out_dir),
        &app.store.dir().display().to_string(),
        &uuid::Uuid::new_v4().to_string(),
        None,
    ) {
        Ok(boundary) => boundary,
        Err(reason) => {
            let _ = std::fs::remove_dir_all(&profile);
            return Err(fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("沙箱建立不起来：{reason}"),
            ));
        }
    };
    if let Some(free) = crate::sandbox::low_disk(boundary.work()) {
        let _ = std::fs::remove_dir_all(&profile);
        return Err(fail(
            StatusCode::INSUFFICIENT_STORAGE,
            &format!("磁盘余量不足（只剩 {} MB）", free / (1024 * 1024)),
        ));
    }
    // 浏览器的进程间通信是用户临时目录里的 unix socket（macOS 上不认 TMPDIR）：
    // 只放开 unix socket，TCP 仍不许；其他目录照旧连绑都不行。
    let boundary = boundary
        .allow_unix_bind(&[std::env::temp_dir()])
        // 浏览器要注册自己的 mach 服务（渲染进程会合）；只按它的前缀放行。
        .allow_mach_register(&["com.google.Chrome.".to_string()])
        // 渲染器要整套 Mach 服务（窗口服务器、CoreDisplay 等）；普通回合仍只给最小集合。
        .allow_broad_mach();
    let mut command = match crate::render::command(&browser, &file, &out, &profile, width, height) {
        Ok(command) => command,
        Err(reason) => {
            let _ = std::fs::remove_dir_all(&profile);
            return Ok(Json(json!({ "out": null, "reason": reason })));
        }
    };
    command
        .current_dir(&out_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    crate::platform::hide_window(&mut command);
    sandbox::scrub_env(&mut command);
    // 清完环境再指临时目录：浏览器自己的临时 socket 和缓存都落在这一份 profile 里，
    // 沙箱只对这份目录放行 unix socket。
    command.env("TMPDIR", &profile);
    let outcome = execute(boundary, command, timeout).await;
    let _ = std::fs::remove_dir_all(&profile);
    let outcome = outcome?;
    if !out.is_file() {
        let stderr = outcome["stderr"].as_str().unwrap_or("");
        let tail: String = stderr.chars().rev().take(400).collect::<Vec<_>>().into_iter().rev().collect();
        return Ok(Json(json!({
            "out": null,
            "reason": if tail.trim().is_empty() { "渲染没有产出文件".to_string() } else { tail },
        })));
    }
    let bytes = std::fs::metadata(&out).map(|meta| meta.len()).unwrap_or(0);
    // 回给调用方它给的路径：写入用的是同一份文件的真实路径（/var 与 /private/var 是同一处）。
    Ok(Json(json!({ "out": body.out, "bytes": bytes })))
}

/// 受控 git：克隆、worktree、快照、回退、提交都走这里。
/// 基座只知道“声明的根 + git 的 argv + 超时”，不知道副本、房间、工作包是谁的；
/// 目录必须在声明根下，argv 里指到根外的绝对路径一律拒绝。
///
/// 启动时声明的是默认根；产品还可以为这一次调用额外声明根——用户选的源仓库
/// 可以在任何地方，产品是声明它的人。只认绝对路径、真实存在的目录，一次最多 8 个。
#[derive(Deserialize)]
pub struct GitRequest {
    pub work: String,
    pub args: Vec<String>,
    #[serde(default, rename = "timeoutMs")]
    pub timeout_ms: Option<u64>,
    #[serde(default, rename = "maxProcesses")]
    pub max_processes: Option<u32>,
    #[serde(default)]
    pub roots: Vec<String>,
}

/// `-c` 只放行产品用来定身份和输出格式的键；别的配置键能指到任意程序。
const GIT_CONFIG_KEYS: &[&str] = &["user.name", "user.email", "core.quotepath", "core.excludesFile"];
/// 能把 git 带到另一个目录的选项：值必须在声明根下。
const GIT_DIR_OPTIONS: &[&str] = &["-C", "--git-dir", "--git-common-dir", "--work-tree"];

pub async fn git(
    State(app): State<Arc<App>>,
    Json(body): Json<GitRequest>,
) -> Result<Json<Value>, ApiError> {
    if body.args.is_empty() {
        return Err(fail(StatusCode::BAD_REQUEST, "缺少 git 参数"));
    }
    let roots = roots_with_declared(&body.roots).map_err(|reason| fail(StatusCode::BAD_REQUEST, &reason))?;
    if roots.is_empty() {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "没有声明可执行的工作根；先设 LODGE_WORK_ROOTS",
        ));
    }
    let work = std::fs::canonicalize(&body.work)
        .map_err(|_| fail(StatusCode::BAD_REQUEST, "工作目录不存在"))?;
    if !work.is_dir() {
        return Err(fail(StatusCode::BAD_REQUEST, "工作目录不是一个目录"));
    }
    if !roots.iter().any(|root| crate::platform::path_under(&work, root)) {
        let allowed = roots
            .iter()
            .map(|root| root.display().to_string())
            .collect::<Vec<_>>()
            .join("、");
        return Err(fail(
            StatusCode::FORBIDDEN,
            &format!("工作目录不在声明范围内；允许的根：{allowed}"),
        ));
    }
    check_git_args(&body.args, &work, &roots)
        .map_err(|reason| fail(StatusCode::FORBIDDEN, &reason))?;
    let timeout = Duration::from_millis(body.timeout_ms.unwrap_or(120_000).clamp(1_000, 600_000));

    let boundary = TurnSandbox::plan_platform(
        &work,
        &roots,
        &app.store.dir().display().to_string(),
        &uuid::Uuid::new_v4().to_string(),
        body.max_processes,
    )
    .map_err(|reason| {
        fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("沙箱建立不起来：{reason}"),
        )
    })?;
    if let Some(free) = crate::sandbox::low_disk(boundary.work()) {
        return Err(fail(
            StatusCode::INSUFFICIENT_STORAGE,
            &format!("磁盘余量不足（只剩 {} MB）", free / (1024 * 1024)),
        ));
    }

    let mut command = tokio::process::Command::new("git");
    command
        .args(&body.args)
        .current_dir(&work)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    crate::platform::hide_window(&mut command);
    sandbox::scrub_env(&mut command);
    // 没有终端可以问账号密码；外网本来就不通，这两条只是让失败更快更清楚。
    command.env("GIT_TERMINAL_PROMPT", "0").env("GIT_CONFIG_NOSYSTEM", "1");
    execute(boundary, command, timeout).await
}

/// argv 校验：只接受 git 的普通参数；目录重定向必须在声明根内，绝对路径必须在声明根内。
fn check_git_args(args: &[String], work: &std::path::Path, roots: &[PathBuf]) -> Result<(), String> {
    let mut index = 0usize;
    while index < args.len() {
        let arg = &args[index];
        // `-c key=value`：只放行身份和输出格式，其他键能指向任意程序。
        if arg == "-c" {
            let value = args
                .get(index + 1)
                .ok_or_else(|| "`-c` 后面缺少配置".to_string())?;
            check_git_config(value, work, roots)?;
            index += 2;
            continue;
        }
        if let Some(value) = arg.strip_prefix("-c") {
            check_git_config(value, work, roots)?;
            index += 1;
            continue;
        }
        if arg == "--config-env" || arg.starts_with("--config-env=") {
            return Err("不接受 --config-env：配置不能从进程环境读".into());
        }
        if arg == "--exec-path" || arg.starts_with("--exec-path=") {
            return Err("不接受 --exec-path：git 只能用自己的程序".into());
        }
        if arg == "--upload-pack"
            || arg.starts_with("--upload-pack=")
            || arg == "--receive-pack"
            || arg.starts_with("--receive-pack=")
        {
            return Err("不接受 --upload-pack/--receive-pack：它们会启动任意程序".into());
        }
        let mut handled = false;
        for option in GIT_DIR_OPTIONS {
            if arg == option {
                let value = args
                    .get(index + 1)
                    .ok_or_else(|| format!("{option} 后面缺少目录"))?;
                check_git_path(value, work, roots, option)?;
                index += 2;
                handled = true;
                break;
            }
            if let Some(value) = arg.strip_prefix(&format!("{option}=")) {
                check_git_path(value, work, roots, option)?;
                index += 1;
                handled = true;
                break;
            }
        }
        if handled {
            continue;
        }
        if arg.starts_with("-C") && arg.len() > 2 {
            check_git_path(&arg[2..], work, roots, "-C")?;
            index += 1;
            continue;
        }
        if looks_absolute(arg) {
            check_git_path(arg, work, roots, "路径")?;
        }
        index += 1;
    }
    Ok(())
}

fn check_git_config(value: &str, work: &std::path::Path, roots: &[PathBuf]) -> Result<(), String> {
    let (key, setting) = value
        .split_once('=')
        .ok_or_else(|| format!("`-c {value}` 不是 key=value"))?;
    let key = key.trim().to_lowercase();
    if !GIT_CONFIG_KEYS.iter().any(|allowed| *allowed == key) {
        return Err(format!("不接受配置 {key}：只放行身份和输出格式"));
    }
    // `core.excludesFile` 的值是一个路径；指到声明根外就不算。
    if key == "core.excludesfile" {
        check_git_path(setting, work, roots, key.as_str())?;
    }
    Ok(())
}

fn looks_absolute(value: &str) -> bool {
    std::path::Path::new(value).is_absolute()
        || value.starts_with("file:")
        || (cfg!(windows) && (value.starts_with('\\') || value.as_bytes().get(1) == Some(&b':')))
}

/// 路径必须在声明根下；尚不存在的目录（clone 的目的地）按最近的已存在祖先判断。
fn check_git_path(
    value: &str,
    work: &std::path::Path,
    roots: &[PathBuf],
    label: &str,
) -> Result<(), String> {
    // git 允许用具名设备当路径（`diff --no-index /dev/null x`）；其他绝对路径都要在根内。
    if value == "/dev/null" || (!cfg!(windows) && value == "/dev/null") || (cfg!(windows) && value.eq_ignore_ascii_case("nul")) {
        return Ok(());
    }
    let value = value.strip_prefix("file://").unwrap_or(value);
    let path = std::path::Path::new(value);
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        work.join(path)
    };
    let resolved = resolve_existing(&joined).ok_or_else(|| format!("{label} 指到了不存在的目录：{value}"))?;
    if roots.iter().any(|root| crate::platform::path_under(&resolved, root)) {
        Ok(())
    } else {
        let allowed = roots
            .iter()
            .map(|root| root.display().to_string())
            .collect::<Vec<_>>()
            .join("、");
        Err(format!(
            "{label} 指到了声明根外：{value}；允许的根：{allowed}"
        ))
    }
}

/// 把路径解析成真实路径；不存在的部分拼在最近的已存在祖先后面。
fn resolve_existing(path: &std::path::Path) -> Option<PathBuf> {
    let mut existing = path.to_path_buf();
    let mut rest = PathBuf::new();
    loop {
        if let Ok(real) = std::fs::canonicalize(&existing) {
            return Some(real.join(&rest));
        }
        let parent = existing.parent()?.to_path_buf();
        let name = existing.file_name()?.to_os_string();
        rest = std::path::Path::new(&name).join(&rest);
        existing = parent;
    }
}

#[cfg(test)]
mod git_args_tests {
    use super::check_git_args;
    use std::path::PathBuf;

    fn setup() -> (PathBuf, PathBuf, Vec<PathBuf>) {
        let root = std::env::temp_dir().join(format!("lodge-git-args-{}", uuid::Uuid::new_v4()));
        let work = root.join("tree");
        std::fs::create_dir_all(work.join("sub")).expect("dirs");
        let root = std::fs::canonicalize(&root).expect("root");
        let work = std::fs::canonicalize(&work).expect("work");
        (root.clone(), work, vec![root])
    }

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn product_like_arguments_pass() {
        let (root, work, roots) = setup();
        for argv in [
            vec!["-c", "core.quotepath=false", "status", "--porcelain"],
            vec!["-c", "user.name=Lodge", "-c", "user.email=lodge@localhost", "commit", "-q", "-m", "x"],
            vec!["-C", "sub", "status"],
            vec!["worktree", "add", "-b", "b", "sub/next", "HEAD"],
            vec!["diff", "--no-index", "--no-color", "/dev/null", "file"],
            vec!["diff", "--no-color", "/dev/null", "file"],
        ] {
            check_git_args(&args(&argv), &work, &roots).expect(&format!("{argv:?}"));
        }
        // 声明根内的绝对路径可以指。
        check_git_args(&args(&[root.join("tree").to_str().unwrap(), "status"]), &work, &roots)
            .expect("absolute path inside the root");
    }

    #[test]
    fn escapes_are_rejected() {
        let (root, work, roots) = setup();
        let outside = std::fs::canonicalize(std::env::temp_dir()).expect("temp");
        let outside = outside.join("elsewhere").to_str().unwrap().to_string();
        for argv in [
            vec!["status".to_string(), "/etc/passwd".to_string()],
            vec!["-C".to_string(), outside.clone(), "status".to_string()],
            vec![format!("--git-dir={outside}"), "status".to_string()],
            vec!["--exec-path=/tmp".to_string(), "status".to_string()],
            vec!["-c".to_string(), "core.hooksPath=/tmp".to_string(), "commit".to_string()],
            vec!["--upload-pack=sh".to_string(), "fetch".to_string()],
        ] {
            assert!(check_git_args(&argv, &work, &roots).is_err(), "{argv:?} should be rejected");
        }
        // 相对路径爬到根外也不行：-C ../.. 落在根的上层。
        assert!(check_git_args(&args(&["-C", "../..", "status"]), &work, &roots).is_err());
        let _ = root;
    }
}
