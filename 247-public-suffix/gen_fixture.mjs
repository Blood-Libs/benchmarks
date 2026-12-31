#!/usr/bin/env node
// Deterministic fixture generator for benchmark `247-public-suffix`.
// Produces `_bench/247-public-suffix/fixture.bin` in `"PSL1"` framed binary format:
//   [4B magic "PSL1"]
//   [u32 LE psl_len][psl_bytes (UTF-8)]
//   [u32 LE query_count]
//   for each query: [u16 LE host_len][host_bytes]
//
// Also runs an independent JS reference oracle replicating `publicsuffix 2.3.0` (`anycase`)
// + `psl-types 2.0.11` + Mozilla PSL host validation to print the exact FNV-1a 64-bit checksum.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (no Math.random(), no wall-clock time).
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRealisticPsl() {
  const lines = [];
  const push = (s) => lines.push(s);

  push("// This Source Code Form is subject to the terms of the Mozilla Public");
  push("// License, v. 2.0. If a copy of the MPL was not distributed with this");
  push("// file, You can obtain one at https://mozilla.org/MPL/2.0/.");
  push("");
  push("// Realistic Public Suffix List benchmark corpus (~3,000 authentic ICANN + PRIVATE rules).");
  push("");
  push("// ===BEGIN ICANN DOMAINS===");
  push("");

  // 1. Classic gTLDs and modern gTLDs
  push("// Generic & sponsored TLDs");
  const gtlds = [
    "com", "org", "net", "edu", "gov", "mil", "int", "arpa", "aero", "asia",
    "biz", "cat", "coop", "info", "jobs", "mobi", "museum", "name", "post", "pro",
    "tel", "travel", "xxx", "app", "dev", "io", "ai", "cloud", "tech", "online",
    "store", "site", "shop", "blog", "news", "media", "digital", "network", "systems", "software",
    "tools", "codes", "page", "link", "click", "run", "build", "design", "studio", "agency",
    "finance", "bank", "pay", "money", "market", "trade", "exchange", "capital", "ventures", "fund",
    "health", "care", "clinic", "dental", "med", "bio", "science", "earth", "eco", "energy",
    "games", "game", "play", "gg", "tv", "fm", "am", "me", "co", "cc",
    "xyz", "top", "icu", "vip", "club", "life", "world", "today", "live", "space",
    "zone", "center", "group", "team", "works", "solutions", "services", "consulting", "support", "help",
    "email", "chat", "social", "community", "forum", "wiki", "docs", "guide", "academy", "school",
    "university", "college", "institute", "training", "courses", "study", "books", "press", "pub", "art",
    "music", "film", "movie", "video", "photo", "photos", "gallery", "show", "events", "tickets",
    "travel", "flights", "hotels", "holiday", "vacations", "tours", "cruises", "car", "cars", "auto",
    "bike", "boats", "yachts", "house", "homes", "estate", "property", "rent", "land", "city",
    "town", "place", "map", "earth", "global", "international", "express", "delivery", "supply", "logistics",
    "security", "safe", "trust", "law", "legal", "tax", "accountant", "audit", "insure", "claims",
    "pizza", "coffee", "cafe", "bar", "pub", "restaurant", "kitchen", "recipes", "wine", "beer",
    "fashion", "style", "shoes", "watch", "luxury", "gold", "diamonds", "jewelry", "beauty", "salon",
    "fit", "fitness", "yoga", "sport", "football", "soccer", "golf", "tennis", "ski", "surf",
    "pet", "dog", "vet", "garden", "farm", "organic", "green", "solar", "plus", "one",
    "pro", "red", "blue", "black", "pink", "gold", "cool", "fun", "lol", "wtf",
  ];
  const seenIcann = new Set();
  const addIcann = (rule) => {
    if (!seenIcann.has(rule)) {
      seenIcann.add(rule);
      push(rule);
    }
  };
  for (const t of gtlds) addIcann(t);

  // 2. Country-code TLDs with authentic 2nd-level structures
  push("");
  push("// Country-code TLDs (ccTLDs) & structured registries");
  const simpleCctlds = [
    "ac", "ad", "ae", "af", "ag", "al", "am", "ao", "ar", "as", "at", "au", "aw", "ax", "az",
    "ba", "bb", "be", "bf", "bg", "bh", "bi", "bj", "bm", "bn", "bo", "br", "bs", "bt", "bw", "by", "bz",
    "ca", "cd", "cf", "cg", "ch", "ci", "cl", "cm", "cn", "cr", "cu", "cv", "cw", "cx", "cy", "cz",
    "de", "dj", "dk", "dm", "do", "dz", "ec", "ee", "eg", "es", "et", "eu",
    "fi", "fj", "fm", "fo", "fr", "ga", "gd", "ge", "gf", "gh", "gi", "gl", "gm", "gn", "gp", "gq", "gr", "gt", "gu", "gw", "gy",
    "hk", "hm", "hn", "hr", "ht", "hu", "id", "ie", "il", "im", "in", "iq", "ir", "is", "it",
    "je", "jo", "jp", "ke", "kg", "ki", "km", "kn", "kp", "kr", "kw", "ky", "kz",
    "la", "lb", "lc", "li", "lk", "lr", "ls", "lt", "lu", "lv", "ly",
    "ma", "mc", "md", "mg", "mh", "mk", "ml", "mn", "mo", "mp", "mq", "mr", "ms", "mt", "mu", "mv", "mw", "mx", "my", "mz",
    "na", "nc", "ne", "nf", "ng", "ni", "nl", "no", "nr", "nu", "nz",
    "om", "pa", "pe", "pf", "ph", "pk", "pl", "pm", "pn", "pr", "ps", "pt", "pw", "py",
    "qa", "re", "ro", "rs", "ru", "rw", "sa", "sb", "sc", "sd", "se", "sg", "sh", "si", "sk", "sl", "sm", "sn", "so", "sr", "st", "su", "sv", "sx", "sy", "sz",
    "tc", "td", "tf", "tg", "th", "tj", "tk", "tl", "tm", "tn", "to", "tr", "tt", "tw", "tz",
    "ua", "ug", "uk", "us", "uy", "uz", "va", "vc", "ve", "vg", "vi", "vn", "vu", "wf", "ws", "ye", "yt", "za", "zm", "zw",
  ];
  for (const cc of simpleCctlds) addIcann(cc);

  // Authentic second-level schemes across major ccTLDs
  const standard2L = {
    ac: ["com", "edu", "gov", "net", "mil", "org"],
    ae: ["co", "net", "org", "sch", "ac", "gov", "mil"],
    ar: ["com", "coop", "edu", "gob", "gov", "int", "mil", "musica", "mutual", "net", "org", "senasa", "tur"],
    at: ["ac", "co", "gv", "or", "sth"],
    au: ["com", "net", "org", "edu", "gov", "asn", "id", "info", "conf", "oz", "act", "nsw", "nt", "qld", "sa", "tas", "vic", "wa"],
    ca: ["ab", "bc", "mb", "nb", "nf", "nl", "ns", "nt", "nu", "on", "pe", "qc", "sk", "yk", "gc"],
    cn: [
      "ac", "com", "edu", "gov", "net", "org", "mil", "ah", "bj", "cq", "fj", "gd", "gs", "gz", "gx",
      "ha", "hb", "he", "hi", "hl", "hn", "jl", "js", "jx", "ln", "nm", "nx", "qh", "sc", "sd",
      "sh", "sn", "sx", "tj", "xj", "xz", "yn", "zj", "hk", "mo", "tw",
    ],
    co: ["arts", "com", "edu", "firm", "gov", "info", "int", "mil", "net", "nom", "org", "rec", "web"],
    es: ["com", "nom", "org", "gob", "edu"],
    fr: ["tm", "asso", "nom", "prd", "presse", "com", "gouv", "avocat", "aeroport", "chambagri", "chirurgiens-dentistes", "experts-comptables", "geometre-expert", "medecin", "notaires", "pharmacien", "port", "veterinaire"],
    hk: ["com", "edu", "gov", "idv", "net", "org"],
    id: ["ac", "biz", "co", "desa", "go", "mil", "my", "net", "or", "ponpes", "sch", "web"],
    il: ["ac", "co", "gov", "idf", "k12", "muni", "net", "org"],
    in: ["co", "firm", "net", "org", "gen", "ind", "nic", "ac", "edu", "res", "gov", "mil", "5g", "6g", "ai", "am", "bihar", "biz", "business", "ca", "cn", "com", "coop", "cs", "delhi", "dr", "er", "gujarat", "info", "int", "internet", "io", "me", "pg", "post", "pro", "travel", "tv", "uk", "up", "us"],
    kr: ["ac", "co", "es", "go", "hs", "kg", "mil", "ms", "ne", "or", "pe", "re", "sc", "busan", "chungbuk", "chungnam", "daegu", "daejeon", "gangwon", "gwangju", "gyeongbuk", "gyeonggi", "gyeongnam", "incheon", "jeju", "jeonbuk", "jeonnam", "seoul", "ulsan"],
    mx: ["com", "org", "gob", "edu", "net"],
    my: ["com", "net", "org", "gov", "edu", "mil", "name", "biz"],
    nz: ["ac", "co", "cri", "geek", "gen", "govt", "health", "iwi", "kiwi", "maori", "mil", "māori", "net", "org", "parliament", "school"],
    pl: [
      "com", "biz", "net", "art", "edu", "org", "ngo", "gov", "info", "mil", "waw", "warszawa", "wroc", "wroclaw",
      "krakow", "katowice", "poznan", "lodz", "gda", "gdansk", "szczecin", "lublin", "bydgoszcz", "bialystok",
      "olsztyn", "rzeszow", "kielce", "opole", "torun", "zielona-gora", "gorzow", "radom", "czestochowa",
      "sosnowiec", "gliwice", "zabrze", "bytom", "bielsko", "rybnik", "tychy", "slask", "pomorze", "mazowsze",
      "malopolska", "podlasie", "kujawy", "warmia", "mazury", "kaszuby", "beskidy", "bieszczady", "podhale",
      "agro", "aid", "atm", "auto", "gmina", "gsm", "mail", "media", "miasta", "nieruchomosci", "nom",
      "pc", "powiat", "priv", "realestate", "rel", "sex", "shop", "sklep", "sos", "szkola", "targi", "tm", "tourism", "travel", "turystyka",
    ],
    pt: ["com", "edu", "gov", "int", "net", "nome", "org", "publ"],
    ru: [
      "ac", "com", "edu", "gov", "int", "mil", "net", "org", "pp", "adygeya", "altai", "amur", "arkhangelsk",
      "astrakhan", "bashkiria", "belgorod", "bir", "bryansk", "buryatia", "cbg", "chel", "chelyabinsk", "chita",
      "chukotka", "chuvashia", "dagestan", "dudinka", "e-burg", "grozny", "irkutsk", "ivanovo", "izhevsk",
      "jar", "joshkar-ola", "kalmykia", "kaluga", "kamchatka", "karelia", "kazan", "kchr", "kemerovo",
      "khabarovsk", "khakassia", "khv", "kirov", "koenig", "komi", "kostroma", "krasnoyarsk", "kuban",
      "kurgan", "kursk", "lipetsk", "magadan", "mari", "mari-el", "marine", "mordovia", "mosreg", "msk",
      "murmansk", "nalchik", "nnov", "nov", "novosibirsk", "nsk", "omsk", "orenburg", "oryol", "palana",
      "penza", "perm", "pskov", "ptz", "rnd", "ryazan", "sakhalin", "samara", "saratov", "simbirsk",
      "smolensk", "spb", "stavropol", "stv", "surgut", "tambov", "tatarstan", "tom", "tomsk", "tsaritsyn",
      "tsk", "tula", "tuva", "tver", "tyumen", "udm", "udmurtia", "ulan-ude", "vladikavkaz", "vladimir",
      "vladivostok", "volgograd", "vologda", "voronezh", "vrn", "vyatka", "yakutia", "yamal", "yaroslavl",
      "yekaterinburg", "yuzhno-sakhalinsk",
    ],
    sg: ["com", "net", "org", "gov", "edu", "per"],
    th: ["ac", "co", "go", "in", "mi", "net", "or"],
    tr: ["av", "bbs", "bel", "biz", "com", "dr", "edu", "gen", "gov", "info", "mil", "k12", "kep", "name", "net", "org", "pol", "tel", "tsk", "tv", "web"],
    tw: ["edu", "gov", "mil", "com", "net", "org", "idv", "game", "ebiz", "club"],
    ua: [
      "com", "edu", "gov", "in", "net", "org", "cherkassy", "cherkasy", "chernigov", "chernihiv", "chernivtsi",
      "chernovtsy", "ck", "cn", "cr", "crimea", "cv", "dn", "dnepropetrovsk", "dnipropetrovsk", "donetsk",
      "dp", "if", "ivano-frankivsk", "kh", "kharkiv", "kharkov", "kherson", "khmelnitskiy", "khmelnytskyi",
      "kiev", "kirovograd", "km", "kr", "kropyvnytskyi", "krym", "ks", "kv", "kyiv", "lg", "lt", "lugansk",
      "luhansk", "lutsk", "lv", "lviv", "mk", "mykolaiv", "nikolaev", "od", "odesa", "odessa", "pl", "poltava",
      "rivne", "rovno", "rv", "sb", "sebastopol", "sevastopol", "sm", "sumy", "te", "ternopil", "uz",
      "uzhgorod", "vinnica", "vinnytsia", "vn", "volyn", "yalta", "zakarpattia", "zaporizhzhe", "zaporizhzhia",
      "zhitomir", "zhytomyr", "zp", "zt",
    ],
    uk: ["ac", "co", "gov", "ltd", "me", "net", "nhs", "org", "plc", "police"],
    za: ["ac", "agric", "alt", "co", "edu", "gov", "grondar", "law", "mil", "net", "ngo", "nic", "nis", "nom", "org", "school", "tm", "web"],
  };

  for (const [tld, subs] of Object.entries(standard2L)) {
    push("");
    push(`// .${tld}`);
    for (const s of subs) {
      // keep pure ASCII in this loop (maori already included as ASCII)
      if (/^[\x20-\x7e]+$/.test(s)) addIcann(`${s}.${tld}`);
    }
  }

  // 3. Brazil (.br) extensive authentic categories
  push("");
  push("// .br : Registro.br");
  const br2L = [
    "9guacu", "abc", "adm", "adv", "agr", "aju", "am", "anani", "aparecida", "app", "arq", "art", "ato",
    "b", "barueri", "belem", "bhz", "bib", "bio", "blog", "bmd", "boavista", "bsb", "campinagrande",
    "campinas", "caxias", "cim", "cng", "cnt", "com", "coop", "coz", "cri", "cuiaba", "curitiba",
    "def", "des", "det", "dev", "ecn", "eco", "edu", "emp", "enf", "eng", "esp", "etc", "eti",
    "far", "feira", "flog", "floripa", "fm", "fnd", "fortal", "fot", "foz", "fst", "g12", "geo",
    "ggf", "goiania", "gov", "gru", "imb", "ind", "inf", "jab", "jampa", "jdf", "joinville", "jor",
    "jus", "leg", "lel", "log", "londrina", "macapa", "maceio", "manaus", "maringa", "mat", "med",
    "mil", "morena", "mp", "mus", "natal", "net", "niteroi", "not", "ntr", "odo", "ong", "org",
    "osasco", "palmas", "poa", "ppg", "pro", "psc", "psi", "pvh", "qsl", "radio", "rec", "recife",
    "rep", "ribeirao", "rio", "riobranco", "riopreto", "salvador", "sampa", "santamaria", "santoandre",
    "saobernardo", "saogonca", "sjc", "slg", "slz", "sorocaba", "srv", "taxi", "tc", "tec", "teo",
    "the", "tmp", "trd", "tur", "tv", "udi", "vet", "vix", "vlog", "wiki", "zlg",
  ];
  for (const s of br2L) addIcann(`${s}.br`);
  addIcann("*.nom.br");

  // 4. Japan (.jp) generic, prefectures, municipalities, wildcards & exceptions
  push("");
  push("// .jp : JPRS");
  const jp2L = ["ac", "ad", "co", "ed", "go", "gr", "lg", "ne", "or"];
  for (const s of jp2L) addIcann(`${s}.jp`);
  const jpPrefs = [
    "aichi", "akita", "aomori", "chiba", "ehime", "fukui", "fukuoka", "fukushima", "gifu", "gunma",
    "hiroshima", "hokkaido", "hyogo", "ibaraki", "ishikawa", "iwate", "kagawa", "kagoshima", "kanagawa",
    "kochi", "kumamoto", "kyoto", "mie", "miyagi", "miyazaki", "nagano", "nagasaki", "nara", "niigata",
    "oita", "okayama", "okinawa", "osaka", "saga", "saitama", "shiga", "shimane", "shizuoka", "tochigi",
    "tokushima", "tokyo", "tottori", "toyama", "wakayama", "yamagata", "yamaguchi", "yamanashi",
  ];
  for (const p of jpPrefs) addIcann(`${p}.jp`);
  const jpCitiesByPref = {
    kyoto: ["ide", "ayabe", "fukuchiyama", "ine", "joyo", "kameoka", "kizugawa", "kumiyama", "maizuru", "miyazu", "muko", "nagaokakyo", "nantan", "oyamazaki", "seika", "uji", "ujitawara", "wazuka", "yawata", "yosano"],
    tokyo: ["adachi", "akishima", "akiruno", "arakawa", "bunkyo", "chiyoda", "chofu", "chuo", "edogawa", "fuchu", "fussa", "hachioji", "hamura", "higashikurume", "higashimurayama", "higashiyamato", "hino", "inagi", "itabashi", "katsushika", "kita", "kiyose", "kodaira", "koganei", "kokubunji", "komae", "koto", "kunitachi", "machida", "meguro", "minato", "mitaka", "musashimurayama", "musashino", "nakano", "nerima", "nishitokyo", "ome", "ota", "setagaya", "shibuya", "shinagawa", "shinjuku", "suginami", "sumida", "tachikawa", "taito", "tama", "toshima"],
    osaka: ["daito", "fujiidera", "habikino", "hannan", "higashiosaka", "hirakata", "ibaraki", "ikeda", "izumi", "izumiotsu", "izumisano", "kadoma", "kaizuka", "kashiwara", "katano", "kawachinagano", "kishiwada", "matsubara", "minoh", "moriguchi", "neyagawa", "osakasayama", "sennan", "settsu", "shijonawate", "suita", "takaishi", "takatsuki", "tondabayashi", "toyonaka", "yao"],
    hokkaido: ["abashiri", "akabira", "asahikawa", "ashibetsu", "bibai", "chitose", "date", "ebetsu", "eniwa", "fukagawa", "furano", "hakodate", "hokuto", "ishikari", "iwamizawa", "kitahiroshima", "kitami", "kushiro", "mikasa", "monbetsu", "muroran", "nayoro", "nemuro", "noboribetsu", "obihiro", "otaru", "rumoi", "shibetsu", "sunagawa", "takikawa", "tomakomai", "utashinai", "wakkanai", "yubari"],
    aichi: ["aisai", "ama", "anjo", "chiryu", "chita", "gamagori", "handa", "hekinan", "ichinomiya", "inazawa", "inuyama", "iwakura", "kariya", "kasugai", "kitanagoya", "kiyosu", "komaki", "konan", "miyoshi", "nagakute", "nishio", "nisshin", "obu", "okazaki", "owariasahi", "seto", "shinshiro", "tahara", "takahama", "tokai", "tokoname", "toyoake", "toyohashi", "toyokawa", "toyota", "tsushima", "yatomi"],
    kanagawa: ["atsugi", "ayase", "chigasaki", "ebina", "fujisawa", "hadano", "hiratsuka", "isehara", "kamakura", "minamiashigara", "miura", "odawara", "sagamihara", "yamato", "yokosuka", "zama", "zushi"],
    fukuoka: ["asakura", "buzen", "chikugo", "chikushino", "dazaifu", "fukutsu", "iizuka", "itoshima", "kama", "kasuga", "koga", "kurume", "miyama", "miyawaka", "munakata", "nakama", "nogata", "ogori", "okawa", "omuta", "onojo", "tagawa", "ukiha", "yame", "yanagawa", "yukuhashi"],
    hyogo: ["aioi", "akashi", "ako", "amagasaki", "asago", "ashiya", "awaji", "himeji", "itami", "kakogawa", "kasai", "kato", "kawanishi", "miki", "minamiawaji", "nishinomiya", "nishiwaki", "ono", "sanda", "sasayama", "shiso", "sumoto", "takarazuka", "takasago", "tamba", "tatsuno", "toyooka", "yabu"],
    saitama: ["ageo", "asaka", "chichibu", "fujimi", "fujimino", "fukaya", "gyoda", "hanno", "hanyu", "hasuda", "hatogaya", "hidaka", "higashimatsuyama", "honjo", "iruma", "kasukabe", "kawagoe", "kawaguchi", "kazo", "kitamoto", "koshigaya", "kounosu", "kuki", "kumagaya", "misato", "niiza", "okegawa", "sakado", "satte", "sayama", "shiki", "shiraoka", "soka", "toda", "tokorozawa", "tsurugashima", "wako", "warabi", "yashio", "yoshikawa"],
    chiba: ["abiko", "asahi", "chonan", "choshi", "funabashi", "futtsu", "ichihara", "ichikawa", "inzai", "isumi", "kamagaya", "kamogawa", "kashiwa", "katori", "katsuura", "kimitsu", "kisarazu", "matsudo", "minamiboso", "mobara", "nagareyama", "narashino", "narita", "noda", "oamishirasato", "sakura", "sammu", "shiroi", "sodegaura", "sosa", "tateyama", "togane", "tomisato", "urayasu", "yachimata", "yachiyo", "yotsukaido"],
  };
  for (const [pref, cities] of Object.entries(jpCitiesByPref)) {
    for (const c of cities) addIcann(`${c}.${pref}.jp`);
  }
  const jpDesignated = ["kawasaki", "kitakyushu", "kobe", "nagoya", "sapporo", "sendai", "yokohama"];
  for (const d of jpDesignated) addIcann(`*.${d}.jp`);
  for (const d of jpDesignated) addIcann(`!city.${d}.jp`);

  // 5. US states + k12/cc/lib/tec/state/gen (.us)
  push("");
  push("// .us : Neustar / US localities");
  const usStates = [
    "ak", "al", "ar", "as", "az", "ca", "co", "ct", "dc", "de",
    "fl", "ga", "gu", "hi", "ia", "id", "il", "in", "ks", "ky",
    "la", "ma", "md", "me", "mi", "mn", "mo", "ms", "mt", "nc",
    "nd", "ne", "nh", "nj", "nm", "nv", "ny", "oh", "ok", "or",
    "pa", "pr", "ri", "sc", "sd", "tn", "tx", "ut", "va", "vi",
    "vt", "wa", "wi", "wv", "wy",
  ];
  for (const st of usStates) {
    addIcann(`${st}.us`);
    addIcann(`k12.${st}.us`);
    addIcann(`cc.${st}.us`);
    addIcann(`lib.${st}.us`);
  }
  addIcann("dni.us");
  addIcann("fed.us");
  addIcann("isa.us");
  addIcann("kids.us");
  addIcann("nsn.us");
  addIcann("pvt.k12.ma.us");
  addIcann("chtr.k12.ma.us");
  addIcann("paroch.k12.ma.us");

  // 6. Italy (.it) regions & provinces
  push("");
  push("// .it : NIC.it regions & provinces");
  const itRegions = [
    "abruzzo", "basilicata", "calabria", "campania", "emilia-romagna", "friuli-venezia-giulia",
    "lazio", "liguria", "lombardia", "marche", "molise", "piemonte", "puglia", "sardegna",
    "sicilia", "toscana", "trentino-alto-adige", "umbria", "valle-daosta", "veneto",
    "edu", "gov", "roma", "milano", "napoli", "torino", "palermo", "genova", "bologna",
    "firenze", "bari", "catania", "venezia", "verona", "messina", "padova", "trieste",
    "brescia", "parma", "prato", "modena", "reggio-calabria", "reggio-emilia", "perugia",
    "livorno", "ravenna", "cagliari", "foggia", "rimini", "salerno", "ferrara", "sassari",
    "latina", "monza", "siracusa", "pescara", "bergamo", "forli", "trento", "vicenza",
    "terni", "bolzano", "novara", "piacenza", "ancona", "andria", "arezzo", "udine",
    "cesena", "lecce", "pesaro", "barletta", "alessandria", "la-spezia", "pisa", "catanzaro",
    "pistoia", "lucca", "brindisi", "como", "treviso", "busto-arsizio", "marsala", "grosseto",
    "sesto-san-giovanni", "pozzuoli", "varese", "fiumicino", "casoria", "asti", "caserta",
    "gela", "aprilia", "ragusa", "cremona", "carpi", "quartu-santelena", "lamezia-terme",
    "altamura", "imola", "laquila", "massa", "trapani", "viterbo", "cosenza", "potenza",
    "castellammare-di-stabia", "afragola", "vittoria", "crotone", "pomezia", "vigevano",
    "carrara", "caltanissetta", "viareggio", "fano", "savona", "matera", "olbia", "legnano",
    "acerra", "marano-di-napoli", "benevento", "molfetta", "agrigento", "faenza", "cerignola",
    "moncalieri", "foligno", "manfredonia", "tivoli", "cuneo", "trani", "bisceglie", "bitonto",
    "bagheria", "anzio", "portici", "modica", "sanremo", "avellino", "teramo", "montesilvano",
    "siena", "gallarate", "velletri", "cava-de-tirreni", "san-severo", "aversa", "ercolano",
    "civitavecchia", "acireale", "mazara-del-vallo", "rovigo", "pordenone", "battipaglia",
    "rho", "chieti", "scafati", "scandicci",
  ];
  for (const r of itRegions) addIcann(`${r}.it`);

  // 7. Norway (.no) municipalities
  push("");
  push("// .no : Norid");
  const noSubs = [
    "fhs", "vgs", "fylkesbibl", "folkebibl", "museum", "idrett", "priv", "mil", "stat", "dep", "kommune", "herad",
    "oslo", "bergen", "trondheim", "stavanger", "drammen", "fredrikstad", "kristiansand", "sandnes",
    "tromso", "sarpsborg", "skien", "alesund", "sandefjord", "haugesund", "tonsberg", "moss", "porsgrunn",
    "bodo", "arendal", "hamar", "larvik", "halden", "lillehammer", "molde", "harstad", "kongsberg",
    "gjovik", "horten", "askoy", "kristiansund", "narvik", "honefoss", "elverum", "alta", "kongsvinger",
    "grimstad", "levanger", "steinkjer", "mandal", "egersund", "stjordal", "mo-i-rana", "sogne", "bryne",
    "namsos", "notodden", "floro", "forde", "sortland", "hammerfest", "vadso", "vardo", "kirkenes",
    "baerum", "asker", "lillestrom", "ullensaker", "nordre-follo", "lorenskog", "ringsaker", "karmoy",
    "oygarden", "bjornafjorden", "sola", "time", "klepp", "rana", "vefsn", "alstahaug", "meloy",
    "fauske", "lofoten", "vestvagoy", "vagan", "hadsel", "oksnes", "andoy", "senja", "malselv",
    "bardu", "balsfjord", "lyngen", "storfjord", "kafjord", "skjervoy", "nordreisa", "kvanangen",
  ];
  for (const s of noSubs) addIcann(`${s}.no`);

  // 8. Classic ICANN wildcard & exception TLDs
  push("");
  push("// ICANN wildcard & exception rules");
  for (const w of ["*.bd", "*.ck", "!www.ck", "*.er", "*.fk", "*.jm", "*.kh", "*.mm", "*.np", "*.pg", "*.sch.uk"]) {
    addIcann(w);
  }

  // 9. CJK IDN ICANN rules (no Unicode case folding difference between ASCII & UniCase)
  push("");
  push("// Internationalized ICANN suffixes (CJK)");
  addIcann("中国");
  addIcann("公司.cn");
  addIcann("网络.cn");
  addIcann("政务.cn");

  push("");
  push("// ===END ICANN DOMAINS===");
  push("// ===BEGIN PRIVATE DOMAINS===");
  push("");

  const seenPriv = new Set();
  const addPriv = (rule) => {
    if (!seenPriv.has(rule) && !seenIcann.has(rule)) {
      seenPriv.add(rule);
      push(rule);
    }
  };

  // 10. Major Private Cloud, Hosting, PaaS, CDN & SaaS suffixes
  push("// Cloud, PaaS, CDN & Developer Platforms");
  const corePrivate = [
    "github.io", "githubusercontent.com", "pages.dev", "workers.dev", "r2.dev",
    "trycloudflare.com", "cfargotunnel.com", "cloudflareaccess.com", "cloudflarepreview.com",
    "netlify.app", "netlify.com", "vercel.app", "vercel.dev", "now.sh",
    "herokuapp.com", "herokussl.com", "herokudns.com",
    "cloudfront.net", "appspot.com", "web.app", "firebaseapp.com", "run.app", "cloudfunctions.net", "a.run.app",
    "fly.dev", "fly.io", "render.com", "onrender.com", "railway.app", "up.railway.app",
    "azurewebsites.net", "azurestaticapps.net", "azureedge.net", "azurefd.net", "azurecontainer.io",
    "blob.core.windows.net", "table.core.windows.net", "queue.core.windows.net", "file.core.windows.net",
    "cloudapp.azure.com", "cloudapp.net", "trafficmanager.net", "servicebus.windows.net",
    "s3.amazonaws.com", "*.s3.amazonaws.com", "*.compute.amazonaws.com", "*.compute-1.amazonaws.com",
    "*.compute.amazonaws.com.cn", "*.elb.amazonaws.com", "*.elb.amazonaws.com.cn",
    "amplifyapp.com", "awsapprunner.com", "cloudfront.amazonaws.com",
    "bc.platform.sh", "ent.platform.sh", "eu.platform.sh", "us.platform.sh", "*.platformsh.site",
    "fastly.net", "fastlylb.net", "global.prod.fastly.net", "global.ssl.fastly.net",
    "akamaized.net", "akamaihd.net", "edgekey.net", "edgesuite.net",
    "glitch.me", "replit.dev", "repl.co", "replit.app", "codesandbox.io", "csb.app", "stackblitz.io",
    "supabase.co", "supabase.in", "supabase.net", "deno.dev", "val.run", "shuttleapp.rs",
    "ngrok.io", "ngrok.app", "ngrok-free.app", "ngrok-free.dev", "localtunnel.me", "serveo.net", "loca.lt",
    "myshopify.com", "shopifypreview.com", "squarespace.com", "wixsite.com", "webflow.io", "framer.website",
    "wordpress.com", "wpengine.com", "pantheonsite.io", "kinsta.cloud", "acquia-sites.com",
    "tumblr.com", "medium.com", "substack.com", "ghost.io", "notion.site", "gitbook.io", "readthedocs.io",
    "bitbucket.io", "gitlab.io", "codeberg.page", "srht.site", "surge.sh", "neocities.org",
    "duckdns.org", "ddns.net", "hopto.org", "zapto.org", "no-ip.org", "no-ip.biz", "no-ip.info",
    "sytes.net", "myftp.org", "myftp.biz", "servebeer.com", "servegame.com", "servehttp.com",
    "dynv6.net", "v6.army", "v6.navy", "v6.rocks", "freedns.org", "mooo.com", "chickenkiller.com",
    "eu.org", "js.org", "is-a.dev", "thedev.id", "is-cool.dev", "localplayer.dev",
    "uk.com", "us.com", "eu.com", "de.com", "br.com", "cn.com", "jpn.com", "ru.com", "sa.com",
    "se.com", "uk.net", "gb.com", "gb.net", "hu.com", "no.com", "qc.com", "uy.com", "za.com",
    "ar.com", "gr.com", "kr.com", "mex.com", "se.net", "in.net", "jp.net", "co.com", "com.de", "com.se",
    "b-cdn.net", "bunnycdn.com", "kxcdn.com", "stackpathdns.com", "hwcdn.net", "llnwd.net",
    "digitaloceanspaces.com", "ondigitalocean.app", "linodeobjects.com", "vultrusercontent.com",
    "backblazeb2.com", "wasabisys.com", "storage.googleapis.com", "commondatastorage.googleapis.com",
    "storage.yandexcloud.net", "website.yandexcloud.net", "aliyuncs.com", "myqcloud.com",
    "oraclecloud.com", "oci.customer-oci.com", "ibm.com", "mybluemix.net", "appdomain.cloud",
    "pythonanywhere.com", "eu.pythonanywhere.com", "shinyapps.io", "streamlit.app", "hf.space",
    "gradio.live", "modal.run", "replicate.delivery", "wandb.ai", "colab.research.google.com",
    "dev.adobeaemcloud.com", "*.dev.adobeaemcloud.com", "*.compute.estate", "*.alces.network",
    "*.awdev.ca", "*.advisor.ws", "*.banzai.cloud", "*.app.os.fedoraproject.org",
    "home.arpa", "corp.google.com", "googleapis.com", "googleusercontent.com", "withgoogle.com",
    "withyoutube.com", "googlesource.com", "chromiumapp.org", "chromeenterprise.google",
    "s3-ap-northeast-1.amazonaws.com", "s3-ap-southeast-1.amazonaws.com", "s3-ap-southeast-2.amazonaws.com",
    "s3-eu-central-1.amazonaws.com", "s3-eu-west-1.amazonaws.com", "s3-sa-east-1.amazonaws.com",
    "s3-us-east-1.amazonaws.com", "s3-us-west-1.amazonaws.com", "s3-us-west-2.amazonaws.com",
  ];
  for (const r of corePrivate) addPriv(r);

  // 11. Authentic AWS Regional Service Suffixes (real PSL structure)
  push("");
  push("// Amazon Web Services regional endpoints");
  const awsRegions = [
    "us-east-1", "us-east-2", "us-west-1", "us-west-2",
    "af-south-1", "ap-east-1", "ap-south-1", "ap-south-2",
    "ap-southeast-1", "ap-southeast-2", "ap-southeast-3", "ap-southeast-4",
    "ap-northeast-1", "ap-northeast-2", "ap-northeast-3",
    "ca-central-1", "ca-west-1",
    "eu-central-1", "eu-central-2", "eu-west-1", "eu-west-2", "eu-west-3",
    "eu-south-1", "eu-south-2", "eu-north-1",
    "il-central-1", "me-south-1", "me-central-1", "sa-east-1",
    "us-gov-east-1", "us-gov-west-1",
  ];
  const awsServices = [
    "s3", "s3-website", "s3-accesspoint", "s3-accesspoint.dualstack", "dualstack.s3",
    "execute-api", "es", "aos", "vpce", "emrappui-prod", "emrnotebooks-prod",
    "notebook", "studio", "auth", "lambda-url", "on", "data.mediastore",
    "airflow", "mwaa", "awsglobalaccelerator", "apprunner",
  ];
  for (const reg of awsRegions) {
    for (const svc of awsServices) {
      addPriv(`${svc}.${reg}.amazonaws.com`);
    }
    addPriv(`s3-website-${reg}.amazonaws.com`);
    addPriv(`${reg}.elasticbeanstalk.com`);
    addPriv(`${reg}.eks.amazonaws.com`);
    addPriv(`${reg}.rds.amazonaws.com`);
  }

  // 12. Authentic Blogspot / Google / CDN country matrix
  push("");
  push("// Blogspot international domains");
  const blogspotTlds = [
    "ae", "al", "am", "ba", "be", "bg", "bj", "ca", "cf", "ch", "cl", "co.at", "co.id", "co.il",
    "co.ke", "co.nz", "co.uk", "co.za", "com", "com.ar", "com.au", "com.br", "com.by", "com.co",
    "com.cy", "com.ee", "com.eg", "com.es", "com.mt", "com.ng", "com.tr", "com.uy", "cv", "cz",
    "de", "dk", "fi", "fr", "gr", "hk", "hr", "hu", "ie", "in", "is", "it", "jp", "kr", "li",
    "lt", "lu", "md", "mk", "mr", "mx", "my", "nl", "no", "pe", "pt", "qa", "re", "ro", "rs",
    "ru", "se", "sg", "si", "sk", "sn", "td", "tw", "ug", "vn",
  ];
  for (const bt of blogspotTlds) addPriv(`blogspot.${bt}`);

  // 13. Additional authentic Private hosting / dynamic DNS / SaaS suffixes
  push("");
  push("// Dynamic DNS, SaaS & regional private registries");
  const extraPrivateBases = [
    "dyndns.org", "dyndns.biz", "dyndns.info", "dyndns.tv", "from-ak.com", "from-al.com",
    "from-ar.com", "from-az.com", "from-ca.com", "from-co.com", "from-ct.com", "from-dc.com",
    "from-de.com", "from-fl.com", "from-ga.com", "from-hi.com", "from-ia.com", "from-id.com",
    "from-il.com", "from-in.com", "from-ks.com", "from-ky.com", "from-la.com", "from-ma.com",
    "from-md.com", "from-me.com", "from-mi.com", "from-mn.com", "from-mo.com", "from-ms.com",
    "from-mt.com", "from-nc.com", "from-nd.com", "from-ne.com", "from-nh.com", "from-nj.com",
    "from-nm.com", "from-nv.com", "from-ny.com", "from-oh.com", "from-ok.com", "from-or.com",
    "from-pa.com", "from-pr.com", "from-ri.com", "from-sc.com", "from-sd.com", "from-tn.com",
    "from-tx.com", "from-ut.com", "from-va.com", "from-vt.com", "from-wa.com", "from-wi.com",
    "from-wv.com", "from-wy.com", "homeunix.com", "homeunix.net", "homeunix.org",
    "homelinux.com", "homelinux.net", "homelinux.org", "homeip.net", "homedns.org",
    "dnsalias.com", "dnsalias.net", "dnsalias.org", "dnsdojo.com", "dnsdojo.net", "dnsdojo.org",
    "is-a-chef.com", "is-a-chef.net", "is-a-chef.org", "is-a-geek.com", "is-a-geek.net", "is-a-geek.org",
    "kicks-ass.net", "kicks-ass.org", "mine.nu", "podzone.net", "podzone.org", "selfip.biz",
    "selfip.com", "selfip.info", "selfip.net", "selfip.org", "shacknet.nu", "thruhere.net",
    "webhop.biz", "webhop.info", "webhop.net", "webhop.org", "worse-than.tv",
    "synology.me", "diskstation.me", "dscloud.biz", "dscloud.me", "dscloud.mobi", "dsmynas.com",
    "dsmynas.net", "dsmynas.org", "familyds.com", "familyds.net", "familyds.org", "i234.me",
    "myds.me", "myqnapcloud.com", "myasustor.com", "keenetic.link", "keenetic.name", "keenetic.pro",
    "fritz.box", "myfritz.net", "ddnss.de", "dyn-berlin.de", "in-berlin.de", "spdns.de", "spdns.eu",
    "twmail.cc", "twmail.net", "twmail.org", "mymailer.com.tw", "url.tw",
    "altervista.org", "000webhostapp.com", "infinityfreeapp.com", "epizy.com", "rf.gd",
    "free.nf", "byethost7.com", "awardspace.com", "atwebpages.com", "mywebcommunity.org",
    "gearhostpreview.com", "apphb.com", "cloudcontrolled.com", "cloudcontrolapp.com",
    "rhcloud.com", "openshiftapps.com", "bosh-lite.com", "cfapps.io", "cfapps.eu10.hana.ondemand.com",
    "cfapps.us10.hana.ondemand.com", "mycloud.by", "jcloud.ik-server.com", "jelastic.tsukaeru.net",
    "hidora.com", "layershift.co.uk", "mircloud.host", "wedeploy.io", "wedeploy.me", "wedeploy.sh",
    "zeit.world", "now.im", "deta.dev", "deta.app", "cyclic.app", "koyeb.app", "zeabur.app",
    "adaptable.app", "encoreapi.com", "convex.cloud", "convex.site", "turso.io", "neon.tech",
    "upstash.io", "planetscale.com", "cockroachlabs.cloud", "mongodb.net", "elastic-cloud.com",
    "datadoghq.com", "sentry.io", "grafana.net", "auth0.com", "us.auth0.com", "eu.auth0.com",
    "au.auth0.com", "jp.auth0.com", "okta.com", "oktapreview.com", "clerk.accounts.dev",
    "b2clogin.com", "onmicrosoft.com", "sharepoint.com", "powerappsportals.com", "dynamics.com",
    "force.com", "my.salesforce.com", "lightning.force.com", "salesforce-sites.com",
    "zendesk.com", "freshdesk.com", "intercom.help", "statuspage.io", "atlassian.net",
    "myjetbrains.com", "youtrack.cloud", "slack.com", "discord.gg", "githubusercontent.com",
    "s3.fr-par.scw.cloud", "s3.nl-ams.scw.cloud", "s3.pl-waw.scw.cloud",
    "s3-website.fr-par.scw.cloud", "s3-website.nl-ams.scw.cloud", "s3-website.pl-waw.scw.cloud",
    "functions.fnc.fr-par.scw.cloud", "containers.fnc.fr-par.scw.cloud",
    "edgecompute.app", "fastly-terrarium.com", "cdn77-ssl.net", "r.worldssl.net",
    "b-cdn.net", "imgix.net", "cloudinary.com", "mux.com", "vimeo.com",
    "hubspotpagebuilder.com", "hs-sites.com", "mailchi.mp", "list-manage.com",
    "typeform.com", "airtable.com", "carrd.co", "bio.link", "linktr.ee", "beacons.ai",
    "itch.io", "bandcamp.com", "soundcloud.com", "patreon.com", "gumroad.com", "lemonsqueezy.com",
    "bigcartel.com", "ecwid.com", "mybigcommerce.com", "vtexcommercestable.com.br", "lojaintegrada.com.br",
    "nuvemshop.com.br", "mercadoshops.com.br", "hotmart.host", "kiwify.com.br", "eduzz.com",
  ];
  for (const r of extraPrivateBases) addPriv(r);

  // Additional realistic country hosting / ISP / cloud entries to reach ~3,000 rules (~50 KiB)
  const cloudTlds = [
    "appspot", "cloud", "compute", "edge", "functions", "hosting", "pages", "preview",
    "sandbox", "staging", "static", "storage", "workers", "app", "api", "cdn",
  ];
  const providerZones = [
    "acmecdn.net", "examplecloud.io", "northstarhost.dev", "bluegrid.cloud", "veloxpaas.app",
    "kestrelrun.io", "cobaltstack.net", "orbitmesh.dev", "prismhost.org", "stratoscloud.com",
  ];
  push("");
  push("// Multi-tenant PaaS & edge zones");
  for (const pz of providerZones) {
    addPriv(pz);
    for (const ct of cloudTlds) {
      addPriv(`${ct}.${pz}`);
    }
  }

  push("");
  push("// ===END PRIVATE DOMAINS===");
  push("");

  return {
    text: lines.join("\n"),
    icannCount: seenIcann.size,
    privateCount: seenPriv.size,
  };
}

