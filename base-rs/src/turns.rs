//! 回合状态机：一次只有一个终态；digest 与 turn.completed 都是它的投影。
//! 取消按线程隔离；卡只属于产生它的回合。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;
use tokio::sync::oneshot;

use crate::events::{group_frame, message_frame, runtime_frame, EventBus};
use crate::model::{TurnOutcome, TurnUsage};
use crate::store::{now, Store};

pub struct CancelToken {
    cancelled: AtomicBool,
    /// 回合已经结束（正常收尾或被停下）。看门狗只认这一位，不再一直数进程。
    finished: AtomicBool,
    pid: Mutex<Option<u32>>,
    notify: tokio::sync::Notify,
}

impl CancelToken {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            cancelled: AtomicBool::new(false),
            finished: AtomicBool::new(false),
            pid: Mutex::new(None),
            notify: tokio::sync::Notify::new(),
        })
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// 回合结束：正常收尾和取消都会置位。看门狗与其它影子任务据此退出。
    pub fn is_finished(&self) -> bool {
        self.finished.load(Ordering::SeqCst)
    }

    pub fn finish(&self) {
        self.finished.store(true, Ordering::SeqCst);
    }

    pub fn set_pid(&self, pid: u32) {
        if let Ok(mut slot) = self.pid.lock() {
            *slot = Some(pid);
        }
        if self.is_cancelled() {
            self.kill();
        }
    }

    /// 先 TERM 整个进程组，再 KILL；驱动子进程不留孤儿。
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.finish();
        self.notify.notify_waiters();
        self.kill();
    }

    /// 回合正常收尾：只 TERM 进程组并标记结束；不标记取消。
    /// 不置 finished 的话看门狗永远不停——真机上一个 pi 回合漏一个，一天下来几百个 `ps`。
    pub fn stop(&self) {
        self.finish();
        let pid = self.pid.lock().ok().and_then(|slot| *slot);
        if let Some(pid) = pid {
            stop_tree(pid);
        }
    }

    pub async fn wait_cancelled(&self) {
        if self.is_cancelled() {
            return;
        }
        self.notify.notified().await;
    }

    fn kill(&self) {
        let pid = self.pid.lock().ok().and_then(|slot| *slot);
        if let Some(pid) = pid {
            stop_tree(pid);
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                kill_tree(pid);
            });
        }
    }
}

#[cfg(unix)]
fn stop_tree(pid: u32) {
    crate::sandbox::signal_tree(pid, libc::SIGTERM);
}

#[cfg(unix)]
fn kill_tree(pid: u32) {
    crate::sandbox::signal_tree(pid, libc::SIGKILL);
}

#[cfg(windows)]
fn stop_tree(pid: u32) {
    // Windows 没有进程组信号；直接按进程树收掉，Job Object 会在句柄关闭时兜底。
    crate::platform::terminate_tree(pid);
}

#[cfg(windows)]
fn kill_tree(pid: u32) {
    crate::platform::terminate_tree(pid);
}


#[derive(Clone)]
pub struct TurnHandle {
    pub thread_id: String,
    pub bot_id: String,
    pub turn_id: String,
    pub cancel: Arc<CancelToken>,
}

#[derive(Clone, Debug)]
pub struct Decision {
    pub behavior: String,
    pub message: Option<String>,
}

/// 判定提交的入参上限：回执随终态进事件，必须有界；超了就截断并标明。
const SUBMISSION_INPUT_LIMIT: usize = 256 * 1024;

/// 引擎自己输出的尾部：只留最近几行，脱敏后随终态进 digest。
/// 引擎挂住时，回执里能直接看到它最后说了什么、卡在哪种行上。
/// 一回合的活体事实：模型请求、工具、最后输出、预算。
/// 监督面只读这份事实，不靠“读到最后一行输出”猜活。
struct Heartbeat {
    started_at: u64,
    deadline_at: u64,
    tool_calls_limit: u64,
    tool_calls_used: u64,
    open_tools: HashSet<String>,
    model_request_open: bool,
    last_output_at: Option<u64>,
}

impl Heartbeat {
    fn to_value(&self, turn_id: &str) -> serde_json::Value {
        let now = now().max(0) as u64;
        json!({
            "turnId": turn_id,
            "startedAt": self.started_at,
            "deadlineAt": self.deadline_at,
            "remainingMs": self.deadline_at.saturating_sub(now),
            "toolCallsUsed": self.tool_calls_used,
            "toolCallsLimit": self.tool_calls_limit,
            "toolRunning": !self.open_tools.is_empty(),
            "openTools": self.open_tools,
            "modelRequestOpen": self.model_request_open,
            "lastOutputAt": self.last_output_at,
        })
    }
}

#[derive(Default)]
struct OutputTail {
    stdout: Vec<String>,
    stderr: Vec<String>,
}

impl OutputTail {
    const LIMIT: usize = 20;

    fn note(&mut self, source: &str, line: String) {
        let slot = if source == "stdout" { &mut self.stdout } else { &mut self.stderr };
        if slot.len() == Self::LIMIT {
            slot.remove(0);
        }
        slot.push(line);
    }

    fn to_value(&self) -> serde_json::Value {
        let mut value = serde_json::Map::new();
        if !self.stdout.is_empty() {
            value.insert("stdout".to_string(), json!(self.stdout));
        }
        if !self.stderr.is_empty() {
            value.insert("stderr".to_string(), json!(self.stderr));
        }
        serde_json::Value::Object(value)
    }
}

/// 一回合的出网账：按（主机, 端口, 结论）汇总，不把每条连接都写进回执。
#[derive(Default)]
struct EgressUse {
    host: String,
    port: u16,
    verdict: String,
    count: u64,
    ms: u64,
}

impl EgressUse {
    fn to_value(&self) -> serde_json::Value {
        json!({
            "host": self.host,
            "port": self.port,
            "verdict": self.verdict,
            "count": self.count,
            "ms": self.ms,
        })
    }
}

/// 一张等人回答的卡：回答者按 request id 找它；回合落终态时按 turn id 一起叫醒。
struct Waiter {
    turn_id: String,
    tx: oneshot::Sender<Decision>,
}

