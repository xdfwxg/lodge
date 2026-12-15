//! 沙箱的唯一构造函数：一份边界值只从这里出生。
//!
//! 输入全部显式给出，不从进程环境里猜。这里只做判断——可写哪里、读不到哪里、怎么出网——
//! 不碰任何平台；渲染规则和包装命令在 `seatbelt.rs`。

use std::path::{Path, PathBuf};

use sha2::Digest;

/// 单文件上限：默认 512 MiB；声明可以收窄，但不能放开到无上限。
pub const DEFAULT_FILE_BYTES: u64 = 512 * 1024 * 1024;
pub const MIN_FILE_BYTES: u64 = 1024 * 1024;
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024 * 1024;
/// 进程数上限：默认 128；声明可以收窄，不能放开到无上限。
pub const DEFAULT_PROCESSES: u32 = 128;
pub const MIN_PROCESSES: u32 = 4;
pub const MAX_PROCESSES: u32 = 4096;

/// 用户凭据目录（相对 HOME）。默认读不到；要用就在声明里放开。
/// 这张表是唯一一份，改它就必须同步基准的探针与文档。
const SECRET_PATHS: &[&str] = &[
    // 密钥与云凭据
    ".ssh",
    ".aws",
    ".gnupg",
    ".config/gh",
    ".config/gcloud",
    ".config/op",
    ".config/sops",
    ".config/age",
    // 包管理器与仓库令牌
    ".npmrc",
    ".netrc",
    ".pypirc",
    ".git-credentials",
    ".vault-token",
    ".cargo/credentials",
    ".cargo/credentials.toml",
    ".docker/config.json",
    ".kube/config",
    // 浏览器配置：cookies、历史、密码库
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Firefox",
    "Library/Application Support/BraveSoftware",
    "Library/Application Support/Microsoft Edge",
    "Library/Safari",
];

/// 这一回合怎么出网。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Network {
    /// 没有出口代理（显式 `LODGE_EGRESS=off`）：网络不限。
    Open,
    /// 只允许连基座的出口代理，代理再按白名单决定去哪里。
    Proxy { port: u16 },
    /// 整轮不出网（证明/反例这种平台重跑的命令）。
    None,
}

impl Network {
    /// 会话指纹只认边界种类，不认代理端口：端口每次启动都可能变，不能因此丢会话。
    pub fn label(&self) -> &'static str {
        match self {
            Network::Open => "open",
            Network::Proxy { .. } => "proxy",
            Network::None => "none",
        }
    }
}

/// 建立一份边界需要的事实。
pub struct TurnInputs {
    pub turn_id: String,
    /// 成员自己的工作副本。
    pub work: String,
    /// 别人的工作副本：同房和其他房间都要挡。
    pub other_worktrees: Vec<String>,
    /// 基座自己的数据目录。
    pub base_dir: String,
    /// 用户 HOME；只用来挡密钥目录、找引擎配置。
    pub home: Option<PathBuf>,
    pub network: Network,
    /// 单文件上限（字节）；缺声明用默认值。
    pub file_bytes: Option<u64>,
    /// 进程数上限；缺声明用默认值。
    pub processes: Option<u32>,
    /// 严格档：假 HOME + 读白名单（系统、工作副本、临时目录、钥匙串）。
    pub strict: bool,
    /// 工作副本可写；没有写/执行权限的成员只能在回合目录里写。
    pub allow_work_write: bool,
    /// 引擎入口；严格档要放行它的安装目录，否则引擎起不来。
    pub engine_binary: Option<PathBuf>,
    /// 平台声明过的 MCP 服务器脚本所在目录（服务记录里的 `readRoots`）：严格档只放开这些，
    /// 否则服务器起不来、工具在列表里但一调就错。只认产品显式声明的路径。
    pub mcp_reads: Vec<PathBuf>,
    /// 这回合要连的本机端口（MCP 提供方，比如电脑操作桥）；只在这些端口上放行回环。
    pub local_ports: Vec<u16>,
    /// 引擎自己的会话目录：跨回合保留，落在基座数据目录里；只放开这一份。
    pub session_home: Option<PathBuf>,
    /// 这次回合的输入组根：只读；在基座数据目录里时排在 deny 之后重新放开。
    pub input_roots: Vec<PathBuf>,
    /// 严格档假 HOME 要带进来的引擎配置相对路径（来自画像）；空就是只带 Pi/Claude 的老配置。
    pub seed_paths: Vec<String>,
}

/// 这一回合需要的系统服务类别：规则按类别生成，不按引擎名字枚举。
/// 引擎升级换来的新服务应该落进某个类，而不是再给某一台引擎补一条。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ServiceNeeds {
    /// 走 TLS 连模型（任何联网回合）。
    pub tls: bool,
    /// 走本机出口代理：系统代理配置要读得到。
    pub proxy: bool,
    /// 原生 CLI 在自己的进程里执行：文件事件之类的系统服务。
    pub native: bool,
}

/// 一次回合的边界。值一旦建好就不再变，反序列化不了也不需要。
pub struct TurnSandbox {
    work: PathBuf,
    scratch: Scratch,
    #[cfg_attr(windows, allow(dead_code))]
    writable: Vec<PathBuf>,
    #[cfg_attr(windows, allow(dead_code))]
    read_deny: Vec<PathBuf>,
    /// 回合临时目录的公共根：别的回合的临时目录（含引擎凭据拷贝）在这里面。
    #[cfg_attr(windows, allow(dead_code))]
    scratch_deny: Vec<PathBuf>,
    /// 本回合自己的临时目录：公共根之后重新放开。
    #[cfg_attr(windows, allow(dead_code))]
    scratch_allow: Vec<PathBuf>,
    /// 工作副本里的 `.git`：每条路径形态都只读。
    #[cfg_attr(windows, allow(dead_code))]
    git_deny: Vec<PathBuf>,
    network: Network,
    #[cfg_attr(windows, allow(dead_code))]
    file_bytes: u64,
    processes: u32,
    /// 严格档的读白名单与祖先字面量；标准档为空（读默认开放）。
    #[cfg_attr(windows, allow(dead_code))]
    read_allow: Vec<PathBuf>,
    #[cfg_attr(windows, allow(dead_code))]
    read_ancestors: Vec<PathBuf>,
    strict: bool,
    /// 工作副本可写；不是所有成员都拿到可写副本。
    work_writable: bool,
    engine_home: Option<PathBuf>,
    /// 引擎入口：Windows 沙箱要按它授权读，专用账户才找得到引擎。
    #[cfg_attr(not(windows), allow(dead_code))]
    engine_binary: Option<PathBuf>,
    /// 走代理时额外放行的本机端口（MCP 提供方）；整轮不出网时不放行任何本机端口。
    local_ports: Vec<u16>,
    /// 引擎自己的会话目录：在基座数据目录里，规则里排在最后单独放开。
    session_home: Option<PathBuf>,
    /// 这一回合的输入组根：只读，不授予写。
    input_roots: Vec<PathBuf>,
    /// 被 deny 盖住但确实可写的根：规则里排在 deny 之后重新放开。
    late_allow: Vec<PathBuf>,
    /// 被 deny 盖住、只读的输入根：排在 deny 之后只放开读。
    late_read_allow: Vec<PathBuf>,
    #[cfg_attr(windows, allow(dead_code))]
    late_read_allow_ancestors: Vec<PathBuf>,
    /// late_allow 那些根的祖先：被 deny 盖住时，路径查找要能 lstat 到每一级目录。
    #[cfg_attr(windows, allow(dead_code))]
    late_allow_ancestors: Vec<PathBuf>,
    /// 允许在这几个目录里绑 unix socket（本机进程间通信）；TCP 监听仍然不许。
    /// 只有声明过的平台执行者（渲染器）用它，回合本身是空的。
    #[cfg_attr(windows, allow(dead_code))]
    unix_bind: Vec<PathBuf>,
    /// 允许注册的 mach 服务名前缀（渲染器的进程间通信要用）；回合本身是空的。
    #[cfg_attr(windows, allow(dead_code))]
    mach_register: Vec<String>,
    /// 这一回合需要的系统服务类别；渲染时按类生成 mach 规则。
    #[cfg_attr(windows, allow(dead_code))]
    services: ServiceNeeds,
    // 渲染器这类平台执行者需要整套 Mach 服务（Chrome 起不来）；普通回合只给最小集合。
    broad_mach: bool,
    /// 拒绝捕获的日志标签；空表示这一回合不捕获。
    denial_tag: Option<String>,
}

