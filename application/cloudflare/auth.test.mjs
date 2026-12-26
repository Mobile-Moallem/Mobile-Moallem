import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyAccess,authenticatedRequest} from './worker.mjs';
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
const env={ACCESS_TEAM_DOMAIN:'https://mobile-moallem-test.cloudflareaccess.com',ACCESS_AUD:'test-audience'};
const now=Math.floor(Date.now()/1000);
const claims={iss:env.ACCESS_TEAM_DOMAIN,aud:[env.ACCESS_AUD],type:'app',iat:now,nbf:now,exp:now+3600,email:'mikailzaki48@gmail.com'};
const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
async function sign(payload,header={alg:'RS256',kid:'test-key'}){const input=b64(header)+'.'+b64(payload);return input+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(input))).toString('base64url');}
const fetchKeys=async(url,init)=>{assert.equal(url,env.ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs');assert.ok(['follow','manual'].includes(init?.redirect),'Workers rejects other redirect modes');return Response.json({keys:[jwk]});};
test('Cloudflare identities require valid signature, issuer, audience and active human session',async()=>{
 assert.equal((await verifyAccess(await sign(claims),env,fetchKeys)).email,claims.email);
 for(const override of [{iss:'https://evil.test'},{aud:['another']},{exp:now-1},{nbf:now+300},{iat:now+300},{type:'org'},{email:null},{exp:'tomorrow'}])assert.equal(await verifyAccess(await sign({...claims,...override}),env,fetchKeys),null);
 assert.equal(await verifyAccess(await sign(claims,{alg:'none',kid:'test-key'}),env,fetchKeys),null);
 const valid=await sign(claims);const parts=valid.split('.');parts[1]=b64({...claims,email:'forged@example.com'});assert.equal(await verifyAccess(parts.join('.'),env,fetchKeys),null);
});
test('standalone adapter strips forged Sites identity, accepts verified header/cookie and fails closed',async()=>{
 const forged={'oai-authenticated-user-id':'60371ed2-84d3-452f-adf4-74c24c065784','oai-authenticated-user-email':claims.email};
 let result=await authenticatedRequest(new Request('https://example.com/api/projects',{headers:forged}),env,fetchKeys);
 assert.equal(result.request.headers.get('oai-authenticated-user-email'),null);assert.equal(result.request.headers.get('oai-authenticated-user-id'),null);
 for(const headers of [{'cf-access-jwt-assertion':await sign(claims)},{cookie:'CF_Authorization='+await sign(claims)}]){
 result=await authenticatedRequest(new Request('https://example.com/api/projects',{headers:{...forged,...headers}}),env,fetchKeys);
 assert.equal(result.request.headers.get('oai-authenticated-user-email'),claims.email);assert.equal(result.request.headers.get('oai-authenticated-user-id'),null);
 }
 result=await authenticatedRequest(new Request('https://example.com/api/projects',{headers:forged}),{},fetchKeys);assert.equal(result.claims,null);
});

test('clean /signin and /signout paths; old ChatGPT-era paths forward to them',async()=>{
 const {default:worker}=await import('./worker.mjs');
 const env={ACCESS_TEAM_DOMAIN:'https://team.cloudflareaccess.com',ACCESS_AUD:'aud'};
 const go=async path=>(await worker.fetch(new Request('https://example.com'+path,{redirect:'manual'}),env,{}));
 assert.equal((await go('/signin-with-chatgpt')).headers.get('location'),'https://example.com/signin');
 assert.equal((await go('/signout-with-chatgpt')).headers.get('location'),'https://example.com/signout');
 assert.equal((await go('/signout')).headers.get('location'),'https://example.com/cdn-cgi/access/logout');
 assert.equal((await go('/signin')).status,403); // no Access token: refused, never a session
});

test('staging is for signed-in editors only; the live site stays public',async()=>{
 const {default:worker}=await import('./worker.mjs');
 const {DatabaseSync}=await import('node:sqlite');
 const {readFileSync,readdirSync}=await import('node:fs');
 const sqlite=new DatabaseSync(':memory:');
 const migrations=new URL('../drizzle/',import.meta.url);
 for(const file of readdirSync(migrations).filter(f=>f.endsWith('.sql')).sort())sqlite.exec(readFileSync(new URL(file,migrations),'utf8'));
 const wrap=(sql,values=[])=>({bind(...args){return wrap(sql,args)},async first(){return sqlite.prepare(sql).get(...values)||null},async all(){return {results:sqlite.prepare(sql).all(...values)}},async run(){return sqlite.prepare(sql).run(...values)}});
 assert.ok(await verifyAccess(await sign(claims),env,fetchKeys)); // caches the signing key for the Worker
 const base={...env,DB:{prepare:wrap},BUCKET:{},ASSETS:{fetch:request=>new Response('asset '+new URL(request.url).pathname)}};
 const editor={cookie:'CF_Authorization='+await sign(claims)};
 const outsider={cookie:'CF_Authorization='+await sign({...claims,email:'someone@example.com'})};
 const go=(site,path,headers={})=>worker.fetch(new Request(site+path,{headers,redirect:'manual'}),{...base,SITE_ENVIRONMENT:site.includes('staging')?'staging':'production'},{});
 const staging='https://staging.mobilemoallem.com',live='https://mobilemoallem.com';
 for(const headers of [{},outsider]){
  const page=await go(staging,'/',{...headers,accept:'text/html'});
  assert.equal(page.status,302);assert.equal(page.headers.get('location'),'/admin/');
  assert.equal((await go(staging,'/catalog/index.json',headers)).status,401);
  assert.equal((await go(staging,'/api/library',headers)).status,403);
  assert.deepEqual(await (await go(staging,'/api/session',headers)).json(),{canEdit:false});
 }
 assert.equal(await (await go(staging,'/fonts/cinzel-latin.woff2')).text(),'asset /fonts/cinzel-latin.woff2');
 assert.match(await (await go(staging,'/robots.txt')).text(),/Disallow: \//);
 assert.equal((await go(staging,'/admin/')).status,200);
 const signedIn=await go(staging,'/catalog/index.json',editor);
 assert.equal(signedIn.status,200);assert.equal(signedIn.headers.get('x-robots-tag'),'noindex, nofollow');
 assert.equal((await go(staging,'/api/library',editor)).status,200);
 // Previews and workers.dev hosts are editor-only even without SITE_ENVIRONMENT.
 assert.equal((await worker.fetch(new Request('https://mm.example.workers.dev/api/library'),base,{})).status,403);
 // The live site is unchanged: anyone can read it.
 assert.equal((await go(live,'/catalog/index.json')).status,200);
 assert.equal((await go(live,'/api/library')).status,200);
});
