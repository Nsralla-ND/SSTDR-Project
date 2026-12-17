'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { randomUUID } = require('node:crypto');
const chrono = require('chrono-node');
const nlp = require('compromise');
const cities = require('all-the-cities');
const { decodeHTML } = require('entities');

const ES = 'http://127.0.0.1:9200';
const ALIAS = 'reuters-atlas';
const TOTAL = 21578;
const UCI = 'https://archive.ics.uci.edu/ml/machine-learning-databases/reuters21578-mld/reuters21578.tar.gz';
const FILES = Array.from({ length: 22 }, (_, n) => 'reut2-' + String(n).padStart(3, '0') + '.sgm');
const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const FULL_MONTHS = 'January February March April May June July August September October November December';
const MONTH_NAMES = new RegExp('^(?:' + FULL_MONTHS.replaceAll(' ', '|') + ') (\\d{4})$', 'i');
const clean = s => decodeHTML(s || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').trim();
const key = s => s.normalize('NFKD').replace(/\p{M}|\./gu, '').toLowerCase()
  .replace(/[’']s$/u, '').replace(/[-\s]+/g, ' ').trim();
const tag = (s, name) => new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i').exec(s)?.[1] || '';

function isoDay(y, m, d) {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() + 1 !== m || date.getUTCDate() !== d) {
    throw new Error('Invalid calendar date');
  }
  return date.toISOString().slice(0, 10);
}

function publication(raw) {
  const m = /^(\d{1,2})-([A-Z]{3})-(\d{4})\s+([0-2]\d:[0-5]\d:[0-5]\d)(?:\.(\d{1,3}))?$/i.exec(raw);
  if (!m || m[4] >= '24:00:00') return null;
  try {
    return isoDay(+m[3], MONTHS.indexOf(m[2].toUpperCase()) + 1, +m[1]) +
      'T' + m[4] + '.' + (m[5] || '').padEnd(3, '0') + 'Z';
  } catch { return null; }
}

function* parseSGML(source) {
  for (const match of source.matchAll(/<REUTERS\b([^>]*)>([\s\S]*?)<\/REUTERS\s*>/gi)) {
    const id = Number(/\bNEWID\s*=\s*"(\d+)"/i.exec(match[1])?.[1]);
    const record = match[2];
    const text = tag(record, 'TEXT');
    const rawDate = clean(tag(record, 'DATE'));
    const title = clean(tag(text, 'TITLE'));
    const dateline = clean(tag(text, 'DATELINE'));
    const structured = /<(?:TITLE|BODY|DATELINE)\b/i.test(text);
    const body = clean(structured ? tag(text, 'BODY') :
      text.replace(/<\s*\/?\s*(?:AUTHOR|UNKNOWN)\b[^>]*>/gi, ''));
    const places = Array.from(tag(record, 'PLACES').matchAll(/<D>([\s\S]*?)<\/D>/gi), m => clean(m[1]));
    yield { id, title, body, rawDate, published: publication(rawDate), dateline, places };
  }
}

function monthWindow(y, m) {
  return { gte: isoDay(y, m, 1), lte: isoDay(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate()) };
}

function exactWindow(s) {
  if (/^\d{4}$/.test(s)) return { gte: isoDay(+s, 1, 1), lte: isoDay(+s, 12, 31) };
  const month = /^(\d{4})-(\d{2})$/.exec(s);
  if (month) return monthWindow(+month[1], +month[2]);
  const named = MONTH_NAMES.exec(s);
  if (named) return monthWindow(+named[1], MONTHS.indexOf(named[0].slice(0, 3).toUpperCase()) + 1);
  const days = s.split('..').map(t => t.trim());
  if (days.length <= 2 && days.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
    const dates = days.map(d => isoDay(...d.split('-').map(Number)));
    if (dates[0] > dates.at(-1)) throw new Error('The start day must precede the end day');
    return { gte: dates[0], lte: dates.at(-1) };
  }
  return null;
}

function dateBound(parts, end) {
  const y = parts.get('year'), m = parts.get('month'), d = parts.get('day');
  if (!parts.isCertain('day') && !parts.isCertain('hour')) {
    const window = monthWindow(y, m);
    return end ? window.lte : window.gte;
  }
  if (!parts.isCertain('hour')) return isoDay(y, m, d);
  const date = parts.date();
  if (end && !parts.isCertain('second')) date.setUTCSeconds(59, 999);
  if (end && !parts.isCertain('minute')) date.setUTCMinutes(59);
  if (end && parts.isCertain('second')) date.setUTCMilliseconds(999);
  return date.toISOString();
}

function stamp(date, end) {
  return date.length === 10 ? date + (end ? 'T23:59:59.999Z' : 'T00:00:00.000Z') : date;
}

function normalizeChrono(result) {
  const gte = stamp(dateBound(result.start, false), false);
  const lte = stamp(dateBound(result.end || result.start, true), true);
  return gte <= lte ? { gte, lte } : null;
}

function timeMentions(text, published) {
  const reference = { instant: new Date(published || '1987-07-01T12:00:00Z'), timezone: 0 };
  const mentions = [];
  const parsed = chrono.parse(text, reference);
  for (const result of parsed) {
    // Without a publication date, retain fully specified dates only.
    if (!published && (!result.start.isCertain('year') ||
        (result.end && !result.end.isCertain('year')) ||
        (result.start.isCertain('hour') && !result.start.isCertain('day')))) continue;
    const window = normalizeChrono(result);
    if (window) mentions.push({ text: result.text, ...window });
  }
  for (const year of text.matchAll(/\b(?:in|during|since|by|for)\s+((?:18|19|20)\d{2})\b/gi)) {
    const start = year.index + year[0].length - 4;
    if (parsed.some(p => start < p.index + p.text.length && start + 4 > p.index)) continue;
    const window = exactWindow(year[1]);
    mentions.push({ text: year[1], gte: stamp(window.gte, false), lte: stamp(window.lte, true) });
  }
  return [...new Map(mentions.map(m => [JSON.stringify(m), m])).values()];
}

function searchWindow(s) {
  const exact = exactWindow(s);
  if (exact) return { gte: stamp(exact.gte, false), lte: stamp(exact.lte, true) };
  const parsed = chrono.parse(s, { instant: new Date('1987-01-01T00:00:00Z'), timezone: 0 });
  const result = parsed[0];
  if (parsed.length === 1 && result.text === s && /\b\d{4}\b/.test(s)) {
    const window = normalizeChrono(result);
    if (window) return window;
  }
  throw new Error('Use YYYY-MM-DD, YYYY-MM, YYYY, or a date range such as 1987-03-01..1987-03-31');
}

const aliases = new Map(Object.entries({
  us: 'united states', usa: 'united states', 'u s': 'united states',
  uk: 'united kingdom', britain: 'united kingdom', 'great britain': 'united kingdom',
  'hong kong': 'hong kong', ussr: 'soviet union', 'new york city': 'new york'
}));
const placeKey = s => aliases.get(key(s)) || key(s);

function makeGazetteer(rows) {
  const population = new Map();
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const countries = new Set(['soviet union', 'west germany', 'east germany', 'czechoslovakia', 'yugoslavia']);
  for (const city of rows) {
    if (/^[A-Z]{2}$/.test(city.country)) countries.add(placeKey(names.of(city.country)));
    const name = placeKey(city.name);
    const [lon, lat] = city.loc?.coordinates || [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const best = population.get(name);
    if (!best || best.population < city.population) {
      population.set(name, { population: city.population, lat, lon });
    }
  }
  return { population, countries };
}

function enrich(doc, gazetteer) {
  const article = [doc.title, doc.body].join('\n');
  const entities = nlp(article).places().out('array');
  const datelinePlace = doc.dateline.includes(',') ? doc.dateline.split(',')[0] : '';
  const locations = new Map();
  for (const [source, values] of [['dateline', [datelinePlace]], ['NLP', entities], ['Reuters tag', doc.places]]) {
    for (const text of values) {
      const name = placeKey(text);
      if (!name || name.length < 2) continue;
      const existing = locations.get(name) || { name, sources: [] };
      if (!existing.sources.includes(source)) existing.sources.push(source);
      const candidate = gazetteer.population.get(name);
      if (source !== 'Reuters tag' && candidate && !gazetteer.countries.has(name)) {
        existing.point = { lat: candidate.lat, lon: candidate.lon };
      }
      locations.set(name, existing);
    }
  }
  const { places, ...base } = doc;
  const mentions = timeMentions(article, doc.published);
  const entries = [...locations.values()];
  return {
    ...base, mentions, locations: entries, placeKeys: [...locations.keys()],
    points: entries.flatMap(e => e.point ? [e.point] : []),
    mentioned: mentions.map(({ gte, lte }) => ({ gte, lte }))
  };
}

function tarFiles(buffer) {
  const files = new Map();
  let offset = 0;
  for (; offset + 512 <= buffer.length;) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every(b => b === 0)) break;
    const field = (a, b) => header.subarray(a, b).toString('ascii').split('\0')[0].trim();
    const sizeText = field(124, 136);
    const size = /^[0-7]+$/.test(sizeText) ? parseInt(sizeText, 8) : NaN;
    const start = offset + 512;
    if (!Number.isSafeInteger(size) || start + size > buffer.length) throw new Error('Invalid TAR entry');
    const name = path.posix.basename(field(0, 100));
    if (FILES.includes(name) && [0, 48].includes(header[156])) {
      if (files.has(name)) throw new Error('Duplicate archive member ' + name);
      files.set(name, buffer.subarray(start, start + size).toString('latin1'));
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return files;
}

async function sourceFiles(input) {
  if (input && (await fs.stat(input)).isDirectory()) {
    return new Map(await Promise.all(FILES.map(async file =>
      [file, await fs.readFile(path.join(input, file), 'latin1')])));
  }
  let archive;
  if (input) archive = await fs.readFile(input);
  else {
    console.log('Downloading Reuters-21578 from UCI...');
    const response = await fetch(UCI, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error('UCI download failed (' + response.status + ')');
    archive = Buffer.from(await response.arrayBuffer());
  }
  const files = tarFiles(gunzipSync(archive, { maxOutputLength: 64 * 1024 * 1024 }));
  if (files.size !== FILES.length) throw new Error('Expected all 22 Reuters SGML files');
  return files;
}

const fields = {
  id: { type: 'integer' },
  title: { type: 'text', analyzer: 'english' },
  body: { type: 'text', analyzer: 'english' },
  rawDate: { type: 'keyword', index: false },
  dateline: { type: 'keyword', index: false },
  published: { type: 'date' },
  mentioned: { type: 'date_range' },
  placeKeys: { type: 'keyword' },
  points: { type: 'geo_point' },
  mentions: { type: 'object', enabled: false },
  locations: { type: 'object', enabled: false }
};

async function es(endpoint, method = 'GET', data) {
  const ndjson = typeof data === 'string';
  let response;
  try {
    response = await fetch(ES + endpoint, {
      method, signal: AbortSignal.timeout(60000),
      headers: data === undefined ? {} : { 'Content-Type': ndjson ? 'application/x-ndjson' : 'application/json' },
      body: data === undefined ? undefined : ndjson ? data : JSON.stringify(data)
    });
  } catch { throw new Error('Cannot reach Elasticsearch on 127.0.0.1:9200. Check Docker and try again.'); }
  const result = await response.json();
  if (!response.ok) throw new Error('Elasticsearch ' + response.status + ' — ' +
    (result.error?.reason || result.error?.type || 'request failed'));
  return result;
}

async function ingest(input) {
  const cluster = await es('/');
  if (!cluster.version?.number?.startsWith('8.')) throw new Error('Start Elasticsearch 8 first');
  const files = await sourceFiles(input);
  const docs = FILES.flatMap(file => [...parseSGML(files.get(file))]);
  const ids = new Set(docs.map(d => d.id));
  if (docs.length !== TOTAL || ids.size !== TOTAL ||
      docs.some(d => !Number.isInteger(d.id) || d.id < 1 || d.id > TOTAL)) {
    throw new Error('Corpus integrity check failed. Expected one record for every ID 1–21578');
  }

  const gazetteer = makeGazetteer(cities);
  const index = ALIAS + '-' + randomUUID();
  await es('/' + index, 'PUT', {
    settings: { number_of_shards: 1, number_of_replicas: 0, refresh_interval: '-1' },
    mappings: { dynamic: 'strict', properties: fields }
  });
  const coverage = { published: 0, mentioned: 0, place: 0, coordinates: 0, searchableText: 0 };
  for (let i = 0; i < docs.length; i += 300) {
    const lines = [];
    for (const original of docs.slice(i, i + 300)) {
      const doc = enrich(original, gazetteer);
      coverage.published += Number(Boolean(doc.published));
      coverage.mentioned += Number(doc.mentions.length > 0);
      coverage.place += Number(doc.locations.length > 0);
      coverage.coordinates += Number(doc.points.length > 0);
      coverage.searchableText += Number(Boolean(doc.title || doc.body));
      lines.push(JSON.stringify({ create: { _id: String(doc.id) } }), JSON.stringify(doc));
    }
    const result = await es('/' + index + '/_bulk', 'POST', lines.join('\n') + '\n');
    if (result.errors) {
      const error = result.items.find(({ create }) => create.error)?.create;
      throw new Error('Bulk import failed for Reuters #' + error?._id + ' — ' + error?.error?.reason);
    }
    console.log('Indexed ' + Math.min(i + 300, TOTAL) + ' / ' + TOTAL);
  }

  await es('/' + index + '/_refresh', 'POST');
  const count = await es('/' + index + '/_count');
  assert.equal(count.count, TOTAL);
  const aliased = await es('/_aliases', 'POST', {
    actions: [
      { remove: { index: ALIAS + '-*', alias: ALIAS, must_exist: false } },
      { add: { index, alias: ALIAS } }
    ]
  });
  assert.equal(aliased.acknowledged, true);
  assert.equal((await es('/' + ALIAS + '/_count')).count, TOTAL);
  console.log('Search index ready. Articles with each field:', coverage);
}

function query(args) {
  const value = name => (args.get(name) || '').trim();
  const keyword = value('q'), time = value('when'), where = value('where');
  const mode = value('mode') || 'published';
  const geo = ['lat', 'lon', 'km'].map(value);
  const pageValue = value('page') || '1';
  const page = Number(pageValue);
  if (!/^[1-9]\d*$/.test(pageValue) || page > 500 ||
      !['published', 'mentioned'].includes(mode) ||
      keyword.length > 240 || time.length > 100 || where.length > 120) throw new Error('Invalid search parameters');
  const must = keyword ? [{
    multi_match: { query: keyword, fields: ['title^3', 'body'], operator: 'and' }
  }] : [{ match_all: {} }];
  const filter = [];
  if (time) {
    const window = searchWindow(time);
    filter.push({ range: mode === 'published' ? { published: window } :
      { mentioned: { ...window, relation: 'INTERSECTS' } } });
  }
  if (where) filter.push({ term: { placeKeys: placeKey(where) } });
  if (geo.some(Boolean)) {
    const [lat, lon, km] = geo.map(Number);
    if (!geo.every(v => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(v)) ||
        ![lat, lon, km].every(Number.isFinite) || Math.abs(lat) > 90 ||
        Math.abs(lon) > 180 || km <= 0 || km > 20000) {
      throw new Error('Enter valid latitude, longitude and a radius of 0–20,000 km');
    }
    filter.push({ geo_distance: { distance: km + 'km', points: { lat, lon } } });
  }
  return {
    from: (page - 1) * 20, size: 20, track_total_hits: true,
    query: { bool: { must, filter } },
    sort: [{ _score: 'desc' }, { published: { order: 'desc', missing: '_last' } }, { id: 'asc' }],
    _source: { excludes: ['placeKeys', 'points', 'mentioned'] }
  };
}

module.exports = { parseSGML, sourceFiles, searchWindow, timeMentions, enrich, makeGazetteer, query };

async function main() {
    if (process.argv[2] === 'index') return ingest(process.argv[3]);
    console.log('Usage: node atlas.cjs index [SGML folder or TAR.GZ]');
}
if (require.main === module) main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
