#!/usr/bin/env node
// Deterministic generator for 279-snowball-stemmer benchmark fixture ("SNW1")
// + independent Snowball 3.2.1 JS parity oracle matching `rust-stemmers 2.0.0`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Distribution across the 6 languages (16,000 total records, ~195 KiB):
// English 35% (5600), Portuguese 15% (2400), Spanish 15% (2400),
// French 12% (1920), German 12% (1920), Italian 11% (1760).
const TARGETS = [
  { id: 0, code: 'en', count: 5600 },
  { id: 1, code: 'pt', count: 2400 },
  { id: 2, code: 'es', count: 2400 },
  { id: 3, code: 'fr', count: 1920 },
  { id: 4, code: 'de', count: 1920 },
  { id: 5, code: 'it', count: 1760 },
];

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// Curated Morphological Vocabulary Pools (6 Languages)
// ---------------------------------------------------------------------------

function buildEnglishPool() {
  const curated = [
    // Porter2 exceptions (A_11, A_3, A_4, A_0) & short words
    'andes', 'atlas', 'bias', 'cosmos', 'early', 'gently', 'howe', 'idly',
    'news', 'only', 'singly', 'skies', 'skis', 'sky', 'ugly',
    'proceed', 'proceeded', 'proceeding', 'exceed', 'exceeded', 'exceeding',
    'succeed', 'succeeded', 'succeeding',
    'inning', 'outing', 'canning', 'herring', 'earring', 'evening',
    'dying', 'lying', 'tying', 'arsenic', 'communication', 'communicate',
    'emergence', 'generously', 'international', 'internationalization',
    'lateral', 'organization', 'past', 'pasted', 'universal',
    'fruitlessly', 'consolidation', 'consign', 'consigned', 'consigning',
    'consignment', 'knack', 'knew', 'kneading', 'hopping', 'hoping',
    'added', 'egged', 'ebbing', 'agreed', 'feed', 'fled', 'bled',
    'rolling', 'controlling', 'apologize', 'archaeologist', 'carelessly',
    'conditional', 'rational', 'analogous', 'yonder', 'enjoying', 'cries',
    'happily', "dog's", "cats'", "'tis", "'s", 'a', 'to', 'in', 'by', 'is',
    'running', 'studies', 'studying', 'ponies', 'caresses', 'ties', 'caress',
    'sensibilities', 'rationalization', 'generalizations', 'oscillators',
    'formalities', 'hopefulness', 'decisiveness', 'callousness', 'feudalism',
    'vietnamization', 'predication', 'replacement', 'adjustment', 'defensible',
    'adjustable', 'gyroscopic', 'allowance', 'inference', 'effective',
    'bowdlerize', 'triplicate', 'electrical', 'electricity', 'formalize',
    'formative', 'goodness', 'hopeful', 'revival', 'activation', 'motoring',
  ];
  const roots = [
    'comput', 'calcul', 'commun', 'organiz', 'oper', 'gener', 'intern',
    'univers', 'nation', 'ration', 'condit', 'tradit', 'addit', 'edit',
    'form', 'inform', 'transform', 'perform', 'conform', 'norm', 'formal',
    'sens', 'respons', 'defens', 'offens', 'extens', 'intens', 'comprehend',
    'activ', 'creat', 'relat', 'educ', 'indic', 'dedic', 'predic', 'applic',
    'apolog', 'analog', 'psycholog', 'biolog', 'technolog', 'geolog',
    'develop', 'establish', 'accomplish', 'publish', 'polic', 'public',
    'connect', 'collect', 'protect', 'detect', 'reflect', 'select', 'direct',
    'construct', 'instruct', 'destruct', 'product', 'conduct', 'reduc',
    'optim', 'minim', 'maxim', 'modern', 'stabil', 'mobil', 'visib', 'posib',
    'care', 'hope', 'use', 'help', 'harm', 'fear', 'power', 'wonder', 'grace',
    'happy', 'easy', 'busy', 'heavy', 'ready', 'steady', 'angry', 'hungry',
    'walk', 'talk', 'work', 'play', 'stay', 'pray', 'delay', 'enjoy', 'employ',
    'stop', 'drop', 'plan', 'scan', 'slip', 'skip', 'trim', 'swim', 'begin',
    'write', 'drive', 'slide', 'shine', 'close', 'chose', 'move', 'prove',
    'agree', 'free', 'flee', 'need', 'feed', 'seed', 'speed', 'bleed', 'breed',
  ];
  const suffixes = [
    '', 's', 'es', 'ed', 'ing', 'er', 'ers', 'est', 'ly', 'ness', 'ful',
    'fulness', 'less', 'lessly', 'ment', 'ments', 'able', 'ably', 'ible',
    'ation', 'ations', 'ational', 'ization', 'izer', 'ator', 'ators',
    'ive', 'ively', 'iveness', 'ity', 'ities', 'al', 'ally', 'ism', 'ist',
    'ous', 'ously', 'ousness', 'ance', 'ances', 'ence', 'ences', 'ent',
    'ently', 'ant', 'edly', 'ingly', "'s",
  ];
  const set = new Set(curated);
  for (const r of roots) {
    for (const s of suffixes) {
      const w = r + s;
      if (w.length <= 40) set.add(w);
    }
  }
  return [...set];
}

function buildPortuguesePool() {
  const curated = [
    'coração', 'corações', 'nação', 'nações', 'opiniões', 'caminhões', 'avião',
    'irmãs', 'mãe', 'põe', 'balões', 'caução', 'força', 'cabeça', 'começar',
    'abraço', 'criança', 'psicologia', 'tecnologia', 'diferença', 'inteligência',
    'rapidamente', 'facilmente', 'possibilidade', 'amável', 'sensível',
    'confortável', 'previsível', 'construção', 'produção', 'comunicação',
    'realidade', 'atividades', 'brasileiro', 'verdadeiro', 'primeira',
    'cantando', 'correndo', 'partindo', 'estudaram', 'escreveu', 'dormiu',
    'falou', 'passaríamos', 'tomarão', 'paguem', 'chegue', 'fiquei', 'brinque',
    'guerra', 'ciência', 'aconteceu', 'antagônicas', 'democrático', 'dúvidas',
    'fragrância', 'imobiliário', 'íntimas', 'mutuários', 'séria', 'praticamente',
    'criatividade', 'habilidade', 'comparativo', 'comparativa', 'comparativos',
    'definitivamente', 'claramente', 'soluções', 'informações', 'decisões',
    'experiências', 'consequências', 'responsabilidades', 'desenvolvimento',
    'conhecimento', 'pensamento', 'sentimento', 'movimento', 'investimento',
  ];
  const roots = [
    'fal', 'cant', 'estud', 'trabalh', 'pens', 'compr', 'encontr', 'mostr',
    'mud', 'lev', 'pass', 'deix', 'cheg', 'cham', 'tom', 'olh', 'cri', 'form',
    'corr', 'vend', 'escrev', 'aprend', 'receb', 'viv', 'entend', 'defend',
    'part', 'abr', 'decid', 'permit', 'divid', 'produz', 'constru', 'reduz',
    'comunic', 'organiz', 'analis', 'realiz', 'utiliz', 'atualiz', 'otimiz',
    'rápid', 'fácil', 'difícil', 'possív', 'sensív', 'amáv', 'confortáv',
    'nacional', 'regional', 'digital', 'natural', 'cultural', 'social', 'geral',
    'polític', 'econômic', 'históric', 'científ', 'técnic', 'prátic', 'lógic',
    'forç', 'cabeç', 'crianç', 'esperanç', 'mudanç', 'confianç', 'seguranç',
  ];
  const suffixes = [
    'a', 'o', 'as', 'os', 'e', 'es', 'ar', 'er', 'ir', 'ando', 'endo', 'indo',
    'ado', 'ido', 'ada', 'ida', 'ados', 'idos', 'ava', 'avam', 'ávamos',
    'aram', 'eram', 'iram', 'aria', 'eria', 'iria', 'aríamos', 'eríamos',
    'iríamos', 'aremos', 'eremos', 'iremos', 'asse', 'esse', 'isse',
    'ássemos', 'êssemos', 'íssemos', 'arão', 'erão', 'irão', 'ará', 'erá',
    'mente', 'amente', 'idade', 'idades', 'ismo', 'ismos', 'ista', 'istas',
    'oso', 'osa', 'osos', 'osas', 'ivo', 'iva', 'ivos', 'ivas', 'ador',
    'adora', 'adores', 'adoras', 'ação', 'ações', 'ução', 'uções', 'amento',
    'imento', 'amentos', 'imentos', 'ência', 'ências', 'ância', 'logia',
    'ável', 'ível', 'eiro', 'eira', 'eiras', 'eza', 'ezas', 'ico', 'ica',
  ];
  const set = new Set(curated);
  for (const r of roots) {
    for (const s of suffixes) {
      const w = r + s;
      if (w.length <= 40) set.add(w);
    }
  }
  return [...set];
}

function buildSpanishPool() {
  const curated = [
    'decírselo', 'hacerlo', 'achacársela', 'acusándolos', 'advirtiéndoles',
    'agotándolos', 'ajustándolo', 'analizándolo', 'apoyándola', 'arrancárselo',
    'atacándolo', 'ayudándole', 'dándoselo', 'escribiéndole', 'mirándole',
    'administración', 'comunicación', 'evolución', 'psicología', 'diferencia',
    'inteligencia', 'rápidamente', 'fácilmente', 'posibilidad', 'responsabilidad',
    'creatividad', 'conocimiento', 'pensamiento', 'construyendo', 'destruyendo',
    'influyó', 'huyeron', 'lleguen', 'siguieron', 'añadieron', 'avergüencen',
    'decaería', 'diseñando', 'invertirían', 'publicará', 'árbol', 'música',
    'teléfono', 'corazón', 'fácil', 'último', 'camión', 'país', 'nación',
    'naciones', 'casuística', 'confusión', 'favorecía', 'hidrológicos',
    'matemático', 'observó', 'perturbó', 'requerirá', 'sismógrafos', 'toño',
    'amablemente', 'posiblemente', 'directamente', 'definitivamente',
    'comparativo', 'educativo', 'soluciones', 'aplicaciones', 'tecnologías',
  ];
  const roots = [
    'habl', 'cant', 'trabaj', 'estudi', 'pens', 'compr', 'busc', 'encontr',
    'cambi', 'llev', 'pas', 'dej', 'lleg', 'llam', 'tom', 'mir', 'cre', 'form',
    'com', 'vend', 'beb', 'aprend', 'comprend', 'entend', 'defend', 'perd',
    'viv', 'escrib', 'abr', 'decid', 'permit', 'divid', 'part', 'recib',
    'constru', 'destru', 'inclu', 'conclu', 'influ', 'contribu', 'distribu',
    'comunic', 'organiz', 'analiz', 'realiz', 'utiliz', 'actualiz', 'optimiz',
    'rápid', 'fácil', 'difícil', 'posibl', 'amabl', 'sensibl', 'notabl',
    'nacional', 'regional', 'digital', 'natural', 'cultural', 'social', 'general',
    'polític', 'económic', 'históric', 'científic', 'técnic', 'práctic', 'lógic',
  ];
  const suffixes = [
    'a', 'o', 'e', 'as', 'os', 'es', 'ar', 'er', 'ir', 'ando', 'iendo', 'yendo',
    'ado', 'ido', 'ada', 'ida', 'ados', 'idos', 'aba', 'aban', 'ábamos',
    'aron', 'ieron', 'yeron', 'aría', 'ería', 'iría', 'aríamos', 'eríamos',
    'iríamos', 'aremos', 'eremos', 'iremos', 'ase', 'iese', 'ásemos', 'iésemos',
    'arán', 'erán', 'irán', 'ará', 'erá', 'irá', 'ió', 'yó', 'arlo', 'erlo',
    'irlo', 'árselo', 'írselo', 'ándolo', 'iéndolo', 'ándoles', 'iéndoles',
    'mente', 'amente', 'idad', 'idades', 'ismo', 'ismos', 'ista', 'istas',
    'oso', 'osa', 'osos', 'osas', 'ivo', 'iva', 'ivos', 'ivas', 'ador',
    'adora', 'adores', 'adoras', 'ación', 'aciones', 'ución', 'uciones',
    'amiento', 'imiento', 'amientos', 'imientos', 'encia', 'encias', 'ancia',
    'logía', 'logías', 'able', 'ible', 'ables', 'ibles', 'anza', 'anzas',
  ];
  const set = new Set(curated);
  for (const r of roots) {
    for (const s of suffixes) {
      const w = r + s;
      if (w.length <= 40) set.add(w);
    }
  }
  return [...set];
}

