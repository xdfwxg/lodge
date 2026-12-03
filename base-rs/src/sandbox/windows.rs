//! Windows 沙箱后端：AppContainer 槽位 + ACL + WFP + Job Object。
//!
//! 分工和 macOS 一样：`win_plan` 算出边界（谁、可写哪里、只放行哪个回环端口），
//! 这里只执行。安装一次（需要管理员）：建 8 个 AppContainer 槽位、装 WFP 过滤；
//! 槽位就是身份，不建专用账户，也不存密码。
//!
//! 启动分两层：
//! 1. `--sandbox-exec` 读回合的参数包，借一个空闲槽位，把参数包和槽位写回文件，
//!    再用普通的 `CreateProcessW` + `SECURITY_CAPABILITIES` 起一个短的引导进程
//!    （还是本二进制，`--sandbox-child`），放进 `KILL_ON_JOB_CLOSE` 的 Job；
//! 2. 引导进程已经以槽位的 AppContainer 身份运行，再起真正的命令；
//!    标准流只继承三条管道句柄（`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`）。
//! Job 会把引导进程的子进程一起收进去；关闭 Job 句柄整棵树一起走。
//!
//! 不借 Claude Code 的整份 profile 读授权：这里只给成员副本、回合临时目录、
//! 祖先的 traverse 和引擎入口的读执行；别的工作副本与基座数据目录靠默认 ACL 拒绝。

use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};

use tokio::process::Command;
use windows_sys::Win32::Foundation::{
    CloseHandle, DuplicateHandle, GetLastError, LocalFree, DUPLICATE_SAME_ACCESS, HANDLE,
    INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmEngineClose0, FwpmEngineOpen0, FwpmFilterAdd0, FwpmFilterCreateEnumHandle0,
    FwpmFilterDeleteById0, FwpmFilterDestroyEnumHandle0, FwpmFilterEnum0, FwpmFreeMemory0,
    FwpmSubLayerAdd0, FwpmSubLayerDeleteByKey0, FwpmSubLayerGetByKey0, FWPM_ACTION0,
    FWPM_CONDITION_ALE_PACKAGE_ID, FWPM_CONDITION_IP_REMOTE_ADDRESS,
    FWPM_CONDITION_IP_REMOTE_PORT, FWPM_DISPLAY_DATA0, FWPM_FILTER0, FWPM_FILTER_CONDITION0,
    FWPM_FILTER_ENUM_TEMPLATE0, FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT, FWPM_FILTER_FLAG_PERSISTENT,
    FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4, FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6, FWPM_SUBLAYER0,
    FWPM_SUBLAYER_FLAG_PERSISTENT, FWP_ACTION_BLOCK, FWP_ACTION_PERMIT, FWP_ACTION_TYPE,
    FWP_CONDITION_VALUE0, FWP_FILTER_ENUM_FULLY_CONTAINED, FWP_MATCH_EQUAL, FWP_SID, FWP_UINT16,
    FWP_UINT64, FWP_VALUE0, FWP_V4_ADDR_AND_MASK, FWP_V4_ADDR_MASK, FWP_V6_ADDR_AND_MASK,
    FWP_V6_ADDR_MASK,
};
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
};
use windows_sys::Win32::Security::{FreeSid, SECURITY_CAPABILITIES};
use windows_sys::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::IO::OVERLAPPED;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetExitCodeProcess,
    InitializeProcThreadAttributeList, ResumeThread, TerminateProcess,
    UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
    STARTF_USESTDHANDLES, STARTUPINFOEXW, STARTUPINFOW,
};

use super::win_plan::{Boundary, LOCAL_PORTS};

const ERROR_SUCCESS: u32 = 0;
const INFINITE: u32 = 0xFFFF_FFFF;
const FWP_E_FILTER_NOT_FOUND: u32 = 0x8032_0003;
const FWP_E_SUBLAYER_NOT_FOUND: u32 = 0x8032_0007;
const FWP_E_ALREADY_EXISTS: u32 = 0x8032_0009;
/// 专用子层的固定 GUID：卸载和重装都靠它找到自己装的东西。
const SUBLAYER: windows_sys::core::GUID =
    windows_sys::core::GUID::from_u128(0x6b7f2f5e_1c3a_4e8b_9d2a_5f4c6e7a8b91);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Action {
    Block,
    Permit,
}

#[derive(Clone, Copy)]
enum Layer {
    ConnectV4,
    ConnectV6,
    AcceptV4,
    AcceptV6,
}

/// 安装期固定的 WFP 规则：连接只放行回环代理端口，其余出网全拒；入站也全拒。
#[derive(Clone, Copy)]
struct Rule {
    layer: Layer,
    action: Action,
    port: Option<u16>,
}

/// 一个回合的参数包：真正的命令和参数太长，塞不进沙箱启动器的命令行。
/// `writable` 是这一回合授予过写权限的路径，回合结束要按这张表收回；
/// `traverse` 只给穿行，`engine_dir` / `engine_binary` 只给读执行。
#[derive(serde::Serialize, serde::Deserialize)]
struct Package {
    program: String,
    args: Vec<String>,
    cwd: String,
    #[serde(default)]
    writable: Vec<String>,
    /// 只读输入根：只授 RX，回合结束收回。
    #[serde(default)]
    read: Vec<String>,
    #[serde(default)]
    traverse: Vec<String>,
    #[serde(default)]
    engine_dir: Option<String>,
    #[serde(default)]
    engine_binary: Option<String>,
    /// helper 借到槽位后写回来；基座的第二道 revoke 靠它收回写授权。
    #[serde(default)]
    slot: Option<usize>,
}

/// `/api/health` 的 box 字段：装好了才算 on；装了一半、或显式要求沙箱时也报 on，
/// 让回合 fail closed，而不是悄悄裸跑。
pub fn state() -> &'static str {
    match std::env::var("LODGE_SANDBOX").as_deref() {
        Ok("on") => "on",
        Ok("off") => "off",
        _ => {
            if installed() || partial_file().is_file() {
                "on"
            } else {
                "off"
            }
        }
    }
}

