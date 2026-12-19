# 词条修订

在「待校对词汇」下每行写一个英文单词或短语。

## 生成本地校对报告

已有词条从本清单读取。先查询开放的 Issue 并合并需校对的词，再生成报告。

已有词条出队时，优先核对缺译和词条直接展示的例句，其次处理词条释义，其余引用仍保留在待核队列。排序不会改动校对任务标识或已有结论。

```sh
node shared/prepare-word-review.mjs existing todo/word-revisions.md .local-game-inputs/existing-review.json
```

新词导入使用同一套全站回查，输入为扫描器生成的 JSON，每项形如 `[词形, 次数, 候选音标, 候选释义, [[记录 ID, 英文, 简中]]]`。

```sh
node shared/prepare-word-review.mjs import .local-game-inputs/import-candidates.json .local-game-inputs/import-review.json
```

两种模式都可在末尾附加词形关系 JSON，例如 `{"encased":"encase encasing encased_in"}`。报告列出相关项目、游戏词典记录及共享例句索引命中的引用。新词模式同时列出扫描原句和待补译标记。报告保存在 `.local-game-inputs/`，每次生成使用独立文件名。结果默认待校对，按下述流程核对并修改语料源。

报告给词条和例句保留定位标记。 `projectSources` 与 `projects` 按位置对应，记录项目词条的标记、页面链接和索引中的释义，静态页面另附可读取的词条音标、释义及分类。`referenceSources` 与 `references` 按位置对应，有原始记录 ID 时从来源和记录 ID 生成例句标记。缺少记录 ID 时用可见引用内容定位，内容改变后按新证据复核。定位标记供内部使用，增量缓存另比较会影响校对的内容。展示排名、游戏词频和常规页面锚点移动不触发复核。

有固定来源 ID 时直接复用。自有专题 HTML 中缺 ID 的词条及双语例句，用 `node shared/assign-review-ids.mjs PROJECT_INDEX_HTML...` 批量补写 `data-review-id`。这些属性随原数据进入 Git，重复运行保留已有标记。由数据模块提供的子项目可在词条上提供 `reviewId`，并在例句元组的第四项提供来源记录 ID。

## AI 校对与结果校验

批量校对优先使用可续跑的入口。启动时固化证据报告，SQLite 判定缺口，每轮默认生成最多 4 组，每组 25 项。可用 `--size` 和 `--packets` 调整。统计覆盖全份报告，发给 AI 的队列只包含本轮任务。

```sh
node shared/run-word-review.mjs start existing todo/word-revisions.md .local-game-inputs/existing-review-run
node shared/run-word-review.mjs start import .local-game-inputs/import-candidates.json .local-game-inputs/import-review-run --project date-everything
node shared/run-word-review.mjs start report .local-game-inputs/import-review.json .local-game-inputs/saved-report-run
node shared/run-word-review.mjs resume .local-game-inputs/saved-report-run ORIGINAL_QUEUE RESPONSE_1 RESPONSE_2
```

从命令输出取得本轮队列路径，独立处理各组，将回复文件与原队列一并交给 `resume`。未提交的任务保留待核，显式标为 `pending` 的任务排在未搁置的任务之后。中断后可直接 `resume RUN_DIR` 生成队列，迟到的回复仍用它对应的原队列登记。证据完成后会生成新词的词条任务。全部任务通过校验后，入口在运行目录保存 `decisions.json`，供单独写回和验收。

已有词和新词可共用同一个本地缓存，各自保留报告与任务文件。需要直接操作单个阶段时，可使用以下增量命令。

```sh
node shared/incremental-word-review.mjs prepare .local-game-inputs/import-review.json .local-game-inputs/review-cache .local-game-inputs/review-queue.json 100
node shared/incremental-word-review.mjs record .local-game-inputs/review-cache .local-game-inputs/review-queue.json .local-game-inputs/review-response-1.json
node shared/incremental-word-review.mjs publish .local-game-inputs/review-cache
node shared/incremental-word-review.mjs assemble .local-game-inputs/import-review.json .local-game-inputs/review-cache .local-game-inputs/decisions.json
```

将任务文件里每个 `batches` 元素交给 AI，可并行处理。回复使用任务 ID 作 JSON 对象的键。`translation` 核对原句与中文，`usage` 核对指定词形的实际义项。两者均填写 `action` 和 `reason`，修改时分别给出 `translation` 或 `meaning`。未核实的项可暂缺，或标为 `pending`。新词的 `entry` 在证据完成后生成，填写 `ipa`、`meaning` 和双语 `example`，例句取自该任务附带的已校对证据，包含 `en`、`zh` 和 `evidenceId`。

