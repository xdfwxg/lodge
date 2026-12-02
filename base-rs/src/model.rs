//! 基座共享类型：租约、回合终态、驱动上下文。
//! 业务概念（房间、阶段、证据）不在这里——它们属于 Lodge。

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 一次会话的权限范围。bot 设置只是默认值；子租约只能收窄（基座只校验子集，不解释角色）。
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Lease {
    pub id: String,
    pub parent_id: Option<String>,
    pub read: Vec<String>,
    pub write: Vec<String>,
    pub exec: bool,
    pub network: Vec<String>,
}

impl Lease {
    pub fn deny_all() -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            parent_id: None,
            read: Vec::new(),
            write: Vec::new(),
            exec: false,
            network: Vec::new(),
        }
    }

    /// 从回合租约里取显式范围；没有声明就是拒绝，不猜。
    pub fn from_settings(settings: &Value) -> Self {
        let declared = settings
            .get("lease")
            .and_then(|lease| lease.get("scope"))
            .cloned()
            .unwrap_or(Value::Null);
        if declared.is_null() {
            return Self::deny_all();
        }
        let read = string_list(declared.get("read"));
        let write = string_list(declared.get("write"));
        let network = string_list(declared.get("network"));
        let exec = declared.get("exec").and_then(Value::as_bool).unwrap_or(false)
            || read.iter().any(|item| item == "exec");
        let parent_id = declared
            .get("parentId")
            .and_then(Value::as_str)
            .map(str::to_string);
        Self {
            id: declared
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
            parent_id,
            read,
            write,
            exec,
            network,
        }
    }

    /// 子租约不能比父租约宽；基座只做集合校验。
    pub fn covers(&self, parent: &Lease) -> bool {
        let subset = |child: &[String], parent: &[String]| {
            child.iter().all(|item| parent.iter().any(|allowed| allowed == item))
        };
        subset(&self.read, &parent.read)
            && subset(&self.write, &parent.write)
            && subset(&self.network, &parent.network)
            && (!self.exec || parent.exec)
    }
}

/// 一回合的运行时预算：工具调用数、墙上时间、多久没动静算停。数字是产品默认，基座只执行。
pub const DEFAULT_TOOL_CALLS: u64 = 1000;
/// 一个回合的墙上上限：没声明时三十分钟。四小时对一次 agent 回合来说是异常值——
/// 业界同类产品的单回合/单步上限普遍在十分钟到半小时这个量级。
pub const DEFAULT_MAX_MS: u64 = 30 * 60 * 1000;
/// 模型服务可能卡住：一整回合可以长，但“一个字都不出”不能无限等。
pub const DEFAULT_IDLE_MS: u64 = 2 * 60 * 1000;
/// 一条命令没有回音的上限：没声明时两分钟——和同类产品里最强的那个（Claude Code 的
/// Bash 工具默认 120 秒）取齐。要长由产品声明；基座不发明更宽的默认。
pub const DEFAULT_TOOL_MS: u64 = 2 * 60 * 1000;

#[derive(Clone, Debug)]
pub struct TurnBudget {
    pub tool_calls: u64,
    pub max_ms: u64,
    pub idle_ms: u64,
    /// 一条命令能安静地跑多久。和 idle_ms 是两件事：空闲量模型，这个量工具在跑时的沉默。
    pub tool_ms: u64,
}

/// 显式声明的预算；没声明或写了不合理的值，用基座的安全默认，不放开成无限。
pub fn budget_of(settings: &Value) -> TurnBudget {
    let declared = lease_of(settings).get("budget");
    TurnBudget {
        tool_calls: declared
            .and_then(|budget| budget.get("toolCalls"))
            .and_then(Value::as_u64)
            .filter(|count| *count > 0)
            .unwrap_or(DEFAULT_TOOL_CALLS),
        max_ms: declared
            .and_then(|budget| budget.get("maxMs"))
            .and_then(Value::as_u64)
            .filter(|ms| *ms >= 1000)
            .unwrap_or(DEFAULT_MAX_MS),
        idle_ms: declared
            .and_then(|budget| budget.get("idleMs"))
            .and_then(Value::as_u64)
            .filter(|ms| *ms >= 1000)
            .unwrap_or(DEFAULT_IDLE_MS),
        tool_ms: declared
            .and_then(|budget| budget.get("toolMs"))
            .and_then(Value::as_u64)
            .filter(|ms| *ms >= 1000)
            .unwrap_or(DEFAULT_TOOL_MS),
    }
}

