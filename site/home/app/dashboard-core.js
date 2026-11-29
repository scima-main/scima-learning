'use strict';
/* ═══════════════════════════════════════════════════════════════
   dashboard-core.js — MUST load first of the dashboard-*.js files.

   Was previously the top of one 6,200-line dashboard.js; split into
   dashboard-core/home/decks/study/capture/library/analytics/settings/tracker/
   bootstrap.js (loaded in that order in dashboard.html) for maintainability —
   see documentation/fixes-and-improvements.txt for the rationale. All ten
   files share one global scope (plain <script> tags, no bundler), same as
   srs-core.js/translate-shared.js/popup-logic.js elsewhere in this codebase.
   Only two things about load order actually matter:
     1. This file must load first — it defines `state`, `store`, and the
        generic helpers (el, btn, showToast, the color picker, the command
        palette, navigate/renderView/renderSidebar) every other file uses.
     2. dashboard-bootstrap.js must load last — it's the only one of the ten
        with real top-level executing code (the storage.onChanged listener,
        the final `init()` call that actually starts the app). Every other
        file only *defines* functions, so their relative order doesn't matter.

   Contains: DEBUG flag, NAV_ITEMS, the multi-page site router constants
   (VIEW_ROUTES/CURRENT_PAGE/ROOT_REL/PAGE_VIEWS), state, store (chrome.storage/
   localStorage abstraction + the tracker write-lock), generic DOM/string
   helpers, the colour picker, XP/streak helpers, scope-set helpers (shared by
   Study), the command palette, and the router
   (navigate/renderView/renderSidebar + the cross-page gotoViewPage()/
   nav-handoff seam used by the split .html site build).
═══════════════════════════════════════════════════════════════ */

// Sets are always-on regardless of DEBUG: console.error() calls inside catch blocks
// (real, unexpected failures — useful in a bug report's console even in production).
// Everything gated behind DEBUG below is leftover step-by-step tracing from
// developing a specific feature, not intended to run for every user forever.
const DEBUG = false;

// Six nav tabs = six pages. Quests is merged into the Analytics page (the
// merged view stays reachable through the in-page tab bar and #quests deep
// links). The old Capture view was retired: its AI generation flow lives in
// the Create Deck modal's ✨ AI Capture tab, and manual single-card entry
// already existed in the deck detail's "+ Add Card" (Quick Add was a
// duplicate of it). The Mark Tracker's six stub tabs were removed with the
// tracker route — they only ever rendered "isn't in this build yet".
// Order here is just the *fallback* — the effective order/visibility a user
// sees comes from state.settings.navOrder / hiddenTabs (customizable in
// Settings → Navigation, see getOrderedNavItems()/getVisibleNavItems()).
/* Icon fields name symbols in the shared SVG set (assets/svg/, rendered via
   shared/icons.js). User-chosen emoji (deck/folder glyphs) flow through the
   same renderers and are detected by scIsIconName() — names are kebab-case,
   emoji are not. */
const NAV_ITEMS = [
  { id: 'home',      icon: 'home',      label: 'Home'      },
  { id: 'decks',     icon: 'books',     label: 'Decks'     },
  { id: 'study',     icon: 'brain',     label: 'Study'     },
  { id: 'library',   icon: 'book-open', label: 'Library'   },
  { id: 'analytics', icon: 'chart-bar', label: 'Analytics' },
  { id: 'community', icon: 'globe',     label: 'Community' },
  { id: 'settings',  icon: 'gear',      label: 'Settings'  },
  { id: 'about',     icon: 'help',      label: 'About'     },
];
const NAV_ITEMS_DEFAULT_ORDER = NAV_ITEMS.map(n => n.id);

// Per-view icon/label for the in-page tab bar on merged pages
// (Analytics⇄Quests).
const VIEW_TABS = {
  home:      { icon: 'home',      label: 'Home'      },
  decks:     { icon: 'books',     label: 'Decks'     },
  study:     { icon: 'brain',     label: 'Study'     },
  library:   { icon: 'book-open', label: 'Library'   },
  analytics: { icon: 'chart-bar', label: 'Analytics' },
  quests:    { icon: 'target',    label: 'Quests'    },
  community: { icon: 'globe',     label: 'Community' },
  settings:  { icon: 'gear',      label: 'Settings'  },
  about:     { icon: 'help',      label: 'About'     },
};

// ── Multi-page site router constants ─────────────────────────────────
// Site build: the dashboard is split across workflow routes — one directory
// per destination, each with an index.html carrying only the script slice
// its views need (see the landing folder's index.html header for the full
// route/manifest map):
//
//   /            Home + #community           (landing index.html; Community
//                                             lives in this document at the
//                                             #community hash — the legacy
//                                             standalone /community/ mount is
//                                             deprecated — and is entered only
//                                             via the nav tab: no in-page bar)
//   /study/      Decks + Study               (the flashcard core — the most
//                                             jumped-between pair, so they
//                                             switch in-page, no reload)
//   /capture/    redirect stub → /decks/     (Capture view retired)
//   /insights/   Analytics + Quests
//   /settings/   Settings
//   /tracker/    the six Mark Tracker views
//
// Routes are plain directories inside the landing folder, so they work under
// ANY mount prefix with zero extra config: the FastAPI backend serves the
// folder both at the domain root and (legacy) at /dashboard/, and every URL
// this router builds is relative — /study/ and /dashboard/study/ both work,
// and a user never gets bounced between the two URL families.
// Each page declares itself via a tiny inline script that runs before this
// file:  window.SCIMA_PAGE = { id, root, views }  where `root` is the
// relative path from the page back to the landing folder ('' at the landing
// root, '../' inside a route directory) and `views` are the nav ids it hosts.
// Extension build: dashboard.html has no SCIMA_PAGE declaration, so
// PAGE_VIEWS falls back to *every* nav id and ROOT_REL to '' — every
// navigate() stays an in-page view switch and none of the cross-page
// machinery below ever runs, exactly like before the split.
const VIEW_ROUTES = {
  home: '',
  decks: 'decks',
  study: 'study',
  library: 'library',
  analytics: 'analytics',
  quests: 'analytics',   // Quests merged into the Analytics page
  games: 'games',        // hidden pre-launch Arcade route (direct URL only)
  packs: 'packs',        // hidden Packs route (official pack downloads, direct
                         // URL only); #packs/<pack> deep-links one pack's detail
  community: '',         // Community lives in the landing document at
                         // /#community (the old standalone /community/ mount
                         // is deprecated); entry is the nav tab or a
                         // /#community/<deckId> deep link — the landing page
                         // renders no in-page tab bar for it
  settings: 'settings',
  about: 'about',
};
// Stable per-route id — keys the sessionStorage page-memory slot, so the
// same logical page shares its memory under both URL families. Falls back
// to pathname sniffing for pages without SCIMA_PAGE (extension dashboard).
const CURRENT_PAGE = (typeof window !== 'undefined' && window.SCIMA_PAGE?.id)
  ? window.SCIMA_PAGE.id
  : (() => {
      const f = location.pathname.split('/').filter(Boolean).pop() || '';
      return /\.html?$/i.test(f) ? f : (f || 'index.html');
    })();
// Relative path from the current page to the landing folder root. When the
// inline declaration is missing (stale-cache mix), sniff it from the route
// via scAssetRoot() — a '' fallback here made cross-page jumps build
// landing-relative URLs against the CURRENT route (/#home from /decks/
// became /decks/#home, Community opened as an empty hash on the wrong page).
const ROOT_REL = (typeof window !== 'undefined' && typeof window.SCIMA_PAGE?.root === 'string')
  ? window.SCIMA_PAGE.root
  : ((typeof scAssetRoot === 'function') ? scAssetRoot() : '');
// Views hosted by the current page. Without a SCIMA_PAGE declaration (e.g.
// a single-document build like the extension's dashboard.html) fall back to
// *every* view, so navigate()/renderView() never leave the page.
const PAGE_VIEWS = (typeof window !== 'undefined' && window.SCIMA_PAGE
    && Array.isArray(window.SCIMA_PAGE.views) && window.SCIMA_PAGE.views.length)
  ? window.SCIMA_PAGE.views
  // Fallbacks when the inline SCIMA_PAGE declaration never ran: the
  // extension's single document genuinely hosts every view, but on the site
  // a missing declaration must degrade to THIS PAGE's views (derived from
  // the sniffed CURRENT_PAGE) — falling back to every view used to render
  // the whole eleven-tab bar across the top of the page whenever a stale
  // cache mix dropped the inline script.
  : (typeof location !== 'undefined' && location.protocol === 'chrome-extension:')
    ? Object.keys(VIEW_ROUTES)
    : Object.keys(VIEW_ROUTES).filter(v => VIEW_ROUTES[v] === (CURRENT_PAGE === 'home' ? '' : CURRENT_PAGE));

const state = {
  decks: [],
  folders: [],
  sources: [],
  trackerState: null,
  streak: 0,
  lastStreakDate: null,
  reviewHistory: [],
  achievements: [],
  settings: {
    dailyGoal: 20, newCardsPerDay: 10,
    gapPercent: 20, gapMax: 4,   // Fill in the Gaps: automatic blank density / cap
    autoNextSeconds: 0,        // graded answer → manual Next; >0 = visible countdown
    algorithm: 'fsrs', autoSuspend: true, leechThreshold: 8,
    tts: false, dyslexia: false, highContrast: false, notifications: true, powerSaving: false,
    defineLang: 'en', showPinyin: true, singleWordDefinition: true,
    // PDF reader/import (Settings → Library & Reading). pdfAutoLoad: render the next pages as you near the end
    // instead of the Load-more button. pdfSpread/pdfSpreadCover: facing-page layout, page 1 alone so even pages
    // are on the left. pdfRecoverMath: on import, rebuild equations as LaTeX where the PDF allows it.
    pdfAutoLoad: false, pdfSpread: false, pdfSpreadCover: false, pdfRecoverMath: true,
    // Local LLM card generation (the ✨ AI Capture tab (Create Deck modal)) — talks to an OpenAI-
    // compatible chat-completions server running on the user's own machine (LM
    // Studio, Ollama's OpenAI-compat endpoint, llama.cpp server, etc.), never a
    // hosted API, so there's no key to store. 1234 is LM Studio's default port.
    aiEndpoint: 'http://127.0.0.1:1234', aiModel: '', aiJsonMode: false,
    // Fine-tuned model mode (the ✨ AI Capture tab → "Use fine-tuned
    // flashcard model" toggle). OFF by default. When ON, generateCardsFromText()
    // swaps the normal system+user prompt for the compact FT_PROMPT_TEMPLATE
    // below and (optionally) a separate model id, instead of the long
    // hand-written prompts — see getFineTunedPrompt() further down.
    aiFineTuned: false, aiFineTunedModel: '',
    // 'api' = call aiEndpoint directly (default, above); 'manual' = Capture's
    // "Copy / Paste" mode — build the same prompt but hand it to the user to
    // paste into any chat-based AI (ChatGPT, Claude.ai, Gemini, etc.) instead
    // of calling a local server, then parse whatever they paste back. See
    // buildManualPromptText()/parseManualAIReply() below and the mode toggle
    // in dashboard-capture.js's renderAIGenerate().
    aiCaptureMode: 'api',
    theme: { ...DEFAULT_THEME },          // few reused colors: bg/surface/text/muted/gradient1(blue)/gradient2(pink)
    themeSchedule: { ...DEFAULT_SCHEDULE }, // timed auto-switching — see shared.js resolveScheduledTheme()
    customPresets: [],                     // user-made presets: [{ key, name, theme }] — importable/exportable
    navOrder: [...NAV_ITEMS_DEFAULT_ORDER], // tab order, customizable in Settings → Navigation
    hiddenTabs: [],                       // tabs tucked into the sidebar's hidden-tabs drawer
    onboarding: { completed: false, step: 0, version: 1 }, // guided tour — see dashboard-onboarding.js
  },
  view: 'home',
  studyScope: [{ type: 'all', id: null }],
  recentStudyScopes: [], // persisted quick-access list — see pushRecentScope()
  // ── Study "refine": an extra, finer-grained filter layered on top of
  // studyScope (see applyStudyRefine() below). Not persisted to storage —
  // deliberately resets to 'all' on every dashboard load/reload, same as
  // studySession itself, since it's a one-off narrowing rather than a
  // durable scope choice the way studyScope/recentStudyScopes are.
  //   mode: 'all' | 'cards' | 'stale' | 'ease'
  //   cardIds: explicit hand-picked card ids, used when mode==='cards'
  //   n: how many cards to take, used when mode==='stale' or 'ease'
  //   easeDir: 'hardest' (lowest ease first) | 'easiest' (highest ease first),
  //            used when mode==='ease'
  studyRefine: { mode: 'all', cardIds: [], n: 20, easeDir: 'hardest' },
  deckNav: { view: 'subjects', subjectKey: null, folderId: null },
};

// Serializes all writes to the SCIMATracker storage key. Without this,
// saveTrackerState() (a full-snapshot overwrite of state.trackerState) and
// store.addXPToTracker() (its own independent read-modify-write, called right after
// a study session ends) could interleave — e.g. logging GCSE marks on the tracker
// page at the same moment a study session's XP award lands — and one write would
// silently stomp the other, dropping XP with no error and no trace. Every caller
// below now goes through withTrackerWriteLock(), so a second call always waits for
// the first to fully finish before it starts its own read+write.
let _trackerWriteChain = Promise.resolve();
function withTrackerWriteLock(fn) {
  const result = _trackerWriteChain.then(fn, fn);
  _trackerWriteChain = result.then(() => {}, () => {}); // never lets one failure wedge the chain
  return result;
}

// ── Storage adapter (Phase 0, Step 1) ────────────────────────────────
// Site build: chrome.storage.local never exists here, so isExtension is
// always false and every branch below always takes the localStorage path.
// The chrome.storage.local branches are kept (not deleted) so this same
// file still works unmodified inside the extension build — this is the
// single seam Phase 1 (blobStore, cross-tab sync, etc.) builds on top of.
const isExtension = typeof chrome !== 'undefined' && !!chrome?.storage?.local;

/** Persists the whole tracker state (subjects, config.customSubjects, XP,
 *  predicted grades) under the SCIMATracker key.
 *
 *  This had no site-build writer at all: the Mark Tracker view that used to own
 *  it wasn't ported, and store.addXPToTracker() below only ever read-modify-
 *  writes `totalXP`. Everything else in trackerState — notably
 *  config.customSubjects, which is where subjects live (see shared.js's
 *  getEffectiveSubjects) — was memory-only and vanished on the next page load.
 *  Goes through the same write lock as addXPToTracker() so the two can't
 *  interleave and stomp each other (see the comment above it). */
function saveTrackerState() {
  return withTrackerWriteLock(async () => {
    const t = sanitizeState(state.trackerState);
    state.trackerState = t;
    if (isExtension && chrome?.storage?.local) {
      try { return await new Promise(res => chrome.storage.local.set({ SCIMATracker: t }, res)); }
      catch (e) { console.warn('[SCIMA] chrome.storage.local.set(SCIMATracker) failed, falling back to localStorage:', e); }
    }
    try { localStorage.setItem('SCIMATracker', JSON.stringify(t)); }
    catch (e) { console.warn('[SCIMA] localStorage SCIMATracker save failed \u2014 subject changes were NOT persisted:', e); }
  });
}

const store = {
  async load() {
    if (isExtension) {
      try {
        return await new Promise(res =>
          chrome.storage.local.get(['mf_state', 'SCIMATracker'], d =>
            res({ mf: d.mf_state || {}, tracker: d.SCIMATracker || {} })
          )
        );
      } catch (e) { console.warn('[SCIMA] chrome.storage.local.get failed, falling back to localStorage:', e); }
    }
    try {
      return {
        mf: JSON.parse(localStorage.getItem('mf_state') || '{}'),
        tracker: JSON.parse(localStorage.getItem('SCIMATracker') || '{}'),
      };
    } catch (e) { console.warn('[SCIMA] localStorage read failed, starting fresh:', e); return { mf: {}, tracker: {} }; }
  },
  async saveMF(data) {
    if (isExtension) {
      try { return await new Promise(res => chrome.storage.local.set({ mf_state: data }, res)); }
      catch (e) { console.warn('[SCIMA] chrome.storage.local.set failed, falling back to localStorage:', e); }
    }
    try { localStorage.setItem('mf_state', JSON.stringify(data)); }
    catch (e) { console.warn('[SCIMA] localStorage save failed — data was NOT saved:', e); }
  },
  async addXPToTracker(amount) {
    return withTrackerWriteLock(async () => {
      if (isExtension) {
        try {
          return await new Promise(res => {
            chrome.storage.local.get('SCIMATracker', d => {
              const t = d.SCIMATracker || state.trackerState || {};
              t.totalXP = (t.totalXP || 0) + amount;
              state.trackerState = t;
              chrome.storage.local.set({ SCIMATracker: t }, res);
            });
          });
        } catch (e) { console.warn('[SCIMA] chrome.storage.local addXPToTracker failed, falling back to localStorage:', e); }
      }
      try {
        // `|| '{}'` only covers a missing key — a stored literal "null" parses
        // to null and the next line would throw, silently dropping the award.
        const t = JSON.parse(localStorage.getItem('SCIMATracker') || '{}') || {};
        t.totalXP = (t.totalXP || 0) + amount;
        state.trackerState = t;
        localStorage.setItem('SCIMATracker', JSON.stringify(t));
      } catch (e) { console.warn('[SCIMA] localStorage fallback addXPToTracker also failed — XP was NOT saved:', e); }
    });
  },
};

let saveTimer = null;
// Single source of truth for what a save writes — used by both the debounced
// scheduleSave() and the synchronous flushSave() below, so a flush lands
// exactly the same payload the debounce would have.
function buildMFPayload() {
  return {
    // Full-schema envelope (shared/scima-schema.js) — storage and account
    // exports are the 'full' grade. Guarded constant so this file still runs
    // in builds that don't load scima-schema.js.
    $schema: 'scima', schema: 'full',
    schemaVersion: (typeof SCIMA_SCHEMA_VERSION !== 'undefined' ? SCIMA_SCHEMA_VERSION : 1),
    kind: 'account',
    decks: state.decks, folders: state.folders, sources: state.sources,
    libraryFolders: state.libraryFolders||[],
    streak: state.streak, lastStreakDate: state.lastStreakDate, reviewHistory: state.reviewHistory,
    achievements: state.achievements, settings: state.settings,
    recentStudyScopes: state.recentStudyScopes,
    sessionLog: state.sessionLog||[],
  };
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    store.saveMF(buildMFPayload());
  }, 600);
}
// Writes any pending debounced save immediately. The multi-page site build
// needs this before every cross-page navigation (and on pagehide): the 600ms
// debounce was tuned for a single-page app that never unloads mid-edit, but a
// real page navigation kills pending timers — without the flush, whatever the
// user did in the last 600ms (a pin toggle right before clicking Study, a
// tutorial step number, …) would silently vanish. force=true writes even with
// no timer pending (used for the guided tour, which deliberately never calls
// scheduleSave() itself — see _advance() in dashboard-onboarding.js).
function flushSave(force = false) {
  if (!saveTimer && !force) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  store.saveMF(buildMFPayload());
}

function uid(p = 'id') { return `${p}_${Date.now()}_${Math.random().toString(36).slice(2,7)}`; }

/** SHA-256 of a UTF-8 string → lowercase hex. Used to fingerprint source content. */
async function hashContent(text) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  } catch(e) { return null; }
}

/** Convert a blob: URL to a data: URL (base64). Returns null on failure. */
async function blobToDataUrl(blobUrl) {
  try {
    const resp = await fetch(blobUrl);
    const blob = await resp.blob();
    return await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
  } catch(e) { return null; }
}

