//! `lodge-render`：基座自带的 SVG 渲染器，给引擎在沙箱里直接调用。
//!
//! 只做一件事：把一份 SVG 以确定的方式栅格化成 PNG（尺寸、倍率、背景、裁剪），
//! 并把这次渲染的事实（尺寸、倍率、字体指纹、sha256）以 JSON 交回。
//! 不联网，不执行脚本；相对路径图片只在调用方给的资源目录里找，边界由外层沙箱负责。

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use resvg::tiny_skia;
use resvg::usvg;

#[allow(dead_code)]
#[path = "../fonts.rs"]
mod fonts;
#[path = "../audit.rs"]
mod audit;
use sha2::{Digest, Sha256};

const TOOL: &str = "lodge-render";
const RESVG_VERSION: &str = "0.50";
const MAX_SVG_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PIXELS: u64 = 100_000_000;
const MAX_SIDE: u32 = 16_384;

#[derive(Default)]
struct Args {
    input: Option<PathBuf>,
    output: Option<PathBuf>,
    width: Option<u32>,
    height: Option<u32>,
    scale: f32,
    background: Option<String>,
    clip: Option<(i32, i32, u32, u32)>,
    max_pixels: Option<u64>,
    json: bool,
}

fn usage() -> String {
    format!(
        "用法：{TOOL} <输入.svg> <输出.png> [选项]\n\
         \n\
           --width <px>        逻辑宽度（内容按比例适配）\n\
           --height <px>       逻辑高度（内容按比例适配）\n\
           --scale <n>         设备倍率，默认 1；输出像素 = 逻辑尺寸 × n\n\
           --background <色>   背景：#RRGGBB、#RRGGBBAA、checker 或 none，默认透明\n\
           --clip <x,y,w,h>    输出像素坐标里裁剪；不改变渲染，只裁最终画布\n\
           --max-pixels <n>    输出像素上限，默认 {MAX_PIXELS}\n\
           --json              成功时向 stdout 打一行 JSON 事实\n\
           --version           打印版本\n\
         \n\
         子命令：{TOOL} compare <a.png> <b.png> [--out diff.png] [--json]\n\
                 {TOOL} audit <file.png> [--json]\n"
    )
}

fn fail(message: impl AsRef<str>) -> ExitCode {
    eprintln!("{TOOL}: {}", message.as_ref());
    ExitCode::from(1)
}