/// 一回合的完整授权只有一个对象：工具面、副本读写、MCP、预算、档位、网络。
/// 基座只读这一个键；新增声明只改产品层的一处，不会在某个白名单里被悄悄丢掉。
pub fn lease_of(settings: &Value) -> &Value {
    settings.get("lease").unwrap_or(&Value::Null)
}

/// 这一回合要不要把沙箱拒绝读成房间事实（目前只有 macOS 有捕获器）。
pub fn lease_denials(settings: &Value) -> bool {
    lease_of(settings).get("denials").and_then(Value::as_bool).unwrap_or(false)
}

pub fn lease_contract_tools(settings: &Value) -> Vec<String> {
    string_list(lease_of(settings).get("tools").and_then(|tools| tools.get("contract")))
}

pub fn lease_mcp_servers(settings: &Value) -> Vec<String> {
    string_list(lease_of(settings).get("mcp").and_then(|mcp| mcp.get("servers")))
}

pub fn lease_mcp_auto(settings: &Value) -> Vec<String> {
    string_list(lease_of(settings).get("mcp").and_then(|mcp| mcp.get("auto")))
}

pub fn lease_profile(settings: &Value) -> Option<&str> {
    lease_of(settings).get("profile").and_then(Value::as_str)
}

/// 没声明时默认走严格档（读只给白名单）；显式写 standard 才放开。
/// Windows 还没有严格档后端，那里没声明就仍旧走标准档，不把回合打挂。
pub fn lease_strict(settings: &Value) -> bool {
    match lease_profile(settings) {
        Some("standard") => false,
        Some("strict") => true,
        _ => cfg!(target_os = "macos"),
    }
}

/// 这一回合允许的额外网站（模型主机之外）：只认主机名，不认 URL / 端口 / 通配。
/// 没有声明就是没有；产品在开工前把清单写进租约，运行中不再逐条询问。
pub fn lease_sites(settings: &Value) -> Vec<String> {
    const LIMIT: usize = 50;
    let mut sites: Vec<String> = lease_of(settings)
        .get("sites")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(|site| site.trim().trim_end_matches('.').to_ascii_lowercase())
                .filter(|site| !site.is_empty())
                .take(LIMIT)
                .collect()
        })
        .unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    sites.retain(|site| seen.insert(site.clone()));
    sites
}

fn sites_problem(sites: Option<&Value>) -> Option<String> {
    let Some(value) = sites else { return None };
    let Value::Array(items) = value else {
        return Some("租约的 sites 只能写主机名数组".to_string());
    };
    if items.len() > 50 {
        return Some("租约的 sites 至多 50 个主机名".to_string());
    }
    for item in items {
        let Some(site) = item.as_str() else {
            return Some("租约的 sites 只能写主机名".to_string());
        };
        let site = site.trim().trim_end_matches('.');
        let valid = !site.is_empty()
            && site.len() <= 253
            && site.contains('.')
            && site
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
        if !valid {
            return Some(format!("租约的 site 不是主机名：{site}"));
        }
    }
    None
}

/// 租约里基座认识的取值：写错就拒绝开局，不按默认值猜。
/// 缺省/空串是“没声明”，走默认；非空却认不出，说明调用方和基座说的不是一种话。
pub fn lease_problem(settings: &Value) -> Option<String> {
    let lease = lease_of(settings);
    enum_problem("租约的 network", lease.get("network"), &["proxy", "model", "none"])
        .or_else(|| enum_problem("租约的 profile", lease.get("profile"), &["standard", "strict"]))
        .or_else(|| enum_problem("租约的 approval", lease.get("approval"), &["ask", "auto"]))
        .or_else(|| {
            enum_problem(
                "租约的 work.copy",
                lease.get("work").and_then(|work| work.get("copy")),
                &["read-write", "read-only"],
            )
        })
        .or_else(|| tools_problem(lease.get("tools")))
        .or_else(|| sites_problem(lease.get("sites")))
        .or_else(|| match lease.get("denials") {
            None | Some(Value::Bool(_)) => None,
            Some(other) => Some(format!("租约的 denials 只能是 true / false，收到 {other}")),
        })
}

