import {POPULARITY_SOURCES, popularityWeekStart, POPULARITY_MAX_ITEMS, emptyPopularityFeed,
  parsePopularityFeed, popularityProductUrl, popularityImageUrl, popularityText} from '../vendor/nulaya/packages/core/popularity.ts';

import {readPopularityPage, popularityRetryFloor, laterPopularityFloor, popularityWait} from './popularity-access-policy.mjs';

const STORAGE_KEY = 'nulaya-popularity-v1';
const MAX_STORED_BYTES = 48_000;
const TIMEOUT_MS = 12_000;
const LEGACY_TITLE_LIMIT = 240;
const COLLECTION_HEADING = /(?:الأكثر\s*مبيع|الافضل\s*مبيع|الأفضل\s*مبيع|best\s*sell)/i;
const UNDER_ABAYA = /(?:\bunder[\s-]+abaya\b|تحت\s+(?:ال)?عباي[ةه])/i;
const ABAYA = /(?:عباي[ةه]|عبايات|\babaya\b)/i;

function parseStoredPopularityFeed(feed, now) {
  try {return parsePopularityFeed(feed, now);}
  catch (error) {
    if (error.message !== 'INVALID_POPULARITY_ITEM' || !Array.isArray(feed?.sources)) throw error;
    let recoveredTitle = false;
    const sources = feed.sources.map(source => !Array.isArray(source?.items) ? source : {...source,
      items: source.items.map(item => {
        const title = item?.title;
        if (typeof title !== 'string' || title.length !== LEGACY_TITLE_LIMIT || !title.endsWith(' ')) return item;
        // Older refreshes could clip an already-clean title immediately after a space.
        const cleaned = title.slice(0, -1);
        if (popularityText(title) !== cleaned) return item;
        recoveredTitle = true;
        return {...item, title: cleaned};
      })});
    if (!recoveredTitle) throw error;
    return parsePopularityFeed({...feed, sources}, now);
  }
}

