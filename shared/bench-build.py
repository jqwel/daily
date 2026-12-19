"""测量完整命令的进程树，同一时刻累加 RSS。内容摘要和独立验收不计入构建。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
from time import perf_counter, sleep

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / ".local-game-inputs"
EXE = LOCAL / "cargo-target/release" / ("daily.exe" if os.name == "nt" else "daily")

if os.name == "nt":
    import ctypes as c
    from ctypes import wintypes as w

    kernel = c.WinDLL("kernel32", use_last_error=True)

    class Entry(c.Structure):
        _fields_ = [(k, w.DWORD) for k in ("size", "usage", "pid")] + [
            ("heap", c.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
            ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
            ("exe", w.WCHAR * 260)]

    class Counters(c.Structure):
        _fields_ = [("size", w.DWORD), ("faults", w.DWORD), ("peak", c.c_size_t),
                    ("rss", c.c_size_t), ("rest", c.c_size_t * 6)]

    kernel.CreateToolhelp32Snapshot.restype = kernel.OpenProcess.restype = w.HANDLE

    def processes():
        snapshot = w.HANDLE(kernel.CreateToolhelp32Snapshot(2, 0))
        if snapshot.value == w.HANDLE(-1).value:
            raise c.WinError(c.get_last_error())
        try:
            row = Entry(c.sizeof(Entry))
            if not kernel.Process32FirstW(snapshot, c.byref(row)):
                raise c.WinError(c.get_last_error())
            while True:
                yield row.pid, row.parent, row.exe
                if not kernel.Process32NextW(snapshot, c.byref(row)):
                    break
        finally:
            kernel.CloseHandle(snapshot)

    def rss(pid, _):
        handle = w.HANDLE(kernel.OpenProcess(0x1000 | 0x10, False, pid))
        if not handle:
            return 0
        try:
            counters = Counters(c.sizeof(Counters))
            if kernel.K32GetProcessMemoryInfo(handle, c.byref(counters), counters.size):
                return counters.rss
            return 0
        finally:
            kernel.CloseHandle(handle)
else:
    def processes():
        for line in subprocess.check_output(["ps", "-axo", "pid=,ppid=,rss="], text=True).splitlines():
            pid, parent, size = map(int, line.split())
            yield pid, parent, size * 1024

    def rss(_, size):
        return size


def sample(root):
    children = {}
    rows = {}
    for pid, parent, value in processes():
        rows[pid] = value
        children.setdefault(parent, []).append(pid)
    todo = [root]
    sizes = []
    while todo:
        pid = todo.pop()
        if pid in rows:
            sizes.append(rss(pid, rows[pid]))
            todo.extend(children.get(pid, []))
    return sizes


def digest():
    # 入口清单同时覆盖所有不可变分片。单独核对词典页、可变词表、例句编号和页面入口。
    result = hashlib.sha256()
    files = set()
    for folder in ("shared/game-titles", "shared/lookup-scopes", "shared/example-words"):
        files.update(p for p in (ROOT / folder).rglob("*") if p.is_file() and
                     p.suffix in (".js", ".json") and "hashed" not in p.parts)
    files.update(ROOT.glob("shared/*.js"))
    files.update(ROOT.glob("*/index.html"))
    files.update(ROOT.glob("games/*/index.html"))
    files.add(ROOT / "index.html")
    for path in sorted(files):
        result.update(path.relative_to(ROOT).as_posix().encode())
        result.update(hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).digest())
    return result.hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage")
    parser.add_argument("--node", action="store_true", help="在发布锁内直接调用 Node 入口")
    args = parser.parse_args()
    before = digest()
    start = perf_counter()
    command = ["node", "shared/goal-claim.mjs", "run", "publish", "--wait", "300", "--",
               "node", "shared/build-word-index.mjs", "--full"] if args.node else [EXE, "build", "--full"]
    with subprocess.Popen(command, cwd=ROOT) as child:
        peak, ticks = [], 0
        while child.poll() is None:
            current = sample(child.pid)
            if sum(current) > sum(peak):
                peak = current
            ticks += 1
            sleep(0.025)
        if child.returncode:
            raise SystemExit(child.returncode)
    elapsed = round((perf_counter() - start)*1000)
    if not peak or min(peak) <= 0:
        raise RuntimeError("无法测量进程树")
    metrics = LOCAL / "metrics"
    build = json.loads((metrics / "builds.jsonl").read_bytes().splitlines()[-1])
    assert build["full"] and build["mode"] == "rebuild"
    after = digest()
    row = dict(stage=args.stage, elapsedMillis=elapsed, treeRssBytes=sum(peak), peakMembers=peak,
               samples=ticks, before=before, after=after, build=build)
    with (metrics / "full-tree.jsonl").open("a", encoding="utf-8") as output:
        output.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(json.dumps({k:v for k,v in row.items() if k!="build"}))
    if before != after:
        raise SystemExit("前后产物不同，请核对输入或分片")


if __name__ == "__main__":
    main()