/// 普通用户读不到 WFP 状态（打开引擎要管理员），所以按当前用户能读的事实判断：
/// 8 个槽位都在 AppContainer 映射里、安装时写的过滤记录在、也没有“装了一半”的标记，就算装好。
/// `--sandbox-status`（管理员）才去核对子层是否真的还在。
pub fn installed() -> bool {
    if !filters_file().is_file() || partial_file().is_file() {
        return false;
    }
    slots_registered() == super::win_plan::SLOT_COUNT
}

fn install_dir() -> PathBuf {
    local_appdata().join("lodge").join("sandbox")
}

/// 参数包放在回合目录的旁边，不放进沙箱可写的 scratch：
/// scratch 降到 Low 后容器能改写它，revoke_turn 不能拿一份沙箱写过的授权表当真。
fn package_file_of(scratch: &Path) -> PathBuf {
    let name = format!(
        "{}.exec.json",
        scratch
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "turn".to_string())
    );
    scratch
        .parent()
        .map(|parent| parent.join(name))
        .unwrap_or_else(|| scratch.join("exec.json"))
}

/// 槽位 SID 的拥有者：SID 本身要 8 字节对齐，不能直接用 Vec<u8>。
struct SlotSid {
    words: Vec<u64>,
}

impl SlotSid {
    fn as_ptr(&self) -> windows_sys::Win32::Security::PSID {
        self.words.as_ptr() as windows_sys::Win32::Security::PSID
    }
}

/// 槽位的 SID：按名字派生。它不检查 profile 是否存在——存在性另由 `app_container_registered` 回答。
fn slot_sid_of(index: usize) -> Result<SlotSid, String> {
    let name = super::win_plan::slot_name(index);
    let name_wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let mut sid: windows_sys::Win32::Security::PSID = std::ptr::null_mut();
    let result = unsafe { DeriveAppContainerSidFromAppContainerName(name_wide.as_ptr(), &mut sid) };
    if result < 0 || sid.is_null() {
        return Err(format!("槽位 {name} 的 SID 派生失败（HRESULT {result}）"));
    }
    let length = unsafe { windows_sys::Win32::Security::GetLengthSid(sid) } as usize;
    let mut words = vec![0u64; (length + 7) / 8];
    unsafe {
        std::ptr::copy_nonoverlapping(sid as *const u8, words.as_mut_ptr() as *mut u8, length);
        FreeSid(sid);
    }
    Ok(SlotSid { words })
}

fn slot_sid_string(index: usize) -> Result<String, String> {
    let sid = slot_sid_of(index)?;
    let mut text: windows_sys::core::PWSTR = std::ptr::null_mut();
    let converted = unsafe { ConvertSidToStringSidW(sid.as_ptr(), &mut text) };
    if converted == 0 || text.is_null() {
        return Err(format!("槽位 {} 的 SID 转不成字符串", super::win_plan::slot_name(index)));
    }
    let value = pwstr_to_string(text);
    unsafe { LocalFree(text as *mut std::ffi::c_void) };
    Ok(value)
}

fn pwstr_to_string(text: windows_sys::core::PWSTR) -> String {
    let mut length = 0usize;
    while unsafe { *text.add(length) } != 0 {
        length += 1;
    }
    unsafe { String::from_utf16_lossy(std::slice::from_raw_parts(text, length)) }
}

/// 槽位是否真的注册过：查当前用户的 AppContainer 映射（用户可读，不需要管理员）。
/// `DeriveAppContainerSidFromAppContainerName` 只按名字算 SID，任何名字都成功，不能用来判断存在。
fn app_container_registered(index: usize) -> bool {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };
    let Ok(sid) = slot_sid_string(index) else {
        return false;
    };
    let path = format!(
        "Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Mappings\\{sid}"
    );
    let path_wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut key: HKEY = std::ptr::null_mut();
    let code = unsafe {
        RegOpenKeyExW(HKEY_CURRENT_USER, path_wide.as_ptr(), 0, KEY_READ, &mut key)
    };
    if code != ERROR_SUCCESS {
        return false;
    }
    unsafe { RegCloseKey(key) };
    true
}

fn slots_registered() -> usize {
    (0..super::win_plan::SLOT_COUNT)
        .filter(|index| app_container_registered(*index))
        .count()
}

/// 安装时建槽位；已经存在就沿用。返回是否新建。
/// 不能先用派生 SID 判断“存在”：那个 API 只按名字算 SID，任何名字都成功。
fn ensure_slot(index: usize) -> Result<bool, String> {
    let name = super::win_plan::slot_name(index);
    let name_wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let display: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let description: Vec<u16> = "Lodge 沙箱槽位".encode_utf16().chain(std::iter::once(0)).collect();
    let mut sid: windows_sys::Win32::Security::PSID = std::ptr::null_mut();
    let result = unsafe {
        CreateAppContainerProfile(
            name_wide.as_ptr(),
            display.as_ptr(),
            description.as_ptr(),
            std::ptr::null(),
            0,
            &mut sid,
        )
    };
    if !sid.is_null() {
        unsafe { FreeSid(sid) };
    }
    if result < 0 {
        // 0x800700B7 = ERROR_ALREADY_EXISTS：并发安装或上次留下的，沿用。
        if result as u32 == 0x8007_00B7 {
            return Ok(false);
        }
        return Err(format!("建槽位 {name} 失败（HRESULT {result}）"));
    }
    Ok(true)
}

fn delete_slot(index: usize) {
    let name = super::win_plan::slot_name(index);
    let name_wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe { DeleteAppContainerProfile(name_wide.as_ptr()) };
}

fn filters_file() -> PathBuf {
    install_dir().join("filters.txt")
}

fn partial_file() -> PathBuf {
    install_dir().join("install.partial")
}

fn local_appdata() -> PathBuf {
    if let Some(value) = std::env::var_os("LOCALAPPDATA") {
        return PathBuf::from(value);
    }
    crate::platform::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("AppData")
        .join("Local")
}

