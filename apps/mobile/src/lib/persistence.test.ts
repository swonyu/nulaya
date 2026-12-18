import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState,restoreStateDetailed,restoreState,mergeProducts,fitState,projectTarget,projectSavedLink,
  sanitizeMeasurements,PersistenceQueue,MAX_PRODUCTS,MAX_STATE_BYTES,utf8Bytes,insertSavedLink,
  resolveProductOffer,chooseProductOffer,toggleProductComparison,markProductSourceUnconfirmed } from './persistence.ts';
import { parseSearchResponse,parseInspectResponse,searchWeb,inspectProduct } from './api.ts';
import { savedProductIds,filterSavedLinks } from './ui-saved-search.ts';
import type { Product } from '../../../../packages/core/index.ts';

const stamp='2026-11-17T05:00:00Z';
function product(id='product-a'):Product{return{id,title:{ar:'عباية سوداء',en:'Black abaya'},sourceUrl:'https://store.example.com/item',observedAt:stamp,
  offers:[{id:'offer-'+id,productId:id,merchant:{id:'store.example.com',name:{ar:'المتجر',en:'Store'},websiteUrl:'https://store.example.com/'},
    url:'https://store.example.com/item?size=54',identity:{brand:'Example',mpn:'A-1',merchantSku:'A-1-54'},variant:{color:'black',size:'54'},
    price:{amountHalalas:20000,currency:'SAR',vat:'included'},shipping:{amountHalalas:0,destination:'SA'},availability:'in-stock',observedAt:stamp,verification:'merchant-page'}]};}
function web(){return{id:'web-a',title:'A real source',url:'https://store.example.com/?utm_source=search',domain:'forged.example.com',snippet:'Merchant source',
  engines:['Google'],observedAt:stamp,verification:'search-result'};}
function twoOptions(id='options'):Product{
  const item=product(id);item.offers[0].id='black-54-'+id;item.offers[0].price.amountHalalas=10000;
  item.offers.push({...structuredClone(item.offers[0]),id:'sage-56-'+id,url:'https://store.example.com/item?size=56&color=sage',
    identity:{...item.offers[0].identity,merchantSku:'A-1-SAGE-56'},variant:{size:'56',color:'sage'},
    price:{amountHalalas:30000,currency:'SAR',vat:'included'}});
  return item;
}

test('initial states never share mutable collections',()=>{const a=initialState();const b=initialState();a.history.push('x');a.products.x=product();a.selectedOfferIds.x='offer-x';assert.equal(b.history.length,0);assert.equal(Object.keys(b.products).length,0);assert.equal(Object.keys(b.selectedOfferIds).length,0);});
test('the chosen non-first offer is shared by detail, comparison and restored state',()=>{
  const original=initialState();const item=twoOptions();original.products[item.id]=item;
  const chosen=chooseProductOffer(original,item.id,item.offers[1].id)!;
  assert.equal(original.selectedOfferIds[item.id],undefined,'choosing does not mutate the prior state');
  const added=toggleProductComparison(chosen,item.id);assert.equal(added.ok,true);
  const detail=resolveProductOffer(added.state.products[item.id],added.state.selectedOfferIds[item.id]);
  assert.equal(detail.offer?.id,item.offers[1].id);assert.equal(detail.offer?.price.amountHalalas,30000);
  const restored=restoreState(JSON.stringify(added.state));
  assert.deepEqual(restored.compareIds,[item.id]);
  assert.equal(resolveProductOffer(restored.products[item.id],restored.selectedOfferIds[item.id]).offer?.id,item.offers[1].id);
  const changed=chooseProductOffer(restored,item.id,item.offers[0].id)!;
  assert.equal(resolveProductOffer(changed.products[item.id],changed.selectedOfferIds[item.id]).offer?.variant.size,'54');
});
test('adding a never-chosen default freezes that exact offer before source reordering',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  const added=toggleProductComparison(state,item.id);assert.equal(added.ok,true);
  assert.equal(added.state.selectedOfferIds[item.id],item.offers[0].id);
  const changed=mergeProducts(added.state,[{...item,offers:[item.offers[1],item.offers[0]]}]);assert.equal(changed.ok,true);
  assert.equal(resolveProductOffer(changed.state.products[item.id],changed.state.selectedOfferIds[item.id]).offer?.id,item.offers[0].id);
  assert.equal(changed.state.products[item.id].offers[0].id,item.offers[1].id,'fixture actually reordered the source');
});
test('saving an untouched default keeps its option, price and merchant URL through reordering and reload',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  const saved=fitState({...state,favoriteIds:[item.id]});assert.equal(saved.ok,true);
  if(!saved.ok)throw new Error('favorite fixture must fit');
  assert.equal(saved.state.selectedOfferIds[item.id],item.offers[0].id,'saving freezes the option displayed before the source changes');
  assert.equal(state.selectedOfferIds[item.id],undefined,'saving does not change the prior state');
  const refreshed=mergeProducts(saved.state,[{...item,offers:[item.offers[1],item.offers[0]]}]);assert.equal(refreshed.ok,true);
  if(!refreshed.ok)throw new Error('reordered fixture must fit');
  const restored=restoreState(JSON.stringify(refreshed.state));
  const selected=resolveProductOffer(restored.products[item.id],restored.selectedOfferIds[item.id]);
  assert.deepEqual(restored.favoriteIds,[item.id]);
  assert.equal(restored.products[item.id].offers[0].id,item.offers[1].id,'the source order really changed');
  assert.equal(selected.offer?.id,item.offers[0].id);assert.equal(selected.offer?.price.amountHalalas,10000);
  assert.equal(selected.offer?.url,item.offers[0].url,'the saved link still opens the original size and colour');
});
test('legacy favorites freeze before a refresh and keep a removed default unresolved after reload',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;state.favoriteIds=[item.id];
  const legacy=JSON.parse(JSON.stringify(state));delete legacy.selectedOfferIds;
  const restored=restoreState(JSON.stringify(legacy));
  assert.equal(restored.selectedOfferIds[item.id],item.offers[0].id);
  const refreshed=mergeProducts(restored,[{...item,offers:[item.offers[1]]}]);assert.equal(refreshed.ok,true);
  if(!refreshed.ok)throw new Error('removed-option fixture must fit');
  const reloaded=restoreState(JSON.stringify(refreshed.state));
  const selected=resolveProductOffer(reloaded.products[item.id],reloaded.selectedOfferIds[item.id]);
  assert.deepEqual(reloaded.favoriteIds,[item.id]);assert.equal(selected.selectionMissing,true);
  assert.equal(selected.offer,undefined,'the remaining option is not substituted for the saved choice');
  assert.equal(toggleProductComparison(reloaded,item.id).reason,'missing-offer');
});
test('saving and removing a favorite preserve an explicit non-first choice',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  const chosen=chooseProductOffer(state,item.id,item.offers[1].id)!;
  const saved=fitState({...chosen,favoriteIds:[item.id]});assert.equal(saved.ok,true);
  if(!saved.ok)throw new Error('chosen favorite fixture must fit');
  assert.equal(saved.state.selectedOfferIds[item.id],item.offers[1].id);
  const removed=fitState({...saved.state,favoriteIds:[]});assert.equal(removed.ok,true);
  if(!removed.ok)throw new Error('removed favorite fixture must fit');
  const reloaded=restoreState(JSON.stringify(removed.state));
  assert.deepEqual(reloaded.favoriteIds,[]);
  assert.equal(resolveProductOffer(reloaded.products[item.id],reloaded.selectedOfferIds[item.id]).offer?.id,item.offers[1].id);
});
test('malformed persisted selections protect the original instead of showing a substituted option',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  state.favoriteIds=[item.id];state.compareIds=[item.id];state.selectedOfferIds[item.id]=item.offers[1].id;
  const malformedMaps:unknown[]=[null,[],42,'not-a-map',
    {[item.id]:42},{[item.id]:null},{[item.id]:'constructor'},
    {[item.id]:item.offers[1].id,forgotten:{}},
    JSON.parse('{"__proto__":"bad","options":"sage-56-options"}'),
    Object.fromEntries(Array.from({length:MAX_PRODUCTS+1},(_,i)=>['forgotten-'+i,'offer-'+i]))];
  for(const selectedOfferIds of malformedMaps){
    const restored=restoreStateDetailed(JSON.stringify({...state,selectedOfferIds}));
    assert.equal(restored.canPersist,false,'the corrupt original remains protected from replacement');
    assert.equal(restored.hadRejectedData,true);
    assert.deepEqual(restored.state.compareIds,[]);assert.deepEqual(restored.state.favoriteIds,[]);
    assert.equal(Object.keys(restored.state.products).length,0,'no other option is presented as the remembered choice');
  }
});
test('valid sparse selection maps still migrate legacy favorites and retain disappeared choices',()=>{
  const state=initialState();const legacy=twoOptions('legacy'),chosen=twoOptions('chosen'),missing=twoOptions('missing');
  for(const item of [legacy,chosen,missing])state.products[item.id]=item;
  state.favoriteIds=[legacy.id,chosen.id,missing.id];
  state.selectedOfferIds[chosen.id]=chosen.offers[1].id;state.selectedOfferIds[missing.id]='removed-option';
  const restored=restoreStateDetailed(JSON.stringify(state));
  assert.equal(restored.canPersist,true);assert.equal(restored.hadRejectedData,false);
  assert.equal(restored.state.selectedOfferIds[legacy.id],legacy.offers[0].id);
  assert.equal(restored.state.selectedOfferIds[chosen.id],chosen.offers[1].id);
  assert.equal(resolveProductOffer(restored.state.products[missing.id],restored.state.selectedOfferIds[missing.id]).selectionMissing,true);
});

