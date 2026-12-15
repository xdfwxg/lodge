//! 本机 agent 发现：驱动自己的声明就是发现表，列表只读记录，探针按需跑。
//! 发现是基座的执行能力；用哪个 agent 仍是 Lodge 的决定。
//!
//! 三条规矩：
//! 1. 列表（`/api/instances`）只读已记录的事实，不启动用户机器上的任何程序；
//! 2. 探针只在真的要用这台引擎时跑（建房、换身体、用户点检查），结果按二进制指纹落盘；
//! 3. 能力是验证过的主张：驱动依赖的参数缺一个，就如实说这个版本驱动不了。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Value};

use crate::drivers::profiles::Profile;
use crate::drivers::{Capabilities, DriverSpec};
use crate::model::TurnOutcome;
use crate::store::Store;

pub const STATE_AVAILABLE: &str = "available";
pub const STATE_UNAVAILABLE: &str = "unavailable";
/// 有了命令，但还没检查过：列表如实说不知道，不拿“命令存在”冒充可用。
pub const STATE_UNKNOWN: &str = "unknown";
/// 装是装了，但平台还没有驱动：能查到，不冒充可用。
pub const STATE_UNSUPPORTED: &str = "unsupported";

#[derive(Clone, Debug)]
pub struct Discovered {
    pub kind: String,
    pub name: String,
    /// 模型从哪来与画像里的默认/标签：列表要在不执行程序的前提下说清模型。
    pub model_source: &'static str,
    pub model_label: &'static str,
    pub default_model: &'static str,
    /// 引擎画像里的别名；产品按 id / aliases / displayName 归一，不再自己维护名字表。
    pub aliases: &'static [&'static str],
    pub binary: Option<PathBuf>,
    pub version: Option<String>,
    /// 能探测到登录状态就带上；探测不了保持 None，不猜。
    pub authenticated: Option<bool>,
    pub state: String,
    pub reason: Option<String>,
    /// 只有检查过、且能驱动时才给能力面；没验证过就不声明。
    pub capabilities: Option<Capabilities>,
    /// 图片能力是否被真实探针检查过（true/false 都是结论；没检查过不冒充）。
    pub images_checked: bool,
    pub checked_at: Option<i64>,
    pub last_turn: Option<Value>,
}

impl Discovered {
    /// 上层只看引擎：id、可用性、能力。模型是基座按引擎画像自己用的，不往上层送。
    pub fn to_public_instance(&self) -> Value {
        let mut instance = self.to_instance();
        if let Some(object) = instance.as_object_mut() {
            object.remove("models");
        }
        instance
    }

    pub fn to_instance(&self) -> Value {
        let models = if self.model_source == "pi-settings" {
            let (default, options) = pi_models();
            json!({ "default": default, "options": options })
        } else if self.model_source == "cli" {
            // 模型来自 CLI 自己的配置（claude 和 ACP 引擎）：基座不猜厂商模型名，空 model 就不传 --model。
            // 只有 claude 的配置里有“小快模型”；其他引擎不拿 claude 的设置冒名顶替。
            let fast = if self.kind == "claude" { cli_fast_model() } else { String::new() };
            json!({ "default": "", "options": [], "source": "cli", "fast": fast })
        } else {
            let default = self.default_model;
            let label = if self.model_label.is_empty() { default } else { self.model_label };
            if default.is_empty() {
                json!({ "default": "", "options": [] })
            } else {
                json!({ "default": default, "options": [{ "id": default, "label": label }] })
            }
        };
        let mut snapshot = json!({ "state": self.state });
        if let Some(reason) = &self.reason {
            snapshot["reason"] = json!(reason);
        }
        if let Some(authenticated) = self.authenticated {
            snapshot["authenticated"] = json!(authenticated);
        }
        if let Some(checked_at) = self.checked_at {
            snapshot["checkedAt"] = json!(checked_at);
        }
        if let Some(last_turn) = &self.last_turn {
            snapshot["lastTurn"] = last_turn.clone();
        }
        json!({
            "instanceId": self.kind,
            "driverKind": self.kind,
            "displayName": self.name,
            "aliases": self.aliases,
            "binary": self.binary.as_ref().map(|path| path.display().to_string()),
            "version": self.version,
            "snapshot": snapshot,
            "models": models,
            // 能力面只在这台引擎真的能驱动时才声明；没验证过就给空对象。
            "capabilities": match &self.capabilities {
                Some(capabilities) if self.state == STATE_AVAILABLE => json!({
                    "approvalReview": capabilities.approval_review,
                    "mcpApproval": capabilities.mcp_approval,
                    "images": capabilities.images,
                    "imagesChecked": self.images_checked,
                    "tools": capabilities.tools,
                    "contracts": capabilities.contracts,
                    "scope": capabilities.scope,
                    "controlHosts": capabilities.control_hosts,
                    "controlHostsDeclared": capabilities.control_hosts_declared,
                }),
                _ => json!({}),
            },
        })
    }
}

