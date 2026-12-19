import {shardStore} from './shard-store.mjs';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {gameSourcePath, parseAssignment} from './word-review-sources.mjs';

// 只出现一次时，词典行的首条定位就是全部出处。多条记录不能据此推断已核齐。
export function singleGtaSource(root) {
  const dir = path.join(root, 'games/gta-vi/lexicon');
  const store=shardStore(root);
  const read = file => store.has(file) ? parseAssignment(store.text(file)).value : null;
  let singles;
  return key => {
    singles ??= new Map((read(path.join(dir, 'data.js'))?.rows ?? [])
      .filter(row => row[8] === 1).map(row => [row[0], row]));
    const row = singles.get(key);
    if (!row) return null;
    const [,,, recordId, channel, offset] = row;
    const chunk = Math.floor(offset / 65536) + '.js';
    const position = read(path.join(dir, 'source-index/chunks', chunk))?.[offset];
    const pair = read(path.join(dir, 'local-source/chunks', chunk))?.[offset];
    if (position?.[0] !== recordId || position[2] !== channel || pair?.[0] !== recordId || !pair[1]) return null;
    const [, size,, zh, length, note] = position;
    const external = [key, [recordId, offset, size, zh, length], note ?? null];
    return {value: [['gta'], ['游戏原文 · 游戏简中', pair[1], pair[2], null, external]],
      sources: [{project: 'gta', sourcePath: gameSourcePath('gta'), recordId}]};
  };
}

const gtaPath = new URL('../games/gta-vi/lexicon/local-game-examples.js', import.meta.url);
let gtaPairs;

export function gtaSourcePair(sample,lookup) {
  const locator = sample?.[4];
  if (!locator) return null;
  if (!lookup && gtaPairs === undefined) {
    gtaPairs = null;
    if (existsSync(gtaPath)) {
      const raw = readFileSync(gtaPath, 'utf8');
      gtaPairs = JSON.parse(raw.slice(raw.indexOf(' = ') + 3).trim().slice(0, -1));
    }
  }
  if (!lookup && !gtaPairs) return null;
  const [word, [recordId]] = locator;
  const pair = lookup ? lookup(word) : Object.hasOwn(gtaPairs, word) ? gtaPairs[word] : null;
  if (pair?.[0] !== recordId || typeof pair[1] !== 'string' || !pair[1].trim()
      || typeof pair[2] !== 'string' || !pair[2].trim()) return null;
  return pair;
}

export function hydrateLocalEvidence(report,lookup) {
  let resolved = 0;
  for (const row of Object.values(report)) {
    for (const reference of row.references) {
      const [owners, sample] = reference;
      if (!Array.isArray(owners) || !owners.includes('gta') || sample[1]) continue;
      const pair = gtaSourcePair(sample,lookup);
      if (!pair) continue;
      [, sample[1], sample[2]] = pair;
      resolved++;
    }
  }
  return resolved;
}
