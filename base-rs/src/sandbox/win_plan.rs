#![cfg_attr(not(windows), allow(dead_code))]

//! Windows 边界的唯一构造：容器槽位、可写路径、网络端口都先算成值，平台后端只执行。
//!
//! 和 `plan.rs` 同一套判断，只是换一种平台说法：
//! - 身份是每回合一个 AppContainer 槽位，不是共享的专用账户；并发回合各拿一个槽位。
//! - 可写只有成员自己的副本和回合临时目录；别的工作副本、基座数据目录靠默认 ACL 拒绝。
//! - 出网只有回环上的出口代理端口；其余一律 block。端口必须落在安装时写进 WFP 的区间里。
//! - 严格档在 Windows 上还没有：要求严格档时直接失败，不假装做到了。

use std::path::{Path, PathBuf};

use super::plan::Network;

/// 预建的 AppContainer 槽位数：安装时一次建好，运行时按回合借用。
/// 并发回合超过这个数就 fail closed，不会退化成共享身份。
pub const SLOT_COUNT: usize = 8;
/// 槽位名前缀；装和跑都只从这一处解析。
pub const SLOT_PREFIX: &str = "LodgeSandboxSlot";
/// 代理端口区间：安装时写进 WFP，会话里的代理必须落在这个区间里。
pub const PROXY_PORTS: (u16, u16) = (8898, 8899);
/// 允许的本机服务端口区间：出口代理、电脑操作桥这类提供方都落在这里。
pub const LOCAL_PORTS: (u16, u16) = (8890, 8899);

/// 审批端点在这台机器上可用的端口：必须落在本地服务端口区间内，并避开出口代理端口。
/// 系统随机端口落在区间外时，Windows 边界会拒绝开回合，所以必须从这里挑。
pub fn local_service_ports() -> impl Iterator<Item = u16> {
    (LOCAL_PORTS.0..=LOCAL_PORTS.1)
        .filter(|port| !(PROXY_PORTS.0..=PROXY_PORTS.1).contains(port))
}

/// 槽位名只有这一处解析：装和跑必须用同一个名字。
pub fn slot_name(index: usize) -> String {
    format!("{SLOT_PREFIX}{index}")
}

/// 一次回合在 Windows 上的边界。槽位在运行时才借，不在计划时固定。
#[derive(Clone, Debug)]
pub struct Boundary {
    pub work: PathBuf,
    pub scratch: PathBuf,
    pub writable: Vec<PathBuf>,
    /// 只读根：输入组文件；只授 RX，不授写。
    pub read: Vec<PathBuf>,
}

impl Boundary {
    pub fn plan(
        work: &Path,
        scratch: &Path,
        writable: Vec<PathBuf>,
        network: &Network,
        local_ports: &[u16],
    ) -> Result<Boundary, String> {
        Boundary::plan_with_read(work, scratch, writable, Vec::new(), network, local_ports)
    }

    pub fn plan_with_read(
        work: &Path,
        scratch: &Path,
        writable: Vec<PathBuf>,
        read: Vec<PathBuf>,
        network: &Network,
        local_ports: &[u16],
    ) -> Result<Boundary, String> {
        match network {
            Network::Proxy { port } => {
                if *port < PROXY_PORTS.0 || *port > PROXY_PORTS.1 {
                    return Err(format!(
                        "出口代理端口 {port} 不在沙箱允许的区间 {}-{} 里；先把代理端口固定到区间内。",
                        PROXY_PORTS.0, PROXY_PORTS.1
                    ));
                }
            }
            Network::None => {}
            Network::Open => {
                return Err("沙箱开着就必须走出口代理；不开代理、又想要网络，是两件互相矛盾的事。".to_string())
            }
        }
        for port in local_ports {
            if *port < LOCAL_PORTS.0 || *port > LOCAL_PORTS.1 {
                return Err(format!(
                    "本机服务端口 {port} 不在沙箱允许的区间 {}-{} 里；先把提供方端口固定到区间内。",
                    LOCAL_PORTS.0, LOCAL_PORTS.1
                ));
            }
        }
        Ok(Boundary {
            work: work.to_path_buf(),
            scratch: scratch.to_path_buf(),
            writable,
            read,
        })
    }

