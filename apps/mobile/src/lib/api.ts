import { sanitizeUrl, externalSearchLinks, cleanQuery, isSafeEntityId, sourceFreshness,
  validateProduct, projectProduct, searchSourceForUrl, isSearchScope, isCatalogMode, merchantCatalogIntent, modelCodes,
  projectCatalogCoverage, projectMerchantCatalogResult, merchantCatalogProductURL, type CatalogSearchOptions, type CatalogCoverage,
  type MerchantCatalogResult, type SearchScope, type SearchSource, type Product } from '../../../../packages/core/index.ts';
import {parsePopularityFeed, type PopularityFeed} from '../../../../packages/core/popularity.ts';
import type {ProductOfferObservation} from './product-refresh.ts';
declare const __DEV__:boolean;

export type IndexedSearchResult = {
  id:string; title:string; url:string; snippet:string; domain:string;
  engines:string[]; observedAt:string; verification:'search-result'; source:SearchSource;
};
export type WebResult = IndexedSearchResult | MerchantCatalogResult;
export type SearchResponse = {
  status:'ok'|'partial'|'unconfigured'|'unavailable'; query:string; results:WebResult[];
  nextPage:number|null; externalSearch:{provider:string;url:string}[]; warnings:string[];
  providerCooldown?:{allRequestsLimited:boolean;retryAfterSeconds?:number};
  coverage:{kind:'public-web';merchantAllowlist:false;complete:false;indexedPagesOnly:boolean;queriedLanguages:string[];queries:string[];catalog?:CatalogCoverage;
    source:SearchScope;sources:{source:SearchSource;status:'ok'|'partial'|'unconfigured'|'unavailable';queriedLanguages:string[]}[]};
};
export type InspectResponse = {
  status:'ok'|'blocked'|'unsupported'|'unavailable';sourceUrl:string;observedAt:string;products:Product[];warnings:string[];
  offerObservations?:readonly ProductOfferObservation[];
  retryAfterSeconds?:number;
};

function apiOrigin():string|null {
  const raw=process.env.EXPO_PUBLIC_API_URL;
  if(!raw)return null;
  try {
    const u=new URL(raw);
    if(u.username||u.password||u.search||u.hash||u.pathname!=='/')return null;
    if(u.protocol==='https:'&&sanitizeUrl(raw))return u.origin;
    if(typeof __DEV__!=='undefined'&&__DEV__&&u.protocol==='http:'&&['localhost','127.0.0.1','10.0.2.2'].includes(u.hostname))return u.origin;
  } catch {}
  return null;
}


export type RetryAfterWait =
  | { kind: 'known'; seconds: number }
  | { kind: 'unknown' | 'unrepresentable' };
export type ApiHttpError = Error & { retryAfter?: RetryAfterWait };
const MAX_RETRY_AFTER_SECONDS = 31_536_000;

/** Retain only a bounded duration, never an upstream response or raw header. */
function retryAfterWait(value: string | null, now = Date.now()): RetryAfterWait {
  if (!value) return { kind: 'unknown' };
  const raw = value.trim();
  let seconds: number;
  if (/^\d+$/.test(raw)) seconds = Number(raw);
  else {
    // HTTP-date has three specified forms. Reject normalized invalid calendar
    // dates instead of turning a malformed header into a promised wait.
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    let fields: string[] | null = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(raw);
    let year: number;
    if (fields) year = Number(fields[4]);
    else {
      fields = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(raw);
      if (fields) {
        const currentYear = new Date(now).getUTCFullYear();
        year = Math.floor(currentYear / 100) * 100 + Number(fields[4]);
        if (year > currentYear + 50) year -= 100;
      } else {
        const legacy = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) ([A-Z][a-z]{2}) ([ \d]\d) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(raw);
        if (!legacy) return { kind: 'unknown' };
        fields = [legacy[0], legacy[1], legacy[3].trim(), legacy[2], legacy[7], legacy[4], legacy[5], legacy[6]];
        year = Number(fields[4]);
      }
    }
    const month = months.indexOf(fields[3]);
    const day = Number(fields[2]), hours = Number(fields[5]), minutes = Number(fields[6]), secs = Number(fields[7]);
    const date = new Date(0);
    date.setUTCFullYear(year, month, day);
    date.setUTCHours(hours, minutes, secs, 0);
    if (month < 0 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day ||
      date.getUTCHours() !== hours || date.getUTCMinutes() !== minutes || date.getUTCSeconds() !== secs ||
      days[date.getUTCDay()] !== fields[1].slice(0, 3)) return { kind: 'unknown' };
    seconds = Math.max(0, Math.ceil((date.getTime() - now) / 1000));
  }
  return Number.isSafeInteger(seconds) && seconds <= MAX_RETRY_AFTER_SECONDS
    ? { kind: 'known', seconds } : { kind: 'unrepresentable' };
}

