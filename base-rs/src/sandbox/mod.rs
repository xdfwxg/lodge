//! 沙箱：一次回合坐在什么边界里跑。
//!
//! 一个值（`TurnSandbox`）只由 `plan` 构造一次；后端（`seatbelt`）只把它渲染成规则、
//! 把命令包进边界。判断只有一份，平台只负责执行。
//!
//! 四条不变量：
//! 1. 要沙箱却给不出，这一回合不跑；不静默降级裸跑。
//! 2. 可写只有：工作副本、回合临时目录、终端设备；其余一律拒绝。
//! 3. 别人的工作副本、基座数据目录、用户密钥目录连读都不给。
//! 4. 出网只有两条路：走基座代理，或显式不设边界；没有「悄悄放开」。

mod engine_home;
mod plan;
pub(crate) mod win_plan;
#[cfg(target_os = "macos")]
mod seatbelt;
#[cfg(feature = "mxc-sandbox")]
pub(crate) mod mxc;
pub mod capability;
// 拒绝捕获靠 macOS 的统一日志（`log stream` + `sandbox-exec` 标记）；别的平台没有这条事实来源。
#[cfg(target_os = "macos")]
pub(crate) mod denial;
#[cfg(not(target_os = "macos"))]
pub(crate) mod denial {
    /// 非 macOS 平台的空实现：没有统一日志可读，就不假装能捕获拒绝。
    pub struct DenialWatch;
    impl DenialWatch {
        pub async fn start(
            _tag: String,
            _home: String,
            _app: std::sync::Arc<crate::state::App>,
            _thread_id: String,
            _bot_id: String,
            _turn_id: String,
        ) -> Option<Self> {
            None
        }

        pub async fn finish(self) {}
    }
}
#[cfg(windows)]
pub mod windows;

use std::time::Duration;

use tokio::process::Command;

pub use plan::{Network, TurnInputs, TurnSandbox};

/// 平台只把这几样交给孩子：找到工具、编码、终端、TLS。凭据和平台变量一概不传；
/// 引擎的模型配置从沙箱里的引擎目录读，不靠环境。
pub const ENV_KEEP: &[&str] = &[
    "PATH",
    "HOME",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "USER",
    "LOGNAME",
    "SHELL",
    "NODE_OPTIONS",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    // Windows：孩子要能找到系统 DLL、临时目录和命令解释器。
    "USERPROFILE",
    "SYSTEMROOT",
    "SystemRoot",
    "SystemDrive",
    "TEMP",
    "TMP",
    "PATHEXT",
    "COMSPEC",
    "APPDATA",
    "LOCALAPPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
];

/// 代理 URL：带回合身份时把 turn id 放在 userinfo 里，出口代理据此找到回合；
/// 不带身份就退回原来的白名单行为。
fn proxy_url(port: u16, auth: Option<&str>) -> String {
    match auth.filter(|auth| !auth.is_empty()) {
        Some(auth) => format!("http://{auth}@127.0.0.1:{port}"),
        None => format!("http://127.0.0.1:{port}"),
    }
}

/// 回合孩子和受限执行共用同一份环境策略：先清空，再只放行声明过的几样。
pub fn scrub_env(command: &mut tokio::process::Command) {
    command.env_clear();
    for key in ENV_KEEP {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
}

/// `/api/health` 的 box 字段：本机现在能不能给沙箱，不猜。
pub fn state() -> &'static str {
    if backend() == "mxc" {
        if std::env::var("LODGE_SANDBOX").map(|value| value == "off").unwrap_or(false) {
            return "off";
        }
        #[cfg(feature = "mxc-sandbox")]
        {
            return if mxc::available() { "on" } else { "off" };
        }
        #[cfg(not(feature = "mxc-sandbox"))]
        {
            return "off";
        }
    }
    #[cfg(target_os = "macos")]
    {
        if std::env::var("LODGE_SANDBOX").map(|value| value == "off").unwrap_or(false) {
            return "off";
        }
        return if seatbelt::available() { "on" } else { "off" };
    }
    #[cfg(windows)]
    {
        return windows::state();
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        "off"
    }
}