    /// 只需要“穿过”的祖先目录：给 traverse，不给读。
    pub fn traverse(&self) -> Vec<PathBuf> {
        let mut paths = Vec::new();
        for root in [&self.work, &self.scratch].into_iter().chain(self.read.iter()) {
            let mut current = root.parent();
            while let Some(parent) = current {
                if parent.as_os_str().is_empty() {
                    break;
                }
                paths.push(parent.to_path_buf());
                current = parent.parent();
            }
        }
        paths.sort();
        paths.dedup();
        paths
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn work() -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join("lodge-win-plan");
        (
            root.join("worktrees").join("work").join("worker"),
            root.join("turns").join("t1"),
        )
    }

    #[test]
    fn a_proxied_turn_permits_its_port_before_blocking_everything_else() {
        let (work, scratch) = work();
        let boundary = Boundary::plan(
            &work,
            &scratch,
            vec![work.clone(), scratch.clone()],
            &Network::Proxy { port: 8899 },
            &[],
        )
        .unwrap();
        assert_eq!(boundary.writable, vec![work, scratch]);
    }

    #[test]
    fn a_turn_with_no_network_is_allowed_at_plan_time() {
        let (work, scratch) = work();
        Boundary::plan(&work, &scratch, vec![work.clone()], &Network::None, &[]).unwrap();
    }

    #[test]
    fn a_port_outside_the_installed_range_fails_closed() {
        let (work, scratch) = work();
        let error = Boundary::plan(
            &work,
            &scratch,
            vec![work.clone()],
            &Network::Proxy { port: 4567 },
            &[],
        )
        .unwrap_err();
        assert!(error.contains("8898-8899"), "the reason names the allowed range");
    }

    #[test]
    fn an_open_network_is_refused_inside_the_sandbox() {
        let (work, scratch) = work();
        assert!(Boundary::plan(&work, &scratch, vec![work.clone()], &Network::Open, &[]).is_err());
    }

    #[test]
    fn a_local_service_port_outside_the_installed_range_fails_closed() {
        let (work, scratch) = work();
        let error = Boundary::plan(
            &work,
            &scratch,
            vec![work.clone()],
            &Network::Proxy { port: 8899 },
            &[9999],
        )
        .unwrap_err();
        assert!(error.contains("8890-8899"), "the reason names the allowed range");
    }

    #[test]
    fn ancestors_are_traversed_but_not_granted() {
        let (work, scratch) = work();
        let boundary = Boundary::plan(
            &work,
            &scratch,
            vec![work.clone(), scratch.clone()],
            &Network::Proxy { port: 8899 },
            &[],
        )
        .unwrap();
        let traverse = boundary.traverse();
        assert!(traverse.iter().any(|path| path.ends_with("lodge-win-plan")));
        assert!(!boundary.writable.iter().any(|path| path.ends_with("lodge-win-plan")));
    }

    #[test]
    fn slots_have_one_name_source() {
        assert_eq!(slot_name(0), "LodgeSandboxSlot0");
        assert_eq!(slot_name(SLOT_COUNT - 1), "LodgeSandboxSlot7");
    }

    #[test]
    fn approval_ports_stay_inside_the_windows_allowed_range() {
        let ports: Vec<u16> = local_service_ports().collect();
        assert_eq!(ports, vec![8890, 8891, 8892, 8893, 8894, 8895, 8896, 8897]);
        for port in ports {
            assert!(port >= LOCAL_PORTS.0 && port <= LOCAL_PORTS.1);
            assert!(port < PROXY_PORTS.0 || port > PROXY_PORTS.1, "不要和出口代理端口撞");
        }
    }
}
