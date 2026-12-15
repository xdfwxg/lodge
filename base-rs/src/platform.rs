//! 平台接缝：只有这里知道 Unix 和 Windows 的差别。
//! 沙箱、驱动、发现和受限执行都从这里取路径、命令、进程和磁盘，不各写一套 cfg。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// 用户目录：Unix 看 HOME，Windows 看 USERPROFILE（再退回 HOMEDRIVE+HOMEPATH）。
pub fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(home) = std::env::var_os("USERPROFILE").filter(|value| !value.is_empty()) {
            return Some(PathBuf::from(home));
        }
        let drive = std::env::var_os("HOMEDRIVE")?;
        let path = std::env::var_os("HOMEPATH")?;
        let mut home = PathBuf::from(drive);
        home.push(path);
        return Some(home);
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

/// 这台机器的系统版本（macOS 取 `sw_vers -buildVersion`，例如 24A335）；
/// 读不到退回内核版本。进程内只读一次，复现包用它说明“在哪台机器上”。
pub fn os_build() -> Option<String> {
    static BUILD: OnceLock<Option<String>> = OnceLock::new();
    BUILD
        .get_or_init(|| {
            #[cfg(target_os = "macos")]
            {
                let output = std::process::Command::new("/usr/bin/sw_vers")
                    .arg("-buildVersion")
                    .output()
                    .ok()?;
                let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if output.status.success() && !text.is_empty() {
                    return Some(text);
                }
            }
            kernel_release()
        })
        .clone()
}

#[cfg(unix)]
fn kernel_release() -> Option<String> {
    let mut buffer: libc::utsname = unsafe { std::mem::zeroed() };
    if unsafe { libc::uname(&mut buffer) } != 0 {
        return None;
    }
    let release = unsafe { std::ffi::CStr::from_ptr(buffer.release.as_ptr()) };
    let text = release.to_string_lossy().trim().to_string();
    (!text.is_empty()).then_some(text)
}

#[cfg(not(unix))]
fn kernel_release() -> Option<String> {
    None
}

/// Codex 在 Windows 上不总是进 PATH：官方安装器、桌面版管理的 CLI 和独立包各有固定位置。
/// 这里只列目录，不执行程序；找不到的目录在搜索时自然跳过。
#[cfg_attr(not(windows), allow(dead_code))]
pub fn codex_search_dirs(local: &Path, home: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![
        // 官方安装器（chatgpt.com/codex/install.ps1）默认装到这里并写用户 PATH。
        local.join("Programs").join("OpenAI").join("Codex").join("bin"),
        local.join("Programs").join("Codex").join("bin"),
        local.join("Programs").join("Codex"),
        // 桌面版管理的 CLI。
        local.join("OpenAI").join("Codex").join("bin"),
        // 独立包缓存。
        home.join(".codex").join("packages").join("standalone").join("current").join("bin"),
        home.join(".codex").join(".sandbox-bin"),
    ];
    // 桌面版把 CLI 放在 bin/<build>/codex.exe：把这一层的子目录也交给发现。
    let managed = local.join("OpenAI").join("Codex").join("bin");
    if let Ok(entries) = std::fs::read_dir(&managed) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let nested = path.join("bin");
                if nested.is_dir() {
                    dirs.push(nested);
                }
                dirs.push(path);
            }
        }
    }
    // 安装器/桌面版自己的入口变量；给了就直接当目录或文件位置用。
    for name in ["CODEX_CLI_PATH", "CODEX_INSTALL_DIR"] {
        if let Some(value) = std::env::var_os(name).filter(|value| !value.is_empty()) {
            let path = PathBuf::from(value);
            if path.is_file() {
                if let Some(parent) = path.parent() {
                    dirs.push(parent.to_path_buf());
                }
            } else {
                dirs.push(path.join("bin"));
                dirs.push(path);
            }
        }
    }
    dirs
}

