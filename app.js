/* ============================================================================
 * 4D TOTO AI — app logic (ES module)
 *
 * Everything that turns a written entry into numbers runs on this device: the
 * symbol lexicon, the digit extraction, the 4D/TOTO cipher and the local
 * reading. The only network calls go to the AI endpoint you configure yourself,
 * and only when you ask for an AI reading or test the connection.
 *
 * State lives under one localStorage key (aikit.4dtoto, kept for compatibility
 * with the original single-file app). UI text goes through t() from i18n.js.
 * ========================================================================== */
import { t, applyStaticI18n } from './i18n.js';

'use strict';

/** BCP-47 tags used for money/date formatting on the four localized pages. */
const DATE_LOCALES = { en: 'en-SG', zh: 'zh-CN', ms: 'ms-MY', ta: 'ta-IN' };
const UI_LANG = (document.documentElement.lang || 'en').slice(0, 2).toLowerCase();
const DATE_LOCALE = DATE_LOCALES[UI_LANG] || 'en-SG';

/* Translate the static markup before the app reads or writes any of it. */
applyStaticI18n();

/** localStorage key; unchanged from the original single-file app. */
const LS_KEY = 'aikit.4dtoto';
/** @returns {Element|null} first element matching selector within root (or document). */
const $ = (sel, root) => (root || document).querySelector(sel);
/** @returns {Element[]} all elements matching selector within root (or document). */
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
/** Escape text before it is interpolated into an innerHTML template. */
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Zero-pad a number to two digits (or len) for 4D/TOTO display. */
const pad = (n, len) => String(n).padStart(len || 2, '0');
/** Parse a number out of free text; invalid input becomes 0. */
const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };

/**
 * Format an amount as SGD with two decimals; a Unicode minus keeps negatives tidy.
 */
function money(n) {
  n = Number(n) || 0;
  const neg = n < 0;
  return (neg ? '\u2212' : '') + '$' + Math.abs(n).toLocaleString(DATE_LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
/**
 * Return today's date in YYYY-MM-DD form for the ledger date field.
 */
function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
/**
 * Convert a Date into the YYYY-MM-DD form used throughout the archive.
 */
function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
/**
 * Format a stored ISO date for display; pass through anything unparseable.
 */
function fmtDate(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return value ? String(value) : t('common.undated');
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
}
/**
 * Lowercase a sentence's first character when a symbol name is spliced into prose.
 */
function lc(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : ''; }
/**
 * Show a transient status message in #toastHost and fade it out.
 */
function toast(msg) {
  const host = $('#toastHost');
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 2200);
  setTimeout(() => el.remove(), 2600);
}

/* -------------------------------------------------------------------------- *
 * State
 * -------------------------------------------------------------------------- */
const DEFAULT_CFG = { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini', temperature: 0.8 };
const DEFAULT_STATE = {
  theme: 'light', cfg: Object.assign({}, DEFAULT_CFG), entry: '',
  reading: null, ai: { status: 'idle', text: '', err: '' },
  hist: { four: [], toto: [], sample: false }, tickets: [], pane: 'archive'
};

/**
 * Read and sanitize localStorage state; malformed fields fall back to defaults.
 */
function loadState() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { d = null; }
  const out = Object.assign({}, DEFAULT_STATE, d || {});
  out.cfg = Object.assign({}, DEFAULT_CFG, (d && d.cfg) || {});
  out.hist = { four: [], toto: [], sample: false };
  if (d && d.hist) {
    out.hist.four = Array.isArray(d.hist.four) ? d.hist.four : [];
    out.hist.toto = Array.isArray(d.hist.toto) ? d.hist.toto : [];
    out.hist.sample = !!d.hist.sample;
  }
  out.tickets = Array.isArray(d && d.tickets) ? d.tickets : [];
  out.reading = (d && d.reading && Array.isArray(d.reading.four)) ? d.reading : null;
  out.ai = (d && d.ai && d.ai.text) ? { status: 'done', text: String(d.ai.text), err: '' } : { status: 'idle', text: '', err: '' };
  out.entry = typeof out.entry === 'string' ? out.entry : '';
  out.pane = out.pane === 'ledger' ? 'ledger' : 'archive';
  out.theme = out.theme === 'dark' ? 'dark' : 'light';
  return out;
}
const S = loadState();
let saveTimer = 0;
/**
 * Persist the portable subset of state (errors and transient flags are excluded).
 */
function save() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      theme: S.theme, cfg: S.cfg, entry: S.entry, reading: S.reading,
      ai: { status: S.ai.status, text: S.ai.text }, hist: S.hist, tickets: S.tickets, pane: S.pane
    }));
  } catch (e) { toast(t('error.storageFull')); }
}
/**
 * Debounce saves while the user is typing an entry.
 */
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); }

/* -------------------------------------------------------------------------- *
 * The lexicon. Two-digit codes are this app’s cipher — stable, not official.
 * -------------------------------------------------------------------------- */
/* The private cipher: 78 signs with stable two-digit codes. The keyword
 * arrays (k) drive matching on English text; w/t/m are shown in the UI.
 * They stay in English in every locale because changing them would change
 * the generated numbers. */
