//! 沙箱能力事实：由基准算出的三态报告，落盘后由运行时只读。
//!
//! 报告不是手写的：`base-rs/sandbox-capability.mjs` 从探针结果算，
//! `npm run sandbox:capabilities` 写文件；基座只通过 `LODGE_CAPABILITY_FILE` 读它。
//! 没有文件就返回空——不猜、不把“没测过”当成 granted。

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub fn load() -> Option<Value> {
    let path = std::env::var("LODGE_CAPABILITY_FILE")
        .ok()
        .filter(|path| !path.is_empty())?;
    let text = std::fs::read_to_string(path).ok()?;
    fresh(serde_json::from_str(&text).ok()?)
}

/// 报告必须是**这台机器的这个后端**跑出来的：换了后端或换了机器，旧报告就不再是事实。
/// 宁可当“没检查过”，也不拿别的后端的结果冒充这一回合的保证。
fn fresh(report: Value) -> Option<Value> {
    let reported = report.get("backend").and_then(Value::as_str);
    (reported == Some(crate::sandbox::backend())).then_some(report)
}

/// 某个档位的缺口清单；没有报告或没有这个档位都返回空数组。
pub fn gaps_in(report: &Value, profile: &str) -> Value {
    report
        .get("profiles")
        .and_then(|profiles| profiles.get(profile))
        .and_then(|value| value.get("gaps"))
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()))
}

pub fn gaps(profile: &str) -> Value {
    match load() {
        Some(report) => gaps_in(&report, profile),
        None => Value::Array(Vec::new()),
    }
}

/// 复现包要的探针事实：报告的问与答都在这儿，只有一份。
/// 结果本体（gaps）按档位另取；这里给版本、内容哈希和“检查过没有”。
pub fn facts() -> Value {
    match load() {
        Some(report) => facts_of(&report),
        None => json!({ "checked": false }),
    }
}

fn facts_of(report: &Value) -> Value {
    let bytes = serde_json::to_vec(report).unwrap_or_default();
    json!({
        "checked": true,
        "schema": report.get("schema").cloned().unwrap_or(Value::Null),
        "version": report.get("version").cloned().unwrap_or(Value::Null),
        "hash": format!("{:x}", Sha256::digest(bytes)),
        "at": report.get("at").cloned().unwrap_or(Value::Null),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_report_from_another_backend_is_not_a_fact() {
        let mine = crate::sandbox::backend();
        let other = format!("not-{mine}");
        assert!(fresh(json!({ "backend": mine, "profiles": {} })).is_some());
        assert!(fresh(json!({ "backend": other, "profiles": {} })).is_none());
        assert!(fresh(json!({ "profiles": {} })).is_none(), "没有后端名的报告不认");
    }

    #[test]
    fn the_probe_facts_hash_what_was_actually_measured() {
        let report = json!({ "schema": 1, "version": 3, "backend": "seatbelt", "at": 7, "profiles": {} });
        let facts = facts_of(&report);
        assert_eq!(facts["checked"], true);
        assert_eq!(facts["schema"], 1);
        assert_eq!(facts["version"], 3);
        let hash = facts["hash"].as_str().unwrap().to_string();
        assert_eq!(hash.len(), 64, "sha256 十六进制");
        assert_ne!(hash, facts_of(&json!({ "schema": 1, "version": 4, "at": 7, "profiles": {} }))["hash"].as_str().unwrap());
    }

    #[test]
    fn gaps_only_come_from_the_matching_profile() {
        let report = json!({
            "backend": "seatbelt",
            "profiles": {
                "standard": { "gaps": [] },
                "strict": { "gaps": [{ "id": "strict-read-isolation", "state": "unsupported" }] },
            }
        });
        assert_eq!(gaps_in(&report, "standard"), json!([]));
        assert_eq!(gaps_in(&report, "strict").as_array().unwrap().len(), 1);
        assert_eq!(gaps_in(&report, "missing"), json!([]));
    }
}
