const THEME_KEY = 'musicy-theme';
const LANGUAGE_KEY = 'musicy-language';
const themes = new Set(['dark', 'light', 'system']);
const languages = new Set(['en', 'ar']);
const arabic = {
  'Skip to content': 'انتقل إلى المحتوى',
  'Musicy Home': 'الصفحة الرئيسية لتطبيق Musicy',
  'Search Musicy': 'ابحث في Musicy',
  'Songs, artists, albums…': 'أغانٍ وفنانون وألبومات…',
  Analysis: 'الاستخدام',
  Settings: 'الإعدادات',
  Home: 'الرئيسية',
  Search: 'بحث',
  'Your Library': 'مكتبتك',
  Library: 'المكتبة',
  'Liked Songs': 'الأغاني المفضلة',
  Queue: 'قائمة الانتظار',
  Playlists: 'قوائم التشغيل',
  'New playlist': 'قائمة تشغيل جديدة',
  'Find your sound': 'اكتشف موسيقاك',
  'Find music': 'ابحث عن الموسيقى',
  'Jump back in': 'تابع من حيث توقفت',
  'Recently Played': 'شُغّلت مؤخرًا',
  'Back to Home': 'العودة إلى الرئيسية',
  'Your mix': 'مزيجك',
  'Play mix': 'شغّل المزيج',
  Chart: 'قائمة الرواج',
  Refresh: 'تحديث',
  Close: 'إغلاق',
  'Close settings': 'أغلق الإعدادات',
  Theme: 'المظهر',
  Dark: 'داكن',
  Light: 'فاتح',
  System: 'حسب الجهاز',
  Language: 'اللغة',
  'External Media Controls': 'التحكم من السماعات والأجهزة الخارجية',
  'Allow headset and external media button commands.': 'السماح بأوامر أزرار السماعات والأجهزة الخارجية.',
  'Audio quality': 'جودة الصوت',
  'Data saver': 'توفير البيانات',
  Balanced: 'متوازنة',
  'Highest available': 'أعلى جودة متاحة',
  'Applies to the next track. Musicy plays the available format when a source offers only one.':
    'يُطبّق الاختيار على المقطع التالي. يشغّل Musicy الصيغة المتاحة عندما يقدم المصدر صيغة واحدة.',
  'Network mode': 'وضع الشبكة',
  Normal: 'عادي',
  'Offline only': 'دون اتصال فقط',
  'Online discovery and artwork are enabled. Library changes never download audio.':
    'الاكتشاف عبر الإنترنت وصور الأغلفة متاحان. تعديل المكتبة لا ينزّل ملفات صوتية.',
  'Limits automatic online activity and cover art. Library changes never download audio.':
    'يحدّ من الاتصال التلقائي وتحميل صور الأغلفة. تعديل المكتبة لا ينزّل ملفات صوتية.',
  'Uses the local library and catalog. Online search and update checks are disabled.':
    'يستخدم المكتبة والفهرس المحليين. البحث عبر الإنترنت والتحقق من التحديثات معطّلان.',
  'App updates': 'تحديثات التطبيق',
  'Check for updates': 'تحقّق من التحديثات',
  Update: 'تحديث',
  'Cache & history': 'التخزين المؤقت والسجل',
  All: 'الكل',
  'All songs': 'كل الأغاني',
  'Browse recordings': 'تصفّح التسجيلات',
  Songs: 'الأغاني',
  Artists: 'الفنانون',
  Albums: 'الألبومات',
  Artist: 'فنان',
  Album: 'ألبوم',
  'Saved Playlist': 'قائمة تشغيل محفوظة',
  'Search filters': 'مرشحات البحث',
  'Browse by genre': 'تصفّح حسب النوع',
  'Show more results': 'عرض المزيد من النتائج',
  Favorites: 'المفضلة',
  'On Device': 'على الجهاز',
  'Imported audio files stored on this device.': 'الملفات الصوتية المستوردة والمخزّنة على هذا الجهاز.',
  'Import audio': 'استورد ملفات صوتية',
  'Play Queue': 'قائمة الانتظار',
  'Saved locally across reloads': 'تُحفظ محليًا عند إعادة فتح التطبيق',
  'Now playing': 'يُشغّل الآن',
  'Open now playing': 'افتح المشغّل',
  'Close now playing': 'أغلق المشغّل',
  'Open queue': 'افتح قائمة الانتظار',
  'Up next': 'التالي',
  'Queue is empty': 'قائمة الانتظار فارغة',
  'Mobile navigation': 'التنقل على الهاتف',
  'Your collection': 'مجموعتك',
  'Playlist · {count} songs': 'قائمة تشغيل · {count} أغاني',
  '{count} songs': 'الأغاني: {count}',
  'Retry search': 'أعد البحث',
  'Top result': 'أفضل نتيجة',
  'Songs by {artist}': 'أغاني {artist}',
  'Show more {group}': 'عرض المزيد من {group}',
  '{count} result': 'نتيجة واحدة',
  '{count} results': 'النتائج: {count}',
  '{results}. Unavailable from {sources}.': '{results}. تعذّر الوصول إلى {sources}.',
  '{results} so far. Searching online…': '{results} حتى الآن. جارٍ البحث عبر الإنترنت…',
  'Searching online…': 'جارٍ البحث عبر الإنترنت…',
  'Online search limit reached. Try again shortly.': 'بلغ البحث عبر الإنترنت الحد الأقصى. أعد المحاولة بعد قليل.',
  '{count} local results. Online search is unavailable.': 'النتائج المحلية: {count}. البحث عبر الإنترنت غير متاح.',
  'Online search is temporarily unavailable.': 'البحث عبر الإنترنت غير متاح مؤقتًا.',
  'No matching recordings in the offline catalog.': 'لا توجد تسجيلات مطابقة في الفهرس المحلي.',
  'No verified match. Showing local suggestions.': 'لا توجد مطابقة مؤكدة. تُعرض الاقتراحات المحلية.',
  'No match found in Musicy.': 'لم يجد Musicy نتائج مطابقة.',
  'Type a song or artist name.': 'اكتب اسم أغنية أو فنان.',
  'Add to Playlist': 'أضف إلى قائمة تشغيل',
  'New Playlist': 'قائمة تشغيل جديدة',
  'Playlist name': 'اسم قائمة التشغيل',
  'Playlist name...': 'اسم قائمة التشغيل…',
  Create: 'إنشاء',
  'Create & Add': 'أنشئ وأضف',
  'Network usage': 'استخدام الشبكة',
  'Online cover art': 'أغلفة الإنترنت',
  'Auto': 'تلقائي',
  'On': 'تشغيل',
  'Off': 'إيقاف',
  'Automatically refresh Home feeds': 'حدّث قوائم الرئيسية تلقائيًا',
  'Automatically check for app updates': 'تحقق من تحديثات التطبيق تلقائيًا',
  'Offline mode uses local artwork.': 'يستخدم وضع عدم الاتصال الأغلفة المحلية.',
  'Online artwork is off.': 'أغلفة الإنترنت متوقفة.',
  'Data saver uses local artwork unless you choose On.': 'يستخدم توفير البيانات الأغلفة المحلية. اختر تشغيل للسماح بأغلفة الإنترنت.',
  'Data saver loads online thumbnails when they enter view.': 'يحمّل توفير البيانات الصور المصغّرة من الإنترنت عند ظهورها على الشاشة.',
  'Online cover art loads when needed.': 'تُحمّل أغلفة الإنترنت عند الحاجة.',
  'Load online cover art in Normal mode': 'حمّل أغلفة الإنترنت في الوضع العادي',
  'Online discovery is enabled. Library changes save track details only.': 'الاكتشاف عبر الإنترنت مفعّل. تغييرات المكتبة تحفظ تفاصيل المقاطع فقط.',
  'This page session': 'جلسة الصفحة الحالية',
  'This calendar month': 'هذا الشهر التقويمي',
  'This session: received {rx}, sent {tx}.': 'هذه الجلسة: الاستقبال {rx}، الإرسال {tx}.',
  'Session receive and send totals are unavailable.': 'تفاصيل استقبال وإرسال الجلسة غير متاحة.',
  'Android network history (this month)': 'سجل استخدام الشبكة في Android (هذا الشهر)',
  'Mobile data': 'بيانات الهاتف',
  'Received {rx}, sent {tx} through {date}.': 'الاستقبال {rx} والإرسال {tx} حتى {date}.',
  'Android history can lag and is shown separately from the live total.': 'قد يتأخر سجل Android ويُعرض بشكل مستقل عن الإجمالي المباشر.',
  'Traffic-category totals are unavailable. Storage sizes are in Cache & history.': 'إجماليات أنواع حركة البيانات غير متاحة. تظهر أحجام التخزين في الذاكرة المؤقتة والسجل.',
  'An app update is ready. Close all Musicy tabs and open it again to use the update.': 'تحديث التطبيق جاهز. أغلق كل تبويبات Musicy وافتح التطبيق مجددًا لاستخدام التحديث.',
  'Android does not provide this network split here.': 'لا يوفّر أندرويد هذا التقسيم للشبكة هنا.',
  'Android has no completed time intervals to report.': 'لا توجد فترات مكتملة يمكن لأندرويد الإبلاغ عنها.',
  'Measured {rx} received, {tx} sent in Android samples from {start} through {date}.': 'قاس أندرويد استقبال {rx} وإرسال {tx} في العينات من {start} إلى {date}.',
  'Measured response bodies (this session)': 'حجم الردود المقاس في هذه الجلسة',
  'Counts only observed response bytes. Hidden traffic and transfer overhead may be missing. These figures are separate from usage totals.': 'تُحسب بايتات الردود المرصودة فقط. قد لا تشمل الأرقام النقل غير المرصود أو البيانات الإضافية اللازمة للنقل. هذه الأرقام منفصلة عن إجمالي الاستهلاك.',
  'Music metadata': 'بيانات فهرسة الموسيقى',
  'Artwork': 'الأغلفة والصور',
  'Audio transfers': 'نقل الصوت',
  'Update checks and APK downloads': 'فحص التحديثات وتنزيل ملفات APK',
  'Other observed traffic': 'نقل آخر مرصود',
  'Not measured': 'غير مقاس',
  'These measured responses are included in the totals above.': 'تشمل الأرقام أعلاه أحجام الردود المقاسة هنا.',
  'Raw Android traffic this session includes local transfers. Received {rx}, sent {tx}.': 'يحسب Android النقل المحلي أيضًا في هذه الجلسة. الاستقبال {rx}، والإرسال {tx}.',
  'Before this update, Android recorded {total} in the last 30 days including local transfers.': 'سجّل Android قبل هذا التحديث {total} ضمن آخر 30 يومًا، بما في ذلك النقل المحلي.',
  'Totals and alerts count observed external response bodies since this update. Local transfers are excluded. Some requests, uploads and network overhead are missing.': 'تعتمد الأرقام والتنبيهات على أحجام الردود الخارجية المرصودة منذ التحديث. يُستبعد النقل المحلي، وقد لا تُقاس بعض الطلبات وبيانات الإرسال وتكاليف النقل الإضافية.',
  'Android reported that network measurement is unavailable.': 'أفاد Android بأن قياس استخدام الشبكة غير متاح.',
  'The browser reports visible external resource transfers. Locally proxied and opaque traffic may be missing.': 'يعرض المتصفح عمليات نقل الموارد الخارجية التي يمكن قياسها. قد تغيب الطلبات التي تمر عبر الخادم المحلي وتلك التي لا يتيح المتصفح قياسها.',
  'Wi-Fi, mobile, receive/send and traffic-category breakdowns are unavailable. Storage sizes are in Cache & history.': 'لا يتوفر تفصيل حسب الواي فاي أو بيانات الهاتف أو الإرسال والاستقبال أو نوع المحتوى. تظهر أحجام التخزين في الذاكرة المؤقتة والسجل.',
  '30-day usage alert (MB)': 'تنبيه استخدام 30 يومًا (ميغابايت)',
  'Save alert': 'احفظ التنبيه',
  'Leave blank to turn the alert off. Alerts use measured usage.': 'اترك الحقل فارغًا لإيقاف التنبيه. يعتمد التنبيه على الاستخدام المقاس.',
  'Network usage alert reached ({budget} MB in the last 30 days).': 'بلغ استخدام الشبكة حد التنبيه ({budget} ميغابايت في آخر 30 يومًا).',
  'Network usage alert is off.': 'تنبيه استخدام الشبكة متوقف.',
  'Network usage alert saved for {budget} MB.': 'حُفظ حد تنبيه استخدام الشبكة عند {budget} ميغابايت.',
  'Could not save the network usage alert on this device.': 'تعذّر حفظ تنبيه استخدام الشبكة على هذا الجهاز.',
  'Clear Musicy’s local network usage history, including this session?': 'هل تريد مسح سجل استخدام الشبكة المحلي في Musicy، بما في ذلك الجلسة الحالية؟',
  'Clear usage history': 'امسح سجل الاستخدام',
  'This session': 'هذه الجلسة',
  Today: 'اليوم',
  'Last 7 days': 'آخر ٧ أيام',
  'Last 30 days': 'آخر ٣٠ يومًا'
};

