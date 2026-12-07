//! 字体环境指纹：SVG 渲染和 HTML 截图报同一份算法，证明“这台机器当时有哪些字体”。
//! 它回答的是运行环境，不是页面实际用了哪一款；页面级字体仍由渲染器/浏览器决定。
use std::sync::OnceLock;

use resvg::usvg;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub fn fingerprint(fontdb: &usvg::fontdb::Database) -> Value {
    let mut families: Vec<String> = fontdb
        .faces()
        .filter_map(|face| face.families.first().map(|(name, _)| name.clone()))
        .collect();
    families.sort();
    families.dedup();
    let joined = families.join("\n");
    let digest = Sha256::digest(joined.as_bytes());
    json!({
        "faces": fontdb.len(),
        "families": families.len(),
        "sha256": format!("{digest:x}"),
    })
}

// 系统字体加载一次就够：同一进程里每张截图都付一次扫描代价没有意义。
pub fn system_fingerprint() -> Value {
    static CACHE: OnceLock<Value> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let mut db = usvg::fontdb::Database::new();
            db.load_system_fonts();
            fingerprint(&db)
        })
        .clone()
}
