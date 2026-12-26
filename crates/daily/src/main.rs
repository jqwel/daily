mod compression;
mod library;
mod locations;
mod occurrences;
mod prepare;
mod query;
mod release;
mod review;
mod review_history;
mod review_list;
mod sources;
mod sync;
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;
mod assemble;
mod books;
mod claim;
mod collect;
mod corpus;
mod definitions;
mod example_texts;
mod games;
mod gta_index;
mod import;
mod index;
mod inventory;
mod links;
mod pages;
mod pipeline;
mod publish;
mod push_preview;
mod server;
mod shards;
mod store;
mod textpacks;
mod tokens;
mod topics;

use anyhow::{Result, ensure};
use clap::{Parser, Subcommand};
use std::{io, path::Path, process::ExitCode};

#[derive(Parser)]
#[command(version, about = "Daily 离线语料与发布工具")]
struct Cli {
    #[command(subcommand)]
    action: Action,
}

#[derive(Subcommand)]
enum Action {
    /// 在本机预览站点并维护待校对清单
    Serve {
        #[arg(long, default_value_t = 4173)]
        port: u16,
    },
    /// 逐作统计同构语料的词形、词频、原文和关联
    Scan { project: Option<String> },
    /// 通过同构库按来源反查，或按全站索引批量查词
    Query {
        #[arg(required_unless_present = "source")]
        words: Vec<String>,
        #[arg(long)]
        source: Vec<String>,
        #[arg(long,requires="source",conflicts_with_all=["words","examples","originals","family"])]
        words_only: bool,
        #[arg(long)]
        examples: bool,
        #[arg(long)]
        originals: bool,
        #[arg(long)]
        family: bool,
    },
    /// 获得发布锁后按作品同步本地同构库
    Import {
        #[arg(required_unless_present_any=["all","source"])]
        projects: Vec<String>,
        #[arg(long,conflicts_with_all=["projects","source"])]
        all: bool,
        #[arg(long, conflicts_with = "projects")]
        source: Vec<String>,
    },
    /// 筛选词条、回查校对历史、生成或核验报告
    Review {
        #[command(subcommand)]
        action: Review,
    },
    /// 构建并发布本地静态分片，默认增量
    Build {
        #[arg(long, conflicts_with = "incremental")]
        full: bool,
        #[arg(long)]
        incremental: bool,
        #[arg(long)]
        review_report: Option<String>,
    },
    /// 校验并嵌入已编译的查词 Wasm，重新生成页面脚本
    Wasm,
    /// 在发布锁内生成清单、切换入口并清理过期分片
    Publish,
    /// 检查已跟踪文件与未忽略的新文件，达到 20 MB 提示评估分片，超过 30 MB 拦截
    CheckSize,
    /// 仅在本地试打包已提交的 HEAD 并打印待审核的同名分支推送命令
    PushPreview {
        /// 推送目标缺少可用位图时，先更新本地多包索引和位图
        #[arg(long)]
        refresh_bitmaps: bool,
        /// 本次试打包和手动推送的 Git 压缩等级，0 不压缩，9 最慢
        #[arg(long, default_value_t = 9, value_parser = clap::value_parser!(u8).range(0..=9))]
        compression: u8,
    },
    /// 并行回读发布清单与内容摘要，严格模式同时核对同构语料
    Audit {
        #[arg(long)]
        strict: bool,
    },
    /// 验证发布、词典、例句、搜索和出处
    Verify,
    /// 查看、领取、排队运行或释放任务
    Claim {
        #[command(subcommand)]
        action: claim::Action,
    },
    #[command(hide = true)]
    Inventory,
    #[command(hide = true)]
    Fingerprint,
    #[command(hide = true)]
    VerifyFiles,
    #[command(hide = true)]
    Index { stride: u64 },
    #[command(hide = true)]
    Tokenize,
    #[command(hide = true)]
    PrepareShards,
    #[command(hide = true)]
    SourcePages,
    #[command(hide = true)]
    Assemble { work: String },
    #[command(hide = true)]
    ImportProject {
        project: String,
        database: String,
        version: String,
        #[arg(long)]
        patch: bool,
    },
}

#[derive(clap::Args)]
struct ReviewSources {
    /// 同批修订译文的作品ID#记录ID，英文及词条归属须保持不变。可重复指定
    #[arg(long)]
    source: Vec<String>,
    /// 大批量同步可改用 .local-game-inputs 下的 JSON 数组，每项为作品ID#记录ID
    #[arg(long, conflicts_with = "source")]
    sources_file: Option<String>,
}

