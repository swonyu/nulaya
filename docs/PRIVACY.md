# Nulaya privacy notice / إشعار خصوصية نولايا

Draft for local review. This example describes a possible deployment. The public source has no configured operator, live advertising, external search provider or hosted support service. Review each section against the actual build and service before publishing.

## English

### What Nulaya does

Nulaya helps you discover abayas, inspect product information and compare shopping options. Browsing does not require creating an account. Purchases take place on the independent shop's website; Nulaya does not collect payment-card details or process orders.

### Information kept on your device

The app stores your language, appearance and selected city; recent searches; saved product information and links; comparison selections; optional garment measurements; and target-price notes. These are stored in the app's local storage. This storage is not represented as a separate encrypted vault. Operating-system or device backups may include it, depending on your settings. The web preview uses browser storage with equivalent local preferences.

Measurements are optional garment reference notes. The current app does not upload them as part of searching. No GPS permission, contact-book access or photo-library access is needed for the implemented shopping flows.

### Information processed when you search

When connected, a search sends the words you enter, the search language and the source choice (all sources, websites, Instagram or X) to Nulaya's service, configured to run on Cloudflare Workers. Cloudflare handles those inputs and connection information such as your IP address and request metadata. The service uses the client IP address to limit excessive requests. It sends search phrases, language and source filters to Tavily to find publicly indexed results. The search requests do not include your saved items, garment measurements or target-price notes. Nulaya handles each Tavily search separately and keeps no shared cache of its results. When Tavily’s index cannot supply a result, it may send your search query to another search index provider. [Tavily’s privacy policy](https://www.tavily.com/privacy) explains how it uses and retains query data.

For an eligible search that names Aya and a specific model, the service may also send that model code to Aya's anonymous catalog API, together with a public URL identifying Nulaya's service. The catalog request does not include buyer IP-address or user-agent fields, cookies, account credentials, saved items or measurements. This supplies discovery links; it does not turn a catalog result into verified product details.

Checking a product link sends that URL to Nulaya's service. The service may retrieve the relevant merchant's public page when its access checks permit it. Search providers and merchant services receive the connection information associated with the service's outbound requests. Opening a merchant or loading an image directly from your device is a separate data flow, described below.

For supported Aya product links, the service may query the same anonymous catalog API instead of retrieving a product page. It sends the model code from the link with Nulaya's public service-profile URL. This separate inspection can return merchant-reported product details and options. It follows the existing catalog access restrictions and does not send a Tavily request. Discovery links alone do not establish those details.

Do not put private contact details, passwords or other sensitive information into searches or product links. Nulaya does not need those details to find an abaya. A public-web query is not confined to your device. Instagram and X discovery uses publicly indexed search-engine results; Nulaya does not log into your social accounts or request access to private posts. Saving a social result keeps its link on your device. Social posts are not inspected as verified product offers. The final deployed provider list, hosting/provider log-retention settings and request-handling practices still require release review; this development notice does not promise that third-party services keep no logs.

### Product and review information

The candidate service can temporarily reuse public product observations when the source's cache policy permits it. Aya catalog responses are not kept in a shared response cache. Product information you save on your device is a separate historical observation; reopening it does not update its source timestamp or confirm that an offer is still available. Prices, availability, policies and reviews belong to their identified sources and can change. A source link and observation time help you inspect the evidence. No product or store review should be attributed to you unless you choose to submit one to the original merchant independently. The service can reuse an eligible public page for up to ten minutes, or less when the shop sets a shorter limit.

### Bestseller lists and product photos

Opening Discover or Shop bestsellers requests the list from Nulaya’s service. The service receives your IP address. The request contains no search terms, saved choices or measurements.

Product photos on those screens, in Search previews, Saved, Compare and product details may load directly from shops or image hosts. The image host receives your IP address and the image URL, even if you never open the shop. Deleting Nulaya’s local shopping records does not delete logs held by those hosts.

### Currency estimates