test('an explicit offer supplied to comparison is validated and frozen, never replaced with the first option',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  assert.equal(toggleProductComparison(state,item.id,'missing-offer').ok,false);
  const added=toggleProductComparison(state,item.id,item.offers[1].id);assert.equal(added.ok,true);
  assert.equal(added.state.selectedOfferIds[item.id],item.offers[1].id);
  assert.equal(state.compareIds.length,0);
});
test('a removed selected offer remains unresolved through refresh, reload and comparison removal',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  const chosen=toggleProductComparison(state,item.id,item.offers[1].id).state;
  const updated=mergeProducts(chosen,[{...item,offers:[item.offers[0]]}]);assert.equal(updated.ok,true);
  const restored=restoreState(JSON.stringify(updated.state));
  const selected=resolveProductOffer(restored.products[item.id],restored.selectedOfferIds[item.id]);
  assert.equal(restored.selectedOfferIds[item.id],item.offers[1].id);
  assert.equal(selected.selectionMissing,true);assert.equal(selected.offer,undefined,'the cheaper first option must not be substituted');
  assert.equal(chooseProductOffer(restored,item.id,item.offers[1].id),null,'a disappeared option cannot be chosen again');
  const removed=toggleProductComparison(restored,item.id);assert.equal(removed.ok,true);assert.deepEqual(removed.state.compareIds,[]);
  assert.equal(removed.state.selectedOfferIds[item.id],item.offers[1].id,'removing a comparison does not forget the product choice');
  const rejected=toggleProductComparison(removed.state,item.id);assert.equal(rejected.ok,false);assert.equal(rejected.reason,'missing-offer');
  const reselected=chooseProductOffer(removed.state,item.id,item.offers[0].id)!;
  assert.equal(toggleProductComparison(reselected,item.id).ok,true,'a new explicit existing choice restores comparison');
});
test('an empty source cannot replace the selected offer and its eventual return resolves the original ID',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  const chosen=chooseProductOffer(state,item.id,item.offers[1].id)!;
  const empty=mergeProducts(chosen,[{...item,offers:[]}]);assert.equal(empty.ok,true);
  assert.equal(resolveProductOffer(empty.state.products[item.id],empty.state.selectedOfferIds[item.id]).selectionMissing,true);
  const returned=mergeProducts(empty.state,[{...item,offers:[item.offers[0],{...item.offers[1],price:{...item.offers[1].price,amountHalalas:28000}}]}]);
  assert.equal(returned.ok,true);
  assert.equal(resolveProductOffer(returned.state.products[item.id],returned.state.selectedOfferIds[item.id]).offer?.price.amountHalalas,28000);
});
test('legacy comparisons are frozen on restoration before a later refresh changes offer order',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;state.compareIds=[item.id];
  const legacy=JSON.parse(JSON.stringify(state));delete legacy.selectedOfferIds;
  const restored=restoreState(JSON.stringify(legacy));
  assert.equal(restored.selectedOfferIds[item.id],item.offers[0].id);
  const updated=mergeProducts(restored,[{...item,offers:[item.offers[1],item.offers[0]]}]);
  assert.equal(resolveProductOffer(updated.state.products[item.id],updated.state.selectedOfferIds[item.id]).offer?.id,item.offers[0].id);
});
test('selection actions reject unsafe, wrong-product and missing IDs without changing state',()=>{
  const state=initialState();const item=twoOptions();state.products[item.id]=item;
  for(const id of ['__proto__','constructor','prototype','', 'x'.repeat(301)]){
    assert.equal(chooseProductOffer(state,id,item.offers[0].id),null);
    assert.equal(chooseProductOffer(state,item.id,id),null);
  }
  assert.equal(chooseProductOffer(state,'another-product',item.offers[0].id),null);
  assert.equal(toggleProductComparison(state,'constructor').ok,false);
  assert.deepEqual(Object.keys(state.selectedOfferIds),[]);
});
test('persisted selection maps protect recovery after prototype keys or invalid values',()=>{
  const raw=JSON.parse(JSON.stringify(initialState()));const item=twoOptions();raw.products[item.id]=item;
  raw.selectedOfferIds=JSON.parse('{"__proto__":{"polluted":true},"constructor":"bad","options":"sage-56-options","evicted":"offer-old"}');
  const restored=restoreStateDetailed(JSON.stringify(raw));
  assert.equal(restored.hadRejectedData,true);assert.equal(restored.canPersist,false);
  assert.equal(Object.getPrototypeOf(restored.state.selectedOfferIds),null);
  assert.deepEqual(Object.keys(restored.state.selectedOfferIds),[]);assert.equal(({} as Record<string,unknown>).polluted,undefined);
  for(const value of [null,42,{},'constructor','x'.repeat(301)]){
    raw.selectedOfferIds={options:value};const result=restoreStateDetailed(JSON.stringify(raw));
    assert.equal(result.hadRejectedData,true);assert.equal(result.canPersist,false);
    assert.equal(Object.hasOwn(result.state.selectedOfferIds,item.id),false);
  }
});
test('cache eviction prunes only the evicted product selection and keeps pinned choices',()=>{
  const state=initialState();for(let i=0;i<MAX_PRODUCTS;i++){const item=product('p'+i);state.products[item.id]=item;state.selectedOfferIds[item.id]=item.offers[0].id;}
  state.favoriteIds=['p0'];
  const result=mergeProducts(state,[product('new')]);assert.equal(result.ok,true);
  assert.equal(Object.hasOwn(result.state.products,'p1'),false);assert.equal(Object.hasOwn(result.state.selectedOfferIds,'p1'),false);
  assert.equal(result.state.selectedOfferIds.p0,'offer-p0');assert.ok(Object.keys(result.state.selectedOfferIds).length<=MAX_PRODUCTS);
  assert.equal(state.selectedOfferIds.p1,'offer-p1','fitting did not mutate the caller selection map');
});
test('oversized and malformed persisted selection maps cannot exceed the bounded product cache',()=>{
  const raw=JSON.parse(JSON.stringify(initialState()));const item=twoOptions();raw.products[item.id]=item;
  raw.selectedOfferIds=Object.fromEntries(Array.from({length:MAX_PRODUCTS+1},(_,i)=>['forgotten-'+i,'offer-'+i]));
  raw.selectedOfferIds[item.id]=item.offers[1].id;
  const restored=restoreStateDetailed(JSON.stringify(raw));
  assert.equal(restored.hadRejectedData,true);assert.equal(restored.canPersist,false);
  assert.deepEqual(Object.keys(restored.state.selectedOfferIds),[]);
  assert.equal(Object.keys(restored.state.products).length,0);
  for(const malformed of [null,[],42,'not-a-map']){
    raw.selectedOfferIds=malformed;const result=restoreStateDetailed(JSON.stringify(raw));
    assert.equal(result.hadRejectedData,true);assert.equal(result.canPersist,false);
    assert.equal(Object.keys(result.state.selectedOfferIds).length,0);
  }
});
test('corrupt measurements are rejected on restoration without truncating them into plausible notes',()=>{
  const raw=initialState();raw.measurements={lengthCm:'999',chestCm:'999',shoulderCm:'120.001',sleeveCm:'10000000000000'};
  assert.deepEqual(restoreState(JSON.stringify(raw)).measurements,{lengthCm:'',chestCm:'',shoulderCm:'',sleeveCm:''});
  const legacy=JSON.parse(JSON.stringify(raw));legacy.measurements={lengthCm:'١٤٢٫٢٤',chestCm:'۶۰.۵',shoulderCm:'٤٠'};
  assert.deepEqual(restoreState(JSON.stringify(legacy)).measurements,{lengthCm:'142.24',chestCm:'60.5',shoulderCm:'40',sleeveCm:''});
});
test('restoration rejects corrupt and unknown versions without permission to overwrite originals',()=>{
  for(const raw of ['{broken','null',JSON.stringify({version:2}), ' '.repeat(3_000_001)]){const result=restoreStateDetailed(raw);assert.equal(result.canPersist,false);assert.equal(result.hadRejectedData,true);}
});
test('Arabic and dark-mode preferences survive a valid round trip',()=>{
  const state=initialState();state.themeMode='dark';state.city='Jeddah';state.products.a=product('a');state.favoriteIds=['a'];
  const restored=restoreState(JSON.stringify(state));assert.equal(restored.language,'ar');assert.equal(restored.themeMode,'dark');assert.deepEqual(restored.favoriteIds,['a']);
});
test('persisted prototype keys cannot populate maps or inherited favorites',()=>{
  const raw=JSON.parse(JSON.stringify(initialState()));raw.products=JSON.parse('{"__proto__":{"polluted":true},"constructor":{},"prototype":{}}');
  raw.favoriteIds=['__proto__','toString','constructor'];raw.targets=JSON.parse('{"__proto__":{"polluted":true}}');
  const state=restoreState(JSON.stringify(raw));assert.equal(Object.getPrototypeOf(state.products),null);assert.equal(Object.keys(state.products).length,0);
  assert.deepEqual(state.favoriteIds,[]);assert.equal(({} as Record<string,unknown>).polluted,undefined);
});
test('malformed nested product fields are removed before rendering',()=>{
  const raw=JSON.parse(JSON.stringify(initialState()));const p=JSON.parse(JSON.stringify(product('a')));p.fabric={bad:true};raw.products={a:p};raw.favoriteIds=['a'];
  const restored=restoreStateDetailed(JSON.stringify(raw));assert.equal(restored.hadRejectedData,true);assert.deepEqual(restored.state.favoriteIds,[]);
});
test('extra server fields are projected away rather than persisted',()=>{
  const p={...product('a'),secretUnexpected:'should not survive'};const result=mergeProducts(initialState(),[p]);assert.equal(result.ok,true);
  assert.equal(Object.hasOwn(result.state.products.a,'secretUnexpected'),false);
});
test('the browsing cache evicts old unpinned products while preserving saved and compared items',()=>{
  const state=initialState();for(let i=0;i<MAX_PRODUCTS;i++)state.products['p'+i]=product('p'+i);
  state.favoriteIds=['p0'];state.compareIds=['p1'];const result=mergeProducts(state,[product('new')]);assert.equal(result.ok,true);
  assert.equal(Object.keys(result.state.products).length,MAX_PRODUCTS);assert.ok(Object.hasOwn(result.state.products,'p0'));
  assert.ok(Object.hasOwn(result.state.products,'p1'));assert.ok(Object.hasOwn(result.state.products,'new'));assert.equal(Object.hasOwn(result.state.products,'p2'),false);
  assert.ok(Object.hasOwn(state.products,'p2'),'input state was not mutated');
});
test('favorites outside the old first-200 position survive restoration',()=>{
  const state=initialState();for(let i=0;i<450;i++)state.products['p'+i]=product('p'+i);state.favoriteIds=['p0','p449'];
  const result=restoreStateDetailed(JSON.stringify(state));assert.equal(result.canPersist,true);assert.deepEqual(result.state.favoriteIds,['p0','p449']);
  assert.ok(Object.hasOwn(result.state.products,'p0'));assert.ok(Object.hasOwn(result.state.products,'p449'));
});
test('pinned data exceeding storage capacity is preserved in memory and not silently saved as empty',()=>{
  const state=initialState();for(let i=0;i<200;i++){const p=product('p'+i);p.title={ar:'ع'.repeat(4000),en:'a'.repeat(4000)};state.products[p.id]=p;state.favoriteIds.push(p.id);}
  const fitted=fitState(state);assert.equal(fitted.ok,false);assert.equal(fitted.state.favoriteIds.length,200);
  assert.ok(utf8Bytes(JSON.stringify(state))>MAX_STATE_BYTES);
});
test('a single oversized incoming product cannot evict saved data and then report success',()=>{
  const state=initialState();state.products.saved=product('saved');state.favoriteIds=['saved'];const huge=product('huge');
  huge.offers=Array.from({length:100},(_,i)=>({...huge.offers[0],id:'huge-'+i,
    merchant:{...huge.offers[0].merchant,name:{ar:'ع'.repeat(4000),en:'x'.repeat(4000)}},
    returnPolicy:{text:{ar:'ع'.repeat(4000),en:'x'.repeat(4000)},sourceUrl:'https://store.example.com/returns',observedAt:stamp}}));
  const result=mergeProducts(state,[huge]);assert.equal(result.ok,false);assert.deepEqual(result.state.favoriteIds,['saved']);assert.ok(Object.hasOwn(result.state.products,'saved'));
});
test('saved link domain is derived from a safe destination and strings are bounded',()=>{
  const result=projectSavedLink({id:'link',url:'https://real.example.com/?utm_source=x',domain:'trusted-bank.example.com',title:'x'.repeat(1000),savedAt:stamp});
  assert.equal(result?.domain,'real.example.com');assert.equal(result?.title.length,400);assert.equal(result?.url,'https://real.example.com/');
  assert.equal(projectSavedLink({id:'link',url:'javascript:alert(1)',title:'bad',savedAt:stamp}),null);
});
test('saved-link capacity rejects a new link without silently dropping earlier choices',()=>{
  const state=initialState();state.links=Array.from({length:100},(_,i)=>({id:'link-'+i,title:'Saved '+i,url:'https://store.example.com/'+i,domain:'store.example.com',savedAt:stamp}));
  const result=insertSavedLink(state,{id:'new-link',title:'New',url:'https://store.example.com/new',savedAt:stamp});
  assert.equal(result.ok,false);assert.equal(result.reason,'capacity');assert.equal(result.state.links.length,100);
  assert.equal(result.state.links[0].id,'link-0');assert.equal(result.state.links[99].id,'link-99');
  const duplicate=insertSavedLink(state,{id:'duplicate',title:'Already saved',url:'https://store.example.com/99',savedAt:stamp});
  assert.equal(duplicate.ok,true);assert.equal(duplicate.state.links.length,100);
});
test('distinct long product URLs cannot share the truncated caller ID used by import',()=>{
  const prefix='https://store.example.com/products/'+ 'a'.repeat(300);
  const urls=[prefix+'?variant=olive',prefix+'?variant=sage'];
  const callerId='link-'+encodeURIComponent(urls[0]).slice(0,270);
  assert.equal(callerId,'link-'+encodeURIComponent(urls[1]).slice(0,270),'fixture reproduces the old caller collision');
  let state=initialState();
  for(const url of urls){const result=insertSavedLink(state,{id:callerId,title:'Selected variant',url,savedAt:stamp});assert.equal(result.ok,true);state=result.state;}
  assert.equal(state.links.length,2);assert.equal(new Set(state.links.map(link=>link.id)).size,2,'each removal action must address exactly one saved page');
  assert.deepEqual(new Set(state.links.map(link=>link.url)),new Set(urls));
  const duplicate=insertSavedLink(state,{id:'different-search-result-id',title:'Same page',url:urls[0]+'&utm_source=search',savedAt:stamp});
  assert.equal(duplicate.ok,true);assert.equal(duplicate.state,state,'tracking changes and caller IDs do not duplicate a saved product variant');
});
test('restoration repairs duplicate legacy saved-link IDs and preserves both destinations across reloads',()=>{
  const raw=initialState();raw.links=[
    {id:'same-caller-id',title:'Olive',url:'https://store.example.com/item?color=olive',domain:'store.example.com',savedAt:stamp},
    {id:'same-caller-id',title:'Sage',url:'https://store.example.com/item?color=sage',domain:'store.example.com',savedAt:stamp},
  ];
  const restored=restoreState(JSON.stringify(raw));
  assert.equal(restored.links.length,2);assert.notEqual(restored.links[0].id,restored.links[1].id);
  assert.deepEqual(restored.links.map(link=>link.url),raw.links.map(link=>link.url));
  assert.deepEqual(restoreState(JSON.stringify(restored)).links,restored.links,'canonical local identities survive normal reloads');
  const sameUrl=projectSavedLink({...raw.links[0],id:'another-caller-id',url:raw.links[0].url+'&utm_medium=ad'});
  assert.equal(sameUrl?.id,restored.links[0].id);
});
test('an occupied canonical saved-link key cannot create ambiguous delete targets',()=>{
  const candidate={id:'incoming',title:'Incoming',url:'https://store.example.com/new',savedAt:stamp};
  const projected=projectSavedLink(candidate);assert.ok(projected);
  const state=initialState();state.links=[{...projected,title:'Already saved',url:'https://store.example.com/old'}];
  const result=insertSavedLink(state,candidate);assert.equal(result.ok,true);assert.equal(result.state.links.length,2);
  assert.notEqual(result.state.links[0].id,result.state.links[1].id,'a hash/key collision receives a separate local identity');
  assert.equal(result.state.links[1].id,state.links[0].id,'the existing action target is not reassigned');
  assert.equal(state.links.length,1,'the caller state remains unchanged');
});
test('measurements accept Arabic digits and decimals without keeping injected text',()=>{
  assert.deepEqual(sanitizeMeasurements({lengthCm:'١٣٧٫٢',chestCm:'۹۶',shoulderCm:'<svg>'}),{lengthCm:'137.2',chestCm:'96',shoulderCm:'',sleeveCm:''});
  assert.equal(sanitizeMeasurements({sleeveCm:'٦٣٫٥'}).sleeveCm,'63.5');
  const legacy=initialState();
  legacy.measurements.lengthCm='142';
  delete (legacy.measurements as Partial<typeof legacy.measurements>).sleeveCm;
  const restored=restoreState(JSON.stringify(legacy));
  assert.equal(restored.measurements.lengthCm,'142');
  assert.equal(restored.measurements.sleeveCm,'');
});
test('price targets require the identity, exact variant, destination and valid amount contract',()=>{
  const p=product();const o=p.offers[0];const target={id:'watch-a',productId:p.id,offerId:o.id,merchantId:o.merchant.id,sourceUrl:o.url,
    identity:o.identity,variant:o.variant,destination:'Riyadh',targetTotalHalalas:20000,createdAt:stamp};
  assert.ok(projectTarget(target,p.id));assert.equal(projectTarget({...target,productId:'different'},p.id),null);
  assert.equal(projectTarget({...target,targetTotalHalalas:-1},p.id),null);
  assert.equal(projectTarget({offerId:o.id,amountHalalas:20000,createdAt:stamp},p.id),null,'legacy incomplete targets cannot fire');
});
test('deletion supersedes queued writes and cannot be undone by an older in-flight save',async()=>{
  let value='initial';const events:string[]=[];let release=()=>{};let first=true;
  const queue=new PersistenceQueue({setItem:async(_key,body)=>{events.push('set:'+body);if(first){first=false;await new Promise<void>(resolve=>{release=resolve;});}value=body;},removeItem:async()=>{events.push('remove');value='';}});
  const active=queue.write('old-active');await new Promise<void>(resolve=>setImmediate(resolve));
  const pending=queue.write('old-queued');const clear=queue.clear('new-empty-state');const during=queue.write('stale-effect');release();
  const results=await Promise.all([active,pending,clear,during]);assert.deepEqual(results,['written','superseded',true,'superseded']);
  assert.equal(value,'new-empty-state');assert.deepEqual(events,['set:old-active','remove','set:new-empty-state']);
});
test('failed saves are observable and do not poison later queue operations',async()=>{
  let fail=true;let value='';const queue=new PersistenceQueue({setItem:async(_key,body)=>{if(fail)throw new Error('full');value=body;},removeItem:async()=>{value='';}});
  assert.equal(await queue.write('first'),'failed');fail=false;assert.equal(await queue.write('second'),'written');assert.equal(value,'second');
});
test('failed deletion returns failure instead of claiming data was removed',async()=>{
  const queue=new PersistenceQueue({setItem:async()=>{},removeItem:async()=>{throw new Error('disk');}});assert.equal(await queue.clear('reset'),false);assert.equal(queue.isClearing,false);
});
test('oversized saves are rejected before reaching platform storage',async()=>{
  let calls=0;const queue=new PersistenceQueue({setItem:async()=>{calls++;},removeItem:async()=>{}});
  assert.equal(await queue.write('ع'.repeat(MAX_STATE_BYTES)),'failed');assert.equal(calls,0);
});
test('search response validation recomputes domains, ignores unsafe provider actions and never claims total coverage',()=>{
  const parsed=parseSearchResponse({status:'ok',results:[web()],nextPage:999,externalSearch:[{provider:'Google',url:'https://phishing.example.com'}],warnings:['test',{}],
    coverage:{complete:true,merchantAllowlist:true,queries:['valid'],queriedLanguages:['ar','javascript']}},'عباية','ar');
  assert.equal(parsed.results[0].domain,'store.example.com');assert.equal(parsed.coverage.complete,false);assert.equal(parsed.coverage.merchantAllowlist,false);
  assert.equal(parsed.nextPage,null);assert.ok(parsed.externalSearch[0].url.startsWith('https://www.google.com/'));assert.deepEqual(parsed.coverage.queriedLanguages,['ar']);
});
test('search response validation rejects invalid result shapes instead of presenting a false empty result',()=>{
  assert.throws(()=>parseSearchResponse({status:'ok',results:[{...web(),url:'javascript:alert(1)'}]},'عباية','ar'));
  assert.throws(()=>parseSearchResponse({status:'ok',results:[{...web(),verification:'merchant-page'}]},'عباية','ar'));
});
test('inspection responses must contain full validated products and a safe timestamped source',()=>{
  const parsed=parseInspectResponse({status:'ok',sourceUrl:'https://store.example.com/item',observedAt:stamp,products:[product()],warnings:[]});assert.equal(parsed.products.length,1);
  assert.throws(()=>parseInspectResponse({status:'ok',sourceUrl:'https://store.example.com/item',observedAt:stamp,products:[{id:'x'}]}));
  assert.throws(()=>parseInspectResponse({status:'ok',sourceUrl:'file:///etc/passwd',observedAt:stamp,products:[product()]}));
});
test('failure statuses cannot smuggle product or web results into trusted UI flows',()=>{
  assert.throws(()=>parseInspectResponse({status:'blocked',sourceUrl:'https://store.example.com/item',observedAt:stamp,products:[product()]}));
  assert.throws(()=>parseSearchResponse({status:'unavailable',results:[web()]},'عباية','ar'));
  assert.throws(()=>parseSearchResponse({status:'unconfigured',results:[web()]},'عباية','ar'));
});