Object.assign(arabic, {"Good morning":"صباح الخير","Good afternoon":"مساء الخير","Good evening":"مساء الخير","Open mix":"افتح المزيج"});
Object.assign(arabic, {
  'Charts & trending': 'القوائم والأغاني الرائجة',
  'Made for you': 'مختارات لك',
  'Your artist mix': 'مزيج فنانيك',
  'Based on recent listens': 'بناءً على استماعك مؤخرًا',
  '{count} tracks': 'المقاطع: {count}',
  'Trending Now': 'الرائج الآن',
  'Trending 20 Egypt': 'أفضل ٢٠ أغنية رائجة في مصر',
  'Daily Top Music': 'أفضل الموسيقى اليوم',
  'View chart': 'عرض القائمة',
  'Loading…': 'جارٍ التحميل…',
  'Playing': 'قيد التشغيل',
  'Play': 'تشغيل',
  'Pause': 'إيقاف مؤقت',
  'Play {title}': 'شغّل {title}',
  'Pause {title}': 'أوقف {title} مؤقتًا',
  'Play playlist': 'شغّل قائمة التشغيل',
  'Pause playlist': 'أوقف قائمة التشغيل مؤقتًا',
  'Pause chart': 'أوقف قائمة الرواج مؤقتًا',
  'Playlist': 'قائمة تشغيل',
  'Add playlist to queue': 'أضف قائمة التشغيل إلى قائمة الانتظار',
  'Rename playlist': 'أعد تسمية قائمة التشغيل',
  'Delete playlist': 'احذف قائمة التشغيل',
  'Chart tracks': 'مقاطع قائمة الرواج',
  'Paused': 'متوقف مؤقتًا',
  'Unavailable': 'غير متاح',
  'Ended': 'انتهى التشغيل',
  Retry: 'أعد المحاولة',
  'Unknown title': 'عنوان غير معروف',
  'Unknown artist': 'فنان غير معروف',
  'There is no cached chart for this session.': 'لا توجد قائمة محفوظة لهذه الجلسة.',
  'No matching chart entries available.': 'لا توجد عناصر مطابقة في القائمة.',
  'Metadata fetched {date}.': 'آخر جلب للبيانات: {date}.',
  'Offline · Showing last loaded chart.': 'دون اتصال. تُعرض آخر قائمة محمّلة.',
  'Offline · No chart entries available.': 'دون اتصال. لا توجد عناصر في القائمة.',
  'Refreshing · Showing last loaded chart.': 'جارٍ التحديث. تُعرض آخر قائمة محمّلة.',
  'Loading chart…': 'جارٍ تحميل القائمة…',
  'Refresh failed · Showing previous chart.': 'تعذّر التحديث. تُعرض القائمة السابقة.',
  'Chart unavailable. Tap Retry.': 'القائمة غير متاحة. أعد المحاولة.',
  'Chart not loaded. Tap Refresh.': 'القائمة غير محمّلة. اضغط على تحديث.',
  'This chart was not included in the response. Tap Refresh to try again.':
    'لم يتضمن الرد هذه القائمة. اضغط على تحديث لإعادة المحاولة.',
  'Chart may be stale. Tap Refresh.': 'قد تكون القائمة قديمة. اضغط على تحديث.',
  '{count} entries.': 'العناصر: {count}.',
  'New releases': 'إصدارات جديدة',
  'Loading new releases…': 'جارٍ تحميل الإصدارات الجديدة…',
  'Offline · Showing last loaded releases.': 'دون اتصال. تُعرض آخر الإصدارات المحمّلة.',
  'Offline · No loaded releases.': 'دون اتصال. لا توجد إصدارات محمّلة.',
  'Refresh failed · Showing previous releases.': 'تعذّر التحديث. تُعرض الإصدارات السابقة.',
  'New releases unavailable.': 'الإصدارات الجديدة غير متاحة.',
  'No releases loaded.': 'لم تُحمّل إصدارات.',
  'Retry releases': 'أعد تحميل الإصدارات',
  'Refresh releases': 'حدّث الإصدارات',
  'Load releases': 'حمّل الإصدارات',
  'Listening history changed. Go back to open your updated mix.': 'تغيّر سجل الاستماع. ارجع لفتح المزيج المحدّث.'
});

