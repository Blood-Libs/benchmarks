#!/usr/bin/env node
// Deterministic generator for 281-whatlang benchmark fixture ("WTL1").
// Produces ~1,500 realistic multilingual snippets (~190 KiB) across 28+ languages
// covering Latin, Cyrillic, Arabic, Devanagari, Greek, Hebrew, CJK/Kana/Hangul,
// Thai, mixed-script texts, short phrases, and empty/numeric/punctuation inputs.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// Curated natural-language clause banks across 28 languages and 11+ scripts.
const BANKS = [
  {
    code: 'eng', weight: 75,
    clauses: [
      'Modern distributed systems rely on deterministic state machines and clear fault boundaries.',
      'The morning train arrived ahead of schedule despite heavy rain across the northern valley.',
      'Scientists observed a remarkable migration pattern along the coastal wetlands this autumn.',
      'Every software library benefits from thorough testing, predictable memory behavior, and concise documentation.',
      'During the conference, engineers discussed compiler optimization, network latency, and storage reliability.',
      'Reading historical archives reveals how maritime trade connected distant ports for centuries.',
      'Please review the updated schedule before confirming your travel arrangements for next week.',
      'Fresh coffee and warm bread greeted early visitors at the neighborhood market.',
    ],
  },
  {
    code: 'por', weight: 70,
    clauses: [
      'Além de tudo o que foi discutido ontem, também encontramos soluções práticas para reduzir a latência.',
      'A biblioteca municipal promove oficinas de leitura, música clássica e história regional durante o verão.',
      'Os engenheiros analisaram cuidadosamente os registros de desempenho antes de aprovar a nova versão.',
      'O café da manhã na padaria da esquina reúne moradores e visitantes desde as primeiras horas do dia.',
      'Durante a expedição científica, os pesquisadores catalogaram dezenas de espécies raras na floresta.',
      'É fundamental garantir transparência, segurança e simplicidade em qualquer ferramenta de uso cotidiano.',
      'A viagem de trem pelas montanhas revelou paisagens inesquecíveis sob o céu limpo da manhã.',
      'Novas tecnologias de armazenamento permitem processar grandes volumes de dados com baixo consumo.',
    ],
  },
  {
    code: 'spa', weight: 70,
    clauses: [
      'Además de todo lo anteriormente dicho, también encontramos mejoras notables en el rendimiento diario.',
      'El museo de historia natural inauguró una exposición dedicada a los océanos y la biodiversidad.',
      'Todos los viajeros recibieron información actualizada sobre las rutas ferroviarias hacia la costa.',
      'La arquitectura tradicional del centro histórico conserva patios luminosos y fuentes de piedra.',
      'Los investigadores publicaron un informe detallado sobre energía renovable y redes eléctricas modernas.',
      'Cada mañana el mercado local ofrece frutas frescas, pan artesanal y especias de distintas regiones.',
      'Aprender varios idiomas facilita la comunicación internacional y enriquece la perspectiva cultural.',
      'El equipo técnico verificó cada módulo antes de desplegar la actualización en producción.',
    ],
  },
  {
    code: 'fra', weight: 60,
    clauses: [
      'Les chercheurs ont présenté une étude approfondie sur la préservation des forêts alpines en Europe.',
      'Chaque matin, les habitants se retrouvent sur la place du marché pour acheter du pain frais.',
      'La nouvelle ligne ferroviaire relie désormais les principales villes industrielles en moins de deux heures.',
      'Une conception logicielle rigoureuse privilégie la clarté du code, la sécurité et la rapidité.',
      'Le festival international de musique accueille des orchestres venus de nombreux pays cet été.',
      'Dans cette ancienne bibliothèque, des manuscrits rares sont soigneusement restaurés chaque année.',
      'Les prévisions météorologiques annoncent un temps ensoleillé et agréable pour toute la semaine.',
    ],
  },
  {
    code: 'deu', weight: 60,
    clauses: [
      'Die Ordnung muss für immer in diesem Projekt bleiben, damit alle Entwickler effizient arbeiten können.',
      'Während der langen Zugfahrt durch das Rheintal genossen die Reisenden den Blick auf alte Burgen.',
      'Wissenschaftler entwickeln zuverlässige Verfahren zur Speicherung erneuerbarer Energie im Winter.',
      'In der kleinen Bäckerei am Marktplatz duftet es schon früh am Morgen nach frischem Brot.',
      'Moderne Compiler analysieren Programme sehr gründlich und erzeugen äußerst kompakten Maschinencode.',
      'Die historische Universität feiert in diesem Jahr ihr fünfhundertjähriges Bestehen mit vielen Vorträgen.',
      'Klare Schnittstellen und umfassende Tests verhindern unerwartete Fehler in kritischen Systemen.',
    ],
  },
  {
    code: 'ita', weight: 50,
    clauses: [
      'Nel centro storico della città si trovano antiche librerie, piazze silenziose e botteghe artigiane.',
      'Gli ingegneri hanno ottimizzato il motore di ricerca per rispondere in pochi millisecondi.',
      'Durante la stagione primaverile i giardini botanici offrono percorsi guidati per studenti e famiglie.',
      'La tradizione culinaria regionale valorizza ingredienti semplici, olio extravergine e spezie locali.',
      'Il nuovo osservatorio astronomico permette di studiare galassie lontane con straordinaria nitidezza.',
      'Ogni settimana il teatro comunale propone concerti sinfonici e rassegne cinematografiche.',
    ],
  },
  {
    code: 'nld', weight: 45,
    clauses: [
      'De geschiedenis van Nederland omvat eeuwen van scheepvaart, waterbeheer en internationale handel.',
      'Elke ochtend fietsen duizenden inwoners langs de grachten naar hun werk of naar de universiteit.',
      'Het nieuwe onderzoeksinstituut werkt samen met internationale partners aan duurzame energiebronnen.',
      'In de bibliotheek worden historische kaarten en zeldzame drukken zorgvuldig digitaal bewaard.',
      'De trein vertrekt stipt op tijd vanaf het hoofdstation richting de kust en de havensteden.',
      'Betrouwbare software vereist heldere specificaties, nauwkeurige tests en voorspelbare prestaties.',
    ],
  },
  {
    code: 'pol', weight: 45,
    clauses: [
      'Wszystkie istoty ludzkie rodzą się wolne i równe pod względem swej godności i swych praw.',
      'W zabytkowym centrum miasta znajdują się muzea, księgarnie oraz liczne kawiarnie z długą tradycją.',
      'Zespół programistów przygotował nową wersję biblioteki z pełnym zestawem testów jednostkowych.',
      'Podczas jesiennej wędrówki w górach turyści podziwiali rozległe widoki i spokojne doliny.',
      'Nowoczesna kolej regionalna znacznie skróciła czas podróży między największymi ośrodkami kraju.',
      'Badania naukowe nad ochroną środowiska przynoszą coraz lepsze rozwiązania dla przemysłu.',
    ],
  },
  {
    code: 'tur', weight: 45,
    clauses: [
      'İstanbul, Türkiye\'nin en kalabalık şehri ve köklü bir kültürel, ekonomik ve ticari merkezidir.',
      'Sabah erken saatlerde boğaz kıyısında yürüyüş yapan insanlar taze simit ve sıcak çay alırlar.',
      'Yazılım mühendisleri sistemin hızını artırmak ve bellek kullanımını azaltmak için çalıştılar.',
      'Üniversite kütüphanesinde tarih, edebiyat ve doğa bilimleri üzerine binlerce kaynak bulunmaktadır.',
      'Anadolu\'nun farklı bölgelerinde geleneksel el sanatları ve yerel mutfak kültürü yaşatılmaktadır.',
      'Yeni yüksek hızlı tren hattı şehirler arasındaki ulaşımı çok daha konforlu hale getirdi.',
    ],
  },
  {
    code: 'vie', weight: 40,
    clauses: [
      'Tất cả mọi người sinh ra đều được tự do và bình đẳng về nhân phẩm và quyền lợi.',
      'Buổi sáng sớm tại thành phố rất nhộn nhịp với những quán cà phê nhỏ ven đường.',
      'Các kỹ sư phần mềm đang tối ưu hóa thuật toán để xử lý dữ liệu nhanh và chính xác hơn.',
      'Thư viện quốc gia lưu giữ hàng trăm nghìn đầu sách quý về lịch sử, văn hóa và khoa học.',
      'Chuyến du lịch dọc bờ biển miền Trung mang lại nhiều trải nghiệm thú vị về thiên nhiên.',
    ],
  },
  {
    code: 'swe', weight: 40,
    clauses: [
      'Alla människor är födda fria och lika i värde och rättigheter i ett öppet samhälle.',
      'Under sommaren reser många familjer ut i skärgården för att njuta av havet och naturen.',
      'Forskare vid universitetet presenterade nya resultat kring hållbar energi och smarta elnät.',
      'Det lokala biblioteket anordnar föreläsningar om litteratur, historia och modern teknik.',
      'Snabba tåg förbinder numera de största städerna med täta avgångar under hela dagen.',
    ],
  },
  {
    code: 'ron', weight: 40,
    clauses: [
      'Toate ființele umane se nasc libere și egale în demnitate și în drepturi fundamentale.',
      'În centrul vechi al orașului se găsesc librării primitoare, muzee și clădiri de patrimoniu.',
      'Echipa de ingineri a îmbunătățit considerabil viteza de procesare și stabilitatea sistemului.',
      'Călătoria prin munții Carpați oferă priveliști spectaculoase în orice anotimp al anului.',
      'Universitatea organizează anual conferințe dedicate științei calculatoarelor și matematicii.',
    ],
  },
  {
    code: 'ces', weight: 40,
    clauses: [
      'Všichni lidé rodí se svobodní a sobě rovní co do důstojnosti a základních lidských práv.',
      'Historické město přitahuje návštěvníky svými kamennými mosty, věžemi a klidnými zahradami.',
      'Vývojáři pečlivě ověřili výkon programu na rozsáhlé sadě vícejazyčných textových ukázek.',
      'Ranní vlak projíždí zeleným údolím a zastavuje v několika malebných horských obcích.',
      'Národní knihovna postupně digitalizuje vzácné rukopisy a staré mapy střední Evropy.',
    ],
  },
  {
    code: 'ind', weight: 40,
    clauses: [
      'Semua orang dilahirkan merdeka dan mempunyai martabat serta hak-hak yang sama di masyarakat.',
      'Pasar tradisional di pusat kota menyediakan aneka rempah, buah segar, dan makanan khas daerah.',
      'Para insinyur merancang sistem perangkat lunak yang cepat, hemat memori, dan mudah dipelihara.',
      'Perjalanan menuju pegunungan pada pagi hari menghadirkan udara sejuk dan pemandangan indah.',
      'Perpustakaan daerah membuka ruang baca modern untuk pelajar, peneliti, dan masyarakat umum.',
    ],
  },
  {
    code: 'fin', weight: 35,
    clauses: [
      'Kaikki ihmiset syntyvät vapaina ja tasavertaisina arvoltaan ja oikeuksiltaan maailmassa.',
      'Kesäisin järvien rannalla vietetään rauhallisia päiviä luonnon ja metsien keskellä.',
      'Tutkijat kehittävät uusia menetelmiä puhtaan energian varastointiin pohjoisissa olosuhteissa.',
      'Kaupunginkirjasto tarjoaa kaikille avoimia lukusaleja, tapahtumia ja digitaalisia aineistoja.',
    ],
  },
  {
    code: 'epo', weight: 35,
    clauses: [
      'Ĉiuj redaktantoj de la komunumo kunlaboras libere kaj sekvas klarajn regulojn pri kvalito.',
      'Hodiaŭ matene la suno brilas super la trankvila parko kaj multaj homoj promenas.',
      'Programistoj ŝatas simplajn ilojn, kiuj funkcias fidinde kaj rapide sur ĉiuj platformoj.',
      'Lerni novan lingvon malfermas pordojn al riĉaj kulturoj kaj amikecoj tra la tuta mondo.',
    ],
  },
  {
    code: 'rus', weight: 55,
    clauses: [
      'Благодаря современным алгоритмам можно быстро и точно определять язык любого текстового документа.',
      'Утренний поезд отправился точно по расписанию и вскоре выехал за пределы большого города.',
      'В научной библиотеке хранятся редкие издания по математике, астрономии и мировой истории.',
      'Инженеры провели тщательное тестирование системы под высокой нагрузкой перед выпуском обновления.',
      'Осенью парки и набережные города особенно красивы в мягком свете утреннего солнца.',
      'Открытые стандарты и понятная документация помогают командам создавать надёжные решения.',
    ],
  },
  {
    code: 'ukr', weight: 45,
    clauses: [
      'Усі люди народжуються вільними і рівними у своїй гідності та основних правах.',
      'Та нічого, все нормально, завтра зранку поїдемо до бібліотеки та обговоримо новий проєкт.',
      'Інженери ретельно перевірили швидкість роботи програми на великому наборі тестових даних.',
      'Навесні в ботанічному саду квітнуть рідкісні рослини і збирається багато відвідувачів.',
      'Сучасні технології дозволяють створювати швидкі, компактні та надійні програмні бібліотеки.',
    ],
  },
  {
    code: 'bul', weight: 35,
    clauses: [
      'Всички хора се раждат свободни и равни по достойнство и права в обществото.',
      'Рано сутринта влакът преминава през планинския проход и пристига в крайбрежния град.',
      'Научният екип представи подробно изследване за опазването на природата и чистата енергия.',
      'В градската библиотека редовно се провеждат срещи с писатели, историци и млади читатели.',
    ],
  },
  {
    code: 'srp', weight: 35,
    clauses: [
      'Сва људска бића рађају се слободна и једнака у достојанству и основним правима.',
      'Током пролећа многи посетиоци шетају дуж реке и уживају у старим градским трговима.',
      'Развојни тим је оптимизовао алгоритам како би обрада текстова била брза и поуздана.',
      'Универзитетска библиотека чува вредне рукописе, старе карте и богату научну грађу.',
    ],
  },
  {
    code: 'ara', weight: 40,
    clauses: [
      'يولد جميع الناس أحراراً متساوين في الكرامة والحقوق وعليهم أن يتعاملوا بروح الإخاء.',
      'تحتوي المكتبة الوطنية على آلاف المخطوطات التاريخية والكتب العلمية النادرة للباحثين.',
      'يعمل المهندسون على تطوير برمجيات سريعة وموثوقة لتحليل النصوص ومعالجة البيانات.',
      'في الصباح الباكر يمتلئ السوق القديم برائحة القهوة الطازجة والخبز الدافئ والتوابل.',
      'شهدت المدينة الساحلية مهرجاناً ثقافياً كبيراً شارك فيه فنانون وموسيقيون من عدة دول.',
    ],
  },
  {
    code: 'pes', weight: 35,
    clauses: [
      'همه افراد بشر آزاد به دنیا می‌آیند و از لحاظ حیثیت و حقوق با یکدیگر برابر هستند.',
      'کتابخانه مرکزی دانشگاه مجموعه‌ای ارزشمند از کتاب‌های علمی، ادبی و تاریخی را نگهداری می‌کند.',
      'پژوهشگران روش‌های تازه‌ای برای بهینه‌سازی مصرف انرژی و حفاظت از محیط زیست ارائه کردند.',
      'در فصل بهار باغ‌های قدیمی شهر با شکوفه‌های رنگارنگ و هوای دلپذیر میزبان مسافران است.',
    ],
  },
  {
    code: 'hin', weight: 35,
    clauses: [
      'सभी मनुष्यों को गौरव और अधिकारों के मामले में जन्मजात स्वतन्त्रता और समानता प्राप्त है।',
      'सुबह की ताजी हवा में पहाड़ी रास्तों से गुजरती रेलगाड़ी यात्रियों को अद्भुत दृश्य दिखाती है।',
      'वैज्ञानिकों ने स्वच्छ ऊर्जा और जल संरक्षण के लिए कई उपयोगी तकनीकी उपाय विकसित किए हैं।',
      'राष्ट्रीय पुस्तकालय में इतिहास, साहित्य और विज्ञान से जुड़ी लाखों महत्वपूर्ण पुस्तकें उपलब्ध हैं।',
      'सॉफ्टवेयर इंजीनियरों ने तेज और विश्वसनीय भाषा पहचान प्रणाली का सफल परीक्षण पूरा किया।',
    ],
  },
  {
    code: 'ell', weight: 35,
    clauses: [
      'Όλοι οι άνθρωποι γεννιούνται ελεύθεροι και ίσοι στην αξιοπρέπεια και τα δικαιώματα.',
      'Η αρχαία ιστορία και η φιλοσοφία εμπνέουν ερευνητές και φοιτητές σε όλο τον κόσμο.',
      'Το πρωινό πλοίο αναχώρησε από το λιμάνι με προορισμό τα νησιά του Αιγαίου πελάγους.',
      'Οι μηχανικοί λογισμικού σχεδίασαν ένα ταχύτατο σύστημα ανάλυσης κειμένων χωρίς σφάλματα.',
    ],
  },
  {
    code: 'heb', weight: 40,
    clauses: [
      'כל בני אדם נולדו בני חורין ושווים בערכם ובזכויותיהם וראויים לנהוג באחווה.',
      'בספרייה הלאומית שמורים כתבי יד עתיקים, מפות היסטוריות וספרים נדירים מכל התקופות.',
      'צוות הפיתוח שיפר את ביצועי המערכת וצמצם משמעותית את זמן התגובה בעומס גבוה.',
      'בבוקר אביבי נעים טיילו המבקרים לאורך החוף ונהנו מהאוויר הצח ומהשמש.',
    ],
  },
  {
    code: 'cmn', weight: 45,
    clauses: [
      '人人生而自由，在尊严和权利上一律平等，并应以友爱和尊重的精神相互对待。',
      '清晨的高速列车平稳地穿过群山与河谷，准时抵达风景秀丽的江南古城。',
      '工程师团队对分布式存储引擎进行了全面优化，显著降低了内存占用和响应延迟。',
      '这座历史悠久的图书馆珍藏着大量关于天文、地理、文学和古代医学的典籍。',
      '科研人员在清洁能源与材料科学领域取得了令人鼓舞的新进展。',
    ],
  },
  {
    code: 'jpn', weight: 45,
    clauses: [
      'すべての人間は、生れながらにして自由であり、尊厳と権利について平等です。',
      '春の朝に、静かな公園の桜並木をゆっくり歩きながら新しい一日の予定を考えました。',
      'ソフトウェアの性能測定では、再現性の高いベンチマークと厳密な検証が重要です。',
      'コンピュータプログラミング言語とコンパイラ最適化技術について詳しく議論しました。',
      '高速鉄道は予定通りに中央駅へ到着し、多くの旅行客が歴史ある街並みへ向かいました。',
    ],
  },
  {
    code: 'kor', weight: 40,
    clauses: [
      '모든 인간은 태어날 때부터 자유로우며 그 존엄과 권리에 있어 동등합니다.',
      '이른 아침 기차를 타고 해안 도시로 이동하며 맑은 하늘과 바다를 감상했습니다.',
      '개발팀은 메모리 할당을 최소화하고 처리 속도를 높이는 새로운 알고리즘을 구현했습니다.',
      '국립 도서관에는 역사, 과학, 문학 분야의 귀중한 자료들이 체계적으로 보존되어 있습니다.',
    ],
  },
  {
    code: 'tha', weight: 35,
    clauses: [
      'มนุษย์ทั้งปวงเกิดมามีอิสระและเสมอภาคกันในศักดิ์ศรีและสิทธิพื้นฐานของความเป็นมนุษย์',
      'ในช่วงเช้าตลาดท้องถิ่นเต็มไปด้วยผลไม้สดใหม่ อาหารพื้นเมือง และรอยยิ้มของผู้คน',
      'ทีมวิศวกรได้ปรับปรุงระบบประมวลผลข้อความให้ทำงานได้รวดเร็วและประหยัดหน่วยความจำมากขึ้น',
      'ห้องสมุดแห่งชาติเก็บรักษาเอกสารทางประวัติศาสตร์และวรรณกรรมอันทรงคุณค่าไว้มากมาย',
    ],
  },
];

