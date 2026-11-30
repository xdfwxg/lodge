//! 事件总线：序号、持久化、环形缓冲与 SSE 信封。
//! 帧形状与旧基座一致；`id` 是事件身份，`seq` 只是游标。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::http::HeaderMap;
use axum::response::sse::{Event, KeepAlive, Sse};
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

use crate::store::{now, Store};

const REPLAY_LIMIT: usize = 500;

pub struct EventBus {
    store: Arc<Store>,
    tx: broadcast::Sender<(u64, Value)>,
    last_seq: AtomicU64,
    stream_id: String,
    buffer: Mutex<VecDeque<(u64, Value)>>,
}

impl EventBus {
    /// 序号读不到就起不来：拿 0 顶上会把历史和游标一起重置。
    pub fn new(store: Arc<Store>) -> Result<Arc<Self>, String> {
        let (tx, _) = broadcast::channel(1024);
        let last_seq = store
            .last_seq()
            .map_err(|error| format!("读不到事件序号，拒绝启动：{error}"))?;
        Ok(Arc::new(Self {
            store,
            tx,
            last_seq: AtomicU64::new(last_seq),
            stream_id: uuid::Uuid::new_v4().to_string(),
            buffer: Mutex::new(VecDeque::new()),
        }))
    }

    pub fn last_seq(&self) -> u64 {
        self.last_seq.load(Ordering::SeqCst)
    }

