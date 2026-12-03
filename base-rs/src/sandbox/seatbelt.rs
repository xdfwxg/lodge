//! macOS Seatbelt 后端：只做两件事——把边界渲染成 SBPL，把命令包进 sandbox-exec。
//! 这里不判断什么该允许；规则全部来自 `plan.rs` 构造好的值。

use std::path::{Path, PathBuf};

use std::process::Stdio;
use tokio::process::Command;

use super::plan::{Network, ServiceNeeds};

pub const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

pub fn available() -> bool {
    Path::new(SANDBOX_EXEC).exists()
}

fn escape(path: &Path) -> String {
    path.display().to_string().replace('\\', "\\\\").replace('"', "\\\"")
}

/// 规则顺序即语义：Seatbelt 最后匹配的规则生效，所以先放开、再挡读隔离、最后把 `.git` 收回只读。
/// `network-bind` 故意不写：本地监听（dev server、HTTP MCP）默认不允许，探针 `localBind` 锁住这个决定。
/// 与引擎无关的基础授权。规则集对照 anthropics/sandbox-runtime（Apache-2.0）的
/// macOS 规则：进程、Mach 服务、IOKit、sysctl 都按“列出最小集合”给，不给通配。
const BASE_RULES_HEAD: &str = r#"(allow process-exec)
(allow process-fork)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))
(allow mach-priv-task-port (target same-sandbox))
(allow user-preference-read)
"#;

/// 普通回合的 Mach 服务：列出最小集合，不给通配（对照 anthropics/sandbox-runtime）。
const MACH_RULES_NARROW: &str = r#"(allow mach-lookup
  (global-name "com.apple.audio.systemsoundserver")
  (global-name "com.apple.distributed_notifications@Uv3")
  (global-name "com.apple.FontObjectsServer")
  (global-name "com.apple.fonts")
  (global-name "com.apple.logd")
  (global-name "com.apple.lsd.mapdb")
  (global-name "com.apple.PowerManagement.control")
  (global-name "com.apple.system.logger")
  (global-name "com.apple.system.notification_center")
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.bsd.dirhelper")
  (global-name "com.apple.securityd.xpc")
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name "com.apple.SecurityServer")
)
"#;

/// 这一回合能力类要额外带的系统服务。加一台新引擎不该改这里；
/// 加一类新能力才改这里（例如以后有 GUI 执行）。
fn service_rules(services: ServiceNeeds) -> String {
    let mut rules = String::new();
    if services.tls {
        // 引擎的 TLS 验证走 Security.framework；缺了 trustd，连接建立后每个请求都失败，
        // 引擎会一直重连（真房：codex 连上代理但模型请求全部 Connection failed）。
        rules.push_str("\n(allow mach-lookup (global-name \"com.apple.trustd.agent\"))");
    }
    if services.proxy {
        // 引擎读系统代理配置；只给 env 代理时，这条缺了会让部分引擎判断“没有网络”。
        rules.push_str("\n(allow mach-lookup (global-name \"com.apple.SystemConfiguration.configd\"))");
    }
    if services.native {
        // 原生 CLI 可能观察文件变化；读仍然受文件规则约束。
        rules.push_str("\n(allow mach-lookup (global-name \"com.apple.FSEvents\"))");
    }
    rules
}

/// 平台执行者（截图渲染器）的 Mach 服务：整套放行，剪贴板仍然挡住。
const MACH_RULES_BROAD: &str = r#"(allow mach-lookup)
(deny mach-lookup (global-name-prefix "com.apple.pasteboard"))
"#;