test('saved collections recover target-only items after reload without adding hearts or replacing selections',()=>{
  let state=initialState();
  const favorite=product('favorite');const watched=twoOptions('watched');const both=twoOptions('both');
  for(const item of [favorite,watched,both])state.products[item.id]=item;
  state.favoriteIds=[favorite.id,both.id];
  for(const item of [watched,both]){
    const selected=item.offers[1];
    state=chooseProductOffer(state,item.id,selected.id)!;
    state.targets[item.id]={id:'watch-'+item.id,productId:item.id,offerId:selected.id,merchantId:selected.merchant.id,sourceUrl:selected.url,
      identity:selected.identity,variant:selected.variant,destination:'Riyadh',targetTotalHalalas:25000,createdAt:stamp};
  }
  const restored=restoreState(JSON.stringify(state));
  assert.deepEqual(savedProductIds(restored),['favorite','both','watched'],'a target-only product appears once beside ordinary favorites');
  assert.deepEqual(restored.favoriteIds,['favorite','both'],'discoverability does not silently add hearts');
  assert.equal(resolveProductOffer(restored.products.watched,restored.selectedOfferIds.watched).offer?.id,watched.offers[1].id);
  assert.deepEqual(restored.targets.watched.variant,{size:'56',color:'sage'});
  const unhearted=restoreState(JSON.stringify({...restored,favoriteIds:['favorite']}));
  assert.ok(savedProductIds(unhearted).includes('both'),'removing a heart leaves its saved target reachable');
  assert.deepEqual(unhearted.targets.both,restored.targets.both,'favorite changes do not delete or modify a target');
  const removedTargets={...unhearted.targets};delete removedTargets.watched;
  const removed=restoreState(JSON.stringify({...unhearted,targets:removedTargets}));
  assert.deepEqual(savedProductIds(removed),['favorite','both'],'explicit target removal hides only the now-unpinned product');
  assert.equal(removed.selectedOfferIds.watched,watched.offers[1].id,'removal does not reset the cached selected variant');
});

