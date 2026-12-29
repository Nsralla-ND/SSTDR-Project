'use strict';
const fs = require('node:fs/promises');
const {randomInt} = require('node:crypto');
const {es,ranked,searchIndex,placeKey,gazetteer,topPlaces,timeline,suggest} = require('./atlas.cjs');

const queries = [
  ['cocoa harvest','February 1987','Brazil'],['oil prices OPEC','last week of March 1987','Persian Gulf'],
  ['interest rates','','Tokyo'],['grain exports','April 1987',''],['','15 June 1987','London'],
  ['coffee prices','March 1987','Brazil'],['trade deficit','','United States'],['gold','1987-04','London'],
  ['wheat','1987-03','Canada'],['yen dollar','1987-03','Tokyo'],['bank debt','','New York'],
  ['sugar exports','','Cuba'],['rubber','1987-04','Malaysia'],['crude oil','','Saudi Arabia'],['inflation','1987-03','United Kingdom']
];
const variants = ['A','B','C','D'];
const write = (file,data) => fs.writeFile(file,JSON.stringify(data,null,2)+'\n');
const read = async file => JSON.parse(await fs.readFile(file,'utf8'));
const requireValid = (ok,message) => { if (!ok) throw new Error(message); };
const ratio = (a,b) => b ? a/b : 0;

function metrics(ids,judgments) {
  const grades = ids.map(id=>judgments[id]);
  const all = Object.values(judgments);
  const dcg = values => values.slice(0,10).reduce((sum,v,i)=>sum+(2**v-1)/Math.log2(i+2),0);
  let hits=0, sum=0;
  grades.forEach((grade,i)=>{if (grade>0) sum+=++hits/(i+1);});
  return {p10:grades.slice(0,10).filter(v=>v>0).length/10,
    ap:ratio(sum,all.filter(v=>v>0).length),ndcg10:ratio(dcg(grades),dcg(all.sort((a,b)=>b-a)))};
}

function geographic(docs,g) {
  let tp=0,fp=0,fn=0;
  const errors=[];
  for (const doc of docs) {
    const gold=new Set(doc.places.map(p=>g.countries.get(placeKey(p))?.country || p));
    const predicted=new Set(doc.locations.map(p=>p.country).filter(Boolean));
    const extra=[...predicted].filter(c=>!gold.has(c)), missed=[...gold].filter(c=>!predicted.has(c));
    tp+=predicted.size-extra.length;
    fp+=extra.length;
    fn+=missed.length;
    if (extra.length || missed.length) errors.push({id:doc.id,extra,missed});
  }
  return {n:docs.length,tp,fp,fn,precision:ratio(tp,tp+fp),recall:ratio(tp,tp+fn),f1:ratio(2*tp,2*tp+fp+fn),errors};
}

async function prepare(dir) {
  const count=await es('/reuters-atlas/_count');
  requireValid(count.count===21578,'Rebuild all 21,578 articles first');
  const ids=Array.from({length:21578},(_,i)=>i+1);
  for (let i=0;i<500;i++) {
    const j=randomInt(i,ids.length);
    [ids[i],ids[j]]=[ids[j],ids[i]];
  }
  const sample=(await es('/reuters-atlas/_mget','POST',{ids:ids.slice(0,500).map(String)})).docs.map(d=>d._source);
  requireValid(sample.every(Boolean),'Missing sample document');
  const records=[],articles={},runs=[];
  for (const [i,[q,when,where]] of queries.entries()) {
    const run={},pool=new Set();
    for (const v of variants) {
      const req=await ranked(new URLSearchParams({q,when,where}),v);
      const hits=(await searchIndex({...req,size:20})).hits.hits;
      run[v]=hits.map(h=>h._source.id);
      for (const {_source:d} of hits) {
        pool.add(d.id);
        articles[d.id]={title:d.title,body:d.body,published:d.published,dateline:d.dateline};
      }
    }
    runs.push(run);
    records.push({query:i+1,q,when,where,grades:Object.fromEntries([...pool].sort((a,b)=>a-b).map(id=>[id,null])),analysis:''});
    console.log('Prepared Q'+(i+1)+' / '+queries.length+' ('+pool.size+' articles to judge)');
  }
  const temporal=sample.slice(0,50).map(({id,title,body,published})=>({id,title,body,published,gold:null}));
  const evidence={sample:sample.map(d=>d.id),geo:geographic(sample,gazetteer()),runs,
    predicted:Object.fromEntries(sample.slice(0,50).map(d=>[d.id,d.mentions])),
    analyzer:await es('/reuters-atlas/_analyze','POST',{field:'body',text:'Showers continued throughout the week in <b>Bahia</b>'}),
    places:await topPlaces(),timeline:await timeline(new URLSearchParams()),
    filteredTimeline:await timeline(new URLSearchParams({q:'crude oil',where:'Persian Gulf'})),
    suggestions:await Promise.all(['co','coc','cocao','opec oil'].map(suggest))};
  await fs.mkdir(dir);
  await write(dir+'/evidence.json',evidence);
  await write(dir+'/articles.json',articles);
  await write(dir+'/judgments.json',{temporal,records});
}

async function score(dir) {
  const evidence=await read(dir+'/evidence.json');
  const {records,temporal}=await read(dir+'/judgments.json');
  requireValid(records.length===15 && temporal.length===50,'Incomplete sample');
  let found=0,correct=0,total=0;
  for (const [i,{id,gold}] of temporal.entries()) {
    requireValid(id===evidence.sample[i] && Array.isArray(gold),'Annotate article '+id);
    const predicted=[...evidence.predicted[id]];
    for (const {text,gte,lte} of gold) {
      requireValid(text && Date.parse(gte)<=Date.parse(lte),'Invalid date annotation for '+id);
      total++;
      const j=predicted.findIndex(p=>p.text===text);
      if (j<0) continue;
      found++;
      const p=predicted.splice(j,1)[0];
      if (Date.parse(gte)===Date.parse(p.gte) && Date.parse(lte)===Date.parse(p.lte)) correct++;
    }
  }
  const results=records.map(({query,q,when,where,grades,analysis},i)=>{
    const run=evidence.runs[i], pool=new Set(Object.values(run).flat());
    requireValid(query===i+1 && JSON.stringify([q,when,where])===JSON.stringify(queries[i]) &&
      Object.keys(grades).length===pool.size && [...pool].every(id=>[0,1,2].includes(grades[id])),'Finish judgments for Q'+(i+1));
    return {query,analysis,top10:run.D.slice(0,10),...Object.fromEntries(variants.map(v=>[v,metrics(run[v],grades)]))};
  });
  requireValid(results.filter(r=>r.analysis?.trim()).length>=3,'Analyze three failed queries');
  const average=(v,k)=>results.reduce((sum,r)=>sum+r[v][k],0)/results.length;
  const scores=variants.map(v=>({variant:v,precision10:average(v,'p10'),map:average(v,'ap'),ndcg10:average(v,'ndcg10')}));
  await write(dir+'/results.json',{scores,results,temporal:{total,found,correct},geo:evidence.geo});
  console.table(scores);
}
if (require.main===module) {
  const action={prepare,score}[process.argv[2]];
  if (!action) throw Error('Use prepare or score');
  action(process.argv[3] || 'evaluation').catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={metrics,geographic,queries};
