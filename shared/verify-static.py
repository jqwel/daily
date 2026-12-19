"""在项目子路径和本地 HTML 下，以干净的浏览器上下文核对静态站点。"""
import argparse
import base64
import hashlib
import json
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from time import perf_counter, sleep
from urllib.parse import quote

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
GAMES = {"gta-vi": "citizens", "cyberpunk-2077": "citizens", "the-sims": "citizens",
         "disco-elysium": "citizens", "date-everything": "you",
         "watch-dogs-legion": "Bagley", "all": "water"}


class StaticServer(ThreadingHTTPServer):
    # 连续切换作品会并发请求多份样式和索引，避免本地监听队列溢出。
    request_queue_size = 128


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if delay := getattr(self.server, "delay", 0):
            sleep(delay / 1000)
        super().do_GET()

    def translate_path(self, path):
        if not path.startswith("/daily/"):
            return str(ROOT / ".missing")
        target = Path(super().translate_path(path[6:])).resolve()
        if not target.is_relative_to(ROOT) or any(
                p.startswith(".") for p in target.relative_to(ROOT).parts):
            return str(ROOT / ".missing")
        return str(target)

    def __init__(self, *args):
        super().__init__(*args, directory=str(ROOT))

    def log_message(self, *args):
        pass

    def copyfile(self, source, output):
        try:
            super().copyfile(source, output)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            pass  # 切换词条会取消未完成的出处请求。


measurements = []


def measure(page, label, started=None):
    interaction = round((perf_counter() - started) * 1000) if started is not None else None
    page.wait_for_load_state("networkidle")
    page.evaluate("performance.setResourceTimingBufferSize(2000)")
    rows = page.evaluate("""() => performance.getEntriesByType('resource')
      .filter(r=>r.name.startsWith('http')).map(r=>[new URL(r.name).pathname,r.transferSize])""")
    index_bytes = sum(size for url, size in rows if any(
        part in url for part in ("/text/", "/search-updates", "/lookup-meanings", "/lookup-global", "/meaning-index.", "/pools/games.js", "/browse/games/order.js")))
    if label == "词典首查累计":
        index_bytes = sum(size for url, size in rows if "/text/" in url or "/search-updates" in url)
    if label == "全站中英查询累计":
        assert not any("/lookup-meanings.js" in url for url, _ in rows)
    navigation = page.evaluate("""() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const paint = performance.getEntriesByName('first-contentful-paint')[0];
        return {htmlBytes:nav.transferSize, loadMillis:Math.round(nav.loadEventEnd),
                paintMillis:paint ? Math.round(paint.startTime) : null,
                heapBytes:performance.memory?.usedJSHeapSize ?? null};
    }""")
    sample = dict(navigation, label=label, width=page.viewport_size["width"], requests=len(rows)+1,
                  stage=stage, groups=sum("/game-source-groups/" in url or "/source-pages/" in url for url, _ in rows),
                  groupBytes=sum(size for url, size in rows if "/game-source-groups/" in url or "/source-pages/" in url),
                  candidateBytes=sum(size for url, size in rows if any(part in url for part in
                                     ("/lookup-global", "/lookup-scopes/", "/lookup-random", "/browse/games/"))),
                  transferBytes=sum(row[1] for row in rows)+navigation["htmlBytes"],
                  indexBytes=index_bytes, interactionMillis=interaction)
    measurements.append(sample)
    if sample["groups"] and label in ("首次展开速查", "固定词形 blunt"):
        sample["groupFiles"] = [[url, size] for url, size in rows
                                if "/game-source-groups/" in url or "/source-pages/" in url]
    if label == "首次展开速查":
        assert not any("/lookup-global" in url for url, _ in rows), "空查询不应加载完整索引"
        assert sample["candidateBytes"] < 300_000, sample
        assert sample["groups"] <= 3, sample
    print(json.dumps(sample, ensure_ascii=False), flush=True)


