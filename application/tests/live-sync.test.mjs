import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import app from '../dist/server/index.js';

function memoryBucket(){
  const objects=new Map();
  return {objects,async put(key,body,options){objects.set(key,{body:typeof body==='string'?body:await new Response(body).text(),options});},async head(key){return objects.has(key)?{key}:null;},async get(key){const o=objects.get(key);return o?{body:new Blob([o.body]).stream(),httpMetadata:o.options?.httpMetadata}:null;},async delete(key){objects.delete(key);}};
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

test('editors bring chosen parts of live-site work back to staging, and can undo it',async()=>{
  const staging=database(),live=database();
  const BUCKET=memoryBucket(),LIVE_MEDIA=memoryBucket();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET,LIVE_MEDIA,SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={})=>app.fetch(new Request('https://test.local'+path,init),env);
  const post=(path,body,headers=editor)=>call(path,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});
  await call('/api/library',{headers:editor});await app.fetch(new Request('https://test.local/api/library',{headers:editor}),{...env,DB:live.binding});
  // Live fixed the words and the Coptic recording; staging has newer Hazzat timings of its own.
  project(staging.db,'canticle',{text_content:'old',coptic_recording_key:null,hazzat_timings_json:'[5,6]',updated_at:1000});
  project(live.db,'canticle',{text_content:'fixed',coptic_recording_key:'recordings/live.mp3',coptic_recording_url:'/api/media/recordings/live.mp3',hazzat_timings_json:'[5]',updated_at:2000});
  await LIVE_MEDIA.put('recordings/live.mp3','audio',{httpMetadata:{contentType:'audio/mpeg'}});
  project(live.db,'live-made',{text_content:'new hymn',updated_at:3000});
  project(staging.db,'staging-work',{text_content:'mine',updated_at:9000});project(live.db,'staging-work',{text_content:'theirs',updated_at:10});

  const report=await (await call('/api/sync/compare',{headers:editor})).json();
  const canticle=report.differences.find(d=>d.id==='canticle');
  assert.deepEqual(canticle.areas,['English words','Hazzat timings','Coptic recording']);assert.equal(canticle.season,'annual');

  assert.equal((await post('/api/sync/bring-back',{items:[{id:'canticle',kind:'hymn',areas:['English words']}]},{'content-type':'application/json'})).status,403);
  assert.equal((await post('/api/sync/bring-back',{items:[{id:'staging-work',kind:'hymn',areas:['English words']}]})).status,409,'newer staging work is never overwritten');
  assert.equal((await post('/api/sync/bring-back',{items:[{id:'canticle',kind:'hymn',areas:['Coptic words']}]})).status,409);
  const done=await post('/api/sync/bring-back',{items:[{id:'canticle',kind:'hymn',areas:['English words','Coptic recording']},{id:'live-made',kind:'hymn',areas:['Whole hymn']}]});
  assert.equal(done.status,200);
  const {batch,items,files}=await done.json();assert.equal(items,2);assert.equal(files,1);
  const row=staging.db.prepare("SELECT * FROM hymn_projects WHERE hymn_id='canticle'").get();
  assert.equal(row.text_content,'fixed');assert.equal(row.coptic_recording_key,'recordings/live.mp3');
  assert.equal(row.hazzat_timings_json,'[5,6]','parts that were not chosen keep staging\'s version');
  assert.equal(BUCKET.objects.get('recordings/live.mp3').body,'audio');
  assert.equal(staging.db.prepare("SELECT text_content FROM hymn_projects WHERE hymn_id='live-made'").get().text_content,'new hymn');
  const after=await (await call('/api/sync/compare',{headers:editor})).json();
  assert.deepEqual(after.differences.find(d=>d.id==='canticle').areas,['Hazzat timings']);
  assert.equal(after.differences.find(d=>d.id==='canticle').state,'staging-newer');
  assert.equal(after.differences.find(d=>d.id==='live-made'),undefined);

  assert.equal((await post('/api/sync/undo',{batch})).status,200);
  assert.equal(staging.db.prepare("SELECT text_content FROM hymn_projects WHERE hymn_id='canticle'").get().text_content,'old');
  assert.equal(staging.db.prepare("SELECT 1 FROM hymn_projects WHERE hymn_id='live-made'").get(),undefined);
  assert.equal((await post('/api/sync/undo',{batch})).status,404,'a batch is undone once');
  assert.equal(live.db.prepare("SELECT text_content FROM hymn_projects WHERE hymn_id='canticle'").get().text_content,'fixed','the live site is never changed');
});

