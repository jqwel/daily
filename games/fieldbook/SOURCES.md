# 游戏词典的版本、词条与出处

## 版本证据

| 专题 | 发行方可确认的版本 | 本站实际使用的文本 |
| --- | --- | --- |
| 赛博朋克 2077 | CD PROJEKT RED 为 2.0 重做的属性、专长与《往日之影》Relic 分支提供了官方配点器。[发行说明](https://www.cyberpunk.net/en/news/48958/build-planner-craft-your-cyberpunk-2077-and-phantom-liberty-builds) · [英文](https://www.cyberpunk.net/en/build-planner) · [简中](https://www.cyberpunk.net/zh-cn/build-planner) | 官方工具中同键的 6 个分支和 193 个专长名称。另用 WolvenKit 英文字幕导出物中的本体、资料片记录。字幕快照固定到提交；提取者未标明零售补丁号。后来发布过 2.31，不能据此为该字幕指定补丁号。[字幕源与提取方法](https://github.com/PLeray/CyberPunk-Voices/tree/77fd0131f844b3095e1d6214df0d1dcffda49aa5) · [2.31 公告](https://www.cyberpunk.net/en/news/51794/patch-2-31) |
| 模拟人生 4 | EA 的更新说明标明 PC 构建 1.128.90.1030。[版本说明](https://www.ea.com/games/the-sims/the-sims-4/news/update-9-22-2026) | 同一快照下的四代英文字符串表与资料片调校 XML。每条出处按字符串键定位。带资料片名表示这份资料片的调校文件或已核玩法引用了该原文；多个资料片可以共用一句。未确认归属的字符串只显示四代版本。[游戏资源快照](https://github.com/BigBadBleuCheese/Sims-4-Tuning/tree/de2474f10552809be14a92b286734a73f2c8c89e) · [EA 资料片目录](https://www.ea.com/games/the-sims/the-sims-4/store/categories/expansion-packs) |
| 极乐迪斯科 | ZA/UM 发行的 The Final Cut。[发行方公告](https://store.steampowered.com/news/posts/?appids=632470&enddate=1616694036&feed=steam_community_announcements) | FAYDE on-Air 同一数据库中的英文对白、说话人及简中字段 `ZH-sg`，含最终剪辑版内容。数据库版本以校验和固定，数字构建号未公开。对白按会话与分支行号配对；可沿原分支阅读说话人、选择和回应。[游戏对白数据库](https://fayde.seadragonlair.co.uk/) · [另一份可交叉核对的对白树](https://disco-elysium-scribe.pages.dev/) |

公开字幕和字符串表能证明某个词形出现在发行资源里。界面名、技能面板、游戏中实际触发的对白、尚未识别用途的普通资源文本，各自能支持的结论不同。检索本体与资料片时保留来源类别。模组示例脚本、调试项、模拟语发声和西语内容均不作英语收词依据。

DLC 索引从固定快照的职业路线、抱负、特征、物件、互动和食谱等文件提取本地化字符串键，并与同版英文表逐键对照。纯对象名、数字等运行时占位符无法提供实际英语。可定位的文本来自 68 个 DLC，包括 21 个扩展包、12 个游戏包，以及物品组合、套件和节日包。警探通报、名望点数等手工校订记录另有同版英文原文和玩法依据。词条的「出处」筛选中选择「资料片关联文本」可找出有 DLC 出处的词形，每条例句保留其实际作品归属。[警探职业](https://help.ea.com/en/articles/the-sims/the-sims-4/detective-career/) · [演员职业](https://help.ea.com/en/articles/the-sims/the-sims-4/actor-career/) · [名望点数](https://www.ea.com/ea-studios/motive/news/get-famous-console-release) · [灰尘兔](https://www.ea.com/games/the-sims/the-sims-4/buy/addon/the-sims-4-bust-the-dust-kit) · [华夫饼机](https://www.ea.com/games/the-sims/the-sims-4/news/home-chef-hustle) · [施法者](https://www.ea.com/games/the-sims/the-sims-4/news/the-sims-4-realm-of-magic-has-arrived) · [DLC 名称与目录编号](https://thesims4moddersreference.org/reference/pack_data/)

角色名按同版 XML 的字段与英文字符串键对齐。预设角色、家谱先祖和宠物的名字、姓氏、品种、地区与头衔分别取证。名称分成两个字符串时保留各自的原文键；多词角色名须在同一字符串里实际出现。只由姓名字段或音乐署名确证的义项仅计入对应记录。已有普通词保留原义，另附作为角色名称的含义与出处。同名的游戏角色和音乐表演者分别说明。

## 词形、例句与计数

《Date Everything!》以含 Self Care 对话的社区导出为本体对白底本。按 Ink 路径对照慕容樱媛简中汉化包 v1.0，数字构建号未证实。专题展示已完成语境校订的词条，配以本站编写或保留原署名和许可的双语例句。游戏出处按原始 Ink 路径和场景去重，保存在 `locations/index.json.z`。有序引用保留每个词条的全部位置，校对时可逐条还原。DLC 路线和待确认归属的记录不计入本体词频。界面先核对字段或运行时映射，尚未计入对白词频。[英文导出来源](https://bazarowespolszczenia.pl/gra/date_everything)

游戏语料按实际拼写计数。带点或和号的缩写保留为独立词形，卷撇号和直撇号归到同一查词键。对白里的缩约、带连字符的写法和已核实的连续短语可按各自词形查询。

- 「游戏出处」在「例句」前展示完整英中原文。两处引用同一句时，只在游戏出处展示，保留不同译文、校注及署名。出处先按完整英文合并，再以每页 20 段分页。大小写、标点或用词不同的原文各占一段。游戏标签放在英文原文上方，英文下方紧接全部中文译文。标签仅显示作品名，同一作品在同句中只出现一次，不响应点击。
- 各作按实际英文记录独立计数。同行中重复出现的完整词形分别计数；同一来源的男女声共享完全相同的台词时合并。频率包含同形词的各种用法，可在出处中核对。各作独立排位，采用与 GTA VI 相同的五枚分色星。
- 普通词的中文义项由 ECDICT 提供。独立变形按词性与可核对的原形关系补义。优先选择与词形完全匹配、直接英中相连的 Tatoeba 例句，并优先选择词义在中文例句中有对应表达的记录。许可、作者和句号在每条例句下可查。对没有配对句的条目可使用原词形游戏例句。专题词条另有结合上下文编写的双语例句。普通词的词典义、机器参考译文与人工校订的场景义项应分别看待。[ECDICT 词典及许可证](../gta-vi/lexicon/ECDICT-LICENSE.txt) · [Tatoeba 使用条款](https://tatoeba.org/en/terms_of_use)
- 所有音标均为美式宽式参考读音；根据拼写给出的专名读音不等同于游戏配音。分词和 IPA 规范化复用 GTA VI 的实现。[ipa-dict 许可](../../meridian-atlas/assets/licenses/ipa-dict.txt) · [发音工具](https://github.com/espeak-ng/espeak-ng)
- 只有同一文本资源中的对应中文才标为「游戏简中」。官方配点器的同键中文另标为「官方配点器简中」。作者核对过的译文标为「本站译文」，本地模型生成的出处译文标为「本站机译」。中文正文与例句采用简体字形，保留原句编号、译者和许可。来自同版游戏的原句按原记录回查。涉及繁体原文的引文只转换字形。同版简中尚未取得的字幕及四代 STBL 不补写成游戏官方翻译。[本地翻译模型](https://huggingface.co/Zoowr/opus-mt-en-zh-ct2-int8/tree/ab1bacf09e2b2666025328d0dbf109503df2cf95)
- 在架游戏的出处正文、已有译文及校注随站点分片提供，查词时只按需读取站内数据。极乐迪斯科网页镜像与底本原有 291 处英中记录或说话人不一致。连同需要转换中文字形的出处，共有 1,042 条记录使用底本英中配对。原文资源的版权属于相应权利人。
- `translation-notes.js` 按原始记录保存中文补充。模拟人生的长文本节选标为「本站节译」。极乐迪斯科有少数分支的简中字段只有引号，另一分支存在完全相同的英文及完整简中时，会注明译文所在分支。找不到对照时注明「本站译文」。

## 重建与验证

以下校验和审校命令的 `--output` 只接受名称，报告保存到 `.local-game-inputs/reports/`。两条 Node 校验命令省略该参数时只校验。单文件导出须使用新的 TSV 文件名。批量导出使用子目录名，会刷新其中的同名报告。

《Date Everything!》的扫描入口是 `games/fieldbook/date_everything.py`。输入波兰语补丁 ZIP、已解压的简中补丁目录和新的 SQLite 目标路径。可加 `--verify-ui-assets` 用 UnityPy 核对实际界面字段，再用 `--publish-reviewed games/date-everything/data.js` 导出已校订词条。随后运行共享索引构建与验证。词条编辑集中在 `date-everything-reviewed.json`，本站例句与游戏出处位置分别保存。

本地简中补丁可放在仓库根目录的 `.local-game-inputs/DateEverything_汉化补丁_v1.0/`。常规共享索引重建使用已生成的词库数据，重新扫描、核对界面资源或导出双语出处时才需读取补丁。

词条批次可追加 `--reuse-scan PREVIOUS.sqlite3`。当英文导出、中文补丁资源、界面核对选项及扫描规则均匹配时，新数据库沿用之前的出处和界面核验结果，只更新词条。指纹缺失或变化时执行全量扫描。

本机核对原句可加 `--export-local-sources`，将对应词条的双语出处生成到 Git 忽略的 `games/date-everything/local-source/`。本地页面在「游戏出处」复用共享排序、去重和分页，标明汉化补丁简中。超过 256 条出处的词条分块写入，页面先读取分组与译文状态，再按页读取所需原句。发现缺译或误译时，可按 Ink 路径在 `games/date-everything/translation-notes.json` 添加人工译文。缺译显示「本站译文」，原译与校译同时存在时分别标明来源。词条或校译更新后重新生成方可匹配新的出处索引。

SQLite 的 `pending_review` 列出全部尚未收录的本体词形、计数和词典线索。用词形在 `pending_review_occurrence` 查对白或选项的全部位置，在 `example_lead` 查可供复核的双语例句编号。仅出现一次和没有词典线索的词形也在待核视图中。

莉莉克题名里的 `T(ornado)arnation` 把 `tornado` 嵌入 `tarnation` 做双关，该处在独立词频中计作一次 `tarnation`。哈珀逐字母念出的 `P E R M A N E N T` 整体计作一次 `permanent`。两处双语出处均保留原拼写，莉莉克题名中单独使用的 `P` 仍各计一次。

界面资源共核对 4,416 个字段，其中 2,098 个字段含中文，31 个由运行时映射覆盖，2,267 个仍为原英文，另有 5 个英文标点或名称变体。其余 15 个都是补丁缺失的 `base_team17_asset_assets_all.bundle` 内的 `ActivityDefinition.displayText` 字段。补丁内的 PC 程序程序集使用 `NullActivitiesImpl`，其平台支持和适用性检查均返回 false。现有资源无法核实这 15 个活动名称的译文或主机版显示。

`build.py` 的第一个参数指向游戏资源目录，第二个参数指向[与 GTA VI 共用的词典输入](../gta-vi/tools/SOURCES.md)。第三方依赖沿用其中的 fastText、msgpack 和 eSpeak NG 等工具。翻译脚本另用 ctranslate2、sentencepiece 与 OpenCC。原始快照、模型和可续跑的翻译缓存均在生成目录外保存。

| 输入文件 | 取得方式 |
| --- | --- |
| `cp-subtitles.json` | [英文字幕固定文件](https://raw.githubusercontent.com/PLeray/CyberPunk-Voices/77fd0131f844b3095e1d6214df0d1dcffda49aa5/data/BDDjson/subtitles.DIVQuO_-.json) |
| `cp-perks-en.js`、`cp-perks-zh.js` | 官方配点器的[英语资源](https://www.cyberpunk.net/build/8603-b6e6f72c476c734a52a4.js)和[简中资源](https://www.cyberpunk.net/build/2477-ecd7e8f7bf0942979611.js)。构建只解析已核对摘要的 JSON 字符串。 |
| `sims-strings.txt` | [1.128.90 英文 STBL 导出](https://raw.githubusercontent.com/BigBadBleuCheese/Sims-4-Tuning/de2474f10552809be14a92b286734a73f2c8c89e/S4S%20Style/Reference%20-%20All%20Strings.txt) |
| `fayde.db` | 从 [FAYDE on-Air 多语言数据库](https://fayde.seadragonlair.co.uk/downloads/development.sqlite3.zip) 取出 `development.sqlite3` 并改名。 |
| `de-en.json`、`de-cn.json`、`de-map.json`、`de-actors.json`、`de-names.json` | 镜像核对工具的 `FILES` 表给出与 [Scribe 数据目录](https://disco-elysium-scribe.pages.dev/) 对应的文件名。只有更换镜像时才需要重建 `mirror.js`。 |

在仓库根目录执行，示例目录名替换为本机实际位置。

```text
python games/fieldbook/sims_expansions.py GAME_INPUTS
python games/fieldbook/build.py GAME_INPUTS DICTIONARY_INPUTS
python games/fieldbook/check_dialogue_mirror.py GAME_INPUTS
python games/fieldbook/translate_sources.py OPUS_MODEL TRANSLATION_CACHE.sqlite
python games/fieldbook/audit_spellings.py GAME_INPUTS --output spellings
node shared/build-word-index.mjs
node games/fieldbook/verify.mjs
python games/fieldbook/build_source_groups.py GAME_INPUTS DICTIONARY_INPUTS
python shared/build_example_dictionary.py DICTIONARY_INPUTS
node shared/verify-example-words.mjs
node shared/verify-game-words.mjs
python shared/verify_chinese.py
```

`daily build --full` 根据本机语料与词条关联生成站内原文分片。赛博朋克 2077、模拟人生 4 和极乐迪斯科按原文 ID 定位，已有译文与校注随正文一并读取。

释义目录、释义正文、例句词形和关联词的分片数由 `shared/words.js` 统一定义。重建共享索引时，已发布的例句词典会按同一规则重新分片。

构建通过 Node.js 为释义、例句、关联词和各作出处分片生成带 SHA-256 内容摘要的文件。无哈希名的数据文件是构建输入。页面引用带摘要的查词加载器，加载器再按版本读取 `hashed/` 下的清单与分片。每次更新先生成新文件，再切换页面引用并清理已失效的哈希文件。发布期间已打开的页面需要刷新才能切换版本。直接修订已生成的数据后，可运行 `node shared/publish-content-shards.mjs` 同步浏览器副本。手工核对浏览器加载时，检查 GitHub Pages 的 `/daily/` 子路径和本地 `file://`。

`shared/example-words/sentence-ids.json` 按规范化英文句子的摘要登记全站例句 ID。已有编号保持原位，新记录追加，删除时保留编号。三作各自的 `source-ids.js` 按原始记录 ID 保留同样的顺序，出处索引按词形分片，词频排序独立计算。跨作品同句的分组键来自规范化英文。关联词的链接前缀和匹配模式随各自分片保存。

构建后运行 `node shared/check-shard-diff.mjs HEAD`，查看相对于指定提交新增、变更及移除的公开内容分片。也可在构建前运行 `node shared/check-shard-diff.mjs --snapshot test-results/shards-before.json`，构建后用 `--from test-results/shards-before.json` 对比。运行 `node shared/verify-shard-locality.mjs` 可在临时副本中重做单条释义和单条例句的回归检查。

更换游戏原文、出处译文、记录或代表例句后，运行 `build_source_groups.py`。它用固定版本的语料重建 `shared/game-source-groups/`，记录哪些出处有中文译文，关联同句的原始记录，并核对独立选取的例句是否也出现在游戏中。第二个参数指向含 GTA VI `en.tsv` 和 `zh-game.tsv` 的目录。

`audit_spellings.py` 将三作的英文字幕、界面或双语对白与各自已发布的词形逐项对照，按出现次数导出未收拼写、记录数、示例键和原文。报告保留带撇号的口语与带重音符的专名，排除占位符、网址和带外语标签的记录。未标记的外语、错别字和名称片段仍需结合语境辨别。

《模拟人生 4》原文提及的套件包 Courtyard Oasis 采用产品页的简中名称「庭院绿洲」。[EA 套件包说明](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/buy/addon/the-sims-4-courtyard-oasis-kit)

本批游戏地名保留英文原拼写，简中名称对照 EA 的中文页面。Nordhaven 对应「北港」，Tomarang 对应「托马朗」，Selvadorada 对应「瑟瓦多拉达」。Brindleton Bay 和 Voidcritter 分别采用发行方的「虎斑湾」和「虚空小怪」。例句回到四代 1.128.90 的界面字符串，本站译文保留其动作和对象。[北港创作者建筑](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/news/the-sims-4-businesses-and-hobbies-creator-builds) · [托马朗与乐租生活](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/news/for-rent-expansion-pack) · [丛林探险](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/buy/addon/the-sims-4-jungle-adventure) · [EA 烹饪技能与虎斑湾](https://help.ea.com/zh/articles/the-sims/the-sims-4/cooking-skill/) · [虚空小怪活动物品](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/event/deck-the-palms-event)

《模拟人生 4》的 Everdew 对应「恒露森林」，Wanderwood Wilds 对应「漫林野地」。悦诗绿境和渡鸦之森分别对应 Innisgreen 与 Ravenwood。萨巴克是巴图的纸牌游戏。死亡学和宝石学各是独立技能，Trendi 是游戏中的时尚应用。游戏原句按字符串键保留，专名沿用发行方的写法。[恒露森林](https://help.ea.com/zh/articles/the-sims/the-sims-4/fairy-guide/) · [悦诗绿境](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/news/enchanted-by-nature-expansion-pack) · [渡鸦之森](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/news/the-sims-4-life-and-death-creator-builds) · [冒险启程](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/news/adventure-awaits-expansion-pack) · [巴图之旅](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/buy/addon/the-sims-4-star-wars-journey-to-batuu-game-pack) · [死亡学](https://help.ea.com/zh/articles/the-sims/the-sims-4/thanatology-skill/) · [宝石学](https://help.ea.com/zh/articles/the-sims/the-sims-4/gemology-skill/) · [Trendi](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/news/ymts-depop-sellers)

### 游戏语料中的全部未收词形

运行 `python games/fieldbook/cover_forms.py GAME_INPUTS DICTIONARY_INPUTS --output coverage --translation-cache TRANSLATION_CACHE.sqlite`。它逐条读取已配置作品的固定原文，区分已收词形、经过双语文本匹配的新增词形、外语或标记疑点、尚待确认的原词义。每款作品的报告列出原词形、出现次数、记录数、示例英中原文、译文来源和全部记录键。只有一次的拼写同样进入报告。完整保留账号中的下划线和连字符。诡奇小镇的异体英文字形在整条原文符合游戏写法时才逐字转写，保留原记录和完整原词，并标明切分时残留的字形片段。产物 `corpus-forms.json` 将能确认归属的词提交给原有游戏词典构建器。自动匹配所得释义仍需逐句复核，单一机器译句不能证明义项。双语资源仅给出社交账号时，展示原账号，并明确区分游戏标签和本站编写的使用例句。

赛博朋克字幕中的 `kiroshi` 记录把义眼显示的英文保存在 `t` 字段。`mothertongue` 的前后句保存在 `b`、`a`，夹入的外语用省略号标出。构建器与页面读取同一英文内容。原始记录仍可按字幕键回查。模拟人生音乐署名按曲名、表演者、创作者和艺名配对。只有每处命中都支持署名义时才按这条规则收词，并保留完整署名、曲名及本站署名节译。资料片情绪状态同时对照调校 XML 的名称和说明键。例如 `S.W.E.A.T.` 的五个字母在同一状态说明中逐项展开。

GTA 的载具、改装和穿戴名称可由同一分类菜单的英中整项配对确认。对白中的省音词同时核对完整拼写及中文语境，人工复核的义项固定到[对应原句](spoken-form-review.json)。极乐迪斯科的姓名成分需要能与说话人全名的简中逐段对应，并在另一句英文对白中以相同拼写指向同一名字。词频覆盖可确认的原文出现次数；单作代表例句优先保留能看出义项的原句。纯资源标记、字幕中有语种标记的外语片段和从未独立出现的社交标识成分保留原文键，核对表不为这些片段套用英语词典义或英文读音。

先重建 GTA VI 和其余已接入作品，再用同一条命令追加 `--verify`，复查结果与实际发布的游戏词条。仓库的 [inventory](inventory/) 目录保存各作品的完整词形清单，每行附出现次数、记录数、处理结果和一条原文键。详表在输出目录另列全部记录键。追加 `--inventory-only` 可只更新详表，`--project` 可单独重建或检查某款游戏。已有未收清单可用 `--baseline PREVIOUS.json` 对照，文件按游戏 ID 保存词形数组；每项都必须有当前候选或已收词条可追溯。译文缓存按完整英文匹配，保留同一快照的缓存可复现机译比对。

运行 `python games/fieldbook/prepare_form_review.py .local-game-inputs/reports/coverage DICTIONARY_INPUTS REVIEW_CACHE.sqlite --output ALL_FORMS.tsv --model OPUS_MODEL --disco-dialogue GAME_INPUTS/fayde.db` 可生成全量核对表，附参考音标、词义线索及可得的双语上下文。词义线索分别标注本作、跨游戏共享词义、ECDICT、中文维基词典或由已有词形推导。极乐迪斯科按原数据库的分支关系列出前置与后续对白，保留说话人、英中原文和记录键。已有中文校注另列一栏，保留游戏原译和校订依据。审校机译单列，可续跑。人工核准前，保留源数据中的翻译类别。

三个专题各自的 `reviewed.json` 保存按原文校订的义项、例句及资源键。从全量核对表收录的词条标记 `inventory: true`，之后重建时仍能在清单中找到它的处理结果。新增或修订时，将原句、中文版与说话场景交叉核对。缺少可靠版本、同版简中或可核资料片归属时，在[交接文档](../../todo/HANDOFF.md)记录范围，待人工决定是否移除该项任务。

## 从例句收录词形

共享索引逐条读取已接入作品展示的双语例句、地图和元素例句，以及静态专题中成对标注的英中段落。词形索引包含原文中的功能词、屈折形式、缩约、保留标点的缩写，以及连字符复合词和组成词。每个词形指向包含它的原句，使用次数、释义和外部词典命中情况不影响提取。全站速查的「例句用词」候选按需读取分页的原句。按完整英文原句合并重复记录，再按词形分页。合并时统一空白和 Unicode 组合字符，保留大小写、标点与词序。每句保留不同的中文译文、游戏归属、署名和许可。游戏标签不附来源链接。游戏词频独立按真实游戏语料计算。

运行 `node shared/verify-example-words.mjs --output example-gloss-review.tsv` 可按命中例句数导出待核词形。每行保留实际原句、译文和来源，优先列出可定位的游戏原文。

GTA 按记录定位的例句使用 `shared/example-words/gta-tokens.json` 保存词形清单和规范化原句的 SHA-256 摘要，公开索引可用这两项重建。改变分词规则时须更新清单版本，并使用固定游戏底本生成清单。回归检查从每个词形查回原句，再从实际例句重走一次分词，核对双向覆盖。已确认的西语片段保留在出处，单独的英语候选范围见构建器的排除表。

例句词义优先复用游戏、地图与元素项目中的释义，并结合实际用法补核。通用释义使用 ECDICT 及固定快照的中文维基词典英语词目，发音使用与游戏共用的美式词表及参考转写。维基词典释义在页面注明原词条及许可。按原文校过的释义见 `shared/example-passages.json`；按完整英文摘录校订的游戏译文见 `excerpt-translations.json`。仅有原句可查时，页面直接展示有出处的双语用例。校过的缩写和屈折词形可在同一条校订记录的 `headwords` 指明查询原形；查询原形也能找到原句中的实际拼写，词频仍按实际拼写统计。[ECDICT 许可](../gta-vi/lexicon/ECDICT-LICENSE.txt) · [维基词典](https://zh.wiktionary.org/wiki/Wiktionary:版权信息) · [固定词典输入](../gta-vi/tools/SOURCES.md)

组合名称按原文中的连续词形计数，同一句中重复出现分别计数。带千位分隔符或小数点的序数保留完整拼写。例如《极乐迪斯科》用 99,999,999.9th 挖苦对方；不会把该处另计为 9th。各作 `reviewed.json` 可用 `lemma` 记录经原句核实的完整拼写供查询。地名、人名和其他专名以游戏原文为据。模拟人生中 Britechester 大学和 Foxbury 学院的中文写法亦可对照[发行方的资料片说明](https://www.ea.com/zh-hans/games/the-sims/the-sims-4/buy/addon/the-sims-4-discover-university)。

## 共享中文义项

汇总索引从各作词条收集中文义项，并按规范化拼写去重。跨作复核过的义项保存在 `shared-senses.json`，每条列出有用例支持的作品。构建时仅替换已复核作品的对应词义，新接入作品的独立含义照常纳入。

「全部游戏」和单作目录首次载入本范围内按词频排好的前 100 条，默认每页显示 35 条。后续翻页按排名读取当前页涉及的词条块。场景、作品、出处和类型各有筛选索引；英文词头与释义共用子串索引，保留中文、空格和标点的连续匹配。组合条件先求交集，再按原词频顺序读取当前页的匹配项。随机抽词使用各自的完整词表，词条详情与全站速查共用按词形划分的数据。

浏览块使用 `slots.json` 中的稳定编号。新增词形在表尾占用新编号，页面通过最新的排序表取行，星级按当前频率阈值计算。子串搜索保留按稳定编号建立的基础索引。校对后只把与基础索引不同的词头和释义写入查询增量，页面用增量替换旧匹配。

更新后运行 `node shared/build-word-index.mjs` 和 `node shared/verify-game-words.mjs`，核对各作的分页、筛选结果、随机词池、星级和例句。

审校后的句库译文可在 `example-translations.json` 按英文句子 ID 校正。界面保留英文作者和许可，中文单列为本站译文。全词库运行 `node shared/verify-game-words.mjs --output game-example-senses.tsv` 可导出例句与共享释义缺少共同中文片段的核对清单，包含词频、作品、原句和译文。意译、省译、繁简字形都会影响字面命中；回读原文后再作编辑判断。GTA 按原文位置读取的例句另由其全量双语核验器检查。