/// 把边界落到命令上：建回合目录、写参数包，再交给 `--sandbox-exec` 借槽位启动。
/// 授权在 helper 里按借到的槽位 SID 做，基座进程不需要管理员。
pub fn apply(boundary: &Boundary, engine_binary: Option<&Path>, command: Command) -> Result<Command, String> {
    if !installed() {
        return Err("Windows 沙箱还没装好：先运行 lodge-base-slice --sandbox-install（需要管理员）。".to_string());
    }
    let home = boundary.scratch.join("home");
    let temp = boundary.scratch.join("tmp");
    let roaming = home.join("AppData").join("Roaming");
    let local = home.join("AppData").join("Local");
    for dir in [&home, &temp, &roaming, &local] {
        std::fs::create_dir_all(dir).map_err(|error| format!("沙箱里的目录建不起来：{error}"))?;
    }
    let mut writable = boundary.writable
        .iter()
        .filter(|path| path.exists())
        .map(|path| path.to_string_lossy().to_string())
        .collect::<Vec<_>>();
    writable.extend([home.to_string_lossy().to_string(), temp.to_string_lossy().to_string()]);
    writable.sort();
    writable.dedup();

    let package = Package {
        program: command.as_std().get_program().to_string_lossy().to_string(),
        args: command
            .as_std()
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect(),
        cwd: command
            .as_std()
            .get_current_dir()
            .unwrap_or(boundary.work.as_path())
            .to_string_lossy()
            .to_string(),
        writable,
        read: boundary
            .read
            .iter()
            .filter(|path| path.exists())
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        traverse: boundary
            .traverse()
            .into_iter()
            .filter(|path| path.exists())
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        engine_dir: engine_binary
            .and_then(|binary| binary.parent())
            .map(|dir| dir.to_string_lossy().to_string()),
        engine_binary: engine_binary.map(|binary| binary.to_string_lossy().to_string()),
        slot: None,
    };
    let package_path = package_file_of(&boundary.scratch);
    std::fs::write(&package_path, serde_json::to_vec(&package).map_err(|error| error.to_string())?)
        .map_err(|error| format!("回合的参数包写不出来：{error}"))?;

    let exe = std::env::current_exe().map_err(|error| format!("找不到基座自己：{error}"))?;
    let mut wrapped = Command::new(exe);
    wrapped
        .arg("--sandbox-exec")
        .arg("--package")
        .arg(&package_path)
        .current_dir(&boundary.work)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // 包装层默认继承基座的全部环境；先清掉，再只带原命令显式声明的那几样。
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
        .env("TEMP", &temp)
        .env("TMP", &temp)
        .env("HOME", &home)
        .env("USERPROFILE", &home)
        .env("APPDATA", &roaming)
        .env("LOCALAPPDATA", &local);
    Ok(wrapped)
}

/// `--sandbox-exec`：借一个 AppContainer 槽位起引导进程（短命令行），Job 兜住整棵树。
pub fn exec_helper(args: &[String]) -> i32 {
    let package = flag_value(args, "--package").unwrap_or_default();
    if package.is_empty() {
        eprintln!("lodge-base-slice: --sandbox-exec 缺少 --package");
        return 2;
    }
    match launch_bootstrap(Path::new(&package)) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("lodge-base-slice: 沙箱命令没能启动：{error}");
            1
        }
    }
}

/// `--sandbox-child`：已经以槽位的 AppContainer 身份在跑，起真正的命令（完整参数走这里）。
pub fn sandbox_child(args: &[String]) -> i32 {
    let package = flag_value(args, "--package").unwrap_or_default();
    if package.is_empty() {
        eprintln!("lodge-base-slice: --sandbox-child 缺少 --package");
        return 2;
    }
    match run_package(Path::new(&package)) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("lodge-base-slice: 沙箱里的命令没能启动：{error}");
            1
        }
    }
}

fn flag_value(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|arg| arg == name)
        .and_then(|index| args.get(index + 1))
        .cloned()
}

