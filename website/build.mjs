#!/usr/bin/env node
/** Dependency-free static renderer. Preview is local-only; publication requires completed, reviewed inputs. */
import { readFile, writeFile, mkdir, mkdtemp, cp, rm, rename } from 'node:fs/promises';
import { dirname, resolve, relative, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { copy } from './content.mjs';
import { policySections, resolveReleasePolicy } from './policy.mjs';
import { publicHttps } from './public-url.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const preview = args.includes('--preview');
const publish = args.includes('--publish');
const configIndex = args.indexOf('--config');
const allowed = new Set(['--preview', '--publish', '--config']);
const extra = args.filter((arg, i) => !allowed.has(arg) && !(configIndex >= 0 && i === configIndex + 1));
if (preview === publish || extra.length || (configIndex !== -1 && (!args[configIndex + 1] || args[configIndex + 1].startsWith('--')))) {
  console.error('Usage: node website/build.mjs --preview | --publish [--config path/to/site.config.json]');
  process.exit(2);
}

const hash = value => createHash('sha256').update(value).digest('hex');
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const templateMarker = /\b(?:todo|tbd|placeholder|your[-_][\w-]+)\b|قيد الإعداد/i;
const unfinishedValue = /^(?:pending\b.*|replace\b.*|example|test|غير محدد|لاحقًا|لاحقا)[.!]?$/i;
const templateLabel = /^your\s+(?:(?:company|controller|operator)(?:\s+name)?|country|retention(?:\s+(?:period|rule|policy))?|(?:[\w-]+\s+){1,8}here)[.!]?$/i;
const placeholderIdentity = /\b(?:pending|replace|example|test)\b|\byour\s|غير محدد|لاحقًا|لاحقا/i;
function completeCopy(value) {
  if (typeof value !== 'string' || value.length > 4000) return false;
  const text = value.trim();
  return text.length >= 3 && !templateMarker.test(text) && !unfinishedValue.test(text) && !templateLabel.test(text);
}
const complete = value => completeCopy(value) && !placeholderIdentity.test(value);
const bilingual = (value, validate = completeCopy) => value && validate(value.ar) && validate(value.en);
function email(value) {
  if (typeof value !== 'string' || value.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)) return false;
  return !templateMarker.test(value) && !placeholderIdentity.test(value) && !!publicHttps(`https://${value.split('@')[1]}`);
}
function mailto(address) {
  const [local, domain] = address.split('@');
  return `mailto:${encodeURIComponent(local)}@${domain}`;
}
function renderInline(text) {
  const expression = /\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|`([^`]+)`/g;
  let result = '', end = 0;
  for (const match of text.matchAll(expression)) {
    result += escape(text.slice(end, match.index));
    if (match[3] !== undefined) result += `<code>${escape(match[3])}</code>`;
    else {
      const url = new URL(match[2]);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Policy contains an invalid external link.');
      result += `<a href="${escape(url.href)}" rel="noreferrer">${escape(match[1])}</a>`;
    }
    end = match.index + match[0].length;
  }
  return result + escape(text.slice(end));
}
function publicationErrors(config) {
  const errors = [];
  const require = (ok, key) => { if (!ok) errors.push(key); };
  const site = publicHttps(config.siteUrl);
  require(site && site.pathname === '/' && !site.search && !site.hash, 'siteUrl: real HTTPS origin');
  require(email(config.supportEmail), 'supportEmail: monitored real email');
  require(complete(config.controller?.name), 'controller.name');
  require(bilingual(config.controller?.country, complete), 'controller.country: Arabic and English');
  require(email(config.controller?.privacyEmail), 'controller.privacyEmail');
  require(['disabled', 'live'].includes(config.adsMode), 'adsMode: actual release mode, disabled or live');
  const providers = config.processors;
  require(Array.isArray(providers) && providers.length > 0 && providers.length <= 20, 'processors: complete deployed provider list');
  if (Array.isArray(providers)) {
    for (const [i, provider] of providers.entries()) {
      require(complete(provider?.name), `processors[${i}].name`);
      require(['hosting', 'search', 'advertising', 'currency'].includes(provider?.kind), `processors[${i}].kind`);
      require(bilingual(provider?.purpose), `processors[${i}].purpose: Arabic and English`);
      require(publicHttps(provider?.privacyUrl), `processors[${i}].privacyUrl`);
    }
    for (const kind of ['hosting', 'search', ...(config.adsMode === 'live' ? ['advertising'] : [])]) {
      require(providers.some(provider => provider?.kind === kind), `processors: missing ${kind} provider`);
    }
  }
  for (const key of ['searchQueries', 'inspectedUrls', 'serverLogs', 'supportRequests']) {
    require(bilingual(config.retention?.[key]), `retention.${key}: Arabic and English period/rule`);
  }
  require(bilingual(config.requestHandling), 'requestHandling: Arabic and English process');
  require(complete(config.policy?.releaseSource), 'policy.releaseSource: reviewed release policy within website/');
  require(/^[a-f0-9]{64}$/.test(config.policy?.reviewedSha256 ?? ''), 'policy.reviewedSha256');
  const reviewDate = config.policy?.reviewedAt;
  require(/^\d{4}-\d{2}-\d{2}$/.test(reviewDate ?? '') && !Number.isNaN(Date.parse(reviewDate)) && new Date(reviewDate).toISOString().slice(0,10) === reviewDate, 'policy.reviewedAt: valid YYYY-MM-DD');
  return errors;
}

const configPath = configIndex === -1 ? resolve(root, 'site.config.json') : resolve(args[configIndex + 1]);
let config = {};
try { config = JSON.parse(await readFile(configPath, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  if (publish) {
    console.error('Publication blocked: site.config.json is missing. Copy the example and complete the real owner/provider/retention fields. No publish output was written.');
    process.exit(1);
  }
}
if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Site config must be a JSON object.');
if (publish) {
  const errors = publicationErrors(config);
  if (errors.length) {
    console.error(`Publication blocked; complete and verify these fields:\n${errors.map(e => `- ${e}`).join('\n')}\nNo publish output was written.`);
    process.exit(1);
  }
}

let policyPath = resolve(root, '../docs/PRIVACY.md');
if (publish) {
  policyPath = await resolveReleasePolicy(root, config.policy.releaseSource);
}
const policy = await readFile(policyPath, 'utf8');
const policySha256 = hash(policy);
if (publish && policySha256 !== config.policy.reviewedSha256) throw new Error('Publication blocked: reviewed policy hash does not match the release policy.');
if (publish && /\b(?:draft|development|release blocker|before public release)\b|مسودة|تطويري|متطلب قبل الإطلاق/i.test(policy)) {
  throw new Error('Publication blocked: release policy still contains development/pending-release language.');
}
const parsedPolicy = {ar: policySections(policy, 'ar'), en: policySections(policy, 'en')};
const template = await readFile(resolve(root, 'templates/page.html'), 'utf8');
const routes = {ar:{help:'index.html',privacy:'privacy/index.html'},en:{help:'en/index.html',privacy:'en/privacy/index.html'}};
const output = resolve(root, preview ? 'dist' : 'build');
const stage = await mkdtemp(resolve(root, '.build-'));
const pages = [];

function contact(language, c) {
  return `<section class="contact-box" aria-labelledby="contact-title"><h2 id="contact-title">${escape(c.contactTitle)}</h2><p>${escape(c.contactIntro)}</p>${preview
    ? `<p class="pending">${escape(c.contactPending)}</p>`
    : `<a class="button-link" href="${escape(mailto(config.supportEmail))}">${escape(c.contactAction)}</a><p><bdi dir="ltr">${escape(config.supportEmail)}</bdi></p><p>${escape(c.contactHint)}</p>`}</section>`;
}
function helpContent(language, c, base) {
  const groups = structuredClone(c.groups);
  if (publish) {
    if (config.adsMode === 'disabled') {
      const adChoices = language === 'ar' ? ' أو خيارات Google الإعلانية' : ' or Google’s advertising choices';
      groups[2].faqs[2][1] = groups[2].faqs[2][1].replace(adChoices, '');
      groups[3].faqs[2] = language === 'ar'
        ? ['هل يطلب هذا الإصدار الموافقة على الإعلانات؟', 'الإعلانات متوقفة في هذا الإصدار. لا يبدأ التطبيق إجراءات موافقة الإعلانات ولا يطلب لافتة إعلانية.']
        : ['Does this release request advertising consent?', 'Advertising is disabled in this release. The app does not start its advertising-consent flow or request a banner.'];
    }
    groups[3].faqs[1][1] = config.adsMode === 'disabled'
      ? language === 'ar' ? 'الإعلانات متوقفة في هذا الإصدار. لا تتطلب أدوات التسوق مشاهدة إعلان.' : 'Advertising is disabled in this release. Shopping tools do not require watching an ad.'
      : language === 'ar' ? 'قد يظهر إعلان واحد موضّح في الاكتشاف عندما تسمح خيارات الخصوصية بطلبه. أدوات التسوق لا تتطلب مشاهدة إعلان. الإعلانات غير المخصّصة قد تعالج معرّفات وبيانات اتصال وتشخيص، كما يوضح إشعار الخصوصية.' : 'One labelled banner may appear on Discover when the privacy flow permits it. Shopping tools do not require watching an ad. Non-personalized advertising can still process identifiers, connection information and diagnostics, as explained in the privacy notice.';
  }
  const links = groups.map(group => `<li><a href="#${group.id}">${escape(group.title)}</a></li>`).join('');
  return `<div class="wrap"><section class="hero" aria-labelledby="page-title"><div><p class="eyebrow">${escape(c.helpEyebrow)}</p><h1 id="page-title">${escape(c.helpTitle)}</h1><p class="lead">${escape(c.helpIntro)}</p><a class="button-link" href="#topics">${escape(c.helpAction)}</a></div><aside class="brand-portrait" aria-label="${escape(c.brand)}"><img src="${base}assets/icon.png" alt="" width="176" height="176"><p>${escape(c.heroNote)}</p></aside></section><nav id="topics" class="topic-links" aria-label="${escape(c.topics)}">${groups.map((group, i) => `<a class="topic-link" href="#${group.id}"><span class="topic-number" aria-hidden="true">${new Intl.NumberFormat(language === 'ar' ? 'ar-SA' : 'en').format(i + 1)}</span><span>${escape(group.title)}</span></a>`).join('')}</nav><div class="help-layout"><aside class="section-nav"><h2>${escape(c.questions)}</h2><ul>${links}</ul></aside><div>${groups.map((group, index) => `<section class="faq-group" id="${group.id}" aria-labelledby="${group.id}-title"><h2 id="${group.id}-title">${escape(group.title)}</h2><p class="section-intro">${escape(group.intro)}</p><div class="faq-list">${group.faqs.map(([question, answer], i) => `<details${index === 0 && i === 0 ? ' open' : ''}><summary>${escape(question)}</summary><div class="answer"><p>${escape(answer)}</p></div></details>`).join('')}</div></section>`).join('')}${contact(language, c)}</div></div></div>`;
}
function operations(language, c) {
  if (preview) return '';
  const definitions = [
    [c.controller, escape(config.controller.name)],
    [c.country, escape(config.controller.country[language])],
    [c.privacyContact, `<a href="${escape(mailto(config.controller.privacyEmail))}"><bdi dir="ltr">${escape(config.controller.privacyEmail)}</bdi></a>`],
  ];
  return `<section class="policy-operations"><h2>${escape(c.operationsTitle)}</h2><dl>${definitions.map(([label,value]) => `<dt>${escape(label)}</dt><dd>${value}</dd>`).join('')}</dl><h3>${escape(c.providers)}</h3><ul>${config.processors.map(provider => `<li><strong>${escape(provider.name)}</strong> — ${escape(provider.purpose[language])}. <a href="${escape(provider.privacyUrl)}" rel="noreferrer">${escape(c.providerPolicy)}</a></li>`).join('')}</ul><h3>${escape(c.retention)}</h3><dl>${Object.entries(c.retentionLabels).map(([key,label]) => `<dt>${escape(label)}</dt><dd>${escape(config.retention[key][language])}</dd>`).join('')}</dl><h3>${escape(c.requests)}</h3><p>${escape(config.requestHandling[language])}</p></section>`;
}
function privacyContent(language, c) {
  const sections = parsedPolicy[language];
  const date = publish ? new Intl.DateTimeFormat(language === 'ar' ? 'ar-SA' : 'en-GB', {dateStyle:'long',calendar:'gregory',timeZone:'UTC'}).format(new Date(config.policy.reviewedAt)) : c.policyDate;
  return `<div class="wrap"><section class="hero privacy-hero" aria-labelledby="page-title"><p class="eyebrow">${escape(c.policyLabel)} · ${escape(date)}</p><h1 id="page-title">${escape(c.privacyTitle)}</h1><p class="lead">${escape(c.privacyIntro)}</p></section><div class="policy-layout"><nav class="section-nav" aria-label="${escape(c.privacyContents)}"><h2>${escape(c.privacyContents)}</h2><ul>${sections.map((section,i) => `<li><a href="#policy-${i + 1}">${escape(section.title)}</a></li>`).join('')}</ul></nav><div>${preview ? `<aside class="policy-draft"><h2>${escape(c.policyDraftTitle)}</h2><p>${escape(c.policyDraft)}</p></aside>` : ''}<article>${sections.map((section,i) => `<section class="policy-section" id="policy-${i + 1}" aria-labelledby="policy-title-${i + 1}"><h2 id="policy-title-${i + 1}">${escape(section.title)}</h2>${section.paragraphs.map(p => `<p>${renderInline(p)}</p>`).join('')}</section>`).join('')}</article>${operations(language,c)}</div></div></div>`;
}

try {
  await mkdir(resolve(stage,'assets'), {recursive:true});
  await cp(resolve(root,'assets'),resolve(stage,'assets'),{recursive:true});
  await cp(resolve(root,'site.css'),resolve(stage,'assets/site.css'));
  await cp(resolve(root,'site.js'),resolve(stage,'assets/site.js'));
  const appAds = await readFile(resolve(root,'public/app-ads.txt')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    if (publish && config.adsMode === 'live') throw new Error('Live advertising requires a verified public/app-ads.txt.');
    return null;
  });
  if (appAds) {
    if (!/^google\.com, pub-\d{16}, DIRECT, [a-f0-9]{16}\r?\n?$/.test(appAds.toString('utf8'))) throw new Error('Existing app-ads.txt has an unexpected format. Verify it against the publisher account.');
    await writeFile(resolve(stage,'app-ads.txt'),appAds);
  }
  for (const language of ['ar','en']) for (const page of ['help','privacy']) {
    const c = copy[language], file = routes[language][page], alternate = language === 'ar' ? 'en' : 'ar';
    const from = posix.dirname(file);
    const href = target => posix.relative(from,target) || 'index.html';
    const base = from === '.' ? './' : '../'.repeat(from.split('/').length);
    const values = {
      lang:language,direction:language === 'ar' ? 'rtl':'ltr',base,
      title:escape(`${page === 'help' ? c.help : c.privacy} — ${c.brand}`),
      description:escape(page === 'help' ? c.helpDescription:c.privacyDescription),
      robots:preview ? '<meta name="robots" content="noindex, nofollow, noarchive">':'',
      skip:escape(c.skip), previewBanner:preview ? `<div class="preview-banner" role="note"><strong>${escape(c.preview)}</strong><span>${escape(c.previewBody)}</span></div>`:'',
      helpHref:href(routes[language].help),privacyHref:href(routes[language].privacy),
      homeLabel:escape(c.homeLabel),brandName:escape(c.brand),brandCaption:escape(c.brandCaption),
      navLabel:escape(c.navLabel),helpCurrent:page === 'help' ? 'aria-current="page"':'',privacyCurrent:page === 'privacy' ? 'aria-current="page"':'',
      helpLabel:escape(c.help),privacyLabel:escape(c.privacy),alternateHref:href(routes[alternate][page]),
      alternateLang:alternate,alternateDirection:alternate === 'ar' ? 'rtl':'ltr',alternateLabel:alternate === 'ar' ? 'العربية':'English',
      themeLabel:escape(c.theme),systemLabel:escape(c.system),lightLabel:escape(c.light),darkLabel:escape(c.dark),
      content:page === 'help' ? helpContent(language,c,base):privacyContent(language,c),
      footerCopy:escape(c.footer),footerNavLabel:escape(c.footerNav),topLabel:escape(c.top),sitePreferenceNote:escape(c.sitePreference),
    };
    const html = template.replace(/\{\{(\w+)\}\}/g,(_,key) => { if (!(key in values)) throw new Error(`Unknown template field: ${key}`); return values[key]; });
    if (html.includes('{{')) throw new Error('Unresolved template content.');
    await mkdir(dirname(resolve(stage,file)),{recursive:true});
    await writeFile(resolve(stage,file),html);
    pages.push({path:file,language,direction:values.direction,sha256:hash(html)});
  }
  await writeFile(resolve(stage,'robots.txt'),preview ? 'User-agent: *\nDisallow: /\n':'User-agent: *\nAllow: /\n');
  const receipt = {mode:preview ? 'local-preview':'publication-candidate',builtAt:new Date().toISOString(),policySource:relative(resolve(root,'..'),policyPath),policySha256,policySections:{ar:parsedPolicy.ar.length,en:parsedPolicy.en.length},appAdsSha256:appAds ? hash(appAds) : null,pages,publiclyDeployed:false};
  await writeFile(resolve(stage,'build-manifest.json'),JSON.stringify(receipt,null,2)+'\n');
  await rm(output,{recursive:true,force:true});
  await rename(stage,output);
  console.log(JSON.stringify({mode:receipt.mode,output,policySha256,pages:pages.length,appAdsPreserved:!!appAds,publiclyDeployed:false},null,2));
} catch (error) {
  await rm(stage,{recursive:true,force:true});
  throw error;
}
