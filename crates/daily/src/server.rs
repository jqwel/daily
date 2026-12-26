//! 仅监听环回地址。静态文件并行读取，待校对条目的读改写串行完成。
use crate::{publish::atomic, spelling};
use anyhow::{Context, Result, ensure};
use percent_encoding::percent_decode_str;
use regex::Regex;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::UNIX_EPOCH,
};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

const HEADING: &str = "## 待校对词汇";
static TITLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#{1,6}(?:\s|$)").unwrap());
static HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<head\b[^>]*>").unwrap());
static EDIT: Mutex<()> = Mutex::new(());
type Failure = (u16, &'static str);
const MISSING: Failure = (404, "文件不存在。");
const ERROR: Failure = (500, "操作失败，请检查本地服务日志。");

// region:Review
fn submit(raw: &[u8]) -> Result<String, Failure> {
    if raw.len() > 4096 {
        return Err((413, "词条过长。"));
    }
    let data: Value = serde_json::from_slice(raw).map_err(|_| (400, "JSON 格式无效。"))?;
    let word = data["word"]
        .as_str()
        .filter(|s| {
            !s.chars()
                .any(|c| c.is_ascii_control() || matches!(c, '\u{2028}' | '\u{2029}'))
        })
        .ok_or((400, "词条必须是单行文本。"))?
        .trim();
    if word.is_empty()
        || word.chars().count() > 180
        || TITLE.is_match(word)
        || TITLE.is_match(&spelling(word))
    {
        return Err((400, "词条格式无效。"));
    }
    Ok(word.to_owned())
}

fn revise(text: &str, change: Option<(&str, bool)>) -> (Value, Option<String>) {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<_> = text.lines().collect();
    while lines.last() == Some(&"") {
        lines.pop();
    }
    let start = lines
        .iter()
        .position(|line| line.trim_end() == HEADING)
        .unwrap_or_else(|| {
            if !lines.is_empty() {
                lines.push("");
            }
            lines.push(HEADING);
            lines.len() - 1
        })
        + 1;
    let mut end = start
        + lines[start..]
            .iter()
            .take_while(|s| !TITLE.is_match(s))
            .count();
    while end > start && lines[end - 1].trim().is_empty() {
        end -= 1;
    }
    let mut seen = HashSet::new();
    let words: Vec<_> = lines[start..end]
        .iter()
        .map(|s| spelling(s))
        .filter(|s| !s.is_empty() && seen.insert(s.clone()))
        .collect();
    let Some((word, add)) = change else {
        return (json!({"words":words}), None);
    };
    let key = spelling(word);
    let changed = seen.contains(&key) != add;
    let data = if add {
        json!({"saved":true,"added":changed})
    } else {
        json!({"saved":true,"removed":changed})
    };
    if !changed {
        return (data, None);
    }
    if add {
        lines.insert(end, word);
    } else {
        for i in (start..end).rev() {
            if spelling(lines[i]) == key {
                lines.remove(i);
            }
        }
        while lines.last().is_some_and(|line| line.trim().is_empty()) {
            lines.pop();
        }
    }
    (data, Some(lines.join(newline) + newline))
}

fn update(root: &Path, change: Option<(&str, bool)>) -> Result<Value> {
    let _guard = EDIT.lock().map_err(|_| anyhow::anyhow!("校对列表不可用"))?;
    let dir = root.join("todo");
    if dir.try_exists()? {
        ensure!(dir.canonicalize()?.starts_with(root), "目录越界");
    }
    let file = dir.join("word-revisions.md");
    let text = if file.try_exists()? {
        ensure!(file.symlink_metadata()?.is_file(), "校对清单路径无效");
        fs::read_to_string(&file)?
    } else {
        include_str!("review-template.txt").to_owned()
    };
    let (data, body) = revise(&text, change);
    if let Some(body) = body {
        fs::create_dir_all(&dir)?;
        atomic(&file, |out| Ok(out.write_all(body.as_bytes())?))?;
    }
    Ok(data)
}
// endregion

// region:Files
fn public(part: &str) -> bool {
    !part.starts_with('.')
        && !part.ends_with(['.', ' '])
        && !matches!(
            part.to_ascii_lowercase().as_str(),
            "todo" | "test-results" | "node_modules" | "target"
        )
        && !part
            .chars()
            .any(|c| c.is_ascii_control() || matches!(c, '\\' | ':'))
}
fn locate(root: &Path, path: &str) -> Result<(PathBuf, bool), Failure> {
    let decoded = percent_decode_str(path)
        .decode_utf8()
        .map_err(|_| (400, "无效路径。"))?;
    let mut file = root.to_owned();
    for part in decoded.split('/').filter(|s| !s.is_empty()) {
        if !public(part) {
            return Err(MISSING);
        }
        file.push(part);
    }
    let directory = file.is_dir();
    if directory {
        file.push("index.html");
    }
    let file = file.canonicalize().map_err(|_| MISSING)?;
    let rel = file.strip_prefix(root).map_err(|_| MISSING)?;
    if !file.is_file() || !rel.iter().all(|part| part.to_str().is_some_and(public)) {
        return Err(MISSING);
    }
    Ok((file, directory))
}

fn mime(file: &Path) -> Option<&'static str> {
    Some(
        match file.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "html" => "text/html; charset=utf-8",
            "js" => "text/javascript; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "json" => "application/json",
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "webp" => "image/webp",
            "jpg" => "image/jpeg",
            "woff2" => "font/woff2",
            "md" => "text/markdown; charset=utf-8",
            "tsv" => "text/tab-separated-values; charset=utf-8",
            "txt" => "text/plain; charset=utf-8",
            "wasm" => "application/wasm",
            _ => return None,
        },
    )
}
// endregion