/// 主流但不是我们内置驱动的 Agent：只在列表里报“装没装”，不执行、不声明能力。
/// 用户装了什么就得能看到；能做不能说成能用，不能做也不能装作不存在。
/// 有内置画像的（Gemini、Cursor、OpenCode 等）走画像，不在这里重复列。
const KNOWN_AGENTS: &[(&str, &str, &str)] = &[
    ("aider", "Aider", "aider"),
    ("crush", "Crush", "crush"),
    ("openclaw", "OpenClaw", "openclaw"),
    ("poolside", "Poolside", "pool"),
    ("hermes", "Hermes Agent", "hermes"),
    ("stakpak", "Stakpak", "stakpak"),
    ("vtcode", "VT Code", "vtcode"),
];

/// 列表只读记录：磁盘上的命令在不在是廉价事实，探针结果按指纹复用。
/// 画像驱动的引擎也进同一张表：画像就是“怎么发现、怎么验、能做什么”的那份声明。
fn profile_specs() -> Vec<DriverSpec> {
    crate::drivers::profiles::all()
        .iter()
        .map(|profile| DriverSpec {
            kind: profile.id,
            display: profile.display,
            model_source: profile.model_source,
            model_label: profile.model_label,
            binary_env: profile.binary_env,
            binary_path: profile.binary_path,
            binaries: profile.binaries,
            aliases: profile.aliases,
            search_dirs: profile.search_dirs,
            capabilities: profile.capabilities,
        })
        .collect()
}

pub fn list(store: &Store) -> Vec<Discovered> {
    let profiles = profile_specs();
    let mut list: Vec<Discovered> = profiles.iter().map(|spec| describe(spec, store)).collect();
    let dirs = search_dirs();
    // 旧格式的用户画像不在注册表里，但也不能静默消失：列出来，让人重新接入一次。
    for stale in crate::drivers::profiles::stale_user_profiles() {
        if stale_is_duplicate(&stale.id, &profiles) {
            continue;
        }
        list.push(stale_discovered(&stale, &dirs));
    }
    for (kind, display, binary) in KNOWN_AGENTS {
        // 有驱动或画像的同名 Agent 以它为准，不重复列。
        if profiles.iter().any(|spec| spec.kind == *kind) {
            continue;
        }
        let Some(path) = find_in(&dirs, binary) else {
            continue;
        };
        list.push(Discovered {
            kind: kind.to_string(),
            name: display.to_string(),
            aliases: &[],
            model_source: "",
            model_label: "",
            default_model: "",
            binary: Some(path),
            version: None,
            authenticated: None,
            state: STATE_UNSUPPORTED.to_string(),
            reason: Some("还没有接入驱动".to_string()),
            capabilities: None,
            images_checked: false,
            checked_at: None,
            last_turn: None,
        });
    }
    list
}

