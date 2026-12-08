//! 预览用的自包含 HTML：把工作区里的 CSS、图片、字体和普通脚本内联成 data:，
//! 再交给浏览器。页面仍从 data: 打开，读不到工作区外的文件，也不出网。
//!
//! 只认页面根里的本地资源；外链、缺失文件和超大资源保持原样（会渲染成缺资源）。
//! 这是基座的渲染能力，不是产品规则：产品只说“截这份页面、要页底”，
//! 怎么内联、读哪些文件由这里守。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::{Captures, Regex};

use crate::render::base64;

const MAX_TOTAL_BYTES: usize = 5_000_000;
const MAX_ASSET_BYTES: usize = 4_000_000;

/// 页底预览：同一份窗口高度，把 body 整体上移到页面底；固定定位的元素仍贴在视口上，
/// 和真实滚动一致。只在渲染副本里注入，交付文件不动。
pub const BOTTOM_SCRIPT: &str = r#"<script>addEventListener("load",function(){var h=document.documentElement.scrollHeight;var v=window.innerHeight;if(h>v+8){document.body.style.setProperty("margin-top","-"+(h-v)+"px","important")}})</script>"#;

#[derive(Debug, Default)]
pub struct Bundle {
    pub html: String,
    pub assets: usize,
    pub missing: Vec<String>,
    pub truncated: bool,
}

struct Budget {
    used: usize,
    assets: usize,
    total: usize,
    per_asset: usize,
}

impl Budget {
    fn new() -> Self {
        Self {
            used: 0,
            assets: 0,
            total: MAX_TOTAL_BYTES,
            per_asset: MAX_ASSET_BYTES,
        }
    }
}

struct Asset {
    path: PathBuf,
    mime: String,
    bytes: Vec<u8>,
}

fn mime_of(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => "application/octet-stream",
    }
}

fn remote(value: &str) -> bool {
    let raw = value.trim();
    if raw.starts_with('#') {
        return true;
    }
    if raw.starts_with("//") {
        return true;
    }
    let head = raw.split([':', '/', '\\']).next().unwrap_or("");
    let bytes = head.as_bytes();
    !bytes.is_empty()
        && bytes[0].is_ascii_alphabetic()
        && bytes
            .iter()
            .skip(1)
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
        && raw[head.len()..].starts_with(':')
}

fn data_uri(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64(bytes))
}

/// 页面里的资源地址只在声明的根里解析；软链也要落到根内。
fn resolve_asset(value: &str, base: &Path, root: &Path) -> Option<PathBuf> {
    let raw = value.trim();
    if raw.is_empty() || remote(raw) {
        return None;
    }
    let path = if raw.starts_with('/') || raw.starts_with('\\') {
        root.join(raw.trim_start_matches(['/', '\\']))
    } else {
        base.join(raw)
    };
    let real = std::fs::canonicalize(path).ok()?;
    if !real.is_file() || !crate::platform::path_under(&real, root) {
        return None;
    }
    Some(real)
}

fn read_asset(value: &str, base: &Path, root: &Path, budget: &mut Budget) -> Option<Asset> {
    let path = resolve_asset(value, base, root)?;
    let size = std::fs::metadata(&path).ok()?.len() as usize;
    if size > budget.per_asset || budget.used + size > budget.total {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    budget.used += bytes.len();
    budget.assets += 1;
    Some(Asset {
        mime: mime_of(&path).to_string(),
        path,
        bytes,
    })
}

fn attribute_of(tag: &str, name: &str) -> Option<String> {
    let pattern = format!(
        r#"(?is)\b{}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#,
        regex::escape(name)
    );
    let regex = Regex::new(&pattern).ok()?;
    let captures = regex.captures(tag)?;
    captures
        .get(1)
        .or_else(|| captures.get(2))
        .or_else(|| captures.get(3))
        .map(|value| value.as_str().to_string())
}

fn css_urls() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]+))\s*\)"#)
            .expect("css url pattern")
    })
}

fn inline_css_urls(css: &str, css_path: &Path, root: &Path, budget: &mut Budget) -> String {
    let base = css_path.parent().unwrap_or(css_path);
    css_urls()
        .replace_all(css, |captures: &Captures| {
            let whole = captures.get(0).map_or("", |value| value.as_str());
            let value = captures
                .get(1)
                .or_else(|| captures.get(2))
                .or_else(|| captures.get(3))
                .map_or("", |value| value.as_str());
            if remote(value) {
                return whole.to_string();
            }
            match read_asset(value, base, root, budget) {
                Some(asset) => format!("url(\"{}\")", data_uri(&asset.mime, &asset.bytes)),
                None => whole.to_string(),
            }
        })
        .into_owned()
}

