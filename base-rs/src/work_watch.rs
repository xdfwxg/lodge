//! 回合里的目录变更事件：产品在开跑时声明要盯的目录，基座按拍子报事实。
//!
//! 只报看到的东西：哪条相对路径新增、修改、删除了。谁要这个、要不要重跑步骤由产品判断；
//! 基座不认房间、阶段和工作包。回合结束，事件就停。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::events::runtime_frame;
use crate::state::App;

/// 心跳间隔：产品的工作区看门狗是两秒一拍，基座比它快一点，改动不会压在两拍之间。
pub const INTERVAL: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Added,
    Modified,
    Deleted,
}

/// 一次观察到的改动集合：相对路径 → 改动类型。同一个目录在一拍里只出现一次。
pub type Snapshot = BTreeMap<String, Kind>;

/// 一个要盯的目录和它相对所属仓库根的前缀（git 的 porcelain 路径按仓库根给）。
#[derive(Clone, Debug)]
pub struct WatchRoot {
    pub path: PathBuf,
    /// 目录相对仓库根的位置；目录就是仓库根时为空。
    pub prefix: String,
}

/// 声明校验：目录必须存在、在声明工作根下、在一个 git 工作区里。
/// 校验不过就拒绝回合，不假装在盯。
pub fn declared_roots(paths: &[String]) -> Result<Vec<WatchRoot>, String> {
    let roots = crate::platform::work_roots();
    let mut declared: Vec<WatchRoot> = Vec::new();
    for raw in paths {
        let path = std::fs::canonicalize(raw).map_err(|_| format!("要盯的目录不存在：{raw}"))?;
        if !path.is_dir() {
            return Err(format!("要盯的路径不是目录：{raw}"));
        }
        if roots.is_empty() || !roots.iter().any(|root| crate::platform::path_under(&path, root)) {
            let allowed = roots
                .iter()
                .map(|root| root.display().to_string())
                .collect::<Vec<_>>()
                .join("、");
            return Err(format!("要盯的目录不在声明范围内：{raw}；允许的根：{allowed}"));
        }
        let repo = repo_root(&path).ok_or_else(|| format!("要盯的目录不在 git 工作区里：{raw}"))?;
        let prefix = path
            .strip_prefix(&repo)
            .map(|rest| rest.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        if !declared.iter().any(|item| item.path == path) {
            declared.push(WatchRoot { path, prefix });
        }
    }
    Ok(declared)
}

/// 回合开跑后拉起看门；没有声明就什么都不做。
pub fn spawn(
    app: &Arc<App>,
    thread_id: String,
    bot_id: String,
    turn_id: String,
    roots: Vec<WatchRoot>,
) {
    if roots.is_empty() {
        return;
    }
    let app = Arc::clone(app);
    tokio::spawn(async move {
        watch_loop(app, thread_id, bot_id, turn_id, roots, INTERVAL).await;
    });
}

async fn watch_loop(
    app: Arc<App>,
    thread_id: String,
    bot_id: String,
    turn_id: String,
    roots: Vec<WatchRoot>,
    interval: Duration,
) {
    let mut previous: BTreeMap<PathBuf, Snapshot> =
        roots.iter().map(|root| (root.path.clone(), Snapshot::new())).collect();
    loop {
        tokio::time::sleep(interval).await;
        // 回合没了就不再看：事件属于正在跑的回合，结束后不再冒出来。
        if app.turns.turn_of(&turn_id).is_none() {
            break;
        }
        let mut changes: Vec<Value> = Vec::new();
        for root in &roots {
            let Some(current) = snapshot(root).await else { continue };
            let last = previous.entry(root.path.clone()).or_default();
            let (added, modified, deleted) = delta(last, &current);
            if !added.is_empty() || !modified.is_empty() || !deleted.is_empty() {
                changes.push(json!({
                    "root": root.path.display().to_string(),
                    "added": added,
                    "modified": modified,
                    "deleted": deleted,
                }));
            }
            *last = current;
        }
        if changes.is_empty() {
            continue;
        }
        // 这一拍跑 git 的时候回合可能刚好结束：结束之后不再发。
        if app.turns.turn_of(&turn_id).is_none() {
            break;
        }
        app.events.emit(runtime_frame(
            &thread_id,
            json!({
                "threadId": thread_id,
                "botId": bot_id,
                "turnId": turn_id,
                "type": "work.changed",
                "changes": changes,
            }),
        ));
    }
}

/// 读一次目录的 git 状态。读不到（目录被删、不是仓库）这一拍什么都不报，下一拍再试。
async fn snapshot(root: &WatchRoot) -> Option<Snapshot> {
    let output = git(&root.path, &[
        "-c",
        "core.quotepath=false",
        "status",
        "--porcelain",
        "-z",
        "--untracked-files=all",
        "--",
        ".",
    ])
    .await?;
    if !output.status.success() {
        return None;
    }
    Some(parse_status(&output.stdout, &root.prefix))
}

/// git 只带 PATH/HOME：基座进程自己的配置和凭据不进子进程。
async fn git(dir: &Path, args: &[&str]) -> Option<std::process::Output> {
    let mut command = tokio::process::Command::new("git");
    command
        .args(args)
        .current_dir(dir)
        .env_clear()
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .stdin(std::process::Stdio::null());
    if let Some(path) = std::env::var_os("PATH") {
        command.env("PATH", path);
    }
    if let Some(home) = std::env::var_os("HOME") {
        command.env("HOME", home);
    }
    command.output().await.ok()
}

fn repo_root(dir: &Path) -> Option<PathBuf> {
    let output = std::process::Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(dir)
        .env_clear()
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .env("PATH", std::env::var_os("PATH")?)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        return None;
    }
    std::fs::canonicalize(text).ok()
}