function buildFrenchPool() {
  const curated = [
    "l'arbre", "d'accord", "qu'est", "j'aime", "n'importe", "s'appelle",
    "m'aider", "t'aimer", "c'était", "l'homme", "d'autres", "qu'elle",
    'naïve', 'héroïque', 'haïr', 'ambiguë', 'noël', 'coïncider', 'aïeul',
    'constamment', 'patiemment', 'continuellement', 'comparativement',
    'bijoux', 'cailloux', 'choux', 'genoux', 'hiboux', 'joujoux', 'poux',
    'chevaux', 'bateaux', 'travaux', 'doux', 'communication', 'possibilité',
    'hostilité', 'nationale', 'nationales', 'établissement', 'établissements',
    'parler', 'nier', 'coller', 'aimer', 'adorer', 'voler', 'chantaient',
    'palais', 'calais', 'mauvais', 'faisait', 'parlais', 'belle', 'bonne',
    'nette', 'répéter', 'préférer', 'compléter', 'pays', 'yeux', 'gens',
    'considérée', 'réuniront', 'succède', 'glissement', 'divertissement',
    'finissement', 'communicatif', 'comparatif', 'probabilité', 'absurdité',
    'sensibilité', 'abaissé', 'arboré', 'camélias', 'défiait', 'désobligeants',
    'éclairé', 'empressées', 'éteindre', 'flétri', 'métiers', 'pensée',
    'prêtée', 'réfugiés', 'chanteuse', 'chanteuses', 'psychologie',
  ];
  const roots = [
    'parl', 'aim', 'chant', 'dans', 'pens', 'trouv', 'donn', 'port', 'montr',
    'chang', 'pass', 'laiss', 'arriv', 'appel', 'regard', 'cré', 'form',
    'fin', 'chois', 'réuss', 'grand', 'rempl', 'établ', 'défin', 'réun',
    'vend', 'attend', 'entend', 'répond', 'défend', 'perd', 'rend',
    'communic', 'organis', 'analys', 'réalis', 'utilis', 'actualis', 'optimis',
    'nation', 'région', 'cultur', 'natur', 'social', 'général', 'spécial',
    'polit', 'économ', 'histor', 'scientif', 'techn', 'prat', 'log',
    'répét', 'préfér', 'complét', 'considér', 'espér', 'protég', 'posséd',
  ];
  const suffixes = [
    'e', 'es', 's', 'er', 'ir', 'é', 'ée', 'és', 'ées', 'ant', 'ants', 'ante',
    'antes', 'ais', 'ait', 'aient', 'ions', 'iez', 'ons', 'ez', 'ent', 'era',
    'eras', 'eront', 'erais', 'erait', 'eraient', 'erions', 'eriez', 'èrent',
    'asse', 'asses', 'assent', 'assions', 'assiez', 'ira', 'iront', 'irais',
    'irait', 'iraient', 'issant', 'issante', 'issons', 'issez', 'issent',
    'issait', 'issaient', 'ment', 'ments', 'ement', 'ements', 'issement',
    'issements', 'amment', 'emment', 'ation', 'ations', 'ateur', 'ateurs',
    'atrice', 'atrices', 'ité', 'ités', 'able', 'ables', 'isme', 'ismes',
    'iste', 'istes', 'eux', 'euse', 'euses', 'if', 'ifs', 'ive', 'ives',
    'ique', 'iques', 'ance', 'ances', 'ence', 'ences', 'logie', 'logies',
    'eaux', 'aux', 'ier', 'ière',
  ];
  const set = new Set(curated);
  for (const r of roots) {
    for (const s of suffixes) {
      const w = r + s;
      if (w.length <= 40) set.add(w);
    }
  }
  return [...set];
}

function buildGermanPool() {
  const curated = [
    'straße', 'große', 'fußspitze', 'häuser', 'schön', 'bücher', 'quelle',
    'qualität', 'feuer', 'treue', 'bayern', 'überbieten', 'versäumen',
    'studentin', 'handeln', 'erkenntnisse', 'system', 'systems', 'kinder',
    'kindern', 'geordnet', 'arbeitet', 'wartet', 'kaufst', 'bist', 'ticket',
    'planet', 'internet', 'möglichkeit', 'freundlichkeit', 'entwicklung',
    'bedeutung', 'politisch', 'wichtig', 'einigkeit', 'freiheit', 'gelegenheit',
    'freundschaft', 'wissenschaft', 'verantwortung', 'entscheidung',
    "geht's", "goethe'sch", "müller's", "s's", 'geheimnis', 'geheimnisse',
    'geheimnissen', 'geheimnisses', 'sammeln', 'lächeln', 'künstlerin',
    'künstlerinnen', 'künstler', 'beobachtet', 'antwortet', 'geöffnet',
    'beschwörung', 'dunkelgrünen', 'erschöpft', 'geschmückt', 'hügelchen',
    'kümmerten', 'mitbürgern', 'schändliche', 'stalltür', 'ungefärbten',
    'aerger', 'oeffnen', 'ueber', 'mueller', 'groesser', 'haeuser',
  ];
  const roots = [
    'arbeit', 'wart', 'beobacht', 'antwort', 'öffn', 'rechn', 'zeichn',
    'mach', 'sag', 'frag', 'spiel', 'lern', 'leb', 'lieb', 'kauf', 'bau',
    'schreib', 'bleib', 'treib', 'find', 'bind', 'wind', 'sing', 'bring',
    'denk', 'lenk', 'schenk', 'stell', 'bestell', 'erzähl', 'wähl', 'zähl',
    'entwickel', 'handel', 'sammel', 'wandel', 'lächel', 'spiegel', 'regel',
    'freund', 'kind', 'land', 'hand', 'wald', 'feld', 'bild', 'wort', 'ort',
    'haus', 'baum', 'raum', 'traum', 'buch', 'tuch', 'sturm', 'turm', 'wurm',
    'möglich', 'wirklich', 'natürlich', 'polit', 'histor', 'techn', 'log',
    'bedeut', 'entscheid', 'verantwort', 'erfahr', 'erklär', 'veränder',
    'lehr', 'fahr', 'mal', 'spiel', 'schül', 'künstl', 'bürg', 'forsch',
    'geheimnis', 'erkenntnis', 'ergebnis', 'erlebnis', 'verständnis',
  ];
  const suffixes = [
    '', 'e', 'en', 'er', 'es', 'em', 's', 'st', 'est', 'et', 't', 'te', 'ten',
    'test', 'tet', 'end', 'ende', 'enden', 'ender', 'ung', 'ungen', 'heit',
    'heiten', 'keit', 'keiten', 'lich', 'liche', 'lichen', 'licher', 'lichkeit',
    'ig', 'ige', 'igen', 'iger', 'igkeit', 'isch', 'ische', 'ischen', 'ischer',
    'ik', 'erin', 'erinnen', 'ern', 'ln', 'lns', 'chen', 'schaft', "'s",
  ];
  const set = new Set(curated);
  for (const r of roots) {
    for (const s of suffixes) {
      const w = r + s;
      if (w.length <= 40) set.add(w);
    }
  }
  return [...set];
}

function buildItalianPool() {
  const curated = [
    "l'amore", "dell'acqua", "all'inizio", "un'idea", "nell'aria", "d'oro",
    "dall'alto", "quell'uomo", "quest'anno", "sull'albero", "tutt'altro",
    "gl'italiani", 'perché', 'più', 'città', 'università', 'virtù', 'questo',
    'quello', 'aiuto', 'paura', 'noia', 'gioia', 'divani', 'divano', 'vederlo',
    'accomodandosi', 'accorgendosi', 'afferrandogli', 'affidargli', 'nazionale',
    'comunicazione', 'diffusione', 'velocemente', 'possibilità', 'sensibilmente',
    'cambiamento', 'sentimento', 'finirebbero', 'capiscono', 'mangeranno',
    'parlerò', 'finirà', 'abbandonerà', 'amici', 'amiche', 'luoghi', 'alberghi',
    'giochi', 'banchi', 'fuochi', 'bianco', 'bianchi', 'comunicativo',
    'comunicativa', 'comunicativamente', 'creatività', 'abilità', 'psicologia',
    'psicologie', 'soluzione', 'soluzioni', 'conclusione', 'confrontare',
    'confrontando', 'famiglia', 'famiglie', 'famigliarità', 'pronuncerà',
    'tradurrà', 'conterà', 'servì', 'gustò', 'piantò', 'anellò', 'bebè',
  ];
  const roots = [
    'parl', 'am', 'cant', 'lavor', 'studi', 'pens', 'compr', 'trov', 'port',
    'cambi', 'pass', 'lasci', 'arriv', 'chiam', 'guard', 'cre', 'form',
    'vend', 'scriv', 'legg', 'prend', 'chied', 'rispond', 'difend', 'perd',
    'fin', 'cap', 'part', 'apr', 'decid', 'serv', 'dorm', 'sent', 'costru',
    'comunic', 'organizz', 'analizz', 'realizz', 'utilizz', 'aggiorn', 'ottimizz',
    'nazion', 'region', 'cultur', 'natur', 'social', 'general', 'special',
    'politic', 'economic', 'storic', 'scientific', 'tecnic', 'pratic', 'logic',
    'amic', 'luog', 'alberg', 'gioc', 'banc', 'fuoc', 'bianc', 'lung', 'larg',
    'veloc', 'facil', 'difficil', 'possibil', 'sensibil', 'creativ', 'attiv',
  ];
  const suffixes = [
    'a', 'e', 'i', 'o', 'he', 'hi', 'are', 'ere', 'ire', 'ando', 'endo',
    'ato', 'ito', 'uto', 'ata', 'ita', 'uta', 'ati', 'iti', 'uti', 'ate',
    'ava', 'eva', 'iva', 'avano', 'evano', 'ivano', 'avamo', 'evamo', 'ivamo',
    'arono', 'erono', 'irono', 'erò', 'irò', 'erà', 'irà', 'eranno', 'iranno',
    'erei', 'irei', 'erebbe', 'irebbe', 'erebbero', 'irebbero', 'eremo',
    'iremo', 'asse', 'assero', 'essero', 'issero', 'isco', 'isci', 'isce',
    'iscono', 'iamo', 'andolo', 'endolo', 'andogli', 'endogli', 'andosi',
    'endosi', 'arlo', 'erlo', 'irlo', 'argli', 'ergli', 'irgli',
    'mente', 'amente', 'ità', 'ismo', 'ismi', 'ista', 'isti', 'iste',
    'oso', 'osa', 'osi', 'ose', 'ivo', 'iva', 'ivi', 'ive', 'atore', 'atori',
    'atrice', 'atrici', 'azione', 'azioni', 'uzione', 'uzioni', 'usione',
    'usioni', 'amento', 'imento', 'amenti', 'imenti', 'anza', 'anze', 'enza',
    'enze', 'logia', 'logie', 'abile', 'ibile', 'abili', 'ibili', 'ico', 'ica',
    'ici', 'iche', 'ichi',
  ];
  const set = new Set(curated);
  for (const r of roots) {
    for (const s of suffixes) {
      const w = r + s;
      if (w.length <= 40) set.add(w);
    }
  }
  return [...set];
}