/// 后端选择：`LODGE_SANDBOX_BACKEND` 显式指定；没指定时按平台走。
/// MXC 只在带 `mxc-sandbox` feature 构建的实验基座里可用；没有后端就是 "none"，不假装有。
pub fn backend() -> &'static str {
    match std::env::var("LODGE_SANDBOX_BACKEND").ok().as_deref() {
        Some("mxc") if cfg!(feature = "mxc-sandbox") => "mxc",
        Some("seatbelt") if cfg!(target_os = "macos") => "seatbelt",
        Some("windows") if cfg!(windows) => "windows",
        _ if cfg!(target_os = "macos") => "seatbelt",
        _ if cfg!(windows) => "windows",
        _ => "none",
    }
}

/// 沙箱开着时，回合必须真的落在边界里；关着是显式选择，健康检查会如实说。
pub(crate) fn enabled() -> bool {
    state() == "on"
}

impl TurnSandbox {
    /// 把边界落到命令上：代理环境变量、沙箱里的引擎目录、平台包装。
    /// 落不下来就返回原因，调用方必须让回合失败，不能降级裸跑。
    /// `proxy_auth` 是这一回合在代理里的身份（turn id）：出口代理靠它找到回合，
    /// 把非模型连接交给人决定；没有身份时退回原来的白名单。turn id 是 UUID，无需转义。
    pub fn apply(&self, mut command: Command, proxy_auth: Option<&str>) -> Result<Command, String> {
        // 出网只走基座代理：引擎和它拉起的工具都从 HTTP(S)_PROXY 走，DNS 交给代理。
        if let Network::Proxy { port } = self.network() {
            let proxy = proxy_url(*port, proxy_auth);
            for key in [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
            ] {
                command.env(key, &proxy);
            }
            command
                .env("NO_PROXY", "localhost,127.0.0.1")
                .env("no_proxy", "localhost,127.0.0.1");
            // 关掉引擎自己的启动期网络动作，免得它绕过代理或误判离线。
            command.env("PI_OFFLINE", "1");
        }
        if !enabled() {
            return Ok(command);
        }
        self.prepare_environment(&mut command)?;
        if backend() == "mxc" {
            #[cfg(feature = "mxc-sandbox")]
            {
                return mxc::apply(self, command);
            }
            #[cfg(not(feature = "mxc-sandbox"))]
            {
                return Err("这个基座没有编进 MXC 后端；用 --features mxc-sandbox 构建，或改用平台后端。".to_string());
            }
        }
        #[cfg(target_os = "macos")]
        {
            let profile = self.scratch().join("sandbox.sb");
            std::fs::write(
                &profile,
                seatbelt::render(seatbelt::RenderInputs {
                    writable: self.writable(),
                    read_deny: self.read_deny(),
                    read_allow: self.read_allow(),
                    read_ancestors: self.read_ancestors(),
                    scratch_deny: self.scratch_deny(),
                    scratch_allow: self.scratch_allow(),
                    git_deny: self.git_deny(),
                    late_allow: self.late_allow(),
                    network: self.network(),
                    services: self.services(),
                    local_ports: self.local_ports(),
                    unix_bind: self.unix_bind(),
                    mach_register: self.mach_register(),
                    late_allow_ancestors: self.late_allow_ancestors(),
                    broad_mach: self.broad_mach(),
                    denial_tag: self.denial_tag(),
                }),
            )
            .map_err(|error| format!("沙箱配置写不出来：{error}"))?;
            let mut wrapped = seatbelt::wrap(command, &profile);
            set_file_limit(&mut wrapped, self.file_bytes());
            return Ok(wrapped);
        }
        #[cfg(windows)]
        {
            if self.is_strict() {
                return Err("Windows 还没有严格档；把成员设置里的 profile 改回标准档。".to_string());
            }
            let boundary = win_plan::Boundary::plan(
                self.work(),
                self.scratch(),
                // 只授权成员副本和回合临时目录；`writable()` 里还有整片用户临时目录，
                // 在 Windows 上那等于把整个 AppData\Local 交给专用账户，不能照搬。
                {
                    let mut roots = vec![self.work().to_path_buf(), self.scratch().to_path_buf()];
                    if let Some(home) = self.session_home() {
                        roots.push(home.to_path_buf());
                    }
                    roots
                },
                self.network(),
                self.local_ports(),
                &win_plan::user_name(),
            )?;
            return windows::apply(&boundary, self.engine_binary(), command);
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            let _ = command;
            Err("这个平台还没有沙箱后端".to_string())
        }
    }