/// porcelain v1 的 `-z` 输出：`XY <路径>\0`，改名和复制再多一个原路径字段。
/// 路径按仓库根给，这里换算成相对所盯目录的路径；目录之外的改动不算这一份的。
fn parse_status(bytes: &[u8], prefix: &str) -> Snapshot {
    let mut snapshot = Snapshot::new();
    let fields: Vec<&[u8]> = bytes.split(|byte| *byte == 0).collect();
    let mut index = 0;
    while index < fields.len() {
        let field = fields[index];
        index += 1;
        if field.len() < 4 || field[2] != b' ' {
            continue;
        }
        let x = field[0];
        let y = field[1];
        let path = String::from_utf8_lossy(&field[3..]).to_string();
        if matches!(x, b'R' | b'C') || matches!(y, b'R' | b'C') {
            // 改名的原路径在下一个字段：新路径算新增，原路径算删除。
            let original = fields
                .get(index)
                .map(|raw| String::from_utf8_lossy(raw).to_string())
                .filter(|raw| !raw.is_empty());
            index += 1;
            insert(&mut snapshot, &path, prefix, Kind::Added);
            if let Some(original) = original {
                insert(&mut snapshot, &original, prefix, Kind::Deleted);
            }
            continue;
        }
        let kind = if x == b'?' && y == b'?' {
            Kind::Added
        } else if x == b'D' || y == b'D' {
            Kind::Deleted
        } else if x == b'A' {
            Kind::Added
        } else {
            Kind::Modified
        };
        insert(&mut snapshot, &path, prefix, kind);
    }
    snapshot
}

fn insert(snapshot: &mut Snapshot, path: &str, prefix: &str, kind: Kind) {
    let relative = if prefix.is_empty() {
        path
    } else {
        match path.strip_prefix(prefix) {
            Some(rest) => rest.strip_prefix('/').unwrap_or(rest),
            None => return,
        }
    };
    if relative.is_empty() {
        return;
    }
    snapshot.insert(relative.to_string(), kind);
}

