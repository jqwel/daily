import assert from "node:assert/strict";
import {mkdtempSync, readFileSync, rmdirSync, unlinkSync, mkdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {reportTarget,tsvRow} from "./report-target.mjs";

assert.equal(reportTarget([]), null);
assert.equal(tsvRow(['a"b','c\td',1]), '"a""b"\t"c\td"\t"1"');
for (const args of [["tube"], ["--bad"], ["--output"], ["--output", "ok.tsv", "extra"],
    ...["tube", "a.js", "../a.tsv", "a/b.tsv", "a\\b.tsv", "C:bad.tsv", "NUL.tsv", "--bad.tsv"]
        .map(name => ["--output", name])]) {
    assert.throws(() => reportTarget(args), /--output/);
}

const local = fileURLToPath(new URL("../.local-game-inputs/", import.meta.url));
mkdirSync(local, {recursive: true});
const base = mkdtempSync(join(local, "test-report-"));
const directory = join(base, ".local-game-inputs", "reports");
const file = join(directory, "校对.tsv");
try {
    const args = ["--output", "校对.tsv"];
    const save = reportTarget(args, base);
    save("a\tb\n");
    assert.throws(() => reportTarget(args, base), /已存在/);
    assert.throws(() => save("changed"), {code: "EEXIST"});
    assert.equal(readFileSync(file, "utf8"), "a\tb\n");
} finally {
    unlinkSync(file);
    rmdirSync(directory);
    rmdirSync(join(base, ".local-game-inputs"));
    rmdirSync(base);
}