const BASE_RULES_TAIL: &str = r#"(allow ipc-posix-shm)
(allow ipc-posix-sem)
(allow iokit-open
  (iokit-registry-entry-class "IOSurfaceRootUserClient")
  (iokit-registry-entry-class "RootDomainUserClient")
  (iokit-user-client-class "IOSurfaceSendRight")
)
(allow iokit-get-properties)
(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))
(allow sysctl-read
  (sysctl-name "hw.activecpu")
  (sysctl-name "hw.busfrequency_compat")
  (sysctl-name "hw.byteorder")
  (sysctl-name "hw.cacheconfig")
  (sysctl-name "hw.cachelinesize_compat")
  (sysctl-name "hw.cpufamily")
  (sysctl-name "hw.cpufrequency")
  (sysctl-name "hw.cpufrequency_compat")
  (sysctl-name "hw.cputype")
  (sysctl-name "hw.l1dcachesize_compat")
  (sysctl-name "hw.l1icachesize_compat")
  (sysctl-name "hw.l2cachesize_compat")
  (sysctl-name "hw.l3cachesize_compat")
  (sysctl-name "hw.logicalcpu")
  (sysctl-name "hw.logicalcpu_max")
  (sysctl-name "hw.machine")
  (sysctl-name "hw.memsize")
  (sysctl-name "hw.ncpu")
  (sysctl-name "hw.nperflevels")
  (sysctl-name "hw.packages")
  (sysctl-name "hw.pagesize_compat")
  (sysctl-name "hw.pagesize")
  (sysctl-name "hw.physicalcpu")
  (sysctl-name "hw.physicalcpu_max")
  (sysctl-name "hw.tbfrequency_compat")
  (sysctl-name "hw.vectorunit")
  (sysctl-name "kern.argmax")
  (sysctl-name "kern.bootargs")
  (sysctl-name "kern.hostname")
  (sysctl-name "kern.hv_vmm_present")
  (sysctl-name "kern.maxfiles")
  (sysctl-name "kern.maxfilesperproc")
  (sysctl-name "kern.maxproc")
  (sysctl-name "kern.ngroups")
  (sysctl-name "kern.osproductversion")
  (sysctl-name "kern.osrelease")
  (sysctl-name "kern.ostype")
  (sysctl-name "kern.osvariant_status")
  (sysctl-name "kern.osversion")
  (sysctl-name "kern.secure_kernel")
  (sysctl-name "kern.tcsm_available")
  (sysctl-name "kern.tcsm_enable")
  (sysctl-name "kern.usrstack64")
  (sysctl-name "kern.version")
  (sysctl-name "kern.willshutdown")
  (sysctl-name "machdep.cpu.brand_string")
  (sysctl-name "machdep.ptrauth_enabled")
  (sysctl-name "security.mac.lockdown_mode_state")
  (sysctl-name "sysctl.proc_cputype")
  (sysctl-name "vm.loadavg")
  (sysctl-name-prefix "hw.optional.arm")
  (sysctl-name-prefix "hw.optional.arm.")
  (sysctl-name-prefix "hw.optional.armv8_")
  (sysctl-name-prefix "hw.perflevel")
  (sysctl-name-prefix "kern.proc.all")
  (sysctl-name-prefix "kern.proc.pgrp.")
  (sysctl-name-prefix "kern.proc.pid.")
  (sysctl-name-prefix "machdep.cpu.")
  (sysctl-name-prefix "net.routetable.")
)
(allow sysctl-write (sysctl-name "kern.tcsm_enable"))
(allow distributed-notification-post)
(allow file-ioctl (literal "/dev/null"))
(allow file-ioctl (literal "/dev/zero"))
(allow file-ioctl (literal "/dev/random"))
(allow file-ioctl (literal "/dev/urandom"))
(allow file-ioctl (literal "/dev/tty"))
(allow file-ioctl file-read-data file-write-data (require-all (literal "/dev/null") (vnode-type CHARACTER-DEVICE)))
"#;

/// 一次渲染要的全部输入：命名传参，不再十几二十个位置参数各排一遍。
pub struct RenderInputs<'a> {
    pub writable: &'a [PathBuf],
    pub read_deny: &'a [PathBuf],
    pub read_allow: &'a [PathBuf],
    pub read_ancestors: &'a [PathBuf],
    pub scratch_deny: &'a [PathBuf],
    pub scratch_allow: &'a [PathBuf],
    pub git_deny: &'a [PathBuf],
    pub late_allow: &'a [PathBuf],
    pub late_read_allow: &'a [PathBuf],
    pub late_read_allow_ancestors: &'a [PathBuf],
    pub network: &'a Network,
    pub services: ServiceNeeds,
    pub local_ports: &'a [u16],
    pub unix_bind: &'a [PathBuf],
    pub mach_register: &'a [String],
    pub late_allow_ancestors: &'a [PathBuf],
    pub broad_mach: bool,
    pub denial_tag: Option<&'a str>,
}