fn describe(spec: &DriverSpec, store: &Store) -> Discovered {
    let Some(binary) = locate(spec) else {
        return Discovered {
            kind: spec.kind.to_string(),
            name: spec.display.to_string(),
            aliases: spec.aliases,
            model_source: spec.model_source,
            model_label: spec.model_label,
            default_model: "",
            binary: None,
            version: None,
            authenticated: None,
            state: STATE_UNAVAILABLE.to_string(),
            reason: Some(format!("没找到 {} 命令", spec.kind)),
            capabilities: None,
            images_checked: false,
            checked_at: None,
            last_turn: None,
        };
    };
    let fingerprint = fingerprint_of(&binary);
    let fact = store.engine_fact(spec.kind).ok().flatten();
    let recorded = fact
        .as_ref()
        .filter(|fact| fact.get("fingerprint").and_then(Value::as_str) == fingerprint.as_deref());
    let Some(recorded) = recorded else {
        return Discovered {
            kind: spec.kind.to_string(),
            name: spec.display.to_string(),
            aliases: spec.aliases,
            model_source: spec.model_source,
            model_label: spec.model_label,
            default_model: "",
            binary: Some(binary),
            version: None,
            authenticated: None,
            state: STATE_UNKNOWN.to_string(),
            reason: Some("还没有检查过这个 Agent".to_string()),
            capabilities: None,
            images_checked: false,
            checked_at: None,
            last_turn: None,
        };
    };
    from_fact(spec, binary, recorded)
}

/// 画像里的默认模型（一次性 CLI）；pi 的模型来自它自己的 settings，不在这里。
fn default_model_of(spec: &DriverSpec) -> &'static str {
    if spec.model_source == "pi-settings" || spec.model_source == "cli" {
        ""
    } else {
        // DriverSpec 不带 default_model，交给 profiles 查一次。
        crate::drivers::profiles::find(spec.kind)
            .map(|profile| profile.default_model)
            .unwrap_or("")
    }
}

fn from_fact(spec: &DriverSpec, binary: PathBuf, fact: &Value) -> Discovered {
    let state = fact
        .get("state")
        .and_then(Value::as_str)
        .unwrap_or(STATE_UNKNOWN)
        .to_string();
    let capabilities = fact.get("capabilities").and_then(|value| {
        Some(Capabilities {
            approval_review: value.get("approvalReview").and_then(Value::as_bool)?,
            // 探针结果按二进制指纹缓存；这个能力是驱动自己的声明，缓存里没有时以画像为准，
            // 不把旧缓存读成“不会先问”（升级后旧记录还没重探的机器）。
            mcp_approval: value
                .get("mcpApproval")
                .and_then(Value::as_bool)
                .unwrap_or(spec.capabilities.mcp_approval),
            images: value
                .get("images")
                .and_then(Value::as_bool)
                .unwrap_or(spec.capabilities.images),
            tools: value.get("tools").and_then(Value::as_bool)?,
            contracts: value.get("contracts").and_then(Value::as_bool)?,
            scope: match value.get("scope").and_then(Value::as_str)? {
                "exact" => "exact",
                "coarse" => "coarse",
                _ => "off",
            },
            // 控制面来自画像，不是探针发现的；缓存里没有也沿用当前画像。
            control_hosts: spec.capabilities.control_hosts,
            control_hosts_declared: value
                .get("controlHostsDeclared")
                .and_then(Value::as_bool)
                .unwrap_or(spec.capabilities.control_hosts_declared),
        })
    });
    Discovered {
        kind: spec.kind.to_string(),
        name: spec.display.to_string(),
        aliases: spec.aliases,
        model_source: spec.model_source,
        model_label: spec.model_label,
        default_model: default_model_of(spec),
        binary: Some(binary),
        version: fact.get("version").and_then(Value::as_str).map(str::to_string),
        authenticated: fact.get("authenticated").and_then(Value::as_bool),
        state,
        reason: fact.get("reason").and_then(Value::as_str).map(str::to_string),
        capabilities,
        images_checked: fact.get("visionCheckedAt").is_some(),
        checked_at: fact.get("checkedAt").and_then(Value::as_i64),
        last_turn: fact.get("lastTurn").cloned(),
    }
}