const LEX = [
  { w: 'Snake', c: '04', t: 'creature', k: ['snake', 'serpent', 'cobra', 'python'], m: 'Skin-shedding and quiet danger in one sign — a change arriving before you feel ready for it.' },
  { w: 'Cat', c: '17', t: 'creature', k: ['cat', 'kitten', 'feline'], m: 'A watcher. Independence, luck that comes and goes, and something you are not being told.' },
  { w: 'Dog', c: '12', t: 'creature', k: ['dog', 'puppy', 'hound'], m: 'Loyalty and warning. A friend’s instinct, or your own, is trying to be heard.' },
  { w: 'Bird', c: '29', t: 'creature', k: ['bird', 'sparrow', 'crow', 'pigeon', 'eagle'], m: 'News travelling. A message on its way, often from further off than you think.' },
  { w: 'Fish', c: '38', t: 'creature', k: ['fish', 'carp', 'koi'], m: 'Abundance just under the surface — money, or feeling, that still has to be caught.' },
  { w: 'Spider', c: '46', t: 'creature', k: ['spider', 'web'], m: 'Patience and a web already spun. Look at who is waiting, and for what.' },
  { w: 'Dragon', c: '08', t: 'creature', k: ['dragon'], m: 'Old power and inherited luck. Something larger than your own effort is involved.' },
  { w: 'Tiger', c: '33', t: 'creature', k: ['tiger'], m: 'Raw courage. A confrontation you would rather avoid and will probably handle.' },
  { w: 'Horse', c: '27', t: 'creature', k: ['horse', 'pony'], m: 'Momentum. A journey, a promotion, a push forward that has already begun.' },
  { w: 'Elephant', c: '55', t: 'creature', k: ['elephant'], m: 'Memory and weight. An old obligation asking to be set down.' },
  { w: 'Rat', c: '21', t: 'creature', k: ['rat', 'mouse'], m: 'Small opportunism. A detail everyone else overlooked is quietly yours.' },
  { w: 'Butterfly', c: '41', t: 'creature', k: ['butterfly', 'moth'], m: 'A short, bright transformation — a visit, a change of heart, a season turning.' },
  { w: 'Monkey', c: '19', t: 'creature', k: ['monkey', 'ape'], m: 'Cleverness and mischief. A plan with a joke hidden inside it.' },
  { w: 'Crocodile', c: '72', t: 'creature', k: ['crocodile', 'alligator'], m: 'Still water with teeth. Patience that is not friendly.' },
  { w: 'Bee', c: '36', t: 'creature', k: ['bee', 'wasp', 'hornet'], m: 'Industry and a shared hive. Money or satisfaction earned in company.' },
  { w: 'Ant', c: '58', t: 'creature', k: ['ant', 'insect'], m: 'Repetition that pays. Small, boring effort compounding into something.' },
  { w: 'Owl', c: '02', t: 'creature', k: ['owl'], m: 'Night wisdom. A truth best learned quietly and kept for a while.' },

  { w: 'Water', c: '61', t: 'nature', k: ['water', 'flood', 'puddle'], m: 'Feeling, money, and the direction things actually flow when you stop pushing.' },
  { w: 'Rain', c: '26', t: 'nature', k: ['rain', 'storm', 'drizzle'], m: 'Release and blessing — a wash that clears a season.' },
  { w: 'Sea', c: '07', t: 'nature', k: ['sea', 'ocean', 'beach'], m: 'The big unknown; whatever you cannot see the bottom of.' },
  { w: 'River', c: '44', t: 'nature', k: ['river', 'canal', 'stream'], m: 'Passage. A run of ordinary days carrying you somewhere.' },
  { w: 'Fire', c: '88', t: 'nature', k: ['fire', 'flame', 'burning', 'burnt'], m: 'Heat, appetite, transformation by burning something away.' },
  { w: 'Tree', c: '11', t: 'nature', k: ['tree', 'branch', 'forest'], m: 'Family line and slow growth. Roots you did not plant yourself.' },
  { w: 'Flower', c: '39', t: 'nature', k: ['flower', 'rose', 'orchid', 'bloom'], m: 'Affection arriving; a compliment worth accepting properly.' },
  { w: 'Mountain', c: '74', t: 'nature', k: ['mountain', 'hill', 'cliff'], m: 'An obstacle that will not move — go around it, not through it.' },
  { w: 'Moon', c: '15', t: 'nature', k: ['moon', 'moonlight', 'moonlit'], m: 'Reflection and secrets; what the light deliberately does not show.' },
  { w: 'Sun', c: '10', t: 'nature', k: ['sun', 'sunlight', 'sunny', 'dawn'], m: 'Clarity, favour, public notice. Things named out loud.' },
  { w: 'Thunder', c: '52', t: 'nature', k: ['thunder', 'lightning'], m: 'Sudden news that rearranges the week.' },
  { w: 'Rainbow', c: '93', t: 'nature', k: ['rainbow'], m: 'A promise after rain; luck with a short window on it.' },
  { w: 'Wind', c: '31', t: 'nature', k: ['wind', 'breeze', 'gale'], m: 'Change without explanation. Gossip, or a fresh direction.' },
  { w: 'Sand', c: '47', t: 'nature', k: ['sand', 'dust'], m: 'What slips through fingers. A reminder not to count too hard.' },

  { w: 'House', c: '23', t: 'place', k: ['house', 'home', 'flat', 'apartment'], m: 'Family, safety, and the state of your own roof.' },
  { w: 'Stairs', c: '34', t: 'place', k: ['stair', 'stairs', 'steps', 'ladder'], m: 'Rising or falling by degrees; ambition measured in steps.' },
  { w: 'Bridge', c: '05', t: 'place', k: ['bridge', 'crossing'], m: 'A crossing, a decision, someone helping you over.' },
  { w: 'Road', c: '68', t: 'place', k: ['road', 'street', 'highway', 'lane'], m: 'The long ordinary route. Consistency over luck.' },
  { w: 'Temple', c: '09', t: 'place', k: ['temple', 'church', 'shrine', 'mosque'], m: 'A vow, a request, a debt to something larger than the day.' },
  { w: 'School', c: '42', t: 'place', k: ['school', 'classroom', 'exam', 'university'], m: 'Learning, being tested, an old classroom feeling returned.' },
  { w: 'Market', c: '57', t: 'place', k: ['market', 'shop', 'stall'], m: 'Exchange and bargaining; a deal currently in motion.' },
  { w: 'Door', c: '13', t: 'place', k: ['door', 'gate', 'gateway', 'entrance'], m: 'A choice standing open — the famous unlucky number is really a threshold.' },
  { w: 'Room', c: '66', t: 'place', k: ['room', 'bedroom', 'corridor', 'hallway'], m: 'Privacy, and whatever happens behind a closed door.' },
  { w: 'Grave', c: '71', t: 'place', k: ['grave', 'cemetery', 'tomb', 'funeral'], m: 'An ending, not a death. Something is finished; respect it.' },
  { w: 'Well', c: '84', t: 'place', k: ['well', 'pond', 'reservoir'], m: 'Deep resources; help drawn from a quiet place.' },

  { w: 'Ring', c: '06', t: 'object', k: ['ring', 'necklace', 'jewellery', 'jewelry'], m: 'A promise, a loop, a commitment circling back around.' },
  { w: 'Knife', c: '43', t: 'object', k: ['knife', 'blade', 'scissors'], m: 'A clean cut; a decision that ends the ambiguity.' },
  { w: 'Key', c: '22', t: 'object', k: ['key', 'keys', 'keyhole'], m: 'Access you already hold. Permission, or a small stubborn solution.' },
  { w: 'Mirror', c: '03', t: 'object', k: ['mirror', 'reflection'], m: 'Self-recognition, or a situation doubling back on itself.' },
  { w: 'Shoes', c: '49', t: 'object', k: ['shoe', 'shoes', 'sandal', 'slipper'], m: 'Your footing; where you are going and whether it still fits.' },
  { w: 'Money', c: '99', t: 'object', k: ['money', 'cash', 'coin', 'notes', 'wallet'], m: 'Value and its shadow — generosity, or a score to settle.' },
  { w: 'Phone', c: '67', t: 'object', k: ['phone', 'call', 'message', 'sms'], m: 'A message expected. Someone will reach out sooner than you think.' },
  { w: 'Clock', c: '24', t: 'object', k: ['clock', 'watch', 'time'], m: 'Timing; a deadline closer than it feels.' },
  { w: 'Book', c: '56', t: 'object', k: ['book', 'notebook', 'letter', 'page'], m: 'A record, a test, a lesson you keep revisiting.' },
  { w: 'Ticket', c: '14', t: 'object', k: ['ticket', 'receipt', 'slip', 'bet'], m: 'A chance taken, priced exactly. The metaphor of this whole page.' },
  { w: 'Umbrella', c: '32', t: 'object', k: ['umbrella'], m: 'Protection and preparation; someone is looking out for you.' },
  { w: 'Car', c: '90', t: 'object', k: ['car', 'taxi', 'bus', 'lorry', 'vehicle'], m: 'Control and direction; notice who is driving your days.' },
  { w: 'Motorcycle', c: '62', t: 'object', k: ['motorcycle', 'motorbike', 'scooter'], m: 'Speed with exposure; a risk taken in the open.' },
  { w: 'Boat', c: '77', t: 'object', k: ['boat', 'ship', 'ferry', 'sampan'], m: 'A venture on uncertain water; the trip is not the point.' },

  { w: 'Baby', c: '16', t: 'person', k: ['baby', 'infant', 'newborn'], m: 'A beginning so new it needs holding. A new plan, not a new person.' },
  { w: 'Old man', c: '81', t: 'person', k: ['old man', 'elder', 'grandfather', 'grandpa', 'uncle'], m: 'Counsel and inheritance; advice from someone who has already done it.' },
  { w: 'Woman', c: '35', t: 'person', k: ['woman', 'lady', 'girl', 'grandmother', 'grandma', 'aunt'], m: 'An influence that is intuitive, close, and hard to argue with.' },
  { w: 'Stranger', c: '48', t: 'person', k: ['stranger', 'foreigner', 'unknown'], m: 'An unknown factor in the next few days. Be polite to it.' },
  { w: 'Mother', c: '59', t: 'person', k: ['mother', 'mum', 'mom', 'mama'], m: 'Care, obligation, the person whose approval still counts.' },
  { w: 'Father', c: '73', t: 'person', k: ['father', 'dad', 'papa'], m: 'Authority, standards, the voice that sets the bar.' },
  { w: 'Ghost', c: '64', t: 'person', k: ['ghost', 'spirit', 'apparition'], m: 'Something from the past still paying rent in your head.' },
  { w: 'Doctor', c: '96', t: 'person', k: ['doctor', 'nurse', 'hospital', 'clinic'], m: 'A need for repair — a check-up for the body or the budget.' },

  { w: 'Falling', c: '25', t: 'action', k: ['fall', 'falling', 'fell', 'drop', 'dropped'], m: 'Loss of control — usually a fear of it, not a prophecy.' },
  { w: 'Flying', c: '28', t: 'action', k: ['fly', 'flying', 'flew', 'float', 'floating'], m: 'Perspective; an ambition that lifts you above the argument.' },
  { w: 'Chasing', c: '69', t: 'action', k: ['chase', 'chasing', 'chased', 'running after'], m: 'Pressure moving toward you; you may also be the one pursuing.' },
  { w: 'Crying', c: '45', t: 'action', k: ['cry', 'crying', 'cried', 'tears', 'weeping'], m: 'Relief arriving through release, not through damage.' },
  { w: 'Laughing', c: '53', t: 'action', k: ['laugh', 'laughing', 'laughed', 'smile', 'smiling'], m: 'Lightness, and a warning not to take the omen too seriously.' },
  { w: 'Teeth', c: '76', t: 'action', k: ['teeth', 'tooth', 'dentist'], m: 'Words and confidence; a fear of losing your footing in speech.' },
  { w: 'Blood', c: '86', t: 'action', k: ['blood', 'bleeding', 'wound'], m: 'Life force and kinship; something raw and close to the bone.' },
  { w: 'Death', c: '94', t: 'action', k: ['death', 'dead', 'died', 'dying'], m: 'An ending that makes space. Rarely literal.' },
  { w: 'Swimming', c: '40', t: 'action', k: ['swim', 'swimming', 'swam', 'drowning'], m: 'Effort in deep feeling; you are keeping your head above it.' },
  { w: 'Running', c: '51', t: 'action', k: ['run', 'running', 'ran', 'escape', 'escaping'], m: 'Urgency, or avoidance. Notice which direction you are facing.' },
  { w: 'Hiding', c: '18', t: 'action', k: ['hide', 'hiding', 'hid', 'shelter'], m: 'Something unspoken waiting to be found, possibly by you.' },
  { w: 'Naked', c: '37', t: 'action', k: ['naked', 'bare', 'undressed'], m: 'Exposure; being seen without the usual defences.' },
  { w: 'Lost', c: '82', t: 'action', k: ['lost', 'lose', 'missing', 'nowhere'], m: 'A map problem, not a life problem — retrace your steps.' },
  { w: 'Wedding', c: '30', t: 'action', k: ['wedding', 'married', 'marriage', 'bride'], m: 'Union and negotiation; two things joining whether or not you signed.' }
];