pub fn render(inputs: RenderInputs<'_>) -> String {
    let RenderInputs {
        writable,
        read_deny,
        read_allow,
        read_ancestors,
        scratch_deny,
        scratch_allow,
        git_deny,
        late_allow,
        late_read_allow,
        late_read_allow_ancestors,
        network,
        services,
        local_ports,
        unix_bind,
        mach_register,
        late_allow_ancestors,
        broad_mach,
        denial_tag,
    } = inputs;
    let network_rules = match network {
        Network::Proxy { port } => {
            let mut rules = String::from("(deny network-outbound)");
            rules.push_str(&localhost_rules(*port));
            for local in local_ports {
                if *local != *port {
                    rules.push_str(&localhost_rules(*local));
                }
            }
            rules
        }
        Network::Open => "(allow network*)".to_string(),
        Network::None => "(deny network-outbound)".to_string(),
    };
    // 本机进程间通信：只有声明的目录里能绑 unix socket；TCP/别的 socket 仍然不许。
    let unix_bind_rules = unix_bind
        .iter()
        .map(|path| format!("\n(allow network-bind (local unix-socket (subpath \"{}\")))", escape(path)))
        .collect::<String>();
    // 渲染器要注册自己的 mach 服务：只按声明的前缀放行，别的名字照旧拒绝。
    let mach_register_rules = mach_register
        .iter()
        .map(|prefix| format!("\n(allow mach-register (global-name-prefix \"{prefix}\"))"))
        .collect::<String>();
    // 标准档读默认开放；严格档先整片拒绝，再放行白名单和祖先目录（只放路径查找）。
    let read_rules = if read_allow.is_empty() {
        "(allow file-read*)".to_string()
    } else {
        let allows = read_allow
            .iter()
            .map(|path| format!("(subpath \"{}\")", escape(path)))
            .collect::<Vec<_>>()
            .join(" ");
        let ancestors = read_ancestors
            .iter()
            .map(|path| format!("(literal \"{}\")", escape(path)))
            .collect::<Vec<_>>()
            .join(" ");
        format!(
            "(deny file-read*)\n(allow file-read* {allows})\n(allow file-read* {ancestors})"
        )
    };
    let writable_rules = writable
        .iter()
        .map(|path| format!("(subpath \"{}\")", escape(path)))
        .collect::<Vec<_>>()
        .join(" ");
    let deny_rules = read_deny
        .iter()
        .map(|path| format!("(deny file-read* file-write* (subpath \"{}\"))\n", escape(path)))
        .collect::<String>();
    let git_rules = git_deny
        .iter()
        .map(|path| format!("(deny file-write* (subpath \"{}\"))\n", escape(path)))
        .collect::<String>();
    let scratch_deny_rules = scratch_deny
        .iter()
        .map(|path| format!("(deny file-read* file-write* (subpath \"{}\"))\n", escape(path)))
        .collect::<String>();
    // 引擎会 lstat 自己目录的上一级；只放行公共根这个目录本身，不放行里面的任何条目。
    let scratch_root_literal = scratch_deny
        .iter()
        .map(|path| format!("(allow file-read* (literal \"{}\"))\n", escape(path)))
        .collect::<String>();
    // 公共根先整片拒绝，自己的临时目录最后重新放开（含引擎目录和扩展）。
    let scratch_allow_rules = scratch_allow
        .iter()
        .map(|path| format!("(allow file-read* file-write* (subpath \"{}\"))\n", escape(path)))
        .collect::<String>();
    // 被 deny 盖住、又确实可写的根（工作副本、引擎会话目录）：排在最后重新放开。
    // 别的成员、基座的库仍然读不到——只放开这几份。
    let late_allow_rules = late_allow
        .iter()
        .map(|path| format!("(allow file-read* file-write* (subpath \"{}\"))\n", escape(path)))
        .collect::<String>();
    // 输入根同样可能落在基座数据目录里：deny 之后只放开读，不放开写。
    let late_read_allow_rules = late_read_allow
        .iter()
        .map(|path| format!("(allow file-read* (subpath \"{}\"))\n", escape(path)))
        .collect::<String>();
    let late_read_allow_ancestor_rules = late_read_allow_ancestors
        .iter()
        .map(|path| format!("(allow file-read* (literal \"{}\"))\n", escape(path)))
        .collect::<String>();
    // 这些根被 deny 盖住时，走到它们要经过的每一级目录也得能 lstat 到（只放这一级本身）。
    let late_allow_ancestor_rules = late_allow_ancestors
        .iter()
        .map(|path| format!("(allow file-read* (literal \"{}\"))\n", escape(path)))
        .collect::<String>();
    let mach_rules = if broad_mach {
        MACH_RULES_BROAD.to_string()
    } else {
        format!("{MACH_RULES_NARROW}{}", service_rules(services))
    };
    let profile = format!(
        "(version 1)\n\
         (deny default)\n\
         {BASE_RULES_HEAD}{mach_rules}{BASE_RULES_TAIL}\
         {network_rules}{unix_bind_rules}{mach_register_rules}\n\
         {read_rules}\n\
         (allow file-write* {writable_rules} (literal \"/dev/null\") (literal \"/dev/stdout\") (literal \"/dev/stderr\") (literal \"/dev/fd/1\") (literal \"/dev/fd/2\"))\n\
         {deny_rules}\
         {git_rules}\
         {scratch_deny_rules}\
         {scratch_root_literal}\
         {scratch_allow_rules}\
         {late_allow_rules}{late_read_allow_rules}{late_read_allow_ancestor_rules}{late_allow_ancestor_rules}",
    );
    match denial_tag {
        Some(tag) => tag_denies(&profile, tag),
        None => profile,
    }
}

