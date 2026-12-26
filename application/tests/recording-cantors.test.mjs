import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import app from '../dist/server/index.js';
import '../dist/client/cantor-tags.js';

const {readCantorTag,cleanCantorName,canonicalCantor,cantorFromUrl,cantorFromFileName}=globalThis.CantorTags;
const catalog=JSON.parse(readFileSync(new URL('../dist/client/catalog/cantors.json',import.meta.url),'utf8'));

function fixture(){
  const db=new DatabaseSync(':memory:');
  const directory=new URL('../drizzle/',import.meta.url);
  for(const file of readdirSync(directory).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,directory),'utf8'));
  const wrap=(sql,values=[])=>({bind(...args){return wrap(sql,args)},async first(){return db.prepare(sql).get(...values)||null},async all(){return {results:db.prepare(sql).all(...values)}},async run(){return db.prepare(sql).run(...values)}});
  const objects=new Map();
  const BUCKET={
    async put(key,body,options={}){objects.set(key,{bytes:new Uint8Array(await new Response(body).arrayBuffer()),type:options.httpMetadata?.contentType});},
    async head(key){return objects.has(key)?{size:objects.get(key).bytes.length}:null;},
    async get(){return null;},async delete(key){objects.delete(key);}
  };
  const env={BUCKET,DB:{prepare:wrap,async batch(stmts){for(const s of stmts)await s.run();}},ASSETS:{fetch:()=>new Response('asset')}};
  const editor={'oai-authenticated-user-email':'mikezaki174@gmail.com',origin:'https://test.local'};
  const call=(path,init={})=>app.fetch(new Request('https://test.local'+path,init),env);
  const hymnId='annual/test/example';
  const save=(fields={})=>call('/api/project?hymnId='+hymnId,{method:'PUT',headers:{...editor,'content-type':'application/json'},
    body:JSON.stringify({title:'Example',season:'annual',service:'test',timings:[],copticTimings:[],hazzatTimings:[],hazzatLineTimings:[],...fields})});
  return {db,call,save,editor,hymnId};
}

test('editors can read each saved hymn\'s recording addresses for cantor suggestions',async()=>{
  const f=fixture();
  await f.save({recordingUrl:'https://media.tasbeha.org/mp3/Hymns/Annual/Ibrahim_Ayad/a.mp3',copticRecordingUrl:'https://media.tasbeha.org/mp3/c.mp3'});
  const response=await f.call('/api/cantor-sources',{headers:f.editor});
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).sources[f.hymnId],{hazzat:'https://media.tasbeha.org/mp3/Hymns/Annual/Ibrahim_Ayad/a.mp3',text:'https://media.tasbeha.org/mp3/c.mp3'});
  assert.equal((await f.call('/api/cantor-sources')).status,403,'editors only');
});

// The fill rules live in site.js; run just those functions.
const site=readFileSync(new URL('../dist/client/site.js',import.meta.url),'utf8');
const pick=(from,to)=>site.slice(site.indexOf(from),site.indexOf(to));
const ctx={globalThis:{CantorTags:globalThis.CantorTags}};
runInNewContext('const cantorKeyOf = name => String(name || "").replace(/\\s+/gu, " ").trim().toLowerCase();\nlet cantorCatalog = '+JSON.stringify(catalog)+';\n'+pick('function suggestedCantor(','async function saveHymnSetting(')+'\nthis.cantorFill=cantorFill;this.suggestedCantor=suggestedCantor;',ctx);

test('only empty cantor boxes are filled, and the Hazzat box stays blank for the same cantor',()=>{
  const plain=value=>JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(ctx.cantorFill({}, {text:'Ibrahim Ayad',hazzat:'Ibrahim Ayad'})),[{part:'text',cantor:'Ibrahim Ayad'}]);
  assert.deepEqual(plain(ctx.cantorFill({}, {hazzat:'Ibrahim Ayad'})),[{part:'hazzat',cantor:'Ibrahim Ayad'}]);
  assert.deepEqual(plain(ctx.cantorFill({cantor:'Farag Abdelmessih'}, {text:'Ibrahim Ayad',hazzat:'Ibrahim Ayad'})),[{part:'hazzat',cantor:'Ibrahim Ayad'}],'a typed Text cantor is kept');
  assert.deepEqual(plain(ctx.cantorFill({cantor:'ibrahim ayad'}, {hazzat:'Ibrahim Ayad'})),[]);
  assert.deepEqual(plain(ctx.cantorFill({hazzatCantor:'Someone'}, {hazzat:'Ibrahim Ayad'})),[]);
  assert.deepEqual(plain(ctx.cantorFill({}, {})),[]);
  const [upload]=Object.entries(catalog.recordings)[0];
  assert.equal(ctx.suggestedCantor(upload),catalog.recordings[upload].cantor);
  assert.equal(ctx.suggestedCantor('https://media.tasbeha.org/mp3/Hymns/Fasts/Jonah/Ibrahim_Ayad/01.x.mp3'),'Ibrahim Ayad');
  assert.equal(ctx.suggestedCantor('https://example.org/unknown.mp3'),'');
  assert.equal(ctx.suggestedCantor(''),'');
});