impl ReviewSources {
    fn read(self, s: &store::Store) -> Result<Vec<String>> {
        match self.sources_file {
            Some(path) => parse_review_sources(&review::local_input(s, Path::new(&path))?),
            None => Ok(self.source),
        }
    }
}

fn parse_review_sources(raw: &str) -> Result<Vec<String>> {
    let sources = serde_json::from_str::<Vec<String>>(raw)?;
    ensure!(!sources.is_empty(), "同步清单不能为空");
    Ok(sources)
}

#[derive(Subcommand)]
enum Review {
    /// 按分片批量校验 GTA 中文说明，--apply 写入并统一同步。保留游戏简中
    GtaNotes {
        /// .local-game-inputs 下的 JSON 数组，每项含 offset、id、en、zh、old、note
        input: String,
        #[arg(long)]
        apply: bool,
        #[command(flatten)]
        sources: ReviewSources,
    },
    /// 按 Tatoeba 编号、英文与旧译批量修订本站译文。默认预检，--apply 写入并构建
    Revise {
        /// .local-game-inputs 下的 JSON 数组，每项包含 id、en、old、zh
        input: String,
        #[arg(long)]
        apply: bool,
    },
    /// 统计可复用的例句正文，--apply 写入共享表，--expand 还原内联文本
    Texts {
        #[arg(long, conflicts_with = "expand")]
        apply: bool,
        #[arg(long)]
        expand: bool,
    },
    /// 在同一发布锁内构建词库、同步指定作品、重建原文分片并验收
    Refresh {
        #[arg(required_unless_present_any = ["source", "sources_file"], conflicts_with_all = ["source", "sources_file"])]
        projects: Vec<String>,
        #[command(flatten)]
        sources: ReviewSources,
        /// 同步前一并写入 review revise 格式的本站例句修订
        #[arg(long)]
        revisions: Option<String>,
        /// 同步前一并写入 review gta-notes 格式的校注。按作品同步须含 gta，按定位同步自动合并校注 ID
        #[arg(long)]
        gta_notes: Option<String>,
    },
    /// 按证据条数及字符数逐批校对，支持多个词共用原句
    Batch(review::batch::Args),
    /// 查询当前校对状态、全站游戏词频或历次通过记录
    List(review_list::Args),
    /// 生成已有词或导入候选的校对报告
    Prepare(prepare::Args),
    Verify {
        report: String,
    },
}

// mimalloc 会延迟归还工作区。仅在整批结束时归还空页，避免每次释放都触发系统调用。
fn release_workspaces() {
    unsafe extern "C" {
        fn mi_collect(force: bool);
    }
    // SAFETY: 当前全局分配器为静态链接的 mimalloc。其公开 API 只回收调用线程上已释放的块。
    unsafe { mi_collect(true) };
    rayon::broadcast(|_| unsafe { mi_collect(true) });
}

