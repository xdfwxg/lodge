//! 引擎家目录的落盘：严格档把引擎的登录与模型配置拷进回合目录，
//! 让引擎在假 HOME 里还能登录。这里只管“拷什么、链什么”，
//! 边界（哪些路径可读可写）仍由 `plan.rs` 一处决定。

use std::path::{Component, Path, PathBuf};

// 引擎配置目录里偶尔混着历史记录、缓存或大文件；严格档只需要登录和设置，给拷贝封顶。
const SEED_FILE_LIMIT: u64 = 16 * 1024 * 1024;
const SEED_TOTAL_LIMIT: u64 = 64 * 1024 * 1024;

pub(crate) fn prepare_engine_home(
    dir: &Path,
    home: Option<&Path>,
    seed_paths: &[String],
) -> Result<PathBuf, String> {
    let agent = dir.join(".pi").join("agent");
    std::fs::create_dir_all(&agent).map_err(|error| format!("沙箱里的引擎目录建不起来：{error}"))?;
    if let Some(home) = home {
        let source = home.join(".pi").join("agent");
        for name in ["auth.json", "models.json", "models-store.json", "settings.json"] {
            let from = source.join(name);
            if from.is_file() {
                std::fs::copy(&from, agent.join(name))
                    .map_err(|error| format!("引擎配置 {name} 拷不进沙箱：{error}"))?;
            }
        }
        let bin = source.join("bin");
        if bin.is_dir() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(&bin, agent.join("bin"))
                .map_err(|error| format!("引擎 bin 链不进沙箱：{error}"))?;
        }
        // claude 按 HOME 找配置；严格档 HOME 是假的，所以把它的设置和登录一起带进来。
        let claude = dir.join(".claude");
        std::fs::create_dir_all(&claude).map_err(|error| format!("claude 配置目录建不起来：{error}"))?;
        for name in ["settings.json", ".credentials.json"] {
            let from = home.join(".claude").join(name);
            if from.is_file() {
                std::fs::copy(&from, claude.join(name))
                    .map_err(|error| format!("claude 配置 {name} 拷不进沙箱：{error}"))?;
            }
        }
        let global = home.join(".claude.json");
        if global.is_file() {
            std::fs::copy(&global, dir.join(".claude.json"))
                .map_err(|error| format!("claude 全局配置拷不进沙箱：{error}"))?;
        }
        // 画像声明的 ACP / 其他引擎配置：照相对路径拷进假 HOME，源文件留在真 HOME 里仍然不可读。
        let mut budget = SEED_TOTAL_LIMIT;
        for raw in seed_paths {
            let Some(relative) = safe_relative(raw) else { continue };
            copy_seed_path(&home.join(&relative), &dir.join(&relative), &mut budget)?;
        }
    }
    std::fs::create_dir_all(agent.join("sessions"))
        .map_err(|error| format!("引擎会话目录建不起来：{error}"))?;
    Ok(agent)
}

/// 只接受 HOME 下的相对路径：绝对路径和 `..` 直接跳过，配置文件不能把沙箱外的东西带进来。
fn safe_relative(raw: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in Path::new(raw).components() {
        match part {
            Component::Normal(name) => out.push(name),
            Component::CurDir => {}
            _ => return None,
        }
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

/// 拷贝一门引擎的配置目录或文件；不存在就跳过，不跟随符号链接，超大文件跳过不让回合卡死。
fn copy_seed_path(from: &Path, to: &Path, budget: &mut u64) -> Result<(), String> {
    let Ok(meta) = std::fs::symlink_metadata(from) else { return Ok(()) };
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    if meta.is_file() {
        if meta.len() > SEED_FILE_LIMIT || meta.len() > *budget {
            return Ok(());
        }
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("沙箱里的引擎配置目录建不起来：{error}"))?;
        }
        std::fs::copy(from, to)
            .map_err(|error| format!("引擎配置 {} 拷不进沙箱：{error}", from.display()))?;
        *budget -= meta.len();
        return Ok(());
    }
    if meta.is_dir() {
        std::fs::create_dir_all(to)
            .map_err(|error| format!("沙箱里的引擎配置目录建不起来：{error}"))?;
        let Ok(entries) = std::fs::read_dir(from) else { return Ok(()) };
        for entry in entries.flatten() {
            copy_seed_path(&entry.path(), &to.join(entry.file_name()), budget)?;
        }
    }
    Ok(())
}
