# Musicy — تقرير تسليم 19.0-preview.6 (29 ديسمبر 2026)

## نقطة البداية والنطاق
- [x] المصدر المحلي الوحيد: C:/Users/Moham/Alpha Music؛ عند البداية كان git status وgit diff نظيفين، HEAD 8d2e84a (Preview 4).
- [x] قُرئت AGENTS.md وandroid/README.md وتقرير Preview 4. لم يتم fetch/pull/push أو reset/clean أو نشر.
- [x] الخطة المنفذة: 1. الشارت 2. قائمة إجراءات الأغاني 3. الشافل والكيو 4. إعادة البناء والاختبار.
- [x] baseline: 54 Node + 12 Python نجحوا. هوية الفنانين والـ lyrics خارج النطاق.

## الشارت
- [x] فصل metadata عن المسار القابل للتشغيل. app/chart-actions.js: مطابقة محلية صارمة للعنوان والفنان والإصدار والألبوم والمدة المتاحة؛ رفض المعرفات الخارجية كملفات محلية؛ الحفاظ على كل ظهور وترتيبه.
- [x] لا حل تلقائي أو تنزيل صوت عند فتح الصفحة. قراءة دليل الملفات المستوردة عند الإجراء مرة واحدة، إلغاء عند الخروج، تجاهل البيانات المتغيرة، منع النقر المكرر.
- [x] Play على الصف يبدأ من موضعه في ترتيب المطابقات المحلية؛ Play all وAdd all to queue وShuffle مستقل؛ القائمة تعرض Play now / Add to queue / Play next / Add to playlist / Toggle local favorite، مع خيار فتح المصدر الرسمي.
- [x] في حالة أكثر من نسخة محلية مطابقة يظهر اختيار النسخة؛ في bulk تُستبعد الملتبسة والمفقودة مع العدد؛ عدم وجود أي مطابق لا يغيّر الكيو. Add all لا يبدأ تشغيلًا تلقائيًا.
- [x] Trending Now وEG وGlobal والشارتات الديناميكية تستخدم نفس واجهة العرض؛ مصدر كل صف ظاهر. التخزين السابق والـRefresh والـRetry والـNew Releases باقية.
- [ ] لم يتم اختبار تشغيل أغنية تجارية من مصدر خارجي، ولم أضف استخراج الصوت أو التحميل من مصادر غير مصرح بها. التشغيل الداخلي للشارت يستخدم ملفات المستخدم المستوردة المطابقة، والمقاطع الأخرى يمكن فتحها على مشغل المصدر الرسمي عند الاتصال. لم يتم فتح أغنية خارجية أثناء QA. لم يُختبر كل شارت حقيقي على حدة أو كل حالة اتصال على جهاز فعلي.

## الثلاث نقاط وNow Playing
- [x] app/track-context-menu.js وtrack-views.js وqueue-view.js وmobile-home.js: رمز **…** فعلي في صفوف/بطاقات الأغاني، البحث والمكتبة والـplaylist والكيو والأغاني الأخيرة والشارت. يرجع التركيز للزر، Escape، تحجيم المنيو وحواف RTL/LTR. خيارات السياق والحذف المحلي وتحكم الكيو.
- [x] الإجراءات مرتبطة بـUID في الكيو وتستهدف الظهور الصحيح حتى بعد النقل؛ الضغط على More لا يبدأ الصوت.
- [x] app/player-shell.js: زر قائمة الانتظار في Now Playing أيقونة Queue مستقلة ويفتح الكيو؛ ليس More. لم تتم إضافة زر More ثانٍ داخل Now Playing (اختياري في الطلب).
- [x] تجربة Chromium 320px بمحتوى معزول: قائمة الإجراءات، عدم تشغيل عند الضغط، Arrow/Escape، رجوع التركيز، صفوف مكررة UID، RTL/LTR وحدود الشاشة. تحقق بصري للمحاكي.