/* -------------------------------------------------------------------------- *
 * Reading engine
 * -------------------------------------------------------------------------- */
/**
 * Find the earliest eight lexicon symbols mentioned in an entry.
 */
/* Normalize to ASCII, then match each keyword with an optional plain suffix;
 * the earliest eight hits win so the reading follows the story's order. */
function matchSymbols(text) {
  const norm = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const found = [];
  LEX.forEach(sym => {
    let best = Infinity;
    sym.k.forEach(key => {
      const re = new RegExp('\\b' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:s|es|ed|ing)?\\b');
      const m = re.exec(norm);
      if (m && m.index < best) best = m.index;
    });
    if (best < Infinity) found.push({ sym, at: best });
  });
  found.sort((a, b) => a.at - b.at);
  return found.slice(0, 8).map(f => f.sym);
}

/**
 * a1z26 sum of the letters in a word; used as a deterministic digit source.
 */
function letterSum(word) {
  return String(word || '').toLowerCase().replace(/[^a-z]/g, '').split('').reduce((a, ch) => a + (ch.charCodeAt(0) - 96), 0);
}

/* English stopwords: excluded from the 'letters of a word' fact so that
 * a common word like 'the' never becomes a number. */
const STOPWORDS = new Set(('the and that this from have had then than when what into over under about after before there their them they your you was were are for her his him she it its but not just came woke dream dreamt like very more some with was been being would could should keep kept').split(' '));

/**
 * Pull literal digit runs plus one longest-word letter sum out of the entry.
 */
function extractFacts(text) {
  const facts = [];
  const seen = new Set();
  const re = /(^|[^0-9])([0-9]{2,8})(?![0-9])/g;
  let m;
  while ((m = re.exec(text))) {
    const v = m[2];
    if (seen.has(v)) continue;
    seen.add(v);
    facts.push({ value: v, why: t('reason.direct') });
    if (facts.length >= 3) break;
  }
  const words = (String(text).toLowerCase().match(/[a-z]{4,}/g) || []).filter(w => !STOPWORDS.has(w));
  words.sort((a, b) => b.length - a.length || a.localeCompare(b));
  if (words[0]) {
    facts.push({ value: pad(letterSum(words[0]) % 100, 2), why: t('reason.letters', { w: words[0] }) });
  }
  return facts.slice(0, 4);
}

/**
 * Derive four distinct 4D numbers from codes, facts and the date, each with a reason.
 */
function makeFour(symbols, facts, codes, text) {
  const out = [];
  const nameAt = i => symbols[i] ? symbols[i].w.toLowerCase() : t('reason.fallbackCipher');
  const c = i => pad(codes[i] || codes[0] || '07', 2);
  const add = (value, why) => {
    const n = pad(String(value || '').replace(/\D/g, '').slice(-4), 4);
    if (out.length >= 4 || out.some(x => x.num === n)) return;
    out.push({ num: n, why });
  };
  add(c(0) + c(1), symbols[1] ? nameAt(0) + ' + ' + nameAt(1) : t('reason.firstPair'));
  add(c(1) + c(0), t('reason.reversed'));
  add(pad((+c(0) + +c(1)) % 100, 2) + pad((+c(2) + +c(3)) % 100, 2), t('reason.weave'));
  if (facts[0]) add(facts[0].value.slice(-4), t('reason.carried'));
  const now = new Date();
  add(pad(now.getMonth() + 1) + pad(now.getDate()), t('reason.dateSeal'));
  add((+c(0) * 31 + +c(1) * 17 + +c(2) * 7 + +c(3) * 3) % 10000, t('reason.confluence'));
  const words = String(text).toLowerCase().match(/[a-z]{4,}/g) || [t('reason.fallbackWord')];
  add((letterSum(words.reduce((a, w) => (w.length > a.length ? w : a), '')) * 13) % 10000, t('reason.signature'));
  let i = 0;
  while (out.length < 4 && i < 40) {
    add(pad((parseInt(c(0), 10) + i * 37) % 100, 2) + pad((parseInt(c(1), 10) + i * 11) % 100, 2), t('reason.drift'));
    i++;
  }
  return out;
}

/**
 * Derive two sorted six-number TOTO lines from the same codes.
 * Four modular transforms per code feed a pool; a filler loop tops it up
 * to twelve distinct numbers if the codes collide.
 */
function makeToto(codes) {
  const set = new Set();
  codes.forEach(cc => {
    const k = parseInt(cc, 10) || 7;
    [k % 49, (k * 3 + 7) % 49, (k * 7 + 13) % 49, (k * 11 + 23) % 49].forEach(v => set.add(v + 1));
  });
  let f = 11;
  while (set.size < 12 && f < 400) { set.add(((f * 23 + 11) % 49) + 1); f++; }
  const arr = Array.from(set).slice(0, 12);
  return [arr.slice(0, 6).sort((a, b) => a - b), arr.slice(6, 12).sort((a, b) => a - b)];
}

/**
 * Bundle symbols, facts, 4D sets and TOTO lines into one reading object.
 */
function buildReading(text) {
  const symbols = matchSymbols(text);
  const facts = extractFacts(text);
  const codes = [];
  symbols.forEach(s => codes.push(s.c));
  facts.forEach(f => codes.push(f.value.slice(-2)));
  let seed = 7;
  while (codes.length < 4) {
    codes.push(pad(((seed * 37 + 13) % 89) + 10, 2));
    seed += 3;
  }
  return {
    at: new Date().toISOString(),
    entry: text,
    symbols: symbols.slice(0, 6).map(s => ({ w: s.w, c: s.c, t: s.t, m: s.m })),
    facts,
    four: makeFour(symbols, facts, codes, text),
    toto: makeToto(codes)
  };
}

/**
 * Write the on-device Markdown reading shown before any AI reply arrives.
 */
function localReading(r) {
  if (!r) return '';
  const s = r.symbols || [];
  const paras = [];
  if (!s.length) {
    paras.push(t('reading.noSymbols1'));
    paras.push(t('reading.noSymbols2'));
    return paras.join('\n\n');
  }
  paras.push(t('reading.loudest', { w: s[0].w, c: s[0].c, m: s[0].m }));
  if (s[1]) {
    let p = t('reading.beneath', { w: s[1].w.toLowerCase(), c: s[1].c, m: lc(s[1].m) });
    if (s[2]) p += t('reading.hinge', { w: s[2].w.toLowerCase(), c: s[2].c, m: lc(s[2].m) });
    paras.push(p);
  }
  if (r.facts && r.facts.length) {
    paras.push(t('reading.digits', { list: r.facts.slice(0, 2).map(f => '`' + f.value + '` (' + f.why + ')').join(', ') }));
  }
  paras.push(t('reading.lead') + (S.hist.four.length
    ? t('reading.archiveWith', { n: S.hist.four.length })
    : t('reading.archiveEmpty')));
  paras.push(t('reading.disclaimer'));
  return paras.join('\n\n');
}

/**
 * Escape then render the small Markdown subset used by readings.
 */
function renderMd(text) {
  let s = esc(String(text || ''));
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|\s)\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/^####\s*(.+)$/gm, '<h4>$1</h4>');
  const lines = s.split('\n');
  let out = ''; let inUl = false, inOl = false;
  for (const line of lines) {
    const ul = line.match(/^\s*[-*]\s+(.+)$/);
    const ol = line.match(/^\s*\d+\.\s+(.+)$/);
    if (ul) {
      if (!inUl) { if (inOl) { out += '</ol>'; inOl = false; } out += '<ul>'; inUl = true; }
      out += '<li>' + ul[1] + '</li>';
    } else if (ol) {
      if (!inOl) { if (inUl) { out += '</ul>'; inUl = false; } out += '<ol>'; inOl = true; }
      out += '<li>' + ol[1] + '</li>';
    } else {
      if (inUl) { out += '</ul>'; inUl = false; }
      if (inOl) { out += '</ol>'; inOl = false; }
      if (line.trim() === '') out += '<br>';
      else out += '<p>' + line + '</p>';
    }
  }
  if (inUl) out += '</ul>';
  if (inOl) out += '</ol>';
  return out;
}

/* -------------------------------------------------------------------------- *
 * Archive statistics — computed only from draws on this device
 * -------------------------------------------------------------------------- */
/**
 * Count archived 4D draws containing a number.
 */
function fourHits(n) {
  let c = 0;
  S.hist.four.forEach(d => { if ((d.n || []).indexOf(n) >= 0) c++; });
  return c;
}
/**
 * Count archived TOTO draws containing a number.
 */
function totoHits(n) {
  let c = 0;
  S.hist.toto.forEach(d => { if ((d.n || []).indexOf(n) >= 0) c++; });
  return c;
}

/* -------------------------------------------------------------------------- *
 * AI endpoint (OpenAI-compatible chat completions)
 * -------------------------------------------------------------------------- */
/**
 * Turn a base URL into a chat-completions endpoint URL.
 */
function resolveEndpoint(raw) {
  let u = String(raw || '').trim().replace(/\s+/g, '');
  if (!u) return '';
  u = u.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(u)) return u;
  if (/\/v\d+[a-z0-9]*$/i.test(u)) return u + '/chat/completions';
  return u + '/v1/chat/completions';
}
/**
 * Build request headers, adding a Bearer token only when a key was supplied.
 */
