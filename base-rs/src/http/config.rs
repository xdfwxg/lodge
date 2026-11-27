//! health / instances / config。instances 由发现器实时给出，不写死模型清单。

use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use serde_json::{json, Value};

use crate::state::App;

pub async fn health(State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "version": "0.2.0-slice",
        "storage": if app.store.degraded() { "degraded" } else { "ok" },
        "box": crate::sandbox::state(),
        // 房间能选哪些上网方式：旧基座没有这一项，房间就不能设“只连模型”。
        "network_modes": ["proxy", "model", "none"],
        "egress": if app.egress.is_some() { "proxy" } else { "off" },
        // 自检结果：ok=false 时新回合会被拒绝，原因在 problems 里。
        "self_check": app.self_check.to_json(),
        "egress_blocked": app
            .egress
            .as_ref()
            .map(|proxy| proxy.blocked.load(std::sync::atomic::Ordering::Relaxed))
            .unwrap_or(0),
    }))
}

pub async fn instances(State(app): State<Arc<App>>) -> Json<Value> {
    let mut list = Vec::new();
    if app.fake {
        list.push(fake_instance());
    }
    for discovered in crate::discovery::list(&app.store) {
        list.push(discovered.to_instance());
    }
    Json(json!({ "instances": list }))
}

/// 按需检查：只在该问的时候跑用户的程序（建房、换身体、用户点检查）。
/// `kinds` 为空表示检查全部；结果同时返回并落盘，下一次列表直接读。
pub async fn probe(
    State(app): State<Arc<App>>,
    body: Option<Json<Value>>,
) -> Json<Value> {
    let kinds: Vec<String> = body
        .as_ref()
        .and_then(|Json(value)| value.get("kinds"))
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    let mut list = Vec::new();
    for discovered in crate::discovery::probe(&app.store, &kinds).await {
        list.push(discovered.to_instance());
    }
    if app.fake {
        list.insert(0, fake_instance());
    }
    Json(json!({ "instances": list }))
}

fn fake_instance() -> Value {
    json!({
        "instanceId": "fake",
        "driverKind": "fake",
        "displayName": "Fake",
        "snapshot": { "state": "available" },
        "models": {
            "default": "fake/echo",
            "options": [{ "id": "fake/echo", "label": "Echo" }]
        },
        "capabilities": { "approvalReview": true, "streaming": true }
    })
}

pub async fn get_config() -> Json<Value> {
    Json(json!({ "version": 1, "features": { "skillsLibrary": true } }))
}

/// 功能只有打开这一种状态；客户端按老习惯写一次 features 不算错。
pub async fn patch_config() -> Json<Value> {
    Json(json!({ "ok": true, "features": { "skillsLibrary": true } }))
}