/** Replace all blob: src/href attributes in an HTML string with data: URLs. */
async function blobUrlsToDataUrls(html) {
  const blobUrls = new Set();
  const blobRe = /blob:[^\s"')>]+/g;
  for (const m of html.matchAll(blobRe)) blobUrls.add(m[0]);
  const map = {};
  await Promise.all([...blobUrls].map(async url => {
    const data = await blobToDataUrl(url);
    if (data) map[url] = data;
  }));
  return html.replace(blobRe, m => map[m] || m);
}
/** Count + noun with correct pluralisation, locale-formatted:
    nOf(1,'card') → "1 card", nOf(1200,'card') → "1,200 cards";
    irregulars via third arg: nOf(2,'entry','entries'). */
function nOf(count, singular, plural) {
  const n = Number(count) || 0;
  return `${n.toLocaleString()} ${n === 1 ? singular : (plural || singular + 's')}`;
}
function escHtml(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

// LANGS / translateText / fetchPinyin now live in translate-shared.js, loaded via
// <script> in dashboard.html immediately before this file — previously a full
// duplicate copy of content.js's versions (see translate-shared.js for why they'd
// drifted apart and which behaviour was kept).

// Looks up `term` against the user's preferences:
//  - Chinese characters → pinyin + translation (if "Show Pinyin" is enabled)
//  - a single word in a space-delimited script (Latin/Cyrillic/Arabic/etc., i.e. not
//    Han) → a definition in the word's OWN language (if "Single-Word Definitions" is
//    enabled), rather than translating it
//  - everything else (phrases, or the toggles above are off) → a dictionary
//    definition if the text is already in the target language, otherwise a
//    translation into the target language
// Returns { kind: 'pinyin'|'definition'|'translation', back, hint, pinyin? }
async function defineTerm(term, targetLang, opts = {}) {
  const { showPinyin = true, singleWordDefinition = true } = opts;
  const isHan = /\p{Script=Han}/u.test(term);
  const { translated, sourceLang } = await translateText(term, targetLang);

  if (isHan && showPinyin) {
    const pinyin = await fetchPinyin(term).catch(() => null);
    return { kind: 'pinyin', pinyin, back: translated, hint: pinyin ? `Pinyin: ${pinyin}` : `Translated from ${LANGS[sourceLang] || sourceLang}` };
  }

  const isSingleWord = !isHan && term.trim().split(/\s+/).filter(Boolean).length === 1;
  if (isSingleWord && singleWordDefinition) {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/${sourceLang}/${encodeURIComponent(term)}`);
    const json = res.ok ? await res.json() : null;
    const m = json?.[0]?.meanings?.[0];
    if (m?.definitions?.[0]?.definition) {
      return { kind: 'definition', back: m.definitions[0].definition, hint: `${m.partOfSpeech ? m.partOfSpeech + ' · ' : ''}${LANGS[sourceLang] || sourceLang}` };
    }
    // No dictionary entry in the word's own language — fall through to translation below.
  }

  const sameLang = sourceLang.split('-')[0] === targetLang.split('-')[0];
  if (sameLang) {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/${targetLang}/${encodeURIComponent(term)}`);
    const json = res.ok ? await res.json() : null;
    const m = json?.[0]?.meanings?.[0];
    return { kind: 'definition', back: m?.definitions?.[0]?.definition || 'No definition found.', hint: m?.partOfSpeech || '' };
  }
  return { kind: 'translation', back: translated, hint: `Translated from ${LANGS[sourceLang] || sourceLang}` };
}

// ── Local LLM card generation (the ✨ AI Capture tab (Create Deck modal)) ──────────────
// Talks to whatever OpenAI-chat-completions-compatible server is running on
// the user's own machine (state.settings.aiEndpoint, default LM Studio's
// http://127.0.0.1:1234 — see dashboard-core.js's `state` above and the
// "Server Address" field in dashboard-settings.js). Nothing ever leaves the
// user's machine and there's no API key to store.
//
// Two generation modes, toggled by state.settings.aiJsonMode (the "Text" /
// "JSON Schema" button in dashboard-capture.js's AI Generate panel):
//
//  - Text mode (default): we don't ask the model for JSON at all.
//    Small/quantized local models are unreliable JSON writers — a single
//    stray trailing comma or unescaped quote throws away the whole batch —
//    but they're quite reliable at repeating a simple "Card1 / Front: ... /
//    Back: ..." template, which parseAICardText() (shared.js) parses back
//    out. A garbled individual card just gets dropped instead of failing
//    the entire response.
//  - JSON mode: sends LM Studio/llama.cpp's OpenAI-compatible
//    `response_format: { type: 'json_schema', json_schema: {...} }` (see
//    AI_CARD_JSON_SCHEMA below) so the server itself constrains decoding to
//    valid JSON matching the schema — useful for models that are good at
//    following a schema but bad at the freeform template, or just because
//    the server enforces the shape instead of hoping the model complies.
//    Not every local server supports response_format (Ollama's OpenAI-
//    compat endpoint largely ignores it, older llama.cpp builds error on
//    unknown fields), so this is opt-in rather than the default.
//    parseAIJSONCards() (shared.js) parses the result, with the same
//    drop-the-bad-card-not-the-batch tolerance as text mode.

// Strips a trailing slash so callers can freely do `${endpoint}/v1/...`.
function normalizeAIEndpoint(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function getAISystemPrompt() {
  return `
You are a flashcard generation engine.

Convert ONLY the provided study material into flashcards.

OUTPUT FORMAT:
Output ONLY flashcards in this exact format:

Card1

Front: <short question or term>
Back: <concise answer>
Hint: <optional clue>
Tags: <optional topics>

Card2

Front: ...
Back: ...

STRICT RULES:
- The first line MUST be exactly "Card1".
- Every card starts with Card<number> on its own line.
- Every card MUST have Front: and Back:.
- Do not output anything except cards.
- No explanations, summaries, markdown, JSON, or code blocks.
- Use exactly these field names: Front:, Back:, Hint:, Tags:.

CONTENT RULES:
- Use ONLY facts explicitly stated in the source.
- Do not add outside knowledge or invent details.
- Each card tests ONE specific idea.
- Split multi-part facts into separate cards.
- Prefer important concepts over minor details.
- Keep Front short and specific.
- Keep Back concise and complete.
- Avoid essays and long explanations.
- Only include Hint if it improves recall.
- Only include Tags if useful.

LIST / MULTI-ANSWER QUESTIONS:
- If a question genuinely has several distinct correct answers that must ALL
  be recalled to count as fully correct (e.g. "Name the three branches of
  government", "List the products of photosynthesis"), put each individual
  answer on its own line after "Back:", one item per line, in any order.
- Do NOT prefix those lines with "-", "*", numbers, or any other bullet
  marker — plain text only, one answer per line.
- Do NOT use this for a single answer that merely has multiple words or a
  multi-sentence explanation — that still goes on one line.
- Most cards will have exactly one line under Back:. Only use multiple lines
  when the question truly asks for a list of separate items.

Before responding:
- Check the first line is Card1.
- Check every card has Front and Back.
- Check every answer comes from the source material.
`;
}

// The JSON Schema sent as `response_format.json_schema.schema` in JSON mode.
// Matches the shape parseAIJSONCards() (shared.js) expects back: a top-level
// object with a `cards` array. `additionalProperties:false` + `required` on
// both levels is what LM Studio's structured-output engine (and OpenAI's)
// use to actually constrain decoding, not just validate after the fact.
const AI_CARD_JSON_SCHEMA = {
  name: 'flashcards',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      cards: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            f: {
              type: 'string',
              description: 'Front: short question testing one idea.'
            },
            b: {
              type: 'string',
              description: 'Back: concise answer supported by the source. If the question has several distinct required answers (a list), separate them with \\n, one per line, no bullets.'
            },
            h: {
              type: 'string',
              description: 'Hint: optional recall clue, otherwise empty string.'
            },
            t: {
              type: 'array',
              items: {
                type: 'string'
              },
              description: 'Tags: short topic labels, empty array if none.'
            }
          },
          required: [
            'f',
            'b',
            'h',
            't'
          ],
          additionalProperties: false
        }
      }
    },
    required: [
      'cards'
    ],
    additionalProperties: false
  }
};

function getAISystemPromptJSON() {
  return `
You are an expert flashcard generator.

Convert the provided study material into high-quality revision flashcards.
Return ONLY valid JSON matching the schema AFTER the </think> tag (or after the reasoning is complete). No markdown, explanations, or extra text.

Rules:
- Use ONLY information explicitly present in the source.
- Use terminology commonplace in the subject e.g. "annihilate" not "destroy" in matter-antimatter annihilation; pay attention to wording, as flashcards are used for learning from.
- Do not add external facts, context, examples, or corrections.
- Prioritize core concepts, definitions, mechanisms, equations, discoveries, and important relationships.
- Ignore minor dates, names, and historical details unless they are central to understanding the topic.
- Each card must test exactly ONE idea.
- Never combine multiple questions into one card.
- Split lists, processes, and multi-step explanations into separate cards where useful.

Card style:
- Front: short natural question.
- Back: direct answer containing only the necessary information.
- **UNDER 20 WORDS unless the extra words are ESSENTIAL**
- Avoid repeating the question in the answer.
- Avoid phrases like "according to the text".
- Do not write paragraphs.
- Hint: use only if it improves recall, otherwise "".
- Tags: 1-3 short topic labels.

List / multi-answer questions:
- If a question genuinely has several distinct correct answers that must ALL
  be recalled to count as fully correct (e.g. "Name the three branches of
  government"), put each individual answer on its own line inside the "back"
  string (use "\\n" between them), with NO bullet/number markers — plain
  text, one answer per line.
- Most cards should have a single-line back. Only use multiple lines when
  the question truly asks for a list of separate items, not for a
  multi-sentence explanation.

Quality filter:
- Remove redundant cards.
- **Remove trivial facts, dates, contributors.**
- Remove duplicates.
- Remove cards whose answer is obvious from the question.
- Preserve important technical terminology.
- Every answer must be directly supported by the source.
- **Every answer MUST be longer than three words.**

Prioritize in this order:
1. Core definitions
2. Overarching concepts
3. Fundamental mechanisms
4. Important equations/theories
5. Major discoveries
6. Supporting historical context

Aim for fewer, higher-quality cards rather than exhaustive extraction. Do **NOT** have trivia questions about dates or people unless it is history-related. Single to Multi-answer cards ratio should be approximately 85:15.
`;
}

// ── Fine-tuned mode (the ✨ AI Capture tab → "Use fine-tuned flashcard
// model" toggle, state.settings.aiFineTuned) ──────────────────────────────
// A QLoRA-style fine-tune has (in principle) already learned the flashcard
// task, so instead of the long hand-written system prompts above, this mode
// sends one short, stable cue plus the raw source text. The cue is just a
// consistent textual prefix the model was trained to condition on — it has
// no special effect on its own; it only "does" anything to the extent the
// same string appeared paired with good flashcard output during training.
// Whatever string is used here MUST exactly match what training used, or
// the model is just seeing an unfamiliar prefix.
//
// Everything about the fine-tuned format lives in these few constants/
// functions so it can be changed in one place if the model is retrained
// with a different marker, template, or output schema — nothing below this
// block should ever hard-code the marker string again.

// The stable conditioning cue sent before the source material. Change this
// single value if a future fine-tune is trained with a different marker —
// nothing else needs to change. Not a special token to the extension itself;
// it's just text the model was (or wasn't) trained to recognize.
const FT_MODE_MARKER = '<FLASHCARD_FT>';

// Compact prompt template for fine-tuned mode: marker + "SOURCE:" + the raw
// captured text, deliberately with none of the dozens of rules from
// getAISystemPrompt()/getAISystemPromptJSON() — those are assumed to already
// be baked into the fine-tune. Kept as its own function (rather than inlined
// in generateCardsFromText) so the template shape can change independently
// of the marker itself.
function getFineTunedPrompt(sourceText) {
  return `${FT_MODE_MARKER}\nSOURCE:\n${sourceText}`;
}

// Fine-tuned mode's expected compact reply shape: {"cards":[{"q":"...","a":"..."}]}.
// Not enforced server-side (no response_format schema is sent for this mode,
// since a fine-tune is expected to already comply reliably) — parseAIJSONCards()
// below handles both this compact q/a shape and the extension's normal
// front/back shape, so no separate normalization pass is needed.
const FT_OUTPUT_SCHEMA_NOTE = '{"cards":[{"q":"...","a":"..."}]}';

function buildAIUserPrompt(sourceText, opts = {}) {
  const { count, instructions } = opts;

  let p = count
    ? `Generate approximately ${count} high-quality flashcards`
    : 'Generate high-quality flashcards';

  p += ' using ONLY the study material below.';
  p += ' Prioritize important concepts over minor details.';

  if (instructions && instructions.trim()) {
    p += ` ${instructions.trim()}`;
  }

  p += `\n\n---SOURCE MATERIAL---\n${sourceText}\n---END SOURCE---`;

  return p;
}

// Low-level call to the server's /v1/chat/completions — same request shape
// (POST { model, messages }) as any OpenAI-compatible local server expects.
// `model` is only included if the user set one in Settings; otherwise the
// server falls back to whatever's currently loaded (LM Studio, Ollama, and
// llama.cpp's server all support this).
async function callLocalLLM(messages, opts = {}) {
  const endpoint = normalizeAIEndpoint(state.settings.aiEndpoint);
  if (!endpoint) throw new Error('No AI server address set — add one in Settings → AI Card Generation.');

  const body = { messages, temperature: 0.7, stream: false };
  // Fine-tuned mode uses its own model id when the user has set one (e.g. a
  // separate model loaded in LM Studio/Ollama for the fine-tune), otherwise
  // falls back to the normal aiModel/whatever's currently loaded — same as
  // normal mode.
  const modelOverride = opts.fineTuned ? (state.settings.aiFineTunedModel || state.settings.aiModel) : state.settings.aiModel;
  if (modelOverride) body.model = modelOverride;
  // JSON mode: ask the server to constrain decoding to our schema (LM
  // Studio/llama.cpp's OpenAI-compatible `response_format`). Servers that
  // don't understand the field (e.g. Ollama's OpenAI-compat shim) should
  // just ignore it per the OpenAI request shape, rather than erroring — but
  // see the JSON-mode note in the request handler below if one doesn't.
  if (opts.jsonSchema) body.response_format = { type: 'json_schema', json_schema: opts.jsonSchema };

  let res;
  try {
    res = await fetch(`${endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(aiReachError(endpoint));
  }

  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = j?.error?.message || (typeof j?.error === 'string' ? j.error : ''); } catch (e) {}
    throw new Error(`Server responded ${res.status}${detail ? `: ${detail}` : ''}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('The server returned an empty response.');
  return content.trim();
}

// Pings the configured server so Settings can show a ✓/✕ without the user
// having to run a whole generation first. Tries GET /v1/models (what LM
// Studio/Ollama/llama.cpp all expose) to also surface the loaded model name.
// fetch() against a local http endpoint fails identically (TypeError) whether
// nothing is listening OR the browser vetoed the call, so the old "is the
// server running?" wording misdiagnosed the far more common case on this
// https deployment: CORS allow-lists, Private-Network-Access preflights, or
// 127.0.0.1 meaning "this device" while the server runs on another machine.
function aiReachError(endpoint) {
  let extra = ' — is the local server running?';
  try {
    if (location.protocol === 'https:' && /^http:\/\//i.test(endpoint)) {
      extra = '. If the server IS running, the browser blocked the call: an https page reaching a plain-http local server trips CORS allow-lists and Private-Network-Access preflights, and 127.0.0.1 means "the device running THIS browser", not the server\'s machine. Check the DevTools console for the exact policy error (CORS / private-network / mixed-content), enable CORS for this origin on the server (LM Studio: Developer tab → CORS; Ollama: OLLAMA_ORIGINS), or open the site from the machine the server runs on.';
    }
  } catch (e) {}
  return `Could not reach ${endpoint}` + extra;
}

async function testAIConnection() {
  const endpoint = normalizeAIEndpoint(state.settings.aiEndpoint);
  if (!endpoint) return { ok: false, error: 'No server address set.' };
  try {
    const res = await fetch(`${endpoint}/v1/models`, { method: 'GET' });
    if (!res.ok) return { ok: false, error: `Server responded ${res.status}` };
    const data = await res.json();
    const model = state.settings.aiModel || data?.data?.[0]?.id || '';
    return { ok: true, model };
  } catch (e) {
    return { ok: false, error: aiReachError(endpoint) };
  }
}

// Turns a generated card's `back` into the app's real multi-answer shape
// when the model actually gave a list of distinct answers (see the "LIST /
// MULTI-ANSWER QUESTIONS" rules in the prompts above), rather than leaving
// them jammed into one newline-separated `back` string that the rest of the
// app (getCardAnswers/formatCardBack, dashboard-core.js; the study-mode
// grader; the deck-editor's answer-pool UI, dashboard-decks.js) wouldn't
// recognize as multi-answer at all.
//
// Both generation modes converge on the same convention before reaching
// here: one answer per line within `back`, no bullet markers. This is
// deliberately a post-processing step rather than a change to
// parseAICardText/parseAIJSONCards (shared.js) — those two parsers have
// different jobs (pulling Front/Back/Hint/Tags fields out of two very
// different raw formats) and both already hand back a plain `{front, back,
// hint, tags}` object; this is the one place both paths meet, so it's the
// natural spot to decide "is this actually a list" once, the same way for
// either mode.
//
// A stray bullet/number marker is stripped defensively per line, in case a
// model ignores the "no markers" instruction — this can't be done inside
// parseAICardText's cleanValue(), which only strips a marker from the start
// of the whole (possibly multi-line) string, not from each line.
function splitMultiAnswerBack(back) {
  const MAX_ANSWERS = 12; // matches the deck editor's practical answer-pool size
  const lines = String(back || '')
    .split(/\r\n|\r|\n/)
    .map(l => l.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '').trim())
    .filter(Boolean);
  const seen = new Set();
  const unique = [];
  for (const line of lines) {
    const key = line.toLowerCase();
    if (seen.has(key)) continue; // drop an accidental duplicate answer
    seen.add(key);
    unique.push(line);
  }
  return unique.slice(0, MAX_ANSWERS);
}

// Applies splitMultiAnswerBack() to one generated card and reshapes it into
// a multi-answer card (answerCount/requiredAnswers set, `back` rejoined as
// clean lines) whenever that yields 2+ distinct answers. Single-answer
// cards pass through with `back` merely cleaned up (marker-stripped,
// re-trimmed) so a model that added a stray "- " in front of a normal
// one-line answer doesn't leak it into the card. `requiredAnswers` defaults
// to the full count — "list all of them" — since the AI has no way to know
// a partial-credit threshold was intended; that's still adjustable per-card
// afterward in the deck editor (see minPoolSize()/requiredInput,
// dashboard-decks.js) same as a hand-authored multi-answer card.
function applyMultiAnswerShape(card) {
  const answers = splitMultiAnswerBack(card.back);
  if (answers.length >= 2) {
    return { ...card, back: answers.join('\n'), answerCount: answers.length, requiredAnswers: answers.length };
  }
  return { ...card, back: answers[0] || String(card.back || '').trim() };
}

// Full round trip: source text in → parsed card objects out. Throws on a
// hard failure (server unreachable, bad response); returns an empty `cards`
// array (with `raw` still populated) if the model replied but nothing
// parseable came back, so the caller can show the raw reply for debugging.
async function generateCardsFromText(sourceText, opts = {}) {
  const fineTuned = !!state.settings.aiFineTuned;
  let raw;
  if (fineTuned) {
    // Fine-tuned mode: single compact user message, no system prompt, no
    // response_format schema — see getFineTunedPrompt() above for why.
    const messages = [{ role: 'user', content: getFineTunedPrompt(sourceText) }];
    raw = await callLocalLLM(messages, { fineTuned: true });
  } else {
    const jsonMode = !!state.settings.aiJsonMode;
    const messages = [
      { role: 'system', content: jsonMode ? getAISystemPromptJSON() : getAISystemPrompt() },
      { role: 'user', content: buildAIUserPrompt(sourceText, opts) },
    ];
    raw = await callLocalLLM(messages, jsonMode ? { jsonSchema: AI_CARD_JSON_SCHEMA } : {});
  }
  // parseAIJSONCards() handles both the compact {q,a} shape (fine-tuned mode)
  // and the normal {front,back} shape — see shared.js. Fine-tuned mode is
  // always JSON, regardless of the (normal-mode-only) aiJsonMode toggle.
  const parsed = fineTuned ? parseAIJSONCards(raw) : (state.settings.aiJsonMode ? parseAIJSONCards(raw) : parseAICardText(raw));
  const cards = parsed.map(applyMultiAnswerShape);
  return { cards, raw };
}

// ── "Copy / Paste" mode (the ✨ AI Capture tab (Create Deck modal), mode toggle) ───────────
// The API-mode helpers above talk to a local OpenAI-compatible server. This
// is the alternative for people who don't run one: build the exact same
// prompt as a single block of text, let the user copy it into whatever
// chat-based AI they already use (ChatGPT, Claude.ai, Gemini, a phone app,
// etc.), and parse whatever they paste back with the same
// parseAICardText()/parseAIJSONCards() + applyMultiAnswerShape() pipeline
// generateCardsFromText() uses — so both modes produce identically-shaped
// cards and share every parsing rule/tolerance.
//
// JSON mode has no response_format to lean on here (that's a server-side
// constraint, not something a chat UI exposes), so the schema itself is
// spelled out in the prompt text and the model is trusted to follow it —
// parseAIJSONCards() still tolerates a chatty preamble/```json fence same
// as API mode, which matters more here since chat AIs are more prone to
// adding commentary than a raw completions endpoint is.
function buildManualPromptText(sourceText, opts = {}) {
  if (state.settings.aiFineTuned) {
    // Fine-tuned mode has no chat-AI equivalent really — the whole point is
    // a model trained on this exact short cue — but Copy/Paste mode still
    // needs *something* to copy, so hand back the same compact prompt a
    // capable general chat AI could plausibly follow if given the schema too.
    return `${getFineTunedPrompt(sourceText)}\n\n(Reply with only JSON matching ${FT_OUTPUT_SCHEMA_NOTE})`;
  }
  const jsonMode = !!state.settings.aiJsonMode;
  let prompt = (jsonMode ? getAISystemPromptJSON() : getAISystemPrompt()).trim();
  if (jsonMode) {
    prompt += `\n\nYour entire reply must be valid JSON matching this schema exactly (no markdown, no code fence, no commentary before or after it):\n${JSON.stringify(AI_CARD_JSON_SCHEMA.schema, null, 2)}`;
  }
  prompt += `\n\n${buildAIUserPrompt(sourceText, opts).trim()}`;
  return prompt;
}

// Copies text to the OS clipboard, trying the modern async API first and
// falling back to a hidden-textarea + execCommand('copy') for contexts
// where navigator.clipboard is unavailable or blocked (e.g. non-HTTPS,
// some older Chromium extension pages). Returns true/false rather than
// throwing so callers can show an inline fallback instead of an error.
async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* fall through to the legacy path below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) { return false; }
}