/// 给每条 deny 规则加上日志标签：Seatbelt 的拒绝事件会带上它，捕获器据此归属回合。
/// 与 MXC 的做法相同（打标 + `log stream`），实现是我们的。
fn tag_denies(profile: &str, tag: &str) -> String {
    let modifier = format!(" (with message \"{}\")", tag.replace('\\', "\\\\").replace('"', "\\\""));
    let mut out = String::with_capacity(profile.len() + 256);
    for line in profile.split_inclusive('\n') {
        let Some(rest) = line.strip_prefix("(deny ") else {
            out.push_str(line);
            continue;
        };
        let ops_end = rest.find(['(', ')', '\n']).unwrap_or(rest.len());
        let ops = rest[..ops_end].trim_end();
        out.push_str("(deny ");
        out.push_str(ops);
        out.push_str(&modifier);
        out.push_str(&rest[ops.len()..]);
    }
    out
}

/// 本机回环上放行一个端口。Seatbelt 只认 `*` 或 `localhost` 当主机名；
/// `remote tcp` 只匹配用 `localhost` 这个名字发起的连接，引擎按 `127.0.0.1` 连代理时会被拒
/// （实测：`(remote tcp "localhost:PORT")` 连 127.0.0.1 失败，`remote ip` 两种写法都放行）。
/// 用 `remote ip`：IPv4 / IPv6 回环都匹配。
/// 少了这条，引擎连本机代理/审批端点会被当成越界（真房：codex 连 127.0.0.1 的出口代理被拒，
/// 一直重连，回合挂住）。
fn localhost_rules(port: u16) -> String {
    format!("\n(allow network-outbound (remote ip \"localhost:{port}\"))")
}

