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
    serde_json::from_str(&text).ok()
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

/// 事实里的后端名；没有报告时用当前编译/开关选中的后端。
pub fn backend() -> String {
    load()
        .and_then(|report| {
            report
                .get("backend")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| crate::sandbox::backend().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
