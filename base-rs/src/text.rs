// 按字节上限保留字符串尾部，只在字符边界上切。
// 真机：驱动的输出尾巴和 stderr 尾巴直接按字节下标切，中文正好被劈在中间，
// `text[start..]` 直接 panic，整回合按失败收尾（pi.rs 的两次崩都在这里）。
pub fn tail_bytes(text: &str, max_bytes: usize) -> &str {
    if max_bytes == 0 || text.len() <= max_bytes {
        return if max_bytes == 0 { "" } else { text };
    }
    let mut start = text.len() - max_bytes;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

#[cfg(test)]
mod tests {
    use super::tail_bytes;

    #[test]
    fn a_tail_never_splits_a_character() {
        assert_eq!(tail_bytes("abcdef", 4), "cdef");
        assert_eq!(tail_bytes("abc", 10), "abc");
        assert_eq!(tail_bytes("abc", 0), "");
        // 中文字符占三个字节：切在中间要往后挪到边界，不能 panic。
        let text = "写完 hello lodge";
        let tail = tail_bytes(text, 7);
        assert!(text.ends_with(tail));
        assert!(tail.len() <= 7);
        // emoji 是四个字节：同样的规则。
        let emoji = "ok ✅ done";
        let tail = tail_bytes(emoji, 6);
        assert!(emoji.ends_with(tail));
    }
}