// ---------------------------------------------------------------------------
// Independent Snowball 3.2.1 JS Parity Oracle (matching `rust-stemmers 2.0.0`)
// ---------------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();
const RAW_TABLES = {"english":{"a":{"A_0":[["arsen",-1,-1],["commun",-1,-1],["emerg",-1,-1],["gener",-1,-1],["inter",-1,-1],["later",-1,-1],["organ",-1,-1],["past",-1,-1],["univers",-1,-1]],"A_1":[["'",-1,1],["'s'",0,1],["'s",-1,1]],"A_2":[["ied",-1,2],["s",-1,3],["ies",1,2],["sses",1,1],["ss",1,-1],["us",1,-1]],"A_3":[["succ",-1,1],["proc",-1,1],["exc",-1,1]],"A_4":[["even",-1,2],["cann",-1,2],["inn",-1,2],["earr",-1,2],["herr",-1,2],["out",-1,2],["y",-1,1]],"A_5":[["",-1,-1],["ed",0,2],["eed",1,1],["ing",0,3],["edly",0,2],["eedly",4,1],["ingly",0,2]],"A_6":[["",-1,3],["bb",0,2],["dd",0,2],["ff",0,2],["gg",0,2],["bl",0,1],["mm",0,2],["nn",0,2],["pp",0,2],["rr",0,2],["at",0,1],["tt",0,2],["iz",0,1]],"A_7":[["anci",-1,3],["enci",-1,2],["ogi",-1,14],["li",-1,16],["bli",3,12],["abli",4,4],["alli",3,8],["fulli",3,9],["lessli",3,15],["ousli",3,10],["entli",3,5],["aliti",-1,8],["biliti",-1,12],["iviti",-1,11],["tional",-1,1],["ational",14,7],["alism",-1,8],["ation",-1,7],["ization",17,6],["izer",-1,6],["ator",-1,7],["iveness",-1,11],["fulness",-1,9],["ousness",-1,10],["ogist",-1,13]],"A_8":[["icate",-1,4],["ative",-1,6],["alize",-1,3],["iciti",-1,4],["ical",-1,4],["tional",-1,1],["ational",5,2],["ful",-1,5],["ness",-1,5]],"A_9":[["ic",-1,1],["ance",-1,1],["ence",-1,1],["able",-1,1],["ible",-1,1],["ate",-1,1],["ive",-1,1],["ize",-1,1],["iti",-1,1],["al",-1,1],["ism",-1,1],["ion",-1,2],["er",-1,1],["ous",-1,1],["ant",-1,1],["ent",-1,1],["ment",15,1],["ement",16,1]],"A_10":[["e",-1,1],["l",-1,2]],"A_11":[["andes",-1,-1],["atlas",-1,-1],["bias",-1,-1],["cosmos",-1,-1],["early",-1,6],["gently",-1,4],["howe",-1,-1],["idly",-1,3],["news",-1,-1],["only",-1,7],["singly",-1,8],["skies",-1,2],["skis",-1,1],["sky",-1,-1],["ugly",-1,5]]},"g":{"G_aeo":[17,64],"G_v":[17,65,16,1],"G_v_WXY":[1,17,65,208,1],"G_valid_LI":[55,141,2]}},"portuguese":{"a":{"A_0":[["",-1,3],["ã",0,1],["õ",0,2]],"A_1":[["",-1,3],["a~",0,1],["o~",0,2]],"A_2":[["ic",-1,-1],["ad",-1,-1],["os",-1,-1],["iv",-1,1]],"A_3":[["ante",-1,1],["avel",-1,1],["ível",-1,1]],"A_4":[["ic",-1,1],["abil",-1,1],["iv",-1,1]],"A_5":[["ica",-1,1],["ância",-1,1],["ência",-1,4],["logia",-1,2],["ira",-1,9],["adora",-1,1],["osa",-1,1],["ista",-1,1],["iva",-1,8],["eza",-1,1],["idade",-1,7],["ante",-1,1],["mente",-1,6],["amente",12,5],["ável",-1,1],["ível",-1,1],["ico",-1,1],["ismo",-1,1],["oso",-1,1],["amento",-1,1],["imento",-1,1],["ivo",-1,8],["aça~o",-1,1],["uça~o",-1,3],["ador",-1,1],["icas",-1,1],["ências",-1,4],["logias",-1,2],["iras",-1,9],["adoras",-1,1],["osas",-1,1],["istas",-1,1],["ivas",-1,8],["ezas",-1,1],["idades",-1,7],["adores",-1,1],["antes",-1,1],["aço~es",-1,1],["uço~es",-1,3],["icos",-1,1],["ismos",-1,1],["osos",-1,1],["amentos",-1,1],["imentos",-1,1],["ivos",-1,8]],"A_6":[["ada",-1,1],["ida",-1,1],["ia",-1,1],["aria",2,1],["eria",2,1],["iria",2,1],["ara",-1,1],["era",-1,1],["ira",-1,1],["ava",-1,1],["asse",-1,1],["esse",-1,1],["isse",-1,1],["aste",-1,1],["este",-1,1],["iste",-1,1],["ei",-1,1],["arei",16,1],["erei",16,1],["irei",16,1],["am",-1,1],["iam",20,1],["ariam",21,1],["eriam",21,1],["iriam",21,1],["aram",20,1],["eram",20,1],["iram",20,1],["avam",20,1],["em",-1,1],["arem",29,1],["erem",29,1],["irem",29,1],["assem",29,1],["essem",29,1],["issem",29,1],["ado",-1,1],["ido",-1,1],["ando",-1,1],["endo",-1,1],["indo",-1,1],["ara~o",-1,1],["era~o",-1,1],["ira~o",-1,1],["ar",-1,1],["er",-1,1],["ir",-1,1],["as",-1,1],["adas",47,1],["idas",47,1],["ias",47,1],["arias",50,1],["erias",50,1],["irias",50,1],["aras",47,1],["eras",47,1],["iras",47,1],["avas",47,1],["es",-1,1],["ardes",58,1],["erdes",58,1],["irdes",58,1],["ares",58,1],["eres",58,1],["ires",58,1],["asses",58,1],["esses",58,1],["isses",58,1],["astes",58,1],["estes",58,1],["istes",58,1],["is",-1,1],["ais",71,1],["eis",71,1],["areis",73,1],["ereis",73,1],["ireis",73,1],["áreis",73,1],["éreis",73,1],["íreis",73,1],["ásseis",73,1],["ésseis",73,1],["ísseis",73,1],["áveis",73,1],["íeis",73,1],["aríeis",84,1],["eríeis",84,1],["iríeis",84,1],["ados",-1,1],["idos",-1,1],["amos",-1,1],["áramos",90,1],["éramos",90,1],["íramos",90,1],["ávamos",90,1],["íamos",90,1],["aríamos",95,1],["eríamos",95,1],["iríamos",95,1],["emos",-1,1],["aremos",99,1],["eremos",99,1],["iremos",99,1],["ássemos",99,1],["êssemos",99,1],["íssemos",99,1],["imos",-1,1],["armos",-1,1],["ermos",-1,1],["irmos",-1,1],["ámos",-1,1],["arás",-1,1],["erás",-1,1],["irás",-1,1],["eu",-1,1],["iu",-1,1],["ou",-1,1],["ará",-1,1],["erá",-1,1],["irá",-1,1]],"A_7":[["a",-1,1],["i",-1,1],["o",-1,1],["os",-1,1],["á",-1,1],["í",-1,1],["ó",-1,1]],"A_8":[["e",-1,1],["ç",-1,2],["é",-1,1],["ê",-1,1]]},"g":{"G_v":[17,65,16,0,0,0,0,0,0,0,0,0,0,0,0,0,3,19,12,2]}},"spanish":{"a":{"A_0":[["",-1,6],["á",0,1],["é",0,2],["í",0,3],["ó",0,4],["ú",0,5]],"A_1":[["la",-1,-1],["sela",0,-1],["le",-1,-1],["me",-1,-1],["se",-1,-1],["lo",-1,-1],["selo",5,-1],["las",-1,-1],["selas",7,-1],["les",-1,-1],["los",-1,-1],["selos",10,-1],["nos",-1,-1]],"A_2":[["ando",-1,6],["iendo",-1,6],["yendo",-1,7],["ándo",-1,2],["iéndo",-1,1],["ar",-1,6],["er",-1,6],["ir",-1,6],["ár",-1,3],["ér",-1,4],["ír",-1,5]],"A_3":[["ic",-1,-1],["ad",-1,-1],["os",-1,-1],["iv",-1,1]],"A_4":[["able",-1,1],["ible",-1,1],["ante",-1,1]],"A_5":[["ic",-1,1],["abil",-1,1],["iv",-1,1]],"A_6":[["ica",-1,1],["ancia",-1,2],["encia",-1,5],["adora",-1,2],["osa",-1,1],["ista",-1,1],["iva",-1,9],["anza",-1,1],["logía",-1,3],["idad",-1,8],["able",-1,1],["ible",-1,1],["ante",-1,2],["mente",-1,7],["amente",13,6],["acion",-1,2],["ucion",-1,4],["ación",-1,2],["ución",-1,4],["ico",-1,1],["ismo",-1,1],["oso",-1,1],["amiento",-1,1],["imiento",-1,1],["ivo",-1,9],["ador",-1,2],["icas",-1,1],["ancias",-1,2],["encias",-1,5],["adoras",-1,2],["osas",-1,1],["istas",-1,1],["ivas",-1,9],["anzas",-1,1],["logías",-1,3],["idades",-1,8],["ables",-1,1],["ibles",-1,1],["aciones",-1,2],["uciones",-1,4],["adores",-1,2],["antes",-1,2],["icos",-1,1],["ismos",-1,1],["osos",-1,1],["amientos",-1,1],["imientos",-1,1],["ivos",-1,9]],"A_7":[["ya",-1,1],["ye",-1,1],["yan",-1,1],["yen",-1,1],["yeron",-1,1],["yendo",-1,1],["yo",-1,1],["yas",-1,1],["yes",-1,1],["yais",-1,1],["yamos",-1,1],["yó",-1,1]],"A_8":[["aba",-1,2],["ada",-1,2],["ida",-1,2],["ara",-1,2],["iera",-1,2],["ía",-1,2],["aría",5,2],["ería",5,2],["iría",5,2],["ad",-1,2],["ed",-1,2],["id",-1,2],["ase",-1,2],["iese",-1,2],["aste",-1,2],["iste",-1,2],["an",-1,2],["aban",16,2],["aran",16,2],["ieran",16,2],["ían",16,2],["arían",20,2],["erían",20,2],["irían",20,2],["en",-1,1],["asen",24,2],["iesen",24,2],["aron",-1,2],["ieron",-1,2],["arán",-1,2],["erán",-1,2],["irán",-1,2],["ado",-1,2],["ido",-1,2],["ando",-1,2],["iendo",-1,2],["ar",-1,2],["er",-1,2],["ir",-1,2],["as",-1,2],["abas",39,2],["adas",39,2],["idas",39,2],["aras",39,2],["ieras",39,2],["ías",39,2],["arías",45,2],["erías",45,2],["irías",45,2],["es",-1,1],["ases",49,2],["ieses",49,2],["abais",-1,2],["arais",-1,2],["ierais",-1,2],["íais",-1,2],["aríais",55,2],["eríais",55,2],["iríais",55,2],["aseis",-1,2],["ieseis",-1,2],["asteis",-1,2],["isteis",-1,2],["áis",-1,2],["éis",-1,1],["aréis",64,2],["eréis",64,2],["iréis",64,2],["ados",-1,2],["idos",-1,2],["amos",-1,2],["ábamos",70,2],["áramos",70,2],["iéramos",70,2],["íamos",70,2],["aríamos",74,2],["eríamos",74,2],["iríamos",74,2],["emos",-1,1],["aremos",78,2],["eremos",78,2],["iremos",78,2],["ásemos",78,2],["iésemos",78,2],["imos",-1,2],["arás",-1,2],["erás",-1,2],["irás",-1,2],["ís",-1,2],["ará",-1,2],["erá",-1,2],["irá",-1,2],["aré",-1,2],["eré",-1,2],["iré",-1,2],["ió",-1,2]],"A_9":[["a",-1,1],["e",-1,2],["o",-1,1],["os",-1,1],["á",-1,1],["é",-1,2],["í",-1,1],["ó",-1,1]]},"g":{"G_v":[17,65,16,0,0,0,0,0,0,0,0,0,0,0,0,0,1,17,4,10]}},"french":{"a":{"A_0":[["col",-1,-1],["ni",-1,1],["par",-1,-1],["tap",-1,-1]],"A_1":[["",-1,7],["H",0,6],["He",1,4],["Hi",1,5],["I",0,1],["U",0,2],["Y",0,3]],"A_2":[["iqU",-1,3],["abl",-1,3],["Ièr",-1,4],["ièr",-1,4],["eus",-1,2],["iv",-1,1]],"A_3":[["ic",-1,2],["abil",-1,1],["iv",-1,3]],"A_4":[["iqUe",-1,1],["atrice",-1,2],["ance",-1,1],["ence",-1,5],["logie",-1,3],["able",-1,1],["isme",-1,1],["euse",-1,12],["iste",-1,1],["ive",-1,8],["if",-1,8],["usion",-1,4],["ation",-1,2],["ution",-1,4],["ateur",-1,2],["iqUes",-1,1],["atrices",-1,2],["ances",-1,1],["ences",-1,5],["logies",-1,3],["ables",-1,1],["ismes",-1,1],["euses",-1,12],["istes",-1,1],["ives",-1,8],["ifs",-1,8],["usions",-1,4],["ations",-1,2],["utions",-1,4],["ateurs",-1,2],["ments",-1,16],["ements",30,6],["issements",31,13],["ités",-1,7],["ment",-1,16],["ement",34,6],["issement",35,13],["amment",34,14],["emment",34,15],["aux",-1,10],["eaux",39,9],["eux",-1,1],["oux",-1,11],["ité",-1,7]],"A_5":[["ira",-1,1],["ie",-1,1],["isse",-1,1],["issante",-1,1],["i",-1,1],["irai",4,1],["ir",-1,1],["iras",-1,1],["ies",-1,1],["îmes",-1,1],["isses",-1,1],["issantes",-1,1],["îtes",-1,1],["is",-1,1],["irais",13,1],["issais",13,1],["irions",-1,1],["issions",-1,1],["irons",-1,1],["issons",-1,1],["issants",-1,1],["it",-1,1],["irait",21,1],["issait",21,1],["issant",-1,1],["iraIent",-1,1],["issaIent",-1,1],["irent",-1,1],["issent",-1,1],["iront",-1,1],["ît",-1,1],["iriez",-1,1],["issiez",-1,1],["irez",-1,1],["issez",-1,1]],"A_6":[["al",-1,1],["épl",-1,-1],["auv",-1,-1]],"A_7":[["a",-1,3],["era",0,2],["aise",-1,4],["asse",-1,3],["ante",-1,3],["ée",-1,2],["ai",-1,3],["erai",6,2],["er",-1,2],["as",-1,3],["eras",9,2],["âmes",-1,3],["aises",-1,4],["asses",-1,3],["antes",-1,3],["âtes",-1,3],["ées",-1,2],["ais",-1,4],["eais",17,2],["erais",17,2],["ions",-1,1],["erions",20,2],["assions",20,3],["erons",-1,2],["ants",-1,3],["és",-1,2],["ait",-1,3],["erait",26,2],["ant",-1,3],["aIent",-1,3],["eraIent",29,2],["èrent",-1,2],["assent",-1,3],["eront",-1,2],["ât",-1,3],["ez",-1,2],["iez",35,2],["eriez",36,2],["assiez",36,3],["erez",35,2],["é",-1,2]],"A_8":[["e",-1,3],["Ière",0,2],["ière",0,2],["ion",-1,1],["Ier",-1,2],["ier",-1,2]],"A_9":[["ell",-1,-1],["eill",-1,-1],["enn",-1,-1],["onn",-1,-1],["ett",-1,-1]]},"g":{"G_v":[17,65,16,1,0,0,0,0,0,0,0,0,0,0,0,128,130,103,8,5],"G_oux_ending":[65,85],"G_elision_char":[131,14,131],"G_keep_with_s":[1,65,20,0,0,0,0,0,0,0,0,0,0,0,0,0,128]}},"german":{"a":{"A_0":[["",-1,5],["ae",0,2],["oe",0,3],["qu",0,-1],["ue",0,4],["ß",0,1]],"A_1":[["",-1,5],["U",0,2],["Y",0,1],["ä",0,3],["ö",0,4],["ü",0,2]],"A_2":[["e",-1,3],["em",-1,1],["en",-1,3],["erinnen",2,2],["erin",-1,2],["ln",-1,5],["ern",-1,2],["er",-1,2],["s",-1,4],["es",8,3],["lns",8,5]],"A_3":[["tick",-1,-1],["plan",-1,-1],["geordn",-1,-1],["intern",-1,-1],["tr",-1,-1]],"A_4":[["en",-1,1],["er",-1,1],["et",-1,3],["st",-1,2],["est",3,1]],"A_5":[["ig",-1,1],["lich",-1,1]],"A_6":[["end",-1,1],["ig",-1,2],["ung",-1,1],["lich",-1,3],["isch",-1,2],["ik",-1,2],["heit",-1,3],["keit",-1,4]],"A_7":[["'",-1,1],["'sch",-1,1],["'s",-1,1]]},"g":{"G_v":[17,65,16,1,0,0,0,0,0,0,0,0,0,0,0,0,8,0,32,8],"G_et_ending":[1,128,198,227,32,0,0,0,0,0,0,0,0,0,0,0,0,128],"G_s_ending":[117,30,5],"G_st_ending":[117,30,4]}},"italian":{"a":{"A_0":[["all'",-1,-1],["d'",-1,-1],["dall'",-1,-1],["dell'",-1,-1],["gl'",-1,-1],["l'",-1,-1],["m'",-1,-1],["nell'",-1,-1],["quell'",-1,-1],["quest'",-1,-1],["s'",-1,-1],["sull'",-1,-1],["t'",-1,-1],["tutt'",-1,-1],["un'",-1,-1],["v'",-1,-1]],"A_1":[["",-1,7],["qu",0,6],["á",0,1],["é",0,2],["í",0,3],["ó",0,4],["ú",0,5]],"A_2":[["",-1,3],["I",0,1],["U",0,2]],"A_3":[["la",-1,-1],["cela",0,-1],["gliela",0,-1],["mela",0,-1],["tela",0,-1],["vela",0,-1],["le",-1,-1],["cele",6,-1],["gliele",6,-1],["mele",6,-1],["tele",6,-1],["vele",6,-1],["ne",-1,-1],["cene",12,-1],["gliene",12,-1],["mene",12,-1],["sene",12,-1],["tene",12,-1],["vene",12,-1],["ci",-1,-1],["li",-1,-1],["celi",20,-1],["glieli",20,-1],["meli",20,-1],["teli",20,-1],["veli",20,-1],["gli",20,-1],["mi",-1,-1],["si",-1,-1],["ti",-1,-1],["vi",-1,-1],["lo",-1,-1],["celo",31,-1],["glielo",31,-1],["melo",31,-1],["telo",31,-1],["velo",31,-1]],"A_4":[["ando",-1,1],["endo",-1,1],["ar",-1,2],["er",-1,2],["ir",-1,2]],"A_5":[["ic",-1,-1],["abil",-1,-1],["os",-1,-1],["iv",-1,1]],"A_6":[["ic",-1,1],["abil",-1,1],["iv",-1,1]],"A_7":[["ica",-1,1],["logia",-1,3],["osa",-1,1],["ista",-1,1],["iva",-1,9],["anza",-1,1],["enza",-1,5],["ice",-1,1],["atrice",7,1],["iche",-1,1],["logie",-1,3],["abile",-1,1],["ibile",-1,1],["usione",-1,4],["azione",-1,2],["uzione",-1,4],["atore",-1,2],["ose",-1,1],["ante",-1,1],["mente",-1,1],["amente",19,7],["iste",-1,1],["ive",-1,9],["anze",-1,1],["enze",-1,5],["ici",-1,1],["atrici",25,1],["ichi",-1,1],["abili",-1,1],["ibili",-1,1],["ismi",-1,1],["usioni",-1,4],["azioni",-1,2],["uzioni",-1,4],["atori",-1,2],["osi",-1,1],["anti",-1,1],["amenti",-1,6],["imenti",-1,6],["isti",-1,1],["ivi",-1,9],["ico",-1,1],["ismo",-1,1],["oso",-1,1],["amento",-1,6],["imento",-1,6],["ivo",-1,9],["ità",-1,8],["istà",-1,1],["istè",-1,1],["istì",-1,1]],"A_8":[["isca",-1,1],["enda",-1,1],["ata",-1,1],["ita",-1,1],["uta",-1,1],["ava",-1,1],["eva",-1,1],["iva",-1,1],["erebbe",-1,1],["irebbe",-1,1],["isce",-1,1],["ende",-1,1],["are",-1,1],["ere",-1,1],["ire",-1,1],["asse",-1,1],["ate",-1,1],["avate",16,1],["evate",16,1],["ivate",16,1],["ete",-1,1],["erete",20,1],["irete",20,1],["ite",-1,1],["ereste",-1,1],["ireste",-1,1],["ute",-1,1],["erai",-1,1],["irai",-1,1],["isci",-1,1],["endi",-1,1],["erei",-1,1],["irei",-1,1],["assi",-1,1],["ati",-1,1],["iti",-1,1],["eresti",-1,1],["iresti",-1,1],["uti",-1,1],["avi",-1,1],["evi",-1,1],["ivi",-1,1],["isco",-1,1],["ando",-1,1],["endo",-1,1],["Yamo",-1,1],["iamo",-1,1],["avamo",-1,1],["evamo",-1,1],["ivamo",-1,1],["eremo",-1,1],["iremo",-1,1],["assimo",-1,1],["ammo",-1,1],["emmo",-1,1],["eremmo",54,1],["iremmo",54,1],["immo",-1,1],["ano",-1,1],["iscano",58,1],["avano",58,1],["evano",58,1],["ivano",58,1],["eranno",-1,1],["iranno",-1,1],["ono",-1,1],["iscono",65,1],["arono",65,1],["erono",65,1],["irono",65,1],["erebbero",-1,1],["irebbero",-1,1],["assero",-1,1],["essero",-1,1],["issero",-1,1],["ato",-1,1],["ito",-1,1],["uto",-1,1],["avo",-1,1],["evo",-1,1],["ivo",-1,1],["ar",-1,1],["ir",-1,1],["erà",-1,1],["irà",-1,1],["erò",-1,1],["irò",-1,1]]},"g":{"G_v":[17,65,16,0,0,0,0,0,0,0,0,0,0,0,0,128,128,8,2,1],"G_AEIO":[17,65,0,0,0,0,0,0,0,0,0,0,0,0,0,128,128,8,2],"G_CG":[17]}}};
const T = {};
for (const [lang, data] of Object.entries(RAW_TABLES)) {
  T[lang] = {};
  for (const [name, entries] of Object.entries(data.a)) {
    T[lang][name] = entries.map(([s, sub, res]) => [enc.encode(s), sub, res]);
  }
  for (const [name, bytes] of Object.entries(data.g)) {
    T[lang][name] = bytes;
  }
}

