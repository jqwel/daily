//! 译文优先的连续区间和稀疏同句编号。只保存每组首条与下一条的下标，翻页时再展开。
const VISITED: u32 = 1 << 31;
const END: u32 = u32::MAX;

/// 区间已按展示顺序排列。编号 0 代表独立原句，其余编号从 1 开始。
/// 输出的首条与后继均使用从 0 开始的原始行号，END 表示链尾。
pub fn group(
    spans: &[u32],
    keys: &mut [u32],
    heads: &mut [u32],
    tails: &mut [u32],
) -> Option<usize> {
    if keys.len() >= VISITED as usize
        || tails.len() > keys.len()
        || keys.len() != heads.len()
        || !spans.len().is_multiple_of(2)
    {
        return None;
    }
    tails.fill(END);
    let mut count = 0;
    let mut visited = 0;
    for &[start, end] in spans.as_chunks::<2>().0 {
        if end as usize > keys.len() || start >= end {
            return None;
        }
        for i in start..end {
            let key = core::mem::replace(&mut keys[i as usize], END);
            let first = if key == 0 {
                true
            } else {
                let last = tails.get_mut((key - 1) as usize)?;
                let prev = core::mem::replace(last, i);
                if prev == END {
                    true
                } else {
                    keys[prev as usize] = i | VISITED;
                    false
                }
            };
            if first {
                heads[count] = i;
                count += 1;
            }
            visited += 1;
        }
    }
    for link in keys.iter_mut() {
        if *link != END {
            *link &= !VISITED;
        }
    }
    (visited == keys.len()).then_some(count)
}

/// 一次解开整条增量流，拒绝截断、多余的数字和超过 u32 的累计偏移。
pub fn decode(bytes: &[u8], offsets: &mut [u32]) -> Option<()> {
    (unpack(bytes, offsets, false)? == offsets.len()).then_some(())
}

// 词典的稳定槽位采用 ZigZag，有符号差值允许顺序回跳，最终位置始终非负。
pub fn unpack(bytes: &[u8], offsets: &mut [u32], signed: bool) -> Option<usize> {
    let cap = offsets.len();
    let mut out = offsets.iter_mut();
    let (mut offset, mut shift, mut delta) = (0u32, 0, 0u32);
    for &byte in bytes {
        if shift == 28 && byte > 15 {
            return None;
        }
        delta |= u32::from(byte & 127) << shift;
        if byte < 128 {
            offset = if signed {
                offset.checked_add_signed(((delta >> 1) as i32) ^ -((delta & 1) as i32))?
            } else {
                offset.checked_add(delta)?
            };
            *out.next()? = offset;
            shift = 0;
            delta = 0;
        } else {
            shift += 7;
        }
    }
    (shift == 0).then_some(cap - out.len())
}

// 两个有序位置表按词内偏移求交。首对字母未必从零开始，临时位置可为负数。
pub fn intersect(left: &mut [i32], right: &[i32], offset: i32) -> usize {
    let mut remaining = right.iter().copied().peekable();
    let mut kept = 0;
    for i in 0..left.len() {
        let target = i64::from(left[i]) + i64::from(offset);
        while remaining.peek().is_some_and(|v| i64::from(*v) < target) {
            remaining.next();
        }
        if remaining.next_if(|v| i64::from(*v) == target).is_some() {
            left[kept] = left[i];
            kept += 1;
        }
    }
    kept
}

// region:Wasm
#[cfg(target_arch = "wasm32")]
/// # Safety
/// 独占输入字节和紧随其后的对齐输出区，每个输入字节最多解出一个位置。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn decode_list(start: usize, len: usize, signed: bool) -> usize {
    if len > 8_000_000 {
        return usize::MAX;
    }
    let prefix = len.div_ceil(4);
    let Some(data) = (unsafe { super::workspace(start, prefix + len) }) else {
        return usize::MAX;
    };
    let (input, output) = data.split_at_mut(prefix);
    let bytes = unsafe { core::slice::from_raw_parts(input.as_ptr().cast::<u8>(), len) };
    unpack(bytes, output, signed).unwrap_or(usize::MAX)
}