// The "Copy / Paste" mode counterpart to generateCardsFromText() — same
// parse + applyMultiAnswerShape() pipeline, just skipping the network call
// entirely since the reply already exists as pasted/imported text. Never
// throws (there's no request that can fail); an empty `cards` array with
// `raw` populated means "nothing parseable was found in what you pasted",
// same convention as the API path uses for its own empty-parse case.
function parseManualAIReply(raw) {
  // Fine-tuned mode is always JSON (same q/a-tolerant parser as the API
  // path) regardless of the normal-mode-only aiJsonMode toggle.
  const jsonMode = state.settings.aiFineTuned || !!state.settings.aiJsonMode;
  const parsed = jsonMode ? parseAIJSONCards(raw) : parseAICardText(raw);
  const cards = parsed.map(applyMultiAnswerShape);
  return { cards, raw };
}

// Image/Emoji helpers
function readImageFile(file){return new Promise(function(res,rej){var r=new FileReader();r.onload=function(e){res(e.target.result);};r.onerror=function(){rej(new Error('fail'));};r.readAsDataURL(file);});}
function mkIcon(emoji,image,size,radius){size=size||'28px';radius=radius||'6px';if(image)return el('img',{src:image,style:'width:'+size+';height:'+size+';object-fit:cover;border-radius:'+radius+';flex-shrink:0'});if(!emoji||scIsIconName(emoji))return scIcon(emoji||'folder',{cls:'mk-icon'});return el('span',{style:'font-size:'+size+';line-height:1;flex-shrink:0'},emoji);}
// Source-type icon (📗 epub / 📱 mobi / 📄 pdf / 📝 text) — used by the
// citation pickers (dashboard-decks.js openCitationPicker, dashboard-capture.js
// Quick Add) AND by the Library list/reader (dashboard-library.js). Lives in
// core rather than library.js so the Study route (decks+study) doesn't need
// the whole Library module loaded just for this one helper; library.js's own
// call sites resolve it from here (core always loads first). Pure fn, no deps.
function sourceTypeIcon(src) {
  const n = src.name?.toLowerCase() || '';
  if(n.endsWith('.epub')) return 'book';
  if(n.endsWith('.mobi')||n.endsWith('.azw3')) return 'phone';
  if(src.type==='pdf'||n.endsWith('.pdf')) return 'file-text';
  return 'note';
}
function mkIconPicker(curEmoji,curImg,onEmoji,onImg){
  var wrap=el('div',{style:'display:flex;align-items:center;gap:10px;margin-bottom:8px'});
  var prev=el('div',{style:'width:52px;height:52px;border-radius:10px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);display:flex;align-items:center;justify-content:center;font-size:28px;flex-shrink:0;overflow:hidden'});
  var _e=curEmoji||'book-open',_i=curImg||null;
  function up(){prev.innerHTML='';if(_i)prev.appendChild(el('img',{src:_i,style:'width:100%;height:100%;object-fit:cover'}));else prev.appendChild(scAuto(_e));}
  up();
  var ei=el('input',{type:'text',value:_e,style:'width:60px;text-align:center;font-size:22px;padding:6px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:var(--text);font-family:inherit'});
  ei.addEventListener('input',function(e){_e=e.target.value;_i=null;fi.value='';cb.style.display='none';onEmoji(_e);onImg(null);up();});
  var il=el('label',{style:'cursor:pointer;display:inline-flex;align-items:center;gap:4px;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);font-size:11px;font-weight:700;color:var(--muted);white-space:nowrap'},scIcon('image'),' Photo');
  var fi=el('input',{type:'file',accept:'image/*',style:'display:none'});
  fi.addEventListener('change',async function(e){var f=e.target.files&&e.target.files[0];if(!f)return;var d=await readImageFile(f);_i=d;onImg(d);cb.style.display='';up();});
  il.appendChild(fi);
  var cb=el('button',{style:'display:'+(curImg?'':'none')+';padding:4px 8px;border-radius:6px;background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.3);color:#ef4444;font-size:11px;cursor:pointer;font-family:inherit'},scLbl('close',' Clear'));
  cb.addEventListener('click',function(){_i=null;fi.value='';onImg(null);cb.style.display='none';up();});
  var right=el('div',{style:'display:flex;flex-direction:column;gap:6px'});
  right.append(el('div',{style:'font-size:11px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:0.05em'},'Icon / Emoji'),el('div',{style:'display:flex;align-items:center;gap:6px'},ei,il,cb));
  wrap.append(prev,right);return wrap;
}
function mkCardImagePicker(label,curImg,onChange){
  var wrap=el('div',{style:'display:flex;flex-direction:column;gap:5px'});
  wrap.appendChild(el('div',{style:'font-size:11px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:0.05em'},label));
  var row=el('div',{style:'display:flex;align-items:center;gap:8px'});
  var thumb=el('div',{style:'width:48px;height:36px;border-radius:6px;overflow:hidden;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);display:'+(curImg?'block':'none')});
  if(curImg)thumb.appendChild(el('img',{src:curImg,style:'width:100%;height:100%;object-fit:cover'}));
  var fl=el('label',{style:'cursor:pointer;display:inline-flex;align-items:center;gap:4px;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);font-size:11px;font-weight:700;color:var(--muted)'},scIcon('image'),' Add Image');
  var finp=el('input',{type:'file',accept:'image/*',style:'display:none'});
  finp.addEventListener('change',async function(e){var f=e.target.files&&e.target.files[0];if(!f)return;var d=await readImageFile(f);onChange(d);thumb.innerHTML='';thumb.appendChild(el('img',{src:d,style:'width:100%;height:100%;object-fit:cover'}));thumb.style.display='block';clr.style.display='';});
  fl.appendChild(finp);
  var clr=el('button',{'aria-label':'Remove image',style:'display:'+(curImg?'':'none')+';padding:4px 8px;border-radius:6px;background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.3);color:#ef4444;font-size:11px;cursor:pointer;font-family:inherit'},scIcon('close'));
  clr.addEventListener('click',function(){finp.value='';onChange(null);thumb.style.display='none';thumb.innerHTML='';clr.style.display='none';});
  row.append(thumb,fl,clr);wrap.appendChild(row);return wrap;
}
/** Resolves the user's preferred day-boundary timezone (settings.dayTimezone):
 *  'utc' (default, historical behaviour) | 'local' (system tz) | IANA name.
 *  Invalid IANA names fall back to UTC rather than throwing. */
function dayTimezone() {
  const pref = (state.settings && state.settings.dayTimezone) || 'utc';
  if (pref === 'local') return null;                 // null = system tz
  if (pref === 'utc') return 'UTC';
  try { new Intl.DateTimeFormat('en-CA', { timeZone: pref }).format(new Date()); return pref; }
  catch (e) { return 'UTC'; }
}
/** YYYY-MM-DD day key for a timestamp in the given tz (null → system tz).
 *  en-CA formats as YYYY-MM-DD — the same shape the rest of the app expects. */
function dayKeyInTz(tz, ms) {
  return new Intl.DateTimeFormat('en-CA', tz ? { timeZone: tz } : undefined)
    .format(new Date(ms));
}
/** Today's day key in the user's preferred timezone. Everything keyed by day
 *  (streaks, reviewHistory, daily goal) resets at midnight in THAT zone —
 *  i.e. at a specific time of day in UTC terms — instead of always UTC. */
function today() { return dayKeyInTz(dayTimezone(), Date.now()); }

/** Human-readable "how long ago" for a card's `lastRated` timestamp (ms
 *  epoch). A card that's never been reviewed has `lastRated: null` (see
 *  sanitizeCard() in shared.js) — shown as "Never" rather than a bogus
 *  date. Used by the deck detail card grid, the study "refine" card
 *  picker, and anywhere else a last-studied readout is useful. */
function timeAgo(ts) {
  if (!ts) return 'Never';
  const diff = Date.now() - ts;
  if (diff < 60000) return 'Just now';
  const MIN = 60000, HOUR = 3600000, DAY_MS = 86400000;
  if (diff < HOUR) return `${Math.floor(diff / MIN)}m ago`;
  if (diff < DAY_MS) return `${Math.floor(diff / HOUR)}h ago`;
  const days = Math.floor(diff / DAY_MS);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}
/** Full date/time for a `lastRated` timestamp — used as a tooltip alongside
 *  the shorter timeAgo() readout so the exact moment is still one hover away. */
function fmtDateTime(ts) {
  if (!ts) return 'Never studied';
  return new Date(ts).toLocaleString('en-GB', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' });
}
/** Bumps the flashcard study streak at most once per day, resetting if a day was missed. */
function bumpStreak() {
  const tz = dayTimezone();
  const d = dayKeyInTz(tz, Date.now());
  if (state.lastStreakDate === d) return;
  // "yesterday" = the previous day KEY in the same preferred timezone, so the
  // streak window lines up with the day boundary the user chose.
  const yesterday = dayKeyInTz(tz, Date.now() - 86400000);
  state.streak = state.lastStreakDate === yesterday ? state.streak + 1 : 1;
  state.lastStreakDate = d;
}
/** keydown twin of a click handler — Enter/Space activate clickable divs. */
function clickKeys(fn) {
  return e => { if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') { e.preventDefault(); fn(e); } };
}
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    e.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return e;
}
function mkTag(label, color = 'var(--blue)') {
  return el('span', { class: 'tag', style: `background:color-mix(in srgb, ${color} 13%, transparent);color:${color};border:1px solid color-mix(in srgb, ${color} 27%, transparent);` }, label);
}
function gradText(text) { return el('span', { class: 'grad-text' }, text); }
function btn(label, variant = 'primary', opts = {}) {
  const b = el('button', { class: `btn btn-${variant}${opts.small ? ' btn-sm' : ''}${opts.full ? ' btn-full' : ''}` }, label);
  if (opts.onclick) b.addEventListener('click', opts.onclick);
  if (opts.disabled) b.disabled = true;
  // Icon-only buttons (▶ ⬇ 📚 ×) have no textual name — title/aria-label are
  // their only accessible name, so forward them instead of dropping them.
  if (opts.title) b.title = opts.title;
  if (opts.ariaLabel) b.setAttribute('aria-label', opts.ariaLabel);
  if (opts['aria-label']) b.setAttribute('aria-label', opts['aria-label']);
  return b;
}

// ── Destructive-action gate + undo ─────────────────────────────────────────
// Every delete in the app runs through confirmDestructive() ("are you sure
// you want to delete …") instead of bare clicks or native confirm(), and
// pairs with undoToast() — a 7 s toast whose Undo action restores the
// deleted entity from a snapshot the caller captures before mutating.
function confirmDestructive(title, message, confirmLabel, onConfirm) {
  openModal(title, body => {
    body.appendChild(el('div', { style: 'font-size:13px;line-height:1.6;color:var(--muted)' }, message));
    const row = el('div', { style: 'display:flex;gap:10px;margin-top:6px' });
    row.appendChild(btn(confirmLabel || 'Delete', 'danger', { full: true,
      onclick: () => { closeModal(); onConfirm(); } }));
    row.appendChild(btn('Cancel', 'ghost', { full: true, onclick: () => closeModal() }));
    body.appendChild(row);
  });
}
function undoToast(msg, undoFn) {
  showToast(msg, 7000, { label: 'Undo', onClick: undoFn });
}

// ── Custom color picker ───────────────────────────────────────────────────
// Replaces native <input type="color">, whose popup is positioned by the
// browser/OS and can render partially off-screen with no way for page code
// to move it. This version is a normal DOM element we render and position
// ourselves, so it's always clamped inside the viewport, and it's styled to
// match the rest of the dashboard (var(--surface2)/var(--border)/etc.)
function hexToHsv(hex) {
  hex = (hex || '#ffffff').replace('#', '');
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  const r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}
function hsvToHex(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  let r, g, b;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = n => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}
const CP_SWATCHES = ['#5BCEFA','#F5A9B8','#22c55e','#FB923C','#A78BFA','#ef4444','#facc15','#ffffff','#0B0F14'];
/**
 * Opens a floating colour picker anchored to `anchorEl`, clamped so it never
 * renders off-screen. onChange(hex) fires live as the user drags/types.
 */
// Tracks the currently-open colour-picker popover (if any) so the global Escape
// handler below can close it — previously Escape only closed the command palette
// and the main modal, silently leaving an open colour picker's mouse trap up.
let _openColorPickerClose = null;

function openColorPicker(anchorEl, initialColor, onChange) {
  document.querySelectorAll('.cp-popover').forEach(p => p.remove());
  let { h, s, v } = hexToHsv(initialColor);

  const panel = el('div', { class: 'cp-popover', role: 'dialog', 'aria-label': 'Color picker', tabindex: '-1' });
  const svSquare = el('div', {
    class: 'cp-sv', tabindex: '0', role: 'slider', 'aria-label': 'Saturation and brightness',
    'aria-valuemin': '0', 'aria-valuemax': '100',
  }, el('div', { class: 'cp-sv-cursor' }));
  const hueTrack = el('div', {
    class: 'cp-hue', tabindex: '0', role: 'slider', 'aria-label': 'Hue',
    'aria-valuemin': '0', 'aria-valuemax': '359',
  }, el('div', { class: 'cp-hue-cursor' }));
  const hexInput = el('input', { type: 'text', class: 'cp-hex-input', maxlength: '7', 'aria-label': 'Hex color code' });
  const preview = el('div', { class: 'cp-preview' });
  const swatchRow = el('div', { class: 'cp-swatches' });
  CP_SWATCHES.forEach(sw => {
    const setSwatch = () => { ({ h, s, v } = hexToHsv(sw)); commit(); };
    swatchRow.appendChild(el('div', {
      class: 'cp-swatch', style: `background:${sw}`, tabindex: '0', role: 'button', 'aria-label': `Set color to ${sw}`,
      onclick: setSwatch,
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSwatch(); } },
    }));
  });
  panel.append(svSquare, hueTrack, el('div', { class: 'cp-hex-row' }, preview, hexInput), swatchRow);

  function render() {
    const svCursor = svSquare.firstChild, hueCursor = hueTrack.firstChild;
    svSquare.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${h},100%,50%))`;
    svCursor.style.left = `${s * 100}%`;
    svCursor.style.top = `${(1 - v) * 100}%`;
    hueCursor.style.left = `${(h / 360) * 100}%`;
    const hex = hsvToHex(h, s, v);
    preview.style.background = hex;
    if (document.activeElement !== hexInput) hexInput.value = hex;
    // aria-valuenow/valuetext describe the slider's current position for screen
    // readers — svSquare reports both axes since it's a single 2D control.
    svSquare.setAttribute('aria-valuenow', Math.round(v * 100));
    svSquare.setAttribute('aria-valuetext', `Saturation ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`);
    hueTrack.setAttribute('aria-valuenow', Math.round(h));
  }
  function commit() { render(); onChange(hsvToHex(h, s, v)); }
  render();

  function dragOn(track, handler) {
    track.addEventListener('pointerdown', e => {
      track.setPointerCapture(e.pointerId);
      handler(e);
      const move = ev => handler(ev);
      track.addEventListener('pointermove', move);
      track.addEventListener('pointerup', () => track.removeEventListener('pointermove', move), { once: true });
    });
  }
  dragOn(svSquare, e => {
    const r = svSquare.getBoundingClientRect();
    s = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    commit();
  });
  dragOn(hueTrack, e => {
    const r = hueTrack.getBoundingClientRect();
    h = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * 360;
    commit();
  });
  // Arrow-key control: Left/Right/Up/Down step by a small amount, Shift+arrow steps
  // by 10x for faster large adjustments — same "small step, big step with modifier"
  // convention as native <input type="range">.
  svSquare.addEventListener('keydown', e => {
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === 'ArrowLeft')  { s = Math.max(0, s - step); e.preventDefault(); commit(); }
    else if (e.key === 'ArrowRight') { s = Math.min(1, s + step); e.preventDefault(); commit(); }
    else if (e.key === 'ArrowUp')    { v = Math.min(1, v + step); e.preventDefault(); commit(); }
    else if (e.key === 'ArrowDown')  { v = Math.max(0, v - step); e.preventDefault(); commit(); }
  });
  hueTrack.addEventListener('keydown', e => {
    const step = e.shiftKey ? 20 : 5;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown')  { h = (h - step + 360) % 360; e.preventDefault(); commit(); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { h = (h + step) % 360; e.preventDefault(); commit(); }
  });
  hexInput.addEventListener('input', () => {
    const val = hexInput.value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(val)) { ({ h, s, v } = hexToHsv(val)); onChange(val); }
  });

  document.body.appendChild(panel);
  const r = anchorEl.getBoundingClientRect();
  requestAnimationFrame(() => {
    const pr = panel.getBoundingClientRect();
    let left = r.left, top = r.bottom + 8;
    if (left + pr.width > window.innerWidth - 12) left = window.innerWidth - pr.width - 12;
    if (left < 12) left = 12;
    if (top + pr.height > window.innerHeight - 12) top = r.top - pr.height - 8;
    if (top < 12) top = 12;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.classList.add('open');
    svSquare.focus(); // move focus into the popover so keyboard users land somewhere operable immediately
  });

  function onDocPointer(e) {
    if (!panel.contains(e.target) && e.target !== anchorEl && !anchorEl.contains(e.target)) close();
  }
  function close() {
    document.removeEventListener('pointerdown', onDocPointer);
    panel.remove();
    if (_openColorPickerClose === close) _openColorPickerClose = null;
    anchorEl.focus?.(); // return focus to whatever triggered the picker, per standard dialog-closing convention
  }
  _openColorPickerClose = close;
  setTimeout(() => document.addEventListener('pointerdown', onDocPointer), 0);
  return { close };
}
function rgbStringToHex(rgbStr) {
  const m = rgbStr.match(/\d+/g);
  if (!m) return '#000000';
  const toHex = n => (+n).toString(16).padStart(2, '0');
  return `#${toHex(m[0])}${toHex(m[1])}${toHex(m[2])}`;
}
/** Turns any element into a click-to-open colour swatch wired to openColorPicker. */
function mkColorSwatch(initialColor, onChange, size = '32px') {
  const swatch = el('div', { class: 'cp-trigger', style: `width:${size};height:${size};background:${initialColor}` });
  swatch.addEventListener('click', () => {
    const resolved = /^#[0-9a-fA-F]{3,6}$/.test(initialColor) ? initialColor : rgbStringToHex(getComputedStyle(swatch).backgroundColor);
    openColorPicker(swatch, resolved, hex => { swatch.style.background = hex; onChange(hex); });
  });
  return swatch;
}