#[derive(Default)]
pub struct TurnRegistry {
    turns: Mutex<HashMap<String, TurnHandle>>,
    waiters: Mutex<HashMap<String, Waiter>>,
    /// 每回合的墙上截止时刻（epoch ms）：审批等待不能超过它。
    deadlines: Mutex<HashMap<String, u64>>,
    /// 每回合的活体事实：模型、工具、最后输出、预算。
    heartbeats: Mutex<HashMap<String, Heartbeat>>,
    /// 回合里已经发生的用量：每来一帧就更新；回合被外部停下时用它，不拿 0 冒充没用过。
    usages: Mutex<HashMap<String, crate::model::TurnUsage>>,
    /// 停因的结构化细节：idle / tool / wall 与对应的量，产品据此写人话。
    stop_details: Mutex<HashMap<String, serde_json::Value>>,
    /// 每回合真正落下去的边界；回合开跑时记下，落终态时写进 digest。
    grants: Mutex<HashMap<String, serde_json::Value>>,
    /// 回合回执：生效的租约、工具调用、判定提交。基座是唯一写者，业务只读。
    receipts: Mutex<HashMap<String, serde_json::Value>>,
    /// 引擎输出尾部：诊断用，落终态时进 digest 后清掉。
    outputs: Mutex<HashMap<String, OutputTail>>,
    /// 这一回合能去哪些网站：开工前由租约写进来，运行中只读。
    sites: Mutex<HashMap<String, Vec<String>>>,
    /// 实际走过的远程连接，按主机汇总；落终态时进 digest。
    egress: Mutex<HashMap<String, Vec<EgressUse>>>,
    /// 保险丝断掉的事实（哪种上限、量到多少、谁占得最多）；回执原样带出，文案由产品写。
    limits: Mutex<HashMap<String, serde_json::Value>>,
    /// 这一回合实际加载的技能与 MCP 配置指纹：复现包据此说清“用的是哪一版”。
    sources: Mutex<HashMap<String, serde_json::Value>>,
    /// 这一回合是续跑还是从零开始，以及为什么；排障时先看这一条。
    sessions: Mutex<HashMap<String, serde_json::Value>>,
    /// 出口代理的拒绝要进时间线；总线在 App 装配时接上。
    events: std::sync::OnceLock<Arc<EventBus>>,
}

impl TurnRegistry {
    /// 检查与占用在同一把锁里完成：两个并发消息不会各起一个回合。
    pub fn try_register(&self, thread_id: &str, handle: TurnHandle) -> bool {
        let Ok(mut turns) = self.turns.lock() else { return false };
        if turns.contains_key(thread_id) {
            return false;
        }
        turns.insert(thread_id.to_string(), handle);
        true
    }

    #[cfg(test)]
    pub fn is_running(&self, thread_id: &str) -> bool {
        self.turns.lock().map(|turns| turns.contains_key(thread_id)).unwrap_or(false)
    }

    pub fn cancel(&self, thread_id: &str) -> Option<TurnHandle> {
        let handle = self.turns.lock().ok()?.remove(thread_id)?;
        handle.cancel.cancel();
        if let Ok(mut deadlines) = self.deadlines.lock() {
            deadlines.remove(&handle.turn_id);
        }
        self.clear_heartbeat(&handle.turn_id);
        self.wake_turn(&handle.turn_id);
        Some(handle)
    }

    /// 退出时清掉所有驱动进程组；SIGKILL 无法捕获，重启恢复会补终态。
    pub fn cancel_all(&self) {
        let handles: Vec<TurnHandle> = self
            .turns
            .lock()
            .map(|mut turns| turns.drain().map(|(_, handle)| handle).collect())
            .unwrap_or_default();
        for handle in handles {
            handle.cancel.cancel();
            self.clear_heartbeat(&handle.turn_id);
            self.wake_turn(&handle.turn_id);
        }
    }

    pub fn cancel_bot(&self, bot_id: &str) -> Option<TurnHandle> {
        let thread = {
            let turns = self.turns.lock().ok()?;
            turns
                .iter()
                .find(|(_, handle)| handle.bot_id == bot_id)
                .map(|(thread, _)| thread.clone())?
        };
        self.cancel(&thread)
    }

    /// 正在跑的回合里，这个 turn id 属于谁：出口代理只拿得到隧道里的 turn id。
    pub fn turn_of(&self, turn_id: &str) -> Option<(String, String)> {
        let turns = self.turns.lock().ok()?;
        turns
            .iter()
            .find(|(_, handle)| handle.turn_id == turn_id)
            .map(|(thread, handle)| (thread.clone(), handle.bot_id.clone()))
    }

    /// 这个线程正在跑的回合是不是这三个 id 说的那一个。
    /// 外部进程（网关）拿到的请求只有 id；对不上就不能开卡。
    pub fn owns_turn(&self, thread_id: &str, bot_id: &str, turn_id: &str) -> bool {
        self.turns
            .lock()
            .ok()
            .and_then(|turns| {
                turns
                    .get(thread_id)
                    .map(|handle| handle.bot_id == bot_id && handle.turn_id == turn_id)
            })
            .unwrap_or(false)
    }

    /// 记下这一回合的边界事实；没记就是没有沙箱（或还没落）。
    pub fn record_grant(&self, turn_id: &str, grant: serde_json::Value) {
        if let Ok(mut grants) = self.grants.lock() {
            grants.insert(turn_id.to_string(), grant);
        }
    }

    fn take_grant(&self, turn_id: &str) -> Option<serde_json::Value> {
        self.grants.lock().ok()?.remove(turn_id)
    }

    /// 记下这一回合实际加载的技能/MCP 来源指纹；没有就不写，不猜。
    pub fn record_sources(&self, turn_id: &str, sources: serde_json::Value) {
        if let Ok(mut map) = self.sources.lock() {
            map.insert(turn_id.to_string(), sources);
        }
    }

    fn take_sources(&self, turn_id: &str) -> Option<serde_json::Value> {
        self.sources.lock().ok()?.remove(turn_id)
    }

