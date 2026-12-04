"use strict";

(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    const word = params.get("word")?.trim();
    const status = document.getElementById("issue-status");
    if (!word) {
        status.textContent = "请从词条的「提 Issue」入口打开此页。";
        return;
    }
    const issues = "https://github.com/jqwel/daily/issues/";
    const title = "词条校对 · "+word;
    const normalized = dailyWords.spelling(title);

    // GitHub List repository issues（含 PR）：https://docs.github.com/en/rest/issues/issues#list-repository-issues
    async function findOpenIssue() {
        let page = "https://api.github.com/repos/jqwel/daily/issues?state=open&per_page=100";
        while (page) {
            const response = await fetch(page,{
                headers:{Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},
                cache:"no-store",signal:AbortSignal.timeout(15000)
            });
            if (!response.ok) throw Error("读取 Issue 失败");
            const records = await response.json();
            const match = records.find(issue=>issue.state === "open" && !issue.pull_request && dailyWords.spelling(issue.title) === normalized);
            if (match) return match.number;
            page = response.headers.get("Link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
        }
        return null;
    }

    function newIssueUrl() {
        const lookup = new URL("https://jqwel.github.io/daily/");
        const query = new URLSearchParams({lookup:word});
        if (params.get("project")) query.set("project",params.get("project"));
        lookup.hash = query.toString();
        const url = new URL("new",issues);
        url.searchParams.set("title",title);
        url.searchParams.set("body","待校对词条：`"+word+"`\n来源页面："+(params.get("source") || "Daily")+"\n\n[在全站查词中查看]("+lookup.href+")\n\n补充说明：\n");
        return url;
    }

    const recovery = document.getElementById("issue-recovery");
    async function check() {
        recovery.hidden = true;
        status.textContent = "正在查询「"+word+"」的开放 Issue…";
        try {
            const number = await findOpenIssue();
            location.replace(number === null ? newIssueUrl() : issues+number);
        } catch {
            status.textContent = "暂时无法确认「"+word+"」是否已有反馈。";
            recovery.hidden = false;
        }
    }
    document.getElementById("issue-retry").onclick = check;
    check();
})();
