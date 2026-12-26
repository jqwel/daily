# GTA VI 文本词典数据来源

## 游戏文本

以 CyberLeek 提取、社区发布的 Xbox 1.0.2.1 美式英文表为底本，锁定提交 `932ac7cd076d67017eab4272c4fa7429243da638`。生成器逐行扫描，扫描对白、界面、游戏内社交文本及说话人标签，按类别识别语言和可收录拼写，剔除控制符，普通词与带符号的社交账号各自按其原文边界识别，再按完整词形及连续词组与词表匹配。同一句内多次出现的词形分别计入词频。筛选时排除标注为西语对白的英文译字幕、纯西语记录以及缺少词义匹配的拼写。[版本与字段](https://github.com/psviethoa/gta6-text-lang/tree/932ac7cd076d67017eab4272c4fa7429243da638)

46,695 个词形共命中 449,007 条不同游戏文本，形成 3,488,239 个词形与记录的对应关系。词频合计 3,690,462 次；出处列表中同一词形与同一记录只建立一个链接。构建器复用词频统计的语言筛选与分词逻辑，按词形和类别保存每一次命中的记录偏移，并以同一记录 ID 配对英中原文。共用词条页列出全部出处，每页最多 20 条。数字序数词根据完整英文写法标注参考音标，并核对日期、名次和编号的实义。NINE1NINE 与 San4San 分别由同版英中文本确认为夜店和帮派。

词表按词形的实际出现次数降序排列。相同次数取并列平均名次，最低和最高档分别映射到 0.1 和 5.0 星，中间按名次线性换算至十分位。更新语料后按全词表重算，专题列表与本作释义使用本作星级；全站游戏候选按同词在各作中的总次数另行排名。

词形索引按词分片，递增的字节位置编码为差值。构建时按英文偏移所在的 64 KiB 区间，将英中原文、类别与校注合入站内压缩分片。托管页面和本地 HTML 均按需读取同一份正文。离线校对仍通过 `source-index/chunks` 版本清单定位，Rust 在发布时逐片压缩，保留英中偏移、长度、记录 ID、类别和校注。简中沿用英文、缺译或需要辨义的记录另附本站说明。`standalone.js` 只保存原词独立成条时的记录位置，每个词最多列四种不同译法，优先展示出现较多的译法。收录证明该拼写见于该版本资源，实况验证的场景卡另留核对依据。

## 释义与例句

- 中文常见义项来自 ECDICT 的 MIT 许可版本。编辑校订见 `meaning-notes.json`。构建器用原形、变形的双向记录核实词形关系，按词性取义，同时保留同形词的独立释义。语言识别使用 fastText 模型，短文本及混合语言候选辅以 wordfreq 的英西频率筛选。[ECDICT 固定版本](https://github.com/skywind3000/ECDICT/tree/39cfb9672c0906b63569e0453c2e6abfb9ab182a) · [MIT 许可全文](../lexicon/ECDICT-LICENSE.txt) · [fastText 语言识别](https://fasttext.cc/docs/en/language-identification.html) · [wordfreq](https://github.com/rspeer/wordfreq)
- Tatoeba 例句保留原文、句子 ID 和作者，并标记 CC0 或 CC BY 2.0 FR。优先选择使用收录词形且有直接英中翻译关系的短句，译文保留自己的 ID、作者及许可。[句库导出](https://downloads.tatoeba.org/exports/) · [Tatoeba 使用条款](https://tatoeba.org/en/terms_of_use)
- 缺少直接中文译文的 17,187 条英文例句按 Tatoeba 英文句子 ID 去重，本站用 OPUS-MT 在本地生成简体中文，再结合英文原句校订。本轮逐句筛查用法例句，把跨语言句向量相似度偏低的机器译例列作候选（余弦值低于 0.72，阈值仅用于筛查）。`example-review.json` 按英文句子 ID 保存候选；能匹配到适宜的完整游戏双语记录时优先展示游戏例句。译文保存在 `lexicon/example-translations.js`，词条详情与作答反馈共用同一份。更换句库批次后，按英文 ID 核对译文与原句，补齐新增 ID、移除已获句库译文的 ID，再运行核验器。[OPUS-MT 英译中模型](https://huggingface.co/Helsinki-NLP/opus-mt-en-zh) · [使用的转换版本](https://huggingface.co/Zoowr/opus-mt-en-zh-ct2-int8/tree/ab1bacf09e2b2666025328d0dbf109503df2cf95) [本轮筛查使用的多语言句向量模型](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2)
- 人工场景笔记保存在 `scene-notes.json`。其中的搭配、例句和译文是本站编写的内容。新增候选只有在游戏记录中匹配到完整拼写才会发布。
- 当前有 14,975 个词条绑定同一记录 ID 的英中资源，其中 3,148 个另附适合出题的原创双语例句。还有 1,270 个词条使用补录的原创例句。两版标点及分句次序可能不同，选例按同一记录 ID 配对。遇到原例句只体现字面义、对白实际以习语或反语为主的情况，在 `example-sources.json` 指定能体现该义项的游戏记录。生成时核对词形和两种语言；该记录的中文校注随例句进入词条页和作答反馈，读者可区分游戏简中与本站解读。记录编号留在数据层。对仅有账号标签的原文另写用法例句，读者可分别查看游戏里的拼写和本站例句。
- 社交评论中的拉长拼写按整条英文与同键简中核对。例如 sick 的夸赞义需有「帅」「牛」等对应表达。保留实际字母和次数，音标取基础读法；释义分别说明语气、俚语和粗俗程度。[双语判据](../../fieldbook/gta-reactions.json)
- 46,695 个词形均有与地图一致的美式宽式 IPA。构建器复用场景词条和口语缩写的标注，其余优先采用 ipa-dict 美式词表。多词表达按成分匹配并参考上下文读音，词典缺项用 eSpeak NG 补足。卷舌元音按重音区分，音标随页面离线提供。[ipa-dict 固定版本](https://github.com/open-dict-data/ipa-dict/tree/44accfb5b0c4c7c146e666c9c7161a5b66e61720) · [词表许可](../../../meridian-atlas/assets/licenses/ipa-dict.txt) · [CMUdict 许可](../../../meridian-atlas/assets/licenses/cmudict.txt) · [eSpeak NG](https://github.com/espeak-ng/espeak-ng)
- `build_slang.py` 按游戏词形匹配中文维基词典中带俚语、口语、非正式、粗俗、网络及相关语域标记的英语义项，补入 ECDICT 标记释义及 `slang-notes.json` 的编辑说明。每个标记只修饰对应义项。导入时区分大小写，缩写须在白名单中；ECDICT 标签只作用于紧随的释义。以 `kinks` 为例，性癖、修补小毛病的习语和电台乐队名分别对应不同出处。中文维基词典义项经 OpenCC 转为简体，保留原词条链接，依 CC BY-SA 4.0 提供。使用的 Wiktextract 数据取自 2026-11-01 词典快照，文件摘要在生成器中核对。[数据与提取方法](https://kaikki.org/zhwiktionary/%E8%8B%B1%E8%AA%9E/index.html) · [许可](https://creativecommons.org/licenses/by-sa/4.0/)

专名、缩写和口语词形可在 `attested-forms.json` 与 `attested-variants.json` 登记中文释义、同版双语例句的记录 ID，以及需要保留的名称大小写。名称和缩写在基本词典中缺项时，可通过游戏任务提示、地点标签及独立对白互证。社交账号等带特殊标点的完整名称可在审订条目使用 `literalRecords` 指定实际出现的记录。自动核验确认词形、出处与双语字段。反话或译文省略的判断须回读相连的句子。

上一轮从按记录数排序的 13,452 种未收录拼写中补入 1,636 种，并补入 19 个在原文中连续出现的完整名称或短语。`frequency-review.json` 把每个新增词条的义项固定到同版英中记录。出现至少 15 次的 564 种候选中，510 种有可发布的独立词条。其余 54 种的复核状态可在未收录清单中查阅。必要时另记显示拼写、美式参考读音、仅适用于该义项的语域，以及独立的双语名称标签。词典读音供预习参考，地方口音、拉长音和虚构名称的实际发音仍须以游戏配音为准。

新一轮增加 230 个词条，均有同一条游戏记录的英中配对和参考音标。NFT、BTD 与 aping in 共用一条讨论逢低买入的对白；专名中的标点保留原样，如 MonaLi$a 与 WizzyJ!z。遇到只有路牌或配件名等短标签的情况，`usage` 可另存带原词形的原创双语例句；词条同时展示出处及例句，练习使用完整句子。

遇到跨语言同形词或只能核实特定义项的名称，`records` 列出已确认的出处。例如英文形容词 `primo` 在鱼饵对白里指「上等的」，收藏卡的 `PRIMO` 另有「初代」的译法，西语亲属称呼不进入该词条。新增词形不参与短文本的英语识别兜底，避免凭收录结果反过来证明一段话属于英语。

按原索引出现次数复核了 82 个疑似缩写误配的词形。保留并校订 64 项，另有两项改按完整表达 `Null nie`、`Fl.Mingo` 收录。其余 16 项只见于外语插句、残缺拼写，或证据不足以辨义。`rejected-spellings.json` 保存撤下的 18 个独立拼写及其出处和理由。更换语料后，如有新的英语用法，可据此复查。

完整英中表中有些短句和名称被自动语言筛选漏掉，例如 `chicken fein` 里的“鸡肉狂魔”和服装菜单里的 `Cami`。`frequency-review.json` 的 `additional` 列出这些逐条核实的记录。构建时只为该记录中已核准的词形增加出处和词频。电台名单两种语言都保留艺名原拼写时，另列本站中文说明，并提供含原词形的双语例句。

前一批从待核报告选取出现至少 10 次的 16 种拼写，逐项回查同版英中原表。小说中 Count Huw Donink 的头衔和职务分别是伯爵与财政大臣。Donink 这个词形在四条记录中出现 12 次，所有格 Donink's 另算。五条竞选对白和报道中的 Krever 也出现 12 次；批评者把 Buddy 换成 Enemy 的双关只涉及候选人的名字。两个姓均按游戏简中译名释义，音标为拼写参考读法。

本批核对 8 次档的三个拼写。同版简中明确标为西语的称呼 anormal 归入排除表。anti-personnel 对应警示文字中的「杀伤人员的」。Apollo 在采石场及企业名和音乐署名中分别核对，短标签另配本站原词形例句。

本轮下一组三种词形各出现 8 次。`ATM's` 在指路和催人取钱的对白中都缩写自 ATM is；另有一条明确标注西语的译字幕不计数。`Australian` 修饰人、机构和动物，犬种名与品质标签相互印证。`bear-letariat` 在 4 条示威对白中共喊了 8 次，其中同版简中译为「无产熊」。

同档候选中的 Benson 在 Thelma Benson、车型及 Benson Rentals 中有不同指代。bitchass 是粗俗辱称，可单独指人或用在另一称呼前。La Bestia 的同版简中标明西语「野兽」，其单词未单列。

Cummings 在警员姓名里对应同版简中的「高朝」，其中一条无线电喊话重复两次。couldn’t’ve 是 could not have 的双重缩约。Dre’Quan’s 既有所有格，也有 Dre’Quan is 的缩约。FC 是游戏里的终章帮，FD 则是消防部门。XS 只见于 Chavos XS 车型及相关赛事；Destino 的英语人名按 Ramona Destino 收录。

新核实的车型、服饰、口语和界面词包括 brokie、CCW、Chatfield、Chavos、Chino、Cleave’s、Dinka Chavos XS 和 Chino Shorts。CCW 在竞速界面标明逆时针。Chino 兼有车型与斜纹布服饰的出处。carechimba 见于西语辱骂，chien 只见于已收录的商标 Le Chien。

单写的 si 没有可核实的独立英语义。西语应答、条件句、拉丁语格言和外语曲名均保留在排除记录。英语场景中可定位的完整名称按原拼写收录，例如青年大道的两种写法 El Joven Boulevard 和 El Joven Blvd。拟声词 ack 也逐条区分：说话人吃痛时的叫声计入，同组另有完整写法 Back desks 可对照的截断字幕 ack desks 则排除。

复核后续三种高频拼写时，17 条英语记录中的 Marabunta 均属于帮名 Marabunta Grande。另两条同文对白里，说话人把西语称呼换成英语简称 M7。独立词条 M7 收录 103 条可辨明帮派义的英中出处，共出现 115 次，音标按字母 M 和数字 seven 标注。

Jane 的 15 条出处都在搭配 Mary Jane 中，指大麻。Viche 则是酒名。原文先说在破机库躲了三天，再说靠大麻和维切酒撑着。后半句在资源中有 12 条记录，用例文本只出现这一种。游戏原文与简中确定酒名，音标采用该酒当地名称的参考读法，游戏配音尚未核实。[当地酒名 Viche/Biche](https://mincultura.gov.co/direcciones/patrimonio-y-memoria/Paginas/servicios-informacion/LRPCI/saberes-y-tradiciones-asociados-a-la-manifestacion-del-vichebiche-del-pacifico.aspx) · [酒名读法与当地访谈](https://www.youtube.com/watch?v=kWM-hIa5e0I)

9 次档最初有 31 种待核拼写。补入棒球球员卡后，Mateo 和 Caballero 也进入这一档，共核对 33 种。卡片将 SB 与“盗垒”逐栏对齐，并给出球员姓名 Mateo Caballero。仓库便条另有 CALL MATEO，无法据此认定联系人就是球员。单说 caballero 招呼人时属于西语。原频次用于安排核对顺序，词条最后的计数包括后来找回的短标签和对白。

纪念碑说明用 Blanco 称呼布兰科，聚会对白则用小写 blanco 隐指可卡因；游戏简中的“吸两口”和“那批货”各有出处校注。Booty-Booty-Booty 的三段连写只出现在顶尻的广告唱词中。Casa 只随可定位的完整名称收录，例如当铺 Casa de Empeño。钓鱼对白里的 a big un 用 un 代指渔获；西语冠词、说话人重复英语词的前缀等同形片段都不计入该词频。新收的姓名、地名参考 ipa-dict、原文拼写与游戏简中，音标不作为实录配音的转写。

## 重建与核验

生成需要 Python 3.12、`msgpack` 及提供 `import fasttext` 的包（本版使用 `fasttext-predict==0.9.2.4`）。中文显示在生成时用 OpenCC（`opencc-python-reimplemented`）统一为简体，出处索引同时保存字形有变化的中文，供浏览器读取固定版本原文时使用。英文原文与定位它的字节偏移沿用底本。浏览器运行时只需站点静态文件。将下列输入保存到同一目录，执行命令时以实际目录替换 `INPUT_DIR`。

| 本地文件名 | 来源 |
| --- | --- |
| `en.tsv` | [固定版本 en-US.tsv](https://raw.githubusercontent.com/psviethoa/gta6-text-lang/932ac7cd076d67017eab4272c4fa7429243da638/en-US.tsv) |
| `zh-game.tsv` | [同版本 zh-CN.tsv](https://raw.githubusercontent.com/psviethoa/gta6-text-lang/932ac7cd076d67017eab4272c4fa7429243da638/zh-CN.tsv) |
| `ecdict.csv`、`LICENSE` | [ECDICT 词表及许可](https://github.com/skywind3000/ECDICT/tree/39cfb9672c0906b63569e0453c2e6abfb9ab182a) |
| `en_US.txt` | [固定版本 ipa-dict 美式词表](https://raw.githubusercontent.com/open-dict-data/ipa-dict/44accfb5b0c4c7c146e666c9c7161a5b66e61720/data/en_US.txt) |
| `zhwiki-en.jsonl` | [中文维基词典英语词条 JSONL](https://kaikki.org/zhwiktionary/%E8%8B%B1%E8%AA%9E/kaikki.org-dictionary-%E8%8B%B1%E8%AA%9E.jsonl) |
| `lid.176.ftz` | [fastText 压缩模型](https://dl.fbaipublicfiles.com/fasttext/supervised-models/lid.176.ftz) |
| `english.msgpack.gz`、`spanish.msgpack.gz` | wordfreq 的 [large_en](https://raw.githubusercontent.com/rspeer/wordfreq/master/wordfreq/data/large_en.msgpack.gz) 与 [large_es](https://raw.githubusercontent.com/rspeer/wordfreq/master/wordfreq/data/large_es.msgpack.gz) |
| `tatoeba.tar.bz2` | [CC0 句号清单及原句](https://downloads.tatoeba.org/exports/sentences_CC0.tar.bz2) |
| `examples.tsv.bz2` | [英文句子及署名](https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences_detailed.tsv.bz2) |
| `chinese.bz2` | [中文句子及署名](https://downloads.tatoeba.org/exports/per_language/cmn/cmn_sentences_detailed.tsv.bz2) |
| `pairs.bz2` | [英中直接翻译关系](https://downloads.tatoeba.org/exports/per_language/eng/eng-cmn_links.tsv.bz2) |

本版例句采用 2026-11-28 的 Tatoeba 导出批次。上游会更新这些文件，重新生成时例句与覆盖数可能变化。游戏文件使用原始下载字节，生成器核验 SHA-256，转换换行符会使字节位置失效。

```text
python games/gta-vi/tools/build_lexicon.py INPUT_DIR
python games/gta-vi/tools/pair_examples.py INPUT_DIR --local-copy games/gta-vi/lexicon/local-game-examples.js
python games/gta-vi/tools/build_readings.py INPUT_DIR/en_US.txt
python games/gta-vi/tools/build_slang.py INPUT_DIR
python games/gta-vi/tools/build_evidence.py INPUT_DIR --local-copy
python games/gta-vi/tools/verify_lexicon.py INPUT_DIR/en.tsv
python games/gta-vi/tools/audit_meanings.py INPUT_DIR --output LOCAL_REPORT.tsv
node shared/build-word-index.mjs
python games/fieldbook/build_source_groups.py GAME_INPUTS INPUT_DIR
```

`GAME_INPUTS` 指向其余已接入作品的固定语料目录。跨作品合并原文的规则与所需文件见[游戏词典重建说明](../../fieldbook/SOURCES.md#重建与验证)。

出处索引按原文偏移每 64 KiB 分块。已有离线出处副本可运行 `python games/gta-vi/tools/source_packs.py games/gta-vi/lexicon/local-source` 生成同样大小的本地分块。

出处生成器调用 Node.js 为词形定位、公开索引和简中数据生成带内容摘要的浏览器分片。可直接运行 `node shared/publish-content-shards.mjs games/gta-vi/lexicon` 从现有文件重建浏览器分片。可选的离线副本也按内容区分文件，引用清单保留在被忽略的 `local-source/` 目录。

音标生成器使用 `espeakng-loader==0.2.4`，语域释义生成器使用 `opencc-python-reimplemented==0.1.7`。两处 `--local-copy` 均可省略，仅生成公开索引。个人离线副本不纳入仓库。核验器逐项读取英中记录，检查来源、词形、完整双语记录、中文译文与说明、音标、俚义和本地副本。

针对拟声与缩写的误配，核对了 ching 的 10 条游戏对白及同类疑点。核对报告另标记只列缩写义、游戏原文却没有全大写拼写且没有中文线索的词条，作为回读上下文的入口。

逐词报告列出当前释义、例句、语域、出处数及未匹配到相同中文片段的记录 ID。意译、省译、反讽或同义表达都可能没有字面重合，须回到具体对白辨义。

报告保存在 `.local-game-inputs/reports/`，请使用尚未占用的 TSV 文件名。核对未收录的拼写时，可在 `audit_meanings.py` 命令后追加 `--unlisted OUTPUT.tsv`。报告按实际出现次数排列，另列命中记录数并附英中原文，可见对白中的重复或停顿、混合语言、专名和疑似拼写错误。末列记录已辨认的西语用例、专名成分和待核状态。
