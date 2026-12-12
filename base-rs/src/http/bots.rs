//! bots：成员身体。基座只存执行配置，不认识成员在房间里的角色。

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{fail, internal, ApiError};
use crate::state::App;
use crate::store::now;
use crate::turns::settle_forced;

/// 上层只说引擎（实例 id）：模型由基座从这台引擎自己的画像里补。
/// 模型是基座的内部事实，不要求上层知道、也不让它传。
fn engine_selection(store: &crate::store::Store, engine: &str) -> Value {
    let model = crate::discovery::list(store)
        .into_iter()
        .find(|item| item.kind == engine)
        .map(|item| item.to_instance())
        .and_then(|instance| instance.get("models").cloned())
        .and_then(|models| models.get("default").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    json!({ "instanceId": engine, "model": model })
}

/// 上层只写 engine：请求里带 modelSelection 说明调用方还在替引擎决定模型，当场拒绝。
/// 存储形状仍是 modelSelection，但那是基座自己的内部事实，不是入口。
fn reject_model_selection(body: &Value) -> Result<(), ApiError> {
    if body.get("modelSelection").is_some() {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "成员只收 engine：模型由基座按这台引擎的画像补，不要在请求里写 modelSelection",
        ));
    }
    Ok(())
}

/// create/patch 都走这里：`engine` 是上层唯一要写的字段，模型由基座补进 modelSelection。
fn apply_engine(body: &mut Value, store: &crate::store::Store) {
    let engine = body
        .get("engine")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if let Some(object) = body.as_object_mut() {
        // engine 不落库：存储形状仍是 modelSelection（实例 + 这台实例的默认模型）。
        object.remove("engine");
        if !engine.is_empty() {
            object.insert("modelSelection".to_string(), engine_selection(store, &engine));
        }
    }
}

/// 上行只看引擎：bot 的响应把内部的 modelSelection 换成一个 engine 字段。
fn public_bot(bot: &Value) -> Value {
    let mut out = bot.clone();
    let engine = bot
        .get("modelSelection")
        .and_then(|selection| selection.get("instanceId"))
        .and_then(Value::as_str)
        .map(str::to_string);
    if let Some(object) = out.as_object_mut() {
        object.remove("modelSelection");
    }
    if let Some(engine) = engine {
        out["engine"] = json!(engine);
    }
    out
}

pub async fn list(State(app): State<Arc<App>>) -> Result<Json<Value>, ApiError> {
    let bots = app.store.bots().map_err(internal)?;
    let groups = app.store.groups().map_err(internal)?;
    // 技能分配写在单独的账本里；读回时投影到成员上，写入才有可核对的结果。
    // 派生字段不落库：PATCH 再写它也不会改变分配。
    let bots: Vec<Value> = bots
        .into_iter()
        .map(|mut bot| {
            if let Some(id) = bot.get("id").and_then(Value::as_str).map(str::to_string) {
                if let Ok(skills) = app.store.bot_skills(&id) {
                    bot["assignedSkills"] = json!(skills);
                }
            }
            public_bot(&bot)
        })
        .collect();
    Ok(Json(json!({ "bots": bots, "groups": groups })))
}

pub async fn create(
    State(app): State<Arc<App>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    reject_model_selection(&body)?;
    let mut bot = body;
    apply_engine(&mut bot, &app.store);
    if bot.get("id").and_then(Value::as_str).is_none() {
        bot["id"] = json!(Uuid::new_v4().to_string());
    }
    if bot.get("threadId").and_then(Value::as_str).is_none() {
        bot["threadId"] = json!(Uuid::new_v4().to_string());
    }
    if bot.get("name").and_then(Value::as_str).is_none() {
        bot["name"] = json!("member");
    }
    bot["createdAt"] = json!(now());
    app.store.upsert_bot(&bot).map_err(internal)?;
    Ok(Json(json!({ "bot": public_bot(&bot) })))
}

pub async fn patch(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    reject_model_selection(&body)?;
    let Some(mut bot) = app.store.bot(&id).map_err(internal)? else {
        return Err(fail(StatusCode::NOT_FOUND, "没有这个成员"));
    };
    let mut patch = body;
    apply_engine(&mut patch, &app.store);
    merge(&mut bot, &patch);
    app.store.upsert_bot(&bot).map_err(internal)?;
    Ok(Json(json!({ "bot": public_bot(&bot) })))
}

pub async fn delete(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    eprintln!("[base-delete] bot {id}");
    delete_locked(&app, &id)?;
    Ok(Json(json!({ "ok": true })))
}

fn delete_locked(app: &App, id: &str) -> Result<(), ApiError> {
    let _lifecycle = app
        .lifecycle
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(handle) = app.turns.cancel_bot(id) {
        settle_forced(
            &app.store,
            &app.events,
            &app.turns,
            &handle.thread_id,
            &handle.bot_id,
            &handle.turn_id,
            crate::model::TurnOutcome::Stopped,
            "成员已删除",
            &crate::model::TurnUsage::default(),
        );
    }
    app.store.delete_bot(id).map_err(internal)?;
    // 引擎家目录里有拷进去的登录配置：库里的 bot 没了，这份也要没了。
    let home = app.store.dir().join("engines").join(&id);
    if home.exists() {
        if let Err(error) = std::fs::remove_dir_all(&home) {
            eprintln!("lodge-base-slice: 引擎家目录没删掉 {}: {error}", home.display());
        }
    }
    Ok(())
}

