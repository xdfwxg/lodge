//! MXC 后端（探针阶段）：把这一回合的边界翻译成 MXC 请求，交给基座自己的
//! `--mxc-exec` 助手进程执行。契约仍然是 `TurnSandbox`，这里只是一层翻译。
//!
//! 助手进程存在的理由：驱动和执行器都按 `Command` 起进程，MXC 的 API 不是
//! Command；助手继承 stdio 调 MXC 的 `SpawnStdio::Inherit`，把语义留在原处。
//! 它先于正式迁移落地，用来回答“MXC 能不能表达我们的边界”。

use mxc_sdk::v1::configs::SeatbeltConfig;
use mxc_sdk::v1::{
    spawn_with_extended_options, ContainerRequest, Containment, FilesystemPolicy, NetworkAction,
    NetworkEgressPolicy, NetworkPolicy, NetworkRuntimeConfig, SpawnExtendedOptions, SpawnStdio,
    UiPolicy,
};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::sandbox::{Network, TurnSandbox};

/// 写进回合临时目录、交给 `--mxc-exec` 的请求。它是内部缓存，不是契约。
#[derive(Serialize, Deserialize)]
pub struct MxcExecRequest {
    pub command_line: String,
    pub cwd: String,
    pub env: Vec<(String, String)>,
    pub file_bytes: Option<u64>,
    pub network: MxcNetwork,
    pub filesystem: MxcFilesystem,
    /// macOS：整份 SBPL 规则；给了它，MXC 的 policy 字段不参与。
    pub profile_override: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "kebab-case")]
pub enum MxcNetwork {
    None,
    Proxy { ports: Vec<u16> },
    Open,
}

#[derive(Serialize, Deserialize, Default)]
pub struct MxcFilesystem {
    pub readwrite: Vec<String>,
    pub readonly: Vec<String>,
    pub denied: Vec<String>,
}

/// 后端可立起来：MXC 报宿主支持，且至少有一个可用后端（macOS 是 seatbelt）。
/// 不只看“编译进来了”——后端工具不在时报 off，回合不会被带出去裸跑。
pub fn available() -> bool {
    let support = mxc_sdk::v1::platform_support();
    support.is_supported && !support.available_methods.is_empty()
}

/// 把 `Command` 换成 `current_exe --mxc-exec <request.json>`。
pub fn apply(sandbox: &TurnSandbox, command: Command) -> Result<Command, String> {
    let inner = command.as_std();
    let program = inner.get_program().to_string_lossy().to_string();
    let args: Vec<String> = inner
        .get_args()
        .map(|arg| arg.to_string_lossy().to_string())
        .collect();
    let cwd = inner
        .get_current_dir()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| sandbox.work().display().to_string());
    let env: Vec<(String, String)> = inner
        .get_envs()
        .filter_map(|(key, value)| {
            value.map(|value| {
                (
                    key.to_string_lossy().to_string(),
                    value.to_string_lossy().to_string(),
                )
            })
        })
        .collect();

    let request = MxcExecRequest {
        command_line: command_line(&program, &args),
        cwd,
        env,
        file_bytes: Some(sandbox.file_bytes()),
        network: match sandbox.network() {
            Network::None => MxcNetwork::None,
            Network::Proxy { port } => {
                let mut ports = vec![*port];
                ports.extend(sandbox.local_ports().iter().copied());
                ports.sort();
                ports.dedup();
                MxcNetwork::Proxy { ports }
            }
            Network::Open => MxcNetwork::Open,
        },
        filesystem: filesystem(sandbox),
        profile_override: if use_mxc_policy() {
            None
        } else {
            profile_override(sandbox)
        },
    };

    let path = sandbox
        .scratch()
        .join(format!("mxc-{}.json", uuid::Uuid::new_v4()));
    let bytes = serde_json::to_vec(&request).map_err(|error| error.to_string())?;
    std::fs::write(&path, &bytes).map_err(|error| format!("MXC 请求写不出来：{error}"))?;

    let exe = std::env::current_exe()
        .map_err(|error| format!("找不到基座自己的可执行文件：{error}"))?;
    let mut wrapped = Command::new(exe);
    wrapped.arg("--mxc-exec").arg(&path);
    wrapped.current_dir(sandbox.work());
    wrapped
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    wrapped.kill_on_drop(true);
    #[cfg(unix)]
    wrapped.process_group(0);
    Ok(wrapped)
}