def check_directory(page, base):
    page.goto(base + "games/index.html")
    links = page.locator("#games a.topic-row").evaluate_all("links=>links.map(a=>a.getAttribute('href'))")
    assert links[0] == "all/index.html"
    for href in links[1:]:
        profile = json.loads((ROOT / "games" / href).with_name("project.json").read_text(encoding="utf-8"))
        page.goto(base + "games/" + href)
        sources = page.locator('#shelf select[aria-label="出处"]')
        sources.wait_for()
        assert sources.locator("option").all_text_contents() == ["所有文本", *profile["channels"]]
        sources.select_option(index=1)
        page.reload()
        assert sources.input_value() == "1"
    print("游戏目录、出处筛选及刷新恢复通过", len(links) - 1, flush=True)


def check_selection(page, word):
    heading = page.locator("#entry-panel h1")
    heading.evaluate("""el => {
        const selection = getSelection();
        selection.selectAllChildren(el);
        el.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, cancelable: true, button: 2}));
    }""")
    dialog = page.locator("dialog.daily-selection-dialog")
    panel = page.frame_locator("dialog.daily-selection-dialog iframe")
    panel.locator(".lookup-candidates button[data-id=games]").first.wait_for()
    assert panel.get_by_placeholder("查询全站词汇").input_value() == word
    panel.locator(".lookup-page-exit").click()
    dialog.wait_for(state="detached")
    assert heading.inner_text() == word


def check_book(page, base, game, word):
    page.goto(base + "games/" + game + "/index.html")
    page.locator(".lex-bar [role=status]").wait_for()
    if game == "all":
        measure(page, "词典首屏")
        previous = page.locator(".lex-bar [role=status]").inner_text()
        started = perf_counter()
        page.locator("#shelf input[type=search]").fill("water")
        page.wait_for_function("""old => history.state.bookFilters.query==='water' &&
          document.querySelector('.lex-bar [role=status]').textContent!==old""", arg=previous)
        measure(page, "词典首查累计", started)
        # 单字命中的是原始位置表。更新时须能删掉旧行、追加新行，并保留拆开的 UTF-16 码元。
        result = page.evaluate(r"""async () => {
            const stub={dir:"",rows:["a","b","ac"],total:3,searchUpdates:"patch"};
            const book=gameBrowse.open("games",stub,async path=>
                path==="patch" ? [[1,"b",""],[2,"ac",""]] : {a:"AAE="});
            const result=await book.page({query:"a",page:0,pageSize:2});
            return [dailyWords.gameBucket("\ude94；"),result.rows];
        }""")
        assert result == [39, ["a", "ac"]], result
    page.goto(page.url.split("#")[0] + "#entry=" + word)
    page.locator("#entry-panel .game-meaning").first.wait_for()
    assert page.locator("#entry-panel h1").inner_text().lower() == word.lower()
    page.locator("#entry-panel .game-sources").scroll_into_view_if_needed()
    page.locator(".game-sources .game-source-tag").first.wait_for()
    page.wait_for_function("!document.querySelector('.game-sources [aria-busy=true]')")
    assert not page.locator(".game-sources").get_by_text("重新读取出处").count(), game
    assert not page.locator(".game-source-tag:not(span), .game-source-tag:is([role],[href],[tabindex],[data-lookup-word])").count(), game
    if game == "watch-dogs-legion":
        check_selection(page, word)
    page.locator("#next-entry").click()
    page.wait_for_function("""word => {
        const current = document.querySelector('#entry-panel h1')?.innerText;
        return current && current === decodeURIComponent(location.hash.slice(7)) && current !== word;
    }""", arg=word)
    title = page.locator("#entry-panel h1").inner_text()
    page.reload()
    assert page.locator("#entry-panel h1").inner_text() == title
    page.locator("#next-quiz").click()
    page.locator(".answers button").first.click()
    page.locator(".answers .right").wait_for()
    state = page.evaluate("history.state.dailyQuestion")
    page.reload()
    page.locator(".answers .right").wait_for()
    assert page.evaluate("history.state.dailyQuestion") == state
    print(game, "词条、随机及作答恢复通过", flush=True)