// Mixed-script / short unambiguous curated snippets
const MIXED_AND_SHORT = [
  'Привет! Текст на русском языке with two English words.',
  'Russian word любовь means love in everyday English conversation.',
  'Hello world! Check our release v2.4.1 notes for latency improvements.',
  'Olá pessoal! A versão 3.0 do servidor já está disponível para testes.',
  'Bonjour à tous, voici le rapport complet numéro 42 de cette semaine.',
  'Hallo zusammen, das neue Update 2026 verbessert die Geschwindigkeit deutlich.',
  'Hola amigos, el informe técnico número 18 incluye todas las métricas.',
  '日本語とEnglishが少し混ざった文章でも正しく判定されます。',
  '中文文档里包含 API 和 HTTP/2 等常见技术缩写。',
  '한국어 문서에도 JSON 이나 WASM 같은 기술 용어가 자주 등장합니다.',
  'Ελληνικό κείμενο με αριθμούς 12345 και σύμβολα!',
  'Καλημέρα σε όλους τους φίλους μας από την Αθήνα!',
  'カタカナテクノロジーシステムベンチマークデータ',
  'ひらがなでかいたやさしいにほんごのぶんしょうです。',
  'İstanbul 2026 konferansı için kayıtlar bugün başladı.',
  'Дуже цікаво, їжа та єдність у сучасній українській культурі!',
];

