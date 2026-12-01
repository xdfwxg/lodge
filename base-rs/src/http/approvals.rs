//! 审批端点：引擎自己没有审批通道时，网关在转发外部工具前先来问这里。
//! 基座只负责把「要不要放行这一步」变成一张卡并等答案；什么算外部动作归上层。
//! 请求必须属于当前正在跑的回合（thread/bot/turn 三个 id 对照回合注册表），
//! 所以它不能变成任意进程都能开卡的入口。

use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{fail, internal, ApiError};
use crate::drivers::{ask_card, prepare_ask, AskTarget};
use crate::state::App;

const TOOL_LIMIT: usize = 240;
const HOST_LIMIT: usize = 253;
const DETAIL_LIMIT: usize = 8_000;

#[derive(Deserialize)]
pub struct AskBody {
    #[serde(rename = "threadId")]
    thread_id: String,
    #[serde(rename = "botId")]
    bot_id: String,
    #[serde(rename = "turnId")]
    turn_id: String,
    tool: String,
    #[serde(default)]
    detail: String,
    /// 出口审批：这条连接要去哪里（工具/网关的卡不带这两个字段）。
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    port: Option<u16>,
}

pub async fn ask(
    State(app): State<Arc<App>>,
    Json(body): Json<AskBody>,
) -> Result<Json<Value>, ApiError> {
    ask_for(app, body, crate::approval::WAIT).await
}

/// 这一回合还能等多久：审批的等待不能比回合本身活得久。
/// 没记录（不是正在跑的回合）就按人的窗口；剩下不到半秒也要给端点一次回话的机会。
fn wait_for_turn(app: &App, turn_id: &str, wait: Duration) -> Duration {
    match app.turns.remaining_ms(turn_id) {
        Some(remaining) => Duration::from_millis(remaining.min(wait.as_millis() as u64).max(500)),
        None => wait,
    }
}

