import {type WebResult} from './api';
import React,{createContext,useCallback,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {useColorScheme} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {light,dark,type Theme} from './theme';
import {type Product,type Offer,isSafeEntityId,sanitizeUrl,cleanQuery} from './domain';
import {CITIES,STORAGE_KEY,initialState,restoreStateDetailed,fitState,mergeProducts,markProductSourceUnconfirmed as markSourceUnconfirmed,projectTarget,insertSavedLink,
  sanitizeMeasurements,resolveProductOffer,chooseProductOffer,setProductCompared,PersistenceQueue,type State,type Measurements,type PriceTarget} from './persistence';
import {productInspectionIsCurrent,type ProductInspectionSnapshot,type ProductOfferObservation} from './product-refresh';
export {restoreState,resolveProductOffer} from './persistence';
export type {State,Measurements,SavedLink,PriceTarget} from './persistence';

type ProductInspectionContext=Readonly<{epoch:number;products:ProductInspectionSnapshot}>;
type ProductSelection=Readonly<{epoch:number;product:Product;offer:Offer|undefined;selectionMissing:boolean}>;

type AppContextValue={
  state:State;theme:Theme;rtl:boolean;ready:boolean;fontsReady:boolean;storageError:boolean;storageRestoreError:boolean;retryingStorageRestore:boolean;dataEpoch:number;
  retryStorageRestore:()=>Promise<boolean>;
  t:(ar:string,en:string)=>string;setPreferences:(p:Partial<Pick<State,'language'|'themeMode'|'city'>>)=>void;
  addHistory:(q:string)=>void;clearHistory:()=>Promise<boolean>;beginProductInspection:()=>ProductInspectionContext;addProducts:(p:Product[],inspection:ProductInspectionContext,observations?:readonly ProductOfferObservation[])=>Product[]|null;
  markProductSourceUnconfirmed:(expected:Product,expectedEpoch:number)=>boolean;
  setFavorite:(id:string,included:boolean)=>'updated'|'full'|'unavailable';setCompared:(id:string,included:boolean,offerId?:string)=>boolean;clearCompare:()=>boolean;
  setSelectedOffer:(productId:string,offerId:string)=>boolean;getProductSelection:(productId:string)=>ProductSelection|undefined;
  saveLink:(r:WebResult|{id:string;title:string;url:string;snippet?:string})=>boolean;removeLink:(id:string)=>boolean;setMeasurements:(m:Measurements)=>boolean;
  setTarget:(productId:string,target:PriceTarget|null)=>boolean;clearAll:()=>Promise<boolean>;
};
const Context=createContext<AppContextValue|null>(null);

export function AppProvider({children,fontsReady=true}:{children:React.ReactNode;fontsReady?:boolean}){
  const [state,setState]=useState<State>(initialState);
  const stateRef=useRef<State>(state);
  const [ready,setReady]=useState(false);const readyRef=useRef(false);
  const [storageError,setStorageError]=useState(false);
  const [storageRestoreError,setStorageRestoreError]=useState(false);
  const [retryingStorageRestore,setRetryingStorageRestore]=useState(false);
  const restoreRetry=useRef<Promise<boolean>|null>(null);
  const restoreRequired=useRef(false);
  const explicitPersistenceState=useRef<State|null>(null);
  const [dataEpoch,setDataEpoch]=useState(0);
  const mounted=useRef(true);const canPersist=useRef(true);
  const [queue]=useState(()=>new PersistenceQueue(AsyncStorage));
  const system=useColorScheme();

  useEffect(()=>{
    let active=true;mounted.current=true;const revision=queue.revision;
    AsyncStorage.getItem(STORAGE_KEY).then(raw=>{
      if(!active||!mounted.current||queue.revision!==revision)return;
      const restored=restoreStateDetailed(raw);
      canPersist.current=restored.canPersist;stateRef.current=restored.state;setState(restored.state);
      setStorageError(restored.hadRejectedData||!restored.canPersist);
      restoreRequired.current=!restored.canPersist;
      setStorageRestoreError(!restored.canPersist);
    }).catch(()=>{if(active&&mounted.current&&queue.revision===revision){canPersist.current=false;restoreRequired.current=true;setStorageError(true);setStorageRestoreError(true);}})
      .finally(()=>{if(active&&mounted.current){readyRef.current=true;setReady(true);}});
    return()=>{active=false;mounted.current=false;};
  },[queue]);

  const retryStorageRestore=useCallback(():Promise<boolean>=>{
    if(restoreRetry.current)return restoreRetry.current;
    if(!readyRef.current||!restoreRequired.current||queue.isClearing)return Promise.resolve(false);
    const revision=queue.revision;
    setRetryingStorageRestore(true);
    const retry=AsyncStorage.getItem(STORAGE_KEY).then(raw=>{
      // A later deletion owns the new epoch. A late read must never restore its data.
      if(!mounted.current||queue.revision!==revision)return false;
      const restored=restoreStateDetailed(raw);
      canPersist.current=restored.canPersist;stateRef.current=restored.state;setState(restored.state);
      setStorageError(restored.hadRejectedData||!restored.canPersist);
      restoreRequired.current=!restored.canPersist;
      setStorageRestoreError(!restored.canPersist);
      return restored.canPersist&&!restored.hadRejectedData;
    }).catch(()=>{
      if(mounted.current&&queue.revision===revision){restoreRequired.current=true;setStorageError(true);setStorageRestoreError(true);}
      return false;
    }).finally(()=>{
      if(restoreRetry.current===retry)restoreRetry.current=null;
      if(mounted.current)setRetryingStorageRestore(false);
    });
    restoreRetry.current=retry;
    return retry;
  },[queue]);

  useEffect(()=>{
    if(!ready||state!==stateRef.current||state===explicitPersistenceState.current||!canPersist.current||queue.isClearing)return;
    const fitted=fitState(state);
    if(!fitted.ok)return;
    const revision=queue.revision;
    void queue.write(fitted.encoded).then(result=>{
      if(!mounted.current||queue.revision!==revision||result==='superseded')return;
      setStorageError(result==='failed');
    });
  },[state,ready,queue]);

  const commit=useCallback((next:(current:State)=>State):boolean=>{
    if(dataEpoch!==queue.revision||!readyRef.current||queue.isClearing)return false;
    if(!canPersist.current){setStorageError(true);return false;}
    const candidate=next(stateRef.current);const fitted=fitState(candidate);
    if(!fitted.ok){setStorageError(true);return false;}
    stateRef.current=fitted.state;setState(fitted.state);return true;
  },[dataEpoch,queue]);
  const rtl=state.language==='ar';
  const theme=state.themeMode==='dark'||(state.themeMode==='system'&&system==='dark')?dark:light;
  const t=useCallback((ar:string,en:string)=>rtl?ar:en,[rtl]);
  const value=useMemo<AppContextValue>(()=>({state,theme,rtl,ready,fontsReady,storageError,storageRestoreError,retryingStorageRestore,retryStorageRestore,dataEpoch,t,
    setPreferences:p=>{commit(s=>({...s,
      ...(p.language==='ar'||p.language==='en'?{language:p.language}:{}),
      ...(p.themeMode==='light'||p.themeMode==='dark'||p.themeMode==='system'?{themeMode:p.themeMode}:{}),
      ...(typeof p.city==='string'&&CITIES.includes(p.city as typeof CITIES[number])?{city:p.city}:{})}));},
    addHistory:q=>{const clean=cleanQuery(q);if(clean)commit(s=>({...s,history:[clean,...s.history.filter(x=>x!==clean)].slice(0,12)}));},
    clearHistory:async()=>{
      if(!commit(s=>({...s,history:[]})))return false;
      const fitted=fitState(stateRef.current);
      if(!fitted.ok){setStorageError(true);return false;}
      const revision=queue.revision;
      // This operation needs a durable acknowledgment. Avoid a duplicate effect write.
      explicitPersistenceState.current=stateRef.current;
      const result=await queue.write(fitted.encoded);
      if(!mounted.current||queue.revision!==revision||result==='superseded')return false;
      setStorageError(result==='failed');
      return result==='written';
    },
    beginProductInspection:()=>({epoch:dataEpoch,products:stateRef.current.products}),
    addProducts:(products,inspection,observations)=>{
      if(dataEpoch!==queue.revision||!inspection||inspection.epoch!==dataEpoch)return null;
      if(!Array.isArray(products)||!readyRef.current||queue.isClearing||!canPersist.current){setStorageError(true);return null;}
      if(!productInspectionIsCurrent(inspection.products,stateRef.current.products,products))return null;
      const result=mergeProducts(stateRef.current,products,observations);
      if(!result.ok){if(result.reason==='capacity')setStorageError(true);return null;}
      if(!result.accepted.length)return null;
      stateRef.current=result.state;setState(result.state);return result.accepted;
    },
    markProductSourceUnconfirmed:(expected,expectedEpoch)=>{
      if(expectedEpoch!==queue.revision)return false;
      const next=markSourceUnconfirmed(stateRef.current,expected);
      return next!==null&&commit(()=>next);
    },
    setFavorite:(id,included)=>{
      const current=stateRef.current;
      if(dataEpoch!==queue.revision||!isSafeEntityId(id)||!Object.hasOwn(current.products,id))return 'unavailable';
      if(current.favoriteIds.includes(id)===included)return 'updated';
      if(included&&current.favoriteIds.length>=200)return 'full';
      const favoriteIds=included?[id,...current.favoriteIds]:current.favoriteIds.filter(item=>item!==id);
      return commit(s=>({...s,favoriteIds}))?'updated':'unavailable';
    },
    setCompared:(id,included,offerId)=>{
      if(dataEpoch!==queue.revision)return false;
      const current=stateRef.current;
      const result=setProductCompared(current,id,included,offerId);
      return result.ok&&(result.state===current||commit(()=>result.state));
    },
    clearCompare:()=>commit(s=>({...s,compareIds:[]})),
    setSelectedOffer:(id,offerId)=>{
      const selected=chooseProductOffer(stateRef.current,id,offerId);
      return selected!==null&&commit(()=>selected);
    },
    getProductSelection:id=>{
      const current=stateRef.current;
      if(!isSafeEntityId(id)||!Object.hasOwn(current.products,id))return undefined;
      const product=current.products[id];
      return{epoch:queue.revision,product,...resolveProductOffer(product,current.selectedOfferIds[id])};
    },
    saveLink:r=>{
      if(!r||typeof r!=='object')return false;
      const result=insertSavedLink(stateRef.current,{id:r.id,title:r.title,url:r.url,snippet:r.snippet,savedAt:new Date().toISOString()});
      if(!result.ok){setStorageError(true);return false;}
      return commit(()=>result.state);
    },
    removeLink:id=>isSafeEntityId(id)&&commit(s=>({...s,links:s.links.filter(x=>x.id!==id)})),
    setMeasurements:measurements=>commit(s=>({...s,measurements:sanitizeMeasurements(measurements)})),
    setTarget:(id,target)=>{
      const current=stateRef.current;if(!isSafeEntityId(id)||!Object.hasOwn(current.products,id))return false;
      if(target===null)return commit(s=>{const targets=Object.assign(Object.create(null),s.targets);delete targets[id];return{...s,targets};});
      const supplied=projectTarget(target,id);if(!supplied)return false;
      const offer=current.products[id].offers.find(o=>o.id===supplied.offerId&&o.merchant.id===supplied.merchantId&&sanitizeUrl(o.url)===sanitizeUrl(supplied.sourceUrl));
      if(!offer||resolveProductOffer(current.products[id],current.selectedOfferIds[id]).offer?.id!==offer.id)return false;
      if(!Object.hasOwn(current.targets,id)&&Object.keys(current.targets).length>=100){setStorageError(true);return false;}
      const locked:PriceTarget={...supplied,identity:{...offer.identity},variant:{...offer.variant},destination:current.city};
      return commit(s=>({...s,selectedOfferIds:Object.assign(Object.create(null),s.selectedOfferIds,{[id]:offer.id}),
        targets:Object.assign(Object.create(null),s.targets,{[id]:locked})}));
    },
    clearAll:async()=>{
      if(dataEpoch!==queue.revision)return false;
      const before=stateRef.current;const reset={...initialState(),language:before.language,themeMode:before.themeMode};
      const cleared=queue.clear(JSON.stringify(reset));
      restoreRequired.current=false;
      setStorageRestoreError(false);
      setDataEpoch(queue.revision);
      stateRef.current=reset;setState(reset);
      const success=await cleared;canPersist.current=success;
      if(mounted.current)setStorageError(!success);
      if(!success)throw new Error('STORAGE_CLEAR_FAILED');
      return true;
    },
  }),[state,theme,rtl,ready,fontsReady,storageError,storageRestoreError,retryingStorageRestore,retryStorageRestore,dataEpoch,t,commit,queue]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useApp(){const c=useContext(Context);if(!c)throw new Error('AppProvider missing');return c;}
