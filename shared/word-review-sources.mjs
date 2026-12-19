import {createHash} from 'node:crypto';
import {spelling} from './words.js';
import {gameProfiles,gamePage} from './game-projects.mjs';

// Keep the rule version and content hash consistent across sampling and review.
export const reviewRules = 1;
export const reviewTaskId = (kind, input) => createHash('sha256')
  .update(JSON.stringify([reviewRules, kind, input])).digest('hex');

export function gameUsageInput([name, ipa, senses, listings]) {
  const word = spelling(name);
  // Frequency changes affect navigation, but leave the editorial evidence intact.
  const contexts = listings.map(([owner, , , scene, channels, key]) => [owner, scene, channels, key]);
  return {word, spellings: [word], group: 'game', evidence: {name, ipa, senses, contexts}};
}

export const fieldbookNotes = new Set([...gameProfiles.values()].filter(p=>p.fieldbookNotes).map(p=>p.id));
export const gameSourcePath = project => gameProfiles.get(project)?.source ?? null;
export const gtaEditorialPrefix = '本站校译：';

export function gameReviewPages(word, owners) {
  const entry = '#entry=' + encodeURIComponent(word);
  const games = owners.map(owner => gamePage(owner) + entry);
  return [...new Set([...games, 'games/all/index.html' + entry, 'shared/selection-lookup.html#' + encodeURIComponent(word)])];
}

export const authoredExamplePath = project => gameProfiles.get(project)?.authored ?? null;

export function authoredExampleIndex(value) {
  const byId = new Map();
  const byQuote = new Map();
  for (const {exampleId: recordId, word, display, example} of Array.isArray(value) ? value : value.entries) {
    if (!recordId) continue;
    const name = spelling(display || word);
    if (!name || !example?.[0]) throw Error('Incomplete authored example: ' + recordId);
    const key = JSON.stringify([name, example[0]]);
    if (byId.has(recordId) || byQuote.has(key)) throw Error('Duplicate authored example: ' + recordId);
    byId.set(recordId, {word: name, example});
    byQuote.set(key, recordId);
  }
  return {byId, byQuote};
}

export function sourceLocator(source, english) {
  const {project = null, collection = null, sourcePath = null, recordId = null} = source;
  const origin = collection ?? project ?? sourcePath;
  if (!origin || recordId == null || typeof english !== 'string' || !english.trim()) return null;
  const digest = createHash('sha256').update(english).digest('hex');
  return JSON.stringify([origin, String(recordId), digest]);
}

export function referenceQuote(reference) {
  const inGame = Array.isArray(reference?.[0]);
  const [label, en, zh, credit, external, note] = (inGame ? reference[1] : reference) ?? [];
  return {label, en, zh: zh ?? '', credit, external, note: inGame ? note : null};
}

export function reviewTranslationNote(note, external) {
  const editorial = external?.[2] ?? (note?.[0] === '本站中文说明' ? note[1] : null);
  if (editorial?.startsWith(gtaEditorialPrefix)) {
    return ['本站校译', editorial.slice(gtaEditorialPrefix.length)];
  }
  return note ?? null;
}

export function effectiveTranslation(quote) {
  const note = reviewTranslationNote(quote.note, quote.external);
  return note?.[0]?.includes('译') ? note[1] : quote.zh;
}

export function parseAssignment(raw) {
  const start = raw.indexOf(' = ');
  if (start < 0) throw new Error('Missing data assignment');
  const prefix = raw.slice(0, start + 3);
  return {prefix, value: JSON.parse(raw.slice(prefix.length).trim().replace(/;$/u, ''))};
}

export function parseNamedAssignment(raw, name) {
  const start = raw.indexOf('const ' + name + ' = ');
  if (start < 0) throw Error('Missing assignment: ' + name);
  const {prefix, value} = parseAssignment(raw.slice(start));
  return {prefix: raw.slice(0, start) + prefix, value};
}

function sourceKeys(sources) {
  return [...new Set(sources.map(({collection, project, sourcePath, recordId, location}) =>
    JSON.stringify([collection ?? null, project ?? null, sourcePath ?? null, recordId ?? null, location ?? null])))].sort();
}

export function groupedQuote(reference, source) {
  const game = Array.isArray(reference[0]);
  const [label, en, zh, credit, external, localNote] = game ? reference[1] : reference;
  const note = game ? reviewTranslationNote(localNote, external) : localNote;
  const locators = sourceKeys(source?.sources ?? []);
  const kind = !en?.trim() ? 'no-english' : !/\p{Script=Han}/u.test(zh ?? '') ? 'no-chinese'
    : label.includes('本站机译') ? 'machine' : label.includes('游戏简中') ? 'official'
    : Array.isArray(credit) ? 'licensed' : 'other';
  const identity = [en ?? null, zh ?? null, label, note ?? null, locators,
    ...(locators.length ? [] : [game ? reference[0] : []]), ...(game && Array.isArray(credit) ? [credit] : [])];
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return {id, en, zh, label, note, locators, kind};
}
