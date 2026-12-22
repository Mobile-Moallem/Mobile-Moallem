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

test('a shared SEASON_ICONS bucket shows one upload on both staging and the live site',async()=>{
  const shared=memoryBucket();
  const staging=fixture(shared),live=fixture(shared);
  // An icon the live site saved on its own before the bucket was shared still shows.
  assert.deepEqual((await (await live.call('/api/library')).json()).seasonIcons,{});
  live.env.SEASON_ICONS=undefined;
  const liveOwn=(await (await live.upload('annual',png,'image/png')).json()).icon;
  live.env.SEASON_ICONS=shared;
  assert.equal((await (await live.call('/api/library')).json()).seasonIcons.annual,liveOwn);
  assert.equal((await live.call(liveOwn)).status,200);

  const icon=(await (await staging.upload('annual',png)).json()).icon;
  for(const site of [staging,live]){
    assert.equal((await (await site.call('/api/library')).json()).seasonIcons.annual,icon);
    const served=await site.call(icon);
    assert.equal(served.status,200);
    assert.equal(served.headers.get('content-type'),'image/webp');
  }
  assert.equal(staging.objects.size,0,'shared icons are not stored in a site\'s own media');
  assert.equal(shared.objects.has('season-icons/manifest.json'),true);

  // Changing it on the live site replaces the shared icon and clears the live site's own older one.
  const next=(await (await live.upload('annual',png,'image/png')).json()).icon;
  assert.equal(live.objects.size,0);
  assert.equal((await live.call(liveOwn)).status,404);
  assert.equal((await staging.call(icon)).status,404);
  assert.equal((await (await staging.call('/api/library')).json()).seasonIcons.annual,next);

  assert.equal((await live.call('/api/library/season-icon?season=annual',{method:'DELETE',headers:live.editor})).status,200);
  for(const site of [staging,live]) assert.equal((await (await site.call('/api/library')).json()).seasonIcons.annual,undefined);
  assert.deepEqual([...shared.objects.keys()],['season-icons/manifest.json']);
});

test('editors lock and unlock seasons; the library reports the choice to everyone',async()=>{
  const f=fixture();
  const lock=(body,headers=f.editor)=>f.call('/api/library/season-lock',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.deepEqual((await (await f.call('/api/library')).json()).seasonLocks,{});
  assert.equal((await lock({seasonId:'nayrouz',locked:false,name:'Nayrouz'})).status,200);
  assert.equal((await lock({seasonId:'kiahk',locked:true})).status,200);
  assert.deepEqual((await (await f.call('/api/library')).json()).seasonLocks,{nayrouz:false,kiahk:true});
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

test('season locks only apply on the live site; staging opens every season',async()=>{
  const f=fixture();
  const lock=()=>f.call('/api/library/season-lock',{method:'POST',headers:{...f.editor,'content-type':'application/json'},body:JSON.stringify({seasonId:'kiahk',locked:true})});
  assert.equal((await lock()).status,200);
  for(const site of ['staging','preview']){
    f.env.SITE_ENVIRONMENT=site;
    const library=await (await f.call('/api/library')).json();
    assert.equal(library.seasonLocking,false);assert.deepEqual(library.seasonLocks,{});
    assert.equal((await lock()).status,403);
  }
  f.env.SITE_ENVIRONMENT='production';
  const library=await (await f.call('/api/library')).json();
  assert.equal(library.seasonLocking,true);assert.equal(library.seasonLocks.kiahk,true);
});