/// 把已经拼好的命令搬进 sandbox-exec：`sandbox-exec -f <规则> -- <原命令...>`。
/// 环境、工作目录、管道和进程组原样带过去；少了哪样，回合就会以另一种方式坏掉。
pub fn wrap(command: Command, profile: &Path) -> Command {
    let mut wrapped = Command::new(SANDBOX_EXEC);
    wrapped
        .arg("-f")
        .arg(profile)
        .arg("--")
        .arg(command.as_std().get_program());
    for arg in command.as_std().get_args() {
        wrapped.arg(arg);
    }
    wrapped
        .current_dir(
            command
                .as_std()
                .get_current_dir()
                .unwrap_or_else(|| Path::new("/tmp")),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // 进程组只存在于 Unix；Windows 的整棵进程树由 Job Object 收口。
    #[cfg(unix)]
    wrapped.process_group(0);
    // 新命令默认继承基座的全部环境；先清掉，再只带原命令显式声明的那几样。
    // 少了这一步，内层 env_clear 会被包装层绕过（孩子照样能读到基座的凭据）。
    wrapped.env_clear();
    for (key, value) in command.as_std().get_envs() {
        match value {
            Some(value) => {
                wrapped.env(key, value);
            }
            None => {
                wrapped.env_remove(key);
            }
        }
    }
    wrapped
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(deny: Vec<PathBuf>, network: Network) -> String {
        render(RenderInputs {
            writable: &[PathBuf::from("/tmp/work")],
            read_deny: &deny,
            read_allow: &[],
            read_ancestors: &[],
            scratch_deny: &[PathBuf::from("/tmp/lodge-turns")],
            scratch_allow: &[PathBuf::from("/tmp/lodge-turns/turn-1")],
            git_deny: &[PathBuf::from("/tmp/work/.git")],
            late_allow: &[],
            late_read_allow: &[],
            late_read_allow_ancestors: &[],
            network: &network,
            services: ServiceNeeds {
                tls: !matches!(network, Network::None),
                proxy: matches!(network, Network::Proxy { .. }),
                native: true,
            },
            local_ports: &[],
            unix_bind: &[],
            mach_register: &[],
            late_allow_ancestors: &[],
            broad_mach: false,
            denial_tag: None,
        })
    }

    #[test]
    fn the_profile_denies_by_default_and_grants_only_the_plan() {
        let text = sample(vec![PathBuf::from("/tmp/sibling")], Network::Proxy { port: 4567 });
        assert!(text.starts_with("(version 1)\n(deny default)"));
        assert!(text.contains("(allow file-write* (subpath \"/tmp/work\")"));
        assert!(text.contains("(deny file-read* file-write* (subpath \"/tmp/sibling\"))"));
        assert!(text.contains("(deny file-write* (subpath \"/tmp/work/.git\"))"));
        // Mach 服务按“列出最小集合”给：没有通配授权，剪贴板自然不在名单里。
        assert!(!text.contains("(allow mach-lookup)\n"), "no blanket mach-lookup");
        assert!(text.contains("(global-name \"com.apple.system.logger\")"));
        // 引擎的 TLS 验证靠 trustd；没有它，连接成功但每个请求都失败。
        assert!(text.contains("(global-name \"com.apple.trustd.agent\")"));
        assert!(!text.contains("com.apple.pasteboard"));
        assert!(text.contains("(allow sysctl-read\n"));
        assert!(!text.contains("(allow sysctl-read)"), "sysctls are an explicit list");
        let scratch_deny = text.find("(deny file-read* file-write* (subpath \"/tmp/lodge-turns\"))").unwrap();
        let scratch_literal = text.find("(allow file-read* (literal \"/tmp/lodge-turns\"))").unwrap();
        let scratch_allow = text.find("(subpath \"/tmp/lodge-turns/turn-1\")").unwrap();
        assert!(scratch_literal > scratch_deny, "the root itself stays lstat-able");
        assert!(scratch_allow > scratch_literal, "the turn's own scratch is re-allowed last");
    }

    #[test]
    fn the_proxy_port_is_reachable_over_ipv4_as_well_as_ipv6() {
        // 真房回归：只写 localhost 时 Seatbelt 只放行 IPv6；codex 直连 127.0.0.1 的出口代理
        // 被当成越界，模型请求全被挡，回合挂住。IPv4 必须单独放行。
        let text = render(RenderInputs {
            writable: &[PathBuf::from("/tmp/work")],
            read_deny: &[],
            read_allow: &[],
            read_ancestors: &[],
            scratch_deny: &[],
            scratch_allow: &[],
            git_deny: &[],
            late_allow: &[],
            late_read_allow: &[],
            late_read_allow_ancestors: &[],
            network: &Network::Proxy { port: 8899 },
            services: ServiceNeeds { tls: true, proxy: true, native: true },
            local_ports: &[8799],
            unix_bind: &[],
            mach_register: &[],
            late_allow_ancestors: &[],
            broad_mach: false,
            denial_tag: None,
        });
        assert!(text.contains("(allow network-outbound (remote ip \"localhost:8899\"))"));
        assert!(text.contains("(allow network-outbound (remote ip \"localhost:8799\"))"));
    }

    #[test]
    fn the_service_classes_follow_the_lease() {
        // 能力类只从租约推：联网就有 TLS，走代理就有系统代理配置，原生执行就有文件事件。
        let proxied = sample(Vec::new(), Network::Proxy { port: 4567 });
        assert!(proxied.contains("com.apple.trustd.agent"));
        assert!(proxied.contains("com.apple.SystemConfiguration.configd"));
        assert!(proxied.contains("com.apple.FSEvents"));
        let offline = sample(Vec::new(), Network::None);
        assert!(!offline.contains("com.apple.trustd.agent"));
        assert!(!offline.contains("com.apple.SystemConfiguration.configd"));
        assert!(offline.contains("com.apple.FSEvents"), "原生 CLI 仍然在自己的进程里跑");
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn the_loopback_rule_actually_admits_ipv4_and_localhost() {
        // 规则文本对不算数：真的起一个只在 IPv4 回环上的监听，让 sandbox-exec 里的 curl 连两次。
        use std::io::{Read, Write};
        use std::net::TcpListener;
        if !available() || !Path::new("/usr/bin/curl").exists() {
            return;
        }
        let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
        let port = listener.local_addr().expect("addr").port();
        std::thread::spawn(move || {
            for _ in 0..8 {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut buffer = [0u8; 1024];
                let _ = stream.read(&mut buffer);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                );
            }
        });
        let profile = std::env::temp_dir().join(format!("lodge-loopback-{port}.sb"));
        std::fs::write(
            &profile,
            format!(
                "(version 1)(allow default)(deny network-outbound){}\n",
                localhost_rules(port)
            ),
        )
        .expect("profile");
        for host in ["127.0.0.1", "localhost"] {
            // 规则里的 localhost 名字要解析；冷缓存时第一次连接会被拒一次，第二次起就稳定。
            // 真房同样看到回合开头一条代理拒绝、随后引擎重连成功。这里以“连得上”为准，
            // 不对冷启动那一次做断言（引擎会重试，基座的快速收口也只在连续失败时触发）。
            let mut last = String::new();
            let mut ok = false;
            for _ in 0..3 {
                let output = std::process::Command::new(SANDBOX_EXEC)
                    .arg("-f")
                    .arg(&profile)
                    .arg("--")
                    .arg("/usr/bin/curl")
                    .arg("-sS")
                    .arg("--noproxy")
                    .arg("*")
                    .arg("-m")
                    .arg("5")
                    .arg("-o")
                    .arg("/dev/null")
                    .arg("-w")
                    .arg("%{http_code}")
                    .arg(format!("http://{host}:{port}/"))
                    .output()
                    .expect("curl");
                let code = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if code == "200" {
                    ok = true;
                    break;
                }
                last = format!("{} {}", code, String::from_utf8_lossy(&output.stderr));
            }
            assert!(ok, "{host}: {last}");
        }
        let _ = std::fs::remove_file(&profile);
    }

    #[test]
    fn the_member_session_dir_is_allowed_after_the_base_dir_deny() {
        // 引擎的会话目录在基座数据目录里：先整片拒绝，再单独放开这一份。
        let base = PathBuf::from("/tmp/base");
        let session = PathBuf::from("/tmp/base/engines/bot-1");
        let text = render(RenderInputs {
            writable: &[PathBuf::from("/tmp/work")],
            read_deny: &[base.clone()],
            read_allow: &[],
            read_ancestors: &[],
            scratch_deny: &[],
            scratch_allow: &[],
            git_deny: &[],
            late_allow: &[session.clone()],
            late_read_allow: &[],
            late_read_allow_ancestors: &[],
            network: &Network::Open,
            services: ServiceNeeds { tls: true, proxy: true, native: true },
            local_ports: &[],
            unix_bind: &[],
            mach_register: &[],
            late_allow_ancestors: &[],
            broad_mach: false,
            denial_tag: None,
        });
        let deny = text
            .find("(deny file-read* file-write* (subpath \"/tmp/base\"))")
            .expect("the data dir is denied");
        let allow = text
            .find("(allow file-read* file-write* (subpath \"/tmp/base/engines/bot-1\"))")
            .expect("the session dir is allowed");
        assert!(allow > deny, "last match wins: the session dir must come after the deny");
    }

    #[test]
    fn the_network_rule_follows_the_plan() {
        let proxied = sample(Vec::new(), Network::Proxy { port: 4567 });
        assert!(proxied.contains("(deny network-outbound)"));
        assert!(proxied.contains("(remote ip \"localhost:4567\")"));

        let open = sample(Vec::new(), Network::Open);
        assert!(open.contains("(allow network*)"));
        assert!(!open.contains("deny network-outbound"));
    }

    #[test]
    fn declared_local_services_are_reachable_without_opening_the_network() {
        let text = render(RenderInputs {
            writable: &[PathBuf::from("/tmp/work")],
            read_deny: &[],
            read_allow: &[],
            read_ancestors: &[],
            scratch_deny: &[],
            scratch_allow: &[],
            git_deny: &[],
            late_allow: &[],
            late_read_allow: &[],
            late_read_allow_ancestors: &[],
            network: &Network::Proxy { port: 8899 },
            services: ServiceNeeds { tls: true, proxy: true, native: true },
            local_ports: &[8897],
            unix_bind: &[],
            mach_register: &[],
            late_allow_ancestors: &[],
            broad_mach: false,
            denial_tag: None,
        });
        assert!(text.contains("(deny network-outbound)"));
        assert!(text.contains("(remote ip \"localhost:8899\")"));
        assert!(text.contains("(remote ip \"localhost:8897\")"));
    }

    #[test]
    fn a_deny_rule_sits_after_every_grant() {
        let text = sample(vec![PathBuf::from("/tmp/sibling")], Network::Open);
        let grant = text.find("(allow file-write*").unwrap();
        let deny = text.find("(subpath \"/tmp/sibling\")").unwrap();
        assert!(deny > grant, "Seatbelt is last-match-wins");
    }

    #[test]
    fn only_declared_dirs_may_bind_a_unix_socket() {
        let text = render(RenderInputs {
            writable: &[PathBuf::from("/tmp/work")],
            read_deny: &[],
            read_allow: &[],
            read_ancestors: &[],
            scratch_deny: &[],
            scratch_allow: &[],
            git_deny: &[],
            late_allow: &[],
            late_read_allow: &[],
            late_read_allow_ancestors: &[],
            network: &Network::None,
            services: ServiceNeeds { tls: true, proxy: true, native: true },
            local_ports: &[],
            unix_bind: &[PathBuf::from("/tmp/lodge-render")],
            mach_register: &[],
            late_allow_ancestors: &[],
            broad_mach: false,
            denial_tag: None,
        });
        assert!(text.contains("(allow network-bind (local unix-socket (subpath \"/tmp/lodge-render\")))"));
        // 只放开 unix socket：TCP 监听仍然一律不许。
        assert!(!text.contains("(allow network-bind (local ip"));
        assert!(!text.contains("(allow network-bind)"));
    }

    #[test]
    fn only_declared_mach_prefixes_may_register() {
        let text = render(RenderInputs {
            writable: &[],
            read_deny: &[],
            read_allow: &[],
            read_ancestors: &[],
            scratch_deny: &[],
            scratch_allow: &[],
            git_deny: &[],
            late_allow: &[],
            late_read_allow: &[],
            late_read_allow_ancestors: &[],
            network: &Network::None,
            services: ServiceNeeds { tls: true, proxy: true, native: true },
            local_ports: &[],
            unix_bind: &[],
            mach_register: &["com.google.Chrome.".to_string()],
            late_allow_ancestors: &[],
            broad_mach: false,
            denial_tag: None,
        });
        assert!(text.contains("(allow mach-register (global-name-prefix \"com.google.Chrome.\"))"));
        assert!(!text.contains("(allow mach-register)"));
    }

    #[test]
    fn quotes_and_backslashes_cannot_break_out_of_a_rule() {
        let odd = PathBuf::from("/tmp/we\"ird\\name");
        let text = render(RenderInputs {
            writable: &[odd],
            read_deny: &[],
            read_allow: &[],
            read_ancestors: &[],
            scratch_deny: &[],
            scratch_allow: &[],
            git_deny: &[],
            late_allow: &[],
            late_read_allow: &[],
            late_read_allow_ancestors: &[],
            network: &Network::Open,
            services: ServiceNeeds { tls: true, proxy: true, native: true },
            local_ports: &[],
            unix_bind: &[],
            mach_register: &[],
            late_allow_ancestors: &[],
            broad_mach: false,
            denial_tag: None,
        });
        assert!(text.contains("we\\\"ird\\\\name"));
    }
}