/// 探针：跑一次版本与帮助，验证驱动依赖的参数，能力只在都成立时才声明。
/// 结果按指纹写进数据目录；同一份二进制不会被反复询问。
pub async fn probe(store: &Store, kinds: &[String]) -> Vec<Discovered> {
    let profiles = profile_specs();
    let wanted: Vec<&DriverSpec> = profiles
        .iter()
        .filter(|spec| kinds.is_empty() || kinds.iter().any(|kind| kind == spec.kind))
        .collect();
    for spec in &wanted {
        let Some(binary) = locate(spec) else {
            continue;
        };
        let Some(fingerprint) = fingerprint_of(&binary) else {
            continue;
        };
        let fact = probe_one(spec, &binary, &fingerprint, store).await;
        let _ = store.put_engine_fact(spec.kind, &fingerprint, &fact);
    }
    list(store)
}

/// 图片能力探针：让当前引擎真的看一张已知颜色的图，结果写回这台引擎的事实。
/// 只在注册或用户明确点“检查图片能力”时调用；发现列表不会因此执行程序。
pub async fn vision(store: &Store, kind: &str) -> Result<Value, String> {
    let profile = crate::drivers::profiles::find(kind)
        .ok_or_else(|| format!("没有 {kind} 的画像"))?;
    let binary = crate::drivers::profile_binary(profile)
        .ok_or_else(|| format!("没有找到 {} 命令", profile.display))?;
    // 先跑一次普通检查：保证状态、指纹和能力事实都是当前这一版二进制的。
    probe(store, &[kind.to_string()]).await;
    let work = store
        .dir()
        .join("vision-probe")
        .join(format!("{kind}-{}", crate::store::now()));
    std::fs::create_dir_all(&work)
        .map_err(|error| format!("探针目录建不起来：{error}"))?;
    let seen = crate::vision::probe(profile, &binary, &work).await;
    let _ = std::fs::remove_dir_all(&work);
    let Some(seen) = seen else {
        return Err("图片探针没有跑完；稍后再试".to_string());
    };
    let mut fact = store
        .engine_fact(kind)
        .map_err(|error| format!("读不到引擎事实：{error}"))?
        .ok_or_else(|| "这台引擎还没有检查过；先点一次检查。".to_string())?;
    let fingerprint = fact
        .get("fingerprint")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| fingerprint_of(&binary))
        .ok_or_else(|| "读不到引擎指纹".to_string())?;
    if !fact["capabilities"].is_object() {
        fact["capabilities"] = json!({});
    }
    fact["capabilities"]["images"] = json!(seen);
    fact["visionCheckedAt"] = json!(crate::store::now());
    store
        .put_engine_fact(kind, &fingerprint, &fact)
        .map_err(|error| format!("写不回图片能力：{error}"))?;
    list(store)
        .into_iter()
        .find(|item| item.kind == kind)
        .map(|item| item.to_public_instance())
        .ok_or_else(|| "探针跑完了，但发现层还没有看到这台引擎".to_string())
}