test('target-backed saved products remain reachable at the existing 200-favorite capacity',()=>{
  const state=initialState();
  for(let i=0;i<200;i++){const item=product('favorite-'+i);state.products[item.id]=item;state.favoriteIds.push(item.id);}
  const watched=twoOptions('extra-target');const selected=watched.offers[1];state.products[watched.id]=watched;
  state.selectedOfferIds[watched.id]=selected.id;
  state.targets[watched.id]={id:'watch-extra',productId:watched.id,offerId:selected.id,merchantId:selected.merchant.id,sourceUrl:selected.url,
    identity:selected.identity,variant:selected.variant,destination:'Riyadh',targetTotalHalalas:20000,createdAt:stamp};
  const restored=restoreState(JSON.stringify(state));
  assert.equal(restored.favoriteIds.length,200);
  assert.equal(Object.keys(restored.targets).length,1);
  assert.equal(savedProductIds(restored).length,201,'the view must not hide a separately saved target at the favorite limit');
  assert.ok(savedProductIds(restored).includes(watched.id));
  assert.equal(restored.selectedOfferIds[watched.id],selected.id);
});

test('search-result snippets survive save and restore and remain searchable in Arabic and English',()=>{
  const result=web();
  result.title='Source page';
  result.snippet='كِتَان صيفي ٥٤ — lightweight summer linen';
  const saved=insertSavedLink(initialState(),{...result,savedAt:stamp});
  assert.equal(saved.ok,true);
  const restored=restoreState(JSON.stringify(saved.state));
  assert.equal(restored.links[0].snippet,result.snippet);
  for(const query of ['كتان صيفي 54','summer linen']){
    assert.deepEqual(filterSavedLinks(restored.links,query).map(link=>link.url),['https://store.example.com/']);
  }
  assert.deepEqual(filterSavedLinks(restored.links,'velvet'),[]);
  assert.equal(restored.links.length,1,'filtering does not change the saved collection');
});