/// `LODGE_SANDBOX_POLICY=mxc`：用 MXC 自己的 policy 字段（上层一套策略）。
/// 默认仍是 `profileOverride` 带我们的规则，两者互斥。
fn use_mxc_policy() -> bool {
    std::env::var("LODGE_SANDBOX_POLICY").map(|value| value == "mxc").unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn profile_override(sandbox: &TurnSandbox) -> Option<String> {
    Some(super::seatbelt::render(super::seatbelt::RenderInputs {
        writable: sandbox.writable(),
        read_deny: sandbox.read_deny(),
        read_allow: sandbox.read_allow(),
        read_ancestors: sandbox.read_ancestors(),
        scratch_deny: sandbox.scratch_deny(),
        scratch_allow: sandbox.scratch_allow(),
        git_deny: sandbox.git_deny(),
        late_allow: sandbox.late_allow(),
        network: sandbox.network(),
        services: sandbox.services(),
        local_ports: sandbox.local_ports(),
        unix_bind: sandbox.unix_bind(),
        mach_register: sandbox.mach_register(),
        late_allow_ancestors: sandbox.late_allow_ancestors(),
        broad_mach: sandbox.broad_mach(),
        denial_tag: sandbox.denial_tag(),
    }))
}

#[cfg(not(target_os = "macos"))]
fn profile_override(_sandbox: &TurnSandbox) -> Option<String> {
    None
}

fn filesystem(sandbox: &TurnSandbox) -> MxcFilesystem {
    let mut readonly: Vec<String> = Vec::new();
    if sandbox.is_strict() {
        readonly.extend(sandbox.read_allow().iter().map(|path| path_text(path)));
        readonly.extend(sandbox.read_ancestors().iter().map(|path| path_text(path)));
    } else {
        // 标准档是“读全部、只拒绝名单”。MXC policy 没有这个语义，
        // 用“只读的已知根”近似：HOME 与系统目录只读，写只落在可写根。
        if let Some(home) = std::env::var_os("HOME") {
            readonly.push(path_text(std::path::Path::new(&home)));
        }
        for path in [
            "/Applications", "/Library", "/System", "/usr", "/bin", "/sbin", "/opt", "/Users",
            "/private/etc", "/etc", "/private/var/db", "/private/var/run",
            "/private/var/select", "/dev",
        ] {
            readonly.push(path.to_string());
        }
    }
    let writable: Vec<String> = sandbox.writable().iter().map(|path| path_text(path)).collect();
    let work = path_text(sandbox.work());
    let work_writable = writable
        .iter()
        .any(|write| std::path::Path::new(&work).starts_with(write));
    if !work_writable {
        readonly.push(work);
    }
    // MXC 把 readonly 当成“这片只能读”：祖先目录会连带挡住可写子树（实测传 `/`
    // 后整个沙箱写不进去）。只保留不与任何可写根重叠的只读路径。
    readonly.retain(|path| {
        path != "/"
            && !writable
                .iter()
                .any(|write| std::path::Path::new(write).starts_with(path))
    });
    let mut denied: Vec<String> = Vec::new();
    for list in [sandbox.read_deny(), sandbox.git_deny()] {
        denied.extend(list.iter().map(|path| path_text(path)));
    }
    dedup(&mut readonly);
    dedup(&mut denied);
    // MXC 的生成规则没有替子进程放行终端设备；没有 /dev/null，`git` 和任何
    // `stdio: 'ignore'` 的子进程都会 EPERM。设备只按名字给，别的不碰。
    let mut readwrite = writable;
    for device in ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/tty"] {
        readwrite.push(device.to_string());
    }
    dedup(&mut readwrite);
    MxcFilesystem {
        readwrite,
        readonly,
        denied,
    }
}

fn path_text(path: &std::path::Path) -> String {
    path.display().to_string()
}

fn dedup(list: &mut Vec<String>) {
    list.sort();
    list.dedup();
}

/// `/bin/sh -c` 会吃这一整行：每个参数单独加引号，argv 原样到达。
pub fn command_line(program: &str, args: &[String]) -> String {
    std::iter::once(program)
        .chain(args.iter().map(String::as_str))
        .map(quote)
        .collect::<Vec<_>>()
        .join(" ")
}

fn quote(arg: &str) -> String {
    if !arg.is_empty()
        && arg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-./:=@,+".contains(c))
    {
        return arg.to_string();
    }
    format!("'{}'", arg.replace('\'', "'\\''"))
}

fn containment() -> Containment {
    #[cfg(target_os = "macos")]
    {
        Containment::Seatbelt(SeatbeltConfig::default())
    }
    #[cfg(target_os = "linux")]
    {
        Containment::Bubblewrap
    }
    #[cfg(windows)]
    {
        Containment::Process
    }
}

