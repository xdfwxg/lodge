//! 引擎画像：一台本机 Agent 怎么起、说什么方言、能做什么，全写在一份 JSON 里。
//!
//! 加一个新引擎 = 加一份画像（内置 `base-rs/profiles/`，或用户目录 `~/.lodge/agents/`），
//! 不再为它写一个驱动模块。驱动只认协议（`dialect`）和几个装配开关（MCP、技能、系统提示）。
//!
//! 画像在启动时读一次，字符串泄漏成 `'static`：它们和进程同寿，和静态表没有区别，
//! 这样发现层、驱动分发和回合装配都能继续用 `&'static str`，不必把生命周期带进整条链。

use std::path::PathBuf;
use std::sync::OnceLock;

use serde_json::Value;

use super::Capabilities;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dialect {
    /// `codex exec --json`：item.started/completed + turn.completed。
    CodexExecJson,
    /// `claude -p --output-format stream-json`：system/assistant/user/result。
    ClaudeStreamJson,
    /// 只认正文：每次一行到几行文本，没有工具事件（最低档）。
    PlainText,
}

/// 这台引擎由哪种协议驱动：一次性 CLI（画像描述一切）还是常驻 RPC（各自的协议模块）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProfileDriver {
    ExecJson,
    PiRpc,
    Acp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpMode {
    /// `-c mcp_servers.<name>.command=…`（codex）。
    CodexConfig,
    /// `--mcp-config=<file> --strict-mcp-config`（claude、ACP 之外的一次性 CLI）。
    JsonFile,
    /// 这一版没有可用的 MCP 通道。
    None,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SkillsMode {
    /// `$CODEX_HOME/skills/<name>/SKILL.md`，由 CLI 自己发现。
    CodexSkills,
    /// 一个只有 `use_skill` 的 stdio MCP 服务器。
    SkillMcp,
    /// 清单进系统提示，正文不提供（最低档）。
    CatalogOnly,
    None,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SystemMode {
    /// 把角色与技能清单拼在提示词前面（codex 没有 system prompt 参数）。
    PromptPrefix,
    /// 走 `--append-system-prompt`（claude）。
    AppendFlag,
}

/// 用户画像的格式版本。旧版本的画像不做兼容猜测：跳过，下一次接入重新探。
pub const PROFILE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug)]
pub struct Profile {
    pub id: &'static str,
    pub schema_version: u32,
    pub display: &'static str,
    pub driver: ProfileDriver,
    pub binary_env: &'static str,
    /// 显式入口（注册时写下的绝对路径）；空就按 PATH 找。
    pub binary_path: &'static str,
    pub binaries: &'static [&'static str],
    /// 引擎自己的别名（规划师/旧配置里常见的写法）；产品不再维护第二张别名表。
    pub aliases: &'static [&'static str],
    /// 引擎自己的安装目录（相对用户 HOME）；只服务发现，目录不存在就跳过。
    pub search_dirs: &'static [&'static str],
    pub default_model: &'static str,
    /// 模型从哪来：`cli`（CLI 自己的配置）、`pi-settings`（pi 的 settings.json）、空（画像的 default）。
    pub model_source: &'static str,
    pub model_label: &'static str,
    pub capabilities: Capabilities,
    pub dialect: Dialect,
    pub mcp: McpMode,
    pub skills: SkillsMode,
    pub system: SystemMode,
    /// 原生工具面：怎么把租约里的 read/write/exec 翻成这台引擎的工具名。
    /// `flag` 为空表示这一版不给工具。
    pub tools_flag: &'static str,
    pub tools_empty: &'static str,
    pub tools_map: &'static [(&'static str, &'static [&'static str])],
    /// 有工具时进哪个权限模式（claude 的 `bypassPermissions`）；空就不传。
    pub permission_mode: &'static str,
    /// 能把图片当原生附件传给引擎的旗标（codex 的 `-i`）；空表示只走路径。
    pub image_flag: &'static str,
    /// 参数模板；`{model}` `{sandbox}` `{scratch}` 逐项替换，`{prompt}` 传提示词，
    /// `{mcp}` 展开成 0..n 个参数（不同引擎的 MCP 形状不同）。
    pub args: &'static [&'static str],
    /// 严格档的假 HOME 里要带进来的引擎配置路径（相对用户 HOME，例如 `.gemini`、`.config/opencode`）。
    /// 只拷登录和设置；不存在就跳过。留在真 HOME 里的文件仍然读不到。
    pub seed_paths: &'static [&'static str],
    /// 额外环境变量；值支持同样的占位符。
    pub env: &'static [(&'static str, &'static str)],
    /// 凭据：从文件读一行注入环境变量（codex 的 DeepSeek key）。文件不存在就照常起进程。
    /// 第三项是可选的覆盖环境变量（测试/多账号用）。
    pub credentials: &'static [(&'static str, &'static str, &'static str)],
    /// 失败原因的前缀，例如“codex 报告失败”。
    pub failure_prefix: &'static str,
    /// 会话续跑的旗标（claude 的 `--resume`）；空就用 `resume_args`，两样都空就是这台引擎不支持接着上一回合说。
    pub resume_flag: &'static str,
    /// 续跑时的完整参数模板（codex 的 `exec resume <id>` 与新建会话的旗标不同，不能共用一份）。
    /// 模板里用 `{session}` 放会话 id；空就沿用 `args` 里的 `{resume}`。
    pub resume_args: &'static [&'static str],
}

