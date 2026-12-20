import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import app from '../dist/server/index.js';

function fixture(){
  const db=new DatabaseSync(':memory:');
  const directory=new URL('../drizzle/',import.meta.url);
  for(const file of readdirSync(directory).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,directory),'utf8'));
  const wrap=(sql,values=[])=>({bind(...args){return wrap(sql,args)},async first(){return db.prepare(sql).get(...values)||null},async all(){return {results:db.prepare(sql).all(...values)}},async run(){return db.prepare(sql).run(...values)}});
  const objects=new Map();
  const BUCKET={
    async put(key,body,options={}){objects.set(key,{bytes:new Uint8Array(body),type:options.httpMetadata?.contentType});},
    async get(key){const item=objects.get(key);if(!item)return null;return {body:new Blob([item.bytes]).stream(),size:item.bytes.length,httpEtag:'"e"',writeHttpMetadata(headers){if(item.type)headers.set('content-type',item.type);}};},
    async delete(key){objects.delete(key);}
  };
  const env={BUCKET,DB:{prepare:wrap,async batch(stmts){for(const s of stmts)await s.run();}},ASSETS:{fetch:()=>new Response('asset')}};
  const editor={'oai-authenticated-user-email':'mikezaki174@gmail.com',origin:'https://test.local'};
  const call=(path,init={})=>app.fetch(new Request('https://test.local'+path,init),env);
  const upload=(season,bytes,type='image/webp',headers=editor)=>call('/api/library/season-icon?season='+season+'&name=Kiahk',{method:'PUT',headers:{...headers,'content-type':type},body:bytes});
  return {db,objects,call,upload,editor};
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