function authHeaders(cfg) {
  const h = { 'Content-Type': 'application/json' };
  if (cfg.apiKey && cfg.apiKey.trim()) h.Authorization = 'Bearer ' + cfg.apiKey.trim();
  return h;
}
/**
 * Map fetch failures to short, user-facing messages.
 */
function describeFetchError(err) {
  if (err && err.name === 'AbortError') return t('error.stopped');
  if (err && err.status) return err.message;
  if (err instanceof TypeError) return t('error.unreachable');
  return (err && err.message) || t('error.endpointGeneric');
}

/**
 * Call an OpenAI-compatible chat endpoint; handle JSON and SSE streaming replies.
 */
async function chat(messages, opts) {
  opts = opts || {};
  const cfg = opts.cfg || S.cfg;
  const url = resolveEndpoint(cfg.baseUrl);
  if (!url) throw new Error(t('error.noEndpoint'));
  if (!cfg.model) throw new Error(t('error.noModel'));
  const body = {
    model: cfg.model, messages,
    temperature: Number(cfg.temperature), max_tokens: opts.maxTokens || 700,
    stream: opts.stream !== false
  };
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: authHeaders(cfg), body: JSON.stringify(body), signal: opts.signal });
  } catch (err) { throw new Error(describeFetchError(err)); }
  if (!res.ok) {
    let detail = '';
    try {
      const txt = await res.text();
      try { const j = JSON.parse(txt); detail = (j && j.error && (j.error.message || j.error)) || j.message || ''; }
      catch (e) { detail = txt; }
    } catch (e) {}
    const err = new Error(t('error.requestFailed', { status: res.status }) + (detail ? ': ' + String(detail).slice(0, 240) : ''));
    err.status = res.status;
    throw err;
  }
  const ctype = res.headers.get('content-type') || '';
  if (!(body.stream && ctype.indexOf('event-stream') >= 0 && res.body)) {
    let data;
    try { data = await res.json(); } catch (e) { throw new Error(t('error.noJson')); }
    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    let content = msg ? msg.content : '';
    if (Array.isArray(content)) content = content.map(c => (c && (c.text || c.content)) || '').join('');
    content = String(content || '');
    if (!content.trim()) throw new Error(t('error.emptyReply'));
    if (opts.onDelta) opts.onDelta(content);
    return content;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', out = '';
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    buffer += decoder.decode(step.value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line || line.charAt(0) === ':') continue;
      const payload = line.indexOf('data:') === 0 ? line.slice(5).trim() : line;
      if (!payload || payload === '[DONE]') continue;
      let j;
      try { j = JSON.parse(payload); } catch (e) { continue; }
      const choice = j && j.choices && j.choices[0];
      if (!choice) continue;
      let delta = '';
      if (choice.delta && typeof choice.delta.content === 'string') delta = choice.delta.content;
      else if (choice.delta && Array.isArray(choice.delta.content)) delta = choice.delta.content.map(c => (c && c.text) || '').join('');
      else if (choice.message && typeof choice.message.content === 'string') delta = choice.message.content;
      if (delta) { out += delta; if (opts.onDelta) opts.onDelta(out); }
    }
  }
  if (!out.trim()) throw new Error(t('error.streamEmpty'));
  return out;
}

/**
 * Build the system prompt and entry brief sent to the configured model.
 */
function aiMessages(r) {
  const system = [
    'You are the reader inside 4D TOTO AI, a reflective dream-and-numbers notebook.',
    'You read a dream, memory or small everyday omen symbolically: warmly, concretely, without pretending to predict the future.',
    '',
    'HOW YOU WRITE:',
    '- Open with one short paragraph on the emotional weather of the entry.',
    '- Then two to four short bullets naming the symbols that matter and what each is doing in THIS entry, not generic dictionary meanings.',
    '- Then one short paragraph tying those themes to the 4D and TOTO numbers you were given, naming two or three of them and the reason attached.',
    '- Close with one plain line: numbers are for play and reflection, never a prediction.',
    '- Never guarantee a win, never suggest a stake, never promise money, health or love outcomes.',
    '- Under 180 words. Plain text with **bold** leads and short bullets. No tables, no headings, no preamble about being an AI.'
  ].join('\n');
  const brief = [
    'ENTRY: ' + r.entry,
    'MATCHED SYMBOLS: ' + (r.symbols.length ? r.symbols.map(s => s.w + ' (' + s.c + ', ' + s.t + ') — ' + s.m).join(' | ') : 'none matched'),
    'DIGITS FROM THE ENTRY: ' + (r.facts.length ? r.facts.map(f => f.value + ' (' + f.why + ')').join(' | ') : 'none'),
    '4D SETS: ' + r.four.map(x => x.num + ' (' + x.why + ')').join(' | '),
    'TOTO LINES: ' + r.toto.map(l => l.map(n => pad(n, 2)).join(' ')).join(' | '),
    'ARCHIVE: ' + S.hist.four.length + ' 4D draws, ' + S.hist.toto.length + ' TOTO draws' + (S.hist.sample ? ' (an illustrative sample generated on this device, not official results)' : ''),
    '',
    'Write the reading for this entry.'
  ].join('\n');
  return [{ role: 'system', content: system }, { role: 'user', content: brief }];
}

let aiAbort = null;
let paintQueued = false;
/**
 * Throttle streamed text updates to one innerHTML write per frame.
 */
function scheduleReadingPaint() {
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => {
    paintQueued = false;
    const host = $('#readText');
    if (!host) return;
    host.innerHTML = renderMd(S.ai.text || '') + '<span class="caret" aria-hidden="true"></span>';
  });
}

/**
 * Ask the configured model for a reading, streaming deltas into the modal.
 */
async function requestAi() {
  if (!S.reading) return;
  if (!S.cfg.apiKey) { openSettings(); toast(t('toast.addKey')); return; }
  if (aiAbort) aiAbort.abort();
  aiAbort = new AbortController();
  S.ai = { status: 'streaming', text: '', err: '' };
  renderReading();
  try {
    const text = await chat(aiMessages(S.reading), {
      signal: aiAbort.signal, maxTokens: 650,
      onDelta: txt => { S.ai.text = txt; scheduleReadingPaint(); }
    });
    S.ai = { status: 'done', text: text, err: '' };
    save();
  } catch (err) {
    if (err && err.name === 'AbortError') { S.ai = { status: 'idle', text: '', err: '' }; }
    else { S.ai = { status: 'error', text: '', err: describeFetchError(err) }; }
  } finally {
    aiAbort = null;
    renderReading();
  }
}

/* -------------------------------------------------------------------------- *
 * The numbers
 * -------------------------------------------------------------------------- */
/**
 * Draw the 4D cards, TOTO balls, sign grid and archive-frequency footnote.
 */
function renderNumbers() {
  const r = S.reading;
  if (!r) return;
  const n4 = S.hist.four.length, nt = S.hist.toto.length;
  $('#fourMeta').textContent = n4 ? t('results.fourMetaChecked', { n: n4 }) : t('results.fourMetaDefault');

  $('#fourGrid').innerHTML = r.four.map(x => {
    const hits = fourHits(x.num);
    return '<article class="numCard">'
      + '<div class="numWhy">' + esc(x.why) + '</div>'
      + '<div class="digits">' + x.num.split('').map(d => '<span class="dg">' + esc(d) + '</span>').join('') + '</div>'
      + '<span class="hitChip' + (hits ? ' hot' : '') + '">' + esc(n4 ? (hits ? t('results.hitHot', { n: hits }) : t('results.hitNone', { n: n4 })) : t('results.hitNew')) + '</span>'
      + '</article>';
  }).join('');

  $('#totoWrap').innerHTML = r.toto.map((line, i) => {
    const seen = line.filter(n => totoHits(n) > 0).length;
    return '<div class="totoLine"><span class="totoLabel">' + esc(t('results.totoLine', { n: i + 1 })) + '</span><span class="balls">'
      + line.map(n => '<span class="ball' + (totoHits(n) ? ' seen' : '') + '" title="' + esc(t('results.ballTitle', { n: totoHits(n), m: nt })) + '">' + pad(n, 2) + '</span>').join('')
      + '</span><span class="totoHits">' + (nt ? esc(t('results.totoHits', { n: seen })) : '') + '</span></div>';
  }).join('');

  $('#symMeta').textContent = r.symbols.length
    ? t('results.signMeta', {
        n: r.symbols.length,
        signWord: t(r.symbols.length > 1 ? 'results.signMany' : 'results.signOne'),
        m: r.facts.length,
        detailWord: t(r.facts.length === 1 ? 'results.detailOne' : 'results.detailMany')
      })
    : t('results.signsMetaDefault');
  $('#symGrid').innerHTML = r.symbols.length
    ? r.symbols.map(s => '<div class="sym"><div class="symTop"><b>' + esc(s.w) + '</b><span class="code">' + esc(s.c) + '</span><span class="theme">' + esc(s.t) + '</span></div><p>' + esc(s.m) + '</p></div>').join('')
    : '<p class="empty">' + esc(t('results.noSymbols')) + '</p>';
  $('#factList').innerHTML = r.facts.length
    ? r.facts.map(f => '<div><b>' + esc(f.value) + '</b> · ' + esc(f.why) + '</div>').join('')
    : '';

  const foot = $('#freqFoot');
  if (n4 || nt) {
    const seenSets = r.four.filter(x => fourHits(x.num) > 0).length;
    foot.innerHTML = t('results.freqWithHistory', { seen: seenSets, n: n4, note: t('results.freqFairNote') })
      + ' <button class="linkBtn" type="button" data-open-manage="archive">' + esc(t('results.updateArchive')) + '</button>';
  } else {
    foot.innerHTML = esc(t('results.freqNoHistoryA'))
      + '<button class="linkBtn" type="button" data-open-manage="archive">' + esc(t('results.addDrawResults')) + '</button>'
      + esc(t('results.freqNoHistoryB'));
  }
}