Object.assign(arabic, {
  'Restore upcoming order': 'استعد ترتيب المقاطع التالية',
  'Shuffle upcoming queue': 'اخلط ترتيب المقاطع التالية',
  'Your queue is empty. Search for a song or open a playlist.': 'قائمة الانتظار فارغة. ابحث عن أغنية أو افتح قائمة تشغيل.',
  'Play {track}': 'شغّل {track}',
  'Move up in queue': 'حرّك لأعلى في قائمة الانتظار',
  'Move down in queue': 'حرّك لأسفل في قائمة الانتظار',
  'Remove {track} from queue': 'أزل {track} من قائمة الانتظار',
  'Queue cleared.': 'تم مسح قائمة الانتظار.',
  'Press and hold a song, then drag to reorder.': 'اضغط مطولًا على الأغنية ثم اسحبها لتغيير الترتيب.',
  'Reorder {track}': 'غيّر ترتيب {track}',
  'Moved {track} to position {position} of {count}.': 'انتقلت {track} إلى الموضع {position} من {count}.',
  'Like {track}': 'أضف {track} إلى المفضلة',
  'Add {track} to playlist': 'أضف {track} إلى قائمة تشغيل',
  'Add {track} to queue': 'أضف {track} إلى قائمة الانتظار',
  'Add {track} next': 'أضف {track} ليعمل تالياً',
  Title: 'العنوان',
  'Choose artwork': 'اختر صورة الغلاف',
  'Remove current artwork': 'أزل صورة الغلاف الحالية',
  Cancel: 'إلغاء',
  'Removing local audio…': 'جارٍ إزالة الملف الصوتي المحلي…',
  'Saving local details…': 'جارٍ حفظ تفاصيل المقطع المحلي…',
  'Removed the imported copy and its library references.': 'أُزيلت النسخة المستوردة ومراجعها من المكتبة.',
  'Local track details saved.': 'حُفظت تفاصيل المقطع المحلي.',
  'There is not enough app storage to save this change.': 'مساحة تخزين التطبيق غير كافية لحفظ التغيير.',
  'Could not save changes to the local file.': 'تعذّر حفظ تغييرات الملف المحلي.',
  'The imported audio copy could not be found.': 'لم يُعثر على النسخة الصوتية المستوردة.',
  'Could not open this local track.': 'تعذّر فتح المقطع المحلي.',
  'Delete imported copy?': 'هل تريد حذف النسخة المستوردة؟',
  'Edit local track details': 'عدّل تفاصيل المقطع المحلي',
  '“{track}” and {count} library references will be removed. The original file stays on your device.': 'سيُحذف المقطع «{track}» من المكتبة مع مراجع عددها {count}. سيبقى الملف الأصلي على جهازك.',
  'Changes apply to the Musicy library. The audio file stays as imported.': 'تُحفظ التغييرات في مكتبة Musicy ويظل الملف الصوتي كما استوردته.',
  'Delete imported copy': 'احذف النسخة المستوردة',
  'Save details': 'احفظ التفاصيل',
  'Enter a track title.': 'أدخل عنوان المقطع.',
  'Choose a JPEG, PNG, or WebP image up to 10 MB.': 'اختر صورة JPEG أو PNG أو WebP بحجم لا يتجاوز ١٠ ميغابايت.',
  'Could not read the artwork image.': 'تعذّرت قراءة صورة الغلاف.',
  'Artwork editing is unavailable on this device.': 'تعديل صورة الغلاف غير متاح على هذا الجهاز.',
  'Library backup': 'النسخ الاحتياطي للمكتبة',
  'Back up favorites, playlists, and player settings. Reimport any local audio separately before restoring its playlist or favorite entries.': 'احفظ نسخة من المفضلة وقوائم التشغيل وإعدادات المشغّل. استورد الملفات الصوتية المحلية مجددًا قبل استعادة مراجعها.',
  'Choose a Musicy library backup': 'اختر نسخة احتياطية لمكتبة Musicy',
  'Paste backup JSON': 'الصق محتوى النسخة الاحتياطية بصيغة JSON',
  'Preview pasted JSON': 'عاين النسخة الملصقة',
  'Export backup file': 'صدّر ملف النسخة الاحتياطية',
  'Restore saved volume, mute, and repeat mode': 'استعد إعدادات مستوى الصوت والكتم والتكرار المحفوظة',
  'Merge backup': 'ادمج النسخة الاحتياطية',
  'Sleep timer': 'مؤقت النوم',
  '{count} minutes': '{count} دقيقة',
  'End of current track': 'نهاية المقطع الحالي',
  'Time remaining {time}': 'الوقت المتبقي {time}',
  'Sleep timer ended. Playback paused.': 'انتهى مؤقت النوم وتوقف التشغيل مؤقتًا.',
  'Sleep timer cancelled because the track changed.': 'أُلغي مؤقت النوم بسبب تغيير المقطع.',
  'Playback will pause when this track ends.': 'سيتوقف التشغيل مؤقتًا عند انتهاء هذا المقطع.',
  'Sleep timer on.': 'مؤقت النوم قيد التشغيل.',
  'Sleep timer off.': 'مؤقت النوم متوقف.',
  'Select a track before setting this timer.': 'اختر مقطعًا قبل ضبط المؤقت.',
  'Pause playback after': 'أوقف التشغيل بعد',
  'Could not save the private history setting.': 'تعذّر حفظ إعداد السجل الخاص.',
  'Pause recording of new search and listening history': 'أوقف تسجيل عمليات البحث والاستماع الجديدة',
  'Sleep timer and private history': 'مؤقت النوم والسجل الخاص',
  'Added ✓': 'تمت الإضافة ✓',
  'Copy playlist': 'انسخ قائمة التشغيل',
  'Rename Playlist': 'غيّر اسم قائمة التشغيل',
  Save: 'حفظ',
  'Delete this playlist?': 'هل تريد حذف قائمة التشغيل هذه؟',
  'Cancel update download': 'ألغِ تنزيل التحديث',
  'APK updates download only on unmetered Wi-Fi.': 'تُنزل تحديثات التطبيق عبر شبكة واي فاي غير محدودة فقط.',
  'Installed build: {version}': 'رقم الإصدار المثبّت: {version}',
  'Last checked {time}': 'آخر فحص {time}',
  'Settings, update available': 'الإعدادات، تحديث متاح',
  'Update checks are disabled in offline-only mode.': 'فحص التحديثات غير متاح في وضع عدم الاتصال.',
  'Use Check for updates to check manually.': 'اختر التحقّق من التحديثات لفحصها يدويًا.',
  'Checking GitHub...': 'جارٍ التحقّق من GitHub…',
  'Update available • Build {version} • {size} MB': 'تحديث متاح • الإصدار {version} • {size} ميغابايت',
  'No newer Android release found.': 'لم يُعثر على إصدار Android أحدث.',
  'Could not check GitHub. Try again when you are online.': 'تعذّر التحقّق من GitHub. أعد المحاولة عند الاتصال بالإنترنت.',
  'Turn off offline-only mode before downloading an update.': 'أوقف وضع عدم الاتصال قبل تنزيل التحديث.',
  'Connect to unmetered Wi-Fi before starting the update.': 'اتصل بشبكة واي فاي غير محدودة قبل بدء التحديث.',
  'Download build {version} on unmetered Wi-Fi? ({size} MB)': 'هل تريد تنزيل الإصدار {version} عبر واي فاي غير محدودة؟ ({size} ميغابايت)',
  'Starting download...': 'جارٍ بدء التنزيل…'
});

