//! 输入组：把附件库里的字节物化到引擎可读的只读根。
//!
//! 基座只认「组 + 文件」：组是产品给的不透明 id，文件来自基座自己的附件库。
//! 这里不认房间、消息或角色，也不把整个附件库挂给引擎。

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::store::{valid_attachment_name, Store};

/// 一次回合最多带 8 组输入；和产品侧的上限对齐。
pub const MAX_GROUPS: usize = 8;
/// 一组最多 10 个文件；和产品侧一条消息的附件上限对齐。
pub const MAX_FILES: usize = 10;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InputFile {
    pub group: String,
    pub name: String,
    pub mime: String,
    pub path: PathBuf,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug)]
pub enum InputError {
    BadRequest(String),
    NotFound(String),
    Conflict(String),
    Internal(String),
}

#[derive(serde::Deserialize)]
pub struct MaterializeFile {
    pub name: String,
    #[serde(default)]
    pub mime: String,
}

fn valid_group_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
}

fn root_of(dir: &Path, group_id: &str) -> PathBuf {
    dir.join("inputs").join(group_id)
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn write_read_only(path: &Path, bytes: &[u8]) -> Result<(), InputError> {
    let parent = path
        .parent()
        .ok_or_else(|| InputError::Internal("输入文件没有父目录".to_string()))?;
    std::fs::create_dir_all(parent)
        .map_err(|error| InputError::Internal(format!("输入目录建不起来：{error}")))?;
    let temp = parent.join(format!(".{}.{}.tmp", path.file_name().and_then(|name| name.to_str()).unwrap_or("input"), uuid::Uuid::new_v4()));
    std::fs::write(&temp, bytes)
        .map_err(|error| InputError::Internal(format!("输入文件写不出来：{error}")))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o444))
            .map_err(|error| InputError::Internal(format!("输入文件权限设不了：{error}")))?;
    }
    std::fs::rename(&temp, path)
        .map_err(|error| InputError::Internal(format!("输入文件放不进去：{error}")))?;
    #[cfg(windows)]
    {
        let mut permissions = std::fs::metadata(path)
            .map_err(|error| InputError::Internal(format!("输入文件读不到：{error}")))?
            .permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(path, permissions)
            .map_err(|error| InputError::Internal(format!("输入文件权限设不了：{error}")))?;
    }
    Ok(())
}

/// 物化一组输入：附件库里按 name 找字节，写到基座自己的只读根。
/// 同一个组重复调用返回同一份；内容变了就拒绝，不让旧提示词和新文件对不上。
pub fn materialize(
    store: &Store,
    group_id: &str,
    files: &[MaterializeFile],
) -> Result<Value, InputError> {
    if !valid_group_id(group_id) {
        return Err(InputError::BadRequest("输入组 id 不合法".to_string()));
    }
    if files.is_empty() {
        return Err(InputError::BadRequest("输入组里没有文件".to_string()));
    }
    if files.len() > MAX_FILES {
        return Err(InputError::BadRequest(format!("一组最多 {MAX_FILES} 个文件")));
    }
    let root = root_of(store.dir(), group_id);
    std::fs::create_dir_all(&root)
        .map_err(|error| InputError::Internal(format!("输入目录建不起来：{error}")))?;
    let mut seen = HashSet::new();
    let mut saved = Vec::new();
    for file in files {
        if !valid_attachment_name(&file.name) {
            return Err(InputError::BadRequest("附件名不合法".to_string()));
        }
        if !seen.insert(file.name.clone()) {
            return Err(InputError::BadRequest("同一组里有重复附件".to_string()));
        }
        let Some((mime, _original, _bytes)) = store
            .attachment(&file.name)
            .map_err(InputError::Internal)?
        else {
            return Err(InputError::NotFound("附件不在这里；先在对话里重新发一次".to_string()));
        };
        // 产品声明的类型必须和附件库一致；类型只认登记的那一份，不靠提示词猜。
        let requested_mime = file.mime.trim().to_ascii_lowercase();
        if !requested_mime.is_empty() && requested_mime != mime.to_ascii_lowercase() {
            return Err(InputError::BadRequest("附件类型和登记的不一样".to_string()));
        }
        let source = store.dir().join("attachments").join(&file.name);
        let bytes = std::fs::read(&source)
            .map_err(|_| InputError::NotFound("附件不在这里；先在对话里重新发一次".to_string()))?;
        let sha256 = sha256_hex(&bytes);
        let path = root.join(&file.name);
        let existing = store
            .input(group_id, &file.name)
            .map_err(InputError::Internal)?;
        if let Some(row) = existing {
            if row.sha256 != sha256 {
                return Err(InputError::Conflict(
                    "这个输入已经变了；发一条新消息，不要复用旧组".to_string(),
                ));
            }
            if !path.is_file() {
                write_read_only(&path, &bytes)?;
            }
        } else {
            write_read_only(&path, &bytes)?;
            store
                .save_input(group_id, &file.name, &mime, &sha256, bytes.len() as i64)
                .map_err(InputError::Internal)?;
        }
        let kind = if mime.starts_with("image/") { "image" } else { "file" };
        saved.push(json!({
            "name": file.name,
            "path": path.display().to_string(),
            "mime": mime,
            "kind": kind,
            "bytes": bytes.len(),
            "sha256": sha256,
        }));
    }
    Ok(json!({
        "groupId": group_id,
        "root": root.display().to_string(),
        "files": saved,
    }))
}