    /// 一条事件只有一次落库与一次广播；seq 在这里分配。
    /// 分配、入环形缓冲、广播在同一把锁里完成：两个回合并发时，广播顺序也必须是 seq 顺序，
    /// 否则订阅端按 `seq <= last` 去重会把先分配、后到达的那条永久丢掉。
    pub fn emit(&self, mut frame: Value) -> u64 {
        let mut buffer = self.buffer.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let seq = self.last_seq.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(object) = frame.as_object_mut() {
            object.insert("seq".into(), json!(seq));
        }
        let thread_id = frame
            .get("threadId")
            .and_then(Value::as_str)
            .or_else(|| frame.get("group").and_then(|group| group.get("threadId")).and_then(Value::as_str))
            .unwrap_or("");
        let kind = frame.get("kind").and_then(Value::as_str).unwrap_or("event");
        let id = frame
            .get("message")
            .and_then(|message| message.get("id"))
            .and_then(Value::as_str)
            .or_else(|| frame.get("group").and_then(|group| group.get("id")).and_then(Value::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let at = frame
            .get("message")
            .and_then(|message| message.get("at"))
            .and_then(Value::as_i64)
            .unwrap_or_else(now);
        if let Err(error) = self.store.append_event(&id, thread_id, seq, at, kind, &frame) {
            // 事件是真相；写失败必须可见。
            eprintln!("lodge-base-slice: 写事件失败: {error}");
        }
        buffer.push_back((seq, frame.clone()));
        while buffer.len() > REPLAY_LIMIT {
            buffer.pop_front();
        }
        let _ = self.tx.send((seq, frame));
        drop(buffer);
        seq
    }

    pub fn subscribe(&self) -> broadcast::Receiver<(u64, Value)> {
        self.tx.subscribe()
    }

    pub fn replay_after(&self, seq: u64) -> Vec<(u64, Value)> {
        self.replay_after_limit(seq, REPLAY_LIMIT * 4)
    }

    fn replay_after_limit(&self, seq: u64, limit: usize) -> Vec<(u64, Value)> {
        // 环形缓冲只留最近 500 条；更早的断线从存储补，不再在缺口处悄悄继续。
        let mut frames = self.store.events_after(seq, limit);
        let mut seen: std::collections::HashSet<u64> = frames.iter().map(|(item, _)| *item).collect();
        {
            let buffer = self.buffer.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            for (item, frame) in buffer.iter() {
                if *item > seq && seen.insert(*item) {
                    frames.push((*item, frame.clone()));
                }
            }
        }
        frames.sort_by_key(|(item, _)| *item);
        frames
    }

    /// 只有同一个 streamId 的游标才能续传；换基座/重启后从头开始。
    pub fn cursor_of(&self, headers: &HeaderMap) -> Option<u64> {
        let raw = headers.get("last-event-id")?.to_str().ok()?;
        let (stream, seq) = raw.rsplit_once(':')?;
        if stream != self.stream_id {
            return None;
        }
        seq.trim().parse::<u64>().ok()
    }

    /// threads：只送这些线程的帧。房间和成员各有自己的订阅，不写就把整条火线送过来，
    /// 每个订阅都要自己过滤一遍——房间一多，同一帧会被解析 N 次。
    pub fn sse(
        self: Arc<Self>,
        headers: HeaderMap,
        threads: Option<Vec<String>>,
    ) -> Sse<impl tokio_stream::Stream<Item = Result<Event, std::convert::Infallible>>> {
        let cursor = self.cursor_of(&headers);
        let from = cursor.unwrap_or(0);
        // 先订阅再取这两个数：订阅之后发出的帧要么在存储里、要么在广播里，不会两边都没有。
        let receiver = self.subscribe();
        let last_seq = self.last_seq();
        let replay_all = self.replay_after(from);
        // “接住了游标”和“中间一帧没丢”是两件事。回放窗口装不下从 from 到现在的全部，
        // 只能补到窗口边界；这时候必须说自己没接全，客户端才会去历史里补，而不是悄悄漏掉中间。
        let complete = replay_complete(from, replay_all.len(), last_seq);
        let hello = json!({
            "kind": "hello",
            "cursor": format!("{}:{}", self.stream_id, last_seq),
            "resumed": cursor.is_some() && complete,
        });
        let threads = threads.filter(|list| !list.is_empty()).map(Arc::new);
        let replay: Vec<(u64, Value)> = replay_all
            .into_iter()
            .filter(|(_, frame)| frame_matches(frame, threads.as_deref()))
            .collect();
        let last = Arc::new(AtomicU64::new(from));
        let stream_id = self.stream_id.clone();
        // hello 必须带事件名：客户端靠 `event: hello` 认出它，读 `resumed` 判断续没续上。
        // 不带名时它只是一条没有 id 的普通帧，客户端会把它丢掉，缺口信号永远不会发生。
        let hello_frame = Event::default().event("hello").data(hello.to_string());
        // 客户端跟不上时不能在缺口处继续悄悄推送：结束这条流，让它带游标重连、按回放补齐。
        let live_filter = threads.clone();
        let live = BroadcastStream::new(receiver)
            .take_while(|item| item.is_ok())
            .filter_map(|item| item.ok())
            .filter(move |(_, frame)| frame_matches(frame, live_filter.as_deref()));
        let stream = tokio_stream::iter(replay)
            .chain(live)
            .filter_map(move |(seq, frame)| {
                let previous = last.fetch_max(seq, Ordering::SeqCst);
                if seq <= previous {
                    return None;
                }
                Some(Ok(Event::default()
                    .id(format!("{}:{}", stream_id, seq))
                    .data(frame.to_string())))
            });
        let hello_stream = tokio_stream::iter(vec![Ok::<Event, std::convert::Infallible>(hello_frame)]);
        Sse::new(hello_stream.chain(stream)).keep_alive(KeepAlive::default())
    }
}

// 一条帧属于哪个线程：message/runtime 直接带 threadId，group 在 group.threadId 里。
// 按线程过滤必须用同一份取法，否则“这帧归谁”会有两套答案。
pub fn frame_thread(frame: &Value) -> Option<&str> {
    frame
        .get("threadId")
        .and_then(Value::as_str)
        // runtime 帧把自己的线程放在 event 里（delta、卡片、终态都是）。
        .or_else(|| frame.get("event").and_then(|event| event.get("threadId")).and_then(Value::as_str))
        .or_else(|| frame.get("group").and_then(|group| group.get("threadId")).and_then(Value::as_str))
}

/// 从 from 到 last_seq 之间的每一条都补到了，才算“接着上次”。
/// 补到的条数少于漏掉的条数（窗口放不下），或游标跑到了最新序号前面（存储被重置），都不算。
pub fn replay_complete(from: u64, replayed: usize, last_seq: u64) -> bool {
    from <= last_seq && replayed as u64 >= last_seq - from
}

/// 这帧要不要送给这个订阅：订阅没写线程就全送；写了就只送本线程的。
pub fn frame_matches(frame: &Value, threads: Option<&Vec<String>>) -> bool {
    match threads {
        None => true,
        Some(list) => frame_thread(frame).is_some_and(|thread| list.iter().any(|item| item == thread)),
    }
}

pub fn message_frame(thread_id: &str, message: Value) -> Value {
    json!({ "kind": "message", "threadId": thread_id, "message": message })
}

pub fn runtime_frame(_thread_id: &str, event: Value) -> Value {
    json!({ "kind": "runtime", "event": event })
}

pub fn group_frame(group: Value) -> Value {
    json!({ "kind": "group", "group": group })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    #[test]
    fn a_reconnect_older_than_the_ring_buffer_is_replayed_from_storage() {
        let path = std::env::temp_dir().join(format!("lodge-events-replay-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let store = Arc::new(Store::open(&path).unwrap());
        let bus = EventBus::new(store).expect("bus");
        for index in 1..=600u64 {
            bus.emit(json!({
                "kind": "message",
                "threadId": "thread-1",
                "message": { "id": format!("m{index}"), "at": index as i64, "text": "x" }
            }));
        }
        let frames = bus.replay_after(0);
        assert_eq!(frames.len(), 600, "older frames come from the store, not the 500-frame buffer");
        assert_eq!(frames.first().unwrap().0, 1);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn concurrent_emits_reach_subscribers_in_seq_order() {
        let path = std::env::temp_dir().join(format!("lodge-events-order-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let store = Arc::new(Store::open(&path).unwrap());
        let bus = EventBus::new(store).expect("bus");
        let mut receiver = bus.subscribe();
        let mut threads = Vec::new();
        for _ in 0..4 {
            let bus = bus.clone();
            threads.push(std::thread::spawn(move || {
                for _ in 0..50 {
                    bus.emit(json!({ "kind": "message", "threadId": "t", "message": { "id": uuid::Uuid::new_v4().to_string(), "at": 1 } }));
                }
            }));
        }
        for thread in threads {
            thread.join().unwrap();
        }
        let mut seen = Vec::new();
        while let Ok((seq, _)) = receiver.try_recv() {
            seen.push(seq);
        }
        assert_eq!(seen.len(), 200, "每条事件都要到达订阅者");
        let mut sorted = seen.clone();
        sorted.sort_unstable();
        assert_eq!(seen, sorted, "广播顺序必须就是 seq 顺序");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_replay_shorter_than_the_missed_range_is_not_a_resume() {
        let path = std::env::temp_dir().join(format!("lodge-events-window-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let store = Arc::new(Store::open(&path).unwrap());
        let bus = EventBus::new(store).expect("bus");
        // 超过存储窗口（2000）加环形缓冲（500）：再多的帧补不回来。
        for index in 1..=2600u64 {
            bus.emit(json!({ "kind": "message", "threadId": "t", "message": { "id": format!("m{index}"), "at": index as i64 } }));
        }
        let window = bus.replay_after_limit(0, 10);
        assert!(window.len() < 2600, "窗口装不下全部");
        assert!(!replay_complete(0, window.len(), bus.last_seq()), "窗口装不下就不是续上");
        // 没超过窗口：这才是真的接上了。
        let recent = bus.replay_after(2500);
        assert!(replay_complete(2500, recent.len(), bus.last_seq()));
        // 游标跑到最新序号前面（存储被重置）同样不算接上。
        assert!(!replay_complete(bus.last_seq() + 5, 0, bus.last_seq()));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_thread_filter_only_lets_its_own_frames_through() {
        let message = json!({ "kind": "message", "threadId": "t1", "message": { "id": "m1" } });
        let runtime = json!({ "kind": "runtime", "event": { "threadId": "t2", "type": "turn.completed" } });
        let group = json!({ "kind": "group", "group": { "id": "g1", "threadId": "t1" } });
        let hello = json!({ "kind": "hello" });
        let filter = Some(vec!["t1".to_string()]);
        assert!(frame_matches(&message, filter.as_ref()));
        assert!(frame_matches(&group, filter.as_ref()));
        assert!(!frame_matches(&runtime, filter.as_ref()), "别的线程的帧不该送");
        assert!(!frame_matches(&hello, filter.as_ref()), "没有线程的帧也不送");
        assert!(frame_matches(&runtime, None), "不写线程就照旧全送");
        assert_eq!(frame_thread(&group), Some("t1"));
        assert_eq!(frame_thread(&runtime), Some("t2"), "runtime 帧的线程在 event 里");
    }
}