fn parse_u32(value: &str, name: &str) -> Result<u32, String> {
    value
        .parse::<u32>()
        .map_err(|_| format!("{name} 要是正整数：{value}"))
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args {
        scale: 1.0,
        ..Args::default()
    };
    let mut rest = Vec::new();
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut index = 0;
    while index < argv.len() {
        let item = argv[index].as_str();
        let mut value = || -> Result<String, String> {
            index += 1;
            argv.get(index)
                .cloned()
                .ok_or_else(|| format!("{item} 缺少值"))
        };
        match item {
            "--width" => args.width = Some(parse_u32(&value()?, "--width")?),
            "--height" => args.height = Some(parse_u32(&value()?, "--height")?),
            "--scale" => {
                let raw = value()?;
                let parsed = raw
                    .parse::<f32>()
                    .map_err(|_| format!("--scale 要是数字：{raw}"))?;
                if !(0.1..=10.0).contains(&parsed) {
                    return Err("--scale 要在 0.1 到 10 之间".to_string());
                }
                args.scale = parsed;
            }
            "--background" => args.background = Some(value()?),
            "--clip" => {
                let raw = value()?;
                let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
                if parts.len() != 4 {
                    return Err("--clip 要写成 x,y,w,h".to_string());
                }
                let x = parts[0].parse::<i32>().map_err(|_| "--clip 的 x 要是整数")?;
                let y = parts[1].parse::<i32>().map_err(|_| "--clip 的 y 要是整数")?;
                let w = parts[2].parse::<u32>().map_err(|_| "--clip 的 w 要是正整数")?;
                let h = parts[3].parse::<u32>().map_err(|_| "--clip 的 h 要是正整数")?;
                if w == 0 || h == 0 {
                    return Err("--clip 的宽高要大于 0".to_string());
                }
                args.clip = Some((x, y, w, h));
            }
            "--max-pixels" => {
                let raw = value()?;
                let parsed = raw
                    .parse::<u64>()
                    .map_err(|_| format!("--max-pixels 要是正整数：{raw}"))?;
                args.max_pixels = Some(parsed);
            }
            "--json" => args.json = true,
            "--version" => {
                println!("{TOOL} {} (resvg {RESVG_VERSION})", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            "-h" | "--help" => {
                print!("{}", usage());
                std::process::exit(0);
            }
            other if other.starts_with('-') => return Err(format!("不认识的选项：{other}")),
            other => rest.push(PathBuf::from(other)),
        }
        index += 1;
    }
    if rest.len() != 2 {
        return Err("要两个位置参数：输入 SVG、输出 PNG".to_string());
    }
    args.input = Some(rest.remove(0));
    args.output = Some(rest.remove(0));
    Ok(args)
}

fn parse_color(value: &str) -> Result<Option<tiny_skia::Color>, String> {
    let raw = value.trim();
    if raw.eq_ignore_ascii_case("none") || raw.eq_ignore_ascii_case("transparent") {
        return Ok(None);
    }
    let hex = raw.strip_prefix('#').unwrap_or(raw);
    let parse = |text: &str| u8::from_str_radix(text, 16).map_err(|_| format!("背景颜色不对：{value}"));
    let (r, g, b, a) = match hex.len() {
        6 => (parse(&hex[0..2])?, parse(&hex[2..4])?, parse(&hex[4..6])?, 255),
        8 => (parse(&hex[0..2])?, parse(&hex[2..4])?, parse(&hex[4..6])?, parse(&hex[6..8])?),
        _ => return Err(format!("背景颜色要 #RRGGBB、#RRGGBBAA 或 checker：{value}")),
    };
    Ok(Some(tiny_skia::Color::from_rgba8(r, g, b, a)))
}

enum Background {
    Color(tiny_skia::Color),
    Checker,
}

fn parse_background(value: &str) -> Result<Option<Background>, String> {
    if value.trim().eq_ignore_ascii_case("checker") || value.trim().eq_ignore_ascii_case("checkerboard") {
        return Ok(Some(Background::Checker));
    }
    Ok(parse_color(value)?.map(Background::Color))
}

// 透明设计稿的预览需要一块可读的底：棋盘格是设计工具的通用语言，
// 也让空白/透明不会被误判成“图没出来”。
fn fill_checker(pixmap: &mut tiny_skia::Pixmap) {
    const CELL: u32 = 12;
    let (width, height) = (pixmap.width(), pixmap.height());
    let light = [244u8, 244, 244, 255];
    let dark = [216u8, 216, 216, 255];
    let data = pixmap.data_mut();
    for y in 0..height {
        for x in 0..width {
            let color = if ((x / CELL) + (y / CELL)) % 2 == 0 { light } else { dark };
            let at = ((y * width + x) * 4) as usize;
            data[at..at + 4].copy_from_slice(&color);
        }
    }
}


fn compare_main(argv: &[String]) -> ExitCode {
    let mut files = Vec::new();
    let mut out: Option<PathBuf> = None;
    let mut threshold: u8 = 0;
    let mut json = false;
    let mut index = 0;
    while index < argv.len() {
        let item = argv[index].as_str();
        let mut value = || -> Result<String, String> {
            index += 1;
            argv.get(index)
                .cloned()
                .ok_or_else(|| format!("{item} 缺少值"))
        };
        match item {
            "--out" => out = Some(PathBuf::from(value().unwrap_or_default())),
            "--threshold" => {
                let raw = value().unwrap_or_default();
                threshold = raw
                    .parse::<u8>()
                    .map_err(|_| format!("--threshold 要是 0–255：{raw}"))
                    .unwrap_or(0);
            }
            "--json" => json = true,
            "-h" | "--help" => {
                print!("用法：{TOOL} compare <a.png> <b.png> [--out diff.png] [--threshold 0-255] [--json]\n");
                return ExitCode::SUCCESS;
            }
            other if other.starts_with('-') => return fail(format!("不认识的选项：{other}")),
            other => files.push(PathBuf::from(other)),
        }
        index += 1;
    }
    if files.len() != 2 {
        return fail("compare 要两张 PNG：lodge-render compare a.png b.png");
    }
    let load = |path: &PathBuf| -> Result<tiny_skia::Pixmap, String> {
        let bytes = std::fs::read(path).map_err(|error| format!("读不到 {}：{error}", path.display()))?;
        tiny_skia::Pixmap::decode_png(&bytes).map_err(|error| format!("解不开 {}：{error}", path.display()))
    };
    let a = match load(&files[0]) { Ok(a) => a, Err(reason) => return fail(reason) };
    let b = match load(&files[1]) { Ok(b) => b, Err(reason) => return fail(reason) };
    if a.width() != b.width() || a.height() != b.height() {
        return fail(format!(
            "两张图尺寸不同：{}×{} 对 {}×{}",
            a.width(), a.height(), b.width(), b.height()
        ));
    }
    let (width, height) = (a.width(), a.height());
    let total = width as u64 * height as u64;
    let mut changed = 0u64;
    let mut max_delta = 0u8;
    let mut sum_delta = 0u64;
    let mut diff = match tiny_skia::Pixmap::new(width, height) {
        Some(diff) => diff,
        None => return fail("差异画布建不起来"),
    };
    diff.fill(tiny_skia::Color::from_rgba8(255, 255, 255, 255));
    for (index, (left, right)) in a.pixels().iter().zip(b.pixels()).enumerate() {
        let left = left.demultiply();
        let right = right.demultiply();
        let deltas = [
            left.red().abs_diff(right.red()),
            left.green().abs_diff(right.green()),
            left.blue().abs_diff(right.blue()),
            left.alpha().abs_diff(right.alpha()),
        ];
        let delta = *deltas.iter().max().unwrap_or(&0);
        max_delta = max_delta.max(delta);
        sum_delta += deltas.iter().map(|value| *value as u64).sum::<u64>();
        if delta > threshold {
            changed += 1;
            let at = index * 4;
            diff.data_mut()[at] = 255;
            diff.data_mut()[at + 1] = 0;
            diff.data_mut()[at + 2] = 0;
            diff.data_mut()[at + 3] = 255;
        }
    }
    let ratio = if total == 0 { 0.0 } else { changed as f64 / total as f64 };
    let mean_delta = if total == 0 { 0.0 } else { sum_delta as f64 / (total as f64 * 4.0) };
    let mut facts = serde_json::json!({
        "ok": true,
        "width": width,
        "height": height,
        "total": total,
        "changed": changed,
        "ratio": ratio,
        "maxDelta": max_delta,
        "meanDelta": mean_delta,
        "threshold": threshold,
        "a": files[0].display().to_string(),
        "b": files[1].display().to_string(),
    });
    if let Some(path) = out {
        let png = match diff.encode_png() {
            Ok(bytes) => bytes,
            Err(error) => return fail(format!("差异图编码失败：{error}")),
        };
        if let Some(parent) = path.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                return fail(format!("输出目录建不起来：{}（{error}）", parent.display()));
            }
        }
        if let Err(error) = std::fs::write(&path, &png) {
            return fail(format!("写不了差异图：{}（{error}）", path.display()));
        }
        let digest = Sha256::digest(&png);
        facts["out"] = serde_json::Value::String(path.display().to_string());
        facts["sha256"] = serde_json::Value::String(format!("{digest:x}"));
    }
    if json {
        println!("{facts}");
    } else {
        println!(
            "changed {changed}/{total} ({:.4}%) maxDelta={max_delta} meanDelta={mean_delta:.3}",
            ratio * 100.0
        );
    }
    ExitCode::SUCCESS
}

