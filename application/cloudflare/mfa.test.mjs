import {test} from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../dev/storage.mjs';
import {verifyAccess} from './worker.mjs';
import worker from './worker.mjs';
import {hotp,verifyTotp,base32Encode,base32Decode,b64u,fromB64u,cbor,verifyRegistration,verifyAssertion,defaultDeps,SESSION_COOKIE} from './mfa.mjs';

const enc=new TextEncoder();
const sha=async x=>new Uint8Array(await crypto.subtle.digest('SHA-256',typeof x==='string'?enc.encode(x):x));
const cat=(...p)=>{const o=new Uint8Array(p.reduce((n,x)=>n+x.length,0));let i=0;for(const x of p){o.set(x,i);i+=x.length;}return o;};

// ---------- TOTP ----------
test('HOTP/TOTP match the RFC 6238 test values and refuse reused codes',async()=>{
 const secret=enc.encode('12345678901234567890');
 for(const [t,code] of [[59,'94287082'],[1111111109,'07081804'],[1234567890,'89005924'],[2000000000,'69279037']])assert.equal(await hotp(secret,Math.floor(t/30),8),code);
 assert.deepEqual(base32Decode(base32Encode(secret)),secret);
 const b32=base32Encode(secret),now=1_700_000_000_000,step=Math.floor(now/30000);
 const code=await hotp(secret,step);
 assert.equal(await verifyTotp(b32,code,0,now),step);
 assert.equal(await verifyTotp(b32,code,step,now),-1,'a code works once');
 assert.equal(await verifyTotp(b32,await hotp(secret,step-1),0,now),step-1,'one step of clock drift is allowed');
 assert.equal(await verifyTotp(b32,await hotp(secret,step-3),0,now),-1);
 assert.equal(await verifyTotp(b32,'12a456',0,now),-1);
});

// ---------- a software passkey (ES256), as a phone or laptop would make ----------
function cborEncode(v){
 const head=(major,n)=>n<24?[major<<5|n]:n<256?[major<<5|24,n]:n<65536?[major<<5|25,n>>8,n&255]:[major<<5|26,n>>>24,(n>>16)&255,(n>>8)&255,n&255];
 if(typeof v==='number')return new Uint8Array(v>=0?head(0,v):head(1,-1-v));
 if(typeof v==='string'){const b=enc.encode(v);return cat(new Uint8Array(head(3,b.length)),b);}
 if(v instanceof Uint8Array)return cat(new Uint8Array(head(2,v.length)),v);
 if(v instanceof Map)return cat(new Uint8Array(head(5,v.size)),...[...v].flatMap(([k,x])=>[cborEncode(k),cborEncode(x)]));
 throw new Error('unsupported');
}
function rawToDer(raw){
 const int=b=>{let i=0;while(i<b.length-1&&b[i]===0)i++;b=b.slice(i);if(b[0]&0x80)b=cat(new Uint8Array([0]),b);return cat(new Uint8Array([2,b.length]),b);};
 const body=cat(int(raw.slice(0,32)),int(raw.slice(32)));return cat(new Uint8Array([0x30,body.length]),body);
}
async function makeAuthenticator(rpId){
 const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const jwk=await crypto.subtle.exportKey('jwk',pair.publicKey);
 const credentialId=crypto.getRandomValues(new Uint8Array(32));
 let counter=0;
 return {
  id:b64u(credentialId),
  async create(challenge,origin,flags=0x45){
   const clientDataJSON=enc.encode(JSON.stringify({type:'webauthn.create',challenge,origin,crossOrigin:false}));
   const cose=new Map([[1,2],[3,-7],[-1,1],[-2,fromB64u(jwk.x)],[-3,fromB64u(jwk.y)]]);
   const authData=cat(await sha(rpId),new Uint8Array([flags,0,0,0,0]),new Uint8Array(16),new Uint8Array([0,32]),credentialId,cborEncode(cose));
   return {clientDataJSON,attestationObject:cborEncode(new Map([['fmt','none'],['attStmt',new Map()],['authData',authData]]))};
  },
  async get(challenge,origin,{flags=0x05,type='webauthn.get',rp=rpId}={}){
   counter++;
   const clientDataJSON=enc.encode(JSON.stringify({type,challenge,origin}));
   const authenticatorData=cat(await sha(rp),new Uint8Array([flags,0,0,0,counter]));
   const sig=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,cat(authenticatorData,await sha(clientDataJSON))));
   return {clientDataJSON,authenticatorData,signature:rawToDer(sig)};
  }
 };
}