fn enum_problem(label: &str, value: Option<&Value>, allowed: &[&str]) -> Option<String> {
    let value = value.and_then(Value::as_str).unwrap_or("");
    (!value.is_empty() && !allowed.contains(&value))
        .then(|| format!("{label} 只能是 {}，收到 {value}", allowed.join(" / ")))
}

/// 工具名单是授权面：写法错了不能静默丢弃（等于少拦一个工具），要当场拒绝。
/// 只认 `native:<name>` 和 `mcp:<server>:<tool>` 两种选择器。
fn tools_problem(tools: Option<&Value>) -> Option<String> {
    let tools = tools?;
    for field in ["native", "deny", "contract"] {
        let Some(value) = tools.get(field) else {
            continue;
        };
        let list = match value {
            Value::String(one) => vec![one.as_str()],
            Value::Array(items) => {
                let mut list = Vec::new();
                for item in items {
                    match item.as_str() {
                        Some(one) => list.push(one),
                        None => return Some(format!("租约的 tools.{field} 只能写字符串")),
                    }
                }
                list
            }
            _ => return Some(format!("租约的 tools.{field} 只能是字符串或字符串数组")),
        };
        for selector in list {
            if selector.is_empty() {
                return Some(format!("租约的 tools.{field} 里有空字符串"));
            }
            if field == "deny" && !valid_selector(selector) {
                return Some(format!(
                    "租约的 tools.deny 只认 native:<name> / mcp:<server>:<tool>，收到 {selector}"
                ));
            }
        }
    }
    None
}

fn valid_selector(selector: &str) -> bool {
    if let Some(name) = selector.strip_prefix("native:") {
        return !name.is_empty();
    }
    if let Some(rest) = selector.strip_prefix("mcp:") {
        let (server, tool) = rest.split_once(':').unwrap_or(("", ""));
        return !server.is_empty() && !tool.is_empty();
    }
    false
}

/// 这一回合要盯的目录：产品在开跑前声明，基座只报这些目录里的 git 改动。
pub fn declared_watch(settings: &Value) -> Vec<String> {
    string_list(settings.get("watch"))
}

pub fn lease_network(settings: &Value) -> Option<&str> {
    lease_of(settings).get("network").and_then(Value::as_str)
}

pub fn lease_approval(settings: &Value) -> Option<&str> {
    lease_of(settings).get("approval").and_then(Value::as_str)
}

pub fn lease_limits(settings: &Value) -> (Option<u64>, Option<u64>) {
    let limits = lease_of(settings).get("limits");
    (
        limits.and_then(|value| value.get("fileBytes")).and_then(Value::as_u64),
        limits.and_then(|value| value.get("processes")).and_then(Value::as_u64),
    )
}

/// bot 设置里的显式原生工具授权；没声明就是没有授权，不按房型猜。
/// 不在这里维护工具名白名单：pi 升级多出新工具时，Lodge 声明就能用，基座不用改。
pub fn native_tools_of(settings: &Value) -> Vec<String> {
    let mut tools: Vec<String> = string_list(lease_of(settings).get("tools").and_then(|tools| tools.get("native")))
        .into_iter()
        .filter(|name| !name.trim().is_empty())
        .collect();
    tools.sort();
    tools.dedup();
    tools
}

/// 工作副本能不能写，只看租约里的 `work.copy`。
/// 不从工具名单推导：同一件事两个来源，改一处就会漏。缺声明按不可写（未知不等于允许）。
pub fn work_copy_writable(settings: &Value) -> bool {
    lease_of(settings)
        .get("work")
        .and_then(|work| work.get("copy"))
        .and_then(Value::as_str)
        == Some("read-write")
}

/// Lodge 的工具选择是 `native:<name>` / `mcp:<server>:<name>`；pi 认的是 `name` / `mcp__server__name`。
/// 只翻译 deny 清单：allow 清单是基座自己的工具面前提，不在这里二次解释。
pub fn exclude_tools_of(settings: &Value) -> Vec<String> {
    let deny = string_list(lease_of(settings).get("tools").and_then(|tools| tools.get("deny")));
    let mut tools: Vec<String> = deny
        .into_iter()
        .filter_map(|selector| {
            if let Some(name) = selector.strip_prefix("native:") {
                return Some(name.to_string());
            }
            let rest = selector.strip_prefix("mcp:")?;
            let (server, tool) = rest.split_once(':')?;
            Some(format!("mcp__{server}__{tool}"))
        })
        .collect();
    tools.sort();
    tools.dedup();
    tools
}