/// `--mxc-exec <request.json>`：在调用方的 stdio 上跑 MXC，父进程没了就收掉。
pub fn exec_entry(args: &[String]) -> i32 {
    let Some(path) = args.first() else {
        eprintln!("lodge-base-slice: --mxc-exec 需要一个请求文件");
        return 2;
    };
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            eprintln!("lodge-base-slice: 读不了 MXC 请求：{error}");
            return 2;
        }
    };
    let request: MxcExecRequest = match serde_json::from_str(&text) {
        Ok(request) => request,
        Err(error) => {
            eprintln!("lodge-base-slice: MXC 请求格式不对：{error}");
            return 2;
        }
    };
    #[cfg(unix)]
    if let Some(bytes) = request.file_bytes {
        let limit = libc::rlimit {
            rlim_cur: bytes,
            rlim_max: bytes,
        };
        unsafe {
            libc::setrlimit(libc::RLIMIT_FSIZE, &limit);
        }
    }

    let mut mxc = ContainerRequest::new(request.command_line.clone());
    #[cfg(target_os = "macos")]
    if let Some(profile) = request.profile_override.clone() {
        let mut config = SeatbeltConfig::default();
        config.profile_override = Some(profile);
        mxc.containment = Containment::Seatbelt(config);
        mxc.working_directory = Some(request.cwd.clone());
        mxc.environment = Some(request.env.clone());
        mxc.inherit_default_environment = Some(false);
        return run_mxc(mxc);
    }
    mxc.filesystem = Some(FilesystemPolicy {
        readwrite_paths: request.filesystem.readwrite.clone(),
        readonly_paths: request.filesystem.readonly.clone(),
        denied_paths: request.filesystem.denied.clone(),
        clear_policy_on_exit: Some(true),
    });
    mxc.network = Some(NetworkPolicy {
        egress: Some(match &request.network {
            MxcNetwork::None => NetworkEgressPolicy {
                default: Some(NetworkAction::Deny),
                allow: None,
                deny: None,
            },
            // Seatbelt 后端不支持 egress 的 allow/deny 规则；只支持默认策略 +
            // 回环代理可达。代理端口由 MXC 自己放行，其余出网仍然拒绝。
            MxcNetwork::Proxy { .. } => NetworkEgressPolicy {
                default: Some(NetworkAction::Deny),
                allow: None,
                deny: None,
            },
            MxcNetwork::Open => NetworkEgressPolicy {
                default: Some(NetworkAction::Allow),
                allow: None,
                deny: None,
            },
        }),
        ingress: None,
        runtime_config: match &request.network {
            MxcNetwork::Proxy { ports } => Some(NetworkRuntimeConfig {
                network_proxy: ports
                    .first()
                    .map(|port| format!("http://127.0.0.1:{port}")),
            }),
            _ => None,
        },
    });
    mxc.ui = Some(UiPolicy::default());
    mxc.containment = containment();
    mxc.working_directory = Some(request.cwd.clone());
    mxc.environment = Some(request.env.clone());
    mxc.inherit_default_environment = Some(false);

    run_mxc(mxc)
}

fn run_mxc(mxc: ContainerRequest) -> i32 {
    let mut options = SpawnExtendedOptions::default();
    options.stdio = SpawnStdio::Inherit;
    let mut process = match spawn_with_extended_options(mxc, options) {
        Ok(process) => process,
        Err(error) => {
            eprintln!("lodge-base-slice: MXC 起不来：{error:?}");
            return 1;
        }
    };

    #[cfg(unix)]
    {
        use std::sync::atomic::{AtomicBool, Ordering};
        static STOP: AtomicBool = AtomicBool::new(false);
        extern "C" fn stop(_: libc::c_int) {
            STOP.store(true, Ordering::SeqCst);
        }
        unsafe {
            let handler = stop as extern "C" fn(libc::c_int) as libc::sighandler_t;
            libc::signal(libc::SIGTERM, handler);
            libc::signal(libc::SIGINT, handler);
        }
        let parent = unsafe { libc::getppid() };
        loop {
            if let Ok(Some(code)) = process.try_wait() {
                // MXC 把“被信号杀掉”报成 255；驱动靠直接子进程的信号位判断
                // “是有人要它停，不重试”。用同一个信号退出，别让重试把停掉的动作又跑起来。
                if code < 0 || code == 255 {
                    unsafe {
                        libc::signal(libc::SIGKILL, libc::SIG_DFL);
                        libc::kill(libc::getpid(), libc::SIGKILL);
                    }
                }
                return code;
            }
            if STOP.load(Ordering::SeqCst) || unsafe { libc::getppid() } != parent {
                let _ = process.kill();
                let _ = process.wait();
                return 143;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    #[cfg(not(unix))]
    {
        match process.wait() {
            Ok(mxc_sdk::v1::WaitResult::Exited(code)) => code,
            Ok(mxc_sdk::v1::WaitResult::TimedOut) => 124,
            Err(error) => {
                eprintln!("lodge-base-slice: MXC 等待失败：{error}");
                1
            }
        }
    }
}