    /// 记下这一回合是续跑还是从零开始；后写的覆盖先写的（例如中途换了会话）。
    pub fn record_session(&self, turn_id: &str, session: serde_json::Value) {
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(turn_id.to_string(), session);
        }
    }

    fn take_session(&self, turn_id: &str) -> Option<serde_json::Value> {
        self.sessions.lock().ok()?.remove(turn_id)
    }
    /// 回合开跑时记下实际生效的租约；回执里原样带回，业务不用再猜。
    pub fn record_lease(&self, turn_id: &str, lease: serde_json::Value) {
        if let Ok(mut receipts) = self.receipts.lock() {
            let entry = receipts
                .entry(turn_id.to_string())
                .or_insert_with(|| serde_json::json!({ "toolCalls": [], "submissions": [] }));
            entry["lease"] = lease;
        }
    }

    /// 工具调用落一条：名字、是否成功、判定提交号（如果有），以及这次提交的全量入参。
    pub fn note_tool(&self, turn_id: &str, name: &str, ok: bool, submission: Option<&str>, input: Option<&str>) {
        if let Ok(mut receipts) = self.receipts.lock() {
            let entry = receipts
                .entry(turn_id.to_string())
                .or_insert_with(|| serde_json::json!({ "toolCalls": [], "submissions": [] }));
            if let Some(calls) = entry.get_mut("toolCalls").and_then(serde_json::Value::as_array_mut) {
                // 回执要有界：一次回合再长，也只留前 200 条。
                if calls.len() < 200 {
                    calls.push(serde_json::json!({
                        "name": name,
                        "ok": ok,
                        "at": crate::store::now(),
                    }));
                }
            }
            if let Some(id) = submission {
                // 全量入参随回执走：活动里的 input 是给界面看的预览，长方案会被截断。
                // 上层不必再为它另开一条文件通道；回执本身要有界，所以按上限截断并标明。
                let mut item = serde_json::json!({ "tool": name, "submissionId": id });
                if let Some(input) = input.filter(|input| !input.is_empty()) {
                    let bytes = input.as_bytes();
                    if bytes.len() <= SUBMISSION_INPUT_LIMIT {
                        item["input"] = serde_json::json!(input);
                    } else {
                        let cut = String::from_utf8_lossy(&bytes[..SUBMISSION_INPUT_LIMIT]).to_string();
                        item["input"] = serde_json::json!(cut);
                        item["inputTruncated"] = serde_json::json!(true);
                    }
                }
                if let Some(list) = entry.get_mut("submissions").and_then(serde_json::Value::as_array_mut) {
                    list.push(item);
                }
            }
        }
    }

    fn take_receipt(&self, turn_id: &str) -> Option<serde_json::Value> {
        self.receipts.lock().ok()?.remove(turn_id)
    }

    /// 保险丝断掉的事实：基座只交数字和进程名，房间里的句子由产品写。
    pub fn note_limit(&self, turn_id: &str, facts: serde_json::Value) {
        if let Ok(mut limits) = self.limits.lock() {
            limits.entry(turn_id.to_string()).or_insert(facts);
        }
    }

    fn take_limit(&self, turn_id: &str) -> Option<serde_json::Value> {
        self.limits.lock().ok()?.remove(turn_id)
    }

    /// 记一行引擎自己的输出（stdout / stderr）。脱敏在这里做，写回执时不再二次处理。
    pub fn note_output(&self, turn_id: &str, source: &str, raw: &str) {
        let line = crate::redact::line(raw);
        if line.trim().is_empty() {
            return;
        }
        if let Ok(mut heartbeats) = self.heartbeats.lock() {
            if let Some(heartbeat) = heartbeats.get_mut(turn_id) {
                heartbeat.last_output_at = Some(now().max(0) as u64);
            }
        }
        let Ok(mut outputs) = self.outputs.lock() else { return };
        // 正常回合落终态就取走；这里只是兜底，防止很久不落终态的回合堆满内存。
        if outputs.len() > 64 && !outputs.contains_key(turn_id) {
            outputs.clear();
        }
        outputs.entry(turn_id.to_string()).or_default().note(source, line);
    }

    /// 引擎报一次用量就更新一次累计值；中途停下时 digest 用这份，不报 0。
    /// 回合已经被外部收走之后不再写：那一份终态已经用了收走时的数。
    pub fn note_usage(&self, turn_id: &str, usage: &crate::model::TurnUsage) {
        let live = self
            .turns
            .lock()
            .map(|turns| turns.values().any(|handle| handle.turn_id == turn_id))
            .unwrap_or(false);
        if !live {
            return;
        }
        if let Ok(mut map) = self.usages.lock() {
            map.insert(turn_id.to_string(), usage.clone());
        }
    }

    /// 正常收尾后清掉累计值：终态帧的用量才是准数，旧的流式累计不该留在内存里。
    pub fn clear_usage(&self, turn_id: &str) {
        if let Ok(mut map) = self.usages.lock() {
            map.remove(turn_id);
        }
    }

    fn take_usage(&self, turn_id: &str) -> Option<crate::model::TurnUsage> {
        self.usages.lock().ok()?.remove(turn_id)
    }

    /// 回合开跑时记下活体事实；没有它就没有 heartbeat，不拿空对象冒充。
    pub fn start_heartbeat(
        &self,
        turn_id: &str,
        budget: &crate::model::TurnBudget,
        started_at: u64,
        deadline_at: u64,
    ) {
        let Ok(mut heartbeats) = self.heartbeats.lock() else { return };
        heartbeats.insert(turn_id.to_string(), Heartbeat {
            started_at,
            deadline_at,
            tool_calls_limit: budget.tool_calls,
            tool_calls_used: 0,
            open_tools: HashSet::new(),
            model_request_open: true,
            last_output_at: None,
        });
    }

    /// 工具开始/结束。同一个 id 重复更新不重复计数；有工具在跑时模型请求算关闭。
    pub fn note_tool_activity(&self, turn_id: &str, tool_id: &str, open: bool) {
        let Ok(mut heartbeats) = self.heartbeats.lock() else { return };
        let Some(heartbeat) = heartbeats.get_mut(turn_id) else { return };
        if tool_id.is_empty() {
            return;
        }
        if open {
            heartbeat.open_tools.insert(tool_id.to_string());
        } else {
            heartbeat.open_tools.remove(tool_id);
        }
        heartbeat.model_request_open = heartbeat.open_tools.is_empty();
    }

    /// 记一次工具调用数；预算消耗以真实调用为准，不从活动文本里数。
    pub fn note_tool_call(&self, turn_id: &str, used: u64) {
        if let Ok(mut heartbeats) = self.heartbeats.lock() {
            if let Some(heartbeat) = heartbeats.get_mut(turn_id) {
                heartbeat.tool_calls_used = used;
            }
        }
    }

    pub fn heartbeat(&self, turn_id: &str) -> Option<serde_json::Value> {
        self.heartbeats
            .lock()
            .ok()?
            .get(turn_id)
            .map(|heartbeat| heartbeat.to_value(turn_id))
    }

    pub fn clear_heartbeat(&self, turn_id: &str) {
        if let Ok(mut heartbeats) = self.heartbeats.lock() {
            heartbeats.remove(turn_id);
        }
    }

    /// 驱动到点停下时记下结构化事实；终态 digest 原样带出，产品只负责措辞。
    pub fn note_stop_detail(&self, turn_id: &str, detail: serde_json::Value) {
        if let Ok(mut details) = self.stop_details.lock() {
            details.insert(turn_id.to_string(), detail);
        }
    }

    fn take_stop_detail(&self, turn_id: &str) -> Option<serde_json::Value> {
        self.stop_details.lock().ok()?.remove(turn_id)
    }

    fn take_output(&self, turn_id: &str) -> Option<serde_json::Value> {
        let tail = self.outputs.lock().ok()?.remove(turn_id)?;
        let value = tail.to_value();
        match value.as_object() {
            Some(object) if !object.is_empty() => Some(value),
            _ => None,
        }
    }

    /// 这一回合的网站清单：开工前写一次，出口代理只读它。
    pub fn record_sites(&self, turn_id: &str, sites: Vec<String>) {
        if let Ok(mut map) = self.sites.lock() {
            map.insert(turn_id.to_string(), sites);
        }
    }

    /// 有身份、没清单和“清单为空”是两件事：前者退回静态白名单，后者一个也不放行。
    pub fn sites_of(&self, turn_id: &str) -> Option<Vec<String>> {
        self.sites.lock().ok()?.get(turn_id).cloned()
    }

    /// 出口代理记一条事实：谁被连上、谁被拒绝。同一（主机, 端口, 结论）只留一行。
    pub fn note_egress(&self, turn_id: &str, host: &str, port: u16, verdict: &str, ms: u64) {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        if host.is_empty() {
            return;
        }
        let Ok(mut ledger) = self.egress.lock() else { return };
        let entries = ledger.entry(turn_id.to_string()).or_default();
        if let Some(entry) = entries
            .iter_mut()
            .find(|entry| entry.host == host && entry.port == port && entry.verdict == verdict)
        {
            entry.count += 1;
            entry.ms = ms;
            return;
        }
        // 有界：一回合最多 20 条不同目的地，足够说明它去过哪。
        if entries.len() < 20 {
            entries.push(EgressUse {
                host,
                port,
                verdict: verdict.to_string(),
                count: 1,
                ms,
            });
        }
    }

    fn take_egress(&self, turn_id: &str) -> Option<serde_json::Value> {
        let entries = self.egress.lock().ok()?.remove(turn_id)?;
        (!entries.is_empty()).then(|| {
            serde_json::Value::Array(entries.iter().map(EgressUse::to_value).collect())
        })
    }

    /// App 装配完成后接上事件总线：出口代理拿不到 App，只拿得到注册表。
    pub fn attach_events(&self, events: Arc<EventBus>) {
        let _ = self.events.set(events);
    }

    /// 出口代理的拒绝进时间线：和沙箱拒绝同一种事实（操作 + 目标 + 回合身份）。
    /// 只在回合还活着、总线接好时发；同一条连接由调用方去重。
    pub fn emit_denial(&self, turn_id: &str, operation: &str, target: &str) {
        let Some((thread_id, bot_id)) = self.turn_of(turn_id) else {
            return;
        };
        let Some(events) = self.events.get() else {
            return;
        };
        let message = json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "threadId": thread_id,
            "at": now(),
            "role": "agent",
            "authorRef": bot_id,
            "kind": "notice",
            "text": format!("{operation} {target}"),
            "turnId": turn_id,
            "meta": { "kind": "denial", "operation": operation, "target": target },
        });
        eprintln!("lodge-base-slice: egress 拒绝进时间线 {target}");
        events.emit(message_frame(&thread_id, message));
    }

    /// 只有当前回合能声明终态；第二次调用返回 false。
    pub fn claim(&self, thread_id: &str, turn_id: &str) -> bool {
        let Ok(mut turns) = self.turns.lock() else { return false };
        match turns.get(thread_id) {
            Some(handle) if handle.turn_id == turn_id => {
                // 终态一落就标记结束：驱动自己的收尾没走到（例如启动失败提前 return）时，
                // 看门狗也不能继续数进程。
                handle.cancel.finish();
                turns.remove(thread_id);
                // 回合一落终态，清单和截止时刻就作废：代理拿到旧清单也不能再开新的口子。
                if let Ok(mut sites) = self.sites.lock() {
                    sites.remove(turn_id);
                }
                if let Ok(mut deadlines) = self.deadlines.lock() {
                    deadlines.remove(turn_id);
                }
                // 还在等这个回合回答的卡：按拒绝收口，端点立刻回话。
                self.wake_turn(turn_id);
                true
            }
            _ => false,
        }
    }

    pub fn register_card(&self, request_id: &str, turn_id: &str, waiter: oneshot::Sender<Decision>) {
        if let Ok(mut waiters) = self.waiters.lock() {
            waiters.insert(request_id.to_string(), Waiter { turn_id: turn_id.to_string(), tx: waiter });
        }
    }

    pub fn answer(&self, request_id: &str, decision: Decision) -> bool {
        let waiter = self.waiters.lock().ok().and_then(|mut waiters| waiters.remove(request_id));
        match waiter {
            Some(waiter) => waiter.tx.send(decision).is_ok(),
            None => false,
        }
    }

    pub fn drop_card(&self, request_id: &str) {
        if let Ok(mut waiters) = self.waiters.lock() {
            waiters.remove(request_id);
        }
    }

    /// 这一回合的墙上下限：审批端点的等待不能超过它。
    pub fn record_deadline(&self, turn_id: &str, at_ms: u64) {
        if let Ok(mut deadlines) = self.deadlines.lock() {
            deadlines.insert(turn_id.to_string(), at_ms);
        }
    }

    /// 还剩多少毫秒；没记录（不是这一回合）返回 None。
    pub fn remaining_ms(&self, turn_id: &str) -> Option<u64> {
        let at = *self.deadlines.lock().ok()?.get(turn_id)?;
        Some(at.saturating_sub(crate::store::now().max(0) as u64))
    }

    /// 回合落终态：所有还在等这个回合回答的卡按拒绝收口，不让端点干等自己的超时。
    fn wake_turn(&self, turn_id: &str) -> usize {
        let Ok(mut waiters) = self.waiters.lock() else { return 0 };
        let ids: Vec<String> = waiters
            .iter()
            .filter(|(_, waiter)| waiter.turn_id == turn_id)
            .map(|(id, _)| id.clone())
            .collect();
        for id in &ids {
            if let Some(waiter) = waiters.remove(id) {
                let _ = waiter.tx.send(Decision {
                    behavior: "deny".to_string(),
                    message: Some("这一回合已经结束".to_string()),
                });
            }
        }
        ids.len()
    }
}