    /// 通用环境：引擎目录、临时目录、严格档的一次性 HOME。后端无关。
    fn prepare_environment(&self, command: &mut Command) -> Result<(), String> {
        let engine_home = self
            .engine_home()
            .ok_or_else(|| "沙箱里的引擎目录没有建好".to_string())?;
        command.env("PI_CODING_AGENT_DIR", engine_home);
        // 临时目录也归这一回合：CLI 用 os.tmpdir() 时不能落到 /tmp（那里不在声明的根里，
        // 会被沙箱拦成 EPERM——真事：claude 在 /tmp/claude-501 建目录失败，回合直接废）。
        for key in ["TMPDIR", "TMP", "TEMP"] {
            command.env(key, self.scratch());
        }
        // 只改引擎目录，不动 HOME：登录的密钥在系统钥匙串里，跟着 HOME 走会找不到。
        // 严格档：HOME 换成回合里的一次性目录，工具缓存和配置都落在边界内。
        #[cfg(unix)]
        if self.is_strict() {
            let home = self.scratch().join("home");
            let _ = std::fs::create_dir_all(home.join("Library"));
            // 钥匙串客户端按 HOME 找 ~/Library/Keychains；假 HOME 里链回真实钥匙串（读白名单只放行这个目录）。
            if let Some(real_home) = std::env::var_os("HOME").map(std::path::PathBuf::from) {
                let real = real_home.join("Library").join("Keychains");
                let link = home.join("Library").join("Keychains");
                if real.is_dir() && !link.exists() {
                    let _ = std::os::unix::fs::symlink(&real, &link);
                }
            }
            command.env("HOME", &home);
            // 严格档不读真实 HOME 里的 git 配置：给一份空配置，状态查询照常。
            let gitconfig = self.scratch().join("gitconfig");
            let _ = std::fs::write(&gitconfig, "");
            command
                .env("GIT_CONFIG_GLOBAL", &gitconfig)
                .env("GIT_CONFIG_NOSYSTEM", "1");
        }
        Ok(())
    }
}

