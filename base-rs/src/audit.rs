//! 图片审计：只读 PNG，交回客观数字（尺寸、颜色数、明暗对比、是否接近空白）。
//! 基座拥有渲染和像素事实；这里不写产品文案，只给数字。

use std::path::Path;

use resvg::tiny_skia;

const MAX_AUDIT_BYTES: u64 = 64 * 1024 * 1024;

pub fn audit_pixmap(pixmap: &tiny_skia::Pixmap) -> serde_json::Value {
    let (width, height) = (pixmap.width(), pixmap.height());
    let step = ((width as f64 * height as f64 / 4000.0).sqrt().floor() as u32).max(1);
    let mut colors = std::collections::HashSet::new();
    let mut lums = Vec::new();
    let mut y = 0u32;
    while y < height {
        let mut x = 0u32;
        while x < width {
            let pixel = pixmap.pixels()[(y * width + x) as usize].demultiply();
            let (r, g, b) = (pixel.red(), pixel.green(), pixel.blue());
            colors.insert(((r >> 4) as u16) << 8 | ((g >> 4) as u16) << 4 | (b >> 4) as u16);
            lums.push(0.2126 * r as f64 + 0.7152 * g as f64 + 0.0722 * b as f64);
            x += step;
        }
        y += step;
    }
    lums.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let low = *lums.first().unwrap_or(&0.0);
    let high = *lums.last().unwrap_or(&0.0);
    let mean = if lums.is_empty() { 0.0 } else { lums.iter().sum::<f64>() / lums.len() as f64 };
    let variance = if lums.is_empty() {
        0.0
    } else {
        lums.iter().map(|value| (*value - mean).powi(2)).sum::<f64>() / lums.len() as f64
    };
    let blank = variance.sqrt() < 1.5 || colors.len() < 2;
    serde_json::json!({
        "ok": true,
        "width": width,
        "height": height,
        "colors": colors.len(),
        "contrast": (high - low).round() as u32,
        "blank": blank,
    })
}

pub fn audit_file(path: &Path) -> Result<serde_json::Value, String> {
    let meta = std::fs::metadata(path).map_err(|error| format!("读不到 {}：{error}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("不是一个文件：{}", path.display()));
    }
    if meta.len() > MAX_AUDIT_BYTES {
        return Err(format!("图片超过 {} MB，不审计", MAX_AUDIT_BYTES / (1024 * 1024)));
    }
    let bytes = std::fs::read(path).map_err(|error| format!("读不到 {}：{error}", path.display()))?;
    let pixmap = tiny_skia::Pixmap::decode_png(&bytes)
        .map_err(|error| format!("解不开 {}：{error}", path.display()))?;
    Ok(audit_pixmap(&pixmap))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_reports_a_blank_canvas() {
        let mut pixmap = tiny_skia::Pixmap::new(10, 10).expect("pixmap");
        pixmap.fill(tiny_skia::Color::from_rgba8(255, 255, 255, 255));
        let facts = audit_pixmap(&pixmap);
        assert_eq!(facts["width"].as_u64(), Some(10));
        assert_eq!(facts["height"].as_u64(), Some(10));
        assert_eq!(facts["colors"].as_u64(), Some(1));
        assert_eq!(facts["contrast"].as_u64(), Some(0));
        assert_eq!(facts["blank"].as_bool(), Some(true));
    }

    #[test]
    fn audit_counts_contrast_and_colors() {
        let mut pixmap = tiny_skia::Pixmap::new(10, 10).expect("pixmap");
        let width = pixmap.width();
        for y in 0..pixmap.height() {
            for x in 0..width {
                let value = if (x + y) % 2 == 0 { 0u8 } else { 255u8 };
                let at = ((y * width + x) * 4) as usize;
                pixmap.data_mut()[at..at + 4].copy_from_slice(&[value, value, value, 255]);
            }
        }
        let facts = audit_pixmap(&pixmap);
        assert!(facts["colors"].as_u64().unwrap_or(0) >= 2);
        assert_eq!(facts["contrast"].as_u64(), Some(255));
        assert_eq!(facts["blank"].as_bool(), Some(false));
    }
}