test('editors push chosen, complete staging work to the live site, and can undo it',async()=>{
  const staging=database(),live=database();
  const BUCKET=memoryBucket(),LIVE_MEDIA=memoryBucket();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET,LIVE_MEDIA,SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={})=>app.fetch(new Request('https://test.local'+path,init),env);
  const post=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  await call('/api/library',{headers:editor});await app.fetch(new Request('https://test.local/api/library',{headers:editor}),{...env,DB:live.binding});
  project(staging.db,'retimed',{coptic_timings_json:'[1,2]',coptic_recording_key:'recordings/c.mp3',text_content:'draft words',updated_at:3000});
  project(live.db,'retimed',{coptic_timings_json:'[1]',text_content:'live words',updated_at:2000});
  await BUCKET.put('recordings/c.mp3','audio');
  project(staging.db,'unfinished',{status:'draft'});

  const report=await (await call('/api/sync/compare',{headers:editor})).json();
  assert.equal(report.differences.find(d=>d.id==='unfinished').complete,false);
  assert.equal((await post('/api/sync/push',{items:[{id:'unfinished',kind:'hymn',areas:['Whole hymn']}]})).status,409,'a hymn must be complete first');
  const pushed=await post('/api/sync/push',{items:[{id:'retimed',kind:'hymn',areas:['Coptic timings','Coptic recording']}]});
  assert.equal(pushed.status,200);
  const {batch,files}=await pushed.json();assert.equal(files,1);
  const row=live.db.prepare("SELECT * FROM hymn_projects WHERE hymn_id='retimed'").get();
  assert.equal(row.coptic_timings_json,'[1,2]');assert.equal(row.coptic_recording_key,'recordings/c.mp3');
  assert.equal(row.text_content,'live words','parts that were not ticked stay as they are on the live site');
  assert.equal(LIVE_MEDIA.objects.get('recordings/c.mp3').body,'audio');
  assert.equal((await post('/api/sync/bring-back',{items:[{id:'retimed',kind:'hymn',areas:['English words']}]})).status,409,'staging is newer, so nothing comes back');
  assert.equal((await post('/api/sync/undo',{batch})).status,200);
  assert.equal(live.db.prepare("SELECT coptic_timings_json FROM hymn_projects WHERE hymn_id='retimed'").get().coptic_timings_json,'[1]');
});