function addXP(n) {
  if (!n) return;
  store.addXPToTracker(n).then(() => renderSidebar());
}
function showToast(msg, dur = 2500, action = null) {
  const t = document.getElementById('toast');
  t.innerHTML = '';
  const msgSpan = document.createElement('span');
  msgSpan.textContent = msg;
  t.appendChild(msgSpan);
  if (action) {
    const actionBtn = document.createElement('button');
    actionBtn.textContent = action.label;
    actionBtn.className = 'toast-action-btn';
    actionBtn.onclick = () => {
      t.classList.add('hidden');
      clearTimeout(showToast._t);
      action.onClick();
    };
    t.appendChild(actionBtn);
  }
  t.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.add('hidden'), dur);
}

function getDeckCards(scope) {
  if (scope.type === 'deck') return state.decks.find(d => d.id === scope.id)?.cards || [];
  if (scope.type === 'folder') {
    const ids = [scope.id, ...getDescendantFolderIds(scope.id)];
    return state.decks.filter(d => ids.includes(d.folderId)).flatMap(d => d.cards);
  }
  if (scope.type === 'subject') return state.decks.filter(d => (d.subject || DEFAULT_SUBJECT_KEY) === scope.id).flatMap(d => d.cards);
  return state.decks.flatMap(d => d.cards);
}
/** Merges the built-in SUBJECTS with any Mark Tracker custom subjects, so
 *  flashcard decks/folders can be tagged with — and correctly display — a
 *  subject the user only created in the Tracker, keeping the two systems'
 *  subject lists in sync. Always prefer this over the raw SUBJECTS constant
 *  anywhere a deck/folder subject is being looked up or listed. */
function getAllSubjects() {
  return (typeof getEffectiveSubjects === 'function') ? getEffectiveSubjects(state.trackerState) : SUBJECTS;
}
/** Looks up a subject by key and GUARANTEES a real object back, even if `key` doesn't
 *  exist, is undefined/null, or is DEFAULT_SUBJECT_KEY itself but the user has hidden/
 *  removed it from the Mark Tracker. Use this (not `getAllSubjects()[x] || getAllSubjects().misc`)
 *  anywhere a subject is being resolved for display, since that old pattern's own fallback
 *  could resolve to undefined and throw when reading .name/.short/.defaultColor. */
function getSubjectSafe(key) {
  const subjects = getAllSubjects();
  return subjects[key] || subjects[DEFAULT_SUBJECT_KEY] || FALLBACK_SUBJECT;
}

// ── Subject management (Settings → Subjects) ──────────────────────────────
// Subjects used to be a fixed built-in list (shared.js's SUBJECTS) that only the
// Mark Tracker — a separate view, not part of this build — could extend. Decks and
// folders have always been tagged with one, so this is the dashboard's own CRUD
// layer over config.customSubjects: the same store getEffectiveSubjects() already
// merges, which means a subject made here immediately shows up in every deck/folder
// picker, tag, breadcrumb and analytics breakdown with no further wiring.
//
// Lives in core (not dashboard-settings.js) so the guided tour can create the
// catch-all subject from any route, and so ensureDefaultSubject() has a single
// place to go through. Every mutator returns a result object rather than throwing:
// { ok: true, key } or { ok: false, error } — the callers turn that into a toast.

/** Turns a subject name into a stable storage key: "Computer Science" -> "computerScience".
 *  Falls back to a uid() when the name has no usable letters (e.g. all emoji), so the
 *  key is always non-empty and safe to use as an object property and in a URL hash. */
function subjectKeyFromName(name) {
  const words = String(name || '').trim().split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!words.length) return uid('subj');
  return words.map((w, i) => i === 0
    ? w.charAt(0).toLowerCase() + w.slice(1)
    : w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

function _customSubjectStore() {
  if (!state.trackerState) state.trackerState = makeDefaultState();
  if (!state.trackerState.config) state.trackerState.config = { ...makeDefaultState().config };
  if (!state.trackerState.config.customSubjects) state.trackerState.config.customSubjects = {};
  return state.trackerState.config.customSubjects;
}

/** Normalises a subject draft into the full shape every consumer expects. `board`
 *  defaults to 'N/A' and `short` to a trimmed `name` because the deck/folder pickers
 *  interpolate both unconditionally (`${s.name} (${s.board})`), so a missing field
 *  would render literally as "undefined". */
/** Picks a sensible default for the "Short Name" field (the one shown on deck
 *  tags) when the user leaves it blank: the name itself if it's short, an
 *  acronym if it's multi-word ("Computer Programming" -> "CP"), the catch-all's
 *  own "Misc" if that's what they named it, else a 12-char truncation. */
function defaultSubjectShort(name) {
  const n = String(name || '').trim();
  if (!n) return 'Subject';
  if (n.toLowerCase() === MISC_SUBJECT.name.toLowerCase()) return MISC_SUBJECT.short;
  if (n.length <= 12) return n;
  const words = n.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const acr = words.map(w => w[0]).join('').toUpperCase();
    if (acr.length >= 2 && acr.length <= 6) return acr;
    return words[0].slice(0, 12);
  }
  return n.slice(0, 12);
}

function normalizeSubjectDraft(draft) {
  const name = String(draft.name || '').trim();
  return {
    name,
    short: String(draft.short || '').trim() || defaultSubjectShort(name),
    board: String(draft.board || '').trim() || 'N/A',
    examMarks: Math.max(1, Math.round(Number(draft.examMarks) || MISC_SUBJECT.examMarks)),
    defaultColor: /^#[0-9a-fA-F]{6}$/.test(draft.defaultColor || '') ? draft.defaultColor : MISC_SUBJECT.defaultColor,
  };
}

/** Adds a new subject. Rejects empty names, duplicate names (case-insensitive) and
 *  keys that would collide with a built-in — colliding would silently rewrite the
 *  built-in via getEffectiveSubjects()'s overlay instead of adding anything. */
function addSubject(draft) {
  const name = String(draft?.name || '').trim();
  if (!name) return { ok: false, error: 'Give the subject a name' };
  const store = _customSubjectStore();
  const existing = getAllSubjects();
  const dupe = Object.entries(existing).some(([, s]) => String(s.name).toLowerCase() === name.toLowerCase());
  if (dupe) return { ok: false, error: `You already have a subject called "${name}"` };

  // Naming a subject exactly "Miscellaneous" is how both the guided tour and
  // the skip-fallback create the catch-all, so it must land on
  // DEFAULT_SUBJECT_KEY — that's the key untagged decks resolve through
  // (getSubjectSafe) and the one ensureMiscSubject() checks. Letting it become
  // "miscellaneous" instead would leave the sentinel unbacked and split the
  // catch-all across two lookalike subjects.
  const wantsCatchAll = !SUBJECTS[DEFAULT_SUBJECT_KEY]
    && name.toLowerCase() === MISC_SUBJECT.name.toLowerCase();
  let key = wantsCatchAll ? DEFAULT_SUBJECT_KEY : subjectKeyFromName(name);
  if (!wantsCatchAll) {
    // A key that clashes with a built-in (or an existing LIVE custom entry)
    // gets a suffix rather than overwriting it — getEffectiveSubjects() spreads
    // custom over built-in, so a clash would silently rewrite the other subject.
    // Tombstoned (deleted) entries are skipped: re-adding a subject you deleted
    // should take its old key back, not mint "biology2".
    let n = 2;
    while (SUBJECTS[key] || (store[key] && !store[key]._removed)) key = `${subjectKeyFromName(name)}${n++}`;
  }

  store[key] = normalizeSubjectDraft({ ...draft, name });
  saveTrackerState();
  return { ok: true, key };
}

/** Edits an existing subject's display fields. The key is immutable — decks and
 *  folders reference subjects by key, so renaming must not move them. */
function updateSubject(key, draft) {
  const store = _customSubjectStore();
  const current = getAllSubjects()[key];
  if (!current) return { ok: false, error: 'That subject no longer exists' };
  const name = String(draft?.name || '').trim();
  if (!name) return { ok: false, error: 'Give the subject a name' };
  const dupe = Object.entries(getAllSubjects())
    .some(([k, s]) => k !== key && String(s.name).toLowerCase() === name.toLowerCase());
  if (dupe) return { ok: false, error: `You already have a subject called "${name}"` };
  // Built-ins get their overrides layered on top; customs are stored whole. Either
  // way the merge point is the same, so a built-in edit is just a partial override.
  store[key] = { ...(SUBJECTS[key] ? store[key] || {} : current), ...normalizeSubjectDraft({ ...draft, name }) };
  saveTrackerState();
  return { ok: true, key };
}

/** Deletes a subject — built-ins included. "Delete" is a tombstone
 *  (`_removed: true` in config.customSubjects) rather than erasing the record,
 *  for two reasons: getEffectiveSubjects() already filters on that flag so the
 *  subject vanishes from every picker immediately, and keeping the row lets
 *  Settings offer ↩ Restore, so a mis-click on a subject with forty decks
 *  attached is recoverable instead of fatal.
 *
 *  Decks and folders tagged with it are reassigned to `opts.reassignTo` (or
 *  left pointing at the old key when `opts.reassignTo` is null — they keep
 *  working either way, since getSubjectSafe() resolves unknown keys through
 *  the anonymous fallback; reassigning just keeps their tag meaningful). */
function deleteSubject(key, opts = {}) {
  const subject = getAllSubjects()[key];
  if (!subject) return { ok: false, error: 'That subject no longer exists' };
  const reassignTo = opts.reassignTo || null;
  if (reassignTo && reassignTo !== key && !getAllSubjects()[reassignTo]) {
    return { ok: false, error: `Can\u2019t move decks to "${reassignTo}" — it isn\u2019t a subject` };
  }
  if (reassignTo) {
    state.decks.forEach(d => { if ((d.subject || DEFAULT_SUBJECT_KEY) === key) d.subject = reassignTo; });
    state.folders.forEach(f => { if ((f.subjectKey || DEFAULT_SUBJECT_KEY) === key) f.subjectKey = reassignTo; });
    scheduleSave();
  }
  _customSubjectStore()[key] = { ...(_customSubjectStore()[key] || subject), _removed: true };
  saveTrackerState();
  return { ok: true, key, reassignTo };
}

/** Undoes deleteSubject(). */
function restoreSubject(key) {
  const store = _customSubjectStore();
  if (!store[key]?._removed) return { ok: false, error: 'That subject isn\u2019t deleted' };
  delete store[key]._removed;
  saveTrackerState();
  return { ok: true, key };
}

/** True when a subject has been deleted and not restored. Distinct from "never
 *  existed": a tombstone is a deliberate act the migrations below must respect,
 *  or deleting Miscellaneous would quietly come back on the next page load. */
function isSubjectDeleted(key) {
  return !!_customSubjectStore()[key]?._removed;
}

/** Makes sure `key` resolves to a real, labelled subject, creating a custom
 *  entry for it when it doesn't. For subject keys that arrive from OUTSIDE the
 *  dashboard's own list — a Community import picks from dashboard-community.js's
 *  private mirror of the subject list, which can offer a key the user has never
 *  created. Returns true if it created anything. A subject the user DELETED is
 *  left deleted: seeding over a tombstone would resurrect it behind their back. */
function ensureSubjectKeyExists(key, name) {
  if (!key) return false;
  if (getAllSubjects()[key]) return false; // already resolvable — leave it alone
  if (isSubjectDeleted(key)) return false; // deliberately deleted — respect that
  const base = SUBJECTS[key] || (key === DEFAULT_SUBJECT_KEY ? MISC_SUBJECT : {});
  const label = String(name || base.name || key).trim();
  _customSubjectStore()[key] = { ...base, ...normalizeSubjectDraft({ ...base, name: label }) };
  saveTrackerState();
  return true;
}

/** Seeds the catch-all Miscellaneous subject if it's absent — the load-time
 *  migration for installs that predate it being user-created, and the fallback
 *  for anyone who skips the guided tour. Idempotent: returns true only when it
 *  actually created something (and persisted it). Skips a deleted catch-all on
 *  purpose — see isSubjectDeleted(). */
function ensureMiscSubject() {
  if (isSubjectDeleted(DEFAULT_SUBJECT_KEY)) return false;
  if (typeof ensureDefaultSubject !== 'function') return false;
  const rec = () => JSON.stringify(state.trackerState?.config?.customSubjects?.[DEFAULT_SUBJECT_KEY] ?? null);
  const before = rec();
  ensureDefaultSubject(state.trackerState);
  if (rec() === before) return false;
  saveTrackerState();
  return true;
}

function getDescendantFolderIds(folderId) {
  const children = state.folders.filter(f => f.parentId === folderId).map(f => f.id);
  return children.flatMap(id => [id, ...getDescendantFolderIds(id)]);
}

// ── Multi-scope study selection (Study page 'Recents' + deck explorer overlay) ──
function scopeKey(scope) { return `${scope.type}:${scope.id}`; }
function scopeLabel(scope) {
  if (scope.type === 'all') return { icon:'globe', label:'All Decks' };
  if (scope.type === 'deck') { const d=state.decks.find(x=>x.id===scope.id); return d?{icon:d.emoji||'books',label:d.name}:{icon:'card',label:'(deleted deck)'}; }
  if (scope.type === 'folder') { const f=state.folders.find(x=>x.id===scope.id); return f?{icon:f.emoji||'folder',label:f.name}:{icon:'folder',label:'(deleted folder)'}; }
  if (scope.type === 'subject') { const s=getSubjectSafe(scope.id); return {icon:'book',label:s.short||s.name}; }
  return { icon:'help', label:'Unknown' };
}
function scopeSetLabel(scopes) {
  if (!scopes || !scopes.length) return { icon:'globe', label:'All Decks' };
  if (scopes.length === 1) return scopeLabel(scopes[0]);
  return { icon:'puzzle', label:`${scopes.length} selected` };
}
function sameScopeSet(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  const ak = a.map(scopeKey).sort().join('|'), bk = b.map(scopeKey).sort().join('|');
  return ak === bk;
}
/** Unions the cards covered by a set of scopes, de-duplicated by card id
 *  (so selecting a folder AND a deck inside that folder doesn't double-count). */
function getScopeSetCards(scopes) {
  if (!scopes || !scopes.length || scopes.some(s=>s.type==='all')) return state.decks.flatMap(d=>d.cards);
  const seen = new Map();
  scopes.forEach(s => getDeckCards(s).forEach(c => seen.set(c.id, c)));
  return [...seen.values()];
}
/** Narrows a scope's card set further, per the Study page's "Refine"
 *  control (state.studyRefine) — layered on top of getScopeSetCards()'s
 *  deck/folder/subject scoping, not a replacement for it:
 *   - 'cards': exactly the hand-picked cardIds (via the card picker modal),
 *     intersected with the current scope so stale picks from a scope that's
 *     since changed just silently drop out rather than resurrecting cards
 *     no longer in scope.
 *   - 'stale': the N cards least-recently studied (lowest `lastRated`;
 *     never-studied cards have `lastRated: null`, which sorts first —
 *     i.e. "longest ago" includes "never" at the front, as expected).
 *   - 'ease': the N cards with the lowest ('hardest') or highest
 *     ('easiest') `ease`, per `refine.easeDir`.
 *  Falls through to the untouched card list for mode 'all' or an
 *  unrecognized mode, and for 'cards' before anything's been picked yet
 *  (an empty pick isn't "study nothing", it's "not refining yet"). */
function applyStudyRefine(cards, refine) {
  if (!refine || refine.mode === 'all') return cards;
  if (refine.mode === 'cards') {
    if (!refine.cardIds || !refine.cardIds.length) return cards;
    const idSet = new Set(refine.cardIds);
    return cards.filter(c => idSet.has(c.id));
  }
  if (refine.mode === 'stale') {
    const n = Math.max(1, refine.n || 20);
    return [...cards].sort((a,b) => (a.lastRated||0) - (b.lastRated||0)).slice(0, n);
  }
  if (refine.mode === 'ease') {
    const n = Math.max(1, refine.n || 20);
    const sorted = [...cards].sort((a,b) => refine.easeDir === 'easiest' ? (b.ease - a.ease) : (a.ease - b.ease));
    return sorted.slice(0, n);
  }
  return cards;
}
/** Records an applied scope selection into the persisted Recents quick-access list. */
function pushRecentScope(scopes) {
  if (!scopes || !scopes.length) return;
  const key = scopes.map(scopeKey).sort().join('|');
  // "All Decks" is a permanent first pill in every recents row — storing it
  // as a recent too produced a second, identical pill (permanent once
  // pinned). It never needs a history entry.
  if (key === scopeKey({ type: 'all', id: null })) return;
  const existing = state.recentStudyScopes.find(r => r.key === key);
  const pinned = existing?.pinned || false;
  state.recentStudyScopes = state.recentStudyScopes.filter(r => r.key !== key);
  const { icon, label } = scopeSetLabel(scopes);
  state.recentStudyScopes.unshift({ key, scopes: JSON.parse(JSON.stringify(scopes)), icon, label, ts: Date.now(), pinned });
  // Pinned entries are never evicted; only the unpinned tail is capped.
  const pinnedEntries = state.recentStudyScopes.filter(r => r.pinned);
  const unpinnedEntries = state.recentStudyScopes.filter(r => !r.pinned).slice(0, 8);
  state.recentStudyScopes = [...pinnedEntries, ...unpinnedEntries];
  scheduleSave();
}
/** Pinned recents first (most-recent-first among pinned), then unpinned by
 *  recency. Deduped by key (older saves may carry duplicates) and minus the
 *  "All Decks" key, which the row's permanent first pill already covers. */
function orderedRecentScopes() {
  const allKey = scopeKey({ type: 'all', id: null });
  const seen = new Set();
  return [...(state.recentStudyScopes || [])]
    .filter(r => r && r.key && r.key !== allKey && !seen.has(r.key) && (seen.add(r.key), true))
    .sort((a,b) => (b.pinned?1:0)-(a.pinned?1:0) || b.ts-a.ts);
}
function toggleRecentPin(key) {
  const r = state.recentStudyScopes.find(x => x.key === key);
  if (r) { r.pinned = !r.pinned; scheduleSave(); }
}
/** A single scope-pill: main click applies the scope, optional 📌 toggles pinning. */
function mkScopePill(icon, label, active, onClick, pinInfo) {
  const wrap = el('div',{style:`display:inline-flex;align-items:center;border-radius:20px;overflow:hidden;background:${active?'var(--grad)':'rgba(255,255,255,0.08)'}`});
  wrap.appendChild(el('button',{style:`display:inline-flex;align-items:center;gap:6px;padding:7px 10px;border:none;cursor:pointer;background:transparent;color:${active?'var(--on-gradient)':'var(--text)'};font-family:inherit;font-weight:700;font-size:12px`,onclick:onClick},scAuto(icon),label));
  if (pinInfo) {
    wrap.appendChild(el('button',{title:pinInfo.pinned?'Unpin':'Pin to keep this at the top','aria-label':pinInfo.pinned?'Unpin':'Pin to keep this at the top',style:`display:inline-flex;padding:6px 8px 6px 2px;border:none;cursor:pointer;background:transparent;font-size:12px;opacity:${pinInfo.pinned?1:0.5}`,onclick:e=>{ e.stopPropagation(); pinInfo.onToggle(); }},scIcon('pin')));
  }
  return wrap;
}

