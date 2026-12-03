//! 引擎会话的键、指纹与续跑判定。
//!
//! 会话是这一回合的缓存，不是业务真相。键里的 scope 由产品给（工作室的一轮、
//! 聊天室的一轮讨论）；指纹只收稳定的事实：换了模型、角色、技能、工具面、
//! 可写范围、网站清单、沙箱边界，旧会话就不能再用。渲染后的 MCP 配置里有每回合
//! 的临时路径和端口，不能进指纹，否则永远续不上。

use std::fmt::Write as _;

use sha2::{Digest, Sha256};

use crate::store::SessionRow;

/// 一次回合里能决定旧会话还能不能用的稳定事实。
pub struct SessionInputs<'a> {
    pub driver: &'a str,
    pub model: &'a str,
    pub system: &'a str,
    pub skills: &'a [(String, String)],
    pub native_tools: &'a [String],
    pub mcp_tools: &'a [String],
    pub contract_tools: &'a [String],
    pub exclude_tools: &'a [String],
    pub auto_mcp_servers: &'a [String],
    pub approval_mode: &'a str,
    pub sandbox_on: bool,
    pub strict: bool,
    pub work_dir: &'a str,
    pub allow_work_write: bool,
    pub sites: &'a [String],
    pub network: &'a str,
}

pub fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn sorted(values: &[String]) -> String {
    let mut list: Vec<&str> = values.iter().map(String::as_str).collect();
    list.sort_unstable();
    list.join(",")
}

fn skill_hashes(skills: &[(String, String)]) -> String {
    let mut list: Vec<String> = skills
        .iter()
        .map(|(name, text)| format!("{name}:{}", sha256_hex(text)))
        .collect();
    list.sort();
    list.join(",")
}

/// 只由稳定事实组成；同一份输入永远得到同一个指纹。
pub fn fingerprint(inputs: &SessionInputs<'_>) -> String {
    let mut body = String::new();
    let _ = writeln!(body, "driver={}", inputs.driver);
    let _ = writeln!(body, "model={}", inputs.model);
    let _ = writeln!(body, "system={}", sha256_hex(inputs.system));
    let _ = writeln!(body, "skills={}", skill_hashes(inputs.skills));
    let _ = writeln!(body, "native={}", sorted(inputs.native_tools));
    let _ = writeln!(body, "mcp={}", sorted(inputs.mcp_tools));
    let _ = writeln!(body, "contract={}", sorted(inputs.contract_tools));
    let _ = writeln!(body, "exclude={}", sorted(inputs.exclude_tools));
    let _ = writeln!(body, "auto_mcp={}", sorted(inputs.auto_mcp_servers));
    let _ = writeln!(body, "approval={}", inputs.approval_mode);
    let _ = writeln!(body, "sandbox={}", if inputs.sandbox_on { "on" } else { "off" });
    let _ = writeln!(body, "strict={}", if inputs.strict { "on" } else { "off" });
    let _ = writeln!(body, "work={}", inputs.work_dir);
    let _ = writeln!(body, "write={}", if inputs.allow_work_write { "on" } else { "off" });
    // 别人的工作副本只是这一回合的读隔离，会随别的房间增减；不能让它把本房间的会话打掉。
    let _ = writeln!(body, "sites={}", sorted(inputs.sites));
    let _ = writeln!(body, "network={}", inputs.network);
    sha256_hex(&body)
}

/// 这一次活的会话键：产品给的范围 + 稳定指纹 + 工作目录。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionContext {
    pub scope: String,
    pub fingerprint: String,
    pub work_dir: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionMiss {
    New,
    ScopeChanged,
    FingerprintChanged,
    WorkDirChanged,
    FileMissing,
}

impl SessionMiss {
    pub fn reason(self) -> &'static str {
        match self {
            SessionMiss::New => "new",
            SessionMiss::ScopeChanged => "scope-changed",
            SessionMiss::FingerprintChanged => "fingerprint-changed",
            SessionMiss::WorkDirChanged => "work-dir-changed",
            SessionMiss::FileMissing => "file-missing",
        }
    }
}

pub enum SessionChoice<'a> {
    Resume(&'a SessionRow),
    Fresh(SessionMiss),
}