test('the live site cannot be edited, but visitors can still report errors; staging answers them',async()=>{
  const staging=database(),live=database();
  const liveEnv={DB:live.binding,BUCKET:memoryBucket(),SITE_ENVIRONMENT:'production',ASSETS:{fetch:()=>new Response('asset')}};
  const stagingEnv={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(e,path,init={})=>app.fetch(new Request('https://test.local'+path,init),e);
  const json=(e,path,method,body)=>call(e,path,{method,headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  for(const [method,path,body] of [['PUT','/api/project?hymnId=annual/x/y',{}],['POST','/api/library/hymn',{}],['POST','/api/library/hymn-state',{}],['POST','/api/updates/approve',{}],['POST','/api/recording-clip?hymnId=a',{}]]){
    const response=await json(liveEnv,path,method,body);
    assert.equal(response.status,403,path);assert.match((await response.json()).error,/staging/u);
  }
  const library=await (await call(liveEnv,'/api/library',{headers:editor})).json();
  assert.equal(library.editingHere,false);assert.equal(library.liveSync,false);
  assert.equal((await (await call(stagingEnv,'/api/library',{headers:editor})).json()).editingHere,true);
  // A visitor's report on the live site shows up for editors on staging.
  project(live.db,'annual/x/y');
  const report=await call(liveEnv,'/api/error-reports',{method:'POST',headers:{'content-type':'application/json',origin:'https://test.local','oai-authenticated-user-id':'visitor-1'},body:JSON.stringify({hymnId:'annual/x/y',title:'Y',section:'english',kind:'word',position:3,excerpt:'teh',message:'A typo in verse 2.'})});
  assert.ok([200,201].includes(report.status),'visitors can still report: '+report.status);
  const seen=await (await call(stagingEnv,'/api/error-reports',{headers:editor})).json();
  assert.match(JSON.stringify(seen),/A typo in verse 2/u);
});

test('Update Log notes wait for their push, and approved updates reach the live site',async()=>{
  const staging=database(),live=database();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={},e=env)=>app.fetch(new Request('https://test.local'+path,init),e);
  const post=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  await call('/api/library',{headers:editor});await call('/api/library',{headers:editor},{...env,DB:live.binding});
  await call('/api/updates',{},{...env,DB:live.binding});await call('/api/updates');
  live.db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_at) VALUES ('old',1,4,'[\"Earlier update\"]',1)").run();
  project(staging.db,'pushed-hymn');project(live.db,'pushed-hymn');
  project(staging.db,'waiting-hymn',{text_content:'new',updated_at:5000});project(live.db,'waiting-hymn',{updated_at:1});
  const note=(id,target)=>staging.db.prepare("INSERT INTO change_log (id,kind,target_id,summary,created_at,updated_at) VALUES (?,?,?,?,1,1)").run(id,'hymn-text',target,'Changed '+target);
  note('n1','pushed-hymn');note('n2','waiting-hymn');
  const pending=await (await call('/api/updates/pending',{headers:editor})).json();
  assert.deepEqual(pending.entries.map(e=>e.id),['n1']);assert.equal(pending.waitingForPush,1);
  assert.equal(pending.nextVersion.minor,'1.0','numbered from staging alone; the live site is never read');
  const approved=await post('/api/updates/approve',{entryIds:['n1'],bump:'minor',expectedVersion:'1.0'});
  assert.equal(approved.status,200);
  const shown=await (await call('/api/updates',{},{...env,SITE_ENVIRONMENT:'production',DB:live.binding,LIVE_DB:undefined})).json();
  assert.deepEqual(shown.updates.map(u=>u.version),['1.0'],"the live site's own entry is replaced by staging's list");assert.deepEqual(shown.updates[0].notes,['Changed pushed-hymn']);
});

test("staging's Update Log is the only one: renumbered in date order and copied over the live site's",async()=>{
  const staging=database(),live=database();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={},e=env)=>app.fetch(new Request('https://test.local'+path,init),e);
  const post=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const liveEnv={...env,SITE_ENVIRONMENT:'production',DB:live.binding,LIVE_DB:undefined};
  await call('/api/updates',{},liveEnv);await call('/api/updates');
  const add=(db,id,major,minor,at)=>db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_at) VALUES (?,?,?,?,?)").run(id,major,minor,JSON.stringify(['note '+id]),at);
  // The live site has a stray November "2.0" of its own; staging's numbers are out of date order.
  add(live.db,'nov',2,0,100);
  add(staging.db,'d0',1,0,200);add(staging.db,'d1',1,2,300);add(staging.db,'d2',1,1,400);
  const history=await (await call('/api/updates/history',{headers:editor})).json();
  assert.equal(history.needsFix,true);
  assert.deepEqual(history.updates.map(u=>[u.id,u.current,u.suggested]),[['d0','1.0','1.0'],['d1','1.2','1.1'],['d2','1.1','1.2']],'only staging updates are listed');
  assert.equal((await (await call('/api/updates/pending',{headers:editor})).json()).nextVersion.minor,'1.3','the live site\'s 2.0 is not counted');
  const order=history.updates.map(u=>u.id);
  assert.equal((await post('/api/updates/renumber',{order:['d0'],majors:[]})).status,409,'a stale list is refused');
  assert.equal((await post('/api/updates/renumber',{order,majors:['d2']})).status,200);
  for(const e of [env,liveEnv]) assert.deepEqual((await (await call('/api/updates',{},e)).json()).updates.map(u=>u.version),['2.0','1.1','1.0'],'both sites show staging\'s list');
  const again=await (await call('/api/updates/history',{headers:editor})).json();
  assert.equal(again.needsFix,false);assert.equal(again.updates.at(-1).major,true,'the major jump is kept');
  assert.equal(staging.db.prepare('SELECT count(*) n FROM site_updates_backup').get().n,1,'the old numbers are kept as a backup');
  // The live site cannot add, edit, approve or renumber notes.
  const livePost=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json',origin:'https://test.local'},body:JSON.stringify(body)},liveEnv);
  for(const [path,body] of [['/api/updates/pending',{action:'add',summary:'x'}],['/api/updates/approve',{entryIds:['a'],bump:'minor'}],['/api/updates/renumber',{order:[],majors:[]}]])
    assert.equal((await livePost(path,body)).status,403,path);
});