/// 单文件上限落在最外层命令上，随 fork/exec 继承到整棵进程树。
#[cfg(unix)]
fn set_file_limit(command: &mut Command, bytes: u64) {
    unsafe {
        command.pre_exec(move || {
            let limit = libc::rlimit {
                rlim_cur: bytes,
                rlim_max: bytes,
            };
            if libc::setrlimit(libc::RLIMIT_FSIZE, &limit) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

/// 这一回合的整棵进程树：从根 pid 往下按 ppid 走。
/// 只看进程组会漏：工具调用可以自己 `setsid`，孩子换组之后 `pgrep -g` 就数不到，
/// fork 风暴于是绕过进程上限（真房见过一千多个 node 互相等）。
/// 枚举本身要 fork `/bin/ps`；进程表满的时候这一步也会失败，所以返回 `None`，
/// 由调用方当成“停不下来”处理——把它当 0 就等于在机器最满的时候放行。
#[cfg(unix)]
fn process_table() -> Option<Vec<(u32, u32, u64)>> {
    // 一次 ps 同时拿 pid、父进程和常驻内存（KB）：进程数和内存上限共用同一份采样。
    let output = std::process::Command::new("/bin/ps")
        .args(["-Ao", "pid=,ppid=,rss="])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let mut rows = Vec::new();
    for line in text.lines() {
        let mut fields = line.split_whitespace();
        let (Some(pid), Some(ppid), Some(rss)) = (fields.next(), fields.next(), fields.next()) else {
            continue;
        };
        let (Ok(pid), Ok(ppid), Ok(rss)) = (pid.parse::<u32>(), ppid.parse::<u32>(), rss.parse::<u64>()) else {
            continue;
        };
        rows.push((pid, ppid, rss));
    }
    Some(rows)
}

#[cfg(unix)]
pub fn descendant_pids(root: u32) -> Option<Vec<u32>> {
    use std::collections::HashMap;
    let rows = process_table()?;
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, ppid, _) in rows {
        children.entry(ppid).or_default().push(pid);
    }
    let mut found = Vec::new();
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        for child in children.get(&pid).into_iter().flatten() {
            found.push(*child);
            stack.push(*child);
        }
    }
    Some(found)
}

/// 一回合允许写掉多少磁盘（按这一回合目录的增长量算）。默认 2 GiB，可用 `LODGE_TURN_DISK_BYTES` 调。
/// 不用 statfs 的余量差：APFS 会把可清理空间算进 free，写了几百 MB 余量不一定动。
pub fn turn_disk_limit() -> u64 {
    std::env::var("LODGE_TURN_DISK_BYTES")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|bytes| *bytes >= 64 * 1024 * 1024)
        .unwrap_or(2 * 1024 * 1024 * 1024)
}

/// 一回合进程树的内存上限（字节）。默认 2 GiB，可用 `LODGE_TURN_MEMORY_BYTES` 调。
/// 这是保险丝，不是产品旋钮：上限到了整组停掉，理由进回执。
pub fn turn_memory_limit() -> u64 {
    std::env::var("LODGE_TURN_MEMORY_BYTES")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|bytes| *bytes >= 64 * 1024 * 1024)
        .unwrap_or(2 * 1024 * 1024 * 1024)
}

/// 一个目录当前占多少字节（KB 的 `du`，macOS/Linux 都有）。读不到就不猜。
/// 看门狗每 10 秒才调一次：比 statfs 准，比每次 tick 都遍历便宜。
///
/// `du` 自带 2 秒时限：工作目录可能是共享的大目录（没声明目录时就是 TMPDIR），
/// 一次采样不能把看门狗卡在磁盘上。超时就杀掉、返回 `None`——宁可这一拍不量，也不挂住。
pub fn tree_bytes(path: &std::path::Path) -> Option<u64> {
    #[cfg(unix)]
    {
        let mut child = std::process::Command::new("du")
            .args(["-sk"])
            .arg(path)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .ok()?;
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                _ => {
                    // SIGKILL 对正在做磁盘 IO 的进程要等 IO 回来才生效：收一秒钟，收不掉就放手，
                    // 让下一次采样重新来——不能在这里无限等，那正是这次要修的病。
                    let _ = child.kill();
                    let reap = std::time::Instant::now() + Duration::from_secs(1);
                    while std::time::Instant::now() < reap {
                        match child.try_wait() {
                            Ok(Some(_)) | Err(_) => break,
                            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                        }
                    }
                    return None;
                }
            }
        }
        let output = child.wait_with_output().ok()?;
        let text = String::from_utf8_lossy(&output.stdout);
        let kb: u64 = text.split_whitespace().next()?.parse().ok()?;
        return Some(kb * 1024);
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}

/// 回合标记的环境变量名：驱动给引擎写一行，收尾按它扫进程。名字只在这里写一次。
pub const TURN_TAG_ENV: &str = "LODGE_TURN_TAG";

/// 给这一回合的命令盖上标记：脱离进程树的子孙也认得出是谁的。
pub fn tag_turn(command: &mut tokio::process::Command, turn_id: &str) {
    command.env(TURN_TAG_ENV, turn_id);
}

