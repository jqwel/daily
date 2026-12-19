import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

test('publish runs in queue order and releases the lock when a build fails', async () => {
  const workspace = fileURLToPath(new URL('../.local-game-inputs/', import.meta.url));
  mkdirSync(workspace, {recursive: true});
  const fixture = mkdtempSync(path.join(workspace, 'goal-claim-test-'));
  const cache = path.join(fixture, '.local-game-inputs', 'goal-claims');
  const database = path.join(cache, 'claims.sqlite3');
  const source = new URL('./goal-claim.mjs', import.meta.url);
  const workerDir = path.join(fixture, 'shared');
  mkdirSync(workerDir);
  const worker = path.join(workerDir, 'goal-claim.mjs');
  copyFileSync(source, worker);
  const pending = [];
  function call(...args) {
    const promise = new Promise(resolve => {
      execFile(process.execPath, [worker, ...args], {timeout: 15000}, (error, stdout, stderr) => {
        resolve({code: error ? error.code : 0, stdout, stderr});
      });
    });
    pending.push(promise);
    return promise;
  }
  const task = 'publish';
  const events = path.join(fixture, 'events.txt');
  const record = `
    const fs = require('node:fs');
    const [file, session, exitCode] = process.argv.slice(1);
    fs.appendFileSync(file, session + ' start\\n');
    setTimeout(() => {
      fs.appendFileSync(file, session + ' end\\n');
      process.exitCode = Number(exitCode);
    }, 150);
  `;
  const run = (session, code) => call('run', task, '--wait', '10', '--', process.execPath,
    '-e', record, events, session, code);
  let receipt;
  let reader;
  try {
    const claim = await call('claim', task);
    assert.equal(claim.code, 0, claim.stderr);
    receipt = JSON.parse(claim.stdout).token;
    reader = new DatabaseSync(database, {readOnly: true});
    const count = reader.prepare('SELECT count(*) AS total FROM claim_waiters WHERE task = ?');
    async function queued(expected) {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        if (count.get(task).total === expected) return;
        await delay(20);
      }
      assert.equal(count.get(task).total, expected);
    }
    const first = run('first', '0');
    await queued(1);
    const failing = run('failing', '7');
    await queued(2);
    const last = run('last', '0');
    await queued(3);
    const noWait = await call('run', task, '--wait', '0', '--', process.execPath, '-e', record, events, 'blocked', '0');
    assert.equal(noWait.code, 1);
    const timeout = await call('run', task, '--wait', '1', '--', process.execPath, '-e', record, events, 'timed-out', '0');
    assert.equal(timeout.code, 1);
    await queued(3);
    assert.equal((await call('release', task, receipt)).code, 0);
    receipt = undefined;
    assert.deepEqual((await Promise.all([first, failing, last])).map(result => result.code), [0, 7, 0]);
    const noProgram = await call('run', task, '--', path.join(fixture, 'nonexistent-build'));
    assert.equal(noProgram.code, 1);
    assert.equal(count.get(task).total, 0);
    assert.deepEqual(JSON.parse((await call('list')).stdout), []);
    assert.equal(readFileSync(events, 'utf8'), 'first start\nfirst end\nfailing start\nfailing end\nlast start\nlast end\n');
  } finally {
    if (receipt) await call('release', task, receipt);
    await Promise.all(pending);
    reader?.close();
    for (const file of [events, worker, database, database + '-journal', database + '-shm', database + '-wal']) {
      rmSync(file, {force: true});
    }
    for (const dir of [cache, path.dirname(cache), workerDir, fixture]) rmdirSync(dir);
  }
});
