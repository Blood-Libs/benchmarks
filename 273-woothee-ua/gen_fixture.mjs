#!/usr/bin/env node
// Deterministic generator for 273-woothee-ua benchmark fixture (`fixture.bin`)
// plus literal `woothee 0.13.0` JS parity oracle.
//
// Wire format ("WTH1"):
//   [0..4)  magic   = "WTH1" (0x57, 0x54, 0x48, 0x31)
//   [4..8)  count   = u32 LE (2000)
//   count × { u16 LE ua_len, [u8; ua_len] utf8_ua_bytes }

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Fixed-seed Mulberry32 PRNG (100% deterministic across platforms/Node versions)
function makeRng(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function pick(rng, arr) {
  return arr[rng() % arr.length];
}

function rangeInt(rng, lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}

// ---------------------------------------------------------------------------
// Corpus Generation (2,000 varied User-Agents across all Woothee categories)
// ---------------------------------------------------------------------------

function buildCorpus() {
  const rng = makeRng(0x2730_beef);
  const uas = [];

  // 32 canonical anchor UAs covering every Woothee category & subtle rule
  const anchors = [
    "",
    "-",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.82 Mobile Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.2478.80",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
    "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:124.0) Gecko/20100101 Firefox/124.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36 OPR/109.0.0.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Vivaldi/6.7.3329.24",
    "Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.6261.94 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)",
    "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
    "Mozilla/5.0 (compatible; Applebot/0.1; +http://www.apple.com/go/applebot)",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Twitterbot/1.0",
    "curl/8.7.1",
    "Wget/1.21.4",
    "Go-http-client/1.1",
    "python-requests/2.31.0",
    "Mozilla/5.0 (PlayStation 4 11.50) AppleWebKit/537.73 (KHTML, like Gecko)",
    "Mozilla/5.0 (Nintendo WiiU) AppleWebKit/536.30 (KHTML, like Gecko) NX/3.0.4.2.12 NintendoBrowser/4.3.1.11264.US",
    "Mozilla/5.0 (Linux; Android 13; SM-S918B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/114.0.5735.196 Mobile Safari/537.36",
    "DoCoMo/2.0 SH905i(c100;TB;W24H16)",
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  ];
  for (const a of anchors) uas.push(a);

  const winVer = ["NT 10.0", "NT 10.0", "NT 10.0", "NT 6.3", "NT 6.1"];
  const winArch = ["Win64; x64", "WOW64", "Win64; x64"];
  const macVer = ["10_15_7", "10_15_6", "10_14_6", "10_13_6", "10_15_5", "10_12_6"];
  const iosVer = ["17_4_1", "17_4", "17_3_1", "16_7_5", "16_6", "15_8_2", "14_8"];
  const iosBuilds = ["15E148", "15E148", "21E236", "20G75", "19H386"];
  const androidDev = [
    "Pixel 8", "Pixel 7 Pro", "SM-S918B", "SM-A546E", "SM-G991B",
    "M2101K6G", "CPH2449", "moto g84 5G", "OnePlus 12", "Redmi Note 13",
  ];
  const androidVer = ["14", "13", "12", "11", "10", "13.0", "12.1", "9"];
  const linuxDist = ["X11; Linux x86_64", "X11; Ubuntu; Linux x86_64", "X11; Fedora; Linux x86_64", "X11; Linux aarch64"];

  const TARGET = 2000;
  while (uas.length < TARGET) {
    const r = rng() % 1000;
    const chMaj = rangeInt(rng, 108, 126);
    const chBld = rangeInt(rng, 5200, 6500);
    const chPat = rangeInt(rng, 10, 220);

    if (r < 130) {
      // Chrome / Windows
      uas.push(
        `Mozilla/5.0 (Windows ${pick(rng, winVer)}; ${pick(rng, winArch)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.${chBld}.${chPat} Safari/537.36`
      );
    } else if (r < 210) {
      // Chrome / macOS
      uas.push(
        `Mozilla/5.0 (Macintosh; Intel Mac OS X ${pick(rng, macVer)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.${chBld}.${chPat} Safari/537.36`
      );
    } else if (r < 270) {
      // Chrome / Linux or ChromeOS
      if (rng() % 5 === 0) {
        uas.push(
          `Mozilla/5.0 (X11; CrOS x86_64 ${rangeInt(rng, 14500, 15800)}.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.${chBld}.${chPat} Safari/537.36`
        );
      } else {
        uas.push(
          `Mozilla/5.0 (${pick(rng, linuxDist)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.${chBld}.${chPat} Safari/537.36`
        );
      }
    } else if (r < 380) {
      // Chrome / Android
      uas.push(
        `Mozilla/5.0 (Linux; Android ${pick(rng, androidVer)}; ${pick(rng, androidDev)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.${chBld}.${chPat} Mobile Safari/537.36`
      );
    } else if (r < 450) {
      // Edge / Windows 10 (Edg/ or legacy Edge/)
      if (rng() % 6 === 0) {
        uas.push(
          `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.${rangeInt(rng, 17763, 19045)}`
        );
      } else {
        uas.push(
          `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.0.0 Safari/537.36 Edg/${chMaj}.0.${rangeInt(rng, 1800, 2600)}.${chPat}`
        );
      }
    } else if (r < 520) {
      // Safari / macOS
      const sv = `${rangeInt(rng, 14, 17)}.${rangeInt(rng, 0, 6)}`;
      uas.push(
        `Mozilla/5.0 (Macintosh; Intel Mac OS X ${pick(rng, macVer)}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${sv} Safari/605.1.15`
      );
    } else if (r < 610) {
      // Safari / iPhone (and occasional CriOS / FxiOS / GSA)
      const iv = pick(rng, iosVer);
      const bld = pick(rng, iosBuilds);
      const sub = rng() % 12;
      if (sub === 0) {
        uas.push(
          `Mozilla/5.0 (iPhone; CPU iPhone OS ${iv} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/${chMaj}.0.${chBld}.${chPat} Mobile/${bld} Safari/604.1`
        );
      } else if (sub === 1) {
        uas.push(
          `Mozilla/5.0 (iPhone; CPU iPhone OS ${iv} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/${rangeInt(rng, 110, 125)}.0 Mobile/${bld} Safari/605.1.15`
        );
      } else if (sub === 2) {
        uas.push(
          `Mozilla/5.0 (iPhone; CPU iPhone OS ${iv} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/${rangeInt(rng, 250, 315)}.0.${rangeInt(rng, 100000, 999999)} Mobile/${bld} Safari/604.1`
        );
      } else {
        const sv = `${rangeInt(rng, 15, 17)}.${rangeInt(rng, 0, 5)}`;
        uas.push(
          `Mozilla/5.0 (iPhone; CPU iPhone OS ${iv} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${sv} Mobile/${bld} Safari/604.1`
        );
      }
    } else if (r < 650) {
      // Safari / iPad
      const iv = pick(rng, iosVer);
      const sv = `${rangeInt(rng, 15, 17)}.${rangeInt(rng, 0, 5)}`;
      uas.push(
        `Mozilla/5.0 (iPad; CPU OS ${iv} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${sv} Mobile/${pick(rng, iosBuilds)} Safari/604.1`
      );
    } else if (r < 710) {
      // Firefox / Windows
      const fv = `${rangeInt(rng, 102, 126)}.0`;
      uas.push(
        `Mozilla/5.0 (Windows ${pick(rng, winVer)}; ${pick(rng, winArch)}; rv:${fv}) Gecko/20100101 Firefox/${fv}`
      );
    } else if (r < 750) {
      // Firefox / Linux or FreeBSD
      const fv = `${rangeInt(rng, 102, 126)}.0`;
      if (rng() % 5 === 0) {
        uas.push(`Mozilla/5.0 (X11; FreeBSD amd64; rv:${fv}) Gecko/20100101 Firefox/${fv}`);
      } else {
        uas.push(`Mozilla/5.0 (${pick(rng, linuxDist)}; rv:${fv}) Gecko/20100101 Firefox/${fv}`);
      }
    } else if (r < 780) {
      // Opera (OPR/ or Presto)
      if (rng() % 4 === 0) {
        uas.push(`Opera/9.80 (Windows NT 6.1; WOW64) Presto/2.12.388 Version/12.${rangeInt(rng, 10, 18)}`);
      } else {
        uas.push(
          `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.0.0 Safari/537.36 OPR/${rangeInt(rng, 98, 110)}.0.${rangeInt(rng, 1000, 5000)}.${chPat}`
        );
      }
    } else if (r < 810) {
      // Vivaldi, Yandex Browser, SamsungBrowser
      const k = rng() % 3;
      if (k === 0) {
        uas.push(
          `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.0.0 Safari/537.36 Vivaldi/6.${rangeInt(rng, 1, 8)}.${rangeInt(rng, 3000, 3400)}.${chPat}`
        );
      } else if (k === 1) {
        uas.push(
          `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chMaj}.0.0.0 YaBrowser/24.${rangeInt(rng, 1, 9)}.${rangeInt(rng, 0, 5)}.${rangeInt(rng, 100, 999)} Yowser/2.5 Safari/537.36`
        );
      } else {
        uas.push(
          `Mozilla/5.0 (Linux; Android ${pick(rng, androidVer)}; ${pick(rng, androidDev)}) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/${rangeInt(rng, 20, 25)}.0 Chrome/${chMaj}.0.0.0 Mobile Safari/537.36`
        );
      }
    } else if (r < 840) {
      // IE11 & MSIE 8/9/10
      const k = rng() % 3;
      if (k === 0) {
        uas.push(`Mozilla/5.0 (Windows ${pick(rng, winVer)}; WOW64; Trident/7.0; rv:11.0) like Gecko`);
      } else if (k === 1) {
        uas.push(`Mozilla/5.0 (compatible; MSIE 10.0; Windows NT 6.2; Win64; x64; Trident/6.0)`);
      } else {
        uas.push(`Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 6.1; Trident/4.0)`);
      }
    } else if (r < 895) {
      // Major Crawlers: Googlebot, Googlebot-Mobile, AdsBot-Google, Bingbot, msnbot, Baiduspider, Yahoo! Slurp, Yeti, AhrefsBot
      const bots = [
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.109 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "DoCoMo/2.0 N905i(c100;TB;W24H16) (compatible; Googlebot-Mobile/2.1; +http://www.google.com/bot.html)",
        "AdsBot-Google (+http://www.google.com/adsbot.html)",
        "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
        "msnbot/2.0b (+http://search.msn.com/msnbot.htm)",
        "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
        "Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)",
        "Mozilla/5.0 (compatible; Yeti/1.1; +http://naver.me/bot)",
        "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
        "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)",
        "Mozilla/5.0 (compatible; Applebot/0.1; +http://www.apple.com/go/applebot)",
      ];
      uas.push(pick(rng, bots));
    } else if (r < 920) {
      // Social / Feed crawlers: FacebookExternalHit, Twitterbot, FeedBurner, Hatena, Mixi, Apple-PubSub
      const social = [
        "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
        "Twitterbot/1.0",
        "FeedBurner/1.0 (http://www.FeedBurner.com)",
        "Apple-PubSub/65.28",
        "Hatena Antenna/0.4 (http://a.hatena.ne.jp/help)",
        "mixi-check/1.0 (+http://mixi.jp/)",
        "livedoor FeedFetcher/0.01 (http://reader.livedoor.com/)",
      ];
      uas.push(pick(rng, social));
    } else if (r < 945) {
      // HTTP libraries: curl, Wget, Python-urllib, Apache-HttpClient, Go-http-client, python-requests
      const libs = [
        `curl/${rangeInt(rng, 7, 8)}.${rangeInt(rng, 0, 12)}.${rangeInt(rng, 0, 5)}`,
        `Wget/1.${rangeInt(rng, 19, 24)}.${rangeInt(rng, 0, 4)}`,
        `Python-urllib/3.${rangeInt(rng, 8, 12)}`,
        `Apache-HttpClient/4.5.${rangeInt(rng, 10, 14)} (Java/17.0.10)`,
        `Go-http-client/${rng() % 2 === 0 ? "1.1" : "2.0"}`,
        `python-requests/2.${rangeInt(rng, 28, 32)}.0`,
        `Ruby/3.${rangeInt(rng, 1, 3)}`,
      ];
      uas.push(pick(rng, libs));
    } else if (r < 965) {
      // Appliances: PlayStation 4, PlayStation 3, PSVita, Nintendo Wii U, Nintendo 3DS, Xbox One
      const apps = [
        `Mozilla/5.0 (PlayStation 4 ${rangeInt(rng, 9, 11)}.${rangeInt(rng, 0, 50)}) AppleWebKit/537.73 (KHTML, like Gecko)`,
        `Mozilla/5.0 (PLAYSTATION 3; 4.${rangeInt(rng, 80, 91)})`,
        `Mozilla/5.0 (PlayStation Vita 3.${rangeInt(rng, 65, 74)}) AppleWebKit/537.73 (KHTML, like Gecko) Silk/3.2`,
        "Mozilla/5.0 (Nintendo WiiU) AppleWebKit/536.30 (KHTML, like Gecko) NX/3.0.4.2.12 NintendoBrowser/4.3.1.11264.US",
        "Mozilla/5.0 (Nintendo 3DS; U; ; en) Version/1.7567.US",
        "Mozilla/5.0 (compatible; MSIE 10.0; Windows NT 6.2; Trident/6.0; Xbox; Xbox One)",
      ];
      uas.push(pick(rng, apps));
    } else if (r < 982) {
      // WebView Android, iOS WebView, & Mobilephones (docomo, au, SoftBank)
      const k = rng() % 5;
      if (k === 0 || k === 1) {
        uas.push(
          `Mozilla/5.0 (Linux; Android ${pick(rng, androidVer)}; ${pick(rng, androidDev)}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/${chMaj}.0.${chBld}.${chPat} Mobile Safari/537.36`
        );
      } else if (k === 2) {
        uas.push(
          `Mozilla/5.0 (iPhone; CPU iPhone OS ${pick(rng, iosVer)} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/${pick(rng, iosBuilds)}`
        );
      } else if (k === 3) {
        uas.push(`DoCoMo/2.0 SH90${rangeInt(rng, 1, 6)}i(c100;TB;W24H16)`);
      } else {
        uas.push(`KDDI-TS3V UP.Browser/6.2_7.2.7.1.K.6.210 (GUI) MMP/2.0`);
      }
    } else {
      // ~5% (~3.5% here + Go-http-client/python-requests above) Unknown / short / blank UAs
      const unknowns = [
        "",
        "-",
        "MyCustomApp/1.0",
        "HealthProbe/2.4",
        `TelemetryAgent/${rangeInt(rng, 1, 9)}.${rangeInt(rng, 0, 9)}`,
        "unknown-client",
        "x",
        "ExampleService/0.9 (+https://example.org/bot-info)",
      ];
      uas.push(pick(rng, unknowns));
    }
  }

  return uas;
}

// ---------------------------------------------------------------------------
// Literal JS Oracle of `woothee 0.13.0` (`src/dataset.rs` + `src/parser.rs`)
// ---------------------------------------------------------------------------

const VALUE_UNKNOWN = "UNKNOWN";

const DATASET = {
  MSIE: { name: "Internet Explorer", browser_type: "browser", category: "", os: "", vendor: "Microsoft", version: "" },
  Edge: { name: "Edge", browser_type: "browser", category: "", os: "", vendor: "Microsoft", version: "" },
  Chrome: { name: "Chrome", browser_type: "browser", category: "", os: "", vendor: "Google", version: "" },
  Safari: { name: "Safari", browser_type: "browser", category: "", os: "", vendor: "Apple", version: "" },
  Firefox: { name: "Firefox", browser_type: "browser", category: "", os: "", vendor: "Mozilla", version: "" },
  Opera: { name: "Opera", browser_type: "browser", category: "", os: "", vendor: "Opera", version: "" },
  Vivaldi: { name: "Vivaldi", browser_type: "browser", category: "", os: "", vendor: "Vivaldi Technologies", version: "" },
  Sleipnir: { name: "Sleipnir", browser_type: "browser", category: "", os: "", vendor: "Fenrir Inc.", version: "" },
  GSA: { name: "Google Search App", browser_type: "browser", category: "", os: "", vendor: "Google", version: "" },
  Webview: { name: "Webview", browser_type: "browser", category: "", os: "", vendor: "OS vendor", version: "" },
  YaBrowser: { name: "Yandex Browser", browser_type: "browser", category: "", os: "", vendor: "Yandex", version: "" },
  SamsungBrowser: { name: "SamsungBrowser", browser_type: "browser", category: "", os: "", vendor: "Samsung", version: "" },
  Win: { name: "Windows UNKNOWN Ver", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Win10: { name: "Windows 10", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  "Win8.1": { name: "Windows 8.1", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Win8: { name: "Windows 8", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Win7: { name: "Windows 7", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  WinVista: { name: "Windows Vista", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  WinXP: { name: "Windows XP", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Win2000: { name: "Windows 2000", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  WinNT4: { name: "Windows NT 4.0", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  WinMe: { name: "Windows Me", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Win98: { name: "Windows 98", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Win95: { name: "Windows 95", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  WinPhone: { name: "Windows Phone OS", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  WinCE: { name: "Windows CE", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  OSX: { name: "Mac OSX", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  MacOS: { name: "Mac OS Classic", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Linux: { name: "Linux", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  BSD: { name: "BSD", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  ChromeOS: { name: "ChromeOS", browser_type: "os", category: "pc", os: "", vendor: "", version: "" },
  Android: { name: "Android", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  iPhone: { name: "iPhone", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  iPad: { name: "iPad", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  iPod: { name: "iPod", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  iOS: { name: "iOS", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  FirefoxOS: { name: "Firefox OS", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  BlackBerry: { name: "BlackBerry", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  BlackBerry10: { name: "BlackBerry 10", browser_type: "os", category: "smartphone", os: "", vendor: "", version: "" },
  docomo: { name: "docomo", browser_type: "full", category: "mobilephone", os: "docomo", vendor: "docomo", version: "" },
  au: { name: "au by KDDI", browser_type: "full", category: "mobilephone", os: "au", vendor: "au", version: "" },
  SoftBank: { name: "SoftBank Mobile", browser_type: "full", category: "mobilephone", os: "SoftBank", vendor: "SoftBank", version: "" },
  willcom: { name: "WILLCOM", browser_type: "full", category: "mobilephone", os: "WILLCOM", vendor: "WILLCOM", version: "" },
  jig: { name: "jig browser", browser_type: "full", category: "mobilephone", os: "jig", vendor: "", version: "" },
  emobile: { name: "emobile", browser_type: "full", category: "mobilephone", os: "emobile", vendor: "", version: "" },
  SymbianOS: { name: "SymbianOS", browser_type: "full", category: "mobilephone", os: "SymbianOS", vendor: "", version: "" },
  MobileTranscoder: { name: "Mobile Transcoder", browser_type: "full", category: "mobilephone", os: "Mobile Transcoder", vendor: "", version: "" },
  Nintendo3DS: { name: "Nintendo 3DS", browser_type: "full", category: "appliance", os: "Nintendo 3DS", vendor: "Nintendo", version: "" },
  NintendoDSi: { name: "Nintendo DSi", browser_type: "full", category: "appliance", os: "Nintendo DSi", vendor: "Nintendo", version: "" },
  NintendoWii: { name: "Nintendo Wii", browser_type: "full", category: "appliance", os: "Nintendo Wii", vendor: "Nintendo", version: "" },
  NintendoWiiU: { name: "Nintendo Wii U", browser_type: "full", category: "appliance", os: "Nintendo Wii U", vendor: "Nintendo", version: "" },
  PSP: { name: "PlayStation Portable", browser_type: "full", category: "appliance", os: "PlayStation Portable", vendor: "Sony", version: "" },
  PSVita: { name: "PlayStation Vita", browser_type: "full", category: "appliance", os: "PlayStation Vita", vendor: "Sony", version: "" },
  PS3: { name: "PlayStation 3", browser_type: "full", category: "appliance", os: "PlayStation 3", vendor: "Sony", version: "" },
  PS4: { name: "PlayStation 4", browser_type: "full", category: "appliance", os: "PlayStation 4", vendor: "Sony", version: "" },
  Xbox360: { name: "Xbox 360", browser_type: "full", category: "appliance", os: "Xbox 360", vendor: "Microsoft", version: "" },
  XboxOne: { name: "Xbox One", browser_type: "full", category: "appliance", os: "Xbox One", vendor: "Microsoft", version: "" },
  DigitalTV: { name: "InternetTVBrowser", browser_type: "full", category: "appliance", os: "DigitalTV", vendor: "", version: "" },
  SafariRSSReader: { name: "Safari RSSReader", browser_type: "full", category: "misc", os: "", vendor: "Apple", version: "" },
  GoogleDesktop: { name: "Google Desktop", browser_type: "full", category: "misc", os: "", vendor: "Google", version: "" },
  WindowsRSSReader: { name: "Windows RSSReader", browser_type: "full", category: "misc", os: "", vendor: "Microsoft", version: "" },
  VariousRSSReader: { name: "RSSReader", browser_type: "full", category: "misc", os: "", vendor: "", version: "" },
  HTTPLibrary: { name: "HTTP Library", browser_type: "full", category: "misc", os: "", vendor: "", version: "" },
  GoogleBot: { name: "Googlebot", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  GoogleBotMobile: { name: "Googlebot Mobile", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  GoogleMediaPartners: { name: "Google Mediapartners", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  GoogleFeedFetcher: { name: "Google Feedfetcher", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  GoogleAppEngine: { name: "Google AppEngine", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  GoogleWebPreview: { name: "Google Web Preview", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  YahooSlurp: { name: "Yahoo! Slurp", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  YahooJP: { name: "Yahoo! Japan", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  YahooPipes: { name: "Yahoo! Pipes", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  Baiduspider: { name: "Baiduspider", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  msnbot: { name: "msnbot", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  bingbot: { name: "bingbot", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  BingPreview: { name: "BingPreview", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  Yeti: { name: "Naver Yeti", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  FeedBurner: { name: "Google FeedBurner", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  facebook: { name: "facebook", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  twitter: { name: "twitter", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  trendictionbot: { name: "trendiction", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  mixi: { name: "mixi", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  IndyLibrary: { name: "Indy Library", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  ApplePubSub: { name: "Apple iCloud", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  Genieo: { name: "Genieo Web Filter", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  topsyButterfly: { name: "topsy Butterfly", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  rogerbot: { name: "SeoMoz rogerbot", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  AhrefsBot: { name: "ahref AhrefsBot", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  radian6: { name: "salesforce radian6", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  Hatena: { name: "Hatena", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  goo: { name: "goo", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  livedoorFeedFetcher: { name: "livedoor FeedFetcher", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  VariousCrawler: { name: "misc crawler", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  AdsBotGoogleMobile: { name: "AdsBot-Google-Mobile", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
  AdsBotGoogle: { name: "AdsBot-Google", browser_type: "full", category: "crawler", os: "", vendor: "", version: "" },
};

const RX = {
  CHROME: /(?:Chrome|CrMo|CriOS)\/([.0-9]+)/,
  DOCOMO: /DoCoMo\/[.0-9]+[ /]([^- /;()"']+)/,
  VIVALDI: /Vivaldi\/([.0-9]+)/,
  FIREFOX: /Firefox\/([.0-9]+)/,
  FIREFOX_OS: /^Mozilla\/[.0-9]+ \((?:Mobile|Tablet);(?:.*;)? rv:([.0-9]+)\) Gecko\/[.0-9]+ Firefox\/[.0-9]+$/,
  FIREFOX_IOS: /FxiOS\/([.0-9]+)/,
  FOMA: /\(([^;)]+);FOMA;/,
  JIG: /jig browser[^;]+; ([^);]+)/,
  KDDI: /KDDI-([^- /;()"']+)/,
  MAYBE_RSS: /rss(?:reader|bar|[-_ /;()]|[ +]*\/)/i,
  MAYBE_CRAWLER: /(?:bot|crawler|spider)(?:[-_ ./;@()]|$)/i,
  MAYBE_FEED_PARSER: /(?:feed|web) ?parser/i,
  MAYBE_WATCHDOG: /watch ?dog/i,
  MSEDGE: /(?:Edge|Edg|EdgiOS|EdgA)\/([.0-9]+)/,
  MSIE: /MSIE ([.0-9]+);/,
  OPERA1: /Version\/([.0-9]+)/,
  OPERA2: /Opera[/ ]([.0-9]+)/,
  OPERA3: /OPR\/([.0-9]+)/,
  GSA: /GSA\/([.0-9]+)/,
  SAFARI: /Version\/([.0-9]+)/,
  SOFTBANK: /(?:SoftBank|Vodafone|J-PHONE)\/[.0-9]+\/([^ /;()]+)/,
  TRIDENT: /Trident\/([.0-9]+);/,
  TRIDENT_VER: / rv:([.0-9]+)/,
  IEMOBILE: /IEMobile\/([.0-9]+);/,
  WILLCOM: /(?:WILLCOM|DDIPOCKET);[^/]+\/([^ /;()]+)/,
  WIN_VER: /Windows ([ .a-zA-Z0-9]+)[;\\)]/,
  WIN_PHONE: /^Phone(?: OS)? ([.0-9]+)/,
  WEBVIEW: /iP(hone;|ad;|od) .*like Mac OS X/,
  WEBVIEW_VER: /Version\/([.0-9]+)/,
  PPC_OS: /rv:(\d+\.\d+\.\d+)/,
  FREEBSD_OS: /FreeBSD ([^;)]+);/,
  CHROMEOS_OS: /CrOS ([^)]+)\)/,
  ANDROID_OS: /Android[- ](\d+(?:\.\d+(?:\.\d+)?)?)/,
  PSP_OS: /PSP \(PlayStation Portable\); ([.0-9]+)\)/,
  PS3_OS: /PLAYSTATION 3;? ([.0-9]+)\)/,
  PSVITA_OS: /PlayStation Vita ([.0-9]+)\)/,
  PS4_OS: /PlayStation 4 ([.0-9]+)\)/,
  BB10_OS: /BB10(?:.+)Version\/([.0-9]+) /,
  BB_OS: /BlackBerry(?:\d+)\/([.0-9]+) /,
  OSX_IPHONE_OS: /; CPU(?: iPhone)? OS (\d+_\d+(?:_\d+)?) like Mac OS X/,
  OSX_OS: /Mac OS X (10[._]\d+(?:[._]\d+)?)(?:\)|;)/,
  HTTP_CLIENT: /^(?:Apache-HttpClient\/|Jakarta Commons-HttpClient\/|Java\/)/,
  HTTP_CLIENT_OTHER: /[- ]HttpClient(\/|$)/,
  PHP: /^(?:PHP|WordPress|CakePHP|PukiWiki|PECL::HTTP)(?:\/| |$)/,
  PEAR: /(?:PEAR HTTP_Request|HTTP_Request)(?: class|2)/,
  MAYBE_CRAWLER_OTHER: /(?:Rome Client |UnwindFetchor\/|ia_archiver |Summify |PostRank\/)/,
  SAMSUNG: /SamsungBrowser\/([.0-9]+)/,
  SLEIPNIR: /Sleipnir\/([.0-9]+)/,
  YABROWSER: /YaBrowser\/(\d+\.\d+\.\d+\.\d+)/,
};

function newResult() {
  return {
    name: VALUE_UNKNOWN,
    category: VALUE_UNKNOWN,
    os: VALUE_UNKNOWN,
    os_version: VALUE_UNKNOWN,
    browser_type: VALUE_UNKNOWN,
    version: VALUE_UNKNOWN,
    vendor: VALUE_UNKNOWN,
  };
}

function populateDataset(res, label) {
  const ds = DATASET[label];
  if (!ds) return false;
  if (ds.name) res.name = ds.name;
  if (ds.category) res.category = ds.category;
  if (ds.os) res.os = ds.os;
  if (ds.browser_type) res.browser_type = ds.browser_type;
  if (ds.version) res.version = ds.version;
  if (ds.vendor) res.vendor = ds.vendor;
  return true;
}

function tryCrawler(agent, res) {
  if (agent.includes("Google")) {
    if (agent.includes("compatible; Googlebot")) {
      if (agent.includes("compatible; Googlebot-Mobile")) return populateDataset(res, "GoogleBotMobile");
      return populateDataset(res, "GoogleBot");
    }
    if (agent.includes("compatible; AdsBot-Google-Mobile;")) return populateDataset(res, "AdsBotGoogleMobile");
    if (agent.startsWith("AdsBot-Google")) return populateDataset(res, "AdsBotGoogle");
    if (agent.includes("Googlebot-Image/")) return populateDataset(res, "GoogleBot");
    if (agent.includes("Mediapartners-Google") && (agent.includes("compatible; Mediapartners-Google") || agent === "Mediapartners-Google")) {
      return populateDataset(res, "GoogleMediaPartners");
    }
    if (agent.includes("Feedfetcher-Google;")) return populateDataset(res, "GoogleFeedFetcher");
    if (agent.includes("AppEngine-Google")) return populateDataset(res, "GoogleAppEngine");
    if (agent.includes("Google Web Preview")) return populateDataset(res, "GoogleWebPreview");
  }
  if (agent.includes("Yahoo") || agent.includes("help.yahoo.co.jp/help/jp/") || agent.includes("listing.yahoo.co.jp/support/faq/")) {
    if (agent.includes("compatible; Yahoo! Slurp")) return populateDataset(res, "YahooSlurp");
    if (
      agent.includes("YahooFeedSeekerJp") ||
      agent.includes("YahooFeedSeekerBetaJp") ||
      agent.includes("crawler (http://listing.yahoo.co.jp/support/faq/") ||
      agent.includes("crawler (http://help.yahoo.co.jp/help/jp/") ||
      agent.includes("Y!J-BRZ/YATSHA crawler") ||
      agent.includes("Y!J-BRY/YATSH crawler")
    ) return populateDataset(res, "YahooJP");
    if (agent.includes("Yahoo Pipes")) return populateDataset(res, "YahooPipes");
  }
  if (agent.includes("msnbot")) return populateDataset(res, "msnbot");
  if (agent.includes("bingbot") && agent.includes("compatible; bingbot")) return populateDataset(res, "bingbot");
  if (agent.includes("BingPreview")) return populateDataset(res, "BingPreview");
  if (agent.includes("Baidu") && (agent.includes("compatible; Baiduspider") || agent.includes("Baiduspider+") || agent.includes("Baiduspider-image+"))) {
    return populateDataset(res, "Baiduspider");
  }
  if (agent.includes("Yeti") && (agent.includes("http://help.naver.com/robots") || agent.includes("http://help.naver.com/support/robots.html") || agent.includes("http://naver.me/bot"))) {
    return populateDataset(res, "Yeti");
  }
  if (agent.includes("FeedBurner/")) return populateDataset(res, "FeedBurner");
  if (agent.includes("facebookexternalhit")) return populateDataset(res, "facebook");
  if (agent.includes("Twitterbot/")) return populateDataset(res, "twitter");
  if (agent.includes("ichiro") && (agent.includes("http://help.goo.ne.jp/door/crawler.html") || agent.includes("compatible; ichiro/mobile goo;"))) {
    return populateDataset(res, "goo");
  }
  if (agent.includes("gooblogsearch/")) return populateDataset(res, "goo");
  if (agent.includes("Apple-PubSub")) return populateDataset(res, "ApplePubSub");
  if (agent.includes("(www.radian6.com/crawler)")) return populateDataset(res, "radian6");
  if (agent.includes("Genieo/")) return populateDataset(res, "Genieo");
  if (agent.includes("labs.topsy.com/butterfly/")) return populateDataset(res, "topsyButterfly");
  if (agent.includes("rogerbot/1.0 (http://www.seomoz.org/dp/rogerbot")) return populateDataset(res, "rogerbot");
  if (agent.includes("compatible; AhrefsBot/")) return populateDataset(res, "AhrefsBot");
  if (agent.includes("livedoor FeedFetcher") || agent.includes("Fastladder FeedFetcher")) return populateDataset(res, "livedoorFeedFetcher");
  if (agent.includes("Hatena Antenna") || agent.includes("Hatena Pagetitle Agent") || agent.includes("Hatena Diary RSS")) return populateDataset(res, "Hatena");
  if (agent.includes("mixi-check") || agent.includes("mixi-crawler") || agent.includes("mixi-news-crawler")) return populateDataset(res, "mixi");
  if (agent.includes("Indy Library") && agent.includes("compatible; Indy Library")) return populateDataset(res, "IndyLibrary");
  if (agent.includes("trendictionbot")) return populateDataset(res, "trendictionbot");
  return false;
}

function tryBrowser(agent, res) {
  let m;
  if (agent.includes("compatible; MSIE") || agent.includes("Trident/") || agent.includes("IEMobile")) {
    const c1 = agent.match(RX.MSIE);
    const c2 = agent.match(RX.TRIDENT);
    const c3 = agent.match(RX.TRIDENT_VER);
    const c4 = agent.match(RX.IEMOBILE);
    if (c1) res.version = c1[1];
    else if (c2) res.version = c3 ? c3[1] : VALUE_UNKNOWN;
    else if (c4) res.version = c4[1];
    else res.version = VALUE_UNKNOWN;
    return populateDataset(res, "MSIE");
  }
  if ((m = agent.match(RX.MSEDGE))) {
    res.version = m[1];
    return populateDataset(res, "Edge");
  }
  if ((m = agent.match(RX.VIVALDI))) {
    res.version = m[1];
    return populateDataset(res, "Vivaldi");
  }
  if ((m = agent.match(RX.FIREFOX_IOS))) {
    res.version = m[1];
    return populateDataset(res, "Firefox");
  }
  if (agent.includes("YaBrowser/") && (m = agent.match(RX.YABROWSER))) {
    res.version = m[1];
    return populateDataset(res, "YaBrowser");
  }
  if (agent.includes("SamsungBrowser/")) {
    m = agent.match(RX.SAMSUNG);
    populateDataset(res, "SamsungBrowser");
    res.version = m ? m[1] : VALUE_UNKNOWN;
    return true;
  }
  if (!(agent.includes("Chrome") && agent.includes("wv")) && agent.includes("Safari/")) {
    if (RX.CHROME.test(agent)) {
      if (RX.OPERA3.test(agent)) {
        const om = agent.match(RX.OPERA3);
        populateDataset(res, "Opera");
        if (om && om[1]) res.version = om[1];
        return true;
      }
      populateDataset(res, "Chrome");
      const cm = agent.match(RX.CHROME);
      if (cm && cm[1]) res.version = cm[1];
      return true;
    }
    const sm = agent.match(RX.SAFARI);
    const ver = sm ? sm[1] : VALUE_UNKNOWN;
    if (agent.includes("GSA")) {
      const gm = agent.match(RX.GSA);
      if (gm) {
        res.version = gm[1];
        return populateDataset(res, "GSA");
      }
    }
    populateDataset(res, "Safari");
    res.version = ver;
    return true;
  }
  if (agent.includes("Firefox/")) {
    m = agent.match(RX.FIREFOX);
    populateDataset(res, "Firefox");
    res.version = m ? m[1] : VALUE_UNKNOWN;
    return true;
  }
  if (agent.includes("Opera")) {
    const m1 = agent.match(RX.OPERA1);
    const m2 = agent.match(RX.OPERA2);
    populateDataset(res, "Opera");
    res.version = m1 ? m1[1] : (m2 ? m2[1] : VALUE_UNKNOWN);
    return true;
  }
  // Webview
  const wm = agent.match(RX.WEBVIEW_VER);
  if (agent.includes("Chrome") && agent.includes("wv")) {
    res.version = wm ? wm[1] : VALUE_UNKNOWN;
    populateDataset(res, "Webview");
    return true;
  }
  if (RX.WEBVIEW.test(agent) && !agent.includes("Safari/")) {
    populateDataset(res, "Webview");
    if (wm && wm[1]) res.version = wm[1];
    return true;
  }
  return false;
}

function tryOs(agent, res) {
  let m;
  // challenge_windows
  if (agent.includes("Windows")) {
    if (agent.includes("Xbox")) {
      return populateDataset(res, agent.includes("Xbox; Xbox One)") ? "XboxOne" : "Xbox360");
    }
    m = agent.match(RX.WIN_VER);
    if (!m) {
      res.category = DATASET.Win.category;
      res.os = DATASET.Win.name;
      return true;
    }
    let ver = m[1];
    const map = {
      "NT 10.0": "Win10", "NT 6.3": "Win8.1", "NT 6.2": "Win8", "NT 6.1": "Win7",
      "NT 6.0": "WinVista", "NT 5.1": "WinXP", "NT 5.0": "Win2000", "NT 4.0": "WinNT4",
      "98": "Win98", "95": "Win95", "CE": "WinCE",
    };
    let k = map[ver];
    if (!k) {
      const pm = ver.match(RX.WIN_PHONE);
      if (pm) {
        ver = pm[1];
        k = "WinPhone";
      } else {
        return false;
      }
    }
    res.category = DATASET[k].category;
    res.os = DATASET[k].name;
    if (ver) res.os_version = ver;
    return true;
  }
  // challenge_osx
  if (agent.includes("Mac OS X")) {
    let k = "OSX";
    let ver = "";
    if (agent.includes("like Mac OS X")) {
      if (agent.includes("iPhone;")) k = "iPhone";
      else if (agent.includes("iPad;")) k = "iPad";
      else if (agent.includes("iPod")) k = "iPod";
      m = agent.match(RX.OSX_IPHONE_OS);
      if (m) ver = m[1].replace(/_/g, ".");
    } else {
      m = agent.match(RX.OSX_OS);
      if (m) ver = m[1].replace(/_/g, ".");
    }
    res.category = DATASET[k].category;
    res.os = DATASET[k].name;
    if (ver) res.os_version = ver;
    return true;
  }
  // challenge_linux
  if (agent.includes("Linux")) {
    let k = "Linux";
    let ov = "";
    if (agent.includes("Android")) {
      m = agent.match(RX.ANDROID_OS);
      if (m) ov = m[1];
      k = "Android";
    }
    res.category = DATASET[k].category;
    res.os = DATASET[k].name;
    if (ov) res.os_version = ov;
    return true;
  }
  // challenge_smartphone
  {
    let k = null;
    let ov = "";
    if (agent.includes("iPhone")) k = "iPhone";
    else if (agent.includes("iPad")) k = "iPad";
    else if (agent.includes("iPod")) k = "iPod";
    else if (agent.includes("Android")) {
      m = agent.match(RX.ANDROID_OS);
      if (m) ov = m[1];
      k = "Android";
    } else if (agent.includes("CFNetwork")) k = "iOS";
    else if (agent.includes("BB10")) {
      m = agent.match(RX.BB10_OS);
      if (m) ov = m[1];
      res.version = VALUE_UNKNOWN;
      k = "BlackBerry10";
    } else if (agent.includes("BlackBerry")) {
      m = agent.match(RX.BB_OS);
      if (m) ov = m[1];
      k = "BlackBerry";
    }
    if (res.name === "Firefox") {
      m = agent.match(RX.FIREFOX_OS);
      if (m) {
        k = "FirefoxOS";
        ov = m[1];
      }
    }
    if (k) {
      res.category = DATASET[k].category;
      res.os = DATASET[k].name;
      if (ov) res.os_version = ov;
      return true;
    }
  }
  // challenge_mobilephone
  if (agent.includes("KDDI-") && (m = agent.match(RX.KDDI))) {
    res.category = DATASET.au.category;
    res.os = DATASET.au.os;
    res.version = m[1];
    return true;
  }
  if ((agent.includes("WILLCOM") || agent.includes("DDIPOCKET")) && (m = agent.match(RX.WILLCOM))) {
    res.category = DATASET.willcom.category;
    res.os = DATASET.willcom.os;
    res.version = m[1];
    return true;
  }
  if (agent.includes("SymbianOS")) {
    res.category = DATASET.SymbianOS.category;
    res.os = DATASET.SymbianOS.os;
    return true;
  }
  if (agent.includes("Google Wireless Transcoder")) {
    populateDataset(res, "MobileTranscoder");
    res.version = "Google";
  }
  if (agent.includes("Naver Transcoder")) {
    populateDataset(res, "MobileTranscoder");
    res.version = "Naver";
  }
  // challenge_appliance
  if (agent.includes("Nintendo DSi;")) {
    res.category = DATASET.NintendoDSi.category;
    res.os = DATASET.NintendoDSi.os;
    return true;
  }
  if (agent.includes("Nintendo Wii;")) {
    res.category = DATASET.NintendoWii.category;
    res.os = DATASET.NintendoWii.os;
    return true;
  }
  // challenge_misc_os
  if (agent.includes("(Win98;")) {
    res.os_version = "98";
    res.category = DATASET.Win98.category;
    res.os = DATASET.Win98.name;
    return true;
  }
  if (agent.includes("Macintosh; U; PPC;") || agent.includes("Mac_PowerPC")) {
    m = agent.match(RX.PPC_OS);
    if (m) res.os_version = m[1];
    res.category = DATASET.MacOS.category;
    res.os = DATASET.MacOS.name;
    return true;
  }
  if (agent.includes("X11; FreeBSD ")) {
    m = agent.match(RX.FREEBSD_OS);
    if (m) res.os_version = m[1];
    res.category = DATASET.BSD.category;
    res.os = DATASET.BSD.name;
    return true;
  }
  if (agent.includes("X11; CrOS ")) {
    m = agent.match(RX.CHROMEOS_OS);
    if (m) res.os_version = m[1];
    res.category = DATASET.ChromeOS.category;
    res.os = DATASET.ChromeOS.name;
    return true;
  }
  return false;
}

function tryMobilephone(agent, res) {
  let m;
  if (agent.includes("DoCoMo") || agent.includes(";FOMA;")) {
    const m1 = agent.match(RX.DOCOMO);
    const m2 = agent.match(RX.FOMA);
    populateDataset(res, "docomo");
    res.version = m1 ? m1[1] : (m2 ? m2[1] : VALUE_UNKNOWN);
    return true;
  }
  if (agent.includes("KDDI-")) {
    m = agent.match(RX.KDDI);
    populateDataset(res, "au");
    res.version = m ? m[1] : VALUE_UNKNOWN;
    return true;
  }
  if (agent.includes("SoftBank") || agent.includes("Vodafone") || agent.includes("J-PHONE")) {
    m = agent.match(RX.SOFTBANK);
    populateDataset(res, "SoftBank");
    res.version = m ? m[1] : VALUE_UNKNOWN;
    return true;
  }
  if (agent.includes("WILLCOM") || agent.includes("DDIPOCKET")) {
    m = agent.match(RX.WILLCOM);
    populateDataset(res, "willcom");
    res.version = m ? m[1] : VALUE_UNKNOWN;
    return true;
  }
  if (agent.includes("jig browser")) {
    populateDataset(res, "jig");
    m = agent.match(RX.JIG);
    if (m) res.version = m[1];
    return true;
  }
  if (agent.includes("emobile/") || agent.includes("OpenBrowser") || agent.includes("Browser/Obigo-Browser")) {
    return populateDataset(res, "emobile");
  }
  if (agent.includes("SymbianOS")) return populateDataset(res, "SymbianOS");
  if (agent.includes("Hatena-Mobile-Gateway/")) {
    populateDataset(res, "MobileTranscoder");
    res.version = "Hatena";
    return true;
  }
  if (agent.includes("livedoor-Mobile-Gateway/")) {
    populateDataset(res, "MobileTranscoder");
    res.version = "livedoor";
    return true;
  }
  return false;
}

function tryAppliance(agent, res) {
  let m;
  if (agent.includes("PSP (PlayStation Portable)")) {
    populateDataset(res, "PSP");
    m = agent.match(RX.PSP_OS);
    if (m) res.os_version = m[1];
    return true;
  }
  if (agent.includes("PlayStation Vita")) {
    populateDataset(res, "PSVita");
    m = agent.match(RX.PSVITA_OS);
    if (m) res.os_version = m[1];
    return true;
  }
  if (agent.includes("PLAYSTATION 3 ") || agent.includes("PLAYSTATION 3;")) {
    populateDataset(res, "PS3");
    m = agent.match(RX.PS3_OS);
    if (m) res.os_version = m[1];
    return true;
  }
  if (agent.includes("PlayStation 4 ")) {
    populateDataset(res, "PS4");
    m = agent.match(RX.PS4_OS);
    if (m) res.os_version = m[1];
    return true;
  }
  if (agent.includes("Nintendo 3DS;")) return populateDataset(res, "Nintendo3DS");
  if (agent.includes("Nintendo DSi;")) return populateDataset(res, "NintendoDSi");
  if (agent.includes("Nintendo Wii;")) return populateDataset(res, "NintendoWii");
  if (agent.includes("(Nintendo WiiU)")) return populateDataset(res, "NintendoWiiU");
  if (agent.includes("InettvBrowser/")) return populateDataset(res, "DigitalTV");
  return false;
}

function tryMisc(agent, res) {
  if (agent.includes("AppleSyndication/")) return populateDataset(res, "SafariRSSReader");
  if (agent.includes("compatible; Google Desktop/")) return populateDataset(res, "GoogleDesktop");
  if (agent.includes("Windows-RSS-Platform")) return populateDataset(res, "WindowsRSSReader");
  return false;
}

function tryRareCases(agent, res) {
  if (agent.includes("CFNetwork/")) {
    res.os = DATASET.iOS.name;
    res.category = DATASET.iOS.category;
    return true;
  }
  if (agent.includes("Sleipnir/")) {
    const m = agent.match(RX.SLEIPNIR);
    populateDataset(res, "Sleipnir");
    res.version = m ? m[1] : VALUE_UNKNOWN;
    res.category = DATASET.Win.category;
    res.os = DATASET.Win.name;
    return true;
  }
  let httpVer = "";
  if (RX.HTTP_CLIENT.test(agent) || RX.HTTP_CLIENT_OTHER.test(agent) || agent.includes("Java(TM) 2 Runtime Environment,")) httpVer = "Java";
  else if (agent.startsWith("Wget/")) httpVer = "wget";
  else if (agent.startsWith("libwww-perl") || agent.startsWith("WWW-Mechanize") || agent.startsWith("LWP::Simple") || agent.startsWith("LWP ") || agent.startsWith("lwp-trivial")) httpVer = "perl";
  else if (agent.startsWith("Ruby") || agent.startsWith("feedzirra") || agent.startsWith("Typhoeus")) httpVer = "ruby";
  else if (agent.startsWith("Python-urllib/") || agent.startsWith("Twisted ")) httpVer = "python";
  else if (RX.PHP.test(agent) || RX.PEAR.test(agent)) httpVer = "php";
  else if (agent.startsWith("curl/")) httpVer = "curl";
  if (httpVer) {
    populateDataset(res, "HTTPLibrary");
    res.version = httpVer;
    return true;
  }
  if (RX.MAYBE_RSS.test(agent) || agent.toLowerCase().includes("headline-reader") || agent.includes("cococ/")) {
    return populateDataset(res, "VariousRSSReader");
  }
  if (
    RX.MAYBE_CRAWLER.test(agent) ||
    RX.MAYBE_CRAWLER_OTHER.test(agent) ||
    agent.includes("ASP-Ranker Feed Crawler") ||
    RX.MAYBE_FEED_PARSER.test(agent) ||
    RX.MAYBE_WATCHDOG.test(agent)
  ) {
    return populateDataset(res, "VariousCrawler");
  }
  return false;
}

function oracleParse(agent) {
  const res = newResult();
  if (agent === "" || agent === "-") return res;
  if (tryCrawler(agent, res)) return res;
  if (tryBrowser(agent, res)) {
    tryOs(agent, res);
    return res;
  }
  if (tryMobilephone(agent, res)) return res;
  if (tryAppliance(agent, res)) return res;
  if (tryMisc(agent, res)) return res;
  if (tryOs(agent, res)) return res;
  if (tryRareCases(agent, res)) return res;
  return null;
}

function oracleIsCrawler(agent) {
  if (agent === "" || agent === "-") return false;
  return tryCrawler(agent, newResult());
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Checksum & Binary Bundle Serialization
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldStr(h, s) {
  const buf = Buffer.from(s, "utf8");
  let out = mix(h, BigInt(buf.length));
  for (let i = 0; i < buf.length; i++) {
    out = ((out ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return out;
}

const uas = buildCorpus();

// Serialize WTH1 bundle
const encoded = uas.map((u) => Buffer.from(u, "utf8"));
let totalLen = 8;
for (const b of encoded) totalLen += 2 + b.length;

const out = Buffer.alloc(totalLen);
out.write("WTH1", 0, "ascii");
out.writeUInt32LE(uas.length, 4);
let pos = 8;
for (const b of encoded) {
  out.writeUInt16LE(b.length, pos);
  pos += 2;
  b.copy(out, pos);
  pos += b.length;
}
fs.writeFileSync(OUT_PATH, out);

// Compute oracle checksum & category stats
let h = FNV_OFFSET;
let someCount = 0n;
let noneCount = 0n;
let crawlerCount = 0n;
const catCounts = {};

for (const ua of uas) {
  const res = oracleParse(ua);
  const crawl = oracleIsCrawler(ua) ? 1n : 0n;
  if (crawl === 1n) crawlerCount += 1n;
  if (res !== null) {
    someCount += 1n;
    catCounts[res.category] = (catCounts[res.category] || 0) + 1;
    h = mix(h, 1n);
    h = foldStr(h, res.name);
    h = foldStr(h, res.category);
    h = foldStr(h, res.os);
    h = foldStr(h, res.version);
    h = foldStr(h, res.os_version);
    h = foldStr(h, res.vendor);
  } else {
    noneCount += 1n;
    catCounts["NONE"] = (catCounts["NONE"] || 0) + 1;
    h = mix(h, 0n);
  }
  h = mix(h, crawl);
}
h = mix(h, BigInt(uas.length));
h = mix(h, someCount);
h = mix(h, noneCount);
h = mix(h, crawlerCount);
if (h === REJECTED) h ^= 1n;

const sha256 = crypto.createHash("sha256").update(out).digest("hex");
console.log(`fixture.bin: ${out.length} bytes (${(out.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`records:     ${uas.length} (some=${someCount}, none=${noneCount}, is_crawler=${crawlerCount})`);
console.log(`categories:  ${JSON.stringify(catCounts)}`);
console.log(`FNV-1a hex:  0x${h.toString(16).padStart(16, "0")}`);
console.log(`FNV-1a dec:  ${h.toString(10)}`);
