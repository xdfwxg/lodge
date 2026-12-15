//! 回合开始的用例：选人、校验租约、占用线程、起驱动。
//! HTTP 只负责解析与错误映射；这条流程不属于「房间」也不属于「路由」。

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::drivers::{self, DriverContext, DriverKind};
use crate::events::{group_frame, runtime_frame};
use crate::model::{
    lease_approval, lease_contract_tools, lease_limits, lease_mcp_auto, lease_mcp_servers,
    lease_network, native_tools_of, work_copy_writable, Lease, TurnOutcome, TurnUsage,
};
use crate::sandbox::{Network, TurnInputs, TurnSandbox};
use crate::session::{SessionContext, SessionInputs};
use crate::state::{driver_kind_of, App};
use crate::turns::{settle, CancelToken, TurnHandle};

pub struct StartTurn {
    pub group_id: String,
    pub text: String,
    pub send_id: String,
    pub mentions: Vec<String>,
    /// 产品给的不透明会话范围（一次活、一轮讨论）；基座只比较，不解释。
    pub session_scope: String,
    /// 这一回合要读的输入组；基座只解析组和附件名，不认房间或消息。
    pub input_groups: Vec<String>,
}

pub struct Started {
    pub thread_id: String,
    pub message_id: String,
    pub send_id: String,
}

// 平台自己的 MCP 工具随引擎进程在回合沙箱里。把“你在沙箱里”作为平台事实交给它：
// 工具回连基座失败时，只有在这个标记下才允许直接跑工作区里的渲染器副本——
// 副本是成员可改的，不能在沙箱外跑；在同一个沙箱里跑，权限不比成员自己跑更多。
fn mark_sandboxed_platform_mcp(mut server: Value) -> Value {
    if let Some(object) = server.as_object_mut() {
        if !matches!(object.get("env"), Some(Value::Object(_))) {
            object.insert("env".to_string(), json!({}));
        }
        if let Some(values) = object.get_mut("env").and_then(Value::as_object_mut) {
            values.insert("LODGE_IN_TURN_SANDBOX".to_string(), json!("1"));
        }
    }
    server
}

#[derive(Debug)]
pub enum StartError {
    NotFound(String),
    Conflict(String),
    BadRequest(String),
    Internal(String),
}