生成队列前，脚本按作品归属和词形或来源键匹配项目索引与合并游戏目录。能唯一定位到同一词典记录的义项任务复用游戏目录任务和缓存，汇总时把结论写回两个证据入口。队列的 `alsoChecks` 列出同步核对的项目入口，摘要的 `merged` 是省去的重复任务数。独立专题词条、独立释义来源和有歧义的匹配继续分别核对。

同一出处的例句经多个相关词形命中时，脚本只在能唯一确定句中实际词形且上下文相同时合并义项任务。GTA VI 例句可通过本地双语表按记录 ID 补齐原句。队列的 `sourceMatched` 记录原句和译文与官方来源一致的任务。出处、译文和义项各自登记，译文仍须校对。缺少可读取英文原文的证据列入 `blocked`，等补齐原文后再校对。

可按记录 ID、标记或来源路径查询本报告中受影响的词条，生成只包含这些词条的报告。推荐在有重号风险时使用 `来源路径#记录ID`。未知来源返回错误，便于发现报告范围遗漏。

```sh
node shared/incremental-word-review.mjs impact .local-game-inputs/import-review.json .local-game-inputs/review-cache .local-game-inputs/affected-review.json RECORD_ID
```

每次 `record` 可接收多个回复文件，也可分次保存。续跑时用新文件名执行 `prepare`，只会发出待核项。原句、已有译文、来源标识、上下文或校对规则版本改变时，关联结论需复核。未变的译文判断可跨词条复用，义项判断按词形复用。已有整词决策仍可走下述模板和校验流程。

增量命令使用 Node.js 24 内置 SQLite，在缓存目录维护 `review.sqlite3`。旧的带内容摘要的 JSON 收据会自动导入，命中完全相同的任务版本后补齐证据身份。`prepare` 一次比对整批任务，跳过已核且未变化的证据，并在 `gaps` 汇总 `never`（从未登记校对）、`changed`（同一证据已有旧版本结论）、`incomplete`（已记录待核或只完成了关联的一部分）。`waiting` 是仍在等待上游证据的新词任务。

已有独立保存的旧报告与整词决策时，可用以下命令导入。只导入能从原报告和决策复原的义项结论及明确的译文修订。原语料已入库、旧决策只是整体通过或缺少对应证据时，继续保留待核。

```sh
node shared/incremental-word-review.mjs import-legacy .local-game-inputs/old-review.json .local-game-inputs/review-cache .local-game-inputs/old-decisions.json
```

同一版本且已完成的证据默认只校对一次。用户明确要求重校对时，给 `prepare` 和 `assemble` 加同一个 `--force RUN`。首次使用新名称会重新排队当前报告中的证据，后续沿用该名称即可断点续跑。 `record` 从任务文件读取运行名称。重校对结果单独保存，便于对照原结论。

### 跨批次例句校对

每批保留一个包含 `report.json` 的子目录。汇总命令按报告摘要跳过未变批次，将同一来源、原句、译文和校注的例句合并。每条任务同时提供译文和需要判断的词形，原句或译文变化时重新核对对应版本。缺原句的证据在状态统计中保留。

```sh
node shared/group-word-review.mjs collect RUN_DIR
node shared/group-word-review.mjs verify-sources RUN_DIR
node shared/group-word-review.mjs check-rules RUN_DIR
node shared/group-word-review.mjs packet RUN_DIR PACKET 100 24000
node shared/group-word-review.mjs paginate RUN_DIR OUTPUT_DIR 4
node shared/group-word-review.mjs advance RUN_DIR NEXT_OUTPUT_DIR 4
node shared/group-word-review.mjs record RUN_DIR PACKET ANSWERS
node shared/group-word-review.mjs confirm-applied RUN_DIR
node shared/group-word-review.mjs publish RUN_DIR
node shared/group-word-review.mjs status RUN_DIR
node shared/group-word-review.mjs gate RUN_DIR
```

出处检查按记录 ID 比对本地原句。固定缩约须在原句中独立匹配，且各作品的现有释义均覆盖展开式，脚本才记录义项通过。译文与出处分别判断。每个 AI 包上限为 100 条原句和 24,000 字符，可指定更小的容量。单条超长时报告证据 ID 和长度，供单独核对，原句完整保留。

`paginate` 每轮默认生成 4 页，最多 20 页，输出目录须为新目录。同一句的译文、待核词形及出处留在同一页。本轮页间不重复，`manifest.json` 列出页文件、实际容量和是否还有下一页。每页单独登记结论，下一轮从当前待核项生成。