test('passkey registration and sign-in verify the site, challenge, user check and signature',async()=>{
 const rpId='staging.mobilemoallem.com',origin='https://'+rpId,device=await makeAuthenticator(rpId);
 const reg=await verifyRegistration(await device.create('chal-1',origin),{challenge:'chal-1',origin,rpId});
 assert.equal(reg.credentialId,device.id);assert.equal(reg.jwk.kty,'EC');
 await assert.rejects(async()=>verifyRegistration(await device.create('chal-1',origin),{challenge:'other',origin,rpId}),/challenge/);
 await assert.rejects(async()=>verifyRegistration(await device.create('chal-1','https://evil.test'),{challenge:'chal-1',origin,rpId}),/origin/);
 await assert.rejects(async()=>verifyRegistration(await device.create('chal-1',origin,0x41),{challenge:'chal-1',origin,rpId}),/confirm/);
 const ok=await verifyAssertion(await device.get('c2',origin),{challenge:'c2',origin,rpId,jwk:reg.jwk,counter:0});
 assert.equal(ok.counter,1);
 await assert.rejects(async()=>verifyAssertion(await device.get('c3',origin),{challenge:'c3',origin,rpId,jwk:reg.jwk,counter:50}),/cloned/);
 await assert.rejects(async()=>verifyAssertion(await device.get('c4',origin,{rp:'evil.test'}),{challenge:'c4',origin,rpId,jwk:reg.jwk,counter:0}),/wrong site/);
 await assert.rejects(async()=>verifyAssertion(await device.get('c5',origin,{flags:0x01}),{challenge:'c5',origin,rpId,jwk:reg.jwk,counter:0}),/confirm/);
 await assert.rejects(async()=>verifyAssertion(await device.get('c6',origin,{type:'webauthn.create'}),{challenge:'c6',origin,rpId,jwk:reg.jwk,counter:0}),/ceremony/);
 const forged=await device.get('c7',origin);forged.signature[10]^=1;
 await assert.rejects(()=>verifyAssertion(forged,{challenge:'c7',origin,rpId,jwk:reg.jwk,counter:0}));
 assert.throws(()=>cbor(new Uint8Array([0x5f])),/not supported/);
 assert.throws(()=>cbor(new Uint8Array([0x59,0xff,0xff])),/truncated/);
});

// ---------- the full flow through the Worker ----------
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'mfa-test',alg:'RS256',use:'sig'};
const ACCESS={ACCESS_TEAM_DOMAIN:'https://mfa-test.cloudflareaccess.com',ACCESS_AUD:'mfa-aud'};
const j64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
async function accessToken(email){
 const now=Math.floor(Date.now()/1000),input=j64({alg:'RS256',kid:'mfa-test'})+'.'+j64({iss:ACCESS.ACCESS_TEAM_DOMAIN,aud:[ACCESS.ACCESS_AUD],type:'app',iat:now,nbf:now,exp:now+3600,email});
 return input+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,enc.encode(input))).toString('base64url');
}
// Load the signing keys into the Worker's cache so it never fetches over the network in tests.
await verifyAccess(await accessToken('x@example.com'),ACCESS,async()=>Response.json({keys:[jwk]}));