impl TurnSandbox {
    /// 平台自己的受控执行（证明、反例、git）：在一个声明根里跑，写只落在声明的根里。
    /// 和回合共用同一套进程/文件/网络限制，但这个执行者属于产品，不是 agent：
    /// 它能写声明的根（含 `.git`），读仍受密钥/基座目录的 deny 约束，网络关闭。
    pub fn plan_platform(
        work: &Path,
        roots: &[PathBuf],
        base_dir: &str,
        turn_id: &str,
        processes: Option<u32>,
    ) -> Result<TurnSandbox, String> {
        let mut plan = Self::plan(TurnInputs {
            turn_id: turn_id.to_string(),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: base_dir.to_string(),
            home: crate::platform::home_dir(),
            network: Network::None,
            file_bytes: None,
            processes,
            strict: false,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })?;
        for root in roots {
            // 原样和真实路径都要：Seatbelt 按打开时的路径匹配（`/tmp` 与 `/private/tmp`）。
            let real = std::fs::canonicalize(root).unwrap_or_else(|_| root.clone());
            for form in [root.clone(), real.clone()] {
                if !plan.writable.iter().any(|item| item == &form) {
                    plan.writable.push(form);
                }
            }
            // 平台执行者的根里 `.git` 也是可写的：提交、worktree 都要写元数据。
            plan.git_deny
                .retain(|deny| !(deny.starts_with(root) || deny.starts_with(&real)));
        }
        // 这些根被 deny 盖住时，规则里要排在 deny 之后重新放开（最后匹配生效）。
        plan.late_allow = plan
            .writable
            .iter()
            .filter(|root| plan.read_deny.iter().any(|deny| root.starts_with(deny) && *root != deny))
            .cloned()
            .collect();
        plan.late_allow.sort();
        plan.late_allow.dedup();
        plan.late_allow_ancestors = ancestors_of(&plan.late_allow);
        Ok(plan)
    }