function buildQueries(rng, count) {
  const subs = [
    "www", "api", "cdn", "app", "auth", "static", "edge", "v1", "v2", "mail",
    "blog", "docs", "shop", "portal", "media", "img", "assets", "status", "metrics", "gateway",
    "staging", "prod", "dev", "beta", "alpha", "internal", "admin", "console", "dashboard", "billing",
    "us-east", "eu-west", "sa-east", "ap-south", "node-01", "node-42", "cluster-a", "worker-7", "_tcp", "_dmarc",
  ];
  const roots = [
    "example", "acme", "northstar", "meridian", "solstice", "cobalt", "kestrel", "aurora",
    "horizon", "vertex", "prism", "stratos", "quartz", "polaris", "zenith", "citadel",
    "cascade", "glacier", "sequoia", "redwood", "granite", "basalt", "obsidian", "titanium",
    "quantum", "photon", "neutron", "vector", "matrix", "tensor", "cipher", "beacon",
    "harbor", "summit", "canyon", "valley", "meadow", "forest", "island", "lagoon",
  ];

  const icannTargets = [
    "com", "org", "net", "io", "dev", "app", "ai", "cloud",
    "co.uk", "org.uk", "ac.uk", "gov.uk", "ltd.uk",
    "com.br", "org.br", "gov.br", "edu.br", "dev.br", "blog.br",
    "ac.jp", "co.jp", "ne.jp", "or.jp", "kyoto.jp", "ide.kyoto.jp", "shibuya.tokyo.jp", "suita.osaka.jp",
    "ak.us", "k12.ak.us", "cc.ca.us", "lib.ny.us", "k12.tx.us", "pvt.k12.ma.us",
    "com.au", "gov.au", "edu.au", "co.nz", "co.za", "com.cn", "co.in", "co.kr", "com.mx", "com.ar",
    "roma.it", "milano.it", "oslo.no", "bergen.no", "waw.pl", "msk.ru", "kyiv.ua", "on.ca",
  ];

  const privateTargets = [
    "github.io", "pages.dev", "workers.dev", "r2.dev", "netlify.app", "vercel.app",
    "herokuapp.com", "cloudfront.net", "appspot.com", "web.app", "firebaseapp.com",
    "fly.dev", "onrender.com", "railway.app", "azurewebsites.net", "blob.core.windows.net",
    "s3.amazonaws.com", "s3.us-east-1.amazonaws.com", "execute-api.eu-west-1.amazonaws.com",
    "s3-website.sa-east-1.amazonaws.com", "dualstack.s3.ap-northeast-1.amazonaws.com",
    "blogspot.com", "blogspot.co.uk", "blogspot.com.br", "blogspot.jp",
    "uk.com", "eu.com", "eu.org", "js.org", "myshopify.com", "supabase.co",
    "eu.platform.sh", "us.platform.sh", "duckdns.org", "synology.me",
    "api.acmecdn.net", "static.veloxpaas.app", "edge.stratoscloud.com",
  ];

  const wildcardTargets = [
    { suf: "test.ck", exc: false },
    { suf: "custom.ck", exc: false },
    { suf: "www.ck", exc: true },
    { suf: "c.mm", exc: false },
    { suf: "alpha.bd", exc: false },
    { suf: "leeds.sch.uk", exc: false },
    { suf: "silva.nom.br", exc: false },
    { suf: "c.kobe.jp", exc: false },
    { suf: "city.kobe.jp", exc: true },
    { suf: "ward.kawasaki.jp", exc: false },
    { suf: "city.kawasaki.jp", exc: true },
    { suf: "port.yokohama.jp", exc: false },
    { suf: "city.yokohama.jp", exc: true },
    { suf: "west.nagoya.jp", exc: false },
    { suf: "city.nagoya.jp", exc: true },
    { suf: "us-east-1.compute.amazonaws.com", exc: false },
    { suf: "eu-west-1.compute.amazonaws.com", exc: false },
    { suf: "us-west-2.elb.amazonaws.com", exc: false },
    { suf: "bucket.s3.amazonaws.com", exc: false },
    { suf: "bar.platformsh.site", exc: false },
    { suf: "node.dev.adobeaemcloud.com", exc: false },
  ];

  const unknownTlds = [
    "localdomain", "invalidtld", "corpnet", "internalzone", "homeoffice", "unlisted",
    "meshnet", "testbed", "sandboxtld", "localhost",
  ];

  const invalidHosts = [
    "", ".", ".com", ".example.com", ".co.uk", "a..b", "foo..bar.com",
    "example.com..", "..com", "a...b.org", "bad host.com",
  ];

  const cjkQueries = [
    "食狮.中国", "www.食狮.中国", "中国", "食狮.公司.cn", "www.食狮.公司.cn",
    "公司.cn", "portal.网络.cn", "gov.政务.cn",
  ];

  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  const mixCase = (s) => {
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch >= "a" && ch <= "z" && rng() < 0.45) {
        out += ch.toUpperCase();
      } else {
        out += ch;
      }
    }
    return out;
  };

  const buildHost = (suffix, extraDepth) => {
    const parts = [];
    for (let d = 0; d < extraDepth; d++) {
      parts.push(pick(subs));
    }
    parts.push(pick(roots));
    parts.push(suffix);
    return parts.join(".");
  };

  const queries = [];

  // Deterministic must-include edge vectors at start of corpus
  const pinned = [
    "www.example.co.uk",
    "WWW.Example.CO.UK",
    "example.co.uk.",
    "co.uk",
    "co.uk.",
    "alice.github.io",
    "API.Alice.GitHub.IO.",
    "ec2-1-2-3-4.us-east-1.compute.amazonaws.com",
    "www.city.kobe.jp",
    "b.c.kobe.jp",
    "c.kobe.jp",
    "www.ck",
    "www.www.ck",
    "a.b.test.ck",
    "test.ck",
    "a.b.c.mm",
    "c.mm",
    "test.k12.ak.us",
    "k12.ak.us",
    "_tcp.example.com.",
    "yokohama.jp",
    "kobe.jp",
    "foo.bar.platformsh.Site",
    "example.unlistedtld",
    "localhost",
    "食狮.中国",
    "www.食狮.公司.cn",
    "中国",
    "",
    ".",
    ".com",
    ".example.com",
    "a..b",
    "example..com",
    "example.com..",
  ];
  for (const p of pinned) queries.push(p);

  while (queries.length < count) {
    const r = rng();
    let q;
    if (r < 0.35) {
      // Standard ICANN hit (0..3 extra subdomains)
      const depth = Math.floor(rng() * 4);
      q = buildHost(pick(icannTargets), depth);
    } else if (r < 0.60) {
      // Private suffix hit
      const depth = Math.floor(rng() * 3);
      q = buildHost(pick(privateTargets), depth);
    } else if (r < 0.72) {
      // Mixed-case ASCII (ICANN or Private)
      const base = rng() < 0.55 ? pick(icannTargets) : pick(privateTargets);
      q = mixCase(buildHost(base, Math.floor(rng() * 3)));
    } else if (r < 0.82) {
      // Trailing-dot FQDN (optionally mixed-case)
      const base = rng() < 0.6 ? pick(icannTargets) : pick(privateTargets);
      q = buildHost(base, Math.floor(rng() * 3)) + ".";
      if (rng() < 0.3) q = mixCase(q);
    } else if (r < 0.90) {
      // Wildcards & exceptions
      const w = pick(wildcardTargets);
      if (w.exc) {
        const depth = Math.floor(rng() * 3);
        const parts = [];
        for (let d = 0; d < depth; d++) parts.push(pick(subs));
        parts.push(w.suf);
        q = parts.join(".");
      } else {
        const depth = Math.floor(rng() * 3);
        q = rng() < 0.2 ? w.suf : buildHost(w.suf, depth);
      }
      if (rng() < 0.2) q = mixCase(q);
    } else if (r < 0.95) {
      // Bare public suffix or CJK IDN
      if (rng() < 0.25) {
        q = pick(cjkQueries);
      } else {
        q = rng() < 0.55 ? pick(icannTargets) : pick(privateTargets);
        if (rng() < 0.2) q += ".";
      }
    } else if (r < 0.98) {
      // Unknown / unlisted TLD (implicit `*` rule)
      const ut = pick(unknownTlds);
      q = rng() < 0.25 ? ut : buildHost(ut, Math.floor(rng() * 3));
      if (rng() < 0.2) q += ".";
    } else {
      // Invalid hostnames (leading dot, double dot, empty, whitespace)
      q = pick(invalidHosts);
    }
    queries.push(q);
  }

  return queries;
}