class Env {
  constructor(word) {
    const src = enc.encode(word);
    this.buf = new Uint8Array(Math.max(src.length + 16, 64));
    this.buf.set(src);
    this.cursor = 0;
    this.limit = src.length;
    this.limit_backward = 0;
    this.bra = 0;
    this.ket = 0;
  }
  bytes() { return this.buf.subarray(0, this.limit); }
  decodeAt(pos) {
    const b0 = this.buf[pos];
    if (b0 < 0x80) return [b0, 1];
    if ((b0 & 0xe0) === 0xc0) return [((b0 & 0x1f) << 6) | (this.buf[pos + 1] & 0x3f), 2];
    if ((b0 & 0xf0) === 0xe0) return [((b0 & 0x0f) << 12) | ((this.buf[pos + 1] & 0x3f) << 6) | (this.buf[pos + 2] & 0x3f), 3];
    return [((b0 & 0x07) << 18) | ((this.buf[pos + 1] & 0x3f) << 12) | ((this.buf[pos + 2] & 0x3f) << 6) | (this.buf[pos + 3] & 0x3f), 4];
  }
  prevPos(cur) {
    let p = cur - 1;
    while (p > this.limit_backward && (this.buf[p] & 0xc0) === 0x80) p--;
    return p;
  }
  next_char() { if (this.cursor < this.limit) this.cursor += this.decodeAt(this.cursor)[1]; }
  previous_char() { if (this.cursor > this.limit_backward) this.cursor = this.prevPos(this.cursor); }
  hop(delta) {
    let res = this.cursor;
    while (delta > 0) { delta--; if (res >= this.limit) return false; res += this.decodeAt(res)[1]; }
    this.cursor = res; return true;
  }
  hop_back(delta) {
    let res = this.cursor;
    while (delta > 0) { delta--; if (res <= this.limit_backward) return false; res = this.prevPos(res); }
    this.cursor = res; return true;
  }
  eq_s(s) {
    if (this.cursor >= this.limit) return false;
    const sb = enc.encode(s);
    if (this.cursor + sb.length > this.limit) return false;
    for (let i = 0; i < sb.length; i++) if (this.buf[this.cursor + i] !== sb[i]) return false;
    this.cursor += sb.length; return true;
  }
  eq_s_b(s) {
    const sb = enc.encode(s);
    if (this.cursor - this.limit_backward < sb.length) return false;
    const st = this.cursor - sb.length;
    if (sb.length > 0 && (this.buf[st] & 0xc0) === 0x80) return false;
    for (let i = 0; i < sb.length; i++) if (this.buf[st + i] !== sb[i]) return false;
    this.cursor = st; return true;
  }
  in_g(g, min, max) {
    if (this.cursor >= this.limit) return false;
    const [ch, w] = this.decodeAt(this.cursor);
    if (ch < min || ch > max || (g[(ch - min) >> 3] & (1 << ((ch - min) & 7))) === 0) return false;
    this.cursor += w; return true;
  }
  go_in_g(g, min, max) {
    while (this.cursor < this.limit) {
      const [ch, w] = this.decodeAt(this.cursor);
      if (ch < min || ch > max || (g[(ch - min) >> 3] & (1 << ((ch - min) & 7))) === 0) return true;
      this.cursor += w;
    }
    return false;
  }
  in_g_b(g, min, max) {
    if (this.cursor <= this.limit_backward) return false;
    const p = this.prevPos(this.cursor); const [ch] = this.decodeAt(p);
    if (ch < min || ch > max || (g[(ch - min) >> 3] & (1 << ((ch - min) & 7))) === 0) return false;
    this.cursor = p; return true;
  }
  out_g(g, min, max) {
    if (this.cursor >= this.limit) return false;
    const [ch, w] = this.decodeAt(this.cursor);
    if (ch >= min && ch <= max && (g[(ch - min) >> 3] & (1 << ((ch - min) & 7))) !== 0) return false;
    this.cursor += w; return true;
  }
  go_out_g(g, min, max) {
    while (this.cursor < this.limit) {
      const [ch, w] = this.decodeAt(this.cursor);
      if (ch >= min && ch <= max && (g[(ch - min) >> 3] & (1 << ((ch - min) & 7))) !== 0) return true;
      this.cursor += w;
    }
    return false;
  }
  out_g_b(g, min, max) {
    if (this.cursor <= this.limit_backward) return false;
    const p = this.prevPos(this.cursor); const [ch] = this.decodeAt(p);
    if (ch >= min && ch <= max && (g[(ch - min) >> 3] & (1 << ((ch - min) & 7))) !== 0) return false;
    this.cursor = p; return true;
  }
  go_out_g_b(g, min, max) {
    while (this.cursor > this.limit_backward) {
      const p = this.prevPos(this.cursor); const [ch] = this.decodeAt(p);
      if (ch >= min && ch <= max && (g[(ch - min) >> 3] & (1 << ((ch - min) & 7))) !== 0) return true;
      this.cursor = p;
    }
    return false;
  }
  slice_from(s) {
    const sb = enc.encode(s);
    const adj = sb.length - (this.ket - this.bra);
    const newLim = this.limit + adj;
    if (adj !== 0 && this.ket < this.limit) this.buf.copyWithin(this.ket + adj, this.ket, this.limit);
    this.buf.set(sb, this.bra);
    this.limit = newLim;
    if (this.cursor >= this.ket) this.cursor += adj;
    else if (this.cursor > this.bra) this.cursor = this.bra;
    this.ket = this.bra + sb.length;
  }
  slice_del() { this.slice_from(''); }
  find_among(tbl) {
    let i = 0, j = tbl.length, c = this.cursor, l = this.limit, ci = 0, cj = 0, first = false;
    for (;;) {
      const k = i + ((j - i) >> 1); let diff = 0, common = ci < cj ? ci : cj; const w = tbl[k];
      for (let lv = common; lv < w[0].length; lv++) {
        if (c + common === l) { diff = -1; break; }
        diff = this.buf[c + common] - w[0][lv]; if (diff !== 0) break; common++;
      }
      if (diff < 0) { j = k; cj = common; } else { i = k; ci = common; }
      if (j - i <= 1) { if (i > 0 || j === i || first) break; first = true; }
    }
    for (;;) {
      const w = tbl[i];
      if (ci >= w[0].length) { this.cursor = c + w[0].length; return w[2]; }
      i = w[1]; if (i < 0) return 0;
    }
  }
  find_among_b(tbl) {
    let i = 0, j = tbl.length, c = this.cursor, lb = this.limit_backward, ci = 0, cj = 0, first = false;
    for (;;) {
      const k = i + ((j - i) >> 1); let diff = 0, common = ci < cj ? ci : cj; const w = tbl[k];
      for (let lv = w[0].length - common - 1; lv >= 0; lv--) {
        if (c - common === lb) { diff = -1; break; }
        diff = this.buf[c - common - 1] - w[0][lv]; if (diff !== 0) break; common++;
      }
      if (diff < 0) { j = k; cj = common; } else { i = k; ci = common; }
      if (j - i <= 1) { if (i > 0 || j === i || first) break; first = true; }
    }
    for (;;) {
      const w = tbl[i];
      if (ci >= w[0].length) { this.cursor = c - w[0].length; return w[2]; }
      i = w[1]; if (i < 0) return 0;
    }
  }
}