function harness(extraEnv={}){
 const sent=[];
 const env={...ACCESS,DB:database(':memory:',[]),BUCKET:{},ASSETS:{fetch:async r=>new Response('<!doctype html>asset '+new URL(r.url).pathname,{headers:{'content-type':'text/html'}})},
  EMAIL:{},MFA_EMAIL_FROM:'codes@mobilemoallem.com',...extraEnv};
 let clock=Date.now();
 const deps={...defaultDeps,now:()=>clock,sendEmail:async(e,to,subject,text)=>sent.push({to,text}),sendSms:async(e,to,text)=>sent.push({to,text}),verifyTurnstile:async()=>true};
 const origin='https://staging.mobilemoallem.com';
 let mfa='';
 const call=async(path,{body,token,headers={},method}={})=>{
  const h={...headers};
  const cookies=[token?'CF_Authorization='+token:'',mfa?SESSION_COOKIE+'='+mfa:''].filter(Boolean);if(cookies.length)h.cookie=cookies.join('; ');
  if(body!==undefined){h['content-type']='application/json';h.origin??=origin;}
  const response=await worker.fetch(new Request(origin+path,{method:method||(body!==undefined?'POST':'GET'),headers:h,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'}),env,{},deps);
  const set=response.headers.get('set-cookie');
  if(set?.startsWith(SESSION_COOKIE+'=')){mfa=set.slice(SESSION_COOKIE.length+1).split(';')[0];assert.match(set,/HttpOnly; Secure; SameSite=Strict/);}
  return response;
 };
 return {env,deps,sent,call,origin,tick:ms=>{clock+=ms;},get cookie(){return mfa;},set cookie(v){mfa=v;}};
}
const body=async r=>r.json();

test('editors without two-step keep working; adding an authenticator then requires it',async()=>{
 const t=harness(),token=await accessToken('mikailzaki48@gmail.com');
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:true});
 assert.equal((await t.call('/signin',{token})).headers.get('location'),'/#/projects');
 let status=await body(await t.call('/api/admin/status',{token}));
 assert.equal(status.enrolled,false);assert.equal(status.environment.name,'staging');assert.equal(status.methodsAvailable.email,true);assert.equal(status.methodsAvailable.sms,false);

 const setup=await body(await t.call('/api/admin/totp/setup',{token,body:{label:'Pixel'}}));
 assert.match(setup.uri,/^otpauth:\/\/totp\/Mobile%20Moallem%20\(staging\)/);
 const secret=base32Decode(setup.secret);
 assert.equal((await t.call('/api/admin/totp/confirm',{token,body:{challengeId:setup.challengeId,code:'000000'}})).status,400);
 const step=Math.floor(t.deps.now()/30000);
 const confirmed=await t.call('/api/admin/totp/confirm',{token,body:{challengeId:setup.challengeId,code:await hotp(secret,step)}});
 assert.equal(confirmed.status,200);
 const {recoveryCodes}=await body(confirmed);assert.equal(recoveryCodes.length,10);
 assert.ok(t.cookie,'adding the first way also confirms this device');

 // With a confirmed session: editor. Without: not an editor, and /signin asks for step 2.
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:true});
 const saved=t.cookie;t.cookie='';
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:false});
 assert.equal((await t.call('/api/projects',{token})).status,403);
 assert.equal((await t.call('/signin',{token})).headers.get('location'),'/admin/verify');
 status=await body(await t.call('/api/admin/status',{token}));
 assert.equal(status.verified,false);assert.equal(status.factors,undefined,'details stay hidden until step 2');assert.deepEqual(status.loginMethods,['totp']);
 assert.equal((await t.call('/api/admin/totp/setup',{token,body:{}})).status,403,'cannot add a way before step 2');
 t.cookie='forged-session-token';
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:false});

 // The code used at setup cannot be replayed; the next one works once.
 t.cookie='';
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'totp',code:await hotp(secret,step)}})).status,401);
 t.tick(30000);
 const next=await hotp(secret,step+1);
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'totp',code:next}})).status,200);
 assert.notEqual(t.cookie,saved);
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:true});
 t.cookie='';
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'totp',code:next}})).status,401);

 // Recovery codes work once each.
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'recovery',code:recoveryCodes[0].toLowerCase()}})).status,200);
 t.cookie='';
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'recovery',code:recoveryCodes[0]}})).status,401);

 // Signing out ends the two-step session on the server, not just in the browser.
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'recovery',code:recoveryCodes[1]}})).status,200);
 const before=t.cookie;
 const out=await t.call('/signout',{token});
 assert.equal(out.headers.get('location'),t.origin+'/cdn-cgi/access/logout');assert.match(out.headers.get('set-cookie'),/Max-Age=0/);
 t.cookie=before;
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:false});
});