def open_fixed_source(page, base):
    # 抽样顺序随词库版本变化，另用同一词形核实出处请求和翻页。
    slots = json.loads((ROOT / "shared/game-titles/browse/games/slots.json").read_text(encoding="utf-8"))
    i = slots.index("blunt")
    raw = (ROOT / "shared/lookup-random.js").read_text(encoding="utf-8")
    layout = json.loads(raw.split(" = ", 1)[1].strip().removesuffix(";"))
    section, _, _, encoded = layout["sections"][0]
    assert section == "games"
    bits = int.from_bytes(base64.b64decode(encoded), "little") if encoded else None
    assert bits is None or bits & (1 << i)
    position = i if bits is None else (bits & ((1 << i) - 1)).bit_count()
    page.goto(base+"index.html")
    page.evaluate("""position=>{
        const item = {id:"games",word:"blunt",position};
        localStorage.setItem("daily.lookup.random.v1.global.without-examples",
            JSON.stringify({selected:item,suggestions:[item]}));
    }""", position)
    page.get_by_placeholder("查询全站词汇").click()
    page.locator('.lookup-candidates [data-word="blunt"][aria-pressed="true"]').wait_for()
    page.locator(".merged-game-word .game-sources").scroll_into_view_if_needed()
    page.locator(".merged-game-word .game-sources .game-source-tag").first.wait_for()


def check_fixed_source(page, base):
    open_fixed_source(page, base)
    measure(page, "固定词形 blunt")
    assert 0 < measurements[-1]["groups"] <= 3, measurements[-1]
    page.get_by_role("button", name="游戏出处下一页").first.click()
    page.locator(".merged-game-word .game-sources .game-source-tag").first.wait_for()
    state = page.evaluate("history.state.lookupSourcePage")
    assert state["page"] == 2
    page.reload()
    page.locator(".merged-game-word .game-sources").scroll_into_view_if_needed()
    page.locator(".merged-game-word .game-sources .game-source-tag").first.wait_for()
    assert page.evaluate("history.state.lookupSourcePage") == state
    expect(page.get_by_role("spinbutton", name="游戏出处页码").first).to_have_value("2")