function romanceRegions(e, g, max, hasDivan) {
  let pv = e.limit, p1 = e.limit, p2 = e.limit;
  let v = e.cursor, found = false, v2 = e.cursor;
  if (e.in_g(g, 97, max)) {
    const v3 = e.cursor;
    if (e.out_g(g, 97, max) && e.go_out_g(g, 97, max)) { e.next_char(); found = true; }
    else { e.cursor = v3; if (e.in_g(g, 97, max) && e.go_in_g(g, 97, max)) { e.next_char(); found = true; } }
  }
  if (!found && hasDivan) { e.cursor = v2; if (e.eq_s('divan')) found = true; }
  if (!found) {
    e.cursor = v2;
    if (e.out_g(g, 97, max)) {
      const v4 = e.cursor;
      if (e.out_g(g, 97, max) && e.go_out_g(g, 97, max)) { e.next_char(); found = true; }
      else { e.cursor = v4; if (e.in_g(g, 97, max) && e.cursor < e.limit) { e.next_char(); found = true; } }
    }
  }
  if (found) pv = e.cursor;
  e.cursor = v;
  if (e.go_out_g(g, 97, max)) { e.next_char(); if (e.go_in_g(g, 97, max)) { e.next_char(); p1 = e.cursor; if (e.go_out_g(g, 97, max)) { e.next_char(); if (e.go_in_g(g, 97, max)) { e.next_char(); p2 = e.cursor; } } } }
  e.cursor = v;
  return [pv, p1, p2];
}

