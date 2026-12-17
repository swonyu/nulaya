import test from 'node:test';
import assert from 'node:assert/strict';
import type { Product } from '../../../../packages/core/index.ts';
import { initialState, resolveProductOffer } from './persistence.ts';
import { compareGarmentLength, garmentLengthDifferenceText } from './garment-length-comparison.ts';
import { detailListedLengthText, variantLengthText } from './product-detail-evidence.ts';
import { sanitizeMeasurements } from './measurements.ts';
import { componentHooks, compileComponent, elements } from './component-state-test-harness.ts';

function fixture(): Product {
  const item: Product = { id: 'length-case', title: { ar: 'مثال قياس', en: 'Measurement example' },
    sourceUrl: 'https://shop.example.org/length-case', observedAt: '2026-11-18T00:00:00Z', offers: [] };
  item.offers = [
    { size: 'M', color: 'Black', lengthCm: 143 },
    { size: '56', color: 'Black' },
    { size: 'L', color: 'Brown', lengthInches: 56 },
  ].map((variant, index) => ({
    id: 'length-' + index, productId: item.id, url: item.sourceUrl + '?variant=' + index,
    identity: { merchantSku: 'length-' + index }, variant,
    merchant: { id: 'shop', name: { ar: 'المتجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
    price: { amountHalalas: 20000, currency: 'SAR', vat: 'unknown' }, shipping: { amountHalalas: null },
    availability: 'unknown', verification: 'merchant-page', observedAt: item.observedAt,
  }));
  return item;
}

test('140 cm reference versus the exact selected 143 cm option yields 3 cm without changing evidence', () => {
  const item=fixture(), before=JSON.stringify(item);
  const result=compareGarmentLength(item,item.offers[0],'140');
  assert.equal(result.status,'known');if(result.status!=='known')throw new Error('Expected explicit length');
  assert.equal(result.differenceCm,3);assert.equal(result.referenceCm,140);
  assert.deepEqual(result.listed,{value:143,unit:'cm',centimeters:143});
  assert.equal(garmentLengthDifferenceText(result,'en'),'3 cm longer than your saved abaya');
  assert.equal(garmentLengthDifferenceText(result,'ar'),'أطول بـ٣ سم من عبايتك المحفوظة');
  assert.equal(JSON.stringify(item),before);
  assert.equal(detailListedLengthText(result.listed,'ar'),'١٤٣ سم');
});

test('explicit inches are converted before subtraction; original units remain visible', () => {
  const item=fixture(), result=compareGarmentLength(item,item.offers[2],'١٤٠');
  assert.equal(result.status,'known');if(result.status!=='known')throw new Error('Expected inch length');
  assert.ok(Math.abs(result.differenceCm-2.24)<1e-10);
  assert.equal(garmentLengthDifferenceText(result,'en'),'About 2.24 cm longer than your saved abaya');
  assert.equal(garmentLengthDifferenceText(result,'ar'),'أطول بحوالي ٢٫٢٤ سم من عبايتك المحفوظة');
  assert.equal(detailListedLengthText(result.listed,'en'),'56 in · about 142.24 cm');
  assert.equal(variantLengthText(item.offers[2].variant,'en'),'56″');
  assert.equal(variantLengthText(item.offers[0].variant,'en',true),'143 centimeters');
  assert.equal(variantLengthText(item.offers[1].variant,'en'),'');
});

test('Arabic cm display isolates the exact number and unit without changing speech or evidence', () => {
  for (const value of [143, 143.25]) {
    const variant = Object.freeze({ size: 'M', color: 'Black', lengthCm: value });
    const before = JSON.stringify(variant);
    const display = variantLengthText(variant, 'ar');
    assert.equal(display, '\u2067' + String(value) + '\u00a0سم\u2069');
    assert.equal(display.slice(1, -1).replace('\u00a0', ' '), String(value) + ' سم');
    assert.equal(variantLengthText(variant, 'ar', true), String(value) + ' سم');
    assert.equal(variantLengthText(variant, 'en'), String(value) + ' cm');
    assert.equal(variantLengthText(variant, 'en', true), String(value) + ' centimeters');
    assert.equal(JSON.stringify(variant), before);
  }
  assert.equal(variantLengthText({ lengthCm: 1 }, 'en', true), '1 centimeter');
  assert.equal(variantLengthText({ size: '56' }, 'ar'), '');
  assert.equal(variantLengthText({ lengthInches: 56 }, 'ar'), '56″');
  assert.equal(variantLengthText({ lengthInches: 56 }, 'ar', true), '56 بوصة');
});

test('unknown, removed, foreign, changed-URL and unconfirmed selections cannot borrow another length', () => {
  const item=fixture(), known=structuredClone(item.offers[0]);
  assert.equal(compareGarmentLength(item,item.offers[1],'140').status,'length-missing');
  for(const candidate of [undefined,{...known,productId:'foreign'},{...known,url:known.url+'&other=true'}]) {
    assert.equal(compareGarmentLength(item,candidate,'140').status,'selection-missing');
  }
  item.offers[0].variant={size:'M'};
  assert.equal(compareGarmentLength(item,known,'140').status,'length-missing','Current canonical evidence wins over a stale object.');
  item.offers[0].variant={lengthCm:143};item.offers[0].sourceConfirmation='unconfirmed';
  assert.equal(compareGarmentLength(item,known,'140').status,'source-unconfirmed');
  item.offers=item.offers.slice(1);
  assert.equal(compareGarmentLength(item,known,'140').status,'selection-missing');
  assert.equal(compareGarmentLength(item,resolveProductOffer(item,known.id).offer,'140').status,'selection-missing');
});

test('cleared or invalid references remove the delta immediately; same, shorter and tiny differences stay accurate', () => {
  const item=fixture();
  for(const reference of ['', ' ', '140cm','1e2','999',undefined,null]) {
    assert.deepEqual(compareGarmentLength(item,item.offers[0],reference),{status:'reference-missing'});
  }
  const same=compareGarmentLength(item,item.offers[0],'۱۴۳');
  assert.equal(same.status,'known');if(same.status!=='known')throw new Error('Expected equality');
  assert.equal(garmentLengthDifferenceText(same,'en'),'Same listed length as your saved abaya');
  const shorter=compareGarmentLength(item,item.offers[0],'146');
  assert.equal(shorter.status,'known');if(shorter.status!=='known')throw new Error('Expected shorter');
  assert.equal(garmentLengthDifferenceText(shorter,'en'),'3 cm shorter than your saved abaya');
  item.offers[0].variant.lengthCm=140.001;
  const tiny=compareGarmentLength(item,item.offers[0],'140');
  assert.equal(tiny.status,'known');if(tiny.status!=='known')throw new Error('Expected tiny delta');
  assert.equal(garmentLengthDifferenceText(tiny,'en'),'Less than 0.01 cm longer than your saved abaya');
});

function componentHarness(language: 'ar'|'en') {
  const hooks=componentHooks(),state=initialState(),item=fixture(),opened:string[]=[];
  state.language=language;state.measurements.lengthCm='140';
  let selected=item.offers[0];
  const app=()=>({state,theme:{},t:(ar:string,en:string)=>state.language==='ar'?ar:en});
  const compiled=compileComponent('../components/fit-notes.tsx',{
    react:hooks.react,'react-native':{View:'View'},'expo-router':{router:{push:(path:string)=>opened.push(path)}},
    '../lib/store':{useApp:app},'../lib/measurements':{sanitizeMeasurements},
    '../lib/garment-length-comparison':{compareGarmentLength,garmentLengthDifferenceText},
    '../lib/product-detail-evidence':{detailListedLengthText},
    './ui':Object.fromEntries(['Button','Card','Icon','Row','Txt'].map(name=>[name,name])),
  });
  return {state,item,opened,select(index:number){selected=item.offers[index];},
    render(){return hooks.render(compiled.GarmentLengthComparison,{product:item,selectedOffer:selected});}};
}
const text=(tree:any)=>elements(tree).flatMap(node=>node.children.filter(child=>typeof child==='string')).join(' ');
for(const language of ['ar','en'] as const) {
  test('actual length component drops stale comparison on option/reference changes and retains Guide: '+language,()=>{
    const view=componentHarness(language),before=JSON.stringify(view.state);
    let tree=view.render();
    assert.ok(elements(tree).some(node=>node.props.testID==='garment-length-known'));
    assert.ok(text(tree).includes(language==='ar'?'أطول بـ٣ سم':'3 cm longer'));
    assert.equal(JSON.stringify(view.state),before,'Rendering must not persist or transmit a derived comparison.');
    view.select(1);tree=view.render();
    assert.ok(!elements(tree).some(node=>node.props.testID==='garment-length-known'));
    assert.ok(text(tree).includes(language==='ar'?'لا يوجد طول مدوّن':'no listed garment length'));
    view.select(0);view.state.measurements.lengthCm='';tree=view.render();
    assert.ok(!elements(tree).some(node=>node.props.testID==='garment-length-known'));
    assert.ok(text(tree).includes(language==='ar'?'احفظي طول عبايتك':'Save your abaya'));
    view.state.measurements.lengthCm='140';tree=view.render();
    assert.ok(elements(tree).some(node=>node.props.testID==='garment-length-known'));
    const guide=elements(tree).find(node=>node.type==='Button');assert.ok(guide);guide.props.onPress();
    assert.deepEqual(view.opened,['/guide']);
    view.item.offers[0].sourceConfirmation='unconfirmed';tree=view.render();
    assert.ok(!elements(tree).some(node=>node.props.testID==='garment-length-known'));
  });
}


test('49 inches equals a 124.46 cm reference without erasing a genuine 0.001 cm difference', () => {
  const item=fixture();item.offers[2].variant={lengthInches:49};
  const equal=compareGarmentLength(item,item.offers[2],'124.46');
  assert.equal(equal.status,'known');if(equal.status!=='known')throw new Error('Expected known length');
  assert.equal(equal.differenceCm,0);
  assert.equal(garmentLengthDifferenceText(equal,'en'),'Same listed length as your saved abaya');
  assert.equal(garmentLengthDifferenceText(equal,'ar'),'بالطول المدوّن نفسه لعبايتك المحفوظة');
  item.offers[0].variant={lengthCm:124.461};
  const tiny=compareGarmentLength(item,item.offers[0],'124.46');
  assert.equal(tiny.status,'known');if(tiny.status!=='known')throw new Error('Expected a genuine difference');
  assert.ok(tiny.differenceCm>0);
  assert.equal(garmentLengthDifferenceText(tiny,'en'),'Less than 0.01 cm longer than your saved abaya');
});