    pub fn plan(inputs: TurnInputs) -> Result<TurnSandbox, String> {
        let work = if inputs.work.trim().is_empty() {
            PathBuf::from("/tmp")
        } else {
            PathBuf::from(&inputs.work)
        };
        let scratch_root = std::env::temp_dir().join("lodge-turns");
        let scratch = Scratch::create(scratch_root.join(&inputs.turn_id))?;
        let mut writable = writable_roots(&work, scratch.path(), inputs.allow_work_write);
        // 输入组根：必须已经存在（物化先于回合），只读，原样和真实路径都收。
        let mut input_roots = Vec::new();
        for raw in inputs.input_roots {
            let real = std::fs::canonicalize(&raw)
                .map_err(|_| format!("输入目录不存在：{}", raw.display()))?;
            if !real.is_dir() {
                return Err(format!("输入根不是目录：{}", raw.display()));
            }
            for form in [raw, real] {
                if !input_roots.contains(&form) {
                    input_roots.push(form);
                }
            }
        }
        input_roots.sort();
        input_roots.dedup();
        // 引擎会话目录：建出来，写进去；只放开这一个目录，基座数据目录其余部分仍然读不到。
        let session_home = match &inputs.session_home {
            Some(dir) => {
                std::fs::create_dir_all(dir)
                    .map_err(|error| format!("引擎会话目录建不起来：{error}"))?;
                let real = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.clone());
                if !writable.contains(&real) {
                    writable.push(real.clone());
                }
                Some(real)
            }
            None => None,
        };
        let mut candidates: Vec<PathBuf> = inputs.other_worktrees.iter().map(PathBuf::from).collect();
        if !inputs.base_dir.trim().is_empty() {
            candidates.push(PathBuf::from(&inputs.base_dir));
        }
        if let Some(home) = &inputs.home {
            for relative in SECRET_PATHS {
                candidates.push(home.join(relative));
            }
        }
        let read_deny = deny_roots(candidates, &work);
        let git_common = git_common_dir(&work);
        // 被 deny 盖住、又确实可写的那些根：规则里排在 deny 之后重新放开（最后匹配生效）。
        // 工作副本（在 HOME 或基座目录下时）、引擎会话目录（在基座数据目录里）都走这一条。
        let mut late_allow: Vec<PathBuf> = writable
            .iter()
            .filter(|root| read_deny.iter().any(|deny| root.starts_with(deny) && *root != deny))
            .cloned()
            .collect();
        late_allow.sort();
        late_allow.dedup();
        let late_allow_ancestors = ancestors_of(&late_allow);
        // 输入根在基座数据目录里时会被 read_deny 盖住；排在 deny 之后只放开读。
        let late_read_allow = input_roots.clone();
        let late_read_allow_ancestors = ancestors_of(&late_read_allow);
        let scratch_deny = path_forms(&scratch_root);
        let scratch_allow = path_forms(scratch.path());
        let mut git_deny = git_deny_roots(&work);
        if let Some(common) = &git_common {
            git_deny.extend(path_forms(common));
            git_deny = canonical_dedup(git_deny);
        }
        let file_bytes = inputs
            .file_bytes
            .unwrap_or(DEFAULT_FILE_BYTES)
            .clamp(MIN_FILE_BYTES, MAX_FILE_BYTES);
        let processes = inputs
            .processes
            .unwrap_or(DEFAULT_PROCESSES)
            .clamp(MIN_PROCESSES, MAX_PROCESSES);
        let engine_home = if super::enabled() {
            Some(crate::sandbox::engine_home::prepare_engine_home(
                &scratch.path().join("home"),
                inputs.home.as_deref(),
                &inputs.seed_paths,
            )?)
        } else {
            None
        };
        // 严格档：读只给声明过的根，HOME 换成一次性目录；祖先目录用 literal 放行路径查找。
        let (read_allow, read_ancestors) = if inputs.strict {
            let mut roots = vec![
                PathBuf::from("/System"),
                PathBuf::from("/usr"),
                PathBuf::from("/bin"),
                PathBuf::from("/sbin"),
                PathBuf::from("/Library"),
                PathBuf::from("/Applications"),
                PathBuf::from("/opt"),
                PathBuf::from("/private/etc"),
                // `/etc` 是它的符号链接写法：Seatbelt 按打开时的路径匹配，只给 /private 那一份，
                // 通过 `/etc/...` 打开的读取仍会被拒（真机：codex 读系统配置直接 EPERM）。
                PathBuf::from("/etc"),
                PathBuf::from("/private/var/db"),
                PathBuf::from("/private/var/run"),
                // macOS 的 /bin/sh 启动时要读 /var/select/sh（选哪个 shell）。
                PathBuf::from("/private/var/select"),
                PathBuf::from("/var/select"),
                PathBuf::from("/dev"),
            ];
            roots.extend(path_forms(&work));
            // 链接出来的工作副本：git 的元数据在源仓库的 `.git` 里，读它才答得了 status/diff。
            if let Some(common) = &git_common {
                roots.extend(path_forms(common));
            }
            roots.extend(path_forms(scratch.path()));
            for root in &input_roots {
                roots.extend(path_forms(root));
            }
            roots.extend(path_forms(&std::env::temp_dir()));
            if let Some(home) = &inputs.home {
                roots.extend(path_forms(&home.join("Library").join("Keychains")));
                roots.extend(path_forms(&home.join(".pi").join("agent").join("bin")));
                // Pi 1.10 起由托管目录启动：bin/pi 是启动脚本，真正的代码在 install/releases 下。
                roots.extend(path_forms(&home.join(".pi").join("agent").join("install")));
            }
            if let Some(binary) = &inputs.engine_binary {
                roots.extend(engine_read_roots(binary));
            }
            for root in &inputs.mcp_reads {
                roots.extend(path_forms(root));
            }
            // 基座自己的可执行文件：MCP 网关就是它的 `--mcp-gate`，引擎要能在沙箱里拉起它。
            if let Ok(exe) = std::env::current_exe() {
                roots.push(exe);
            }
            let roots = canonical_dedup(roots);
            let mut ancestors = Vec::new();
            for root in &roots {
                ancestors.extend(path_ancestors(root));
            }
            (roots, canonical_dedup(ancestors))
        } else {
            (Vec::new(), Vec::new())
        };
        let mut local_ports: Vec<u16> = if matches!(inputs.network, Network::Proxy { .. }) {
            inputs.local_ports.into_iter().filter(|port| *port != 0).collect()
        } else {
            Vec::new()
        };
        local_ports.sort();
        local_ports.dedup();
        // 能力类只从租约推出来：要连模型就有 TLS，走代理就要系统代理配置，
        // 原生 CLI 在自己的进程里跑就要文件事件。换引擎不改这张表。
        let services = ServiceNeeds {
            tls: !matches!(inputs.network, Network::None),
            proxy: matches!(inputs.network, Network::Proxy { .. }),
            native: true,
        };
        Ok(TurnSandbox {
            work,
            scratch,
            writable,
            read_deny,
            scratch_deny,
            scratch_allow,
            git_deny,
            network: inputs.network,
            file_bytes,
            processes,
            read_allow,
            read_ancestors,
            strict: inputs.strict,
            work_writable: inputs.allow_work_write,
            engine_home,
            engine_binary: inputs.engine_binary.clone(),
            local_ports,
            session_home,
            input_roots,
            late_allow,
            late_read_allow,
            late_read_allow_ancestors,
            late_allow_ancestors,
            unix_bind: Vec::new(),
            mach_register: Vec::new(),
            services,
            broad_mach: false,
            denial_tag: None,
        })
    }

    /// 成员的工作副本：回合的当前目录。
    pub fn work(&self) -> &Path {
        &self.work
    }

    /// 回合自己的临时目录（扩展、MCP 配置、沙箱规则、引擎目录）；回合结束随值销毁。
    pub fn scratch(&self) -> &Path {
        self.scratch.path()
    }

    /// 可写根：工作副本、临时目录、终端设备之外的写一律拒绝。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn writable(&self) -> &[PathBuf] {
        &self.writable
    }

    /// 连读都不给的目录；对每条路径的原样形式和 realpath 形式都生效。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn read_deny(&self) -> &[PathBuf] {
        &self.read_deny
    }

    /// 回合临时目录的公共根：先整片拒绝（别的回合的引擎凭据拷贝在这里）。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn scratch_deny(&self) -> &[PathBuf] {
        &self.scratch_deny
    }

    /// 本回合自己的临时目录：在公共根的拒绝之后重新放开。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn scratch_allow(&self) -> &[PathBuf] {
        &self.scratch_allow
    }

    /// 工作副本里的 `.git` 只读，原样和 realpath 两种形态都收。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn git_deny(&self) -> &[PathBuf] {
        &self.git_deny
    }

    /// 平台执行者的本机 socket 目录：调用方声明，基座只按这些目录放行 unix bind。
    pub fn allow_unix_bind(mut self, dirs: &[PathBuf]) -> Self {
        for dir in dirs {
            for form in path_forms(dir) {
                if !self.unix_bind.contains(&form) {
                    self.unix_bind.push(form);
                }
            }
        }
        self
    }

    pub fn unix_bind(&self) -> &[PathBuf] {
        &self.unix_bind
    }

    /// 平台执行者要注册的 mach 服务名前缀：按前缀放行，不放开整个命名空间。
    pub fn allow_broad_mach(mut self) -> Self {
        self.broad_mach = true;
        self
    }

    pub fn broad_mach(&self) -> bool {
        self.broad_mach
    }

    /// 打开这一回合的拒绝捕获；标签只进规则和日志，不进界面。
    pub fn enable_denials(&mut self, tag: String) {
        self.denial_tag = Some(tag);
    }

    pub fn denial_tag(&self) -> Option<&str> {
        self.denial_tag.as_deref()
    }

    pub fn allow_mach_register(mut self, prefixes: &[String]) -> Self {
        for prefix in prefixes {
            if !self.mach_register.contains(prefix) {
                self.mach_register.push(prefix.clone());
            }
        }
        self
    }

    pub fn mach_register(&self) -> &[String] {
        &self.mach_register
    }

    pub fn services(&self) -> ServiceNeeds {
        self.services
    }

    pub fn network(&self) -> &Network {
        &self.network
    }

    /// 单文件上限（字节）：由包装层用 setrlimit 落下去。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn file_bytes(&self) -> u64 {
        self.file_bytes
    }

    /// 进程数上限：由看门人按进程组计数执行。
    pub fn processes(&self) -> u32 {
        self.processes
    }

    /// 严格档：有读白名单，HOME 指向一次性目录。
    pub fn is_strict(&self) -> bool {
        self.strict
    }

    /// 这一回合真正落下去的边界：不是请求，是事实。随终态记进证据，复核员能看见。
    pub fn grant(&self) -> serde_json::Value {
        let network = match &self.network {
            Network::Proxy { .. } => "proxy",
            Network::None => "none",
            Network::Open => "open",
        };
        // 复现包：策略哈希按语义字段算，不哈希渲染出来的厂商规则；
        // 探针事实只有一份（版本、内容哈希、结果），系统版本来自这台机器。
        let mut capabilities = match crate::sandbox::capability::facts() {
            serde_json::Value::Object(map) => map,
            _ => serde_json::Map::new(),
        };
        capabilities.insert(
            "gaps".to_string(),
            crate::sandbox::capability::gaps(if self.strict { "strict" } else { "standard" }),
        );
        serde_json::json!({
            "work": if self.work_writable { "read-write" } else { "read-only" },
            "scratch": "read-write",
            "network": network,
            "read": if self.strict { "allowlist" } else { "deny-list" },
            "limits": { "fileBytes": self.file_bytes, "processes": self.processes },
            "backend": crate::sandbox::backend(),
            "osBuild": crate::platform::os_build(),
            "policyHash": self.policy_hash(),
            "capabilities": serde_json::Value::Object(capabilities),
            "sandbox": if crate::sandbox::enabled() { "on" } else { "off" },
        })
    }

    /// 语义策略：只描述这一回合能碰什么，不包含渲染后的 SBPL。
    fn policy_facts(&self) -> serde_json::Value {
        fn paths(list: &[std::path::PathBuf]) -> Vec<String> {
            let mut values: Vec<String> = list.iter().map(|path| path.display().to_string()).collect();
            values.sort();
            values
        }
        let mut local_ports = self.local_ports.clone();
        local_ports.sort();
        local_ports.dedup();
        let network = match &self.network {
            Network::Proxy { .. } => "proxy",
            Network::None => "none",
            Network::Open => "open",
        };
        serde_json::json!({
            "work": self.work.display().to_string(),
            "workWritable": self.work_writable,
            "writable": paths(&self.writable),
            "readDeny": paths(&self.read_deny),
            "readAllow": paths(&self.read_allow),
            "inputs": paths(&self.input_roots),
            "scratchDeny": paths(&self.scratch_deny),
            "scratchAllow": paths(&self.scratch_allow),
            "gitDeny": paths(&self.git_deny),
            "unixBind": paths(&self.unix_bind),
            "network": network,
            "services": {
                "tls": self.services.tls,
                "proxy": self.services.proxy,
                "native": self.services.native,
            },
            "localPorts": local_ports,
            "strict": self.strict,
            "limits": { "fileBytes": self.file_bytes, "processes": self.processes },
        })
    }

    /// 本轮边界的稳定指纹：相同的语义输入得到同一个哈希，换网络或换工作副本就变。
    pub fn policy_hash(&self) -> String {
        let bytes = serde_json::to_vec(&self.policy_facts()).unwrap_or_default();
        format!("{:x}", sha2::Sha256::digest(bytes))
    }

    #[cfg_attr(windows, allow(dead_code))]
    pub fn read_allow(&self) -> &[PathBuf] {
        &self.read_allow
    }

    #[cfg_attr(windows, allow(dead_code))]
    pub fn read_ancestors(&self) -> &[PathBuf] {
        &self.read_ancestors
    }

    /// 沙箱里引擎自己的目录；沙箱关着时没有，引擎用真实的 ~/.pi。
    pub fn engine_home(&self) -> Option<&Path> {
        self.engine_home.as_deref()
    }

    /// 引擎会话目录：跨回合保留，规则里最后单独放开。
    pub fn session_home(&self) -> Option<&Path> {
        self.session_home.as_deref()
    }

    /// 这一回合的输入组根：只读。
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn input_roots(&self) -> &[PathBuf] {
        &self.input_roots
    }

    /// 被 deny 盖住、只读的输入根：渲染规则时排在 deny 之后。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn late_read_allow(&self) -> &[PathBuf] {
        &self.late_read_allow
    }

    #[cfg_attr(windows, allow(dead_code))]
    pub fn late_read_allow_ancestors(&self) -> &[PathBuf] {
        &self.late_read_allow_ancestors
    }

    /// 排在 deny 之后放开的可写根：工作副本（在 HOME/基座目录下时）和引擎会话目录。
    #[cfg_attr(windows, allow(dead_code))]
    pub fn late_allow(&self) -> &[PathBuf] {
        &self.late_allow
    }

    pub fn late_allow_ancestors(&self) -> &[PathBuf] {
        &self.late_allow_ancestors
    }

    /// 引擎入口：Windows 沙箱按它给专用账户授权读。
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn engine_binary(&self) -> Option<&Path> {
        self.engine_binary.as_deref()
    }

    /// 走代理时额外放行的本机端口（MCP 提供方）。
    pub fn local_ports(&self) -> &[u16] {
        &self.local_ports
    }
}

