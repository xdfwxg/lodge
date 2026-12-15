//! 受限执行：agent 写的命令（证明、反例）在同一个沙箱里跑。
//! 入口是窄的：work 必须在声明过的根下、整轮不出网、超时杀进程组、输出原样带回。

use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Digest;
use tokio::io::AsyncReadExt;

use super::{fail, ApiError};
use crate::sandbox::git::check_git_args;
use crate::sandbox::roots::roots_with_declared;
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
        // 平台自己跑检查，不带引擎会话或用户输入。
        session_home: None,
        input_roots: Vec::new(),
        seed_paths: Vec::new(),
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
    /// 设备倍率：逻辑视口 × 倍率就是输出像素，设计稿的 2x/3x 图靠它。
    #[serde(default)]
    pub scale: Option<f32>,
    /// 默认背景：`transparent` 或 `#RRGGBB` / `#RRGGBBAA`。
    #[serde(default)]
    pub background: Option<String>,
    /// 输出像素坐标里的裁剪：x, y, w, h。
    #[serde(default)]
    pub clip: Option<[i32; 4]>,
    /// 这次调用要碰的目录：页面和输出都在调用方自己的副本里时由它声明。
    #[serde(default)]
    pub roots: Vec<String>,
    /// 预览截图：先把页面里的本地 CSS/图片/字体和普通脚本内联再截。
    #[serde(default)]
    pub bundle: bool,
    /// `bottom` 截页底；默认首屏。
    #[serde(default)]
    pub view: Option<String>,
}

#[derive(Deserialize)]
pub struct AuditRequest {
    pub file: String,
    /// PNG 所在的目录：平台只读声明根里的文件。
    #[serde(default)]
    pub roots: Vec<String>,
}

pub async fn audit(Json(body): Json<AuditRequest>) -> Result<Json<Value>, ApiError> {
    let roots = roots_with_declared(&body.roots).map_err(|reason| fail(StatusCode::BAD_REQUEST, &reason))?;
    if roots.is_empty() {
        return Err(fail(StatusCode::FORBIDDEN, "没有声明可审计的工作根；先设 LODGE_WORK_ROOTS"));
    }
    if !std::path::Path::new(&body.file).is_absolute() {
        return Err(fail(StatusCode::BAD_REQUEST, "图片要给绝对路径"));
    }
    let file = std::fs::canonicalize(&body.file)
        .map_err(|_| fail(StatusCode::BAD_REQUEST, "要审计的图片不存在"))?;
    if !file.is_file() {
        return Err(fail(StatusCode::BAD_REQUEST, "要审计的路径不是一个文件"));
    }
    if !roots.iter().any(|root| crate::platform::path_under(&file, root)) {
        return Err(fail(StatusCode::FORBIDDEN, "要审计的图片不在声明范围内"));
    }
    let facts = crate::audit::audit_file(&file).map_err(|reason| fail(StatusCode::BAD_REQUEST, &reason))?;
    Ok(Json(facts))
}

