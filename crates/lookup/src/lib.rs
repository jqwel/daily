//! 全站英文候选位图。每列表示一个字母，每个块包含 32 条候选。
#![cfg_attr(target_arch = "wasm32", no_std)]

pub mod sources;
pub mod routing;

#[cfg(target_arch = "wasm32")]
/// # Safety
/// 仅接受宿主从 memory.grow 新增、没有其他活跃引用的内存。
unsafe fn workspace<'a>(start: usize, words: usize) -> Option<&'a mut [u32]> {
    let bytes = core::arch::wasm32::memory_size(0).checked_mul(65536)?;
    if start < 65536 || !start.is_multiple_of(4) || bytes.checked_sub(start)? / 4 < words {
        return None;
    }
    Some(unsafe { core::slice::from_raw_parts_mut(start as *mut u32, words) })
}

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

pub fn select(bits: &[u32], out: &mut [u32], letters: u32, fuzzy: bool) -> usize {
    let blocks = bits.len() / 26;
    assert_eq!(bits.len(), 26 * blocks);
    assert!(out.len() >= blocks * 32);
    let mut n = 0;
    for i in 0..blocks {
        let (mut all, mut missing) = (u32::MAX, 0);
        let mut mask = letters & ((1 << 26) - 1);
        while mask != 0 {
            let b = bits[mask.trailing_zeros() as usize * blocks + i];
            missing = (missing & b) | (all & !b);
            all &= b;
            mask &= mask - 1;
        }
        let mut hits = if fuzzy { all | missing } else { all };
        while hits != 0 {
            out[n] = (i * 32 + hits.trailing_zeros() as usize) as u32;
            n += 1;
            hits &= hits - 1;
        }
    }
    n
}

#[cfg(target_arch = "wasm32")]
/// # Safety
/// 浏览器只能传入独占的新扩展内存，前 26 列为位图，后 32 列为输出。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn select_rows(
    start: usize,
    blocks: usize,
    letters: u32,
    fuzzy: u32,
) -> usize {
    if blocks > 125_000 {
        return usize::MAX;
    }
    let Some(data) = (unsafe { workspace(start, blocks * 58) }) else {
        return usize::MAX;
    };
    let (bits, output) = data.split_at_mut(blocks * 26);
    select(bits, output, letters, fuzzy != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wildcard_and_tail() {
        let mut bits = [0; 52];
        bits[0] = 3;
        bits[2] = 6;
        bits[1] = 1;
        let mut out = [0; 64];
        let n = select(&bits, &mut out, 3, false);
        assert_eq!(&out[..n], &[1]);
        let n = select(&bits, &mut out, 3, true);
        assert_eq!(&out[..n], &[0, 1, 2, 32]);
    }
}