def check_lookup(page, base):
    page.goto(base+"index.html")
    measure(page, "首页")
    search = page.get_by_placeholder("查询全站词汇")
    started = perf_counter()
    search.click()
    candidates = page.locator(".lookup-candidates button[data-id]")
    candidates.first.wait_for()
    measure(page, "首次展开速查", started)
    group = candidates.all_text_contents()
    assert len(group) == 12
    selected = candidates.evaluate_all("nodes=>nodes.find(n=>n.getAttribute('aria-pressed')==='true').dataset.word")
    measurements[-1]["selected"] = selected
    search.fill("coppre")
    page.locator('.lookup-candidates [data-word="copper"][data-id="games"]').wait_for(state="attached")
    search.fill("copper")
    page.locator('.lookup-candidates [data-word="copper"][data-id="elements"]').wait_for()
    assert candidates.evaluate_all("nodes=>nodes.slice(0,3).map(n=>n.dataset.id)") == ["atlas","games","elements"]
    candidates.nth(1).click()
    page.locator(".merged-game-word .game-meaning").first.wait_for()
    assert search.input_value() == "copper"
    search.fill("银行")
    page.locator('.lookup-candidates [data-word="copper"][data-id="elements"]').wait_for(state="detached")
    page.locator('.lookup-candidates [data-id="games"]').first.wait_for()
    measure(page, "全站中英查询累计")
    measurements[-1]["matcher"] = page.evaluate("""async () => {
        const groups=await dailyWords.load('shared/lookup-global.js');
        const rows=groups.flatMap(([id,list])=>list.map(row=>({
            key:dailyWords.key(row[0]),aliases:row.slice(id==='games'?4:2).filter(v=>typeof v==='string').map(dailyWords.key)
        })));
        const plain=lookupCandidates(false), fast=lookupCandidates(true);
        if (!matchTable(1).select) throw Error("Wasm 未启动");
        const inputs=["coppre","bank","go","copper","bagley","messages","pick up","water"];
        for (const q of inputs) {
            const a=plain(rows,q), b=fast(rows,q);
            if (a.length!==b.length || a.some((r,i)=>r!==b[i])) throw Error(q);
        }
        const timing=fn=>{
            const start=performance.now();
            for (let i=0;i<20;i++) for (const q of inputs) fn(rows,q);
            return Math.round((performance.now()-start)*100)/100;
        };
        const js=[], wasm=[];
        for(let i=0;i<5;i++) {
            if(i%2) {js.push(timing(plain));wasm.push(timing(fast));}
            else {wasm.push(timing(fast));js.push(timing(plain));}
        }
        const median=a=>a.sort((x,y)=>x-y)[2];
        return {queries:160,jsMillis:median(js),wasmMillis:median(wasm)};
    }""")
    page.get_by_role("button", name="后退", exact=True).click()
    assert search.input_value() == "copper"
    page.locator(".merged-game-word .game-meaning").first.wait_for()
    history_words = page.locator('select[aria-label="查看历史"] option').all_text_contents()
    assert sum(text.startswith("copper · ") for text in history_words) == 1
    following = "Bagley" if page.evaluate("Object.hasOwn(gameProfiles,'watch-dogs-legion')") else "water"
    search.fill(following)
    page.locator(f'.lookup-candidates [data-word="{following}"][data-id="games"]').click()
    page.get_by_role("button", name="后退", exact=True).click()
    assert search.input_value() == "copper"
    page.get_by_role("button", name="前进", exact=True).click()
    assert search.input_value() == following
    search.fill("")
    page.get_by_role("button", name="刷新随机候选", exact=True).wait_for(state="attached")
    candidates.first.wait_for()
    assert candidates.all_text_contents() == group
    page.reload()
    candidates.first.wait_for()
    assert candidates.all_text_contents() == group
    assert page.locator('.lookup-candidates [aria-pressed=true]').get_attribute("data-word") == selected
    page.get_by_role("button", name="刷新随机候选", exact=True).click()
    page.wait_for_function("""old=>{const b=document.querySelectorAll('.lookup-candidates button[data-id]');
      return b.length===12 && Array.from(b).every(n=>!old.includes(n.textContent))}""", arg=group)


def check_review_status(page, base, report):
    """核对实际发布按钮、读屏文案和禁用样式，覆盖单作、全部游戏、全站速查。"""
    def check(word):
        button = page.locator("button.word-review-button.reviewed:visible").first
        button.wait_for()
        assert button.is_disabled() and button.get_attribute("title") == "该词条已全部校对", word
        assert button.get_attribute("aria-label").lower() == word.lower() + " 已全部校对，提 issue 不可用", word
        expect(button, word).to_have_css("cursor", "not-allowed")
        expect(button, word).to_have_css("background-color", "rgb(240, 241, 239)")

    assert report, "校对报告为空"
    targets = {}
    for word, row in report.items():
        listing = next(game for game in row["gameCatalogue"] if game[0].lower() == word.lower())
        targets[listing[0]] = ["all", *dict.fromkeys(
            "gta-vi" if item[0] in ("gta", "missions") else item[0] for item in listing[3])]
    count = 0
    for word, folders in targets.items():
        for folder in folders:
            page.goto(base + "games/" + folder + "/index.html#entry=" + quote(word, safe=""))
            page.locator("#entry-panel .game-meaning").first.wait_for()
            assert page.locator("#entry-panel h1").inner_text().lower() == word.lower(), (word, folder)
            check(word)
            count += 1
    page.goto(base + "index.html")
    search = page.get_by_placeholder("查询全站词汇")
    search.click()
    for word in targets:
        search.fill(word)
        page.locator('.lookup-candidates button[data-id="games"][data-word=' + json.dumps(word, ensure_ascii=False) + ']').first.click()
        page.locator(".merged-game-word .game-meaning").first.wait_for()
        check(word)
    page.reload()
    check(word)
    # 只在本次浏览器上下文模拟证据失效后的发布名单，确认真实反馈链接会恢复。
    def reopen(route):
        script_path = ROOT / "shared" / "hashed" / route.request.url.rsplit("/", 1)[1]
        def remove_word(match):
            entries = json.loads(match[1])
            return "const reviewedWords = new Set(" + json.dumps(
                [item for item in entries if item != word.lower()]) + ");"
        script, replaced = re.subn(r"const reviewedWords = new Set\((\[.*\])\);", remove_word, script_path.read_text(encoding="utf-8"))
        assert replaced == 1
        route.fulfill(content_type="application/javascript; charset=utf-8", body=script)

    page.route(re.compile(r"/shared/hashed/words\.[a-f0-9]{24}\.js$"), reopen)
    page.goto(base + "games/all/index.html#entry=" + quote(word, safe=""))
    link = page.locator("#entry-panel a.word-review-button")
    link.wait_for()
    assert link.is_enabled() and "review-issue.html" in link.get_attribute("href")
    print("置灰验收", page.viewport_size["width"], "词典", count, "速查", len(targets), "刷新与恢复反馈通过", flush=True)