test('saved-link snippets are bounded sanitized text and older links remain compatible',()=>{
  const base={id:'link',title:'Saved source',url:'https://shop.example.com/item',savedAt:stamp};
  const saved=insertSavedLink(initialState(),{...base,snippet:'  Linen\u0000\u202e '+ 'x'.repeat(1500)});
  assert.equal(saved.ok,true);
  const restored=restoreState(JSON.stringify(saved.state));
  assert.equal(restored.links[0].snippet?.length,1000);
  assert.match(restored.links[0].snippet!,/^Linen +x/);
  assert.doesNotMatch(restored.links[0].snippet!,/[^\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069]/);
  for(const snippet of [undefined,null,{value:'not text'},'   ']){
    const projected=projectSavedLink({...base,snippet});assert.ok(projected);
    assert.equal(Object.hasOwn(projected,'snippet'),false,'missing or malformed optional text does not invalidate the saved URL');
  }
  const legacy=initialState();legacy.links=[{...base,domain:'shop.example.com'}];
  assert.equal(restoreState(JSON.stringify(legacy)).links[0].url,base.url);
});


test('search parser derives social source from URL and never trusts a platform label',()=>{
  const parsed=parseSearchResponse({status:'ok',results:[
    {...web(),id:'ig',url:'https://www.instagram.com/p/abc/?igshid=tracking',source:'web'},
    {...web(),id:'x',url:'https://mobile.twitter.com/shop/status/123',source:'instagram'},
    {...web(),id:'spoof',url:'https://instagram.com.example.org/p/abc',source:'instagram'}],coverage:{source:'instagram',complete:true}},'عباية','ar');
  assert.deepEqual(parsed.results.map(result=>result.source),['instagram','x','web']);
  assert.equal(parsed.results[0].url,'https://www.instagram.com/p/abc/');
  assert.equal(parsed.results[2].domain,'instagram.com.example.org');
  assert.equal(parsed.coverage.source,'all');assert.equal(parsed.coverage.complete,false);
  assert.deepEqual(parsed.coverage.sources,[],'legacy metadata stays unknown');
});
test('a selected source cannot leak wrong-host results or unscoped fallback links',()=>{
  const data={status:'ok',results:[{...web(),id:'ig',url:'https://instagram.com/shop/'},web()],nextPage:2,
    externalSearch:[{provider:'Instagram',url:'https://phishing.example.org'}],coverage:{source:'all'}};
  const parsed=parseSearchResponse(data,'linen abaya','en',1,'instagram');
  assert.equal(parsed.status,'partial');assert.equal(parsed.results.length,1);assert.equal(parsed.results[0].source,'instagram');
  assert.equal(parsed.coverage.source,'instagram');assert.equal(parsed.nextPage,2);
  assert.ok(parsed.warnings.includes('source-result-filtered'));
  for(const link of parsed.externalSearch)assert.ok(new URL(link.url).searchParams.get('q')?.endsWith('site:instagram.com'));
  const websites=parseSearchResponse(data,'linen abaya','en',1,'web');
  assert.deepEqual(websites.results.map(result=>result.source),['web']);
  assert.throws(()=>parseSearchResponse({status:'ok',results:[web()]},'abaya','en',1,'x'),/INVALID_RESPONSE/,'wrong source must not masquerade as a successful empty search');
  assert.throws(()=>parseSearchResponse(data,'abaya','en',1,'tiktok' as never),/INVALID_SOURCE/);
});
test('social coverage metadata is bounded, scoped and does not invent missing source outcomes',()=>{
  const parsed=parseSearchResponse({status:'partial',results:[{...web(),id:'ig',url:'https://instagram.com/shop/'}],coverage:{
    complete:true,queries:Array.from({length:20},()=> 'q'.repeat(1000)),queriedLanguages:['ar','ar'],sources:[
      {source:'instagram',status:'partial',queriedLanguages:['ar','javascript']},
      {source:'instagram',status:'ok',queriedLanguages:['en']},
      {source:'x',status:'ok',queriedLanguages:['en']},
      {source:'all',status:'ok',queriedLanguages:['en']}] }},'عباية','ar',1,'instagram');
  assert.equal(parsed.coverage.complete,false);assert.equal(parsed.coverage.queries.length,6);assert.equal(parsed.coverage.queries[0].length,320);
  assert.deepEqual(parsed.coverage.queriedLanguages,['ar']);
  assert.deepEqual(parsed.coverage.sources,[{source:'instagram',status:'partial',queriedLanguages:['ar']}]);
});
test('duplicate normalized URLs and colliding result IDs cannot create duplicate search cards',()=>{
  const parsed=parseSearchResponse({status:'ok',results:[web(),{...web(),id:'second',url:'https://store.example.com/'},
    {...web(),url:'https://other.example.com/'},{...web(),id:'ig',url:'https://instagram.com/shop/'}]},'abaya','en');
  assert.deepEqual(parsed.results.map(result=>result.id),['web-a','ig']);
});
test('social sources cannot enter product comparison through an inspection payload',()=>{
  const envelope={status:'ok',sourceUrl:'https://store.example.com/item',observedAt:stamp,products:[product()],warnings:[]};
  assert.throws(()=>parseInspectResponse({...envelope,sourceUrl:'https://instagram.com/shop/'}),/INVALID_RESPONSE/);
  for(const axis of ['source','offer','merchant']){
    const item=product();
    if(axis==='source')item.sourceUrl='https://instagram.com/p/abc/';
    if(axis==='offer')item.offers[0].url='https://x.com/shop/status/123';
    if(axis==='merchant')item.offers[0].merchant.websiteUrl='https://twitter.com/shop';
    assert.throws(()=>parseInspectResponse({...envelope,products:[item]}),/INVALID_RESPONSE/);
  }
  const unsupported=parseInspectResponse({...envelope,status:'unsupported',sourceUrl:'https://instagram.com/shop/',products:[]});
  assert.equal(unsupported.status,'unsupported');assert.equal(unsupported.products.length,0);
});
test('mobile social inspection stays link-only without making a network request',async()=>{
  const original=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;throw new Error('Unexpected social fetch');};
  try{
    for(const url of ['https://instagram.com/p/abc/','https://x.com/shop/status/123','https://twitter.com/shop']){
      const response=await inspectProduct(url);
      assert.equal(response.status,'unsupported');assert.deepEqual(response.products,[]);assert.deepEqual(response.warnings,['social-link-only']);assert.equal(response.sourceUrl,url);
    }
    assert.equal(calls,0);
  }finally{globalThis.fetch=original;}
});
test('mobile requests and parses the selected source without relying on response labels',async()=>{
  const original=globalThis.fetch;const previous=process.env.EXPO_PUBLIC_API_URL;let requested='';let requestInit:RequestInit|undefined;
  process.env.EXPO_PUBLIC_API_URL='https://api.example.org';
  globalThis.fetch=async (input,init)=>{requested=String(input);requestInit=init;return new Response(JSON.stringify({status:'ok',results:[{...web(),url:'https://x.com/shop/status/123',source:'web'}]}),{headers:{'content-type':'application/json'}});};
  try{
    const response=await searchWeb('black abaya','en',2,undefined,'x');
    const url=new URL(requested);assert.equal(url.pathname,'/v1/search');assert.equal(url.search,'');assert.equal(requestInit?.method,'POST');assert.deepEqual(JSON.parse(String(requestInit?.body)),{q:'black abaya',language:'en',page:2,source:'x'});
    assert.equal(response.coverage.source,'x');assert.equal(response.results[0].source,'x');
    await assert.rejects(()=>searchWeb('abaya','en',1,undefined,'bad' as never),/INVALID_SOURCE/);
  }finally{globalThis.fetch=original;if(previous===undefined)delete process.env.EXPO_PUBLIC_API_URL;else process.env.EXPO_PUBLIC_API_URL=previous;}
});