When a visible product or comparison uses a foreign currency, the app may request a reference exchange rate from Frankfurter. The request contains the currency codes, such as USD and SAR. The app calculates the estimated amount locally; it does not send the product price, product URL, saved items, measurements or search history with this request. Frankfurter and its hosting services receive normal connection information such as your IP address and the requested currency pair. Requests happen on focused foreground screens and may use a temporary rate cache held only in app memory. Deleting local shopping records does not delete logs held by that service. Nulaya does not promise a third-party retention period. The estimate is dated and the original price remains visible; the payment rate can differ. See [Frankfurter’s service documentation](https://frankfurter.dev/) and [data terms](https://frankfurter.dev/license/).

### Visiting independent websites

Opening a shop, Instagram or X page, public search engine or official registration-check website sends you to an independent service. A social platform may require sign-in in its own app or browser; Nulaya does not receive that account login. Its own privacy and cookie policies apply, and the browser may retain history and website data. Nulaya's local delete controls do not remove information held by those services or clear the browser's cookies.

### Your controls

In Settings, you can clear recent searches or review deleting all local shopping data. The latter removes saved products/links, comparisons, history, measurements and target prices, and resets the city, while retaining the selected language and appearance. You can clear measurement fields and save them individually. Device or browser settings may also allow you to clear app/site data. Deleting local data is distinct from requesting deletion of any deployed service logs.

### Advertising and payments

The native source includes Google Mobile Ads and its User Messaging Platform (UMP). Advertising is disabled by default. The disabled mode does not call the app's consent/advertising adapter or request a banner. The web preview does not load this native SDK. A test build uses Google's demo banner units, remains subject to the real consent gate and earns no revenue. A future live build requires the owner's verified publisher setup, published privacy messages, app-ads.txt and app approval. No live monetization or native SDK network validation is claimed in this draft.

When enabled and allowed by the current privacy flow, one labelled banner may appear on Discover. We request non-personalized ads and do not send search terms, saved items, measurements, city selections or target prices to Google for ad targeting. Advertising services may process IP addresses and approximate location inferred from them, app/developer-related identifiers, ad interactions, performance information and diagnostics for advertising, measurement and fraud prevention, including sharing. Non-personalized ads do not mean no data collection. Test advertising also communicates with Google.

The app does not request iOS App Tracking Transparency authorization or IDFA access. Its Android configuration removes advertising-ID and location permissions. These choices do not remove all SDK identifiers; remaining app-related identifiers and diagnostics must still be considered in the shipping binary's disclosures. The package's first-party-ID-disable and crash-reporting-disable methods are not implemented natively in the selected wrapper and are not represented as working controls.

In builds with advertising enabled, UMP checks privacy requirements at launch before the app initializes advertising. Settings shows an editable “Ad privacy choices” action when Google requires it. Advertising stays unavailable when the app cannot establish permission; shopping features remain usable. Some Google consent forms are unavailable in Arabic and may use English. UMP maintains its own privacy-choice state. Deleting Nulaya's local shopping data does not reset those choices or delete data held by Google. Use the displayed privacy choices and Google's own controls for the applicable processing.

The app does not require a subscription or sign-in, and it does not handle shop payments. Future analytics, accounts, push notifications, affiliate tracking or additional processors require a fresh disclosure review. Google's data practices, retention and choices are described in its [partner-site/app explanation](https://policies.google.com/technologies/partner-sites) and [Privacy Policy](https://policies.google.com/privacy); this notice does not invent a third-party retention period.

### Contact and production retention

Before publication, identify the operator and the monitored support and privacy addresses. State how long the operator retains server logs and support correspondence and how to make a privacy request.

## العربية

### ما الذي يقدّمه نولايا؟

يساعدك نولايا على اكتشاف العبايات والاطلاع على معلومات المنتجات ومقارنة الخيارات. لا يلزم إنشاء حساب للتصفح. يتم الشراء لدى المتجر المستقل؛ ولا يجمع نولايا بيانات بطاقتك أو ينفذ الطلبات.

### البيانات المحفوظة على جهازك

يُحفظ محليًا اختيار اللغة والمظهر والمدينة، وعمليات البحث الأخيرة، ومعلومات المنتجات والروابط المحفوظة، واختيارات المقارنة، وقياسات العباية الاختيارية، والأسعار المستهدفة. لا نقدّم هذا التخزين بوصفه خزنة مشفّرة مستقلة. قد تشمل النسخ الاحتياطية التي يديرها نظام جهازك هذه البيانات بحسب إعداداتك. وتستخدم معاينة الويب تخزين المتصفح للتفضيلات المحلية نفسها.

القياسات ملاحظات اختيارية لقطعة ملابس تستخدمينها مرجعًا، ولا يرسلها الإصدار الحالي ضمن البحث. لا تحتاج رحلات التسوق المنفذة إلى إذن GPS أو جهات الاتصال أو مكتبة الصور.

### عند البحث أو فحص رابط منتج

عندما تكون الخدمة متصلة، تُرسل الكلمات التي تكتبينها ولغة البحث والمصدر المختار، من كل المصادر أو المواقع أو إنستغرام أو X، إلى خدمة نولايا المُهيّأة للعمل على Cloudflare Workers. تتولى Cloudflare معالجة هذه المدخلات وبيانات الاتصال مثل عنوان الشبكة وبيانات الطلب التقنية. تستخدم الخدمة عنوان الشبكة للحد من الطلبات المفرطة، وترسل عبارات البحث ولغته ومرشحات المصدر إلى Tavily للعثور على النتائج المفهرسة للعامة. لا تتضمن طلبات البحث محفوظاتكِ أو قياسات العباية أو ملاحظات الأسعار المستهدفة. تعالج نولايا كل طلب بحث عبر Tavily على حدة ولا تحفظ نتائجه في ذاكرة مشتركة. إذا لم يجد Tavily نتيجة في فهرسه، فقد يرسل عبارة بحثك إلى مزوّد آخر لفهارس البحث. توضّح [سياسة خصوصية Tavily](https://www.tavily.com/privacy) كيف يستخدم بيانات البحث ويحتفظ بها.

في البحث المؤهل الذي يذكر آيا ورمز موديل محدد، قد ترسل الخدمة رمز الموديل أيضًا إلى واجهة كتالوج آيا المتاحة دون تسجيل دخول، مع رابط عام يعرّف بخدمة نولايا. لا يتضمن طلب الكتالوج حقول عنوان شبكة المشترية أو بيانات برنامج تصفحها، ولا ملفات ارتباط أو بيانات حساب أو محفوظات أو قياسات. يوفر هذا الطلب روابط للاكتشاف، ولا يحوّل نتيجة الكتالوج إلى تفاصيل منتج مؤكدة.

عند فحص رابط منتج، يُرسل الرابط نفسه إلى خدمة نولايا. قد تسترجع الخدمة صفحة المتجر العامة المعنية عندما تسمح فحوص الوصول بذلك. تتلقى مزوّدات البحث وخدمات المتاجر بيانات الاتصال المرتبطة بطلبات الخدمة الصادرة. يختلف ذلك عن فتح متجر أو تحميل صورة مباشرة من جهازكِ، كما يوضح هذا الإشعار أدناه.

عند فحص روابط منتجات آيا المدعومة، قد تستخدم الخدمة واجهة الكتالوج نفسها المتاحة دون تسجيل دخول بدلًا من استرجاع صفحة المنتج. ترسل رمز الموديل الموجود في الرابط، مع رابط عام يعرّف بخدمة نولايا. قد يعيد هذا الفحص المنفصل تفاصيل المنتج وخياراته كما يذكرها المتجر. يخضع لقيود الوصول الحالية إلى الكتالوج ولا يرسل طلبًا إلى Tavily. ولا تثبت روابط الاكتشاف وحدها هذه التفاصيل.

لا تضعي بيانات تواصل خاصة أو كلمات مرور أو معلومات حساسة في البحث أو روابط المنتجات؛ فهي غير مطلوبة للعثور على عباية. البحث في الويب لا يبقى على الجهاز وحده. يعتمد اكتشاف إنستغرام وX على نتائج محركات البحث المفهرسة للعامة؛ لا يسجّل نولايا الدخول إلى حساباتك الاجتماعية ولا يطلب الوصول إلى منشورات خاصة. يُحفظ رابط النتيجة الاجتماعية على جهازك، ولا تُفحص منشورات التواصل بوصفها عروض منتجات مؤكدة. ما زالت القائمة النهائية للمزوّدين المنشورين ومدد الاحتفاظ بسجلات الاستضافة والمزوّدين وآلية معالجة الطلبات بحاجة إلى مراجعة قبل الإطلاق؛ ولا يعد هذا الإشعار التطويري بعدم وجود سجلات لدى جهات أخرى.

### معلومات المنتجات والتقييمات

يمكن لخدمة الإصدار المرشح إعادة استخدام معلومات المنتجات العامة مؤقتًا عندما تسمح سياسة التخزين المؤقت لدى المصدر بذلك. لا تُحفظ استجابات كتالوج آيا في ذاكرة استجابات مشتركة. أما معلومات المنتجات التي تحفظينها على جهازكِ فهي ملاحظات سابقة منفصلة؛ لا يؤدي فتحها مجددًا إلى تغيير وقت الاطلاع على المصدر أو تأكيد بقاء العرض متاحًا. الأسعار والتوفر والسياسات والتقييمات تعود إلى مصادرها المحددة وقد تتغير. يساعد رابط المصدر ووقت الاطلاع على مراجعة الدليل. لا تُنسب إليك مراجعة منتج أو متجر إلا إذا اخترت نشرها بنفسك لدى المصدر المستقل. يمكن للخدمة إعادة استخدام معلومات صفحة المنتج العامة لمدة تصل إلى عشر دقائق، أو لمدة أقصر يحددها المتجر.

### قوائم الأكثر مبيعًا وصور المنتجات

عند فتح «اكتشفي» أو «الأكثر مبيعًا لدى المتاجر»، يطلب التطبيق القائمة من خدمة نولايا. تتلقى الخدمة عنوان الشبكة، ولا يتضمن الطلب كلمات البحث أو المحفوظات أو القياسات.

قد تُحمَّل الصور في هاتين الشاشتين، وفي معاينات البحث والمحفوظات والمقارنة وتفاصيل القطعة، مباشرة من المتجر أو مزوّد الصور. تتلقى الجهة المستضيفة للصورة عنوان الشبكة ورابط الصورة، حتى دون فتح المتجر. حذف بيانات التسوق المحلية في نولايا لا يحذف السجلات التي تحتفظ بها تلك الجهات.

### تقديرات تحويل العملة

عند عرض منتج أو مقارنة بسعر بعملة أخرى، قد يطلب التطبيق سعر صرف مرجعيًا من Frankfurter. يحتوي الطلب على رموز العملات، مثل USD وSAR. يُحسب المبلغ التقريبي على جهازك؛ لا نرسل سعر المنتج أو رابطه أو المحفوظات أو القياسات أو سجل البحث ضمن هذا الطلب. تتلقى Frankfurter وخدمات استضافتها بيانات الاتصال المعتادة، مثل عنوان الشبكة وزوج العملات المطلوب. تُرسل الطلبات أثناء عرض الشاشة في الواجهة، وقد يُستخدم سعر محفوظ مؤقتًا في ذاكرة التطبيق فقط. حذف بيانات التسوق المحلية لا يحذف سجلات تلك الخدمة، ولا يحدد نولايا مدة احتفاظ نيابة عنها. يظهر تاريخ التقدير مع بقاء السعر الأصلي، وقد يختلف سعر الصرف عند الدفع. راجعي [معلومات خدمة Frankfurter](https://frankfurter.dev/) و[شروط بياناتها](https://frankfurter.dev/license/).

### عند زيارة موقع مستقل

عند فتح متجر أو صفحة إنستغرام أو X أو محرك بحث أو خدمة الاستعلام الرسمي، تنتقلين إلى خدمة مستقلة تطبّق سياستها الخاصة بالخصوصية وملفات الارتباط. قد تطلب منصة التواصل تسجيل الدخول في تطبيقها أو المتصفح؛ ولا يتلقى نولايا بيانات الدخول إلى ذلك الحساب. قد يحتفظ المتصفح بالسجل وبيانات الموقع. حذف بيانات نولايا المحلية لا يحذف ما تحتفظ به تلك الخدمات ولا يمسح ملفات ارتباط المتصفح.

### خياراتك

يمكنك من الإعدادات مسح سجل البحث أو مراجعة حذف بيانات التسوق المحلية. يحذف الخيار الثاني المنتجات والروابط المحفوظة والمقارنات والسجل والقياسات والأسعار المستهدفة، ويعيد المدينة إلى الرياض، مع الاحتفاظ باللغة والمظهر. يمكنك أيضًا إفراغ حقول القياسات وحفظها. وقد تتيح إعدادات الجهاز أو المتصفح حذف بيانات التطبيق أو الموقع. يختلف الحذف المحلي عن طلب حذف سجلات أي خدمة منشورة.

### الإعلانات والدفع

تتضمن الشيفرة الأصلية للهاتف حزمة إعلانات Google ومنصة إدارة خيارات الخصوصية UMP. الإعلانات متوقفة افتراضيًا، ولا يستدعي هذا الوضع موصّل الموافقة والإعلانات في التطبيق أو يطلب إعلانًا. لا تحمّل معاينة الويب هذه الحزمة الأصلية. يستخدم الوضع التجريبي إعلانات Google التجريبية مع التحقق الفعلي من الموافقة، ولا يحقق دخلًا. يتطلب الإصدار الذي يعرض إعلانات فعلية إعداد حساب ناشر موثّق ورسائل خصوصية منشورة وملف app-ads.txt وموافقة على التطبيق. لا يدّعي هذا الإشعار تشغيل دخل إعلاني فعلي أو اكتمال فحص اتصالات الحزمة على الهاتف.

عند التفعيل وسماح خيارات الخصوصية الحالية، قد يظهر إعلان واحد موضّح في صفحة الاكتشاف. نطلب إعلانات غير مخصّصة، ولا نرسل إلى Google كلمات بحثك أو محفوظاتك أو قياساتك أو المدينة المختارة أو أسعارك المستهدفة لتوجيه الإعلانات. قد تعالج خدمات الإعلانات عنوان الشبكة وموقعًا تقريبيًا مشتقًا منه، ومعرّفات مرتبطة بالتطبيق أو المطوّر، والتفاعل مع الإعلان، وبيانات الأداء والتشخيص لأغراض الإعلانات والقياس ومنع الاحتيال، بما يشمل مشاركة بيانات. الإعلانات غير المخصّصة لا تعني عدم جمع بيانات، والإعلانات التجريبية تتصل أيضًا بـGoogle.

لا يطلب التطبيق إذن تتبع الإعلانات أو الوصول إلى معرّف IDFA في iPhone. وتتضمن تهيئة Android قواعد إزالة إذن معرّف الإعلان وأذونات الموقع. لا تزيل هذه الخيارات جميع معرّفات الحزمة؛ ويجب أن تشمل إفصاحات الإصدار النهائي المعرّفات الأخرى وبيانات التشخيص الفعلية. طريقتا تعطيل معرّف الطرف الأول وتعطيل تقارير الأعطال في الحزمة الوسيطة المختارة غير موصولتين بالتنفيذ الأصلي، ولا نقدّمهما كخيارين عاملين.

في الإصدارات التي فُعّلت فيها الإعلانات، تتحقق UMP من متطلبات الخصوصية عند فتح التطبيق وقبل تهيئة الإعلانات. تُظهر الإعدادات زر «خيارات خصوصية الإعلانات» عندما تتطلبه خدمة Google. تبقى الإعلانات غير متاحة إذا تعذر إثبات السماح بطلبها، مع استمرار أدوات التسوق. بعض شاشات موافقة Google غير متاحة بالعربية وقد تظهر بالإنجليزية. تحتفظ UMP بحالة خياراتها بصورة مستقلة؛ حذف بيانات التسوق المحلية لا يعيد هذه الخيارات ولا يحذف بيانات تحتفظ بها Google. استخدمي خيارات الخصوصية المعروضة وأدوات Google المناسبة لمعالجة تلك البيانات.

لا يتطلب التطبيق اشتراكًا أو تسجيل دخول، ولا يتولى دفع مشتريات المتجر. أي إضافة لاحقة للتحليلات أو الحسابات أو الإشعارات أو روابط التسويق بالعمولة أو جهات معالجة أخرى تتطلب مراجعة الإفصاحات. تُبيّن [معلومات Google عن المواقع والتطبيقات الشريكة](https://policies.google.com/technologies/partner-sites?hl=ar) و[سياسة خصوصيتها](https://policies.google.com/privacy?hl=ar) ممارساتها وخياراتها؛ ولا يختلق هذا الإشعار مدة احتفاظ لدى جهة أخرى.

### التواصل والاحتفاظ في الإصدار المنشور

قبل النشر، حددي الجهة المشغّلة وعناوين الدعم والخصوصية التي تتابعها، واذكري مدة الاحتفاظ بسجلات الخادم ومراسلات الدعم وطريقة تقديم طلبات الخصوصية.

## Implementation basis and policy references

- Local fields and delete behaviour: `apps/mobile/src/lib/store.tsx`.
- Settings notice and controls: `apps/mobile/src/app/settings.tsx`.
- Cloudflare ingress and source routing: `hosting/cloudflare-workers/worker/edge-policy.mjs` and `hosting/cloudflare-workers/worker/index.mjs`; [Cloudflare Workers request documentation](https://developers.cloudflare.com/workers/runtime-apis/request/), read 19 November 2026. This identifies code-level request handling, not a verified Cloudflare log-retention period.
- Tavily query projection: `services/search/src/tavily.ts`; [Tavily Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search), read 19 November 2026. The fixed runtime disables shared search/query reuse; this is not a promise about provider or hosting logs.
- Merchant catalog processing uses `services/search/src/merchant-catalog.ts` and `services/search/src/aya-catalog-detail.ts`. See the [UCP catalog specification](https://ucp.dev/2026-08-25/specification/shopping/catalog/).
- Candidate inspection-cache rules: `services/search/src/inspect.ts` and `hosting/cloudflare-workers/worker/fixed-aya-inspector.mjs`. Match these rules to the deployed release before finalizing the public notice; source review is not deployment proof.
- Foreground currency requests and local conversion: `apps/mobile/src/lib/fx-rates.ts` and `apps/mobile/src/lib/use-sar-price.ts`; [Frankfurter API documentation](https://frankfurter.dev/) and [data terms](https://frankfurter.dev/license/) checked 18 November 2026.
- Advertising configuration and lifecycle are defined in `apps/mobile/config/ads.cjs` and `apps/mobile/src/ads/`.
- [Google Mobile Ads Android data disclosure](https://developers.google.com/admob/android/privacy/play-data-disclosure).
- [Google Mobile Ads iOS data disclosure](https://developers.google.com/admob/ios/privacy/data-disclosure) (currently documents a newer native SDK than the wrapper's pin; review the actual archive before submission).
- [SDAIA personal-data protection guidance](https://dgp.sdaia.gov.sa/wps/portal/pdp/knowledgecenter/details/PDPLCP).
- [Apple App Review Guidelines, section 5.1](https://developer.apple.com/app-store/review/guidelines/).
- [Google Play Data safety guidance](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en).

The policy must be rechecked against the final binary, deployed backend, actual processor configuration and operational retention practices. No legal-compliance certification is implied by this draft.
