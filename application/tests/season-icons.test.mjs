import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import app from '../dist/server/index.js';

function memoryBucket(){
  const objects=new Map();
  return {objects,
    async put(key,body,options={}){const bytes=typeof body==='string'?new TextEncoder().encode(body):new Uint8Array(body);objects.set(key,{bytes,type:options.httpMetadata?.contentType});},
    async get(key){const item=objects.get(key);if(!item)return null;return {body:new Blob([item.bytes]).stream(),size:item.bytes.length,httpEtag:'"e"',writeHttpMetadata(headers){if(item.type)headers.set('content-type',item.type);}};},
    async delete(key){objects.delete(key);}
  };
}
function fixture(shared){
  const db=new DatabaseSync(':memory:');
  const directory=new URL('../drizzle/',import.meta.url);
  for(const file of readdirSync(directory).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,directory),'utf8'));
  const wrap=(sql,values=[])=>({bind(...args){return wrap(sql,args)},async first(){return db.prepare(sql).get(...values)||null},async all(){return {results:db.prepare(sql).all(...values)}},async run(){return db.prepare(sql).run(...values)}});
  const BUCKET=memoryBucket(),objects=BUCKET.objects;
  const env={BUCKET,...(shared?{SEASON_ICONS:shared}:{}),DB:{prepare:wrap,async batch(stmts){for(const s of stmts)await s.run();}},ASSETS:{fetch:()=>new Response('asset')}};
  const editor={'oai-authenticated-user-email':'mikezaki174@gmail.com',origin:'https://test.local'};
  const call=(path,init={})=>app.fetch(new Request('https://test.local'+path,init),env);
  const upload=(season,bytes,type='image/webp',headers=editor)=>call('/api/library/season-icon?season='+season+'&name=Kiahk',{method:'PUT',headers:{...headers,'content-type':type},body:bytes});
  return {db,objects,call,upload,editor,env};
}
const png=new Uint8Array([137,80,78,71,13,10,26,10,1,2,3]);

test('editors can upload, replace and remove a season icon that everyone can see',async()=>{
  const f=fixture();
  const first=await f.upload('kiahk',png,'image/png');
  assert.equal(first.status,200);
  const {icon}=await first.json();
  assert.match(icon,/^\/api\/media\/season-icons\/[a-f0-9-]{36}$/u);
  assert.equal((await (await f.call('/api/library')).json()).seasonIcons.kiahk,icon);
  const served=await f.call(icon);
  assert.equal(served.status,200);
  assert.equal(served.headers.get('content-type'),'image/png');
  assert.equal(served.headers.get('x-content-type-options'),'nosniff');
  assert.match(served.headers.get('cache-control'),/immutable/u);
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()),png);

  const second=(await (await f.upload('kiahk',png)).json()).icon;
  assert.notEqual(second,icon);
  assert.equal(f.objects.size,1,'the replaced icon is deleted');
  assert.equal((await f.call(icon)).status,404);

  const removed=await f.call('/api/library/season-icon?season=kiahk',{method:'DELETE',headers:f.editor});
  assert.equal(removed.status,200);
  assert.equal((await removed.json()).icon,null);
  assert.equal(f.objects.size,0);
  assert.equal((await (await f.call('/api/library')).json()).seasonIcons.kiahk,undefined);
  assert.equal((await f.call(second)).status,404);

  const log=f.db.prepare("SELECT summary FROM change_log WHERE kind='season-icon'").all().map(row=>row.summary);
  assert.deepEqual(log,['Removed the icon of the season Kiahk']);
});

test('season icon uploads are limited to editors, safe image types and small files',async()=>{
  const f=fixture();
  assert.equal((await f.upload('kiahk',png,'image/png',{origin:'https://test.local'})).status,403);
  assert.equal((await f.upload('kiahk',png,'image/png',{...f.editor,origin:'https://evil.example'})).status,403);
  assert.equal((await f.upload('kiahk',new TextEncoder().encode('<svg onload="x()"/>'),'image/svg+xml')).status,415);
  assert.equal((await f.upload('Bad Season!',png)).status,400);
  assert.equal((await f.upload('kiahk',new Uint8Array(2_000_001))).status,413);
  assert.equal((await f.upload('kiahk',new Uint8Array(0))).status,400);
  assert.equal(f.objects.size,0);
  assert.equal((await f.call('/api/media/season-icons/00000000-0000-0000-0000-000000000000')).status,404);
});