test('Google result tracking cannot duplicate search cards or restored saved links',()=>{
  const clean='https://store.example.com/item?size=54&variant=sage&ref=merchant#choice';
  const tagged=clean.replace('#choice','&srsltid=one#choice');
  const another=clean.replace('#choice','&SrSlTiD=two#choice');
  const result=parseSearchResponse({status:'ok',results:[{...web(),url:tagged},{...web(),id:'same-page',url:another}]},'abaya','en');
  assert.equal(result.results.length,1);assert.equal(result.results[0].url,clean);
  const old=initialState();old.links=[{id:'old-tagged',title:'First saved',url:tagged,domain:'store.example.com',savedAt:stamp},
    {id:'old-duplicate',title:'Duplicate',url:another,domain:'store.example.com',savedAt:stamp}];
  const restored=restoreState(JSON.stringify(old));
  assert.equal(restored.links.length,1);assert.equal(restored.links[0].title,'First saved');
  const canonical=initialState();canonical.links=[{...old.links[0],url:clean}];
  assert.equal(restored.links[0].id,restoreState(JSON.stringify(canonical)).links[0].id,'restoration derives the same stable ID from tagged and canonical URLs');assert.equal(restored.links[0].url,clean);
  const saved=insertSavedLink(restored,{id:'new-id',title:'Same original',url:clean,domain:'store.example.com',savedAt:stamp});
  assert.equal(saved.ok,true);assert.equal(saved.state.links.length,1);
  const otherSize=insertSavedLink(restored,{id:'size-56',title:'Different option',url:clean.replace('size=54','size=56'),domain:'store.example.com',savedAt:stamp});
  assert.equal(otherSize.ok,true);assert.equal(otherSize.state.links.length,2,'a genuine selected size remains distinct');
});


