/**
 * Retained ProductDetail regression using actual TSX and installed ReactDOM.
 * Native views/navigation/network are deterministic boundaries, not device proof.
 * Optional env: NULAYA_PLAYWRIGHT_ROOT, NULAYA_CHROMIUM_EXECUTABLE,
 * NULAYA_PRODUCT_TEST_OUTPUT, NULAYA_PRODUCT_SOURCE (earlier TSX for baseline).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const mobile=path.join(root,'apps/mobile');
const deps=process.env.NULAYA_REACT_DEPS_ROOT||path.join(mobile,'node_modules');
const requireDeps=createRequire(path.join(deps,'__retained_product_test__.cjs'));
const ts=requireDeps('typescript');
const {chromium}=process.env.NULAYA_PLAYWRIGHT_ROOT?requireDeps(process.env.NULAYA_PLAYWRIGHT_ROOT):requireDeps('playwright');
const productPath=path.join(mobile,'src/app/product/[id].tsx');
const productText=fs.readFileSync(process.env.NULAYA_PRODUCT_SOURCE||productPath,'utf8');
const stubPrefix='@retained-fixture/';
const fixtureImports={
 '../../components/action-notice-region':'notice','react-native':'native','expo-router':'router',
 '../../lib/store':'store','../../lib/clock':'clock','../../lib/use-sar-price':'price',
 '../../lib/api':'api','../../lib/actions':'actions','../../components/ui':'ui',
 '../../components/product':'product','../../components/product-gallery':'gallery',
 '../../components/search-copy':'search-copy','../../components/fit-notes':'fit',
 '../../components/delivery-destination':'delivery',
};
const stubs={
 native:"const React=require('react');exports.View=({children})=>React.createElement('div',null,children);exports.Platform={OS:'ios'};exports.useWindowDimensions=()=>({width:390,height:852,fontScale:1,scale:1});exports.AccessibilityInfo={announceForAccessibility:text=>window.fixture.announcements.push(text)};",
 router:"const React=require('react');exports.useLocalSearchParams=()=>({id:window.fixture.routeId});exports.useFocusEffect=callback=>React.useEffect(callback,[callback]);exports.router={push(){},replace(){}};",
 store:"const React=require('react');const p=require("+JSON.stringify(path.join(mobile,'src/lib/persistence.ts'))+");exports.Context=React.createContext(null);exports.useApp=()=>React.useContext(exports.Context);exports.resolveProductOffer=p.resolveProductOffer;",
 clock:"exports.useClock=()=>window.fixture.now;",
 price:"exports.useSarPrice=offer=>({amountText:offer?'SAR '+offer.price.amountHalalas/100:''});",
 api:"exports.inspectProduct=(url,signal)=>new Promise((resolve,reject)=>{const item={url,signal,resolve,reject};window.fixture.requests.push(item);signal.addEventListener('abort',()=>{window.fixture.aborted++;if(!window.fixture.ignoreAbort)reject(new DOMException('Aborted','AbortError'));},{once:true});});",
 actions:"exports.openPage=async()=>true;exports.sharePage=async()=>false;",
 ui:[
  "const React=require('react');const h=React.createElement;const Box=({children})=>h('div',null,children);",
  "for(const name of ['Screen','Row','Txt','Card'])exports[name]=Box;",
  "const button=p=>h('button',{type:'button','aria-label':p.label,disabled:!!(p.disabled||p.busy||p.loading),onClick:p.onPress},p.label);",
  "for(const name of ['Button','IconButton','Pill'])exports[name]=button;exports.Icon=()=>null;",
  "exports.PageHeader=p=>h('header',null,h('h1',null,p.title),p.action);exports.SectionTitle=p=>h('h2',null,p.title);",
  "exports.Notice=p=>h('div',{'data-notice':true},p.title,p.body);exports.EmptyState=p=>h('div',null,h('h2',null,p.title),h('p',null,p.body));",
  "exports.Field=p=>h('input',{'aria-label':p.accessibilityLabel,placeholder:p.placeholder,value:p.value,onChange:e=>p.onChangeText(e.target.value)});",
 ].join('\n'),
 product:"const React=require('react');exports.productTitle=(p,l)=>p.title[l];exports.Price=({offer})=>React.createElement('span',null,'SAR '+offer.price.amountHalalas/100);exports.FreshnessLabel=()=>null;exports.AvailabilityLabel=()=>null;exports.OfferCheckedAt=()=>null;",
 notice:"const React=require('react');exports.ActionNoticeRegion=({children})=>React.createElement('div',null,children);",
 gallery:"exports.ProductGallery=()=>null;",
 'search-copy':"const React=require('react');exports.SearchCopy=({children})=>React.createElement('span',null,children);",
 fit:"exports.FitNotes=()=>null;exports.GarmentLengthComparison=()=>null;",delivery:"exports.DeliveryDestination=()=>null;",
};
const modules=new Map();
function resolveModule(spec,from){
 if(from===productPath&&Object.hasOwn(fixtureImports,spec))return stubPrefix+fixtureImports[spec];
 if(spec.startsWith(stubPrefix)||path.isAbsolute(spec))return spec;
 if(spec.startsWith('.')){
  const base=path.resolve(path.dirname(from),spec);
  for(const p of [base,base+'.ts',base+'.tsx',base+'.js',path.join(base,'index.ts'),path.join(base,'index.js')])
   if(fs.existsSync(p)&&fs.statSync(p).isFile())return p;
  throw new Error('Cannot resolve '+spec+' from '+from);
 }
 return requireDeps.resolve(spec);
}
function include(id){
 if(modules.has(id))return;
 modules.set(id,'');
 let text=id.startsWith(stubPrefix)?stubs[id.slice(stubPrefix.length)]:id===productPath?productText:fs.readFileSync(id,'utf8');
 if(text===undefined)throw new Error('Missing fixture '+id);
 if(/\.tsx?$/.test(id))text=ts.transpileModule(text,{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 text=text.replace(/\brequire\((['"])([^'"]+)\1\)/g,(_,q,spec)=>{const target=resolveModule(spec,id);include(target);return 'require('+JSON.stringify(target)+')';});
 modules.set(id,text);
}
const reactId=resolveModule('react',productPath),domId=resolveModule('react-dom/client',productPath);
const persistenceId=path.join(mobile,'src/lib/persistence.ts'),themeId=path.join(mobile,'src/lib/theme.ts');
[productPath,reactId,domId,persistenceId,themeId].forEach(include);
const prelude="const process={env:{NODE_ENV:'development'}};const modules={"+[...modules].map(([id,code])=>JSON.stringify(id)+':function(module,exports,require){\n'+code+'\n}').join(',')+"};\n"+
"const cache={};function require(id){if(cache[id])return cache[id].exports;const m=cache[id]={exports:{}};if(!modules[id])throw new Error('Missing module '+id);modules[id](m,m.exports,require);return m.exports;}";
const entry=[
 "const React=require("+JSON.stringify(reactId)+"),{createRoot}=require("+JSON.stringify(domId)+");",
 "const Product=require("+JSON.stringify(productPath)+").default;",
 "const {Context}=require("+JSON.stringify(stubPrefix+'store')+");",
 "const {initialState,restoreStateDetailed,resolveProductOffer}=require("+JSON.stringify(persistenceId)+");",
 "const {light,dark}=require("+JSON.stringify(themeId)+");",
 "const stamp=new Date().toISOString();",
 "function item(id){const url='https://shop.example.org/abaya/'+id;return {id,title:{ar:'قطعة اختبار '+id,en:'Fixture '+id},brand:'Fixture',category:'abaya',sourceUrl:url,observedAt:stamp,",
 "offers:[{id:'offer-'+id,productId:id,merchant:{id:'fixture-shop',name:{ar:'متجر اختبار',en:'Fixture shop'},websiteUrl:'https://shop.example.org'},url,",
 "identity:{brand:'Fixture',mpn:'model-'+id},variant:{color:'Black',size:'56'},price:{amountHalalas:20000,currency:'SAR',vat:'included'},",
 "shipping:{amountHalalas:1000,destination:'SA'},availability:'in-stock',observedAt:stamp,verification:'merchant-page'}]};}",
 "const state=initialState();state.language='en';state.themeMode='light';state.products.a=item('a');state.products.b=item('b');",
 "state.selectedOfferIds.a='offer-a';state.selectedOfferIds.b='offer-b';",
 "if(restoreStateDetailed(JSON.stringify(state)).hadRejectedData)throw new Error('Invalid synthetic product state');",
 "window.fixture={routeId:'a',now:Date.now(),requests:[],aborted:0,ignoreAbort:false,addProductsCalls:0,announcements:[],epoch:0,state};",
 "function context(){return {state:fixture.state,dataEpoch:fixture.epoch,theme:fixture.state.themeMode==='dark'?dark:light,rtl:fixture.state.language==='ar',",
 "t:(ar,en)=>fixture.state.language==='ar'?ar:en,",
 "beginProductInspection:()=>({epoch:fixture.epoch,products:fixture.state.products}),",
 "addProducts:()=>{fixture.addProductsCalls++;throw new Error('Unexpected refresh completion')},markProductSourceUnconfirmed:()=>false,setFavorite:()=>'updated',setCompared:()=>true,setTarget:()=>true,setSelectedOffer:()=>true,",
 "getProductSelection(id){const product=fixture.state.products[id];if(!product)return undefined;",
 "return {epoch:fixture.epoch,product,...resolveProductOffer(product,fixture.state.selectedOfferIds[id])};},",
 "getSelectedOffer:id=>fixture.state.products[id]?resolveProductOffer(fixture.state.products[id],fixture.state.selectedOfferIds[id]).offer:undefined};}",
 "const root=createRoot(document.getElementById('root'));",
 "window.rerender=()=>root.render(React.createElement(Context.Provider,{value:context()},React.createElement(Product)));",
 "window.changeFixture=(change)=>{",
 "if(change.routeId!==undefined)fixture.routeId=change.routeId;if(change.epoch!==undefined)fixture.epoch=change.epoch;",
 "if(change.removeProducts)fixture.state={...fixture.state,products:{},targets:{},favoriteIds:[],compareIds:[],selectedOfferIds:{}};",
 "if(change.restoreProducts)fixture.state={...fixture.state,products:{a:item('a'),b:item('b')},selectedOfferIds:{a:'offer-a',b:'offer-b'}};",
 "if(change.theme)fixture.state={...fixture.state,themeMode:change.theme};window.rerender();};",
 "window.rerender();",
].join('\n');
const bundle=prelude+'\n'+entry;
const html='<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>';
const server=createServer((req,res)=>{
 if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle);}
 else{res.setHeader('Content-Type','text/html');res.end(html);}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
const results=[],browserErrors=[],externalRequests=[];
async function newPage(){
 const context=await browser.newContext();
 await context.route('**/*',route=>{
  if(route.request().url().startsWith(origin+'/'))return route.continue();
  externalRequests.push(route.request().url());return route.abort();
 });
 const page=await context.newPage();page.setDefaultTimeout(5000);
 page.on('pageerror',error=>browserErrors.push(error.message));
 await page.goto(origin);
 await page.getByRole('button',{name:'Set your target price',exact:true}).waitFor();
 return {page,context};
}
async function dirty(page){
 await page.getByRole('button',{name:'Set your target price',exact:true}).click();
 await page.getByRole('textbox',{name:'Target total in SAR',exact:true}).fill('913.37');
 await page.getByRole('button',{name:'Update product details',exact:true}).click();
 assert.equal(await page.getByRole('button',{name:'Update product details',exact:true}).isDisabled(),true);
 assert.equal(await page.evaluate(()=>fixture.requests.length),1);
}
async function inspectReset(page,label){
 await page.waitForFunction(()=>window.fixture.aborted===1);
 const values={
  targetDraftVisible:await page.getByRole('textbox',{name:'Target total in SAR',exact:true}).count()!==0,
  updateDisabled:await page.getByRole('button',{name:'Update product details',exact:true}).isDisabled(),
  aborted:await page.evaluate(()=>fixture.aborted),
 };
 results.push({name:label,passed:!values.targetDraftVisible&&!values.updateDisabled&&values.aborted===1,values});
}
try{
 browser=await chromium.launch({headless:true,...(process.env.NULAYA_CHROMIUM_EXECUTABLE?{executablePath:process.env.NULAYA_CHROMIUM_EXECUTABLE}:{})});
 {
  const {page,context}=await newPage();
  await dirty(page);
  await page.evaluate(()=>changeFixture({theme:'dark'}));
  const retained=await page.getByRole('textbox',{name:'Target total in SAR',exact:true}).inputValue();
  results.push({name:'Same identity and epoch preserve edits on ordinary rerender',passed:retained==='913.37'&&await page.getByRole('button',{name:'Update product details',exact:true}).isDisabled(),value:retained});
  await page.evaluate(()=>changeFixture({epoch:1,removeProducts:true}));
  await page.getByText('This item is not on this device',{exact:true}).waitFor();
  await page.evaluate(()=>changeFixture({restoreProducts:true}));
  await page.getByText('Fixture a',{exact:true}).waitFor();
  await inspectReset(page,'Deletion epoch clears retained draft and interrupted refresh');
  await context.close();
 }
 {
  const {page,context}=await newPage();
  await dirty(page);
  await page.evaluate(()=>changeFixture({routeId:'b'}));
  await page.getByText('Fixture b',{exact:true}).waitFor();
  await inspectReset(page,'Another product cannot inherit draft or busy state');
  await context.close();
 }
 {
  const {page,context}=await newPage();
  await page.getByRole('button',{name:'Share item',exact:true}).click();
  await page.getByText('Sharing could not open. Try again.',{exact:true}).waitFor();
  await page.evaluate(()=>changeFixture({epoch:1,removeProducts:true}));
  await page.getByText('This item is not on this device',{exact:true}).waitFor();
  await page.evaluate(()=>changeFixture({restoreProducts:true}));
  await page.getByRole('button',{name:'Set your target price',exact:true}).waitFor();
  results.push({name:'Deletion epoch clears obsolete notices',passed:await page.getByText('Sharing could not open. Try again.',{exact:true}).count()===0});
  await context.close();
 }
 {
  const {page,context}=await newPage();
  await page.evaluate(()=>{fixture.ignoreAbort=true;});
  await dirty(page);
  await page.evaluate(()=>changeFixture({epoch:1,removeProducts:true}));
  await page.getByText('This item is not on this device',{exact:true}).waitFor();
  await page.waitForFunction(()=>fixture.aborted===1);
  await page.evaluate(()=>changeFixture({restoreProducts:true}));
  await page.getByText('Fixture a',{exact:true}).waitFor();
  await page.evaluate(async()=>{fixture.requests[0].resolve({products:[fixture.state.products.a]});await Promise.resolve();await Promise.resolve();});
  const values={
   addProductsCalls:await page.evaluate(()=>fixture.addProductsCalls),
   updateDisabled:await page.getByRole('button',{name:'Update product details',exact:true}).isDisabled(),
   targetDraftVisible:await page.getByRole('textbox',{name:'Target total in SAR',exact:true}).count()!==0,
   lateNoticeVisible:await page.getByText(/Product details updated\.|Refresh failed\./).count()!==0,
  };
  results.push({name:'A late response ignoring abort cannot restore old state after deletion',passed:values.addProductsCalls===0&&!values.updateDisabled&&!values.targetDraftVisible&&!values.lateNoticeVisible,values});
  await context.close();
 }
}catch(error){results.push({name:'Harness execution',passed:false,error:String(error.stack||error)});}
finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
const receipt={at:new Date().toISOString(),sourceSha256:createHash('sha256').update(productText).digest('hex'),
 reactVersion:requireDeps('react/package.json').version,typescriptVersion:ts.version,results,browserErrors,externalRequests,
 actualProductTSX:true,realReactReconciliation:true,nativeViewsAndNavigationStubbed:true,nativeAcceptance:false};
if(process.env.NULAYA_PRODUCT_TEST_OUTPUT){fs.mkdirSync(path.dirname(process.env.NULAYA_PRODUCT_TEST_OUTPUT),{recursive:true});fs.writeFileSync(process.env.NULAYA_PRODUCT_TEST_OUTPUT,JSON.stringify(receipt,null,2)+'\n');}
console.log(JSON.stringify(receipt,null,2));
if(results.some(result=>!result.passed)||browserErrors.length||externalRequests.length)process.exitCode=1;
