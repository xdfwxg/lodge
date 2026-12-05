//! SQLite 持久化：bot、群、事件、回合、用量、卡、租约。
//! 基座只存执行状态；房间、阶段、证据不在这个库里。

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;


/// 写失败必须能被调用方看见；读失败按空结果处理，写失败向上抛。
pub type StoreResult<T> = Result<T, String>;

fn db<T>(result: rusqlite::Result<T>) -> StoreResult<T> {
    result.map_err(|error| error.to_string())
}

/// 只认基座生成的 uuid 文件名；路径分隔符和 `..` 进不来。
/// 名字规则属于附件存储，HTTP 和输入组都只调用这一份。
pub(crate) fn valid_attachment_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    if ext.is_empty() || ext.len() > 10 || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return false;
    }
    match uuid::Uuid::parse_str(stem) {
        Ok(id) => id.get_version_num() == 4,
        Err(_) => false,
    }
}

pub struct Store {
    conn: Mutex<Connection>,
    /// 附件和文件的落盘目录：跟数据库放在一起，换库就换目录。
    dir: std::path::PathBuf,
    /// 事件落库失败过；/api/health 会报告 degraded，不假装一切正常。
    degraded: std::sync::atomic::AtomicBool,
}

/// 一次投递的受理收据：send_id 是房间给的幂等键，重复投递返回同一份 Started。
#[derive(Clone, Debug)]
pub struct SendReceipt {
    pub thread_id: String,
    pub message_id: String,
    pub status: String,
}

#[derive(Clone, Debug)]
pub struct RunningTurn {
    pub thread_id: String,
    pub bot_id: String,
    pub turn_id: String,
}

/// 一个线程上一个成员留下的引擎会话：句柄、上下文水位，以及它属于哪一次活。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionRow {
    pub thread_id: String,
    pub bot_id: String,
    pub driver: String,
    pub session_id: String,
    pub watermark: String,
    pub scope: String,
    pub fingerprint: String,
    pub work_dir: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InputRow {
    pub name: String,
    pub mime: String,
    pub sha256: String,
    pub bytes: i64,
}

#[derive(Clone, Debug)]
pub struct CardRow {
    pub request_id: String,
    pub thread_id: String,
    pub bot_id: String,
    pub turn_id: String,
    pub tool: String,
    pub lease_id: Option<String>,
    pub payload: Value,
}