/// 只有范围、指纹、工作目录和会话文件都对得上才续跑；任何一项变了都从零开始。
pub fn choose<'a>(
    row: Option<&'a SessionRow>,
    current: &SessionContext,
    file_exists: bool,
) -> SessionChoice<'a> {
    let Some(row) = row else {
        return SessionChoice::Fresh(SessionMiss::New);
    };
    if row.scope != current.scope {
        return SessionChoice::Fresh(SessionMiss::ScopeChanged);
    }
    if row.fingerprint != current.fingerprint {
        return SessionChoice::Fresh(SessionMiss::FingerprintChanged);
    }
    if row.work_dir != current.work_dir {
        return SessionChoice::Fresh(SessionMiss::WorkDirChanged);
    }
    if !file_exists {
        return SessionChoice::Fresh(SessionMiss::FileMissing);
    }
    SessionChoice::Resume(row)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row() -> SessionRow {
        SessionRow {
            thread_id: "t".into(),
            bot_id: "b".into(),
            driver: "claude".into(),
            session_id: "s".into(),
            watermark: "m".into(),
            scope: "studio:r1:0".into(),
            fingerprint: "fp".into(),
            work_dir: "/work".into(),
        }
    }

    fn context() -> SessionContext {
        SessionContext {
            scope: "studio:r1:0".into(),
            fingerprint: "fp".into(),
            work_dir: "/work".into(),
        }
    }

    fn inputs() -> SessionInputs<'static> {
        SessionInputs {
            driver: "claude",
            model: "m",
            system: "soul",
            skills: &[],
            native_tools: &[],
            mcp_tools: &[],
            contract_tools: &[],
            exclude_tools: &[],
            auto_mcp_servers: &[],
            approval_mode: "ask",
            sandbox_on: true,
            strict: true,
            work_dir: "/work",
            allow_work_write: true,
            sites: &[],
            network: "proxy",
        }
    }

    #[test]
    fn the_fingerprint_ignores_rendered_mcp_paths_because_they_are_not_inputs() {
        let first = fingerprint(&inputs());
        let second = fingerprint(&inputs());
        assert_eq!(first, second);
    }

    #[test]
    fn a_model_skill_tool_or_boundary_change_breaks_the_fingerprint() {
        let base = fingerprint(&inputs());
        assert_ne!(base, fingerprint(&SessionInputs { model: "other", ..inputs() }));
        assert_ne!(base, fingerprint(&SessionInputs { system: "other", ..inputs() }));
        assert_ne!(base, fingerprint(&SessionInputs { native_tools: &["bash".into()], ..inputs() }));
        assert_ne!(base, fingerprint(&SessionInputs { sites: &["example.com".into()], ..inputs() }));
        assert_ne!(base, fingerprint(&SessionInputs { work_dir: "/other", ..inputs() }));
        let skill = ("sk".to_string(), "body".to_string());
        assert_ne!(base, fingerprint(&SessionInputs { skills: std::slice::from_ref(&skill), ..inputs() }));
    }

    #[test]
    fn only_an_exact_scope_fingerprint_and_work_dir_resumes() {
        let row = row();
        let current = context();
        assert!(matches!(choose(Some(&row), &current, true), SessionChoice::Resume(_)));
        assert!(matches!(
            choose(Some(&row), &SessionContext { scope: "studio:r1:1".into(), ..current.clone() }, true),
            SessionChoice::Fresh(SessionMiss::ScopeChanged)
        ));
        assert!(matches!(
            choose(Some(&row), &SessionContext { fingerprint: "other".into(), ..current.clone() }, true),
            SessionChoice::Fresh(SessionMiss::FingerprintChanged)
        ));
        assert!(matches!(
            choose(Some(&row), &SessionContext { work_dir: "/other".into(), ..current.clone() }, true),
            SessionChoice::Fresh(SessionMiss::WorkDirChanged)
        ));
        assert!(matches!(
            choose(Some(&row), &current, false),
            SessionChoice::Fresh(SessionMiss::FileMissing)
        ));
        assert!(matches!(
            choose(None, &current, true),
            SessionChoice::Fresh(SessionMiss::New)
        ));
    }
}