function stemEn(word) {
  const e = new Env(word), t = T.english;
  const shortv = () => {
    const v1 = e.limit - e.cursor;
    if (e.out_g_b(t.G_v_WXY, 89, 121) && e.in_g_b(t.G_v, 97, 121) && e.out_g_b(t.G_v, 97, 121)) return true;
    e.cursor = e.limit - v1;
    if (e.out_g_b(t.G_v, 97, 121) && e.in_g_b(t.G_v, 97, 121) && e.cursor <= e.limit_backward) return true;
    e.cursor = e.limit - v1;
    return e.eq_s_b('past');
  };
  const v1 = e.cursor; e.bra = e.cursor;
  const ex = e.find_among(t.A_11);
  if (ex !== 0) {
    e.ket = e.cursor;
    if (e.cursor >= e.limit) {
      const m = { 1:'ski', 2:'sky', 3:'idl', 4:'gentl', 5:'ugli', 6:'earli', 7:'onli', 8:'singl' };
      if (m[ex]) e.slice_from(m[ex]);
      return e.bytes();
    }
  }
  e.cursor = v1; if (!e.hop(3)) return e.bytes(); e.cursor = v1;
  let yFound = false;
  let v = e.cursor; e.bra = e.cursor; if (e.eq_s("'")) { e.ket = e.cursor; e.slice_del(); } e.cursor = v;
  v = e.cursor; e.bra = e.cursor; if (e.eq_s('y')) { e.ket = e.cursor; e.slice_from('Y'); yFound = true; } e.cursor = v;
  v = e.cursor;
  for (;;) {
    const v5 = e.cursor; let m = false;
    for (;;) {
      const v6 = e.cursor;
      if (e.in_g(t.G_v, 97, 121)) { e.bra = e.cursor; if (e.eq_s('y')) { e.ket = e.cursor; e.cursor = v6; m = true; break; } }
      e.cursor = v6; if (e.cursor >= e.limit) break; e.next_char();
    }
    if (!m) { e.cursor = v5; break; }
    e.slice_from('Y'); yFound = true;
  }
  e.cursor = v;
  let p1 = e.limit, p2 = e.limit, r1ok = false; v = e.cursor;
  if (e.find_among(t.A_0) !== 0) r1ok = true;
  else { e.cursor = v; if (e.go_out_g(t.G_v, 97, 121)) { e.next_char(); if (e.go_in_g(t.G_v, 97, 121)) { e.next_char(); r1ok = true; } } }
  if (r1ok) { p1 = e.cursor; if (e.go_out_g(t.G_v, 97, 121)) { e.next_char(); if (e.go_in_g(t.G_v, 97, 121)) { e.next_char(); p2 = e.cursor; } } }
  e.cursor = v; e.limit_backward = e.cursor; e.cursor = e.limit;
  let sv = e.limit - e.cursor;
  {
    const v10 = e.limit - e.cursor; e.ket = e.cursor;
    if (e.find_among_b(t.A_1) !== 0) { e.bra = e.cursor; e.slice_del(); } else e.cursor = e.limit - v10;
    e.ket = e.cursor; const av = e.find_among_b(t.A_2);
    if (av !== 0) {
      e.bra = e.cursor;
      if (av === 1) e.slice_from('ss');
      else if (av === 2) { const v11 = e.limit - e.cursor; if (e.hop_back(2)) e.slice_from('i'); else { e.cursor = e.limit - v11; e.slice_from('ie'); } }
      else if (av === 3 && e.cursor > e.limit_backward) { e.previous_char(); if (e.go_out_g_b(t.G_v, 97, 121)) { e.previous_char(); e.slice_del(); } }
    }
  }
  e.cursor = e.limit - sv;
  sv = e.limit - e.cursor;
  {
    e.ket = e.cursor; const av = e.find_among_b(t.A_5); e.bra = e.cursor;
    const v13 = e.limit - e.cursor; let del = false;
    if (av === 1) { if (p1 <= e.cursor) { const v15 = e.limit - e.cursor; if (!(e.find_among_b(t.A_3) !== 0 && e.cursor <= e.limit_backward)) { e.cursor = e.limit - v15; e.slice_from('ee'); } } }
    else if (av === 2) del = true;
    else if (av === 3) {
      const av4 = e.find_among_b(t.A_4);
      if (av4 === 0) del = true;
      else if (av4 === 1) { const v16 = e.limit - e.cursor; if (!e.out_g_b(t.G_v, 97, 121) || e.cursor > e.limit_backward) del = true; else { e.cursor = e.limit - v16; e.bra = e.cursor; e.slice_from('ie'); } }
      else if (av4 === 2 && e.cursor > e.limit_backward) del = true;
    }
    if (del) {
      e.cursor = e.limit - v13; const v17 = e.limit - e.cursor;
      if (e.go_out_g_b(t.G_v, 97, 121)) {
        e.previous_char(); e.cursor = e.limit - v17; e.slice_del();
        e.ket = e.cursor; e.bra = e.cursor; const v18 = e.limit - e.cursor;
        const av6 = e.find_among_b(t.A_6); let und = false;
        if (av6 === 1) e.slice_from('e');
        else if (av6 === 2) { const v19 = e.limit - e.cursor; if (!(e.in_g_b(t.G_aeo, 97, 111) && e.cursor <= e.limit_backward)) { e.cursor = e.limit - v19; und = true; } }
        else if (av6 === 3 && e.cursor === p1) { const v20 = e.limit - e.cursor; if (shortv()) { e.cursor = e.limit - v20; e.slice_from('e'); } }
        if (und) { e.cursor = e.limit - v18; e.ket = e.cursor; if (e.cursor > e.limit_backward) { e.previous_char(); e.bra = e.cursor; e.slice_del(); } }
      }
    }
  }
  e.cursor = e.limit - sv;
  sv = e.limit - e.cursor; e.ket = e.cursor;
  if (e.eq_s_b('y') || e.eq_s_b('Y')) { e.bra = e.cursor; if (e.out_g_b(t.G_v, 97, 121) && e.cursor > e.limit_backward) e.slice_from('i'); }
  e.cursor = e.limit - sv;
  sv = e.limit - e.cursor; e.ket = e.cursor;
  {
    const av = e.find_among_b(t.A_7);
    if (av !== 0 && p1 <= (e.bra = e.cursor)) {
      const m = {1:'tion',2:'ence',3:'ance',4:'able',5:'ent',6:'ize',7:'ate',8:'al',9:'ful',10:'ous',11:'ive',12:'ble',13:'og',15:'less'};
      if (m[av]) e.slice_from(m[av]);
      else if (av === 14 && e.eq_s_b('l')) e.slice_from('og');
      else if (av === 16 && e.in_g_b(t.G_valid_LI, 99, 116)) e.slice_del();
    }
  }
  e.cursor = e.limit - sv;
  sv = e.limit - e.cursor; e.ket = e.cursor;
  {
    const av = e.find_among_b(t.A_8);
    if (av !== 0 && p1 <= (e.bra = e.cursor)) {
      if (av === 1) e.slice_from('tion');
      else if (av === 2) e.slice_from('ate');
      else if (av === 3) e.slice_from('al');
      else if (av === 4) e.slice_from('ic');
      else if (av === 5) e.slice_del();
      else if (av === 6 && p2 <= e.cursor) e.slice_del();
    }
  }
  e.cursor = e.limit - sv;
  sv = e.limit - e.cursor; e.ket = e.cursor;
  {
    const av = e.find_among_b(t.A_9);
    if (av !== 0 && p2 <= (e.bra = e.cursor)) {
      if (av === 1) e.slice_del();
      else if (av === 2 && (e.eq_s_b('s') || e.eq_s_b('t'))) e.slice_del();
    }
  }
  e.cursor = e.limit - sv;
  sv = e.limit - e.cursor; e.ket = e.cursor;
  {
    const av = e.find_among_b(t.A_10);
    if (av !== 0) {
      e.bra = e.cursor;
      if (av === 1) {
        let ok = p2 <= e.cursor;
        if (!ok && p1 <= e.cursor) { const v26 = e.limit - e.cursor; if (!shortv()) { e.cursor = e.limit - v26; ok = true; } }
        if (ok) e.slice_del();
      } else if (av === 2 && p2 <= e.cursor && e.eq_s_b('l')) e.slice_del();
    }
  }
  e.cursor = e.limit - sv; e.cursor = e.limit_backward;
  if (yFound) {
    for (;;) {
      const v28 = e.cursor; let m = false;
      for (;;) { const v29 = e.cursor; e.bra = e.cursor; if (e.eq_s('Y')) { e.ket = e.cursor; e.cursor = v29; m = true; break; } e.cursor = v29; if (e.cursor >= e.limit) break; e.next_char(); }
      if (!m) { e.cursor = v28; break; }
      e.slice_from('y');
    }
  }
  return e.bytes();
}

function stemPt(word) {
  const e = new Env(word), t = T.portuguese;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_0); e.ket = e.cursor;
    if (av === 1) e.slice_from('a~');
    else if (av === 2) e.slice_from('o~');
    else { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  e.cursor = 0; const [pv, p1, p2] = romanceRegions(e, t.G_v, 250, false);
  e.limit_backward = 0; e.cursor = e.limit; let done12 = false;
  {
    e.ket = e.cursor; const av = e.find_among_b(t.A_5);
    if (av !== 0) {
      e.bra = e.cursor;
      if (av === 1 && p2 <= e.cursor) { e.slice_del(); done12 = true; }
      else if (av === 2 && p2 <= e.cursor) { e.slice_from('log'); done12 = true; }
      else if (av === 3 && p2 <= e.cursor) { e.slice_from('u'); done12 = true; }
      else if (av === 4 && p2 <= e.cursor) { e.slice_from('ente'); done12 = true; }
      else if (av === 5 && p1 <= e.cursor) {
        e.slice_del(); done12 = true; const v12 = e.limit - e.cursor; e.ket = e.cursor; const av2 = e.find_among_b(t.A_2);
        if (av2 !== 0 && p2 <= (e.bra = e.cursor)) { e.slice_del(); if (av2 === 1) { e.ket = e.cursor; if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) e.slice_del(); else e.cursor = e.limit - v12; } } else e.cursor = e.limit - v12;
      } else if (av === 6 && p2 <= e.cursor) { e.slice_del(); done12 = true; const v13 = e.limit - e.cursor; e.ket = e.cursor; if (e.find_among_b(t.A_3) !== 0 && p2 <= (e.bra = e.cursor)) e.slice_del(); else e.cursor = e.limit - v13; }
      else if (av === 7 && p2 <= e.cursor) { e.slice_del(); done12 = true; const v14 = e.limit - e.cursor; e.ket = e.cursor; if (e.find_among_b(t.A_4) !== 0 && p2 <= (e.bra = e.cursor)) e.slice_del(); else e.cursor = e.limit - v14; }
      else if (av === 8 && p2 <= e.cursor) { e.slice_del(); done12 = true; const v15 = e.limit - e.cursor; e.ket = e.cursor; if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) e.slice_del(); else e.cursor = e.limit - v15; }
      else if (av === 9 && pv <= e.cursor && e.eq_s_b('e')) { e.slice_from('ir'); done12 = true; }
    }
  }
  if (!done12) { e.cursor = e.limit; if (e.cursor >= pv) { e.limit_backward = pv; e.ket = e.cursor; if (e.find_among_b(t.A_6) !== 0) { e.bra = e.cursor; e.slice_del(); done12 = true; } e.limit_backward = 0; } }
  e.cursor = e.limit;
  if (done12) { e.ket = e.cursor; if (e.eq_s_b('i')) { e.bra = e.cursor; const v18 = e.limit - e.cursor; if (e.eq_s_b('c')) { e.cursor = e.limit - v18; if (pv <= e.cursor) e.slice_del(); } } }
  else { e.ket = e.cursor; if (e.find_among_b(t.A_7) !== 0) { e.bra = e.cursor; if (pv <= e.cursor) e.slice_del(); } }
  e.cursor = e.limit; e.ket = e.cursor;
  const av8 = e.find_among_b(t.A_8);
  if (av8 === 1 && pv <= (e.bra = e.cursor)) {
    e.slice_del(); e.ket = e.cursor; const v20 = e.limit - e.cursor; let ok = false;
    if (e.eq_s_b('u')) { e.bra = e.cursor; const v21 = e.limit - e.cursor; if (e.eq_s_b('g')) { e.cursor = e.limit - v21; ok = true; } }
    if (!ok) { e.cursor = e.limit - v20; if (e.eq_s_b('i')) { e.bra = e.cursor; const v22 = e.limit - e.cursor; if (e.eq_s_b('c')) { e.cursor = e.limit - v22; ok = true; } } }
    if (ok && pv <= e.cursor) e.slice_del();
  } else if (av8 === 2) { e.bra = e.cursor; e.slice_from('c'); }
  e.cursor = 0;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_1); e.ket = e.cursor;
    if (av === 1) e.slice_from('ã'); else if (av === 2) e.slice_from('õ');
    else { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  return e.bytes();
}

