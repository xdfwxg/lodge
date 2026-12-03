use std::path::PathBuf;

/// 可执行的工作根由启动方声明；没声明就不执行，不猜。
pub(crate) fn declared_roots() -> Vec<PathBuf> {
    crate::platform::work_roots()
}

/// 启动时的根，加上这次调用自己声明的根（最多 8 个；每个都要是已存在的绝对目录）。
/// 三个沙箱动作（跑命令、git、截图）共用这一份规则，少一个入口就少一种漏法。
pub(crate) fn roots_with_declared(extra: &[String]) -> Result<Vec<PathBuf>, String> {
    if extra.len() > 8 {
        return Err("一次最多声明 8 个根".into());
    }
    let mut roots = declared_roots();
    for raw in extra {
        if !std::path::Path::new(raw).is_absolute() {
            return Err("声明的根要给绝对路径".into());
        }
        let path = std::fs::canonicalize(raw)
            .map_err(|_| format!("声明的根不存在：{raw}"))?;
        if !path.is_dir() {
            return Err(format!("声明的根不是目录：{raw}"));
        }
        roots.push(PathBuf::from(raw));
        roots.push(path);
    }
    roots.sort();
    roots.dedup();
    Ok(roots)
}
