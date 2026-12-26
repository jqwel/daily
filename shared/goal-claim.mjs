import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

const [command, key, ...args] = process.argv.slice(2);
const [token] = args;
const separator = args.indexOf('--');
const childArgs = separator < 0 ? [] : args.slice(separator + 1);
const wait = separator === 0 ? 60 : Number(args[1]);
const run = command === 'run' && key && childArgs.length && (
  separator === 0 ||
  separator === 2 && args[0] === '--wait' && /^\d+$/u.test(args[1]) &&
  Number.isSafeInteger(Date.now() + wait * 1000)
);
if (!(
  command === 'list' && !key ||
  command === 'claim' && key && !args.length ||
  command === 'release' && key && token && args.length === 1 ||
  run
) || (key && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(key))) {
  throw new Error('用法：goal-claim.mjs list | claim 任务键 | release 任务键 领取凭号 | run 任务键 [--wait 秒数] -- 程序 [参数...]');
}

const directory = new URL('../.local-game-inputs/goal-claims/', import.meta.url);
mkdirSync(directory, {recursive: true});
const db = new DatabaseSync(fileURLToPath(new URL('claims.sqlite3', directory)));

function claim(receipt) {
  const now = Date.now();
  return db.prepare(`
    INSERT INTO claims (task, token, claimed_at)
    SELECT ?, ?, ?
    WHERE COALESCE((
      SELECT token FROM claim_waiters
      WHERE task = ? AND expires_millis > ?
      ORDER BY id LIMIT 1
    ), ?) = ?
    ON CONFLICT(task) DO NOTHING
  `).run(key, receipt, Math.floor(now / 1000), key, now, receipt, receipt).changes > 0;
}

function release(receipt) {
  return db.prepare('DELETE FROM claims WHERE task = ? AND token = ?').run(key, receipt).changes > 0;
}

async function runWithClaim() {
  const receipt = randomUUID();
  const deadline = performance.now() + wait * 1000;
  const expiresMillis = Date.now() + wait * 1000;
  let acquired = false;
  let child;
  let interrupted;
  const interrupt = signal => {
    interrupted ??= signal;
    child?.kill(signal);
  };
  const onInterrupt = () => interrupt('SIGINT');
  const onTerminate = () => interrupt('SIGTERM');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  try {
    if (wait) {
      db.prepare('DELETE FROM claim_waiters WHERE task = ? AND expires_millis <= ?').run(key, Date.now());
      db.prepare('INSERT INTO claim_waiters (task, token, expires_millis) VALUES (?, ?, ?)')
        .run(key, receipt, expiresMillis);
    }
    acquired = claim(receipt);
    if (!acquired && wait) console.error('等待释放：' + key);
    while (!acquired && !interrupted && performance.now() < deadline) {
      await delay(Math.min(250, Math.max(0, deadline - performance.now())));
      if (!interrupted && performance.now() < deadline) acquired = claim(receipt);
    }
    if (interrupted) return interrupted === 'SIGINT' ? 130 : 143;
    if (!acquired) {
      console.error('已有会话领取：' + key);
      return 1;
    }
    console.error('已领取：' + key + '，领取凭号 ' + receipt);
    const [program, ...parameters] = childArgs;
    child = spawn(program, parameters, {stdio: 'inherit'});
    let childError = false;
    child.on('error', error => {
      childError = true;
      console.error(error.message);
    });
    return await new Promise(resolve => {
      child.on('close', (code, signal) => {
        const stop = interrupted ?? signal;
        resolve(stop === 'SIGINT' ? 130 : stop === 'SIGTERM' ? 143 : childError ? 1 : code ?? 1);
      });
    });
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    try {
      if (wait) db.prepare('DELETE FROM claim_waiters WHERE token = ?').run(receipt);
    } finally {
      if (acquired) release(receipt);
    }
  }
}

try {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS claims (
      task TEXT PRIMARY KEY, token TEXT NOT NULL, claimed_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS claim_waiters (
      id INTEGER PRIMARY KEY, task TEXT NOT NULL, token TEXT NOT NULL UNIQUE, expires_millis INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS claim_waiters_task ON claim_waiters (task, id);
  `);
  if (command === 'list') {
    console.log(JSON.stringify(db.prepare('SELECT task, claimed_at FROM claims ORDER BY task').all(), null, 2));
  } else if (command === 'claim') {
    const receipt = randomUUID();
    if (claim(receipt)) console.log(JSON.stringify({task: key, token: receipt}));
    else {
      console.error('已有会话领取：' + key);
      process.exitCode = 1;
    }
  } else if (run) {
    process.exitCode = await runWithClaim();
  } else if (!release(token)) {
    throw new Error('任务键与领取凭号未匹配');
  }
} finally {
  db.close();
}