function stemEs(word) {
  const e = new Env(word), t = T.spanish;
  const [pv, p1, p2] = romanceRegions(e, t.G_v, 252, false);
  e.limit_backward = 0; e.cursor = e.limit;
  {
    e.ket = e.cursor;
    if (e.find_among_b(t.A_1) !== 0) {
      e.bra = e.cursor; const av = e.find_among_b(t.A_2);
      if (av !== 0 && pv <= e.cursor) {
        const m = {1:'iendo',2:'ando',3:'ar',4:'er',5:'ir'};
        if (m[av]) { e.bra = e.cursor; e.slice_from(m[av]); }
        else if (av === 6) e.slice_del();
        else if (av === 7 && e.eq_s_b('u')) e.slice_del();
      }
    }
  }
  e.cursor = e.limit; let done = false;
  {
    e.ket = e.cursor; const av = e.find_among_b(t.A_6);
    if (av !== 0) {
      e.bra = e.cursor;
      if (av === 1 && p2 <= e.cursor) { e.slice_del(); done = true; }
      else if (av === 2 && p2 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; if (e.eq_s_b('ic') && p2 <= (e.bra = e.cursor)) e.slice_del(); }
      else if (av === 3 && p2 <= e.cursor) { e.slice_from('log'); done = true; }
      else if (av === 4 && p2 <= e.cursor) { e.slice_from('u'); done = true; }
      else if (av === 5 && p2 <= e.cursor) { e.slice_from('ente'); done = true; }
      else if (av === 6 && p1 <= e.cursor) {
        e.slice_del(); done = true; e.ket = e.cursor; const av3 = e.find_among_b(t.A_3);
        if (av3 !== 0 && p2 <= (e.bra = e.cursor)) { e.slice_del(); if (av3 === 1) { e.ket = e.cursor; if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) e.slice_del(); } }
      } else if (av === 7 && p2 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; if (e.find_among_b(t.A_4) !== 0 && p2 <= (e.bra = e.cursor)) e.slice_del(); }
      else if (av === 8 && p2 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; if (e.find_among_b(t.A_5) !== 0 && p2 <= (e.bra = e.cursor)) e.slice_del(); }
      else if (av === 9 && p2 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) e.slice_del(); }
    }
  }
  if (!done) { e.cursor = e.limit; if (e.cursor >= pv) { e.limit_backward = pv; e.ket = e.cursor; const hit = e.find_among_b(t.A_7) !== 0; e.bra = e.cursor; e.limit_backward = 0; if (hit && e.eq_s_b('u')) { e.slice_del(); done = true; } } }
  if (!done) {
    e.cursor = e.limit;
    if (e.cursor >= pv) {
      e.limit_backward = pv; e.ket = e.cursor; const av = e.find_among_b(t.A_8); e.bra = e.cursor; e.limit_backward = 0;
      if (av === 1) { const v16 = e.limit - e.cursor; if (e.eq_s_b('u')) { const v17 = e.limit - e.cursor; if (e.eq_s_b('g')) e.cursor = e.limit - v17; else e.cursor = e.limit - v16; } else e.cursor = e.limit - v16; e.bra = e.cursor; e.slice_del(); }
      else if (av === 2) e.slice_del();
    }
  }
  e.cursor = e.limit; e.ket = e.cursor;
  const av9 = e.find_among_b(t.A_9);
  if (av9 === 1 && pv <= (e.bra = e.cursor)) e.slice_del();
  else if (av9 === 2 && pv <= (e.bra = e.cursor)) { e.slice_del(); e.ket = e.cursor; if (e.eq_s_b('u')) { e.bra = e.cursor; const v20 = e.limit - e.cursor; if (e.eq_s_b('g')) { e.cursor = e.limit - v20; if (pv <= e.cursor) e.slice_del(); } } }
  e.cursor = 0;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_0); e.ket = e.cursor;
    const m = {1:'a',2:'e',3:'i',4:'o',5:'u'};
    if (m[av]) e.slice_from(m[av]); else { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  return e.bytes();
}

function stemFr(word) {
  const e = new Env(word), t = T.french;
  e.bra = 0; if ((e.in_g(t.G_elision_char, 99, 122) || e.eq_s('qu')) && e.eq_s("'")) { e.ket = e.cursor; if (e.cursor < e.limit) e.slice_del(); }
  e.cursor = 0;
  for (;;) {
    const v3 = e.cursor; let m = false;
    for (;;) {
      const v4 = e.cursor; let ok = false;
      if (e.in_g(t.G_v, 97, 251)) {
        e.bra = e.cursor; const v6 = e.cursor;
        if (e.eq_s('u') && ((e.ket = e.cursor), e.in_g(t.G_v, 97, 251))) { e.slice_from('U'); ok = true; }
        if (!ok) { e.cursor = v6; if (e.eq_s('i') && ((e.ket = e.cursor), e.in_g(t.G_v, 97, 251))) { e.slice_from('I'); ok = true; } }
        if (!ok) { e.cursor = v6; if (e.eq_s('y')) { e.ket = e.cursor; e.slice_from('Y'); ok = true; } }
      }
      if (!ok) { e.cursor = v4; e.bra = e.cursor; if (e.eq_s('ë')) { e.ket = e.cursor; e.slice_from('He'); ok = true; } }
      if (!ok) { e.cursor = v4; e.bra = e.cursor; if (e.eq_s('ï')) { e.ket = e.cursor; e.slice_from('Hi'); ok = true; } }
      if (!ok) { e.cursor = v4; e.bra = e.cursor; if (e.eq_s('y') && ((e.ket = e.cursor), e.in_g(t.G_v, 97, 251))) { e.slice_from('Y'); ok = true; } }
      if (!ok) { e.cursor = v4; if (e.eq_s('q')) { e.bra = e.cursor; if (e.eq_s('u')) { e.ket = e.cursor; e.slice_from('U'); ok = true; } } }
      if (ok) { e.cursor = v4; m = true; break; }
      e.cursor = v4; if (e.cursor >= e.limit) break; e.next_char();
    }
    if (!m) { e.cursor = v3; break; }
  }
  e.cursor = 0; let pv = e.limit, p1 = e.limit, p2 = e.limit;
  {
    let found = false;
    if (e.in_g(t.G_v, 97, 251) && e.in_g(t.G_v, 97, 251) && e.cursor < e.limit) { e.next_char(); found = true; }
    if (!found) { e.cursor = 0; const av = e.find_among(t.A_0); if (av !== 0 && (av !== 1 || e.in_g(t.G_v, 97, 251))) found = true; }
    if (!found) { e.cursor = 0; if (e.cursor < e.limit) { e.next_char(); if (e.go_out_g(t.G_v, 97, 251)) { e.next_char(); found = true; } } }
    if (found) pv = e.cursor;
    e.cursor = 0;
    if (e.go_out_g(t.G_v, 97, 251)) { e.next_char(); if (e.go_in_g(t.G_v, 97, 251)) { e.next_char(); p1 = e.cursor; if (e.go_out_g(t.G_v, 97, 251)) { e.next_char(); if (e.go_in_g(t.G_v, 97, 251)) { e.next_char(); p2 = e.cursor; } } } }
    e.cursor = 0;
  }
  e.limit_backward = 0; e.cursor = e.limit; let done12 = false;
  {
    e.ket = e.cursor; const av = e.find_among_b(t.A_4);
    if (av !== 0) {
      e.bra = e.cursor;
      if (av === 1 && p2 <= e.cursor) { e.slice_del(); done12 = true; }
      else if (av === 2 && p2 <= e.cursor) { e.slice_del(); done12 = true; e.ket = e.cursor; if (e.eq_s_b('ic')) { e.bra = e.cursor; if (p2 <= e.cursor) e.slice_del(); else e.slice_from('iqU'); } }
      else if (av === 3 && p2 <= e.cursor) { e.slice_from('log'); done12 = true; }
      else if (av === 4 && p2 <= e.cursor) { e.slice_from('u'); done12 = true; }
      else if (av === 5 && p2 <= e.cursor) { e.slice_from('ent'); done12 = true; }
      else if (av === 6 && pv <= e.cursor) {
        e.slice_del(); done12 = true; e.ket = e.cursor; const av2 = e.find_among_b(t.A_2);
        if (av2 !== 0) {
          e.bra = e.cursor;
          if (av2 === 1 && p2 <= e.cursor) { e.slice_del(); e.ket = e.cursor; if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) e.slice_del(); }
          else if (av2 === 2) { if (p2 <= e.cursor) e.slice_del(); else if (p1 <= e.cursor) e.slice_from('eux'); }
          else if (av2 === 3 && p2 <= e.cursor) e.slice_del();
          else if (av2 === 4 && pv <= e.cursor) e.slice_from('i');
        }
      } else if (av === 7 && p2 <= e.cursor) {
        e.slice_del(); done12 = true; e.ket = e.cursor; const av3 = e.find_among_b(t.A_3);
        if (av3 !== 0) {
          e.bra = e.cursor;
          if (av3 === 1) { if (p2 <= e.cursor) e.slice_del(); else e.slice_from('abl'); }
          else if (av3 === 2) { if (p2 <= e.cursor) e.slice_del(); else e.slice_from('iqU'); }
          else if (av3 === 3 && p2 <= e.cursor) e.slice_del();
        }
      } else if (av === 8 && p2 <= e.cursor) {
        e.slice_del(); done12 = true; e.ket = e.cursor;
        if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) { e.slice_del(); e.ket = e.cursor; if (e.eq_s_b('ic')) { e.bra = e.cursor; if (p2 <= e.cursor) e.slice_del(); else e.slice_from('iqU'); } }
      } else if (av === 9) { e.slice_from('eau'); done12 = true; }
      else if (av === 10 && p1 <= e.cursor) { e.slice_from('al'); done12 = true; }
      else if (av === 11 && e.in_g_b(t.G_oux_ending, 98, 112)) { e.slice_from('ou'); done12 = true; }
      else if (av === 12) { if (p2 <= e.cursor) { e.slice_del(); done12 = true; } else if (p1 <= e.cursor) { e.slice_from('eux'); done12 = true; } }
      else if (av === 13 && p1 <= e.cursor && e.out_g_b(t.G_v, 97, 251)) { e.slice_del(); done12 = true; }
      else if (av === 14 && pv <= e.cursor) e.slice_from('ant');
      else if (av === 15 && pv <= e.cursor) e.slice_from('ent');
      else if (av === 16) { const v24 = e.limit - e.cursor; if (e.in_g_b(t.G_v, 97, 251) && pv <= e.cursor) { e.cursor = e.limit - v24; e.slice_del(); } }
    }
  }
  if (!done12) { e.cursor = e.limit; if (e.cursor >= pv) { e.limit_backward = pv; e.ket = e.cursor; if (e.find_among_b(t.A_5) !== 0) { e.bra = e.cursor; if (!e.eq_s_b('H') && e.out_g_b(t.G_v, 97, 251)) { e.slice_del(); done12 = true; } } e.limit_backward = 0; } }
  if (!done12) {
    e.cursor = e.limit;
    if (e.cursor >= pv) {
      e.limit_backward = pv; e.ket = e.cursor; const av = e.find_among_b(t.A_7); e.bra = e.cursor; e.limit_backward = 0;
      if (av === 1 && p2 <= e.cursor) { e.slice_del(); done12 = true; }
      else if (av === 2) { e.slice_del(); done12 = true; }
      else if (av === 3) { const v27 = e.limit - e.cursor; if (e.eq_s_b('e') && pv <= e.cursor) e.bra = e.cursor; else e.cursor = e.limit - v27; e.slice_del(); done12 = true; }
      else if (av === 4) {
        const v28 = e.limit - e.cursor; const av6 = e.find_among_b(t.A_6); let rej = false;
        if (av6 !== 0) { if (av6 === 1) { if (e.cursor > e.limit_backward) { e.previous_char(); if (e.cursor <= e.limit_backward) rej = true; } } else rej = true; }
        if (!rej) { e.cursor = e.limit - v28; e.slice_del(); done12 = true; }
      }
    }
  }
  e.cursor = e.limit;
  if (done12) { e.ket = e.cursor; if (e.eq_s_b('Y')) { e.bra = e.cursor; e.slice_from('i'); } else { e.cursor = e.limit; if (e.eq_s_b('ç')) { e.bra = e.cursor; e.slice_from('c'); } } }
  else {
    e.ket = e.cursor;
    if (e.eq_s_b('s')) { e.bra = e.cursor; const v32 = e.limit - e.cursor; if (e.eq_s_b('Hi') || e.out_g_b(t.G_keep_with_s, 97, 232)) { e.cursor = e.limit - v32; e.slice_del(); } else e.cursor = e.limit; }
    if (e.cursor >= pv) {
      e.limit_backward = pv; e.ket = e.cursor; const av = e.find_among_b(t.A_8);
      if (av !== 0) { e.bra = e.cursor; if (av === 1 && p2 <= e.cursor && (e.eq_s_b('s') || e.eq_s_b('t'))) e.slice_del(); else if (av === 2) e.slice_from('i'); else if (av === 3) e.slice_del(); }
      e.limit_backward = 0;
    }
  }
  e.cursor = e.limit; if (e.find_among_b(t.A_9) !== 0) { e.cursor = e.limit; e.ket = e.cursor; if (e.cursor > 0) { e.previous_char(); e.bra = e.cursor; e.slice_del(); } }
  e.cursor = e.limit; let cnt = 1; while (e.out_g_b(t.G_v, 97, 251)) cnt--;
  if (cnt <= 0) { e.ket = e.cursor; if (e.eq_s_b('é') || e.eq_s_b('è')) { e.bra = e.cursor; e.slice_from('e'); } }
  e.cursor = 0;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_1); e.ket = e.cursor;
    const m = {1:'i',2:'u',3:'y',4:'ë',5:'ï'};
    if (m[av]) e.slice_from(m[av]); else if (av === 6) e.slice_del();
    else { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  return e.bytes();
}

