import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import app from '../dist/server/index.js';

function memoryBucket(){
  const objects=new Map();
  return {objects,async put(key,body){objects.set(key,body);},async head(key){return objects.has(key)?{key}:null;},async get(){return null;},async delete(key){objects.delete(key);}};
}
function database(){
  const db=new DatabaseSync(':memory:');
  const directory=new URL('../drizzle/',import.meta.url);
  for(const file of readdirSync(directory).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,directory),'utf8'));
  const wrap=(sql,values=[])=>({bind(...args){return wrap(sql,args)},async first(){return db.prepare(sql).get(...values)||null},async all(){return {results:db.prepare(sql).all(...values)}},async run(){return db.prepare(sql).run(...values)}});
  return {db,binding:{prepare:wrap,async batch(stmts){for(const s of stmts)await s.run();}}};
}
const editor={'oai-authenticated-user-email':'mikezaki174@gmail.com',origin:'https://test.local'};
const project=(db,id,fields={})=>{
  const row={hymn_id:id,title:id,season:'annual',service:'vespers',owner_email:'mikezaki174@gmail.com',status:'complete',timings_json:'[]',hazzat_timings_json:'[]',updated_at:1000,...fields};
  db.prepare(`INSERT INTO hymn_projects (${Object.keys(row)}) VALUES (${Object.keys(row).map(()=>'?')})`).run(...Object.values(row));
};

test('staging lists the hymns that differ from the live site, and which side changed last',async()=>{
  const staging=database(),live=database();
  const BUCKET=memoryBucket(),LIVE_MEDIA=memoryBucket();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET,LIVE_MEDIA,SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,headers=editor,e=env)=>app.fetch(new Request('https://test.local'+path,{headers}),e);
  await call('/api/library');await call('/api/library',editor,{...env,DB:live.binding});

  project(staging.db,'same',{text_content:'Amen'});project(live.db,'same',{text_content:'Amen',updated_at:5});
  project(staging.db,'retimed',{coptic_timings_json:'[1,2]',coptic_recording_key:'recordings/a.mp3',updated_at:3000});
  project(live.db,'retimed',{coptic_timings_json:'[1]',updated_at:2000});
  await BUCKET.put('recordings/a.mp3','x');
  project(live.db,'fixed-on-live',{text_content:'new words',updated_at:9000});project(staging.db,'fixed-on-live',{text_content:'old words',updated_at:4000});
  project(staging.db,'new-on-staging');
  project(live.db,'only-live');
  staging.db.prepare("INSERT INTO hymn_library_state (hymn_id,sort_order,is_removed,updated_at) VALUES ('same',2,0,10)").run();
  live.db.prepare("INSERT INTO hymn_library_state (hymn_id,sort_order,is_removed,updated_at) VALUES ('same',2,0,99)").run();
  staging.db.prepare("INSERT INTO library_nodes (node_id,node_type,name,owner_email,status,updated_at) VALUES ('fasting','season','Fasting','mikezaki174@gmail.com','draft',10)").run();

  assert.equal((await call('/api/sync/compare',{})).status,403,'only editors can compare');
  const report=await (await call('/api/sync/compare')).json();
  assert.equal(report.available,true);
  const byId=Object.fromEntries(report.differences.map(d=>[d.id,d]));
  assert.equal(byId.same,undefined,'only the time changed, so nothing differs');
  assert.deepEqual(byId.retimed.areas,['Coptic timings','Coptic recording']);
  assert.equal(byId.retimed.state,'staging-newer');assert.equal(byId.retimed.filesToCopy,1);
  assert.equal(byId['fixed-on-live'].state,'live-newer');assert.deepEqual(byId['fixed-on-live'].areas,['English words']);
  assert.equal(byId['new-on-staging'].state,'staging-only');assert.deepEqual(byId["new-on-staging"].areas,["Whole hymn"]);
  assert.equal(byId['only-live'].state,'live-only');
  assert.equal(byId.fasting.kind,'season');assert.equal(byId.fasting.state,'staging-only');
  assert.deepEqual(report.differences.slice(0,2).map(d=>d.id),['only-live','fixed-on-live'],'live-side work is listed first');
  assert.deepEqual(report.counts,{'live-only':1,'live-newer':1,'staging-only':2,'staging-newer':1});
  assert.equal((await (await call('/api/library')).json()).liveSync,true);

  // Nothing to compare on the live site or without the live connection.
  for(const other of [{...env,SITE_ENVIRONMENT:'production'},{...env,LIVE_DB:undefined}]){
    assert.deepEqual(await (await call('/api/sync/compare',editor,other)).json(),{available:false,differences:[],counts:{}});
    assert.equal((await (await call('/api/library',editor,other)).json()).liveSync,false);
  }
});