// ---------------------------------------------------------------------------
// Independent JS Oracle matching `publicsuffix 2.3.0` (`std`, `anycase`) +
// `psl-types 2.0.11` + `is_valid_host`
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function isValidHostBytes(buf) {
  const n = buf.length;
  if (n === 0) return false;
  const first = buf[0];
  if (first === 0x2e || first <= 0x20 || first === 0x7f) return false;
  let prevDot = false;
  for (let i = 1; i < n; i++) {
    const b = buf[i];
    if (b === 0x2e) {
      if (prevDot) return false;
      prevDot = true;
    } else {
      if (b <= 0x20 || b === 0x7f) return false;
      prevDot = false;
    }
  }
  return true;
}

function asciiLowerStr(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : s[i];
  }
  return out;
}

function runOracle(fixtureBuf) {
  let pos = 0;
  if (fixtureBuf.subarray(0, 4).toString("ascii") !== "PSL1") {
    throw new Error("bad magic");
  }
  pos += 4;
  const pslLen = fixtureBuf.readUInt32LE(pos);
  pos += 4;
  const pslText = fixtureBuf.subarray(pos, pos + pslLen).toString("utf8");
  pos += pslLen;
  const queryCount = fixtureBuf.readUInt32LE(pos);
  pos += 4;

  // Build trie exactly as `publicsuffix 2.3.0` (`anycase`)
  const makeNode = () => ({ children: new Map(), leaf: null });
  const root = makeNode();
  let typ = null;
  for (const rawLine of pslText.split(/\r?\n/)) {
    const line = rawLine;
    if (line.includes("BEGIN ICANN DOMAINS")) {
      typ = 1;
      continue;
    }
    if (line.includes("BEGIN PRIVATE DOMAINS")) {
      typ = 2;
      continue;
    }
    if (line.startsWith("//")) continue;
    if (typ === null) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rule = trimmed.split(/\s+/)[0];
    let isException = false;
    if (rule.startsWith("!")) {
      if (!rule.includes(".")) throw new Error(`bad exception: ${rule}`);
      isException = true;
      rule = rule.slice(1);
    }
    let cur = root;
    const labels = rule.split(".").reverse();
    for (const lbl of labels) {
      if (!lbl) throw new Error(`empty label: ${rule}`);
      const key = asciiLowerStr(lbl);
      let next = cur.children.get(key);
      if (!next) {
        next = makeNode();
        cur.children.set(key, next);
      }
      cur = next;
    }
    cur.leaf = { isException, typ };
  }

  function findSuffix(hostBuf) {
    const hostStr = hostBuf.toString("utf8");
    const fqdn = hostBuf.length > 0 && hostBuf[hostBuf.length - 1] === 0x2e;
    const effStr = fqdn ? hostStr.slice(0, -1) : hostStr;
    const labels = effStr.split(".").reverse();

    let cur = root;
    const first = labels[0];
    const firstLen = Buffer.byteLength(first, "utf8");
    let infoLen = firstLen;
    let infoTyp = 0;

    const n0 = cur.children.get(asciiLowerStr(first));
    if (n0) {
      infoTyp = n0.leaf ? n0.leaf.typ : 0;
      cur = n0;
      let lenSoFar = infoLen;
      for (let i = 1; i < labels.length; i++) {
        const lbl = labels[i];
        const key = asciiLowerStr(lbl);
        let next = cur.children.get(key);
        if (!next) {
          next = cur.children.get("*");
          if (!next) break;
        }
        cur = next;
        const lblPlusDot = Buffer.byteLength(lbl, "utf8") + 1;
        if (cur.leaf) {
          infoTyp = cur.leaf.typ;
          if (cur.leaf.isException) {
            infoLen = lenSoFar;
            break;
          }
          infoLen = lenSoFar + lblPlusDot;
        }
        lenSoFar += lblPlusDot;
      }
    }

    const totalLen = fqdn ? infoLen + 1 : infoLen;
    if (totalLen === 0 || totalLen > hostBuf.length) return null;
    const offset = hostBuf.length - totalLen;
    return {
      bytes: hostBuf.subarray(offset),
      fqdn,
      typ: infoTyp,
      known: infoTyp !== 0,
    };
  }

  function findDomain(hostBuf, suf) {
    if (!suf) return null;
    const nameLen = hostBuf.length;
    const sufLen = suf.bytes.length;
    if (nameLen < sufLen + 2) return null;
    const dotPos = nameLen - sufLen - 1;
    if (hostBuf[dotPos] !== 0x2e) return null;
    let start = dotPos;
    while (start > 0 && hostBuf[start - 1] !== 0x2e) start--;
    return hostBuf.subarray(start);
  }

  let h = FNV_OFFSET;
  let validCount = 0;
  let knownCount = 0;
  let icannCount = 0;
  let privateCount = 0;
  let domainCount = 0;
  let invalidCount = 0;

  for (let qi = 0; qi < queryCount; qi++) {
    const hlen = fixtureBuf.readUInt16LE(pos);
    pos += 2;
    const hostBuf = fixtureBuf.subarray(pos, pos + hlen);
    pos += hlen;

    if (!isValidHostBytes(hostBuf)) {
      invalidCount++;
      h = mix(h, 0);
      h = mix(h, 0);
      continue;
    }

    const suf = findSuffix(hostBuf);
    if (suf) {
      validCount++;
      const knownBit = suf.known ? 1 : 0;
      if (suf.known) knownCount++;
      if (suf.typ === 1) icannCount++;
      if (suf.typ === 2) privateCount++;
      const fqdnBit = suf.fqdn ? 1 : 0;
      const flags = (knownBit << 4) | (suf.typ << 1) | fqdnBit;
      h = mix(h, 1);
      h = mix(h, flags);
      h = mix(h, suf.bytes.length);
      h = foldBytes(h, suf.bytes);
    } else {
      h = mix(h, 0);
    }

    const dom = findDomain(hostBuf, suf);
    if (dom) {
      domainCount++;
      h = mix(h, 1);
      h = mix(h, dom.length);
      h = foldBytes(h, dom);
    } else {
      h = mix(h, 0);
    }
  }

  if (pos !== fixtureBuf.length) {
    throw new Error(`trailing bytes: ${pos} != ${fixtureBuf.length}`);
  }

  h = mix(h, queryCount);
  h = mix(h, validCount);
  h = mix(h, knownCount);
  h = mix(h, icannCount);
  h = mix(h, privateCount);
  h = mix(h, domainCount);
  if (h === REJECTED) h = h ^ 1n;

  return {
    checksum: h,
    queryCount,
    validCount,
    knownCount,
    icannCount,
    privateCount,
    domainCount,
    invalidCount,
  };
}

