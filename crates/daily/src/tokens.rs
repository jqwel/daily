use anyhow::Result;
use std::io::{BufWriter, Read, Write};

// 沿用站点译文索引的汉字范围。这里只筛选待核文本，不判断译文是否正确。
pub fn has_chinese_text(text: &str) -> bool {
    text.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c))
}

#[test]
fn chinese_text_in_mixed_titles() {
    assert!(has_chinese_text("Viola（中提琴）"));
    assert!(has_chinese_text("\u{3400}"));
    assert!(has_chinese_text("\u{9fff}"));
    assert!(!has_chinese_text("…Viola & Cello！"));
    assert!(!has_chinese_text(""));
}

// 只有词法确定的纯 ASCII 句才走快路径。缩写、标签、数字、特殊引号和非 ASCII
// 整句交还原始 Unicode 规则，避免不同分支分割同一个词。保留首次出现顺序。
pub(crate) fn simple(text: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    scan_simple(text, |word| add(&mut words, word))?;
    Some(words)
}

pub fn is_simple(text: &str) -> bool {
    scan_simple(text, |_| {}).is_some()
}

// 采集阶段仅判断是否可直接传递原句，不提前分配随后还要重新生成的词表。
fn scan_simple(text: &str, mut emit: impl FnMut(&str)) -> Option<()> {
    let bytes = text.as_bytes();
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' => continue,
            b'\'' if i > start && bytes.get(i + 1).is_some_and(u8::is_ascii_alphabetic) => continue,
            b'.' if bytes.get(i + 1).is_some_and(u8::is_ascii_alphabetic) => return None,
            b' ' | b'\t' | b'\r' | b'\n' | b'!' | b'?' | b',' | b'.' | b'"' | b':' | b';'
            | b'(' | b')' => (),
            _ => return None,
        }
        emit(&text[start..i]);
        start = i + 1;
    }
    emit(&text[start..]);
    Some(())
}

fn add(words: &mut Vec<String>, word: &str) {
    if !word.is_empty() && !words.iter().any(|v| v.eq_ignore_ascii_case(word)) {
        words.push(word.to_ascii_lowercase());
    }
}

// 批量处理时逐句写回，避免同时保留两份完整的例句词表。
pub fn tokenize(mut source: impl Read, output: impl Write) -> Result<()> {
    let mut input = String::new();
    source.read_to_string(&mut input)?;
    let mut out = BufWriter::with_capacity(128 * 1024, output);
    out.write_all(b"[")?;
    let rows: Vec<std::borrow::Cow<'_, str>> = serde_json::from_str(&input)?;
    for (i, text) in rows.iter().enumerate() {
        if i > 0 {
            out.write_all(b",")?;
        }
        let value = if text.len() <= 2048 {
            simple(text)
        } else {
            None
        };
        serde_json::to_writer(&mut out, &value)?;
    }
    out.write_all(b"]")?;
    out.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalize_sentence_identity() {
        for (raw, expected) in [
            ("One two", "One two"),
            (" a  b\t c\r\n", "a b c"),
            ("\u{b}a\u{b}b", "a b"),
            ("e\u{301}\u{3000}c", "é c"),
        ] {
            assert_eq!(normalized(raw), expected);
            assert_eq!(is_simple(raw), simple(raw).is_some());
        }
    }
    #[test]
    fn ascii_and_fallback() {
        assert_eq!(
            simple("Don't pick it up. DON'T!").unwrap(),
            ["don't", "pick", "it", "up"]
        );
        assert_eq!(simple("..."), Some(Vec::new()));
        for input in [
            "'Hey'",
            "N.Y.",
            "can't'",
            "a-b",
            "#hi",
            "ABC123",
            "a’b",
            "a\u{0301}",
            "中",
            "\\n",
            "C++",
        ] {
            assert!(simple(input).is_none(), "{input}");
        }
    }
}

use regex::Regex;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