test('email codes, passkeys, removal and the security log through the Worker',async()=>{
 const t=harness(),token=await accessToken('mikailzaki48@gmail.com');
 const enrolled=await body(await t.call('/api/admin/code/enroll',{token,body:{kind:'email',target:'Backup@Example.com',label:'Backup inbox'}}));
 assert.equal(enrolled.sentTo,'b•••p@example.com');
 const code=t.sent.at(-1).text.match(/\b(\d{6})\b/)[1];
 assert.equal(t.sent.at(-1).to,'backup@example.com');
 assert.equal((await t.call('/api/admin/code/enroll-confirm',{token,body:{challengeId:enrolled.challengeId,code}})).status,200);

 // Add a passkey while confirmed.
 const device=await makeAuthenticator('staging.mobilemoallem.com');
 const options=await body(await t.call('/api/admin/passkey/register-options',{token,body:{label:'iPhone'}}));
 assert.equal(options.publicKey.rp.id,'staging.mobilemoallem.com');assert.equal(options.publicKey.authenticatorSelection.userVerification,'required');
 const made=await device.create(options.publicKey.challenge,t.origin);
 const reg=await t.call('/api/admin/passkey/register',{token,body:{challengeId:options.challengeId,id:device.id,clientDataJSON:b64u(made.clientDataJSON),attestationObject:b64u(made.attestationObject)}});
 assert.equal(reg.status,200);assert.equal((await body(reg)).recoveryCodes,undefined,'only the first way makes recovery codes');

 // Sign in on a new device with the passkey.
 t.cookie='';
 const login=await body(await t.call('/api/admin/passkey/login-options',{token,body:{}}));
 assert.deepEqual(login.publicKey.allowCredentials.map(c=>c.id),[device.id]);
 const got=await device.get(login.publicKey.challenge,t.origin);
 const pass={challengeId:login.challengeId,id:device.id,clientDataJSON:b64u(got.clientDataJSON),authenticatorData:b64u(got.authenticatorData),signature:b64u(got.signature)};
 assert.equal((await t.call('/api/admin/passkey/login',{token,body:pass})).status,200);
 t.cookie='';
 assert.equal((await t.call('/api/admin/passkey/login',{token,body:pass})).status,400,'a passkey answer cannot be replayed');

 // Email code at sign-in.
 const status=await body(await t.call('/api/admin/status',{token}));
 const target=status.codeTargets[0];assert.equal(target.kind,'email');assert.equal(target.target,'b•••p@example.com');
 const sent=await body(await t.call('/api/admin/code/send',{token,body:{factorId:target.id}}));
 const loginCode=t.sent.at(-1).text.match(/\b(\d{6})\b/)[1];
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'code',challengeId:sent.challengeId,code:loginCode==='000000'?'111111':'000000'}})).status,401);
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'code',challengeId:sent.challengeId,code:loginCode}})).status,200);
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'code',challengeId:sent.challengeId,code:loginCode}})).status,400,'a sent code works once');

 // Manage: remove the email way, read the log.
 const full=await body(await t.call('/api/admin/status',{token}));
 assert.equal(full.factors.length,2);assert.equal(full.recoveryCodesLeft,10);
 assert.ok(full.events.some(e=>e.action==='verify-failed'));assert.ok(full.events.some(e=>e.action==='factor-added'));
 assert.equal((await t.call('/api/admin/factors/remove',{token,body:{id:target.id}})).status,200);
 assert.equal((await body(await t.call('/api/admin/status',{token}))).factors.length,1);

 // Sign out everywhere.
 assert.equal((await t.call('/api/admin/sessions/revoke',{token,body:{}})).status,200);
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:false});
});