## الشافل
- [x] app/playback.js وplayback-queue.js وplayer-controls.js: حالة واحدة، ترتيب أصلي لكل ظهور UID، ترتيب الجزء القادم فقط عند التبديل؛ الحفاظ على الأغنية الحالية/الوقت/الإيقاف، والتعديلات والإضافات والحذف والنقل.
- [x] أزرار مشتركة في Now Playing والكيو وصفحات الليستات المحلية والبحث عند وجود ملفات محلية والشارت. Play all بالترتيب؛ بدء من ظهور محدد في القوائم المحلية. زر الحالة aria-pressed يتزامن. لا يبدأ شافل قائمة جديدة عن طريق استخراج الصوت الخارجي.
- [x] اختبارات التكرار، العناصر المحذوفة والمضافة وPlay next، إعادة ترتيب الجلسة، قائمة فارغة/عنصر واحد.
- [x] اختبار محاكي: من Now Playing شغّلت **Shuffle فقط** والأغنية موقوفة عند 0:00، تبدّل Up next فعليًا، ظهر زر الكيو بنفس الحالة، ألغيت Shuffle من الكيو فعاد ترتيب XML المقروء مطابقًا قبل الاختبار وعدد العناصر 7. لا نقل صوت خارجي ولا تغيير دائم للكيو.
- [ ] لم يُختبر Bluetooth أو تشغيل القوائم الخارجية أو كل حالة Repeat وNext/Previous على جهاز شخصي؛ اختبارات منطقية وfixture فقط.

## نتائج الاختبار والإصدار
- [x] Node: 62/62 ناجح (tests/chart-actions.test.mjs, tests/shuffle-controls.test.mjs, tests/queue-order.test.mjs وغيرها).
- [x] Python: 12/12 ناجح.
- [x] tests/manual_track_menu_browser.py وtests/manual_chart_browser.py: نجاح. تجربة حقيقية للواجهة في Chromium مع 3 ملفات WAV صامتة اصطناعية غير موسيقية، كاش Chart أربع صفوف، رفض المفقود دون تغيير الكيو، Play all بثلاثة، ترتيب، Play next والتبديل. بدون /api/ أو شبكة خارجية.
- [x] git diff --check: لا أخطاء. assembleDebug وlintDebug: BUILD SUCCESSFUL.
- [x] APK: android/build/Musicy-19-Preview6.apk، 46,942,215 bytes.
- [x] Package: app.musicy.player، versionName: 19.0-preview.6، versionCode: 21.
- [x] SHA256 APK: 4407429F48E84C25C502F99E93B419585F83CBD2E69474AC7F0F1C5D4D516D5B
- [x] SHA256 certificate: fdfe62ec8df74db514ed18552ff54267a869afe7c13a96862f63ff0c397139c4 يطابق Preview 4؛ WebView origin محفوظ.
- [x] adb install -r على MusicyQA / emulator-5554: Success، firstInstallTime بقي 2026-12-09 01:50:06، إصدار مثبت 21 / 19.0-preview.6، MainActivity في المقدمة؛ Queue 7 عناصر قبل وبعد. لم يتم uninstall أو pm clear.
- [x] الشارت الحقيقي Trending Now ظهر مع 20 سجل metadata على المحاكي، صفوف وMore والأزرار الثلاثة. Now Playing فتح الكيو، وShuffle اتفعل واتلغى.
- [x] الأدلة في android/build: musicy-preview6-home.png، musicy-preview6-chart.png، musicy-preview6-menu.png، musicy-preview6-now-playing.png، musicy-preview6-queue.png، musicy-preview6-shuffle-on.png، musicy-preview6-queue-shuffled.png، musicy-preview6-queue-restored.png. XML المطابق بجانب الصور.
- [x] لم أنشر أو أرفع التعديلات؛ كلها في نفس checkout، متاحة للمراجعة. Preview 4 وPreview 5 محفوظتان.
