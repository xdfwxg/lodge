//! 引擎输出进回执前的脱敏：只隐藏“可能带凭证”的整行，其余原样保留。
//! 回执是给排查用的，宁可少一行，也不让密钥随诊断信息流出去。
//!
//! 哪些形状算凭证只留一份：`shared/redaction-patterns.json`。
//! 产品用同一张表遮住值，基座用它决定整行隐去；两边动作不同，判断依据相同。

use std::sync::OnceLock;

use regex::{Regex, RegexBuilder};
use serde::Deserialize;

/// 一行输出的上限：再长的行不帮助定位，只占回执。
const LINE_LIMIT: usize = 400;

/// 共享模式表随二进制编译，运行时不需要去仓库里找文件。
const PATTERNS: &str = include_str!("../../shared/redaction-patterns.json");

#[derive(Deserialize)]
struct PatternSpec {
    pattern: String,
    #[serde(default)]
    flags: String,
}

#[derive(Deserialize)]
struct PatternTable {
    key_names: Vec<String>,
    token_patterns: Vec<PatternSpec>,
    line_patterns: Vec<PatternSpec>,
}

fn table() -> &'static PatternTable {
    static TABLE: OnceLock<PatternTable> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(PATTERNS).expect("shared/redaction-patterns.json 解析失败")
    })
}

fn build(spec: &PatternSpec) -> Regex {
    RegexBuilder::new(&spec.pattern)
        .case_insensitive(spec.flags.contains('i'))
        .build()
        .expect("shared/redaction-patterns.json 里有无效正则")
}

fn key_assignment() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let key_word = format!(
            "[A-Za-z0-9_-]*(?:{})[A-Za-z0-9_-]*",
            table().key_names.join("|")
        );
        RegexBuilder::new(&format!(r"(?:{key_word})\s*[:=]"))
            .case_insensitive(true)
            .build()
            .expect("shared/redaction-patterns.json 的 key_names 无效")
    })
}

fn token_patterns() -> &'static Vec<Regex> {
    static RE: OnceLock<Vec<Regex>> = OnceLock::new();
    RE.get_or_init(|| table().token_patterns.iter().map(build).collect())
}

fn line_patterns() -> &'static Vec<Regex> {
    static RE: OnceLock<Vec<Regex>> = OnceLock::new();
    RE.get_or_init(|| table().line_patterns.iter().map(build).collect())
}

/// 可能带凭证的行：整行隐去，不做“只遮住值”的猜测。
fn looks_secret(text: &str) -> bool {
    key_assignment().is_match(text)
        || token_patterns().iter().any(|pattern| pattern.is_match(text))
        || line_patterns().iter().any(|pattern| pattern.is_match(text))
}

/// 一行引擎输出：截断到上限；看起来带凭证就整行隐去。
pub fn line(raw: &str) -> String {
    let text: String = raw.chars().take(LINE_LIMIT).collect();
    if looks_secret(&text) {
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
        assert_eq!(line("ghp_short"), "[已隐藏：可能含凭证]");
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