/// 发卡并等一个答复：allow 才放行，deny / 超时 / 回合已经不在都按拒绝。
pub(crate) async fn ask_for(
    app: Arc<App>,
    body: AskBody,
    wait: Duration,
) -> Result<Json<Value>, ApiError> {
    let thread_id = body.thread_id.trim().to_string();
    let bot_id = body.bot_id.trim().to_string();
    let turn_id = body.turn_id.trim().to_string();
    let tool: String = body.tool.trim().chars().take(TOOL_LIMIT).collect();
    if thread_id.is_empty() || bot_id.is_empty() || turn_id.is_empty() || tool.is_empty() {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "审批请求缺少线程、成员、回合或工具",
        ));
    }
    if !app.turns.owns_turn(&thread_id, &bot_id, &turn_id) {
        return Err(fail(StatusCode::CONFLICT, "这一回合已经不在等回答了"));
    }
    let host: Option<String> = body
        .host
        .as_deref()
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .map(|host| host.chars().take(HOST_LIMIT).collect());
    let port = body.port.filter(|port| *port > 0);
    let detail: String = match (&host, port) {
        (Some(host), Some(port)) => format!("{host}:{port}"),
        _ => body.detail.chars().take(DETAIL_LIMIT).collect(),
    };
    let text = match (&host, port) {
        (Some(host), Some(port)) => format!("允许连接 {host}:{port} 吗？"),
        _ => format!("允许 {tool} 吗？"),
    };
    let request_id = uuid::Uuid::new_v4().to_string();
    let rx = prepare_ask(&app, &request_id, &turn_id);
    // 等待有上界：回合结束前必须回话，不能拿人的十分钟窗口越过回合的墙上预算。
    let wait = wait_for_turn(&app, &turn_id, wait);
    // 请求被中断（网关断开、基座收摊）时也要把这个等待者摘掉，不能留一张没人回答的卡。
    struct Cleanup<'a> {
        app: &'a App,
        request_id: &'a str,
    }
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            self.app.turns.drop_card(self.request_id);
        }
    }
    let _cleanup = Cleanup { app: &app, request_id: &request_id };
    let asked = ask_card(
        &app,
        AskTarget {
            thread_id: &thread_id,
            bot_id: &bot_id,
            turn_id: &turn_id,
            lease_id: None,
        },
        &request_id,
        &tool,
        &text,
        &detail,
        &[],
        host.as_deref().zip(port),
    );
    if !asked {
        app.turns.drop_card(&request_id);
        return Err(internal("审批卡没能保存"));
    }
    // 只有明确的 deny 才算拒绝；答「allow」或写了一句回答（answer）都按放行处理，
    // 和 pi / ACP 的既有语义一致。没人回答、回合结束、超时一律拒绝。
    let allowed = match tokio::time::timeout(wait, rx).await {
        Ok(Ok(decision)) => decision.behavior != "deny",
        _ => false,
    };
    Ok(Json(json!({
        "behavior": if allowed { "allow" } else { "deny" },
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::selfcheck::SelfCheck;
    use crate::store::Store;
    use crate::turns::{CancelToken, Decision, TurnHandle};

    fn app() -> Arc<App> {
        let path = std::env::temp_dir().join(format!("lodge-approvals-{}.db", uuid::Uuid::new_v4()));
        let store = Store::open(&path).expect("store");
        App::new(
            store,
            true,
            None,
            None,
            SelfCheck::default(),
            0,
            Arc::new(crate::turns::TurnRegistry::default()),
        )
    }

    fn running(app: &App) {
        assert!(app.turns.try_register(
            "thread-1",
            TurnHandle {
                thread_id: "thread-1".into(),
                bot_id: "bot-1".into(),
                turn_id: "turn-1".into(),
                cancel: CancelToken::new(),
            },
        ));
    }

    fn body(tool: &str) -> AskBody {
        AskBody {
            thread_id: "thread-1".into(),
            bot_id: "bot-1".into(),
            turn_id: "turn-1".into(),
            tool: tool.into(),
            detail: "{}".into(),
            host: None,
            port: None,
        }
    }

    #[tokio::test]
    async fn a_running_turn_gets_a_card_and_the_answer_comes_back() {
        let app = app();
        running(&app);
        let receiver = app.events.subscribe();
        let handle = {
            let app = app.clone();
            tokio::spawn(async move { ask_for(app, body("mcp__probe__ping"), crate::approval::WAIT).await })
        };
        let id = {
            let mut receiver = receiver;
            loop {
                let (_, frame) = receiver.recv().await.expect("event");
                let message = &frame["message"];
                if message.get("kind").and_then(Value::as_str) == Some("question") {
                    break message["card"]["requestId"].as_str().unwrap().to_string();
                }
            }
        };
        assert!(app.turns.answer(
            &id,
            Decision { behavior: "allow".into(), message: None }
        ));
        let answer = handle.await.expect("join").expect("answer");
        assert_eq!(answer.0["behavior"], "allow");
        // 卡属于发请求的那个回合；回答的人通过 /api/threads/:thread/respond 取走它。
        let card = app.store.take_card(&id).expect("card read").expect("the card is recorded");
        assert_eq!(card.thread_id, "thread-1");
        assert_eq!(card.tool, "mcp__probe__ping");
    }

    #[tokio::test]
    async fn a_deny_comes_back_as_deny() {
        let app = app();
        running(&app);
        let mut receiver = app.events.subscribe();
        let handle = {
            let app = app.clone();
            tokio::spawn(async move { ask_for(app, body("mcp__probe__ping"), crate::approval::WAIT).await })
        };
        let id = loop {
            let (_, frame) = receiver.recv().await.expect("event");
            if frame["message"]["kind"] == "question" {
                break frame["message"]["card"]["requestId"].as_str().unwrap().to_string();
            }
        };
        assert!(app.turns.answer(
            &id,
            Decision { behavior: "deny".into(), message: None }
        ));
        let answer = handle.await.expect("join").expect("answer");
        assert_eq!(answer.0["behavior"], "deny");
    }

    #[tokio::test]
    async fn an_egress_card_carries_the_host_and_port() {
        let app = app();
        running(&app);
        let mut receiver = app.events.subscribe();
        let handle = {
            let app = app.clone();
            tokio::spawn(async move {
                let mut ask = body("egress");
                ask.host = Some("example.com".into());
                ask.port = Some(443);
                ask_for(app, ask, crate::approval::WAIT).await
            })
        };
        let (id, message) = loop {
            let (_, frame) = receiver.recv().await.expect("event");
            let message = &frame["message"];
            if message["kind"] == "question" {
                break (
                    message["card"]["requestId"].as_str().unwrap().to_string(),
                    message.clone(),
                );
            }
        };
        assert_eq!(message["card"]["tool"], "egress");
        assert_eq!(message["card"]["host"], "example.com");
        assert_eq!(message["card"]["port"], 443);
        assert_eq!(message["text"], "允许连接 example.com:443 吗？");
        assert!(app.turns.answer(
            &id,
            Decision { behavior: "allow".into(), message: None }
        ));
        let answer = handle.await.expect("join").expect("answer");
        assert_eq!(answer.0["behavior"], "allow");
    }

    #[tokio::test]
    async fn an_approval_wait_is_bounded_by_the_turn_deadline() {
        let app = app();
        running(&app);
        // 回合只剩 120ms：等答案不能拿人的十分钟窗口越过它。
        app.turns.record_deadline("turn-1", crate::store::now().max(0) as u64 + 120);
        let started = std::time::Instant::now();
        let answer = ask_for(app.clone(), body("mcp__probe__ping"), crate::approval::WAIT)
            .await
            .expect("answer");
        assert_eq!(answer.0["behavior"], "deny");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "waited {:?}",
            started.elapsed()
        );
    }

    #[tokio::test]
    async fn a_turn_that_ends_wakes_a_pending_approval_at_once() {
        let app = app();
        running(&app);
        let mut receiver = app.events.subscribe();
        let handle = {
            let app = app.clone();
            tokio::spawn(async move { ask_for(app, body("mcp__probe__ping"), crate::approval::WAIT).await })
        };
        // 等卡真的发出来，再让回合结束。
        loop {
            let (_, frame) = receiver.recv().await.expect("event");
            if frame["message"]["kind"] == "question" {
                break;
            }
        }
        let started = std::time::Instant::now();
        assert!(app.turns.claim("thread-1", "turn-1"));
        let answer = handle.await.expect("join").expect("answer");
        assert_eq!(answer.0["behavior"], "deny");
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "the pending card was not woken: {:?}",
            started.elapsed()
        );
    }

    #[tokio::test]
    async fn a_turn_that_is_not_running_cannot_open_a_card() {
        let app = app();
        let result = ask_for(app.clone(), body("mcp__probe__ping"), crate::approval::WAIT).await;
        let error = match result {
            Ok(_) => panic!("a stale turn must not get a card"),
            Err(error) => error,
        };
        assert_eq!(error.0, StatusCode::CONFLICT);
        assert!(app.store.take_card("anything").expect("card read").is_none());
    }

    #[tokio::test]
    async fn no_answer_becomes_deny_and_the_card_is_dropped() {
        let app = app();
        running(&app);
        let answer = ask_for(app.clone(), body("mcp__probe__ping"), Duration::from_millis(20))
            .await
            .expect("answer");
        assert_eq!(answer.0["behavior"], "deny");
    }
}