test("a past update that only the live site has can be copied to staging once, and becomes 1.0 by date",async()=>{
  const staging=database(),live=database();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={},e=env)=>app.fetch(new Request('https://test.local'+path,init),e);
  const post=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const liveEnv={...env,SITE_ENVIRONMENT:'production',DB:live.binding,LIVE_DB:undefined};
  await call('/api/updates',{},liveEnv);await call('/api/updates');
  const add=(db,id,major,minor,at)=>db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_at) VALUES (?,?,?,?,?)").run(id,major,minor,JSON.stringify(['note '+id]),at);
  add(live.db,'nov',2,0,100);
  for(const [id,minor,at] of [['d0',0,200],['d1',1,300],['d2',2,400]]){add(staging.db,id,1,minor,at);add(live.db,id,1,minor,at);}
  const found=await (await call('/api/updates/live-only',{headers:editor})).json();
  assert.deepEqual(found.updates.map(u=>[u.id,u.version]),[['nov','2.0']]);
  assert.equal((await post('/api/updates/import-live',{ids:['d0']})).status,409,'only live-only updates');
  const r=await post('/api/updates/import-live',{ids:['nov']});
  assert.equal(r.status,200);assert.equal((await r.json()).latest,'1.3');
  for(const e of [env,liveEnv]) assert.deepEqual((await (await call('/api/updates',{},e)).json()).updates.map(u=>[u.version,u.notes[0]]),[['1.3','note d2'],['1.2','note d1'],['1.1','note d0'],['1.0','note nov']]);
  assert.deepEqual((await (await call('/api/updates/live-only',{headers:editor})).json()).updates,[]);
  assert.equal((await (await call('/api/updates/pending',{headers:editor})).json()).nextVersion.minor,'1.4');
});

