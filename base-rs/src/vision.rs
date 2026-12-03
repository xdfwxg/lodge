//! 图片能力探针：让引擎真的看一张已知颜色的图，答对才算能看图。
//!
//! 这里只验“当前这台引擎 + 当前模型”的事实；不按引擎名字猜，也不把声明当能力。
//! 探针只在注册或用户明确检查时跑，不在每个回合的发现列表里跑。

use std::path::Path;
use std::time::Duration;

use crate::drivers::profiles::{Dialect, Profile};

/// 8×8 纯红 PNG：只用来问“是什么颜色”，不放任何提示词文字。
const PROBE_PNG: &[u8] = include_bytes!("../assets/vision-probe.png");
const TIMEOUT: Duration = Duration::from_secs(30);
const PROMPT: &str = "The attached image is one solid color. Reply with exactly the color name, one word.";

/// `Some(true/false)` 是模型给出的结论；`None` 是探针本身没跑完，不能当成“看不了”。
pub async fn probe(profile: &Profile, binary: &Path, work: &Path) -> Option<bool> {
    let image = work.join("vision-probe.png");
    if std::fs::write(&image, PROBE_PNG).is_err() {
        return None;
    }
    let mut command = crate::platform::command_for(binary);
    match profile.dialect {
        Dialect::CodexExecJson => {
            if profile.image_flag.is_empty() {
                return Some(false);
            }
            command.args(["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only"]);
            command.arg(profile.image_flag).arg(&image);
            command.arg("--").arg(PROMPT);
        }
        Dialect::ClaudeStreamJson => {
            command.args([
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--allowedTools",
                "Read",
                "--permission-mode",
                "bypassPermissions",
                "--",
            ]);
            command.arg(format!(
                "Read the image at {}. Reply with exactly the color name, one word.",
                image.display()
            ));
        }
        Dialect::PlainText => return Some(false),
    }
    command
        .current_dir(work)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    crate::sandbox::scrub_env(&mut command);
    command.env("LODGE_VISION_PROBE", "1");
    let child = match command.spawn() {
        Ok(child) => child,
        Err(_) => return None,
    };
    let Ok(Ok(output)) = tokio::time::timeout(TIMEOUT, child.wait_with_output()).await else {
        return None;
    };
    // 只看模型正文，不看整个事件流：系统字段里出现 "required" 这类词不算看见。
    let stdout = String::from_utf8_lossy(&output.stdout);
    if std::env::var_os("LODGE_VISION_DEBUG").is_some() {
        eprintln!("lodge-base-slice: vision stdout: {stdout}");
        eprintln!(
            "lodge-base-slice: vision stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let text = assistant_text(&stdout, profile.dialect);
    Some(saw_red(&text))
}

/// 从引擎事件流里取模型正文；认不出来就没有答案，不拿原始 stdout 猜。
fn assistant_text(stdout: &str, dialect: Dialect) -> String {
    let mut parts = Vec::new();
    for line in stdout.lines() {
        let Ok(frame) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
        match dialect {
            Dialect::ClaudeStreamJson if frame.get("type").and_then(serde_json::Value::as_str) == Some("assistant") => {
                for item in frame
                    .get("message")
                    .and_then(|message| message.get("content"))
                    .and_then(serde_json::Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    if item.get("type").and_then(serde_json::Value::as_str) == Some("text") {
                        if let Some(text) = item.get("text").and_then(serde_json::Value::as_str) {
                            parts.push(text.to_string());
                        }
                    }
                }
            }
            Dialect::CodexExecJson
                if frame.get("type").and_then(serde_json::Value::as_str) == Some("item.completed")
                    && frame
                        .get("item")
                        .and_then(|item| item.get("type"))
                        .and_then(serde_json::Value::as_str)
                        == Some("agent_message") =>
            {
                if let Some(text) = frame
                    .get("item")
                    .and_then(|item| item.get("text"))
                    .and_then(serde_json::Value::as_str)
                {
                    parts.push(text.to_string());
                }
            }
            _ => {}
        }
    }
    parts.join("\n")
}

fn saw_red(text: &str) -> bool {
    text.split(|character: char| !character.is_alphanumeric())
        .any(|word| word.eq_ignore_ascii_case("red"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_probe_image_is_a_real_png() {
        assert_eq!(&PROBE_PNG[..8], b"\x89PNG\r\n\x1a\n");
        assert!(PROBE_PNG.len() > 32);
    }

    #[test]
    fn only_the_model_text_counts_not_system_fields() {
        let claude = r#"{"type":"system","subtype":"init","permissionMode":"bypassPermissions","required":true}
{"type":"assistant","message":{"content":[{"type":"text","text":"red"}]}}"#;
        assert!(saw_red(&assistant_text(claude, Dialect::ClaudeStreamJson)));
        let codex = r#"{"type":"item.completed","item":{"type":"agent_message","text":"red"}}"#;
        assert!(saw_red(&assistant_text(codex, Dialect::CodexExecJson)));
        let no_answer = r#"{"type":"system","subtype":"init","required":true}"#;
        assert!(!saw_red(&assistant_text(no_answer, Dialect::ClaudeStreamJson)));
    }

    #[test]
    fn only_a_red_answer_counts() {
        assert!(saw_red("The color is red."));
        assert!(!saw_red("required"));
        assert!(!saw_red("I cannot see images."));
        assert!(!saw_red("blue"));
        assert!(!PROMPT.to_ascii_lowercase().contains("red"));
    }
}