`advance` 一次执行批次变更扫描、出处核对、确定性规则和自动分页。`revise` 保留为待应用建议。写回译注或词条义项后用 `confirm-applied` 回读可识别的语料源，只有记录 ID、英文和修订值匹配时才登记通过。译文修订绑定写回后的版本，旧报告仍需更新。

`status` 的 `fullyReviewed` 只计本地出处与英文原句一致，且当前版本的译文和全部关联词义均核对通过的证据。已经提出修订的证据需要写回原数据，再刷新证据验证。原文与出处记录冲突时，登记命令仅接受待核状态。

用任务中的证据 ID 作回复对象的键。`translation` 填 `action`、`reason`，修订时加 `translation`。`usage` 用词形作键，每项填 `action`、`reason`，修订时加 `meaning`。暂时缺上下文时标 `pending` 并写明原因，后续排在未处理证据之后。例句结论保存到运行目录的 SQLite，词条释义及发布验收沿用上述流程。

正常执行 `record` 时，可追溯的结论会自动同步到 `shared/word-review-decisions.json`，随原数据一起提交。历史结果或同步中断可用 `publish` 补录，试跑使用 `record-local`。脚本打开空缓存时也会读取这份数据。同一证据版本以这份记录为准，待核项及可由命令重算的机械检查留在本地。

将报告连同以下命令生成的决策模板交给 AI。将模板输出保存到 `.local-game-inputs/decisions.json`。

```sh
node shared/check-word-review.mjs template .local-game-inputs/import-review.json
```

按证据逐项结论。编号从零开始，`project` 对应 `projects`，`game` 对应 `gameCatalogue`，`example` 对应 `references`，`source` 对应 `candidate.sources`。保留内容时用 `retain` 并写明理由。修订用 `revise`，注明理由并给出 `meaning` 或 `translation`。未核实的证据保留 `pending` 并写明缺口。新词另填 `ipa`、`meaning` 和 `example`，例句提供 `en`、`zh` 及对应的 `evidenceId`。

```sh
node shared/check-word-review.mjs check .local-game-inputs/import-review.json .local-game-inputs/decisions.json
```

报告摘要绑定原始证据版本。校验通过后按下述流程写入语料源，重建索引并验证相关页面。语义以原文和上下文为准。

### 跨游戏随机抽样

`next` 从已接入游戏的共享词库中分轮随机抽取，按规范词形去重，并跳过本次已抽取的词和同版本已有主词条校对结论的词。默认每批 21 个，上限 50。共享索引中登记的原形和变形自动加入回查，`--families` 可补充其他关系。每批保留词单、索引摘要、证据及任务队列。

```sh
node shared/random-word-review.mjs next .local-game-inputs/random-review --until 2030-01-01T12:12:00+08:00 --size 21
node shared/random-word-review.mjs resume .local-game-inputs/random-review 000001 ORIGINAL_QUEUE RESPONSE
node shared/random-word-review.mjs next .local-game-inputs/random-review
```

有未完成批次时继续使用其证据和队列。需要暂存待核项并先抽下一批时，给 `next` 加 `--advance`，原批次仍可按编号恢复。`--until` 用于按时间停发任务，省略时可持续抽样，直至达到任务指定的停止条件。相同词形混入不同语法结构时，按对应记录 ID 在作品自己的语料源登记排除或限定范围，并重新验证词频与出处。

### 精确写回例句译文

用校对报告和关联决策生成写回计划。计划使用来源项目或句库、记录 ID 和英文片段摘要辨别同一记录的不同节选。检查计划中的 `pending`，这些项需在对应语料源处理。执行时先核对每条英文和旧译，并保留可追溯的原文署名。改完重新生成证据报告，按原计划校验新译文的实际落点。

《Date Everything!》和《赛博朋克 2077》的本站例句在原始词条中补齐 `exampleId` 后，也可通过同一计划写回。计划同时更新有独立发布数据的项目。例句改译、移位时沿用已有 ID。此标识仅用于校对定位，不作为游戏原文出处。

多人同时修订时，可先用 `check` 只读汇总旧译冲突。输出包含记录定位、计划所依据的译文、当前译文和拟修订值，供逐项核对。

```sh
node shared/apply-word-review.mjs plan REPORT DECISIONS .local-game-inputs/translation-plan.json
node shared/apply-word-review.mjs check .local-game-inputs/translation-plan.json
node shared/apply-word-review.mjs apply .local-game-inputs/translation-plan.json
node shared/apply-word-review.mjs verify .local-game-inputs/translation-plan.json REBUILT_REPORT
```