// ── Full deck file-explorer overlay (shared picker) ─────────────────
// Browse Subjects → Folders → Decks exactly like the Decks tab. One
// implementation, two selection modes:
//   • multi (default — the Study page's "📂 Browse Decks…", formerly
//     openStudyScopeExplorer() in dashboard-study.js): every level
//     (subject / folder / deck) has its own checkbox, plus an "All Decks"
//     row and the Recents pills, so several scopes can be combined into
//     one study session. onConfirm(scopes) receives the array of selected
//     scope objects (possibly empty).
//   • single (opts.singleDeck — the Community upload dropzone's "pick one
//     of your decks"): only deck tiles are selectable and clicking one
//     selects it, replacing any previous pick — exactly one deck, no All
//     Decks row / Recents / folder checkboxes (folders and subjects are
//     navigation only). onConfirm(deck) receives the chosen state.decks
//     entry itself.
// Lives in core (loaded by every page) rather than dashboard-study.js so
// the Community view on the Home route reuses the exact same modal.
// opts: { singleDeck, title, hint, confirmLabel, overlayId,
//         initialSelection (multi only), footerButtons, onConfirm }
// footerButtons: [{ label, variant, small, onClick(closeOverlay) }] — extra
// footer buttons rendered before Cancel (the Community picker uses one to
// fall back to the native file dialog).
function openDeckExplorerOverlay(opts = {}) {
  const single = !!opts.singleDeck;
  const selection = new Map(); // scopeKey -> scope object (single mode: at most one deck entry)
  if (!single) (opts.initialSelection || []).forEach(s => selection.set(scopeKey(s), s));
  let nav = { view:'subjects', subjectKey:null, folderId:null };
  let query = '';                       // explorer filter (header search box)
  const _returnFocus = document.activeElement;

  const overlay = el('div',{id:opts.overlayId||(single?'deck-picker-overlay':'study-scope-overlay'),style:'position:fixed;inset:0;z-index:1090;background:var(--bg);display:flex;flex-direction:column;animation:fadeIn 0.2s ease;'});
  const header = el('div',{style:'display:flex;align-items:center;gap:12px;padding:16px 24px;border-bottom:1px solid var(--border);flex-shrink:0'},
    scLbl('folder-open', opts.title || (single?'Choose a Deck':'Choose Study Scope')),
    el('div',{style:'margin-left:auto;font-size:11px;color:var(--muted)'}, opts.hint || (single?'Click to browse · select exactly one deck':'Click to browse · check a box to select')),
    el('button',{'aria-label':'Close',style:'background:none;border:none;color:var(--muted);font-size:20px;cursor:pointer;line-height:1;padding:0 4px',onclick:()=>closeOverlay()},scIcon('close'))
  );
  const searchRow = el('div',{style:'padding:12px 24px 0;flex-shrink:0'},
    el('div',{class:'explorer-search'},
      scIcon('search'),
      el('input',{type:'search',placeholder:single?'Filter decks…':'Filter decks and folders…','aria-label':'Filter decks and folders',
        oninput:e=>{ query=e.target.value.trim().toLowerCase(); renderBody(); },
        onkeydown:e=>{ if(e.key==='Escape'&&e.target.value){ e.stopPropagation(); query=''; e.target.value=''; renderBody(); } }})));
  const recentsRow = el('div',{style: single ? 'display:none' : 'display:flex;gap:8px;flex-wrap:wrap;padding:14px 24px 0;flex-shrink:0'});
  const bodyWrap = el('div',{style:'flex:1;overflow-y:auto;padding:16px 24px 24px'});
  const footer = el('div',{style:'display:flex;align-items:center;gap:12px;padding:14px 24px;background:var(--surface);border-top:1px solid var(--border);flex-shrink:0'});
  overlay.append(header, searchRow, recentsRow, bodyWrap, footer);
  document.body.appendChild(overlay);
  // Esc closes (a non-empty search box consumes the first Esc to clear);
  // focus returns to whatever opened the explorer.
  overlay.setAttribute('tabindex','-1');
  overlay.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (query) { query = ''; const si = searchRow.querySelector('input'); if (si) si.value = ''; renderBody(); return; }
    e.stopPropagation();
    closeOverlay();
  });
  overlay.focus({ preventScroll: true });

  function closeOverlay(){
    overlay.remove();
    if (_returnFocus && _returnFocus.isConnected) _returnFocus.focus({ preventScroll: true });
  }

  function isChecked(scope){ return selection.has(scopeKey(scope)); }
  function toggle(scope){
    const k=scopeKey(scope);
    if(single){
      // Exactly one deck: picking another replaces the current pick,
      // clicking the picked deck again clears it (radio-with-undo).
      if(selection.has(k)) selection.clear(); else { selection.clear(); selection.set(k,scope); }
    } else if(scope.type==='all'){
      if(selection.has(k)) selection.clear(); else { selection.clear(); selection.set(k,scope); }
    } else {
      selection.delete(scopeKey({type:'all',id:null}));
      if(selection.has(k)) selection.delete(k); else selection.set(k,scope);
    }
    refreshAll();
  }
  function checkbox(scope){
    return el('div',{class:'scope-checkbox'+(single?' scope-radio':'')+(isChecked(scope)?' checked':''),role:'checkbox','aria-checked':isChecked(scope)?'true':'false',title:single?'Select this deck':'Select',onclick:e=>{ e.stopPropagation(); toggle(scope); }});
  }

  function renderRecents(){
    if(single) return; // Recents are study scopes — not part of single-deck picking
    recentsRow.innerHTML='';
    recentsRow.appendChild(el('div',{style:'width:100%;font-size:11px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:2px'},'Recent'));
    const allActive = isChecked({type:'all',id:null}) && selection.size===1;
    recentsRow.appendChild(mkScopePill('globe','All Decks', allActive, ()=>{ selection.clear(); selection.set(scopeKey({type:'all',id:null}),{type:'all',id:null}); refreshAll(); }, null));
    orderedRecentScopes().forEach(r=>{
      const active = r.scopes.length===selection.size && r.scopes.every(s=>isChecked(s));
      recentsRow.appendChild(mkScopePill(r.icon, r.label, active, ()=>{ selection.clear(); r.scopes.forEach(s=>selection.set(scopeKey(s),s)); refreshAll(); }, { pinned:r.pinned, onToggle:()=>{ toggleRecentPin(r.key); renderRecents(); } }));
    });
  }

  function folderPathLabel(f){
    const parts=[]; let cur=state.folders.find(x=>x.id===f.parentId);
    while(cur){ parts.unshift(cur.name); cur=state.folders.find(x=>x.id===cur.parentId); }
    parts.unshift((getSubjectSafe(f.subjectKey).short||getSubjectSafe(f.subjectKey).name));
    return parts.join(' › ');
  }

  function renderBreadcrumb(){
    const bc = el('div',{class:'breadcrumb',style:'margin-bottom:14px'});
    bc.appendChild(el('span',{class:`breadcrumb-part${nav.view==='subjects'?' active':''}`,onclick:nav.view==='subjects'?null:()=>{ nav={view:'subjects'}; renderBody(); }},scLbl('books','All Subjects')));
    if(nav.view==='subject'||nav.view==='folder'){
      const s=getSubjectSafe(nav.subjectKey);
      bc.append(el('span',{class:'breadcrumb-sep'},'›'), el('span',{class:`breadcrumb-part${nav.view==='subject'?' active':''}`,style:`color:${s.defaultColor}`,onclick:nav.view==='subject'?null:()=>{ nav={view:'subject',subjectKey:nav.subjectKey}; renderBody(); }},s.name));
    }
    if(nav.view==='folder'){
      const chain=[]; let cur=state.folders.find(f=>f.id===nav.folderId);
      while(cur){ chain.unshift(cur); cur=state.folders.find(f=>f.id===cur.parentId); }
      chain.forEach((f,i)=>{
        bc.append(el('span',{class:'breadcrumb-sep'},'›'));
        const isLast=i===chain.length-1;
        bc.append(el('span',{class:`breadcrumb-part${isLast?' active':''}`,onclick:isLast?null:()=>{ nav={view:'folder',subjectKey:f.subjectKey,folderId:f.id}; renderBody(); }},f.name));
      });
    }
    return bc;
  }

  function renderFoldersAndDecks(folders, decks){
    if(folders.length){
      bodyWrap.appendChild(el('div',{class:'u-section-label'},'Folders'));
      const list=el('div',{class:'card',style:'margin-bottom:16px;overflow:hidden'});
      folders.forEach(f=>{
        const fd=state.decks.filter(d=>d.folderId===f.id);
        const sf=state.folders.filter(x=>x.parentId===f.id);
        const due=getDueCards(fd.flatMap(d=>d.cards)).length;
        const row=el('div',{class:'folder-item'+(!single&&isChecked({type:'folder',id:f.id})?' explorer-selected':'')},
          single?null:checkbox({type:'folder',id:f.id}),
          mkIcon(f.emoji||'folder',f.image,'22px','4px'),
          el('div',{style:'flex:1;min-width:0'},el('div',{class:'folder-name'},f.name),el('div',{class:'folder-meta'},`${fd.length} deck${fd.length!==1?'s':''}${sf.length?` · ${sf.length} subfolder${sf.length!==1?'s':''}`:''}${due>0?` · ${due} due`:''}`)),
          el('span',{style:'color:var(--muted);margin-left:4px;display:inline-flex'},scIcon('chevron-right'))
        );
        row.addEventListener('click',e=>{ if(e.target.closest('.scope-checkbox')) return; nav={view:'folder',subjectKey:f.subjectKey,folderId:f.id}; renderBody(); });
        list.appendChild(row);
      });
      bodyWrap.appendChild(list);
    }
    if(decks.length){
      bodyWrap.appendChild(el('div',{class:'u-section-label'},'Decks'));
      const grid=el('div',{class:'grid-3'});
      decks.forEach(d=>{
        const due=getDueCards(d.cards).length;
        const tile=el('div',{class:'card'+(isChecked({type:'deck',id:d.id})?' explorer-selected':''),style:'padding:16px;cursor:pointer'},
          el('div',{style:'display:flex;align-items:center;gap:10px'},
            checkbox({type:'deck',id:d.id}), mkIcon(d.emoji,d.image,'26px','6px'),
            el('div',{style:'flex:1;min-width:0'},el('div',{style:'font-weight:800;font-size:13px'},d.name),el('div',{class:'u-muted-11'},`${nOf(d.cards.length,'card')}${due>0?` · ${due} due`:''}`))
          )
        );
        tile.addEventListener('click',e=>{ if(e.target.closest('.scope-checkbox')) return; toggle({type:'deck',id:d.id}); });
        grid.appendChild(tile);
      });
      bodyWrap.appendChild(grid);
    }
    if(!folders.length && !decks.length) bodyWrap.appendChild(el('div',{class:'empty-state'},el('div',{class:'empty-icon'},scIcon('folder-open')),el('div',{class:'empty-title'},'Empty')));
  }

  function renderSearchResults(){
    const folders = state.folders.filter(f => (f.name||'').toLowerCase().includes(query));
    const decks = state.decks.filter(d => (d.name||'').toLowerCase().includes(query));
    if (!folders.length && !decks.length) {
      bodyWrap.appendChild(el('div',{class:'empty-state'},
        el('div',{class:'empty-icon'},scIcon('search')),
        el('div',{class:'empty-title'},'No matches'),
        el('div',{class:'empty-sub'},`Nothing named “${query}” — clear the filter to keep browsing.`)));
      return;
    }
    if (folders.length) {
      bodyWrap.appendChild(el('div',{class:'u-section-label'},`Folders (${folders.length})`));
      const list = el('div',{class:'card',style:'margin-bottom:16px;overflow:hidden'});
      folders.forEach(f => {
        const row = el('div',{class:'folder-item'+(!single&&isChecked({type:'folder',id:f.id})?' explorer-selected':'')},
          single?null:checkbox({type:'folder',id:f.id}),
          mkIcon(f.emoji||'folder',f.image,'22px','4px'),
          el('div',{style:'flex:1;min-width:0'},el('div',{class:'folder-name'},f.name),el('div',{class:'folder-meta'}, folderPathLabel(f))),
          el('span',{style:'color:var(--muted);margin-left:4px;display:inline-flex'},scIcon('chevron-right')));
        row.addEventListener('click',e=>{ if(e.target.closest('.scope-checkbox')) return; nav={view:'folder',subjectKey:f.subjectKey,folderId:f.id}; query=''; const si=searchRow.querySelector('input'); if(si) si.value=''; renderBody(); });
        list.appendChild(row);
      });
      bodyWrap.appendChild(list);
    }
    if (decks.length) {
      bodyWrap.appendChild(el('div',{class:'u-section-label'},`Decks (${decks.length})`));
      const grid = el('div',{class:'grid-3'});
      decks.forEach(d => {
        const due = getDueCards(d.cards).length;
        const tile = el('div',{class:'card'+(isChecked({type:'deck',id:d.id})?' explorer-selected':''),style:'padding:16px;cursor:pointer'},
          el('div',{style:'display:flex;align-items:center;gap:10px'},
            checkbox({type:'deck',id:d.id}), mkIcon(d.emoji,d.image,'26px','6px'),
            el('div',{style:'flex:1;min-width:0'},el('div',{style:'font-weight:800;font-size:13px'},d.name),el('div',{class:'u-muted-11'},`${nOf(d.cards.length,'card')}${due>0?` · ${due} due`:''}`))));
        tile.addEventListener('click',e=>{ if(e.target.closest('.scope-checkbox')) return; toggle({type:'deck',id:d.id}); });
        grid.appendChild(tile);
      });
      bodyWrap.appendChild(grid);
    }
  }

  function renderBody(){
    bodyWrap.innerHTML='';
    bodyWrap.appendChild(renderBreadcrumb());
    if (query) { renderSearchResults(); return; }

    if(nav.view==='subjects'){
      if(!single){
        const allChecked=isChecked({type:'all',id:null});
        const allRow = el('div',{class:'card'+(allChecked?' explorer-selected':''),style:'display:flex;align-items:center;gap:12px;padding:14px 16px;margin-bottom:14px;cursor:pointer'},
          checkbox({type:'all',id:null}),
          scIcon('globe'),
          el('div',{style:'flex:1'},el('div',{style:'font-weight:800;font-size:13px'},'All Decks'),el('div',{class:'u-muted-11'},`${state.decks.length} deck${state.decks.length!==1?'s':''} total`))
        );
        allRow.addEventListener('click',e=>{ if(e.target.closest('.scope-checkbox')) return; toggle({type:'all',id:null}); });
        bodyWrap.appendChild(allRow);
      }

      const subjects = new Set([...state.decks.map(d=>d.subject||DEFAULT_SUBJECT_KEY), ...state.folders.filter(f=>!f.parentId).map(f=>f.subjectKey)]);
      if(!subjects.size){ bodyWrap.appendChild(el('div',{class:'empty-state'},el('div',{class:'empty-icon'},scIcon('books')),el('div',{class:'empty-title'},'No decks yet'))); return; }

      bodyWrap.appendChild(el('div',{class:'u-section-label'},'Subjects'));
      const grid = el('div',{class:'grid-3'});
      subjects.forEach(sk=>{
        const s=getSubjectSafe(sk);
        const subjectDecks=state.decks.filter(d=>(d.subject||DEFAULT_SUBJECT_KEY)===sk);
        const subjectFolders=state.folders.filter(f=>f.subjectKey===sk&&!f.parentId);
        const due=getDueCards(subjectDecks.flatMap(d=>d.cards)).length;
        const tile = el('div',{class:'card subject-tile'+(!single&&isChecked({type:'subject',id:sk})?' explorer-selected':'')},
          single?null:checkbox({type:'subject',id:sk}),
          el('div',{class:'subject-tile-accent',style:`background:${s.defaultColor}`}),
          el('div',{class:'subject-tile-name',style:`color:${s.defaultColor}`},s.name),
          el('div',{class:'subject-tile-meta'},s.board),
          el('div',{class:'subject-tile-counts'}, mkTag(nOf(subjectDecks.length,'deck'),s.defaultColor), subjectFolders.length?mkTag(nOf(subjectFolders.length,'folder'),'#A78BFA'):null, due>0?mkTag(`${due} due`,'var(--pink)'):null)
        );
        tile.addEventListener('click',e=>{ if(e.target.closest('.scope-checkbox')) return; nav={view:'subject',subjectKey:sk}; renderBody(); });
        grid.appendChild(tile);
      });
      bodyWrap.appendChild(grid);
    } else if(nav.view==='subject'){
      const sk=nav.subjectKey;
      renderFoldersAndDecks(
        state.folders.filter(f=>f.subjectKey===sk&&!f.parentId),
        state.decks.filter(d=>(d.subject||DEFAULT_SUBJECT_KEY)===sk&&!d.folderId)
      );
    } else if(nav.view==='folder'){
      const folder=state.folders.find(f=>f.id===nav.folderId);
      if(!folder){ nav={view:'subjects'}; renderBody(); return; }
      renderFoldersAndDecks(
        state.folders.filter(f=>f.parentId===folder.id),
        state.decks.filter(d=>d.folderId===folder.id)
      );
    }
  }

  function extraFooterButtons(){
    return (opts.footerButtons||[]).map(b=>btn(b.label, b.variant||'ghost', {small:!!b.small, onclick:()=>b.onClick(closeOverlay)}));
  }

  function renderFooter(){
    footer.innerHTML='';
    if(single){
      const scope=[...selection.values()][0]||null;
      const deck=scope?state.decks.find(d=>d.id===scope.id):null;
      footer.append(
        el('div',{style:'font-size:12px;font-weight:700;color:var(--muted)'}, deck ? `"${deck.name}" selected · ${nOf(deck.cards.length,'card')}` : 'Nothing selected — pick one deck to continue'),
        el('div',{style:'margin-left:auto;display:flex;gap:8px;flex-wrap:wrap'},
          ...extraFooterButtons(),
          btn('Cancel','ghost',{onclick:closeOverlay}),
          btn([scIcon('check'), opts.confirmLabel||'Use this deck'],'primary',{disabled:!deck,onclick:()=>{
            if(!deck) return;
            closeOverlay();
            if(typeof opts.onConfirm==='function') opts.onConfirm(deck);
          }})
        )
      );
      return;
    }
    const scopes=[...selection.values()];
    const cardCount = getScopeSetCards(scopes.length?scopes:[{type:'all',id:null}]).length;
    const chips = el('div',{class:'explorer-chips'},
      ...scopes.map(sc => {
        const info = scopeLabel(sc);
        return el('span',{class:'explorer-chip'},
          scAuto(info.icon),
          el('span',{style:'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'},info.label),
          el('button',{'aria-label':`Remove ${info.label} from selection`,title:'Remove from selection',
            onclick:()=>{ selection.delete(scopeKey(sc)); refreshAll(); }},scIcon('close')));
      }));
    footer.append(
      el('div',{style:'flex:1;min-width:0;display:flex;flex-direction:column;gap:6px'},
        scopes.length ? chips : null,
        el('div',{style:'font-size:12px;font-weight:700;color:var(--muted)'}, scopes.length ? `${scopes.length} selected · ${nOf(cardCount,'card')}` : `Nothing selected — defaults to All Decks (${nOf(cardCount,'card')})`)),
      el('div',{style:'display:flex;gap:8px'},
        ...extraFooterButtons(),
        btn('Clear','ghost',{small:true,onclick:()=>{ selection.clear(); refreshAll(); }}),
        btn('Cancel','ghost',{onclick:closeOverlay}),
        btn([scIcon('check'), opts.confirmLabel||'Use Selection'],'primary',{onclick:()=>{
          closeOverlay();
          if(typeof opts.onConfirm==='function') opts.onConfirm(scopes);
        }})
      )
    );
  }

  function refreshAll(){ renderRecents(); renderBody(); renderFooter(); }
  refreshAll();
}