// Guaranteed-None snippets (empty, whitespace, digits, punctuation, emoji)
const NONE_SNIPPETS = [
  '',
  ' ',
  '   \t\n\r  ',
  '1234567890',
  '2026-12-31 14:30:00',
  '--- === *** ### @@@ !!! ???',
  '() [] {} <> / \\ | ~ ` ^',
  '3.1415926535 42% 99.95%',
  '😀🎉🚀🔥✨🌍💻⚡',
  '+1 (555) 010-9988',
  '..., ;;; ::: ??? !!!',
  '100 + 200 = 300; 400 / 50 = 8',
];

const rand = mulberry32(0x2817_A71A);
const records = [];

// 1. Add all curated mixed/short snippets twice
for (const s of MIXED_AND_SHORT) {
  records.push(s);
}

// 2. Generate weighted realistic snippets from all 28 language banks
for (const bank of BANKS) {
  const nClauses = bank.clauses.length;
  for (let i = 0; i < bank.weight; i++) {
    const r = rand() % 100;
    const c1 = bank.clauses[(i + (rand() % nClauses)) % nClauses];
    let text;
    if (r < 78) {
      // Single clause (~60-140 bytes)
      text = c1;
    } else if (r < 96) {
      // Two clauses (~140-260 bytes)
      const c2 = bank.clauses[(i + 1 + (rand() % (nClauses - 1))) % nClauses];
      text = `${c1} ${c2}`;
    } else {
      // Three clauses (~260-440 bytes, exercises Tier 2 stack path too!)
      const c2 = bank.clauses[(i + 1) % nClauses];
      const c3 = bank.clauses[(i + 2) % nClauses];
      text = `${c1} ${c2} ${c3}`;
    }
    // Occasional realistic numeric prefix or uppercase headline variation
    const v = rand() % 20;
    if (v === 0) {
      text = `[${100 + (rand() % 900)}] ${text}`;
    } else if (v === 1 && (bank.code === 'eng' || bank.code === 'por' || bank.code === 'deu' || bank.code === 'rus')) {
      text = text.toUpperCase();
    }
    records.push(text);
  }
}