/// 落终态：先 claim，再写消息与 digest；调用两次只有一次生效。
pub fn settle(
    registry: &TurnRegistry,
    store: &Store,
    events: &EventBus,
    thread_id: &str,
    bot_id: &str,
    turn_id: &str,
    outcome: TurnOutcome,
    text: &str,
    usage: &TurnUsage,
) {
    if !registry.claim(thread_id, turn_id) {
        return;
    }
    let grant = registry.take_grant(turn_id);
    let output = registry.take_output(turn_id);
    let egress = registry.take_egress(turn_id);
    let mut receipt = registry.take_receipt(turn_id);
    let limit = registry.take_limit(turn_id);
    let stop_detail = registry.take_stop_detail(turn_id);
    let sources = registry.take_sources(turn_id);
    let session = registry.take_session(turn_id);
    // 闭环：租约要求交回、回执里却没有任何提交，就不能算完成。
    // 基座只判断“有没有闭环”，交回的东西好不好仍然由房间的验收规则回答。
    let mut outcome = outcome;
    let mut text = text.to_string();
    if let Some(entry) = receipt.as_mut() {
        if let Some((required, submitted)) = annotate_closure(entry) {
            if outcome == TurnOutcome::Completed && required && !submitted {
                outcome = TurnOutcome::Incomplete;
                text = "这一回合没有交回结果（没有调用提交工具）；这一步还没有交回。".to_string();
            }
        }
    }
    finish(store, events, thread_id, bot_id, turn_id, outcome, &text, usage, grant, receipt, output, egress, limit, stop_detail, sources, session);
    registry.clear_heartbeat(turn_id);
    // 跑通的一回合是这台引擎能用的最硬证据；失败不归到引擎头上。
    crate::discovery::note_turn(store, bot_id, outcome);
}

