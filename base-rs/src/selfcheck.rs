//! 启动自检：边界成立的前提要能被证实，而不是希望它成立。
//! 自检不过时基座照常启动（健康检查要能回答），但拒绝开新回合，并说清缺什么。

use std::path::Path;
use std::process::Stdio;

use serde_json::{json, Value};

#[derive(Clone, Debug, Default)]
pub struct SelfCheck {
    /// 所有真实回合都要满足的前置条件：沙箱立得起来。
    pub problems: Vec<String>,
    /// 只挡 Pi 回合的问题：Pi 是可选的运行组件，没装不是故障；装了却挂不上工具边界才是。
    pi_problems: Vec<String>,
}

impl SelfCheck {
    pub fn ok(&self) -> bool {
        self.problems.is_empty() && self.pi_problems.is_empty()
    }

    /// 展示与健康检查用：全局问题和 Pi 专属问题合在一起。
    pub fn all_problems(&self) -> Vec<String> {
        self.problems
            .iter()
            .chain(self.pi_problems.iter())
            .cloned()
            .collect()
    }

    fn refusal_of(problems: &[String]) -> String {
        format!("基座自检没通过：{}；先修好再开回合", problems.join("；"))
    }

    /// 全局前置条件不过：所有真实回合都不能开。
    pub fn global_refusal(&self) -> Option<String> {
        if self.problems.is_empty() {
            None
        } else {
            Some(Self::refusal_of(&self.problems))
        }
    }

    /// 这一回合的引擎能不能开：全局问题挡所有；Pi 专属问题只挡 Pi。
    pub fn refusal_for(&self, pi: bool) -> Option<String> {
        let mut problems = self.problems.clone();
        if pi {
            problems.extend(self.pi_problems.iter().cloned());
        }
        if problems.is_empty() {
            None
        } else {
            Some(Self::refusal_of(&problems))
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "ok": self.ok(),
            "problems": self.all_problems(),
        })
    }
}

/// pi 必须接受扩展入口（`-e` / `--extension`）：不认就说明工具边界挂不上，
/// 一开回合等于让成员带着全部工具裸奔。`--help` 是能力问题，不是版本问题。
pub async fn pi_supports_extension_flag(bin: &Path) -> Result<(), String> {
    let mut command = crate::platform::command_for(bin);
    command
        .arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::platform::hide_window(&mut command);
    let output = command
        .output()
        .await
        .map_err(|error| format!("跑不了 {}：{error}", bin.display()))?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let supports = text.contains("--extension")
        || text.contains("-e,")
        || text.contains("-e ")
        || text.contains("-e\t");
    if supports {
        Ok(())
    } else {
        Err(format!(
            "{} 不认 -e / --extension；工具边界挂不上，回合一开就是全部工具可见",
            bin.display()
        ))
    }
}

/// 装了 Pi 才检查它认不认扩展入口；没装是“这个引擎不可用”，不是基座自检故障。
async fn pi_problems_of(bin: Option<std::path::PathBuf>) -> Vec<String> {
    match bin {
        None => Vec::new(),
        Some(bin) => pi_supports_extension_flag(&bin).await.err().into_iter().collect(),
    }
}

/// fake 驱动不碰 pi、也不进沙箱，自检只针对真实驱动。
pub async fn run(fake: bool) -> SelfCheck {
    if fake {
        return SelfCheck::default();
    }
    let pi_problems = pi_problems_of(crate::discovery::pi_binary()).await;
    let mut problems = Vec::new();
    // 沙箱开着就必须真的立得起来：state() 是后端自己的回答，不是开关变量。
    let wanted = std::env::var("LODGE_SANDBOX")
        .map(|value| value != "off")
        .unwrap_or(true);
    if wanted && crate::sandbox::state() != "on" {
        problems.push("沙箱开着，但当前平台的后端立不起来".to_string());
    }
    SelfCheck {
        problems,
        pi_problems,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn script(dir: &Path, name: &str, body: &str) -> std::path::PathBuf {
        let path = dir.join(name);
        let mut file = std::fs::File::create(&path).unwrap();
        file.write_all(body.as_bytes()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = std::fs::metadata(&path).unwrap().permissions();
            permissions.set_mode(0o755);
            std::fs::set_permissions(&path, permissions).unwrap();
        }
        path
    }

    #[tokio::test]
    async fn a_help_without_the_extension_flag_is_refused() {
        let dir = std::env::temp_dir().join(format!("lodge-selfcheck-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = script(&dir, "pi", "#!/bin/sh\nprintf 'usage: pi [options]\\n  -m model\\n'\n");
        let new = script(&dir, "pi-new", "#!/bin/sh\nprintf 'usage: pi\\n  -e, --extension <file>  load an extension\\n'\n");
        assert!(pi_supports_extension_flag(&old).await.is_err());
        assert!(pi_supports_extension_flag(&new).await.is_ok());
        assert!(pi_problems_of(Some(new)).await.is_empty());
        assert!(!pi_problems_of(Some(old)).await.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn an_absent_pi_is_not_a_self_check_problem() {
        assert!(pi_problems_of(None).await.is_empty());
        let check = SelfCheck::default();
        assert!(check.ok());
        assert!(check.refusal_for(true).is_none());
        assert!(check.refusal_for(false).is_none());
    }

    #[test]
    fn a_pi_problem_only_blocks_pi_turns() {
        let check = SelfCheck {
            problems: Vec::new(),
            pi_problems: vec!["pi 不认 -e".to_string()],
        };
        assert!(check.refusal_for(false).is_none());
        assert!(check.refusal_for(true).is_some());
        assert!(check.global_refusal().is_none());
        assert!(!check.ok());
    }

    #[test]
    fn a_global_problem_blocks_every_turn() {
        let check = SelfCheck {
            problems: vec!["沙箱立不起来".to_string()],
            pi_problems: Vec::new(),
        };
        assert!(check.global_refusal().is_some());
        assert!(check.refusal_for(false).is_some());
        assert!(check.refusal_for(true).is_some());
        assert!(!check.ok());
    }
}