/// 和上一拍比：只有新出现的或类型变了的才算改动；已经报过的不重复报。
fn delta(previous: &Snapshot, current: &Snapshot) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut added = Vec::new();
    let mut modified = Vec::new();
    let mut deleted = Vec::new();
    for (path, kind) in current {
        if previous.get(path) == Some(kind) {
            continue;
        }
        match kind {
            Kind::Added => added.push(path.clone()),
            Kind::Modified => modified.push(path.clone()),
            Kind::Deleted => deleted.push(path.clone()),
        }
    }
    (added, modified, deleted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::selfcheck::SelfCheck;
    use crate::store::Store;
    use crate::turns::{CancelToken, TurnHandle};

    fn snapshot(items: &[(&str, Kind)]) -> Snapshot {
        items.iter().map(|(path, kind)| (path.to_string(), *kind)).collect()
    }

    #[test]
    fn porcelain_entries_become_relative_paths() {
        let raw = b"?? a.txt\0 M dir/b.txt\0D  gone.txt\0";
        let parsed = parse_status(raw, "");
        assert_eq!(parsed.get("a.txt"), Some(&Kind::Added));
        assert_eq!(parsed.get("dir/b.txt"), Some(&Kind::Modified));
        assert_eq!(parsed.get("gone.txt"), Some(&Kind::Deleted));
        // 目录是仓库的子目录：仓库根给的路径换成相对这一份的，外面的丢掉。
        let nested = parse_status(b"?? sub/a.txt\0?? other/b.txt\0", "sub");
        assert_eq!(nested.get("a.txt"), Some(&Kind::Added));
        assert_eq!(nested.len(), 1);
    }

    #[test]
    fn renames_report_both_names() {
        let parsed = parse_status(b"R  new.txt\0old.txt\0", "");
        assert_eq!(parsed.get("new.txt"), Some(&Kind::Added));
        assert_eq!(parsed.get("old.txt"), Some(&Kind::Deleted));
    }

    #[test]
    fn one_change_after_the_other_is_reported_once() {
        let last = snapshot(&[("a.txt", Kind::Added)]);
        // 什么都没变：不再报。
        assert_eq!(delta(&last, &last), (vec![], vec![], vec![]));
        // 同一拍里两处改动：合并成一帧里的两个路径。
        let current = snapshot(&[("a.txt", Kind::Added), ("b.txt", Kind::Added), ("c.txt", Kind::Deleted)]);
        let (added, modified, deleted) = delta(&last, &current);
        assert_eq!(added, vec!["b.txt"]);
        assert_eq!(modified, Vec::<String>::new());
        assert_eq!(deleted, vec!["c.txt"]);
    }

    #[test]
    fn a_kind_change_is_reported_again() {
        let last = snapshot(&[("a.txt", Kind::Modified)]);
        let current = snapshot(&[("a.txt", Kind::Deleted)]);
        assert_eq!(delta(&last, &current), (vec![], vec![], vec!["a.txt".to_string()]));
    }

    fn git(cwd: &Path, args: &[&str]) -> std::process::Output {
        std::process::Command::new("git")
            .args(args)
            .current_dir(cwd)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", std::env::var_os("HOME").unwrap_or_default())
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .expect("git")
    }

    fn fresh_repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lodge-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dir");
        let dir = std::fs::canonicalize(dir).expect("real dir");
        assert!(git(&dir, &["init", "-q"]).status.success());
        assert!(git(
            &dir,
            &["-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "-q", "--allow-empty", "-m", "init"],
        )
        .status
        .success());
        dir
    }

    async fn next_changed(
        receiver: &mut tokio::sync::broadcast::Receiver<(u64, Value)>,
        wait: Duration,
    ) -> Option<Value> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            match tokio::time::timeout(remaining, receiver.recv()).await {
                Ok(Ok((_, frame))) if frame["event"]["type"] == "work.changed" => return Some(frame),
                Ok(Ok(_)) => continue,
                _ => return None,
            }
        }
    }

    #[tokio::test]
    async fn changes_are_reported_until_the_turn_ends() {
        let repo = fresh_repo();
        let db = std::env::temp_dir().join(format!("lodge-watch-{}.db", uuid::Uuid::new_v4()));
        let store = Store::open(&db).expect("store");
        let turns = Arc::new(crate::turns::TurnRegistry::default());
        let app = App::new(store, true, None, None, SelfCheck::default(), 0, turns);
        assert!(app.turns.try_register(
            "thread-1",
            TurnHandle {
                thread_id: "thread-1".into(),
                bot_id: "bot-1".into(),
                turn_id: "turn-1".into(),
                cancel: CancelToken::new(),
            },
        ));
        let mut receiver = app.events.subscribe();
        let roots = vec![WatchRoot { path: repo.clone(), prefix: String::new() }];
        let loop_app = Arc::clone(&app);
        let handle = tokio::spawn(async move {
            watch_loop(
                loop_app,
                "thread-1".into(),
                "bot-1".into(),
                "turn-1".into(),
                roots,
                Duration::from_millis(80),
            )
            .await;
        });

        // 一次改动一帧。
        std::fs::write(repo.join("a.txt"), "a").expect("write");
        let first = next_changed(&mut receiver, Duration::from_secs(3)).await.expect("first frame");
        let changes = &first["event"]["changes"][0];
        assert_eq!(changes["added"], json!(["a.txt"]));
        assert_eq!(changes["root"], json!(repo.display().to_string()));

        // 两拍之间的连续改动合并成一帧。
        std::fs::write(repo.join("b.txt"), "b").expect("write");
        std::fs::write(repo.join("c.txt"), "c").expect("write");
        let merged = next_changed(&mut receiver, Duration::from_secs(3)).await.expect("merged frame");
        assert_eq!(merged["event"]["changes"][0]["added"], json!(["b.txt", "c.txt"]));

        // 回合结束以后不再有帧。
        app.turns.cancel("thread-1");
        tokio::time::sleep(Duration::from_millis(200)).await;
        std::fs::write(repo.join("late.txt"), "late").expect("write");
        assert!(next_changed(&mut receiver, Duration::from_millis(600)).await.is_none());
        handle.await.expect("watch loop exits");

        drop(app);
        let _ = std::fs::remove_dir_all(&repo);
        let _ = std::fs::remove_file(&db);
    }
}