/// 中断/恢复时回合句柄已经被移除，直接落终态；驱动自己的 settle 会被 claim 挡住。
pub fn settle_forced(
    store: &Store,
    events: &EventBus,
    registry: &TurnRegistry,
    thread_id: &str,
    bot_id: &str,
    turn_id: &str,
    outcome: TurnOutcome,
    text: &str,
    usage: &TurnUsage,
) {
    // 被外部停下也要带现场：引擎最后在说什么、这一回合去过哪些主机，
    // 否则排查只能靠复现（真房：停摆的回合只留下一条 0 用量的 digest）。
    let grant = registry.take_grant(turn_id);
    let output = registry.take_output(turn_id);
    let egress = registry.take_egress(turn_id);
    let mut receipt = registry.take_receipt(turn_id);
    let limit = registry.take_limit(turn_id);
    let stop_detail = registry.take_stop_detail(turn_id);
    let sources = registry.take_sources(turn_id);
    let session = registry.take_session(turn_id);
    // 被停下的回合也要带闭环事实：租约要求交回、这一回合有没有交，是同一份回执的两个字段。
    // 缺了它，产品只能记一条“回执和租约对不上”，人看到的是平台自己没写全。
    if let Some(entry) = receipt.as_mut() {
        annotate_closure(entry);
    }
    // 调用方给的是 0 不代表这一回合没用过模型：驱动每来一帧就累计一次，
    // 外部停下时用这份累计值，账上才不会把 9 分钟的执行记成 0 token。
    let partial = registry.take_usage(turn_id);
    let usage = match partial {
        Some(partial) if usage.input == 0 && usage.output == 0 && usage.cache_read == 0 => partial,
        _ => usage.clone(),
    };
    finish(store, events, thread_id, bot_id, turn_id, outcome, text, &usage, grant, receipt, output, egress, limit, stop_detail, sources, session);
    registry.clear_heartbeat(turn_id);
}

fn finish(
    store: &Store,
    events: &EventBus,
    thread_id: &str,
    bot_id: &str,
    turn_id: &str,
    outcome: TurnOutcome,
    text: &str,
    usage: &TurnUsage,
    grant: Option<serde_json::Value>,
    receipt: Option<serde_json::Value>,
    output: Option<serde_json::Value>,
    egress: Option<serde_json::Value>,
    limit: Option<serde_json::Value>,
    stop_detail: Option<serde_json::Value>,
    sources: Option<serde_json::Value>,
    session: Option<serde_json::Value>,
) {
    // 先收干净：带了这一回合标记的进程可能已经脱离进程树，终态一到就一个也不留。
    crate::sandbox::kill_tagged(turn_id);
    let at = now();
    // 耗时从回合账本的起点算起；读不到起点才记 0（例如恢复时行已不在），不猜。
    let duration_ms = store
        .turn_started_at(thread_id, turn_id)
        .ok()
        .flatten()
        .map(|started| (at - started).max(0))
        .unwrap_or(0);
    let mut body = match outcome {
        TurnOutcome::Completed => json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "at": at,
            "role": "agent",
            "kind": "text",
            "text": text,
            "turnId": turn_id,
            "turnTerminal": true,
            "from": { "botId": bot_id },
        }),
        TurnOutcome::Incomplete => json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "at": at,
            "role": "agent",
            "kind": "incomplete",
            "text": text,
            "turnId": turn_id,
            "from": { "botId": bot_id },
        }),
        TurnOutcome::Stopped => json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "at": at,
            "role": "agent",
            "kind": "stopped",
            "text": if text.is_empty() && limit.is_none() { "已停下" } else { text },
            "turnId": turn_id,
            "from": { "botId": bot_id },
        }),
        TurnOutcome::Failed | TurnOutcome::Expired => json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "at": at,
            "role": "agent",
            "kind": "notice",
            "text": text,
            "turnId": turn_id,
            "from": { "botId": bot_id },
        }),
    };
    if let Some(limit) = limit.clone() {
        body["limit"] = limit;
    }
    events.emit(message_frame(thread_id, body));
    let mut digest = json!({
        "botId": bot_id,
        "turnId": turn_id,
        "at": at,
        "durationMs": duration_ms,
        "reply": text,
        // 终态投影：房间靠它区分“做完”和“被停下 / 失败”，不再只看有没有文字。
        "stopReason": outcome.as_str(),
        "toolCalls": usage.tool_calls,
        "usage": {
            "input": usage.input,
            "output": usage.output,
            "cacheRead": usage.cache_read,
        },
        // 引擎到底报没报用量：没报的回合是“未知”，不是“0 token”。
        "usageReported": usage.input > 0 || usage.output > 0 || usage.cache_read > 0,

    });
    // 引擎自己报的模型：没有就不写，不拿房间里的声明冒充实际。
    if let Some(model) = usage.model.as_ref() {
        digest["model"] = json!(model);
    }
    // 边界事实随终态一起走：这是平台实际落下去的，不是谁声明的。
    if let Some(grant) = grant {
        digest["grant"] = grant;
    }
    // 引擎输出的尾部是排查挂住的第一手材料；已经脱敏，且有界。
    if let Some(output) = output {
        digest["outputTail"] = output;
    }
    // 这一回合实际去过哪些远程主机：和 grant.sites 并排，声明 vs 实际可核对。
    if let Some(egress) = egress {
        digest["egress"] = egress;
    }
    // 保险丝断掉的事实：数字与进程名，房间里的句子由产品渲染。
    if let Some(limit) = limit {
        digest["limit"] = limit;
    }
    // 停因的结构化细节：idle / tool / wall 和对应的量，不和产品句子混在一起。
    if let Some(stop_detail) = stop_detail {
        digest["stopDetail"] = stop_detail;
    }
    // 实际加载的技能与 MCP 配置指纹：和边界事实一起进证据，复现包原样带走。
    if let Some(sources) = sources {
        digest["sources"] = sources;
    }
    // 续跑还是从零开始、为什么：用户看不到指纹，但能从这里解释“它怎么记得/忘了”。
    if let Some(session) = session {
        digest["session"] = session;
    }
    // 回合回执：实际生效的租约、每个工具调用、判定提交都在这里。
    // 业务读这一份，不再从活动文本里拼；没有发生就是没有，不猜。
    if let Some(mut receipt) = receipt {
        receipt["outcome"] = json!(outcome.as_str());
        receipt["at"] = json!(at);
        digest["receipt"] = receipt;
    }
    events.emit(message_frame(
        thread_id,
        json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "at": at,
            "role": "agent",
            "kind": "digest",
            "digest": digest,
        }),
    ));
    events.emit(runtime_frame(
        thread_id,
        json!({
            "threadId": thread_id,
            "botId": bot_id,
            "turnId": turn_id,
            "type": "turn.completed",
            "ok": outcome == TurnOutcome::Completed,
            "stopReason": outcome.as_str(),
        }),
    ));
    log_store("结束回合", store.end_turn(thread_id, turn_id, outcome.as_str()));
    log_store("清理审批卡", store.delete_cards_for_turn(turn_id));
    clear_group_busy(store, events, thread_id, turn_id);
}

