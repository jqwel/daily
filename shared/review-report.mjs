import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {spelling} from './words.js';
import {termKeys} from './review-index.mjs';
import {sentenceWords} from './build-example-words.mjs';
import {hydrateLocalEvidence, singleGtaSource} from './review-local-evidence.mjs';
import {authoredExampleIndex, authoredExamplePath, gameSourcePath, referenceQuote, sourceLocator} from './word-review-sources.mjs';

const read = file => fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '');
const normalize = spelling;
const mark = (kind, identity) => kind + ':' +
  createHash('sha256').update(JSON.stringify(identity)).digest('hex');

export function reviewReport(root, index, words, relatedByWord = new Map(), candidates, gtaSource=singleGtaSource(root)) {
  const families = [...new Set(words)].filter(Boolean).map(word => ({
    word,
    spellings: [word, ...(relatedByWord.get(word) ?? '').split(' ').filter(Boolean)
      .map(value => normalize(value.replaceAll('_', ' ')))],
    projects: [],
    projectSources: [],
    gameCatalogue: [],
  }));
  const familiesBySpelling = new Map();
  for (const family of families) {
    for (const spelling of new Set(family.spellings)) {
      if (!familiesBySpelling.has(spelling)) familiesBySpelling.set(spelling, []);
      familiesBySpelling.get(spelling).push(family);
    }
  }

  function collect(name, field, record, source) {
    const key = normalize(name);
    const matched = new Set();
    for (const spelling of termKeys(key)) {
      for (const family of familiesBySpelling.get(spelling) ?? []) matched.add(family);
    }
    for (const family of matched) {
      family[field].push(record);
      if (source) family.projectSources.push(source);
    }
  }

  const pageTerms = new Map();
  function inlineTerm(href, word) {
    const file = href?.split('#')[0];
    if (!file?.endsWith('.html') || !fs.existsSync(path.join(root, file))) return null;
    if (!pageTerms.has(file)) {
      const html = read(path.join(root, file));
      const terms = new Map();
      for (const [tag] of html.matchAll(/<[^<>]+\bdata-word="[^"]+"[^<>]*>/gu)) {
        const attrs = Object.fromEntries([...tag.matchAll(/\b(data-[\w-]+)="([^"]*)"/gu)]
          .map(([, name, value]) => [name, value]));
        const key = normalize(attrs['data-word']);
        const items = terms.get(key) ?? [];
        items.push({id: attrs['data-review-id'] ?? null, ipa: attrs['data-ipa'] ?? null, meaning: attrs['data-meaning'] ?? null,
          category: attrs['data-category'] ?? null});
        terms.set(key, items);
      }
      pageTerms.set(file, terms);
    }
    const matches = pageTerms.get(file).get(normalize(word));
    return matches?.slice().sort((a, b) => (a.id ?? '').localeCompare(b.id ?? '')) ?? null;
  }

  function buildReport() {
    for (const [project, row] of index.terms(familiesBySpelling.keys())) {
      const [name,...metadata] = row;
      if (project === null) {
        collect(name, 'gameCatalogue', row);
        continue;
      }
      const href = typeof metadata[0] === 'string' ? metadata[0] : null;
      const details = metadata.slice(href ? 1 : 0).filter(value => typeof value === 'string');
      const inline = project.endsWith('.html') ? inlineTerm(href, name) : null;
      const generated = metadata.find(value => value && typeof value === 'object' && value.reviewId);
      const recordIds = inline?.map(item => item.id).filter(Boolean).sort() ?? [];
      if (generated) recordIds.push(generated.reviewId);
      collect(name, 'projects', [project, name], {
        marker: mark('term', [project, recordIds.length ? recordIds : [normalize(name), project === 'atlas' ? href : null]]),
        href, recordIds, text: details, ...(inline ? {inline} : {}), ...(generated ? {ipa: generated.ipa} : {}),
      });
    }

    const postingsByWord = new Map();
    function postings(word) {
      if (!postingsByWord.has(word)) postingsByWord.set(word, index.postings(word));
      return postingsByWord.get(word);
    }

    const referencesById = new Map();
    const authoredExamples = new Map();
    function referencesFor(id) {
      if (referencesById.has(id)) return referencesById.get(id);
      const entry = index.sentence(id);
      const refs = (Array.isArray(entry[0]) ? entry : [entry]).map(ref => {
        if (ref.length !== 2) return {value: ref, sources: [{sourcePath: ref[3] ?? null, recordId: ref[4] ?? null}]};
        const [word, fingerprint] = ref;
        const game = index.definition(word);
        if (!game || !Object.hasOwn(game[5], fingerprint)) throw new Error(JSON.stringify(ref));
        const position = game[5][fingerprint];
        const value = structuredClone(game[1][position]);
        const [owners, [label, en, , credit, external]] = value;
        const sources = [];
        for (const project of owners) {
          if (project === 'gta') {
            if (external?.[1]?.[0] != null) {
              sources.push({project, sourcePath: 'games/gta-vi/lexicon/extra-examples.js', recordId: external[1][0]});
            }
            continue;
          }
          for (const [recordId, location, , exampleIndex] of game[3][project] ?? []) {
            if (exampleIndex === position) sources.push({project, sourcePath: gameSourcePath(project), recordId, location});
          }
          const sourcePath = label === '本站例句' ? authoredExamplePath(project) : null;
          if (sourcePath && index.authoredId) {
            const recordId=index.authoredId(sourcePath,JSON.stringify([spelling(word),en]));
            if (recordId) sources.push({project,sourcePath,recordId,role:'authored'});
          } else if (sourcePath) {
            if (!authoredExamples.has(project)) {
              const data = JSON.parse(read(path.join(root, sourcePath)));
              authoredExamples.set(project, authoredExampleIndex(data).byQuote);
            }
            const recordId = authoredExamples.get(project).get(JSON.stringify([spelling(word), en]));
            if (recordId) sources.push({project, sourcePath, recordId, role: 'authored'});
          }
        }
        if (Array.isArray(credit) && credit[0] != null) {
          const paths = [
            ...(owners.includes('gta') ? ['games/gta-vi/lexicon/example-translations.js'] : []),
            ...(owners.some(owner => owner !== 'gta') ? ['games/fieldbook/example-translations.json'] : []),
          ];
          for (const sourcePath of paths) sources.push({sourcePath, recordId: credit[0], collection: 'Tatoeba'});
        }
        return {value, sources, word};
      });
      referencesById.set(id, refs);
      return refs;
    }

    const idsBySpelling = new Map();
    for (const word of familiesBySpelling.keys()) {
      if (!word.includes(' ')) {
        idsBySpelling.set(word, postings(word));
        continue;
      }
      const tokens = [...sentenceWords(word)].map(postings).sort((a, b) => a.size - b.size);
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u');
      const hits = [...(tokens[0] ?? [])].filter(id => tokens.every(ids => ids.has(id)));
      idsBySpelling.set(word, hits.filter(id => referencesFor(id).some(({value: ref}) => {
        const english = Array.isArray(ref[0]) ? ref[1][1] : ref[1];
        return typeof english === 'string' && pattern.test(normalize(english));
      })));
    }

    return Object.fromEntries(families.map(({word, spellings, projects, projectSources, gameCatalogue}) => {
      const ids = new Set(spellings.flatMap(spelling => [...idsBySpelling.get(spelling)]));
      const refs = [...ids].flatMap(referencesFor);
      const gta = gameCatalogue.find(([name]) => spelling(name) === word)?.[3].find(([owner]) => owner === 'gta');
      const original = !candidates && gta?.[1] === 1 && gtaSource(gta[5] ?? word);
      if (original) {
        const gtaRecordId = original.sources[0].recordId;
        const i = refs.findIndex(ref => ref.sources.some(s => s.project === 'gta' && s.recordId === gtaRecordId));
        refs[i < 0 ? refs.length : i] = {...original, word};
      }
      return [word, {status: 'pending', spellings: [...new Set(spellings)], projects, projectSources, gameCatalogue,
        references: refs.map(ref => ref.value),
        referenceSources: refs.map(({word, sources, value}) => {
          const ids = sources.filter(source => source.recordId != null)
            .map(source => JSON.stringify([source.collection ?? source.project, source.recordId])).sort();
          return {word: word ?? null, sources, marker: mark('quote', ids.length ? ids : value)};
        }),
        ...(candidates ? {candidate: candidates.get(word)} : {})}];
    }));
  }

  const report = buildReport();
  hydrateLocalEvidence(report,index.localPair);
  for (const row of Object.values(report)) row.referenceSources.forEach((reference, index) => {
    const {en} = referenceQuote(row.references[index]);
    for (const source of reference.sources) {
      const locator = sourceLocator(source, en);
      if (locator) source.locator = locator;
    }
  });
  return report;
}