/// 技能分配是 bot 的数据；库里没有的名字直接拒绝，不写一份假的回执。
pub async fn set_skills(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    if app.store.bot(&id).map_err(internal)?.is_none() {
        return Err(fail(StatusCode::NOT_FOUND, "没有这个成员"));
    }
    let Some(list) = body.get("skills").and_then(Value::as_array) else {
        return Err(fail(StatusCode::BAD_REQUEST, "skills 要是名字数组"));
    };
    let mut skills = Vec::new();
    for item in list {
        let Some(name) = item.as_str().filter(|name| !name.trim().is_empty()) else {
            return Err(fail(StatusCode::BAD_REQUEST, "技能名不能为空"));
        };
        if app.store.skill(name).map_err(internal)?.is_none() {
            return Err(fail(StatusCode::NOT_FOUND, &format!("技能库里没有 {name}")));
        }
        skills.push(name.to_string());
    }
    app.store.set_bot_skills(&id, &skills).map_err(internal)?;
    Ok(Json(json!({ "assignedSkills": skills })))
}

/// 叫停一回合。默认是外部停下；带 `{"outcome":"incomplete"}` 时按“没交回结果”收口——
/// 平台用它把跑得太久的回合收成一次补交，而不是记成失败。
pub async fn interrupt(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Json<Value> {
    let outcome = match body
        .as_ref()
        .and_then(|Json(value)| value.get("outcome"))
        .and_then(Value::as_str)
    {
        Some("incomplete") => crate::model::TurnOutcome::Incomplete,
        _ => crate::model::TurnOutcome::Stopped,
    };
    if let Some(handle) = app.turns.cancel_bot(&id) {
        settle_forced(
            &app.store,
            &app.events,
            &app.turns,
            &handle.thread_id,
            &handle.bot_id,
            &handle.turn_id,
            outcome,
            if outcome == crate::model::TurnOutcome::Incomplete { "" } else { "已停下" },
            &crate::model::TurnUsage::default(),
        );
    }
    Json(json!({ "ok": true }))
}

/// 只有身份和模型选择是 bot 的顶层字段；其余（soul、approvalMode、mcpServers、
/// nativeTools、budget、network…）都属于 `settings`。PATCH 必须落进 settings，
/// 否则服务读到的还是创建时那一份，策略更新是空操作。
fn merge(target: &mut Value, patch: &Value) {
    let Some(patch) = patch.as_object() else {
        return;
    };
    let Some(target) = target.as_object_mut() else {
        return;
    };
    let mut top: Vec<(String, Value)> = Vec::new();
    {
        let settings = target.entry("settings").or_insert_with(|| json!({}));
        if !settings.is_object() {
            *settings = json!({});
        }
        let settings = settings.as_object_mut().expect("settings is an object");
        for (key, value) in patch {
            // 身份不能被 patch 改走；id/threadId 只由创建时决定。
            if key == "id" || key == "threadId" {
                continue;
            }
            if key == "settings" {
                if let Some(value) = value.as_object() {
                    for (inner, inner_value) in value {
                        settings.insert(inner.clone(), inner_value.clone());
                    }
                }
                continue;
            }
            if key == "name" || key == "modelSelection" {
                top.push((key.clone(), value.clone()));
                continue;
            }
            settings.insert(key.clone(), value.clone());
        }
    }
    for (key, value) in top {
        target.insert(key, value);
    }
}

#[cfg(test)]
mod tests {
    use super::{apply_engine, merge, reject_model_selection};
    use serde_json::json;

    #[test]
    fn a_request_that_still_names_a_model_is_refused() {
        // 入口只收引擎：modelSelection 是基座的内部存储形状，不是上层能写的字段。
        let error = reject_model_selection(&json!({ "name": "甲", "modelSelection": { "instanceId": "pi", "model": "m" } }))
            .expect_err("must refuse");
        assert_eq!(error.0, axum::http::StatusCode::BAD_REQUEST);
        assert!(error.1["error"].as_str().unwrap_or("").contains("engine"));
        assert!(reject_model_selection(&json!({ "name": "甲", "engine": "pi" })).is_ok());
    }

    #[test]
    fn engine_is_the_only_field_the_upper_layer_writes() {
        // 上层只说引擎：基座把 engine 换成 modelSelection（引擎 + 这台引擎的默认模型）。
        let path = std::env::temp_dir().join(format!("lodge-bots-{}.db", uuid::Uuid::new_v4()));
        let store = crate::store::Store::open(&path).expect("store");
        let mut body = json!({ "name": "甲", "engine": "pi" });
        apply_engine(&mut body, &store);
        assert_eq!(body.get("engine"), None, "engine 不落库");
        assert_eq!(body["modelSelection"]["instanceId"], "pi");
        // 模型由基座按这台引擎自己的画像补；这台机器有 pi 画像时它会是非空默认值。
        assert!(body["modelSelection"].get("model").is_some());
    }

    #[test]
    fn a_patch_lands_in_settings_and_keeps_the_identity() {
        let mut bot = json!({
            "id": "bot-1",
            "threadId": "t-1",
            "name": "执行",
            "modelSelection": { "instanceId": "pi", "model": "m" },
            "settings": { "soul": "旧", "approvalMode": "ask" }
        });
        merge(&mut bot, &json!({
            "id": "hijack",
            "name": "新名字",
            "soul": "新",
            "approvalMode": "auto",
            "mcpServers": ["desktop"],
            "autoMcpServers": ["desktop"]
        }));
        assert_eq!(bot["id"], "bot-1");
        assert_eq!(bot["name"], "新名字");
        assert_eq!(bot["settings"]["soul"], "新");
        assert_eq!(bot["settings"]["approvalMode"], "auto");
        assert_eq!(bot["settings"]["mcpServers"][0], "desktop");
        assert_eq!(bot["settings"]["autoMcpServers"][0], "desktop");
        assert!(bot.get("soul").is_none(), "settings do not leak to the top level");
    }
}