def check_inactive(page, base, inactive):
    assert inactive
    for project in inactive:
        folder = "gta-vi" if project == "gta" else project
        response = page.goto(base + "games/" + folder + "/index.html")
        assert response.ok
        page.wait_for_url(base + "games/index.html")
        page.wait_for_load_state("networkidle")
        assert page.locator(f'#games a[href="{folder}/index.html"]').count() == 0
        page.goto(base + "games/all/index.html")
        page.locator(".lex-bar [role=status]").wait_for()
        assert page.evaluate("id => !Object.hasOwn(gameProfiles,id)", project)
        print("作品已从目录和合并词典移除，直达链接正常返回", project, flush=True)


def check_progressive_sources(page, base):
    # 扣住第二个正文分片。其余行须先显示，随后补回原位，不能要求整页重试。
    pending = []
    seen = []
    def hold_second(route):
        seen.append(route.request.url)
        if len(seen) == 2:
            pending.append(route)
        else:
            route.continue_()
    page.route(re.compile(r"/shared/game-text/hashed/cyberpunk-2077-\d+\."), hold_second)
    page.goto(base + "games/cyberpunk-2077/index.html#entry=citizens&source=1", wait_until="domcontentloaded")
    tags = page.locator(".game-sources .game-quotation .game-source-tag")
    try:
        page.wait_for_function("document.querySelectorAll('.game-sources .game-quotation .game-source-tag').length >= 2")
        assert pending and page.locator('.game-sources [aria-busy=true]').count()
    finally:
        for route in pending:
            route.continue_()
    page.wait_for_function("!document.querySelector('.game-sources [aria-busy=true]')")
    expect(tags).to_have_count(20)
    expect(page.get_by_role("button", name="重新读取出处")).to_have_count(0)


def check_source_recovery(page, base):
    # 禁用 Wasm、首个分页分片失败，再验证重试和快速连续翻页。
    page.add_init_script("window.WebAssembly = undefined")
    pattern = re.compile(r"/shared/source-pages/hashed/\d+\.")
    page.route(pattern, lambda route: route.abort())
    page.goto(base + "games/gta-vi/index.html#entry=citizens&source=1")
    retry = page.get_by_role("button", name="重新读取出处")
    retry.wait_for()
    page.unroute(pattern)
    retry.click()
    tags = page.locator(".game-sources .game-quotation .game-source-tag")
    tags.first.wait_for()
    page.get_by_role("button", name="游戏出处下一页").first.click()
    page.get_by_role("button", name="游戏出处上一页").first.click()
    page.wait_for_function("""() => !!document.querySelector(".game-sources .game-quotation .game-source-tag")
        && !document.querySelector('.game-sources [aria-busy="true"]')""")
    expect(page.get_by_role("spinbutton", name="游戏出处页码").first).to_have_value("1")
    assert "正在读取出处" not in page.locator(".game-sources").inner_text()