impl Profile {
    /// 这台引擎能不能接着上一回合说。旗标和完整模板是两种形状，支持任意一种即可。
    pub fn supports_resume(&self) -> bool {
        !self.resume_flag.is_empty() || !self.resume_args.is_empty()
    }
}

static PROFILES: OnceLock<std::sync::RwLock<Vec<&'static Profile>>> = OnceLock::new();

// 构建脚本按 `profiles/*.json` 生成清单：新增引擎只加一份画像，不在代码里再列文件名。
mod builtin {
    include!(concat!(env!("OUT_DIR"), "/builtin_profiles.rs"));
}

/// 用户级画像目录：这台机器的用户自己加的引擎，不经过我们发版。
fn user_profile_dir() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_default();
    PathBuf::from(home).join(".lodge").join("agents")
}

fn registry() -> &'static std::sync::RwLock<Vec<&'static Profile>> {
    PROFILES.get_or_init(|| std::sync::RwLock::new(load()))
}

fn load() -> Vec<&'static Profile> {
    let mut profiles: Vec<&'static Profile> = Vec::new();
        for (name, text) in builtin::BUILTIN_PROFILES {
            if let Some(profile) = parse(text) {
                profiles.push(profile);
            } else {
                eprintln!("lodge-base-slice: 内置画像读不了：{name}");
            }
        }
        // 用户画像同名覆盖内置：这台机器自己的事实优先。
        if let Ok(entries) = std::fs::read_dir(user_profile_dir()) {
            let mut paths: Vec<PathBuf> = entries
                .filter_map(|entry| entry.ok().map(|entry| entry.path()))
                .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
                .collect();
            paths.sort();
            for path in paths {
                let Ok(text) = std::fs::read_to_string(&path) else { continue };
                let Some(profile) = parse(&text) else {
                    eprintln!("lodge-base-slice: 画像读不了：{}", path.display());
                    continue;
                };
                // 旧格式的画像不做兼容猜测：跳过它，下一次接入重新探一遍。
                if profile.schema_version != PROFILE_SCHEMA_VERSION {
                    eprintln!(
                        "lodge-base-slice: 画像版本过旧，已跳过：{}（{} != {}）",
                        path.display(),
                        profile.schema_version,
                        PROFILE_SCHEMA_VERSION
                    );
                    continue;
                }
                if let Some(slot) = profiles.iter_mut().find(|item| item.id == profile.id) {
                    *slot = profile;
                } else {
                    profiles.push(profile);
                }
            }
        }
        profiles
}

