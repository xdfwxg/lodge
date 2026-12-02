//! 引擎输出进回执前的脱敏：只隐藏“可能带凭证”的整行，其余原样保留。
//! 回执是给排查用的，宁可少一行，也不让密钥随诊断信息流出去。

/// 一行输出的上限：再长的行不帮助定位，只占回执。
const LINE_LIMIT: usize = 400;

/// 可能带凭证的行：整行隐去，不做“只遮住值”的猜测。
fn looks_secret(lower: &str) -> bool {
    const MARKERS: &[&str] = &[
        "authorization:",
        "bearer ",
        "api_key",
        "api-key",
        "apikey",
        "access_token",
        "refresh_token",
        "client_secret",
        "secret_key",
        "private_key",
        "password=",
        "passwd=",
        "ghp_",
        "xoxb-",
        "xoxp-",
    ];
    if MARKERS.iter().any(|marker| lower.contains(marker)) {
        return true;
    }
    // `sk-...` 只认前面不是字母数字的那些，避免把 `risk-...` 这类普通词吞掉。
    lower.match_indices("sk-").any(|(index, _)| {
        lower[..index]
            .chars()
            .last()
            .map_or(true, |before| !before.is_alphanumeric())
    })
}

/// 一行引擎输出：截断到上限；看起来带凭证就整行隐去。
pub fn line(raw: &str) -> String {
    let text: String = raw.chars().take(LINE_LIMIT).collect();
    if looks_secret(&text.to_ascii_lowercase()) {
        return "[已隐藏：可能含凭证]".to_string();
    }
    text
}

/// 一段引擎输出（stderr 尾部这类）：逐行脱敏后拼回去。只给测试用。
#[cfg(test)]
pub fn text(raw: &str) -> String {
    raw.lines().map(line).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_hidden_and_ordinary_lines_are_kept() {
        assert_eq!(line("DEEPSEEK_API_KEY=sk-abc123"), "[已隐藏：可能含凭证]");
        assert_eq!(line("Authorization: Bearer abc"), "[已隐藏：可能含凭证]");
        assert_eq!(line("export OPENAI_API_KEY=\"x\""), "[已隐藏：可能含凭证]");
        assert_eq!(line("client_secret: s3cr3t"), "[已隐藏：可能含凭证]");
        // 普通诊断行原样保留。
        assert_eq!(line("Reading additional input from stdin..."), "Reading additional input from stdin...");
        assert_eq!(line("risk-aware plan built"), "risk-aware plan built");
        assert_eq!(line("token usage: 12 in / 3 out"), "token usage: 12 in / 3 out");
    }

    #[test]
    fn a_line_is_capped_and_a_tail_is_filtered_line_by_line() {
        let long = "x".repeat(LINE_LIMIT + 50);
        assert_eq!(line(&long).chars().count(), LINE_LIMIT);
        let tail = "ok line\nAPI_KEY=abc\nlast line";
        assert_eq!(text(tail), "ok line\n[已隐藏：可能含凭证]\nlast line");
    }
}
