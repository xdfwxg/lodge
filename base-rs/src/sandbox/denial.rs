//! 拒绝捕获：给 Seatbelt 的 deny 规则打上这一回合的标签，读本机的沙箱日志，
//! 把“被边界挡住”变成一条带回合身份的事实；房间里的措辞归产品层。
//!
//! 借的是 MXC `captureDenials` 的思路（规则打标 + `log stream` + 就绪/收尾 marker），
//! 实现是自己的：它和 `profileOverride` 互斥，而我们 macOS 的规则正是走 override。

use std::collections::HashSet;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::events::message_frame;
use crate::state::App;
use crate::store::now;

const LOG_TOOL: &str = "/usr/bin/log";
const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";
const MARKER_TARGET: &str = "/private/var/empty";
const READY_LIMIT: Duration = Duration::from_secs(5);
const DONE_LIMIT: Duration = Duration::from_secs(3);
const MAX_NOTICES: usize = 20;

/// 一次回合的拒绝捕获。drop 或 `finish` 都会收掉 `log stream`。
pub struct DenialWatch {
    tag: String,
    child: Option<tokio::process::Child>,
    task: Option<tokio::task::JoinHandle<()>>,
    ready: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
}

impl DenialWatch {
    pub async fn start(
        tag: String,
        home: String,
        app: Arc<App>,
        thread_id: String,
        bot_id: String,
        turn_id: String,
    ) -> Option<Self> {
        if tag.is_empty() || !tool_available(LOG_TOOL) || !tool_available(SANDBOX_EXEC) {
            return None;
        }
        // 直接看日志流，不经 shell：收尾时杀掉这一个进程就够了，
        // 不会有 `kill 0` 误伤进程组这类事故。
        let mut child = tokio::process::Command::new(LOG_TOOL)
            .arg("stream")
            .arg("--style")
            .arg("ndjson")
            .arg("--predicate")
            .arg(format!(r#"sender == "Sandbox" AND eventMessage CONTAINS "{tag}""#))
            // 兜底：基座被强杀时孩子没人收，日志流自己到点退出，不留常驻孤儿。
            .arg("--timeout")
            .arg("1h")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let stdout = child.stdout.take()?;
        let ready = Arc::new(AtomicBool::new(false));
        let done = Arc::new(AtomicBool::new(false));
        let ready_task = ready.clone();
        let done_task = done.clone();
        let tag_task = tag.clone();
        let home_task = home.clone();
        let task = tokio::spawn(async move {
            let mut seen: HashSet<String> = HashSet::new();
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                match parse_line(&line, &tag_task) {
                    Some(Event::Ready) => ready_task.store(true, Ordering::Relaxed),
                    Some(Event::Done) => done_task.store(true, Ordering::Relaxed),
                    Some(Event::Denied { operation, target }) => {
                        // 只把用户能理解的越界放进时间线：数据真的被挡。
                        // 引擎启动时的系统探测（mach、设备、locale 文件）不是越界，说了只是噪音。
                        if !meaningful(&operation, &target, &home_task) {
                            continue;
                        }
                        // 基座只报事实：什么操作、碰了哪里。房间里的措辞归产品。
                        let text = if target.is_empty() {
                            operation.clone()
                        } else {
                            format!("{operation} {target}")
                        };
                        if !seen.insert(text.clone()) || seen.len() > MAX_NOTICES {
                            continue;
                        }
                        let message = json!({
                            "id": uuid::Uuid::new_v4().to_string(),
                            "threadId": thread_id,
                            "at": now(),
                            "role": "agent",
                            "authorRef": bot_id,
                            "kind": "notice",
                            "text": text,
                            "turnId": turn_id,
                            "meta": { "kind": "denial", "operation": operation, "target": target },
                        });
                        app.events.emit(message_frame(&thread_id, message));
                    }
                    None => {}
                }
            }
        });
        let watch = Self {
            tag: tag.clone(),
            child: Some(child),
            task: Some(task),
            ready,
            done,
        };
        // 等就绪标记：marker 被拒才会在日志里出现，证明 log stream 已经在听。
        if watch.wait_marker("ready", &watch.ready, READY_LIMIT).await {
            Some(watch)
        } else {
            eprintln!("lodge-base-slice: denial watch not ready for {tag}");
            None
        }
    }

    pub async fn finish(mut self) {
        let _ = self.wait_marker("done", &self.done, DONE_LIMIT).await;
        self.stop();
    }

    async fn wait_marker(&self, name: &str, flag: &AtomicBool, limit: Duration) -> bool {
        let profile = format!(
            "(version 1)(allow default)(deny file-read-metadata (with message \"{}:{name}\") (literal \"{MARKER_TARGET}\"))",
            self.tag,
        );
        let path = std::env::temp_dir().join(format!("lodge-marker-{}-{name}.sb", uuid::Uuid::new_v4()));
        if std::fs::write(&path, profile).is_err() {
            return false;
        }
        let deadline = Instant::now() + limit;
        let mut ok = false;
        while Instant::now() < deadline {
            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                tokio::process::Command::new(SANDBOX_EXEC)
                    .arg("-f")
                    .arg(&path)
                    .arg("--")
                    .arg("/bin/ls")
                    .arg("-d")
                    .arg(MARKER_TARGET)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status(),
            )
            .await;
            if flag.load(Ordering::Relaxed) {
                ok = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let _ = std::fs::remove_file(&path);
        ok
    }

    fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.start_kill();
        }
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

impl Drop for DenialWatch {
    fn drop(&mut self) {
        self.stop();
    }
}

fn tool_available(path: &str) -> bool {
    std::fs::metadata(path).map(|meta| meta.is_file()).unwrap_or(false)
}

enum Event {
    Ready,
    Done,
    Denied { operation: String, target: String },
}

/// 一行 ndjson：eventMessage 的最后一行是 `<tag>[:ready|:done]` 或空（拒绝事件）。
fn parse_line(line: &str, tag: &str) -> Option<Event> {
    let value: serde_json::Value = serde_json::from_str(line.trim_end()).ok()?;
    let message = value.get("eventMessage")?.as_str()?;
    let suffix = message.rsplit_once('\n').map(|(_, suffix)| suffix).unwrap_or(message);
    let rest = suffix.strip_prefix(tag)?;
    match rest {
        ":ready" => return Some(Event::Ready),
        ":done" => return Some(Event::Done),
        "" => {}
        _ => return None,
    }
    let (operation, target) = parse_denial(message)?;
    Some(Event::Denied { operation, target })
}

/// `Sandbox: name(pid) deny(1) operation target`，可能带 `N duplicate reports for` 前缀。
fn parse_denial(message: &str) -> Option<(String, String)> {
    let first = message.lines().next()?;
    let after = first.split_once(" deny(")?.1;
    let rest = after.split_once(')')?.1.trim();
    let mut parts = rest.splitn(2, char::is_whitespace);
    let operation = parts.next()?.to_string();
    let target = parts.next().unwrap_or("").trim().to_string();
    Some((operation, target))
}

/// 时间线只留数据层面的越界：文件与网络真正被边界挡下。
/// 运行时探测（mach 服务、系统设备、CoreFoundation 的 locale 文件）不是用户眼里的越界。
fn meaningful(operation: &str, target: &str, home: &str) -> bool {
    if operation.starts_with("file-") {
        if target.starts_with("/dev/") {
            return false;
        }
        // 卷根目录的条目（/.fseventsd、/mnt 这类）：引擎扫盘时的系统探测，不是用户数据。
        if is_volume_entry(target) {
            return false;
        }
        // 读 OS 偏好与缓存是引擎启动的固定动作（CFPreferences、语言环境）；
        // 写这里仍然是真实的越界，照报。
        if operation.starts_with("file-read") && under_os_state(target, home) {
            return false;
        }
        return true;
    }
    if operation.starts_with("network-") {
        // 目标是文件路径的是 unix socket（mDNS、元数据服务这类系统 IPC），不是出网。
        return !target.starts_with('/');
    }
    operation.starts_with("process-exec")
}

/// 只剩一级的路径（`/mnt`、`/.fseventsd`）：卷根的扫描，不是文件数据。
fn is_volume_entry(target: &str) -> bool {
    let trimmed = target.trim_start_matches('/');
    !trimmed.is_empty() && !trimmed.contains('/')
}

fn under_os_state(target: &str, home: &str) -> bool {
    (!home.is_empty()
        && (target == format!("{home}/.CFUserTextEncoding")
            || target.starts_with(&format!("{home}/Library/Preferences/"))
            || target.starts_with(&format!("{home}/Library/Caches/"))))
        || under_temp_cache(target)
}

/// `$TMPDIR` 是 `.../T`；同级的 `.../C` 是系统服务的缓存（Spotlight 的 `mds` 等）。
/// 引擎启动会读它，不是用户的活数据；写这里仍然是真实越界。
fn under_temp_cache(target: &str) -> bool {
    let Some(cache) = std::env::temp_dir().parent().map(|dir| dir.join("C")) else {
        return false;
    };
    let cache = cache.to_string_lossy();
    let normalized = target.strip_prefix("/private").unwrap_or(target);
    let cache = cache.strip_prefix("/private").unwrap_or(&cache);
    normalized == cache || normalized.starts_with(&format!("{cache}/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tagged_denial_line_is_parsed() {
        let line = json!({
            "eventMessage": "Sandbox: node(123) deny(1) file-read-data /Users/x/.ssh/id_ed25519\nlodge-deny-abc"
        }).to_string();
        match parse_line(&line, "lodge-deny-abc") {
            Some(Event::Denied { operation, target }) => {
                assert_eq!(operation, "file-read-data");
                assert_eq!(target, "/Users/x/.ssh/id_ed25519");
            }
            _ => panic!("expected a denial"),
        }
    }

    #[test]
    fn markers_are_not_denials() {
        let line = json!({ "eventMessage": "Sandbox: ls(1) deny(1) file-read-metadata /private/var/empty\nlodge-deny-abc:ready" }).to_string();
        assert!(matches!(parse_line(&line, "lodge-deny-abc"), Some(Event::Ready)));
    }

    #[test]
    fn runtime_probes_are_not_boundary_facts() {
        // 真实回合里都出现过：不是越界，不该进时间线。
        assert!(!meaningful("mach-lookup", "com.apple.diagnosticd", "/Users/x"));
        assert!(!meaningful("file-write-data", "/dev/dtracehelper", "/Users/x"));
        assert!(!meaningful("file-read-data", "/Users/x/.CFUserTextEncoding", "/Users/x"));
        assert!(!meaningful("file-read-data", "/Users/x/Library/Preferences/node.plist", "/Users/x"));
        assert!(!meaningful("file-read-data", "/Users/x/Library/Caches/foo", "/Users/x"));
        // 写 OS 偏好仍然是真实越界，不能跟着读一起被吞掉。
        assert!(meaningful("file-write-data", "/Users/x/Library/Preferences/node.plist", "/Users/x"));
        assert!(meaningful("file-write-data", "/Users/x/Library/Caches/foo", "/Users/x"));
        // 卷根条目的扫描是系统探测。
        assert!(!meaningful("file-read-metadata", "/.fseventsd", "/Users/x"));
        assert!(!meaningful("file-read-metadata", "/mnt", "/Users/x"));
        // 用户数据照旧。
        assert!(meaningful("file-read-data", "/Users/x/notes.txt", "/Users/x"));
        assert!(meaningful("file-read-data", "/etc/passwd", "/Users/x"));
        // $TMPDIR 同级的系统缓存（Spotlight 的 mds）：读是系统管道，写仍是真实越界。
        let cache = std::env::temp_dir().parent().unwrap().join("C/mds");
        let cache = cache.to_string_lossy().to_string();
        assert!(!meaningful("file-read-data", &cache, "/Users/x"));
        assert!(meaningful("file-write-data", &cache, "/Users/x"));
        // 工作目录在 $TMPDIR/T 下的临时仓库：读它仍然是真实访问。
        let work = std::env::temp_dir().join("lodge-work/hello.txt");
        assert!(meaningful("file-read-data", &work.to_string_lossy(), "/Users/x"));
        // unix socket 是系统 IPC，不是出网。
        assert!(!meaningful("network-outbound", "/private/var/run/mDNSResponder", "/Users/x"));
        assert!(meaningful("network-outbound", "remote:1.2.3.4:443", "/Users/x"));
        // 数据被挡才是事实。
        assert!(meaningful("file-read-data", "/Users/x/.ssh/id_ed25519", "/Users/x"));
        assert!(meaningful("file-write-data", "/Users/x/other/repo/main.rs", "/Users/x"));
        assert!(meaningful("network-outbound", "1.2.3.4:443", "/Users/x"));
        assert!(meaningful("process-exec", "/usr/local/bin/foo", "/Users/x"));
    }

    #[test]
    fn duplicate_prefix_still_parses() {
        assert_eq!(
            parse_denial("3 duplicate reports for Sandbox: cat(9) deny(1) file-write-data /tmp/x"),
            Some(("file-write-data".to_string(), "/tmp/x".to_string())),
        );
    }
}
