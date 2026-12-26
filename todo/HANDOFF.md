# Daily 项目交接

## 当前可用

从 [Daily 首页](../index.html) 可进入地图、游戏、元素等八个专题。直接打开 HTML 即可浏览，也可在仓库根目录运行 `python -m http.server 8000` 预览。前台文案、音标、弹窗及随机交互约定见[根目录 AGENTS.md](../AGENTS.md)。

[游戏目录](../games/index.html) 首项是[全部游戏](../games/all/index.html)，随后列出已接入的作品。综合页按合计词频浏览、筛选作品、随机速查与出题。游戏目录右下角的「随机下一题」「随机速查」直接从全部游戏抽取，刷新保留结果，浏览器后退可回目录。各作品共用一个词典界面和一份跨作品中文释义，分项保留本作例句、出处、词频与随机池。旧的[银行场景书签](../games/gta-vi/index.html#scene/bank)可直接打开银行柜台的场景筛选。综合页和各作品词典均可直达首页、末页和指定页，每页可选 10、20、35、50 或 100 条，默认 35 条。调整每页条数会保留原页首词条所在的位置，刷新可恢复页码与条数。

GTA VI 的 Xbox 1.0.2.1 语料已核验 **46,246 个词条、448,345 条英中出处**。所有已收词条都有带原词形的双语例句和美式参考音标。此前的 82 项缩写疑点已逐项复核。新增及尚待判断的拼写均可从[全量词形清单](../games/fieldbook/inventory/gta-vi.tsv)回到原记录。[数据来源与重建命令](../games/gta-vi/tools/SOURCES.md)

首页和各专题聚焦页眉查询框或点击「查询」即进入同一个普通查词页面。查询框、「查看历史」「后退」「前进」固定在页眉。释义与例句在左栏，随机候选、刷新和匹配候选在右栏，手机也沿用这一顺序。等待载入、尚未选词或无本地匹配时，左栏显示浅色词条占位横线。可用右侧「×」、Escape 或浏览器后退返回来源页。刷新或前进恢复输入与所选词条。可用 `copper` 验收完全匹配的专题顺序，依次为世界地图、游戏词典、元素周期表，百度翻译在组末。后续专题接入时追加到[查询顺序清单](../shared/lookup-project-order.json)，模糊候选按相关度排列。查询 `Latvia` 并选择世界地图后，可悬停预览图片，点击或轻触打开遮罩大图。点遮罩、点关闭或按 Escape 可继续阅读该词条。

[世界地图](../meridian-atlas/index.html) 的随机出题入口轮换八种混合复习题型。[元素周期表](../elements/index.html) 收录 118 种元素，另列 4 种虚构物质。页眉下直接显示元素筛选和表格。全站查 `gold` 并选择元素周期表时，左栏直接显示 Au（金）的元素卡片，关联词按所属专题归组，随页面滚动。两者都已接入页眉全站查询，各自保留独立的随机范围。查词页的「查看历史」按最近打开的词条去重，可重开上次所选的项目释义。匹配候选、随机候选和关联词条均记录实际打开的站内词。专题内点选游戏词条、元素、地图地点或随机速查结果也进入同一份历史，可从其他页面重新打开。点选候选时保留输入；后退会回到与输入内容不同的最近一词。外部翻译在新标签页打开。首次空查询会选中当组第一项并显示释义，输入框保持空白。退出后重开、清空查询及跨页浏览沿用同一组候选，只有点候选右侧的「刷新」才重新抽取并选中新组第一项。刷新网页保留原选中项。

## 《Date Everything!》接续

[单作词典](../games/date-everything/index.html)已接入游戏目录、「全部游戏」、全站查词和随机练习。本体词库有 19,129 条，含音标、简中释义和双语例句。扫描库尚有 11,328 个未入库候选，其中 2,675 个仅出现一次，7,173 个出现两至十次。候选含仍须判定的专名、外语片段和异常拼写。玩家选项和对白均计频，DLC 路线排除。「同词速查」按游戏图鉴顺序显示，本作位于末尾。

此前合并发布 8 批共 335 条，每条英文例句都能在扫描库中定位到本体记录，简中与配对补丁或本站校译一致。之前收录的 `catch-22`、`hydroelectric power plant`、`motor oil` 和 `Hail Mary` 仍可查询。机构简称 `GSA` 在该处只给出原文缩写和角色职衔。[国际刑警组织名称](https://www.interpol.int/Who-we-are/Legal-framework/Name-and-logo)、[Catch-22 出版方资料](https://www.simonandschuster.com/books/Catch-22/Joseph-Heller/9781451621174)

2026-12-14 合并 923 批暂存结果，共新增 9,669 个词形。已核对全部新增词的出处、计次、音标和双语例句。560 条本地校译与补丁原译分开保存。共享译注有 112 处与暂存建议不同，保留已有译注，差异记录在本地 `editorial-existing-machine-notes.json`。旧批次见 `release-19010-batches.json`。

2026-12-19 从本体候选按词形倒序提取 1,000 个，新增 119 个词形，关联 130 条不同原文，计 132 次。逐词回读全站索引，核对音标、释义、双语例句、词频和出处，未批量登记整词校对通过。可抽查 `woo-tering`、`zines` 和 `write-off`。运行 `daily review refresh date-everything` 和 `daily audit --strict` 后，99,790 条原文的 831,457 处关联全部匹配，另有 14 项未检出双语，需单独核对。

续做从 `.local-game-inputs/DateEverything_work/scan-19129-final.sqlite3` 的 `pending_review` 提取，按 `pending_review_occurrence` 回查路径。本批输入、采纳名单和查询结果在同目录的 `continue-19010/`。未收候选中，`zooms`、`zag`、`z's`、`yon`、`wrest` 等须先核对《模拟人生 4》相关用例的译文。尚未进入同构库的原句须按 Ink 路径回查原始文本及补丁。

盖亚和大介路线均已无未入库候选。莉莉克的 `lyric_literature` 路径仍有 2,276 个未收词形。《模拟人生 4》的 `BOOR--ING!!!!` 和 `We lust leaked…` 分别疑为拉长的 `boring` 和 `We just leaked…` 的笔误，现有 `boor`、`lust` 出处及词频待修。

- [词条源文件](../games/fieldbook/date-everything-reviewed.json)保存已校订词条。扫描器按 Ink 路径配对含 Self Care 的英文导出与简中补丁 v1.0，共识别 102,985 条本体候选记录，含 27,331 条玩家选项，另有 119 条脚本控制记录不参与计词。英文导出的数字构建号尚未证实。[数据来源与重建命令](../games/fieldbook/SOURCES.md)
- 康妮对白中的 `Sassy Chap Games` 是开发团队署名。[Team17 官方公告](https://www.team17.com/news/announcing-sandbox-dating-sim-date-everything)
- 莉莉克题名 `Mootiny on the Bounty`、`I Know Why the Caged Bird Left Its Situationship` 和 `Cannibal Lectern` 的戏仿参照依次为 `Mutiny on the Bounty`、玛雅·安杰卢的回忆录 `I Know Why the Caged Bird Sings` 和托马斯·哈里斯笔下的 Hannibal Lecter。[美国电影学会目录](https://catalog.afi.com/Film/7072-MUTINY-ON-THE-BOUNTY)、[美国国会图书馆书目](https://www.loc.gov/nls/new-materials/book-lists/maya-angelou-author-poet/)、[企鹅兰登书屋角色资料](https://www.penguinrandomhouse.com/series/C00/hannibal-lecter-series/)
- `Berating for Godot`、`Brave New Woopsy`、`Luberomancer`、`It's a Wonderful Lube` 与 `Lubefellas` 依次参照以下剧作、小说和电影。[Waiting for Godot](https://groveatlantic.com/book/waiting-for-godot/)、[Brave New World](https://www.penguin.co.uk/books/357838/brave-new-world-by-huxley-aldous/9780099518471)、[Neuromancer](https://www.penguinrandomhouse.com/books/538861/neuromancer-by-william-gibson/)、[It's a Wonderful Life](https://catalog.afi.com/Catalog/moviedetails/27682)、[Goodfellas](https://catalog.afi.com/Catalog/moviedetails/55206)
- `His Pickled Materials`、`The Fellowship of the Pickleballs` 和 `Boners, Drive-ins, and Dives` 分别借用了小说系列名、小说名和电视节目名。[His Dark Materials](https://www.penguinrandomhouse.com/series/HDM/his-dark-materials/)、[The Fellowship of the Ring](https://books.google.com/books?id=m7jvzgEACAAJ)、[Diners, Drive-Ins and Dives](https://www.foodnetwork.com/shows/diners-drive-ins-and-dives?oc=linkback)
- `Take a Walk on the Pickle Side` 与 `Five Easy Chapters` 分别借用了歌曲和电影的题名。[卢·里德录音](https://www.youtube.com/watch?v=rUiFfD98frg)、[索尼影片资料](https://www.sonypictures.com/movies/fiveeasypieces)
- `Final Fantasy Camp`、`The Perks of Being a Billionaire`、`Eternal Orgy of the Spotless Mind` 和 `Last Tango in Sprawlsville` 依次借用以下游戏系列、小说和影片题名。[Final Fantasy](https://eu.finalfantasy.com/35th)、[The Perks of Being a Wallflower](https://www.simonandschuster.com/books/The-Perks-of-Being-a-Wallflower/Stephen-Chbosky/9781982110994)、[Eternal Sunshine of the Spotless Mind](https://www.focusfeatures.com/eternal_sunshine_of_the_spotless_mind)、[Last Tango in Paris](https://catalog.afi.com/Catalog/PersonDetails/19562)
- `Tuesdays with Malmoor`、`A Basketball Dog's Purpose` 和 `Independence Dog` 借用书名和片名。[Tuesdays with Morrie](https://www.penguinrandomhouse.com/books/1588/tuesdays-with-morrie-by-mitch-albom/)、[A Dog's Purpose](https://amblin.com/movie/dogs-purpose/)、[Independence Day](https://www.20thcenturystudios.com/movies/independence-day)
- `rizz` 采用网络俚语义。虚构球队 `Utah Sax` 借用了犹他爵士队的英文队名。[牛津大学出版社词义说明](https://corp.oup.com/news/rizz-crowned-oxford-word-of-the-year-2023/)、[Utah Jazz 球队官网](https://www.nba.com/jazz/)
- 《模拟人生 4》的歌曲录音署名 `Fueled By Ramen` 是唱片厂牌名称。[Fueled By Ramen 官方资料](https://www.elektra.com/fueledbyramen)
- 题名 `Twin P. Eeks`、`Dial P for Pompadour`、`Bi Centaurian Man` 和 `The Fangs and the Fury` 分别借用了剧集、电影和小说的名称。乐队名 `Scaly Dan` 与题名 `Reelin' in the Tears` 对应 Steely Dan 及其歌曲。[Twin Peaks](https://www.paramountplus.com/shows/twin_peaks/)、[Dial M for Murder](https://catalog.afi.com/Film/51185-DIAL-M-FOR-MURDER)、[Bicentennial Man](https://d23.com/a-to-z/bicentennial-man-film/)、[The Sound and the Fury](https://www.penguinrandomhouse.com/books/808444/the-sound-and-the-fury-by-william-faulkner/)、[Steely Dan 官方唱片目录](https://www.steelydan.com/description?albumId=25)
- `Slay It Again, Sam`、`The Vampire Chainsaw Massacre`、`The Wizard of Pause` 和 `Malmost Famous` 借用了影片题名。[Play It Again, Sam](https://catalog.afi.com/Catalog/MovieDetails/54384)、[The Texas Chain Saw Massacre](https://blogs.loc.gov/loc/2024/12/holy-texas-chainsaw-its-the-2024-national-film-registry/)、[The Wizard of Oz](https://www.oscars.org/collection-highlights/wizard-oz)、[Almost Famous](https://www.paramount.com/movies/almost-famous)
- `All the President's Wen`、`Sponsor Your Local Sheriff`、`Mentor the Dragon`、`Singin' Down the Drain` 和 `A Heartbreaking Work of Staggering Malmoor` 借用了电影或书籍的题名。`spon-con` 取赞助内容的网络口语义。[All the President's Men](https://catalog.afi.com/Catalog/MovieDetails/53913)、[Support Your Local Sheriff!](https://catalog.afi.com/Film/21649-SUPPORT-YOUR-LOCAL-SHERIFF%21)、[Enter the Dragon](https://www.loc.gov/item/96506175/)、[Singin' in the Rain](https://catalog.afi.com/Catalog/MovieDetails/50652)、[A Heartbreaking Work of Staggering Genius](https://www.penguinrandomhouse.com/books/45415/a-heartbreaking-work-of-staggering-genius-by-dave-eggers/)、[剑桥词典的 sponcon 释义](https://dictionaryblog.cambridge.org/2019/06/10/new-words-10-june-2019/)
- `Let the Right One Bone`、`Gone Twilight Gone` 和 `Poor, Unfortunate Xanders` 的题名借用了电影和歌曲。`American Maestro` 是本作的虚构音乐选秀名，补丁有三种译法。`n'est-ce pas` 按法语收录。[Let the Right One In](https://www.magnetreleasing.com/lettherightonein/)、[Gone Baby Gone](https://www.miramax.com/movie/gone-baby-gone/)、[《小美人鱼》歌曲及 American Idol 节目资料](https://d23.com/american-idol-reveals-top-10-disney-night-songs/)、[Larousse 法语词典](https://www.larousse.fr/dictionnaires/francais/n_est-ce_pas/54322)
- `Double Condenmity`、`Once Upon a Time in Tinselwood` 和 `The Malmoor Redemption` 借用了以下片名。游戏书名保留自己的拼写，例如 `Condenmity`。[Double Indemnity](https://catalog.afi.com/Film/2201-DOUBLE-INDEMNITY)、[Once Upon a Time in Hollywood](https://www.sonypictures.com/movies/onceuponatimeinhollywood)、[The Shawshank Redemption 官方预告](https://www.youtube.com/watch?v=PLl99DlL6b4)
- `A Star Isn't Born`、`Dial M for Malmoor` 和 `Guess Which Dark Lord Is Coming to Dinner` 借用以下电影题名。`Johnny Appleseed` 是约翰·查普曼的绰号，莉莉克的比喻取他播种育苗的典故。[A Star Is Born](https://catalog.afi.com/Film/51362-A-STAR-IS-BORN)、[Dial M for Murder](https://catalog.afi.com/Film/51185-DIAL-M-FOR-MURDER)、[Guess Who's Coming to Dinner](https://www.sonypictures.com/movies/guesswhoscomingtodinner)、[美国国会图书馆的 Johnny Appleseed 资料](https://www.loc.gov/item/today-in-history/september-26/)
- `Schrödinger's Gyatt` 借用薛定谔的猫思想实验，并以网络俚语替换原题中的猫。音乐比赛支线的拟题用 Death 替换唱名序列最后一个 do。航班对白中的 `DFW` 是达拉斯—沃斯堡国际机场代码。[美国物理学会](https://www.aps.org/apsnews/2002/03/march-1935-schroedingers-paradoxical-cat)、[剑桥词典的 gyatt 释义](https://dictionary.cambridge.org/us/dictionary/english/gyatt)、[《音乐之声》唱名歌资料](https://rodgersandhammerstein.com/song/the-sound-of-music/do-re-mi/)、[IATA 机场代码](https://www.iata.org/en/publications/directories/code-search/?airport.search=dallas)
- 界面比对覆盖 4,416 个资源字段，其中 2,098 个字段含中文，另有 31 个由运行时映射覆盖。仍有 15 个活动名称因补丁缺少资源文件而无法核对。界面覆盖单独记录，未并入对白词频。
- 本地启用 `--export-local-sources` 后，单作和全站查词可显示作品标签、英文原句及已有简中译文。原句文件位于被 Git 忽略的 `games/date-everything/local-source/`。公开站点缺少这份本地原句数据时，隐藏对应出处卡片；各词条仍可查到双语用法例句。
- 接续时从扫描库的 `pending_review` 选取候选，通过 `pending_review_occurrence` 回查本体记录。结合对白、选项或界面用途判定义项，必要时简述作品语境。批量写入词条源文件后，先生成单作数据，再重建全站索引并运行 `node shared/verify-game-words.mjs`。浏览器可用 `checkmate` 核对新义项、`blink` 核对本地双语出处和链接排序，并抽查随机练习的刷新续看。

## 游戏专题实施顺序

按下表顺序交付。每款先打通一组有出处的场景、词条和练习，再扩展语料。

| 顺序 | 专题与状态 | 下一步与交付物 |
| --- | --- | --- |
| 1 | **GTA VI（GTA6）** · 已有可用专题，继续校订 | 逐项处理全量未收词形，包含只出现一次的词。按词频排列工作清单，逐条回查口语、俚语和专名的上下文，对照同版简中补义和语域。把有任务、地点或界面可定位的文本补入场景卡。重建词频、出处和查询索引，核验例句与原题往返。 |
| 2 | [赛博朋克 2077](../games/cyberpunk-2077/index.html) · 英文字幕、官方双语专长可查 | 英文资源有 97,907 个带文本和路径的字幕 ID。2.0 专长体系的 6 个分支、193 个专长有官方同键英中名称。字幕导出物的具体零售补丁号和全份同版简中未核实。不可据专长表推断对白版本。 |
| 3 | [模拟人生 4](../games/the-sims/index.html) · 四代本体及资料片 | 1.128.90 快照有 166,752 个英文字符串键。68 个 DLC 的出处可与同版英文表对照，其中包括 21 个扩展包和 12 个游戏包。普通字符串和已确认的资料片引用在出处中分别标示。四代同版简中仍待取得。 |
| 4 | [极乐迪斯科](../games/disco-elysium/index.html) · 同库双语对白、分支及技能可查 | 最终剪辑版相关 FAYDE 快照有 69,797 条非空英中对白配对，可沿前后选择和回应复核。游戏的零售数字补丁号未公开。继续按实际分支校订讽刺、双关与专名。 |
| 5 | [Date Everything!](../games/date-everything/index.html) · 本体对白和玩家选项 | 继续校订未收词形，界面字段按上述范围单独核对。 |

**来源判断。** 新增的三个专题都有可定位的游戏原文。极乐迪斯科符合逐句英中对照与分支回查条件。赛博朋克的英文字幕和双语专长、模拟人生的界面文本各自独立计入。本站编写的例句及参考译文与游戏原句、官方简中分开标明。没有可靠版本证据的范围保留待办，须经用户人工确认方可移除任务。[游戏版本、数据与重建说明](../games/fieldbook/SOURCES.md)

赛博朋克 2077 有 22,247 个词条，模拟人生 4 有 36,848 个，极乐迪斯科有 27,141 个。每条附美式参考音标、原词形双语例句与游戏出处。各游戏专题共用词条行、词频星、原词高亮及出处分页组件，列表、释义和答题页使用同一套响应式样式。人工校订的场景词与从语料匹配的通用词应区别对待。后者仍需逐项核对语境，例如《极乐迪斯科》的 `amp` 在天线对白中指放大器，而整句 `black body bag` 不能支持物理学术语「黑体」。

## 本轮校订与接续

该次固定语料快照共扫描 914,891 条原文记录。最初一版清单的 54,536 个「游戏＋拼写」均已在原文或已收词条中找到。上一批合计新增 219 个词条，同一拼写在不同作品中分别计数。全量清单共有 73,147 项，其中 46,529 项只出现一次。清单内有 9,761 项现有独立词条，其中 6,056 项只出现一次。其余 63,386 项包括待核英语、明确标出的外语、资源片段和已能还原的异体字。每项保留出现次数、记录数、处理结果与原文键。词频用于排序；可定位的分类菜单名称、署名、对白和界面原句均可独立作为核对起点。

| 专题 | 本轮扫描的词形 | 已进入本作词典 | 对照样例 |
| --- | ---: | ---: | --- |
| [GTA VI 全量清单](../games/fieldbook/inventory/gta-vi.tsv) | 26,437 | 4,666 | 包括 3,383 个游戏社交标识和 150 个同版分类界面名称。载具列表中的 AirMule 配对「飞骡」。话题 `#4thtimelucky` 在同条简中写作「#事不过四」。 |
| [赛博朋克 2077 全量清单](../games/fieldbook/inventory/cyberpunk-2077.tsv) | 11,690 | 487 | `musta` 是 must have 的口语写法，`a media` 可指记者，`rippers` 指义体医生，Kabuki 在街区对白中指歌舞伎区。已恢复义眼字幕标签中内嵌的英文，核准了超梦任务中 scrollin’ 的「录制」义。 |
| [模拟人生 4 全量清单](../games/fieldbook/inventory/the-sims.tsv) | 24,244 | 2,696 | `trabeated` 指使用承重过梁的梁柱结构；健身用语 `lats` 是背阔肌，器材上的 `cables` 是拉索。角色及家谱模板的 675 种名称、品种、地区名或头衔均能查到明确的字符串字段。Baby Ariel 同时是角色名和歌曲表演署名。资料片的 P.R.I.M.A. 是一款台式电脑。SugarBops 是课堂事件的袋装零食，Thi 是其他模拟市民谈论的角色，六处出现内容都已校译。诡奇小镇 19 条异体英文保留原字形，可按普通拼写核对。 |
| [极乐迪斯科全量清单](../games/fieldbook/inventory/disco-elysium.tsv) | 10,776 | 1,912 | 其中 238 个完整名称来自实际参与对白的角色、物品或技能标签；只存在于资源表的标签单列。结合上下文校正了 `natural` 在谈论用药增肌时的反讽和 `Dei` 在人名中的译法。 |

此前按原始记录补录了带数字的序数词、组织名和地名，并核对组合词的词频。GTA 的 NINE1NINE 是九幺九夜店。《赛博朋克 2077》的 6th Street 是六街帮，Konpeki 也可指东京分店。《模拟人生 4》的 Old New Henford 是街区，Foxbury Institute 是学校。《极乐迪斯科》的 41st 可以代指第 41 分局，99,999,999.9th 是对白中挖苦人的序数。三作另补 24 条完整名称。逐句复核《赛博朋克 2077》的 125 条和《模拟人生 4》的 103 条机译例句，并为《极乐迪斯科》的 15 条对白和界面说明补充本站校译。

GTA 界面高亮的 222 个候选中，166 个已按实际出现的词形、短语或完整名称收录，关联 2,150 组词条与英中原文。余下 56 个候选仍待回查，包含普通界面短语、带数字的出口名和物品名。已收的 `pick-up location` 随任务区分取货、接人和收款，`concessions building` 对照对白中的小卖部和界面的「临时建筑」，`key fob` 涵盖门禁钥匙扣和车钥匙。按记录另补 9 条中文校译。独立词和原文短语都可查各作品全量清单中的计数与记录键。

其余三作新增 53 个词条，共选取 103 条可定位的英中例句与出处。赛博朋克的 `scop` 有合成食品、糊弄人的鬼话及把人比作烂泥等用法，`gonked` 可说人犯傻、设备失灵。英语对白说明夜游鬼是当地最大的乱刀会团体，分别保留组织名和成员义。模拟人生的 `Simmi` 是单个胶囊玩偶，`Simmies` 也指整套收藏。极乐迪斯科的 `Saint-Batiste` 包括城市、同名制药公司及其药品，`kipt` 和 `kipts` 明标种族蔑称。赛博朋克和模拟人生另有 120 条、118 条包含本批词形的英语出处摘录逐条校译，同一份校译用于 311 处词条出处展示。极乐迪斯科另补 7 条本站校译，保留游戏简中。

本批从当时的 108 个候选入手，人工新增 120 个词条（GTA 26、赛博朋克 29、模拟人生 30、极乐迪斯科 35），含可定位的完整专名。音乐版权署名另核出 David、Millie 和 Julien 三个人名。GTA 的 `freakin'` 有加强语气和让人害怕两种用法，42 次 `UrgentPulse` 都位于不可见的界面标记。赛博朋克的 Alex 分别指里德的前队友和生物技术公司的一名员工；荒坂的简称保留原拼写 `'Saka`。模拟人生酒馆名里的 `Oga’s` 表所属，`Oga’s alright` 则是 Oga is。极乐迪斯科的 `tare` 包括可退押金的空瓶，`Rehm Prefect` 是无线电计算机的型号。赛博朋克和模拟人生分别校译了 253 和 223 条原文摘录。模拟人生的歌曲《Natural》另可查完整版权署名，短摘录已由整条记录取代。用来说明篮球位置的例句将明星控球后卫误译为“星座警卫”，现按原句校正。下一轮继续回查含本批词形的其余摘录、GTA 余下的 56 项界面候选，以及各作品清单中尚未逐项处理的拼写。可从 GTA 的 `wit'` 和 `1B`、赛博朋克的 `'n'` 和 `name’s`、模拟人生的 `Vol` 与 `Mt.`、极乐迪斯科的 `woman’s` 与 `no-no` 接续；人名和外语搭配另查完整名称。

此前 GTA 的 129 种拉长拼写已用对应简中核对感叹、戏谑、粗俗或夸赞等用法。赛博朋克按对白复核了 11 个词形的 14 条出处，包含 megapotty 模仿 megacorp 的玩笑。极乐迪斯科按对白与分支核对了 15 个词形的 28 条出处，另为 6 条原译有歧义或省译的记录配上本站校译。此前已逐句校订赛博朋克与模拟人生的 271 条机译例句。该批两作共 453 个清单词形的校订例句与原文键在各作 `reviewed.json` 中可查。GTA 与极乐迪斯科另有 1,971 个词条是根据双语文本与词典进行的义项匹配，仍须逐句辨别。两作另有 125 条口语省音已将核准义项固定到对应对白。可按[重建说明](../games/fieldbook/SOURCES.md)生成全量英中核对表与每项的全部原文键。本地全量核对表 `test-results/coverage/all-games-review.tsv` 包含 73,147 项。其中 72,804 项已有中文上下文，另有 342 项的代表出处标为非英语。1 项取自许可文本中的 Python 1.6b1 版本号，保留原始记录供核对。中文上下文分别注明同版简中、本站译文、署名节译或待核机译；其中 31,632 项仍用机译作为核对线索。极乐迪斯科有 9,275 项可沿原数据库查读前置对白或后续分支。

此前逐项核对了当时缺少独立释义的 315 种以撇号加 s 结尾的拼写，以及重建时新增的一种。GTA 的 `MPG's` 在抱怨车辆费油的对白里是 MPG 的复数；查 MPG 可打开原词形与同版英中出处。`ID's` 在有人要把录像发上网的对白里是动词，意思是「认出」。极乐迪斯科的 `'tis's` 则是说话人改口评价歌曲时的含混说法。核对时保留游戏拼写和原句，仅将有依据的原形作为查询别名。

逐句反查索引收录 124,968 条不同的英文原句及其中文译文，共 68,179 种规范化拼写、1,381,097 个词形与原句的对应关系。13 种只在西语片段或残缺标记中出现的拼写保留在原句中，68,166 种已建立英语例句反查索引，均有参考音标。其中 21,591 种拼写尚未作为独立游戏词条出现；8,768 种仍待核对独立中文义，查询时可直接读到双语原句。全部词形均须核对；例句命中数仅用于排序。分词和词典重建命令见[游戏词典维护说明](../games/fieldbook/SOURCES.md)。

全站查 `thrusts` 时显示同拼写的游戏词典候选。底层例句索引中，候诊室里做蹲撑伸腿的用法例句只计一次，同时列出 GTA VI、模拟人生 4 和极乐迪斯科及原句署名。不同译文和校注随对应来源保留。GTA VI 健身菜单的 `Hip Thrusts` 对应游戏简中「臀推」，已单独收录。[用法例句](https://tatoeba.org/en/sentences/show/7349940)

验收用《模拟人生 4》`polymers` 收录的 Tatoeba 第 11142592 号用法例句，逐词检查 18 种拼写都能查回该句。此前漏收的 `thermoelectric`、`nanotubes`、`graphene` 和 `nanoparticle` 已有音标与语境义。例句中 graphene 译作「石墨烯」。另可从《赛博朋克 2077》的肌肉强化材料对白验证 Graphene 的游戏出处。授权例句中的科技报道用语不计入模拟人生的游戏原文词频。[授权句来源](https://tatoeba.org/en/sentences/show/11142592)

全站中文已按[简体规则](../AGENTS.md)重建。Tatoeba 的繁体例句以简体显示并保留句子编号、署名与许可。极乐迪斯科的镜像按需读取也使用简体对白与角色名。查询 `magazine` 可检查书刊与弹匣两种语境。按句子编号校订了 15 条例句译文，包括 `wanderlust` 对远行的向往、`new issue` 的杂志新一期，以及 `and whatnot` 接在列举末尾表示「之类的东西」。游戏对白另核对了 `pander to` 的贬义和说话人的轻蔑语气。

查询 `atlas` 时需区分人名和「地图集」。《模拟人生 4》1.128.90 命中 13 条，涵盖家庭对白与介绍、独立名称、吊灯、书名和音乐出版署名，均已配本站译文。英西同形词筛选曾漏收这个英语专名。极乐迪斯科双语资源另有 Isolary Atlas（阿特拉斯洲），该名称没有关联对白，暂留作资源线索。当前 GTA VI 英文表、赛博朋克字幕与专长名称均未检出独立词形。

`neighborly` 在 GTA VI 有 4 条对白、赛博朋克有 1 条、模拟人生 4 有 26 条。三作共享「像好邻居一样友善、热心」的释义。已校订 Tom 例句及后两作全部出处的本站译文，并补入凯里打趣的烧烤、租客特征和「友好斗殴」的反讽。

首页改为八个紧凑入口。游戏词和其他专题的词组可从「关联词条」双向打开。回归样例为《模拟人生 4》的 `fondue` 与世界地图瑞士条目 `Cheese fondue`，在单作、全部游戏、全站速查三种入口都应可用。

游戏词典已有同一拼写时，全站查询合并为一个「游戏词典」候选，省去重复的「例句用词」入口。其他专题、仅在例句中出现的拼写以及底层例句出处均保留。星级按各作可核实的总次数计算。代表例句按上表游戏顺序取一条双语例句并标明来源。出处先列有中文译文的原句，再列其余原句，两组各按上表作品顺序排列，每页最多 20 条。游戏专题内继续按本作统计、出题和随机选词。跨作核对补充了 `gig` 的零工、副业、演出，以及 `bank` 在球桌、储物柜、电池组与口语搭配里的用法。

共享词库共 65,207 种拼写。已核验 156,049 条直接存储的双语例句记录及 14,517 条按位置读取的 GTA 英中例句。该批次的代表例句均检查原词形。前一轮另补 15 个跨作品词形的常见漏义，包括 `there` 的存在句、`like` 的介词用法、`no more … than` 的比较和 `head off` 的动词与名词结构。

按[重建与验证说明](../games/fieldbook/SOURCES.md)可导出例句和释义缺少共同中文片段的核对清单，也可按作品导出未收拼写。原始分词口径的未收报告仍可复算；包含社交标识、保留标点的缩写及异体字的全量清单见上表。上一轮按原记录逐句校订了 19 条此前有漏译或误译的游戏文本，已同步至 91 处展示这些文本的词条出处样本。全库字面筛查仍有 70,885 条待辨别的例句记录，含意译、省译和同义改写。继续覆盖每个未收词形和每条待核例句，对照说话人、动作和语域判定义项；高低词频只影响排列顺序。GTA 的独立全量报告同时检查了 3,485,638 个词形与出处的对应关系。

## 每款专题的验收

- **游戏出处。** 每个词形至少对应一处可定位的游戏英文原文，保留作品、版本、场景与同版简中或明确标注的本站译文。西语不作词条。原创例句与游戏原文分别标明。
- **释义和例句。** 每条都有美式宽式 IPA、覆盖例句实际用法的中文释义、含原词形的例句和中文译文。俚语、粗俗或反讽标在具体义项上。综合与分项读取同一份中文义项，各作保留自己的出处，例句逐条标出来源。
- **场景与练习。** 从游戏目录进入场景，查看词条，完成一题，打开释义再返回原题。桌面和手机均核对右下角「随机下一题」「随机速查」覆盖当前作品的完整题库与词池，并验证刷新后题目、选项和作答状态可恢复。
- **全站查询。** 新词库通过 `lookup-collection.mjs` 或静态词条属性接入[共享索引构建器](../shared/build-word-index.mjs)，运行 `node shared/build-word-index.mjs`。从首页搜一个跨游戏同词，再从各游戏内部查询，核对项目归属和退出查词页后的阅读位置。