fn link_tags() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?is)<link\b[^>]*>"#).expect("link pattern"))
}

fn script_tags() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)<script\b([^>]*?)\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>\s*</script>"#,
        )
        .expect("script pattern")
    })
}

fn resource_tags() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)<(?:img|source|video|audio|input|object)\b[^>]*>"#)
            .expect("resource tag pattern")
    })
}

fn resource_attributes() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)\b(src|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#)
            .expect("resource attribute pattern")
    })
}

fn style_blocks() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)(<style\b[^>]*>)(.*?)(</style>)"#).expect("style block pattern")
    })
}

fn style_attributes() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')"#)
            .expect("style attribute pattern")
    })
}

fn bundle_from(html: &str, file: &Path, root: &Path) -> Bundle {
    let mut budget = Budget::new();
    let mut missing = Vec::new();
    let base = file.parent().unwrap_or(file);

    let mut out = link_tags()
        .replace_all(html, |captures: &Captures| {
            let tag = captures.get(0).map_or("", |value| value.as_str());
            let href = attribute_of(tag, "href");
            let rel = attribute_of(tag, "rel").unwrap_or_default();
            let is_stylesheet = rel
                .split_whitespace()
                .any(|word| word.eq_ignore_ascii_case("stylesheet"));
            let Some(href) = href else {
                return tag.to_string();
            };
            if !is_stylesheet {
                return tag.to_string();
            }
            match read_asset(&href, base, root, &mut budget) {
                Some(asset) => {
                    let css = String::from_utf8_lossy(&asset.bytes);
                    format!(
                        "<style>{}</style>",
                        inline_css_urls(&css, &asset.path, root, &mut budget)
                    )
                }
                None => {
                    missing.push(href);
                    tag.to_string()
                }
            }
        })
        .into_owned();

    out = script_tags()
        .replace_all(&out, |captures: &Captures| {
            let whole = captures.get(0).map_or("", |value| value.as_str());
            let before = captures.get(1).map_or("", |value| value.as_str());
            let after = captures.get(5).map_or("", |value| value.as_str());
            let src = captures
                .get(2)
                .or_else(|| captures.get(3))
                .or_else(|| captures.get(4))
                .map_or("", |value| value.as_str());
            let kind = attribute_of(whole, "type").unwrap_or_default();
            if kind
                .split_whitespace()
                .any(|word| word.eq_ignore_ascii_case("module"))
            {
                // 相对 import 的 module 脚本内联会断，保持原样；预览缺这一段，记下来。
                missing.push(src.to_string());
                return whole.to_string();
            }
            match read_asset(src, base, root, &mut budget) {
                Some(asset) => format!(
                    "<script{before}{after}>{}</script>",
                    String::from_utf8_lossy(&asset.bytes)
                ),
                None => {
                    missing.push(src.to_string());
                    whole.to_string()
                }
            }
        })
        .into_owned();

    out = resource_tags()
        .replace_all(&out, |captures: &Captures| {
            let tag = captures.get(0).map_or("", |value| value.as_str());
            resource_attributes()
                .replace_all(tag, |attribute: &Captures| {
                    let whole = attribute.get(0).map_or("", |value| value.as_str());
                    let name = attribute.get(1).map_or("", |value| value.as_str());
                    let value = attribute
                        .get(2)
                        .or_else(|| attribute.get(3))
                        .or_else(|| attribute.get(4))
                        .map_or("", |value| value.as_str());
                    match read_asset(value, base, root, &mut budget) {
                        Some(asset) => format!("{name}=\"{}\"", data_uri(&asset.mime, &asset.bytes)),
                        None => whole.to_string(),
                    }
                })
                .into_owned()
        })
        .into_owned();

    out = style_blocks()
        .replace_all(&out, |captures: &Captures| {
            let open = captures.get(1).map_or("", |value| value.as_str());
            let css = captures.get(2).map_or("", |value| value.as_str());
            let close = captures.get(3).map_or("", |value| value.as_str());
            format!(
                "{open}{}{close}",
                inline_css_urls(css, file, root, &mut budget)
            )
        })
        .into_owned();

    out = style_attributes()
        .replace_all(&out, |captures: &Captures| {
            let whole = captures.get(0).map_or("", |value| value.as_str());
            let css = captures
                .get(1)
                .or_else(|| captures.get(2))
                .map_or("", |value| value.as_str());
            let inlined = inline_css_urls(css, file, root, &mut budget);
            if inlined == css {
                whole.to_string()
            } else {
                format!("style=\"{}\"", inlined.replace('"', "&quot;"))
            }
        })
        .into_owned();

    Bundle {
        truncated: budget.used >= budget.total,
        assets: budget.assets,
        missing,
        html: out,
    }
}