test('refuses outsiders, other sites, floods and guessing',async()=>{
 const t=harness(),token=await accessToken('mikailzaki48@gmail.com');
 assert.equal((await body(await t.call('/api/admin/status'))).signedIn,false);
 assert.equal((await t.call('/api/admin/totp/setup',{body:{}})).status,401);
 const stranger=await accessToken('stranger@example.com');
 assert.equal((await body(await t.call('/api/admin/status',{token:stranger}))).editor,false);
 assert.equal((await t.call('/api/admin/totp/setup',{token:stranger,body:{}})).status,403);
 assert.equal((await t.call('/signin',{token:stranger})).headers.get('location'),'/admin/?denied=1');
 assert.equal((await t.call('/api/admin/totp/setup',{token,body:{},headers:{origin:'https://evil.test'}})).status,403);
 assert.equal((await t.call('/api/admin/code/enroll',{token,body:{kind:'sms',target:'+15551234567'}})).status,400,'texts are off until Twilio is set up');
 assert.equal((await t.call('/api/admin/code/enroll',{token,body:{kind:'email',target:'not-an-email'}})).status,400);

 for(let i=0;i<5;i++)assert.equal((await t.call('/api/admin/code/enroll',{token,body:{kind:'email',target:`a${i}@example.com`}})).status,200);
 assert.equal((await t.call('/api/admin/code/enroll',{token,body:{kind:'email',target:'z@example.com'}})).status,429,'at most 5 codes per 15 minutes');

 const setup=await body(await t.call('/api/admin/totp/setup',{token,body:{}}));
 const secret=base32Decode(setup.secret),now=Math.floor(t.deps.now()/30000);
 await t.call('/api/admin/totp/confirm',{token,body:{challengeId:setup.challengeId,code:await hotp(secret,now)}});
 t.cookie='';
 let last;
 for(let i=0;i<11;i++)last=await t.call('/api/admin/verify',{token,body:{method:'totp',code:String(100000+i)}});
 assert.equal(last.status,429,'guessing is cut off');
 t.tick(30000);
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'totp',code:await hotp(secret,now+1)}})).status,429,'even the right code waits out the lock');
 t.tick(15*60000);
 assert.equal((await t.call('/api/admin/verify',{token,body:{method:'totp',code:await hotp(secret,Math.floor(t.deps.now()/30000))}})).status,200);
});

test('REQUIRE_2FA sends editors to set up first, and the admin page gets strict headers',async()=>{
 const t=harness({REQUIRE_2FA:'true'}),token=await accessToken('mikailzaki48@gmail.com');
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:false});
 assert.equal((await t.call('/signin',{token})).headers.get('location'),'/admin/security?setup=1');
 assert.equal((await body(await t.call('/api/admin/status',{token}))).required,true);
 const page=await t.call('/admin/verify');
 assert.equal(page.status,200);assert.match(await page.text(),/asset \/admin\//);
 assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 assert.equal(page.headers.get('x-frame-options'),'DENY');assert.equal(page.headers.get('cache-control'),'no-store');
 const script=await t.call('/admin/admin.js');assert.match(await script.text(),/asset \/admin\/admin\.js/);
 // The last way can't be removed while two-step is required.
 const setup=await body(await t.call('/api/admin/totp/setup',{token,body:{}}));
 await t.call('/api/admin/totp/confirm',{token,body:{challengeId:setup.challengeId,code:await hotp(base32Decode(setup.secret),Math.floor(t.deps.now()/30000))}});
 const {factors}=await body(await t.call('/api/admin/status',{token}));
 assert.equal((await t.call('/api/admin/factors/remove',{token,body:{id:factors[0].id}})).status,400);
 assert.deepEqual(await body(await t.call('/api/session',{token})),{canEdit:true});
});

test('authenticator secrets are encrypted at rest when MFA_ENCRYPTION_KEY is set',async()=>{
 const key=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
 const t=harness({MFA_ENCRYPTION_KEY:key}),token=await accessToken('mikailzaki48@gmail.com');
 const setup=await body(await t.call('/api/admin/totp/setup',{token,body:{}}));
 await t.call('/api/admin/totp/confirm',{token,body:{challengeId:setup.challengeId,code:await hotp(base32Decode(setup.secret),Math.floor(t.deps.now()/30000))}});
 const row=t.env.DB.raw.prepare("SELECT secret FROM admin_mfa_factors WHERE kind='totp'").get();
 assert.match(row.secret,/^v1:/);assert.ok(!row.secret.includes(setup.secret));
 const recovery=t.env.DB.raw.prepare("SELECT secret FROM admin_mfa_factors WHERE kind='recovery'").all();
 assert.equal(recovery.length,10);assert.ok(recovery.every(r=>/^[a-f0-9]{64}$/.test(r.secret)),'recovery codes are stored hashed');
 const session=t.env.DB.raw.prepare('SELECT token_hash FROM admin_mfa_sessions').get();
 assert.notEqual(session.token_hash,t.cookie);assert.match(session.token_hash,/^[a-f0-9]{64}$/);
});
