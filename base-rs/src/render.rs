//! 截图渲染：平台登记的执行者之一。产品只说截哪份页面、放到哪里，怎么截在这里。
//!
//! 边界：只读被渲染的那份 HTML，只写声明过的输出目录和一次性 profile，整轮不出网
//! （沙箱 `Network::None`，再加死代理和 host 规则）。页面以 `data:` 来源交给浏览器：
//! 不透明来源读不到 `file://`，也跳不过去；相对资源因此不加载（预览要自包含）。
//! 没有浏览器不是错误：如实回“没有图”，视觉证据跳过，交付不因此失败。

use std::path::{Path, PathBuf};

/// 页面上限：超过就跳过预览，不把一份超大页面塞进命令行。
pub const MAX_HTML: usize = 8 * 1024 * 1024;

/// 本机有什么浏览器就用什么；都没有就不截。
const BINARIES: &[&str] = &[
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
];

pub fn browser() -> Option<PathBuf> {
    BINARIES.iter().map(PathBuf::from).find(|path| path.is_file())
}

/// 基座自带的 SVG 渲染器：和基座二进制放在同一目录，由健康检查如实声明。
/// 产品只把这个事实转给成员（路径进成员环境），渲染本身仍在基座边界里。
pub fn capability() -> serde_json::Value {
    let bin = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(format!("lodge-render{}", std::env::consts::EXE_SUFFIX))))
        .filter(|path| path.is_file());
    match bin {
        Some(path) => serde_json::json!({
            "svg": true,
            // HTML 由同一个基座的浏览器入口渲染；没有浏览器就如实说没有。
            "html": browser().is_some(),
            "raster": true,
            "formats": ["png"],
            "bin": path.display().to_string(),
            "renderer": "resvg 0.50",
        }),
        None => serde_json::json!({ "svg": false, "reason": "lodge-render 不在基座二进制旁边" }),
    }
}

/// 渲染命令只有这一种拼法：固定参数、页面走 data:、输出落在声明过的路径。
pub fn command(
    browser: &Path,
    file: &Path,
    out: &Path,
    profile: &Path,
    width: u32,
    height: u32,
    scale: f32,
    background: Option<&str>,
) -> Result<tokio::process::Command, String> {
    let bytes = std::fs::read(file).map_err(|error| format!("读不到要截的页面：{error}"))?;
    if bytes.len() > MAX_HTML {
        return Err(format!("页面超过 {} KB，不截", MAX_HTML / 1024));
    }
    let page = format!("data:text/html;base64,{}", base64(&bytes));
    let mut command = tokio::process::Command::new(browser);
    command.args([
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        // 渲染的是 agent 写的 HTML：把它当不可信页面，网络一律关死。
        "--host-resolver-rules=MAP * ~NOTFOUND",
        "--proxy-server=http://127.0.0.1:9",
        "--proxy-bypass-list=<-loopback>",
        "--disable-background-networking",
        "--no-pings",
        // 不要崩溃上报（它会去碰用户的浏览器配置）。
        "--disable-breakpad",
        "--disable-crash-reporter",
        // 渲染器已经跑在基座的沙箱里；浏览器自己的沙箱不能再套一层（嵌套会初始化失败）。
        "--no-sandbox",
        "--disable-gpu-sandbox",
        &format!("--window-size={width},{height}"),
        &format!("--screenshot={}", out.display()),
        &format!("--user-data-dir={}", profile.display()),
        "--no-first-run",
        "--no-default-browser-check",
        "--virtual-time-budget=1500",
        &page,
    ]);
    if (scale - 1.0).abs() > f32::EPSILON {
        command.arg(format!("--force-device-scale-factor={scale}"));
    }
    if let Some(color) = background {
        command.arg(format!("--default-background-color={color}"));
    }
    Ok(command)
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let value = (first << 16) | (second << 8) | third;
        text.push(ALPHABET[(value >> 18) as usize & 63] as char);
        text.push(ALPHABET[(value >> 12) as usize & 63] as char);
        text.push(if chunk.len() > 1 { ALPHABET[(value >> 6) as usize & 63] as char } else { '=' });
        text.push(if chunk.len() > 2 { ALPHABET[value as usize & 63] as char } else { '=' });
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard_alphabet() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"hello world"), "aGVsbG8gd29ybGQ=");
    }

    #[test]
    fn a_page_becomes_an_opaque_data_url() {
        let dir = std::env::temp_dir().join(format!("lodge-render-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dir");
        let file = dir.join("page.html");
        std::fs::write(&file, "<h1>hi</h1>").expect("write");
        let browser = PathBuf::from("/bin/echo");
        let command = command(
            &browser,
            &file,
            &dir.join("out.png"),
            &dir.join("profile"),
            900,
            700,
            2.0,
            Some("00000000"),
        )
        .expect("command");
        // 调试表示里有完整的 argv；data: 来源和死代理都在。
        let text = format!("{command:?}");
        assert!(text.contains("data:text/html;base64,"));
        assert!(text.contains("--host-resolver-rules=MAP * ~NOTFOUND"));
        assert!(text.contains("--proxy-server=http://127.0.0.1:9"));
        assert!(text.contains("--window-size=900,700"));
        assert!(text.contains("--force-device-scale-factor=2"));
        assert!(text.contains("--default-background-color=00000000"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