fn launch_bootstrap(package_path: &Path) -> Result<i32, String> {
    let bytes = std::fs::read(package_path).map_err(|error| format!("读不到回合的参数包：{error}"))?;
    let mut package: Package =
        serde_json::from_slice(&bytes).map_err(|error| format!("参数包格式不对：{error}"))?;
    let (slot, _slot_guard) = acquire_slot()?;
    let sid_bytes = slot_sid_of(slot)?;
    let sid = slot_sid_string(slot)?;
    // 先把槽位写回参数包：helper 中途失败时，基座的 revoke_turn 也能按槽位收授权。
    package.slot = Some(slot);
    std::fs::write(
        package_path,
        serde_json::to_vec(&package).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("回合的参数包写不出来：{error}"))?;
    // 先建收回器，再逐条授权；任何一步失败，已授出的写权限也会被收回。
    let mut revoke = RevokeOnDrop { sid: sid.clone(), paths: Vec::new() };
    // 祖先只给穿行；引擎目录和入口只给读执行；写授权只给这一回合的副本和临时目录。
    for path in &package.traverse {
        let _ = grant(Path::new(path), &sid, "(X)");
    }
    if let Some(dir) = &package.engine_dir {
        let _ = grant(Path::new(dir), &sid, "(OI)(CI)RX");
        for ancestor in Path::new(dir).ancestors().skip(1) {
            let _ = grant(ancestor, &sid, "(X)");
        }
    }
    if let Some(binary) = &package.engine_binary {
        let _ = grant(Path::new(binary), &sid, "RX");
        for ancestor in Path::new(binary).ancestors().skip(1) {
            let _ = grant(ancestor, &sid, "(X)");
        }
    }
    for path in &package.read {
        let target = Path::new(path);
        if !target.exists() {
            continue;
        }
        grant(target, &sid, "(OI)(CI)RX")?;
        revoke.paths.push(path.clone());
    }
    for path in &package.writable {
        let target = Path::new(path);
        if !target.exists() {
            continue;
        }
        grant(target, &sid, "(OI)(CI)M")?;
        // 先登记再降完整性：降级失败时 Drop 仍能收回已经授出的写权限。
        revoke.paths.push(path.clone());
        // AppContainer 是 Low IL 且禁止写升：目标目录也要降到 Low，否则 Modify ACE 也写不进去。
        lower_integrity(target)?;
    }

    let exe = std::env::current_exe().map_err(|error| format!("找不到基座自己：{error}"))?;
    // AppContainer 起进程也要能读自己的引导程序；按用户安装或 dev 构建时不能指望 Program Files 的授权。
    let _ = grant(&exe, &sid, "RX");
    for ancestor in exe.ancestors().skip(1) {
        let _ = grant(ancestor, &sid, "(X)");
    }
    let args = ["--sandbox-child".to_string(), package_path.to_string_lossy().to_string()];
    let mut command_line: Vec<u16> = quote_command_line(&exe.to_string_lossy(), &args)
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let cwd = std::env::current_dir().map_err(|error| format!("读不到当前目录：{error}"))?;
    let cwd_wide = wide_path(&cwd);
    let environment = environment_block();

    let mut attrs_size = 0usize;
    unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), 2, 0, &mut attrs_size) };
    if attrs_size == 0 {
        return Err("算不出进程属性表大小".to_string());
    }
    let mut attrs = vec![0u8; attrs_size];
    let attrs_ptr = attrs.as_mut_ptr() as *mut std::ffi::c_void;
    let initialized = unsafe { InitializeProcThreadAttributeList(attrs_ptr as _, 2, 0, &mut attrs_size) };
    if initialized == 0 {
        return Err(format!("初始化进程属性表失败（错误 {}）", unsafe { GetLastError() }));
    }
    let mut capabilities: SECURITY_CAPABILITIES = unsafe { std::mem::zeroed() };
    capabilities.AppContainerSid = sid_bytes.as_ptr();
    let updated = unsafe {
        UpdateProcThreadAttribute(
            attrs_ptr as _,
            0,
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
            &capabilities as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<SECURITY_CAPABILITIES>(),
            std::ptr::null_mut(),
            std::ptr::null(),
        )
    };
    if updated == 0 {
        unsafe { DeleteProcThreadAttributeList(attrs_ptr as _) };
        return Err(format!("写入 AppContainer 身份失败（错误 {}）", unsafe { GetLastError() }));
    }

    let mut info: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    info.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.hStdInput = inherit_handle(STD_INPUT_HANDLE)?;
    info.StartupInfo.hStdOutput = match inherit_handle(STD_OUTPUT_HANDLE) {
        Ok(handle) => handle,
        Err(error) => {
            close_handle(info.StartupInfo.hStdInput);
            return Err(error);
        }
    };
    info.StartupInfo.hStdError = match inherit_handle(STD_ERROR_HANDLE) {
        Ok(handle) => handle,
        Err(error) => {
            close_handle(info.StartupInfo.hStdInput);
            close_handle(info.StartupInfo.hStdOutput);
            return Err(error);
        }
    };
    // bInheritHandles=1 会让容器继承基座所有可继承句柄（socket、库、事件总线）。
    // 显式列出只给三条标准流，其它句柄一个也不进去。
    let std_handles = [
        info.StartupInfo.hStdInput,
        info.StartupInfo.hStdOutput,
        info.StartupInfo.hStdError,
    ];
    let listed = unsafe {
        UpdateProcThreadAttribute(
            attrs_ptr as _,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            std_handles.as_ptr() as *const std::ffi::c_void,
            std::mem::size_of_val(&std_handles),
            std::ptr::null_mut(),
            std::ptr::null(),
        )
    };
    if listed == 0 {
        let code = unsafe { GetLastError() };
        close_handle(info.StartupInfo.hStdInput);
        close_handle(info.StartupInfo.hStdOutput);
        close_handle(info.StartupInfo.hStdError);
        unsafe { DeleteProcThreadAttributeList(attrs_ptr as _) };
        return Err(format!("限制继承句柄失败（错误 {code}）"));
    }
    info.lpAttributeList = attrs_ptr as _;

    let mut process: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let created = unsafe {
        CreateProcessW(
            std::ptr::null(),
            command_line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
            CREATE_UNICODE_ENVIRONMENT
                | CREATE_NO_WINDOW
                | CREATE_SUSPENDED
                | EXTENDED_STARTUPINFO_PRESENT,
            environment.as_ptr() as *const std::ffi::c_void,
            cwd_wide.as_ptr(),
            &info.StartupInfo,
            &mut process,
        )
    };
    close_handle(info.StartupInfo.hStdInput);
    close_handle(info.StartupInfo.hStdOutput);
    close_handle(info.StartupInfo.hStdError);
    unsafe { DeleteProcThreadAttributeList(attrs_ptr as _) };
    if created == 0 {
        return Err(format!(
            "CreateProcessW（AppContainer）失败（错误 {}）；确认槽位 {} 还在",
            unsafe { GetLastError() },
            super::win_plan::slot_name(slot)
        ));
    }

    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        unsafe {
            TerminateProcess(process.hProcess, 1);
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
        return Err("CreateJobObjectW 失败".to_string());
    }
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let assigned = unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) != 0
            && AssignProcessToJobObject(job, process.hProcess) != 0
    };
    if !assigned {
        unsafe {
            TerminateProcess(process.hProcess, 1);
            CloseHandle(job);
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
        return Err("把沙箱进程放进 Job Object 失败；这一回合不跑".to_string());
    }
    unsafe {
        if ResumeThread(process.hThread) == u32::MAX {
            TerminateProcess(process.hProcess, 1);
            CloseHandle(job);
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
            return Err("恢复沙箱进程失败；这一回合不跑".to_string());
        }
        WaitForSingleObject(process.hProcess, INFINITE);
        let mut exit: u32 = 1;
        let mut code = 1;
        if GetExitCodeProcess(process.hProcess, &mut exit) != 0 {
            code = exit as i32;
        }
        // 关闭 Job 句柄会带走整棵进程树（KILL_ON_JOB_CLOSE），不留孤儿。
        CloseHandle(job);
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
        Ok(code)
    }
}

/// 槽位锁：安装目录里一个文件一个槽，用的是内核字节锁（LockFileEx）。
/// 锁跟进程走：helper 退出或崩溃，句柄一关锁就没了；不需要读 pid、删文件，
/// 也不会有“先读后删”的竞态把别人刚拿到的槽位删掉。
struct SlotGuard {
    _file: std::fs::File,
}

fn slot_lock_path(index: usize) -> PathBuf {
    install_dir().join(format!("slot-{index}.lock"))
}