// ── Multi-answer cards ──────────────────────────────────────────────
// A multi-answer card stores each accepted answer on its own line in
// `back` (see sanitizeCard() in shared.js and openCardModal() in
// dashboard-decks.js, which builds/edits that layout). This pulls the
// individual answers back out, trimmed and with blank lines dropped, and
// always returns at least one element (falling back to the raw `back`
// string) so callers never have to special-case an empty array.
function getCardAnswers(card) {
  const lines = (card?.back || '').split('\n').map(s => s.trim()).filter(Boolean);
  return lines.length ? lines : [(card?.back || '').trim()];
}
// Plain-text display form of a card's back, used anywhere it's shown outside
// study mode (flashcard reveal, card list preview). Multi-answer cards store
// each answer on its own line, which HTML collapses to a single run-together
// line by default — join with ", " instead so all answers stay legible.
function formatCardBack(card) {
  if (card?.type === 'process') return getCardAnswers(card).join(' → ');
  if (card?.type === 'calculation') return card.calcUnit ? `${card.back || ''} ${card.calcUnit}` : (card?.back || '');
  return (card?.answerCount || 1) > 1 ? getCardAnswers(card).join(', ') : (card?.back || '');
}
// Front-text display form of a card, used anywhere the question is shown
// outside the card editor (flashcard front, quiz/gaps prompt, deck card-list
// preview, PDF export). Mark-scheme cards store their raw question in `front`
// with no mark count baked in, so editing the marks later can't leave stale
// text behind — the "(N marks)" suffix is appended here from the single
// source of truth (requiredAnswers, i.e. how many marking points are needed
// for full marks), matching how exam papers print "[4 marks]" after a question.
function formatCardFront(card) {
  const front = card?.front || '';
  if (card?.type === 'markscheme' || card?.type === 'process') {
    const marks = Math.min(Math.max(card.answerCount || 1, 1), Math.max(1, card.requiredAnswers || card.answerCount || 1));
    return `${front} (${marks} mark${marks === 1 ? '' : 's'})`;
  }
  if (card?.type === 'calculation') {
    const marks = 1 + Math.max(0, card.methodRequired || 0);
    return `${front} (${marks} mark${marks === 1 ? '' : 's'})`;
  }
  if (card?.type === 'table') {
    const marks = Math.max(1, getTableBlanks(card).length);
    return `${front} (${marks} mark${marks === 1 ? '' : 's'})`;
  }
  return front;
}

// Lowercased blob of every searchable string on a card, for the deck-detail
// card search (see renderCards() in openDeckDetail, dashboard-decks.js).
// Plain/multi-answer/markscheme/process cards are already fully covered by
// front+back (their pool lives in `back`, one line per answer/point/step),
// but two types keep their real content *outside* front/back entirely:
// `table` (front is just the instruction text; the grid lives in
// `tableData`) and `calculation` (`back` is only the bare numeric answer —
// the unit and any method-marks pool aren't in it). Without this, searching
// a deck for e.g. a table's row label or a calc card's unit/method text
// would silently never match, even though that's exactly the content the
// card is "about".
function cardSearchBlob(card) {
  const parts = [card?.front || '', card?.back || ''];
  if (card?.type === 'table' && card.tableData) {
    (card.tableData.columns || []).forEach(c => { if (c.label) parts.push(c.label); if (c.group) parts.push(c.group); });
    (card.tableData.rows || []).forEach(row => {
      (card.tableData.columns || []).forEach(c => { const v = row?.[c.key]; if (v != null && v !== '') parts.push(String(v)); });
    });
  }
  if (card?.type === 'calculation') {
    if (card.calcUnit) parts.push(card.calcUnit);
    (card.methodPool || []).forEach(p => { if (p) parts.push(p); });
  }
  return latexApproximate(parts.join(' \n ')).toLowerCase();
}

// ── Calculation card matching: numeric comparator (tolerance/rounding,
// unit-aware, accepts equivalent forms like `0.5` vs `1/2` vs `50%`) ────────
// Parses a raw string into {value, unit}. Recognizes a fraction ("1/2"), a
// percentage ("50%", value stored as the fraction 0.5 — so a card whose
// answer is "50%" and one whose answer is "0.5" grade identically), or a
// plain decimal, each with an optional unit token stuck to either side
// ("12kg", "$12", "12 m/s"). Returns null if nothing numeric could be found,
// so callers can treat an unparseable answer as simply wrong rather than
// throwing partway through a study session.
function parseNumericAnswer(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // Percentage: strip a trailing % (with optional space before it) and divide by 100.
  let m = s.match(/^([+-]?[\d,.]+)\s*%$/);
  if (m) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    return Number.isFinite(n) ? { value: n / 100, unit: null } : null;
  }
  // Fraction: a/b, unit (if any) trails the fraction.
  m = s.match(/^([+-]?\d+)\s*\/\s*(\d+)\s*([a-zA-Z°%/]*)$/);
  if (m) {
    const num = parseFloat(m[1]), den = parseFloat(m[2]);
    if (den === 0 || !Number.isFinite(num) || !Number.isFinite(den)) return null;
    return { value: num / den, unit: m[3] ? m[3].trim() : null };
  }
  // Plain number, optionally with a unit stuck to the front ("$12") or back ("12kg", "12 m/s").
  m = s.match(/^([a-zA-Z°$£€]*)\s*([+-]?[\d,]*\.?\d+)\s*([a-zA-Z°%/²³]*)$/);
  if (m) {
    const n = parseFloat(m[2].replace(/,/g, ''));
    if (!Number.isFinite(n)) return null;
    const unit = (m[1] || m[3] || '').trim();
    return { value: n, unit: unit || null };
  }
  return null;
}
// Light unit normalization so trivial formatting differences ("M/S" vs "m/s",
// stray spaces, a handful of common symbol/word aliases) don't fail a
// numerically-correct answer. Not a real unit-conversion system — it compares
// the *label* the card was authored with against the label the user typed,
// it doesn't convert between different units (e.g. cm vs m).
const UNIT_ALIASES = { 'percent': '%', 'pct': '%', 'degrees': '°', 'degree': '°', 'deg': '°', 'metres': 'm', 'meters': 'm', 'seconds': 's', 'secs': 's', 'sec': 's', 'kilograms': 'kg', 'grams': 'g' };
function normalizeUnit(u) {
  if (!u) return '';
  const n = String(u).trim().toLowerCase().replace(/\s+/g, '');
  return UNIT_ALIASES[n] || n;
}
// Rounds `value` to `n` significant figures (n clamped to [1,10] — matches the
// range enforced on the tolerance input in openCardModal). Used by both
// calcMatch() and tableCellMatch() when their tolerance mode is 'sigfig':
// an answer counts as correct if it rounds to the same value as the expected
// answer at that many significant figures, rather than an absolute/percent
// margin. Returns 0 unchanged (toPrecision on 0 is meaningless/throws for
// some inputs) and falls back to the plain value if it isn't finite.
function roundToSigFigs(value, n) {
  if (!Number.isFinite(value) || value === 0) return value;
  const sig = Math.min(10, Math.max(1, Math.round(n) || 3));
  return Number(value.toPrecision(sig));
}
// Grades a calculation card's typed final-answer against card.back/calcUnit,
// returning 'correct' | 'close' | 'wrong'. 'close' covers "right number, unit
// missing/wrong" (calcUnit set) so the UI can show it as partial credit
// rather than flatly wrong, matching every other mode's three-tier result.
function calcMatch(userRaw, card) {
  const expected = parseNumericAnswer(card.back);
  const got = parseNumericAnswer(userRaw);
  if (!expected || !got) return 'wrong';
  let withinTolerance;
  if (card.calcToleranceMode === 'sigfig') {
    withinTolerance = roundToSigFigs(got.value, card.calcTolerance) === roundToSigFigs(expected.value, card.calcTolerance);
  } else {
    const tol = card.calcToleranceMode === 'pct'
      ? Math.abs(expected.value) * ((card.calcTolerance || 0) / 100)
      : (card.calcTolerance || 0);
    // A small fixed epsilon on top of the authored tolerance absorbs floating-
    // point noise (e.g. 0.1+0.2) even when calcTolerance is left at 0.
    withinTolerance = Math.abs(got.value - expected.value) <= (tol + 1e-9);
  }
  if (!withinTolerance) return 'wrong';
  const expectedUnit = normalizeUnit(card.calcUnit || expected.unit);
  if (!expectedUnit) return 'correct';
  return normalizeUnit(got.unit) === expectedUnit ? 'correct' : 'close';
}

// ── Table card matching: a grid (see sanitizeCard()'s tableData in
// shared.js) where some cells are given and some are `null` blanks. Each
// blank is graded independently with the same numeric comparator
// calculation cards use (parseNumericAnswer/normalizeUnit), sharing one
// tolerance/unit setting across the whole table — see
// renderTableQuizCard() in dashboard-study.js.
// Picks which manual combination to pose this rep — random among the
// card's authored/reviewed combinations, so a table card with several
// variants doesn't show the identical blanks every time it's studied while
// never posing an unreviewed (potentially unsolvable) set. Falls back to an
// all-blank-free combo if the card has none yet (e.g. mid-creation preview).
function pickTableCombination(card) {
  const combos = card?.tableData?.combinations || [];
  if (!combos.length) return { name: '', cells: (card?.tableData?.rows || []).map(() => []) };
  return combos[Math.floor(Math.random() * combos.length)];
}
// Flat list of blanks for one specific combination, each carrying its own
// correct answer straight from the answer-key row: {rowIndex, colKey,
// expected}. A row can have more than one blank (cells[rowIndex] is a list
// of column keys, not a single one). Skips any cell reference whose
// row/column no longer exists (e.g. a row deleted after the combination was
// authored) rather than throwing mid-study-session.
function getTableBlanks(card, combo) {
  const rows = card?.tableData?.rows || [];
  const c = combo || pickTableCombination(card);
  const blanks = [];
  (c.cells || []).forEach((colKeys, rowIndex) => {
    (Array.isArray(colKeys) ? colKeys : (colKeys ? [colKeys] : [])).forEach(colKey => {
      if (colKey && rows[rowIndex] && Object.prototype.hasOwnProperty.call(rows[rowIndex], colKey)) {
        blanks.push({ rowIndex, colKey, expected: rows[rowIndex][colKey] });
      }
    });
  });
  return blanks;
}
// Grades one typed value against a blank's correct answer (from
// getTableBlanks()'s `expected`). Returns 'correct' | 'close' | 'wrong',
// exactly like calcMatch().
function tableCellMatch(userRaw, expectedRaw, card) {
  const expected = parseNumericAnswer(expectedRaw);
  const got = parseNumericAnswer(userRaw);
  if (!expected || !got) {
    // Non-numeric cell (e.g. a label) — fall back to lenient text match.
    const norm = s => latexApproximate(String(s ?? '')).toLowerCase().replace(/[^a-z0-9\s]/g,'').replace(/\s+/g,' ').trim();
    return norm(userRaw) && norm(userRaw) === norm(expectedRaw) ? 'correct' : 'wrong';
  }
  let withinTolerance;
  if (card.tableToleranceMode === 'sigfig') {
    withinTolerance = roundToSigFigs(got.value, card.tableTolerance) === roundToSigFigs(expected.value, card.tableTolerance);
  } else {
    const tol = card.tableToleranceMode === 'pct'
      ? Math.abs(expected.value) * ((card.tableTolerance || 0) / 100)
      : (card.tableTolerance || 0);
    withinTolerance = Math.abs(got.value - expected.value) <= (tol + 1e-9);
  }
  if (!withinTolerance) return 'wrong';
  if (!expected.unit) return 'correct';
  return normalizeUnit(got.unit) === normalizeUnit(expected.unit) ? 'correct' : 'close';
}

// ── Process card matching: like markschemeMatch, but checks a step's
// keyword OR any user-added synonym for that step, since a single required
// keyword is often too rigid for a process/causal-chain answer ("enrichment"
// vs "eutrophication" vs "excess nutrients" should all count as the same
// step). exact mode still requires one of the phrases verbatim.
function processStepMatch(userAnswer, keyword, synonyms, exact) {
  if (markschemeMatch(userAnswer, keyword, exact)) return true;
  return (synonyms || []).some(syn => markschemeMatch(userAnswer, syn, exact));
}
function quizMatch(user, correct) {
  const norm = s => latexApproximate(s).toLowerCase().replace(/[^a-z0-9\s]/g,'').replace(/\s+/g,' ').trim();
  const u = norm(user), c = norm(correct);
  if (!u) return 'wrong';
  if (u === c || c.includes(u) || u.includes(c)) return 'correct';
  const uw = new Set(u.split(' ')), cw = c.split(' ');
  const ratio = cw.filter(w => uw.has(w)).length / Math.max(cw.length, uw.size);
  return ratio >= 0.75 ? 'correct' : ratio >= 0.4 ? 'close' : 'wrong';
}
function quizMatchExact(user, correct) {
  const norm = s => latexApproximate(s).toLowerCase().replace(/\s+/g,' ').trim();
  return norm(user) === norm(correct) ? 'correct' : 'wrong';
}
// Mark-scheme keyword spotting: unlike quizMatch (which compares two short,
// roughly-equal-length answers), a mark-scheme answer is a full paragraph that
// a single keyword/point should be found *within* — so this checks for the
// keyword phrase as a substring of the (normalized) answer rather than overall
// similarity between the two. Exact mode requires the whole phrase verbatim;
// fuzzy mode also accepts most of a multi-word keyword's significant words
// appearing anywhere in the answer, so a paraphrase of the same point still
// counts (e.g. "moves down its concentration gradient" for keyword "concentration
// gradient").
function markschemeMatch(userAnswer, keyword, exact) {
  const norm = s => latexApproximate(s).toLowerCase().replace(/[^a-z0-9\s]/g,'').replace(/\s+/g,' ').trim();
  const u = norm(userAnswer), k = norm(keyword);
  if (!u || !k) return false;
  if (u.includes(k)) return true;
  if (exact) return false;
  const words = k.split(' ').filter(w => w.length > 2);
  if (!words.length) return false;
  const hits = words.filter(w => u.includes(w)).length;
  return (hits / words.length) >= 0.7;
}

// ── Custom + built-in preset registry ───────────────────────────────
// Returns all presets as { key, name, theme, isCustom } entries,
// built-ins first then user presets. Keys for user presets are
// 'custom_<timestamp>' (stable after creation).
function getAllPresets() {
  const builtIn = Object.entries(THEME_PRESETS).map(([key, p]) => ({ key, name: p.name, theme: p, isCustom: false }));
  const custom  = (state.settings.customPresets || []).map(p => ({ key: p.key, name: p.name, theme: p.theme, isCustom: true }));
  return [...builtIn, ...custom];
}

// ── Tab order / visibility (Settings → Navigation) ──────────────────
// Returns NAV_ITEMS in the user's saved order, tolerating a stale saved
// order (e.g. after an update adds a new tab — it gets appended at the end
// rather than silently disappearing).
function getOrderedNavItems() {
  const byId = Object.fromEntries(NAV_ITEMS.map(n => [n.id, n]));
  const order = (state.settings.navOrder || []).filter(id => byId[id]);
  const ordered = order.map(id => byId[id]);
  NAV_ITEMS.forEach(n => { if (!order.includes(n.id)) ordered.push(n); });
  // Migration: saved orders from before the Community tab existed get it in
  // its default slot (between Analytics and Settings) instead of appended
  // after About — matches NAV_ITEMS for fresh installs.
  if (order.length && !order.includes('community')) {
    const ci = ordered.findIndex(n => n.id === 'community');
    const si = ordered.findIndex(n => n.id === 'settings');
    if (ci > -1 && si > -1 && ci > si) ordered.splice(si, 0, ordered.splice(ci, 1)[0]);
  }
  return ordered;
}
function getVisibleNavItems() {
  const hidden = new Set(state.settings.hiddenTabs || []);
  return getOrderedNavItems().filter(n => !hidden.has(n.id));
}
function getHiddenNavItems() {
  const hidden = new Set(state.settings.hiddenTabs || []);
  return getOrderedNavItems().filter(n => hidden.has(n.id));
}
let navDrawerOpen = false; // hidden-tabs drawer at the bottom of the sidebar, collapsed by default

// ── Pinned decks (top of the left sidebar, above the tab list) ──────
function togglePinDeck(deckId) {
  const deck = state.decks.find(d => d.id === deckId);
  if (!deck) return;
  deck.pinned = !deck.pinned;
  scheduleSave(); renderSidebar();
  showToast(deck.pinned
    ? `📌 Pinned "${deck.name}" — it stays at the top of your menu`
    : `Unpinned "${deck.name}" from the menu`);
  // Flip every visible pin button for this deck in place (home cards, deck
  // grid, deck-detail header — all carry data-deck), so the highlight and
  // tooltip update the instant you click. A full renderView('decks') here
  // would also destroy an open deck-detail view just to refresh one icon.
  const pinBtns = document.querySelectorAll(`.pin-toggle[data-deck="${deckId}"]`);
  if (pinBtns.length) {
    pinBtns.forEach(b => {
      b.classList.toggle('pinned', deck.pinned);
      b.title = deck.pinned ? 'Unpin from sidebar' : 'Pin to sidebar';
    });
  } else if (state.view === 'home') {
    // No data-deck buttons in this page bundle (partial deploy): re-render
    // the view so the highlight still flips immediately.
    renderView('home');
  } else if (state.view === 'decks' && !document.getElementById('card-grid')) {
    // Same fallback on Decks — but never clobber an open deck-detail view
    // (its card grid is in the DOM) just to refresh a pin icon.
    renderView('decks');
  }
}

// ── Cross-page navigation seam (multi-page site build) ───────────────
// In the single-page app, navigate() switched views inside one document, so
// in-memory state the caller had just mutated (state.studyScope set by a
// "Study Now" button, state.deckNav reset by a tour step, a deck to open…)
// simply survived — one shared `state` object. Splitting the views across
// separate .html pages turns every cross-view jump into a real navigation,
// so that same intent is handed over explicitly:
//   1. flushSave() — land any pending debounced save before unload;
//   2. writeNavHandoff() — snapshot the mutated in-memory bits plus the
//      target view into sessionStorage (per-tab, exactly the lifetime the
//      in-memory state had before);
//   3. the target page's init() (dashboard-bootstrap.js) reads the handoff
//      back and applies it before its first render.
// None of this runs in the extension build (PAGE_VIEWS contains everything
// there, and writeNavHandoff() is isExtension-gated besides).
let _pendingOpenDeckId = null;

function urlForView(viewId) {
  // Relative to the landing root (ROOT_REL), so the same page produces the
  // right URL whether the site is served at /, /dashboard/, or anywhere else:
  //   from /          → 'study/#decks'      → /study/#decks
  //   from /study/    → '../capture/#x'     → /capture/#x
  //   from /dashboard/study/ → '../#home'   → /dashboard/#home
  const route = viewId in VIEW_ROUTES ? VIEW_ROUTES[viewId] : '';
  return route ? `${ROOT_REL}${route}/#${viewId}` : `${ROOT_REL}#${viewId}`;
}

// Deep-link URL for one Settings panel — the #settings/<key> payload is
// resolved by dashboard-settings.js's scSettingsApplyHash (scroll + flash),
// with aliases (#settings/scratchpad → the scratch panel, etc).
function settingsPanelUrl(panelKey) {
  const route = VIEW_ROUTES.settings || 'settings';
  return `${ROOT_REL}${route}/#settings/${panelKey}`;
}
// The app-wide way to "leave" for Settings without actually leaving: the
// full Settings page opens in a NEW TAB, deep-linked to the panel in
// question, so the current page — a study session, the decks browser, a
// half-filled modal — stays exactly as it was. Callers pair this with an
// in-app modal/popover that handles the common edits on the spot (see
// openSettingsPanelModal in dashboard-settings.js and the scratchpad's
// ⋯ popover footer). Single-document builds (extension) can't spawn a
// meaningful tab of the same document — drain any modals and jump in-page.
function openSettingsInNewTab(panelKey) {
  if (typeof isExtension !== 'undefined' && isExtension) {
    try { closeModal(true); } catch (e) {}
    if (typeof gotoSettingsPanel === 'function') gotoSettingsPanel(panelKey);
    else navigate('settings');
    return;
  }
  window.open(settingsPanelUrl(panelKey), '_blank');
}

function writeNavHandoff(viewId) {
  if (isExtension) return;
  try {
    sessionStorage.setItem('scima_nav_handoff', JSON.stringify({
      view: viewId,
      studyScope: state.studyScope,
      studyRefine: state.studyRefine,
      deckNav: state.deckNav,
      openDeckId: _pendingOpenDeckId,
    }));
  } catch (e) { console.warn('[SCIMA] nav handoff write failed — the target page will open with defaults:', e); }
  _pendingOpenDeckId = null;
}

function readNavHandoff() {
  try {
    const raw = sessionStorage.getItem('scima_nav_handoff');
    sessionStorage.removeItem('scima_nav_handoff');
    return raw ? JSON.parse(raw) : null;
  } catch (e) { console.warn('[SCIMA] nav handoff read failed:', e); return null; }
}