/// 收掉带着这个回合标记的进程。它们可能已经双 fork 过继给 launchd，不在回合的进程树里：
/// 配额数不到，`kill_tree` 也收不到，回合结束后会留着。标记是驱动启动引擎时写进环境的一行；
/// 沙箱仍然随进程走（读写、网络都还拦着），这一步只是不留活口。读不到进程表就不猜。
#[cfg(unix)]
pub fn kill_tagged(tag: &str) -> usize {
    if tag.is_empty() {
        return 0;
    }
    let marker = format!("{TURN_TAG_ENV}={tag}");
    let Ok(output) = std::process::Command::new("/bin/ps")
        .args(["eww", "-Ao", "pid=,command="])
        .output()
    else {
        return 0;
    };
    let self_pid = std::process::id();
    let mut killed = 0;
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        if !line.contains(&marker) {
            continue;
        }
        let Some(pid) = line
            .split_whitespace()
            .next()
            .and_then(|value| value.parse::<i32>().ok())
        else {
            continue;
        };
        if pid <= 1 || pid as u32 == self_pid {
            continue;
        }
        unsafe {
            libc::kill(pid, libc::SIGKILL);
        }
        killed += 1;
    }
    killed
}

#[cfg(not(unix))]
pub fn kill_tagged(_tag: &str) -> usize {
    0
}

/// 整棵树的常驻内存（字节）。macOS 没有 cgroup：配额只能按采样做，读不到就不猜。
#[cfg(unix)]
pub fn descendant_rss_bytes(root: u32) -> Option<u64> {
    let rows = process_table()?;
    let pids = descendant_pids_from(&rows, root);
    let kb: u64 = rows
        .iter()
        .filter(|(pid, _, _)| pids.contains(pid))
        .map(|(_, _, rss)| *rss)
        .sum();
    Some(kb * 1024)
}

/// 越界那一刻，内存都花在谁身上：读一次带进程名的表，按可执行文件短名分组求和。
/// 同一个程序会拉出一串小进程（浏览器、测试 runner），逐个列只会看到一群几十 MB 的名字，
/// 分组后才看得见“谁 ×几个、一共多少”。只在保险丝断了时调用，名字不带命令参数（参数里可能有密钥）。
#[cfg(unix)]
pub fn descendant_memory_groups(root: u32, limit: usize) -> Option<Vec<(String, usize, u64)>> {
    let rows = process_table()?;
    let pids: std::collections::HashSet<u32> = descendant_pids_from(&rows, root).into_iter().collect();
    let output = std::process::Command::new("/bin/ps")
        .args(["-Ao", "pid=,rss=,comm="])
        .output()
        .ok()?;
    let mut groups: std::collections::HashMap<String, (usize, u64)> = std::collections::HashMap::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((pid, rss, comm)) = process_row_with_comm(line) else {
            continue;
        };
        if !pids.contains(&pid) {
            continue;
        }
        let name = comm.rsplit('/').next().unwrap_or(comm).trim();
        if name.is_empty() {
            continue;
        }
        let group = groups.entry(name.to_string()).or_insert((0, 0));
        group.0 += 1;
        group.1 += rss * 1024;
    }
    let mut out: Vec<(String, usize, u64)> = groups
        .into_iter()
        .map(|(name, (count, bytes))| (name, count, bytes))
        .collect();
    out.sort_by(|a, b| b.2.cmp(&a.2));
    out.truncate(limit.max(1));
    Some(out)
}

#[cfg(not(unix))]
pub fn descendant_memory_groups(_root: u32, _limit: usize) -> Option<Vec<(String, usize, u64)>> {
    None
}

/// `ps -Ao pid=,rss=,comm=` 的一行：前两个数是 pid 和常驻内存（KB），剩下的是可执行路径。
/// `comm` 里可能有空格（macOS 给的是完整路径），所以不能按空格切成三段。
#[cfg(unix)]
fn process_row_with_comm(line: &str) -> Option<(u32, u64, &str)> {
    let line = line.trim_start();
    let pid_end = line.find(char::is_whitespace)?;
    let pid = line[..pid_end].parse::<u32>().ok()?;
    let rest = line[pid_end..].trim_start();
    let rss_end = rest.find(char::is_whitespace)?;
    let rss = rest[..rss_end].parse::<u64>().ok()?;
    Some((pid, rss, rest[rss_end..].trim_start()))
}

