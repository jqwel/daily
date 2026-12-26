# daily

Daily 是一套双语主题图鉴。地图、城市、作品与人物各有入口，相关的地点和故事可以交叉浏览。

## 在线预览

- [Daily 项目首页](https://jqwel.github.io/daily/)
- [Meridian Atlas 世界地图集](https://jqwel.github.io/daily/meridian-atlas/)

已收录游戏的原文和已有译文随站点分片提供。浏览网页时按需从本站读取。保留完整站点目录，用支持 `DecompressionStream("deflate")` 的浏览器双击打开 HTML，也能断网查阅，无需启动服务或连接本机数据库。作品标签只显示名称。百度翻译和「提 Issue ↗」仍可主动打开。

在 GitHub Pages 或其他静态页面打开世界地图以外的词条时，点「提 Issue」会在新标签页查询同一词条的开放反馈。各专题共用「词条校对 · 词条」标题，匹配时忽略大小写，并统一空白、弯直撇号等写法。已有开放 Issue 时直接打开，可在评论中补充例句或出处。如果只有已关闭的记录，或此前无人反馈，则打开新建表单，预填词条、来源页面和「在全站查词中查看」链接。查询失败时可重试，或前往 GitHub 查看开放的 Issue。

静态页按全站同一词形判断校对状态。词头、释义、例句用法、译文和出处全部通过校对后，隐藏「提 Issue ↗」。新增用例、修改译文或出现未核实的出处后，重建索引会恢复反馈入口。本地校对服务的「加入待校对」和「取消待校对」仍可使用。

## 手动构建

安装稳定版 Rust。在项目根目录使用 Bash，Windows 也可直接运行下文的 Cargo 命令。

- `./build.sh` 默认全量构建，等同于 `./build.sh --full`。
- `./build.sh --incremental` 复用已校验且未变化的索引。

脚本自动排队等待发布锁，最多等 5 分钟。构建只更新本地静态文件，不会提交或推送。自动化流程可直接运行 `daily build`，默认增量构建。

更新原始语料后，先用 `daily import --all` 同步本机同构库，再用 `daily build --full` 重建站内原文。发布目录包含此前仅本机可见的正文，发布前请核对分发范围。仅浏览或分发已生成的站点无需携带原始资料和数据库。

## 跨平台命令

在仓库根目录运行以下命令，PowerShell、cmd 和 Bash 均可使用。首次编译需要获取 Cargo 锁定的依赖，Windows 使用 MSVC 构建工具。编译完成后，构建、发布、查词、本地服务和语料同步都无需安装 Node.js、Python 或 Bun。

```sh
cargo build --release --locked
cargo run --release -p daily -- build
cargo run --release -p daily -- query copper fondue "reflect on" --examples
cargo run --release -p daily -- publish
cargo run --release -p daily -- audit
cargo run --release -p daily -- verify
```

`daily build` 默认增量，`daily build --full` 重走完整构建。两者都包含本地发布。`daily publish` 可单独切换已生成的分片。词库规则、分词、出处归并和校对凭证核验都由 Rust 执行。历史脚本格式的词库只解析静态数据。`daily audit` 校验发布文件的摘要，`daily verify` 从源数据重算并逐项比对。历史导入与独立对照验收仍保留可选的 Node.js 和 Python 工具。浏览静态站点无需安装工具链。离线语料、Wasm 更新方式和基准测试见[架构与回归](todo/architecture.md)。

## 本地词条校对

在项目根目录运行以下命令，然后打开 [本地 Daily](http://127.0.0.1:4173/)。

```sh
cargo run --release -p daily -- serve
```

打开世界地图以外的词条时，可点「加入待校对」将该词写入 `todo/word-revisions.md` 的「待校对词汇」小节。已在清单中的词显示「取消待校对」，点击即可移出，之后可以重新加入。首次加入时会自动创建缺失的目录和清单。此按钮仅在本地 Rust 服务提供的页面显示。可用 `serve --port 端口号` 改用其他端口。

本地接口 `GET /api/word-revisions` 返回当前待校对词形数组 `words`。对同一路径发送 `POST` 或 `DELETE` 请求时，用 JSON 字段 `word` 指定词条。`POST` 新增时返回 201，重复加入时返回 200。`DELETE` 按规范化词形移出条目，返回 200，响应字段 `removed` 表示本次是否实际移除了条目。

## 许可证

Daily 的原创代码、文档和数据采用 [MIT + No Capture 许可证（MITNC-1.1）](LICENSE)。除第 2 条按行为界定的排除对象外，使用者可按协议复制、修改、分发和商用。复制全部或实质性部分时，须保留版权声明、许可证全文、SPDX 标识符，以及作者与本许可证关联的署名或权利管理标识。协议涵盖的衍生成果在再分发或再许可时仍受本协议约束。

游戏原文及其官方译文、第三方例句、地图素材和依赖库等仍受各自的版权声明和许可条款约束。