/// 把一份页面读成自包含 HTML。file 必须已经由调用方确认在根内。
pub fn bundle(file: &Path, root: &Path) -> Result<Bundle, String> {
    let bytes = std::fs::read(file).map_err(|error| format!("读不到要预览的页面：{error}"))?;
    let html = String::from_utf8_lossy(&bytes);
    // 根可能来自调用方的原样路径（/var 与 /private/var 指向同一处）：先取真实路径再比。
    let root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    Ok(bundle_from(&html, file, &root))
}

/// 页底视图：在最后一个 `</body>` 前注入脚本；没有 body 就追加到末尾。
pub fn bottom_view(html: &str) -> String {
    match html.to_ascii_lowercase().rfind("</body>") {
        Some(at) => format!("{}{}{}", &html[..at], BOTTOM_SCRIPT, &html[at..]),
        None => format!("{html}{BOTTOM_SCRIPT}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        let root = std::env::temp_dir().join(format!("lodge-bundle-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("assets")).expect("assets");
        std::fs::write(root.join("assets/bg.png"), [1u8, 2, 3]).expect("png");
        std::fs::write(root.join("assets/photo.jpg"), [4u8, 5, 6]).expect("jpg");
        std::fs::write(root.join("assets/app.js"), "console.log(\"ok\")").expect("js");
        std::fs::write(root.join("assets/app.mjs"), "export const ok = true").expect("mjs");
        std::fs::write(
            root.join("assets/style.css"),
            ".a{background:url(bg.png)}",
        )
        .expect("css");
        std::fs::write(
            root.join("index.html"),
            [
                "<html><head>",
                "<link rel=\"stylesheet\" href=\"assets/style.css\">",
                "<link rel=\"stylesheet\" href=\"https://example.com/x.css\">",
                "</head><body>",
                "<img src=\"assets/photo.jpg\">",
                "<img src=\"../outside.png\">",
                "<script src=\"assets/app.js\"></script>",
                "<script type=\"module\" src=\"assets/app.mjs\"></script>",
                "</body></html>",
            ]
            .join("\n"),
        )
        .expect("html");
        root
    }

    #[test]
    fn local_assets_are_inlined_and_remote_or_missing_ones_stay_out() {
        let root = fixture();
        let bundled = bundle(&root.join("index.html"), &root).expect("bundle");
        assert!(bundled.html.contains("data:image/png;base64"));
        assert!(bundled.html.contains("data:image/jpeg;base64"));
        assert!(bundled.html.contains("console.log(\"ok\")"));
        assert!(!bundled.html.contains("href=\"assets/style.css\""));
        assert!(bundled.html.contains("https://example.com/x.css"));
        assert!(bundled.html.contains("../outside.png"));
        assert!(bundled.assets >= 4);
        // module 脚本有相对 import，内联会断：保持原样，并记进 missing。
        assert!(bundled.html.contains("type=\"module\" src=\"assets/app.mjs\""));
        assert!(bundled.missing.contains(&"assets/app.mjs".to_string()));
        assert!(bundled
            .missing
            .contains(&"https://example.com/x.css".to_string()));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_outside_the_root_is_never_read() {
        let root = fixture();
        let outside = std::env::temp_dir().join(format!("lodge-bundle-out-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&outside).expect("outside");
        std::fs::write(outside.join("secret.png"), [9u8, 9, 9]).expect("secret");
        std::fs::write(
            root.join("index.html"),
            format!("<img src=\"{}\">", outside.join("secret.png").display()),
        )
        .expect("html");
        let bundled = bundle(&root.join("index.html"), &root).expect("bundle");
        assert!(!bundled.html.contains("data:image/png"));
        assert_eq!(bundled.assets, 0);
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn a_bottom_view_keeps_the_layout_and_marks_the_page_end() {
        let html = "<html><body><div style=\"height:2000px\">x</div></body></html>";
        let bottom = bottom_view(html);
        assert!(bottom.contains("margin-top"));
        assert!(bottom.ends_with("</body></html>"));
        assert_eq!(bottom.matches(BOTTOM_SCRIPT).count(), 1);
    }
}