#[cfg(target_arch = "wasm32")]
/// # Safety
/// 独占工作区由左右两张位置表组成，结果在左表原地写回。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn intersect_lists(
    start: usize,
    left: usize,
    right: usize,
    offset: i32,
) -> usize {
    if left > 8_000_000 || right > 8_000_000 {
        return usize::MAX;
    }
    let Some(data) = (unsafe { super::workspace(start, left + right) }) else {
        return usize::MAX;
    };
    let items =
        unsafe { core::slice::from_raw_parts_mut(data.as_mut_ptr().cast::<i32>(), data.len()) };
    let (a, b) = items.split_at_mut(left);
    intersect(a, b, offset)
}

#[cfg(target_arch = "wasm32")]
/// # Safety
/// 宿主独占新扩展的内存，按区间、编号、首条、链尾依次布局。编号区原地转为后继。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn group_rows(
    start: usize,
    spans: usize,
    n: usize,
    distinct: usize,
) -> usize {
    if n > 2_000_000 || distinct > n || spans > n * 2 {
        return usize::MAX;
    }
    let Some(data) = (unsafe { super::workspace(start, spans + n * 2 + distinct) }) else {
        return usize::MAX;
    };
    let (ranges, rest) = data.split_at_mut(spans);
    let (keys, rest) = rest.split_at_mut(n);
    let (heads, tails) = rest.split_at_mut(n);
    group(ranges, keys, heads, tails).unwrap_or(usize::MAX)
}

#[cfg(target_arch = "wasm32")]
/// # Safety
/// 输入字节与按四字节对齐的输出区都在宿主独占的扩展内存内。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn decode_offsets(start: usize, bytes: usize, n: usize) -> bool {
    if n > 2_000_000 || bytes > n * 5 {
        return false;
    }
    let prefix = bytes.div_ceil(4);
    let Some(data) = (unsafe { super::workspace(start, prefix + n) }) else {
        return false;
    };
    let (input, output) = data.split_at_mut(prefix);
    let stream = unsafe { core::slice::from_raw_parts(input.as_ptr().cast::<u8>(), bytes) };
    decode(stream, output).is_some()
}
// endregion

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postings_preserve_zero_backward_and_partial_slots() {
        let mut slots = [0; 6];
        assert_eq!(unpack(&[0, 8, 3, 3], &mut slots, true), Some(4));
        assert_eq!(&slots[..4], &[0, 4, 2, 0]);
        assert_eq!(unpack(&[1], &mut slots, true), None);
        assert_eq!(unpack(&[128], &mut slots, false), None);
        assert_eq!(unpack(&[1, 2], &mut slots[..1], false), None);
        assert_eq!(
            unpack(&[255, 255, 255, 255, 15, 1], &mut slots, false),
            None
        );
        assert_eq!(unpack(&[], &mut slots, false), Some(0));
    }
    #[test]
    fn aligned_intersection_preserves_matching_starts() {
        let mut starts = [-3, -2, 0, 1, 5, i32::MAX];
        let n = intersect(&mut starts, &[0, 2, 7, 9], 2);
        assert_eq!(&starts[..n], &[-2, 0, 5]);
        assert_eq!(intersect(&mut starts, &[], 0), 0);
    }

    #[test]
    fn shared_sentences_keep_first_occurrence() {
        let mut keys = [1, 0, 2, 1, 2, 1];
        let mut heads = [0; 6];
        let n = group(
            &[1, 4, 5, 6, 0, 1, 4, 5],
            &mut keys,
            &mut heads,
            &mut [0; 2],
        );
        assert_eq!(n, Some(3));
        assert_eq!(&heads[..3], &[1, 2, 3]);
        assert_eq!(keys, [END, END, 4, 5, END, 0]);
    }

    #[test]
    fn corrupt_spans_and_keys() {
        for ranges in [
            &[1, 2][..],
            &[0, 3],
            &[1, 0],
            &[0],
            &[0, 1, 0, 1],
            &[0, 2, 0, 2],
        ] {
            assert_eq!(group(ranges, &mut [1, 1], &mut [0; 2], &mut [0]), None);
        }
        assert_eq!(group(&[0, 1], &mut [2], &mut [0], &mut [0]), None);
    }

    #[test]
    fn delta_boundaries() {
        let mut values = [0; 3];
        assert_eq!(decode(&[0, 128, 1, 1], &mut values), Some(()));
        assert_eq!(values, [0, 128, 129]);
        for bytes in [&[128][..], &[], &[1, 2], &[255, 255, 255, 255, 16]] {
            assert_eq!(decode(bytes, &mut [0]), None);
        }
        assert_eq!(decode(&[255, 255, 255, 255, 15, 1], &mut [0; 2]), None);
    }
}