/// 回执里的“占得最多”：按组写名字、个数和总量，最多三组；空清单返回空串，不写半句话。
pub fn memory_groups_text(groups: &[(String, usize, u64)]) -> String {
    groups.iter()
        .filter(|(name, count, bytes)| !name.is_empty() && *count > 0 && *bytes > 0)
        .take(3)
        .map(|(name, count, bytes)| {
            if *count > 1 {
                format!("{name} ×{count} {}", memory_size_text(*bytes))
            } else {
                format!("{name} {}", memory_size_text(*bytes))
            }
        })
        .collect::<Vec<_>>()
        .join("、")
}

pub fn memory_size_text(bytes: u64) -> String {
    let mb = bytes / (1024 * 1024);
    if mb >= 1024 {
        format!("{:.1} GB", mb as f64 / 1024.0)
    } else {
        format!("{mb} MB")
    }
}

fn descendant_pids_from(rows: &[(u32, u32, u64)], root: u32) -> Vec<u32> {
    use std::collections::HashMap;
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, ppid, _) in rows {
        children.entry(*ppid).or_default().push(*pid);
    }
    let mut found = Vec::new();
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        for child in children.get(&pid).into_iter().flatten() {
            found.push(*child);
            stack.push(*child);
        }
    }
    found
}

/// 进程树里有多少进程；枚举失败返回 `None`（不当作 0）。Windows 用 Job Object 计数。
#[cfg(unix)]
pub fn descendant_count(root: u32) -> Option<usize> {
    descendant_pids(root).map(|pids| pids.len())
}

/// 整棵树一起停：组里的一起发，换了组但还挂在树上的也逐个发。
/// 双 fork + setsid 之后被过继给 launchd 的进程不在树上，这是已知边界。
#[cfg(unix)]
pub fn signal_tree(root: u32, signal: i32) {
    for pid in descendant_pids(root).unwrap_or_default() {
        unsafe {
            libc::kill(pid as i32, signal);
        }
    }
    unsafe {
        libc::kill(-(root as i32), signal);
    }
}

#[cfg(unix)]
pub fn kill_tree(root: u32) {
    signal_tree(root, libc::SIGKILL);
}

/// 剩余磁盘；读不到就不猜。
pub fn free_bytes(path: &std::path::Path) -> Option<u64> {
    crate::platform::free_bytes(path)
}

/// 磁盘余量低于下限时返回剩余字节；够用返回 None。下限默认 1 GiB，可用 `LODGE_MIN_FREE_BYTES` 调。
pub fn low_disk(path: &std::path::Path) -> Option<u64> {
    let floor = std::env::var("LODGE_MIN_FREE_BYTES")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(1024 * 1024 * 1024);
    free_bytes(path).filter(|free| *free < floor)
}