fn acquire_slot() -> Result<(usize, SlotGuard), String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY,
    };
    for index in 0..super::win_plan::SLOT_COUNT {
        let path = slot_lock_path(index);
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)
            .map_err(|error| format!("打开沙箱槽位锁失败：{error}"))?;
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        let locked = unsafe {
            LockFileEx(
                file.as_raw_handle() as HANDLE,
                LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                0,
                1,
                0,
                &mut overlapped,
            )
        };
        // 0 表示这一槽位的锁在别人手里（helper 还活着）；试下一个。
        if locked == 0 {
            continue;
        }
        // 记下 pid 只为排查；真正的锁在内核句柄上，进程一退就没了。
        use std::io::Write;
        let mut handle = &file;
        let _ = handle.set_len(0);
        let _ = writeln!(handle, "{}", std::process::id());
        return Ok((index, SlotGuard { _file: file }));
    }
    Err(format!(
        "没有空闲的沙箱槽位（{} 个都在用）；等一轮再重试",
        super::win_plan::SLOT_COUNT
    ))
}

fn run_package(path: &Path) -> Result<i32, String> {
    let bytes = std::fs::read(path).map_err(|error| format!("读不到回合的参数包：{error}"))?;
    let package: Package =
        serde_json::from_slice(&bytes).map_err(|error| format!("参数包格式不对：{error}"))?;
    if package.program.is_empty() {
        return Err("参数包里没有要执行的程序".to_string());
    }
    let mut command_line: Vec<u16> = quote_command_line(&package.program, &package.args)
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    if command_line.len() > 32_767 {
        return Err("这一回合的命令行超过 32767 个字符；缩短参数再跑".to_string());
    }
    let cwd_wide = wide_path(Path::new(&package.cwd));
    let mut info: STARTUPINFOW = unsafe { std::mem::zeroed() };
    info.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
    info.dwFlags = STARTF_USESTDHANDLES;
    info.hStdInput = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
    info.hStdOutput = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
    info.hStdError = unsafe { GetStdHandle(STD_ERROR_HANDLE) };
    let mut process: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let created = unsafe {
        CreateProcessW(
            std::ptr::null(),
            command_line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
            CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            std::ptr::null(),
            cwd_wide.as_ptr(),
            &info,
            &mut process,
        )
    };
    if created == 0 {
        return Err(format!(
            "CreateProcessW 失败（错误 {}）；确认引擎入口和它的目录对槽位可读",
            unsafe { GetLastError() }
        ));
    }
    let mut code = 1;
    unsafe {
        WaitForSingleObject(process.hProcess, INFINITE);
        let mut exit: u32 = 1;
        if GetExitCodeProcess(process.hProcess, &mut exit) != 0 {
            code = exit as i32;
        }
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
    Ok(code)
}

/// 安装：建账户、存密码、装 WFP（连接只放行本机服务端口区间，其余出网与入站全拒）。
pub fn install() -> Result<String, String> {
    std::fs::create_dir_all(install_dir())
        .map_err(|error| format!("安装目录建不起来：{error}"))?;
    // 装了一半也要留痕：`state()` 看到 partial 就 fail closed，不裸跑。
    std::fs::write(partial_file(), b"installing\n")
        .map_err(|error| format!("安装标记写不出来：{error}"))?;
    // 重装时先把自己上一轮的过滤清掉，避免同一子层叠加两套规则。
    remove_filters().map_err(|error| format!("先清旧的网络过滤失败：{error}"))?;
    let mut rules = Vec::new();
    for v6 in [false, true] {
        for port in LOCAL_PORTS.0..=LOCAL_PORTS.1 {
            rules.push(Rule {
                layer: if v6 { Layer::ConnectV6 } else { Layer::ConnectV4 },
                action: Action::Permit,
                port: Some(port),
            });
        }
        rules.push(Rule {
            layer: if v6 { Layer::ConnectV6 } else { Layer::ConnectV4 },
            action: Action::Block,
            port: None,
        });
        rules.push(Rule {
            layer: if v6 { Layer::AcceptV6 } else { Layer::AcceptV4 },
            action: Action::Block,
            port: None,
        });
    }
    let mut created = 0;
    for index in 0..super::win_plan::SLOT_COUNT {
        if ensure_slot(index)? {
            created += 1;
        }
        let sid = slot_sid_of(index)?;
        // 每个槽位一套同样的规则：只放行回环代理端口，其余出网与入站全拒。
        install_filters(&sid, &rules)
            .map_err(|error| format!("给槽位 {} 装网络过滤失败：{error}", super::win_plan::slot_name(index)))?;
    }
    std::fs::write(filters_file(), format!("slots {}\n", super::win_plan::SLOT_COUNT))
        .map_err(|error| format!("过滤器记录写不出来：{error}"))?;
    let _ = std::fs::remove_file(partial_file());
    Ok(format!(
        "Windows 沙箱装好了：{} 个 AppContainer 槽位（新建 {created} 个）；本机回环只放行 {}-{}，入站不放行。\n验证：lodge-base-slice --sandbox-status",
        super::win_plan::SLOT_COUNT,
        LOCAL_PORTS.0,
        LOCAL_PORTS.1
    ))
}

/// 卸载：先清过滤，再删槽位和标记。过滤清不掉就停，避免“槽位还在、网络规则没了”。
pub fn uninstall() -> Result<String, String> {
    let removed = remove_filters().map_err(|error| format!("先清网络过滤失败：{error}"))?;
    for index in 0..super::win_plan::SLOT_COUNT {
        delete_slot(index);
        let _ = std::fs::remove_file(slot_lock_path(index));
    }
    let _ = std::fs::remove_file(filters_file());
    let _ = std::fs::remove_file(partial_file());
    let _ = std::fs::remove_dir_all(install_dir());
    Ok(format!("删掉 {removed} 条网络过滤和 {} 个沙箱槽位", super::win_plan::SLOT_COUNT))
}

pub fn status() -> Result<String, String> {
    let slots = slots_registered();
    let partial = partial_file().is_file();
    // “装没装”是槽位 + 标记 + 过滤记录三件事，不看派生 SID。
    let install_state = if partial {
        "装了一半"
    } else if filters_file().is_file() && slots == super::win_plan::SLOT_COUNT {
        "已安装"
    } else {
        "未安装"
    };
    // 状态命令通常以管理员运行；读不到 WFP 时如实说读不到，不假装在。句柄查完就关。
    let filters = match open_engine() {
        Ok(engine) => {
            let present = sublayer_present();
            unsafe { FwpmEngineClose0(engine) };
            if present { "在" } else { "不在" }
        }
        Err(_) => "读不到（这个命令需要管理员）",
    };
    Ok(format!(
        "安装：{install_state}\n槽位：{slots}/{} 个 AppContainer\n网络过滤：{filters}\n安装标记：{}\n规则：连接只放行本机回环端口 {}-{}，其余出网与入站一律拒绝",
        super::win_plan::SLOT_COUNT,
        if partial { "装了一半" } else { "完整" },
        LOCAL_PORTS.0,
        LOCAL_PORTS.1
    ))
}

fn run(program: &str, args: &[&str]) -> Result<(), String> {
    let output = StdCommand::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("{program} 起不来：{error}"))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Err(format!("{program} 失败：{stderr} {stdout}").trim().to_string())
}

