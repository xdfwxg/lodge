use std::path::PathBuf;

/// `-c` 只放行产品用来定身份和输出格式的键；别的配置键能指到任意程序。
const GIT_CONFIG_KEYS: &[&str] = &["user.name", "user.email", "core.quotepath", "core.excludesFile"];
/// 能把 git 带到另一个目录的选项：值必须在声明根下。
const GIT_DIR_OPTIONS: &[&str] = &["-C", "--git-dir", "--git-common-dir", "--work-tree"];

/// argv 校验：只接受 git 的普通参数；目录重定向必须在声明根内，绝对路径必须在声明根内。
pub(crate) fn check_git_args(args: &[String], work: &std::path::Path, roots: &[PathBuf]) -> Result<(), String> {
    let mut index = 0usize;
    while index < args.len() {
        let arg = &args[index];
        // `-c key=value`：只放行身份和输出格式，其他键能指向任意程序。
        if arg == "-c" {
            let value = args
                .get(index + 1)
                .ok_or_else(|| "`-c` 后面缺少配置".to_string())?;
            check_git_config(value, work, roots)?;
            index += 2;
            continue;
        }
        if let Some(value) = arg.strip_prefix("-c") {
            check_git_config(value, work, roots)?;
            index += 1;
            continue;
        }
        if arg == "--config-env" || arg.starts_with("--config-env=") {
            return Err("不接受 --config-env：配置不能从进程环境读".into());
        }
        if arg == "--exec-path" || arg.starts_with("--exec-path=") {
            return Err("不接受 --exec-path：git 只能用自己的程序".into());
        }
        if arg == "--upload-pack"
            || arg.starts_with("--upload-pack=")
            || arg == "--receive-pack"
            || arg.starts_with("--receive-pack=")
        {
            return Err("不接受 --upload-pack/--receive-pack：它们会启动任意程序".into());
        }
        let mut handled = false;
        for option in GIT_DIR_OPTIONS {
            if arg == option {
                let value = args
                    .get(index + 1)
                    .ok_or_else(|| format!("{option} 后面缺少目录"))?;
                check_git_path(value, work, roots, option)?;
                index += 2;
                handled = true;
                break;
            }
            if let Some(value) = arg.strip_prefix(&format!("{option}=")) {
                check_git_path(value, work, roots, option)?;
                index += 1;
                handled = true;
                break;
            }
        }
        if handled {
            continue;
        }
        if arg.starts_with("-C") && arg.len() > 2 {
            check_git_path(&arg[2..], work, roots, "-C")?;
            index += 1;
            continue;
        }
        if looks_absolute(arg) {
            check_git_path(arg, work, roots, "路径")?;
        }
        index += 1;
    }
    Ok(())
}

fn check_git_config(value: &str, work: &std::path::Path, roots: &[PathBuf]) -> Result<(), String> {
    let (key, setting) = value
        .split_once('=')
        .ok_or_else(|| format!("`-c {value}` 不是 key=value"))?;
    let key = key.trim().to_lowercase();
    if !GIT_CONFIG_KEYS.iter().any(|allowed| *allowed == key) {
        return Err(format!("不接受配置 {key}：只放行身份和输出格式"));
    }
    // `core.excludesFile` 的值是一个路径；指到声明根外就不算。
    if key == "core.excludesfile" {
        check_git_path(setting, work, roots, key.as_str())?;
    }
    Ok(())
}

fn looks_absolute(value: &str) -> bool {
    std::path::Path::new(value).is_absolute()
        || value.starts_with("file:")
        || (cfg!(windows) && (value.starts_with('\\') || value.as_bytes().get(1) == Some(&b':')))
}