/**
 * Light up the sparkle button once an AI reading exists.
 */
function updateReadBtn() {
  $('#readBtn').classList.toggle('on', !!(S.ai.text && S.ai.text.trim()));
}

/**
 * Validate the entry, build a reading, and reveal the results panel.
 */
function analyze() {
  const text = $('#entry').value.trim();
  const note = $('#entryNote');
  if (text.length < 3) {
    note.className = 'fine note err';
    note.textContent = t('entry.tooShort');
    $('#entry').focus();
    return;
  }
  note.className = 'fine note';
  note.textContent = t('entry.disclaimer');
  S.entry = text;
  S.reading = buildReading(text);
  S.ai = { status: 'idle', text: '', err: '' };
  save();
  $('#result').hidden = false;
  renderNumbers();
  renderReading();
  updateReadBtn();
  setTimeout(() => $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
}

/**
 * Copy the current numbers as plain text.
 */
async function copyAll() {
  const r = S.reading;
  if (!r) return;
  const lines = [t('copy.header', { date: fmtDate(r.at.slice(0, 10)) }), ''];
  lines.push(t('copy.four') + r.four.map(x => x.num).join(' · '));
  r.toto.forEach((l, i) => lines.push(t('copy.toto', { n: i + 1 }) + l.map(n => pad(n, 2)).join(' ')));
  if (r.symbols.length) lines.push(t('copy.signs') + r.symbols.map(s => s.w + ' ' + s.c).join(', '));
  lines.push(t('copy.footer'));
  try { await navigator.clipboard.writeText(lines.join('\n')); toast(t('toast.numbersCopied')); }
  catch (e) { toast(t('toast.copyFailed')); }
}

/**
 * Copy text with a hidden-textarea fallback for browsers without clipboard access.
 */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    ta.remove();
    return ok;
  }
}

/**
 * Share the numbers with the Web Share API, falling back to copy.
 */
async function shareApp() {
  const r = S.reading;
  const parts = [t('share.titleLine')];
  if (r) {
    parts.push(t('copy.four') + r.four.map(x => x.num).join(' · '));
    r.toto.forEach((l, i) => parts.push(t('copy.toto', { n: i + 1 }) + l.map(n => pad(n, 2)).join(' ')));
  }
  const text = parts.join('\n');
  /* Native share sheet when the browser offers it (title + text + URL). */
  if (navigator.share) {
    try { await navigator.share({ title: document.title, text: text, url: location.href }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  if (await copyText(text + '\n' + location.href)) toast(t('toast.shareCopied'));
  else toast(t('toast.shareFailed'));
}

/* -------------------------------------------------------------------------- *
 * Reading sheet (behind the sparkle icon)
 * -------------------------------------------------------------------------- */
/**
 * Render local or AI text into the reading modal and sync its buttons.
 */
function renderReading() {
  const r = S.reading;
  if (!r) return;
  const streaming = S.ai.status === 'streaming';
  const hasAi = !!(S.ai.text && S.ai.text.trim());
  $('#readText').innerHTML = renderMd(hasAi ? S.ai.text : localReading(r)) + (streaming ? '<span class="caret" aria-hidden="true"></span>' : '');
  const aiBtn = $('#aiBtn');
  aiBtn.hidden = streaming;
  aiBtn.textContent = hasAi ? t('reading.btnRewrite') : (S.cfg.apiKey ? t('reading.btnWrite') : t('reading.btnConnect'));
  $('#stopBtn').hidden = !streaming;
  const err = $('#readErr');
  if (S.ai.status === 'error' && S.ai.err) {
    err.hidden = false;
    err.textContent = t('reading.error', { err: S.ai.err });
  } else { err.hidden = true; err.textContent = ''; }
  updateReadBtn();
}

/**
 * Render and open the reading modal.
 */
function openReading() {
  if (!S.reading) return;
  renderReading();
  openModal('reading');
}

/* -------------------------------------------------------------------------- *
 * Archive + ledger (one manage sheet)
 * -------------------------------------------------------------------------- */
let importGame = 'four';
/**
 * Write a status line under the draw-input box.
 */
function histNote(msg, kind) {
  const el = $('#histNote');
  el.className = 'fine' + (kind ? ' ' + kind : '');
  el.textContent = msg;
}
/**
 * Normalize ISO or D/M/YY input into an ISO date string.
 */
function normDate(s) {
  s = String(s || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})$/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    return y + '-' + pad(+m[2]) + '-' + pad(+m[1]);
  }
  return '';
}
/**
 * Parse one pasted result line into a {d, n} draw for the selected game.
 */
function parseDrawLine(line, game) {
  const raw = String(line || '').trim();
  if (!raw) return null;
  const dm = raw.match(/(\d{4}-\d{2}-\d{2})|(\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4})/);
  const date = dm ? normDate(dm[0]) : '';
  const rest = dm ? raw.replace(dm[0], ' ') : raw;
  if (game === 'four') {
    let nums = rest.match(/(^|[^0-9])([0-9]{4})(?![0-9])/g) || [];
    nums = nums.map(t => (t.match(/[0-9]{4}/) || [''])[0]);
    if (!nums.length) {
      nums = (rest.match(/(^|[^0-9])([0-9]{3})(?![0-9])/g) || []).map(t => (t.match(/[0-9]{3}/) || [''])[0]);
    }
    nums = Array.from(new Set(nums.filter(n => /^[0-9]{3,4}$/.test(n)).map(n => pad(n, 4))));
    if (nums.length < 2) return null;
    return { d: date, n: nums.slice(0, 12) };
  }
  const all = (rest.match(/(^|[^0-9])([0-9]{1,2})(?![0-9])/g) || [])
    .map(t => +(t.match(/[0-9]{1,2}/) || ['0'])[0])
    .filter(n => n >= 1 && n <= 49);
  const uniq = Array.from(new Set(all));
  if (uniq.length < 6) return null;
  return { d: date, n: uniq.slice(0, 7) };
}

/**
 * Generate a deterministic illustrative archive on this device.
 */
function sampleHistory() {
  let seed = 20261206;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const popular = [];
  for (let i = 0; i < 36; i++) popular.push(pad(Math.floor(rnd() * 10000), 4));
  const base = new Date(2026, 11, 5);
  const four = [];
  for (let i = 0; i < 150; i++) {
    const d = new Date(base); d.setDate(d.getDate() - i * 3);
    const n = [];
    for (let k = 0; k < 5; k++) n.push(rnd() < 0.62 ? popular[Math.floor(rnd() * popular.length)] : pad(Math.floor(rnd() * 10000), 4));
    four.push({ d: iso(d), n: Array.from(new Set(n)) });
  }
  const popularT = [];
  for (let i = 0; i < 14; i++) popularT.push(1 + Math.floor(rnd() * 49));
  const toto = [];
  for (let i = 0; i < 110; i++) {
    const d = new Date(base); d.setDate(d.getDate() - i * 4);
    const set = new Set();
    while (set.size < 6) set.add(rnd() < 0.5 ? popularT[Math.floor(rnd() * popularT.length)] : 1 + Math.floor(rnd() * 49));
    toto.push({ d: iso(d), n: Array.from(set).sort((a, b) => a - b) });
  }
  S.hist = { four: four, toto: toto, sample: true };
  save(); renderArchive(); renderNumbers();
  histNote(t('archive.sampleLoaded'), 'ok');
}

/**
 * Parse all pasted lines, append valid draws and report what was skipped.
 */
function addDraws() {
  const raw = $('#drawsInput').value;
  if (!raw.trim()) { histNote(t('archive.emptyInput'), 'bad'); return; }
  const target = importGame === 'four' ? S.hist.four : S.hist.toto;
  let added = 0, skipped = 0;
  raw.split(/\n+/).forEach(line => {
    if (!line.trim()) return;
    const draw = parseDrawLine(line, importGame);
    if (!draw) { skipped++; return; }
    target.push(draw);
    added++;
  });
  if (!added) {
    histNote(t(importGame === 'four' ? 'archive.badFour' : 'archive.badToto'), 'bad');
    return;
  }
  target.sort((a, b) => String(b.d || '').localeCompare(String(a.d || '')));
  S.hist.sample = false;
  save(); renderArchive(); renderNumbers();
  histNote(t('archive.added', {
      n: added,
      drawWord: t(added > 1 ? 'archive.drawMany' : 'archive.drawOne'),
      skipped: skipped ? t('archive.skipped', { n: skipped, lineWord: t(skipped > 1 ? 'archive.lineMany' : 'archive.lineOne') }) : ''
    }), 'ok');
  $('#drawsInput').value = '';
}