/// AppContainer 进程是 Low 完整性且不能写升：可写目录必须显式降到 Low。
fn lower_integrity(path: &Path) -> Result<(), String> {
    run(
        "icacls",
        &[path.to_string_lossy().as_ref(), "/setintegritylevel", "(OI)(CI)L", "/C", "/Q"],
    )
    .map_err(|error| format!("把 {} 降到 Low 完整性失败：{error}", path.display()))
}

fn grant(path: &Path, identity: &str, rights: &str) -> Result<(), String> {
    // AppContainer 的 SID 要写成 *S-1-15-2-...；账户名不带星号。
    let target = if identity.starts_with("S-1-") {
        format!("*{identity}")
    } else {
        identity.to_string()
    };
    let value = format!("{target}:{rights}");
    run("icacls", &[path.to_string_lossy().as_ref(), "/grant", &value, "/C", "/Q"])
        .map_err(|error| format!("授权 {} 给 {identity} 失败：{error}", path.display()))
}

/// 回合结束收回写授权：只撤这一回合显式授予的写 ACE。
/// 引擎目录和祖先目录上的读/执行是跨回合共享的只读授权，不在这里动。
fn revoke_grants(identity: &str, paths: &[String]) {
    if identity.is_empty() {
        return;
    }
    let target = if identity.starts_with("S-1-") {
        format!("*{identity}")
    } else {
        identity.to_string()
    };
    for path in paths {
        let _ = run("icacls", &[path.as_str(), "/remove:g", &target, "/C", "/Q"]);
    }
}

struct RevokeOnDrop {
    sid: String,
    paths: Vec<String>,
}

impl Drop for RevokeOnDrop {
    fn drop(&mut self) {
        revoke_grants(&self.sid, &self.paths);
    }
}

/// 基座的第二道：helper 被外部停掉时 Drop 不一定跑得到，按这一回合的参数包收回写授权。
pub fn revoke_turn(scratch: &Path) {
    let path = package_file_of(scratch);
    let Ok(bytes) = std::fs::read(&path) else {
        return;
    };
    // 参数包只属于这一回合：读完就删，别在临时目录里越攒越多。
    let _ = std::fs::remove_file(&path);
    let Ok(package) = serde_json::from_slice::<Package>(&bytes) else {
        return;
    };
    let paths: Vec<String> = package
        .writable
        .iter()
        .chain(package.read.iter())
        .cloned()
        .collect();
    if paths.is_empty() {
        return;
    }
    let Some(slot) = package.slot else {
        return;
    };
    let Ok(sid) = slot_sid_string(slot) else {
        return;
    };
    // 槽位锁归内核：helper 进程退出就自动释放。这里不能删锁文件——
    // 下一回合可能已经接住了这个槽位，删掉会把别人的活锁清掉。
    revoke_grants(&sid, &paths);
}

// ---- WFP ----

fn install_filters(sid: &SlotSid, rules: &[Rule]) -> Result<Vec<u64>, String> {
    let engine = open_engine()?;
    let name = wide("Lodge sandbox");
    let sublayer = FWPM_SUBLAYER0 {
        subLayerKey: SUBLAYER,
        displayData: FWPM_DISPLAY_DATA0 {
            name: name.as_ptr() as *mut u16,
            description: std::ptr::null_mut(),
        },
        flags: FWPM_SUBLAYER_FLAG_PERSISTENT,
        providerKey: std::ptr::null_mut(),
        providerData: unsafe { std::mem::zeroed() },
        weight: 0x100,
    };
    let code = unsafe { FwpmSubLayerAdd0(engine, &sublayer, std::ptr::null_mut()) };
    // 多个槽位共用同一个子层：第二个槽位进来时已经存在，继续装它的过滤。
    if code != ERROR_SUCCESS && code != FWP_E_ALREADY_EXISTS {
        unsafe { FwpmEngineClose0(engine) };
        return Err(format!("装 WFP 子层失败（错误 {code}）"));
    }
    let mut ids = Vec::new();
    for rule in rules {
        match add_filter(engine, sid, *rule) {
            Ok(id) => ids.push(id),
            Err(error) => {
                for id in &ids {
                    unsafe { FwpmFilterDeleteById0(engine, *id) };
                }
                unsafe {
                    FwpmSubLayerDeleteByKey0(engine, &SUBLAYER);
                    FwpmEngineClose0(engine);
                }
                return Err(error);
            }
        }
    }
    unsafe { FwpmEngineClose0(engine) };
    Ok(ids)
}