/// 回合开始时把组解析成具体文件；组或文件不在了就拒绝这一回合。
pub fn files_for_groups(store: &Store, groups: &[String]) -> Result<Vec<InputFile>, String> {
    let mut unique = Vec::new();
    for group in groups {
        if !valid_group_id(group) {
            return Err("输入组 id 不合法".to_string());
        }
        if !unique.iter().any(|item| item == group) {
            unique.push(group.clone());
        }
    }
    if unique.len() > MAX_GROUPS {
        return Err(format!("一次最多带 {MAX_GROUPS} 组输入"));
    }
    let mut files = Vec::new();
    for group in unique {
        let rows = store.input_group(&group)?;
        if rows.is_empty() {
            return Err("附件不在这里；先在对话里重新发一次".to_string());
        }
        let root = root_of(store.dir(), &group);
        for row in rows {
            let path = root.join(&row.name);
            if !path.is_file() {
                return Err("附件不在这里；先在对话里重新发一次".to_string());
            }
            files.push(InputFile {
                group: group.clone(),
                name: row.name,
                mime: row.mime,
                path,
                sha256: row.sha256,
                bytes: row.bytes.max(0) as u64,
            });
        }
    }
    Ok(files)
}

pub fn roots_of(files: &[InputFile]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = files
        .iter()
        .filter_map(|file| file.path.parent().map(Path::to_path_buf))
        .collect();
    roots.sort();
    roots.dedup();
    roots
}

/// 删除一组输入：附件被删、房间被删时调用；幂等。
pub fn delete(store: &Store, group_id: &str) -> Result<Value, InputError> {
    if !valid_group_id(group_id) {
        return Err(InputError::BadRequest("输入组 id 不合法".to_string()));
    }
    let removed = store
        .delete_input_group(group_id)
        .map_err(InputError::Internal)?;
    let root = root_of(store.dir(), group_id);
    if root.is_dir() {
        std::fs::remove_dir_all(&root)
            .map_err(|error| InputError::Internal(format!("输入目录删不掉：{error}")))?;
    }
    Ok(json!({ "ok": true, "removed": removed }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    fn store() -> Store {
        let path = std::env::temp_dir().join(format!("lodge-inputs-{}.db", uuid::Uuid::new_v4()));
        Store::open(&path).expect("store")
    }

    fn attachment(store: &Store, name: &str, mime: &str, bytes: &[u8]) {
        let dir = store.dir().join("attachments");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(name), bytes).unwrap();
        store.save_attachment(name, mime, name, bytes.len() as i64).unwrap();
    }

    #[test]
    fn materializes_idempotently_and_keeps_the_hash() {
        let store = store();
        let name = format!("{}.png", uuid::Uuid::new_v4());
        attachment(&store, &name, "image/png", b"image-bytes");
        let files = vec![MaterializeFile { name: name.clone(), mime: "image/png".into() }];
        let first = materialize(&store, "group-1", &files).unwrap();
        let second = materialize(&store, "group-1", &files).unwrap();
        assert_eq!(first["files"][0]["path"], second["files"][0]["path"]);
        assert_eq!(first["files"][0]["sha256"], second["files"][0]["sha256"]);
        let path = PathBuf::from(first["files"][0]["path"].as_str().unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"image-bytes");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o444);
        }
    }

    #[test]
    fn refuses_a_reused_group_with_different_bytes() {
        let store = store();
        let name = format!("{}.png", uuid::Uuid::new_v4());
        attachment(&store, &name, "image/png", b"one");
        let files = vec![MaterializeFile { name: name.clone(), mime: "image/png".into() }];
        materialize(&store, "group-1", &files).unwrap();
        attachment(&store, &name, "image/png", b"two");
        let error = materialize(&store, "group-1", &files).unwrap_err();
        assert!(matches!(error, InputError::Conflict(_)));
    }

    #[test]
    fn refuses_a_declared_mime_that_does_not_match_the_store() {
        let store = store();
        let name = format!("{}.png", uuid::Uuid::new_v4());
        attachment(&store, &name, "image/png", b"png");
        let error = materialize(
            &store,
            "group-1",
            &[MaterializeFile { name, mime: "text/plain".into() }],
        )
        .unwrap_err();
        assert!(matches!(error, InputError::BadRequest(_)));
    }

    #[test]
    fn refuses_path_traversal_in_names_and_groups() {
        let store = store();
        let error = materialize(
            &store,
            "../group",
            &[MaterializeFile { name: "safe.png".into(), mime: "image/png".into() }],
        )
        .unwrap_err();
        assert!(matches!(error, InputError::BadRequest(_)));
        let error = materialize(
            &store,
            "group-1",
            &[MaterializeFile { name: "../safe.png".into(), mime: "image/png".into() }],
        )
        .unwrap_err();
        assert!(matches!(error, InputError::BadRequest(_)));
    }

    #[test]
    fn resolves_groups_to_files_and_deletes_them() {
        let store = store();
        let name = format!("{}.png", uuid::Uuid::new_v4());
        attachment(&store, &name, "image/png", b"bytes");
        let files = vec![MaterializeFile { name: name.clone(), mime: "image/png".into() }];
        materialize(&store, "group-1", &files).unwrap();
        let resolved = files_for_groups(&store, &["group-1".to_string()]).unwrap();
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].name, name);
        let roots = roots_of(&resolved);
        assert_eq!(roots.len(), 1);
        delete(&store, "group-1").unwrap();
        assert!(files_for_groups(&store, &["group-1".to_string()]).is_err());
    }
}