const enc=new TextEncoder();
const concat=(...parts)=>{const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let o=0;for(const p of parts){out.set(p,o);o+=p.length;}return out;};
const be32=n=>Uint8Array.of(n>>>24,n>>>16&255,n>>>8&255,n&255);
const safe32=n=>Uint8Array.of(n>>21&127,n>>14&127,n>>7&127,n&127);
const id3=(version,frames)=>{
  const body=concat(...frames.map(([id,data])=>concat(enc.encode(id),version===4?safe32(data.length):be32(data.length),Uint8Array.of(0,0),data)));
  return concat(enc.encode('ID3'),Uint8Array.of(version,0,0),safe32(body.length),body,new Uint8Array(64));
};

test('the cantor is read from the labels inside common audio files',()=>{
  // ID3v2.3 with UTF-16 artist and album artist: artist wins.
  const utf16=text=>concat(Uint8Array.of(1,0xff,0xfe),new Uint8Array(new Uint16Array([...text].map(c=>c.charCodeAt(0))).buffer));
  assert.deepEqual(readCantorTag({head:id3(3,[['TIT2',concat(Uint8Array.of(0),enc.encode('Tenen'))],['TPE2',utf16('Album Person')],['TPE1',utf16('Ibrahim Ayad')]])}),{name:'Ibrahim Ayad',from:'artist tag'});
  // ID3v2.4 UTF-8, and a TXXX "Cantor" frame beats the artist.
  const txxx=concat(Uint8Array.of(3),enc.encode('CANTOR'),Uint8Array.of(0),enc.encode('Farag Abdelmessih'));
  assert.deepEqual(readCantorTag({head:id3(4,[['TPE1',concat(Uint8Array.of(3),enc.encode('Choir'))],['TXXX',txxx]])}),{name:'Farag Abdelmessih',from:'cantor tag'});
  // ID3v1 at the end of the file.
  const v1=new Uint8Array(128);v1.set(enc.encode('TAG'));v1.set(enc.encode('Ibrahim Ayad'),33);
  assert.equal(readCantorTag({head:new Uint8Array(10),tail:concat(new Uint8Array(50),v1)}).name,'Ibrahim Ayad');
  // M4A iTunes artist.
  const text=enc.encode('Ibrahim Ayad');
  const mp4=concat(be32(24+text.length),Uint8Array.of(0xa9,0x41,0x52,0x54),be32(16+text.length),enc.encode('data'),be32(1),be32(0),text);
  assert.equal(readCantorTag({head:concat(new Uint8Array(20),mp4)}).name,'Ibrahim Ayad');
  // FLAC / Ogg comment.
  const comment=enc.encode('ARTIST=Ibrahim Ayad');
  const le=n=>Uint8Array.of(n&255,n>>8&255,n>>16&255,n>>>24);
  assert.equal(readCantorTag({head:concat(enc.encode('fLaC'),new Uint8Array(30),le(comment.length),comment)}).name,'Ibrahim Ayad');
  // Nothing useful in the tags: fall back to a known cantor in the file name.
  assert.deepEqual(readCantorTag({head:id3(3,[['TPE1',concat(Uint8Array.of(0),enc.encode('Unknown Artist'))]]),fileName:'03 Tenen - ibrahim_ayad.mp3',knownCantors:catalog.cantors}),{name:'Ibrahim Ayad',from:'file name'});
  assert.equal(readCantorTag({head:new Uint8Array(100),fileName:'track.mp3',knownCantors:catalog.cantors}),null);
});

test('cantor names are cleaned up and matched to one spelling',()=>{
  assert.equal(cleanCantorName('  Cantor   Ibrahim Ayad / Choir '),'Ibrahim Ayad');
  assert.equal(cleanCantorName("Mo'allem Farag"),'Farag');
  for(const junk of ['Unknown Artist','Various Artists','123','','  ']) assert.equal(cleanCantorName(junk),'');
  assert.equal(cleanCantorName('x'.repeat(200)).length,80);
  assert.equal(canonicalCantor('Farag Abdelmasseh',catalog.cantors),'Farag Abdelmessih');
  assert.equal(canonicalCantor('New Cantor',catalog.cantors),'New Cantor');
  assert.equal(cantorFromUrl('https://media.tasbeha.org/mp3/Hymns/Annual/Verses_of_Cymbals_and_Doxologies/Ibrahim_Ayad/Part_1/01.Adam.mp3',catalog.cantors),'Ibrahim Ayad');
  assert.equal(cantorFromUrl('https://media.tasbeha.org/mp3/Praises/Midnight_Praises_(Sunday)/Ibrahim_Ayad,_Coptic_Midnight_Praises/Part_4/x.mp3',catalog.cantors),'Ibrahim Ayad');
  assert.equal(cantorFromUrl('https://media.tasbeha.org/mp3/Ibrahim_Ayad.mp3',catalog.cantors),'','only folders name the cantor, not the file');
  assert.equal(cantorFromFileName('hymn.mp3',catalog.cantors),'');
});

test('every catalog recording is labeled, and Claude\'s labels use known spellings',()=>{
  const bySeason=JSON.parse(readFileSync(new URL('../dist/client/catalog/recordings-by-season.json',import.meta.url),'utf8'));
  const unlabeled=Object.values(bySeason).flat().filter(track=>!cantorFromUrl(track.url,catalog.cantors));
  assert.deepEqual(unlabeled,[]);
  const names=new Set(catalog.cantors.map(c=>c.name));
  for(const [url,entry] of Object.entries(catalog.recordings)){
    assert.match(url,/^\/api\/media\/recordings\/[a-f0-9-]{36}$/u);
    assert.ok(names.has(entry.cantor),entry.cantor+' should be listed in cantors');
  }
});