def measure_planner(page):
    # 另取真实高频词的公开区间，在计时外加载。只测组表与第一页展开。
    return page.evaluate("""async () => {
        const word="you";
        const [, , , ,meta]=(await dailyWords.load(dailyWords.gameDefinitionFile(word)))[word];
        const bucket=dailyWords.sourcePageBucket(word,meta);
        const plan=(await dailyWords.load("shared/source-pages/"+bucket+".js"))[word];
        const feeds=Object.entries(plan).map(([id,[total]])=>({member:{id},total}));
        const js=()=>mergedGameSources.plannedGroups(feeds,plan).slice(0,20);
        const wasm=()=>sourceGroups(feeds,plan).slice(0,20);
        if (JSON.stringify(js())!==JSON.stringify(wasm())) throw Error("Wasm 分页结果变化");
        const sample=fn=>{
            const t=performance.now();
            fn();
            return performance.now()-t;
        };
        const slow=[],fast=[];
        for (let i=0;i<7;i++) {
            if (i%2) {fast.push(sample(wasm)); slow.push(sample(js));}
            else {slow.push(sample(js)); fast.push(sample(wasm));}
        }
        const median=values=>Math.round(values.sort((a,b)=>a-b)[3]*100)/100;
        return {word,rows:feeds.reduce((n,f)=>n+f.total,0),jsMillis:median(slow),wasmMillis:median(fast)};
    }""")


def measure_sources(page, base, game, delay):
    # 只计入已有正文和作品标签的出处，空容器、页码、进度文本不算首条。
    page.add_init_script("""{
        const stats = window.sourceStats = {};
        const observer = new MutationObserver(()=>{
            const section = document.querySelector(".game-sources");
            if (!section) return;
            stats.start ??= performance.now();
            if (section.textContent.includes("正在读取出处")) stats.prompt ??= performance.now();
            const first = section.querySelector(".game-quotation");
            if (!first?.querySelector(".game-source-tag") || !first.textContent.trim()) return;
            stats.first = performance.now();
            observer.disconnect();
        });
        observer.observe(document, {subtree:true,childList:true,characterData:true});
    }""")
    if game:
        page.goto(base + "games/" + game + "/index.html#entry=" + GAMES[game] + "&source=1")
    else:
        open_fixed_source(page, base)
    page.wait_for_function("window.sourceStats.first > 0")
    page.wait_for_load_state("networkidle")
    page.wait_for_function("""() => {
        const root = document.querySelector(".game-sources");
        return !root.querySelector('[aria-busy="true"]') && !root.textContent.includes('正在读取出处');
    }""")
    assert page.locator(".game-source-tag:not(span), .game-source-tag:is([href],[role],[tabindex],[data-lookup-word])").count() == 0
    rows = page.locator(".game-sources .game-quotation").evaluate_all("""els=>els.map(el=>[
        el.textContent,...Array.from(el.querySelectorAll(".game-source-tag"),t=>[t.textContent,t.getAttribute("aria-description")])
    ])""")
    timing = page.evaluate("""() => {
        const {start,first,prompt} = window.sourceStats;
        const entries = [window,...Array.from(document.querySelectorAll("iframe[hidden]"),el=>el.contentWindow)]
          .flatMap(w=>w.performance.getEntries()).filter(e=>["navigation","resource"].includes(e.entryType));
        return {firstMillis:Math.round(first),waitMillis:Math.round(first-start),
            promptMillis:prompt ? Math.round(first-prompt) : 0,requests:entries.length,
            transferBytes:entries.reduce((n,r)=>n+r.transferSize,0)};
    }""")
    sample = dict(timing, stage=stage, delay=delay, label=game or "blunt", width=page.viewport_size["width"],
                  count=len(rows), digest=hashlib.sha256(json.dumps(rows).encode()).hexdigest())
    if game == "all":
        sample["planner"] = measure_planner(page)
    measurements.append(sample)
    print(json.dumps(sample), flush=True)