/// 路径必须在声明根下；尚不存在的目录（clone 的目的地）按最近的已存在祖先判断。
fn check_git_path(
    value: &str,
    work: &std::path::Path,
    roots: &[PathBuf],
    label: &str,
) -> Result<(), String> {
    // git 允许用具名设备当路径（`diff --no-index /dev/null x`）；其他绝对路径都要在根内。
    if value == "/dev/null" || (!cfg!(windows) && value == "/dev/null") || (cfg!(windows) && value.eq_ignore_ascii_case("nul")) {
        return Ok(());
    }
    let value = value.strip_prefix("file://").unwrap_or(value);
    let path = std::path::Path::new(value);
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        work.join(path)
    };
    let resolved = resolve_existing(&joined).ok_or_else(|| format!("{label} 指到了不存在的目录：{value}"))?;
    if roots.iter().any(|root| crate::platform::path_under(&resolved, root)) {
        Ok(())
    } else {
        let allowed = roots
            .iter()
            .map(|root| root.display().to_string())
            .collect::<Vec<_>>()
            .join("、");
        Err(format!(
            "{label} 指到了声明根外：{value}；允许的根：{allowed}"
        ))
    }
}

/// 把路径解析成真实路径；不存在的部分拼在最近的已存在祖先后面。
fn resolve_existing(path: &std::path::Path) -> Option<PathBuf> {
    let mut existing = path.to_path_buf();
    let mut rest = PathBuf::new();
    loop {
        if let Ok(real) = std::fs::canonicalize(&existing) {
            return Some(real.join(&rest));
        }
        let parent = existing.parent()?.to_path_buf();
        let name = existing.file_name()?.to_os_string();
        rest = std::path::Path::new(&name).join(&rest);
        existing = parent;
    }
}

#[cfg(test)]
mod git_args_tests {
    use super::check_git_args;
    use std::path::PathBuf;

    fn setup() -> (PathBuf, PathBuf, Vec<PathBuf>) {
        let root = std::env::temp_dir().join(format!("lodge-git-args-{}", uuid::Uuid::new_v4()));
        let work = root.join("tree");
        std::fs::create_dir_all(work.join("sub")).expect("dirs");
        let root = std::fs::canonicalize(&root).expect("root");
        let work = std::fs::canonicalize(&work).expect("work");
        (root.clone(), work, vec![root])
    }

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn product_like_arguments_pass() {
        let (root, work, roots) = setup();
        for argv in [
            vec!["-c", "core.quotepath=false", "status", "--porcelain"],
            vec!["-c", "user.name=Lodge", "-c", "user.email=lodge@localhost", "commit", "-q", "-m", "x"],
            vec!["-C", "sub", "status"],
            vec!["worktree", "add", "-b", "b", "sub/next", "HEAD"],
            vec!["diff", "--no-index", "--no-color", "/dev/null", "file"],
            vec!["diff", "--no-color", "/dev/null", "file"],
        ] {
            check_git_args(&args(&argv), &work, &roots).expect(&format!("{argv:?}"));
        }
        // 声明根内的绝对路径可以指。
        check_git_args(&args(&[root.join("tree").to_str().unwrap(), "status"]), &work, &roots)
            .expect("absolute path inside the root");
    }

    #[test]
    fn escapes_are_rejected() {
        let (root, work, roots) = setup();
        let outside = std::fs::canonicalize(std::env::temp_dir()).expect("temp");
        let outside = outside.join("elsewhere").to_str().unwrap().to_string();
        for argv in [
            vec!["status".to_string(), "/etc/passwd".to_string()],
            vec!["-C".to_string(), outside.clone(), "status".to_string()],
            vec![format!("--git-dir={outside}"), "status".to_string()],
            vec!["--exec-path=/tmp".to_string(), "status".to_string()],
            vec!["-c".to_string(), "core.hooksPath=/tmp".to_string(), "commit".to_string()],
            vec!["--upload-pack=sh".to_string(), "fetch".to_string()],
        ] {
            assert!(check_git_args(&argv, &work, &roots).is_err(), "{argv:?} should be rejected");
        }
        // 相对路径爬到根外也不行：-C ../.. 落在根的上层。
        assert!(check_git_args(&args(&["-C", "../..", "status"]), &work, &roots).is_err());
        let _ = root;
    }
}