const LIMIT=2_000_000;
async function responseText(response:Response):Promise<string> {
  if(Number(response.headers.get('content-length')||0)>LIMIT)throw new Error('RESPONSE_TOO_LARGE');
  // Web supports a streaming cap. Native fallback also has the server's enforced byte cap.
  if(response.body&&typeof response.body.getReader==='function'&&typeof TextDecoder!=='undefined') {
    const reader=response.body.getReader();const decoder=new TextDecoder();let bytes=0;let body='';
    try {
      for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;
        if(bytes>LIMIT){await reader.cancel();throw new Error('RESPONSE_TOO_LARGE');}
        body+=decoder.decode(chunk.value,{stream:true});}
      return body+decoder.decode();
    } finally {reader.releaseLock();}
  }
  const body=await response.text();
  if(body.length>LIMIT)throw new Error('RESPONSE_TOO_LARGE');
  return body;
}

async function request(path:string,init:RequestInit,signal?:AbortSignal):Promise<unknown> {
  const base=apiOrigin();if(!base)throw new Error('UNCONFIGURED');
  const controller=new AbortController();const abort=()=>controller.abort();
  if(signal?.aborted)controller.abort();signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,22000);
  try {
    const headers=new Headers(init.headers);headers.set('Accept','application/json');
    if(init.body)headers.set('Content-Type','application/json');
    const response=await fetch(base+path,{...init,signal:controller.signal,headers});
    if(!response.ok) {
      const error:ApiHttpError=new Error('HTTP_'+response.status);
      if(response.status===429)error.retryAfter=retryAfterWait(response.headers.get('retry-after'));
      throw error;
    }
    if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||''))throw new Error('INVALID_RESPONSE');
    return JSON.parse(await responseText(response));
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}