async fn probe_one(spec: &DriverSpec, binary: &Path, fingerprint: &str, store: &Store) -> Value {
    let previous = store.engine_fact(spec.kind).ok().flatten();
    let same_binary = |fact: &&Value| fact.get("fingerprint").and_then(Value::as_str) == Some(fingerprint);
    let last_turn = previous
        .as_ref()
        .filter(same_binary)
        .and_then(|fact| fact.get("lastTurn").cloned());
    // 普通检查不该把已经真实验证过的图片能力抹掉；换二进制才会自然失效。
    let previous_vision = previous
        .as_ref()
        .filter(same_binary)
        .and_then(|fact| fact.get("capabilities").and_then(|value| value.get("images")))
        .and_then(Value::as_bool);
    let previous_vision_at = previous
        .as_ref()
        .filter(same_binary)
        .and_then(|fact| fact.get("visionCheckedAt").cloned());
    let mut fact = json!({
        "fingerprint": fingerprint,
        "checkedAt": crate::store::now(),
        "state": STATE_UNAVAILABLE,
    });
    if let Some(last_turn) = last_turn {
        fact["lastTurn"] = last_turn;
    }
    // 版本只是诊断信息：有就记，没有不影响“能不能驱动”。
    if let Some(version) = version_of(binary).await {
        fact["version"] = json!(version);
    }
    // ACP 引擎先做一次轻握手：命令在但协议不通（参数不对/版本不支持）不能冒充可用。
    if let Some(profile) = crate::drivers::profiles::find(spec.kind) {
        if profile.driver == crate::drivers::profiles::ProfileDriver::Acp {
            let work = store
                .dir()
                .join("probe-acp")
                .join(format!("{}-{}", spec.kind, crate::store::now()));
            let _ = std::fs::create_dir_all(&work);
            let args: Vec<&str> = profile.args.to_vec();
            let ok = crate::registration::acp_handshake_with(binary, &args, &work).await;
            let _ = std::fs::remove_dir_all(&work);
            if !ok {
                fact["state"] = json!(STATE_UNAVAILABLE);
                fact["reason"] = json!(format!(
                    "{} 没有完成 ACP 握手；确认这台程序的版本支持 ACP 并已登录。",
                    spec.display
                ));
                return fact;
            }
        }
    }
    if spec.kind == "pi" {
        let model = pi_models().0;
        fact["authenticated"] = match auth_of(binary, &model).await {
            Some(authenticated) => json!(authenticated),
            None => Value::Null,
        };
    }
    fact["state"] = json!(STATE_AVAILABLE);
    fact["capabilities"] = json!({
        "approvalReview": spec.capabilities.approval_review,
        "mcpApproval": spec.capabilities.mcp_approval,
        "images": previous_vision.unwrap_or(spec.capabilities.images),
        "tools": spec.capabilities.tools,
        "contracts": spec.capabilities.contracts,
        "scope": spec.capabilities.scope,
        "controlHosts": spec.capabilities.control_hosts,
        "controlHostsDeclared": spec.capabilities.control_hosts_declared,
    });
    if let Some(checked_at) = previous_vision_at {
        fact["visionCheckedAt"] = checked_at;
    }
    fact
}