// 3. Add 84 None records (~5% of workload)
for (let i = 0; i < 84; i++) {
  records.push(NONE_SNIPPETS[i % NONE_SNIPPETS.length]);
}

// 4. Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = rand() % (i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

const EXPECTED_SOME = records.length - 84;

// Encode binary bundle:
// Header (16 bytes): "WTL1" | count:u32 LE | expected_some:u32 LE | reserved:u32 LE (0)
// Records: [len:u16 LE, utf8_bytes[len]]
const encodedRecs = records.map((s) => Buffer.from(s, 'utf8'));
let totalBytes = 16;
for (const b of encodedRecs) {
  if (b.length > 65535) throw new Error(`Record too long: ${b.length}`);
  totalBytes += 2 + b.length;
}

const out = Buffer.allocUnsafe(totalBytes);
out.write('WTL1', 0, 'ascii');
out.writeUInt32LE(records.length, 4);
out.writeUInt32LE(EXPECTED_SOME, 8);
out.writeUInt32LE(0, 12);

let off = 16;
for (const b of encodedRecs) {
  out.writeUInt16LE(b.length, off);
  off += 2;
  b.copy(out, off);
  off += b.length;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');
console.log(
  `Wrote ${OUT_PATH}: ${out.length} bytes (${(out.length / 1024).toFixed(2)} KiB), ` +
  `records=${records.length}, expected_some=${EXPECTED_SOME}, sha256=${sha256}`,
);