const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown,max:number):string=>typeof v==='string'?v.replace(/[^\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,max):'';
const strings=(v:unknown,max=20,length=100):string[]=>Array.isArray(v)?v.slice(0,max).filter((s):s is string=>typeof s==='string').map(s=>text(s,length)):[];
const stamp=(v:unknown):v is string=>typeof v==='string'&&v.length<=40&&sourceFreshness(v)!=='unknown';
export const isProduct=validateProduct;

export function parseSearchResponse(data:unknown,query:string,language:'ar'|'en',page=1,source:SearchScope='all',options:CatalogSearchOptions={}):SearchResponse {
  if(!isSearchScope(source))throw new Error('INVALID_SOURCE');
  if(!object(options)||(options.catalog!==undefined&&!isCatalogMode(options.catalog)))throw new Error('INVALID_CATALOG_MODE');
  if(!object(data)||!Array.isArray(data.results)||!['ok','partial','unconfigured','unavailable'].includes(data.status as string))throw new Error('INVALID_RESPONSE');
  if((data.status==='unconfigured'||data.status==='unavailable')&&data.results.length)throw new Error('INVALID_RESPONSE');
  const coverage=object(data.coverage)?data.coverage:{};
  const optedIn=options.catalog==='merchant-v1';
  const intent=optedIn?merchantCatalogIntent(query,source,page):undefined;
  let catalog=optedIn&&coverage.catalog!==undefined?projectCatalogCoverage(coverage.catalog)??undefined:undefined;
  const catalogContradiction=!!catalog&&(intent
    ?catalog.status==='not-attempted'&&catalog.reason==='ineligible'
    :catalog.status!=='not-attempted'||catalog.reason!=='ineligible');
  let catalogFiltered=(optedIn&&coverage.catalog!==undefined&&!catalog)||catalogContradiction;
  let results:WebResult[]=[];const seenUrls=new Map<string,number>();const seenIds=new Set<string>();let sourceFiltered=false;
  for(const raw of data.results.slice(0,120)){
    if(!object(raw))continue;
    let result:WebResult;
    if(raw.verification==='catalog-result'){
      const projected=optedIn&&intent&&catalog?.status==='ok'?projectMerchantCatalogResult(raw):null;
      let modelMatches=false;
      if(projected&&intent){
        try{modelMatches=modelCodes(projected.title+' '+decodeURIComponent(new URL(projected.url).pathname)).includes(intent.modelCode);}catch{/* malformed paths are rejected */}
      }
      if(!projected||!modelMatches){catalogFiltered=true;continue;}
      result=projected;
    }else{
      if(object(raw.provenance)&&raw.provenance.kind==='merchant-catalog'){catalogFiltered=true;continue;}
      if(!isSafeEntityId(raw.id)||typeof raw.title!=='string'||!raw.title.trim()||typeof raw.snippet!=='string'||
        !stamp(raw.observedAt)||raw.verification!=='search-result')continue;
      const url=sanitizeUrl(raw.url);if(!url)continue;
      const actualSource=searchSourceForUrl(url);if(!actualSource)continue;
      if(source!=='all'&&source!==actualSource){sourceFiltered=true;continue;}
      result={id:raw.id,title:text(raw.title,400),url,snippet:text(raw.snippet,1000),
        domain:new URL(url).hostname.replace(/^www\./,''),engines:strings(raw.engines,8,40),observedAt:raw.observedAt,verification:'search-result',source:actualSource};
    }
    const duplicate=seenUrls.get(result.url);
    if(duplicate!==undefined){
      const previous=results[duplicate];
      // Preserve one complete catalog observation, not a mixture of both sources.
      if(result.verification==='catalog-result'&&previous.verification!=='catalog-result'&&(!seenIds.has(result.id)||result.id===previous.id)){
        seenIds.delete(previous.id);seenIds.add(result.id);results[duplicate]=result;
      }
      continue;
    }
    if(seenIds.has(result.id)||results.length===60)continue;
    seenUrls.set(result.url,results.length);seenIds.add(result.id);results.push(result);
    if(!optedIn&&results.length===60)break;
  }
  const catalogCount=results.filter(row=>row.verification==='catalog-result').length;
  if(optedIn&&((catalog&&(catalog.resultCount!==catalogCount||coverage.indexedPagesOnly!==(catalogCount===0)))||
      (!catalog&&coverage.indexedPagesOnly===false)))catalogFiltered=true;
  if(catalogFiltered){
    results=results.filter(row=>row.verification!=='catalog-result');
    catalog=optedIn&&intent&&!catalogContradiction?{version:'merchant-v1',status:'unavailable',merchantId:'aya',resultCount:0,reason:'invalid-response'}:undefined;
  }
  if(data.results.length&&!results.length)throw new Error('INVALID_RESPONSE');
  const hasIndexed=results.some(row=>row.verification==='search-result');
  const next=typeof data.nextPage==='number'&&Number.isInteger(data.nextPage)&&data.nextPage>page&&data.nextPage<=5&&hasIndexed?data.nextPage:null;
  const sources:SearchResponse['coverage']['sources']=[];
  for(const item of Array.isArray(coverage.sources)?coverage.sources.slice(0,3):[]){
    if(!object(item)||!isSearchScope(item.source)||item.source==='all'||
      (source!=='all'&&source!==item.source)||sources.some(entry=>entry.source===item.source)||
      !['ok','partial','unconfigured','unavailable'].includes(item.status as string))continue;
    sources.push({source:item.source,status:item.status as SearchResponse['status'],
      queriedLanguages:[...new Set(strings(item.queriedLanguages,2,2).filter(v=>v==='ar'||v==='en'))]});
  }
  let providerCooldown:SearchResponse['providerCooldown'];
  if(optedIn&&object(data.providerCooldown)&&typeof data.providerCooldown.allRequestsLimited==='boolean'){
    const seconds=data.providerCooldown.retryAfterSeconds;
    providerCooldown={allRequestsLimited:data.providerCooldown.allRequestsLimited,
      ...(typeof seconds==='number'&&Number.isSafeInteger(seconds)&&seconds>=0&&seconds<=MAX_RETRY_AFTER_SECONDS?{retryAfterSeconds:seconds}:{})};
  }
  const hasCatalog=results.some(row=>row.verification==='catalog-result');
  const incomplete=sourceFiltered||catalogFiltered||catalog?.status==='unavailable'||
    (catalog?.status==='not-attempted'&&catalog.reason!=='ineligible')||
    (hasCatalog&&(sources.some(item=>item.status!=='ok')||providerCooldown?.allRequestsLimited===true));
  return {status:incomplete&&data.status==='ok'?'partial':data.status as SearchResponse['status'],query:cleanQuery(query),results,nextPage:next,
    externalSearch:externalSearchLinks(query,language,source),warnings:[...strings(data.warnings),...(sourceFiltered?['source-result-filtered']:[]),...(catalogFiltered?[catalogContradiction?'catalog-coverage-invalid-response':'catalog-result-filtered']:[])],
    ...(providerCooldown?{providerCooldown}:{}),
    coverage:{kind:'public-web',merchantAllowlist:false,complete:false,indexedPagesOnly:!hasCatalog,source,sources,
      queriedLanguages:[...new Set(strings(coverage.queriedLanguages,2,2).filter(v=>v==='ar'||v==='en'))],queries:strings(coverage.queries,6,320),...(catalog?{catalog}:{})}};
}

/** Match the producer's admitted target before URL normalization can erase a
 * duplicate/encoded selector or dangerous path. A request hash is not a selector.
 */
function ayaInspectionTarget(input:unknown):{url:string;productURL:string;variantId?:string}|undefined {
  if(typeof input!=='string'||input.length>2048)return;
  try{
    const url=new URL(input);
    if(url.search&&!/^\?variant=[1-9][0-9]{0,24}$/.test(url.search))return;
    const productURL=merchantCatalogProductURL(input.split(/[?#]/,1)[0]);
    if(!productURL||!/^\/(?:(?:ar|en)\/)?products\/[A-Za-z]{1,12}[0-9]{2,12}[A-Za-z]{0,4}$/.test(new URL(productURL).pathname))return;
    const variantId=url.search?url.search.slice('?variant='.length):undefined;
    return{url:productURL+(variantId?'?variant='+variantId:''),productURL,...(variantId?{variantId}:{})};
  }catch{return;}
}

/** Scope is response metadata, never a persisted Product fact. Legacy support is
 * deliberately limited to the deployed Aya detail profile and frozen request.
 * A recognized but broken profile must not silently become a full replacement.
 */
function inspectOfferObservations(data:Record<string,unknown>,products:Product[],requestedUrl?:string):readonly ProductOfferObservation[]|undefined {
  const provenance=object(data.provenance)?data.provenance:undefined;
  const declaredPresent=!!provenance&&Object.hasOwn(provenance,'offerObservation');
  const rawProducts=Array.isArray(data.products)?data.products:[];
  const catalogProfile=provenance?.kind==='merchant-catalog-detail'||rawProducts.some(raw=>object(raw)&&(
    typeof raw.id==='string'&&raw.id.startsWith('aya-ucp-product-')||
    Array.isArray(raw.offers)&&raw.offers.some(offer=>object(offer)&&(
      typeof offer.id==='string'&&offer.id.startsWith('aya-ucp-variant-')||
      object(offer.merchant)&&offer.merchant.id==='aya.app'&&offer.verification==='merchant-feed'))));
  if(!declaredPresent&&!catalogProfile)return;
  const request=ayaInspectionTarget(requestedUrl),response=ayaInspectionTarget(data.sourceUrl);
  if(data.status!=='ok'||!provenance||!request||!response||response.url!==request.url||
    rawProducts.length!==1||products.length!==1||!validateProduct(rawProducts[0])||
    provenance.kind!=='merchant-catalog-detail'||provenance.merchantId!=='aya'||provenance.ucpVersion!=='2026-08-25'||
    provenance.operation!=='search_catalog'||provenance.marketContext!=='unspecified'||
    provenance.taxTreatment!=='unspecified'||provenance.responseStorage!=='not-cached')throw new Error('INVALID_RESPONSE');
  const raw=rawProducts[0],product=products[0],observedAt=data.observedAt;
  const productNumber=typeof provenance.productGid==='string'?/^gid:\/\/shopify\/Product\/([1-9][0-9]{0,24})$/.exec(provenance.productGid)?.[1]:undefined;
  if(!productNumber||product.id!=='aya-ucp-product-'+productNumber||product.sourceUrl!==request.productURL||
    merchantCatalogProductURL(raw.sourceUrl)!==request.productURL||!product.offers.length||
    raw.offers.length!==product.offers.length||request.variantId&&product.offers.length!==1||
    typeof observedAt!=='string'||!Number.isFinite(Date.parse(observedAt))||new Date(observedAt).toISOString()!==observedAt||
    product.observedAt!==observedAt||!Array.isArray(provenance.variants)||
    provenance.variants.length!==product.offers.length)throw new Error('INVALID_RESPONSE');
  const variants=new Map<string,Record<string,unknown>>();
  for(const variant of provenance.variants){
    if(!object(variant)||typeof variant.offerId!=='string'||variants.has(variant.offerId))throw new Error('INVALID_RESPONSE');
    variants.set(variant.offerId,variant);
  }
  for(const [index,offer] of product.offers.entries()){
    const variant=variants.get(offer.id),variantNumber=/^aya-ucp-variant-([1-9][0-9]{0,24})$/.exec(offer.id)?.[1];
    const offerTarget=ayaInspectionTarget(raw.offers[index].url);
    if(!variant||!variantNumber||request.variantId&&variantNumber!==request.variantId||
      variant.variantGid!=='gid://shopify/ProductVariant/'+variantNumber||offer.productId!==product.id||
      !offerTarget||offerTarget.url!==request.productURL+'?variant='+variantNumber||
      offer.url!==offerTarget.url||offer.merchant.id!=='aya.app'||offer.merchant.websiteUrl!=='https://www.aya.app/'||
      offer.verification!=='merchant-feed'||offer.observedAt!==observedAt||offer.sourceConfirmation!==undefined||
      typeof offer.variant.size!=='string'||!offer.variant.size.trim()||typeof offer.variant.color!=='string'||!offer.variant.color.trim()||
      variant.merchantSku!==offer.identity.merchantSku||!object(variant.price)||
      variant.price.amount!==offer.price.amountHalalas||variant.price.currency!=='SAR'||variant.price.unit!=='ISO-4217-minor'||
      offer.price.amountHalalas===null||offer.price.currency!=='SAR'||offer.price.vat!=='unknown'||
      offer.price.vatRateBps!==undefined||offer.price.validUntil!==undefined||offer.availability!=='unknown'||
      offer.shipping.amountHalalas!==null||offer.shipping.freeAboveHalalas!==undefined||offer.shipping.destination!==undefined||offer.shipping.validUntil!==undefined||
      variant.catalogAvailable!==undefined&&typeof variant.catalogAvailable!=='boolean')throw new Error('INVALID_RESPONSE');
  }
  const scope=request.variantId?'selected-variant':'product';
  if(declaredPresent){
    const declared=provenance.offerObservation;
    if(!object(declared)||declared.version!==1||declared.scope!==scope||!Array.isArray(declared.offerIds)||
      declared.offerIds.length!==product.offers.length||new Set(declared.offerIds).size!==declared.offerIds.length||
      !declared.offerIds.every(id=>typeof id==='string'&&product.offers.some(offer=>offer.id===id)))throw new Error('INVALID_RESPONSE');
    return[{product,scope,basis:'producer-declared'}];
  }
  // Full legacy snapshots keep their existing replacement semantics. The URL
  // template's separate observationScope is not evidence of offer coverage.
  return scope==='selected-variant'?[{product,scope,basis:'validated-legacy-aya-selector'}]:undefined;
}

export function parseInspectResponse(data:unknown,requestedUrl?:string):InspectResponse {
  if(!object(data)||!Array.isArray(data.products)||!['ok','blocked','unsupported','unavailable'].includes(data.status as string)||!stamp(data.observedAt))throw new Error('INVALID_RESPONSE');
  if(data.status!=='ok'&&data.products.length)throw new Error('INVALID_RESPONSE');
  const sourceUrl=sanitizeUrl(data.sourceUrl);if(!sourceUrl)throw new Error('INVALID_RESPONSE');
  if(data.status==='ok'&&searchSourceForUrl(sourceUrl)!=='web')throw new Error('INVALID_RESPONSE');
  const products=data.products.slice(0,40).map(projectProduct).filter((p):p is Product=>p!==null&&
    searchSourceForUrl(p.sourceUrl)==='web'&&p.offers.every(offer=>
      searchSourceForUrl(offer.url)==='web'&&searchSourceForUrl(offer.merchant.websiteUrl)==='web')).slice(0,20);
  if(data.products.length&&!products.length)throw new Error('INVALID_RESPONSE');
  if(data.status==='ok'&&!products.length)throw new Error('INVALID_RESPONSE');
  const offerObservations=inspectOfferObservations(data,products,requestedUrl);
  const warnings = strings(data.warnings);
  const wait = data.retryAfterSeconds;
  const hasCatalogWait = data.status === 'unavailable' && warnings.includes('catalog-detail-rate-limited') &&
    typeof wait === 'number' && Number.isSafeInteger(wait) && wait >= 0 && wait <= MAX_RETRY_AFTER_SECONDS;
  return {status:data.status as InspectResponse['status'],sourceUrl,observedAt:data.observedAt,products,warnings,
    ...(hasCatalogWait ? {retryAfterSeconds: wait} : {}),
    ...(offerObservations?{offerObservations}:{})};
}

export async function searchWeb(query:string,language:'ar'|'en',page=1,signal?:AbortSignal,source:SearchScope='all',options:CatalogSearchOptions={}):Promise<SearchResponse> {
  if(!isSearchScope(source))throw new Error('INVALID_SOURCE');
  if(!object(options)||(options.catalog!==undefined&&!isCatalogMode(options.catalog)))throw new Error('INVALID_CATALOG_MODE');
  const clean=cleanQuery(query);if(clean.length<2||!Number.isInteger(page)||page<1||page>5)throw new Error('INVALID_QUERY');
  // Freeze the explicit capability across the asynchronous request and parsing boundary.
  const requested:CatalogSearchOptions=options.catalog?{catalog:options.catalog}:{};
  // Roll out POST-capable servers first. Never retry by GET: that exposes the query and can repeat provider work.
  const data=await request('/v1/search',{method:'POST',body:JSON.stringify({q:clean,language,page,source,
    ...(requested.catalog?{catalog:requested.catalog}:{})})},signal);
  return parseSearchResponse(data,clean,language,page,source,requested);
}

export async function inspectProduct(url:string,signal?:AbortSignal):Promise<InspectResponse> {
  const clean=sanitizeUrl(url);if(!clean)throw new Error('INVALID_URL');
  if(searchSourceForUrl(clean)!=='web')return {status:'unsupported',sourceUrl:clean,observedAt:new Date().toISOString(),products:[],warnings:['social-link-only']};
  return parseInspectResponse(await request('/v1/inspect',{method:'POST',body:JSON.stringify({url:clean})},signal),clean);
}

// One validated public feed in memory; no query data or persistent cache.
let loadedPopularity: PopularityFeed | null = null;
let popularityRead = 0;
export function getLoadedPopularity(now = Date.now()): PopularityFeed | null {
  if (!loadedPopularity) return null;
  try {return parsePopularityFeed(loadedPopularity, now);} catch {return null;}
}
export async function getPopularity(signal?:AbortSignal):Promise<PopularityFeed> {
  const read = ++popularityRead;
  try {
    const feed = parsePopularityFeed(await request('/v1/popular',{referrerPolicy:'no-referrer'},signal));
    // A late or cancelled read cannot replace a newer success or failure.
    if (read === popularityRead && !signal?.aborted) loadedPopularity = parsePopularityFeed(feed);
    return feed;
  } catch (error) {
    if (read === popularityRead && !signal?.aborted) loadedPopularity = null;
    throw error;
  }
}

export function externalLinks(query:string,language:'ar'|'en',source:SearchScope='all'):{provider:string;url:string}[]{return externalSearchLinks(query,language,source);}
