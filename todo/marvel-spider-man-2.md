# 《漫威蜘蛛侠2》词汇语料交接

目标作品为 Insomniac 的《Marvel’s Spider-Man 2》（2023 年 PS5 版、2025 年 PC 版）。无需游戏本体，可以用公开转录和实况建立可核对的剧情词库。英文对白稿已保存并初步统计，逐句校对和 Daily 接入待开展。

## 可用来源与覆盖范围

- **英文对白。** 粉丝 Wiki 自称完整转录。已抽查到序章、最终战、Howard 支线，以及同一支线因操控角色不同而变化的对白。编者说明，跨场景的重复台词会集中到杂项或放在首次触发处，也有场景为方便阅读而调整位置。主线逐句覆盖率、各支线、街头对话、战斗喊话及其他条件触发台词仍待核对。[英文对白稿](https://marvels-spider-man.fandom.com/wiki/Marvel%27s_Spider-Man_2_script)
- **英文菜单。** 开头几项任务有彼得或迈尔斯的任务说明，后面多项只有标题。界面文本覆盖有限。[菜单转录](https://marvels-spider-man.fandom.com/wiki/Marvel%27s_Spider-Man_2_menu_transcript)
- **简中核对。** PlayStation 确认 PS5 版提供简中游戏文本。YouTube 有上传者标明英语原声与简中字幕的实况，B 站有全主线流程可用于定位场景。视频中的字幕语言、时间戳和覆盖范围需逐段确认。目前没有找到可下载的完整英中对照表。[PlayStation 语言表](https://www.playstation.com/zh-hans-hk/support/games/marvels-spider-man-2-support/) · [英语原声与简中字幕实况](https://www.youtube.com/watch?v=bLVuxKS_dBE) · [全主线流程](https://www.bilibili.com/video/BV1T84y1o7Wo/)
- **后续可补的官方文本。** PC 版也有英语和简体中文文本。如果之后获得游戏文件，可从同一版本提取两种语言的 `localization/localization_all.localization`，用 `sm2-loc` 分支读取，再抽样验证按文本键的配对率。这条路径尚未实测。[PC 版语言表](https://www.playstation.com/en-id/support/games/marvels-spider-man-2-pc-support/) · [提取工具与维护者说明](https://github.com/Tkachov/Overstrike/issues/31)

## 英文对白稿统计

本地文件为仓库根目录下的 [`.local-game-inputs/marvel-spider-man-2/fandom-transcript.json`](../.local-game-inputs/marvel-spider-man-2/fandom-transcript.json)，属于 Git 忽略的本地语料。文件保存了 Fandom 第 `32864` 版的页面解析结果，正文 HTML 在 `text["*"]`。

| 指标                   |     数量 |
| ---------------------- | -------: |
| 纳入统计的对白         | 1,761 条 |
| 总词数（重复出现照计） |   20,099 |
| 不同词形（忽略大小写） |    2,773 |
| 仅出现一次的词形       |    1,446 |

只统计有说话人标记的对白正文，排除说话人标签、标题、屏幕提示、纸条、圆括号和方括号内的文字。按拉丁字母词形切分，统一大小写及常见撇号、连字符写法，缩约词和连字符词各计为一个。屈折形式分别计数，例如 `go`、`going`、`went`。结果包含人名和对白中夹用的拉丁字母外语词，属于筛选前的对白稿词频。

## 续做顺序

1. 从首个主线任务 `Surface Tension` 做一段试样。对照英文稿和实况，记录平台、任务、场景、说话人、出处链接及可定位的时间戳。简中以画面核实为准，缺译的句子按 Daily 约定标为「本站补译」。无法定位的记录保留待核依据。
2. 确认试样可复核后，扫描整份取得的英文转录。对白与菜单分别记录，排除说话人标签、舞台说明和编辑注释。统计实际英文词形与连续短语，单条内重复出现照计，出处按记录去重。记录已覆盖范围与缺口，频次注明「对白稿词频」或具体语料范围。语料、扫描库和中间产物放在 `.local-game-inputs/marvel-spider-man-2/`。
3. 按仓库规则分批校对词条，回查共享索引和各游戏中的相关词形与用例，补齐美式宽式 IPA、简中释义及双语例句。公开发布前核实游戏原文的再发布权限。Fandom 的通用许可不足以确认整份游戏对白的再发布授权。[Fandom 许可说明](https://www.fandom.com/licensing)
4. 如进入接入阶段，参照现有游戏的词典组件与数据流程，把新作追加到游戏图鉴末尾。重建索引后核验单作、「全部游戏」、全站速查、游戏出处、两个随机入口和刷新续看。[仓库约定](../AGENTS.md) · [游戏词典维护说明](../games/fieldbook/SOURCES.md)
