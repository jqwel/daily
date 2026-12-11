# 《看门狗：军团》词汇语料交接

目标作品为 Ubisoft Toronto 的《Watch Dogs: Legion》（2020 年首发，2023 年登陆 Steam）。**已确认以首发期英文主语言表的 270,302 条带 ID 记录为基线，按单人本体范围开展 Daily 接入。** 语料仅从互联网获取，无需购买或安装游戏。具体构建号、对白覆盖缺口和同构建简中仍需核查，随接入记录保留。[育碧作品页](https://www.ubisoft.com/en-gb/games/watch-dogs-legion)

## 2026-12-11 完整对白溯源核验

从 ZenHAX 首帖的网页存档定位到附件 `9425`、`9427` 和 `9447`，均已下载并可解包。前两份包含同一份 `main_english.loc`，解包后均为 3,233,120 字节，SHA-256 均为 `005a9b3b742d84b716276b6e90e006e008cd35d0cf1c8994dc29d7680c449654`。附件 `9447` 内的早期英文转储有拼接错乱。用公开读取器对存档中的独立 `.loc` 重新导出，可以恢复受影响的样例及字符串 ID。全过程只读取了论坛附件中的语言资产。[存档论坛帖](https://web.archive.org/web/20230429100145id_/https://zenhax.com/viewtopic.php?t=14349) · [原始 LOC 附件](https://web.archive.org/web/20230429100145id_/https://zenhax.com/download/file.php?id=9425) · [英文转储附件](https://web.archive.org/web/20230429100145id_/https://zenhax.com/download/file.php?id=9447) · [读取器源码](https://github.com/ahmet-celik/watch-dogs-loc-tool/blob/master/Loc.cs)

| 项目 | 核验结果 |
| --- | --- |
| 可复用数据 | [重新导出的英文 ID 文本](../.local-game-inputs/watch-dogs-legion/zenhax-2020-source-id-text.txt)为 UTF-16LE，共 270,302 条非空记录和 270,302 个唯一字符串 ID，SHA-256 为 `1204a35f9869074a013e792dfe92337c1b1f5477fd1c6f657ea6da45e940f399`。记录混有界面、道具、人物资料和对白，分类后才能统计对白条数。 |
| 版本 | 原始 LOC 随 2020 年 11 月 2 日论坛帖子提供。结合首发时间，可把来源限定为首发期快照。原帖未给平台构建号，文件头的版本字段是 LOC 格式版本。11 月 8 日帖子的原始 TXT 按与 LOC 相同的顺序导出，行数相同，部分行文字受旧导出错误影响。[论坛迁移帖](https://reshax.com/topic/7675-watch-dogs-legion-loc-tool/) · [PC 补丁时间线](https://github.com/claabs/watch-dogs-legion-version-manager#version-dates) |
| 主线与语境 | PowerPyx 首发攻略列出的 36 个主线任务标题全部找到。另抽查到终章固定对白和不同措辞、`Finding Bagley`、招募欢迎语及短促环境台词。标题命中证明各任务有对应字符串，逐任务对白和全部触发分支仍需核实。[首发主线任务清单](https://www.powerpyx.com/watch-dogs-legion-story-length-playtime/) |
| 序章对白抽样 | Wiki 序章中至少五词的 101 条不同对白，统一大小写、标点和空白后，79 条与单个字符串完全匹配，12 条完整出现在较长的字符串里。另有 8 条命中相同长片段，常见差异是分句、舞台说明和转录用字。其余 2 条在该次文本检索中未定位，需核对是否为现场台词、转录差异或资源缺口。 |
| 其他语言与构建 | 同时期公开资源清单列出 `main_chs.loc`、`main_chs_alt.loc` 及英文资源，清单只有路径。已取得的两个 LOC 附件都只含英文，尚无可直接取得的同构建简中包，也没有后续更新及 `Bloodline` 完整英文覆盖的证据。[同期公开资源清单](https://github.com/gibbed/WatchDogsLegion-File-Lists/blob/75e3e780d132366fd7b5197e81f69cf74dc6b092/patch.filelist) |

另核验了 Multicor 的公开 `wd.zip`，只读取了需要核对的成员。示例目录的英语 XML 有初代《看门狗》及其 `Bad Blood` 标记。另两份文件虽叫 `main_english.xml`，实际为《军团》的土耳其语或混有土耳其语和匈牙利语的翻译工作表，三份文本均未命中上述 101 条英文序章样本。捷克语补丁页面标注支持 1.6.3 和 `Bloodline`，面向付费支持者提供捷克语安装包。GitHub 社区工具提到的英文 `main_languages` 工作簿，在已抽查的公开仓库和发行包中未找到。上述线索暂未补齐英文对白或简中资源。[Multicor 档案](https://drive.google.com/file/d/1lQx2ImbnBLAF_G4oRw70SBstEayRfrHP/view) · [捷克语补丁说明](https://squiee.cz/cestiny/watch-dogs-legion/) · [社区工具说明](https://github.com/Serofix-code/WDLConsoleCompanion-Standalone)

## 可用来源与覆盖范围

- **英文对白。** Watch Dogs Wiki 的 `Operation Westminster/Transcript` 包含开场伦敦旁白、任务对白和编辑者写的场景描述。Wiki 转录分类里只定位到这一份《军团》任务稿。另查 `Restart DedSec`、`Light A Spark`、`Reporting For Duty`、`Hard Reset` 四个转录页，MediaWiki API 均返回缺页。英文实况标有章节点，序章从 `00:02:08` 开始，`Restart DedSec` 从 `00:15:26` 开始，可用于回听和定位。[序章转录](https://watchdogs.fandom.com/wiki/Operation_Westminster/Transcript) · [转录分类](https://watchdogs.fandom.com/wiki/Category:Transcripts) · [英文实况](https://www.youtube.com/watch?v=zFTiX4S2pv4)
- **人物档案。** Wiki 表格按出生地、职业经历、财务、移民身份、就医、政治立场、休闲活动等分组，多数条目有数值 ID、名称和英文文本。育碧的 GDC 讲解说明，部分人物日程和记忆用模板动态拼接。Wiki 为简洁省略了大量女性角色重复条目，并单列发售后内容与 E3 展示条目。模板须结合实际招募界面校验再收录。[人物档案表](https://watchdogs.fandom.com/wiki/Metadata_(Watch_Dogs:_Legion)) · [育碧 Census 系统讲解](https://media.gdcvault.com/GDC%2B2021/Census_GDC2021-Complete.pdf#page=85)
- **收集品与任务界面。** `Data Drive Entry` 提供名称、记录类型和拾取位置。部分地点页另有正文，已保存酒吧 `Bricklayers Arms` 作为短信样本。攻略可用于找任务目标和界面截图，攻略作者的复述需要与游戏文本分开核对。[收集品目录](https://watchdogs.fandom.com/wiki/Data_Drive_Entry) · [酒吧地点页](https://watchdogs.fandom.com/wiki/Bricklayers_Arms) · [任务攻略](https://guides4gamers.com/watch-dogs-legion/quests/)
- **英文实况转录。** Dailymotion 的 Xbox Series X 实况网页可读带时间戳的英文转录，约 `09:47` 起有一段招募对话，`26:26` 起有新闻播报。转录里可见专名误写，如 `Clan Kelly`，应按实况与游戏资料校正。公开字幕列表接口返回 0 条，网页转录可用于定位，独立字幕文件尚未取得。[Dailymotion 实况及转录](https://www.dailymotion.com/video/x9zm7jm)
- **简中实况。** Steam 标明有英语配音和简中界面与字幕。B 站 30 集中文流程含主线、部分支线和招募，第 1 集包含序章与重启 DedSec，另有 15 集主线流程可交叉定位。实测两套视频的首集在公开播放器接口均返回 0 条独立字幕轨，后续靠播放器中的画面核对。其余分集的字幕轨、画面字幕和零售补丁号尚待核实。[30 集中文流程首集](https://www.bilibili.com/video/BV1Ya411c7hE/?p=1) · [15 集主线流程首集](https://www.bilibili.com/video/BV1u54y1r7Xm/?p=1) · [Steam 语言表](https://store.steampowered.com/app/2239550/Watch_Dogs_Legion/?l=english)
- **简中图文旁证。** 游民星空序章页有开场旁白的中文整理，3DM 和游侠网有分任务的游戏截图，可用来定位字幕和界面文字。Wiki 英文稿开场写 `twelve-thousand years`，游民星空正文写「一千两百年」。这一处要回听英语、核对简中画面再定稿，攻略正文按站方整理记录。[游民星空序章](https://www.gamersky.com/handbook/202010/1332331.shtml) · [3DM 序章图文](https://www.3dmgame.com/gl/3819402_4.html) · [游侠网序章图文](https://gl.ali213.net/html/2020-10/509471_7.html)
- **旧下载入口。** Dosya 的外链和网页存档均显示文件下架。ResHax 迁移站的附件下载需登录，ZenHAX 的网页存档附件可以直接取得。另查的 `localization.json` 仅含姓名和姓氏。[失效附件](https://dosya.co/7gcmy6dzc0h9/main_english.loc.rar.html) · [ResHax 附件页](https://reshax.com/files/file/1479-languagesrar/) · [姓名映射文件](https://github.com/Serofix-code/WDLConsoleCompanion-Standalone/blob/84417adb42b31c360fe23aac6fe67a00fa9c37ce/src/WDLConsoleCompanion/config/localization.json)

## 已取得的本地语料

快照存于仓库根目录下 Git 忽略的 `.local-game-inputs/watch-dogs-legion/`。通过 MediaWiki API 按下列修订号获取，原始页面正文在 JSON 的 `parse.text["*"]`。修订号用于复核 Wiki 内容，游戏版本需另查。

| 本地文件 | Wiki 修订号 | 实测范围 |
| --- | ---: | --- |
| [序章英文转录](../.local-game-inputs/watch-dogs-legion/fandom-operation-westminster-transcript.json) | 95791 | 125 条有说话人标记的对白，1,366 个词次，621 个不同词形，其中 456 个仅出现一次 |
| [人物档案模板](../.local-game-inputs/watch-dogs-legion/fandom-character-metadata.json) | 90699 | 排除 `E3 Overrides` 后，6,255 条有数值 ID 和非空正文的记录，ID 无重复，含待分流的发售后内容 |
| [收集品目录](../.local-game-inputs/watch-dogs-legion/fandom-data-drive-index.json) | 102367 | 目录中标为文本的有 218 条、音频 79 条、视频 4 条，计数基于已填写类型的目录行 |
| [Bricklayers Arms 地点页](../.local-game-inputs/watch-dogs-legion/fandom-bricklayers-arms.json) | 83858 | 含一处文字收集品的转录及地点说明，可据此回查游戏界面 |

另保存了 [B 站分集索引](../.local-game-inputs/watch-dogs-legion/bilibili-playlist-index.json)，包含 45 个分集的标题、时长和 CID，以及两套视频首集的字幕轨查询结果。

对白词频只取有说话人标记的段落正文，剔除说话人、独立场景描述和括号内的文字。按英文字母词形切分，统一大小写及常见撇号、连字符。缩约词、连字符词各计为一个，屈折形式分别计数。档案模板计数反映表格存量，出现率须由实际文本或可核实的触发记录另计。收集品条数只反映该目录快照。

## 接入顺序与验收

1. **扫描整份首发期语言表。** 读取 UTF-16LE 数据，按每行第一个等号拆分 ID 和正文，核对上表的摘要与记录数。为任务对白、角色台词变体、街头对白、人物档案、界面及其他记录登记类别和可核实的出处。按实际英文词形或连续短语计频，保留只出现一次的候选，出处按记录去重。显示词频时注明「首发期语言表」。
2. **核对版本、角色分支与译文。** 以序章为起点，用实况和已核对的转录确认正文及场景，记录角色、触发条件和出处位置。2020 年实况早于多次更新，Wiki 把 `Light A Spark` 标为 4.5 更新前的任务。育碧说明单次通关只呈现当次触发的角色台词。以实况画面确认的简中为游戏译文，依据原句另译的标为「本站补译」。如取得同构建简中表，按文本 ID 对齐后抽查。扩展、联机、演示内容和来源不明的记录登记归属，待核缺口保留在交接中。[版本差异线索](https://watchdogs.fandom.com/wiki/Initiate_Sequence) · [育碧叙事团队说明](https://news.ubisoft.com/en-gb/article/7b1jdUkg7ctAgg2NqW4tsy/how-watch-dogs-legion-told-a-story-without-a-main-character) · [Bloodline 官方资料](https://news.ubisoft.com/en-us/article/4pVWehK1u9eZWfVC4LD7DS/watch-dogs-legion-bloodline-expansion-out-now)
3. **分批校对并接入 Daily。** 回查共享索引中的同词、相关词形和组合，补齐美式宽式 IPA、简中释义及带出处的双语例句。确认原文的公开引用范围后，复用共享词典。把《看门狗：军团》追加到游戏图鉴末尾，重建索引，验收单作、「全部游戏」、全站速查、游戏出处、「随机下一题」「随机速查」及刷新续看。[Fandom 许可说明](https://www.fandom.com/licensing) · [仓库约定](../AGENTS.md) · [游戏词典维护说明](../games/fieldbook/SOURCES.md)