/**
 * Build one KPI card (label, value, optional note) for the manage page.
 */
function kpi(label, value, note, cls) {
  return '<div class="kpi"><label>' + esc(label) + '</label><b' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(value) + '</b>' + (note ? '<span>' + esc(note) + '</span>' : '') + '</div>';
}
/**
 * Build one frequency bar row for the archive top-six lists.
 */
function rankRow(label, count, max, total) {
  return '<div class="rankRow"><span class="n">' + esc(label) + '</span><span class="bar"><i style="width:' + Math.max(6, count / max * 100).toFixed(1) + '%"></i></span><span class="c">' + count + '× · ' + (total ? (count / total * 100).toFixed(1) : '0') + '%</span></div>';
}

/**
 * Compute archive statistics and render KPIs and ranking lists.
 */
function renderArchive() {
  const n4 = S.hist.four.length, nt = S.hist.toto.length;
  const dates = S.hist.four.concat(S.hist.toto).map(d => d.d).filter(Boolean).sort();
  const span = dates.length ? fmtDate(dates[0]) + ' – ' + fmtDate(dates[dates.length - 1]) : t('common.dash');
  const distinct = new Set();
  S.hist.four.forEach(d => (d.n || []).forEach(n => distinct.add(n)));
  $('#histKpis').innerHTML = [
    kpi(t('archive.kpiFour'), n4),
    kpi(t('archive.kpiToto'), nt),
    kpi(t('archive.kpiSpan'), span),
    kpi(t('archive.kpiDistinct'), distinct.size)
  ].join('');

  const fourMap = new Map();
  S.hist.four.forEach(d => (d.n || []).forEach(n => fourMap.set(n, (fourMap.get(n) || 0) + 1)));
  const topFour = Array.from(fourMap.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
  $('#hotFourMeta').textContent = n4 ? t('archive.draws', { n: n4 }) : '';
  $('#hotFour').innerHTML = topFour.length
    ? topFour.map(([n, c]) => rankRow(n, c, topFour[0][1] || 1, n4)).join('')
    : '<p class="empty">' + esc(t('archive.emptyFour')) + '</p>';

  const totoMap = new Map();
  S.hist.toto.forEach(d => (d.n || []).forEach(n => totoMap.set(n, (totoMap.get(n) || 0) + 1)));
  const topToto = Array.from(totoMap.entries()).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 6);
  $('#hotTotoMeta').textContent = nt ? t('archive.draws', { n: nt }) : '';
  $('#hotToto').innerHTML = topToto.length
    ? topToto.map(([n, c]) => rankRow(pad(n, 2), c, topToto[0][1] || 1, nt)).join('')
    : '<p class="empty">' + esc(t('archive.emptyToto')) + '</p>';
}

/* ---------- ledger ---------- */
/**
 * Aggregate stakes, returns, ROI and best return across all tickets.
 */
function netTotals() {
  let stake = 0, won = 0, best = 0;
  S.tickets.forEach(tk => {
    stake += num(tk.stake); won += num(tk.won);
    if (num(tk.won) > best) best = num(tk.won);
  });
  return { stake: stake, won: won, net: won - stake, roi: stake ? (won - stake) / stake * 100 : 0, n: S.tickets.length, best: best };
}

/**
 * Render the ticket log, newest first.
 */
function renderTickets() {
  const host = $('#ticketList');
  if (!S.tickets.length) {
    host.innerHTML = '<p class="empty">' + esc(t('ledger.empty')) + '</p>';
    return;
  }
  const list = S.tickets.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  host.innerHTML = list.map(tk => {
    const net = num(tk.won) - num(tk.stake);
    const group = (tk.group || []).filter(p => p.name || num(p.amt));
    return '<article class="tk">'
      + '<div class="tkTop"><span class="badge">' + esc(tk.game || t('common.dash')) + '</span><time>' + esc(fmtDate(tk.date)) + '</time><button class="tkDel" type="button" data-del="' + esc(tk.id) + '" aria-label="' + esc(t('ledger.deleteAria')) + '">×</button></div>'
      + '<div class="tkMoney"><span>' + esc(t('ledger.kpiStake')) + '<b>' + esc(money(tk.stake)) + '</b></span><span>' + esc(t('ledger.kpiReturn')) + '<b>' + esc(money(tk.won)) + '</b></span><span class="tkNet ' + (net > 0 ? 'pos' : (net < 0 ? 'neg' : '')) + '">' + (net > 0 ? '+' : '') + esc(money(net)) + '</span></div>'
      + (tk.note ? '<p class="tkNote">' + esc(tk.note) + '</p>' : '')
      + (group.length ? '<p class="tkNote">' + group.map(p => esc(p.name || t('ledger.unnamed')) + ' ' + esc(money(p.amt))).join(' · ') + '</p>' : '')
      + '</article>';
  }).join('');
}

/**
 * Aggregate each person's contributions and winnings across group tickets.
 */
function settlement() {
  const map = new Map();
  S.tickets.forEach(tk => {
    const group = (tk.group || []).filter(p => (p.name || '').trim() || num(p.amt) > 0);
    if (!group.length) return;
    const pooled = group.reduce((a, p) => a + num(p.amt), 0);
    group.forEach(p => {
      const unnamed = t('ledger.unnamed');
      const key = (p.name || unnamed).trim() || unnamed;
      const rec = map.get(key) || { name: key, chip: 0, back: 0 };
      rec.chip += num(p.amt);
      rec.back += pooled > 0 ? num(tk.won) * (num(p.amt) / pooled) : 0;
      map.set(key, rec);
    });
  });
  return Array.from(map.values()).map(r => ({ name: r.name, chip: r.chip, back: r.back, net: r.back - r.chip }))
    .sort((a, b) => b.net - a.net);
}

/**
 * Render per-person group settlement and the pooled total.
 */
function renderSettle() {
  const rows = settlement();
  const host = $('#settle');
  if (!rows.length) {
    host.innerHTML = '<p class="empty">' + esc(t('ledger.noGroups')) + '</p>';
    $('#groupTotal').textContent = '';
    return;
  }
  const pooled = rows.reduce((a, r) => a + r.chip, 0);
  $('#groupTotal').textContent = t('ledger.pooled', { n: money(pooled) });
  host.innerHTML = rows.map(r => {
    const cls = r.net > 0.005 ? 'pos' : (r.net < -0.005 ? 'neg' : '');
    return '<div class="setRow"><b>' + esc(r.name) + '</b><span class="v ' + cls + '">' + (r.net > 0 ? '+' : '') + esc(money(r.net)) + '</span><small>'
      + esc(t('ledger.chipped', { n: money(r.chip) })) + ' · ' + esc(t('ledger.shareBack', { n: money(r.back) })) + '</small></div>';
  }).join('');
}

/**
 * Refresh ledger KPIs, ticket log and settlement together.
 */
function renderLedger() {
  const tot = netTotals();
  $('#ledKpis').innerHTML = [
    kpi(t('ledger.kpiTickets'), String(tot.n)),
    kpi(t('ledger.kpiStaked'), money(tot.stake)),
    kpi(t('ledger.kpiReturned'), money(tot.won)),
    kpi(t('ledger.kpiNet'), (tot.net > 0 ? '+' : '') + money(tot.net),
      tot.n ? t('ledger.ofStake', { n: tot.roi.toFixed(0) }) : t('ledger.noTickets'),
      tot.net > 0 ? 'pos' : (tot.net < 0 ? 'neg' : '')),
    kpi(t('ledger.kpiBiggest'), money(tot.best))
  ].join('');
  renderTickets();
  renderSettle();
}

/**
 * Append an editable name/amount row with its own listeners.
 */
function addPersonRow(name, amt) {
  const row = document.createElement('div');
  row.className = 'pRow';
  row.innerHTML = '<input class="input pName" type="text" maxlength="24" placeholder="' + esc(t('ledger.namePh')) + '" value="' + esc(name || '') + '">'
    + '<input class="input pAmt" type="number" min="0" step="0.10" inputmode="decimal" placeholder="' + esc(t('ledger.amountPh')) + '" value="' + (amt ? esc(amt) : '') + '">'
    + '<button class="pDel" type="button" aria-label="' + esc(t('ledger.removePerson')) + '">×</button>';
  $('#peopleList').appendChild(row);
  row.querySelector('.pDel').addEventListener('click', () => { row.remove(); updateGroupMeta(); });
  row.querySelectorAll('input').forEach(i => i.addEventListener('input', updateGroupMeta));
  updateGroupMeta();
}
/**
 * Read the filled group rows into plain objects.
 */
function readPeople() {
  return $$('#peopleList .pRow').map(row => ({
    name: row.querySelector('.pName').value.trim(),
    amt: num(row.querySelector('.pAmt').value)
  })).filter(p => p.name || p.amt > 0);
}
/**
 * Show how much of the stake the group has covered.
 */