fn spelling(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    if text.is_ascii() && !text.bytes().any(|c| c.is_ascii_whitespace() || c == 11) {
        return text.to_ascii_lowercase();
    }
    text.nfkc()
        .collect::<String>()
        .to_lowercase()
        .replace(['’', '‘'], "'")
        .replace(['‐', '‑'], "-")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn write_query(writer: impl io::Write, result: &serde_json::Value) -> Result<()> {
    use std::io::Write;
    let mut out = io::BufWriter::new(writer);
    serde_json::to_writer_pretty(&mut out, result)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

fn run(cli: Cli, root: &Path) -> Result<()> {
    ensure!(
        root.join("shared/words.js").is_file(),
        "请在 Daily 仓库根目录运行"
    );
    // 分片解码与压缩各自持有工作区。限制并发，避免多核机器同时展开过多原文。
    if matches!(
        cli.action,
        Action::Build { .. }
            | Action::Publish
            | Action::Verify
            | Action::Review {
                action: Review::Verify { .. }
            }
            | Action::Assemble { .. }
    ) {
        let workers = std::thread::available_parallelism()?.get().min(7);
        rayon::ThreadPoolBuilder::new()
            .num_threads(workers)
            .build_global()?;
    }
    match cli.action {
        Action::Serve { port } => server::serve(root, port)?,
        Action::Scan { project } => println!(
            "{}",
            corpus::snapshot(root, |db, state| corpus::scan(
                db,
                state,
                project.as_deref()
            ))?
        ),
        Action::Query {
            mut words,
            source,
            words_only,
            examples,
            originals,
            family,
        } => {
            if !source.is_empty() {
                let found =
                    corpus::snapshot(root, |db, state| corpus::sources(db, state, &source))?;
                if words_only {
                    return write_query(io::stdout().lock(), &found);
                }
                words.extend(serde_json::from_value::<Vec<String>>(found)?);
            }
            let result = query::run(
                &store::Store::open(root)?,
                words,
                examples,
                originals,
                family,
            )?;
            write_query(io::stdout().lock(), &result)?;
        }
        Action::Import {
            projects,
            all,
            source,
        } => {
            claim::publish(root, || {
                sync::import(&store::Store::open(root)?, projects, all, source)
            })?;
        }
        Action::Review { action } => match action {
            Review::GtaNotes {
                input,
                apply,
                sources,
            } => claim::publish(root, || {
                let s = store::Store::open(root)?;
                let source = sources.read(&s)?;
                pipeline::refresh(s, Vec::new(), source, None, Some(&input), apply)
            })?,
            Review::Revise { input, apply } => claim::publish(root, || {
                let s = store::Store::open(root)?;
                let plan = review::local_input(&s, Path::new(&input))?;
                example_texts::revise::run(&s, &plan, apply)?;
                if apply {
                    release_workspaces();
                    pipeline::build(root, false, None)?;
                }
                Ok(())
            })?,
            Review::Texts { apply, expand } => claim::publish(root, || {
                example_texts::migrate(&store::Store::open(root)?, apply, expand)
            })?,
            Review::Refresh {
                projects,
                sources,
                revisions,
                gta_notes,
            } => claim::publish(root, || {
                let s = store::Store::open(root)?;
                let source = sources.read(&s)?;
                pipeline::refresh(
                    s,
                    projects,
                    source,
                    revisions.as_deref(),
                    gta_notes.as_deref(),
                    true,
                )
            })?,
            Review::Batch(args) => review::batch::run(root, args)?,
            Review::List(args) => review_list::run(root, args)?,
            Review::Prepare(args) => prepare::run(&store::Store::open(root)?, args)?,
            Review::Verify { report } => pipeline::verify(root, Some(Path::new(&report)))?,
        },
        Action::Build {
            full,
            review_report,
            ..
        } => {
            claim::publish(root, || {
                pipeline::build(root, full, review_report.as_deref().map(Path::new))
            })?;
        }
        Action::Wasm => claim::publish(root, || release::script(&store::Store::open(root)?, true))?,
        Action::Publish => claim::publish(root, || pipeline::publish(root))?,
        Action::CheckSize => push_preview::check_size(root)?,
        Action::PushPreview {
            refresh_bitmaps,
            compression,
        } => push_preview::run(root, refresh_bitmaps, compression)?,
        Action::Audit { strict } => {
            println!("{}", inventory::audit(root)?);
            if strict {
                sync::audit(&store::Store::open(root)?)?
            }
        }
        Action::Verify => pipeline::verify(root, None)?,
        Action::Claim { action } => claim::run(root, action)?,
        Action::Fingerprint => {
            let files: Vec<String> = serde_json::from_reader(io::stdin().lock())?;
            println!("{}", inventory::fingerprint(root, &files)?);
        }
        Action::Inventory => inventory::inventory(root, io::stdout().lock())?,
        Action::VerifyFiles => {
            inventory::verify(root, &serde_json::from_reader(io::stdin().lock())?)?
        }
        Action::Index { stride } => index::index(stride, io::stdin().lock(), io::stdout().lock())?,
        Action::Tokenize => tokens::tokenize(io::stdin().lock(), io::stdout().lock())?,
        Action::ImportProject {
            project,
            database,
            version,
            patch,
        } => println!(
            "{}",
            import::run(
                root,
                &project,
                &database,
                &version,
                patch,
                io::stdin().lock()
            )?
        ),
        Action::Assemble { work } => {
            let s = store::Store::open(root)?;
            let index = definitions::Requests::all(&s)?;
            let result = assemble::run(
                assemble::Output::Stage,
                root,
                index,
                &work,
                io::stdin().lock(),
            )?;
            use std::io::Write;
            let mut out = io::BufWriter::new(io::stdout().lock());
            serde_json::to_writer(&mut out, &(result.rows, result.registry))?;
            out.flush()?;
        }
        Action::SourcePages => pages::run(root, io::stdin().lock(), io::stdout().lock())?,
        Action::PrepareShards => publish::run(root, io::stdin().lock(), io::stdout().lock())?,
    }
    Ok(())
}

fn main() -> ExitCode {
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(e) => {
            let _ = e.print();
            return if e.use_stderr() {
                ExitCode::from(2)
            } else {
                ExitCode::SUCCESS
            };
        }
    };
    match run(cli, Path::new(".")) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_review_manifest_preserves_all_sources() -> Result<()> {
        let ids: Vec<_> = (0..1400).map(|i| format!("the-sims#record-{i}")).collect();
        assert_eq!(parse_review_sources(&serde_json::to_string(&ids)?)?, ids);
        for invalid in ["[]", "[1]", "null", "[\"gta#a\""] {
            assert!(parse_review_sources(invalid).is_err());
        }
        Ok(())
    }

    #[test]
    fn query_output_preserves_format_and_reports_closed_pipe() -> Result<()> {
        struct ClosedPipe;
        impl io::Write for ClosedPipe {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        for result in [
            serde_json::json!(["inside", "the"]),
            serde_json::json!({"the": {"translation": "头环".repeat(4096)}}),
        ] {
            let mut bytes = Vec::new();
            write_query(&mut bytes, &result)?;
            assert_eq!(bytes, format!("{result:#}\n").as_bytes());
            let error = write_query(ClosedPipe, &result).unwrap_err();
            let kind = error
                .downcast_ref::<io::Error>()
                .map(io::Error::kind)
                .or_else(|| error.downcast_ref::<serde_json::Error>()?.io_error_kind());
            assert_eq!(kind, Some(io::ErrorKind::BrokenPipe));
        }
        Ok(())
    }
    #[test]
    fn arguments() {
        for args in [
            "daily",
            "daily query",
            "daily query --words-only",
            "daily build --full --incremental",
            "daily push-preview --force",
            "daily push-preview --compression 10",
            "daily push-preview --refresh-bitmaps --push",
            "daily unknown",
            "daily serve --port 65536",
            "daily claim run publish --wait 3",
            "daily claim claim",
            "daily import-project gta",
            "daily import-project gta originals-v2.sqlite3 abc --bad",
            "daily assemble",
            "daily import --all game",
            "daily review prepare",
            "daily review prepare import x y --bad",
            "daily review prepare unknown x y",
            "daily review texts --apply --expand",
            "daily review revise --apply",
            "daily review gta-notes --apply",
            "daily review gta-notes plan.json --source",
            "daily review refresh",
            "daily review refresh gta --source a#b",
            "daily review refresh gta --sources-file ids.json",
            "daily review refresh --source a#b --sources-file ids.json",
            "daily review refresh --revisions edits.json --gta-notes notes.json",
            "daily review refresh gta --revisions",
            "daily review refresh --source gta#a --gta-notes",
            "daily query --source a#b --words-only --family",
        ] {
            assert!(
                Cli::try_parse_from(args.split_whitespace()).is_err(),
                "{args}"
            );
        }
        for args in [
            "daily serve --port 4173",
            "daily claim list",
            "daily publish",
            "daily push-preview",
            "daily push-preview --compression 0",
            "daily push-preview --refresh-bitmaps",
            "daily wasm",
            "daily claim run publish --wait 3 -- cargo test",
            "daily query copper",
            "daily import --all",
            "daily import-project gta originals-v2.sqlite3 abc --patch",
            "daily audit --strict",
            "daily query --source a#b --words-only",
            "daily review texts --apply",
            "daily review revise plan.json --apply",
            "daily review gta-notes plan.json --apply",
            "daily review gta-notes plan.json --source the-sims#a --source gta#b --apply",
            "daily review refresh the-sims cyberpunk-2077",
            "daily review refresh --sources-file ids.json",
            "daily review refresh date-everything gta --revisions edits.json --gta-notes notes.json",
            "daily review refresh --source gta#a --revisions edits.json",
            "daily review refresh --sources-file ids.json --gta-notes notes.json",
            "daily review gta-notes plan.json --sources-file ids.json --apply",
            "daily review refresh --source the-sims#x --source the-sims#y",
            "daily review batch absurdity --with comical --limit 20",
            "daily build --incremental",
            "daily review prepare existing input report --expand",
            "daily review prepare import input report --source data --project game",
        ] {
            assert!(
                Cli::try_parse_from(args.split_whitespace()).is_ok(),
                "{args}"
            );
        }
    }
}