test('past updates can be edited, merged and deleted on staging; numbers follow and the live site gets the list',async()=>{
  const staging=database(),live=database();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={},e=env)=>app.fetch(new Request('https://test.local'+path,init),e);
  const post=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const liveEnv={...env,SITE_ENVIRONMENT:'production',DB:live.binding,LIVE_DB:undefined};
  await call('/api/updates',{},liveEnv);await call('/api/updates');
  const add=(id,major,minor,at,notes)=>staging.db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_at) VALUES (?,?,?,?,?)").run(id,major,minor,JSON.stringify(notes),at);
  add('a',1,0,100,['First']);add('b',1,1,200,['Second','Shared']);add('c',1,2,300,['Third','Shared']);add('d',2,0,400,['Redesign']);add('e',2,1,500,['After']);
  const list=async e=>(await (await call('/api/updates',{},e)).json()).updates.map(u=>[u.version,u.notes.join('+')]);

  assert.equal((await post('/api/updates/manage',{action:'edit',ids:['a'],notes:['  ','']})).status,400,'an update keeps at least one note');
  assert.equal((await post('/api/updates/manage',{action:'edit',ids:['a'],notes:['First, reworded',' Extra ']})).status,200);
  assert.equal((await post('/api/updates/manage',{action:'merge',ids:['b']})).status,400,'merging needs two');
  assert.equal((await post('/api/updates/manage',{action:'merge',ids:['b','c']})).status,200);
  assert.deepEqual(await list(env),[['2.1','After'],['2.0','Redesign'],['1.1','Second+Shared+Third'],['1.0','First, reworded+Extra']],'merged into one, notes kept once, major kept');
  assert.equal((await post('/api/updates/manage',{action:'delete',ids:['a']})).status,200);
  for(const e of [env,liveEnv]) assert.deepEqual(await list(e),[['2.1','After'],['2.0','Redesign'],['1.0','Second+Shared+Third']]);
  assert.equal((await post('/api/updates/manage',{action:'delete',ids:['gone']})).status,409);
  assert.equal(staging.db.prepare('SELECT count(*) n FROM site_updates_backup').get().n,3,'a backup before each change');
  const livePost=await call('/api/updates/manage',{method:'POST',headers:{...editor,'content-type':'application/json',origin:'https://test.local'},body:JSON.stringify({action:'delete',ids:['d']})},liveEnv);
  assert.equal(livePost.status,403,'the live site cannot change its Update Log');
});

test('pushing a hymn in a new season takes the season and category along, and the live site shows the season to visitors',async()=>{
  const staging=database(),live=database();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={},e=env)=>app.fetch(new Request('https://test.local'+path,init),e);
  const post=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const liveEnv={...env,SITE_ENVIRONMENT:'production',DB:live.binding,LIVE_DB:undefined};
  await call('/api/library',{headers:editor});await call('/api/library',{headers:editor},liveEnv);
  const node=(id,type,name,season,category)=>staging.db.prepare("INSERT INTO library_nodes (node_id,node_type,name,season_id,category_id,owner_email,status,updated_at) VALUES (?,?,?,?,?,?,?,?)").run(id,type,name,season,category,'mikailzaki48@gmail.com',type==='hymn'?'complete':'draft',100);
  node('thomas-sunday','season','Thomas Sunday',null,null);
  node('thomas-sunday/liturgy','category','Liturgy','thomas-sunday',null);
  node('thomas-sunday/liturgy/hymn','hymn','Thomas Hymn','thomas-sunday','thomas-sunday/liturgy');
  project(staging.db,'thomas-sunday/liturgy/hymn',{season:'thomas-sunday',service:'liturgy',owner_email:'mikailzaki48@gmail.com'});
  // Only the hymn is ticked; its season and category come with it.
  const pushed=await post('/api/sync/push',{items:[{kind:'hymn',id:'thomas-sunday/liturgy/hymn',areas:['Whole hymn']}]});
  assert.equal(pushed.status,200,await pushed.clone().text());
  assert.equal((await pushed.json()).items,3);
  const shown=await (await call('/api/library',{},liveEnv)).json();
  assert.deepEqual(shown.seasons.map(s=>s.name),['Thomas Sunday']);
  assert.deepEqual(shown.categories.map(c=>c.name),['Liturgy']);
  assert.deepEqual(shown.hymns.map(h=>h.name),['Thomas Hymn']);
  // A new season with no finished hymns yet still shows on the live site (as Coming Soon! until unlocked).
  node('apostles-feast','season',"Apostles' Feast",null,null);
  assert.equal((await post('/api/sync/push',{items:[{kind:'season',id:'apostles-feast',areas:['Added to the library']}]})).status,200);
  assert.deepEqual((await (await call('/api/library',{},liveEnv)).json()).seasons.map(s=>s.name).sort(),["Apostles' Feast",'Thomas Sunday']);
});