/// 展开 `%VAR%`：注册表里的 PATH 常是 REG_EXPAND_SZ。
#[cfg_attr(not(windows), allow(dead_code))]
pub fn expand_env_vars(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('%') else {
            out.push('%');
            rest = after;
            continue;
        };
        let name = &after[..end];
        match if name.is_empty() { None } else { std::env::var(name).ok() } {
            Some(expanded) => out.push_str(&expanded),
            None => {
                out.push('%');
                out.push_str(name);
                out.push('%');
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

#[cfg(windows)]
fn registry_value(root: windows_sys::Win32::System::Registry::HKEY, key_path: &str, name: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, KEY_READ,
    };
    const ERROR_SUCCESS: u32 = 0;
    let key_path_wide: Vec<u16> = key_path.encode_utf16().chain(std::iter::once(0)).collect();
    let name_wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let mut key: HKEY = std::ptr::null_mut();
    let code = unsafe {
        RegOpenKeyExW(root, key_path_wide.as_ptr(), 0, KEY_READ, &mut key)
    };
    if code != ERROR_SUCCESS {
        return None;
    }
    let mut value_type = 0u32;
    let mut size = 0u32;
    let first = unsafe {
        RegQueryValueExW(
            key,
            name_wide.as_ptr(),
            std::ptr::null(),
            &mut value_type,
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if first != ERROR_SUCCESS || size == 0 {
        unsafe { RegCloseKey(key) };
        return None;
    }
    let mut buffer = vec![0u8; size as usize];
    let second = unsafe {
        RegQueryValueExW(
            key,
            name_wide.as_ptr(),
            std::ptr::null(),
            &mut value_type,
            buffer.as_mut_ptr(),
            &mut size,
        )
    };
    unsafe { RegCloseKey(key) };
    if second != ERROR_SUCCESS {
        return None;
    }
    let units: Vec<u16> = buffer
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    Some(String::from_utf16_lossy(&units).trim_end_matches('\0').to_string())
}

/// 进程从 Explorer 继承的 PATH 可能是旧的（装完 CLI 后没重启资源管理器）：
/// 发现时再读一次注册表里的用户和系统 PATH。只在 Windows 上有内容。
#[cfg(windows)]
pub fn registry_path_dirs() -> Vec<PathBuf> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let mut raw = Vec::new();
    if let Some(value) = registry_value(HKEY_CURRENT_USER, "Environment", "Path") {
        raw.push(value);
    }
    if let Some(value) = registry_value(
        HKEY_LOCAL_MACHINE,
        "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
        "Path",
    ) {
        raw.push(value);
    }
    raw.iter()
        .map(|value| expand_env_vars(value))
        .flat_map(|value| std::env::split_paths(&value).map(PathBuf::from).collect::<Vec<_>>())
        .filter(|path| !path.as_os_str().is_empty())
        .collect()
}

#[cfg(not(windows))]
pub fn registry_path_dirs() -> Vec<PathBuf> {
    Vec::new()
}

/// PATH 之外的常见安装目录。只服务发现，不改 PATH。
pub fn fallback_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = home_dir() {
        #[cfg(windows)]
        {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join(".bun").join("bin"));
            dirs.push(home.join(".cargo").join("bin"));
            // winget / Microsoft Store 的命令别名：codex、claude 这类 CLI 会落在这里。
            if let Some(local) = std::env::var_os("LOCALAPPDATA") {
                let local = PathBuf::from(&local);
                dirs.push(local.join("Microsoft").join("WindowsApps"));
                dirs.push(local.join("Programs"));
                dirs.push(local.join("pnpm"));
                dirs.extend(codex_search_dirs(&local, &home));
            }
            if let Some(appdata) = std::env::var_os("APPDATA") {
                dirs.push(PathBuf::from(appdata).join("npm"));
            }
            // 常见包管理器与独立安装目录。
            dirs.push(home.join("scoop").join("shims"));
            dirs.push(home.join(".volta").join("bin"));
            dirs.push(home.join(".codex").join("bin"));
            if let Some(program_data) = std::env::var_os("ProgramData") {
                dirs.push(PathBuf::from(program_data).join("chocolatey").join("bin"));
            }
        }
        #[cfg(not(windows))]
        {
            dirs.push(home.join(".local/bin"));
            dirs.push(home.join(".npm-global/bin"));
            dirs.push(home.join(".bun/bin"));
            dirs.push(home.join(".cargo/bin"));
            dirs.push(home.join("go/bin"));
        }
    }
    #[cfg(not(windows))]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
    }
    dirs
}

