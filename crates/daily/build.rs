//! 仅发布规则、输入解析和锁定依赖会改变站点。排除服务及 Git 辅助工具的重新链接。
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path};

fn add(hash: &mut Sha256, path: &Path) -> io::Result<()> {
    if path.is_dir() {
        let mut entries = fs::read_dir(path)?
            .map(|entry| entry.map(|item| item.path()))
            .collect::<io::Result<Vec<_>>>()?;
        entries.sort();
        for entry in entries {
            if !matches!(
                entry.to_str().map(|s| s.replace('\\', "/")).as_deref(),
                Some("src/push_preview.rs" | "src/server.rs" | "src/claim.rs" | "src/prepare.rs")
            ) {
                add(hash, &entry)?;
            }
        }
    } else {
        let data = fs::read(path)?;
        hash.update(path.to_string_lossy().replace('\\', "/"));
        hash.update([0]);
        hash.update((data.len() as u64).to_le_bytes());
        hash.update(data);
    }
    Ok(())
}

fn main() -> io::Result<()> {
    let mut hash = Sha256::new();
    for file in [
        "src",
        "build.rs",
        "Cargo.toml",
        "../../Cargo.toml",
        "../../Cargo.lock",
    ] {
        println!("cargo:rerun-if-changed={file}");
        add(&mut hash, Path::new(file))?;
    }
    println!("cargo:rustc-env=DAILY_ENGINE={:x}", hash.finalize());
    Ok(())
}
