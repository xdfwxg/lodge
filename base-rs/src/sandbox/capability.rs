//! 沙箱能力事实：由基准算出的三态报告，落盘后由运行时只读。
//!
//! 报告不是手写的：`base-rs/sandbox-capability.mjs` 从探针结果算，
//! `npm run sandbox:capabilities` 写文件；基座只通过 `LODGE_CAPABILITY_FILE` 读它。
//! 没有文件就返回空——不猜、不把“没测过”当成 granted。

use serde_json::Value;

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

/// 事实里的后端名：永远是这一回合实际用的后端，不从报告里抄。
/// （报告和运行后端不一致时 `load` 已经把它当不存在了。）
pub fn backend() -> String {
    crate::sandbox::backend().to_string()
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
    fn gaps_only_come_from_the_matching_profile() {
        let report = json!({
            "backend": "mxc",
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