/// 引擎是基座自己的事实，记在 modelSelection.instanceId。
/// 读错这一处，lastTurn 永远记不下来，自检缓存也就永远不热（真房：每次开会都重跑自检）。
fn engine_kind_of(bot: &Value) -> &str {
    bot.get("modelSelection")
        .and_then(|selection| selection.get("instanceId"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

/// 一回合跑通是比任何探针都硬的证据：记下来，列表跟着更新。
/// 失败不记成引擎事实——失败原因可能出在房间、任务或网络，不该让一台引擎背。
pub fn note_turn(store: &Store, bot_id: &str, outcome: TurnOutcome) {
    if outcome != TurnOutcome::Completed {
        return;
    }
    let Ok(Some(bot)) = store.bot(bot_id) else {
        return;
    };
    let kind = engine_kind_of(&bot);
    let profiles = profile_specs();
    let Some(spec) = profiles.iter().find(|spec| spec.kind == kind) else {
        return;
    };
    let Some(binary) = locate(spec) else {
        return;
    };
    let Some(fingerprint) = fingerprint_of(&binary) else {
        return;
    };
    let previous = store.engine_fact(spec.kind).ok().flatten();
    let mut fact = previous
        .filter(|fact| fact.get("fingerprint").and_then(Value::as_str) == Some(fingerprint.as_str()))
        .unwrap_or_else(|| json!({
            "fingerprint": fingerprint,
            "version": Value::Null,
            "authenticated": Value::Null,
            "checkedAt": Value::Null,
        }));
    fact["state"] = json!(STATE_AVAILABLE);
    fact["reason"] = Value::Null;
    fact["lastTurn"] = json!({ "outcome": "completed", "at": crate::store::now() });
    // 没检查过就先用驱动声明的能力：这一回合是我们自己的驱动跑通的。
    if fact.get("capabilities").is_none() {
        fact["capabilities"] = json!({
            "approvalReview": spec.capabilities.approval_review,
            "mcpApproval": spec.capabilities.mcp_approval,
            "images": spec.capabilities.images,
            "tools": spec.capabilities.tools,
            "contracts": spec.capabilities.contracts,
            "scope": spec.capabilities.scope,
            "controlHosts": spec.capabilities.control_hosts,
            "controlHostsDeclared": spec.capabilities.control_hosts_declared,
        });
    }
    let fingerprint = fact
        .get("fingerprint")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let _ = store.put_engine_fact(spec.kind, &fingerprint, &fact);
}

/// 二进制指纹：路径 + 修改时间 + 大小。CLI 升级或换安装位置都会让它失效，记录跟着重探。
pub fn fingerprint_of(binary: &Path) -> Option<String> {
    let meta = std::fs::metadata(binary).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis();
    Some(format!("{}:{}:{}", binary.display(), modified, meta.len()))
}

// 同一个 id 只出现一行：注册表里的画像优先，已知 Agent 名单接着补；旧画像不能再加一行。
fn stale_is_duplicate(id: &str, profiles: &[DriverSpec]) -> bool {
    profiles.iter().any(|spec| spec.kind == id)
        || KNOWN_AGENTS.iter().any(|(kind, _, _)| *kind == id)
}

/// 旧画像在列表里只出现一次：不能驱动，但有名字、入口和一句“重新接入”。
fn stale_discovered(stale: &crate::drivers::profiles::StaleProfile, dirs: &[PathBuf]) -> Discovered {
    let binary = stale_binary(stale, dirs);
    Discovered {
        kind: stale.id.clone(),
        name: stale.display.clone(),
        aliases: &[],
        model_source: "",
        model_label: "",
        default_model: "",
        binary: binary.clone(),
        version: None,
        authenticated: None,
        state: STATE_UNSUPPORTED.to_string(),
        reason: Some(if binary.is_some() {
            "附带的设置是旧版本，重新接入一次就能用。".to_string()
        } else {
            "附带的设置是旧版本；找到这台程序后重新接入一次。".to_string()
        }),
        capabilities: None,
        images_checked: false,
        checked_at: None,
        last_turn: None,
    }
}

fn stale_binary(stale: &crate::drivers::profiles::StaleProfile, dirs: &[PathBuf]) -> Option<PathBuf> {
    if !stale.binary_path.is_empty() {
        let path = PathBuf::from(&stale.binary_path);
        if path.is_file() {
            return Some(path);
        }
    }
    if !stale.binary_env.is_empty() {
        if let Ok(configured) = std::env::var(&stale.binary_env) {
            if !configured.trim().is_empty() {
                let path = PathBuf::from(configured);
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    stale.binaries.iter().find_map(|name| find_in(dirs, name))
}

fn locate(spec: &DriverSpec) -> Option<PathBuf> {
    if !spec.binary_path.is_empty() {
        let path = PathBuf::from(spec.binary_path);
        if path.is_file() {
            return Some(path);
        }
    }
    if let Ok(configured) = std::env::var(spec.binary_env) {
        if !configured.trim().is_empty() {
            let path = PathBuf::from(configured);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    let mut dirs = search_dirs();
    append_profile_dirs(&mut dirs, spec.search_dirs);
    spec.binaries.iter().find_map(|name| find_in(&dirs, name))
}

/// 画像自己的安装目录（相对 HOME）补进发现目录；常见包管理器目录仍由平台统一给。
fn append_profile_dirs(dirs: &mut Vec<PathBuf>, relative: &[&'static str]) {
    let Some(home) = crate::platform::home_dir() else { return };
    for entry in relative {
        if !entry.trim().is_empty() {
            dirs.push(home.join(entry));
        }
    }
}

/// pi 能自己回答登录状态；其他家还没有统一的探测命令，保持 None。
async fn auth_of(binary: &Path, model: &str) -> Option<bool> {
    if model.trim().is_empty() {
        return None;
    }
    let mut command = crate::platform::command_for(binary);
    command
        .args(["auth", "check", "--json", "--no-refresh", "--model", model])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    crate::platform::hide_window(&mut command);
    let child = command.spawn().ok()?;
    let output = tokio::time::timeout(Duration::from_secs(4), child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    match output.status.code() {
        Some(0) => Some(true),
        Some(1) | Some(2) => Some(false),
        _ => None,
    }
}

pub fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    // Windows 的进程 PATH 可能是安装 CLI 之前的旧快照；再读一次注册表。
    dirs.extend(crate::platform::registry_path_dirs());
    dirs.extend(crate::platform::fallback_search_dirs());
    let mut seen = std::collections::HashSet::new();
    dirs.into_iter().filter(|dir| {
        #[cfg(windows)]
        let key = dir.to_string_lossy().to_lowercase();
        #[cfg(not(windows))]
        let key = dir.to_string_lossy().into_owned();
        seen.insert(key)
    }).collect()
}

/// pi 的实际入口：显式 `LODGE_PI_BIN` 优先，否则按 PATH 找。驱动和严格档的读白名单共用这一份。
pub fn pi_binary() -> Option<PathBuf> {
    locate_spec("pi")
}

/// claude 的实际入口：显式 `LODGE_CLAUDE_BIN` 优先（契约测试用），否则按 PATH 找。
/// 画像引擎的实际入口：显式环境变量优先（契约测试用），否则按 PATH 找。
pub fn locate_profile(profile: &Profile) -> Option<PathBuf> {
    if !profile.binary_path.is_empty() {
        let path = PathBuf::from(profile.binary_path);
        if path.exists() {
            return Some(path);
        }
    }
    if !profile.binary_env.is_empty() {
        if let Ok(path) = std::env::var(profile.binary_env) {
            if !path.is_empty() {
                return Some(PathBuf::from(path));
            }
        }
    }
    let mut dirs = search_dirs();
    append_profile_dirs(&mut dirs, profile.search_dirs);
    profile
        .binaries
        .iter()
        .find_map(|name| find_in(&dirs, name))
}

fn locate_spec(kind: &str) -> Option<PathBuf> {
    crate::drivers::profiles::find(kind).and_then(locate_profile)
}

/// 已知但还没接驱动的 Agent：注册时按名字找到它的入口与界面名。
pub fn known_agent_binary(id: &str) -> Option<PathBuf> {
    let (_, _, binary) = KNOWN_AGENTS.iter().find(|(kind, _, _)| *kind == id)?;
    find_in(&search_dirs(), binary)
}

pub fn known_agent_display(id: &str) -> Option<&'static str> {
    KNOWN_AGENTS
        .iter()
        .find(|(kind, _, _)| *kind == id)
        .map(|(_, display, _)| *display)
}

pub fn find_in(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    for dir in dirs {
        if let Some(found) = crate::platform::executable_in(dir, name) {
            return Some(found);
        }
    }
    None
}

async fn version_of(binary: &Path) -> Option<String> {
    let mut command = crate::platform::command_for(binary);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    crate::platform::hide_window(&mut command);
    let child = command.spawn().ok()?;
    let output = tokio::time::timeout(Duration::from_secs(3), child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        return None;
    }
    Some(text.lines().next().unwrap_or("").trim().to_string())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn finds_only_executables_on_the_search_path() {
        let dir = std::env::temp_dir().join(format!("lodge-discovery-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("my-agent");
        let mut handle = std::fs::File::create(&file).unwrap();
        handle.write_all(b"#!/bin/sh\n").unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = std::fs::metadata(&file).unwrap().permissions();
            permissions.set_mode(0o755);
            std::fs::set_permissions(&file, permissions).unwrap();
        }
        assert_eq!(find_in(&[dir.clone()], "my-agent"), Some(file));
        assert_eq!(find_in(&[dir.clone()], "missing"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_bot_declares_its_engine_in_the_base_selection() {
        // 真房教训：lastTurn 靠 modelSelection 记；读错这一处，自检缓存永远不热。
        let bot = json!({ "modelSelection": { "instanceId": "pi" }, "settings": {} });
        assert_eq!(engine_kind_of(&bot), "pi");
        assert_eq!(engine_kind_of(&json!({})), "");
    }

    #[test]
    fn a_fingerprint_changes_when_the_binary_changes() {
        let dir = std::env::temp_dir().join(format!("lodge-fingerprint-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("engine");
        std::fs::write(&file, b"one").unwrap();
        let first = fingerprint_of(&file).expect("指纹");
        std::fs::write(&file, b"a longer body").unwrap();
        let second = fingerprint_of(&file).expect("指纹");
        assert_ne!(first, second, "内容与大小变了，旧结论不能再信");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stale_profile_for_a_known_agent_does_not_get_a_second_row() {
        // aider 这类没有内置画像的 id 由 KNOWN_AGENTS 负责列；旧画像再列一次会出现两行同一个 id。
        assert!(stale_is_duplicate("aider", &[]));
        assert!(!stale_is_duplicate("my-agent", &[]));
    }

    #[test]
    fn an_old_profile_is_listed_as_unsupported_instead_of_vanishing() {
        let stale = crate::drivers::profiles::StaleProfile {
            id: "demo".to_string(),
            display: "Demo".to_string(),
            binary_env: String::new(),
            binary_path: "/no/such/demo".to_string(),
            binaries: Vec::new(),
            schema_version: 0,
        };
        let discovered = stale_discovered(&stale, &[]);
        assert_eq!(discovered.kind, "demo");
        assert_eq!(discovered.name, "Demo");
        assert_eq!(discovered.state, STATE_UNSUPPORTED);
        assert_eq!(discovered.binary, None);
        assert!(discovered.reason.as_deref().unwrap().contains("重新接入"));
    }
}

/// claude 的 CLI 配置里声明的“小快模型”（`ANTHROPIC_SMALL_FAST_MODEL`）。
/// 这是用户配置里的事实，不是我们猜的模型名；读不到就空，产品退回默认模型。
fn cli_fast_model() -> String {
    let home = crate::platform::home_dir();
    let Some(home) = home else {
        return String::new();
    };
    let path = home.join(".claude").join("settings.json");
    let Ok(text) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return String::new();
    };
    value
        .get("env")
        .and_then(|env| env.get("ANTHROPIC_SMALL_FAST_MODEL"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn pi_models() -> (String, Vec<Value>) {
    let settings = crate::platform::home_dir()
        .map(|home| home.join(".pi/agent/settings.json"));
    let Some(path) = settings else { return (String::new(), Vec::new()) };
    let Ok(text) = std::fs::read_to_string(path) else { return (String::new(), Vec::new()) };
    let Ok(value) = serde_json::from_str::<Value>(&text) else { return (String::new(), Vec::new()) };
    let provider = value.get("defaultProvider").and_then(Value::as_str).unwrap_or("");
    let model = value.get("defaultModel").and_then(Value::as_str).unwrap_or("");
    let default = if provider.is_empty() || model.is_empty() {
        model.to_string()
    } else {
        format!("{provider}/{model}")
    };
    let options = if default.is_empty() {
        Vec::new()
    } else {
        vec![json!({ "id": default, "label": default })]
    };
    (default, options)
}
