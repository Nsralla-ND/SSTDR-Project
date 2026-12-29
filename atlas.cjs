'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { gunzipSync } = require('node:zlib');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const chrono = { parse: (...args) => require('chrono-node').parse(...args) };
const nlp = text => require('compromise')(text);
const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
const decodeHTML = text => text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi,(raw,name)=>{
  if (name[0]!=='#') return entities[name.toLowerCase()];
  const code = Number(name.slice(1).replace(/^x/i,'0x'));
  return code<=0x10ffff ? String.fromCodePoint(code) : raw;
});
const indexDefinition = require('./elasticsearch-index.json');

const ES = (process.env.ELASTICSEARCH_URL || 'http://127.0.0.1:9200').replace(/\/+$/, '');
const ALIAS = process.env.ATLAS_INDEX || 'reuters-atlas';
const INDEX_PREFIX = ALIAS + '-v2-';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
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
  const m = /^(\d{1,2})-([A-Z]{3})-(\d{4})\s+([0-2]\d:[0-5]\d:[0-5]\d)(?:\.(\d{1,3}))?$/i.exec(raw.split('#')[0].trim().replace(/(?:\s*(?:RM|[A-Z]))+$/, ''));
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
    const labels = field => Array.from(tag(record, field).matchAll(/<D>([\s\S]*?)<\/D>/gi), m => clean(m[1]));
    const authors = Array.from(text.matchAll(/<AUTHOR>([\s\S]*?)<\/AUTHOR>/gi), m => {
      const names = clean(m[1]).replace(/^by\s+/i, '').split(',')[0].trim().split(/\s+/);
      const last_name = names.pop();
      return { first_name: names.join(' '), last_name, email: null };
    });
    const parsedDate = publication(rawDate);
    const dayOnly = !parsedDate && /^\d{1,2}-[A-Z]{3}-\d{4}\s+\d{3}:/.test(rawDate)
      ? publication(rawDate.split(/\s/)[0]+' 00:00:00') : null;
    const date_source = dayOnly?'day_only':rawDate.includes('#')?'source_estimate':parsedDate?'publication':'none';
    yield { id, title, body, rawDate, published: parsedDate || dayOnly, date_source, dateline,
      places: labels('PLACES'), topics: labels('TOPICS'), authors };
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
  if (parts.isCertain('month') && !parts.isCertain('day') && !parts.isCertain('hour')) {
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
  const masked = text.replace(/\b(?:last week of [a-z]+ \d{4}|(?:the )?week ended [a-z]+ \d{1,2}(?:,? \d{4})?|(?:early|mid|late) [a-z]+(?: \d{4})?|(?:last|this|next)\s+(?:year|month|week)|last (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday))\b/gi, phrase => {
    let window;
    try { window = period(phrase, published); } catch { return phrase; }
    if (!window) return phrase;
    mentions.push({ text: phrase, ...window });
    return ' '.repeat(phrase.length);
  });
  const parsed = masked.trim() ? chrono.parse(masked, reference) : [];
  for (const result of parsed) {
    if (!published && (!result.start.isCertain('year') ||
        (result.end && !result.end.isCertain('year')) ||
        (result.start.isCertain('hour') && !result.start.isCertain('day')))) continue;
    let window;
    try { window = normalizeChrono(result); } catch { continue; }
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

function period(s, published) {
  const reference = new Date(published || '1987-01-01');
  const year = reference.getUTCFullYear();
  const day = d => d.toISOString().slice(0,10);
  const interval = (a,b) => ({ gte: stamp(a,false), lte: stamp(b,true) });
  const relative = /^(last|this|next)\s+(year|month|week)$/i.exec(s);
  if (relative && published) {
    const offset = {last:-1,this:0,next:1}[relative[1].toLowerCase()];
    const unit = relative[2].toLowerCase();
    if (unit==='year') return searchWindow(String(year+offset));
    if (unit==='month') return searchWindow(day(new Date(Date.UTC(year,reference.getUTCMonth()+offset,1))).slice(0,7));
    const start = +reference + (7*offset-(reference.getUTCDay()+6)%7)*86400000;
    return interval(day(new Date(start)),day(new Date(start+6*86400000)));
  }
  const weekday = /^last (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i.exec(s);
  if (weekday && published) {
    const n = 'sun mon tue wed thu fri sat'.split(' ').indexOf(weekday[1].slice(0,3).toLowerCase());
    const date = day(new Date(+reference - ((reference.getUTCDay()-n+7)%7 || 7)*86400000));
    return interval(date,date);
  }
  const m = /^(last week of|(?:the )?week ended|early|mid|late) ([a-z]+)(?: (\d{1,2}))?(?:,? (\d{4}))?$/i.exec(s);
  if (!m || (!published && !m[4])) return null;
  const month = FULL_MONTHS.toLowerCase().split(' ').indexOf(m[2].toLowerCase())+1;
  if (!month) return null;
  const y = Number(m[4] || year);
  if (/week/i.test(m[1])) {
    const end = m[3] ? isoDay(y,month,+m[3]) : monthWindow(y,month).lte;
    return interval(day(new Date(Date.parse(end)-6*86400000)),end);
  }
  const start = {early:1,mid:11,late:21}[m[1].toLowerCase()];
  return interval(isoDay(y,month,start),start===21?monthWindow(y,month).lte:isoDay(y,month,start+9));
}

function searchWindow(s) {
  const special = period(s,null);
  if (special) return special;
  const explicit = /^(\d{1,2}) ([a-z]+) (\d{4})$/i.exec(s);
  if (explicit) {
    const month = FULL_MONTHS.toLowerCase().split(' ').indexOf(explicit[2].toLowerCase())+1;
    return searchWindow(isoDay(+explicit[3],month,+explicit[1]));
  }
  const exact = exactWindow(s);
  if (exact) return { gte: stamp(exact.gte, false), lte: stamp(exact.lte, true) };
  const parsed = timeMentions(s,null);
  const result = parsed[0];
  if (parsed.length === 1 && result.text === s && /\b\d{4}\b/.test(s)) {
    return {gte:result.gte,lte:result.lte};
  }
  throw new Error('Use YYYY-MM-DD, YYYY-MM, YYYY, or a date range such as 1987-03-01..1987-03-31');
}

const aliases = new Map(Object.entries({
  us: 'united states', usa: 'united states', 'u s': 'united states',
  uk: 'united kingdom', britain: 'united kingdom', 'great britain': 'united kingdom',
  'hong kong': 'hong kong', ussr: 'soviet union', 'new york city': 'new york'
}));
const placeKey = s => aliases.get(key(s)) || key(s);

const world = require('./world.json');
const historical = {
  'west germany':'DE','east germany':'DE','soviet union':'RU',czechoslovakia:'CZ',
  yugoslavia:'RS',zaire:'CD',burma:'MM',kampuchea:'KH','ivory coast':'CI',uae:'AE',
  'south korea':'KR','north korea':'KP','hong kong':'HK',turkey:'TR',swaziland:'SZ',
  'trinidad tobago':'TT','yemen arab republic':'YE','yemen demo republic':'YE',
  'us virgin islands':'VI',antigua:'AG',congo:'CG'
};

function makeGazetteer(rows) {
  const countries = new Map(), cities = new Map(), codes = new Map();
  const names = new Intl.DisplayNames(['en'], { type:'region' });
  for (const [country,label,lat,lon] of world) {
    if (!/^[A-Z]{2}$/.test(country) || !label) continue;
    const item = { country, point:{lat,lon} };
    codes.set(country,item);
    for (const name of [label,names.of(country)]) countries.set(placeKey(name),item);
  }
  for (const [name,code] of Object.entries(historical)) if (codes.has(code)) countries.set(name,codes.get(code));
  for (const city of rows) {
    const [lon,lat] = city.loc?.coordinates || [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const name = placeKey(city.name);
    if (!cities.has(name)) cities.set(name,[]);
    cities.get(name).push({ country:city.country, point:{lat,lon}, population:city.population || 0 });
  }
  for (const list of cities.values()) list.sort((a,b)=>b.population-a.population);
  return { countries,cities };
}

function locate(name,g,context=new Set(),cityFirst=false) {
  if (name==='persian gulf') return { point:{lat:26.5,lon:52} };
  if (name==='bahia') return { country:'BR',point:{lat:-12.29,lon:-41.7} };
  if (name==='georgia' && context.has('US')) return { country:'US',point:{lat:32.68,lon:-83.22} };
  if (name==='washington' && !context.has('GB')) return { country:'US',point:{lat:38.9072,lon:-77.0369} };
  const list = g.cities.get(name) || [];
  const local = list.find(c=>context.has(c.country));
  const nation = g.countries.get(name);
  const item = cityFirst ? local || list[0] || nation : nation || local || list[0];
  return item ? {country:item.country,point:item.point} : {};
}

function enrich(doc,g) {
  const article = [doc.title,doc.body].join('\n');
  const dateline = placeKey(doc.dateline.split(',')[0]);
  const extract = text => {
    if (!text) return [];
    const found = nlp(text).places().out('array').map(placeKey).filter(n=>n.length>1);
    for (const phrase of ['persian gulf','bahia']) {
      if (!found.includes(phrase) && text.toLowerCase().includes(phrase)) found.push(phrase);
    }
    return found;
  };
  const body = extract(doc.body), entities = [...extract(doc.title),...body];
  const context = new Set(entities.map(n=>g.countries.get(n)?.country).filter(Boolean));
  const locations = new Map(), counts = new Map();
  for (const name of body) counts.set(name,(counts.get(name)||0)+1);
  for (const [source,names] of [['dateline',[dateline]],['NLP',entities]]) {
    for (const name of names) {
      if (!name) continue;
      if (!locations.has(name)) locations.set(name,{name,sources:[],...locate(name,g,context,source==='dateline')});
      const item = locations.get(name);
      if (!item.sources.includes(source)) item.sources.push(source);
    }
  }
  const entries = [...locations.values()];
  const first = locations.get(dateline)?.point;
  const frequent = [...counts].sort((a,b)=>b[1]-a[1]).map(([n])=>locations.get(n).point).find(Boolean);
  const centroid = g.countries.get(placeKey(doc.places[0] || ''))?.point;
  const mentions = timeMentions(article,doc.published);
  const times = mentions.map(m=>(Date.parse(m.gte)+Date.parse(m.lte))/2).sort((a,b)=>a-b);
  const mid = Math.floor(times.length/2);
  const median = times.length ? new Date((times[mid]+times[Math.floor((times.length-1)/2)])/2).toISOString() : null;
  return {...doc, published:doc.published || median, date_source:doc.published?doc.date_source:median?'median':'none',
    mentions, mentioned:mentions.map(({gte,lte})=>({gte,lte})), locations:entries,
    placeKeys:[...new Set([...locations.keys(),...doc.places.map(placeKey)])],
    points:entries.flatMap(e=>e.point?[e.point]:[]),
    geopoint:first || frequent || centroid || null,
    geopoint_source:first?'dateline':frequent?'body':centroid?'country':'none'};
}

let encoder;
async function vectors(texts) {
  encoder ||= import('@huggingface/transformers').then(({pipeline})=>{
    const options = {dtype:'q8',device:'cpu'};
    if (process.env.ONNX_THREADS) {
      options.session_options = {intraOpNumThreads:Number(process.env.ONNX_THREADS),interOpNumThreads:1,
        enableCpuMemArena:false,enableMemPattern:false};
    }
    if (process.env.MODEL_CACHE_DIR) options.cache_dir = process.env.MODEL_CACHE_DIR;
    return pipeline('feature-extraction','Xenova/all-MiniLM-L6-v2',options);
  });
  const result = await (await encoder)(texts,{pooling:'mean',normalize:true});
  const values = result.tolist();
  assert.ok(values.length===texts.length && values.every(v=>v.length===384 && v.every(Number.isFinite)));
  return values;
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

async function es(endpoint, method = 'GET', data) {
  const ndjson = typeof data === 'string';
  let response;
  try {
    response = await fetch(ES + endpoint, {
      method, signal: AbortSignal.timeout(60000),
      headers: data === undefined ? {} : { 'Content-Type': ndjson ? 'application/x-ndjson' : 'application/json' },
      body: data === undefined ? undefined : ndjson ? data : JSON.stringify(data)
    });
  } catch { throw new Error('Elasticsearch is unavailable. Check ELASTICSEARCH_URL and wait for the service to start.'); }
  const result = await response.json();
  if (!response.ok) {
    const error = new Error('Elasticsearch ' + response.status + ' — ' +
      (result.error?.reason || result.error?.type || 'request failed'));
    error.status = response.status;
    throw error;
  }
  return result;
}

function isGeneration(name) {
  return name.startsWith(INDEX_PREFIX) && UUID_PATTERN.test(name.slice(INDEX_PREFIX.length));
}

async function findInterruptedIndex() {
  const indexes = await es('/_cat/indices/'+INDEX_PREFIX+'*?format=json&h=index,store.size&bytes=b&s=store.size:desc');
  for (const {index} of indexes) {
    if (!isGeneration(index)) continue;
    const aliases = await es('/'+index+'/_alias');
    if (!Object.keys(aliases[index].aliases).length) return index;
  }
  return null;
}

async function ingest(input, interrupted = null) {
  const cluster = await es('/');
  if (!cluster.version?.number?.startsWith('8.')) throw new Error('Start Elasticsearch 8 first');
  const files = await sourceFiles(input);
  const docs = FILES.flatMap(file => [...parseSGML(files.get(file))]);
  console.log('Records',docs.length,'missing tags',Object.fromEntries(['TITLE','BODY','DATELINE'].map(t=>
    [t,docs.length-[...files.values()].reduce((n,s)=>n+s.split('<'+t+'>').length-1,0)])));
  const ids = new Set(docs.map(d => d.id));
  if (docs.length !== TOTAL || ids.size !== TOTAL ||
      docs.some(d => !Number.isInteger(d.id) || d.id < 1 || d.id > TOTAL)) {
    throw new Error('Corpus integrity check failed. Expected one record for every ID 1–21578');
  }

  const gazetteer = makeGazetteer(require('all-the-cities'));
  await vectors(['Reuters']);
  const index = interrupted || INDEX_PREFIX + randomUUID();
  const embeddingBatch = Number(process.env.EMBED_BATCH_SIZE || 16);
  assert.ok(Number.isInteger(embeddingBatch) && embeddingBatch >= 1 && embeddingBatch <= 32,
    'EMBED_BATCH_SIZE must be an integer from 1 to 32');
  if (!interrupted) await es('/' + index, 'PUT', indexDefinition);
  else {
    await es('/' + index + '/_refresh', 'POST');
    console.log('Resuming index with '+(await es('/'+index+'/_count')).count+' articles');
  }
  const coverage = { published: 0, mentioned: 0, place: 0, coordinates: 0, searchableText: 0 };
  for (let i = 0; i < docs.length; i += 500) {
    const lines = [];
    let sourceBatch = docs.slice(i,i+500);
    if (interrupted) {
      const existing = await es('/'+index+'/_mget?_source=false','POST',{ids:sourceBatch.map(d=>String(d.id))});
      sourceBatch = sourceBatch.filter((_,slot)=>!existing.docs[slot].found);
      if (!sourceBatch.length) continue;
    }
    const batch = sourceBatch.map(d=>enrich(d,gazetteer)).sort((a,b)=>a.body.length-b.body.length);
    for (let k=0;k<batch.length;k+=embeddingBatch) {
      const chunk = batch.slice(k,k+embeddingBatch).filter(d=>d.title || d.body);
      if (!chunk.length) continue;
      const embeddings = await vectors(chunk.map(d=>d.title+' '+d.body));
      chunk.forEach((d,j)=>{d.content_vector=embeddings[j];});
    }
    for (const doc of batch) {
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
    console.log('Indexed ' + Math.min(i + 500, TOTAL) + ' / ' + TOTAL);
  }

  await es('/' + index + '/_refresh', 'POST');
  const count = await es('/' + index + '/_count');
  assert.equal(count.count, TOTAL);
  const previous = await es('/_alias/'+ALIAS).catch(e=>{
    if (e.status !== 404) throw e;
    return {};
  });
  const aliased = await es('/_aliases', 'POST', {
    actions: [
      ...Object.keys(previous).map(name=>({remove:{index:name,alias:ALIAS}})),
      { add: { index, alias: ALIAS } }
    ]
  });
  assert.equal(aliased.acknowledged, true);
  assert.equal((await es('/' + ALIAS + '/_count')).count, TOTAL);
  for (const name of Object.keys(previous)) {
    if (isGeneration(name) &&
        Object.keys(previous[name].aliases || {}).length===1 && name!==index) {
      const aliases = await es('/'+name+'/_alias');
      if (!Object.keys(aliases[name].aliases).length) await es('/'+name,'DELETE');
    }
  }
  console.log('Indexed count',count.count);
  console.log(interrupted ? 'Field coverage for articles added in this run:' : 'Search index ready. Articles with each field:', coverage);
}

function query(args) {
  const value = name => (args.get(name) || '').trim();
  const keyword = value('q'), time = value('when'), where = value('where');
  const mode = value('mode') || 'published';
  const geo = ['lat', 'lon', 'km'].map(value);
  const pageValue = value('page') || '1';
  const page = Number(pageValue);
  if (!/^[1-9]\d*$/.test(pageValue) || page > 1000 ||
      !['published', 'mentioned'].includes(mode) ||
      keyword.length > 240 || time.length > 100 || where.length > 120) throw new Error('Invalid search parameters');
  const must = keyword ? [{
    multi_match: { query: keyword, fields: ['title^3', 'body'], operator: 'or' }
  }] : [{ match_all: {} }];
  const filter = [];
  if (time && (value('strict')==='1' || mode==='mentioned')) {
    const window = searchWindow(time);
    filter.push({ range: mode === 'published' ? { published: window } :
      { mentioned: { ...window, relation: 'INTERSECTS' } } });
  }
  if (where && value('strict')==='1') filter.push({ term: { placeKeys: placeKey(where) } });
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
    from: (page - 1) * 10, size: 10, track_total_hits: true,
    query: { bool: { must, filter } },
    sort: [{ _score: 'desc' }, { published: { order: 'desc', missing: '_last' } }, { id: 'asc' }],
    _source: { excludes: ['content_vector','placeKeys', 'points', 'mentioned'] }
  };
}

let lookup;
function gazetteer() {
  return lookup ||= makeGazetteer(require('all-the-cities'));
}

async function ranked(args,variant='D',embed=vectors,getPlaces=gazetteer) {
  const request = query(args);
  const text = (args.get('q') || '').trim(), when = (args.get('when') || '').trim();
  const name = placeKey(args.get('where') || '');
  const window = when && searchWindow(when);
  const spatial = 'CD'.includes(variant), semantic = 'BD'.includes(variant);
  const params = {};
  const parts = ['0.45 * (_score / (4.0 + _score))'];
  const bool = request.query.bool;
  if (text && semantic) {
    params.vector = (await embed([text]))[0];
    parts.push("(doc['content_vector'].size()==0 ? 0.0 : 0.30 * Math.max(0.0,cosineSimilarity(params.vector,'content_vector')))");
    bool.should = bool.must;
    bool.must = [{match_all:{boost:0}}];
    bool.minimum_should_match = 0;
  }
  if (spatial && window && args.get('mode')!=='mentioned') {
    params.date = new Date((Date.parse(window.gte)+Date.parse(window.lte))/2).toISOString();
    parts.push("(doc['published'].size()==0 ? 0.0 : 0.125 * decayDateGauss(params.date,'7d','0d',0.5,doc['published'].value))");
  }
  if (spatial && (name || args.get('km'))) {
    const point = args.get('km') ? {lat:Number(args.get('lat')),lon:Number(args.get('lon'))} : locate(name,getPlaces()).point;
    if (point) {
      params.origin = point.lat+','+point.lon;
      parts.push("(doc['geopoint'].size()==0 ? 0.0 : 0.125 * decayGeoGauss(params.origin,'500km','0km',0.5,doc['geopoint'].value))");
    } else if (args.get('strict')!=='1') bool.filter.push({term:{placeKeys:name}});
  }
  if (parts.length>1) request.query = {script_score:{query:request.query,script:{source:'return '+parts.join(' + ')+';',params}}};
  return request;
}

async function searchIndex(body) {
  const r = await es('/'+ALIAS+'/_search','POST',body);
  if (r.timed_out || r._shards.failed) throw new Error('Incomplete Elasticsearch response');
  return r;
}

async function suggest(value) {
  const input = value.trim().slice(0,240);
  if (input.length<3) return [];
  const r = await searchIndex({size:10,_source:['title'],collapse:{field:'title.keyword'},
    sort:[{_score:'desc'},{id:'asc'}],
    query:{dis_max:{queries:[
      {constant_score:{filter:{match:{'title.autocomplete':{query:input,operator:'and'}}},boost:2}},
      {constant_score:{filter:{match:{'title.autocomplete':{query:input,operator:'and',fuzziness:'AUTO'}}},boost:1}},
      {constant_score:{filter:{match:{title:{query:input,fuzziness:'AUTO',operator:'and'}}},boost:1}}
    ]}}});
  return r.hits.hits.map(h=>h._source.title);
}

async function topPlaces() {
  const r = await searchIndex({size:0,aggs:{
    geo:{nested:{path:'locations'},aggs:{names:{terms:{field:'locations.name',size:10},aggs:{
      articles:{reverse_nested:{}},
      center:{geo_centroid:{field:'locations.point'}},
      countries:{terms:{field:'locations.country',size:1},aggs:{center:{geo_centroid:{field:'locations.point'}}}}
    }}}},
    labels:{terms:{field:'places',size:10}}
  }});
  const a = r.aggregations;
  return {places:a.geo.names.buckets.map(b=>({name:b.key,count:b.articles.doc_count,
      point:b.countries.buckets[0]?.center.location || b.center.location})),
    labels:a.labels.buckets.map(b=>({name:b.key,count:b.doc_count}))};
}

async function timeline(args) {
  const fields = new URLSearchParams(args);
  fields.set('strict','1');
  const name = placeKey(fields.get('where') || '');
  const point = name && !fields.get('km') && locate(name,gazetteer()).point;
  if (point) {
    fields.delete('where');
    fields.set('lat',String(point.lat));
    fields.set('lon',String(point.lon));
    fields.set('km','500');
  }
  const r = await searchIndex({size:0,query:query(fields).query,aggs:{days:{
    date_histogram:{field:'published',calendar_interval:'1d',format:'yyyy-MM-dd',min_doc_count:0,
      extended_bounds:{min:'1987-02-26',max:'1987-10-20'}}
  }}});
  return r.aggregations.days.buckets.map(b=>[b.key_as_string,b.doc_count]);
}

function browser() {
  const elem = id => document.getElementById(id);
  const form = elem('search'), results = elem('results'), status = elem('status');
  const previous = elem('previous'), next = elem('next'), pagination = elem('pagination');
  const radius = elem('radius');
  const examples = new Map([
    ['new-york', { strict:'1', q: 'debt', when: '1987-02-26', where: 'New York',
      lat: '40.7128', lon: '-74.0060', km: '25' }],
    ['salvador', { strict:'1', q: 'cocoa', when: '1987-02-22', where: 'Salvador', mode: 'mentioned' }]
  ]);
  let page = 1, currentQuery = new URLSearchParams(), request;

  function add(parent, tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }

  function article(doc) {
    const row = add(results, 'article', '');
    const meta = add(row, 'div', '', 'article-meta');
    add(meta, 'span', 'Reuters #' + doc.id, 'article-id');
    add(meta, 'span', doc.rawDate || 'Date unavailable', 'article-date');
    add(row, 'h3', doc.title || 'Untitled dispatch');
    if (doc.dateline) add(row, 'p', doc.dateline, 'dateline');
    if (doc.body) {
      const teaser = doc.body.length > 320 ? doc.body.slice(0, 320) + '…' : doc.body;
      add(row, 'p', teaser, 'teaser');
    }

    const details = add(row, 'details', '', 'article-details');
    add(details, 'summary', 'Read article and extraction details');
    add(details, 'h4', 'Article text');
    add(details, 'p', doc.body || 'No body in this source record.', 'article-text');
    add(details, 'h4', 'Time expressions');
    if (doc.mentions.length) {
      const times = add(details, 'ul', '');
      for (const m of doc.mentions) add(times, 'li', m.text + ' → ' + m.gte + ' to ' + m.lte);
    } else {
      add(details, 'p', 'No normalized time expressions detected.');
    }
    add(details, 'h4', 'Place evidence');
    if (doc.locations.length) {
      const places = add(details, 'ul', '');
      for (const p of doc.locations) {
        const point = p.point ? ' · ' + p.point.lat.toFixed(4) + ', ' + p.point.lon.toFixed(4) : '';
        add(places, 'li', p.name + ' · ' + p.sources.join(', ') + point);
      }
    } else {
      add(details, 'p', 'No place names detected.');
    }
  }

  async function search(wanted) {
    request?.abort();
    request = new AbortController();
    const signal = request.signal;
    previous.disabled = next.disabled = true;
    results.setAttribute('aria-busy', 'true');
    status.classList.remove('error');
    status.textContent = 'Searching the archive…';
    results.replaceChildren();
    const params = new URLSearchParams(currentQuery);
    params.set('page', String(wanted));
    try {
      const response = await fetch('/api/search?' + params, { signal });
      const data = await response.json();
      if (signal.aborted) return;
      if (!response.ok) throw new Error(data.error);
      page = wanted;
      for (const doc of data.docs) article(doc);
      if (!data.total) add(results, 'p', 'Try a broader date range or remove a filter.', 'state-message');
      const count = data.total === 1 ? '1 matching article' : data.total.toLocaleString() + ' matching articles';
      status.textContent = count + (data.total > 10 ? ' · Page ' + page : '') +
        (data.total > 10000 ? ' · First 10,000 browsable' : '');
      pagination.hidden = data.total <= 10;
      previous.disabled = page <= 1;
      next.disabled = page >= 1000 || page * 10 >= data.total;
    } catch (error) {
      if (!signal.aborted) {
        pagination.hidden = true;
        status.classList.add('error');
        status.textContent = error.message;
      }
    } finally {
      if (!signal.aborted) results.setAttribute('aria-busy', 'false');
    }
  }

  function goToPage(wanted) {
    search(wanted);
    elem('results-title').focus();
  }

  function runExample(values) {
    form.reset();
    for (const [field, value] of Object.entries(values)) form.elements.namedItem(field).value = value;
    radius.open = Boolean(values.km);
    form.requestSubmit();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    currentQuery = new URLSearchParams(new FormData(form));
    search(1);
  });
  elem('clear-filters').addEventListener('click', () => runExample({}));
  previous.addEventListener('click', () => goToPage(page - 1));
  next.addEventListener('click', () => goToPage(page + 1));
  elem('example').addEventListener('click', () => runExample(examples.get('new-york')));
  elem('cocoa-example').addEventListener('click', () => runExample(examples.get('salvador')));

  let timer, version=0;
  const input = form.elements.namedItem('q');
  async function data(url) {
    const response = await fetch(url);
    const value = await response.json();
    if (!response.ok) throw new Error(value.error);
    return value;
  }
  input.addEventListener('input',()=>{
    clearTimeout(timer);
    const q = input.value.trim();
    elem('titles').replaceChildren();
    if (q.length<3) return;
    timer = setTimeout(async()=>{
      try {
        const titles = await data('/api/autocomplete?q='+encodeURIComponent(q));
        if (q===input.value.trim()) for (const title of titles) add(elem('titles'),'option','').value=title;
      } catch (error) { status.textContent=error.message; }
    },180);
  });

  async function analytics() {
    if (!elem('analytics').open) return;
    const id = ++version;
    const message = elem('analytics-status');
    message.textContent='Loading counts…';
    try {
      const [rings,stats,days] = await Promise.all([data('/api/world'),data('/api/places'),data('/api/timeline?'+currentQuery)]);
      if (id!==version) return;
      const ctx=elem('map').getContext('2d');
      const x=lon=>(lon+180)*960/360, y=lat=>(90-lat)*480/180;
      ctx.clearRect(0,0,960,480);
      ctx.fillStyle='#cbd5e1';
      for (const ring of rings) {
        ctx.beginPath();
        for (const [lon,lat] of ring) ctx.lineTo(x(lon),y(lat));
        ctx.fill();
      }
      for (const field of ['places','labels']) {
        elem(field).replaceChildren();
        for (const row of stats[field]) {
          add(elem(field),'li',row.name+' · '+row.count);
          if (!row.point) continue;
          ctx.fillStyle='#4039aeaa';
          ctx.beginPath();
          ctx.arc(x(row.point.lon),y(row.point.lat),4+Math.sqrt(row.count/100),0,2*Math.PI);
          ctx.fill();
        }
      }
      const chart=elem('chart'), c=chart.getContext('2d');
      c.clearRect(0,0,960,220);
      c.fillStyle='#4039ae';
      const max=Math.max(1,...days.map(d=>d[1])), step=960/days.length;
      days.forEach(([date,count],i)=>{
        const height=count*180/max;
        c.fillRect(i*step,185-height,Math.max(1,step-1),height);
        if (date.endsWith('-01')) c.fillText(date.slice(0,7),i*step,207);
      });
      elem('day').textContent='Peak daily count '+Math.max(0,...days.map(d=>d[1]));
      chart.onmousemove=e=>{
        const d=days[Math.floor(e.offsetX/chart.clientWidth*days.length)];
        if (d) elem('day').textContent=d.join(' · ');
      };
      message.textContent='';
    } catch(error) { if (id===version) message.textContent=error.message; }
  }
  elem('analytics').addEventListener('toggle',analytics);
  form.addEventListener('submit',analytics);

  const initialExample = examples.get(new URLSearchParams(window.location.search).get('example'));
  if (initialExample) runExample(initialExample);
  else search(1);
}

async function serve() {
  const template = await fs.readFile(path.join(__dirname, 'web', 'index.html'), 'utf8');
  const html = template.replace('<!-- app-script -->', '<script>(' + browser.toString() + ')();</script>');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    if (req.method !== 'GET') return send(405, { error: 'This route accepts GET requests' });
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }
    const args = url.searchParams;
    try {
      if (url.pathname==='/api/autocomplete') return send(200,await suggest(args.get('q') || ''));
      if (url.pathname==='/api/places') return send(200,await topPlaces());
      if (url.pathname==='/api/world') return send(200,world.flatMap(row=>row[4]));
      if (url.pathname==='/api/timeline') return send(200,await timeline(args));
      if (url.pathname!=='/api/search') return send(404,{error:'Page not found'});
      const result = await searchIndex(await ranked(args));

      return send(200, { total: result.hits.total.value, docs: result.hits.hits.map(hit => hit._source) });
    } catch (error) {
      if (/^Invalid|^Enter valid|^Use YYYY|^The start/.test(error.message)) return send(400,{error:error.message});
      const reason = /Elasticsearch 404/.test(error.message) ?
        'The search index is missing. Run node atlas.cjs index first.' : error.message;
      return send(503, { error: reason });
    }
  });
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  const port = Number(process.env.PORT || 8080);
  server.listen(port,process.env.HOST || '127.0.0.1',()=>console.log('Reuters Atlas is listening on port '+port));
}

function unitTests() {
  const source = '<REUTERS NEWID="7"><DATE>26-FEB-1987 15:01:01.79</DATE>' +
    '<PLACES><D>usa</D></PLACES><TEXT><TITLE>Crude &amp; gas</TITLE>' +
    '<DATELINE>NEW YORK, Feb 26 -</DATELINE><BODY>The vote was yesterday.&#3;</BODY></TEXT></REUTERS>';
  const [doc] = [...parseSGML(source)];
  assert.equal(doc.id, 7);
  assert.equal(timeMentions('last\nyear',doc.published)[0].lte,'1986-12-31T23:59:59.999Z');
  assert.equal(timeMentions('this week',doc.published)[0].gte,'1987-02-23T00:00:00.000Z');
  assert.equal(timeMentions('this afternoon',doc.published)[0].gte,'1987-02-26T00:00:00.000Z');
  assert.equal(timeMentions('February 1987',doc.published)[0].lte,'1987-02-28T23:59:59.999Z');
  assert.equal(publication('27-MAR-1987 00:02:59.13RM'),'1987-03-27T00:02:59.130Z');
  assert.equal(searchWindow('last week of March 1987').gte,'1987-03-25T00:00:00.000Z');
  assert.equal(timeMentions('the week ended February 22',doc.published)[0].gte,'1987-02-16T00:00:00.000Z');
  assert.equal(query(new URLSearchParams('page=2')).from,10);
  assert.equal(doc.title, 'Crude & gas');
  assert.equal(doc.body, 'The vote was yesterday.');
  assert.equal(doc.published, '1987-02-26T15:01:01.790Z');
  assert.equal(publication('31-FEB-1987 15:01:01'), null);
  const enriched = enrich(doc, makeGazetteer(require('all-the-cities')));
  assert.equal(locate('washington', gazetteer()).country, 'US');
  assert.equal(locate('washington', gazetteer(), new Set(['GB'])).country, 'GB');
  assert.ok(enriched.mentions.some(m => m.text === 'yesterday' && m.gte.startsWith('1987-02-25')));
  assert.ok(enriched.placeKeys.includes('united states') && enriched.placeKeys.includes('new york'));
  assert.ok(enriched.points.some(p => Math.abs(p.lat - 40.71) < 0.1 && Math.abs(p.lon + 74) < 0.15));
  assert.equal(searchWindow('February 1988').lte, '1988-02-29T23:59:59.999Z');
  assert.throws(() => searchWindow('1987-02-30'));
  assert.throws(() => searchWindow('1987-04-01..1987-03-31'));
  assert.throws(() => query(new URLSearchParams('lat=91&lon=0&km=25')));
  assert.throws(() => query(new URLSearchParams('lat=0&lon=0')));
  const combined = query(new URLSearchParams('strict=1&q=debt&when=1987-02-26&where=New+York&lat=40.7&lon=-74&km=25'));
  assert.equal(combined.query.bool.filter.length, 3);
  const mentioned = query(new URLSearchParams('when=1987-02&mode=mentioned'));
  assert.equal(mentioned.query.bool.filter[0].range.mentioned.relation, 'INTERSECTS');
  const {metrics,geographic} = require('./evaluate.cjs');
  assert.equal(metrics([2,1],{1:2,2:0}).ap,0.5);
  assert.equal(metrics([1,2],{1:2,2:1}).ndcg10,1);
  assert.equal(geographic([{places:['usa'],locations:[{country:'US'},{country:'BR'}]}],gazetteer()).f1,2/3);
  console.log('Unit checks passed.');
}

async function verify() {
  unitTests();
  assert.equal((await es('/' + ALIAS + '/_count')).count, TOTAL);
  const cases = [
    [26, 'q=debt&when=1987-02-26&where=New+York&lat=40.7128&lon=-74.0060&km=25', 1],
    [26, 'q=debt&when=1987-02-27&where=New+York', 0],
    [26, 'q=debt&lat=35.68&lon=139.69&km=1', 0],
    [1, 'q=cocoa&where=Salvador&when=1987-02-22&mode=mentioned', 1],
    [1, 'q=cocoa&where=Salvador&when=1987-02-22&mode=published', 0]
  ];
  for (const [id, args, expected] of cases) {
    const request = query(new URLSearchParams('strict=1&'+args));
    request.query.bool.filter.push({ term: { id } });
    const result = await searchIndex(request);
    assert.equal(result.hits.total.value, expected, 'Reuters #' + id + ' with ' + args);
  }
  const tokens = await es('/'+ALIAS+'/_analyze','POST',{field:'body',text:'Showers continued throughout the week in <b>Bahia</b>'});
  console.log(tokens.tokens.map(t=>t.token));
  assert.deepEqual(await suggest('co'),[]);
  for (const q of ['coc','cocao']) {
    const titles = await suggest(q);
    assert.ok(titles.includes('BAHIA COCOA REVIEW'), 'Missing BAHIA COCOA REVIEW for '+q);
  }
  assert.ok((await suggest('opec oil')).length);
  assert.equal((await topPlaces()).places.length,10);
  const days = await timeline(new URLSearchParams());
  assert.equal(days.length,237);
  assert.equal(days.reduce((sum,[,count])=>sum+count,0),TOTAL);
  for (const [q,when,where] of require('./evaluate.cjs').queries.slice(0,5)) {
    const r = await searchIndex(await ranked(new URLSearchParams({q,when,where})));
    assert.equal(r.hits.hits.length,10);
    console.log(q,when,where,r.hits.hits.map(h=>h._id));
  }
  console.log('Live Elasticsearch checks passed on 21,578 articles.');
}

async function start() {
  const deadline = Date.now() + 90000;
  while (true) {
    try {
      const health = await es('/_cluster/health?wait_for_status=yellow&timeout=3s');
      if (!health.timed_out) break;
    } catch (error) {
      if (error.status && error.status !== 503) throw error;
    }
    if (Date.now() >= deadline) throw new Error('Elasticsearch did not become ready within 90 seconds');
    await delay(2000);
  }
  try {
    assert.equal((await es('/' + ALIAS + '/_count')).count, TOTAL);
  } catch (error) {
    if (error.status !== 404) throw error;
    const interrupted = process.env.ATLAS_RESUME === '1' ? await findInterruptedIndex() : null;
    await ingest(process.env.REUTERS_SOURCE, interrupted);
  }
  await verify();
  return serve();
}

async function main() {
  switch (process.argv[2]) {
    case 'index': return ingest(process.argv[3]);
    case 'serve': return serve();
    case 'test': return unitTests();
    case 'verify': return verify();
    case 'start': return start();
    default: console.log('Usage: node atlas.cjs index [SGML folder or TAR.GZ] | serve | test | verify | start');
  }
}


module.exports = {ALIAS,parseSGML,publication,sourceFiles,makeGazetteer,locate,placeKey,enrich,timeMentions,searchWindow,query,ranked,searchIndex,es,gazetteer,topPlaces,timeline,suggest,vectors};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