pub(crate) fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        Some(Value::String(one)) => vec![one.clone()],
        _ => Vec::new(),
    }
}

/// 回合终态。digest 与 turn.completed 都是它的投影，不是第二份真相。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnOutcome {
    Completed,
    /// 跑完了，但没有交回结果：租约要求闭环，回执里却没有任何提交。
    Incomplete,
    Stopped,
    Failed,
    Expired,
}

impl TurnOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Incomplete => "incomplete",
            Self::Stopped => "stopped",
            Self::Failed => "failed",
            Self::Expired => "expired",
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct TurnUsage {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    /// 这一回合实际发生的工具调用次数；digest 如实报它，诊断和界面不再自己猜。
    pub tool_calls: u64,
    /// 引擎自己报的模型（有就报）。它不是用量、不累加：房间拿它核对“写着的”和“实际跑的”。
    pub model: Option<String>,
}

impl TurnUsage {
    /// 一次回合可能有多条 assistant 消息（工具循环）；用量按消息累加。
    /// 工具次数由驱动自己记，不随消息重复累加。
    pub fn merge(&mut self, other: &TurnUsage) {
        self.input = self.input.saturating_add(other.input);
        self.output = self.output.saturating_add(other.output);
        self.cache_read = self.cache_read.saturating_add(other.cache_read);
        if self.model.is_none() {
            self.model = other.model.clone();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_missing_lease_means_deny() {
        let lease = Lease::from_settings(&json!({}));
        assert!(lease.read.is_empty());
        assert!(lease.write.is_empty());
        assert!(!lease.exec);
    }

    #[test]
    fn a_budget_falls_back_to_safe_defaults() {
        let fallback = budget_of(&json!({}));
        assert_eq!(fallback.tool_calls, DEFAULT_TOOL_CALLS);
        assert_eq!(fallback.max_ms, DEFAULT_MAX_MS);
        assert_eq!(fallback.idle_ms, DEFAULT_IDLE_MS);
        assert_eq!(fallback.tool_ms, DEFAULT_TOOL_MS);
        let declared = budget_of(&json!({ "lease": { "budget": { "toolCalls": 12, "maxMs": 5000, "idleMs": 90_000, "toolMs": 120_000 } } }));
        assert_eq!(declared.tool_calls, 12);
        assert_eq!(declared.max_ms, 5000);
        assert_eq!(declared.idle_ms, 90_000);
        assert_eq!(declared.tool_ms, 120_000);
        let nonsense = budget_of(&json!({ "lease": { "budget": { "toolCalls": 0, "maxMs": 10, "idleMs": 1 } } }));
        assert_eq!(nonsense.tool_calls, DEFAULT_TOOL_CALLS);
        assert_eq!(nonsense.max_ms, DEFAULT_MAX_MS);
        assert_eq!(nonsense.idle_ms, DEFAULT_IDLE_MS);
        assert_eq!(nonsense.tool_ms, DEFAULT_TOOL_MS);
    }

    #[test]
    fn the_round_sites_are_hostnames_only_and_bounded() {
        let sites = lease_sites(&json!({ "lease": { "sites": ["GitHub.com.", "registry.npmjs.org", "github.com", ""] } }));
        assert_eq!(sites, vec!["github.com".to_string(), "registry.npmjs.org".to_string()]);
        assert!(lease_sites(&json!({})).is_empty());
        // 主机名以外的东西一律拒绝开局：URL、端口、通配、空串。
        for bad in ["https://github.com", "github.com:443", "*.github.com", "localhost", ""] {
            assert!(
                lease_problem(&json!({ "lease": { "sites": [bad] } })).is_some(),
                "应当拒绝 {bad}"
            );
        }
        assert_eq!(lease_problem(&json!({ "lease": { "sites": ["github.com"] } })), None);
    }

    #[test]
    fn a_misspelled_lease_is_refused_instead_of_defaulted() {
        assert_eq!(lease_problem(&json!({})), None, "没声明就是没声明");
        assert_eq!(
            lease_problem(&json!({ "lease": {
                "network": "none", "profile": "strict", "approval": "ask",
                "work": { "copy": "read-write" },
                "tools": { "deny": ["mcp:agents:*", "native:bash"] },
            } })),
            None,
            "合法写法照旧通过"
        );
        assert!(lease_problem(&json!({ "lease": { "network": "prox" } })).unwrap().contains("network"));
        assert!(lease_problem(&json!({ "lease": { "profile": "tight" } })).unwrap().contains("profile"));
        assert!(lease_problem(&json!({ "lease": { "approval": "yes" } })).unwrap().contains("approval"));
        assert!(lease_problem(&json!({ "lease": { "work": { "copy": "write" } } })).unwrap().contains("work.copy"));
        // 选择器写法错了不能静默丢弃：那等于少拦一个工具。
        assert!(lease_problem(&json!({ "lease": { "tools": { "deny": ["plain_name"] } } })).is_some());
        assert!(lease_problem(&json!({ "lease": { "denials": "yes" } })).unwrap().contains("denials"));
        assert!(lease_problem(&json!({ "lease": { "tools": { "deny": ["mcp:agents"] } } })).is_some());
        assert!(lease_problem(&json!({ "lease": { "tools": { "native": [1] } } })).unwrap().contains("tools.native"));
    }

    #[test]
    fn work_copy_writability_is_declared_not_guessed_from_tools() {
        assert!(work_copy_writable(&json!({ "lease": { "work": { "copy": "read-write" } } })));
        assert!(!work_copy_writable(&json!({ "lease": { "work": { "copy": "read-only" } } })));
        assert!(!work_copy_writable(&json!({})), "没声明就是不可写");
        assert!(
            !work_copy_writable(&json!({ "lease": { "tools": { "native": ["bash", "write", "edit"] } } })),
            "工具名单不是写权限的声明"
        );
    }

    #[test]
    fn native_tools_come_from_the_declaration_without_a_hardcoded_list() {
        assert!(native_tools_of(&json!({})).is_empty(), "没声明就是没有工具");
        assert_eq!(
            native_tools_of(&json!({ "lease": { "tools": { "native": ["bash", "read", "rm", "read"] } } })),
            vec!["bash".to_string(), "read".to_string(), "rm".to_string()],
            "重复的丢掉；名字不靠基座白名单，pi 升级多出的工具声明就能用"
        );
    }

    #[test]
    fn denied_tools_are_translated_for_pi() {
        let settings = json!({
            "lease": { "tools": { "deny": ["mcp:agents:*", "mcp:probe:submit_verdict", "native:bash"] } }
        });
        assert_eq!(
            exclude_tools_of(&settings),
            vec![
                "bash".to_string(),
                "mcp__agents__*".to_string(),
                "mcp__probe__submit_verdict".to_string(),
            ]
        );
        assert!(exclude_tools_of(&json!({})).is_empty());
    }

    #[test]
    fn a_child_lease_cannot_widen_its_parent() {
        let parent = Lease {
            id: "p".into(),
            parent_id: None,
            read: vec!["/repo".into()],
            write: vec![],
            exec: false,
            network: vec![],
        };
        let mut child = parent.clone();
        child.id = "c".into();
        assert!(child.covers(&parent));
        child.exec = true;
        assert!(!child.covers(&parent));
        child.exec = false;
        child.read.push("/etc".into());
        assert!(!child.covers(&parent));
    }
}

#[cfg(test)]
mod strict_default_tests {
    use super::{lease_strict, DEFAULT_TOOL_MS};
    use serde_json::json;

    #[test]
    fn strict_reads_are_the_default_and_standard_is_explicit() {
        assert_eq!(lease_strict(&json!({})), cfg!(target_os = "macos"), "没声明时按平台默认");
        assert_eq!(lease_strict(&json!({ "lease": { "profile": "standard" } })), false);
        assert_eq!(lease_strict(&json!({ "lease": { "profile": "strict" } })), true);
        assert_eq!(DEFAULT_TOOL_MS, 120_000, "命令回音的默认值和同类产品取齐");
    }
}
