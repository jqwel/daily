//! 根据本地推送目标试打包。可按需刷新本地位图，不改引用、不连接远端。
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use std::{
    io::{self, Write},
    path::Path,
    process::{Command, Stdio},
};

const OPTIONS: [&str; 4] = ["-c", "pack.useBitmaps=true", "-c", "push.useBitmaps=true"];
const REVIEW_BYTES: u64 = 20_000_000;
pub(crate) const MAX_BYTES: u64 = 30_000_000;

fn git(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(root).env("GIT_NO_LAZY_FETCH", "1");
    cmd
}

fn read(root: &Path, args: &[&str]) -> Result<String> {
    let output = git(root).args(args).output()?;
    ensure!(
        output.status.success(),
        "git {} 失败，{}",
        args[0],
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(String::from_utf8(output.stdout)?.trim_end().to_owned())
}

// 工作区包含待新增文件，已删除的跟踪文件不会进入下次提交。符号链接只计链接本身。
pub fn check_size(root: &Path) -> Result<()> {
    let names = read(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--deduplicate",
        ],
    )?;
    let files = names
        .par_split_terminator('\0')
        .map(|name| -> Result<_> {
            match std::fs::symlink_metadata(root.join(name)) {
                Ok(meta) if !meta.is_dir() => Ok(Some((meta.len(), name))),
                Ok(_) => Ok(None),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(e).context(name.to_owned()),
            }
        })
        .collect::<Result<Vec<_>>>()?;
    let mut count = 0usize;
    let mut largest = None;
    let mut review = Vec::new();
    let mut large = Vec::new();
    for (size, name) in files.into_iter().flatten() {
        count += 1;
        largest = largest.max(Some((size, name)));
        if size >= REVIEW_BYTES {
            let list = if size > MAX_BYTES {
                &mut large
            } else {
                &mut review
            };
            list.push(format!("{name}（{size} 字节）"));
        }
    }
    if !review.is_empty() {
        review.sort();
        println!(
            "以下文件已达到 20 MB，请评估是否需要分片。此提示不阻止提交。\n{}",
            review.join("\n")
        );
    }
    large.sort();
    ensure!(
        large.is_empty(),
        "以下文件超过 30 MB，请先分片。\n{}",
        large.join("\n")
    );
    if let Some((size, name)) = largest {
        println!("已检查 {count} 个文件，最大文件 {name}（{size} 字节）。");
    }
    Ok(())
}

// 复用构建清单已读取的大小，只有超限时才需要 Git 区分本地语料。
pub(crate) fn check_input(root: &Path, file: &str, bytes: u64) -> Result<()> {
    if bytes > MAX_BYTES && root.join(".git").exists() {
        let ignored = git(root)
            .args(["check-ignore", "--quiet", "--", file])
            .status()?;
        ensure!(
            ignored.success(),
            "文件超过 30 MB，请先分片。{file}（{bytes} 字节）"
        );
    }
    Ok(())
}

// 检查本次将新增的所有对象，包括提交后又被删除的文件，已推送的旧版本不计入。
fn check_pending(root: &Path, old: &str, head: &str) -> Result<()> {
    let range = format!("{old}..{head}");
    let output = read(
        root,
        &[
            "rev-list",
            "--objects",
            "--no-object-names",
            "--filter-print-omitted",
            &format!("--filter=blob:limit={}", MAX_BYTES + 1),
            &range,
        ],
    )?;
    let large = output
        .lines()
        .filter_map(|line| line.strip_prefix('~'))
        .collect::<std::collections::HashSet<_>>();
    if !large.is_empty() {
        let paths = read(
            root,
            &[
                "-c",
                "core.quotePath=false",
                "rev-list",
                "--objects",
                &range,
            ],
        )?;
        let entries = paths
            .lines()
            .filter(|line| {
                line.split_once(' ')
                    .is_some_and(|(id, _)| large.contains(id))
            })
            .collect::<Vec<_>>();
        anyhow::bail!(
            "待推送提交含超过 30 MB 的文件，请先分片并整理本地提交。\n{}",
            entries.join("\n")
        );
    }
    Ok(())
}

// 位图文件存在也可能没有覆盖上次推送的提交，按实际排除端验证。
fn has_bitmap(root: &Path, old: &str) -> Result<bool> {
    Ok(git(root)
        .args(OPTIONS)
        .args(["rev-list", "--test-bitmap", old])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success())
}

// 只在明确要求时增量打包。复核同一提交，避免把 Git 命令成功当成位图可用。
fn prepare_bitmap(
    root: &Path,
    old: &str,
    label: &str,
    refresh: bool,
    compression: u8,
) -> Result<()> {
    if has_bitmap(root, old)? {
        return Ok(());
    }
    if !refresh {
        println!("未确认 {label} 有可用位图，当前包可能重复包含远端已有文件。");
        println!("如需刷新本地位图并重测，请运行以下命令。");
        println!(
            "cargo run --quiet --release --locked -p daily -- push-preview --refresh-bitmaps --compression {compression}"
        );
        return Ok(());
    }
    println!("未检测到覆盖 {label} 的可用位图，正在刷新本地多包索引和位图…");
    // push 可直接复用本地打包结果，新对象首次入包时就采用同一压缩等级。
    read(
        root,
        &[
            "-c",
            &format!("pack.compression={compression}"),
            "repack",
            "--write-midx",
            "--write-bitmap-index",
        ],
    )?;
    ensure!(has_bitmap(root, old)?, "刷新后仍无法验证 {label} 的位图");
    println!("已验证 {label} 的位图，正在本地试打包…");
    Ok(())
}