/// 在一个目录里找命令。Windows 按 PATHEXT 补扩展名；Unix 要求可执行文件。
pub fn executable_in(dir: &Path, name: &str) -> Option<PathBuf> {
    if name.trim().is_empty() {
        return None;
    }
    #[cfg(windows)]
    {
        let has_extension = Path::new(name).extension().is_some();
        if has_extension {
            let candidate = dir.join(name);
            return candidate.is_file().then_some(candidate);
        }
        let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        for extension in pathext.split(';').map(str::trim).filter(|value| !value.is_empty()) {
            let candidate = dir.join(format!("{name}{extension}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        return None;
    }
    #[cfg(not(windows))]
    {
        let candidate = dir.join(name);
        let ok = std::fs::metadata(&candidate)
            .map(|meta| meta.is_file() && {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o111 != 0
            })
            .unwrap_or(false);
        ok.then_some(candidate)
    }
}

/// 子进程用的 PATH：从 Finder/Explorer 启动的应用只有最小 PATH，而 CLI 常常是
/// node 脚本或 npm 包装，需要能找到解释器和常见安装目录里的工具。
pub fn child_path() -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    dirs.extend(registry_path_dirs());
    dirs.extend(fallback_search_dirs());
    joined_path(&dirs)
}

fn joined_path(dirs: &[PathBuf]) -> std::ffi::OsString {
    let mut seen = std::collections::HashSet::new();
    let kept: Vec<&PathBuf> = dirs
        .iter()
        .filter(|dir| {
            if dir.as_os_str().is_empty() {
                return false;
            }
            #[cfg(windows)]
            let key = dir.to_string_lossy().to_lowercase();
            #[cfg(not(windows))]
            let key = dir.to_string_lossy().into_owned();
            seen.insert(key)
        })
        .collect();
    std::env::join_paths(kept).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

/// 可执行入口。Windows 的 .cmd/.bat 必须经 cmd 启动；pi 通常是 .exe，直接起。
pub fn command_for(binary: &Path) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let extension = binary
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if extension == "cmd" || extension == "bat" {
            let mut command = tokio::process::Command::new("cmd");
            command.args(["/d", "/s", "/c"]).arg(binary);
            command.env("PATH", child_path());
            return command;
        }
    }
    let mut command = tokio::process::Command::new(binary);
    command.env("PATH", child_path());
    command
}

/// 把 `LODGE_WORK_ROOTS` 拆成根：Windows 用 `;`，Unix 用 `:`；两边都接受逗号。
pub fn split_roots(value: &str) -> Vec<PathBuf> {
    value
        .split(',')
        .flat_map(|part| std::env::split_paths(part.trim()))
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .collect()
}

/// 启动方声明的可执行工作根：`LODGE_WORK_ROOTS`，加上系统临时目录
/// （平台的一次性副本在那里）。基座不猜产品的目录。
pub fn work_roots() -> Vec<PathBuf> {
    // 原样和真实路径都收：Seatbelt 按打开时的路径匹配，`/tmp` 与 `/private/tmp` 是两份规则。
    let mut roots: Vec<PathBuf> = Vec::new();
    for raw in split_roots(&std::env::var("LODGE_WORK_ROOTS").unwrap_or_default()) {
        if !raw.is_dir() {
            continue;
        }
        roots.push(raw.clone());
        if let Ok(real) = std::fs::canonicalize(&raw) {
            roots.push(real);
        }
    }
    let temp = std::env::temp_dir();
    if temp.is_dir() {
        roots.push(temp.clone());
        if let Ok(real) = std::fs::canonicalize(&temp) {
            roots.push(real);
        }
    }
    roots.sort();
    roots.dedup();
    roots
}

/// 工作目录是否在根下。Windows 路径大小写不敏感。
pub fn path_under(path: &Path, root: &Path) -> bool {
    let path = path.to_string_lossy().to_lowercase();
    let root = root.to_string_lossy().to_lowercase();
    if path == root {
        return true;
    }
    let separator = std::path::MAIN_SEPARATOR;
    path.starts_with(&format!("{root}{separator}"))
}

/// 磁盘余量：Unix 用 statvfs，Windows 用 GetDiskFreeSpaceExW。
pub fn free_bytes(path: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        if unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) } != 0 {
            return None;
        }
        Some((stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut free = 0u64;
        let mut total = 0u64;
        let ok = unsafe {
            GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, &mut total, std::ptr::null_mut())
        };
        (ok != 0).then_some(free)
    }
}

/// 这一回合的执行 shell：Unix 是 /bin/sh，Windows 是 cmd。
pub fn shell_command(script: &str) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let mut command = tokio::process::Command::new("cmd");
        command.args(["/d", "/s", "/c", script]);
        command.env("PATH", child_path());
        hide_window(&mut command);
        command
    }
    #[cfg(not(windows))]
    {
        let mut command = tokio::process::Command::new("/bin/sh");
        command.args(["-c", script]);
        command.env("PATH", child_path());
        command
    }
}