/// 每次读都拿当前注册表的一份快照：注册新引擎后，发现层下一次就能看到它。
pub fn all() -> Vec<&'static Profile> {
    registry().read().map(|list| list.clone()).unwrap_or_default()
}

/// 版本对不上的用户画像：不能拿来跑，但发现层要列出来——
/// 用户看见的是“还不能用，重新接入一次”，而不是这台程序从列表里静默消失。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StaleProfile {
    pub id: String,
    pub display: String,
    pub binary_env: String,
    pub binary_path: String,
    pub binaries: Vec<String>,
    pub schema_version: u32,
}

fn stale_of(value: &Value) -> Option<StaleProfile> {
    let id = value.get("id")?.as_str()?.to_string();
    let schema_version = value
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;
    if schema_version == PROFILE_SCHEMA_VERSION {
        return None;
    }
    let binary = value.get("binary");
    Some(StaleProfile {
        display: value
            .get("display")
            .and_then(Value::as_str)
            .unwrap_or(&id)
            .to_string(),
        id,
        binary_env: binary
            .and_then(|binary| binary.get("env"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        binary_path: binary
            .and_then(|binary| binary.get("path"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        binaries: strings(binary.and_then(|binary| binary.get("names"))),
        schema_version,
    })
}

/// 读用户画像目录，只返回版本过旧、不能直接用的那些。能读的画像已经进了注册表。
pub fn stale_user_profiles() -> Vec<StaleProfile> {
    let Ok(entries) = std::fs::read_dir(user_profile_dir()) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
        .collect();
    paths.sort();
    paths
        .into_iter()
        .filter_map(|path| {
            let text = std::fs::read_to_string(&path).ok()?;
            let value: Value = serde_json::from_str(&text).ok()?;
            stale_of(&value)
        })
        .collect()
}

pub fn find(id: &str) -> Option<&'static Profile> {
    registry()
        .read()
        .ok()
        .and_then(|list| list.iter().find(|profile| profile.id == id).copied())
}

/// 重新读画像（注册完一台新引擎后调用）。已泄漏的字符串随进程存活，量级是几十台引擎。
pub fn reload() {
    if let Ok(mut list) = registry().write() {
        *list = load();
    }
}

/// 把一台自动识别的引擎写进用户画像目录；同名覆盖内置。
pub fn register(profile: &Value) -> Result<(), String> {
    let Some(id) = profile.get("id").and_then(Value::as_str) else {
        return Err("画像缺少 id".to_string());
    };
    let dir = user_profile_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("画像目录建不起来：{error}"))?;
    let path = dir.join(format!("{id}.json"));
    // 写画像时盖上格式版本：升级后旧画像会被跳过、重新探一次，不按默认值猜能力。
    let mut stamped = profile.clone();
    if let Some(object) = stamped.as_object_mut() {
        object.insert(
            "schemaVersion".to_string(),
            Value::from(PROFILE_SCHEMA_VERSION),
        );
    }
    let text = serde_json::to_string_pretty(&stamped).map_err(|error| format!("画像写不出来：{error}"))?;
    std::fs::write(&path, text).map_err(|error| format!("画像写不进去：{error}"))?;
    reload();
    Ok(())
}

fn leak(value: String) -> &'static str {
    Box::leak(value.into_boxed_str())
}

fn leak_list(values: Vec<String>) -> &'static [&'static str] {
    Box::leak(
        values
            .into_iter()
            .map(leak)
            .collect::<Vec<&'static str>>()
            .into_boxed_slice(),
    )
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn parse(text: &str) -> Option<&'static Profile> {
    let value: Value = serde_json::from_str(text).ok()?;
    let id = value.get("id")?.as_str()?.to_string();
    let display = value
        .get("display")
        .and_then(Value::as_str)
        .unwrap_or(&id)
        .to_string();
    let binary = value.get("binary")?.clone();
    let capabilities = value.get("capabilities");
    let caps = Capabilities {
        approval_review: capabilities
            .and_then(|caps| caps.get("approvalReview"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        mcp_approval: capabilities
            .and_then(|caps| caps.get("mcpApproval"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        images: capabilities
            .and_then(|caps| caps.get("images"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        tools: capabilities
            .and_then(|caps| caps.get("tools"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        contracts: capabilities
            .and_then(|caps| caps.get("contracts"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        scope: match capabilities
            .and_then(|caps| caps.get("scope"))
            .and_then(Value::as_str)
            .unwrap_or("off")
        {
            "exact" => "exact",
            "coarse" => "coarse",
            _ => "off",
        },
        // 引擎自己声明启动要连哪些自家服务；没写是未知，不能当成“不需要”。
        control_hosts: leak_list(strings(capabilities.and_then(|caps| caps.get("controlHosts")))),
        control_hosts_declared: capabilities
            .and_then(|caps| caps.get("controlHosts"))
            .is_some(),
    };
    let driver = match value.get("driver").and_then(Value::as_str).unwrap_or("exec-json") {
        "pi-rpc" => ProfileDriver::PiRpc,
        "acp" => ProfileDriver::Acp,
        _ => ProfileDriver::ExecJson,
    };
    let models = value.get("models");
    let model_source = models.and_then(|models| models.get("source")).and_then(Value::as_str).unwrap_or("");
    let dialect = match value.get("dialect").and_then(Value::as_str).unwrap_or("plain-text") {
        "codex-exec-json" => Dialect::CodexExecJson,
        "claude-stream-json" => Dialect::ClaudeStreamJson,
        _ => Dialect::PlainText,
    };
    let mcp = match value.get("mcp").and_then(Value::as_str).unwrap_or("none") {
        "codex-config" => McpMode::CodexConfig,
        "json-file" => McpMode::JsonFile,
        _ => McpMode::None,
    };
    let skills = match value.get("skills").and_then(Value::as_str).unwrap_or("none") {
        "codex-skills" => SkillsMode::CodexSkills,
        "skill-mcp" => SkillsMode::SkillMcp,
        "catalog-only" => SkillsMode::CatalogOnly,
        _ => SkillsMode::None,
    };
    let system = match value.get("system").and_then(Value::as_str).unwrap_or("append-flag") {
        "prompt-prefix" => SystemMode::PromptPrefix,
        _ => SystemMode::AppendFlag,
    };
    let tools = value.get("tools");
    let tools_map = tools
        .and_then(|tools| tools.get("map"))
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .map(|(key, value)| {
                    let names: Vec<String> = value
                        .as_array()
                        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
                        .unwrap_or_default();
                    (leak(key.clone()), leak_list(names))
                })
                .collect::<Vec<(&'static str, &'static [&'static str])>>()
        })
        .unwrap_or_default();
    let env = value
        .get("env")
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(key, value)| Some((leak(key.clone()), leak(value.as_str()?.to_string()))))
                .collect::<Vec<(&'static str, &'static str)>>()
        })
        .unwrap_or_default();
    let credentials = value
        .get("credentials")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    Some((
                        leak(item.get("env")?.as_str()?.to_string()),
                        leak(item.get("file")?.as_str()?.to_string()),
                        leak(
                            item.get("fileEnv")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                        ),
                    ))
                })
                .collect::<Vec<(&'static str, &'static str, &'static str)>>()
        })
        .unwrap_or_default();
    Some(Box::leak(Box::new(Profile {
        id: leak(id),
        schema_version: value
            .get("schemaVersion")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        display: leak(display),
        driver,
        binary_env: leak(
            binary
                .get("env")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        binary_path: leak(
            binary
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        binaries: leak_list(strings(binary.get("names"))),
        aliases: leak_list(strings(value.get("aliases"))),
        search_dirs: leak_list(strings(value.get("searchDirs"))),
        default_model: leak(
            models
                .and_then(|models| models.get("default"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        model_source: leak(model_source.to_string()),
        model_label: leak(
            models
                .and_then(|models| models.get("label"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        capabilities: caps,
        dialect,
        mcp,
        skills,
        system,
        tools_flag: leak(
            tools
                .and_then(|tools| tools.get("flag"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        tools_empty: leak(
            tools
                .and_then(|tools| tools.get("empty"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        tools_map: leak_list_pairs_static(tools_map),
        permission_mode: leak(
            tools
                .and_then(|tools| tools.get("permissionMode"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        image_flag: leak(
            value
                .get("imageFlag")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        args: leak_list(strings(value.get("args"))),
        seed_paths: leak_list(strings(value.get("seedPaths"))),
        env: leak_list_pairs(env),
        credentials: leak_credentials(credentials),
        failure_prefix: leak(
            value
                .get("failurePrefix")
                .and_then(Value::as_str)
                .unwrap_or("引擎报告失败")
                .to_string(),
        ),
        resume_flag: leak(
            value
                .get("resume")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        resume_args: leak_list(strings(value.get("resumeArgs"))),
    })))
}

fn leak_list_pairs_static(
    pairs: Vec<(&'static str, &'static [&'static str])>,
) -> &'static [(&'static str, &'static [&'static str])] {
    Box::leak(pairs.into_boxed_slice())
}

fn leak_list_pairs(pairs: Vec<(&'static str, &'static str)>) -> &'static [(&'static str, &'static str)] {
    Box::leak(pairs.into_boxed_slice())
}

fn leak_credentials(
    pairs: Vec<(&'static str, &'static str, &'static str)>,
) -> &'static [(&'static str, &'static str, &'static str)] {
    Box::leak(pairs.into_boxed_slice())
}

#[cfg(test)]
mod control_plane_tests {
    use super::{find, parse, stale_of, PROFILE_SCHEMA_VERSION};

    #[test]
    fn an_engine_declares_whether_it_needs_its_own_control_plane() {
        // 启动要连自家服务的引擎，把主机写进画像；没写是未知，不能当成“不需要”。
        let codex = find("codex").expect("codex 画像");
        assert!(codex.capabilities.control_hosts_declared);
        assert!(codex.capabilities.control_hosts.contains(&"chatgpt.com"));
        assert!(codex.capabilities.control_hosts.contains(&"ab.chatgpt.com"));
        let pi = find("pi").expect("pi 画像");
        assert!(pi.capabilities.control_hosts_declared);
        assert!(pi.capabilities.control_hosts.is_empty());
    }

    #[test]
    fn a_profile_carries_its_schema_version() {
        let current = parse(include_str!("../../profiles/codex.json")).expect("codex 画像");
        assert_eq!(current.schema_version, PROFILE_SCHEMA_VERSION);
        // 旧画像没有这个字段：读成 0，加载时按“过旧”跳过，不按默认值猜能力。
        let old = parse(r#"{"id":"x","display":"X","binary":{"names":["x"]},"args":[]}"#).expect("最小画像");
        assert_eq!(old.schema_version, 0);
    }

    #[test]
    fn mainstream_acp_agents_ship_as_builtin_profiles() {
        use super::{all, ProfileDriver};
        // 主流 Agent 内置画像：发现即探测，不需要先跑注册冒烟；工具、MCP、权限和判定收口都由 ACP 驱动。
        let profiles = all();
        let mut ids = std::collections::HashSet::new();
        for profile in &profiles {
            assert!(
                ids.insert(profile.id),
                "duplicate profile id: {}",
                profile.id
            );
            assert_eq!(
                profile.schema_version,
                super::PROFILE_SCHEMA_VERSION,
                "{} profile schema",
                profile.id
            );
            if profile.driver == ProfileDriver::Acp {
                assert!(
                    !profile.args.is_empty() || profile.binaries.contains(&"amp-acp") || profile.binaries.contains(&"vibe-acp"),
                    "{} needs explicit ACP launch args",
                    profile.id
                );
                assert!(profile.capabilities.tools, "{} tools", profile.id);
                assert!(profile.capabilities.contracts, "{} contracts", profile.id);
                assert!(profile.capabilities.mcp_approval, "{} mcpApproval", profile.id);
                assert!(profile.capabilities.approval_review, "{} approvalReview", profile.id);
                assert!(!profile.seed_paths.is_empty(), "{} seedPaths", profile.id);
            }
        }
        for id in [
            "gemini",
            "antigravity",
            "cursor",
            "copilot",
            "opencode",
            "qwen",
            "kimi",
            "grok",
            "droid",
            "dsh",
            "cline",
            "goose",
            "kiro",
            "qoder",
            "auggie",
            "amp",
            "openhands",
            "vibe",
            "codebuddy",
            "junie",
            "kilo",
        ] {
            let profile = profiles
                .iter()
                .find(|profile| profile.id == id)
                .unwrap_or_else(|| panic!("missing built-in profile: {id}"));
            assert_eq!(profile.driver, ProfileDriver::Acp, "{id} driver");
            assert!(!profile.binary_env.is_empty(), "{id} binary env");
            assert!(!profile.binaries.is_empty(), "{id} binaries");
        }
        assert!(profiles.len() >= 24, "built-in profiles are discovered from the directory");
        let opencode = find("opencode").expect("opencode profile");
        assert_eq!(opencode.search_dirs, &[".opencode/bin"]);
        assert!(opencode.aliases.contains(&"opencode-cli"));
        let claude = find("claude").expect("claude profile");
        assert!(claude.aliases.contains(&"claude-cli"));
        let copilot = find("copilot").expect("copilot profile");
        assert!(copilot.aliases.contains(&"github-copilot-cli"));
    }

    #[test]
    fn an_old_user_profile_is_reported_as_stale_instead_of_vanishing() {
        // 旧画像不能拿来跑，但发现层要拿到它的 id、入口和版本，才能说“重新接入一次”。
        let old: serde_json::Value = serde_json::from_str(
            r#"{"id":"demo","display":"Demo","schemaVersion":0,"binary":{"env":"DEMO_BIN","path":"/opt/demo","names":["demo","demo-alt"]}}"#,
        )
        .expect("旧画像 JSON");
        let stale = stale_of(&old).expect("旧画像");
        assert_eq!(stale.id, "demo");
        assert_eq!(stale.display, "Demo");
        assert_eq!(stale.schema_version, 0);
        assert_eq!(stale.binary_env, "DEMO_BIN");
        assert_eq!(stale.binary_path, "/opt/demo");
        assert_eq!(stale.binaries, vec!["demo".to_string(), "demo-alt".to_string()]);
        // 当前版本的画像不进 stale 列表：它已经在注册表里。
        let current: serde_json::Value = serde_json::from_str(
            r#"{"id":"demo","schemaVersion":1,"binary":{"names":["demo"]}}"#,
        )
        .expect("当前画像 JSON");
        assert!(stale_of(&current).is_none());
    }

    #[test]
    fn an_engine_that_resumes_declares_how() {
        // 续跑有两种形状：一个旗标（claude）或一整条子命令模板（codex）。
        // 没有任一种就是“不支持”，不能靠猜。
        let claude = find("claude").expect("claude 画像");
        assert_eq!(claude.resume_flag, "--resume");
        assert!(claude.resume_args.is_empty());
        let codex = find("codex").expect("codex 画像");
        assert!(codex.resume_flag.is_empty());
        assert_eq!(&codex.resume_args[..3], &["exec", "resume", "{session}"]);
        assert!(codex.supports_resume());
        let pi = find("pi").expect("pi 画像");
        assert!(!pi.supports_resume());
    }
}