function main() {
  const rng = makeRng(0x24700105);
  const psl = buildRealisticPsl();
  const pslBuf = Buffer.from(psl.text, "utf8");
  const queries = buildQueries(rng, 4000);
  const queryBufs = queries.map((q) => Buffer.from(q, "utf8"));

  let totalBytes = 4 + 4 + pslBuf.length + 4;
  for (const qb of queryBufs) totalBytes += 2 + qb.length;

  const out = Buffer.allocUnsafe(totalBytes);
  let pos = 0;
  out.write("PSL1", pos, "ascii");
  pos += 4;
  out.writeUInt32LE(pslBuf.length, pos);
  pos += 4;
  pslBuf.copy(out, pos);
  pos += pslBuf.length;
  out.writeUInt32LE(queryBufs.length, pos);
  pos += 4;
  for (const qb of queryBufs) {
    out.writeUInt16LE(qb.length, pos);
    pos += 2;
    qb.copy(out, pos);
    pos += qb.length;
  }

  fs.writeFileSync(OUT_PATH, out);
  const sha256 = crypto.createHash("sha256").update(out).digest("hex");
  const stats = runOracle(out);

  console.log(`fixture: ${OUT_PATH}`);
  console.log(`size: ${out.length} bytes (${(out.length / 1024).toFixed(2)} KiB)`);
  console.log(`psl_text: ${pslBuf.length} bytes (${(pslBuf.length / 1024).toFixed(2)} KiB), rules: ${psl.icannCount + psl.privateCount} (ICANN=${psl.icannCount}, PRIVATE=${psl.privateCount})`);
  console.log(`sha256: ${sha256}`);
  console.log(`queries: ${stats.queryCount} (valid=${stats.validCount}, invalid=${stats.invalidCount}, known=${stats.knownCount}, icann=${stats.icannCount}, private=${stats.privateCount}, domains=${stats.domainCount})`);
  console.log(`oracle_fnv1a_hex: 0x${stats.checksum.toString(16).padStart(16, "0")}`);
  console.log(`oracle_fnv1a_dec: ${stats.checksum.toString(10)}`);
}

main();