function gotoViewPage(viewId, urlOverride) {
  // The guided tour piggybacks its step number on the next real save (see
  // _advance() in dashboard-onboarding.js — deliberately not scheduleSave'd),
  // so sync the live step and force-write before swapping pages, or a tour
  // that crosses a page boundary would resume from a stale step.
  let touring = false;
  try { touring = (typeof _tut !== 'undefined' && !!_tut); } catch (e) {}
  if (touring) {
    try {
      state.settings.onboarding = state.settings.onboarding || {};
      state.settings.onboarding.step = _tut.stepIdx;
      state.settings.onboarding.stepCount = TUTORIAL_STEPS.length;
      state.settings.onboarding.version = TUTORIAL_VERSION;
    } catch (e) {}
  }
  flushSave(touring);
  writeNavHandoff(viewId);
  // urlOverride lets a cross-page jump carry a deep-link payload the plain
  // #<viewId> form can't express — gotoSettingsPanel('subjects') from the
  // decks page lands on settings/#settings/subjects, not the page top.
  location.href = urlOverride || urlForView(viewId);
}

// Multi-page fallback for openDeckDetail(). On any route that loads
// dashboard-decks.js (the /study/ route), the real openDeckDetail() declared
// there replaces this one (a later function declaration wins in the shared
// global scope), so the decks view behaves exactly as before. Everywhere
// else — the sidebar's pinned-deck rows, the onboarding tour — opening a
// deck means loading the study route with that deck's detail already open;
// the handoff's openDeckId is applied by bootstrap's init() on arrival.
function openDeckDetail(deckId) {
  if (!deckId) return;
  const deck = state.decks.find(d => d.id === deckId);
  if (!deck) return;
  _pendingOpenDeckId = deckId;
  gotoViewPage('decks');
}

function navigate(viewId) {
  if (viewId !== 'study' && typeof clearQuizTimer === 'function') clearQuizTimer();
  // Retired/unknown ids (the removed Mark Tracker tabs, stale saved
  // navOrder entries) are a no-op rather than a blank render.
  if (!(viewId in VIEW_ROUTES) && !PAGE_VIEWS.includes(viewId)) return;
  // Site build: views live on separate route pages — a view not hosted here
  // is a real navigation. Single-document builds: PAGE_VIEWS holds every
  // view id, so this never triggers and the in-page switch below runs.
  if (!PAGE_VIEWS.includes(viewId) && !isExtension && viewId in VIEW_ROUTES) {
    gotoViewPage(viewId);
    return;
  }
  // Safety net for stale mixes: PAGE_VIEWS says this page hosts the view but
  // the document has no container for it (e.g. the declaration came from a
  // different page's cached HTML) — make it a real cross-page jump instead
  // of silently setting a hash on the wrong document.
  if (!isExtension && viewId in VIEW_ROUTES &&
      !document.getElementById(`view-${viewId}`)) {
    gotoViewPage(viewId);
    return;
  }
  state.view = viewId;
  closeNav(); // picking a destination folds the drawer away again
  // The nav tab for the page stays lit while any of its views shows
  // (Quests keeps "Analytics" lit while it shows.) Views with their own
  // nav entry (Community, though hosted on the Home page) light only
  // themselves — see navIdForView().
  const activeNav = navIdForView(viewId);
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === activeNav));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${viewId}`));
  renderView(viewId);
  renderPageTabs();
  // Keep the URL hash in step with in-page view switches (shareable links,
  // sane Back-button behaviour) without piling up history entries — but
  // never truncate a deep-link payload (#decks/Science/Biology,
  // #study?scope=…) that a module is about to parse on first render.
  try {
    const cur = location.hash.replace(/^#/, '');
    const owns = cur === viewId || cur.startsWith(viewId + '/') || cur.startsWith(viewId + '?');
    if (!owns) history.replaceState(null, '', `#${viewId}`);
  } catch (e) {}
}
function routeOfView(viewId) {
  return viewId in VIEW_ROUTES ? VIEW_ROUTES[viewId] : viewId;
}
// The nav item a view lights up. A view with its own nav entry lights that
// entry; a view merged into another page's tab bar WITHOUT one of its own
// (Quests on Analytics) lights its host's entry instead. Route grouping
// alone can't decide this: Community shares the landing route '' with Home
// yet keeps its own nav entry, so comparing routes would light Home and
// Community simultaneously.
function navIdForView(viewId) {
  if (NAV_ITEMS.some(n => n.id === viewId)) return viewId;
  return routeOfView(viewId);
}
// In-page tab bar for pages hosting more than one view (Analytics⇄Quests)
// — the UI face of "six tabs, six pages" while keeping merged views one tap
// away. Reuses the same segmented .tab-bar/.tab-btn look as the in-view
// selectors (Quests⇄Achievements), at half the viewport width (see
// dashboard.css). Single-view pages render nothing.
function renderPageTabs() {
  // Rendered into two hosts: the in-flow tray (#page-tabs) and a fixed clone
  // (#page-tabs-float) that fades in when the in-flow one scrolls out of
  // sight — see the IntersectionObserver wiring further below. Single-view
  // pages leave both hosts empty (and hidden).
  const hosts = [document.getElementById('page-tabs'), document.getElementById('page-tabs-float')];
  hosts.forEach(h => { if (h) h.innerHTML = ''; });
  if (PAGE_VIEWS.length < 2) return;
  // The bar exists to reach views the sidebar nav CAN'T (Quests, merged into
  // the Analytics page without a nav entry of its own). Where every hosted
  // view has its own nav tab — Home + Community on the landing page — the
  // nav is the single entry point and a second, in-page switcher would just
  // be a duplicate reference to the other view on this page.
  if (PAGE_VIEWS.every(v => NAV_ITEMS.some(n => n.id === v))) return;
  hosts.forEach(host => {
    if (!host) return;
    const bar = el('div', { class: 'tab-bar' });
    PAGE_VIEWS.forEach(v => {
      const meta = VIEW_TABS[v] || { icon: '', label: v };
      bar.appendChild(el('button', {
        class: `tab-btn${state.view === v ? ' active' : ''}`,
        'data-view': v,
        onclick: () => navigate(v),
      }, el('span', { class: 'page-tab-icon' }, scIcon(meta.icon)), meta.label));
    });
    host.appendChild(bar);
  });
}

// ── Collapsible nav drawer ───────────────────────────────────────────
// The docked sidebar is gone: navigation lives in an overlay drawer whose
// toggle is the logo mark itself (#logo-icon, ✦ replaced by ≡). Closed, the
// mark is a floating circle top-left (same visual language as the ⓘ help
// button, with hover/active touch states); opening slides the drawer in
// from the left over a dim backdrop (the modal pattern: click-outside or
// Esc closes, focus returns to the toggle) and the mark settles into the
// drawer header, where it doubles as the close button. The slide is
// transform-only and the labels fade via opacity — compositor-friendly, no
// reflow of the content behind — and .power-saving / prefers-reduced-motion
// switch the motion off (see dashboard.css). visibility:hidden parks the
// closed drawer out of the tab order.
let navOpen = false;
let _navReturnFocus = null;
function openNav() {
  if (navOpen) return;
  navOpen = true;
  _navReturnFocus = document.activeElement;
  document.body.classList.add('nav-open');
  const sb = document.getElementById('sidebar');
  sb.setAttribute('aria-hidden', 'false');
  document.getElementById('logo-icon').setAttribute('aria-expanded', 'true');
  sb.focus();
}
function closeNav() {
  if (!navOpen) return;
  navOpen = false;
  document.body.classList.remove('nav-open');
  document.getElementById('sidebar').setAttribute('aria-hidden', 'true');
  document.getElementById('logo-icon').setAttribute('aria-expanded', 'false');
  _navReturnFocus?.focus?.();
  _navReturnFocus = null;
}
// Resolves a view's render fn by name off window. The old renderView() built
// an object literal referencing all sixteen render fns eagerly — fine when
// every module is always loaded (extension), but a ReferenceError on a site
// page whose slice doesn't define them all. Same result as before wherever
// the fn exists; where it doesn't, renderView() below redirects to the page
// that hosts the view instead of throwing.
function viewRenderer(id) {
  const FC_RENDERERS = { home: 'renderHome', decks: 'renderDecks', study: 'renderStudy',
    library: 'renderLibrary', analytics: 'renderAnalytics', quests: 'renderQuests', settings: 'renderSettings',
    about: 'renderAbout', community: 'renderCommunity', games: 'renderGames',
    packs: 'renderPacks' };
  return FC_RENDERERS[id] ? window[FC_RENDERERS[id]] : null;
}
function renderView(id) {
  const fn = viewRenderer(id);
  const c = document.getElementById(`view-${id}`);
  if (!fn || !c) {
    // Site build: that view lives on another route — go there rather than
    // silently doing nothing (mirrors navigate()'s cross-page branch).
    if (!isExtension && id in VIEW_ROUTES && !PAGE_VIEWS.includes(id)) gotoViewPage(id);
    return;
  }
  c.innerHTML = '';
  fn(c);
  // URL deep links: let the page module mirror its navigation state into
  // location.hash (replaceState, no history spam) so folder paths, open
  // decks/books and study sessions survive refreshes and can be shared.
  try {
    const sync = (typeof window !== 'undefined' && window.SCIMA_URL_SYNC) || {};
    if (typeof sync[id] === 'function') sync[id]();
  } catch (e) {}
}

// ── URL deep links ─────────────────────────────────────────────────────────
// Hash payloads keep every route static-hostable (the 404-to-home fallback
// also maps /decks/<path> and /library/<path> onto the hash form, so the
// path-style URLs work too). Shape:
//   #decks/<Subject>/<folder…>/<deck>      names, resolved leniently
//   #library/<folder…>/<book>              ditto, last seg may open a book
//   #packs/<pack>                          pack file stem / name → detail modal
//   #community/<deckId>                    server deck id → detail screen
//   #study?scope=…&mode=…&seed=…&qid=…&timed=…
function scParseHash() {
  if (typeof location === 'undefined' || !location.hash) return null;
  const h = location.hash.replace(/^#/, '');
  if (!h) return null;
  const qi = h.indexOf('?');
  const head = qi >= 0 ? h.slice(0, qi) : h;
  const segs = head.split('/').filter(Boolean).map(s => {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  });
  let params = null;
  if (qi >= 0 && typeof URLSearchParams !== 'undefined') params = new URLSearchParams(h.slice(qi + 1));
  return { raw: h, head, segs, params };
}
function scReplaceHash(frag) {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  const url = location.pathname + location.search + (frag ? '#' + frag : '');
  try { history.replaceState(null, '', url); } catch (e) {}
}
function scSeg(s) { return encodeURIComponent(String(s).replace(/\/+/g, ' ')); }

// Lenient name resolver for deep-link path segments: exact id, then exact
// name (case/whitespace-insensitive), then first prefix/substring hit.
// Returns the matched entry ({ id, name, ... }) or null. Shared by the
// per-page appliers (scDeeksApplyHash / scLibraryApplyHash) so shared URLs
// survive case changes and small typos in names.
function matchName(list, raw) {
  if (!Array.isArray(list) || raw == null) return null;
  const want = String(raw).trim();
  if (!want) return null;
  const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
  const w = norm(want);
  let hit = list.find(x => x && x.id === want);
  if (hit) return hit;
  hit = list.find(x => x && norm(x.name) === w);
  if (hit) return hit;
  hit = list.find(x => x && norm(x.name).startsWith(w));
  if (hit) return hit;
  hit = list.find(x => x && norm(x.name) && w.startsWith(norm(x.name)));
  if (hit) return hit;
  return list.find(x => x && norm(x.name).includes(w)) || null;
}

function renderSidebar() {
  const totalXP = state.trackerState?.totalXP || 0;
  const { level, xpIntoLevel, xpForNextLevel } = levelFromXP(totalXP);
  document.getElementById('xp-level').textContent = `Lv.${level}`;
  document.getElementById('xp-fill').style.width = `${Math.min(100,(xpIntoLevel/xpForNextLevel)*100)}%`;
  document.getElementById('xp-label').textContent = `${fmtXP(xpIntoLevel)}/${fmtXP(xpForNextLevel)}`;

  // Pinned decks — quick-access shortcuts above the tab list
  const pinWrap = document.getElementById('pinned-decks');
  pinWrap.innerHTML = '';
  const pinned = state.decks.filter(d => d.pinned);
  if (pinned.length) {
    pinWrap.appendChild(el('div', { class: 'nav-section-label', style: 'padding-top:8px' }, scLbl('pin',' Pinned')));
    pinned.forEach(deck => {
      const due = getDueCards(deck.cards).length;
      pinWrap.appendChild(el('div', { class: 'pinned-deck-row', role: 'button', tabindex: '0',
        'aria-label': `Open deck ${deck.name}`, onclick: () => openDeckDetail(deck.id),
        onkeydown: clickKeys(() => openDeckDetail(deck.id)) },
        el('span', { class: 'pinned-deck-emoji' }, scAuto(deck.emoji || 'books')),
        el('span', { class: 'pinned-deck-name' }, deck.name),
        due > 0 ? el('span', { class: 'pinned-deck-due' }, String(due)) : null,
        el('button', { class: 'pinned-deck-study', title: 'Study now', 'aria-label': `Study ${deck.name} now`, onclick: e => { e.stopPropagation(); state.studyScope = [{ type:'deck', id:deck.id }]; navigate('study'); } }, scIcon('play'))
      ));
    });
  }

  const nav = document.getElementById('nav');
  nav.innerHTML = '';

  let dragSrcId = null;

  getVisibleNavItems().forEach((n, idx) => {
    const shortcutNum = idx < 9 ? idx + 1 : null;
    const btn = el('button', {
      class: `nav-btn${navIdForView(state.view) === n.id ? ' active' : ''}`,
      'data-view': n.id,
      draggable: 'true',
      onclick: () => navigate(n.id),
      title: shortcutNum ? `${n.label} (Alt+Shift+${shortcutNum})` : n.label,
    },
      el('span', { class: 'nav-icon' }, scIcon(n.icon)),
      el('span', { class: 'nav-label' }, n.label),
    );

    btn.addEventListener('dragstart', e => {
      dragSrcId = n.id;
      btn.style.opacity = '0.4';
      e.dataTransfer.effectAllowed = 'move';
    });
    btn.addEventListener('dragend', () => { btn.style.opacity = ''; });
    btn.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; btn.style.background = 'rgba(255,255,255,0.08)'; });
    btn.addEventListener('dragleave', () => { btn.style.background = ''; });
    btn.addEventListener('drop', e => {
      e.preventDefault();
      btn.style.background = '';
      if (!dragSrcId || dragSrcId === n.id) return;
      const order = state.settings.navOrder ? [...state.settings.navOrder] : NAV_ITEMS.map(x => x.id);
      const fromIdx = order.indexOf(dragSrcId);
      const toIdx   = order.indexOf(n.id);
      if (fromIdx === -1 || toIdx === -1) return;
      order.splice(fromIdx, 1);
      order.splice(toIdx, 0, dragSrcId);
      state.settings.navOrder = order;
      scheduleSave();
      renderSidebar();
    });
    nav.appendChild(btn);
  });

  // Hidden-tabs drawer — collapsed by default, tucked at the bottom of the
  // nav list so hiding a tab in Settings never means losing access to it.
  const hiddenItems = getHiddenNavItems();
  if (hiddenItems.length) {
    nav.appendChild(el('button', { class: `nav-drawer-toggle${navDrawerOpen ? ' open' : ''}`, onclick: () => { navDrawerOpen = !navDrawerOpen; renderSidebar(); } },
      el('span', { class: 'nav-drawer-chevron' }, scIcon('chevron-right')), `Hidden (${hiddenItems.length})`));
    if (navDrawerOpen) {
      const drawer = el('div', { class: 'nav-drawer' });
      hiddenItems.forEach(n => {
        drawer.appendChild(el('button', { class: `nav-btn nav-btn-hidden${navIdForView(state.view) === n.id ? ' active' : ''}`, onclick: () => navigate(n.id) },
          el('span', { class: 'nav-icon' }, scIcon(n.icon)), el('span', { class: 'nav-label' }, n.label)));
      });
      nav.appendChild(drawer);
    }
  }

  // Build badge at the foot of the nav, directly above the footer divider.
  // Rendered here (not in each page's static HTML) so it exists on every route
  // and — more importantly — reports the version of the JS that is ACTUALLY
  // running in this document. That's the whole point: with one document per
  // route, a stale cached copy of /#home next to a fresh /#study shows two
  // different numbers side by side, which is the mismatch this is for.
  const sb = document.getElementById('sidebar');
  if (sb) {
    let badge = document.getElementById('sidebar-version');
    if (!badge) {
      badge = el('div', { id: 'sidebar-version' });
      sb.insertBefore(badge, document.getElementById('sidebar-footer'));
    }
    badge.innerHTML = '';
    badge.title = 'Build version — if two tabs disagree, one of them is serving a cached page from an older deploy. A hard reload fixes it.';
    badge.append(
      el('span', { class: 'sv-label' }, 'build'),
      el('span', { class: 'sv-tag' }, APP_VERSION)
    );
  }

  const fs = document.getElementById('footer-stats');
  fs.innerHTML = '';
  [['flame',state.streak,'Streak'],['star',fmtXP(totalXP),'XP'],['trophy',level,'Level']].forEach(([ic,val,lab]) => {
    fs.appendChild(el('div', { class: 'foot-stat' },
      el('div', {}, scIcon(ic)), el('div', { class: 'fs-val' }, String(val)), el('div', { class: 'fs-lab' }, lab)));
  });
}

let _modalReturnFocus = null;
// ── Modal stack ────────────────────────────────────────────────────────────
// openModal() called while a modal is already showing pushes the current
// level (title, body DOM, focus, onClose) onto a stack instead of wiping it;
// closeModal() pops one level back. Dialogs launched FROM a dialog — the
// subject editor inside the decks page's "Manage Subjects" settings modal,
// the citation picker inside the card editor, a confirmDestructive from any
// modal — now return to their parent instead of destroying it. closeModal(true)
// drains every level: use it before navigating away so no stale parent
// resurfaces over the new view. opts.onClose fires once when its own level
// closes (popped or drained) — the settings-panel modal uses it to refresh
// the host view behind it.
const _modalStack = [];
let _modalOnClose = null;
function openModal(title, bodyFn, opts = {}) {
  const backdrop = document.getElementById('modal-backdrop');
  const body = document.getElementById('modal-body');
  if (!backdrop.classList.contains('hidden')) {
    _modalStack.push({
      titleNodes: [...document.getElementById('modal-title').childNodes],
      nodes: [...body.childNodes],
      focus: document.activeElement,
      onClose: _modalOnClose,
    });
    body.replaceChildren();
  } else {
    _modalReturnFocus = document.activeElement;
    body.replaceChildren();   // fresh open: drop the previous dialog's remnants
  }
  _modalOnClose = typeof opts.onClose === 'function' ? opts.onClose : null;
  const _titleEl = document.getElementById('modal-title');
  _titleEl.replaceChildren(...(typeof title === 'string' ? [document.createTextNode(title)]
    : Array.isArray(title) ? title : [title]));
  bodyFn(body);
  backdrop.classList.remove('hidden');
  document.getElementById('modal-box').focus();
}
function closeModal(all = false) {
  const fire = fn => { if (typeof fn === 'function') { try { fn(); } catch (e) {} } };
  fire(_modalOnClose);
  let prev = _modalStack.pop();
  while (all && prev) { fire(prev.onClose); prev = _modalStack.pop(); }
  _modalOnClose = prev ? prev.onClose : null;
  if (prev) {
    document.getElementById('modal-title').replaceChildren(...(prev.titleNodes || []));
    document.getElementById('modal-body').replaceChildren(...prev.nodes);
    if (prev.focus && prev.focus.isConnected) prev.focus.focus();
    else document.getElementById('modal-box').focus();
    return;
  }
  document.getElementById('modal-backdrop').classList.add('hidden');
  _modalReturnFocus?.focus?.();
  _modalReturnFocus = null;
}
document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-backdrop').addEventListener('click', e => {
  if (e.target === document.getElementById('modal-backdrop')) closeModal();
});