Object.assign(arabic, {
  'Play in Android background': 'شغّل في خلفية Android',
  'Preparing local audio for Android playback…': 'جارٍ تجهيز الصوت المحلي لتشغيله في Android…',
  'Use Android’s media notification to control local playback.': 'استخدم إشعار الوسائط في Android للتحكم في هذا المقطع.',
  'Choose an imported local audio file for Android playback.': 'اختر ملفًا صوتيًا محليًا مستوردًا لتشغيله في Android.',
  'Could not prepare local audio for Android playback.': 'تعذّر تجهيز الصوت المحلي لتشغيله في Android.',
  'Could not start Android playback. Try playing the track in Musicy.': 'تعذّر بدء التشغيل في Android. جرّب تشغيل المقطع في Musicy.',
  'Play now': 'شغّل الآن',
  'Add to queue': 'أضف إلى قائمة الانتظار',
  'Play next': 'شغّل التالي',
  'Add to playlist': 'أضف إلى قائمة تشغيل',
  'Remove from Liked Songs': 'أزل من المفضلة',
  'Save to Liked Songs': 'احفظ في المفضلة',
  'Smart saving for frequently played songs': 'الحفظ الذكي للأغاني المتكررة',
  'Temporarily saves eligible recordings during playback and may use Wi-Fi data.': 'يحفظ التسجيلات المؤهلة مؤقتًا أثناء التشغيل وقد يستخدم بيانات شبكة Wi‑Fi.',
  'Start transition (seconds before end)': 'بدء الانتقال (ثوانٍ قبل نهاية الأغنية)',
  'Fade duration (seconds)': 'مدة التلاشي (بالثواني)',
  'Volume': 'مستوى الصوت',
  'Volume down': 'خفض الصوت',
  'Volume up': 'رفع الصوت',
  'Toggle mute': 'كتم الصوت أو تشغيله',
  'Smooth transitions between songs': 'الانتقال السلس بين الأغاني',
  'When the fade ends, only the next song plays. Keep Musicy visible. Online transitions require Normal mode and a supported connection.': 'عند انتهاء التلاشي تستمر الأغنية التالية وحدها. أبقِ Musicy ظاهرًا. يتطلب الانتقال عبر الإنترنت الوضع العادي واتصالًا مدعومًا.',
  'Refresh network usage': 'حدّث استخدام الشبكة',
  'Keep offline': 'احتفظ دون اتصال',
  'Clear temporary audio': 'امسح الصوت المؤقت',
  'Temporary audio cleared.': 'مُسح الصوت المؤقت.',
  'Local copies can be lost if app data is cleared or the browser reclaims storage.': 'قد تفقد النسخ المحلية عند مسح بيانات التطبيق أو عندما يسترد المتصفح مساحة التخزين.',
  'Saved on this device.': 'محفوظة على هذا الجهاز.',
  'No single authorized download was found. You can attach a matching audio file.': 'لم يُعثر على تنزيل واحد مصرح به. يمكنك إرفاق ملف صوتي مطابق.',
  'Save on this connection? Downloads may use mobile data.': 'هل تريد الحفظ عبر هذا الاتصال؟ قد تستخدم التنزيلات بيانات الجوال.',
  'Save for offline': 'حفظ للتشغيل دون اتصال',
  'Save playlist for offline': 'حفظ قائمة التشغيل دون اتصال',
  'Save favorites for offline': 'حفظ المفضلة دون اتصال',
  'Only provider-approved downloads can be saved. You can also attach a matching audio file.': 'يمكن حفظ التسجيلات التي يجيز مزودها تنزيلها. يمكنك أيضًا إرفاق ملف صوتي مطابق.',
  'This connection may be limited. Downloads may use mobile data.': 'قد يكون هذا الاتصال محدودًا. قد تستهلك التنزيلات بيانات الهاتف.',
  'Saved {saved} of {total} recordings · {unavailable} unavailable · {failed} failed': 'تم حفظ {saved} من {total} تسجيل · {unavailable} غير متاح · تعذر حفظ {failed}',
  'Saved “{title}” on this device.': 'تم حفظ «{title}» على هذا الجهاز.',
  'Download size · {size} MB': 'حجم التنزيل · {size} ميغابايت',
  'Checking recording…': 'جارٍ التحقق من التسجيل…',
  'Shuffle tracks': 'تشغيل المقاطع عشوائيًا',
  'Start saving': 'بدء الحفظ',
  'Continue saving': 'متابعة الحفظ',
  'Retry failed downloads': 'إعادة محاولة التنزيلات الفاشلة',
  'Downloading…': 'جارٍ التنزيل…',
  'Saving cancelled.': 'أُلغي الحفظ.',
  'Not enough app storage.': 'مساحة تخزين التطبيق غير كافية.',
  'Download failed. You can retry.': 'تعذّر التنزيل. يمكنك إعادة المحاولة.',
  'The file must be the same version of this recording.': 'يجب أن يكون الملف من النسخة نفسها لهذا التسجيل.',
  'Choose an audio file up to 60 MB.': 'اختر ملفًا صوتيًا لا يتجاوز 60 ميغابايت.',
  'Previews cannot be attached as recordings.': 'لا يمكن إرفاق المعاينات كتسجيلات كاملة.',
  'The file tags must match this song and artist.': 'يجب أن تطابق بيانات الملف الأغنية والفنان.',
  'Unsupported audio format': 'صيغة الصوت غير مدعومة',
  'Could not attach the audio file.': 'تعذّر إرفاق الملف الصوتي.',
  'Recording unavailable offline.': 'التسجيل غير متاح دون اتصال.',
  'Recording took too long to load.': 'استغرق تحميل التسجيل وقتًا أطول من المسموح.',
  'No playable full recording found': 'لم يُعثر على تسجيل كامل قابل للتشغيل',
  'Retry playback': 'إعادة محاولة التشغيل',
  'Skipping to the next track.': 'جارٍ الانتقال إلى المقطع التالي.',
  'Attach offline audio': 'أرفق ملفًا للتشغيل دون اتصال',
  'Remove from queue': 'أزل من قائمة الانتظار',
  'More actions': 'إجراءات أخرى'
});