fn add_filter(engine: HANDLE, sid: &SlotSid, rule: Rule) -> Result<u64, String> {
    // AppContainer 的包 SID 用 ALE_PACKAGE_ID 匹配；它才是“这个包”的条件。
    // ALE_USER_ID 比的是登录用户的安全描述符，包 SID 不在主身份里，过滤可能一条都不命中。
    let sid_ptr = sid.as_ptr() as *mut windows_sys::Win32::Security::SID;
    let sid_condition = FWPM_FILTER_CONDITION0 {
        fieldKey: FWPM_CONDITION_ALE_PACKAGE_ID,
        matchType: FWP_MATCH_EQUAL,
        conditionValue: FWP_CONDITION_VALUE0 {
            r#type: FWP_SID,
            Anonymous: windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::FWP_CONDITION_VALUE0_0 {
                sid: sid_ptr,
            },
        },
    };
    let mut conditions: Vec<FWPM_FILTER_CONDITION0> = vec![sid_condition];
    let loopback = matches!(rule.layer, Layer::ConnectV4 | Layer::ConnectV6);
    let mut v4 = FWP_V4_ADDR_AND_MASK { addr: 0x7F00_0001, mask: 0xFF00_0000 };
    let mut v6 = FWP_V6_ADDR_AND_MASK { addr: [0u8; 16], prefixLength: 128 };
    v6.addr[15] = 1;
    if let (Some(port), true) = (rule.port, loopback) {
        conditions.push(FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_IP_REMOTE_ADDRESS,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: if matches!(rule.layer, Layer::ConnectV6) {
                    FWP_V6_ADDR_MASK
                } else {
                    FWP_V4_ADDR_MASK
                },
                Anonymous: if matches!(rule.layer, Layer::ConnectV6) {
                    windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::FWP_CONDITION_VALUE0_0 {
                        v6AddrMask: &mut v6,
                    }
                } else {
                    windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::FWP_CONDITION_VALUE0_0 {
                        v4AddrMask: &mut v4,
                    }
                },
            },
        });
        conditions.push(FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_IP_REMOTE_PORT,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_UINT16,
                Anonymous: windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::FWP_CONDITION_VALUE0_0 {
                    uint16: port,
                },
            },
        });
    }
    let mut weight: u64 = if rule.action == Action::Permit { 0x100 } else { 0x1 };
    let mut name = wide(if rule.action == Action::Permit {
        "Lodge sandbox proxy"
    } else {
        "Lodge sandbox block"
    });
    let layer_key = match rule.layer {
        Layer::ConnectV4 => FWPM_LAYER_ALE_AUTH_CONNECT_V4,
        Layer::ConnectV6 => FWPM_LAYER_ALE_AUTH_CONNECT_V6,
        Layer::AcceptV4 => FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
        Layer::AcceptV6 => FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
    };
    // 放行必须是硬放行：不加 CLEAR_ACTION_RIGHT 的话，系统里的 block 仍能盖过它。
    let flags = FWPM_FILTER_FLAG_PERSISTENT
        | if rule.action == Action::Permit {
            FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT
        } else {
            0
        };
    let filter = FWPM_FILTER0 {
        filterKey: windows_sys::core::GUID::from_u128(uuid::Uuid::new_v4().as_u128()),
        displayData: FWPM_DISPLAY_DATA0 {
            name: name.as_mut_ptr(),
            description: std::ptr::null_mut(),
        },
        flags,
        providerKey: std::ptr::null_mut(),
        providerData: unsafe { std::mem::zeroed() },
        layerKey: layer_key,
        subLayerKey: SUBLAYER,
        weight: FWP_VALUE0 {
            r#type: FWP_UINT64,
            Anonymous: windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::FWP_VALUE0_0 {
                uint64: &mut weight,
            },
        },
        numFilterConditions: conditions.len() as u32,
        filterCondition: conditions.as_mut_ptr(),
        action: FWPM_ACTION0 {
            r#type: if rule.action == Action::Permit { FWP_ACTION_PERMIT } else { FWP_ACTION_BLOCK }
                as FWP_ACTION_TYPE,
            Anonymous: unsafe { std::mem::zeroed() },
        },
        Anonymous: unsafe { std::mem::zeroed() },
        reserved: std::ptr::null_mut(),
        filterId: 0,
        effectiveWeight: unsafe { std::mem::zeroed() },
    };
    let mut id = 0u64;
    let code = unsafe { FwpmFilterAdd0(engine, &filter, std::ptr::null_mut(), &mut id) };
    if code != ERROR_SUCCESS {
        return Err(format!("装 WFP 过滤失败（错误 {code}）"));
    }
    Ok(id)
}

fn remove_filters() -> Result<usize, String> {
    let engine = open_engine()?;
    let mut removed = 0usize;
    let ids: Vec<u64> = std::fs::read_to_string(filters_file())
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.trim().parse::<u64>().ok())
        .collect();
    for id in ids {
        let code = unsafe { FwpmFilterDeleteById0(engine, id) };
        if code == ERROR_SUCCESS || code == FWP_E_FILTER_NOT_FOUND {
            removed += 1;
        }
    }
    // 记录可能缺项（上一次装了一半）：再按子层枚举一遍，清掉所有还挂在上面的。
    match remove_filters_by_sublayer(engine) {
        Ok(extra) => removed += extra,
        Err(error) => {
            unsafe { FwpmEngineClose0(engine) };
            return Err(error);
        }
    }
    let code = unsafe { FwpmSubLayerDeleteByKey0(engine, &SUBLAYER) };
    if code != ERROR_SUCCESS && code != FWP_E_SUBLAYER_NOT_FOUND {
        unsafe { FwpmEngineClose0(engine) };
        return Err(format!("删 WFP 子层失败（错误 {code}）"));
    }
    unsafe { FwpmEngineClose0(engine) };
    Ok(removed)
}