impl Store {
    /// 连接锁只防并发写；持锁线程 panic 过也继续用同一份连接，不把整个基座拖死。
    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        // 另一个进程（只读排查、第二个实例）短暂占锁时等一会儿，不把一次请求变成 500。
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(
            r#"
            -- 旧数据直接清掉：这些表已经没有读写，不留兼容 shim。
            DROP TABLE IF EXISTS usage;
            DROP TABLE IF EXISTS meta;
            DROP TABLE IF EXISTS leases;
            CREATE TABLE IF NOT EXISTS bots (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS groups (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                seq INTEGER NOT NULL UNIQUE,
                at INTEGER NOT NULL,
                kind TEXT NOT NULL,
                payload TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS events_thread ON events(thread_id, seq);
            -- 删入口时要问“还有没有别的 bot/群引用这条线程”，两个索引让这次级联查找走索引。
            CREATE INDEX IF NOT EXISTS bots_thread ON bots(thread_id);
            CREATE INDEX IF NOT EXISTS groups_thread ON groups(thread_id);
            CREATE TABLE IF NOT EXISTS turns (
                thread_id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                turn_id TEXT NOT NULL,
                state TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            -- 房间给的 sendId 是投递的幂等键：同一 group 同一 sendId 只起一个回合。
            CREATE TABLE IF NOT EXISTS send_receipts (
                group_id TEXT NOT NULL,
                send_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                turn_id TEXT NOT NULL,
                status TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (group_id, send_id)
            );
            CREATE TABLE IF NOT EXISTS cards (
                request_id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                bot_id TEXT NOT NULL,
                turn_id TEXT NOT NULL,
                tool TEXT NOT NULL,
                lease_id TEXT,
                payload TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS skills (
                name TEXT PRIMARY KEY,
                text TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 0,
                at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS bot_skills (
                bot_id TEXT NOT NULL,
                name TEXT NOT NULL,
                PRIMARY KEY (bot_id, name)
            );
            CREATE TABLE IF NOT EXISTS attachments (
                name TEXT PRIMARY KEY,
                mime TEXT NOT NULL,
                original TEXT NOT NULL,
                bytes INTEGER NOT NULL,
                at INTEGER NOT NULL
            );
            -- 输入组：附件库里的字节物化到只读根之后的索引。组是产品给的不透明 id；
            -- 同一组同名文件只留一条，sha256 是幂等与冲突判断的唯一事实。
            CREATE TABLE IF NOT EXISTS inputs (
                group_id TEXT NOT NULL,
                name TEXT NOT NULL,
                mime TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                bytes INTEGER NOT NULL,
                at INTEGER NOT NULL,
                PRIMARY KEY (group_id, name)
            );
            CREATE INDEX IF NOT EXISTS inputs_group ON inputs(group_id);
            CREATE TABLE IF NOT EXISTS mcp_servers (
                name TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                at INTEGER NOT NULL
            );
            -- 引擎探针的结果：按二进制指纹落盘。列表只读它，不为了填表去执行程序。
            CREATE TABLE IF NOT EXISTS engine_facts (
                kind TEXT PRIMARY KEY,
                fingerprint TEXT NOT NULL,
                payload TEXT NOT NULL,
                at INTEGER NOT NULL
            );
            -- 线程 × 成员 × 驱动的会话句柄：下一个回合接着上一回合说，而不是从零重来。
            -- 线程在基座里可能是群里共用的，所以必须带上成员：两个人在同一个线程里
            -- 不能接着对方的话说。watermark 是提示词里最后带上的那条消息 id。
            -- scope 是产品给的不透明范围（工作室一轮、聊天室一轮讨论）；指纹只收
            -- 稳定事实，工作目录不同也不能续。
            CREATE TABLE IF NOT EXISTS sessions (
                thread_id TEXT NOT NULL,
                bot_id TEXT NOT NULL,
                driver TEXT NOT NULL,
                session_id TEXT NOT NULL,
                watermark TEXT NOT NULL DEFAULT '',
                scope TEXT NOT NULL DEFAULT '',
                fingerprint TEXT NOT NULL DEFAULT '',
                work_dir TEXT NOT NULL DEFAULT '',
                at INTEGER NOT NULL,
                PRIMARY KEY (thread_id, bot_id, driver)
            );
            "#,
        )?;
        // 旧库补列：只加列，不改已有行；第一次续跑时按新事实自然失效。
        for column in [
            "ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE sessions ADD COLUMN fingerprint TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE sessions ADD COLUMN work_dir TEXT NOT NULL DEFAULT ''",
        ] {
            let _ = conn.execute(column, []);
        }
        // 启动时清一次孤儿线程：这一版之前删 bot/群不级联，旧库会留下整条线程的历史。
        // 之后每次删除都当场级联；真的删掉了才 VACUUM，把空页还给磁盘。
        let swept: i64 = ["events", "turns", "cards", "sessions"]
            .into_iter()
            .map(|table| {
                conn.execute(
                    &format!(
                        "DELETE FROM {table}
                         WHERE NOT EXISTS (SELECT 1 FROM bots WHERE bots.thread_id = {table}.thread_id)
                           AND NOT EXISTS (SELECT 1 FROM groups WHERE groups.thread_id = {table}.thread_id)"
                    ),
                    [],
                )
                .map(|rows| rows as i64)
            })
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .sum();
        if swept > 0 {
            // VACUUM 不能在事务里跑，也不能有别的连接在写；启动这一刻只有自己。
            conn.execute("VACUUM", [])?;
        }
        Ok(Self {
            conn: Mutex::new(conn),
            dir: path.parent().map(|parent| parent.to_path_buf()).unwrap_or_default(),
            degraded: std::sync::atomic::AtomicBool::new(false),
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    // ---- attachments ----

    /// 附件只认基座生成的 uuid 文件名；原始文件名单独存，显示和下载都靠它。
    pub fn save_attachment(&self, name: &str, mime: &str, original: &str, bytes: i64) -> StoreResult<()> {
        let conn = self.conn();
        db(conn.execute(
            "INSERT OR REPLACE INTO attachments (name, mime, original, bytes, at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![name, mime, original, bytes, now()],
        ))?;
        Ok(())
    }

    pub fn delete_attachment(&self, name: &str) -> StoreResult<bool> {
        let conn = self.conn();
        Ok(db(conn.execute("DELETE FROM attachments WHERE name = ?1", params![name]))? > 0)
    }

    pub fn attachment(&self, name: &str) -> StoreResult<Option<(String, String, i64)>> {
        let conn = self.conn();
        db(conn
            .query_row(
                "SELECT mime, original, bytes FROM attachments WHERE name = ?1",
                params![name],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?)),
            )
            .optional())
    }

    // ---- inputs ----

    pub fn input(&self, group_id: &str, name: &str) -> StoreResult<Option<InputRow>> {
        let conn = self.conn();
        db(conn
            .query_row(
                "SELECT name, mime, sha256, bytes FROM inputs WHERE group_id = ?1 AND name = ?2",
                params![group_id, name],
                |row| {
                    Ok(InputRow {
                        name: row.get(0)?,
                        mime: row.get(1)?,
                        sha256: row.get(2)?,
                        bytes: row.get(3)?,
                    })
                },
            )
            .optional())
    }

    pub fn input_group(&self, group_id: &str) -> StoreResult<Vec<InputRow>> {
        let conn = self.conn();
        let mut statement = db(conn.prepare(
            "SELECT name, mime, sha256, bytes FROM inputs WHERE group_id = ?1 ORDER BY name",
        ))?;
        let rows = db(statement.query_map(params![group_id], |row| {
            Ok(InputRow {
                name: row.get(0)?,
                mime: row.get(1)?,
                sha256: row.get(2)?,
                bytes: row.get(3)?,
            })
        }))?;
        let mut result = Vec::new();
        for row in rows {
            result.push(db(row)?);
        }
        Ok(result)
    }

    pub fn save_input(
        &self,
        group_id: &str,
        name: &str,
        mime: &str,
        sha256: &str,
        bytes: i64,
    ) -> StoreResult<()> {
        let conn = self.conn();
        db(conn.execute(
            "INSERT INTO inputs (group_id, name, mime, sha256, bytes, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(group_id, name) DO UPDATE SET
               mime = excluded.mime,
               sha256 = excluded.sha256,
               bytes = excluded.bytes",
            params![group_id, name, mime, sha256, bytes, now()],
        ))?;
        Ok(())
    }

    pub fn delete_input_group(&self, group_id: &str) -> StoreResult<usize> {
        let conn = self.conn();
        db(conn.execute("DELETE FROM inputs WHERE group_id = ?1", params![group_id]))
    }

    pub fn degraded(&self) -> bool {
        self.degraded.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// 事件序号从库里读。读不到不能用 0 顶上：0 意味着“从第一条重新编号”，
    /// 和 INSERT 撞上的旧行一起就是历史被覆盖。读失败交给调用方决定（启动失败，不是静默重置）。
    pub fn last_seq(&self) -> StoreResult<u64> {
        let conn = self.conn();
        let value = db(conn.query_row("SELECT COALESCE(MAX(seq), 0) FROM events", [], |row| row.get::<_, i64>(0)))?;
        Ok(value.max(0) as u64)
    }

    /// 按全局 seq 读事件：SSE 断线超出环形缓冲时从存储补齐。
    pub fn events_after(&self, seq: u64, limit: usize) -> Vec<(u64, Value)> {
        let conn = self.conn();
        let Ok(mut statement) = conn.prepare(
            "SELECT seq, payload FROM events WHERE seq > ?1 ORDER BY seq LIMIT ?2",
        ) else {
            return Vec::new();
        };
        let rows = statement.query_map(
            rusqlite::params![seq as i64, limit as i64],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        );
        let Ok(rows) = rows else {
            return Vec::new();
        };
        rows.flatten()
            .filter_map(|(seq, text)| {
                serde_json::from_str::<Value>(&text).ok().map(|frame| (seq.max(0) as u64, frame))
            })
            .collect()
    }

    // ---- bots ----

    pub fn bots(&self) -> StoreResult<Vec<Value>> {
        let conn = self.conn();
        let mut stmt = db(conn.prepare("SELECT payload FROM bots ORDER BY rowid ASC"))?;
        let rows = db(stmt.query_map([], |row| row.get::<_, String>(0)))?;
        let texts = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        parse_rows(texts)
    }

    pub fn bot(&self, id: &str) -> StoreResult<Option<Value>> {
        let conn = self.conn();
        let row = db(conn
            .query_row(
                "SELECT payload FROM bots WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional())?;
        row.map(parse_json).transpose()
    }

    pub fn upsert_bot(&self, bot: &Value) -> StoreResult<()> {
        let Some(id) = bot.get("id").and_then(Value::as_str) else {
            return Err("bot 缺少 id".to_string());
        };
        let thread_id = bot.get("threadId").and_then(Value::as_str).unwrap_or("");
        let text = serde_json::to_string(bot).map_err(|error| error.to_string())?;
        let conn = self.conn();
        db(conn.execute(
            "INSERT INTO bots (id, thread_id, payload) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, payload = excluded.payload",
            params![id, thread_id, text],
        ))?;
        Ok(())
    }

    pub fn delete_bot(&self, id: &str) -> StoreResult<()> {
        let conn = self.conn();
        let thread_id: Option<String> = db(conn
            .query_row("SELECT thread_id FROM bots WHERE id = ?1", params![id], |row| row.get(0))
            .optional())?;
        let tx = db(conn.unchecked_transaction())?;
        db(tx.execute("DELETE FROM bots WHERE id = ?1", params![id]))?;
        if let Some(thread_id) = thread_id {
            Self::delete_thread_rows(&tx, &thread_id)?;
        }
        db(tx.commit())?;
        Ok(())
    }

    /// 线程只被 bot 和群引用：两边都不再引用它时，这个线程在基座里的东西一起删掉。
    /// 不级联的话，删房间只删了入口，事件、回合、用量、卡和会话永远留在库里
    /// （真库：11 万条事件属于已经不存在的线程）。活着的线程一条都不碰。
    /// 磁盘不会自动缩小（SQLite 只会复用空页）；要立刻还空间得在停机时 VACUUM。
    fn delete_thread_rows(conn: &Connection, thread_id: &str) -> StoreResult<()> {
        if thread_id.is_empty() {
            return Ok(());
        }
        let referenced: bool = db(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM bots WHERE thread_id = ?1)
                 OR EXISTS(SELECT 1 FROM groups WHERE thread_id = ?1)",
            params![thread_id],
            |row| row.get(0),
        ))?;
        if referenced {
            return Ok(());
        }
        for table in ["events", "turns", "cards", "sessions", "send_receipts"] {
            db(conn.execute(
                &format!("DELETE FROM {table} WHERE thread_id = ?1"),
                params![thread_id],
            ))?;
        }
        Ok(())
    }

    // ---- groups ----

    pub fn groups(&self) -> StoreResult<Vec<Value>> {
        let conn = self.conn();
        let mut stmt = db(conn.prepare("SELECT payload FROM groups ORDER BY rowid ASC"))?;
        let rows = db(stmt.query_map([], |row| row.get::<_, String>(0)))?;
        let texts = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        parse_rows(texts)
    }

    pub fn group_by_thread(&self, thread_id: &str) -> StoreResult<Option<Value>> {
        let conn = self.conn();
        let row = db(conn
            .query_row(
                "SELECT payload FROM groups WHERE thread_id = ?1 LIMIT 1",
                params![thread_id],
                |row| row.get::<_, String>(0),
            )
            .optional())?;
        row.map(parse_json).transpose()
    }

    pub fn group(&self, id: &str) -> StoreResult<Option<Value>> {
        let conn = self.conn();
        let row = db(conn
            .query_row(
                "SELECT payload FROM groups WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional())?;
        row.map(parse_json).transpose()
    }

    pub fn upsert_group(&self, group: &Value) -> StoreResult<()> {
        let Some(id) = group.get("id").and_then(Value::as_str) else {
            return Err("群缺少 id".to_string());
        };
        let thread_id = group.get("threadId").and_then(Value::as_str).unwrap_or("");
        let text = serde_json::to_string(group).map_err(|error| error.to_string())?;
        let conn = self.conn();
        db(conn.execute(
            "INSERT INTO groups (id, thread_id, payload) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, payload = excluded.payload",
            params![id, thread_id, text],
        ))?;
        Ok(())
    }

    pub fn delete_group(&self, id: &str) -> StoreResult<()> {
        let conn = self.conn();
        let thread_id: Option<String> = db(conn
            .query_row("SELECT thread_id FROM groups WHERE id = ?1", params![id], |row| row.get(0))
            .optional())?;
        let tx = db(conn.unchecked_transaction())?;
        db(tx.execute("DELETE FROM send_receipts WHERE group_id = ?1", params![id]))?;
        db(tx.execute("DELETE FROM groups WHERE id = ?1", params![id]))?;
        if let Some(thread_id) = thread_id {
            Self::delete_thread_rows(&tx, &thread_id)?;
        }
        db(tx.commit())?;
        Ok(())
    }

    // ---- events ----

    pub fn append_event(
        &self,
        id: &str,
        thread_id: &str,
        seq: u64,
        at: i64,
        kind: &str,
        frame: &Value,
    ) -> StoreResult<()> {
        let text = serde_json::to_string(frame).map_err(|error| {
            self.degraded.store(true, std::sync::atomic::Ordering::SeqCst);
            error.to_string()
        })?;
        let conn = self.conn();
        // 同一条事件（同一个 id）重发是正常的（重发补送、重连补帧）：按 id 就地更新。
        // 但 seq 撞车说明序号算错了，必须报错让健康状态可见，不能悄悄吃掉另一条历史。
        let result = db(conn.execute(
            "INSERT INTO events (id, thread_id, seq, at, kind, payload)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, at = excluded.at,
               kind = excluded.kind, payload = excluded.payload",
            params![id, thread_id, seq as i64, at, kind, text],
        ));
        if result.is_err() {
            self.degraded.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        result?;
        Ok(())
    }

    pub fn thread_messages(&self, thread_id: &str, limit: usize) -> StoreResult<Vec<Value>> {
        let conn = self.conn();
        let limit = limit.clamp(1, 5000) as i64;
        let mut stmt = db(conn.prepare(
            "SELECT payload FROM events WHERE thread_id = ?1 AND kind = 'message'
             ORDER BY seq DESC LIMIT ?2",
        ))?;
        let rows = db(stmt.query_map(params![thread_id, limit], |row| row.get::<_, String>(0)))?;
        let mut texts = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        // 查询是倒序取最近 N 条；对外仍按时间正序。
        texts.reverse();
        texts
            .into_iter()
            .map(|text| {
                let frame = parse_json(text)?;
                frame
                    .get("message")
                    .cloned()
                    .ok_or_else(|| "事件缺少 message".to_string())
            })
            .collect()
    }

    // ---- sessions ----
    /// 线程上这个驱动留下的会话：下一回合可以接着聊。
    pub fn session_of(&self, thread_id: &str, bot_id: &str, driver: &str) -> StoreResult<Option<SessionRow>> {
        let conn = self.conn();
        let mut stmt = db(conn.prepare(
            "SELECT session_id, watermark, scope, fingerprint, work_dir
             FROM sessions WHERE thread_id = ?1 AND bot_id = ?2 AND driver = ?3",
        ))?;
        let mut rows = db(stmt.query(params![thread_id, bot_id, driver]))?;
        let Some(row) = db(rows.next())? else { return Ok(None) };
        Ok(Some(SessionRow {
            thread_id: thread_id.to_string(),
            bot_id: bot_id.to_string(),
            driver: driver.to_string(),
            session_id: db(row.get(0))?,
            watermark: db(row.get(1))?,
            scope: db(row.get(2))?,
            fingerprint: db(row.get(3))?,
            work_dir: db(row.get(4))?,
        }))
    }

    pub fn put_session(&self, row: &SessionRow) -> StoreResult<()> {
        let conn = self.conn();
        db(conn.execute(
            "INSERT INTO sessions
                (thread_id, bot_id, driver, session_id, watermark, scope, fingerprint, work_dir, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(thread_id, bot_id, driver) DO UPDATE SET
                session_id = excluded.session_id, watermark = excluded.watermark,
                scope = excluded.scope, fingerprint = excluded.fingerprint,
                work_dir = excluded.work_dir, at = excluded.at",
            params![
                row.thread_id, row.bot_id, row.driver, row.session_id, row.watermark,
                row.scope, row.fingerprint, row.work_dir, now()
            ],
        ))?;
        Ok(())
    }

    pub fn clear_session(&self, thread_id: &str, bot_id: &str, driver: &str) -> StoreResult<()> {
        let conn = self.conn();
        db(conn.execute(
            "DELETE FROM sessions WHERE thread_id = ?1 AND bot_id = ?2 AND driver = ?3",
            params![thread_id, bot_id, driver],
        ))?;
        Ok(())
    }

    // ---- turns ----

    pub fn start_turn(&self, thread_id: &str, bot_id: &str, turn_id: &str) -> StoreResult<()> {
        let now = now();
        let conn = self.conn();
        db(conn.execute(
            "INSERT INTO turns (thread_id, bot_id, turn_id, state, started_at, updated_at)
             VALUES (?1, ?2, ?3, 'running', ?4, ?4)
             ON CONFLICT(thread_id) DO UPDATE SET
               bot_id = excluded.bot_id, turn_id = excluded.turn_id,
               state = 'running', started_at = excluded.started_at, updated_at = excluded.updated_at",
            params![thread_id, bot_id, turn_id, now],
        ))?;
        Ok(())
    }

    /// 同一 group + sendId 的受理收据；重复投递先查这里，不能靠“线程忙不忙”猜。
    pub fn send_receipt(&self, group_id: &str, send_id: &str) -> StoreResult<Option<SendReceipt>> {
        let conn = self.conn();
        db(conn
            .query_row(
                "SELECT thread_id, message_id, status FROM send_receipts
                 WHERE group_id = ?1 AND send_id = ?2",
                params![group_id, send_id],
                |row| {
                    Ok(SendReceipt {
                        thread_id: row.get(0)?,
                        message_id: row.get(1)?,
                        status: row.get(2)?,
                    })
                },
            )
            .optional())
    }

    pub fn put_send_receipt(
        &self,
        group_id: &str,
        send_id: &str,
        thread_id: &str,
        message_id: &str,
        turn_id: &str,
        status: &str,
    ) -> StoreResult<()> {
        let conn = self.conn();
        db(conn.execute(
            "INSERT INTO send_receipts
               (group_id, send_id, thread_id, message_id, turn_id, status, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(group_id, send_id) DO UPDATE SET
               thread_id = excluded.thread_id,
               message_id = excluded.message_id,
               turn_id = excluded.turn_id,
               status = excluded.status,
               updated_at = excluded.updated_at",
            params![group_id, send_id, thread_id, message_id, turn_id, status, now()],
        ))?;
        Ok(())
    }

    /// 崩溃可能发生在 digest 已落库、turns 行还没更新之间；恢复前先看账本。
    pub fn turn_has_digest(&self, thread_id: &str, turn_id: &str) -> StoreResult<bool> {
        let conn = self.conn();
        let count: i64 = db(conn.query_row(
            "SELECT COUNT(*) FROM events
             WHERE thread_id = ?1 AND kind = 'message'
               AND json_extract(payload, '$.message.digest.turnId') = ?2",
            params![thread_id, turn_id],
            |row| row.get(0),
        ))?;
        Ok(count > 0)
    }

    /// digest 的 durationMs 是这个回合真正的耗时：终态账本里只存起点，不存一个假的 0。
    pub fn turn_started_at(&self, thread_id: &str, turn_id: &str) -> StoreResult<Option<i64>> {
        use rusqlite::OptionalExtension;
        let conn = self.conn();
        db(conn
            .query_row(
                "SELECT started_at FROM turns WHERE thread_id = ?1 AND turn_id = ?2",
                params![thread_id, turn_id],
                |row| row.get::<_, i64>(0),
            )
            .optional())
    }

    /// 只结束这一回合的行；线程上已经有新回合时不能误改它。
    pub fn end_turn(&self, thread_id: &str, turn_id: &str, state: &str) -> StoreResult<()> {
        let conn = self.conn();
        db(conn.execute(
            "UPDATE turns SET state = ?3, updated_at = ?4 WHERE thread_id = ?1 AND turn_id = ?2",
            params![thread_id, turn_id, state, now()],
        ))?;
        // 收据跟着终态走：running/completed 才挡重投；failed/stopped 等要让同一意图还能重试。
        // 收据是派生事实，写失败不能反转已经结束的回合。
        let _ = conn.execute(
            "UPDATE send_receipts SET status = ?2, updated_at = ?3 WHERE turn_id = ?1",
            params![turn_id, state, now()],
        );
        Ok(())
    }

    /// 启动时把没结束的回合标成 failed；返回它们，由基座补终态。
    pub fn recover_running(&self) -> Vec<RunningTurn> {
        let conn = self.conn();
        let mut stmt = match conn.prepare(
            "SELECT thread_id, bot_id, turn_id FROM turns WHERE state = 'running'",
        ) {
            Ok(stmt) => stmt,
            Err(error) => {
                eprintln!("lodge-base-slice: 读未完成回合失败: {error}");
                return Vec::new();
            }
        };
        let rows = match stmt.query_map([], |row| {
            Ok(RunningTurn {
                thread_id: row.get(0)?,
                bot_id: row.get(1)?,
                turn_id: row.get(2)?,
            })
        }) {
            Ok(rows) => rows,
            Err(error) => {
                eprintln!("lodge-base-slice: 读未完成回合失败: {error}");
                return Vec::new();
            }
        };
        let list = match rows.collect::<rusqlite::Result<Vec<_>>>() {
            Ok(list) => list,
            Err(error) => {
                eprintln!("lodge-base-slice: 读未完成回合失败: {error}");
                return Vec::new();
            }
        };
        for turn in &list {
            if let Err(error) = db(conn.execute(
                "UPDATE turns SET state = 'failed', updated_at = ?2 WHERE thread_id = ?1",
                params![turn.thread_id, now()],
            )) {
                eprintln!("lodge-base-slice: 恢复回合失败: {error}");
            }
        }
        list
    }

    // ---- cards ----

    pub fn save_card(&self, card: &CardRow) -> StoreResult<()> {
        let text = serde_json::to_string(&card.payload).map_err(|error| error.to_string())?;
        let conn = self.conn();
        db(conn.execute(
            "INSERT OR REPLACE INTO cards (request_id, thread_id, bot_id, turn_id, tool, lease_id, payload, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                card.request_id,
                card.thread_id,
                card.bot_id,
                card.turn_id,
                card.tool,
                card.lease_id,
                text,
                now()
            ],
        ))?;
        Ok(())
    }

    pub fn take_card(&self, request_id: &str) -> StoreResult<Option<CardRow>> {
        let conn = self.conn();
        let row = db(conn
            .query_row(
                "SELECT request_id, thread_id, bot_id, turn_id, tool, lease_id, payload
                 FROM cards WHERE request_id = ?1",
                params![request_id],
                |row| {
                    let payload: String = row.get(6)?;
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        payload,
                    ))
                },
            )
            .optional())?;
        let Some(row) = row else { return Ok(None) };
        db(conn.execute("DELETE FROM cards WHERE request_id = ?1", params![request_id]))?;
        Ok(Some(CardRow {
            request_id: row.0,
            thread_id: row.1,
            bot_id: row.2,
            turn_id: row.3,
            tool: row.4,
            lease_id: row.5,
            payload: serde_json::from_str(&row.6).unwrap_or(Value::Null),
        }))
    }

    pub fn delete_cards_for_turn(&self, turn_id: &str) -> StoreResult<()> {
        let conn = self.conn();
        db(conn.execute("DELETE FROM cards WHERE turn_id = ?1", params![turn_id]))?;
        Ok(())
    }

    // ---- skills ----

    /// 技能库是基座里的正文，不解释角色；名字来自 SKILL.md 的前言，由 HTTP 层解析。
    pub fn skills(&self) -> StoreResult<Vec<(String, bool)>> {
        let conn = self.conn();
        let mut stmt = db(conn.prepare("SELECT name, enabled FROM skills ORDER BY name"))?;
        let rows = db(stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
        }))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())
    }

    pub fn skill(&self, name: &str) -> StoreResult<Option<(String, bool)>> {
        let conn = self.conn();
        let row = db(conn
            .query_row(
                "SELECT text, enabled FROM skills WHERE name = ?1",
                params![name],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0)),
            )
            .optional())?;
        Ok(row)
    }

    /// 同名技能不覆盖：基座里已有的版本是真相，升级由人处理。
    pub fn insert_skill(&self, name: &str, text: &str) -> StoreResult<bool> {
        let conn = self.conn();
        let changed = db(conn.execute(
            "INSERT OR IGNORE INTO skills (name, text, enabled, at) VALUES (?1, ?2, 0, ?3)",
            params![name, text, now()],
        ))?;
        Ok(changed > 0)
    }

    /// 删掉一份技能：调用方（Lodge 的角色包）负责随后按新正文重新导入。
    pub fn delete_skill(&self, name: &str) -> StoreResult<bool> {
        let conn = self.conn();
        let changed = db(conn.execute("DELETE FROM skills WHERE name = ?1", params![name]))?;
        Ok(changed > 0)
    }

    pub fn set_skill_enabled(&self, name: &str, enabled: bool) -> StoreResult<bool> {
        let conn = self.conn();
        let changed = db(conn.execute(
            "UPDATE skills SET enabled = ?2 WHERE name = ?1",
            params![name, if enabled { 1 } else { 0 }],
        ))?;
        Ok(changed > 0)
    }

    /// 整体替换：技能面是一次声明，不是增删流水。
    pub fn set_bot_skills(&self, bot_id: &str, skills: &[String]) -> StoreResult<()> {
        let mut conn = self.conn();
        let tx = db(conn.transaction())?;
        db(tx.execute("DELETE FROM bot_skills WHERE bot_id = ?1", params![bot_id]))?;
        for name in skills {
            db(tx.execute(
                "INSERT OR IGNORE INTO bot_skills (bot_id, name) VALUES (?1, ?2)",
                params![bot_id, name],
            ))?;
        }
        db(tx.commit())?;
        Ok(())
    }

    /// 成员挂了哪些技能：只读投影，写入口是上面的整体替换。
    pub fn bot_skills(&self, bot_id: &str) -> StoreResult<Vec<String>> {
        let conn = self.conn();
        let mut stmt = db(conn.prepare("SELECT name FROM bot_skills WHERE bot_id = ?1 ORDER BY name"))?;
        let rows = db(stmt.query_map(params![bot_id], |row| row.get::<_, String>(0)))?;
        Ok(db(rows.collect::<rusqlite::Result<Vec<_>>>())?)
    }

    // ---- 引擎事实 ----

    /// 上次检查到的这台引擎：版本、能力、登录状态，以及指纹。
    pub fn engine_fact(&self, kind: &str) -> StoreResult<Option<Value>> {
        let conn = self.conn();
        let row = db(conn
            .query_row(
                "SELECT payload FROM engine_facts WHERE kind = ?1",
                params![kind],
                |row| row.get::<_, String>(0),
            )
            .optional())?;
        row.map(parse_json).transpose()
    }

    pub fn put_engine_fact(&self, kind: &str, fingerprint: &str, fact: &Value) -> StoreResult<()> {
        let text = serde_json::to_string(fact).map_err(|error| error.to_string())?;
        let conn = self.conn();
        db(conn.execute(
            "INSERT OR REPLACE INTO engine_facts (kind, fingerprint, payload, at) VALUES (?1, ?2, ?3, ?4)",
            params![kind, fingerprint, text, now()],
        ))?;
        Ok(())
    }

    // ---- MCP servers ----

    /// MCP 服务器是基座的接入配置：名字 + 启动方式；谁挂哪些由 bot 的设置决定。
    pub fn mcp_servers(&self) -> StoreResult<Vec<Value>> {
        let conn = self.conn();
        let mut stmt = db(conn.prepare("SELECT payload FROM mcp_servers ORDER BY name"))?;
        let rows = db(stmt.query_map([], |row| row.get::<_, String>(0)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
            .into_iter()
            .map(parse_json)
            .collect()
    }

    pub fn mcp_server(&self, name: &str) -> StoreResult<Option<Value>> {
        let conn = self.conn();
        let row = db(conn
            .query_row(
                "SELECT payload FROM mcp_servers WHERE name = ?1",
                params![name],
                |row| row.get::<_, String>(0),
            )
            .optional())?;
        row.map(parse_json).transpose()
    }

    pub fn put_mcp_server(&self, server: &Value) -> StoreResult<()> {
        let name = server
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| "MCP 服务器缺少名字".to_string())?;
        let text = serde_json::to_string(server).map_err(|error| error.to_string())?;
        let conn = self.conn();
        db(conn.execute(
            "INSERT OR REPLACE INTO mcp_servers (name, payload, at) VALUES (?1, ?2, ?3)",
            params![name, text, now()],
        ))?;
        Ok(())
    }

    pub fn delete_mcp_server(&self, name: &str) -> StoreResult<bool> {
        let conn = self.conn();
        let changed = db(conn.execute("DELETE FROM mcp_servers WHERE name = ?1", params![name]))?;
        Ok(changed > 0)
    }

    /// 回合开始时要注入的技能正文：只取这个 bot 分到、且已启用的。
    /// 这个成员分到的技能：名字和正文。名字用来列清单、按需读；正文不再整段塞进提示词。
    pub fn bot_skill_pairs(&self, bot_id: &str) -> StoreResult<Vec<(String, String)>> {
        let conn = self.conn();
        let mut stmt = db(conn.prepare(
            "SELECT skills.name, skills.text FROM bot_skills
             JOIN skills ON skills.name = bot_skills.name
             WHERE bot_skills.bot_id = ?1 AND skills.enabled = 1
             ORDER BY skills.name",
        ))?;
        let rows = db(stmt.query_map(params![bot_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())
    }
}

fn parse_json(text: String) -> StoreResult<Value> {
    serde_json::from_str(&text).map_err(|error| error.to_string())
}

fn parse_rows(texts: Vec<String>) -> StoreResult<Vec<Value>> {
    texts.into_iter().map(parse_json).collect()
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("lodge-store-test-{}.db", uuid::Uuid::new_v4()))
    }

    fn cleanup(path: &Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn a_second_process_waits_instead_of_failing_at_once() {
        let path = std::env::temp_dir().join(format!("lodge-busy-{}.db", uuid::Uuid::new_v4()));
        let store = Store::open(&path).unwrap();
        let timeout: i64 = store
            .conn()
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(timeout, 5000, "锁被短暂占用时应等待，不立刻报 500");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn events_survive_reopen_and_keep_their_ids() {
        let path = temp_db();
        {
            let store = Store::open(&path).unwrap();
            // 线程要有主人：没人引用的线程在打开时会被清掉（见 startup sweep）。
            store.upsert_bot(&serde_json::json!({"id": "b1", "threadId": "t1"})).unwrap();
            store.append_event(
                "m1",
                "t1",
                1,
                10,
                "message",
                &serde_json::json!({"kind":"message","threadId":"t1","message":{"id":"m1","text":"hi"}}),
            ).unwrap();
            store.append_event(
                "m2",
                "t1",
                2,
                11,
                "message",
                &serde_json::json!({"kind":"message","threadId":"t1","message":{"id":"m2","text":"again"}}),
            ).unwrap();
        }
        let store = Store::open(&path).unwrap();
        assert_eq!(store.last_seq(), Ok(2));
        let messages = store.thread_messages("t1", 1000).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["id"], "m1");
        assert_eq!(messages[1]["text"], "again");
        cleanup(&path);
    }

    #[test]
    fn appending_the_same_seq_twice_is_an_error_not_an_overwrite() {
        let path = std::env::temp_dir().join(format!("lodge-store-dupe-seq-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let store = Store::open(&path).unwrap();
        let frame = serde_json::json!({ "kind": "message", "seq": 1 });
        store.append_event("e1", "t", 1, 1, "message", &frame).unwrap();
        assert!(store.append_event("e2", "t", 1, 2, "message", &frame).is_err(), "同一个 seq 不能再写一次");
        assert_eq!(store.last_seq(), Ok(1));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_session_keeps_its_scope_fingerprint_and_work_dir() {
        let path = temp_db();
        let store = Store::open(&path).unwrap();
        let row = SessionRow {
            thread_id: "t1".into(),
            bot_id: "b1".into(),
            driver: "claude".into(),
            session_id: "s1".into(),
            watermark: "m1".into(),
            scope: "studio:r1:0".into(),
            fingerprint: "fp1".into(),
            work_dir: "/work/b1".into(),
        };
        store.put_session(&row).unwrap();
        assert_eq!(store.session_of("t1", "b1", "claude").unwrap(), Some(row.clone()));
        // 同一线程同一成员同一驱动只有一行：下一次覆盖句柄，不叠第二条。
        let next = SessionRow { session_id: "s2".into(), watermark: String::new(), ..row };
        store.put_session(&next).unwrap();
        assert_eq!(store.session_of("t1", "b1", "claude").unwrap(), Some(next));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn deleting_the_last_owner_removes_the_thread_and_its_rows() {
        let path = temp_db();
        let store = Store::open(&path).unwrap();
        let bot = |id: &str, thread: &str| serde_json::json!({"id": id, "threadId": thread});
        store.upsert_bot(&bot("b1", "t1")).unwrap();
        store.upsert_bot(&bot("b2", "t2")).unwrap();
        store.upsert_group(&serde_json::json!({"id": "g1", "threadId": "t1"})).unwrap();
        for (seq, thread, bot_id) in [(1, "t1", "b1"), (2, "t2", "b2")] {
            let turn_id = format!("turn-{thread}");
            store.append_event(&format!("m-{thread}"), thread, seq, 1, "message", &serde_json::json!({})).unwrap();
            store.start_turn(thread, bot_id, &turn_id).unwrap();
            store.put_session(&SessionRow {
                thread_id: thread.into(),
                bot_id: bot_id.into(),
                driver: "pi".into(),
                session_id: "s".into(),
                watermark: String::new(),
                scope: String::new(),
                fingerprint: "fp".into(),
                work_dir: format!("/work/{thread}"),
            }).unwrap();
            store.save_card(&CardRow {
                request_id: format!("r-{thread}"),
                thread_id: thread.into(),
                bot_id: bot_id.into(),
                turn_id: turn_id.clone(),
                tool: "Bash".into(),
                lease_id: None,
                payload: serde_json::json!({}),
            }).unwrap();
        }
        let rows = |thread: &str| {
            let conn = store.conn();
            ["events", "turns", "cards", "sessions"].iter().map(|table| {
                conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE thread_id = ?1"),
                    params![thread],
                    |row| row.get::<_, i64>(0),
                ).unwrap()
            }).sum::<i64>()
        };
        assert_eq!(rows("t1"), 4);
        // 群还引用着 t1：删掉 bot 也不能动这个线程的历史。
        store.delete_bot("b1").unwrap();
        assert_eq!(rows("t1"), 4);
        // 最后一个引用没了：整条线程一起走。
        store.delete_group("g1").unwrap();
        assert_eq!(rows("t1"), 0);
        // 别的线程一条不少。
        assert_eq!(rows("t2"), 4);
        store.delete_bot("b2").unwrap();
        assert_eq!(rows("t2"), 0);
        cleanup(&path);
    }

    #[test]
    fn opening_the_store_sweeps_threads_nobody_owns() {
        let path = temp_db();
        {
            let store = Store::open(&path).unwrap();
            store.upsert_bot(&serde_json::json!({"id": "b1", "threadId": "t1"})).unwrap();
            store.upsert_bot(&serde_json::json!({"id": "b2", "threadId": "t2"})).unwrap();
            store.append_event("m1", "t1", 1, 1, "message", &serde_json::json!({})).unwrap();
            store.append_event("m2", "t2", 2, 2, "message", &serde_json::json!({})).unwrap();
            // 模拟这一版之前留下的孤儿：入口删了，线程的历史还在。
            store.conn().execute("DELETE FROM bots WHERE id = 'b2'", []).unwrap();
        }
        let store = Store::open(&path).unwrap();
        let count = |thread: &str| -> i64 {
            store.conn().query_row(
                "SELECT COUNT(*) FROM events WHERE thread_id = ?1",
                params![thread],
                |row| row.get(0),
            ).unwrap()
        };
        assert_eq!(count("t1"), 1, "被 bot 引用的线程一条不少");
        assert_eq!(count("t2"), 0, "没人引用的线程在打开时清掉");
        cleanup(&path);
    }

    #[test]
    fn a_running_turn_is_recovered_once() {
        let path = temp_db();
        let store = Store::open(&path).unwrap();
        store.start_turn("t1", "b1", "turn-1").unwrap();
        let running = store.recover_running();
        assert_eq!(running.len(), 1);
        assert_eq!(running[0].turn_id, "turn-1");
        assert!(store.recover_running().is_empty());
        cleanup(&path);
    }
}
