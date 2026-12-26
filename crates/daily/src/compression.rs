//! 站内原文与离线索引共用 zlib 数据流。解码时检查完整结束标记、校验和及输出上限。
use anyhow::{Result, ensure};
use flate2::{Compression, Decompress, FlushDecompress, Status, write::ZlibEncoder};
use std::io::Write;

pub fn encode(input: &[u8], level: u32) -> Result<Vec<u8>> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::new(level));
    encoder.write_all(input)?;
    let compressed = encoder.finish()?;
    ensure!(
        decode(&compressed, input.len())? == input,
        "压缩回读结果不一致"
    );
    Ok(compressed)
}

pub fn decode(bytes: &[u8], limit: usize) -> Result<Vec<u8>> {
    let mut decoder = Decompress::new(true);
    let mut output = Vec::with_capacity(limit.min(bytes.len().saturating_mul(4)).max(1));
    loop {
        let offset = usize::try_from(decoder.total_in())?;
        let prev = output.len();
        if output.capacity() == prev {
            output.reserve_exact((limit + 1 - prev).min(prev.max(1024)));
        }
        let status =
            decoder.decompress_vec(&bytes[offset..], &mut output, FlushDecompress::None)?;
        ensure!(output.len() <= limit, "解压超出大小限制");
        if status == Status::StreamEnd {
            ensure!(decoder.total_in() == bytes.len() as u64, "压缩流有多余内容");
            return Ok(output);
        }
        ensure!(
            decoder.total_in() > offset as u64 || output.len() > prev,
            "压缩流不完整"
        );
    }
}

#[test]
fn rejects_damage_and_expansion() {
    let bytes = vec![b'x'; 65537];
    let mut block = encode(&bytes, 6).unwrap();
    assert!(decode(&block, 65536).is_err());
    assert!(decode(&block[..block.len() - 1], 65537).is_err());
    block.push(0);
    assert!(decode(&block, 65537).is_err());
    block.pop();
    block[3] ^= 1;
    assert!(decode(&block, 65537).is_err());
    assert!(decode(&[], 1).is_err());
}
