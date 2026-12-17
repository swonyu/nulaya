import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseSearch, parseSearchRequest} from '../worker/http-api.mjs';
import {boundedBody} from '../worker/edge-policy.mjs';
import {searchWeb, parseSearchResponse} from '../../../apps/mobile/src/lib/api.ts';
import {SearchService} from '../../../services/search/src/search.ts';
const entryURL = new URL('../worker/index.mjs', import.meta.url);
const entry=readFileSync(entryURL,'utf8').replace("import {DurableObject} from 'cloudflare:workers';",'class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env;}}').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,(_m,_q,p)=>'from '+JSON.stringify(new URL(p,entryURL).href));
const {createWorkerModule}=await import('data:text/javascript;base64,'+Buffer.from(entry).toString('base64'));
const ORIGIN='https://nulaya-fixture.example';
function fixture() {
 const env={NULAYA_PUBLIC_ORIGIN:ORIGIN,NULAYA_CORS_ORIGINS:'https://app.example.org',NULAYA_WORKER_ENABLED:'true',NULAYA_CONTAINER_ENABLED:'false',SEARCH_PROVIDER:'disabled'};
 let provider=0,lookups=0,prepares=0;const boundary=[],calls=[];
 const {worker,NulayaSearchContainer}=createWorkerModule({providerTransport:()=>{provider++;throw Error('No provider');},merchantTransport:()=>{throw Error('No merchant');}});
 const instance=new NulayaSearchContainer({storage:{},waitUntil:()=>{}},env);
 const service=new SearchService();
 const actual=service.search.bind(service);
 service.search=(...args)=>{calls.push(args);return actual(...args);};
 instance.getRuntime=()=>({prepare:async()=>{prepares++;},search:service});
 env.NULAYA_SEARCH={getByName:()=>{lookups++;return {fetch:async request=>{boundary.push({url:request.url,method:request.method,body:request.method==='POST'?await request.clone().json().catch(()=>null):null,headers:Object.fromEntries(request.headers)});return instance.fetch(request);}};}};
 const send=(body,init={})=>worker.fetch(new Request(ORIGIN+'/v1/search',{method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.10'},body:JSON.stringify(body),...init}),env);
 return {env,worker,instance,boundary,calls,send,counts:()=>({provider,lookups,prepares})};
}
test('actual mobile POST through public edge and private DO has no query URL; legacy GET returns parity',async()=>{
 const h=fixture(),saved=globalThis.fetch,old=process.env.EXPO_PUBLIC_API_URL;process.env.EXPO_PUBLIC_API_URL=ORIGIN;
 const client=[];globalThis.fetch=async(url,init)=>{client.push({url,init});const headers=new Headers(init.headers);headers.set('cf-connecting-ip','192.0.2.10');return h.worker.fetch(new Request(url,{...init,headers}),h.env);};
 try {
  const result=await searchWeb('linen abaya','en',1,undefined,'web');assert.equal(result.query,'linen abaya');
  assert.equal(client.length,1);assert.equal(client[0].url,ORIGIN+'/v1/search');assert.equal(client[0].init.method,'POST');
  assert.deepEqual(h.boundary[0].body,{q:'linen abaya',language:'en',page:1,source:'web'});assert.equal(h.boundary[0].url,ORIGIN+'/v1/search');
  const legacy=await h.worker.fetch(new Request(ORIGIN+'/v1/search?q=linen%20abaya&language=en&page=1&source=web',{headers:{'cf-connecting-ip':'192.0.2.10'}}),h.env);
  assert.deepEqual(parseSearchResponse(await legacy.json(),'linen abaya','en',1,'web'),result);assert.equal(h.counts().provider,0);
  assert.ok(result.externalSearch.every(link=>new URL(link.url).searchParams.has('q')),'Browser handoffs deliberately retain q');
 } finally {globalThis.fetch=saved;if(old===undefined)delete process.env.EXPO_PUBLIC_API_URL;else process.env.EXPO_PUBLIC_API_URL=old;}
});
test('POST semantic parity includes catalog, defaults and bounded Tavily page',async()=>{
 for(const body of [{q:'عباية'},{q:'Aya MWT5284',source:'web',language:'en',page:1,catalog:'merchant-v1'}]) {
  const url=new URL(ORIGIN+'/v1/search');for(const[k,v]of Object.entries(body))url.searchParams.set(k,String(v));
  assert.deepEqual(await parseSearchRequest(new Request(ORIGIN+'/v1/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),'tavily'),parseSearch(url,'tavily'));
 }
 await assert.rejects(parseSearchRequest(new Request(ORIGIN+'/v1/search',{method:'POST',headers:{'content-type':'application/json'},body:'{"q":"abaya","page":2}'}),'tavily'),e=>e.code==='invalid-page');
});
for(const [body,status] of [[{},400],[{q:2},400],[{q:'x'},400],[{q:'abaya',source:'wrong'},400],[{q:'abaya',language:null},400],[{q:'abaya',page:'1'},400],[{q:'abaya',page:1.5},400],[{q:'abaya',page:6},400],[{q:'abaya',catalog:'bad'},400],[{q:'abaya',extra:true},400]])test('DO rejects malformed search before runtime '+JSON.stringify(body),async()=>{const h=fixture();assert.equal((await h.send(body)).status,status);assert.equal(h.counts().prepares,0);assert.equal(h.counts().provider,0);});
test('bad JSON/object/media/size, mixed URL and denied origin dispatch no provider',async()=>{
 for(const [body,headers,status]of [['{',{},400],['[]',{},400],['null',{},400],['{}',{'content-type':'text/plain'},415],['x'.repeat(8193),{},413],['{}',{'content-length':'9000'},413]]){
  const h=fixture();const response=await h.send({}, {body,headers:{'cf-connecting-ip':'192.0.2.10','content-type':'application/json',...headers}});assert.equal(response.status,status);assert.equal(h.counts().prepares,0);
 }
 const h=fixture();assert.equal((await h.worker.fetch(new Request(ORIGIN+'/v1/search?q=secret',{method:'POST',headers:{'cf-connecting-ip':'192.0.2.10','content-type':'application/json'},body:'{"q":"abaya"}'}),h.env)).status,400);assert.equal(h.counts().lookups,0);
 assert.equal((await h.send({q:'abaya'},{headers:{origin:'https://blocked.example','content-type':'application/json','cf-connecting-ip':'192.0.2.10'}})).status,403);
});
test('CORS supports POST Content-Type and retains credential/header filtering',async()=>{
 const h=fixture();const pre=await h.worker.fetch(new Request(ORIGIN+'/v1/search',{method:'OPTIONS',headers:{origin:'https://app.example.org','access-control-request-method':'POST','access-control-request-headers':'Content-Type'}}),h.env);
 assert.equal(pre.status,204);assert.equal(pre.headers.get('access-control-allow-methods'),'GET, POST, OPTIONS');assert.equal(pre.headers.get('access-control-allow-headers'),'Content-Type');
 await h.send({q:'abaya'},{headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.10',cookie:'fixture',authorization:'fixture','x-forwarded-for':'203.0.113.1','x-dithar-client-ip':'203.0.113.2'}});
 assert.equal(h.boundary[0].headers['x-dithar-client-ip'],'192.0.2.10');for(const k of ['cookie','authorization','x-forwarded-for'])assert.equal(h.boundary[0].headers[k],undefined);
});
test('cancelled/slow body closes stream without runtime or provider work',async()=>{
 const controller=new AbortController();let cancelled=false;const request=new Request(ORIGIN+'/v1/search',{method:'POST',duplex:'half',headers:{'content-type':'application/json','x-dithar-client-ip':'192.0.2.10'},signal:controller.signal,body:new ReadableStream({cancel(){cancelled=true;}})});
 const h=fixture();const pending=h.instance.fetch(request);controller.abort();assert.equal((await pending).status,499);assert.equal(h.counts().prepares,0);assert.equal(cancelled,true);
 let timed=false;const slow=new Request(ORIGIN+'/v1/search',{method:'POST',duplex:'half',body:new ReadableStream({cancel(){timed=true;}})});assert.equal((await boundedBody(slow,{timeoutMs:10})).error.status,408);assert.equal(timed,true);
});
test('mobile does not replay by GET on old backend refusal',async()=>{
 const old=process.env.EXPO_PUBLIC_API_URL,saved=globalThis.fetch;process.env.EXPO_PUBLIC_API_URL=ORIGIN;const calls=[];
 globalThis.fetch=async(url,init)=>{calls.push([url,init.method]);return new Response('{}',{status:405,headers:{'content-type':'application/json'}});};
 try{await assert.rejects(searchWeb('abaya','en'),/HTTP_405/);assert.deepEqual(calls,[[ORIGIN+'/v1/search','POST']]);}finally{globalThis.fetch=saved;if(old===undefined)delete process.env.EXPO_PUBLIC_API_URL;else process.env.EXPO_PUBLIC_API_URL=old;}
});
test('POST size is measured in actual streamed UTF-8 bytes, not characters or the header',async()=>{
 const valid='{"q":"عباية"}';const bytes=new TextEncoder().encode(valid);const pad=new Uint8Array(8192-bytes.length).fill(32);
 for(const [extra,status] of [[0,200],[1,413]]) {
  const h=fixture();const body=new ReadableStream({start(c){c.enqueue(bytes);c.enqueue(pad);if(extra)c.enqueue(new Uint8Array([32]));c.close();}});
  const request=new Request(ORIGIN+'/v1/search',{method:'POST',duplex:'half',headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.10'},body});
  assert.equal((await h.worker.fetch(request,h.env)).status,status);assert.equal(h.counts().provider,0);if(extra)assert.equal(h.counts().lookups,0);
 }
 const h=fixture();assert.equal((await h.send({}, {body:new Uint8Array([123,34,113,34,58,34,255,34,125])})).status,400);assert.equal(h.counts().prepares,0);
});