// ── Page help (the ⓘ button, top-left, on every screen) ─────────────
const PAGE_HELP = {
  home: { icon:'home', title:'Home', intro:'Your daily dashboard — a snapshot of what\u2019s due and quick access to your decks.', tips:[
    'The stat cards show cards due today, how many you\u2019ve reviewed, your retention %, and your day streak.',
    'The Daily Goal bar tracks today\u2019s review count against your target (change it in Settings).',
    'Click a deck\u2019s "Study Now" to jump straight into a session for that deck.',
    'Click the pin button on a deck card to pin it to the top of the sidebar for quick access.',
  ]},
  community: { icon:'globe', title:'Community', intro:'Search, preview and download decks shared by the SCIMA community — and share your own.', tips:[
    'The dot next to the top bar shows whether the community API is reachable; popular decks load beneath the search box.',
    'Search matches names, subjects, authors, descriptions and tags; sort by relevance, newest or popularity.',
    'Open a deck to see its stats, metadata and tags; "Download deck" saves its SCIMA JSON export to your device.',
    '"＋ Add to dashboard" copies the deck straight into your own decks under a subject (and optional folder) of your choice — it counts as a download for the deck\'s author.',
    'Drop a SCIMA JSON export on the upload panel to share it: add a description, author and tags, pick subject/level/exam board, then upload.',
  ]},
  decks: { icon:'books', title:'Decks', intro:'Organize your flashcards into decks, grouped by subject and folder.', tips:[
    'Drag decks and folders with the mouse — or on a touchscreen, LONG-PRESS (hold ~a third of a second) a deck or folder to lift it, then drag it onto a folder row or a breadcrumb and let go. Taps and scrolls keep their usual meanings.',
    'Browse by subject, then drill into folders and decks.',
    'Use the buttons at the top to create a new deck or folder.',
    'Drag and drop decks or folders onto each other to reorganize them.',
    'Open a deck to add, edit, reorder, or delete individual cards.',
    'Inside a deck: click a card to select it, Shift+click to select a range, Ctrl/Cmd+click to toggle individual cards, or click-and-drag across empty space to rubber-band select several at once.',
    'With cards selected, use "Move to Deck…" to move them into an existing deck or a brand-new one.',
    'Each deck shows how many cards are "mature" (well-learned) out of the total.',
    'AI Capture lives inside "+ New Deck": the AI Capture tab (sparkles icon) generates cards from pasted text (local LLM server or any chat AI via Copy / Paste) straight into the new deck — or into an existing one via its destination toggle.',
    'The “Aa Case…” buttons (subject, folder, deck and card-selection bars) batch-standardize letter case and end punctuation — with a preview, scope pickers (fronts by card type, backs, hints, deck/folder names) and an Undo toast.',
    'In the card editor, “Create multi-answer” (scissors icon, right of the 3×2 card-type grid) splits a comma-separated Basic back — “income tax, national insurance, …” — straight into a Multi-answer pool, required-count set to the whole list.',
  ]},
  study: { icon:'brain', title:'Study', intro:'Pick a scope and a mode, then start a review session.', tips:[
    'Recents gives one-click access to scopes you\u2019ve studied before — "All Decks" is always pinned first. Click the pin on any recent to pin it too, so it stays put instead of aging out.',
    'Click "Browse Decks…" to open the full deck explorer: browse Subjects → Folders → Decks and check any combination of them (even across different folders) to build a combined study scope.',
    'Modes: SRS Review (due cards, spaced repetition), Cram (all cards, no scheduling), Written Quiz (type your answer), Fill in the Gaps, Weakness (cards you struggle with), and Multiple Choice (pick the right answer from 4, basic cards only). A green Show Hint button in the corner works in any mode — using it halves that card\'s XP.',
    'During a card: click it (or Reveal) to see the answer, use Hint or Skip, then rate how well you knew it — Again / Hard / Good / Easy — which schedules when you\u2019ll see it next.',
    'Toggle "Show card images during study" if your cards have images and you\u2019d rather hide them.',
    'Session History stores every answer with its correct-ness: “Repeat wrong (N)” on a past session replays only the cards you missed, in the original order and mode.',
  ]},
  library: { icon:'book-open', title:'Library', intro:'Import book, PDF, EPUB, or article source texts so you can cite them from your flashcards.', tips:[
    '"+ Add Source" imports a file; "Import" brings in previously exported Library data.',
    'Use "New Folder" to organize sources into folders.',
    'Open a source to read it, and highlight text to cite it directly into a new or existing card.',
    'Cards linked to a citation show a source badge and can jump back to the exact passage.',
  ]},
  analytics: { icon:'chart-bar', title:'Analytics', intro:'Charts and stats on your learning performance over time.', tips:[
    'The heatmap and trend charts show your review activity and accuracy over time.',
    'Deck and subject breakdowns show mature-card progress at a glance.',
    'Use this page to spot which decks or subjects need more attention.',
  ]},
  quests: { icon:'target', title:'Quests & Achievements', intro:'Track your level, XP, streak, daily quests, and unlockable achievements.', tips:[
    'The header card shows your level, total XP, and current day streak.',
    'Quests tab: short-lived daily goals (e.g. review 20 cards today) that award bonus XP when completed — they reset each day.',
    'Achievements tab: permanent milestones for card count, review count, deck count, streak length, mature cards, citations, imported sources, and single-day review records. Each one unlocks once and stays unlocked.',
  ]},
  settings: { icon:'gear', title:'Settings', intro:'Configure the SRS algorithm, subjects, notifications, accessibility, appearance, and your data.', tips:[
    'Help: replay the guided tour. It builds a real practice deck as it goes — keep it at the end, or discard it and start clean.',
    'Algorithm & Notifications: choose FSRS or SM-2, auto-suspend leeches, enable text-to-speech or daily reminders, toggle power-saving mode.',
    'AI Card Generation: point it at a local LLM server (LM Studio, Ollama, llama.cpp — anything OpenAI-compatible) to write cards from pasted text. Nothing is sent to a hosted API and there\u2019s no key to store.',
    'Study & Accessibility: set your Smart Definition language, pinyin display, dyslexia-friendly mode, high contrast, and where a book resumes when reopened. Daily review goal, new cards per day and leech threshold live here too.',
    'Theme Schedule: switch themes automatically at set times, per weekday, or at sunrise/sunset.',
    'Subjects: add, rename, recolour or hide the subjects your decks and folders are grouped by. Hiding keeps the decks — they just stop offering that subject in pickers.',
    'Scratchpad: defaults for the per-question drawing pad used in study sessions.',
    'Navigation: reorder the sidebar tabs or hide them into the drawer.',
    'Data Management: "Export All Data" downloads a complete .zip backup — every deck/card, folder, source (including bundled PDFs and illustrated EPUBs), review history, achievements, tracker data, streak, and recent study scopes. "Import" reads that .zip (or an older .json export) back in, either merging with or replacing your current data.',
  ]},
  packs: { icon:'package', title:'Packs', intro:'Official deck packs curated by SCIMA — prebuilt .json exports you can add to your decks in one tap.', tips:[
    'Each pack offers exactly two actions: Add to Decks (imports a fresh copy into YOUR browser — nothing is uploaded and existing decks are never touched) and Download (the raw .json file).',
    'Open a pack (tap its title) for a detail view with its contents and a shareable link — anyone following the link lands straight on that pack.',
    'Adding the same pack twice creates a second independent copy — packs never merge into decks you already have.',
  ]},
  about: { icon:'help', title:'About', intro:'What SCIMA Learning is — rendered live from the ABOUT.md file at the site root.', tips:[
    'The markdown is fetched and rendered on every load, so this page always matches the deployed file — no rebuild needed to update it.',
    'Supported markdown: headings, paragraphs, bullet/numbered lists, blockquotes, code fences, inline code, bold, italics, links, and --- rules.',
  ]},
};
// Themed circular ⓘ for contextual explainers (study-mode cards, the Study
// picker header, Settings → SRS Algorithm). All visuals are INLINE so the
// button keeps its theme even if a stylesheet merge/ordering loss drops the
// .help-btn rules; the classes remain as hooks (and .mode-help-btn still
// positions it in a card corner when the stylesheet is intact — the inline
// position below covers the case where it isn't). Hover/touch feedback is
// wired here too, for the same reason.
function makeHelpBtn(title, onclick, pinnedToCorner) {
  const b = el('button', {
    class: 'help-btn' + (pinnedToCorner ? ' mode-help-btn' : ''),
    title, 'aria-label': title,
    style: (pinnedToCorner ? 'position:absolute;top:10px;right:10px;' : '') +
      'width:22px;height:22px;border-radius:50%;border:1px solid var(--border);' +
      'background:var(--surface);color:var(--blue);' +
      'line-height:1;display:inline-flex;align-items:center;' +
      'justify-content:center;cursor:pointer;opacity:0.75;flex-shrink:0;padding:0;' +
      'transition:opacity 0.15s,transform 0.15s,box-shadow 0.15s;',
    onclick,
  }, scIcon('info'));
  b.addEventListener('mouseenter', () => { b.style.opacity = '1'; b.style.transform = 'scale(1.1)'; b.style.boxShadow = '0 4px 12px rgba(0,0,0,0.35)'; });
  b.addEventListener('mouseleave', () => { b.style.opacity = '0.75'; b.style.transform = ''; b.style.boxShadow = ''; });
  return b;
}

// FSRS vs SM-2 explainer — opened from the ⓘ beside Settings → SRS Algorithm
// and from the Study picker's header. Describes THIS build's schedulers
// (shared/srs-core.js), not the textbook algorithms.
function openAlgorithmHelp() {
  openModal(scLbl('brain', ' How reviews get scheduled — FSRS, SM-2 & Crucible'), body => {
    body.appendChild(el('div', { style: 'font-size:13px;color:var(--muted);line-height:1.6;margin-bottom:6px' },
      'Both schedulers pick the next review date the same way: an ease factor (1.3–3.5) multiplies the current interval — Hard ×(ease−0.5), Good ×ease, Easy ×ease×1.3, kept strictly ordered and at least a day each — and Again always means “redo it now” plus one lapse. They differ in how the ease itself learns from your ratings:'));
    [
      [scLbl('refresh', ' FSRS — the default, recommended'), [
        'Ease moves by fixed steps per rating: Again −0.30, Hard −0.15, Good ±0, Easy +0.15.',
        'Smooth and symmetric: a card you keep rating Good holds its ease indefinitely; misses decay it gently, wins grow it slowly.',
        'Review count keeps climbing across lapses, so your stats read as one continuous history.']],
      [scLbl('history', ' SM-2 — the SuperMemo classic'), [
        'The original SM-2 ease formula, fed by your rating as a 2–5 quality score: Easy +0.10, Good ±0, Hard −0.14, Again −0.32.',
        'On a lapse the repetition count resets to 0 — classic SM-2 relearns the card from scratch.',
        'A touch punchier at both ends than FSRS: kinder to Easy, harsher on Again.']],
      [scLbl('sparkles', ' Crucible — the in-house adaptive layer'), [
        'FSRS-lite underneath, then a personalisation multiplier (0.60–1.25×) from everything the rating alone hides: how long you hesitated after your last keystroke, how many words you missed and WHICH ones, how intrinsically heavy the card is (length, gaps, maths, tables).',
        'Words you keep missing become a weakness map: cards rich in them are queued sooner and revisited sooner, and the missed words are highlighted in the graded answer.',
        'No initial bias: every multiplier stays exactly 1.0 until 60 valid reviews are collected (5 per card), and anomalous samples — misclicks, abandoned tabs, pasted answers — are filtered out before they can teach the scheduler anything.']],
    ].forEach(([title, tips]) => {
      body.appendChild(el('div', { style: 'font-weight:800;font-size:13px;margin:12px 0 6px' }, title));
      const list = el('ul', { style: 'padding-left:18px;display:flex;flex-direction:column;gap:8px;margin:0' });
      tips.forEach(t => list.appendChild(el('li', { style: 'font-size:13px;line-height:1.6' }, t)));
      body.appendChild(list);
    });
    body.appendChild(el('div', { style: 'font-size:12px;color:var(--muted);line-height:1.6;margin-top:14px' },
      'Whichever you pick applies to every rating from now on — already-scheduled due dates are never recomputed. Both share the same leech rule: past the lapse threshold (Settings) a card is flagged and can be auto-suspended.'));
  });
}
function openPageHelp() {
  const info = PAGE_HELP[state.view] || PAGE_HELP.home;
  openModal(scLbl(info.icon, info.title), body => {
    body.appendChild(el('div',{style:'font-size:13px;color:var(--muted);line-height:1.6;margin-bottom:16px'},info.intro));
    const list=el('ul',{style:'padding-left:18px;display:flex;flex-direction:column;gap:10px;margin:0'});
    info.tips.forEach(t=>list.appendChild(el('li',{style:'font-size:13px;line-height:1.6'},t)));
    body.appendChild(list);
  });
}
document.getElementById('info-btn').addEventListener('click', openPageHelp);
// ── Chrome glyph upgrade: the shell's ≡ / i / × text marks (no-JS fallbacks)
// are replaced by their sprite twins as soon as the icon system is up. ──
(function upgradeChromeGlyphs() {
  const swaps = [['logo-icon', 'menu'], ['info-btn', 'info'], ['modal-close', 'close']];
  for (const [id, name] of swaps) {
    const node = document.getElementById(id);
    if (node && !node.querySelector('.sc-icon')) { node.replaceChildren(scIcon(name)); }
  }
})();
// Nav drawer wiring (openNav/closeNav above): the ≡ logo mark toggles, the
// dim backdrop closes on click-outside — same shape as the modal backdrop.
// Initial ARIA state mirrors the shell markup (drawer closed).
document.getElementById('sidebar').setAttribute('aria-hidden', 'true');
document.getElementById('logo-icon').setAttribute('aria-expanded', 'false');
document.getElementById('logo-icon').addEventListener('click', () => { navOpen ? closeNav() : openNav(); });
document.getElementById('nav-backdrop').addEventListener('click', closeNav);

// ── Sticky page-switcher float ───────────────────────────────────────
// #main is the scroll container, so the observer roots there: once the
// in-flow tray leaves the scrollport the fixed clone fades in; scrolling
// back until the tray is in sight fades the clone out again. The clone is
// aria-hidden in the shell — assistive tech keeps using the in-flow tray,
// which is always in the accessibility tree regardless of scroll position.
(function () {
  const inline = document.getElementById('page-tabs');
  const float = document.getElementById('page-tabs-float');
  const scroller = document.getElementById('main');
  if (!inline || !float || !scroller || typeof IntersectionObserver === 'undefined') return;
  const io = new IntersectionObserver(entries => {
    const e = entries[entries.length - 1];
    float.classList.toggle('show', !e.isIntersecting && float.children.length > 0);
  }, { root: scroller, threshold: 0 });
  io.observe(inline);
})();

let _cmdReturnFocus = null;
function closeCmd() {
  document.getElementById('cmd-backdrop').classList.add('hidden');
  _cmdReturnFocus?.focus?.();
  _cmdReturnFocus = null;
}
document.getElementById('cmd-hint').addEventListener('click', openCmd);
document.getElementById('cmd-backdrop').addEventListener('click', e => { if (e.target === document.getElementById('cmd-backdrop')) closeCmd(); });
const cmdList = document.getElementById('cmd-list');
function populateCmdPalette() {
  cmdList.innerHTML = '';
  const hidden = new Set(state.settings.hiddenTabs || []);
  getOrderedNavItems().forEach((n, idx) => {
    const badge = hidden.has(n.id) ? el('span', { class:'cmd-item-hint', style:'opacity:0.5' }, 'drawer') : el('span', { class:'cmd-item-hint' }, '↵');
    cmdList.appendChild(el('div', {
      class:'cmd-item', id:`cmd-item-${idx}`, role:'option', 'aria-selected':'false',
      'data-label':n.label.toLowerCase(), onclick:()=>{ navigate(n.id); closeCmd(); },
    },
      el('span', { class:'cmd-item-icon' }, scIcon(n.icon)),
      el('span', { class:'cmd-item-label' }, `Go to ${n.label}`),
      badge
    ));
  });
}
// NB: cmdList is intentionally left empty here — populateCmdPalette() (called from
// openCmd() below) is what actually fills it in, every time the palette opens, using
// the live/dynamic getOrderedNavItems() (which accounts for hidden tabs). A static
// NAV_ITEMS-based pre-population used to run here too, but since populateCmdPalette()
// always clears cmdList.innerHTML first, that pre-population was never visible.

// Which visible (non-filtered-out) item is currently highlighted, for ArrowUp/Down
// navigation below — previously the palette had NO keyboard path to actually select
// a filtered item at all, only mouse clicks.
let _cmdHighlightIdx = -1;
function _cmdVisibleItems() {
  return [...cmdList.querySelectorAll('.cmd-item')].filter(row => row.style.display !== 'none');
}
function _cmdSetHighlight(idx) {
  const visible = _cmdVisibleItems();
  visible.forEach(row => { row.classList.remove('cmd-item-highlighted'); row.setAttribute('aria-selected', 'false'); });
  if (!visible.length) { _cmdHighlightIdx = -1; document.getElementById('cmd-input').removeAttribute('aria-activedescendant'); return; }
  _cmdHighlightIdx = Math.max(0, Math.min(idx, visible.length - 1));
  const row = visible[_cmdHighlightIdx];
  row.classList.add('cmd-item-highlighted');
  row.setAttribute('aria-selected', 'true');
  row.scrollIntoView({ block: 'nearest' });
  document.getElementById('cmd-input').setAttribute('aria-activedescendant', row.id);
}
document.getElementById('cmd-input').addEventListener('input', e => {
  const q = e.target.value.toLowerCase();
  cmdList.querySelectorAll('.cmd-item').forEach(row => {
    row.style.display = (row.dataset.label || '').includes(q) ? '' : 'none';
  });
  _cmdSetHighlight(0); // re-highlight the first visible match whenever the filter changes
});
document.getElementById('cmd-input').addEventListener('keydown', e => {
  const visible = _cmdVisibleItems();
  if (e.key === 'ArrowDown') { e.preventDefault(); _cmdSetHighlight(_cmdHighlightIdx + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); _cmdSetHighlight(_cmdHighlightIdx - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); visible[_cmdHighlightIdx]?.click(); }
});
function openCmd() {
  populateCmdPalette();
  document.getElementById('cmd-backdrop').classList.remove('hidden');
  document.getElementById('cmd-input').value = '';
  _cmdReturnFocus = document.activeElement;
  document.getElementById('cmd-input').focus();
  _cmdSetHighlight(0);
}
// Mobile never surfaces the command palette: the ⌘K hint pill is hidden by
// CSS on phone-width / coarse-pointer devices, and the Ctrl/Cmd+K binding
// below is skipped there too — the nav drawer already reaches every
// destination the palette lists, so on a keyboardless device the palette and
// its hint are pure redundancy (and an unclickable dead pill).
function _scCoarsePointer() {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}
window.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') { if (_scCoarsePointer()) return; e.preventDefault(); openCmd(); }
  if (e.key === 'Escape') { closeCmd(); closeModal(); closeNav(); _openColorPickerClose?.(); }

  // Alt+Shift+1..9 → jump to the Nth tab in the sidebar, in the order the user
  // actually sees it (getVisibleNavItems() — respects their custom tab order +
  // hidden tabs). Deliberately not Ctrl/Cmd+1-9 (browsers already bind that to
  // switch between browser tabs) or plain Alt+1-9 (already bound to something in
  // Chrome on at least some platforms/configs).
  // Uses e.code (the physical key, e.g. 'Digit3'), not e.key — with Shift held,
  // e.key for the number row reports the *shifted* character (e.g. '!' for
  // Shift+1 on a US layout), not the digit, so matching on e.key never fired.
  const digitMatch = /^Digit([1-9])$/.exec(e.code);
  if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && digitMatch) {
    const target = document.activeElement;
    const isEditing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
      || target.tagName === 'SELECT' || target.isContentEditable);
    if (!isEditing) {
      const items = getVisibleNavItems();
      const item = items[Number(digitMatch[1]) - 1];
      if (item) { e.preventDefault(); navigate(item.id); }
    }
  }
});

function createField(labelText, type='text', placeholder='', isTextarea=false) {
  const wrap = el('div', { class: 'field' });
  if (labelText) wrap.appendChild(el('label', {}, labelText));
  wrap.appendChild(isTextarea ? el('textarea', { placeholder, rows:'3' }) : el('input', { type, placeholder }));
  return wrap;
}
