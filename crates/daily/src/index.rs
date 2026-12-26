use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    collections::HashMap,
    io::{BufRead, BufWriter, Write},
};

#[derive(Default)]
struct Posting {
    previous: u64,
    bytes: Vec<u8>,
}
impl Posting {
    // 与浏览器同用无符号 LEB128，同一词条的单字命中只记一次，首个位置允许为零。
    fn push(&mut self, position: u64) -> Result<()> {
        if !self.bytes.is_empty() && position == self.previous {
            return Ok(());
        }
        let mut delta = position
            .checked_sub(self.previous)
            .ok_or_else(|| anyhow::anyhow!("倒排位置必须单调递增"))?;
        self.previous = position;
        while delta >= 128 {
            self.bytes.push((delta as u8 & 127) | 128);
            delta >>= 7;
        }
        self.bytes.push(delta as u8);
        Ok(())
    }
}

// 按 JavaScript UTF-16 码元建一元、二元位置表，保留首次出现顺序和字段间空位。
pub fn build(input: impl BufRead, stride: u64) -> Result<Vec<(u32, String)>> {
    let mut order = Vec::new();
    let mut table = HashMap::<u32, Posting>::new();
    for line in input.lines() {
        let (id, word, gloss): (u64, String, String) = serde_json::from_str(&line?)?;
        let mut at = id
            .checked_mul(stride)
            .ok_or_else(|| anyhow::anyhow!("位置溢出"))?;
        ensure!(
            stride > 0 && at <= 9_007_199_254_740_991 - stride,
            "位置超出安全整数范围"
        );
        for field in [word, gloss] {
            let mut units = field.encode_utf16().peekable();
            while let Some(ch) = units.next() {
                let mut insert = |key: u32, n: u64| {
                    table
                        .entry(key)
                        .or_insert_with(|| {
                            order.push(key);
                            Posting::default()
                        })
                        .push(n)
                };
                ensure!(ch != 0, "索引不支持空字符");
                insert(u32::from(ch), id)?;
                if let Some(&next) = units.peek() {
                    insert((u32::from(ch) << 16) | u32::from(next), at)?;
                }
                at += 1;
            }
            at += 1;
        }
        ensure!(at <= (id + 1) * stride, "字段超过位置跨度");
    }
    Ok(order
        .into_iter()
        .map(|key| (key, STANDARD.encode(&table[&key].bytes)))
        .collect())
}

pub fn index(stride: u64, input: impl BufRead, output: impl Write) -> Result<()> {
    ensure!((1..=u32::MAX as u64).contains(&stride), "无效跨度");
    let rows = build(input, stride)?;
    let mut out = BufWriter::with_capacity(128 * 1024, output);
    serde_json::to_writer(&mut out, &rows)?;
    out.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_letters_and_utf16_offsets() {
        let rows = build("[0,\"ab\", \"好好\"]\n[2,\"ab\", \"🚢河\"]".as_bytes(), 8).unwrap();
        assert_eq!(rows[0], (97, "AAI=".into()));
        assert_eq!(rows[1], ((97 << 16) | 98, "ABA=".into()));
        assert!(rows.contains(&(u32::from('好'), "AA==".into())));
        assert!(
            rows.iter()
                .any(|(key, v)| *key == 0xdea2_6cb3 && v == "FA==")
        );
        assert!(build("[1,\"abc\", \"\"]".as_bytes(), 4).is_err());
    }
    #[test]
    fn rejects_backwards_positions() {
        let mut posting = Posting::default();
        posting.push(128).unwrap();
        assert_eq!(posting.bytes, [128, 1]);
        assert!(posting.push(1).is_err());
    }
}
