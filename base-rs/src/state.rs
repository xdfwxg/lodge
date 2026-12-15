//! 组合根：store、事件总线、回合注册表、发现器在这里装配一次。
//! 入口只拿装配好的 App，不自己连数据库或创建驱动。

use std::sync::Arc;

use crate::drivers::DriverKind;
use crate::events::EventBus;
use crate::selfcheck::SelfCheck;
use crate::store::Store;
use crate::turns::{recover, TurnRegistry};

pub struct App {
    pub store: Arc<Store>,
    pub events: Arc<EventBus>,
    pub turns: Arc<TurnRegistry>,
    /// 审批端点单独的监听端口：沙箱只放行这一个端口，引擎碰不到产品 API。
    pub approval_port: u16,
    /// 群/成员的生命周期与开局互斥：删除和开始不能同时穿过。
    pub lifecycle: std::sync::Mutex<()>,
    /// 出口代理：None 表示显式关闭（LODGE_EGRESS=off）。
    pub egress: Option<crate::egress::Egress>,
    /// 只放行模型厂商的第二个出口：房间声明“只连模型”时用它。
    pub egress_model: Option<crate::egress::Egress>,
    pub fake: bool,
    /// 启动自检的结果：不过就拒绝开新回合，并把原因说清。
    pub self_check: SelfCheck,
}

impl App {
    pub fn new(
        store: Store,
        fake: bool,
        egress: Option<crate::egress::Egress>,
        egress_model: Option<crate::egress::Egress>,
        self_check: SelfCheck,
        approval_port: u16,
        turns: Arc<TurnRegistry>,
    ) -> Arc<Self> {
        let store = Arc::new(store);
        // 序号读不到就不启动：从这里出去的每个 seq 都要接在历史后面。
        let events = match EventBus::new(store.clone()) {
            Ok(events) => events,
            Err(error) => {
                eprintln!("lodge-base-slice: {error}");
                std::process::exit(1);
            }
        };
        // 出口代理只拿得到注册表：把总线接上，代理的拒绝才能进时间线。
        turns.attach_events(events.clone());
        recover(&turns, &store, &events);
        crate::sandbox::clean_stale_scratch();
        sweep_engine_homes(&store);
        if !self_check.ok() {
            eprintln!("lodge-base-slice: 自检没通过：{}", self_check.all_problems().join("；"));
        }
        Arc::new(Self {
            store,
            events,
            turns,
            approval_port,
            lifecycle: std::sync::Mutex::new(()),
            egress,
            egress_model,
            fake,
            self_check,
        })
    }
}

/// 驱动由 bot 的实例决定；没有实现的驱动诚实失败，不静默换成别的。
pub fn driver_kind_of(bot: &serde_json::Value) -> DriverKind {
    let instance = bot
        .get("modelSelection")
        .and_then(|selection| selection.get("instanceId"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let instance_id = instance;
    match instance {
        "fake" => DriverKind::Fake,
        // 一台引擎怎么驱动由它的画像声明：常驻 RPC 走自己的协议模块，其余走通用驱动。
        _ => match crate::drivers::profiles::find(instance_id) {
            Some(profile) if profile.driver == crate::drivers::profiles::ProfileDriver::PiRpc => {
                DriverKind::Pi
            }
            Some(profile) if profile.driver == crate::drivers::profiles::ProfileDriver::Acp => {
                DriverKind::Acp(profile.id)
            }
            Some(profile) => DriverKind::ExecJson(profile.id),
            None => DriverKind::Unsupported,
        },
    }
}

/// 引擎家目录按 bot id 命名，里面可能有拷进去的登录配置。bot 删了（或库重建了）目录不能留。
/// 读不到 bot 列表就一个都不删：不确定的时候什么都不动。
fn sweep_engine_homes(store: &Store) {
    let dir = store.dir().join("engines");
    let Ok(entries) = std::fs::read_dir(&dir) else { return };
    let Ok(bots) = store.bots() else { return };
    let live: std::collections::HashSet<String> = bots
        .iter()
        .filter_map(|bot| bot.get("id").and_then(serde_json::Value::as_str).map(str::to_string))
        .collect();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if live.contains(&name) {
            continue;
        }
        if let Err(error) = std::fs::remove_dir_all(entry.path()) {
            eprintln!("lodge-base-slice: 孤儿引擎家目录没删掉 {}: {error}", entry.path().display());
        }
    }
}