stage = "regression"


def run(review_report=None, check_retired=False, lookup_only=False, sources_only=False, delay=0):
    measurements.clear()
    inactive = json.loads((ROOT / "shared/game-availability.json").read_text(encoding="utf-8"))
    with StaticServer(("127.0.0.1", 0), Site) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/daily/"
        edge = Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
        browser = pw.chromium.launch(headless=True, **({"channel":"msedge"} if edge.exists() else {}))
        errors = []
        def fresh(width):
            page = browser.new_page(viewport={"width":width,"height":850})
            def unexpected_request(route):
                errors.append("页面自动请求站外地址 " + route.request.url)
                route.abort()
            page.route(re.compile(r"^https?://(?!127\.0\.0\.1:)"), unexpected_request)
            page.add_init_script("""{
              let seed=1641;
              Math.random=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
            }""")
            page.set_default_timeout(12000)
            page.on("pageerror", lambda err: errors.append(str(err)))
            return page

        try:
            if sources_only:
                server.delay = delay
                for width in [1280, 390]:
                    for game in ["", "gta-vi", "cyberpunk-2077", "watch-dogs-legion", "all"]:
                        page = fresh(width)
                        measure_sources(page, base, game, delay)
                        page.close()
                assert not errors, errors
                return
            if lookup_only:
                for width in [1280, 390]:
                    page = fresh(width)
                    check_lookup(page, base)
                    page.close()
                    page = fresh(width)
                    check_fixed_source(page, base)
                    page.close()
                assert not errors, errors
                return
            if check_retired:
                page = fresh(1280)
                check_inactive(page, base, inactive)
                page.close()
                assert not errors, errors
                return
            if review_report:
                report = json.loads(review_report.read_text(encoding="utf-8-sig"))
                for width in [1280, 390]:
                    page = fresh(width)
                    check_review_status(page, base, report)
                    page.close()
                assert not errors, errors
                return
            for width in [1280, 390]:
                if not inactive:
                    page = fresh(width)
                    check_fixed_source(page, base)
                    page.close()
                for game, word in [*GAMES.items(), ("", "")]:
                    if ("gta" if game == "gta-vi" else game) in inactive:
                        continue
                    page = fresh(width)
                    if game:
                        check_book(page,base,game,word)
                    else:
                        check_lookup(page,base)
                    page.close()
            if "cyberpunk-2077" not in inactive:
                page = fresh(1280)
                check_progressive_sources(page, base)
                page.close()
            if "gta" not in inactive:
                page = fresh(1280)
                check_source_recovery(page, base)
                page.close()
                # 独立引用不一定进入词频表。站内原文仍须能按例句 ID 配对。
                for origin in [base, ROOT.as_uri()+"/"]:
                    page = fresh(390)
                    page.goto(origin+"games/gta-vi/index.html")
                    pair = page.evaluate("""async () => {
                        await dailyWords.load('games/gta-vi/lexicon/game-examples.js');
                        return gameExamples.pair('biatch',['core/0082/246d92e3',3298599]);
                    }""")
                    assert pair == ["Ey! Nah! I'm talking here biatch!", "喂！别打岔！我这正说话呢！"], pair
                    page.close()
                for game in ["gta-vi", "all"]:
                    page = fresh(1280)
                    page.goto(base+"games/"+game+"/index.html#entry=troglodyte&source=1")
                    sources = page.locator(".game-sources .game-quotation")
                    expect(sources).to_have_count(2)
                    expect(sources.first).to_contain_text("amoeba with an underbite")
                    expect(sources.last).to_contain_text("unenlightened troglodyte")
                    expect(page.locator(".game-example")).to_have_count(0)
                    page.goto(base+"games/"+game+"/index.html#entry=citizens&source=1")
                    expect(sources.first).to_contain_text("GTA VI")
                    expect(page.locator(".game-example")).to_have_count(1)
                    page.close()
            for game, word, en, zh in [
                ("the-sims", "butcher block", "butcher block top", "实木拼板台面"),
                ("cyberpunk-2077", "open line", "Open line on comms", "通讯频道保持畅通"),
                ("disco-elysium", "encephalopathic", "encephalopathic amnesia", "脑病健忘症"),
            ]:
                if game in inactive:
                    continue
                for origin in [base, ROOT.as_uri()+"/"]:
                    page = fresh(390)
                    page.goto(origin+"games/"+game+"/index.html#entry="+quote(word, safe="")+"&source=1")
                    source = page.locator(".game-sources .game-quotation")
                    expect(source).to_have_count(1)
                    expect(source).to_contain_text(en)
                    expect(source).to_contain_text(zh)
                    expect(page.locator(".game-example")).to_have_count(0)
                    answer = page.evaluate("""([word,id]) => mergedGameWord.quizExample({word,members:[{id}]})""",
                                           [word, game])
                    assert en in answer[0] and zh in answer[1], (game, word)
                    blocks = page.evaluate("""performance.getEntriesByType('resource')
                        .filter(r=>r.name.includes('/game-text/hashed/')).length""")
                    if origin == base:
                        assert blocks == 1, (game, word, blocks)
                        indexes = page.evaluate("""performance.getEntriesByType('resource')
                            .filter(r=>r.name.includes('/shared/') && r.name.includes('/hashed/index.'))
                            .map(r=>r.name)""")
                        assert not indexes, (game, word, indexes)
                    page.close()
            if "disco-elysium" not in inactive:
                page = fresh(1280)
                page.goto(base+"games/disco-elysium/index.html#entry=citizens&source=1")
                expect(page.locator(".game-sources .game-quotation .game-source-tag").first).to_be_visible()
                page.wait_for_function("!document.querySelector('.game-sources [aria-busy=true]')")
                expect(page.locator(".game-sources .game-quotation")).to_have_count(20)
                assert not page.evaluate("""performance.getEntriesByType('resource').some(r=>
                    r.name.includes('/shared/') && r.name.includes('/hashed/index.'))""")
                page.close()
            if "the-sims" not in inactive:
                for origin in [base, ROOT.as_uri()+"/"]:
                    page = fresh(390)
                    page.goto(origin+"games/the-sims/index.html#entry=oxidize&source=1")
                    source = page.locator(".game-sources .game-quotation").first
                    expect(source).to_contain_text("This handsome light")
                    expect(source).to_contain_text("quality control issues?")
                    expect(source.locator("span.game-source-tag")).to_have_text("模拟人生 4")
                    page.close()
            page = fresh(1280)
            check_directory(page, base)
            if "watch-dogs-legion" not in inactive:
                check_book(page, ROOT.as_uri()+"/", "watch-dogs-legion", "Bagley")
            assert not errors, json.dumps(errors, ensure_ascii=False)
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--review-report", type=Path)
    parser.add_argument("--inactive", action="store_true")
    parser.add_argument("--lookup-only", action="store_true")
    parser.add_argument("--sources-only", action="store_true")
    parser.add_argument("--source-delay-ms", type=int, default=0)
    parser.add_argument("--source-baseline", help="对照同延迟下已有阶段的首屏正文、译文和作品标签")
    parser.add_argument("--stage", default="regression")
    args = parser.parse_args()
    stage = args.stage
    run(args.review_report, args.inactive, args.lookup_only, args.sources_only, args.source_delay_ms)
    if measurements:
        output = ROOT / ".local-game-inputs" / "metrics"
        output.mkdir(exist_ok=True, parents=True)
        if args.source_baseline:
            def signatures(batch):
                return {(row["label"], row["width"], row["delay"]): (row["count"], row["digest"]) for row in batch}
            with (output / "pages.jsonl").open(encoding="utf-8") as stream:
                references = [batch for batch in map(json.loads, stream) if batch and
                              batch[0].get("stage") == args.source_baseline and "digest" in batch[0]]
            assert references and signatures(references[-1]) == signatures(measurements), "出处内容与对照不一致"
        with (output / "pages.jsonl").open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(measurements, ensure_ascii=False) + "\n")