/// 回合临时目录：建出来就归这个值，值没了目录也清掉，崩了由启动时的清扫兜底。
struct Scratch(PathBuf);

impl Scratch {
    fn create(dir: PathBuf) -> Result<Scratch, String> {
        std::fs::create_dir_all(&dir).map_err(|error| format!("回合的临时目录建不起来：{error}"))?;
        Ok(Scratch(dir))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// 可写：工作副本、回合临时目录、系统临时目录和用户临时根（钥匙串的模块缓存写在上一级）。
/// Seatbelt 按打开时的路径匹配，软链两边各算一次，所以每条根都收原样和 realpath。
fn writable_roots(work: &Path, scratch: &Path, allow_work_write: bool) -> Vec<PathBuf> {
    let temp = std::env::temp_dir();
    let mut roots = vec![scratch.to_path_buf(), temp.clone(), PathBuf::from("/tmp")];
    if allow_work_write {
        roots.push(work.to_path_buf());
    }
    if let Some(parent) = temp.parent() {
        roots.push(parent.to_path_buf());
    }
    let resolved: Vec<PathBuf> = roots
        .iter()
        .filter_map(|path| std::fs::canonicalize(path).ok())
        .collect();
    roots.extend(resolved);
    canonical_dedup(roots)
}

/// 读不到：别人的工作副本、基座数据目录、用户密钥目录。
/// 一条规则如果会挡住自己（目标包含某个可写根，或者就是工作副本本身），不成立也不收：
/// 它挡不住别人，只会弄坏自己的回合。
fn deny_roots(candidates: Vec<PathBuf>, work: &Path) -> Vec<PathBuf> {
    let mut deny = Vec::new();
    for candidate in candidates {
        if candidate.as_os_str().is_empty() {
            continue;
        }
        // 原样和 realpath 两种形态都要比：工作目录可能以 realpath 给进来，而基座目录是字面路径。
        let forms = path_forms(&candidate);
        if forms.iter().all(|form| form == work) {
            continue;
        }
        // 整个候选照挡，不因为里面某个子目录可写就整片放过——那会把基座数据目录一起放开，
        // 连同库和别的成员的会话。确实要写的那几份从 `late_allow` 里排在 deny 之后单独放开。
        deny.extend(forms);
    }
    canonical_dedup(deny)
}

/// 工作副本是 git worktree 时，`.git` 只是一个指到源仓库的指针；真正的元数据
/// （objects、refs、config）在 `<源仓库>/.git` 里。读它才能 `git status` / `git diff`；
/// 写仍然由 `git_deny` 挡住——提交归平台，成员不该改仓库元数据。
/// 只放开 `.git` 这一层，源仓库的工作树（可能含 `.env`）仍然在允许根之外。
fn git_common_dir(work: &Path) -> Option<PathBuf> {
    let dot = work.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let target = text.trim().strip_prefix("gitdir:")?.trim();
    if target.is_empty() {
        return None;
    }
    let path = Path::new(target);
    let gitdir = if path.is_absolute() {
        path.to_path_buf()
    } else {
        work.join(path)
    };
    // `<common>/worktrees/<name>` → `<common>`；不是这个形状就不猜。
    let parent = gitdir.parent()?;
    if parent.file_name().and_then(|name| name.to_str()) != Some("worktrees") {
        return None;
    }
    parent.parent().map(Path::to_path_buf)
}

/// `.git` 在每条路径形态下都只读。Seatbelt 按打开时的路径匹配，工作副本常是软链
/// （`/var` → `/private/var`）；只写一种形态，等于留了一条能改仓库元数据的路。
fn git_deny_roots(work: &Path) -> Vec<PathBuf> {
    let mut roots = vec![work.join(".git")];
    if let Ok(real) = std::fs::canonicalize(work) {
        let real = real.join(".git");
        if !roots.contains(&real) {
            roots.push(real);
        }
    }
    canonical_dedup(roots)
}

/// 一条路径的原样形态和 realpath 形态：Seatbelt 按打开时的路径匹配，两种都要。
/// 一组根的各级祖先目录（不含根本身，不含 `/`）：被 deny 盖住时路径查找要能走到它们。
fn ancestors_of(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut ancestors: Vec<PathBuf> = Vec::new();
    for root in roots {
        let mut current = root.parent();
        while let Some(path) = current {
            if path.parent().is_none() {
                break;
            }
            if !ancestors.contains(&path.to_path_buf()) {
                ancestors.push(path.to_path_buf());
            }
            current = path.parent();
        }
    }
    ancestors.sort();
    ancestors.dedup();
    ancestors
}

fn path_forms(path: &Path) -> Vec<PathBuf> {
    let mut forms = vec![path.to_path_buf()];
    if let Ok(real) = std::fs::canonicalize(path) {
        if real != path {
            forms.push(real);
        }
    }
    canonical_dedup(forms)
}

/// 引擎的安装目录：严格档只放行引擎自己的东西（入口、包根或脚本所在目录）。
fn engine_read_roots(binary: &Path) -> Vec<PathBuf> {
    let mut roots = path_forms(binary);
    if let Some(parent) = binary.parent() {
        roots.extend(path_forms(parent));
    }
    if let Ok(real) = std::fs::canonicalize(binary) {
        roots.extend(path_forms(&real));
        let mut package = None;
        let mut current = real.parent();
        while let Some(dir) = current {
            if dir.file_name().map(|name| name == "node_modules").unwrap_or(false) {
                package = Some(dir.to_path_buf());
                break;
            }
            current = dir.parent();
        }
        if let Some(package) = package {
            roots.extend(path_forms(&package));
        } else if let Some(parent) = real.parent() {
            roots.extend(path_forms(parent));
        }
    }
    roots
}

/// 一条路径的所有祖先（不含自己，含 `/`）：严格档用它放行路径查找。
fn path_ancestors(path: &Path) -> Vec<PathBuf> {
    let mut ancestors = Vec::new();
    let mut current = path.parent();
    while let Some(parent) = current {
        ancestors.push(parent.to_path_buf());
        if parent == Path::new("/") {
            break;
        }
        current = parent.parent();
    }
    ancestors
}

fn canonical_dedup(mut paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths.sort();
    paths.dedup();
    paths
}

/// 沙箱里的引擎目录：登录与模型配置拷进去，锁文件、信任文件写在里面，不碰真实的 ~/.pi。
/// 拷而不是链，免得引擎刷新令牌时写到沙箱外的真文件。建不起来就让回合失败，不裸跑。

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::seatbelt;

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lodge-plan-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writable_covers_work_scratch_and_both_forms_of_temp() {
        let root = temp_root("writable");
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let scratch = root.join("scratch");
        let roots = writable_roots(&work, &scratch, true);
        assert!(roots.contains(&work), "the work copy is writable");
        assert!(roots.contains(&scratch), "the turn scratch is writable");
        assert!(
            roots.contains(&std::fs::canonicalize(&work).unwrap()),
            "the resolved form is writable too"
        );
        assert!(roots.iter().any(|path| path == Path::new("/tmp")));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_work_copy_inside_a_denied_dir_is_re_allowed_after_the_deny() {
        // 工作副本落在被挡的目录（HOME、基座数据目录）里：整片照挡，工作副本单独放回来。
        // 以前是“有子目录可写就整片不挡”，那会把基座数据目录（库、别的成员的会话）一起放开。
        let root = temp_root("late-allow");
        let base = root.join("base");
        let work = base.join("work");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&base).unwrap();
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("late-allow-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: base.display().to_string(),
            home: None,
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: false,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        let base_real = std::fs::canonicalize(&base).unwrap();
        let work_real = std::fs::canonicalize(&work).unwrap();
        assert!(plan.read_deny().contains(&base_real), "the data dir stays denied");
        assert!(plan.late_allow().contains(&work_real), "the work copy is re-allowed after the deny");
        drop(plan);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn secrets_are_denied_and_the_work_copy_outside_them_is_not() {
        let home = PathBuf::from("/Users/someone");
        let denied = deny_roots(
            vec![home.join(".ssh"), PathBuf::from("/Users/someone")],
            Path::new("/Users/someone/repo"),
        );
        assert!(denied.contains(&home.join(".ssh")));
        assert!(denied.contains(&home), "the home root itself is denied; the repo comes back late");
    }

    #[test]
    fn engine_home_copies_config_and_keeps_the_real_agent_dir_untouched() {
        let root = temp_root("engine");
        let home = root.join("home");
        std::fs::create_dir_all(home.join(".pi").join("agent").join("bin")).unwrap();
        std::fs::write(home.join(".pi").join("agent").join("auth.json"), "{}").unwrap();
        let agent = crate::sandbox::engine_home::prepare_engine_home(&root.join("sandbox"), Some(&home), &[]).unwrap();
        assert!(agent.join("auth.json").is_file(), "auth is copied, not linked");
        assert!(agent.join("sessions").is_dir());
        assert!(agent.join("bin").exists(), "the engine bin is linked in");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn engine_home_carries_claude_settings_into_the_fake_home() {
        // 严格档的 HOME 是一次性目录；claude 的登录和端点只在这里找得到。
        let root = temp_root("engine-claude");
        let home = root.join("home");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::write(home.join(".claude").join("settings.json"), "{}").unwrap();
        std::fs::write(home.join(".claude").join(".credentials.json"), "{}").unwrap();
        std::fs::write(home.join(".claude.json"), "{}").unwrap();
        let sandbox = root.join("sandbox");
        crate::sandbox::engine_home::prepare_engine_home(&sandbox, Some(&home), &[]).unwrap();
        assert!(sandbox.join(".claude").join("settings.json").is_file());
        assert!(sandbox.join(".claude").join(".credentials.json").is_file());
        assert!(sandbox.join(".claude.json").is_file(), "global config sits at HOME root");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn engine_home_carries_profile_seed_paths_and_refuses_escapes() {
        // ACP 引擎按自己的目录找登录和设置；严格档要把画像声明的路径带进假 HOME。
        let root = temp_root("engine-seed");
        let home = root.join("home");
        std::fs::create_dir_all(home.join(".gemini")).unwrap();
        std::fs::write(home.join(".gemini").join("oauth_creds.json"), "{}").unwrap();
        std::fs::create_dir_all(home.join(".config").join("opencode")).unwrap();
        std::fs::write(home.join(".config").join("opencode").join("auth.json"), "{}").unwrap();
        std::fs::write(root.join("secret.txt"), "outside").unwrap();
        let sandbox = root.join("sandbox");
        crate::sandbox::engine_home::prepare_engine_home(
            &sandbox,
            Some(&home),
            &[
                ".gemini".to_string(),
                ".config/opencode".to_string(),
                "../secret.txt".to_string(),
                "/etc/hosts".to_string(),
            ],
        )
        .unwrap();
        assert!(sandbox.join(".gemini").join("oauth_creds.json").is_file());
        assert!(sandbox.join(".config").join("opencode").join("auth.json").is_file());
        assert!(!sandbox.join("secret.txt").exists(), "seed paths cannot escape HOME");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_member_without_write_or_exec_only_writes_the_turn_scratch() {
        let root = temp_root("read-only-work");
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let scratch = root.join("scratch");
        let roots = writable_roots(&work, &scratch, false);
        assert!(!roots.contains(&work), "the work copy stays read-only");
        assert!(!roots.contains(&std::fs::canonicalize(&work).unwrap()));
        assert!(roots.contains(&scratch), "the turn scratch is still writable");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_sibling_worktree_under_temp_is_denied_even_though_temp_is_writable() {
        // 房间副本就算落在 /tmp 下，别人的副本也必须是不可读写：
        // 只读角色不能靠“临时目录可写”绕过去改队友的工作树。
        let root = temp_root("sibling-temp");
        let work = root.join("area").join("one");
        let sibling = root.join("area").join("two");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&sibling).unwrap();
        let scratch = root.join("scratch");
        let roots = writable_roots(&work, &scratch, false);
        assert!(
            roots.iter().any(|path| path == &std::env::temp_dir() || path == std::path::Path::new("/tmp")),
            "temp itself is still writable for caches and sockets"
        );
        let deny = deny_roots(vec![sibling.clone()], &work);
        assert!(deny.contains(&sibling), "a sibling copy under temp stays denied");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn the_work_copy_stays_usable_under_both_path_forms() {
        // 工作目录以 realpath 给进来，基座目录是 /var 字面路径：挡照样挡，放回来的必须两种形态都在。
        let root = temp_root("deny-forms");
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let real_work = std::fs::canonicalize(&work).unwrap();
        let writable = writable_roots(&real_work, &root.join("scratch"), true);
        let denied = deny_roots(vec![root.clone()], &real_work);
        assert!(denied.iter().any(|path| real_work.starts_with(path)), "the parent is denied");
        let late: Vec<PathBuf> = writable
            .iter()
            .filter(|candidate| denied.iter().any(|path| candidate.starts_with(path) && *candidate != path))
            .cloned()
            .collect();
        assert!(late.contains(&real_work), "the work copy comes back after the deny");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn git_is_read_only_under_both_forms_of_the_work_path() {
        let root = temp_root("git-deny");
        let work = root.join("work");
        std::fs::create_dir_all(work.join(".git")).unwrap();
        let roots = git_deny_roots(&work);
        assert!(roots.contains(&work.join(".git")));
        assert!(roots.contains(&std::fs::canonicalize(&work).unwrap().join(".git")));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn every_credential_path_is_denied_in_both_forms() {
        let root = temp_root("credentials");
        let home = root.join("home");
        let work = root.join("work");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("creds-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: String::new(),
            home: Some(home.clone()),
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: false,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        for relative in SECRET_PATHS {
            let path = home.join(relative);
            assert!(
                plan.read_deny().contains(&path),
                "{relative} must be readable-denied"
            );
        }
        drop(plan);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn an_input_root_is_readable_but_never_writable_inside_the_denied_data_dir() {
        let root = temp_root("input-root");
        let work = root.join("work");
        let base = root.join("base");
        let input = base.join("inputs").join("group-1");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&input).unwrap();
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("input-root-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: base.display().to_string(),
            home: None,
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: false,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: vec![input.clone()],
            seed_paths: Vec::new(),
        })
        .unwrap();
        let real = std::fs::canonicalize(&input).unwrap();
        let base_real = std::fs::canonicalize(&base).unwrap();
        assert!(plan.read_deny().contains(&base_real));
        assert!(plan.late_read_allow().contains(&real), "the input root comes back read-only");
        assert!(plan.late_read_allow_ancestors().contains(&base_real), "the path can be looked up");
        assert!(!plan.writable().contains(&real), "the input root is not writable");
        drop(plan);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_member_session_dir_is_created_and_writable_inside_the_denied_data_dir() {
        let root = temp_root("session-home");
        let work = root.join("work");
        let base = root.join("base");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&base).unwrap();
        let session = base.join("engines").join("bot-1");
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("sessions-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: base.display().to_string(),
            home: None,
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: false,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: Some(session.clone()),
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        assert!(session.is_dir(), "the session dir is created for the CLI");
        let real = std::fs::canonicalize(&session).unwrap();
        assert!(plan.session_home().is_some());
        assert!(plan.writable().contains(&real), "the engine may write its own session");
        // 基座数据目录整体仍然读不到；只放开这一份。
        let base_real = std::fs::canonicalize(&base).unwrap();
        assert!(plan.read_deny().contains(&base_real));
        assert!(plan.late_allow().contains(&real));
        drop(plan);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn pi_managed_install_is_readable_in_strict_mode() {
        let root = temp_root("pi-install-read");
        let work = root.join("work");
        let home = root.join("home");
        let install = home.join(".pi").join("agent").join("install");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&install).unwrap();
        std::fs::create_dir_all(home.join(".pi").join("agent").join("bin")).unwrap();
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("pi-install-read-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: String::new(),
            home: Some(home.clone()),
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: true,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        let real = std::fs::canonicalize(&install).unwrap();
        assert!(plan.read_allow().contains(&real), "托管安装的 Pi 代码在严格档里可读");
        drop(plan);
        std::fs::remove_dir_all(&root).ok();
    }

    // 平台自己的 MCP 服务器脚本在产品目录里：严格档只放行服务器声明的那几个读根。
    // 真房：规划师的判定工具在列表里、一调就错，因为服务器脚本读不到，起不来。
    #[test]
    fn a_declared_mcp_read_root_is_readable_only_in_strict_mode() {
        let root = temp_root("mcp-reads");
        let work = root.join("work");
        let scripts = root.join("product");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&scripts).unwrap();
        let inputs = |strict: bool| TurnInputs {
            turn_id: format!("mcp-reads-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: String::new(),
            home: None,
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: vec![scripts.clone()],
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        };
        let strict = TurnSandbox::plan(inputs(true)).unwrap();
        let real = std::fs::canonicalize(&scripts).unwrap();
        assert!(strict.read_allow().contains(&real), "声明的读根在严格档里可读");
        drop(strict);
        let standard = TurnSandbox::plan(inputs(false)).unwrap();
        assert!(standard.read_allow().is_empty(), "标准档不用白名单");
        drop(standard);
        std::fs::remove_dir_all(&root).ok();
    }

    // 复现包的指纹：同样的语义输入同一个哈希，换出网或换写权限就变；
    // 它哈希的是我们的策略，不是渲染后的厂商规则。
    #[test]
    fn the_policy_hash_tracks_the_semantic_boundary() {
        let root = temp_root("policy-hash");
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let inputs = |network: Network, writable: bool| TurnInputs {
            turn_id: format!("policy-hash-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: String::new(),
            home: None,
            network,
            file_bytes: None,
            processes: None,
            strict: true,
            allow_work_write: writable,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        };
        let proxied = TurnSandbox::plan(inputs(Network::Proxy { port: 8899 }, true)).unwrap();
        let same = TurnSandbox::plan(inputs(Network::Proxy { port: 8899 }, true)).unwrap();
        assert_eq!(proxied.policy_hash(), same.policy_hash(), "同样的输入同一个指纹");
        assert_eq!(proxied.policy_hash().len(), 64, "sha256 十六进制");
        let open = TurnSandbox::plan(inputs(Network::Open, true)).unwrap();
        assert_ne!(proxied.policy_hash(), open.policy_hash(), "换出网就换指纹");
        let read_only = TurnSandbox::plan(inputs(Network::Proxy { port: 8899 }, false)).unwrap();
        assert_ne!(proxied.policy_hash(), read_only.policy_hash(), "换写权限就换指纹");
        let grant = proxied.grant();
        assert_eq!(grant["policyHash"], proxied.policy_hash());
        assert!(grant["osBuild"].is_string() || grant["osBuild"].is_null());
        assert_eq!(grant["capabilities"]["checked"], false, "测试环境没有能力报告");
        drop(proxied);
        drop(same);
        drop(open);
        drop(read_only);
        std::fs::remove_dir_all(&root).ok();
    }

    // 网关要回问基座：代理档里基座端口和被声明过的本地服务一样放行；
    // 严格档（读白名单）也走同一条网络规则，不然审批请求发不出去。
    #[test]
    fn the_base_port_is_reachable_in_strict_proxy_turns() {
        let root = temp_root("base-port");
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("base-port-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: String::new(),
            home: None,
            network: Network::Proxy { port: 8899 },
            file_bytes: None,
            processes: None,
            strict: true,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: vec![8799],
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        assert!(plan.local_ports().contains(&8799));
        let profile = seatbelt::render(seatbelt::RenderInputs {
            writable: plan.writable(),
            read_deny: plan.read_deny(),
            read_allow: plan.read_allow(),
            read_ancestors: plan.read_ancestors(),
            scratch_deny: plan.scratch_deny(),
            scratch_allow: plan.scratch_allow(),
            git_deny: plan.git_deny(),
            late_allow: plan.late_allow(),
            late_read_allow: plan.late_read_allow(),
            late_read_allow_ancestors: plan.late_read_allow_ancestors(),
            network: plan.network(),
            services: plan.services(),
            local_ports: plan.local_ports(),
            unix_bind: plan.unix_bind(),
            mach_register: plan.mach_register(),
            late_allow_ancestors: plan.late_allow_ancestors(),
            broad_mach: plan.broad_mach(),
            denial_tag: plan.denial_tag(),
        });
        assert!(profile.contains("(remote ip \"localhost:8899\")"), "代理档照旧只开代理");
        assert!(profile.contains("(remote ip \"localhost:8799\")"), "基座端口也要能连回");
        drop(plan);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_plan_owns_its_scratch_and_takes_it_with_it() {
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("plan-test-{}", std::process::id()),
            work: std::env::temp_dir().display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: String::new(),
            home: None,
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: false,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        let scratch = plan.scratch().to_path_buf();
        assert!(scratch.is_dir());
        assert!(plan.writable().contains(&scratch), "the scratch is inside the boundary");
        assert_eq!(
            plan.engine_home().is_some(),
            crate::sandbox::enabled(),
            "an engine home exists exactly when the sandbox does"
        );
        drop(plan);
        assert!(!scratch.exists(), "the scratch goes away with the turn");
    }


    // codex 是 Node 启动器 + 原生二进制，配置从 CODEX_HOME 读。严格档要能把它完整跑起来：
    // 包根可读、配置目录在回合里、凭据由基座注入——这是“凭据留在回合进程里”那条债的探针。
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn codex_loads_its_config_inside_the_strict_boundary() {
        use std::process::Stdio;
        if !super::super::seatbelt::available() {
            return;
        }
        let Some(binary) = std::env::var_os("LODGE_CODEX_BIN").map(PathBuf::from).or_else(|| {
            std::process::Command::new("which").arg("codex").output().ok()
                .filter(|output| output.status.success())
                .map(|output| PathBuf::from(String::from_utf8_lossy(&output.stdout).trim()))
        }) else {
            return;
        };
        if !binary.exists() {
            return;
        }
        let root = temp_root("codex-strict");
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("codex-strict-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: root.join("base").display().to_string(),
            home: std::env::var_os("HOME").map(PathBuf::from),
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: true,
            allow_work_write: true,
            engine_binary: Some(binary.clone()),
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        let profile = plan.scratch().join("sandbox.sb");
        std::fs::write(
            &profile,
            super::super::seatbelt::render(seatbelt::RenderInputs {
            writable: plan.writable(),
            read_deny: plan.read_deny(),
            read_allow: plan.read_allow(),
            read_ancestors: plan.read_ancestors(),
            scratch_deny: plan.scratch_deny(),
            scratch_allow: plan.scratch_allow(),
            git_deny: plan.git_deny(),
            late_allow: plan.late_allow(),
            late_read_allow: plan.late_read_allow(),
            late_read_allow_ancestors: plan.late_read_allow_ancestors(),
            network: plan.network(),
            services: plan.services(),
            local_ports: plan.local_ports(),
            unix_bind: plan.unix_bind(),
            mach_register: plan.mach_register(),
            late_allow_ancestors: plan.late_allow_ancestors(),
            broad_mach: plan.broad_mach(),
            denial_tag: plan.denial_tag(),
        }),
        )
        .unwrap();
        let home = plan.scratch().join("home");
        std::fs::create_dir_all(home.join("Library")).unwrap();
        let codex_home = plan.scratch().join("codex");
        std::fs::create_dir_all(&codex_home).unwrap();
        let gitconfig = plan.scratch().join("gitconfig");
        std::fs::write(&gitconfig, "").unwrap();
        let output = tokio::process::Command::new(super::super::seatbelt::SANDBOX_EXEC)
            .arg("-f")
            .arg(&profile)
            .arg("--")
            .arg(&binary)
            .arg("mcp")
            .arg("list")
            .current_dir(&work)
            .env_clear()
            .env("HOME", &home)
            .env("CODEX_HOME", &codex_home)
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("TMPDIR", std::env::temp_dir())
            .env("GIT_CONFIG_GLOBAL", &gitconfig)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::null())
            .output()
            .await
            .unwrap();
        assert!(
            output.status.success(),
            "codex must load its config inside the strict boundary; stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        drop(plan);
        let _ = std::fs::remove_dir_all(&root);
    }

    // 成员的工作副本是 git worktree：它的 `.git` 是一个指针，真正的元数据在源仓库的
    // `.git/worktrees/<name>` 里。严格档只放行工作副本本身，git 一读元数据就会失败——
    // 而“git 状态可读”是边界的能力契约。这条测试问的是这个事实，不是规则字面。
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_linked_worktree_still_answers_git_status_in_strict() {
        use std::process::Stdio;

        if !super::super::seatbelt::available() {
            return;
        }
        let root = temp_root("git-status-strict");
        // 真房的工作副本从用户自己的仓库开出来：源仓库不在临时目录里。
        // 源码放在 HOME 下（严格档不读 HOME），才能问出“git 元数据在允许根之外”这件事。
        let home_root = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("Library")
            .join("Caches");
        let source = home_root.join(format!("lodge-git-source-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&source);
        std::fs::create_dir_all(&source).unwrap();
        let git = |args: &[&str], cwd: &Path| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(cwd)
                .env("GIT_AUTHOR_NAME", "Lodge")
                .env("GIT_AUTHOR_EMAIL", "lodge@localhost")
                .env("GIT_COMMITTER_NAME", "Lodge")
                .env("GIT_COMMITTER_EMAIL", "lodge@localhost")
                .output()
                .unwrap()
        };
        assert!(git(&["init", "-q"], &source).status.success());
        std::fs::write(source.join("hello.txt"), "hello\n").unwrap();
        assert!(git(&["add", "hello.txt"], &source).status.success());
        assert!(git(&["commit", "-qm", "base"], &source).status.success());
        let work = root.join("work");
        assert!(git(&["worktree", "add", "--detach", work.to_str().unwrap(), "HEAD"], &source).status.success());
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("git-status-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: root.join("base").display().to_string(),
            home: std::env::var_os("HOME").map(PathBuf::from),
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: true,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: Vec::new(),
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        let profile = plan.scratch().join("sandbox.sb");
        std::fs::write(
            &profile,
            super::super::seatbelt::render(seatbelt::RenderInputs {
            writable: plan.writable(),
            read_deny: plan.read_deny(),
            read_allow: plan.read_allow(),
            read_ancestors: plan.read_ancestors(),
            scratch_deny: plan.scratch_deny(),
            scratch_allow: plan.scratch_allow(),
            git_deny: plan.git_deny(),
            late_allow: plan.late_allow(),
            late_read_allow: plan.late_read_allow(),
            late_read_allow_ancestors: plan.late_read_allow_ancestors(),
            network: plan.network(),
            services: plan.services(),
            local_ports: plan.local_ports(),
            unix_bind: plan.unix_bind(),
            mach_register: plan.mach_register(),
            late_allow_ancestors: plan.late_allow_ancestors(),
            broad_mach: plan.broad_mach(),
            denial_tag: plan.denial_tag(),
        }),
        )
        .unwrap();
        let home = plan.scratch().join("home");
        std::fs::create_dir_all(home.join("Library")).unwrap();
        // 和 apply 一样：严格档不读系统/真实 HOME 的 git 配置，给一份空配置。
        let gitconfig = plan.scratch().join("gitconfig");
        std::fs::write(&gitconfig, "").unwrap();
        let output = tokio::process::Command::new(super::super::seatbelt::SANDBOX_EXEC)
            .arg("-f")
            .arg(&profile)
            .arg("--")
            .arg("git")
            .arg("-C")
            .arg(&work)
            .arg("status")
            .arg("--porcelain")
            .current_dir(&work)
            .env_clear()
            .env("HOME", &home)
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("TMPDIR", std::env::temp_dir())
            .env("GIT_CONFIG_GLOBAL", &gitconfig)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::null())
            .output()
            .await
            .unwrap();
        assert!(
            output.status.success(),
            "git status must work inside a linked worktree under strict; stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        // 读放开不等于写放开：提交仍然归平台，成员改不了仓库元数据。
        let commit = tokio::process::Command::new(super::super::seatbelt::SANDBOX_EXEC)
            .arg("-f")
            .arg(&profile)
            .arg("--")
            .arg("git")
            .arg("-C")
            .arg(&work)
            .args(["-c", "user.name=Lodge", "-c", "user.email=lodge@localhost"])
            .args(["commit", "--allow-empty", "-qm", "probe"])
            .env_clear()
            .env("HOME", &home)
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("TMPDIR", std::env::temp_dir())
            .env("GIT_CONFIG_GLOBAL", &gitconfig)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::null())
            .output()
            .await
            .unwrap();
        assert!(!commit.status.success(), "git commits must stay refused under strict");
        drop(plan);
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&source);
    }

    // 真房遗留：严格档成为默认后，规划师的判定工具连续交不回方案。边界这里是最可能断的一环：
    // 门禁服务器在严格档里起不起得来、调不调得通。这条测试把真正的脚本放进真正渲染出的
    // 规则里跑一遍，说的是可执行的事实，不是规则字面。
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn the_gate_server_starts_and_answers_inside_the_strict_boundary() {
        use std::process::Stdio;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        if !super::super::seatbelt::available() {
            return;
        }
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("repo root")
            .to_path_buf();
        let script = repo.join("server").join("crew").join("gate").join("mcp-server.js"); // base-vocab-ok: 被测对象是产品脚本
        if !script.is_file() {
            return;
        }
        let root = temp_root("gate-strict");
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let plan = TurnSandbox::plan(TurnInputs {
            turn_id: format!("gate-strict-{}", std::process::id()),
            work: work.display().to_string(),
            other_worktrees: Vec::new(),
            base_dir: root.join("base").display().to_string(),
            home: std::env::var_os("HOME").map(PathBuf::from),
            network: Network::Open,
            file_bytes: None,
            processes: None,
            strict: true,
            allow_work_write: true,
            engine_binary: None,
            mcp_reads: vec![repo.clone()],
            local_ports: Vec::new(),
            session_home: None,
            input_roots: Vec::new(),
            seed_paths: Vec::new(),
        })
        .unwrap();
        let profile = plan.scratch().join("sandbox.sb");
        std::fs::write(
            &profile,
            super::super::seatbelt::render(seatbelt::RenderInputs {
            writable: plan.writable(),
            read_deny: plan.read_deny(),
            read_allow: plan.read_allow(),
            read_ancestors: plan.read_ancestors(),
            scratch_deny: plan.scratch_deny(),
            scratch_allow: plan.scratch_allow(),
            git_deny: plan.git_deny(),
            late_allow: plan.late_allow(),
            late_read_allow: plan.late_read_allow(),
            late_read_allow_ancestors: plan.late_read_allow_ancestors(),
            network: plan.network(),
            services: plan.services(),
            local_ports: plan.local_ports(),
            unix_bind: plan.unix_bind(),
            mach_register: plan.mach_register(),
            late_allow_ancestors: plan.late_allow_ancestors(),
            broad_mach: plan.broad_mach(),
            denial_tag: plan.denial_tag(),
        }),
        )
        .unwrap();
        // 和 apply 一样：严格档的 HOME 是回合里的一次性目录。
        let home = plan.scratch().join("home");
        std::fs::create_dir_all(home.join("Library")).unwrap();
        let mut command = tokio::process::Command::new(super::super::seatbelt::SANDBOX_EXEC);
        command
            .arg("-f")
            .arg(&profile)
            .arg("--")
            .arg("node")
            .arg(&script)
            .current_dir(&work)
            .env_clear()
            .env("HOME", &home)
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("TMPDIR", std::env::temp_dir())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().expect("spawn the gate inside the boundary");
        let stderr = child.stderr.take().unwrap();
        let errs = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let sink = errs.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let mut text = sink.lock().unwrap();
                text.push_str(&line);
                text.push('\n');
            }
        });
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap()).lines();
        async fn read_line(
            lines: &mut tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
        ) -> Result<String, String> {
            tokio::time::timeout(std::time::Duration::from_secs(20), lines.next_line())
                .await
                .map_err(|_| "the gate did not answer within 20s".to_string())
                .and_then(|line| line.map_err(|error| error.to_string()))
                .map(|line| line.unwrap_or_default())
        }
        let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"0"}}}"#;
        stdin.write_all(format!("{init}\n").as_bytes()).await.unwrap();
        stdin.flush().await.unwrap();
        let hello = read_line(&mut stdout).await.unwrap_or_else(|error| panic!("{error}; stderr: {}", errs.lock().unwrap()));
        assert!(
            hello.contains("lodge-gate"),
            "the gate must answer inside the strict boundary; got {hello}; stderr: {}",
            errs.lock().unwrap()
        );
        // 测试输入放在 fixtures/：基座的源码里不出现上层的词（门禁扫 src）。
        // 这段 JSON 只是交给产品自己的门禁服务器，基座不解析它。
        let plan_args: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/gate-plan.json")).unwrap();
        let call = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "submit_plan", "arguments": plan_args }
        });
        stdin.write_all(format!("{call}\n").as_bytes()).await.unwrap();
        stdin.flush().await.unwrap();
        let answer = read_line(&mut stdout).await.unwrap_or_else(|error| panic!("{error}; stderr: {}", errs.lock().unwrap()));
        assert!(
            answer.contains("\"kind\":\"plan\"") && !answer.contains("\"isError\":true"),
            "submit_plan must work inside the strict boundary; got {answer}; stderr: {}",
            errs.lock().unwrap()
        );
        let _ = child.kill().await;
        drop(plan);
        let _ = std::fs::remove_dir_all(&root);
    }
}
