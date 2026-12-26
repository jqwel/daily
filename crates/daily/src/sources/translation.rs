use regex::Regex;
use std::sync::LazyLock;

pub fn chinese(s: &str) -> bool {
    static HAN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Han}").unwrap());
    HAN.is_match(s)
}

// 摘录可供页面展示，但同一编号的完整原文必须另有全文译文或专门的中文说明。
pub fn full_translation(label: &str, zh: &str, note: Option<(&str, &str)>) -> bool {
    let (label, text) = note
        .filter(|(kind, _)| kind.contains('译') || *kind == "本站中文说明")
        .unwrap_or((label, zh));
    !label.contains("节译") && chinese(text)
}
