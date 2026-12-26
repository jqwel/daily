import fs from 'node:fs';
import vm from 'node:vm';
import {watchDogsSourceText} from '../games/watch-dogs-legion/lookup-collection.mjs';
import {authoredExampleIndex, authoredExamplePath, gameSourcePath} from './word-review-sources.mjs';

const projects = ['cyberpunk-2077', 'disco-elysium', 'the-sims', 'date-everything'];
const file = path => new URL('../' + path, import.meta.url);
const read = (path, name) => vm.runInNewContext(fs.readFileSync(file(path), 'utf8') + '\n' + name);

function indexSentence(records, id, english) {
  if (!records.has(id)) records.set(id, new Set());
  records.get(id).add(english);
}

function indexLocalSources() {
  const licensed = new Map();
  const games = new Map([['gta', new Map()]]);
  for (const project of projects) {
    const date = project === 'date-everything';
    const lines = new Map();
    games.set(project, lines);
    const data = read('games/' + project + '/data.js', date ? 'dateEverythingEntries' : 'gameEntries');
    for (const row of data) {
      const [english, credit] = date ? [row[3], row[9]] : [row[3][0], row[3][2]];
      if (Array.isArray(credit)) indexSentence(licensed, credit[0], english);
      if (!date) for (const [id, text] of row[6]) indexSentence(lines, id, text);
    }
  }
  for (const [id, english] of read('games/gta-vi/lexicon/data.js', 'gtaLexicon.examples')) {
    indexSentence(licensed, id, english);
  }
  const gtaPairsPath = 'games/gta-vi/lexicon/local-game-examples.js';
  if (fs.existsSync(file(gtaPairsPath))) {
    for (const [id, english] of Object.values(read(gtaPairsPath, 'localGameExamples'))) {
      indexSentence(games.get('gta'), id, english);
    }
  }
  const watchDogs = new Map();
  const {records} = JSON.parse(fs.readFileSync(file(gameSourcePath('watch-dogs-legion')), 'utf8'));
  for (const [id, [en]] of Object.entries(records)) indexSentence(watchDogs, id, watchDogsSourceText(en));
  games.set('watch-dogs-legion', watchDogs);
  for (const project of ['date-everything', 'cyberpunk-2077']) {
    const authored = JSON.parse(fs.readFileSync(file(authoredExamplePath(project)), 'utf8'));
    if (!games.has(project)) games.set(project, new Map());
    for (const [id, {example}] of authoredExampleIndex(authored).byId) indexSentence(games.get(project), id, example[0]);
  }
  return {games, licensed};
}

export function verifyGroupedReviewSources(db) {
  const {games, licensed} = indexLocalSources();
  const update = db.prepare(`
    INSERT INTO observations VALUES (?, 'source', ?, ?)
    ON CONFLICT(id, field) DO UPDATE SET outcome = excluded.outcome, reason = excluded.reason
  `);
  const statuses = {
    matched: '按记录 ID 核对，所有定位均能在本地找到相同原句。',
    partial: '部分来源匹配，其余仍需定位。',
    different: '本地存在相同记录 ID，原句有出入。',
    pending: '暂无可直接比对的本地原句定位。',
  };
  const source = Object.fromEntries(Object.keys(statuses).map(state => [state, 0]));
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const {id, en, locators} of db.prepare(`
      SELECT id, en, locators FROM quote WHERE EXISTS (SELECT 1 FROM refs WHERE refs.id = quote.id)
    `).iterate()) {
      const locations = JSON.parse(locators).map(JSON.parse);
      let matches = 0;
      let different = false;
      for (const [collection, project, , recordId] of locations) {
        if (recordId == null) continue;
        const texts = (collection === 'Tatoeba' ? licensed : games.get(project))?.get(recordId);
        if (!texts) continue;
        if (texts.has(en)) matches++;
        else different = true;
      }
      const state = different ? 'different' : matches === 0 ? 'pending'
        : matches === locations.length ? 'matched' : 'partial';
      update.run(id, state, statuses[state]);
      source[state]++;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {source};
}