/** Structured HTML parser: only cards under a merchant's explicit best-seller heading. */
export async function parsePopularityHtml(html, source) {
  const sections = [], sectionStack = [];
  let card, heading, anchor;
  const parser = new HTMLRewriter()
    .on('.shopify-section', {element(e) {
      const section = {headings: [], cards: []};
      sections.push(section); sectionStack.push(section);
      e.onEndTag(() => {sectionStack.pop();});
    }})
    .on('.shopify-section h1, .shopify-section h2', {
      element(e) {heading = {text: '', section: sectionStack.at(-1)}; const own = heading;
        e.onEndTag(() => {own.section?.headings.push(popularityText(own.text)); if (heading === own) heading = undefined;});},
      text(chunk) {if (heading && heading.text.length < 500) heading.text += chunk.text;}
    })
    .on('.shopify-section product-card', {element(e) {
      card = {links: [], imageUrl: undefined}; const own = card;
      sectionStack.at(-1)?.cards.push(own);
      e.onEndTag(() => {if (card === own) card = undefined;});
    }})
    .on('.shopify-section product-card a[href]', {
      element(e) {
        if (!card) return;
        const url = popularityProductUrl(e.getAttribute('href'), source.id);
        const cls = e.getAttribute('class') || '', ref = e.getAttribute('ref') || '';
        if (!url || !(/product-card__(?:link|title)/.test(cls) || ref === 'productTitleLink')) return;
        anchor = {url, text: '', owner: card}; const own = anchor;
        e.onEndTag(() => {own.owner.links.push({url: own.url, title: popularityText(own.text).trimEnd()});
          if (anchor === own) anchor = undefined;});
      },
      text(chunk) {if (anchor && anchor.text.length < 500) anchor.text += chunk.text;}
    })
    .on('.shopify-section product-card img', {element(e) {
      if (card && !card.imageUrl) card.imageUrl = popularityImageUrl(e.getAttribute('src'), source.id);
    }});
  await parser.transform(new Response(html, {headers: {'content-type': 'text/html; charset=utf-8'}})).arrayBuffer();
  const matching = sections.filter(s => s.headings.some(h => COLLECTION_HEADING.test(h)));
  const items = [], seen = new Set();
  for (const entry of matching.flatMap(s => s.cards)) {
    const link = entry.links.find(l => l.title && ABAYA.test(l.title) && !UNDER_ABAYA.test(l.title));
    if (!link || seen.has(link.url)) continue;
    seen.add(link.url);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(link.url));
    const hash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
    items.push({id: 'popular-' + source.id + '-' + hash, title: link.title, url: link.url,
      ...(entry.imageUrl ? {imageUrl: entry.imageUrl} : {})});
    if (items.length === POPULARITY_MAX_ITEMS) break;
  }
  if (!items.length) throw new Error('Popularity collection could not be verified.');
  return items;
}
/** One durable weekly attempt per source, including failures; public reads never fetch merchants. */
export class WeeklyPopularity {
  constructor(storage, transport = request => fetch(request), now = () => Date.now(), initialFeed = emptyPopularityFeed()) {
    this.storage = storage; this.transport = transport; this.now = now; this.inflight = null; this.initialFeed = initialFeed;
  }
  decodeState(raw, now) {
    const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
    const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
    const knownSource = id => POPULARITY_SOURCES.some(source => source.id === id);
    if (!time(now)) throw new Error('Popularity clock unavailable.');
    if (raw === undefined) return {v: 2, feed: parsePopularityFeed(this.initialFeed, now), attempts: {}, pending: {}, cooldowns: {}, cachePolicies: {}};
    if (!record(raw) || ![1, 2].includes(raw.v) || new TextEncoder().encode(JSON.stringify(raw)).byteLength > MAX_STORED_BYTES ||
        !record(raw.attempts) || Object.keys(raw).some(key => !(raw.v === 1 ? ['v', 'feed', 'attempts'] : ['v', 'feed', 'attempts', 'pending', 'cooldowns', 'cachePolicies']).includes(key)))
      throw new Error('Popularity state unavailable.');
    const feed = parseStoredPopularityFeed(raw.feed, now);
    for (const [id, at] of Object.entries(raw.attempts))
      if (!knownSource(id) || !time(at) || at > now) throw new Error('Popularity attempt state invalid.');
    // v1 is read without a write. The next admitted refresh upgrades in the same
    // storage key; old code rejects v2 instead of discarding active restrictions.
    const pending = raw.v === 1 ? {} : raw.pending, cooldowns = raw.v === 1 ? {} : raw.cooldowns;
    if (!record(pending) || !record(cooldowns)) throw new Error('Popularity access state unavailable.');
    for (const [id, at] of Object.entries(pending))
      if (!knownSource(id) || !time(at) || raw.attempts[id] !== at) throw new Error('Popularity pending state invalid.');
    for (const [id, until] of Object.entries(cooldowns))
      if (!knownSource(id) || until !== 'indefinite' && !time(until)) throw new Error('Popularity cooldown state invalid.');
    const cachePolicies = raw.v === 1 ? {} : raw.cachePolicies ?? {};
    if (!record(cachePolicies)) throw new Error('Popularity cache state unavailable.');
    for (const [id, policy] of Object.entries(cachePolicies))
      if (!knownSource(id) || !record(policy) || Object.keys(policy).length !== 2 ||
          !time(policy.freshUntil) || typeof policy.staleAllowed !== 'boolean') throw new Error('Popularity cache state invalid.');
    return {v: 2, feed, attempts: {...raw.attempts}, pending: {...pending}, cooldowns: {...cooldowns}, cachePolicies: structuredClone(cachePolicies)};
  }
  async writeState(tx, state) {
    if (new TextEncoder().encode(JSON.stringify(state)).byteLength > MAX_STORED_BYTES) throw new Error('Popularity storage bound.');
    await tx.put(STORAGE_KEY, state);
  }
  async observeRestriction(source, status, retryAfter) {
    const until = popularityRetryFloor(status, retryAfter, this.now());
    if (until === undefined) return;
    // Retry the identical metadata write once. Never replay the merchant request
    // or recompute a shorter restriction from a later clock observation.
    let failure;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.storage.transaction(async tx => {
          const state = this.decodeState(await tx.get(STORAGE_KEY), this.now());
          const later = laterPopularityFloor(state.cooldowns[source.id], until);
          await this.writeState(tx, {...state, cooldowns: {...state.cooldowns, [source.id]: later}});
        });
        return;
      } catch (error) {failure = error;}
    }
    throw failure;
  }
  async settleAttempt(source, attempt) {
    await this.storage.transaction(async tx => {
      const state = this.decodeState(await tx.get(STORAGE_KEY), this.now());
      if (state.pending[source.id] !== attempt) return;
      const pending = {...state.pending}; delete pending[source.id];
      await this.writeState(tx, {...state, pending});
    });
  }
  async state() {return this.decodeState(await this.storage.get(STORAGE_KEY), this.now());}
  async read() {
    const state = await this.state(), now = this.now();
    return {...state.feed, sources: state.feed.sources.map(source => {
      const policy = state.cachePolicies[source.id];
      if (!policy || now < policy.freshUntil || source.status === 'unavailable') return source;
      return policy.staleAllowed ? {...source, status: 'stale'}
        : {...source, status: 'unavailable', checkedAt: null, items: []};
    })};
  }
  async refresh() {
    if (this.inflight) return this.inflight;
    const job = this.performRefresh(); this.inflight = job;
    try {return await job;} finally {if (this.inflight === job) this.inflight = null;}
  }
  async performRefresh() {
    for (const source of POPULARITY_SOURCES) {
      const now = this.now();
      // Claim before either robots or page I/O. Terminal transport rejection is
      // settled below; a crash, an unresolved dispatch or failed restriction write
      // remains closed across replacement until reviewed operator reconciliation.
      const admitted = await this.storage.transaction(async tx => {
        const state = this.decodeState(await tx.get(STORAGE_KEY), now);
        const previous = state.attempts[source.id], until = state.cooldowns[source.id];
        if (state.pending[source.id] !== undefined || until === 'indefinite' || until > now ||
            previous !== undefined && popularityWeekStart(previous) === popularityWeekStart(now)) return false;
        const at = new Date(now).toISOString();
        const feed = {...state.feed, sources: state.feed.sources.map(item => item.id === source.id
          ? {...item, status: item.items.length ? 'stale' : 'unavailable', lastAttemptAt: at} : item)};
        await this.writeState(tx, {...state, attempts: {...state.attempts, [source.id]: now},
          pending: {...state.pending, [source.id]: now}, feed});
        return true;
      });
      if (!admitted) continue;
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      let unknownRequest = false, finished = false;
      try {
        const observation = await readPopularityPage(source, {transport: this.transport, signal, now: this.now,
          beforeRequest: () => {unknownRequest = true;},
          onRequestFailure: async () => {
            unknownRequest = false;
            if (finished) await this.settleAttempt(source, now);
          },
          onResponse: async (status, retryAfter) => {
            // Persist a known floor even if this is a late transport completion.
            // Never clear pending when that write failed or could not be observed.
            await this.observeRestriction(source, status, retryAfter);
            unknownRequest = false;
            if (finished) await this.settleAttempt(source, now);
          }});
        const items = await popularityWait(parsePopularityHtml(observation.html, source), signal);
        if (signal.aborted || observation.cachePolicy.freshUntil <= this.now()) continue;
        await popularityWait(this.storage.transaction(async tx => {
          const rawState = await tx.get(STORAGE_KEY);
          const checkedNow = this.now();
          const state = this.decodeState(rawState, checkedNow);
          if (state.attempts[source.id] !== now || state.pending[source.id] !== now) throw new Error('Popularity attempt changed.');
          const at = new Date(now).toISOString();
          const sources = state.feed.sources.map(item => item.id === source.id
            ? {id: source.id, status: 'current', checkedAt: at, lastAttemptAt: at, items} : item);
          const feed = parsePopularityFeed({...state.feed, sources}, checkedNow);
          const next = {...state, cachePolicies: {...state.cachePolicies, [source.id]: observation.cachePolicy}, feed};
          await this.writeState(tx, next);
        }), signal);
      } catch { /* Retain the original evidence date. No retry or weaker access path. */ }
      finally {
        finished = true;
        if (!unknownRequest) {
          try {await popularityWait(this.settleAttempt(source, now), AbortSignal.timeout(2000));}
          catch { /* The pre-I/O marker remains closed on failed settlement. */ }
        }
      }
    }
    return this.read();
  }
}
