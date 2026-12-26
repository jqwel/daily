//! 静态站点的分片寻址。浏览器只需传入一个 16 字节槽，输出为文件名里的摘要。

// 二元组按 UTF-16 划分，边界处的半个代理对按原码元参与散列，与构建器一致。
pub fn bucket(word: &[u16], count: u32) -> Option<u32> {
    char::decode_utf16(word.iter().copied())
        .map(|ch| ch.map_or_else(|e| u32::from(e.unpaired_surrogate()), u32::from))
        .fold(0u32, |h, code| h.wrapping_mul(31).wrapping_add(code))
        .checked_rem(count)
}

pub fn decode(input: &[u8; 16]) -> Option<[u8; 24]> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut result = [0; 24];
    for (block, output) in input
        .as_chunks::<4>()
        .0
        .iter()
        .zip(result.as_chunks_mut::<6>().0)
    {
        let mut value = 0u32;
        for &ch in block {
            let digit = match ch {
                b'A'..=b'Z' => ch - b'A',
                b'a'..=b'z' => ch - b'a' + 26,
                b'0'..=b'9' => ch - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return None,
            };
            value = (value << 6) | u32::from(digit);
        }
        for dst in output.iter_mut().rev() {
            *dst = HEX[(value & 15) as usize];
            value >>= 4;
        }
    }
    Some(result)
}

/// 原地把有符号差值还原为行号，0 是有效位置。
pub fn expand(deltas: &mut [u32]) -> bool {
    let mut position = 0u32;
    for delta in deltas {
        let Some(next) = position.checked_add_signed(*delta as i32) else {
            return false;
        };
        *delta = next;
        position = next;
    }
    true
}

#[cfg(target_arch = "wasm32")]
mod bridge {
    use super::*;

    /// # Safety
    /// 调用方提供独占的、由 memory.grow 新增的字对齐工作区。
    unsafe fn bytes<'a>(start: usize, len: usize) -> Option<&'a mut [u8]> {
        let words = unsafe { crate::workspace(start, len.div_ceil(4)) }?;
        Some(unsafe { core::slice::from_raw_parts_mut(words.as_mut_ptr().cast(), len) })
    }

    /// # Safety
    /// 调用方提供独占的、字对齐的有符号差值数组，长度以 32 位字计。
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn expand_positions(start: usize, len: usize) -> bool {
        unsafe { crate::workspace(start, len) }.is_some_and(expand)
    }

    /// # Safety
    /// 前 16 字节为 Base64 输入，24 字节工作区由宿主独占。
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn route_hash(start: usize) -> bool {
        let Some(buf) = (unsafe { bytes(start, 24) }) else {
            return false;
        };
        let Some(hash) = decode(buf[..16].try_into().unwrap()) else {
            return false;
        };
        buf.copy_from_slice(&hash);
        true
    }

    /// # Safety
    /// 宿主传入独占、字对齐的 UTF-16 工作区，len 以码元计。无效输入以 -1 表示。
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn word_bucket(start: usize, len: usize, count: u32) -> i32 {
        if count > 65536 {
            return -1;
        }
        let Some(words) = (unsafe { crate::workspace(start, len.div_ceil(2)) }) else {
            return -1;
        };
        let units = unsafe { core::slice::from_raw_parts(words.as_ptr().cast::<u16>(), len) };
        bucket(units, count).map_or(-1, |n| n as i32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_positions() {
        let mut input = [0, 8, (-3i32) as u32, 0];
        assert!(expand(&mut input));
        assert_eq!(input, [0, 8, 5, 5]);
        assert!(expand(&mut []));
        assert!(!expand(&mut [u32::MAX]));
        assert!(!expand(&mut [i32::MAX as u32, i32::MAX as u32, 2]));
    }
    #[test]
    fn routes_and_invalid_bytes() {
        assert_eq!(
            decode(b"AAECAwQFBgcICQr/"),
            Some(*b"000102030405060708090aff")
        );
        assert_eq!(
            decode(b"////////////////"),
            Some(*b"ffffffffffffffffffffffff")
        );
        assert_eq!(decode(b"AAECAwQFBgcICQr="), None);
    }
    #[test]
    fn utf16_and_wrapping() {
        let units = |s: &str| s.encode_utf16().collect::<Vec<_>>();
        assert_eq!(bucket(&units("open line"), 1024), Some(10));
        assert_eq!(bucket(&units("citizens"), 1024), Some(523));
        assert_eq!(bucket(&units("😀"), 65536), Some(0xf600));
        assert_eq!(bucket(&[0xde94, b';' as u16], 256), Some(39));
        assert_eq!(bucket(&[0xd800], 65536), Some(0xd800));
        assert_eq!(bucket(&[], 128), Some(0));
        assert_eq!(bucket(&units("a"), 0), None);
    }
}