function updateGroupMeta() {
  const people = readPeople();
  const stake = num($('#tkStake').value);
  const sum = people.reduce((a, p) => a + p.amt, 0);
  const meta = $('#groupMeta');
  if (!people.length) { meta.innerHTML = '<span>' + esc(t('ledger.addNameHint')) + '</span><span></span>'; return; }
  const diff = +(stake - sum).toFixed(2);
  meta.innerHTML = '<span>' + t('ledger.chippedOf', { sum: money(sum), stake: money(stake) }) + '</span>'
    + '<span class="' + (Math.abs(diff) > 0.005 ? 'off' : '') + '">'
    + (Math.abs(diff) > 0.005 ? (diff > 0 ? t('ledger.short', { n: money(diff) }) : t('ledger.over', { n: money(-diff) })) : t('ledger.balanced')) + '</span>';
}
/**
 * Divide the stake evenly across the named people, cents to the first.
 */
function splitEven() {
  const stake = num($('#tkStake').value);
  const names = $$('#peopleList .pRow').map(r => r.querySelector('.pName'));
  const filled = names.filter(n => n.value.trim());
  if (!filled.length || stake <= 0) { toast(t('toast.namesAndStake')); return; }
  const each = Math.floor((stake / filled.length) * 100) / 100;
  let left = +(stake - each * filled.length).toFixed(2);
  filled.forEach((input, i) => {
    const amt = i === 0 ? +(each + left).toFixed(2) : each;
    input.closest('.pRow').querySelector('.pAmt').value = amt ? amt.toFixed(2) : '';
  });
  updateGroupMeta();
}
/**
 * Clear the ticket form after a successful add.
 */
function resetTicketForm() {
  $('#tkDate').value = todayISO();
  $('#tkStake').value = '';
  $('#tkWon').value = '';
  $('#tkNote').value = '';
  $('#tkGroup').checked = false;
  $('#groupFields').hidden = true;
  $('#peopleList').innerHTML = '';
  $('#ticketErr').textContent = '';
  $('#ticketErr').className = 'fine err';
}

/* -------------------------------------------------------------------------- *
 * Settings
 * -------------------------------------------------------------------------- */
/**
 * Write a connection-test result with an ok/bad class.
 */
function setTest(msg, kind) {
  const el = $('#testResult');
  el.textContent = msg;
  el.className = 'testResult' + (kind ? ' ' + kind : '');
}
/**
 * Read the settings sheet into a config object.
 */
function readCfgForm() {
  return {
    baseUrl: $('#cfgUrl').value.trim().replace(/\/+$/, ''),
    apiKey: $('#cfgKey').value.trim(),
    model: $('#cfgModel').value.trim(),
    temperature: Number($('#cfgTemp').value)
  };
}
/**
 * Fill the settings sheet from state and open it.
 */
function openSettings() {
  $('#cfgUrl').value = S.cfg.baseUrl;
  $('#cfgKey').value = S.cfg.apiKey;
  $('#cfgModel').value = S.cfg.model;
  $('#cfgTemp').value = S.cfg.temperature;
  $('#tempOut').textContent = Number(S.cfg.temperature).toFixed(1);
  $('#cfgResolved').textContent = resolveEndpoint(S.cfg.baseUrl) || '—';
  $('#cfgKey').type = 'password';
  $('#toggleKey').textContent = t('settings.show');
  $('#modelChips').hidden = true;
  setTest('');
  openModal('settings');
  setTimeout(() => $('#cfgUrl').focus(), 40);
}
/**
 * Send a one-word chat request to verify the endpoint.
 */
async function testConnection() {
  const cfg = readCfgForm();
  if (!cfg.baseUrl || !cfg.model) { setTest(t('settings.needBoth'), 'bad'); return; }
  setTest(t('settings.testing', { model: cfg.model }));
  try {
    const out = await chat([{ role: 'user', content: t('settings.testPrompt') }], { cfg: cfg, stream: false, maxTokens: 12 });
    setTest(t('settings.connected', { text: String(out).trim().slice(0, 60) }), 'ok');
  } catch (err) { setTest(describeFetchError(err), 'bad'); }
}
/**
 * List the endpoint's models as clickable chips.
 */
async function fetchModels() {
  const cfg = readCfgForm();
  if (!cfg.baseUrl) { setTest(t('settings.needEndpoint'), 'bad'); return; }
  const url = resolveEndpoint(cfg.baseUrl).replace(/\/chat\/completions$/i, '') + '/models';
  setTest(t('settings.listing'));
  try {
    const res = await fetch(url, { headers: authHeaders(cfg) });
    if (!res.ok) { setTest(t('settings.listFailed', { status: res.status }), 'bad'); return; }
    const data = await res.json();
    const list = ((data && (data.data || data.models)) || []).map(m => (m && (m.id || m.name)) || '').filter(Boolean).slice(0, 120);
    if (!list.length) { setTest(t('settings.listEmpty'), 'bad'); return; }
    const box = $('#modelChips');
    box.hidden = false;
    box.innerHTML = list.map(id => '<button type="button" data-model="' + esc(id) + '">' + esc(id) + '</button>').join('');
    setTest(t('settings.listFound', { n: list.length }), 'ok');
    $$('button', box).forEach(b => b.addEventListener('click', () => { $('#cfgModel').value = b.getAttribute('data-model'); }));
  } catch (err) { setTest(describeFetchError(err), 'bad'); }
}

/* -------------------------------------------------------------------------- *
 * Modals, panes, theme
 * -------------------------------------------------------------------------- */
const MODALS = { reading: '#readingModal', settings: '#settingsModal' };
let openStack = [];
/**
 * Prevent background scrolling while any modal is open.
 */
function syncScrollLock() { document.body.classList.toggle('noScroll', openStack.length > 0); }
/**
 * Show a modal and push it onto the escape-key stack.
 */
function openModal(name) {
  const el = $(MODALS[name]);
  if (!el) return;
  if (openStack.indexOf(name) < 0) openStack.push(name);
  el.hidden = false;
  syncScrollLock();
}
/**
 * Hide a modal and remove it from the stack.
 */
function closeModal(name) {
  const el = $(MODALS[name]);
  if (el) el.hidden = true;
  openStack = openStack.filter(n => n !== name);
  syncScrollLock();
}
/**
 * Close every registered modal.
 */
function closeAllModals() {
  Object.keys(MODALS).forEach(closeModal);
  openStack = [];
  syncScrollLock();
}

/**
 * Switch the manage page between archive and ledger.
 */
function showPane(name) {
  if (name !== 'ledger') name = 'archive';
  S.pane = name;
  $$('#manageSeg .segBtn').forEach(b => b.setAttribute('aria-pressed', String(b.getAttribute('data-pane') === name)));
  $('#pane-archive').hidden = name !== 'archive';
  $('#pane-ledger').hidden = name !== 'ledger';
  if (name === 'archive') renderArchive();
  else renderLedger();
  save();
}
/**
 * Replace the home view with the manage page.
 */
function openManage(pane) {
  showPane(pane || S.pane);
  closeAllModals();
  $('#homeView').hidden = true;
  $('#manageView').hidden = false;
  $('#manageBtn').classList.add('on');
  window.scrollTo({ top: 0, behavior: 'auto' });
}
/**
 * Return from the manage page to the numbers view.
 */
function closeManage() {
  $('#manageView').hidden = true;
  $('#homeView').hidden = false;
  $('#manageBtn').classList.remove('on');
  window.scrollTo({ top: 0, behavior: 'auto' });
}
/**
 * Swap the connect button for the model pill once a key and model exist.
 */
function updateAiChrome() {
  const on = !!(S.cfg.apiKey && S.cfg.model);
  $('#connectBtn').hidden = on;
  const pill = $('#statusPill');
  pill.hidden = !on;
  if (on) {
    $('#statusText').textContent = S.cfg.model;
    pill.title = t('settings.pillTitle', { model: S.cfg.model });
  }
  $('#settingsBtn').hidden = !on;
}

/**
 * Apply the saved light/dark theme and update the browser theme colour.
 */
function applyTheme() {
  document.documentElement.setAttribute('data-theme', S.theme);
  $('#themeColor').setAttribute('content', S.theme === 'dark' ? '#0e1117' : '#f4f0e6');
}

/**
 * Update the live entry character counter.
 */
function updateCharCount() {
  const v = $('#entry').value;
  $('#charCount').textContent = t('entry.charCount', { n: v.length });
}

/* -------------------------------------------------------------------------- *
 * Wiring
 * -------------------------------------------------------------------------- */
/**
 * Bind all static controls and delegated click/keydown handlers.
 */