test('season changes are drafts on staging until pushed to the live site',async()=>{
  const shared=memoryBucket();
  const staging=fixture(shared),live=fixture(shared);
  staging.env.SITE_ENVIRONMENT='staging';live.env.SITE_ENVIRONMENT='production';
  const post=(site,path,body)=>site.call(path,{method:'POST',headers:{...site.editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const library=async site=>(await site.call('/api/library',{headers:site.editor})).json();
  // Icons shared before drafts existed still show on both sites.
  const legacy='season-icons/11111111-1111-1111-1111-111111111111';
  await shared.put(legacy,png,{httpMetadata:{contentType:'image/png'}});
  await shared.put('season-icons/manifest.json',JSON.stringify({annual:legacy}));
  for(const site of [staging,live]) assert.equal((await library(site)).seasonIcons.annual,'/api/media/'+legacy);

  const icon=(await (await staging.upload('kiahk',png)).json()).icon;
  assert.equal((await post(staging,'/api/library/season-lock',{seasonId:'kiahk',locked:true})).status,200);
  assert.equal((await post(staging,'/api/library/season-order',{seasonIds:['kiahk','annual']})).status,200);
  let draft=await library(staging),shown=await library(live);
  assert.equal(draft.seasonIcons.kiahk,icon);assert.equal(draft.seasonLocks.kiahk,true);assert.deepEqual(draft.seasonOrder,['kiahk','annual']);
  assert.equal(draft.seasonEditing,true);assert.equal(draft.seasonDraftChanged,true);
  assert.equal(shown.seasonIcons.kiahk,undefined,'drafts stay off the live site');assert.deepEqual(shown.seasonLocks,{});assert.deepEqual(shown.seasonOrder,[]);
  assert.equal(shown.seasonEditing,false);
  assert.equal((await staging.call(icon)).status,200);assert.equal((await live.call(icon)).status,404);

  // The live site cannot change seasons.
  assert.equal((await live.upload('kiahk',png)).status,403);
  assert.equal((await post(live,'/api/library/season-lock',{seasonId:'kiahk',locked:false})).status,403);
  assert.equal((await post(live,'/api/library/season-publish',{})).status,403);

  assert.equal((await post(staging,'/api/library/season-publish',{})).status,200);
  shown=await library(live);
  assert.equal(shown.seasonIcons.kiahk,icon);assert.equal(shown.seasonLocks.kiahk,true);assert.deepEqual(shown.seasonOrder,['kiahk','annual']);
  assert.equal(shown.seasonIcons.annual,'/api/media/'+legacy);
  assert.equal((await live.call(icon)).status,200);
  assert.equal((await library(staging)).seasonDraftChanged,false);

  // A new draft icon keeps the live one until the next push; discarding drops the draft icon.
  const next=(await (await staging.upload('kiahk',png,'image/png')).json()).icon;
  assert.equal((await library(live)).seasonIcons.kiahk,icon);
  assert.ok(shared.objects.has(icon.slice(11)),'the live icon is kept while the draft replaces it');
  assert.equal((await post(staging,'/api/library/season-publish',{action:'discard'})).status,200);
  assert.equal((await library(staging)).seasonIcons.kiahk,icon);
  assert.equal(shared.objects.has(next.slice(11)),false,'a discarded draft icon is deleted');
  // Removing it and pushing deletes the file.
  assert.equal((await staging.call('/api/library/season-icon?season=kiahk',{method:'DELETE',headers:staging.editor})).status,200);
  assert.equal((await library(live)).seasonIcons.kiahk,icon);
  assert.equal((await post(staging,'/api/library/season-publish',{})).status,200);
  assert.equal((await library(live)).seasonIcons.kiahk,undefined);
  assert.equal(shared.objects.has(icon.slice(11)),false);
});

test('editors lock and unlock seasons; the library reports the choice to everyone',async()=>{
  const f=fixture();
  const lock=(body,headers=f.editor)=>f.call('/api/library/season-lock',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.deepEqual((await (await f.call('/api/library')).json()).seasonLocks,{});
  assert.equal((await lock({seasonId:'nayrouz',locked:false,name:'Nayrouz'})).status,200);
  assert.equal((await lock({seasonId:'kiahk',locked:true})).status,200);
  assert.deepEqual((await (await f.call('/api/library')).json()).seasonLocks,{nayrouz:false,kiahk:true});
  assert.equal((await f.call('/api/library/season-order',{method:'POST',headers:{...f.editor,'content-type':'application/json'},body:JSON.stringify({seasonIds:['kiahk','kiahk']})})).status,400);
  assert.equal((await lock({seasonId:'kiahk',locked:false})).status,200);
  assert.equal((await (await f.call('/api/library')).json()).seasonLocks.kiahk,false);
  assert.equal((await lock({seasonId:'kiahk',locked:true},{origin:'https://test.local'})).status,403);
  assert.equal((await lock({seasonId:'kiahk',locked:true},{...f.editor,origin:'https://evil.example'})).status,403);
  assert.equal((await lock({seasonId:'Bad!',locked:true})).status,400);
  assert.equal((await lock({seasonId:'kiahk',locked:'yes'})).status,400);
  assert.equal((await (await f.call('/api/library')).json()).seasonLocks.kiahk,false);
  const log=f.db.prepare("SELECT target_id,summary FROM change_log WHERE kind='season-lock' ORDER BY target_id").all().map(row=>row.target_id+': '+row.summary);
  assert.deepEqual(log,['kiahk: Opened the season Kiahk to everyone','nayrouz: Opened the season Nayrouz to everyone']);
});

test('editors choose which draft changes go to the live site; the rest stay in the draft',async()=>{
  const shared=memoryBucket();
  const staging=fixture(shared),live=fixture(shared);
  staging.env.SITE_ENVIRONMENT='staging';live.env.SITE_ENVIRONMENT='production';
  const post=(site,path,body)=>site.call(path,{method:'POST',headers:{...site.editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const library=async site=>(await site.call('/api/library',{headers:site.editor})).json();
  const changes=async()=>(await (await staging.call('/api/library/season-changes',{headers:staging.editor})).json()).changes;
  assert.equal((await staging.call('/api/library/season-changes')).status,403,'only editors see the list');
  assert.deepEqual(await changes(),[]);

  const icon=(await (await staging.upload('kiahk',png)).json()).icon;
  await post(staging,'/api/library/season-lock',{seasonId:'nairouz',locked:false});
  await post(staging,'/api/library/season-lock',{seasonId:'cross',locked:true});
  await post(staging,'/api/library/season-order',{seasonIds:['kiahk','annual']});
  let list=await changes();
  assert.deepEqual(list.map(c=>c.id),['icon:kiahk','lock:cross','lock:nairouz','order']);
  assert.deepEqual(list[0],{id:'icon:kiahk',kind:'icon',seasonId:'kiahk',before:null,after:icon});
  assert.deepEqual(list[2],{id:'lock:nairouz',kind:'lock',seasonId:'nairouz',before:null,after:false});

  assert.equal((await post(staging,'/api/library/season-publish',{changes:[]})).status,400);
  assert.equal((await post(staging,'/api/library/season-publish',{changes:['lock:annual']})).status,409,'a change that is not in the draft is refused');
  const pushed=await post(staging,'/api/library/season-publish',{changes:['icon:kiahk','lock:nairouz']});
  assert.deepEqual(await pushed.json(),{published:true,pushed:2,remaining:2});
  const shown=await library(live);
  assert.equal(shown.seasonIcons.kiahk,icon);assert.deepEqual(shown.seasonLocks,{nairouz:false});assert.deepEqual(shown.seasonOrder,[]);
  const draft=await library(staging);
  assert.equal(draft.seasonLocks.cross,true);assert.deepEqual(draft.seasonOrder,['kiahk','annual']);assert.equal(draft.seasonDraftChanged,true);
  assert.deepEqual((await changes()).map(c=>c.id),['lock:cross','order']);

  // Discarding one change puts it back to the live value and keeps the other.
  assert.equal((await post(staging,'/api/library/season-publish',{action:'discard',changes:['lock:cross']})).status,200);
  assert.deepEqual((await changes()).map(c=>c.id),['order']);
  assert.equal((await library(staging)).seasonLocks.cross,undefined);
  assert.equal((await post(staging,'/api/library/season-publish',{})).status,200);
  assert.deepEqual((await library(live)).seasonOrder,['kiahk','annual']);
  assert.deepEqual(await changes(),[]);
});

test('editors rename and delete seasons in the draft; each is its own change to push, and a deleted season can be restored',async()=>{
  const shared=memoryBucket();
  const staging=fixture(shared),live=fixture(shared);
  staging.env.SITE_ENVIRONMENT='staging';live.env.SITE_ENVIRONMENT='production';
  const post=(site,path,body)=>site.call(path,{method:'POST',headers:{...site.editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const library=async site=>(await site.call('/api/library',{headers:site.editor})).json();
  const changes=async()=>(await (await staging.call('/api/library/season-changes',{headers:staging.editor})).json()).changes;

  assert.equal((await post(staging,'/api/library/season-name',{seasonId:'kiahk',name:'  The   Month of Kiahk '})).status,200);
  assert.equal((await post(staging,'/api/library/season-delete',{seasonId:'pentecost',deleted:true})).status,200);
  assert.equal((await post(staging,'/api/library/season-name',{seasonId:'kiahk',name:5})).status,400);
  assert.equal((await post(staging,'/api/library/season-delete',{seasonId:'kiahk',deleted:'yes'})).status,400);
  assert.equal((await post(live,'/api/library/season-name',{seasonId:'kiahk',name:'X'})).status,403,'the live site cannot rename');
  assert.equal((await post(live,'/api/library/season-delete',{seasonId:'kiahk',deleted:true})).status,403,'the live site cannot delete');

  const draft=await library(staging);
  assert.deepEqual(draft.seasonNames,{kiahk:'The Month of Kiahk'});assert.deepEqual(draft.seasonDeleted,{pentecost:true});
  const shown=await library(live);
  assert.deepEqual(shown.seasonNames,{});assert.deepEqual(shown.seasonDeleted,{});
  assert.deepEqual((await changes()).map(c=>c.id).sort(),['delete:pentecost','name:kiahk']);

  // Push only the new title; the deletion stays in the draft.
  assert.equal((await post(staging,'/api/library/season-publish',{changes:['name:kiahk']})).status,200);
  assert.deepEqual((await library(live)).seasonNames,{kiahk:'The Month of Kiahk'});
  assert.deepEqual((await library(live)).seasonDeleted,{});
  assert.deepEqual((await changes()).map(c=>c.id),['delete:pentecost']);
  assert.equal((await post(staging,'/api/library/season-publish',{})).status,200);
  assert.deepEqual((await library(live)).seasonDeleted,{pentecost:true});

  // Restore it and go back to the original title: both are changes again, and pushing puts the live site back.
  assert.equal((await post(staging,'/api/library/season-delete',{seasonId:'pentecost',deleted:false})).status,200);
  assert.equal((await post(staging,'/api/library/season-name',{seasonId:'kiahk',name:null})).status,200);
  const back=await changes();
  assert.deepEqual(back.map(c=>c.id).sort(),['delete:pentecost','name:kiahk']);
  assert.equal(back.find(c=>c.kind==='delete').after,false);
  assert.equal((await post(staging,'/api/library/season-publish',{})).status,200);
  const after=await library(live);
  assert.deepEqual(after.seasonNames,{});assert.deepEqual(after.seasonDeleted,{});
});

test('sections inside a season: rename and delete are drafts on staging, pushed with the season changes',async()=>{
  const f=fixture(memoryBucket());
  const editor=f.editor;
  const post=(path,body)=>f.call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const liveEnv={...f.env,SITE_ENVIRONMENT:'production'};
  const live=(path,init={})=>app.fetch(new Request('https://test.local'+path,init),liveEnv);
  assert.equal((await post('/api/library/section',{seasonId:'annual',sectionId:'vespers-psalmody',name:'Vespers'})).status,200);
  assert.equal((await post('/api/library/section',{seasonId:'annual',sectionId:'matins-11',deleted:true})).status,200);
  assert.equal((await post('/api/library/section',{seasonId:'annual',sectionId:'bad id',deleted:true})).status,400);
  let library=await (await f.call('/api/library',{headers:editor})).json();
  assert.deepEqual(library.sectionNames,{'annual/vespers-psalmody':'Vespers'});
  assert.deepEqual(library.sectionDeleted,{'annual/matins-11':true});
  assert.equal(library.seasonDraftChanged,true);
  const changes=(await (await f.call('/api/library/season-changes',{headers:editor})).json()).changes.map(c=>c.id).sort();
  assert.deepEqual(changes,['sdelete:annual/matins-11','sname:annual/vespers-psalmody']);
  assert.equal((await post('/api/library/season-publish',{changes:['sname:annual/vespers-psalmody']})).status,200);
  library=await (await live('/api/library')).json();
  assert.deepEqual(library.sectionNames,{'annual/vespers-psalmody':'Vespers'});
  assert.deepEqual(library.sectionDeleted,{},'the deletion stays in the draft until it is pushed');
  // An empty name goes back to the original title.
  await post('/api/library/section',{seasonId:'annual',sectionId:'vespers-psalmody',name:''});
  assert.deepEqual((await (await f.call('/api/library',{headers:editor})).json()).sectionNames,{});
  // The live site can't change sections.
  const refused=await live('/api/library/section',{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify({seasonId:'annual',sectionId:'matins-11',deleted:true})});
  assert.equal(refused.status,403);
});

test("Cantor's Corner: photos, renames, deletions and added cantors are drafts on staging, pushed with the season changes",async()=>{
  const f=fixture(memoryBucket());
  const editor=f.editor;
  const post=(path,body)=>f.call(path,{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify(body)});
  const liveEnv={...f.env,SITE_ENVIRONMENT:'production'};
  const live=(path,init={})=>app.fetch(new Request('https://test.local'+path,init),liveEnv);
  // A photo, keyed by the name in lower case.
  const photo=await f.call('/api/library/cantor-photo?cantor='+encodeURIComponent('Ibrahim  Ayad'),{method:'PUT',headers:{...editor,'content-type':'image/webp'},body:png});
  assert.equal(photo.status,200);
  const {photo:url}=await photo.json();
  assert.equal((await f.call(url)).status,200,'staging shows the draft photo');
  assert.equal((await live(url)).status,404,'live does not show it before the push');
  assert.equal((await post('/api/library/cantor',{cantor:'Zaher',name:'Mo3alem Zaher'})).status,200);
  assert.equal((await post('/api/library/cantor',{cantor:'Old Name',deleted:true})).status,200);
  assert.equal((await post('/api/library/cantor',{cantor:'a:b',deleted:true})).status,400);
  let library=await (await f.call('/api/library',{headers:editor})).json();
  assert.deepEqual(Object.keys(library.cantorPhotos),['ibrahim ayad']);
  assert.deepEqual(library.cantorNames,{zaher:'Mo3alem Zaher'});
  assert.deepEqual(library.cantorDeleted,{'old name':true});
  const changes=(await (await f.call('/api/library/season-changes',{headers:editor})).json()).changes.map(c=>c.id).sort();
  assert.deepEqual(changes,['cdelete:old name','cname:zaher','cphoto:ibrahim ayad']);
  assert.equal((await post('/api/library/season-publish',{changes:['cphoto:ibrahim ayad','cname:zaher']})).status,200);
  library=await (await live('/api/library')).json();
  assert.deepEqual(library.cantorNames,{zaher:'Mo3alem Zaher'});
  assert.deepEqual(library.cantorDeleted,{},'the deletion waits in the draft');
  assert.equal((await live(url)).status,200,'the pushed photo shows on live');
  // The order of the cards is a draft too.
  assert.equal((await post('/api/library/cantor',{order:['Zaher','ibrahim ayad']})).status,200);
  assert.equal((await post('/api/library/cantor',{order:['zaher','Zaher']})).status,400);
  assert.deepEqual((await (await f.call('/api/library',{headers:editor})).json()).cantorOrder,['zaher','ibrahim ayad']);
  assert.ok((await (await f.call('/api/library/season-changes',{headers:editor})).json()).changes.some(c=>c.id==='corder'));
  assert.equal((await post('/api/library/season-publish',{changes:['corder']})).status,200);
  assert.deepEqual((await (await live('/api/library')).json()).cantorOrder,['zaher','ibrahim ayad']);
  // The live site can't change cantors.
  assert.equal((await live('/api/library/cantor',{method:'POST',headers:{...editor,'content-type':'application/json'},body:JSON.stringify({cantor:'Zaher',deleted:true})})).status,403);
});