/// Windows 上不弹控制台窗口；其他平台是空操作。
pub fn hide_window(command: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

/// 没有 Job Object 时的兜底：按进程树停掉。Unix 继续用进程组。
#[cfg(windows)]
pub fn terminate_tree(pid: u32) {
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

/// 一回合的进程树边界：Windows 用 Job Object，句柄关闭即杀掉整棵树。
/// Unix 继续用进程组，这里是空壳，调用方按 cfg 走原有实现。
#[cfg(windows)]
pub struct Job {
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// 内核句柄本身是线程安全的；Job 的创建/计数/终止都走系统调用。
#[cfg(windows)]
unsafe impl Send for Job {}
#[cfg(windows)]
unsafe impl Sync for Job {}

#[cfg(windows)]
impl Job {
    pub fn create(active_process_limit: u32) -> Result<Self, String> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err("CreateJobObjectW 失败".to_string());
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            info.BasicLimitInformation.ActiveProcessLimit = active_process_limit.max(1);
            let ok = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                use windows_sys::Win32::Foundation::CloseHandle;
                CloseHandle(handle);
                return Err("SetInformationJobObject 失败".to_string());
            }
            Ok(Self { handle })
        }
    }

    /// 把已经启动的子进程放进 Job。失败时调用方仍可运行，但只能靠 taskkill 兜底。
    pub fn assign(&self, pid: u32) -> Result<(), String> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };
        unsafe {
            let process = OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            );
            if process.is_null() {
                return Err("OpenProcess 失败".to_string());
            }
            let ok = AssignProcessToJobObject(self.handle, process);
            CloseHandle(process);
            if ok == 0 {
                return Err("AssignProcessToJobObject 失败".to_string());
            }
        }
        Ok(())
    }

    pub fn kill(&self) {
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        unsafe {
            TerminateJobObject(self.handle, 1);
        }
    }

    pub fn active_processes(&self) -> usize {
        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicAccountingInformation, QueryInformationJobObject,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        };
        let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
        let ok = unsafe {
            QueryInformationJobObject(
                self.handle,
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as *mut std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 { 0 } else { info.ActiveProcesses as usize }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::CloseHandle;
        unsafe {
            CloseHandle(self.handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roots_split_on_the_platform_separator_and_commas() {
        let value = if cfg!(windows) { r"C:\one;C:\two, C:\three" } else { "/one:/two, /three" };
        let roots = split_roots(value);
        assert_eq!(roots.len(), 3);
    }

    #[test]
    fn a_child_path_is_under_its_root() {
        let root = std::env::temp_dir().join("lodge-platform-root");
        assert!(path_under(&root.join("work"), &root));
        assert!(!path_under(&root.with_extension("other"), &root));
    }

    #[test]
    fn registry_path_expands_known_variables_and_keeps_unknown_ones() {
        std::env::set_var("LODGE_PLATFORM_EXPAND_TEST", "C:\\expanded");
        assert_eq!(
            expand_env_vars("%LODGE_PLATFORM_EXPAND_TEST%\\bin;%LODGE_MISSING_VAR%\\x"),
            "C:\\expanded\\bin;%LODGE_MISSING_VAR%\\x"
        );
        std::env::remove_var("LODGE_PLATFORM_EXPAND_TEST");
    }

    #[test]
    fn child_path_keeps_existing_entries_and_adds_common_install_dirs() {
        let joined = joined_path(&[
            PathBuf::from("/one"),
            PathBuf::from(""),
            PathBuf::from("/two"),
        ]);
        let value = joined.to_string_lossy();
        assert!(value.contains("one"));
        assert!(value.contains("two"));
        assert!(!value.contains("::"), "empty entries are dropped");
        let full = child_path().to_string_lossy().into_owned();
        if cfg!(target_os = "macos") {
            assert!(full.split(':').any(|dir| dir == "/usr/local/bin"));
            assert!(full.split(':').any(|dir| dir == "/opt/homebrew/bin"));
        }
    }

    #[test]
    fn codex_search_dirs_cover_the_official_installer_and_desktop_layout() {
        let local = PathBuf::from("/tmp/lodge-local");
        let home = PathBuf::from("/tmp/lodge-home");
        let dirs = codex_search_dirs(&local, &home);
        assert!(dirs.contains(&local.join("Programs").join("OpenAI").join("Codex").join("bin")));
        assert!(dirs.contains(&local.join("OpenAI").join("Codex").join("bin")));
        assert!(dirs.contains(
            &home.join(".codex").join("packages").join("standalone").join("current").join("bin")
        ));
    }
}