fn normalize_background(value: &str) -> Result<String, String> {
    let raw = value.trim().trim_start_matches('#');
    if raw.eq_ignore_ascii_case("transparent") || raw.eq_ignore_ascii_case("none") {
        return Ok("00000000".to_string());
    }
    if !matches!(raw.len(), 6 | 8) || !raw.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err(format!("背景颜色要 #RRGGBB、#RRGGBBAA 或 transparent：{value}"));
    }
    Ok(if raw.len() == 6 { format!("{raw}FF") } else { raw.to_string() })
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
    let width = body.width.unwrap_or(1200).clamp(1, 3840);
    let height = body.height.unwrap_or(900).clamp(1, 3840);
    let scale = body.scale.unwrap_or(1.0).clamp(1.0, 3.0);
    let background = match body.background.as_deref() {
        None => None,
        Some(value) => match normalize_background(value) {
            Ok(color) => Some(color),
            Err(reason) => return Err(fail(StatusCode::BAD_REQUEST, &reason)),
        },
    };
    let timeout = Duration::from_millis(body.timeout_ms.unwrap_or(30_000).clamp(5_000, 120_000));
    let view = body.view.as_deref().unwrap_or("top");
    if !matches!(view, "top" | "bottom") {
        return Err(fail(StatusCode::BAD_REQUEST, "view 只能是 top 或 bottom"));
    }
    // 没有浏览器不是错误：如实说没有图，视觉证据跳过。
    let Some(browser) = crate::render::browser() else {
        return Ok(Json(json!({ "out": null, "reason": "本机没有浏览器" })));
    };
    let mut page = std::fs::read(&file)
        .map_err(|error| fail(StatusCode::BAD_REQUEST, &format!("读不到要截的页面：{error}")))?;
    let mut bundle_facts = Value::Null;
    if body.bundle {
        // 页面已经确认在声明根里；内联资源也只认这个根，软链落到根外就不读。
        let root = roots
            .iter()
            .find(|root| crate::platform::path_under(&file, root))
            .cloned()
            .ok_or_else(|| fail(StatusCode::FORBIDDEN, "要截的页面不在声明范围内"))?;
        let bundled = crate::html_bundle::bundle(&file, &root)
            .map_err(|reason| fail(StatusCode::BAD_REQUEST, &reason))?;
        page = bundled.html.into_bytes();
        bundle_facts = json!({
            "assets": bundled.assets,
            "missing": bundled.missing,
            "truncated": bundled.truncated,
        });
    }
    if view == "bottom" {
        let html = String::from_utf8_lossy(&page);
        page = crate::html_bundle::bottom_view(&html).into_bytes();
    }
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
    let mut command = match crate::render::command(
        &browser,
        &page,
        &out,
        &profile,
        width,
        height,
        scale,
        background.as_deref(),
    ) {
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
    let raw = std::fs::read(&out)
        .map_err(|error| fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("读不到渲染结果：{error}")))?;
    let mut pixmap = resvg::tiny_skia::Pixmap::decode_png(&raw)
        .map_err(|error| fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("渲染结果不是 PNG：{error}")))?;
    let mut cropped = false;
    // headless Chrome 在 macOS 上把窗口高度钳到 200 逻辑像素：请求的视口更小时先裁回
    // 调用方要的那块，别把一张 200 高的图当成 100 高交回去。
    let expected_w = (width as f32 * scale).round().max(1.0) as u32;
    let expected_h = (height as f32 * scale).round().max(1.0) as u32;
    if pixmap.width() > expected_w || pixmap.height() > expected_h {
        let crop_w = expected_w.min(pixmap.width());
        let crop_h = expected_h.min(pixmap.height());
        let rect = resvg::tiny_skia::IntRect::from_xywh(0, 0, crop_w, crop_h)
            .ok_or_else(|| fail(StatusCode::INTERNAL_SERVER_ERROR, "视口裁剪失败"))?;
        pixmap = pixmap
            .clone_rect(rect)
            .ok_or_else(|| fail(StatusCode::INTERNAL_SERVER_ERROR, "视口裁剪失败"))?;
        cropped = true;
    }
    if let Some([x, y, width, height]) = body.clip {
        let x = x.max(0) as u32;
        let y = y.max(0) as u32;
        let width = (width.max(0) as u32).min(pixmap.width().saturating_sub(x));
        let height = (height.max(0) as u32).min(pixmap.height().saturating_sub(y));
        let rect = resvg::tiny_skia::IntRect::from_xywh(x as i32, y as i32, width, height)
            .ok_or_else(|| fail(StatusCode::BAD_REQUEST, "裁剪区域无效"))?;
        pixmap = pixmap
            .clone_rect(rect)
            .ok_or_else(|| fail(StatusCode::BAD_REQUEST, "裁剪区域在画布外"))?;
        cropped = true;
    }
    let bytes = if cropped {
        pixmap
            .encode_png()
            .map_err(|error| fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("裁剪结果编码失败：{error}")))?
    } else {
        raw
    };
    if cropped {
        std::fs::write(&out, &bytes)
            .map_err(|error| fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("裁剪结果写不回去：{error}")))?;
    }
    let digest = sha2::Sha256::digest(&bytes);
    // 回给调用方它给的路径：写入用的是同一份文件的真实路径（/var 与 /private/var 是同一处）。
    Ok(Json(json!({
        "out": body.out,
        "bytes": bytes.len(),
        "width": pixmap.width(),
        "height": pixmap.height(),
        "scale": scale,
        "sha256": format!("{digest:x}"),
        // 预览内联了什么、缺了什么：产品把缺口写进验收提示和交付卡。
        "bundle": bundle_facts,
        // 字体环境指纹：和 SVG 渲染共用一份算法，回答“这台机器当时有哪些字体”。
        "fonts": crate::fonts::system_fingerprint(),
    })))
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
