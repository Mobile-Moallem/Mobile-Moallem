import app from '../dist/server/index.js';
import {handleAdminApi,editorGate,endSession,clearSessionCookie,defaultDeps} from './mfa.mjs';
const cache=new Map();
const decode=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const parse=s=>JSON.parse(new TextDecoder().decode(decode(s)));
function config(env){
 const issuer=env.ACCESS_TEAM_DOMAIN;
 if(typeof issuer!=='string'||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||!env.ACCESS_AUD)throw new Error('Configure ACCESS_TEAM_DOMAIN and ACCESS_AUD');
 return {issuer,audience:env.ACCESS_AUD};
}
export async function verifyAccess(token,env,fetchKeys=fetch,now=Date.now()/1000){
 const {issuer,audience}=config(env);
 if(typeof token!=='string'||token.length>16384)return null;
 try{
 const parts=token.split('.');if(parts.length!==3)return null;
 const header=parse(parts[0]),claims=parse(parts[1]);
 if(header.alg!=='RS256'||typeof header.kid!=='string'||!header.kid||header.crit)return null;
 if(claims.iss!==issuer||!Array.isArray(claims.aud)||!claims.aud.includes(audience)||claims.type!=='app')return null;
 if(!Number.isFinite(claims.exp)||claims.exp<=now||!Number.isFinite(claims.iat)||claims.iat>now+30||!Number.isFinite(claims.nbf)||claims.nbf>now+30)return null;
 if(typeof claims.email!=='string'||!claims.email.includes('@')||claims.email.length>320)return null;
 let keys=cache.get(issuer);
 if(!keys||keys.until<now||!keys.value.some(k=>k.kid===header.kid)){
  // Workers only supports redirect 'follow' or 'manual'; 'manual' plus the ok check below rejects any redirect.
  const response=await fetchKeys(issuer+'/cdn-cgi/access/certs',{redirect:'manual'});
  if(!response.ok)return null;
  const body=await response.json();if(!Array.isArray(body.keys))return null;
  keys={value:body.keys,until:now+300};cache.set(issuer,keys);
 }
 const jwk=keys.value.find(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));
 if(!jwk)return null;
 const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
 if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1])))return null;
 return claims;
 }catch{return null;}
}
function cookieToken(request){
 return (request.headers.get('cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('CF_Authorization='))?.slice('CF_Authorization='.length);
}
export async function authenticatedRequest(request,env,fetchKeys=fetch){
 const headers=new Headers(request.headers);
 for(const key of [...headers.keys()])if(key.startsWith('oai-authenticated-'))headers.delete(key);
 // JWT identity only; the old Sites account ID is deliberately never injected.
 const token=request.headers.get('cf-access-jwt-assertion')||cookieToken(request);
 let claims=null;try{claims=await verifyAccess(token,env,fetchKeys);}catch{}
 if(claims)headers.set('oai-authenticated-user-email',claims.email.toLowerCase());
 return {request:new Request(request,{headers}),claims};
}
// Is this email on the app's editor allowlist? Asks the app itself so the list lives in one place.
async function isEditorEmail(email,url,env,ctx){
 const response=await app.fetch(new Request(new URL('/api/session',url),{headers:{'oai-authenticated-user-email':email}}),env,ctx);
 try{return Boolean((await response.json()).canEdit);}catch{return false;}
}
// Security headers for the admin pages (the login and the Security settings).
const TURNSTILE='https://challenges.cloudflare.com';
const adminHeaders={
 'content-security-policy':`default-src 'self'; script-src 'self' ${TURNSTILE}; frame-src ${TURNSTILE}; connect-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
 'x-frame-options':'DENY','x-content-type-options':'nosniff','referrer-policy':'no-referrer','cache-control':'no-store',
 'permissions-policy':'publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=()',
 'cross-origin-opener-policy':'same-origin'
};
async function adminPage(request,env,url){
 // Every /admin path is the same page; it picks its view from the path. Files like /admin/admin.js pass through.
 const file=/\.[a-z0-9]+$/i.test(url.pathname);
 const response=await env.ASSETS.fetch(file?request:new Request(new URL('/admin/',url),{method:'GET'}));
 if(response.status>=300&&response.status<400)return response;
 const out=new Response(response.body,response);
 for(const [k,v] of Object.entries(adminHeaders))if(!file||k!=='content-security-policy')out.headers.set(k,v);
 if(file)out.headers.set('cache-control','no-cache');
 return out;
}
// Staging and previews are for editors only. Everyone else gets the sign-in page; only the files that
// page needs (and the sign-in paths handled above) load without a confirmed editor session.
export function editorsOnlySite(env,url){
 const name=String(env.SITE_ENVIRONMENT||'').toLowerCase();
 if(name==='staging'||name==='preview')return true;
 return url.hostname.startsWith('staging.')||url.hostname.endsWith('.workers.dev');
}
const OPEN_ON_STAGING=/^\/(?:api\/session|favicon\.ico|apple-touch-icon\.png|theme\.js|fonts\/[\w.-]+|assets\/(?:mobile-moallem-logo\.png|coptic-letters\.svg)|cdn-cgi\/.*)$/;
function editorsOnlyResponse(request,url){
 const headers={'cache-control':'no-store','x-robots-tag':'noindex, nofollow'};
 if(url.pathname==='/robots.txt')return new Response('User-agent: *\nDisallow: /\n',{headers:{...headers,'content-type':'text/plain'}});
 if(url.pathname.startsWith('/api/'))return Response.json({error:'This staging site is for editors only. Sign in at /admin.'},{status:403,headers});
 const page=request.method==='GET'&&(request.headers.get('accept')||'').includes('text/html');
 if(page)return new Response(null,{status:302,headers:{...headers,location:'/admin/'}});
 return new Response('Editors only.',{status:401,headers:{...headers,'content-type':'text/plain'}});
}
function noIndex(response){
 const out=new Response(response.body,response);
 out.headers.set('x-robots-tag','noindex, nofollow');
 return out;
}
export default {
 async fetch(request,env,ctx,deps=defaultDeps){
  const url=new URL(request.url);
  // Old ChatGPT-era links keep working by forwarding to the clean paths.
  if(url.pathname==='/signin-with-chatgpt')return Response.redirect(new URL('/signin',url).href,302);
  if(url.pathname==='/signout-with-chatgpt')return Response.redirect(new URL('/signout',url).href,302);
  if(url.pathname==='/signout'){
   try{await endSession(env,request);}catch(error){console.error('Could not end 2-step session',error);}
   return new Response(null,{status:303,headers:{location:new URL('/cdn-cgi/access/logout',url).href,'set-cookie':clearSessionCookie(),'cache-control':'no-store'}});
  }
  if(url.pathname==='/admin'||url.pathname.startsWith('/admin/'))return adminPage(request,env,url);
  if(url.pathname==='/signin'){
   try{config(env);}catch{return new Response('Team sign-in is not configured. Ask the site owner to complete the Cloudflare Access setup.',{status:503});}
   const auth=await authenticatedRequest(request,env);
   if(!auth.claims)return new Response('Team sign-in requires the Cloudflare Access policy for this path.',{status:403});
   const email=auth.claims.email.toLowerCase();
   if(!await isEditorEmail(email,url,env,ctx))return new Response(null,{status:303,headers:{location:'/admin/?denied=1','cache-control':'no-store'}});
   // Step 2: editors with a passkey, authenticator, phone or email code confirm it before editing.
   const gate=await editorGate(env,email,request);
   const location=gate.allowed?'/#/projects':gate.enrolled?'/admin/verify':'/admin/security?setup=1';
   return new Response(null,{status:303,headers:{location,'cache-control':'no-store'}});
  }
  const auth=await authenticatedRequest(request,env);
  if(url.pathname.startsWith('/api/admin/')){
   return handleAdminApi(auth.request,env,{claims:auth.claims,deps,isEditor:email=>isEditorEmail(email,url,env,ctx)});
  }
  // Editors who use 2-step sign-in only get editor rights with a confirmed 2-step session.
  const email=auth.request.headers.get('oai-authenticated-user-email');
  const restricted=editorsOnlySite(env,url);
  // Checked for API calls, and for every request on editor-only sites (live pages and files skip the lookup).
  const gate=email&&(restricted||url.pathname.startsWith('/api/'))?await editorGate(env,email,request):null;
  let forwarded=auth.request;
  if(gate&&!gate.allowed){
   const headers=new Headers(auth.request.headers);headers.delete('oai-authenticated-user-email');
   forwarded=new Request(auth.request,{headers});
  }
  if(restricted){
   if(url.pathname==='/robots.txt')return editorsOnlyResponse(request,url);
   if(!OPEN_ON_STAGING.test(url.pathname)){
    const editor=Boolean(gate?.allowed)&&await isEditorEmail(email,url,env,ctx);
    if(!editor)return editorsOnlyResponse(request,url);
   }
   return noIndex(await app.fetch(forwarded,env,ctx));
  }
  return app.fetch(forwarded,env,ctx);
 }
};