function nearCapacityPinnedState(){
  const state=initialState();
  for(let index=0;index<40;index++){
    const item=product('capacity-'+index);
    item.offers=Array.from({length:100},(_,option)=>({...structuredClone(item.offers[0]),id:'offer-capacity-'+index+'-'+option}));
    state.products[item.id]=item;state.favoriteIds.push(item.id);
    if(utf8Bytes(JSON.stringify(state))>MAX_STATE_BYTES-5000){delete state.products[item.id];state.favoriteIds.pop();break;}
  }
  let gap=MAX_STATE_BYTES-1-utf8Bytes(JSON.stringify(state));
  for(const item of Object.values(state.products))for(const language of ['ar','en'] as const){
    const growth=Math.min(gap,4000-item.title[language].length);item.title[language]+='x'.repeat(growth);gap-=growth;
  }
  assert.equal(gap,0,'fixture fills valid bounded title fields rather than inserting extra properties');
  assert.equal(utf8Bytes(JSON.stringify(state)),MAX_STATE_BYTES-1);
  return state;
}

test('confirmation metadata remains persistable at the full original pinned-data budget',async()=>{
  const state=nearCapacityPinnedState();
  const before=JSON.stringify(state);
  assert.equal(fitState(state).ok,true);
  assert.equal(restoreStateDetailed(before).canPersist,true);
  const old=Object.values(state.products)[0];
  const marked=markProductSourceUnconfirmed(state,old)!;
  const fitted=fitState(marked);
  assert.equal(fitted.ok,true,'a status update may not fail because preserved evidence filled the original budget');
  if(!fitted.ok)throw new Error('must fit confirmation metadata');
  const addedSelections=utf8Bytes(JSON.stringify(fitted.state.selectedOfferIds))-utf8Bytes(JSON.stringify(state.selectedOfferIds));
  assert.equal(utf8Bytes(fitted.encoded)-utf8Bytes(before),35*old.offers.length+addedSelections);
  assert.ok(addedSelections>0,'the legacy favorites also retained their displayed options');
  assert.equal(JSON.stringify(state),before,'no original snapshot field was edited');
  assert.deepEqual(fitted.state.favoriteIds,state.favoriteIds);
  assert.deepEqual(Object.keys(fitted.state.products),Object.keys(state.products));
  let stored='';const queue=new PersistenceQueue({setItem:async(_key,value)=>{stored=value;},removeItem:async()=>{stored='';}});
  assert.equal(await queue.write(fitted.encoded),'written');
  const restored=restoreStateDetailed(stored);
  assert.equal(restored.canPersist,true);assert.equal(restored.hadRejectedData,false);
  assert.ok(restored.state.products[old.id].offers.every(offer=>offer.sourceConfirmation==='unconfirmed'));
  assert.deepEqual(restored.state.favoriteIds,state.favoriteIds);
  const pending=queue.write(fitted.encoded);const reset=JSON.stringify(initialState());const clearing=queue.clear(reset);
  assert.equal(await pending,'superseded');assert.equal(await clearing,true);assert.equal(stored,reset,'reserved metadata cannot cross the clear epoch barrier');
});

test('a full-budget legacy favorite state without a selection field migrates without losing evidence',async()=>{
  const legacy:Record<string,unknown>=JSON.parse(JSON.stringify(nearCapacityPinnedState()));delete legacy.selectedOfferIds;
  const products=legacy.products as Record<string,Product>;
  let gap=MAX_STATE_BYTES-1-utf8Bytes(JSON.stringify(legacy));
  for(const item of Object.values(products))for(const language of ['ar','en'] as const){
    const growth=Math.min(gap,4000-item.title[language].length);item.title[language]+='x'.repeat(growth);gap-=growth;
  }
  assert.equal(gap,0);const raw=JSON.stringify(legacy);assert.equal(utf8Bytes(raw),MAX_STATE_BYTES-1);
  const restored=restoreStateDetailed(raw);assert.equal(restored.canPersist,true);assert.equal(restored.hadRejectedData,false);
  assert.deepEqual(Object.values(restored.state.products),Object.values(products),'migration keeps every product and offer field');
  for(const id of restored.state.favoriteIds)assert.equal(restored.state.selectedOfferIds[id],products[id].offers[0].id);
  const fitted=fitState(restored.state);assert.equal(fitted.ok,true);
  if(!fitted.ok)throw new Error('full-budget legacy favorites must fit');
  assert.ok(utf8Bytes(fitted.encoded)>MAX_STATE_BYTES,'the fixture exercises reserved metadata capacity');
  let stored='';const queue=new PersistenceQueue({setItem:async(_key,value)=>{stored=value;},removeItem:async()=>{}});
  assert.equal(await queue.write(fitted.encoded),'written');
  const reloaded=restoreStateDetailed(stored);assert.equal(reloaded.canPersist,true);assert.equal(reloaded.hadRejectedData,false);
  assert.deepEqual(reloaded.state.selectedOfferIds,restored.state.selectedOfferIds);
});
test('selection metadata cannot fund extra payload or empty, malformed, oversized or dangling maps',async()=>{
  const base=nearCapacityPinnedState();
  const selections=Object.fromEntries(Object.values(base.products).map(item=>[item.id,item.offers[0].id]));
  let calls=0;const queue=new PersistenceQueue({setItem:async()=>{calls++;},removeItem:async()=>{}});
  assert.equal(await queue.write(JSON.stringify({...base,selectedOfferIds:selections})),'written');
  const first=Object.keys(base.products)[0];
  for(const value of [
    {...base,selectedOfferIds:selections,extra:'x'.repeat(100)},
    {...base,selectedOfferIds:{},extra:'x'},
    {...base,selectedOfferIds:null},
    {...base,selectedOfferIds:{[first]:42}},
    {...base,selectedOfferIds:{[first]:'x'.repeat(301)}},
    {...base,selectedOfferIds:{...selections,'missing-product':'missing-offer'}},
    {...base,selectedOfferIds:JSON.parse('{"__proto__":"invalid"}')},
    {...base,selectedOfferIds:Object.fromEntries(Array.from({length:MAX_PRODUCTS+1},(_,i)=>['absent-'+i,'offer-'+i]))},
  ]){
    const encoded=JSON.stringify(value);assert.ok(utf8Bytes(encoded)>MAX_STATE_BYTES);
    assert.equal(await queue.write(encoded),'failed');
    assert.equal(restoreStateDetailed(encoded).canPersist,false);
  }
  assert.equal(calls,1,'only the valid retained-product map reached storage');
});
test('selection credit counts escaped Unicode IDs exactly and cannot increase the original payload budget',async()=>{
  const id=String.fromCharCode(0xd800).repeat(300),offerId=String.fromCharCode(0xd801).repeat(300);
  const item=product(id);item.offers[0].id=offerId;
  const payload:Record<string,unknown>={...initialState(),products:{[id]:item},extra:''};delete payload.selectedOfferIds;
  payload.extra='x'.repeat(MAX_STATE_BYTES-utf8Bytes(JSON.stringify(payload)));
  assert.equal(utf8Bytes(JSON.stringify(payload)),MAX_STATE_BYTES);
  const exact={...payload,selectedOfferIds:{[id]:offerId}},encoded=JSON.stringify(exact);
  const metadataBytes=utf8Bytes(',"selectedOfferIds":'+JSON.stringify(exact.selectedOfferIds));
  assert.equal(utf8Bytes(encoded)-MAX_STATE_BYTES,metadataBytes);
  assert.equal(metadataBytes,20+2+2*(2+300*6)+1,'six-byte escaped code units determine the upper bound');
  let calls=0;const queue=new PersistenceQueue({setItem:async()=>{calls++;},removeItem:async()=>{}});
  assert.equal(await queue.write(encoded),'written');
  assert.equal(await queue.write(JSON.stringify({...exact,extra:String(payload.extra)+'x'})),'failed');
  assert.equal(calls,1);
});

