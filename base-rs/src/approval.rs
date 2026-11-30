//! 决定缝的客户端：MCP 网关用它向基座端点问同一件事。
//! 这里不含任何“什么算外部动作”的判断——只把工具名和要动的东西交出去，
//! 等一个 allow / deny；问不通、超时都按不放行处理。

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use serde_json::{json, Value};

/// 基座审批端点与它属于哪个回合。
pub const URL_ENV: &str = "LODGE_APPROVAL_URL";
pub const THREAD_ENV: &str = "LODGE_APPROVAL_THREAD";
pub const BOT_ENV: &str = "LODGE_APPROVAL_BOT";
pub const TURN_ENV: &str = "LODGE_APPROVAL_TURN";
/// 调用方等答复的上限；默认比端点自己的十分钟多留一分钟。
pub const WAIT_MS_ENV: &str = "LODGE_APPROVAL_TIMEOUT_MS";

/// 人回答一张卡的时间：十分钟；端点到点按拒绝处理。
pub const WAIT: Duration = Duration::from_secs(10 * 60);
const CLIENT_MARGIN: Duration = Duration::from_secs(60);

/// 一个回合的审批去处。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Approval {
    pub url: String,
    pub thread_id: String,
    pub bot_id: String,
    pub turn_id: String,
}

/// 等到的结论：放行、人拒绝、或者端点没接通（同样不放行）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    Deny,
    Unreachable,
}

/// 从环境读审批去处；没配就返回 None（这条缝没有接审批）。
/// 配了但地址不是本机回环、或缺 id：报错，调用方必须停下来，不放行也不静默。
pub fn from_env() -> Result<Option<Approval>, String> {
    let url = match std::env::var(URL_ENV) {
        Ok(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => return Ok(None),
    };
    let field = |key: &str| {
        std::env::var(key)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    if parse_loopback_url(&url).is_none() {
        return Err("审批端点必须是本机回环地址".to_string());
    }
    let thread_id = field(THREAD_ENV).ok_or("审批端点缺少线程 id")?;
    let bot_id = field(BOT_ENV).ok_or("审批端点缺少成员 id")?;
    let turn_id = field(TURN_ENV).ok_or("审批端点缺少回合 id")?;
    Ok(Some(Approval { url, thread_id, bot_id, turn_id }))
}

pub fn wait() -> Duration {
    std::env::var(WAIT_MS_ENV)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map(Duration::from_millis)
        .unwrap_or(WAIT + CLIENT_MARGIN)
}

/// 问一次：工具名和“要动什么”交给端点，只认 allow。
pub fn ask(approval: &Approval, tool: &str, detail: &str) -> Verdict {
    let body = json!({
        "threadId": &approval.thread_id,
        "botId": &approval.bot_id,
        "turnId": &approval.turn_id,
        "tool": tool,
        "detail": detail,
    });
    post_decision(approval, body, wait())
}

/// 出口审批问的是主机和端口；拿到 allow 才转发这条连接。
pub fn ask_egress(approval: &Approval, host: &str, port: u16, wait: Duration) -> Verdict {
    let body = json!({
        "threadId": &approval.thread_id,
        "botId": &approval.bot_id,
        "turnId": &approval.turn_id,
        "tool": "egress",
        "detail": format!("{host}:{port}"),
        "host": host,
        "port": port,
    });
    post_decision(approval, body, wait)
}

fn post_decision(approval: &Approval, body: Value, wait: Duration) -> Verdict {
    match post_json(&approval.url, &body, wait) {
        Some(answer) if answer.get("behavior").and_then(Value::as_str) == Some("allow") => Verdict::Allow,
        Some(_) => Verdict::Deny,
        None => Verdict::Unreachable,
    }
}

/// 只跟本机回环说话：host、port、path；别的地址一律不认。
pub fn parse_loopback_url(url: &str) -> Option<(String, u16, String)> {
    let rest = url.strip_prefix("http://")?;
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, "/"),
    };
    let (host, port) = authority.rsplit_once(':')?;
    let host = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if !matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1") {
        return None;
    }
    let port: u16 = port.parse().ok()?;
    Some((host, port, if path.is_empty() { "/" } else { path }.to_string()))
}

/// 一次很小的阻塞 HTTP/1.1 POST：请求体是 JSON，读回整条响应。
/// 决定缝跑在普通进程里（网关、薄壳都不在 tokio 里），所以用同步 socket。
fn post_json(url: &str, body: &Value, wait: Duration) -> Option<Value> {
    let (host, port, path) = parse_loopback_url(url)?;
    let mut stream = None;
    for address in (host.as_str(), port).to_socket_addrs().ok()? {
        if let Ok(candidate) = TcpStream::connect_timeout(&address, Duration::from_secs(2)) {
            stream = Some(candidate);
            break;
        }
    }
    let mut stream = stream?;
    stream.set_read_timeout(Some(wait)).ok()?;
    stream.set_write_timeout(Some(Duration::from_secs(5))).ok()?;
    let text = body.to_string();
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(request.as_bytes()).ok()?;
    stream.flush().ok()?;
    let mut raw = Vec::new();
    let mut buffer = [0u8; 4096];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(size) => {
                raw.extend_from_slice(&buffer[..size]);
                // 应答只有两个字段；大得离谱说明不是我们的端点。
                if raw.len() > 1_000_000 {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
    parse_http_json(&raw)
}

fn parse_http_json(raw: &[u8]) -> Option<Value> {
    let split = raw.windows(4).position(|window| window == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&raw[..split]).ok()?;
    let mut lines = head.split("\r\n");
    let code: u16 = lines.next()?.split_whitespace().nth(1)?.parse().ok()?;
    if !(200..300).contains(&code) {
        return None;
    }
    let chunked = lines.any(|line| {
        let lower = line.to_ascii_lowercase();
        lower.starts_with("transfer-encoding:") && lower.contains("chunked")
    });
    let body = &raw[split + 4..];
    let body = if chunked { dechunk(body)? } else { body.to_vec() };
    serde_json::from_slice(&body).ok()
}

fn dechunk(body: &[u8]) -> Option<Vec<u8>> {
    let mut rest = body;
    let mut out = Vec::new();
    loop {
        let size_end = rest.windows(2).position(|window| window == b"\r\n")?;
        let size_text = std::str::from_utf8(&rest[..size_end]).ok()?;
        let size = usize::from_str_radix(size_text.split(';').next()?.trim(), 16).ok()?;
        rest = &rest[size_end + 2..];
        if size == 0 {
            return Some(out);
        }
        if rest.len() < size + 2 {
            return None;
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_approval_urls_are_accepted() {
        assert_eq!(
            parse_loopback_url("http://127.0.0.1:8799/api/approvals"),
            Some(("127.0.0.1".into(), 8799, "/api/approvals".into()))
        );
        assert!(parse_loopback_url("http://localhost:8799/x").is_some());
        assert!(parse_loopback_url("https://example.com:8799/x").is_none());
        assert!(parse_loopback_url("http://127.0.0.1/x").is_none(), "端口是必需的");
    }

    #[test]
    fn an_http_answer_is_read_with_or_without_chunking() {
        let plain = b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\n{\"behavior\":\"allow\"}";
        assert_eq!(parse_http_json(plain).unwrap()["behavior"], "allow");
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n6\r\n{\"beha\r\nd\r\nvior\":\"deny\"}\r\n0\r\n\r\n";
        assert_eq!(parse_http_json(chunked).unwrap()["behavior"], "deny");
        let missing = b"HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\n{}";
        assert!(parse_http_json(missing).is_none(), "不是 2xx 就当没接通");
    }
}
