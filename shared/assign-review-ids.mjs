import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {writeChanged} from './write-generated-text.mjs';

const files = process.argv.slice(2);
if (!files.length) throw new Error('Usage: node shared/assign-review-ids.mjs PROJECT_INDEX_HTML...');
const seen = new Set();
let added = 0;
const edits = files.map(arg => {
  const file = path.resolve(arg);
  const html = readFileSync(file, 'utf8');
  if (path.basename(file) !== 'index.html' || !html.includes('data-word-project="')) {
    throw new Error('Expected a subproject index.html: ' + arg);
  }
  function identify(tag, type) {
    const current = tag.match(/\bdata-review-id="([^"]*)"/u)?.[1];
    const id = current ?? (type + '-' + randomUUID());
    if (!id || seen.has(id)) throw new Error('Empty or duplicate review ID in ' + arg + ': ' + id);
    seen.add(id);
    if (current) return tag;
    added++;
    return tag.slice(0, -1) + ' data-review-id="' + id + '">';
  }
  const updated = html
    .replace(/<[^<>]+\bdata-word="[^"]+"[^<>]*>/gu, tag => identify(tag, 'term'))
    .replace(/(<p\b[^<>]*\blang="en"[^<>]*>)([\s\S]*?<\/p>\s*<p>)/gu,
      (_, tag, rest) => identify(tag, 'example') + rest);
  return {file, updated};
});
for (const {file, updated} of edits) writeChanged(file, updated);
console.log(JSON.stringify({files: files.length, added}));