function stemDe(word) {
  const e = new Env(word), t = T.german;
  for (;;) {
    const v3 = e.cursor; let m = false;
    for (;;) {
      const v4 = e.cursor;
      if (e.in_g(t.G_v, 97, 252)) {
        e.bra = e.cursor; const v5 = e.cursor;
        if (e.eq_s('u') && ((e.ket = e.cursor), e.in_g(t.G_v, 97, 252))) { e.slice_from('U'); e.cursor = v4; m = true; break; }
        e.cursor = v5;
        if (e.eq_s('y') && ((e.ket = e.cursor), e.in_g(t.G_v, 97, 252))) { e.slice_from('Y'); e.cursor = v4; m = true; break; }
      }
      e.cursor = v4; if (e.cursor >= e.limit) break; e.next_char();
    }
    if (!m) { e.cursor = v3; break; }
  }
  e.cursor = 0;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_0); e.ket = e.cursor;
    const m = {1:'ss',2:'ä',3:'ö',4:'ü'};
    if (m[av]) e.slice_from(m[av]); else if (av === 5) { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  e.cursor = 0; let p1 = e.limit, p2 = e.limit;
  if (e.hop(3)) {
    const ix = e.cursor; e.cursor = 0;
    if (e.go_out_g(t.G_v, 97, 252)) { e.next_char(); if (e.go_in_g(t.G_v, 97, 252)) { e.next_char(); p1 = e.cursor < ix ? ix : e.cursor; if (e.go_out_g(t.G_v, 97, 252)) { e.next_char(); if (e.go_in_g(t.G_v, 97, 252)) { e.next_char(); p2 = e.cursor; } } } }
  }
  e.limit_backward = 0; e.cursor = e.limit;
  e.ket = e.cursor;
  { const av = e.find_among_b(t.A_2); if (av !== 0 && p1 <= (e.bra = e.cursor)) { if (av === 1 && !e.eq_s_b('syst')) e.slice_del(); else if (av === 2) e.slice_del(); else if (av === 3) { e.slice_del(); e.ket = e.cursor; if (e.eq_s_b('s')) { e.bra = e.cursor; if (e.eq_s_b('nis')) e.slice_del(); } } else if (av === 4 && e.in_g_b(t.G_s_ending, 98, 116)) e.slice_del(); else if (av === 5) e.slice_from('l'); } }
  e.cursor = e.limit; e.ket = e.cursor;
  { const av = e.find_among_b(t.A_4); if (av !== 0 && p1 <= (e.bra = e.cursor)) { if (av === 1) e.slice_del(); else if (av === 2 && e.in_g_b(t.G_st_ending, 98, 116) && e.hop_back(3)) e.slice_del(); else if (av === 3) { const v12 = e.limit - e.cursor; if (e.in_g_b(t.G_et_ending, 85, 228)) { e.cursor = e.limit - v12; if (e.find_among_b(t.A_3) === 0) { e.cursor = e.limit - v12; e.slice_del(); } } } } }
  e.cursor = e.limit; e.ket = e.cursor;
  { const av = e.find_among_b(t.A_6); if (av !== 0 && p2 <= (e.bra = e.cursor)) { if (av === 1) { e.slice_del(); e.ket = e.cursor; if (e.eq_s_b('ig')) { e.bra = e.cursor; if (!e.eq_s_b('e') && p2 <= e.cursor) e.slice_del(); } } else if (av === 2 && !e.eq_s_b('e')) e.slice_del(); else if (av === 3) { e.slice_del(); e.ket = e.cursor; if ((e.eq_s_b('er') || e.eq_s_b('en')) && p1 <= (e.bra = e.cursor)) e.slice_del(); } else if (av === 4) { e.slice_del(); e.ket = e.cursor; if (e.find_among_b(t.A_5) !== 0 && p2 <= (e.bra = e.cursor)) e.slice_del(); } } }
  e.cursor = e.limit; e.ket = e.cursor;
  if (e.find_among_b(t.A_7) !== 0) { e.bra = e.cursor; if (e.cursor > 0) { e.previous_char(); if (e.cursor > 0) e.slice_del(); } }
  e.cursor = 0;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_1); e.ket = e.cursor;
    const m = {1:'y',2:'u',3:'a',4:'o'};
    if (m[av]) e.slice_from(m[av]); else { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  return e.bytes();
}

function stemIt(word) {
  const e = new Env(word), t = T.italian;
  e.bra = 0; if (e.find_among(t.A_0) !== 0) { e.ket = e.cursor; if (e.cursor < e.limit) e.slice_del(); }
  e.cursor = 0;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_1); e.ket = e.cursor;
    const m = {1:'à',2:'è',3:'ì',4:'ò',5:'ù',6:'qU'};
    if (m[av]) e.slice_from(m[av]); else { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  e.cursor = 0;
  for (;;) {
    const v5 = e.cursor; let m = false;
    for (;;) {
      const v6 = e.cursor;
      if (e.in_g(t.G_v, 97, 249)) {
        e.bra = e.cursor; const v7 = e.cursor;
        if (e.eq_s('u') && ((e.ket = e.cursor), e.in_g(t.G_v, 97, 249))) { e.slice_from('U'); e.cursor = v6; m = true; break; }
        e.cursor = v7;
        if (e.eq_s('i') && ((e.ket = e.cursor), e.in_g(t.G_v, 97, 249))) { e.slice_from('I'); e.cursor = v6; m = true; break; }
      }
      e.cursor = v6; if (e.cursor >= e.limit) break; e.next_char();
    }
    if (!m) { e.cursor = v5; break; }
  }
  e.cursor = 0; const [pv, p1, p2] = romanceRegions(e, t.G_v, 249, true);
  e.limit_backward = 0; e.cursor = e.limit;
  e.ket = e.cursor;
  if (e.find_among_b(t.A_3) !== 0) { e.bra = e.cursor; const av = e.find_among_b(t.A_4); if (av !== 0 && pv <= e.cursor) { if (av === 1) e.slice_del(); else if (av === 2) e.slice_from('e'); } }
  e.cursor = e.limit; let done = false; e.ket = e.cursor;
  {
    const av = e.find_among_b(t.A_7);
    if (av !== 0) {
      e.bra = e.cursor;
      if (av === 1 && p2 <= e.cursor) { e.slice_del(); done = true; }
      else if (av === 2 && p2 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; if (e.eq_s_b('ic') && p2 <= (e.bra = e.cursor)) e.slice_del(); }
      else if (av === 3 && p2 <= e.cursor) { e.slice_from('log'); done = true; }
      else if (av === 4 && p2 <= e.cursor) { e.slice_from('u'); done = true; }
      else if (av === 5 && p2 <= e.cursor) { e.slice_from('ente'); done = true; }
      else if (av === 6 && pv <= e.cursor) { e.slice_del(); done = true; }
      else if (av === 7 && p1 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; const av5 = e.find_among_b(t.A_5); if (av5 !== 0 && p2 <= (e.bra = e.cursor)) { e.slice_del(); if (av5 === 1) { e.ket = e.cursor; if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) e.slice_del(); } } }
      else if (av === 8 && p2 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; if (e.find_among_b(t.A_6) !== 0 && p2 <= (e.bra = e.cursor)) e.slice_del(); }
      else if (av === 9 && p2 <= e.cursor) { e.slice_del(); done = true; e.ket = e.cursor; if (e.eq_s_b('at') && p2 <= (e.bra = e.cursor)) { e.slice_del(); e.ket = e.cursor; if (e.eq_s_b('ic') && p2 <= (e.bra = e.cursor)) e.slice_del(); } }
    }
  }
  if (!done) { e.cursor = e.limit; if (e.cursor >= pv) { e.limit_backward = pv; e.ket = e.cursor; if (e.find_among_b(t.A_8) !== 0) { e.bra = e.cursor; e.slice_del(); } e.limit_backward = 0; } }
  e.cursor = e.limit; e.ket = e.cursor;
  if (e.in_g_b(t.G_AEIO, 97, 242) && pv <= (e.bra = e.cursor)) { e.slice_del(); e.ket = e.cursor; if (e.eq_s_b('i') && pv <= (e.bra = e.cursor)) e.slice_del(); }
  e.cursor = e.limit; e.ket = e.cursor;
  if (e.eq_s_b('h')) { e.bra = e.cursor; if (e.in_g_b(t.G_CG, 99, 103) && pv <= e.cursor) e.slice_del(); }
  e.cursor = 0;
  for (;;) {
    const v = e.cursor; e.bra = e.cursor; const av = e.find_among(t.A_2); e.ket = e.cursor;
    if (av === 1) e.slice_from('i'); else if (av === 2) e.slice_from('u');
    else { if (e.cursor >= e.limit) { e.cursor = v; break; } e.next_char(); }
  }
  return e.bytes();
}

const ORACLE = [stemEn, stemPt, stemEs, stemFr, stemDe, stemIt];

// ---------------------------------------------------------------------------
// Fixture Assembly ("SNW1") + Exact FNV-1a 64-bit Oracle Checksum
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h, b) {
  let acc = h;
  for (let i = 0; i < b.length; i++) {
    acc = ((acc ^ BigInt(b[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

const rng = mulberry32(0x534e5731);
const pools = [
  buildEnglishPool(),
  buildPortuguesePool(),
  buildSpanishPool(),
  buildFrenchPool(),
  buildGermanPool(),
  buildItalianPool(),
];

const records = [];
for (const { id, count } of TARGETS) {
  const pool = pools[id];
  // Guarantee every curated head entry appears at least once, then sample deterministically
  for (let i = 0; i < count; i++) {
    const word = i < Math.min(pool.length, 120)
      ? pool[i]
      : pool[rng() % pool.length];
    records.push([id, word]);
  }
}

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

const chunks = [];
let totalWordBytes = 0;
let totalStemBytes = 0n;
let h = FNV_OFFSET;

for (const [langId, word] of records) {
  const wb = enc.encode(word);
  if (wb.length > 255) throw new Error(`word too long: ${word}`);
  totalWordBytes += wb.length;
  chunks.push(Uint8Array.of(langId, wb.length), wb);

  const sb = ORACLE[langId](word);
  totalStemBytes += BigInt(sb.length);
  h = mix(h, BigInt(langId));
  h = mix(h, BigInt(sb.length));
  h = foldBytes(h, sb);
}

h = mix(h, BigInt(records.length));
h = mix(h, totalStemBytes);
if (h === REJECTED) h ^= 1n;

const header = new Uint8Array(16);
const dv = new DataView(header.buffer);
header.set([0x53, 0x4e, 0x57, 0x31], 0); // "SNW1"
dv.setUint32(4, records.length, true);
dv.setUint32(8, totalWordBytes, true);
dv.setUint32(12, 0, true);

const totalSize = 16 + chunks.reduce((a, b) => a + b.length, 0);
const out = new Uint8Array(totalSize);
out.set(header, 0);
let off = 16;
for (const c of chunks) {
  out.set(c, off);
  off += c.length;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');

console.log(`Wrote ${OUT_PATH}`);
console.log(`  bytes:            ${out.length} (${(out.length / 1024).toFixed(2)} KiB)`);
console.log(`  records:          ${records.length}`);
console.log(`  total_word_bytes: ${totalWordBytes}`);
console.log(`  total_stem_bytes: ${totalStemBytes}`);
console.log(`  distinct_pool:    ${pools.map((p, i) => `${TARGETS[i].code}=${p.length}`).join(' ')}`);
console.log(`  sha256:           ${sha256}`);
console.log(`  fnv1a_hex:        0x${h.toString(16).padStart(16, '0')}`);
console.log(`  fnv1a_dec:        ${h.toString(10)}`);