test('a season created on staging is a change in the season checklist; pushing season changes creates it on the live site',async()=>{
  const staging=database(),live=database();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const call=(path,init={},e=env)=>app.fetch(new Request('https://test.local'+path,init),e);
  const post=(path,body)=>call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const liveEnv={...env,SITE_ENVIRONMENT:'production',DB:live.binding,LIVE_DB:undefined};
  await call('/api/library',{headers:editor});await call('/api/library',{headers:editor},liveEnv);
  const made=await (await post('/api/library/season',{name:'Thomas Sunday'})).json();
  const id=made.node.id;
  assert.equal((await (await call('/api/library',{headers:editor})).json()).seasonDraftChanged,true,'the draft bar shows');
  const changes=(await (await call('/api/library/season-changes',{headers:editor})).json()).changes;
  assert.deepEqual(changes.map(c=>[c.id,c.name]),[['add:'+id,'Thomas Sunday']]);
  // Discarding the draft keeps the new season; pushing creates it on the live site, with no hymns yet.
  assert.equal((await post('/api/library/season-publish',{action:'discard'})).status,200);
  assert.equal((await (await call('/api/library/season-changes',{headers:editor})).json()).changes.length,1);
  assert.equal((await post('/api/library/season-publish',{changes:['add:'+id]})).status,200);
  assert.deepEqual((await (await call('/api/library',{},liveEnv)).json()).seasons.map(s=>s.name),['Thomas Sunday']);
  assert.deepEqual((await (await call('/api/library/season-changes',{headers:editor})).json()).changes,[]);
  assert.equal((await (await call('/api/library',{headers:editor})).json()).seasonDraftChanged,false);
});

test('a hymn cantor saved on staging goes to the live site by itself; an added hymn waits for its push',async()=>{
  const staging=database(),live=database();
  const env={DB:staging.binding,LIVE_DB:live.binding,BUCKET:memoryBucket(),LIVE_MEDIA:memoryBucket(),SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const liveEnv={...env,DB:live.binding,LIVE_DB:undefined,SITE_ENVIRONMENT:'production'};
  const call=(path,init={},e=env)=>app.fetch(new Request('https://test.local'+path,{...init,headers:{...editor,'content-type':'application/json',...(init.headers||{})}}),e);
  await call('/api/library');await call('/api/library',{},liveEnv);
  const save=(hymnId,part,cantor)=>call('/api/library/hymn-state',{method:'POST',body:JSON.stringify({action:'cantor',hymnId,part,cantor})});
  const liveState=async()=> (await (await app.fetch(new Request('https://test.local/api/library'),liveEnv)).json()).hymnState;
  const r=await (await save('annual/vespers/tantino','text','Zaher')).json();
  assert.equal(r.liveSynced,true);
  await save('annual/vespers/tantino','hazzat','Ibrahim Ayad');
  let state=await liveState();
  assert.equal(state['annual/vespers/tantino'].cantor,'Zaher');
  assert.equal(state['annual/vespers/tantino'].hazzatCantor,'Ibrahim Ayad');
  // Clearing a cantor clears it on the live site too.
  await save('annual/vespers/tantino','text','');
  assert.equal((await liveState())['annual/vespers/tantino'].cantor,undefined);
  // A cantor saved before automatic syncing catches up the next time an editor opens staging.
  staging.db.prepare("INSERT INTO hymn_library_presentation (hymn_id,cantor,updated_at) VALUES ('annual/vespers/old',?,1)").run('Ibrahim Ayad');
  await call('/api/library');
  assert.equal((await liveState())['annual/vespers/old'].cantor,'Ibrahim Ayad');
  // A hymn the editors added that isn't on the live site yet: its cantor waits for the hymn's push.
  staging.db.prepare("INSERT INTO library_nodes (node_id,node_type,season_id,category_id,name,owner_email,status,updated_at) VALUES ('new-hymn','hymn','annual','vespers','New','mikezaki174@gmail.com','draft',1)").run();
  await save('new-hymn','text','Zaher');
  assert.equal((await liveState())['new-hymn'],undefined);
});