// region:Http
type Reply = Response<Box<dyn Read + Send>>;
fn header(key: &str, value: &str) -> Header {
    Header::from_bytes(key.as_bytes(), value.as_bytes()).expect("ASCII 响应头")
}
fn request_header<'a>(req: &'a Request, key: &'static str) -> Option<&'a str> {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(key))
        .map(|h| h.value.as_str())
}
fn response(req: &mut Request, root: &Path, port: u16) -> Result<Reply, Failure> {
    let host = request_header(req, "Host").unwrap_or("").to_owned();
    if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
        return Err((403, "仅限本机访问。"));
    }
    let (path, query) = req.url().split_once('?').unwrap_or((req.url(), ""));
    if path == "/api/word-revisions" {
        let data = if req.method() == &Method::Get {
            update(root, None)
        } else {
            let add = match req.method() {
                Method::Post => true,
                Method::Delete => false,
                _ => return Err((405, "请使用 GET、POST 或 DELETE。")),
            };
            if request_header(req, "Origin") != Some(&format!("http://{host}")) {
                return Err((403, "请从本地页面提交。"));
            }
            if request_header(req, "Content-Type").and_then(|v| v.split(';').next())
                != Some("application/json")
            {
                return Err((415, "请提交 JSON。"));
            }
            let mut body = Vec::new();
            req.as_reader()
                .take(4097)
                .read_to_end(&mut body)
                .map_err(|_| ERROR)?;
            update(root, Some((&submit(&body)?, add)))
        }
        .map_err(|e| {
            eprintln!("{e:#}");
            ERROR
        })?;
        return Ok(Response::from_string(data.to_string())
            .with_status_code(if data["added"] == true { 201 } else { 200 })
            .with_header(header("Content-Type", "application/json"))
            .with_header(header("Cache-Control", "no-store"))
            .boxed());
    }
    if !matches!(req.method(), Method::Get | Method::Head) {
        return Err((405, "请求方法无效。"));
    }
    let (file, dir) = locate(root, path)?;
    if dir && !path.ends_with('/') {
        let suffix = if query.is_empty() {
            String::new()
        } else {
            format!("?{query}")
        };
        let url = format!("http://{host}{path}/{suffix}");
        if !url.is_ascii() || url.chars().any(|c| c.is_ascii_control()) {
            return Err((400, "无效路径。"));
        }
        return Ok(Response::empty(308)
            .with_header(header("Location", &url))
            .boxed());
    }
    let mime = mime(&file).ok_or(MISSING)?;
    let mut out = if mime.starts_with("text/html") {
        let html = fs::read_to_string(&file).map_err(|_| ERROR)?;
        let body = HEAD.replace(
            &html,
            r#"$0<meta name="daily-local-review" content="enabled">"#,
        );
        Response::from_string(body.into_owned())
            .with_header(header("Cache-Control", "no-store"))
            .boxed()
    } else {
        let stream = File::open(file).map_err(|_| MISSING)?;
        let meta = stream.metadata().map_err(|_| ERROR)?;
        let time = meta
            .modified()
            .map_err(|_| ERROR)?
            .duration_since(UNIX_EPOCH)
            .map_err(|_| ERROR)?;
        let etag = format!("W/\"{}-{}\"", meta.len(), time.as_nanos());
        let reply = if request_header(req, "If-None-Match") == Some(&etag) {
            Response::empty(304).boxed()
        } else {
            Response::from_file(stream).boxed()
        };
        reply.with_header(header("ETag", &etag))
    };
    out.add_header(header("Content-Type", mime));
    Ok(out)
}
pub fn serve(root: &Path, port: u16) -> Result<()> {
    let root = root.canonicalize()?;
    let server = Server::http(("127.0.0.1", port)).map_err(|err| anyhow::anyhow!("{err}"))?;
    let addr = server.server_addr().to_ip().context("监听地址无效")?;
    println!("本地词条校对已启动 http://{addr}/");
    std::io::stdout().flush()?;
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for mut req in server.incoming_requests() {
                    let mut reply = response(&mut req, &root, addr.port()).unwrap_or_else(
                        |(status, message)| {
                            Response::from_string(message)
                                .with_status_code(StatusCode(status))
                                .boxed()
                        },
                    );
                    reply.add_header(header("X-Content-Type-Options", "nosniff"));
                    reply.add_header(header("X-Frame-Options", "SAMEORIGIN"));
                    let _ = req.respond(reply);
                }
            });
        }
    });
    Ok(())
}
// endregion

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_sections_and_word_identity() {
        let text = "# 待办\r\n## 待校对词汇\r\nA’s\r\n\r\n## 下一节\r\n";
        assert_eq!(revise(text, None).0, json!({"words":["a's"]}));
        assert!(revise(text, Some(("a's", true))).1.is_none());
        assert_eq!(
            revise(text, Some(("a's", false))).1.unwrap(),
            "# 待办\r\n## 待校对词汇\r\n\r\n## 下一节\r\n"
        );
        assert_eq!(
            revise(text, Some(("B", true))).1.unwrap(),
            text.replace("A’s", "A’s\r\nB")
        );
        for bad in ["# bad", "a\nb", "", &"x".repeat(181)] {
            assert!(submit(json!({"word":bad}).to_string().as_bytes()).is_err());
        }
    }
    #[test]
    fn rejects_private_and_encoded_paths() {
        let root = Path::new(".").canonicalize().unwrap();
        for path in [
            "/%2e%2e/Cargo.toml",
            "/.git/config",
            "/todo/a",
            "/a%5cb",
            "/test-results/x",
            "/a:stream",
        ] {
            assert_eq!(locate(&root, path), Err(MISSING));
        }
    }
}