Object.assign(arabic, {
  "Play all": "تشغيل الكل",
  "Shuffle": "تشغيل عشوائي",
  "Add all to queue": "إضافة الكل لقائمة الانتظار",
  "Chart playback uses your local recordings. Use More to open the official source.": "تشغيل الشارت يستخدم تسجيلاتك المحلية. افتح المزيد للانتقال للمصدر الرسمي.",
  "Chart action cancelled.": "تم إلغاء الإجراء.",
  "Official source is unavailable offline.": "المصدر الرسمي غير متاح دون إنترنت.",
  "Choose a local recording": "اختر التسجيل المحلي",
  "Checking local recordings…": "جاري التحقق من التسجيلات المحلية…",
  "Checking local recordings: {done}/{total}": "جاري التحقق من التسجيلات: {done}/{total}",
  "No recording selected.": "لم يتم اختيار تسجيل.",
  "No matching local recording. Import your audio or open the official source.": "لا يوجد تسجيل محلي مطابق. استورد ملفك أو افتح المصدر الرسمي.",
  "No matching local recordings. Your queue was not changed.": "لا توجد تسجيلات محلية مطابقة. لم يتم تغيير قائمة الانتظار.",
  "At least two matching local recordings are needed for shuffle.": "يلزم تسجيلان محليان مطابقان على الأقل للتشغيل العشوائي.",
  "Local recordings prepared: {count}. Unavailable or ambiguous: {skipped}.": "تم تجهيز {count} تسجيل محلي. غير متاح أو غير محدد: {skipped}.",
  "Local recording selected.": "تم اختيار التسجيل المحلي.",
  "Could not read the local library. Try again.": "تعذرت قراءة المكتبة المحلية. حاول مجددًا.",
  "Toggle local favorite": "تبديل المفضلة المحلية",
  "Open official source": "فتح المصدر الرسمي",
  "Chart changed. Try again.": "تغيرت القائمة. حاول مجددًا.",
  "Saved to Liked Songs.": "تم الحفظ في المفضلة.",
  "Removed from Liked Songs.": "تم الحذف من المفضلة."
});