fn audit_main(argv: &[String]) -> ExitCode {
    let mut file: Option<PathBuf> = None;
    let mut json = false;
    for item in argv {
        match item.as_str() {
            "--json" => json = true,
            "-h" | "--help" => {
                print!("用法：{TOOL} audit <file.png> [--json]\n");
                return ExitCode::SUCCESS;
            }
            other if other.starts_with('-') => return fail(format!("不认识的选项：{other}")),
            other => {
                if file.is_some() {
                    return fail("audit 只要一张 PNG");
                }
                file = Some(PathBuf::from(other));
            }
        }
    }
    let Some(file) = file else {
        return fail("audit 要一张 PNG：lodge-render audit out.png");
    };
    let facts = match audit::audit_file(&file) {
        Ok(facts) => facts,
        Err(reason) => return fail(reason),
    };
    if json {
        println!("{facts}");
    } else {
        println!(
            "{} {}×{} colors={} contrast={} blank={}",
            file.display(),
            facts["width"],
            facts["height"],
            facts["colors"],
            facts["contrast"],
            facts["blank"]
        );
    }
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if argv.first().map(String::as_str) == Some("compare") {
        return compare_main(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("audit") {
        return audit_main(&argv[1..]);
    }
    let args = match parse_args() {
        Ok(args) => args,
        Err(reason) => {
            eprintln!("{reason}\n\n{}", usage());
            return ExitCode::from(2);
        }
    };
    let input = args.input.expect("input");
    let output = args.output.expect("output");
    let background = match args.background.as_deref() {
        Some(value) => match parse_background(value) {
            Ok(background) => background,
            Err(reason) => return fail(reason),
        },
        None => None,
    };
    let meta = match std::fs::metadata(&input) {
        Ok(meta) => meta,
        Err(error) => return fail(format!("读不到输入：{}（{error}）", input.display())),
    };
    if !meta.is_file() {
        return fail(format!("输入不是一个文件：{}", input.display()));
    }
    if meta.len() > MAX_SVG_BYTES {
        return fail(format!(
            "输入超过 {} MB，不渲染：{}",
            MAX_SVG_BYTES / (1024 * 1024),
            input.display()
        ));
    }
    let bytes = match std::fs::read(&input) {
        Ok(bytes) => bytes,
        Err(error) => return fail(format!("读不到输入：{}（{error}）", input.display())),
    };
    let mut options = usvg::Options::default();
    options.resources_dir = input.parent().map(Path::to_path_buf);
    options.fontdb_mut().load_system_fonts();
    let tree = match usvg::Tree::from_data(&bytes, &options) {
        Ok(tree) => tree,
        Err(error) => return fail(format!("SVG 解析不了：{error}")),
    };
    let intrinsic = tree.size();
    let svg_width = intrinsic.width();
    let svg_height = intrinsic.height();
    if !(svg_width > 0.0 && svg_height > 0.0) {
        return fail("SVG 的尺寸是 0，渲染不出内容");
    }
    // 逻辑画布：显式宽高时按比例适配，只给一边时另一边跟着算；都没给就用原尺寸。
    let (logical_w, logical_h, fit) = match (args.width, args.height) {
        (Some(width), Some(height)) => {
            let fit = (width as f32 / svg_width).min(height as f32 / svg_height);
            (width as f32, height as f32, fit)
        }
        (Some(width), None) => {
            let fit = width as f32 / svg_width;
            (width as f32, svg_height * fit, fit)
        }
        (None, Some(height)) => {
            let fit = height as f32 / svg_height;
            (svg_width * fit, height as f32, fit)
        }
        (None, None) => (svg_width, svg_height, 1.0),
    };
    let scale = fit * args.scale;
    let canvas_w = (logical_w * args.scale).round().max(1.0);
    let canvas_h = (logical_h * args.scale).round().max(1.0);
    if canvas_w > MAX_SIDE as f32 || canvas_h > MAX_SIDE as f32 {
        return fail(format!("输出太大：{canvas_w}×{canvas_h}，单边上限 {MAX_SIDE}"));
    }
    let limit = args.max_pixels.unwrap_or(MAX_PIXELS).min(MAX_PIXELS);
    let pixels = canvas_w as u64 * canvas_h as u64;
    if pixels > limit {
        return fail(format!("输出太大：{canvas_w}×{canvas_h}，像素上限 {limit}"));
    }
    let (canvas_w, canvas_h) = (canvas_w as u32, canvas_h as u32);
    let Some(mut pixmap) = tiny_skia::Pixmap::new(canvas_w, canvas_h) else {
        return fail("画布建不起来");
    };
    match background {
        Some(Background::Color(color)) => pixmap.fill(color),
        Some(Background::Checker) => fill_checker(&mut pixmap),
        None => {}
    }
    // 内容在逻辑画布居中（SVG 默认的 xMidYMid meet），再整体乘设备倍率。
    let tx = (logical_w - svg_width * fit) / 2.0;
    let ty = (logical_h - svg_height * fit) / 2.0;
    let transform = tiny_skia::Transform::from_scale(scale, scale).post_translate(tx * args.scale, ty * args.scale);
    resvg::render(&tree, transform, &mut pixmap.as_mut());
    let pixmap = match args.clip {
        None => pixmap,
        Some((x, y, width, height)) => {
            let x = x.max(0) as u32;
            let y = y.max(0) as u32;
            let width = width.min(canvas_w.saturating_sub(x));
            let height = height.min(canvas_h.saturating_sub(y));
            if width == 0 || height == 0 {
                return fail(format!("裁剪区域在画布外：{x},{y},{width},{height}（画布 {canvas_w}×{canvas_h}）"));
            }
            match pixmap.clone_rect(tiny_skia::IntRect::from_xywh(x as i32, y as i32, width, height).unwrap()) {
                Some(cropped) => cropped,
                None => return fail("裁剪失败"),
            }
        }
    };
    let png = match pixmap.encode_png() {
        Ok(bytes) => bytes,
        Err(error) => return fail(format!("PNG 编码失败：{error}")),
    };
    if let Some(parent) = output.parent() {
        if let Err(error) = std::fs::create_dir_all(parent) {
            return fail(format!("输出目录建不起来：{}（{error}）", parent.display()));
        }
    }
    if let Err(error) = std::fs::write(&output, &png) {
        return fail(format!("写不了输出：{}（{error}）", output.display()));
    }
    let digest = Sha256::digest(&png);
    let facts = serde_json::json!({
        "ok": true,
        "out": output.display().to_string(),
        "format": "png",
        "width": pixmap.width(),
        "height": pixmap.height(),
        "scale": args.scale,
        "bytes": png.len(),
        "sha256": format!("{digest:x}"),
        "renderer": format!("resvg {RESVG_VERSION}"),
        "background": args.background,
        "svg": { "width": svg_width, "height": svg_height },
        "fonts": fonts::fingerprint(&options.fontdb),
    });
    if args.json {
        println!("{facts}");
    } else {
        println!(
            "{} {}×{} ({} bytes) sha256={}",
            output.display(),
            pixmap.width(),
            pixmap.height(),
            png.len(),
            &format!("{digest:x}")[..12]
        );
    }
    ExitCode::SUCCESS
}