test('confirmation headroom cannot be borrowed by extra text, invalid products or marker-shaped objects',async()=>{
  let calls=0;const queue=new PersistenceQueue({setItem:async()=>{calls++;},removeItem:async()=>{}});
  const base=initialState();const item=product();base.products[item.id]=item;base.favoriteIds=[item.id];
  for(const value of [
    {...base,extra:'x'.repeat(MAX_STATE_BYTES),unrelated:Array.from({length:1000},()=>({sourceConfirmation:'unconfirmed'}))},
    {...base,extra:'x'.repeat(MAX_STATE_BYTES),products:{[item.id]:{...item,offers:Array.from({length:101},()=>({...item.offers[0],sourceConfirmation:'unconfirmed'}))}}},
    {...base,extra:'x'.repeat(MAX_STATE_BYTES),products:{[item.id]:{...item,offers:[{...item.offers[0],sourceConfirmation:'confirmed'}]}}},
    {...base,version:2,extra:'x'.repeat(MAX_STATE_BYTES)},
  ]){
    const encoded=JSON.stringify(value);
    assert.equal(await queue.write(encoded),'failed');
    assert.equal(restoreStateDetailed(encoded).canPersist,false,'foreign/oversized originals cannot be overwritten after projection');
  }
  assert.equal(await queue.write('x'.repeat(MAX_STATE_BYTES+400*100*35+1)),'failed','absolute serialization cap remains bounded');
  assert.equal(calls,0);
});

test('generic inspection refuses a product with two different sizes using the same offer ID', () => {
  const item = twoOptions();
  item.offers[1].id = item.offers[0].id;
  const payload = { status:'ok', sourceUrl:item.sourceUrl, observedAt:stamp, products:[item], warnings:[] };
  assert.throws(() => parseInspectResponse(payload,item.sourceUrl), /INVALID_RESPONSE/);
  const result = mergeProducts(initialState(), [item]);
  assert.ok(result.ok);
  assert.deepEqual(result.accepted, []);
});

test('legacy ambiguous sizes keep both prices and destinations without silently choosing after restart or refresh', () => {
  const item = twoOptions(), [first,second] = item.offers;
  second.id = first.id;
  const third = { ...structuredClone(first), id:'legacy-option-1', variant:{size:'60'}, url:item.sourceUrl+'?size=60' };
  const independent = twoOptions('independent'), state = initialState();
  item.offers.push(third);
  state.products = { [item.id]:item, [independent.id]:independent };
  state.favoriteIds = [independent.id,item.id]; state.compareIds = [item.id];
  state.targets[item.id] = { id:'target',productId:item.id,offerId:second.id,merchantId:second.merchant.id,
    sourceUrl:second.url,identity:second.identity,variant:second.variant,destination:'Riyadh',targetTotalHalalas:20000,createdAt:stamp };
  state.selectedOfferIds = { [independent.id]: independent.offers[1].id, [item.id]:first.id };
  for (const explicit of [true,false]) {
    if (!explicit) delete state.selectedOfferIds[item.id];
    const restored = restoreStateDetailed(JSON.stringify(state));
    assert.equal(restored.canPersist,true);
    const saved = restoreState(JSON.stringify(restored.state));
    assert.deepEqual(saved.favoriteIds,state.favoriteIds);
    assert.deepEqual(saved.compareIds,state.compareIds);
    assert.equal(saved.selectedOfferIds[independent.id], independent.offers[1].id);
    assert.equal(resolveProductOffer(saved.products[item.id],saved.selectedOfferIds[item.id]).selectionMissing,true);
    assert.equal(saved.products[item.id].offers[2].id,third.id);
    assert.deepEqual(saved.products[item.id].offers.map(o => [o.variant.size,o.url,o.price.amountHalalas]),
      item.offers.map(o => [o.variant.size,o.url,o.price.amountHalalas]));
    const fixed = saved.products[item.id].offers[1];
    assert.equal(saved.targets[item.id].offerId,fixed.id);
    const chosen = chooseProductOffer(saved,item.id,fixed.id)!;
    assert.equal(resolveProductOffer(chosen.products[item.id], chosen.selectedOfferIds[item.id]).offer?.url, second.url);
    const refreshed = mergeProducts(saved,[{...item,offers:[second,third]}]);
    assert.ok(refreshed.ok);
    assert.equal(refreshed.accepted.length,1);
    assert.equal(resolveProductOffer(refreshed.state.products[item.id],refreshed.state.selectedOfferIds[item.id]).selectionMissing,true);
  }
  state.selectedOfferIds[item.id] = third.id;
  assert.equal(restoreState(JSON.stringify(state)).selectedOfferIds[item.id],third.id);
  state.selectedOfferIds[item.id] = 'legacy-option-2';
  state.targets[item.id].offerId = 'legacy-option-3';
  const missing = restoreState(JSON.stringify(state));
  assert.equal(resolveProductOffer(missing.products[item.id],missing.selectedOfferIds[item.id]).selectionMissing,true);
  assert.ok(missing.products[item.id].offers.every(o => o.id !== missing.targets[item.id].offerId));
});


test('explicit centimetre product and target lengths survive restoration without inventing a second unit', () => {
  const state=initialState(), item=twoOptions();
  item.offers[1].variant.lengthCm=143;
  state.products[item.id]=item;state.selectedOfferIds[item.id]=item.offers[1].id;
  state.favoriteIds=[item.id];state.compareIds=[item.id];state.measurements.lengthCm='140';
  const selected=item.offers[1];
  state.targets[item.id]={id:'length-target',productId:item.id,offerId:selected.id,merchantId:selected.merchant.id,
    sourceUrl:selected.url,identity:selected.identity,variant:selected.variant,destination:'Riyadh',targetTotalHalalas:35000,createdAt:stamp};
  const restored=restoreStateDetailed(JSON.stringify(state));
  assert.equal(restored.canPersist,true);assert.equal(restored.hadRejectedData,false);
  assert.deepEqual(restored.state.products[item.id].offers[1].variant,selected.variant);
  assert.deepEqual(restored.state.targets[item.id].variant,selected.variant);
  assert.equal(restored.state.measurements.lengthCm,'140');
  assert.equal(restored.state.selectedOfferIds[item.id],selected.id);
  const dual={...state.targets[item.id],variant:{...selected.variant,lengthInches:56}};
  assert.equal(projectTarget(dual,item.id),null);
  const legacy={...state.targets[item.id],variant:{size:'56',lengthInches:56}};
  assert.deepEqual(projectTarget(legacy,item.id)?.variant,legacy.variant);
});