Object.assign(arabic, {
  "Remove from playlist": "حذف من قائمة التشغيل",
  "Could not complete this action.": "تعذر إكمال الإجراء."
});

Object.assign(arabic, {"Shuffle local tracks":"خلط التسجيلات المحلية","Play all local":"تشغيل كل التسجيلات المحلية"});

Object.assign(arabic, {"Recording unavailable in Musicy":"التسجيل غير متاح داخل Musicy","Only matched local recordings can be added to the queue.":"يمكن إضافة التسجيلات المحلية المطابقة فقط لقائمة الانتظار.","This recording is not available for internal playback. Your queue has not changed.":"التسجيل مش متاح للتشغيل داخل التطبيق. قائمة الانتظار لم تتغير.","Open in YouTube Music":"فتح في YouTube Music","Open first track in YouTube Music":"فتح أول أغنية في YouTube Music","Open local library":"فتح المكتبة المحلية"});

Object.assign(arabic, {"Recording unavailable in Musicy.":"التسجيل غير متاح للتشغيل.","No playable recordings in this chart. Your queue was not changed.":"لا توجد تسجيلات متاحة للتشغيل في هذه القائمة. لم تتغير قائمة الانتظار.","Not enough playable recordings to shuffle.":"عدد التسجيلات المتاحة لا يكفي للتشغيل العشوائي.","{count} recordings queued. Unavailable: {skipped}.":"تمت إضافة {count} تسجيل للقائمة. غير متاح: {skipped}.","Chart recordings without an authorized playable source are unavailable.":"التسجيلات غير المتاحة من مصدر مصرح به لا يمكن تشغيلها."});