// 与 push 一样，用接收端已有的提交作排除端。二进制流直接计数，不落盘也不整包驻留。
fn measure(root: &Path, old: &str, head: &str, options: &[&str]) -> Result<u64> {
    let mut child = git(root)
        .args(options)
        .args([
            "pack-objects",
            "--revs",
            "--thin",
            "--delta-base-offset",
            "--stdout",
            "--quiet",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let bytes = (|| -> io::Result<u64> {
        writeln!(child.stdin.take().unwrap(), "^{old}\n{head}")?;
        io::copy(&mut child.stdout.take().unwrap(), &mut io::sink())
    })();
    if bytes.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    let bytes = bytes?;
    ensure!(status.success() && bytes > 0, "Git 试打包失败");
    Ok(bytes)
}

fn command(
    remote: &str,
    branch: &str,
    target: &str,
    old: &str,
    head: &str,
    diverged: bool,
    options: &[&str],
) -> Result<String> {
    // 输出需能直接复制到 Bash、PowerShell 和 cmd。拒绝拼入 shell 元字符及异名目标。
    for name in [remote, branch] {
        ensure!(
            !name.is_empty()
                && !name.starts_with('-')
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._/-".contains(&b)),
            "分支或远端名称需手动转义"
        );
    }
    ensure!(
        target == format!("refs/remotes/{remote}/{branch}"),
        "推送目标不是同名远程分支"
    );
    for oid in [old, head] {
        ensure!(
            matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit()),
            "提交编号无效"
        );
    }
    let dest = format!("refs/heads/{branch}");
    let lease = if diverged {
        format!(" --force-with-lease={dest}:{old}")
    } else {
        String::new()
    };
    Ok(format!(
        "git {} push --thin{lease} {remote} {head}:{dest}",
        options.join(" ")
    ))
}

pub fn run(root: &Path, refresh_bitmaps: bool, compression: u8) -> Result<()> {
    let branch = read(root, &["symbolic-ref", "--quiet", "HEAD"])?;
    let target = read(
        root,
        &["rev-parse", "--verify", "--symbolic-full-name", "@{push}"],
    )?;
    let remote = read(
        root,
        &["for-each-ref", "--format=%(push:remotename)", &branch],
    )?;
    let name = branch
        .strip_prefix("refs/heads/")
        .context("当前不是本地分支")?;
    let label = target
        .strip_prefix("refs/remotes/")
        .context("未找到远程跟踪分支")?;
    let old = read(root, &["rev-parse", "--verify", &target])?;
    let head = read(root, &["rev-parse", "--verify", &branch])?;
    if head == old {
        println!("当前提交与本地 {label} 一致，无需上传。");
        return Ok(());
    }
    let counts = read(
        root,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{old}...{head}"),
        ],
    )?;
    let (behind, ahead) = counts.split_once('\t').context("Git 提交差异无效")?;
    ensure!(
        ahead.parse::<u64>()? > 0,
        "当前分支落后于本地 {label}，请先核对远端提交"
    );
    let diverged = behind.parse::<u64>()? > 0;
    let level = format!("pack.compression={compression}");
    let mut options = OPTIONS.to_vec();
    options.extend(["-c", &level]);
    let cmd = command(&remote, name, &target, &old, &head, diverged, &options)?;
    check_pending(root, &old, &head)?;
    if (refresh_bitmaps || diverged)
        && let Err(error) = prepare_bitmap(root, &old, label, refresh_bitmaps, compression)
    {
        eprintln!("警告，位图检查或刷新失败，将按当前状态试打包，上传量可能偏大。\n{error:#}");
    }
    let bytes = measure(root, &old, &head, &options)?;
    let size = if bytes < 10_000 {
        "< 0.01".to_owned()
    } else {
        format!("{:.2}", bytes as f64 / 1e6)
    };
    println!("预计 push 需上传 {size} MB（本地试打包 {bytes} 字节，基于 {label}）");
    println!("审核后可手动推送本次提交至 {label}，命令尚未执行。\n{cmd}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn same_branch_and_pinned_history_only() {
        let base = "1".repeat(40);
        let tip = "2".repeat(40);
        let preview = |remote, branch, target, rewrite| {
            command(remote, branch, target, &base, &tip, rewrite, &OPTIONS)
        };
        let target = "refs/remotes/origin/codex/a";
        let cmd = preview("origin", "codex/a", target, true).unwrap();
        assert!(cmd.contains("pack.useBitmaps=true -c push.useBitmaps=true push --thin"));
        assert!(cmd.ends_with(&format!(
            "--force-with-lease=refs/heads/codex/a:{base} origin {tip}:refs/heads/codex/a"
        )));
        assert!(
            !preview("origin", "codex/a", target, false)
                .unwrap()
                .contains("--force")
        );
        assert!(preview("origin", "main", target, true).is_err());
        assert!(preview("-u", "main", "refs/remotes/-u/main", true).is_err());
        assert!(preview("origin", "a&b", "refs/remotes/origin/a&b", true).is_err());
    }
}