pub fn start_turn(app: &Arc<App>, request: StartTurn) -> Result<Started, StartError> {
    // 全局前置条件（沙箱）立不起来就不开回合；引擎专属前置条件（Pi 的扩展入口）
    // 等认出这一轮的引擎再挡，不能因为可选的 Pi 没装或坏了就挡住别的引擎。
    if let Some(refusal) = app.self_check.global_refusal() {
        return Err(StartError::Conflict(refusal));
    }
    if request.text.trim().is_empty() {
        return Err(StartError::BadRequest("消息不能为空".to_string()));
    }
    // 与删除互斥：删除先拿到锁，就不会有一个开局穿过删除把群重新写回来。
    let _lifecycle = app
        .lifecycle
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let group = app
        .store
        .group(&request.group_id)
        .map_err(StartError::Internal)?
        .ok_or_else(|| StartError::NotFound("没有这个群".to_string()))?;
    let thread_id = group
        .get("threadId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let message_id = Uuid::new_v4().to_string();
    // 同一 group + sendId 已经受理过，就不再起第二个回合：
    // 房间的重投（响应丢了、续接重试）拿到的是同一份受理。
    // failed/stopped 等终态不挡下一次尝试，同一意图仍然能重跑。
    if !request.send_id.is_empty() {
        if let Some(receipt) = app
            .store
            .send_receipt(&request.group_id, &request.send_id)
            .map_err(StartError::Internal)?
        {
            if receipt.thread_id == thread_id
                && (receipt.status == "running" || receipt.status == "completed")
            {
                return Ok(Started {
                    thread_id: receipt.thread_id,
                    message_id: receipt.message_id,
                    send_id: request.send_id,
                });
            }
        }
    }

    let member_ids: Vec<String> = group
        .get("memberIds")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    let mut mentioned: Option<String> = None;
    for id in &request.mentions {
        if !member_ids.is_empty() && !member_ids.iter().any(|member| member == id) {
            continue;
        }
        if app.store.bot(id).map_err(StartError::Internal)?.is_some() {
            mentioned = Some(id.clone());
            break;
        }
    }
    let bot_id = mentioned
        .or_else(|| {
            group
                .get("defaultResponder")
                .and_then(|value| value.get("botId"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| member_ids.first().cloned())
        .unwrap_or_default();
    let bot = app
        .store
        .bot(&bot_id)
        .map_err(StartError::Internal)?
        .ok_or_else(|| StartError::NotFound("这个群没有可用的成员身体".to_string()))?;
    // 回合归属：只有群里的成员能替这个群说话。默认应答者也可能指向被移出的身体，
    // 不因为它在成员表的第一个之前就先信它。
    if !member_ids.is_empty() && !member_ids.iter().any(|id| id == &bot_id) {
        return Err(StartError::BadRequest(
            "这个成员不在这群成员里；先把他加进群，再派任务".to_string(),
        ));
    }
    // 引擎专属前置条件：Pi 必须在装好且认 -e 时才能开；别的引擎不受 Pi 缺失影响。
    let kind = driver_kind_of(&bot);
    if let Some(refusal) = app.self_check.refusal_for(matches!(kind, DriverKind::Pi)) {
        return Err(StartError::Conflict(refusal));
    }

    // 叫停是投递边界：被 hold 的成员不能被一条消息重新叫起来。
    let held = group
        .get("holds")
        .and_then(|holds| holds.get(&bot_id))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if held {
        return Err(StartError::Conflict("这个成员被叫停了；先继续，再派任务".to_string()));
    }

    let settings = bot.get("settings").cloned().unwrap_or(Value::Null);
    // 租约写错就拒绝开局，不按默认值猜：拼错的 network/profile/工具选择器都是另一种边界。
    if let Some(problem) = crate::model::lease_problem(&settings) {
        return Err(StartError::BadRequest(problem));
    }
    let lease = Lease::from_settings(&settings);

    let turn_id = Uuid::new_v4().to_string();
    let cancel = CancelToken::new();
    let started = app.turns.try_register(
        &thread_id,
        TurnHandle {
            thread_id: thread_id.clone(),
            bot_id: bot_id.clone(),
            turn_id: turn_id.clone(),
            cancel: cancel.clone(),
        },
    );
    if !started {
        return Err(StartError::Conflict("这一轮还在跑；先等它结束".to_string()));
    }
    // 墙上截止时刻：审批端点的等待不能超过它，回合结束时未答复的卡按拒绝收口。
    let started_at_ms = crate::store::now().max(0) as u64;
    let budget = crate::model::budget_of(&settings);
    let deadline_at = started_at_ms + budget.max_ms;
    app.turns.record_deadline(&turn_id, deadline_at);
    // 活体事实从第一秒就有：模型请求已开、工具没跑、还没有输出。
    // 队列不在这里：基座不拥有待派发消息，排队长度属于房间自己的投影。
    app.turns.start_heartbeat(&turn_id, &budget, started_at_ms, deadline_at);
    if let Err(error) = app.store.start_turn(&thread_id, &bot_id, &turn_id) {
        app.turns.cancel(&thread_id);
        return Err(StartError::Internal(error));
    }
    if !request.send_id.is_empty() {
        // 收据是幂等事实；写失败要可见，但不能把一个已经开始的回合判死。
        if let Err(error) = app.store.put_send_receipt(
            &request.group_id,
            &request.send_id,
            &thread_id,
            &message_id,
            &turn_id,
            "running",
        ) {
            eprintln!("lodge-base-slice: 记录投递幂等键失败: {error}");
        }
    }

    app.events.emit(runtime_frame(
        &thread_id,
        json!({
            "threadId": thread_id,
            "botId": bot_id,
            "turnId": turn_id,
            "type": "turn.started",
        }),
    ));
    // 每五秒报一次活体事实；监督面用模型/工具/最后输出判断“是不是还在做事”，
    // 不再靠“读到一行输出”猜。回合没了就自己停。
    let heartbeat_app = app.clone();
    let heartbeat_thread = thread_id.clone();
    let heartbeat_bot = bot_id.clone();
    let heartbeat_turn = turn_id.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(5));
        tick.tick().await;
        loop {
            tick.tick().await;
            if heartbeat_app.turns.turn_of(&heartbeat_turn).is_none() {
                break;
            }
            let Some(heartbeat) = heartbeat_app.turns.heartbeat(&heartbeat_turn) else { break };
            heartbeat_app.events.emit(runtime_frame(
                &heartbeat_thread,
                json!({
                    "threadId": heartbeat_thread.clone(),
                    "botId": heartbeat_bot.clone(),
                    "turnId": heartbeat_turn.clone(),
                    "type": "turn.heartbeat",
                    "heartbeat": heartbeat,
                }),
            ));
        }
    });
    let mut busy = group.clone();
    busy["working"] = json!(true);
    busy["busyBotId"] = json!(bot_id);
    busy["busyTurnId"] = json!(turn_id);
    if let Err(error) = app.store.upsert_group(&busy) {
        // 群忙碌态是派生状态；写失败要可见，但不该把一个已经开始的回合判死。
        eprintln!("lodge-base-slice: 记录群忙碌失败: {error}");
    }
    app.events.emit(group_frame(busy));

    let model = bot
        .get("modelSelection")
        .and_then(|selection| selection.get("model"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    // settings 是产品自己的袋子；基座只读它需要的几项，其余原样保管。
    // `soul` 是系统提示在这个袋子里的名字：基座只把它交给引擎，不看内容，也不解释角色。
    let system = settings
        .get("soul")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    // 技能按需读：提示词里只放清单，正文随上下文交给驱动（pi 由 use_skill 工具取）。
    let skills = match app.store.bot_skill_pairs(&bot_id) {
        Ok(pairs) => pairs,
        Err(error) => {
            eprintln!("lodge-base-slice: 读技能失败: {error}");
            Vec::new()
        }
    };
    let native_tools = native_tools_of(&settings);
    let auto_mcp_servers: Vec<String> = lease_mcp_auto(&settings)
        .into_iter()
        .filter(|name| name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-'))
        .collect();
    let exclude_tools = crate::model::exclude_tools_of(&settings);
    // 工作目录属于成员身体：同一个群里可能同时有彼此不同的工作副本。
    // 成员没有声明才退回群目录；都没有就 /tmp（不猜）。
    let cwd = settings
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            group
                .get("cwd")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| std::env::temp_dir().to_string_lossy().into_owned());
    // 别人的工作副本：同房和其他房间一视同仁——房间边界不是读边界。
    // 这里只指出路径，读隔离连同基座数据目录、凭据表一起由边界值自己算。
    let mut other_worktrees = Vec::new();
    match app.store.bots() {
        Ok(bots) => {
            for other in bots {
                let id = other.get("id").and_then(Value::as_str).unwrap_or("");
                if id.is_empty() || id == bot_id {
                    continue;
                }
                if let Some(path) = other
                    .get("settings")
                    .and_then(|settings| settings.get("cwd"))
                    .and_then(Value::as_str)
                    .filter(|path| !path.is_empty() && *path != cwd)
                {
                    other_worktrees.push(path.to_string());
                }
            }
        }
        Err(error) => eprintln!("lodge-base-slice: 读成员工作目录失败: {error}"),
    }
    // 成员的声明优先：none 整轮不出网；model 只走“只放行模型厂商”的代理；
    // 没声明才走默认白名单。要代理却没有代理就失败，不在沙箱里静默放开。
    let declared = lease_network(&settings).unwrap_or("");
    let network = match network_for(
        declared,
        app.egress.as_ref().map(|proxy| proxy.port),
        app.egress_model.as_ref().map(|proxy| proxy.port),
        crate::sandbox::enabled(),
    ) {
        Ok(network) => network,
        Err(reason) => {
            settle(
                &app.turns,
                &app.store,
                &app.events,
                &thread_id,
                &bot_id,
                &turn_id,
                TurnOutcome::Failed,
                reason,
                &TurnUsage::default(),
            );
            return Ok(Started {
                thread_id,
                message_id: message_id.clone(),
                send_id: request.send_id,
            });
        }
    };
    let strict = crate::model::lease_strict(&settings);
    let (file_bytes, processes) = lease_limits(&settings);
    let processes = processes.map(|value| value as u32);
    let approval_mode = lease_approval(&settings)
        .filter(|mode| *mode == "ask" || *mode == "auto")
        .unwrap_or("ask")
        .to_string();
    // 只挂这个 bot 声明的、库里有且启用的服务器；名字不对就跳过并记一笔。
    // MCP 工具按真名声明和审批，不经过 codemode 这层壳：
    // 壳会把所有工具变成同一个名字，审批看不到真实工具，角色规则也失准。
    let mut servers = serde_json::Map::new();
    let mut mcp_tools = Vec::new();
    // 平台自己的 MCP 服务器脚本可能放在产品目录里：严格档要放行服务器声明的读根，
    // 否则服务器起不来，工具在列表里但一调就报错（真房：规划师拿不到判定工具）。
    let mut mcp_reads: Vec<std::path::PathBuf> = Vec::new();
    for name in lease_mcp_servers(&settings) {
        match app.store.mcp_server(&name) {
            Ok(Some(mut server)) => {
                if let Some(roots) = server.get("readRoots").and_then(Value::as_array) {
                    for root in roots {
                        if let Some(path) = root.as_str().filter(|path| !path.is_empty()) {
                            mcp_reads.push(std::path::PathBuf::from(path));
                        }
                    }
                }
                if server.get("enabled").and_then(Value::as_bool) == Some(false) {
                    continue;
                }
                if let Some(object) = server.as_object_mut() {
                    object.remove("name");
                    object.insert("exposure".to_string(), json!("direct"));
                }
                // 只有声明过的工具进这一回合的工具面；没声明的不出现。
                mcp_tools.push(format!("mcp__{name}__*"));
                servers.insert(name, server);
            }
            Ok(None) => eprintln!("lodge-base-slice: 成员要挂的 MCP 服务器不在库里: {name}"),
            Err(error) => eprintln!("lodge-base-slice: 读 MCP 服务器失败: {error}"),
        }
    }
    // 引擎自己有审批通道的（pi 的扩展、ACP 的权限请求），MCP 工具已经会先问；
    // 没有通道的，由基座网关在转发前问同一个端点——一视同仁，但不重复问两遍。
    // 引擎控制面是启动条件，不是用户网站：不允许出网、或只允许模型出口时，
    // 不能悄悄起一个只会撞墙的进程。换引擎或放开网络，由产品决定。
    let model_only = matches!(&network, Network::Proxy { port } if app.egress_model.as_ref().is_some_and(|proxy| proxy.port == *port));
    if (matches!(&network, Network::None) || model_only) && !control_hosts_of(kind).is_empty() {
        let hosts = control_hosts_of(kind);
        let why = if matches!(&network, Network::None) {
            "这一轮不允许出网"
        } else {
            "这一轮只允许连模型"
        };
        settle(
            &app.turns,
            &app.store,
            &app.events,
            &thread_id,
            &bot_id,
            &turn_id,
            TurnOutcome::Failed,
            &format!(
                "这个引擎要连控制面（{}）；{why}。换一台引擎，或放开这一轮的网络。",
                hosts.join("、")
            ),
            &TurnUsage::default(),
        );
        return Ok(Started {
            thread_id,
            message_id: message_id.clone(),
            send_id: request.send_id,
        });
    }
    // 会话指纹用实际会跑的模型：没选模型时是画像的默认值，不是空串。
    let effective_model = if model.trim().is_empty() {
        let profile_id = match kind {
            DriverKind::Pi => Some("pi"),
            DriverKind::ExecJson(id) | DriverKind::Acp(id) => Some(id),
            _ => None,
        };
        profile_id
            .and_then(crate::drivers::profiles::find)
            .map(|profile| profile.default_model.to_string())
            .unwrap_or_default()
    } else {
        model.clone()
    };
    let native_approval = match kind {
        DriverKind::Pi => true,
        DriverKind::ExecJson(id) | DriverKind::Acp(id) => crate::drivers::profiles::find(id)
            .map(|profile| profile.capabilities.approval_review)
            .unwrap_or(false),
        _ => false,
    };
    // 沙箱能连回基座才问得了：network none 时连回环都不通，闸门不装，
    // 那些工具照旧只跑在“没有网络”的边界里（基座不假装问过谁）。
    let gate_approval = approval_mode == "ask" && !native_approval && !matches!(network, Network::None);
    // MCP 提供方（比如电脑操作桥）如果在本机回环上，沙箱只放行它的端口；
    // 端口是声明的一部分，不是另开一个网络。网关要回问基座，只放行审批端口；
    // 产品 API 端口不进沙箱，引擎碰不到受限执行和文件端点。
    let mut local_ports: Vec<u16> = servers
        .values()
        .filter_map(|server| server.get("url").and_then(Value::as_str))
        .filter_map(loopback_port)
        .collect();
    if gate_approval {
        local_ports.push(app.approval_port);
    }
    local_ports.sort();
    local_ports.dedup();
    // 同一个审批去处：MCP 网关和 shell 薄壳都用这一份（同一张卡、同一个回答通道）。
    let approval = gate_approval.then(|| crate::approval::Approval {
        url: format!("http://127.0.0.1:{}/api/approvals", app.approval_port),
        thread_id: thread_id.clone(),
        bot_id: bot_id.clone(),
        turn_id: turn_id.clone(),
    });

    // 契约工具由 Lodge 声明前缀；基座只做透传，不认“哪个服务器是判定工具”。
    let contract_tools = lease_contract_tools(&settings);
    // 严格档的读白名单要知道引擎装在哪：pi / claude / codex 各用各的入口。
    let engine_binary = match kind {
        DriverKind::ExecJson(id) | DriverKind::Acp(id) => crate::drivers::profiles::find(id)
            .and_then(crate::drivers::profile_binary),
        _ => crate::discovery::pi_binary(),
    };
    // 引擎自己的控制面（Codex 的 chatgpt.com / ab.chatgpt.com）是它能启动的条件，
    // 不是用户声明的网站；只在有出口代理时并入，network=none 时仍然整轮不出网。
    // 实际落下去的清单记进回合边界，复现包据此对账“声明 vs 实际”。
    let sites = with_control_hosts(crate::model::lease_sites(&settings), kind, &network);
    app.turns.record_sites(&turn_id, sites.clone());
    let allow_work_write = work_copy_writable(&settings);
    // 输入组先解析成具体文件：组或文件不在了，这一回合在起驱动之前就诚实失败。
    let input_files = crate::inputs::files_for_groups(&app.store, &request.input_groups)
        .map_err(StartError::BadRequest)?;
    let input_roots = crate::inputs::roots_of(&input_files);
    // proxy 既有“只连模型”也有“按网站清单”，指纹不能把两种权限当成同一种。
    let network_label = format!(
        "{}:{}",
        lease_network(&settings).unwrap_or("default"),
        network.label()
    );
    // 落在进程里的驱动先立边界：立不起来就让这一回合诚实失败，不裸跑。
    let sandbox = if matches!(kind, DriverKind::Pi | DriverKind::ExecJson(_) | DriverKind::Acp(_)) {
        match TurnSandbox::plan(TurnInputs {
            turn_id: turn_id.clone(),
            work: cwd.clone(),
            other_worktrees: other_worktrees.clone(),
            base_dir: app.store.dir().display().to_string(),
            home: crate::platform::home_dir(),
            network,
            file_bytes,
            processes,
            strict,
            // 副本能不能写由调用方声明（`workCopy`）；基座不从工具名单里猜。
            allow_work_write,
            engine_binary: engine_binary.clone(),
            mcp_reads: mcp_reads.clone(),
            local_ports,
            // 每位成员一份会话目录：同一个线程的下一个回合接着上一回合说。
            // 它在基座数据目录里；沙箱只放开这一份，其余仍读不到。
            session_home: Some(app.store.dir().join("engines").join(&bot_id)),
            input_roots,
        }) {
            Ok(mut sandbox) => {
                if crate::model::lease_denials(&settings) && cfg!(target_os = "macos") {
                    sandbox.enable_denials(format!("lodge-deny-{turn_id}"));
                }
                Some(sandbox)
            }
            Err(reason) => {
                settle(
                    &app.turns,
                    &app.store,
                    &app.events,
                    &thread_id,
                    &bot_id,
                    &turn_id,
                    TurnOutcome::Failed,
                    &format!("这一回合需要沙箱，但{reason}；先修好再跑。"),
                    &TurnUsage::default(),
                );
                return Ok(Started {
                    thread_id,
                    message_id: message_id.clone(),
                    send_id: request.send_id,
                });
            }
        }
    } else {
        None
    };
    // 外部服务器一律走基座网关：结果按预算裁、全文落在回合目录、工具面封顶。
    // 网关是基座自己的可执行文件，沙箱里由驱动拉起；URL 型服务器前面再加一层传输桥，
    // 两种传输走同一套规则（桥只搬字，策略在网关里）。桥脚本按需落到回合目录，不留在用户目录。
    // 平台自己的判定工具由 Lodge 声明 `gated: false`，不过外部网关：它有回执握手，也不该多出一只手。
    let mcp_json = if servers.is_empty() {
        None
    } else {
        let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("lodge-base-slice"));
        let spill = sandbox
            .as_ref()
            .map(|sandbox| sandbox.scratch().join("mcp"))
            .unwrap_or_else(|| std::env::temp_dir().join("lodge-mcp"));
        let needs_bridge = servers.values().any(|server| {
            !crate::mcp_gate::platform_owned(server) &&
                server.get("command").and_then(Value::as_str).is_none()
                && server.get("url").and_then(Value::as_str).is_some_and(|url| !url.trim().is_empty())
        });
        let bridge = if needs_bridge {
            let root = sandbox
                .as_ref()
                .map(|sandbox| sandbox.scratch().to_path_buf())
                .unwrap_or_else(std::env::temp_dir);
            let path = root.join("mcp-http-bridge.mjs");
            match std::fs::create_dir_all(&root)
                .and_then(|_| std::fs::write(&path, crate::mcp_gate::BRIDGE_SCRIPT))
            {
                Ok(()) => Some(path),
                Err(error) => {
                    eprintln!("lodge-base-slice: 传输桥写不出来，URL 型 MCP 服务器这一回合不挂：{error}");
                    None
                }
            }
        } else {
            None
        };
        let wrapped = servers
            .into_iter()
            .filter(|(name, server)| {
                // URL 型服务器需要传输桥；桥没落盘就这一回合不挂，绝不把原始地址直接交给成员
                // （那等于绕过网关的预算、工具封顶和全文落盘）。
                let url = server.get("url").and_then(Value::as_str).unwrap_or("").trim();
                let is_url = server.get("command").and_then(Value::as_str).is_none() && !url.is_empty();
                if is_url && bridge.is_none() && !crate::mcp_gate::platform_owned(server) {
                    eprintln!("lodge-base-slice: MCP 服务器 {name} 是 URL 型且传输桥不可用，这一回合不挂");
                    return false;
                }
                true
            })
            .map(|(name, mut server)| {
                // 服务器自己声明不过网关（平台自己的判定工具）；基座只认这个字段，不认名字。
                let platform_owned = crate::mcp_gate::platform_owned(&server);
                if let Some(object) = server.as_object_mut() {
                    object.remove("gated");
                }
                let spec = if platform_owned {
                    if sandbox.is_some() {
                        mark_sandboxed_platform_mcp(server)
                    } else {
                        server
                    }
                } else {
                    // 工作区已经同意的提供方（`mcp.auto`）沿用同一份声明：不再逐条问。
                    let ask = approval
                        .as_ref()
                        .filter(|_| !auto_mcp_servers.contains(&name));
                    crate::mcp_gate::wrap_server(
                        &name,
                        &server,
                        &exe,
                        &spill,
                        bridge.as_deref(),
                        ask,
                    )
                };
                (name, spec)
            })
            .collect::<serde_json::Map<String, Value>>();
        Some(json!({ "mcpServers": wrapped }).to_string())
    };
    // 这一次活的会话键：范围由产品给，指纹只收稳定事实；工作目录不同也不能续。
    let driver_id = match kind {
        DriverKind::Pi => "pi",
        DriverKind::ExecJson(id) | DriverKind::Acp(id) => id,
        DriverKind::Fake => "fake",
        DriverKind::Unsupported => "unsupported",
    };
    let work_dir = sandbox
        .as_ref()
        .map(|sandbox| sandbox.work().display().to_string())
        .unwrap_or_else(|| cwd.clone());
    let fingerprint = crate::session::fingerprint(&SessionInputs {
        driver: driver_id,
        model: &effective_model,
        system: &system,
        skills: &skills,
        native_tools: &native_tools,
        mcp_tools: &mcp_tools,
        contract_tools: &contract_tools,
        exclude_tools: &exclude_tools,
        auto_mcp_servers: &auto_mcp_servers,
        approval_mode: &approval_mode,
        sandbox_on: sandbox.is_some(),
        strict,
        work_dir: &work_dir,
        allow_work_write,
        sites: &sites,
        network: &network_label,
    });
    let session = SessionContext {
        scope: request.session_scope.trim().to_string(),
        fingerprint,
        work_dir,
    };
    // 没有会话事实的驱动也要在 digest 里说清“这一回合没有续跑”，不留下空白让人猜。
    app.turns.record_session(
        &turn_id,
        json!({ "resumed": false, "reason": "unsupported" }),
    );
    // 边界是这一回合的事实，先记进回合账本；落终态时随 digest 进证据。
    if let Some(mut grant) = sandbox.as_ref().map(|sandbox| sandbox.grant()) {
        // 这一回合声明的网站清单也是边界事实：复现包拿它对账“声明 vs 实际”。
        grant["sites"] = json!(sites.clone());
        app.turns.record_grant(&turn_id, grant);
    }
    // 回执里原样带回这一回合生效的租约：业务对照它就知道实际拿到了什么。
    app.turns.record_lease(&turn_id, settings.get("lease").cloned().unwrap_or(Value::Null));
    // 扩展来源指纹：技能正文与 MCP 配置各自的 sha256，复现包据此说清用的是哪一版。
    let mut skill_sources: Vec<Value> = skills
        .iter()
        .map(|(name, text)| json!({ "name": name, "sha256": crate::session::sha256_hex(text) }))
        .collect();
    skill_sources.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    let mcp_source = mcp_json
        .as_deref()
        .map(|text| json!({ "sha256": crate::session::sha256_hex(text) }));
    let input_sources: Vec<Value> = input_files
        .iter()
        .map(|file| {
            json!({
                "group": file.group,
                "name": file.name,
                "mime": file.mime,
                "sha256": file.sha256,
            })
        })
        .collect();
    app.turns.record_sources(
        &turn_id,
        json!({ "skills": skill_sources, "mcp": mcp_source, "inputs": input_sources }),
    );
    drivers::spawn(
        app.clone(),
        kind,
        DriverContext {
            thread_id: thread_id.clone(),
            bot_id,
            turn_id,
            prompt: request.text,
            system,
            skills,
            model,
            inputs: input_files,
            sandbox,
            native_tools,
            mcp_tools,
            contract_tools,
            auto_mcp_servers,
            mcp_json,
            exclude_tools,
            budget,
            started_at: std::time::Instant::now(),
            approval_mode,
            session,
            lease,
            cancel,
            turns: Arc::clone(&app.turns),
        },
    );

    Ok(Started {
        thread_id,
        message_id: message_id.clone(),
        send_id: request.send_id,
    })
}

fn control_hosts_of(kind: DriverKind) -> &'static [&'static str] {
    match kind {
        DriverKind::ExecJson(id) | DriverKind::Acp(id) => crate::drivers::profiles::find(id)
            .map(|profile| profile.capabilities.control_hosts)
            .unwrap_or(&[]),
        _ => &[],
    }
}

/// 引擎声明的控制面主机（Codex 要连 chatgpt.com / ab.chatgpt.com）是它能启动的条件，
/// 不是用户声明的网站。只在有出口代理时并入；network=none 时仍然整轮不出网。
fn with_control_hosts(mut sites: Vec<String>, kind: DriverKind, network: &Network) -> Vec<String> {
    if matches!(network, Network::None) {
        return sites;
    }
    for host in control_hosts_of(kind) {
        let host = host.trim().to_ascii_lowercase();
        if !host.is_empty() && !sites.iter().any(|site| site.eq_ignore_ascii_case(&host)) {
            sites.push(host);
        }
    }
    sites
}

/// MCP 给的 URL 如果落在本机回环，返回端口；只认 127.0.0.1 / localhost / ::1。
fn loopback_port(url: &str) -> Option<u16> {
    let rest = url.split_once("://")?.1;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host_port = authority.rsplit_once('@').map(|(_, host)| host).unwrap_or(authority);
    if let Some(inner) = host_port.strip_prefix('[') {
        let (host, tail) = inner.split_once(']')?;
        return matches!(host.to_ascii_lowercase().as_str(), "::1")
            .then(|| tail.strip_prefix(':')?.parse().ok())?;
    }
    let (host, port) = host_port.rsplit_once(':')?;
    matches!(host.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost")
        .then(|| port.parse().ok())?
}

/// 这一回合的出口。声明优先；要代理却没有代理就失败，不在沙箱里静默放开。
fn network_for(
    declared: &str,
    egress: Option<u16>,
    model_egress: Option<u16>,
    sandbox: bool,
) -> Result<Network, &'static str> {
    match declared {
        "none" => Ok(Network::None),
        "model" => model_egress
            .map(|port| Network::Proxy { port })
            .ok_or("这一回合声明只连模型，但基座没有模型出口代理；先修好再跑。"),
        _ => match egress {
            Some(port) => Ok(Network::Proxy { port }),
            None if !sandbox => Ok(Network::Open),
            None => Err("出口代理关着，这一回合没有网络边界；先开代理，或关掉沙箱再跑。"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::{network_for, with_control_hosts};
    use crate::drivers::DriverKind;
    use crate::sandbox::Network;

    #[test]
    fn platform_mcp_gets_the_sandbox_marker_and_keeps_its_own_env() {
        let marked = super::mark_sandboxed_platform_mcp(serde_json::json!({
            "command": "node",
            "env": { "LODGE_BASE_URL": "http://127.0.0.1:8799" },
        }));
        assert_eq!(marked["env"]["LODGE_IN_TURN_SANDBOX"], "1");
        assert_eq!(marked["env"]["LODGE_BASE_URL"], "http://127.0.0.1:8799");
        // 没有 env 的平台工具也要拿到这个事实。
        let bare = super::mark_sandboxed_platform_mcp(serde_json::json!({ "command": "node" }));
        assert_eq!(bare["env"]["LODGE_IN_TURN_SANDBOX"], "1");
    }

    #[test]
    fn only_loopback_mcp_urls_become_local_ports() {
        use super::loopback_port;
        assert_eq!(loopback_port("http://127.0.0.1:8897/mcp"), Some(8897));
        assert_eq!(loopback_port("http://localhost:8897/sse"), Some(8897));
        assert_eq!(loopback_port("http://[::1]:8897/mcp"), Some(8897));
        assert_eq!(loopback_port("https://example.com:8897/mcp"), None);
        assert_eq!(loopback_port("http://127.0.0.1/mcp"), None);
    }

    #[test]
    fn a_turn_without_network_gets_no_network() {
        assert!(matches!(network_for("none", Some(1), Some(2), true), Ok(Network::None)));
    }

    #[test]
    fn model_only_uses_the_model_proxy_and_fails_without_it() {
        assert!(matches!(
            network_for("model", Some(1), Some(2), true),
            Ok(Network::Proxy { port: 2 })
        ));
        assert!(network_for("model", Some(1), None, true).is_err());
    }

    #[test]
    fn the_default_goes_through_the_proxy_and_fails_closed_without_it() {
        assert!(matches!(
            network_for("", Some(1), Some(2), true),
            Ok(Network::Proxy { port: 1 })
        ));
        // 沙箱开着却没有出口代理：不能悄悄变成 Open。
        assert!(network_for("", None, Some(2), true).is_err());
        // 沙箱明确关掉时才允许 Open，这是开发退路。
        assert!(matches!(network_for("", None, Some(2), false), Ok(Network::Open)));
    }

    #[test]
    fn an_engine_control_plane_joins_the_site_list_only_when_the_network_is_on() {
        let proxy = Network::Proxy { port: 1 };
        let codex = with_control_hosts(Vec::new(), DriverKind::ExecJson("codex"), &proxy);
        assert!(codex.contains(&"chatgpt.com".to_string()));
        assert!(codex.contains(&"ab.chatgpt.com".to_string()));
        // 同一个主机不因为重复声明出现两次。
        let once = with_control_hosts(codex.clone(), DriverKind::ExecJson("codex"), &proxy);
        assert_eq!(once, codex);
        // network=none 是整轮不出网，控制面也不能例外。
        let none = with_control_hosts(
            vec!["example.com".into()],
            DriverKind::ExecJson("codex"),
            &Network::None,
        );
        assert_eq!(none, vec!["example.com".to_string()]);
        // 不声明控制面的引擎不改清单。
        assert!(with_control_hosts(Vec::new(), DriverKind::Pi, &proxy).is_empty());
    }
}