/// 按四个连接层枚举，先收集属于本子层的 ID，再统一删（边枚举边删会让枚举失效）。
fn remove_filters_by_sublayer(engine: HANDLE) -> Result<usize, String> {
    let mut doomed: Vec<u64> = Vec::new();
    for layer in [
        FWPM_LAYER_ALE_AUTH_CONNECT_V4,
        FWPM_LAYER_ALE_AUTH_CONNECT_V6,
        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
    ] {
        let template = FWPM_FILTER_ENUM_TEMPLATE0 {
            providerKey: std::ptr::null_mut(),
            layerKey: layer,
            enumType: FWP_FILTER_ENUM_FULLY_CONTAINED,
            flags: 0,
            providerContextTemplate: std::ptr::null_mut(),
            numFilterConditions: 0,
            filterCondition: std::ptr::null_mut(),
            actionMask: u32::MAX,
            calloutKey: std::ptr::null_mut(),
        };
        let mut handle: HANDLE = std::ptr::null_mut();
        let code = unsafe { FwpmFilterCreateEnumHandle0(engine, &template, &mut handle) };
        if code != ERROR_SUCCESS {
            return Err(format!("枚举 WFP 过滤失败（错误 {code}）"));
        }
        loop {
            let mut entries: *mut *mut FWPM_FILTER0 = std::ptr::null_mut();
            let mut count = 0u32;
            let code = unsafe { FwpmFilterEnum0(engine, handle, 32, &mut entries, &mut count) };
            if code != ERROR_SUCCESS || count == 0 {
                if !entries.is_null() {
                    unsafe {
                        FwpmFreeMemory0(&mut entries as *mut _ as *mut *mut std::ffi::c_void)
                    };
                }
                break;
            }
            for index in 0..count as usize {
                let filter = unsafe { *entries.add(index) };
                if filter.is_null() {
                    continue;
                }
                if same_guid(unsafe { (*filter).subLayerKey }, SUBLAYER) {
                    doomed.push(unsafe { (*filter).filterId });
                }
            }
            unsafe {
                FwpmFreeMemory0(&mut entries as *mut _ as *mut *mut std::ffi::c_void)
            };
        }
        unsafe { FwpmFilterDestroyEnumHandle0(engine, handle) };
    }
    let mut removed = 0usize;
    for id in doomed {
        let code = unsafe { FwpmFilterDeleteById0(engine, id) };
        if code == ERROR_SUCCESS || code == FWP_E_FILTER_NOT_FOUND {
            removed += 1;
        }
    }
    Ok(removed)
}

fn sublayer_present() -> bool {
    let Ok(engine) = open_engine() else {
        return false;
    };
    let mut sublayer: *mut FWPM_SUBLAYER0 = std::ptr::null_mut();
    let code = unsafe { FwpmSubLayerGetByKey0(engine, &SUBLAYER, &mut sublayer) };
    if !sublayer.is_null() {
        unsafe {
            FwpmFreeMemory0(&mut sublayer as *mut _ as *mut *mut std::ffi::c_void)
        };
    }
    unsafe { FwpmEngineClose0(engine) };
    code == ERROR_SUCCESS
}

fn same_guid(left: windows_sys::core::GUID, right: windows_sys::core::GUID) -> bool {
    left.data1 == right.data1
        && left.data2 == right.data2
        && left.data3 == right.data3
        && left.data4 == right.data4
}

fn open_engine() -> Result<HANDLE, String> {
    const RPC_C_AUTHN_WINNT: u32 = 10;
    let mut engine: HANDLE = std::ptr::null_mut();
    let code = unsafe {
        FwpmEngineOpen0(
            std::ptr::null(),
            RPC_C_AUTHN_WINNT,
            std::ptr::null(),
            std::ptr::null(),
            &mut engine,
        )
    };
    if code != ERROR_SUCCESS {
        return Err(format!("打开 WFP 引擎失败（错误 {code}）；安装与查看需要管理员"));
    }
    Ok(engine)
}

// ---- 小工具 ----

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wide_path(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
}

fn close_handle(handle: HANDLE) {
    if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
        unsafe { CloseHandle(handle) };
    }
}

fn inherit_handle(kind: u32) -> Result<HANDLE, String> {
    let source = unsafe { GetStdHandle(kind) };
    if source == INVALID_HANDLE_VALUE || source.is_null() {
        return Err("沙箱命令没有标准输入输出可以继承".to_string());
    }
    let mut duplicate: HANDLE = std::ptr::null_mut();
    let current = unsafe { GetCurrentProcess() };
    let ok = unsafe {
        DuplicateHandle(current, source, current, &mut duplicate, 0, 1, DUPLICATE_SAME_ACCESS)
    };
    if ok == 0 {
        return Err(format!("复制标准句柄失败（错误 {}）", unsafe { GetLastError() }));
    }
    Ok(duplicate)
}

fn environment_block() -> Vec<u16> {
    let mut entries: Vec<String> = std::env::vars_os()
        .map(|(key, value)| format!("{}={}", key.to_string_lossy(), value.to_string_lossy()))
        .collect();
    // Windows 按名字排序查找环境变量；按大写排序，稳定且跨平台一致。
    entries.sort_by_key(|entry| entry.to_uppercase());
    let mut block = Vec::new();
    for entry in entries {
        block.extend(entry.encode_utf16());
        block.push(0);
    }
    block.push(0);
    block
}

fn quote_command_line(program: &str, args: &[String]) -> String {
    let mut line = quote(program);
    for arg in args {
        line.push(' ');
        line.push_str(&quote(arg));
    }
    line
}

fn quote(value: &str) -> String {
    if !value.is_empty() && !value.contains(|c: char| c == ' ' || c == '\t' || c == '"') {
        return value.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0;
    for c in value.chars() {
        match c {
            '\\' => {
                backslashes += 1;
                out.push('\\');
            }
            '"' => {
                out.push_str(&"\\".repeat(backslashes + 1));
                out.push('"');
                backslashes = 0;
            }
            other => {
                backslashes = 0;
                out.push(other);
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes));
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_argument_is_not_quoted() {
        assert_eq!(quote("pi"), "pi");
    }

    #[test]
    fn spaces_and_quotes_are_escaped() {
        assert_eq!(quote("a b"), "\"a b\"");
        assert_eq!(quote("a\"b"), "\"a\\\"b\"");
        assert_eq!(quote("a b\\"), "\"a b\\\\\"");
    }

    #[test]
    fn the_package_round_trips() {
        let package = Package {
            program: "pi".into(),
            args: vec!["--mode".into(), "rpc".into()],
            cwd: "C:\\work".into(),
            writable: Vec::new(),
            read: Vec::new(),
            traverse: Vec::new(),
            engine_dir: None,
            engine_binary: None,
            slot: None,
        };
        let bytes = serde_json::to_vec(&package).unwrap();
        let back: Package = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back.program, "pi");
        assert_eq!(back.args, vec!["--mode", "rpc"]);
    }
}
