# تحقق هوية الفنان والفهرس

أُجري الفحص بتاريخ 29 ديسمبر 2026 من نسخة العمل الخاصة بمعالجة Preview 3. استُخدمت مسارات البيانات الوصفية الحالية والمحول المثبت محليًا ytmusicapi 1.12.4. لا تثبت العينة أن المحول واجهة رسمية أو أن الاستجابات تمثل كتالوجًا كاملًا. لم تُستدعَ أي نقطة لجلب الصوت أو تشغيله.

| الطلب | النتيجة الملحوظة |
|---|---|
| بحث الفنان Ramy Sabry عبر محول YouTube Music | معرّف صفحة الفنان UCm2InzSdDYk1zurgB73wBEw |
| get_artist على معرّف صفحة الفنان | حقل channelId هو UCgco-cyIo51X1QWSVvb_bSw، وهو المعرّف المنشور في [Wikidata](https://www.wikidata.org/wiki/Q7289537) |
| get_artist على القناة المنشورة | استجابة فنان تتضمن أقسام الألبومات والإصدارات المنفردة والأغاني |
| Albumaty، الفنان 102 | 10 إصدارات و172 تسجيلًا في الاستجابة المباشرة. مفتاح الفنان ومعرّف Spotify موجودان في catalog-index.json |
| YouTube Music، الطلب الأول | 20 إصدارًا و5 تسجيلات أولية، مع مؤشرات متابعة للألبومات والإصدارات المنفردة والأغاني |
| YouTube Music، صفحة الألبومات التالية | 18 صفًا، لا مؤشر متابعة |
| YouTube Music، صفحة الإصدارات المنفردة التالية | 75 صفًا، لا مؤشر متابعة |
| YouTube Music، صفحة الأغاني التالية | 100 صف، مؤشر متابعة موجود |

الأعداد تخص كل استجابة قبل طرح التداخل وإضافة الفهرس المحلي. [صفحة MusicBrainz](https://musicbrainz.org/artist/c56854be-e64b-4d5e-94fc-86c4c85d8f30) تخص رامي صبري. بحث رامي جمال أعاد معرّفًا آخر لم ينجح طلب صفحة الفنان عليه في هذه العينة. القناة المنشورة لرامي جمال استجابت، وبقي معرّف البحث منفصلًا لحين ظهور دليل مباشر يربط المعرّفين.

أوامر إعادة فحص البيانات الوصفية العامة من جذر المشروع على Windows.

~~~powershell
@'
import alpha_server as server
import albumaty_provider as albumaty

key = 'UCgco-cyIo51X1QWSVvb_bSw'
identity = server.yt().get_artist('UCm2InzSdDYk1zurgB73wBEw')
assert identity.get('channelId') == key
local = albumaty.collection('artist', '102')
remote = server.collection('artist', key)
print('Albumaty:', len(local['albums']), len(local['tracks']))
print('YouTube Music:', len(remote['albums']), len(remote['tracks']))
for section in remote['coverage']:
    if section.get('nextCursor'):
        page = server.artist_album_page(key, section['nextCursor'])
        print(page['section'], len(page['items']), bool(page['nextCursor']))
'@ | & .venv/Scripts/python.exe -
~~~

تغطي اختبارات Node المعزولة فتح صفحة الفنان من المدخلين، وأولوية الصورة، واتحاد البيانات ونسبتها، وفصل الإصدار الحي والفنان الملتبس، وترحيل السجل مرتين، ومؤشرات متابعة مستقلة، والعمل بنتائج Albumaty عند فشل YouTube Music.

~~~powershell
node --test tests/artist-identity.test.mjs tests/search-metadata.test.mjs tests/search-session.test.mjs tests/search-sources.test.mjs
~~~

اختبار واجهة Chromium المعزول على عرض 390 وارتفاع 844 استخدم مزودين اصطناعيين وحدود الشبكة بين المتصفح والخادم المحلي. من بحث عربي وبحث لاتيني ظهرت نتيجة فنان واحدة، وفتحت نفس مجموعة الألبومات، وظهر غلاف الفنان من YouTube Music وشارتا المصدرين على الإصدار المشترك. تحوّل سجل الفنانين القديم إلى صف واحد مع بقاء الاستعلامين، ولم تُرصد طلبات لنقاط الصوت. لا يستبدل ذلك فحص واجهة WebView على المحاكي.

نجحت اختبارات Python الخاصة بحالات الفئات ومؤشرات الصفحات، بما يشمل رفض المؤشر المنتهي أو الخاص بفنان آخر وعدم الدوران على مؤشر مكرر.

~~~powershell
& .venv/Scripts/python.exe -m unittest discover -s tests -p 'test_*.py' -v
~~~