pub fn normalized(text: &str) -> String {
    if text.is_ascii() {
        if !text.starts_with(' ')
            && !text.ends_with(' ')
            && !text.contains("  ")
            && !text.bytes().any(|b| matches!(b, b'\t'..=b'\r'))
        {
            return text.to_owned();
        }
        return text.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    text.nfc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn boundary(ch: Option<char>) -> bool {
    ch.is_none_or(|c| !c.is_alphabetic() && !c.is_numeric())
}

fn ordinary(text: &str, words: &mut Vec<String>) -> String {
    static PLACEHOLDERS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
        [
            (r"^…([MFPS][0-9]+\.[^{}…]+)\}", "{$1}"),
            (r"^…[^{}…]*\}|\{[^{}…]*…$", " "),
            (r"\{[MFPS][0-9]+\.([^{}|]+)\}", " $1 "),
            (r"\[(?:LOCATION|NEWRECRUIT\.(?:FIRST|LAST)_NAME)\]", " "),
            (r"https?://\S+|<[^>]*>|\{[^}]*\}|~[A-Z0-9_]+~|\\[nrt]", " "),
        ]
        .into_iter()
        .map(|(p, r)| (Regex::new(p).unwrap(), r))
        .collect()
    });
    static QUOTE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(^|[^\p{L}\p{N}'])'([^\s'\n](?:[^'\n]*?[^\s'\n])?)'").unwrap()
    });
    static CLIP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:em|im|er|cause|cuz|cos|til|tis|twas|tween|round|bout|n|neath|sup|kay|scuse|gainst|cept|specially|fore|fraid|lil)$").unwrap()
    });
    static TAG: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[@#][\p{Latin}0-9_]+(?:[.-][\p{Latin}0-9_]+)*").unwrap());
    static INITIALS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:[A-Za-z]\.)+[A-Za-z]\.?|[A-Z][a-z]\.[A-Z]\.|[A-Z]{1,4}(?:&[A-Z]{1,4})+|[Cc](?:\+\+|#)").unwrap()
    });
    let mut clean = text.replace(['™', '℠', '®'], " ");
    for (i, (re, repl)) in PLACEHOLDERS.iter().enumerate() {
        if i == 2 {
            clean = clean
                .nfkc()
                .collect::<String>()
                .replace(['’', '‘'], "'")
                .replace(['‐', '‑'], "-");
        }
        if let std::borrow::Cow::Owned(s) = re.replace_all(&clean, *repl) {
            clean = s
        }
    }
    if clean.contains('\'') {
        clean = QUOTE
            .replace_all(&clean, |c: &regex::Captures<'_>| {
                let tail = &clean[c.get(0).unwrap().end()..];
                // 单个字母写成 'W's 时，第二个引号兼作复数撇号。
                if c[2].len() == 1
                    && c[2].as_bytes()[0].is_ascii_alphabetic()
                    && tail
                        .strip_prefix(['s', 'S'])
                        .is_some_and(|rest| boundary(rest.chars().next()))
                {
                    return format!("{}{}'", &c[1], &c[2]);
                }
                if !boundary(tail.chars().next())
                    || CLIP.is_match(c[2].split_whitespace().next().unwrap_or(""))
                {
                    c[0].to_string()
                } else {
                    format!("{}{}", &c[1], &c[2])
                }
            })
            .into_owned();
    }
    for (re, tag) in [(&*TAG, true), (&*INITIALS, false)] {
        if (tag && !clean.contains(['@', '#'])) || (!tag && !clean.contains(['.', '&', '+', '#'])) {
            continue;
        }
        clean = re
            .replace_all(&clean, |c: &regex::Captures<'_>| {
                let m = c.get(0).unwrap();
                let prev = clean[..m.start()].chars().next_back();
                if !tag
                    && boundary(prev)
                    && !boundary(clean[m.end()..].chars().next())
                    && let Some((prefix, suffix)) = m.as_str().rsplit_once('.')
                    && prefix.contains('.')
                {
                    add(words, &prefix.to_lowercase());
                    return format!(" .{suffix}");
                }
                if !boundary(prev)
                    || (tag && matches!(prev, Some('_' | '@' | '#')))
                    || (!tag && !boundary(clean[m.end()..].chars().next()))
                {
                    return c[0].to_string();
                }
                if c[0].chars().any(char::is_alphabetic) {
                    add(words, &c[0].to_lowercase());
                }
                " ".to_owned()
            })
            .into_owned();
    }
    clean
}

pub fn words(text: &str) -> Vec<String> {
    if let Some(fast) = simple(text) {
        return fast;
    }
    static ATOM: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?(?:st|nd|rd|th)|[0-9]+(?:,[0-9]{3})*\.[0-9]+\p{Latin}+|'?[\p{Latin}0-9][\p{Latin}\p{M}0-9]*(?:(?:-'|'-|['-])[\p{Latin}0-9][\p{Latin}\p{M}0-9]*)*'?").unwrap()
    });
    static BASIC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"'?[\p{Latin}0-9][\p{Latin}\p{M}0-9]*(?:(?:-'|'-|['-])[\p{Latin}0-9][\p{Latin}\p{M}0-9]*)*'?").unwrap()
    });
    static LATIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Latin}").unwrap());
    let mut result = Vec::new();
    let cleaned = ordinary(text, &mut result);
    let mut start = 0;
    while let Some(m) = ATOM.find_at(&cleaned, start) {
        let next = cleaned[m.end()..].chars().next();
        let token = if m.as_str().as_bytes()[0].is_ascii_digit()
            && (!boundary(next)
                || matches!(next, Some('\'' | '-'))
                || (m.as_str().contains('.')
                    && !boundary(cleaned[..m.start()].chars().next_back())))
        {
            BASIC.find_at(&cleaned, m.start()).unwrap_or(m)
        } else {
            m
        };
        start = token.end();
        let w = token.as_str().to_lowercase();
        if !LATIN.is_match(&w) {
            continue;
        }
        add(&mut result, &w);
        if let Some(base) = w.strip_suffix('\'') {
            add(&mut result, base);
        }
        if w.contains('-') {
            for part in w.split('-').filter(|p| LATIN.is_match(p)) {
                add(&mut result, part);
            }
        }
    }
    result
}

#[test]
fn quoted_letter_plurals_keep_only_the_inner_apostrophe() {
    assert_eq!(
        words("Oh lighten up, 'W's need love, too! Away we go!"),
        [
            "oh", "lighten", "up", "w's", "need", "love", "too", "away", "we", "go"
        ]
    );
    assert_eq!(words("‘A’s, 'B'S and C's."), ["a's", "b's", "and", "c's"]);
    assert_eq!(words("'W' 'tis 'cause W's"), ["w", "'tis", "'cause", "w's"]);
    assert_eq!(words("'x'shift"), ["'x'shift"]);
}

#[test]
fn full_tokens() {
    assert_eq!(words("N.A.P.ing"), ["n.a.p", "ing"]);
    assert_eq!(
        words("‘round John's 12th C++ U.S. #Hello"),
        ["#hello", "c++", "u.s.", "'round", "john's", "12th"]
    );
    assert_eq!(
        words("…M2.Paris} 'word' {F0.She} [LOCATION]"),
        ["paris", "word", "she"]
    );
    assert_eq!(
        words("non-stop dogs’"),
        ["non-stop", "non", "stop", "dogs'", "dogs"]
    );
}