fn clear_group_busy(store: &Store, events: &EventBus, thread_id: &str, turn_id: &str) {
    // 群的 busy 状态也是基座执行事实；只清自己这一次回合留下的标记。
    match store.group_by_thread(thread_id) {
        Ok(Some(mut group)) => {
            if group.get("busyTurnId").and_then(serde_json::Value::as_str) == Some(turn_id) {
                group["working"] = json!(false);
                group["busyBotId"] = json!(null);
                group["busyTurnId"] = json!(null);
                if let Err(error) = store.upsert_group(&group) {
                    eprintln!("lodge-base-slice: 清理群状态失败: {error}");
                }
                events.emit(group_frame(group));
            }
        }
        Ok(None) => {}
        Err(error) => eprintln!("lodge-base-slice: 读群状态失败: {error}"),
    }
}

/// 租约要求闭环时，回执里的提交必须命中这一角色的工具组。
/// 组里任一工具都算：规划师可能交方案、给退回决定或问人。
/// 把闭环事实写进回执：租约要什么、这一回合交没交。
/// 只在有租约时写；没有租约的回执不编“要求/没要求”。
/// 闭环只认这个角色自己的这组工具：别人交的东西关不掉我的回合。
fn annotate_closure(entry: &mut serde_json::Value) -> Option<(bool, bool)> {
    let closure = entry.get("lease").and_then(|lease| lease.get("closure"))?;
    let required = closure
        .get("mode")
        .and_then(serde_json::Value::as_str)
        == Some("required");
    // 一组而不是一个：规划师一回合可能以交方案、给决定或问人收口。
    let submitted = closure_submitted(
        Some(closure),
        entry.get("submissions").and_then(serde_json::Value::as_array),
    );
    entry["closure"] = serde_json::json!({ "required": required, "submitted": submitted });
    Some((required, submitted))
}

