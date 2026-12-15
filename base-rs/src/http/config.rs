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
        // 基座自带的专业渲染能力：SVG → PNG，尺寸/倍率/背景/裁剪都在工具参数里。
        "render": crate::render::capability(),
        "egress": if app.egress.is_some() { "proxy" } else { "off" },
        // 沙箱能力三态：由基准算出、落盘；没有报告（或报告来自别的后端）就是 null，不猜。
        "sandbox_backend": crate::sandbox::backend(),
        // 这台平台默认的沙箱档位（macOS strict，Windows standard）：租约不写 profile 时按它走。
        "sandbox_profile": crate::sandbox::default_profile(),
        "sandbox_capabilities": crate::sandbox::capability::load(),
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
        list.push(discovered.to_public_instance());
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
        list.push(discovered.to_public_instance());
    }
    if app.fake {
        list.insert(0, fake_instance());
    }
    Json(json!({ "instances": list }))
}

/// 自动注册：扫到一台还没接的 Agent，跑一次冒烟回合，把画像写进用户目录。
/// 图片能力检查：让这台引擎真的看一张已知颜色的图，结果写回它的能力事实。
/// 只在用户明确检查时跑，不混进普通发现列表。
pub async fn vision(
    State(app): State<Arc<App>>,
    body: Option<Json<Value>>,
) -> Json<Value> {
    let kind = body
        .as_ref()
        .and_then(|Json(value)| value.get("kind"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if kind.is_empty() {
        return Json(json!({ "error": "说一句要检查哪台引擎" }));
    }
    match crate::discovery::vision(&app.store, &kind).await {
        Ok(instance) => Json(json!({ "instance": instance })),
        Err(error) => Json(json!({ "error": error })),
    }
}

pub async fn register(
    State(app): State<Arc<App>>,
    body: Option<Json<Value>>,
) -> Json<Value> {
    let id = body
        .as_ref()
        .and_then(|Json(value)| value.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let path = body
        .as_ref()
        .and_then(|Json(value)| value.get("path"))
        .and_then(Value::as_str)
        .map(str::to_string);
    if id.is_empty() && path.is_none() {
        return Json(json!({ "error": "说一句要注册哪台 Agent（id 或 path）" }));
    }
    let id = if id.is_empty() { "custom".to_string() } else { id };
    match crate::registration::register(&app.store, &id, path.as_deref()).await {
        Ok(done) => Json(json!({ "instance": done.instance })),
        Err(error) => Json(json!({ "error": error })),
    }
}

fn fake_instance() -> Value {
    json!({
        "instanceId": "fake",
        "driverKind": "fake",
        "displayName": "Fake",
        "snapshot": { "state": "available" },
        "capabilities": { "approvalReview": true, "images": false }
    })
}

pub async fn get_config() -> Json<Value> {
    Json(json!({ "version": 1, "features": { "skillsLibrary": true } }))
}

/// 功能只有打开这一种状态；客户端按老习惯写一次 features 不算错。
pub async fn patch_config() -> Json<Value> {
    Json(json!({ "ok": true, "features": { "skillsLibrary": true } }))
}
