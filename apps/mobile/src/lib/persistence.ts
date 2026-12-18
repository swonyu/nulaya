import { cleanQuery, evaluatePriceAlert, isSafeEntityId, listedGarmentLength, projectProduct, sanitizeUrl, sourceFreshness, validateProduct,
  updateCompareIds, type Product, type Offer, type PriceWatch, type ThemePreference } from '../../../../packages/core/index.ts';
import {sanitizeMeasurements,type Measurements} from './measurements.ts';
import {bindProductOfferObservations,reconcileProductBatchWithOrigins,type ProductOfferObservation} from './product-refresh.ts';
export {sanitizeMeasurements} from './measurements.ts';
export type {Measurements} from './measurements.ts';

export type SavedLink={id:string;title:string;url:string;domain:string;savedAt:string;snippet?:string};
export type PriceTarget=PriceWatch&{createdAt:string};
export type State={version:1;language:'ar'|'en';themeMode:ThemePreference;city:string;history:string[];
  products:Record<string,Product>;favoriteIds:string[];compareIds:string[];links:SavedLink[];
  measurements:Measurements;targets:Record<string,PriceTarget>;selectedOfferIds:Record<string,string>};

export const STORAGE_KEY='dithar:state:v1';
export const MAX_PRODUCTS=400;
export const MAX_STATE_BYTES=1_500_000;
// Reserve exact validated metadata only. Old evidence retains its existing budget.
const CONFIRMATION_FIELD_BYTES=35; // ,"sourceConfirmation":"unconfirmed"
const SELECTION_FIELD_PREFIX=',"selectedOfferIds":';
// IDs allow 300 UTF-16 units: JSON may encode each lone surrogate as six bytes.
// Each entry adds two quoted IDs, a colon and a comma (except the last entry).
const MAX_SELECTION_FIELD_BYTES=SELECTION_FIELD_PREFIX.length+2+MAX_PRODUCTS*(2*300*6+6)-1;
const MAX_ENCODED_STATE_BYTES=MAX_STATE_BYTES+MAX_PRODUCTS*100*CONFIRMATION_FIELD_BYTES+MAX_SELECTION_FIELD_BYTES;
export const CITIES=['Riyadh','Jeddah','Dammam','Makkah','Madinah','Other'] as const;
export function dictionary<T>():Record<string,T>{return Object.create(null) as Record<string,T>;}
export function initialState():State{return{version:1,language:'ar',themeMode:'system',city:'Riyadh',history:[],products:dictionary(),favoriteIds:[],compareIds:[],links:[],measurements:{lengthCm:'',chestCm:'',shoulderCm:'',sleeveCm:''},targets:dictionary(),selectedOfferIds:dictionary()};}
export function utf8Bytes(value:string):number{let size=0;for(const character of value){const point=character.codePointAt(0)!;size+=point<=0x7f?1:point<=0x7ff?2:point<=0xffff?3:4;}return size;}
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const cleanText=(v:unknown,max:number)=>typeof v==='string'?v.replace(/[^\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,max):'';
const timestamp=(v:unknown):v is string=>typeof v==='string'&&v.length<=40&&sourceFreshness(v)!=='unknown';
const ids=(v:unknown,max:number)=>Array.isArray(v)?Array.from(new Set(v.filter(isSafeEntityId))).slice(0,max):[];
function confirmationBytes(products:readonly Product[]):number{
  let count=0;for(const product of products)for(const offer of product.offers)if(offer.sourceConfirmation==='unconfirmed')count++;
  return count*CONFIRMATION_FIELD_BYTES;
}
// This exact marker can never be a merchant offer ID. A future refresh cannot
// turn an unknowable legacy choice into a selection without a shopper action.
const AMBIGUOUS_LEGACY_CHOICE = '\u0000ambiguous-legacy-choice';
function isStoredSelection(value:unknown):value is string {
  return value === AMBIGUOUS_LEGACY_CHOICE || isSafeEntityId(value);
}

type RecoveredLegacyOffers = {product:Product; renamed:Map<string,string[]>; firstId:string};
function recoverLegacyOffers(raw:unknown, reservedIds:unknown[] = []):RecoveredLegacyOffers|null {
  if (!record(raw) || !Array.isArray(raw.offers) || raw.offers.length > 100) return null;
  const offers = raw.offers;
  const used = new Set<string>();
  const renamed = new Map<string,string[]>();
  for (const offer of offers) {
    if (!record(offer) || !isSafeEntityId(offer.id)) return null;
    if (used.has(offer.id)) renamed.set(offer.id, []);
    used.add(offer.id);
  }
  if (!renamed.size) return null;
  // A missing saved selection or target must never become an invented option.
  for (const id of reservedIds) if (isSafeEntityId(id)) used.add(id);
  let next = 1;
  const repaired = offers.map(offer => {
    const group = renamed.get(offer.id);
    if (!group) return offer;
    let id: string;
    do { id = 'legacy-option-' + next++; } while (used.has(id));
    used.add(id);
    group.push(id);
    return {...offer, id};
  });
  const product = projectProduct({...raw, offers:repaired});
  return product ? {product, renamed, firstId:offers[0].id} : null;
}

function validSelectionMap(value:unknown):value is Record<string,string>{
  return record(value)&&Object.keys(value).length<=MAX_PRODUCTS&&
    Object.entries(value).every(([id,selected])=>isSafeEntityId(id)&&isStoredSelection(selected));
}
/** Empty, malformed or dangling maps cannot borrow the metadata allowance. */
function selectionBytes(selections:unknown,products:Record<string,Product>):number{
  if(!validSelectionMap(selections))return 0;
  const keys=Object.keys(selections);
  if(!keys.length||keys.some(id=>!Object.hasOwn(products,id)||products[id].id!==id))return 0;
  return utf8Bytes(SELECTION_FIELD_PREFIX+JSON.stringify(selections));
}
/** Only validated metadata may use the reserved serialization headroom. */
function fitsEncodedBudget(value:string):boolean{
  const bytes=utf8Bytes(value);if(bytes<=MAX_STATE_BYTES)return true;
  if(bytes>MAX_ENCODED_STATE_BYTES)return false;
  try{
    const parsed:unknown=JSON.parse(value);
    if(!record(parsed)||parsed.version!==1||!record(parsed.products)||Object.keys(parsed.products).length>MAX_PRODUCTS)return false;
    const products=dictionary<Product>();
    for(const[id,value]of Object.entries(parsed.products)){
      const product=projectProduct(value) ?? recoverLegacyOffers(value)?.product;
      if(!isSafeEntityId(id)||!product||product.id!==id)return false;
      products[id]=product;
    }
    return bytes<=MAX_STATE_BYTES+confirmationBytes(Object.values(products))+selectionBytes(parsed.selectedOfferIds,products);
  }catch{return false;}
}


/** Once an option has been chosen, its disappearance must never select another price. */
export function resolveProductOffer(product:Product,selectedOfferId?:string):{offer:Offer|undefined;selectionMissing:boolean}{
  if(selectedOfferId===undefined)return{offer:product.offers[0],selectionMissing:false};
  const offer=product.offers.find(item=>item.id===selectedOfferId);
  return{offer,selectionMissing:!offer};
}

/** Explicit choice accepts only a currently declared option for this exact cached product. */
export function chooseProductOffer(state:State,productId:string,offerId:string):State|null{
  if(!isSafeEntityId(productId)||!isSafeEntityId(offerId)||!Object.hasOwn(state.products,productId)||
    !state.products[productId].offers.some(offer=>offer.id===offerId&&offer.productId===productId))return null;
  return{...state,selectedOfferIds:Object.assign(dictionary<string>(),state.selectedOfferIds,{[productId]:offerId})};
}

/** Removal remains possible for a stale choice; adding freezes the displayed option. */
export function toggleProductComparison(state:State,productId:string,offerId?:string):{ok:boolean;state:State;reason?:'invalid-product'|'missing-offer'|'limit'}{
  return setProductCompared(state,productId,!state.compareIds.includes(productId),offerId);
}

export function setProductCompared(state:State,productId:string,included:boolean,offerId?:string):{ok:boolean;state:State;reason?:'invalid-product'|'missing-offer'|'limit'}{
  if(!isSafeEntityId(productId)||!Object.hasOwn(state.products,productId))return{ok:false,state,reason:'invalid-product'};
  if(state.compareIds.includes(productId)===included)return{ok:true,state};
  const compared=updateCompareIds(state.compareIds,productId,4);
  if(compared.limitReached)return{ok:false,state,reason:'limit'};
  if(!included)return{ok:true,state:{...state,compareIds:compared.ids}};
  const chosen=offerId===undefined?resolveProductOffer(state.products[productId],state.selectedOfferIds[productId]).offer?.id:offerId;
  const selected=chosen===undefined?null:chooseProductOffer(state,productId,chosen);
  return selected?{ok:true,state:{...selected,compareIds:compared.ids}}:{ok:false,state,reason:'missing-offer'};
}

function selectionsForProducts(state:State,products:Record<string,Product>):Record<string,string>{
  const selected=dictionary<string>();
  for(const id of Object.keys(products)){
    const stored=state.selectedOfferIds&&Object.hasOwn(state.selectedOfferIds,id)?state.selectedOfferIds[id]:undefined;
    if(isSafeEntityId(id)&&isStoredSelection(stored))selected[id]=stored;
  }
  // Saving and legacy restoration freeze the displayed default before a later
  // source refresh can reorder or remove it. Explicit choices are never replaced.
  for(const id of new Set([...state.favoriteIds,...state.compareIds])){
    if(Object.hasOwn(products,id)&&!Object.hasOwn(selected,id)){
      const first=products[id].offers[0];if(first&&isSafeEntityId(first.id))selected[id]=first.id;
    }
  }
  return selected;
}

/** A local UI key, not a security digest. Hash the complete canonical URL, including its variant. */
function savedLinkId(url:string):string{
  let hash=2166136261;
  for(let index=0;index<url.length;index++)hash=Math.imul(hash^url.charCodeAt(index),16777619);
  return`link-${(hash>>>0).toString(36)}`;
}

/** Even a digest collision must never make removing one saved page remove another. */
function uniqueSavedLink(link:SavedLink,existing:readonly SavedLink[]):SavedLink{
  const base=savedLinkId(link.url);const occupied=new Set(existing.map(item=>item.id));
  let id=base;let suffix=1;while(occupied.has(id))id=`${base}-${++suffix}`;
  return{...link,id};
}

export function projectSavedLink(raw:unknown):SavedLink|null{
  if(!record(raw)||!isSafeEntityId(raw.id)||typeof raw.title!=='string'||!timestamp(raw.savedAt))return null;
  const url=sanitizeUrl(raw.url);const title=cleanText(raw.title,400);if(!url||!title)return null;
  const snippet=cleanText(raw.snippet,1000);
  return{id:savedLinkId(url),title,url,domain:new URL(url).hostname.replace(/^www\./,''),savedAt:raw.savedAt,...(snippet?{snippet}:{})};
}

/** Adding a saved link never evicts an earlier saved choice. */
export function insertSavedLink(state:State,raw:unknown):{ok:boolean;state:State;reason?:'invalid'|'capacity'}{
  const link=projectSavedLink(raw);if(!link)return{ok:false,state,reason:'invalid'};
  if(state.links.some(item=>item.url===link.url))return{ok:true,state};
  if(state.links.length>=100)return{ok:false,state,reason:'capacity'};
  const fitted=fitState({...state,links:[uniqueSavedLink(link,state.links),...state.links]});
  return fitted.ok?{ok:true,state:fitted.state}:{ok:false,state,reason:'capacity'};
}

export function projectTarget(raw:unknown,productId:string):PriceTarget|null{
  if(!record(raw)||!isSafeEntityId(raw.id)||raw.productId!==productId||!isSafeEntityId(raw.offerId)||!isSafeEntityId(raw.merchantId)||
    !record(raw.identity)||!record(raw.variant)||!timestamp(raw.createdAt)||typeof raw.destination!=='string'||
    ![...CITIES,'SA'].includes(raw.destination as typeof CITIES[number])||typeof raw.targetTotalHalalas!=='number'||
    !Number.isSafeInteger(raw.targetTotalHalalas)||raw.targetTotalHalalas<=0||raw.targetTotalHalalas>10_000_000)return null;
  const sourceUrl=sanitizeUrl(raw.sourceUrl);if(!sourceUrl)return null;
  const identity:PriceWatch['identity']={};const variant:PriceWatch['variant']={};
  for(const key of ['gtin','brand','mpn','merchantSku'] as const){const field=raw.identity[key];if(field!==undefined){if(typeof field!=='string'||field.length>300)return null;identity[key]=field;}}
  for(const key of ['color','size'] as const){const field=raw.variant[key];if(field!==undefined){if(typeof field!=='string'||field.length>100)return null;variant[key]=field;}}
  if(raw.variant.lengthInches!==undefined||raw.variant.lengthCm!==undefined){
    const length=listedGarmentLength(raw.variant);if(!length)return null;
    if(length.unit==='in')variant.lengthInches=length.value;else variant.lengthCm=length.value;
  }
  return{id:raw.id,productId,offerId:raw.offerId,merchantId:raw.merchantId,sourceUrl,identity,variant,destination:raw.destination,
    targetTotalHalalas:raw.targetTotalHalalas,createdAt:raw.createdAt};
}

export type FitResult={ok:true;state:State;encoded:string}|{ok:false;state:State;reason:'capacity'};
/** Evicts only unpinned browsing cache. Saved choices are never evicted to make a new item fit. */
export function fitState(input:State):FitResult{
  const products=dictionary<Product>();for(const[id,p]of Object.entries(input.products))if(isSafeEntityId(id))products[id]=p;
  const state:State={...input,products,selectedOfferIds:selectionsForProducts(input,products)};
  const pinned=new Set([...state.favoriteIds,...state.compareIds,...Object.keys(state.targets)]);
  const removable=Object.keys(products).filter(id=>!pinned.has(id));
  let encoded=JSON.stringify(state);let bytes=utf8Bytes(encoded);let count=Object.keys(products).length;
  let selectionCount=Object.keys(state.selectedOfferIds).length;
  let selectedBytes=selectionBytes(state.selectedOfferIds,products);
  let reserved=confirmationBytes(Object.values(products))+selectedBytes;
  for(const id of removable){
    if(count<=MAX_PRODUCTS&&bytes<=MAX_STATE_BYTES+reserved)break;
    bytes-=utf8Bytes(JSON.stringify(id))+utf8Bytes(JSON.stringify(products[id]))+(count>1?2:1);
    reserved-=confirmationBytes([products[id]]);
    if(Object.hasOwn(state.selectedOfferIds,id)){
      const removedBytes=utf8Bytes(JSON.stringify(id))+utf8Bytes(JSON.stringify(state.selectedOfferIds[id]))+(selectionCount>1?2:1);
      bytes-=removedBytes;
      if(selectedBytes){
        const released=selectionCount>1?removedBytes:selectedBytes;
        reserved-=released;selectedBytes-=released;
      }
      delete state.selectedOfferIds[id];selectionCount--;
    }
    delete products[id];count--;
  }
  encoded=JSON.stringify(state);
  reserved=confirmationBytes(Object.values(products))+selectionBytes(state.selectedOfferIds,products);
  if(count>MAX_PRODUCTS||utf8Bytes(encoded)>Math.min(MAX_ENCODED_STATE_BYTES,MAX_STATE_BYTES+reserved))return{ok:false,state:input,reason:'capacity'};
  return{ok:true,state,encoded};
}

export type MergeProductsResult={ok:true;state:State;encoded:string;accepted:Product[]}|{ok:false;state:State;reason:'capacity'|'invalid-observation'};
/** Reconcile once against the actual state; routing must use the accepted products returned here. */
export function mergeProducts(state:State,incoming:unknown[],observations?:readonly ProductOfferObservation[]):MergeProductsResult{
  const bound=bindProductOfferObservations(incoming,observations);
  if(!bound)return{ok:false,state,reason:'invalid-observation'};
  const rows=incoming.slice(0,100).map(original=>({original,product:projectProduct(original)}))
    .filter((row):row is {original:unknown;product:Product}=>row.product!==null);
  const originals=new Map(rows.map(row=>[row.product,row.original]));
  const matches=reconcileProductBatchWithOrigins(Object.values(state.products),rows.map(row=>row.product));
  // A rejected scoped row cannot disappear while another row commits its batch.
  if([...bound.keys()].some(original=>!matches.some(match=>originals.get(match.incoming)===original)))
    return{ok:false,state,reason:'invalid-observation'};
  const accepted:Product[]=[];
  for(const match of matches){
    const observation=bound.get(originals.get(match.incoming) as Product);
    const previous=state.products[match.product.id];
    let product=match.product;
    if(observation?.scope==='selected-variant'&&previous){
      const observedIds=new Set(product.offers.map(offer=>offer.id));
      // The new requested variant stays first for an implicit browsing choice.
      // Explicit saved choices are frozen separately before this replacement.
      product={...product,offers:[...product.offers,...previous.offers.filter(offer=>!observedIds.has(offer.id))]};
      // Validate the union itself: dropping or slicing an overfull row could
      // erase pinned choices now or make cold restoration reject the product.
      if(product.offers.length>100)return{ok:false,state,reason:'capacity'};
      if(!validateProduct(product))return{ok:false,state,reason:'invalid-observation'};
    }
    accepted.push(product);
  }
  const selectedOfferIds=selectionsForProducts(state,state.products);
  const products=dictionary<Product>();for(const[id,p]of Object.entries(state.products))products[id]=p;
  for(const p of accepted){delete products[p.id];products[p.id]=p;}
  const result=fitState({...state,products,selectedOfferIds});
  if(result.ok&&accepted.some(p=>!Object.hasOwn(result.state.products,p.id)))return{ok:false,state,reason:'capacity'};
  // Preserve the caller's state when pinned data cannot fit.
  return result.ok?{...result,accepted}:{...result,state};
}

/** A late failed inspection cannot invalidate a newer product snapshot. */
export function markProductSourceUnconfirmed(state:State,expected:Product):State|null{
  if(!isSafeEntityId(expected.id)||!Object.hasOwn(state.products,expected.id)||state.products[expected.id]!==expected)return null;
  const product:Product={...expected,offers:expected.offers.map(offer=>({...offer,sourceConfirmation:'unconfirmed'}))};
  return{...state,products:Object.assign(dictionary<Product>(),state.products,{[expected.id]:product})};
}

export function restoreStateDetailed(raw:string|null):{state:State;canPersist:boolean;hadRejectedData:boolean}{
  if(raw===null)return{state:initialState(),canPersist:true,hadRejectedData:false};
  // Leave an unsupported or oversized original intact for recovery; do not overwrite it with an empty state.
  if(raw.length>MAX_ENCODED_STATE_BYTES||utf8Bytes(raw)>MAX_ENCODED_STATE_BYTES)return{state:initialState(),canPersist:false,hadRejectedData:true};
  try{
    const v:unknown=JSON.parse(raw);if(!record(v)||v.version!==1)return{state:initialState(),canPersist:false,hadRejectedData:true};
    const state=initialState();let rejected=false;
    state.language=v.language==='en'?'en':'ar';state.themeMode=v.themeMode==='light'||v.themeMode==='dark'?v.themeMode:'system';
    state.city=typeof v.city==='string'&&CITIES.includes(v.city as typeof CITIES[number])?v.city:'Riyadh';
    const source=record(v.products)?v.products:{};
    const favorites=ids(v.favoriteIds,200),compared=ids(v.compareIds,4);
    const rawTargets=record(v.targets)?v.targets:{};
    const targetKeys=Object.keys(rawTargets).filter(isSafeEntityId).slice(0,100);
    const priority=Array.from(new Set([...favorites,...compared,...targetKeys,...Object.keys(source).filter(isSafeEntityId).slice(-MAX_PRODUCTS)]));
    const rawSelections=record(v.selectedOfferIds)?v.selectedOfferIds:{};
    const recoveredOffers = new Map<string,RecoveredLegacyOffers>();
    for (const id of priority) {
      if (!Object.hasOwn(source,id)) continue;
      let product = projectProduct(source[id]);
      if (!product) {
        const target = rawTargets[id];
        const recovered = recoverLegacyOffers(source[id], [rawSelections[id], record(target) ? target.offerId : undefined]);
        if (recovered?.product.id === id) {
          product = recovered.product;
          recoveredOffers.set(id, recovered);
        }
      }
      if (product?.id === id) state.products[id] = product;
      else rejected = true;
    }
    const has=(id:string)=>Object.hasOwn(state.products,id);
    state.favoriteIds=favorites.filter(has);state.compareIds=compared.filter(has);
    // An absent/sparse map is legacy data. A malformed explicit choice is not:
    // keep the original storage protected instead of inventing a replacement option.
    if(v.selectedOfferIds!==undefined&&!validSelectionMap(v.selectedOfferIds))
      return{state:initialState(),canPersist:false,hadRejectedData:true};
    for(const id of Object.keys(state.products)){
      const recovered = recoveredOffers.get(id);
      const selected = Object.hasOwn(rawSelections,id) ? rawSelections[id] : undefined;
      const priorId = isStoredSelection(selected) ? selected : recovered?.firstId;
      if (priorId && recovered?.renamed.has(priorId)) state.selectedOfferIds[id] = AMBIGUOUS_LEGACY_CHOICE;
      else if (isStoredSelection(selected)) state.selectedOfferIds[id] = selected;
    }
    for (const id of targetKeys) {
      if (!has(id)) continue;
      const target = projectTarget(rawTargets[id],id);
      if (!target) { rejected = true; continue; }
      const renamed = recoveredOffers.get(id)?.renamed.get(target.offerId);
      if (renamed) {
        // A target carries a URL and variant in addition to its old ambiguous
        // ID. Rebind it only when the existing alert identity check is unique.
        const matches = state.products[id].offers.filter(offer => {
          if (!renamed.includes(offer.id)) return false;
          const {reason} = evaluatePriceAlert({...target, offerId:offer.id}, offer);
          return reason === 'target-met' || reason === 'above-target' || reason === 'unverified-total';
        });
        if (matches.length === 1) target.offerId = matches[0].id;
      }
      state.targets[id] = target;
    }
    if(Array.isArray(v.history))state.history=Array.from(new Set(v.history.slice(0,12).map(cleanQuery).filter(Boolean)));
    if(Array.isArray(v.links)){
      const seen=new Set<string>();
      for(const rawLink of v.links.slice(0,100)){
        const link=projectSavedLink(rawLink);if(!link||seen.has(link.url))continue;
        seen.add(link.url);state.links.push(uniqueSavedLink(link,state.links));
      }
    }
    state.measurements=sanitizeMeasurements(v.measurements);
    const fitted=fitState(state);
    if(!fitted.ok||!fitsEncodedBudget(raw))return{state,canPersist:false,hadRejectedData:true};
    return{state:fitted.state,canPersist:true,hadRejectedData:rejected};
  }catch{return{state:initialState(),canPersist:false,hadRejectedData:true};}
}
export function restoreState(raw:string|null):State{return restoreStateDetailed(raw).state;}

export type StorageAdapter={setItem:(key:string,value:string)=>Promise<void>;removeItem:(key:string)=>Promise<void>};
export type WriteResult='written'|'superseded'|'failed';
/** Serial writes plus an epoch barrier make deletion final even with a write in flight. */
export class PersistenceQueue{
  private tail:Promise<unknown>=Promise.resolve();private epoch=0;private clearing=false;private clearPromise:Promise<boolean>|null=null;
  private storage:StorageAdapter;private key:string;
  constructor(storage:StorageAdapter,key=STORAGE_KEY){this.storage=storage;this.key=key;}
  get revision(){return this.epoch;}
  get isClearing(){return this.clearing;}
  write(value:string):Promise<WriteResult>{
    if(this.clearing)return Promise.resolve('superseded');
    if(!fitsEncodedBudget(value))return Promise.resolve('failed');
    const epoch=this.epoch;
    const work=this.tail.catch(()=>{}).then(async():Promise<WriteResult>=>{
      if(epoch!==this.epoch)return'superseded';
      try{await this.storage.setItem(this.key,value);return'written';}catch{return'failed';}
    });
    this.tail=work;return work;
  }
  clear(resetValue:string):Promise<boolean>{
    if(this.clearPromise)return this.clearPromise;
    this.epoch++;this.clearing=true;
    const work=this.tail.catch(()=>{}).then(async()=>{
      try{await this.storage.removeItem(this.key);await this.storage.setItem(this.key,resetValue);return true;}catch{return false;}
    });
    this.tail=work;
    this.clearPromise=work.finally(()=>{this.clearing=false;this.clearPromise=null;});
    return this.clearPromise;
  }
  async flush():Promise<void>{await this.tail.catch(()=>{});}
}
