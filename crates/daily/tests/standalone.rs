//! 可执行文件的回归。用独立的站点根目录，子进程不继承外部解释器的搜索路径。
use anyhow::{Context, Result};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    path::Path,
    process::{Child, Command, Stdio},
    time::Duration,
};
use tempfile::TempDir;
fn fixture() -> Result<TempDir> {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
    fs::create_dir_all(&base)?;
    let dir = tempfile::Builder::new()
        .prefix("standalone-")
        .tempdir_in(base)?;
    fs::create_dir(dir.path().join("shared"))?;
    fs::write(
        dir.path().join("shared/words.js"),
        "const dailyWords = {};\n",
    )?;
    Ok(dir)
}
fn binary(root: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_daily"));
    command
        .current_dir(root)
        .env("PATH", "")
        .env_remove("NODE_PATH");
    command
}
struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn request(addr: &str, method: &str, path: &str, origin: &str, body: &str) -> Result<String> {
    let mut conn = TcpStream::connect(addr)?;
    conn.set_read_timeout(Some(Duration::from_secs(5)))?;
    write!(
        conn,
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{origin}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )?;
    let mut response = String::new();
    conn.read_to_string(&mut response)?;
    Ok(response)
}

#[test]
fn preview_and_feedback_without_external_runtime() -> Result<()> {
    let dir = fixture()?;
    fs::write(dir.path().join("index.html"), "<head></head>\n")?;
    let mut child = Server(
        binary(dir.path())
            .args(["serve", "--port", "0"])
            .stdout(Stdio::piped())
            .spawn()?,
    );
    let mut banner = String::new();
    BufReader::new(child.0.stdout.take().context("服务输出不可用")?).read_line(&mut banner)?;
    let addr = banner
        .trim()
        .split_once("http://")
        .context("启动失败")?
        .1
        .trim_end_matches('/');
    let home = request(addr, "GET", "/", addr, "")?;
    assert!(home.starts_with("HTTP/1.1 200") && home.contains("daily-local-review"));
    let api = "/api/word-revisions";
    let body = r#"{"word":" Copper "}"#;
    assert!(request(addr, "POST", api, "example.invalid", body)?.starts_with("HTTP/1.1 403"));
    assert!(request(addr, "POST", api, addr, body)?.starts_with("HTTP/1.1 201"));
    assert!(request(addr, "POST", api, addr, body)?.contains(r#""added":false"#));
    assert!(request(addr, "GET", api, addr, "")?.contains(r#"["copper"]"#));
    assert!(request(addr, "DELETE", api, addr, body)?.contains(r#""removed":true"#));
    assert!(request(addr, "GET", "/todo/word-revisions.md", addr, "")?.starts_with("HTTP/1.1 404"));
    Ok(())
}

#[test]
fn failed_build_releases_publication_queue() -> Result<()> {
    let dir = fixture()?;
    let result = binary(dir.path()).args(["build", "--full"]).output()?;
    assert!(!result.status.success());
    let result = binary(dir.path()).args(["claim", "list"]).output()?;
    assert!(result.status.success());
    assert_eq!(String::from_utf8(result.stdout)?.trim(), "[]");
    Ok(())
}

#[test]
fn push_preview_refreshes_only_missing_bitmaps_and_preserves_refs() -> Result<()> {
    let dir = fixture()?;
    let root = dir.path();
    let run = |program: &str, args: &[&str]| -> Result<String> {
        let mut cmd = Command::new(program);
        // 即使测试由 Git 钩子启动，也只操作临时仓库。
        for (name, _) in std::env::vars_os() {
            if name.to_string_lossy().starts_with("GIT_") {
                cmd.env_remove(name);
            }
        }
        let out = cmd
            .current_dir(root)
            .env("GIT_DIR", ".git")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", root.join("empty.config"))
            .env("GIT_ALLOW_PROTOCOL", "")
            .args(args)
            .output()?;
        anyhow::ensure!(
            out.status.success(),
            "{args:?} {}",
            String::from_utf8_lossy(&out.stderr)
        );
        Ok(String::from_utf8(out.stdout)?.trim_end().to_owned())
    };
    let git = |args: &[&str]| run("git", args);
    git(&["init", "--template=", "-b", "main"])?;
    git(&["config", "user.name", "Local"])?;
    git(&["config", "user.email", "test@example.invalid"])?;
    git(&["remote", "add", "origin", "./offline-only"])?;
    git(&["config", "branch.main.remote", "origin"])?;
    git(&["config", "branch.main.merge", "refs/heads/main"])?;
    git(&["commit", "--allow-empty", "-m", "test: 本地提交"])?;
    let old = git(&["commit-tree", "HEAD^{tree}", "-m", "test: 远端提交"])?;
    git(&["update-ref", "refs/remotes/origin/main", &old])?;
    let refs = git(&["show-ref"])?;
    let head = git(&["rev-parse", "HEAD"])?;
    let daily = env!("CARGO_BIN_EXE_daily");
    let preview = || run(daily, &["push-preview", "--refresh-bitmaps"]);
    assert!(run(daily, &["push-preview"])?.contains("未确认"));
    let first = preview()?;
    assert!(first.contains("已验证 origin/main 的位图"));
    git(&["rev-list", "--test-bitmap", &old])?;
    let again = preview()?;
    assert!(again.starts_with("预计 push 需上传"));
    assert!(
        run(daily, &["push-preview", "--compression", "6"])?
            .contains("-c pack.compression=6 push --thin")
    );
    for output in [first, again] {
        assert!(output.contains("-c pack.compression=9 push --thin"));
        assert!(output.ends_with(&format!(
            "--force-with-lease=refs/heads/main:{old} origin {head}:refs/heads/main"
        )));
    }
    assert_eq!(git(&["show-ref"])?, refs);
    let large = root.join("over limit.bin");
    fs::write(root.join(".gitignore"), "ignored.bin\n")?;
    fs::File::create(root.join("ignored.bin"))?.set_len(30_000_001)?;
    fs::File::create(root.join("below.bin"))?.set_len(19_999_999)?;
    assert!(!run(daily, &["check-size"])?.contains("评估是否需要分片"));
    fs::File::create(root.join("review.bin"))?.set_len(20_000_000)?;
    let notice = run(daily, &["check-size"])?;
    assert!(notice.contains("评估是否需要分片") && notice.contains("不阻止提交"));
    fs::File::create(&large)?.set_len(30_000_000)?;
    let report = run(daily, &["check-size"])?;
    let (warnings, _) = report.split_once("已检查").context("缺少检查摘要")?;
    assert!(warnings.contains("review.bin（20000000 字节）"));
    assert!(warnings.contains("over limit.bin（30000000 字节）"));
    assert!(!warnings.contains("below.bin") && !warnings.contains("ignored.bin"));
    git(&["add", "over limit.bin"])?;
    git(&["commit", "-m", "test: 单文件上限"])?;
    assert!(run(daily, &["push-preview"])?.contains("push --thin"));
    fs::File::create(&large)?.set_len(30_000_001)?;
    let error = run(daily, &["check-size"]).unwrap_err().to_string();
    assert!(error.contains("over limit.bin（30000001 字节）"));
    assert!(!error.contains("review.bin"));
    git(&["add", "over limit.bin"])?;
    git(&["commit", "-m", "test: 超过上限"])?;
    fs::write(&large, "small\n")?;
    git(&["add", "over limit.bin"])?;
    git(&["commit", "-m", "test: 缩小文件"])?;
    assert!(run(daily, &["check-size"]).is_ok());
    assert!(
        run(daily, &["push-preview"])
            .unwrap_err()
            .to_string()
            .contains("over limit.bin")
    );
    Ok(())
}
