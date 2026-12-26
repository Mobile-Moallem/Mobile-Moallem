import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import app from '../dist/server/index.js';

function fixture(site='staging'){
  const make=()=>{const db=new DatabaseSync(':memory:');const directory=new URL('../drizzle/',import.meta.url);
    for(const file of readdirSync(directory).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,directory),'utf8'));
    const wrap=(sql,values=[])=>({bind(...args){return wrap(sql,args)},async first(){return db.prepare(sql).get(...values)||null},async all(){return {results:db.prepare(sql).all(...values)}},async run(){return db.prepare(sql).run(...values)}});
    return {raw:db,binding:{prepare:wrap,async batch(stmts){for(const s of stmts)await s.run();}}};};
  const staging=make(),live=make();
  const bucket={async get(){return null},async put(){},async delete(){}};
  const stagingEnv={DB:staging.binding,LIVE_DB:live.binding,BUCKET:bucket,SITE_ENVIRONMENT:'staging',ASSETS:{fetch:()=>new Response('asset')}};
  const liveEnv={DB:live.binding,BUCKET:bucket,SITE_ENVIRONMENT:'production',ASSETS:{fetch:()=>new Response('asset')}};
  const editor={'oai-authenticated-user-email':'mikezaki174@gmail.com',origin:'https://test.local'};
  const call=(env,path,init={})=>app.fetch(new Request('https://test.local'+path,init),env);
  return {live,staging,stagingEnv,liveEnv,editor,call};
}
const send=(f,env,body,headers={})=>f.call(env,'/api/support',{method:'POST',headers:{origin:'https://test.local','content-type':'application/json','cf-connecting-ip':'203.0.113.9',...headers},body:JSON.stringify(body)});

test('visitors send support messages from the live site; editors see them under the bell on staging and resolve them',async()=>{
  const f=fixture();
  assert.equal((await send(f,f.liveEnv,{message:'short'})).status,400);
  assert.equal((await send(f,f.liveEnv,{message:'The Kiahk page will not load on my phone.',contact:'not-an-email'})).status,400);
  assert.equal((await send(f,f.liveEnv,{name:'Mina',contact:'mina@example.com',topic:'problem',message:'The Kiahk page will not load on my phone.',page:'#/season/kiahk'})).status,201);
  // A bot that fills the hidden field is told it worked, and nothing is saved.
  assert.equal((await send(f,f.liveEnv,{message:'Buy cheap things at my site today',website:'spam.example'})).status,201);
  // Visitors can't read messages; the live site can't resolve them.
  assert.equal((await f.call(f.liveEnv,'/api/support')).status,403);
  const note=await f.call(f.stagingEnv,'/api/notifications',{headers:f.editor});
  const {items,count}=await note.json();
  assert.equal(count,1);
  assert.equal(items[0].type,'support');
  assert.equal(items[0].title,'Mina');
  const inbox=await (await f.call(f.stagingEnv,'/api/support',{headers:f.editor})).json();
  assert.equal(inbox.open.length,1);
  assert.equal(inbox.open[0].contact,'mina@example.com');
  const resolved=await f.call(f.stagingEnv,'/api/support',{method:'PATCH',headers:{...f.editor,'content-type':'application/json'},body:JSON.stringify({id:inbox.open[0].id,status:'resolved',note:'Fixed the page.'})});
  assert.equal(resolved.status,200);
  assert.equal((await (await f.call(f.stagingEnv,'/api/notifications',{headers:f.editor})).json()).count,0);
  const after=await (await f.call(f.stagingEnv,'/api/support',{headers:f.editor})).json();
  assert.equal(after.resolved[0].note,'Fixed the page.');
  // Visitors can't see the bell's list.
  assert.equal((await f.call(f.stagingEnv,'/api/notifications')).status,403);
});

test('support messages are rate limited per person',async()=>{
  const f=fixture();
  for(let i=0;i<3;i++) assert.equal((await send(f,f.liveEnv,{message:'Message number '+i+' about the site.'})).status,201);
  assert.equal((await send(f,f.liveEnv,{message:'One message too many for now.'})).status,429);
  assert.equal((await send(f,f.liveEnv,{message:'Someone else writing in.'},{'cf-connecting-ip':'198.51.100.7'})).status,201);
});

test('the bell only answers on staging',async()=>{
  const f=fixture();
  assert.equal((await f.call(f.stagingEnv,'/api/notifications',{headers:f.editor})).status,200);
  assert.equal((await f.call(f.liveEnv,'/api/notifications',{headers:f.editor})).status,404);
});

test('the reader views and the cantor are saved per hymn on staging',async()=>{
  const f=fixture();
  const post=body=>f.call(f.stagingEnv,'/api/library/hymn-state',{method:'POST',headers:{...f.editor,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post({action:'views',hymnId:'annual/vespers-psalmody/psalm-116',views:'sideways'})).status,400);
  assert.equal((await post({action:'views',hymnId:'annual/vespers-psalmody/psalm-116',views:'text'})).status,200);
  assert.equal((await post({action:'cantor',hymnId:'annual/vespers-psalmody/psalm-116',cantor:'  Ibrahim   Ayad '})).status,200);
  const state=(await (await f.call(f.stagingEnv,'/api/library',{headers:f.editor})).json()).hymnState['annual/vespers-psalmody/psalm-116'];
  assert.equal(state.views,'text');
  assert.equal(state.cantor,'Ibrahim Ayad');
  // The Hazzat recording can be sung by someone else.
  assert.equal((await post({action:'cantor',part:'hazzat',hymnId:'annual/vespers-psalmody/psalm-116',cantor:'Zaher'})).status,200);
  assert.equal((await post({action:'cantor',part:'words',hymnId:'annual/vespers-psalmody/psalm-116',cantor:'Zaher'})).status,400);
  const both=(await (await f.call(f.stagingEnv,'/api/library',{headers:f.editor})).json()).hymnState['annual/vespers-psalmody/psalm-116'];
  assert.equal(both.cantor,'Ibrahim Ayad');
  assert.equal(both.hazzatCantor,'Zaher');
  await post({action:'views',hymnId:'annual/vespers-psalmody/psalm-116',views:null});
  assert.equal((await (await f.call(f.stagingEnv,'/api/library',{headers:f.editor})).json()).hymnState['annual/vespers-psalmody/psalm-116'].views,undefined);
  const refused=await f.call(f.liveEnv,'/api/library/hymn-state',{method:'POST',headers:{...f.editor,'content-type':'application/json'},body:JSON.stringify({action:'cantor',hymnId:'annual/vespers-psalmody/psalm-116',cantor:'X'})});
  assert.equal(refused.status,403);
});