fn closure_submitted(
    closure: Option<&serde_json::Value>,
    submissions: Option<&Vec<serde_json::Value>>,
) -> bool {
    let tools: Vec<&str> = closure
        .and_then(|value| value.get("tools"))
        .and_then(serde_json::Value::as_array)
        .map(|list| list.iter().filter_map(serde_json::Value::as_str).collect())
        .unwrap_or_default();
    submissions.is_some_and(|list| {
        list.iter().any(|item| {
            let name = item.get("tool").and_then(serde_json::Value::as_str).unwrap_or("");
            tools.iter().any(|expected| name.ends_with(expected))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // 回执要带上判定提交的全量入参：上层不再为它另开一条文件通道。
    #[test]
    fn a_submission_carries_its_full_input_and_is_capped() {
        let registry = TurnRegistry::default();
        registry.note_tool("t-1", "mcp__probe__submit_one", true, Some("sub-1"), Some("{\"goal\":\"切图\"}"));
        let receipt = registry.take_receipt("t-1").expect("receipt");
        let item = &receipt["submissions"][0];
        assert_eq!(item["submissionId"], "sub-1");
        assert_eq!(item["input"], "{\"goal\":\"切图\"}");
        assert_eq!(item.get("inputTruncated"), None);

        let registry = TurnRegistry::default();
        let huge = "x".repeat(SUBMISSION_INPUT_LIMIT + 10);
        registry.note_tool("t-2", "submit_work", true, Some("sub-2"), Some(&huge));
        let receipt = registry.take_receipt("t-2").expect("receipt");
        let item = &receipt["submissions"][0];
        assert_eq!(item["input"].as_str().map(str::len), Some(SUBMISSION_INPUT_LIMIT), "按上限截断");
        assert_eq!(item["inputTruncated"], true);
    }

    #[test]
    fn a_turn_with_a_required_closure_closes_with_any_of_its_tools() {
        // 真实现场：验收退回后规划师调用 submit_decision，租约却只认 submit_plan，
        // 回合被记成 incomplete，房间一直显示“正在安排”。
        let closure = serde_json::json!({
            "mode": "required",
            "tools": ["submit_one", "submit_two", "ask", "stop"],
        });
        let decision = vec![serde_json::json!({
            "tool": "mcp__probe__submit_two",
            "submissionId": "sub-1",
        })];
        assert!(closure_submitted(Some(&closure), Some(&decision)));
        let plan = vec![serde_json::json!({ "tool": "mcp__probe__submit_one" })];
        assert!(closure_submitted(Some(&closure), Some(&plan)));
        // 别的角色的工具关不掉规划师的回合。
        let foreign = vec![serde_json::json!({ "tool": "mcp__probe__submit_three" })];
        assert!(!closure_submitted(Some(&closure), Some(&foreign)));
        // 没有提交、或租约没写工具，都不算闭环。
        assert!(!closure_submitted(Some(&closure), None));
        assert!(!closure_submitted(Some(&serde_json::json!({ "mode": "required" })), Some(&plan)));
    }

    #[test]
    fn a_turn_can_only_claim_one_terminal_state() {
        let registry = TurnRegistry::default();
        assert!(registry.try_register(
            "t1",
            TurnHandle {
                thread_id: "t1".into(),
                bot_id: "b1".into(),
                turn_id: "turn-1".into(),
                cancel: CancelToken::new(),
            },
        ));
        assert!(registry.claim("t1", "turn-1"));
        assert!(!registry.claim("t1", "turn-1"));
    }

    #[test]
    fn recovery_does_not_write_a_second_terminal_when_a_digest_exists() {
        let path = std::env::temp_dir().join(format!("lodge-recover-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        store
            .append_event(
                "d1",
                "t1",
                1,
                1,
                "message",
                &json!({
                    "kind": "message",
                    "threadId": "t1",
                    "message": { "id": "d1", "kind": "digest", "digest": { "turnId": "turn-1", "reply": "done" } }
                }),
            )
            .unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        recover(&TurnRegistry::default(), &store, &events);
        let messages = store.thread_messages("t1", 1000).unwrap();
        assert_eq!(messages.len(), 1, "no duplicate terminal after recovery");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_turn_ending_wakes_its_waiting_cards_with_a_deny() {
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        let (tx, mut rx) = tokio::sync::oneshot::channel();
        registry.register_card("card-1", "turn-1", tx);
        assert!(registry.claim("t1", "turn-1"));
        let decision = rx.try_recv().expect("the waiter is woken");
        assert_eq!(decision.behavior, "deny");
        assert_eq!(decision.message.as_deref(), Some("这一回合已经结束"));
    }

    #[test]
    fn heartbeat_reports_model_tool_output_and_budget() {
        let registry = TurnRegistry::default();
        let started = now().max(0) as u64;
        let budget = crate::model::TurnBudget {
            tool_calls: 3,
            max_ms: 60_000,
        };
        registry.start_heartbeat("t-1", &budget, started, started + 60_000);
        let idle = registry.heartbeat("t-1").expect("heartbeat");
        assert_eq!(idle["modelRequestOpen"], true);
        assert_eq!(idle["toolRunning"], false);
        assert_eq!(idle["toolCallsLimit"], 3);
        assert!(idle.get("queue").is_none(), "the base does not own a queue");

        registry.note_output("t-1", "stdout", "hello");
        assert!(registry.heartbeat("t-1").expect("heartbeat")["lastOutputAt"].is_number());

        registry.note_tool_activity("t-1", "tool-1", true);
        let running = registry.heartbeat("t-1").expect("heartbeat");
        assert_eq!(running["toolRunning"], true);
        assert_eq!(running["modelRequestOpen"], false);
        assert_eq!(running["openTools"][0], "tool-1");

        registry.note_tool_call("t-1", 2);
        assert_eq!(registry.heartbeat("t-1").expect("heartbeat")["toolCallsUsed"], 2);

        registry.note_tool_activity("t-1", "tool-1", false);
        assert_eq!(registry.heartbeat("t-1").expect("heartbeat")["toolRunning"], false);
        assert_eq!(registry.heartbeat("t-1").expect("heartbeat")["modelRequestOpen"], true);

        registry.clear_heartbeat("t-1");
        assert!(registry.heartbeat("t-1").is_none());
    }

    #[test]
    fn the_turn_deadline_bounds_the_approval_wait() {
        let registry = TurnRegistry::default();
        assert_eq!(registry.remaining_ms("turn-1"), None);
        registry.record_deadline("turn-1", crate::store::now().max(0) as u64 + 1_500);
        let remaining = registry.remaining_ms("turn-1").expect("deadline");
        assert!(remaining <= 1_500 && remaining > 1_000, "remaining: {remaining}");
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        assert!(registry.claim("t1", "turn-1"));
        // 回合落终态后，截止时刻一起清掉。
        assert_eq!(registry.remaining_ms("turn-1"), None);
    }

    #[test]
    fn the_egress_ledger_dedupes_by_destination_and_is_bounded() {
        let registry = TurnRegistry::default();
        registry.note_egress("t-1", "api.deepseek.com", 443, "allowed", 3);
        registry.note_egress("t-1", "API.deepseek.com.", 443, "allowed", 7);
        for index in 0..25 {
            registry.note_egress("t-1", &format!("h{index}.test"), 443, "allowed", 1);
        }
        let ledger = registry.take_egress("t-1").expect("ledger");
        let entries = ledger.as_array().expect("entries");
        assert_eq!(entries.len(), 20, "一回合最多 20 条不同目的地");
        let deepseek = entries
            .iter()
            .find(|entry| entry["host"] == "api.deepseek.com")
            .expect("deepseek");
        assert_eq!(deepseek["count"], 2, "同一目的地只留一行，次数累加");
        assert_eq!(deepseek["ms"], 7, "耗时取最后一次");
        assert!(registry.take_egress("t-1").is_none(), "取走一次就清掉");
    }

    #[test]
    fn a_proxy_denial_is_written_as_a_fact() {
        let path = std::env::temp_dir().join(format!("lodge-egress-deny-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        registry.attach_events(events.clone());
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.emit_denial("turn-1", "network-outbound", "example.com:80");
        let messages = store.thread_messages("t1", 100).unwrap();
        let denial = messages
            .iter()
            .find(|message| message["meta"]["kind"] == "denial")
            .expect("denial fact");
        assert_eq!(denial["meta"]["operation"], "network-outbound");
        assert_eq!(denial["meta"]["target"], "example.com:80");
        assert_eq!(denial["turnId"], "turn-1");
        // 基座只交事实；房间里怎么说由产品层决定。
        assert_eq!(denial["text"], "network-outbound example.com:80");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_forced_stop_still_carries_the_closure_fact() {
        // 真实现场：被外部停下的回合只落了 digest，回执缺 closure；
        // 产品只能记“回执和租约对不上”。停下的回合也要写清“要求交回、没交”。
        let path = std::env::temp_dir().join(format!("lodge-forced-closure-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.record_lease("turn-1", serde_json::json!({
            "closure": { "mode": "required", "tools": ["submit_work"] }
        }));
        settle_forced(
            &store,
            &events,
            &registry,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Stopped,
            "stopped",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("digest");
        assert_eq!(digest["receipt"]["closure"], serde_json::json!({ "required": true, "submitted": false }));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_forced_stop_reports_the_usage_already_seen() {
        // 被外部停下（超时、叫停、平台收口）的回合此前只报 0 token；
        // 驱动每来一帧就累计，停下的 digest 用这份累计值。
        let path = std::env::temp_dir().join(format!("lodge-forced-usage-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.note_usage("turn-1", &TurnUsage {
            input: 1200,
            output: 300,
            cache_read: 0,
            tool_calls: 7,
            model: None,
        });
        settle_forced(
            &store,
            &events,
            &registry,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Incomplete,
            "",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("digest");
        assert_eq!(digest["usage"]["input"], 1200);
        assert_eq!(digest["usage"]["output"], 300);
        assert_eq!(digest["usageReported"], true);
        assert_eq!(digest["stopReason"], "incomplete");
        assert!(registry.take_usage("turn-1").is_none(), "取走一次就清掉");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_limit_stop_carries_its_facts_and_no_base_copy() {
        // 保险丝断了：基座交事实（哪种上限、量到多少、谁占得最多），句子由产品写。
        let path = std::env::temp_dir().join(format!("lodge-limit-facts-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.note_limit("turn-1", serde_json::json!({
            "kind": "memory",
            "limitMb": 2048,
            "measuredBytes": 3_221_225_472_u64,
            "processes": 41,
            "groups": [{ "name": "node", "count": 30, "bytes": 1_610_612_736_u64 }],
        }));
        settle_forced(
            &store,
            &events,
            &registry,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Stopped,
            "",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let stopped = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("stopped"))
            .expect("stopped message");
        // 基座不再写“超过内存上限”这句话，事实在 limit 里。
        assert_eq!(stopped["text"], "");
        assert_eq!(stopped["limit"]["kind"], "memory");
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("digest");
        assert_eq!(digest["limit"]["measuredBytes"], 3_221_225_472_u64);
        assert_eq!(digest["limit"]["groups"][0]["name"], "node");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_clock_stop_carries_structured_detail() {
        let path = std::env::temp_dir().join(format!("lodge-stop-detail-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.note_stop_detail("turn-1", json!({ "kind": "wall", "maxMs": 1_800_000 }));
        settle(
            &registry,
            &store,
            &events,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Stopped,
            "这一回合超过时间上限（30 分钟）；停在半路。",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("digest");
        assert_eq!(digest["stopDetail"]["kind"], "wall");
        assert_eq!(digest["stopDetail"]["maxMs"], 1_800_000_u64);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_turn_carries_the_loaded_sources_into_the_digest() {
        let path = std::env::temp_dir().join(format!("lodge-sources-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.record_sources("turn-1", json!({
            "skills": [{ "name": "skill-a", "sha256": "d".repeat(64) }],
            "mcp": { "sha256": "e".repeat(64) },
        }));
        settle(
            &registry,
            &store,
            &events,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Completed,
            "做完了",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("digest");
        assert_eq!(digest["sources"]["skills"][0]["name"], "skill-a");
        assert_eq!(digest["sources"]["mcp"]["sha256"], "e".repeat(64));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_turn_carries_why_it_did_or_did_not_resume_into_the_digest() {
        let path = std::env::temp_dir().join(format!("lodge-session-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.record_session("turn-1", json!({ "resumed": false, "reason": "scope-changed" }));
        settle(
            &registry,
            &store,
            &events,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Completed,
            "做完了",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("digest");
        assert_eq!(digest["session"]["resumed"], false);
        assert_eq!(digest["session"]["reason"], "scope-changed");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn the_digest_carries_the_egress_ledger() {
        let path = std::env::temp_dir().join(format!("lodge-egress-ledger-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        registry.note_egress("turn-1", "api.deepseek.com", 443, "allowed", 4);
        registry.note_egress("turn-1", "example.com", 80, "denied", 0);
        settle(
            &registry,
            &store,
            &events,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Completed,
            "done",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("digest");
        let egress = digest["egress"].as_array().expect("egress ledger");
        assert_eq!(egress.len(), 2);
        assert!(egress.iter().any(|entry| entry["host"] == "example.com" && entry["verdict"] == "denied"));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn the_digest_carries_the_engines_output_tail_redacted_and_capped() {
        let registry = TurnRegistry::default();
        for index in 0..25 {
            registry.note_output("t-1", "stdout", &format!("line {index}"));
        }
        registry.note_output("t-1", "stderr", "DEEPSEEK_API_KEY=sk-abc123");
        registry.note_output("t-1", "stderr", "   ");
        let tail = registry.take_output("t-1").expect("output tail");
        let stdout = tail["stdout"].as_array().expect("stdout lines");
        assert_eq!(stdout.len(), 20, "只留最近 20 行");
        assert_eq!(stdout[0], "line 5");
        assert_eq!(stdout[19], "line 24");
        assert_eq!(tail["stderr"][0], "[已隐藏：可能含凭证]");
        assert_eq!(tail["stderr"].as_array().map(Vec::len), Some(1), "空行不记");
        assert!(registry.take_output("t-1").is_none(), "取走一次就清掉");
    }

    #[test]
    fn digest_reports_the_real_turn_duration() {
        let path = std::env::temp_dir().join(format!("lodge-duration-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        settle(
            &registry,
            &store,
            &events,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Completed,
            "done",
            &TurnUsage::default(),
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("a terminal digest");
        let duration = digest
            .get("durationMs")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0);
        assert!(duration >= 25, "durationMs 应来自回合起点，实际 {duration}");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn the_digest_reports_the_real_tool_call_count() {
        let path = std::env::temp_dir().join(format!("lodge-tools-{}.db", uuid::Uuid::new_v4()));
        let store = std::sync::Arc::new(crate::store::Store::open(&path).unwrap());
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let events = crate::events::EventBus::new(store.clone()).expect("bus");
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        settle(
            &registry,
            &store,
            &events,
            "t1",
            "b1",
            "turn-1",
            TurnOutcome::Completed,
            "done",
            &TurnUsage { input: 1, output: 1, cache_read: 0, tool_calls: 7, model: None },
        );
        let messages = store.thread_messages("t1", 100).unwrap();
        let digest = messages
            .iter()
            .find(|message| message.get("kind").and_then(serde_json::Value::as_str) == Some("digest"))
            .and_then(|message| message.get("digest"))
            .expect("a terminal digest");
        assert_eq!(
            digest.get("toolCalls").and_then(serde_json::Value::as_u64),
            Some(7),
            "工具次数是回合事实，不能写死成 0"
        );
        assert_eq!(
            digest.get("stopReason").and_then(serde_json::Value::as_str),
            Some("completed"),
            "终态要进 digest：房间靠它区分做完和被停下"
        );
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn two_messages_cannot_start_two_turns_on_one_thread() {
        let registry = TurnRegistry::default();
        let handle = || TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: uuid::Uuid::new_v4().to_string(),
            cancel: CancelToken::new(),
        };
        assert!(registry.try_register("t1", handle()));
        assert!(!registry.try_register("t1", handle()));
    }

    #[test]
    fn a_turn_id_finds_whose_turn_it_is() {
        let registry = TurnRegistry::default();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            turn_id: "turn-1".into(),
            cancel: CancelToken::new(),
        }));
        assert_eq!(registry.turn_of("turn-1"), Some(("t1".into(), "b1".into())));
        assert_eq!(registry.turn_of("turn-2"), None);
    }

    #[test]
    fn a_finished_turn_stops_the_watchdog_without_looking_cancelled() {
        let token = CancelToken::new();
        token.stop();
        assert!(token.is_finished());
        assert!(!token.is_cancelled());
    }

    #[test]
    fn settling_a_turn_finishes_the_watchdog_token() {
        let registry = TurnRegistry::default();
        let token = CancelToken::new();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(), bot_id: "b1".into(), turn_id: "turn-1".into(), cancel: token.clone(),
        }));
        assert!(registry.claim("t1", "turn-1"));
        assert!(token.is_finished());
    }

    #[test]
    fn cancelling_one_turn_does_not_touch_another() {
        let registry = TurnRegistry::default();
        let first = CancelToken::new();
        let second = CancelToken::new();
        assert!(registry.try_register("t1", TurnHandle {
            thread_id: "t1".into(), bot_id: "b1".into(), turn_id: "x".into(), cancel: first.clone(),
        }));
        assert!(registry.try_register("t2", TurnHandle {
            thread_id: "t2".into(), bot_id: "b2".into(), turn_id: "y".into(), cancel: second.clone(),
        }));
        assert!(registry.cancel_bot("b1").is_some());
        assert!(first.is_cancelled());
        assert!(!second.is_cancelled());
        assert!(registry.is_running("t2"));
    }
}

fn log_store<T>(what: &str, result: crate::store::StoreResult<T>) {
    if let Err(error) = result {
        eprintln!("lodge-base-slice: {what}失败: {error}");
    }
}

/// 启动恢复：running 回合补一条失败的终态，卡作废；不假装还能回答。
pub fn recover(
    registry: &TurnRegistry,
    store: &Store,
    events: &EventBus,
) {
    let _ = registry;
    for turn in store.recover_running() {
        // digest 已落库、turns 行没来得及更新：只补状态，不再写第二条终态。
        match store.turn_has_digest(&turn.thread_id, &turn.turn_id) {
            Ok(true) => {
                log_store(
                    "补齐回合状态",
                    store.end_turn(&turn.thread_id, &turn.turn_id, "completed"),
                );
                log_store("清理审批卡", store.delete_cards_for_turn(&turn.turn_id));
                clear_group_busy(store, events, &turn.thread_id, &turn.turn_id);
            }
            Ok(false) => finish(
                store,
                events,
                &turn.thread_id,
                &turn.bot_id,
                &turn.turn_id,
                TurnOutcome::Failed,
                "基座重启：这一回合没有完成。",
                &TurnUsage::default(),
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                None,
            ),
            Err(error) => {
                eprintln!("lodge-base-slice: 读回合账本失败: {error}");
                finish(
                    store,
                    events,
                    &turn.thread_id,
                    &turn.bot_id,
                    &turn.turn_id,
                    TurnOutcome::Failed,
                    "基座重启：这一回合没有完成。",
                    &TurnUsage::default(),
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                );
            }
        }
    }
}