## 生成并运行验收清单

导入时附 `--project date-everything` 等项目 ID。扫描记录可在每条来源的第四列附原始路径，整份报告共用的输入可用 `--source PATH` 指定。已有游戏例句的 `referenceSources` 与 `references` 按位置对应，记录可解析的语料源路径和记录 ID。授权用法例句保留句子 ID，外部摘录保留来源链接。

从本次实际应用的决策生成清单。若只应用了部分决策，清单也只使用已应用的部分。待写入的词条可以提前生成清单，旧索引会报告缺项。

```sh
node shared/verify-word-review.mjs plan .local-game-inputs/import-review.json .local-game-inputs/decisions.json .local-game-inputs/review-checklist.json
node shared/run-word-review-checks.mjs .local-game-inputs/review-checklist.json --rebuild --dictionary-inputs DICTIONARY_INPUTS --full
node shared/run-word-review-checks.mjs .local-game-inputs/review-checklist.json --review-run RUN_DIR --rebuild --dictionary-inputs DICTIONARY_INPUTS --full
```

`--review-run` 在重建之前执行指定批次的例句校对门槛，有未核或待验证证据时提前退出。`--rebuild` 依次生成共享索引和例句读音字典，再一次切换发布分片。输入目录提供 `ecdict.csv`、`en_US.txt` 和 `zhwiki-en.jsonl`，也可通过 `DAILY_DICTIONARY_INPUTS` 指定。可用 `--python` 选择装有项目字典构建依赖的解释器。字典重建复用输入一致的条目，只写内容有变化的字典分片。游戏语料和游戏自身的数据须提前写回或构建。

定向检查读取内容哈希指向的释义分片，并核验单作、合并目录、查词入口和预期双语内容。`--full` 追加游戏词库和例句索引的通用验收。只读检查并行执行，统一报告退出状态。页面交互以及无法自动定位的项目修改仍按清单核对。

《Date Everything!》也可使用 `verify-word-review.mjs plan-staged REPORT ENTRIES NOTES CHECKLIST`，直接从本地已生成的词条和译文补丁生成验收清单。只检测实际出现在补丁中的内容。

## 登记游戏导入批次

《Date Everything!》的新词可用下列命令整批登记到本地待发布清单。将报告和决策文件放在清单旁，批次名使用新的标识。脚本验证整批决策与重复词，生成词条和来源译文补丁，并保留跨项目修订依据。全部待发布词条统一写回和重建索引。

```sh
node shared/stage-date-everything-review.mjs .local-game-inputs/DateEverything_work/pending-date-everything.json batch-name .local-game-inputs/DateEverything_work/import-review.json .local-game-inputs/DateEverything_work/decisions.json
```

## 校对与验收

每轮校对都要分页读取 jqwel/daily 仓库中所有开放的 Issue，即使本地清单为空也要查询。按「词条校对 · 词条」标题找出静态页面提交的反馈，结合正文和评论确认词形、来源页面和具体问题。正文含「在全站查词中查看」时，可通过该链接在 jqwel.github.io/daily/ 打开对应词库的词条。将缺少的词形加入清单，同词只列一行，并保留与各 Issue 编号的对应关系。

AI 校对每一行时，先回查项目已收录的原形、变形（如复数、所有格、动词变位）和相关派生词，再用这些词形反查已收录的组合，包括分写、连写或带连字符的复合词、固定搭配和专名。清单列出组合时，也要回查其中与本次用法相关的独立词条。

逐条核对这些词形和组合在各作品及例句索引中的全部出处，对照英文原句、上下文和中文译文，补全实际用到的义项，修正误译。语境仍有歧义时，在待校对清单之外记下词形、原句和待确认之处。

每条校对 Issue 都按同一流程处理，无论由谁提交。确认该 Issue 反馈的问题均已解决，并核验词条、相关词形及组合后，在对应 Issue 下评论说明具体改动。核验后无需修改的，说明核验结果。评论成功后，以「已完成」（completed）关闭该 Issue。该词的全部反馈处理完毕后，移除对应的清单行。

仍有待确认的用例或未核验的词形时，保留清单行，相关 Issue 继续开放。读取、评论或关闭 Issue 失败时，保留待办并记录原因。重试前先查看已有评论，已说明本次改动的直接重试关闭。

## 待确认用例

下列五个高频词的游戏原文、例句和相关词条尚未核完。按清单顺序逐词运行 `daily review batch 词形`，复用已核实的同版本记录。整词通过后再移除对应清单行。

## 待校对词汇

the
you
to
a
I