function wire() {
  $('#brandHome').addEventListener('click', () => {
    if (!$('#manageView').hidden) closeManage();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    $('#entry').focus({ preventScroll: true });
  });
  $('#themeBtn').addEventListener('click', () => {
    S.theme = S.theme === 'dark' ? 'light' : 'dark';
    applyTheme(); save();
  });

  // entry
  $('#entry').addEventListener('input', () => {
    S.entry = $('#entry').value;
    updateCharCount();
    saveSoon();
  });
  $('#entry').addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); analyze(); }
  });
  $('#clearEntry').addEventListener('click', () => {
    $('#entry').value = ''; S.entry = ''; updateCharCount(); save();
    $('#entry').focus();
  });
  $('#entryForm').addEventListener('submit', e => { e.preventDefault(); analyze(); });

  // results
  $('#copyBtn').addEventListener('click', copyAll);
  $('#readBtn').addEventListener('click', openReading);

  // modals
  $$('[data-close]').forEach(el => el.addEventListener('click', () => closeModal(el.getAttribute('data-close'))));
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const sheet = $('#contactSheet');
    if (sheet && !sheet.hidden) { closeContact(); return; }
    const top = openStack[openStack.length - 1];
    if (top) closeModal(top);
    else if (!$('#manageView').hidden) closeManage();
  });
  document.addEventListener('click', e => {
    const manage = e.target.closest('[data-open-manage]');
    if (manage) { openManage(manage.getAttribute('data-open-manage')); return; }
    const del = e.target.closest('[data-del]');
    if (del) {
      const id = del.getAttribute('data-del');
      S.tickets = S.tickets.filter(tk => tk.id !== id);
      save(); renderLedger(); toast(t('toast.ticketRemoved'));
    }
  });

  // reading sheet
  $('#aiBtn').addEventListener('click', () => {
    if (!S.cfg.apiKey) { openSettings(); toast(t('toast.connectFirst')); return; }
    requestAi();
  });
  $('#stopBtn').addEventListener('click', () => { if (aiAbort) aiAbort.abort(); });
  $('#aiCfgBtn').addEventListener('click', openSettings);

  // ai status + share
  $('#connectBtn').addEventListener('click', openSettings);
  $('#statusPill').addEventListener('click', openSettings);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#shareBtn').addEventListener('click', shareApp);
  /* Footer chrome: native share sheet and contact dialog. */
  const footShare = $('#footShare');
  if (footShare) footShare.addEventListener('click', shareApp);
  $$('[data-contact-open]').forEach(el => el.addEventListener('click', openContact));
  $$('[data-close-contact]').forEach(el => el.addEventListener('click', closeContact));
  const contactForm = $('#contactForm');
  if (contactForm) contactForm.addEventListener('submit', submitContact);

  // manage
  $('#manageBtn').addEventListener('click', () => openManage());
  $('#manageBack').addEventListener('click', closeManage);
  $$('#manageSeg .segBtn').forEach(b => b.addEventListener('click', () => showPane(b.getAttribute('data-pane'))));
  $$('#gameSeg .segBtn').forEach(btn => btn.addEventListener('click', () => {
    importGame = btn.getAttribute('data-game');
    $$('#gameSeg .segBtn').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    $('#drawsInput').placeholder = t(importGame === 'four' ? 'archive.phFour' : 'archive.phToto');
  }));
  $('#addDraws').addEventListener('click', addDraws);
  $('#sampleBtn').addEventListener('click', sampleHistory);
  $('#clearHist').addEventListener('click', () => {
    if (!S.hist.four.length && !S.hist.toto.length) { histNote(t('archive.alreadyEmpty')); return; }
    if (!confirm(t('archive.clearConfirm'))) return;
    S.hist = { four: [], toto: [], sample: false };
    save(); renderArchive(); renderNumbers(); histNote(t('archive.cleared'), 'ok');
  });

  // ledger
  $('#tkGroup').addEventListener('change', () => {
    const on = $('#tkGroup').checked;
    $('#groupFields').hidden = !on;
    if (on && !$$('#peopleList .pRow').length) {
      addPersonRow('', '');
      addPersonRow('', '');
    }
    updateGroupMeta();
  });
  $('#addPerson').addEventListener('click', () => addPersonRow('', ''));
  $('#splitEven').addEventListener('click', splitEven);
  $('#tkStake').addEventListener('input', updateGroupMeta);
  $('#ticketForm').addEventListener('submit', e => {
    e.preventDefault();
    const stake = num($('#tkStake').value);
    const won = num($('#tkWon').value);
    const errEl = $('#ticketErr');
    if (stake <= 0 && won <= 0) {
      errEl.className = 'fine err';
      errEl.textContent = t('ledger.errorStake');
      return;
    }
    let group = null;
    if ($('#tkGroup').checked) {
      group = readPeople();
      if (!group.length) {
        errEl.className = 'fine err';
        errEl.textContent = t('ledger.errorNoPerson');
        return;
      }
    }
    errEl.className = 'fine err';
    errEl.textContent = '';
    S.tickets.push({
      id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      date: $('#tkDate').value || todayISO(),
      game: $('#tkGame').value,
      stake: +stake.toFixed(2),
      won: +won.toFixed(2),
      note: $('#tkNote').value.trim(),
      group: group
    });
    save(); resetTicketForm(); renderLedger();
    toast(t('toast.ticketAdded'));
  });
  $('#clearTickets').addEventListener('click', () => {
    if (!S.tickets.length) { toast(t('ledger.emptyAlready')); return; }
    if (!confirm(t('ledger.clearConfirm'))) return;
    S.tickets = [];
    save(); renderLedger(); toast(t('toast.ledgerCleared'));
  });

  // settings
  $('#settingsForm').addEventListener('submit', e => {
    e.preventDefault();
    S.cfg = readCfgForm();
    save(); closeModal('settings');
    updateAiChrome();
    renderReading();
    toast(t(S.cfg.apiKey ? 'toast.aiSaved' : 'toast.savedLocal'));
  });
  $('#testCfg').addEventListener('click', testConnection);
  $('#fetchModels').addEventListener('click', fetchModels);
  $('#toggleKey').addEventListener('click', () => {
    const input = $('#cfgKey');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('#toggleKey').textContent = t(show ? 'settings.hide' : 'settings.show');
  });
  $('#cfgUrl').addEventListener('input', () => {
    $('#cfgResolved').textContent = resolveEndpoint($('#cfgUrl').value) || '—';
  });
  $('#cfgTemp').addEventListener('input', () => { $('#tempOut').textContent = Number($('#cfgTemp').value).toFixed(1); });
}



/* -------------------------------------------------------------------------- *
 * Footer contact sheet — shared chrome, posts to the same relay as other AIKit apps.
 * -------------------------------------------------------------------------- */
/** Open the contact sheet and focus its first field. */
function openContact() {
  const sheet = $('#contactSheet');
  if (!sheet) return;
  const status = $('#contactStatus');
  status.hidden = true;
  status.textContent = '';
  status.className = 'cStatus fine';
  sheet.hidden = false;
  const name = $('#cfName');
  if (name) name.focus();
}

/** Close the contact sheet. */
function closeContact() {
  const sheet = $('#contactSheet');
  if (sheet) sheet.hidden = true;
}

/** Validate the contact form and POST it to the AIKit relay. */
async function submitContact(ev) {
  ev.preventDefault();
  const form = $('#contactForm');
  const btn = $('#cfSend');
  if (!form || !btn || btn.disabled) return;
  const status = $('#contactStatus');
  const say = (msg, ok) => {
    status.hidden = false;
    status.textContent = msg;
    status.className = 'cStatus fine ' + (ok ? 'ok' : 'err');
  };
  const name = $('#cfName').value.trim();
  const email = $('#cfEmail').value.trim();
  const message = $('#cfMessage').value.trim();
  if (!name) { say(t('contact.needName'), false); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { say(t('contact.needEmail'), false); return; }
  if (message.length < 10) { say(t('contact.tooShort'), false); return; }

  btn.disabled = true;
  const label = btn.querySelector('span');
  const before = label ? label.textContent : '';
  if (label) label.textContent = t('contact.sending');
  const body = new URLSearchParams({
    name: name, email: email, message: message,
    /* honeypot: bots fill this hidden field, humans never see it */
    website: form.querySelector('[name="website"]').value || ''
  });
  try {
    const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) { form.reset(); say(t('contact.sent'), true); }
    else say(t('contact.failed'), false);
  } catch (e) { say(t('contact.failed'), false); }
  finally { btn.disabled = false; if (label) label.textContent = before; }
}

/* -------------------------------------------------------------------------- *
 * Language picker — chrome shared by the four localized pages.
 * -------------------------------------------------------------------------- */
/**
 * Wire #langSelect: mark the current page, open/close the menu on click,
 * close on outside click or Escape, and navigate to the chosen page.
 */
function wireChrome() {
  const langSelect = $('#langSelect');
  if (!langSelect) return;
  const langBtn = langSelect.querySelector('.lang-btn');
  const langMenu = langSelect.querySelector('.lang-menu');
  const items = Array.from(langMenu.querySelectorAll('li'));
  const full = langBtn.querySelector('.lang-full');
  const code = langBtn.querySelector('.lang-code');
  const current = location.pathname.split('/').pop() || 'index.html';

  items.forEach(li => {
    const on = li.dataset.value === current;
    li.setAttribute('aria-selected', String(on));
    if (on) { full.textContent = li.dataset.full; code.textContent = li.dataset.code; }
  });
  const close = () => { langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); };
  langBtn.addEventListener('click', e => {
    e.stopPropagation();
    const open = langMenu.hidden;
    langMenu.hidden = !open;
    langBtn.setAttribute('aria-expanded', String(open));
  });
  items.forEach(li => li.addEventListener('click', () => { location.href = li.dataset.value; }));
  document.addEventListener('click', e => { if (!langSelect.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
}

/**
 * Restore saved state, render the initial views and wire the controls.
 */
function init() {
  applyTheme();
  updateAiChrome();
  if (S.entry) { $('#entry').value = S.entry; updateCharCount(); }
  $('#tkDate').value = todayISO();
  if (S.reading) {
    $('#result').hidden = false;
    renderNumbers();
    renderReading();
  }
  wire();
  wireChrome();
  showPane(S.pane);
}

init();