Object.assign(arabic, {"{count} entries queued.":"تمت إضافة {count} عنصر لقائمة الانتظار."});
function preference(key, values, fallback) {
  try {
    const value = localStorage.getItem(key);
    if (values.has(value)) return value;
  } catch {}
  return fallback;
}

function persist(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

let theme = preference(THEME_KEY, themes, 'dark');
let language = preference(LANGUAGE_KEY, languages, 'en');

export function translate(message, values = {}) {
  const localized = language === 'ar' && Object.hasOwn(arabic, message) ? arabic[message] : message;
  return localized.replace(/\{(\w+)\}/g, (placeholder, key) => values[key] ?? placeholder);
}

const messageValues = new WeakMap();
export function setInterfaceMessage(node, message, values = {}) {
  node.dataset.message = message;
  messageValues.set(node, values);
  node.textContent = translate(message, values);
}

export const interfaceLanguage = () => language;

export function resolvedTheme(value, systemDark) {
  return value === 'system' ? (systemDark ? 'dark' : 'light') : value;
}

export function bindInterfacePreferences(settings) {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const themeSelect = settings.querySelector('#musicyTheme');
  const languageSelect = settings.querySelector('#musicyLanguage');

  function applyTheme() {
    const current = resolvedTheme(theme, system.matches);
    root.dataset.theme = current;
    root.classList.toggle('wa-dark', current === 'dark');
    root.classList.toggle('wa-light', current === 'light');
    document.querySelector('meta[name="theme-color"]').content = current === 'dark' ? '#160F14' : '#D5C7CB';
  }

  function applyLanguage() {
    const greeting = document.getElementById?.("mobileShortcutsHeading");
    const hour = new Date().getHours();
    if (greeting) setInterfaceMessage(greeting, hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");
    root.lang = language;
    root.dir = language === 'ar' ? 'rtl' : 'ltr';
    for (const node of document.querySelectorAll('[data-message], [data-label], [data-placeholder], [data-tooltip]')) {
      if (node.dataset.message) node.textContent = translate(node.dataset.message, messageValues.get(node));
      if (node.dataset.label) node.setAttribute('aria-label', translate(node.dataset.label));
      if (node.dataset.placeholder) node.setAttribute('placeholder', translate(node.dataset.placeholder));
      if (node.dataset.tooltip) node.setAttribute('title', translate(node.dataset.tooltip));
    }
  }

  themeSelect.value = theme;
  languageSelect.value = language;
  themeSelect.onchange = () => {
    if (!themes.has(themeSelect.value)) return;
    theme = themeSelect.value;
    persist(THEME_KEY, theme);
    applyTheme();
  };
  languageSelect.onchange = () => {
    if (!languages.has(languageSelect.value) || languageSelect.value === language) return;
    language = languageSelect.value;
    persist(LANGUAGE_KEY, language);
    applyLanguage();
    document.dispatchEvent(new Event('musicy-language'));
  };
  system.addEventListener('change', () => { if (theme === 'system') applyTheme(); });
  applyTheme();
  applyLanguage();
}