/// 上次崩溃可能留下回合临时目录；启动时只清一天前的，正在跑的回合不受影响。
pub fn clean_stale_scratch() {
    let root = std::env::temp_dir().join("lodge-turns");
    let Ok(entries) = root.read_dir() else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(modified) = entry.metadata().and_then(|meta| meta.modified()) else {
            continue;
        };
        if modified
            .elapsed()
            .map(|age| age > Duration::from_secs(24 * 60 * 60))
            .unwrap_or(false)
        {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(all(test, unix))]
mod tree_tests {
    use super::{descendant_count, descendant_pids};
    use std::process::{Command, Stdio};
    use std::time::Duration;

    // 换了进程组、还挂在树上的孩子照样数得到（按 ppid 走，不按 pgid）。
    // 双 fork + setsid 后被过继给 launchd 的进程不在树上，这是已知边界。
    #[test]
    fn a_child_in_another_process_group_is_still_counted() {
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg("sh -c 'exec sleep 5' & wait")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn shell");
        std::thread::sleep(Duration::from_millis(400));
        let pids = descendant_pids(child.id());
        let count = descendant_count(child.id());
        let _ = child.kill();
        let _ = child.wait();
        assert!(count.unwrap_or(0) >= 1, "树上的孩子必须数得到：{pids:?}");
    }

    // 计数是整棵树，不是一层。
    #[test]
    fn a_grandchild_counts_too() {
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg("/bin/sh -c 'sleep 5' & wait")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn shell");
        std::thread::sleep(Duration::from_millis(500));
        let pids = descendant_pids(child.id()).unwrap_or_default();
        let _ = child.kill();
        let _ = child.wait();
        assert!(pids.len() >= 1, "孙子进程也算：{pids:?}");
    }
}

#[cfg(test)]
mod memory_tests {
    use super::{descendant_rss_bytes, turn_disk_limit, turn_memory_limit};

    #[cfg(unix)]
    #[test]
    fn the_tree_memory_sample_reads_this_process() {
        // 采样读不到就不猜；读得到时，这个进程自己的常驻内存必须非零。
        let rss = descendant_rss_bytes(std::process::id()).expect("ps readable");
        assert!(rss > 1024 * 1024, "rss={rss}");
    }

    #[cfg(unix)]
    #[test]
    fn the_memory_groups_read_names_without_guessing() {
        use super::{descendant_memory_groups, memory_groups_text, process_row_with_comm};
        // macOS 的 comm 是完整路径且带空格：只切前两个数字，后面整段都算名字。
        let line = "  4321   65536 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
        let (pid, rss, comm) = process_row_with_comm(line).expect("row");
        assert_eq!((pid, rss), (4321, 65536));
        assert_eq!(comm.rsplit('/').next(), Some("Google Chrome"));
        // 同一程序的一串小进程要合成一组：真实现场是“总量 2.1 GB，但单个最大的只有 79 MB”。
        let groups = vec![
            ("node".to_string(), 30, 1_610_612_736), // 1.5 GB
            ("pi".to_string(), 1, 79 * 1024 * 1024),
            ("chrome-devtools-mcp".to_string(), 1, 54 * 1024 * 1024),
            ("extra".to_string(), 4, 10 * 1024 * 1024),
        ];
        assert_eq!(
            memory_groups_text(&groups),
            "node ×30 1.5 GB、pi 79 MB、chrome-devtools-mcp 54 MB"
        );
        assert_eq!(memory_groups_text(&[]), "");
        // 读不到进程表时返回 None，不拿空清单冒充“没有大户”。
        assert!(descendant_memory_groups(std::process::id(), 3).is_some());
    }

    #[test]
    fn the_disk_fuse_has_a_default_and_ignores_nonsense() {
        let saved = std::env::var("LODGE_TURN_DISK_BYTES").ok();
        std::env::remove_var("LODGE_TURN_DISK_BYTES");
        assert_eq!(turn_disk_limit(), 2 * 1024 * 1024 * 1024);
        std::env::set_var("LODGE_TURN_DISK_BYTES", "1");
        assert_eq!(turn_disk_limit(), 2 * 1024 * 1024 * 1024, "低于 64 MB 的荒谬值不生效");
        if let Some(saved) = saved {
            std::env::set_var("LODGE_TURN_DISK_BYTES", saved);
        } else {
            std::env::remove_var("LODGE_TURN_DISK_BYTES");
        }
    }

    #[test]
    fn the_memory_fuse_has_a_default_and_ignores_nonsense() {
        let saved = std::env::var("LODGE_TURN_MEMORY_BYTES").ok();
        std::env::remove_var("LODGE_TURN_MEMORY_BYTES");
        assert_eq!(turn_memory_limit(), 2 * 1024 * 1024 * 1024);
        std::env::set_var("LODGE_TURN_MEMORY_BYTES", "1");
        assert_eq!(turn_memory_limit(), 2 * 1024 * 1024 * 1024, "低于 64 MB 的荒谬值不生效");
        if let Some(saved) = saved {
            std::env::set_var("LODGE_TURN_MEMORY_BYTES", saved);
        } else {
            std::env::remove_var("LODGE_TURN_MEMORY_BYTES");
        }
    }
}

#[cfg(test)]
mod proxy_url_tests {
    use super::proxy_url;

    #[test]
    fn the_proxy_url_carries_the_turn_when_known() {
        assert_eq!(proxy_url(8899, Some("turn-1")), "http://turn-1@127.0.0.1:8899");
        assert_eq!(proxy_url(8899, None), "http://127.0.0.1:8899");
        assert_eq!(proxy_url(8899, Some("")), "http://127.0.0.1:8899");
    }
}
