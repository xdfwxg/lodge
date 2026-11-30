//! 引擎家目录的落盘：严格档把引擎的登录与模型配置拷进回合目录，
//! 让引擎在假 HOME 里还能登录。这里只管“拷什么、链什么”，
//! 边界（哪些路径可读可写）仍由 `plan.rs` 一处决定。

use std::path::{Path, PathBuf};

pub(crate) fn prepare_engine_home(dir: &Path, home: Option<&Path>) -> Result<PathBuf, String> {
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
    }
    std::fs::create_dir_all(agent.join("sessions"))
        .map_err(|error| format!("引擎会话目录建不起来：{error}"))?;
    Ok(agent)
}
