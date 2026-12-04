'use strict';
/* dashboard-library.js — the Library: PDF/EPUB/MOBI/HTML text extraction,
   the library view, source import/reader, bookmarks and annotations, and the
   in-reader Define/Create-card modals. The largest of the split files (was
   ~1,500 lines even before the split). Part of the dashboard-*.js split; see
   dashboard-core.js's header for the full rationale and load-order rules.

   SITE PORT NOTES: ported verbatim from the extension except for the same
   two seams dashboard-decks.js already crosses — every chrome.storage.local
   PDF-chunk read/write/delete now goes through blobStore.{setChunks,
   getChunks,deleteChunks}('pdf', id, ...) and every chrome.runtime.getURL()
   call (loading lib/pdf.min.js + lib/pdf.worker.min.js on demand) now goes
   through assetUrl() — see dashboard-blobstore.js. No other behavior
   changed. Requires lib/epub-parser.bundle.js, lib/mobi-parser.bundle.js,
   and lib/process-shim.js (a browser polyfill for the Node `process` global
   the epub parser's bundled path-resolution code expects) to be loaded
   before this file — see dashboard.html's script order.

   SMGEN IMPORT: `.smgen.json` study sheets (and `.smgen` packs) are converted
   to PDF in the browser by lib/smgen.min.js (SMgen JS — lazily loaded, ~0.8 MB,
   only when such a file is picked) and then flow through the ordinary PDF path
   (extract text, store the PDF blob, render in the reader). See
   smgenToPdfFile() / libraryFileFrom() below.

   AI CRAM SHEET: Add Source also has a "✨ AI Cram Sheet" pill tab (renderSmgenGenerator)
   — copy a prompt (shared/smgen-llm-prompt.md + a request block) into any chat AI, paste
   the JSON reply back, and SMgen builds the PDF locally; see the block above it. */

/* ── Book-HTML sanitizer (S2 hardening) ────────────────────────────────
   EPUB/MOBI spine parts are third-party HTML: a shared or downloaded ebook
   is untrusted input exactly like a community deck, but unlike card text it
   arrives as full markup. The old pass removed only script/style/nav/head,
   which left every *inline event handler* (<img onerror=…>, <svg onload=…>),
   every script-bearing embed (<iframe srcdoc>, <object>, <embed>) and every
   javascript:/vbscript: URL alive — and buildPartDiv() injects the result
   with innerHTML, so a crafted book executed arbitrary JS in this origin
   (full read/write access to localStorage). This sanitizer is the single
   place book markup is disarmed:

     1. drop container/embed tags outright (script, style, nav, head, iframe,
        object, embed, applet, frame/frameset, meta, link, base) plus form
        elements (form/input/button/select/textarea) so a book can neither
        run code nor spoof app UI with a phishing form;
     2. strip EVERY on* attribute (inline event handlers) from all elements,
        including SVG/MathML namespaced ones;
     3. neuter script-bearing URL schemes (javascript:, vbscript:,
        data:text/html) in any URL-valued attribute, and srcdoc;
     4. leave everything else alone — class/style/colspan/id/etc. carry the
        book's layout and must survive for a readable page.

   data:image/… src values are deliberately kept: EPUBs embed their art as
   data: URLs and buildPartDiv() re-attaches them post-insertion.
   Top-level (global) on purpose so the browser test suite can unit-test it
   from /library/ via page.evaluate. */
const SC_BOOK_URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction',
  'data', 'poster', 'background', 'srcset', 'dynsrc', 'lowsrc', 'codebase', 'usemap', 'ping']);
function scSanitizeBookDom(parsed) {
  if (!parsed || typeof parsed.querySelectorAll !== 'function') return parsed;
  parsed.querySelectorAll(
    'script,style,nav,head,iframe,object,embed,applet,frame,frameset,' +
    'meta,link,base,form,input,button,select,textarea'
  ).forEach(n => n.remove());
  parsed.querySelectorAll('*').forEach(node => {
    for (const attr of Array.from(node.attributes || [])) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) { node.removeAttribute(attr.name); continue; }
      if (name === 'srcdoc') { node.removeAttribute(attr.name); continue; }
      if (SC_BOOK_URL_ATTRS.has(name) || name.endsWith(':href')) {
        const val = String(attr.value || '').trim().toLowerCase();
        if (val.startsWith('javascript:') || val.startsWith('vbscript:') || val.startsWith('data:text/html')) {
          node.removeAttribute(attr.name);
        }
      }
    }
  });
  return parsed;
}

// Lazily loads shared/pdf-text.js (page-text reconstruction + best-effort LaTeX recovery) the same way
// pdf.js itself is loaded. Resolves false when it can't be had (offline extension build, blocked script) —
// the caller then falls back to the legacy plain join and records pdfTextVer 1.
async function ensurePdfTextLib() {
  if (typeof scPdfPageText === 'function') return true;
  try {
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = assetUrl('shared/pdf-text.js'); s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  } catch (e) { return false; }
  return typeof scPdfPageText === 'function';
}

// Returns { content, pdfTextVer, pdfPageOffsets }.
//   pdfTextVer 1 = legacy: every text run joined with ' ', one page per line (what sources imported before the
//                  math recovery hold; the reader recomputes those pages the same way).
//   pdfTextVer 2 = reconstructed text (reflowed lines, $…$ LaTeX where recoverable). pdfPageOffsets[i] is where
//                  page i+1 starts in `content` (length numPages+1): the reader slices pages back out of
//                  source.content with these instead of re-running the reconstruction, so the sidebar can
//                  never drift from the stored text that bookmarks/citations index into.
// opts.pdfTextVer forces a version (zip re-imports must reproduce the exporting source's version so restored
// bookmark offsets line up); otherwise Settings → pdfRecoverMath decides.
async function extractPDFTextEx(file, opts) {
  opts = opts || {};
  if(!window.pdfjsLib){
    await new Promise((res,rej)=>{ const s=document.createElement('script'); s.src=assetUrl('lib/pdf.min.js'); s.onload=res; s.onerror=rej; document.head.appendChild(s); });
    window.pdfjsLib.GlobalWorkerOptions.workerSrc=assetUrl('lib/pdf.worker.min.js');
  }
  const buf=await file.arrayBuffer();
  if(!buf || buf.byteLength === 0) throw new Error('File appears to be empty');
  let pdf;
  // isEvalSupported:false — CVE-2024-4367 mitigation (PDF.js arbitrary JS
  // execution). The vendored pdf.js is the 3.11 legacy branch; the eval-based
  // font glyph compilation path (advisory GHSA-wgrm-67xf-hhpq, affected
  // <=4.1.392, patched 4.2.x only) never received the upstream patch on it.
  // With the default (true) a crafted PDF's font glyphs are compiled through
  // eval() and execute attacker JS in THIS ORIGIN — which owns every deck and
  // review history in localStorage. Disabling eval routes glyph rendering
  // through the safe canvas path; the advisory lists this as the official
  // workaround. Keep it false on every getDocument() call site until the
  // vendored bundle is upgraded to pdf.js 4.x.
  try { pdf=await window.pdfjsLib.getDocument({data:buf, isEvalSupported:false}).promise; }
  catch(e){ throw new Error('PDF could not be parsed: '+(e?.message||String(e)||'unknown error')); }
  const wantMath = opts.pdfTextVer ? opts.pdfTextVer >= 2
                                   : (typeof state === 'undefined' || state.settings.pdfRecoverMath !== false);
  const mathOk = wantMath && await ensurePdfTextLib();
  let text='';
  const offs=[];
  for(let i=1;i<=pdf.numPages;i++){
    offs.push(text.length);
    const page=await pdf.getPage(i);
    let ps;
    if(mathOk){
      try { ps = scPdfPageText(await scPdfCollectPage(page, window.pdfjsLib.OPS)); }
      catch(e){ const content=await page.getTextContent(); ps=content.items.map(x=>x.str).join(' ')+'\n'; }
    } else {
      const content=await page.getTextContent(); ps=content.items.map(x=>x.str).join(' ')+'\n';
    }
    text+=ps;
  }
  offs.push(text.length);
  if(!text.trim()) throw new Error('No text could be extracted — this PDF may be scanned/image-only');
  const lead = text.length - text.trimStart().length;      // trim() must not shift the page offsets
  const content = text.trim();
  if(!mathOk) return { content, pdfTextVer: 1, pdfPageOffsets: undefined };
  return { content, pdfTextVer: 2, pdfPageOffsets: offs.map(o => Math.min(content.length, Math.max(0, o - lead))) };
}
async function extractPDFText(file) { return (await extractPDFTextEx(file, { pdfTextVer: 1 })).content; }

// Strip HTML tags and collapse whitespace for plain text extraction.
// NOTE: deliberately does NOT use .innerText. innerText is layout-derived (it only inserts
// line breaks for elements the browser has actually rendered as block-level), and a
// DOMParser-parsed document is never attached to the page / never laid out — so innerText
// on it degrades to ~textContent with no paragraph breaks at all, even when the source HTML
// has perfectly good <p> tags. Walking the DOM ourselves and inserting breaks around known
// block-level tags makes paragraph structure independent of rendering entirely.
const BLOCK_TAGS = new Set(['P','DIV','SECTION','ARTICLE','BLOCKQUOTE','H1','H2','H3','H4','H5','H6',
  'LI','UL','OL','TR','TABLE','THEAD','TBODY','HEADER','FOOTER','FIGURE','FIGCAPTION','PRE','HR','MAIN','ASIDE']);
function htmlToPlainText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,nav,head').forEach(n=>n.remove());
  const root = doc.body || doc.documentElement;
  if(!root) return '';
  let out = '';
  (function walk(node){
    if(node.nodeType === 3){ out += node.textContent.replace(/\s+/g,' '); return; } // text node
    if(node.nodeType !== 1) return; // skip comments etc
    if(node.tagName === 'BR'){ out += '\n'; return; }
    const isBlock = BLOCK_TAGS.has(node.tagName);
    if(isBlock && out && !out.endsWith('\n')) out += '\n\n';
    for(const child of node.childNodes) walk(child);
    if(isBlock && out && !out.endsWith('\n')) out += '\n\n';
  })(root);
  return out.replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').replace(/ {2,}/g,' ').trim();
}

// Concatenate {id,text} parts into one string while recording each part's [start,end)
// character offset in the final string — needed to turn a TOC (which only has hrefs/ids)
// into character ranges we can actually slice the extracted text with.
function buildTextWithOffsets(parts) {
  let text = ''; const offsets = {};
  for(const {id,text:t} of parts){
    const trimmed = (t||'').trim();
    if(!trimmed){ offsets[id] = {start:text.length, end:text.length}; continue; }
    if(text.length) text += '\n\n';
    const start = text.length;
    text += trimmed;
    offsets[id] = {start, end:text.length};
  }
  return {text, offsets};
}

// Flatten a nested TOC (EpubToc navPoints / MobiToc items) into a sorted, deduped
// {title,start,end,id}[] chapters array. resolveStart(item) must return a character offset
// (via the offsets map from buildTextWithOffsets) or null if it can't be resolved.
function chaptersFromToc(tocItems, resolveStart, totalLength) {
  const flat = [];
  (function walk(items){
    for(const item of items||[]){
      let start = null;
      try{ start = resolveStart(item); }catch(e){ /* unresolvable entry, skip */ }
      if(start != null) flat.push({title:(item.label||'').trim()||'Untitled', start});
      if(item.children?.length) walk(item.children);
    }
  })(tocItems);
  flat.sort((a,b)=>a.start-b.start);
  const deduped = [];
  for(const c of flat){ if(deduped.length && deduped[deduped.length-1].start===c.start) continue; deduped.push(c); }
  deduped.forEach((c,i)=>{ c.end = i+1<deduped.length ? deduped[i+1].start : totalLength; c.id = uid('ch'); });
  return deduped;
}

async function extractEPUBText(file) {
  // Uses @lingo-reader/epub-parser (bundled as epub-parser.bundle.js)
  // IMPORTANT: pass the native File object directly — the bundle reads it via its
  // own internal `new FileReader().readAsArrayBuffer(file)`, which requires an
  // actual Blob/File. Passing a pre-converted Uint8Array here throws
  // "FileReader.readAsArrayBuffer: Argument 1 does not implement interface Blob."
  if(!window.SCIMA_initEpubFile) throw new Error('EPUB parser not loaded');
  const epub = await window.SCIMA_initEpubFile(file);
  const spine = epub.getSpine(); // array of manifest items in reading order
  const parts = [];
  try {
    for (const item of spine) {
      try {
        const result = await epub.loadChapter(item.id); // returns { html, css }
        parts.push({ id: item.id, text: htmlToPlainText(result.html || ''), html: result.html || '' });
      } catch(e) { /* skip unreadable chapters */ }
    }
  } finally {}
  const { text, offsets } = buildTextWithOffsets(parts);

  // Chapters come from the EPUB's own table of contents (<navMap> in the .ncx, or EPUB3
  // nav doc) via getToc() — NOT from the spine, which is reading order only and has no
  // titles. NavPoint.id is already resolved to a manifest/spine id during parsing, so it
  // usually matches an offsets[] key directly; resolveHref(href) is a fallback for the
  // rare case that lookup didn't resolve (e.g. href pointed at something outside the
  // manifest map).
  let chapters = [];
  try {
    chapters = chaptersFromToc(epub.getToc(), item => {
      let off = offsets[item.id];
      if(!off){ const r = epub.resolveHref(item.href); if(r) off = offsets[r.id]; }
      return off ? off.start : null;
    }, text.length);
    // Annotate each chapter with which spine part it starts in and the offset within that part.
    // Used by the reader to scroll accurately to within-part positions.
    for (const ch of chapters) {
      let bestId = null, bestStart = -1;
      for (const [id, off] of Object.entries(offsets)) {
        if (off.start <= ch.start && off.start > bestStart) { bestId = id; bestStart = off.start; }
      }
      if (bestId) { ch.partId = bestId; ch.withinPartOffset = ch.start - bestStart; }
    }
  } catch(e) { /* malformed/missing toc — fall back to no chapters, content extraction still succeeds */ }

  // Convert blob: image URLs to persistent data: URLs so they survive storage
  const htmlChapters = await Promise.all(parts.map(async p => {
    const html = p.html ? await blobUrlsToDataUrls(p.html) : '';
    const imgMatches = (p.html || '').match(/blob:[^\s"')>]+/g) || [];
    const dataMatches = html.match(/data:image[^;]+;base64,[A-Za-z0-9+/]{10,}/g) || [];
    if (DEBUG && imgMatches.length) console.log(`[SCIMA epub] part ${p.id}: ${imgMatches.length} blob: imgs → ${dataMatches.length} non-empty data: URLs`);
    return { id: p.id, start: offsets[p.id]?.start ?? null, html };
  }));

  return { content: text, chapters, htmlChapters };
}

async function extractMOBIText(file) {
  // Uses @lingo-reader/mobi-parser (bundled as mobi-parser.bundle.js)
  // Supports both classic MOBI and KF8/AZW3
  if(!window.SCIMA_initMobiFile) throw new Error('MOBI parser not loaded');
  const buf = await file.arrayBuffer();
  const isKf8 = file.name.toLowerCase().endsWith('.azw3');
  const mobi = await (isKf8 ? window.SCIMA_initKf8File : window.SCIMA_initMobiFile)(new Uint8Array(buf));
  const chapters_ = mobi.getSpine(); // NOTE: despite the name, these are just pagebreak-delimited
  // text segments, not real chapters — most MOBI files split far more often than once per chapter.
  const parts = [];
  for (const ch of chapters_) {
    try {
      const result = mobi.loadChapter(ch.id); // returns { html, css }
      parts.push({ id: ch.id, text: htmlToPlainText(result.html || ''), html: result.html || '' });
    } catch(e) { /* skip */ }
  }
  const { text, offsets } = buildTextWithOffsets(parts);
  if (!text.trim()) throw new Error('Could not extract text from MOBI. Try converting to EPUB first.');

  // Real chapter titles live in the book's own NCX/guide-derived TOC via getToc() — a
  // separate structure from the pagebreak segments above. Each TOC entry's href is a
  // filepos (classic MOBI) or kindle:pos (KF8/AZW3) pointer; resolveHref() maps that back
  // to whichever pagebreak segment id contains it, which we then look up in offsets[].
  // Files with no embedded TOC (e.g. plain-text-only MOBIs) legitimately have no chapters —
  // that's correct behavior, not a bug, and getToc() returning [] handles it for free.
  let chapters = [];
  try {
    chapters = chaptersFromToc(mobi.getToc(), item => {
      const r = mobi.resolveHref(item.href);
      return (r && offsets[r.id]) ? offsets[r.id].start : null;
    }, text.length);
    for (const ch of chapters) {
      let bestId = null, bestStart = -1;
      for (const [id, off] of Object.entries(offsets)) {
        if (off.start <= ch.start && off.start > bestStart) { bestId = id; bestStart = off.start; }
      }
      if (bestId) { ch.partId = bestId; ch.withinPartOffset = ch.start - bestStart; }
    }
  } catch(e) { /* malformed/missing toc — fall back to no chapters, content extraction still succeeds */ }

  // Convert blob: image URLs to persistent data: URLs
  const htmlChapters = await Promise.all(parts.map(async p => ({
    id: p.id,
    start: offsets[p.id]?.start ?? null,
    html: p.html ? await blobUrlsToDataUrls(p.html) : '',
  })));

  return { content: text.trim(), chapters, htmlChapters };
}

/* ── SMgen (.smgen.json / .smgen) → PDF ────────────────────────────────
   SMgen documents are a JSON IR for study sheets; lib/smgen.min.js (dependency-free,
   deterministic) lays them out and writes a PDF with embedded fonts. We convert at
   FILE-PICK time, before anything else looks at the file, so the rest of the Library
   (text extraction, PDF blob storage, reader, bookmarks, citations) sees an ordinary
   PDF and needs no SMgen awareness at all. */
const SMGEN_FILE_RE = /\.smgen(\.json)?$/i;
function isSmgenFile(file) { return !!(file && file.name && SMGEN_FILE_RE.test(file.name)); }

let _smgenLibPromise = null;
function ensureSmgenLib() {
  if (window.SMgen && typeof window.SMgen.render === 'function') return Promise.resolve(window.SMgen);
  if (!_smgenLibPromise) {
    _smgenLibPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = assetUrl('lib/smgen.min.js');
      s.onload = () => (window.SMgen && typeof window.SMgen.render === 'function') ? res(window.SMgen) : rej(new Error('SMgen engine failed to initialise'));
      s.onerror = () => rej(new Error('Could not load the SMgen engine (lib/smgen.min.js)'));
      document.head.appendChild(s);
    }).catch(e => { _smgenLibPromise = null; throw e; });   // allow a retry after a transient failure
  }
  return _smgenLibPromise;
}

// The user's SMgen rendering prefs (Settings → SMgen Sheets) as engine options: SCIMA-theme colour sync,
// layout/padding overrides, performance switches. {} when nothing is enabled (default output is unchanged)
// or when the loaded engine predates SMgen.appearance.
function smgenRenderOptions(SM) {
  try { return (SM && SM.appearance && SM.appearance.toRenderOptions(state.settings.smgenRender)) || {}; }
  catch (e) { return {}; }
}
// Render with those prefs. A preference must never turn a valid sheet into a failure: if the layout overrides
// push it past its page budget we retry with colour sync only (and drafts never use layout overrides at all).
function smgenRender(SM, input, extra) {
  const ro = smgenRenderOptions(SM), colour = ro.themeSync ? { themeSync: ro.themeSync } : {};
  if (extra && extra.draft) return SM.render(input, Object.assign({}, colour, extra));
  const r = SM.render(input, Object.assign({}, ro, extra));
  return (!r.pdf && ro.overrides) ? SM.render(input, Object.assign({}, colour, extra)) : r;
}

// Compact, human-readable summary of an SmgenError's diagnostics (schema / lint / asset problems).
function smgenErrorMessage(e) {
  const errs = (e && Array.isArray(e.diagnostics) ? e.diagnostics : []).filter(d => d && d.severity === 'error');
  if (!errs.length) return (e && e.message) || String(e);
  const shown = errs.slice(0, 3).map(d => (d.path ? d.path + ': ' : '') + d.message).join('; ');
  return (e.message ? e.message + ' — ' : '') + shown + (errs.length > 3 ? ` (+${errs.length - 3} more)` : '');
}

// Convert an SMgen file to a PDF File. Resolves { file, title, pages, warning }.
// The sheet is rendered with its own settings; if its page target can't be met the engine refuses to
// write a PDF, so we retry in draft mode (a library import should keep the content, not fail on layout)
// and report that in `warning`. Schema/lint errors throw an Error whose message lists the problems.
async function smgenToPdfFile(file) {
  const SM = await ensureSmgenLib();
  const isPack = /\.smgen$/i.test(file.name);                       // a .smgen pack is a zip: pass raw bytes
  const input = isPack ? new Uint8Array(await file.arrayBuffer()) : await file.text();
  if (!isPack && !input.trim()) throw new Error('File appears to be empty');
  let r, warning = '';
  try {
    r = smgenRender(SM, input);
    if (!r.pdf) { r = smgenRender(SM, input, { draft: true }); warning = 'page target not met — imported as a draft layout'; }
  } catch (e) { throw new Error(smgenErrorMessage(e)); }
  if (!r || !r.pdf) throw new Error('SMgen produced no PDF');
  let title = '';
  try {
    let d;
    if (isPack) {                                                   // pack = zip: manifest.json names the entrypoint document
      const files = SM.unpack(input), dec = new TextDecoder();
      const man = files['manifest.json'] ? JSON.parse(dec.decode(files['manifest.json'])) : {};
      const entry = files[man.entrypoint || 'document.json'];
      d = entry ? SM.parse(dec.decode(entry)) : null;
    } else d = SM.parse(input);
    title = (d && d.meta && typeof d.meta.title === 'string') ? d.meta.title.trim() : '';
  } catch (e) { /* the title is only a convenience for prefilling the name field */ }
  const stem = file.name.replace(SMGEN_FILE_RE, '') || 'sheet';
  const pdfFile = new File([r.pdf], stem + '.pdf', { type: 'application/pdf' });
  return { file: pdfFile, title, pages: r.pages, warning };
}

// Single entry point for the file pickers: SMgen files become PDF Files, everything else passes through.
// Resolves { file, title, pages, warning } (title/pages/warning only set for converted files).
async function libraryFileFrom(file) {
  if (!isSmgenFile(file)) return { file };
  return await smgenToPdfFile(file);
}

async function extractFileText(file, opts) {
  const name = file.name.toLowerCase();
  if(name.endsWith('.pdf')) { const r = await extractPDFTextEx(file, opts); return { content: r.content, chapters: [], pdfTextVer: r.pdfTextVer, pdfPageOffsets: r.pdfPageOffsets }; }
  if(name.endsWith('.epub'))              return await extractEPUBText(file);
  if(name.endsWith('.mobi')||name.endsWith('.azw3')) return await extractMOBIText(file);
  return { content: await file.text(), chapters: [] }; // .txt and others
}

// sourceTypeIcon() moved to dashboard-core.js — the Study route (decks+study
// pages) needs it for openCitationPicker() without loading this whole module,
// and core.js loads before this file everywhere (site and extension builds),
// so the call sites below (source list rows, reader header) resolve unchanged.

/* ─────────────────────────────────────────────────────────────
   Library source subjects (dashboard-library.js)

   Sources have an OPTIONAL `subjectKey` (mirrors deck.subject/folder.subjectKey
   naming). Pre-existing sources (saved before this feature) simply don't have
   the field — every read site below treats a missing/falsy subjectKey as
   "auto-detect", so there's no migration script to run; the fallback IS the
   migration path.

   Auto-detection: a source has no first-class "subject" of its own — a subject
   is inferred by looking at which cards cite it (card.citation.sourceId), then
   at each citing card's deck.subject. A source cited by cards from several
   subjects gets a weight per subject (citation count), and the top-weighted
   subject is used wherever a single "effective" subject is needed (library
   badge, reading-time-by-subject analytics default bucket, etc).
───────────────────────────────────────────────────────────── */

/** {subjectKey: citingCardCount} for every subject that has at least one card
 *  citing this source. Cards with no deck (shouldn't normally happen) can't be
 *  reached via state.decks, so they're naturally excluded rather than crashing. */
function getSourceCitationWeights(sourceId) {
  const weights = {};
  state.decks.forEach(d => {
    const key = d.subject || DEFAULT_SUBJECT_KEY;
    d.cards.forEach(card => {
      if (card.citation?.sourceId === sourceId) weights[key] = (weights[key]||0) + 1;
    });
  });
  return weights;
}

/** Resolves the single subject a source should be shown/grouped under.
 *  Returns null if there's no explicit subjectKey AND no citations to infer
 *  from yet (nothing to show a badge for). Otherwise returns
 *  { key, inferred } — inferred:false for an explicit user override,
 *  inferred:true for a citation-weighted guess (ties broken by whichever
 *  subject's key sorts first, for stable rendering). */
function getSourceEffectiveSubject(source) {
  if (source.subjectKey) return { key: source.subjectKey, inferred: false };
  const weights = getSourceCitationWeights(source.id);
  const entries = Object.entries(weights);
  if (!entries.length) return null;
  entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { key: entries[0][0], inferred: true };
}

/** Splits a source's accumulated timeSpentSec across subjects.
 *  - Explicit subjectKey set → all the time goes to that one subject.
 *  - Otherwise → distributed proportionally by citation weight, e.g. a source
 *    cited by 7 Biology cards and 3 Chemistry cards attributes 70%/30% of its
 *    reading time to each.
 *  - No citations at all (nothing to weight by) → the time is bucketed under
 *    DEFAULT_SUBJECT_KEY rather than silently dropped from analytics totals.
 *  Returns {subjectKey: seconds}; omits the zero-time case entirely. */
function getSourceSubjectTimeBreakdown(source) {
  const totalSec = source.timeSpentSec || 0;
  if (!totalSec) return {};
  if (source.subjectKey) return { [source.subjectKey]: totalSec };
  const weights = getSourceCitationWeights(source.id);
  const totalWeight = Object.values(weights).reduce((a, b) => a + b, 0);
  if (!totalWeight) return { [DEFAULT_SUBJECT_KEY]: totalSec };
  const out = {};
  Object.entries(weights).forEach(([key, w]) => { out[key] = totalSec * (w / totalWeight); });
  return out;
}

/** Aggregates getSourceSubjectTimeBreakdown() across every source in the
 *  library — used by the Analytics "Reading Time by Subject" card. */
function getReadingTimeBySubject() {
  const totals = {};
  (state.sources || []).forEach(src => {
    Object.entries(getSourceSubjectTimeBreakdown(src)).forEach(([key, sec]) => {
      totals[key] = (totals[key] || 0) + sec;
    });
  });
  return totals;
}

/** Formats seconds as a compact reading-time label: '<1m', '42m', '1h 5m', '3h'. */
function fmtReadingTime(sec) {
  const mins = Math.round(sec / 60);
  if (mins < 1) return '<1m';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60), rem = mins % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

/** Modal for explicitly setting (or clearing, to fall back to auto-detect) a
 *  source's subject. Shows the current citation-weighted breakdown so the
 *  user can see what auto-detect would pick before overriding it. */
function openSourceSubjectModal(sourceId) {
  const src = state.sources.find(s => s.id === sourceId); if (!src) return;
  openModal('Subject: ' + src.name, body => {
    const weights = getSourceCitationWeights(sourceId);
    const inferredEntries = Object.entries(weights).sort((a, b) => b[1] - a[1]);

    const wrap = el('div', { class: 'field' }, el('label', {}, 'Subject'));
    const sel = el('select', { class: 'u-input' });
    sel.appendChild(el('option', { value: '', class: 'u-bg' }, 'Auto-detect from citations'));
    Object.entries(getAllSubjects()).forEach(([key, s]) => {
      sel.appendChild(el('option', { value: key, class: 'u-bg' }, s.name));
    });
    sel.value = src.subjectKey || '';
    wrap.appendChild(sel);

    const inferBox = el('div', { style: 'font-size:12px;color:var(--muted);margin:2px 0 12px;line-height:1.5' },
      inferredEntries.length
        ? `Auto-detected from citations: ${inferredEntries.map(([k, n]) => `${getSubjectSafe(k).short||getSubjectSafe(k).name} (${n} card${n!==1?'s':''})`).join(', ')}`
        : 'No cards cite this source yet, so there\u2019s nothing to auto-detect from — it\u2019ll show as unassigned until you set one or add citations.'
    );

    body.append(wrap, inferBox, btn('Save', 'primary', { full: true, onclick: () => {
      src.subjectKey = sel.value || null;
      scheduleSave(); closeModal(); renderView('library');
      showToast(sel.value ? 'Subject set ✓' : 'Subject cleared — back to auto-detect');
    }}));
  });
}

// -- URL deep links: #library/<folder...>/<book> ----------------------------
// Applied at the top of renderLibrary() (captured call below), only when the
// hash changed since the last apply/mirror. Folder names resolve leniently
// via matchName() (dashboard-core.js); a trailing segment that matches a
// source inside the resolved folder opens it in the reader.
let _scLibraryLastHash = null;
function scLibraryApplyHash() {
  const h = (typeof scParseHash === 'function') ? scParseHash() : null;
  if (!h || h.segs[0] !== 'library') return;
  if (_scLibraryLastHash === h.raw) return;
  _scLibraryLastHash = h.raw;
  const segs = h.segs.slice(1).filter(Boolean);
  if (!state.libraryFolders) state.libraryFolders = [];
  if (!segs.length) { state._libraryFolderNav = null; return; }
  let parent = null, folder = null, i = 0;
  for (; i < segs.length; i++) {
    const f = matchName(state.libraryFolders
      .filter(x => (x.parentId || null) === parent)
      .map(x => ({ id: x.id, name: x.name })), segs[i]);
    if (!f) break;
    parent = f.id; folder = f;
  }
  state._libraryFolderNav = folder ? folder.id : null;
  // The last segment may open a book inside the resolved folder.
  const last = segs[segs.length - 1];
  if (i < segs.length && last && typeof openLibraryReader === 'function') {
    const src = matchName((state.sources || [])
      .filter(s => (s.libraryFolderId || null) === (folder ? folder.id : null))
      .map(s => ({ id: s.id, name: s.name })), last);
    if (src) openLibraryReader(src.id);
  }
}
// State -> URL mirror (renderView calls window.SCIMA_URL_SYNC.library after
// renderLibrary) so the folder path survives refreshes and can be shared.
window.SCIMA_URL_SYNC = window.SCIMA_URL_SYNC || {};
window.SCIMA_URL_SYNC.library = function () {
  if (!state.libraryFolders) state.libraryFolders = [];
  const byId = {};
  state.libraryFolders.forEach(f => { byId[f.id] = f; });
  const parts = [];
  let cur = state._libraryFolderNav ? byId[state._libraryFolderNav] : null;
  while (cur) { parts.unshift(scSeg(cur.name)); cur = cur.parentId ? byId[cur.parentId] : null; }
  const frag = 'library' + (parts.length ? '/' + parts.join('/') : '');
  scReplaceHash(frag);
  _scLibraryLastHash = frag;
};

function renderLibrary(c) {
  scLibraryApplyHash();
  if(!state.libraryFolders) state.libraryFolders=[];
  const currentFolderId=state._libraryFolderNav||null;
  const currentFolder=currentFolderId?state.libraryFolders.find(f=>f.id===currentFolderId):null;
  const visibleSources=state.sources.filter(s=>(s.libraryFolderId||null)===currentFolderId);
  const childFolders=state.libraryFolders.filter(f=>(f.parentId||null)===currentFolderId);

  const breadcrumb=el('div',{class:'breadcrumb',style:'margin-bottom:12px'});
  const crumbs=[];
  let cur=currentFolder;
  while(cur){crumbs.unshift(cur);cur=state.libraryFolders.find(f=>f.id===cur.parentId);}
  breadcrumb.appendChild(el('span',{class:`breadcrumb-part${currentFolderId?'':' active'}`,onclick:()=>{state._libraryFolderNav=null;renderView('library');}},scLbl('book-open','Library')));
  crumbs.forEach((f,i)=>{
    breadcrumb.appendChild(el('span',{class:'breadcrumb-sep'},'›'));
    const isLast=i===crumbs.length-1;
    breadcrumb.appendChild(el('span',{class:`breadcrumb-part${isLast?' active':''}`,onclick:()=>{state._libraryFolderNav=f.id;renderView('library');}},scLbl('folder',f.name)));
  });

  const topBar=el('div',{style:'display:flex;align-items:center;justify-content:space-between;margin-bottom:12px'},
    el('div',{},el('div',{class:'section-title'},scLbl('book-open','Library')),el('div',{class:'section-sub',style:'margin-bottom:0'},'Attach source texts to cards for citation context')),
    el('div',{style:'display:flex;gap:8px'},
      btn([scIcon('folder-plus'),' New Folder'],'ghost',{onclick:()=>openLibraryFolderModal(currentFolderId)}),
      btn([scIcon('upload'),' Import'],'ghost',{onclick:()=>openImportSourceModal(currentFolderId)}),
      btn([scIcon('plus'),' Add Source'],'primary',{onclick:()=>openAddSourceModal(currentFolderId)})
    )
  );
  c.append(topBar);
  if(crumbs.length) c.append(breadcrumb);

  if(!state.sources.length&&!state.libraryFolders.length){
    c.appendChild(el('div',{class:'empty-state',style:'padding-top:60px'},
      el('div',{class:'empty-icon'},scIcon('books')),el('div',{class:'empty-title'},'No source texts yet'),
      el('div',{class:'empty-sub'},'Add books, articles, or notes to cite in your flashcards.'),
      btn('Add First Source','primary',{onclick:()=>openAddSourceModal(null)})
    ));
    return;
  }
  const list=el('div',{});
  if(childFolders.length){
    list.appendChild(el('div',{class:'u-section-label'},'Folders'));
    const folderList=el('div',{class:'card',style:'margin-bottom:16px;overflow:hidden'});
    childFolders.forEach(folder=>{
      const folderSources=state.sources.filter(sr=>{
        const ids=[folder.id,...getLibraryDescendantFolderIds(folder.id)];
        return ids.includes(sr.libraryFolderId||'');
      });
      const subCount=state.libraryFolders.filter(f=>(f.parentId||null)===folder.id).length;
      const openFolder=()=>{state._libraryFolderNav=folder.id;renderView('library');};
      const renameBtn=btn(scIcon('pencil'),'ghost',{small:true,
        title:`Rename folder ${folder.name}`,'aria-label':`Rename folder ${folder.name}`,
        onclick:e=>{e.stopPropagation();openLibraryFolderModal(folder.parentId||null,folder.id);}});
      const deleteBtn=btn(scIcon('trash'),'danger',{small:true,
        title:`Delete folder ${folder.name}`,'aria-label':`Delete folder ${folder.name}`,
        onclick:e=>{
          e.stopPropagation();
          const idx = state.libraryFolders.findIndex(f=>f.id===folder.id);
          if (idx < 0) return;
          confirmDestructive('Delete library folder?',
            `Are you sure you want to delete "${folder.name}"? Sources inside will move to the library root.`,
            'Delete', () => {
              const moved = state.sources.filter(sr=>sr.libraryFolderId===folder.id).map(sr=>sr.id);
              moved.forEach(id=>{ const src=state.sources.find(sr=>sr.id===id); if(src) src.libraryFolderId=null; });
              state.libraryFolders.splice(idx,1);
              scheduleSave();renderView('library');
              undoToast(`Deleted "${folder.name}"`, () => {
                state.libraryFolders.splice(Math.min(idx,state.libraryFolders.length),0,folder);
                moved.forEach(id=>{ const src=state.sources.find(sr=>sr.id===id); if(src) src.libraryFolderId=folder.id; });
                scheduleSave();renderView('library');
                showToast('Folder restored');
              });
            });
        }});
      const row=el('div',{class:'folder-item',role:'button',tabindex:'0',
        'aria-label':`Open folder ${folder.name}`,onclick:openFolder,onkeydown:clickKeys(openFolder)},
        mkIcon('folder',null,'22px','4px'),
        el('div',{style:'flex:1;min-width:0'},
          el('div',{class:'folder-name'},folder.name),
          el('div',{class:'folder-meta'},`${folderSources.length} source${folderSources.length!==1?'s':''}${subCount?` · ${subCount} subfolder${subCount!==1?'s':''}`:''}`)),
        el('div',{class:'folder-actions'},renameBtn,deleteBtn),
        el('span',{style:'color:var(--muted);margin-left:4px;display:inline-flex'},scIcon('chevron-right')));
      folderList.appendChild(row);
    });
    list.appendChild(folderList);
  }
  if(visibleSources.length) list.appendChild(el('div',{class:'u-section-label'},'Sources'));
  const SOURCE_PAGE = 20;
  let srcPage = 0;

  function renderSourceBatch() {
    const batch = visibleSources.slice(srcPage * SOURCE_PAGE, (srcPage + 1) * SOURCE_PAGE);
    batch.forEach(src=>{
      const cited=state.decks.flatMap(d=>d.cards).filter(c=>c.citation?.sourceId===src.id).length;
      const effSubj = getSourceEffectiveSubject(src);
      const subjBadge = effSubj
        ? el('span',{
            class:'tag',
            title: effSubj.inferred ? 'Auto-detected subject (inferred from citations)' : 'Subject',
            style:`background:${getSubjectSafe(effSubj.key).color||'var(--blue)'};color:#fff;margin-left:6px;opacity:${effSubj.inferred?0.7:1}`
          }, (effSubj.inferred ? '~ ' : '') + (getSubjectSafe(effSubj.key).short || getSubjectSafe(effSubj.key).name))
        : null;
      const readingTimeLabel = src.timeSpentSec >= 60
        ? el('span',{style:'font-size:10px;color:var(--muted);margin-left:6px;display:inline-flex;align-items:center;gap:3px'},scIcon('stopwatch'),fmtReadingTime(src.timeSpentSec))
        : null;
      list.appendChild(el('div',{class:'card source-item',style:'margin-bottom:10px'},
        el('div',{class:'source-icon'},scIcon(sourceTypeIcon(src))),
        el('div',{style:'flex:1;min-width:0'},
          el('div',{class:'source-name',style:'display:flex;align-items:center;flex-wrap:wrap;gap:2px'},src.name, subjBadge),
          el('div',{class:'source-meta',style:'display:flex;align-items:center;flex-wrap:wrap'},
            `${nOf(src.content.length,'char')} \u00b7 ${src.chapters?.length||0} chapter${(src.chapters?.length||0)!==1?'s':''} \u00b7 ${cited} card${cited!==1?'s':''} cited`,
            readingTimeLabel
          )
        ),
        el('div',{class:'source-actions'},
          btn('Read','ghost',{small:true,onclick:e=>{e.stopPropagation();openLibraryReader(src.id);}}),
          btn('Chapters','ghost',{small:true,onclick:e=>{e.stopPropagation();openChaptersModal(src.id);}}),
          btn('Subject','ghost',{small:true,title:'Set or clear the subject for this source',onclick:e=>{e.stopPropagation();openSourceSubjectModal(src.id);}}),
          btn([scIcon('download'),' Export'],'ghost',{small:true,title:'Export source file + bookmarks',onclick:e=>{e.stopPropagation();exportSourceWithBookmarks(src.id);}}),
          btn([scIcon('folder-open'),' Move'],'ghost',{small:true,title:`Move "${src.name}" to another folder`,onclick:e=>{e.stopPropagation();openMoveSourceModal(src.id);}}),
          btn('Delete','danger',{small:true,onclick:e=>{
            e.stopPropagation();
            const idx = state.sources.findIndex(x=>x.id===src.id);
            if (idx < 0) return;
            confirmDestructive('Delete source?',
              `Are you sure you want to delete "${src.name}"? Citations on cards will be removed.`,
              'Delete', () => {
                const citePrev = [];
                state.decks.forEach(d=>d.cards.forEach(card=>{
                  if(card.citation?.sourceId===src.id){ citePrev.push({deckId:d.id,cardId:card.id,citation:card.citation}); card.citation=null; }
                }));
                state.sources.splice(idx,1);
                // Blob cleanup is deferred past the undo window so Undo can
                // bring the source back WITH its PDF/chapter bytes.
                const blobTimer = setTimeout(()=>{
                  blobStore.deleteChunks('pdf', src.id);
                  deleteHtmlChapters(src.id);
                }, 8000);
                scheduleSave();renderView('library');
                undoToast(`Deleted "${src.name}" 🗑️`, () => {
                  clearTimeout(blobTimer);
                  state.sources.splice(Math.min(idx,state.sources.length),0,src);
                  citePrev.forEach(pp=>{
                    const d=state.decks.find(x=>x.id===pp.deckId);
                    const card=d&&d.cards.find(cc=>cc.id===pp.cardId);
                    if(card) card.citation=pp.citation;
                  });
                  scheduleSave();renderView('library');
                  showToast('Source restored ↩');
                });
              });
          }})
        )
      ));
    });
    srcPage++;
    // Remove old load-more if present
    const prev = list.querySelector('.src-load-more');
    if (prev) prev.remove();
    if (srcPage * SOURCE_PAGE < visibleSources.length) {
      const rem = visibleSources.length - srcPage * SOURCE_PAGE;
      list.appendChild(el('div',{class:'src-load-more',style:'text-align:center;margin:10px 0'},
        btn(`Load ${Math.min(SOURCE_PAGE,rem)} more sources`,'ghost',{onclick:renderSourceBatch})
      ));
    }
  }
  renderSourceBatch();
  if(!childFolders.length&&!visibleSources.length){
    list.appendChild(el('div',{class:'empty-state',style:'padding:40px 0'},
      el('div',{class:'empty-icon'},scIcon('folder-open')),el('div',{class:'empty-title'},'Empty folder'),el('div',{class:'empty-sub'},'Add sources or subfolders here'),
      btn([scIcon('plus'),' Add Source'],'primary',{onclick:()=>openAddSourceModal(currentFolderId)})
    ));
  }
  c.append(list);
}

function getLibraryDescendantFolderIds(folderId){
  const children=(state.libraryFolders||[]).filter(f=>f.parentId===folderId).map(f=>f.id);
  return children.flatMap(id=>[id,...getLibraryDescendantFolderIds(id)]);
}
function openLibraryFolderModal(parentId,editId){
  const existing=editId?state.libraryFolders.find(f=>f.id===editId):null;
  openModal(existing?'Rename Folder':'New Library Folder',body=>{
    const nameField=createField('Folder Name','text','e.g. Set Texts, Biology Articles\u2026');
    if(existing)nameField.querySelector('input').value=existing.name;
    body.append(nameField,btn(existing?'Save':'Create Folder','primary',{full:true,onclick:()=>{
      const name=nameField.querySelector('input').value.trim();if(!name)return;
      if(existing){existing.name=name;}
      else{if(!state.libraryFolders)state.libraryFolders=[];state.libraryFolders.push({id:uid('lf'),name,parentId:parentId||null});}
      scheduleSave();closeModal();renderView('library');showToast(existing?'Folder renamed':'Library folder created');
    }}));
  });
}
function openMoveSourceModal(sourceId){
  const src=state.sources.find(s=>s.id===sourceId);if(!src)return;
  openModal('Move: '+src.name,body=>{
    const sel=el('select',{style:'width:100%;padding:9px 12px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid var(--border);color:var(--text);font-size:13px;font-family:inherit;outline:none;margin-bottom:16px'});
    sel.appendChild(el('option',{value:'',class:'u-bg'},'Library root'));
    (state.libraryFolders||[]).forEach(f=>{const o=el('option',{value:f.id,class:'u-bg'},f.name);if(f.id===src.libraryFolderId)o.selected=true;sel.appendChild(o);});
    body.append(sel,btn('Move','primary',{full:true,onclick:()=>{src.libraryFolderId=sel.value||null;scheduleSave();closeModal();renderView('library');showToast('Source moved');}}));
  });
}
/**
 * Import a previously exported source: accepts the original file (.pdf/.txt/.epub/.mobi)
 * plus the companion modifications JSON, and restores bookmarks, auto-bookmark, and chapters.
 *
 * The modifications file is optional — dropping just the source file works like a normal Add Source.
 * If only the modifications file is dropped (no source file), we look for an existing source with
 * the same name and apply the modifications to it.
 */
function openImportSourceModal(defaultFolderId) {
  openModal(scLbl('upload',' Import Source + Bookmarks'), body => {
    // ── State ─────────────────────────────────────────────────────────────
    let _sourceFile = null;   // File object for the content file
    let _modsData   = null;   // Parsed modifications JSON object
    let _htmlData   = null;   // Parsed images JSON object (*-images.json)

    // ── Helper: status/error display ──────────────────────────────────────
    const statusEl = el('div', {style:'margin-top:10px;font-size:12px;display:none'});
    const errEl    = el('div', {class:'error-msg', style:'display:none'});
    function setStatus(msg, ok=true) {
      errEl.style.display='none';
      statusEl.className = ok ? 'success-badge' : '';
      statusEl.textContent = msg;
      statusEl.style.display = '';
    }
    function setErr(msg) {
      statusEl.style.display='none';
      errEl.textContent = msg;
      errEl.style.display = '';
    }

    // ── Name field (auto-filled from mods file) ────────────────────────────
    const nameField = createField('Title / Name','text','e.g. Of Mice and Men — Steinbeck');

    // ── Zip drop zone (primary) ───────────────────────────────────────────
    const zipZoneNameEl = el('div',{class:'pdf-zone-name',style:'font-size:13px;font-weight:700'},'Click to choose .zip export');
    const zipZone = el('label',{class:'pdf-zone',style:'margin-bottom:10px'},
      el('input',{type:'file',accept:'.zip',onchange: async e=>{
        const file = e.target.files?.[0]; if(!file) return;
        setStatus('⏳ Reading zip…', false);
        try {
          const buf = await file.arrayBuffer();
          const entries = fflate.unzipSync(new Uint8Array(buf));
          const dec = new TextDecoder();
          // Find each entry by name (zip may contain safeName.pdf/txt, modifications.json, images.json)
          for (const [name, bytes] of Object.entries(entries)) {
            const base = name.split('/').pop();
            if (base === 'modifications.json') {
              try {
                const parsed = JSON.parse(dec.decode(bytes));
                if (parsed.scima_source_export) _modsData = parsed;
              } catch(e) { console.warn('[SCIMA] zip import: modifications.json was present but failed to parse — annotations will not be restored:', e); }
            } else if (base === 'images.json') {
              try {
                const parsed = JSON.parse(dec.decode(bytes));
                if (parsed.scima_html_export) _htmlData = parsed;
              } catch(e) { console.warn('[SCIMA] zip import: images.json was present but failed to parse — highlighted images will not be restored:', e); }
            } else if (/\.(pdf|txt|epub|mobi)$/i.test(base)) {
              // Reconstruct as a File so extractFileText() can use it
              const mime = base.endsWith('.pdf') ? 'application/pdf' : 'text/plain';
              _sourceFile = new File([bytes], base, { type: mime });
            }
          }
          zipZoneNameEl.textContent = file.name;
          statusEl.style.display='none';
          updatePreview();
        } catch(err) {
          setErr('Could not read zip: ' + (err?.message || String(err)));
        }
      }}),
      el('div',{style:'font-size:34px'},scIcon('compress')),
      zipZoneNameEl,
      el('div',{class:'u-muted-11'},'*-scima-export.zip')
    );

    // ── Manual / individual files (collapsible) ───────────────────────────
    const manualSection = el('div',{style:'display:none'});
    const manualToggle = el('button',{
      style:'background:none;border:none;color:var(--muted);font-size:12px;cursor:pointer;padding:0;margin-bottom:8px;text-decoration:underline;font-family:inherit',
      onclick:()=>{ const open = manualSection.style.display!=='none'; manualSection.style.display=open?'none':'block'; manualToggle.replaceChildren(scIcon(open?'chevron-right':'chevron-down'),' Or import individual files manually'); }
    },[scIcon('chevron-right'),' Or import individual files manually']);

    const srcZoneNameEl = el('div',{class:'pdf-zone-name',style:'font-size:13px;font-weight:700'},'Source file');
    const srcZone = el('label',{class:'pdf-zone'},
      el('input',{type:'file',accept:'.pdf,.txt,.epub,.mobi,.smgen.json,.smgen',onchange: async e=>{
        const raw = e.target.files?.[0]; if(!raw) return;
        let file = raw, conv = null;
        if(isSmgenFile(raw)) {
          setStatus('⏳ Converting SMgen sheet to PDF…', false);
          try { conv = await libraryFileFrom(raw); file = conv.file; }
          catch(err) { setErr('Could not convert SMgen file: ' + (err?.message || String(err))); e.target.value=''; return; }
        }
        _sourceFile = file; srcZoneNameEl.textContent = raw.name; updatePreview();
        if(conv) {
          if(conv.title && !nameField.querySelector('input').value.trim()) nameField.querySelector('input').value = conv.title;
          setStatus(`✓ SMgen sheet converted to PDF · ${nOf(conv.pages,'page')}${conv.warning ? ' · ' + conv.warning : ''}`);
        }
      }}),
      el('div',{style:'font-size:22px'},scIcon('file-text')), srcZoneNameEl,
      el('div',{class:'u-muted-11'},'.txt .pdf .epub .mobi .smgen.json')
    );
    const modZoneNameEl = el('div',{class:'pdf-zone-name',style:'font-size:13px;font-weight:700'},'modifications.json');
    const modZone = el('label',{class:'pdf-zone'},
      el('input',{type:'file',accept:'.json',onchange: async e=>{
        const file = e.target.files?.[0]; if(!file) return;
        try { const p=JSON.parse(await file.text()); if(!p.scima_source_export){setErr('Not a modifications file');return;} _modsData=p; modZoneNameEl.textContent=file.name; updatePreview(); } catch(err){setErr('Bad modifications file');}
      }}),
      el('div',{style:'font-size:22px'},scIcon('bookmark')), modZoneNameEl,
      el('div',{class:'u-muted-11'},'modifications.json')
    );
    const imgZoneNameEl = el('div',{class:'pdf-zone-name',style:'font-size:13px;font-weight:700'},'images.json (optional)');
    const imgZone = el('label',{class:'pdf-zone'},
      el('input',{type:'file',accept:'.json',onchange: async e=>{
        const file = e.target.files?.[0]; if(!file) return;
        try { const p=JSON.parse(await file.text()); if(!p.scima_html_export){setErr('Not an images file');return;} _htmlData=p; imgZoneNameEl.textContent=file.name; updatePreview(); } catch(err){setErr('Bad images file');}
      }}),
      el('div',{style:'font-size:22px'},scIcon('image')), imgZoneNameEl,
      el('div',{class:'u-muted-11'},'images.json')
    );
    manualSection.append(
      el('div',{style:'display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:4px'}, srcZone, modZone, imgZone)
    );

    // ── Preview of what will be restored ──────────────────────────────────
    const previewEl = el('div',{style:'display:none;font-size:12px;color:var(--muted);background:rgba(255,255,255,0.04);border-radius:8px;padding:10px 12px;margin-top:6px;line-height:1.7'});

    function updatePreview() {
      errEl.style.display='none'; statusEl.style.display='none'; previewEl.style.display='none';
      const lines = [];
      if(_modsData) {
        if(!nameField.querySelector('input').value.trim()) nameField.querySelector('input').value = _modsData.sourceName || '';
        const bmCount = (_modsData.bookmarks||[]).length;
        const chCount = (_modsData.chapters||[]).length;
        if(bmCount)  lines.push(['bookmark', `${bmCount} bookmark${bmCount!==1?'s':''} will be restored`]);
        if(chCount)  lines.push(['tabs', `${chCount} chapter${chCount!==1?'s':''} will be restored`]);
        if(_modsData.autoBookmark) lines.push(['map-pin', 'Reading position will be restored']);
        if(_htmlData) lines.push(['image', `${(_htmlData.htmlChapters||[]).length} HTML chapter(s) with images will be restored`]);
        if(!_sourceFile && _modsData.sourceName) {
          const byHash = _modsData.contentHash ? state.sources.find(s=>s.contentHash===_modsData.contentHash) : null;
          const existing = byHash || state.sources.find(s=>s.name===_modsData.sourceName);
          if(existing) lines.push(['check-circle', `Matched existing source "${existing.name}"${byHash?' (by content hash)':' (by name)'}`]);
          else lines.push(['alert', 'No matching source found — also provide the source file']);
        }
      }
      if(_sourceFile) lines.push(['file-text', _sourceFile.name]);
      if(_sourceFile && !_modsData) lines.push(['info', 'No modifications file — source will be imported without bookmarks']);
      if(lines.length) { previewEl.innerHTML=''; lines.forEach(([ic,tx])=>previewEl.appendChild(el('div',{},scLbl(ic,tx)))); previewEl.style.display = ''; }
    }

    // ── Import button ──────────────────────────────────────────────────────
    const importBtn = btn('Import','primary',{full:true, onclick: async ()=>{
      const name = nameField.querySelector('input').value.trim()
                || _modsData?.sourceName
                || _sourceFile?.name
                || '';
      if(!name) { setErr('Enter a title'); return; }

      // Case A: no source file — apply mods to an existing source by hash then name
      if(!_sourceFile) {
        if(!_modsData) { setErr('Drop at least one file'); return; }
        const byHash = _modsData.contentHash
          ? state.sources.find(s=>s.contentHash===_modsData.contentHash)
          : null;
        const existing = byHash || state.sources.find(s=>s.name===name);
        if(!existing) { setErr(`No matching source found — drop the source file too`); return; }
        applyModifications(existing, _modsData);
        if(_htmlData?.htmlChapters?.length) {
          await saveHtmlChapters(existing.id, _htmlData.htmlChapters);
          existing.hasHtml = true;
        }
        scheduleSave(); closeModal(); renderView('library');
        showToast(`Bookmarks restored for "${existing.name}" 🔖`);
        return;
      }

      // Case B: source file provided — extract content then save
      setStatus('⏳ Extracting…', false);
      importBtn.disabled = true;
      try {
        // A zip re-import must rebuild the text with the SAME algorithm that produced the exported bookmark
        // offsets (exports predating pdfTextVer used the legacy join).
        const {content, chapters: extractedChapters, htmlChapters, pdfTextVer, pdfPageOffsets} =
          await extractFileText(_sourceFile, _modsData ? { pdfTextVer: _modsData.pdfTextVer || 1 } : undefined);
        if(!content) { setErr('No text content could be extracted'); importBtn.disabled=false; return; }

        // Chapters: prefer the ones from the mods file (they carry IDs cited cards reference),
        // fall back to freshly extracted ones.
        const chapters = (_modsData?.chapters?.length ? _modsData.chapters : extractedChapters) || [];

        const newSrcId = uid('s');

        // PDF visual data
        let pdfDataUrl = null;
        if(_sourceFile.name.toLowerCase().endsWith('.pdf')) {
          const buf = await _sourceFile.arrayBuffer();
          const u8 = new Uint8Array(buf);
          let b64=''; const BCHUNK=8192;
          for(let i=0;i<u8.length;i+=BCHUNK) b64+=String.fromCharCode(...u8.subarray(i,i+BCHUNK));
          pdfDataUrl = 'data:application/pdf;base64,'+btoa(b64);
        }
        if(pdfDataUrl) await blobStore.setChunks('pdf', newSrcId, pdfDataUrl);
        const finalHtmlChapters = htmlChapters?.length ? htmlChapters : (_htmlData?.htmlChapters || null);
        if(finalHtmlChapters?.length) await saveHtmlChapters(newSrcId, finalHtmlChapters);

        const src = {
          id: newSrcId,
          name,
          type: pdfDataUrl ? 'pdf' : 'file',
          content,
          chapters,
          hasPdf: !!pdfDataUrl,
          ...(pdfDataUrl && pdfPageOffsets ? { pdfTextVer, pdfPageOffsets } : {}),
          hasHtml: !!(finalHtmlChapters?.length),
          libraryFolderId: defaultFolderId||null,
          bookmarks: [],
          autoBookmark: null,
          // subjectKey: explicit user override; null/undefined means "auto-detect from
          // citations" (see getSourceEffectiveSubject). timeSpentSec: accumulated active
          // reading time, see the reading-timer block in openLibraryReader.
          subjectKey: null,
          timeSpentSec: 0,
          charsRead: 0,
        };

        if(_modsData) applyModifications(src, _modsData);

        state.sources.push(src);
        hashContent(content).then(h=>{ if(h){ src.contentHash=h; scheduleSave(); } });
        scheduleSave(); closeModal(); renderView('library');
        const bmCount = (src.bookmarks||[]).length;
        showToast(`"${name}" imported${bmCount?` · ${bmCount} bookmark${bmCount!==1?'s':''} restored`:''} 📖`);
      } catch(err) {
        setErr('Import failed: '+(err?.message||String(err)));
        importBtn.disabled = false;
      }
    }});

    // ── Apply mods helper ──────────────────────────────────────────────────
    function applyModifications(src, mods) {
      if(Array.isArray(mods.bookmarks) && mods.bookmarks.length) {
        // Merge: keep any bookmarks already on the source, add new ones by id
        if(!src.bookmarks) src.bookmarks = [];
        const existingIds = new Set(src.bookmarks.map(b=>b.id));
        mods.bookmarks.forEach(bm=>{ if(!existingIds.has(bm.id)) src.bookmarks.push(bm); });
      }
      if(mods.autoBookmark && !src.autoBookmark) {
        src.autoBookmark = mods.autoBookmark;
      }
      // Restore chapters only if source doesn't already have them (freshly extracted chapters take priority)
      if(Array.isArray(mods.chapters) && mods.chapters.length && !(src.chapters?.length)) {
        src.chapters = mods.chapters;
      }
    }

    body.append(
      el('div',{style:'font-size:12px;color:var(--muted);margin-bottom:12px;line-height:1.5'},
        'Drop your SCIMA export zip to restore everything at once.'
      ),
      zipZone,
      manualToggle,
      manualSection,
      nameField,
      previewEl,
      statusEl, errEl,
      el('div',{style:'margin-top:12px'}),
      importBtn
    );
  });
}

/* ── AI Cram Sheet (Add Source → "✨ AI Cram Sheet" pill tab) ───────────────
   Copy / Paste workflow for people without an API: the tab builds one prompt
   (shared/smgen-llm-prompt.md = the SMgen authoring manual, rewritten for a chat LLM
   that has no CLI, + a short request block with topic, page budget and paper), the
   user pastes it into any chat AI, pastes the JSON reply back, and lib/smgen.min.js
   validates it and renders the PDF locally. Failures come back as a ready-to-paste
   "fix request" so the AI can repair its own JSON. The finished sheet is added to the
   Library as an ordinary PDF source (same path as a .smgen.json import). */
let _smgenPromptPromise = null;
function loadSmgenPrompt() {
  if (!_smgenPromptPromise) {
    _smgenPromptPromise = fetch(assetUrl('shared/smgen-llm-prompt.md'), { cache: 'no-cache' })
      .then(r => { if (!r.ok) throw new Error('prompt file HTTP ' + r.status); return r.text(); })
      .catch(e => { _smgenPromptPromise = null; throw e; });
  }
  return _smgenPromptPromise;
}

function buildSmgenRequestText({ topic, pages, paper, extra }) {
  const lo = pages * 50, hi = pages * 70;
  return '\n\n---\n## THIS REQUEST\n' +
    `Page budget: exactly ${pages} page${pages === 1 ? '' : 's'} → "fit":{"targetPages":${pages},"fill":true,"onOverflow":"drop"} (about ${lo}-${hi} one-line items in total).\n` +
    `Paper: ${paper === 'letter' ? 'US Letter → "page":{"size":"letter",...}' : 'A4 → "page":{"size":"a4",...}'}\n` +
    (extra ? `Extra instructions: ${extra}\n` : '') +
    `\nSource material / topic:\n<<<\n${topic}\n>>>\n\nNow reply with the single \`\`\`json block and nothing else.`;
}

// Pulls the JSON object out of a chat reply: prefers the longest fenced block, else first "{" … last "}".
function extractSmgenJsonText(raw) {
  raw = String(raw || '').trim();
  if (!raw) return '';
  const fences = [...raw.matchAll(/```[a-zA-Z]*\s*\n?([\s\S]*?)```/g)].map(m => m[1].trim()).filter(t => t.includes('{'));
  const cand = fences.length ? fences.sort((a, b) => b.length - a.length)[0] : raw;
  const a = cand.indexOf('{'), b = cand.lastIndexOf('}');
  if (a < 0) return '';
  return b > a ? cand.slice(a, b + 1) : cand.slice(a).replace(/`+\s*$/, '');   // no closing brace at all → keep it so the parse error can say "cut off"
}

function smgenDiagLines(diags, max = 12) {
  const errs = (diags || []).filter(d => d && d.severity === 'error');
  const lines = errs.slice(0, max).map(d => `${d.path || '/'}: ${d.message}${d.fix ? ' (suggested fix: ' + JSON.stringify(d.fix) + ')' : ''}`);
  if (errs.length > max) lines.push(`…and ${errs.length - max} more`);
  return lines;
}

// Resolves { doc, jsonText, pdfFile, pages, warnings[], fixes } or throws an Error carrying .smgenLines / .smgenKind
// ('parse' | 'schema' | 'fit') so the pane can offer a precise fix request.
async function buildSheetFromReply(raw, SM) {
  const fail = (kind, msg, lines) => Object.assign(new Error(msg), { smgenKind: kind, smgenLines: lines || [] });
  const text = extractSmgenJsonText(raw);
  if (!text) throw fail('parse', 'No JSON object found in that reply — paste the AI’s full answer (the ```json block).');
  let doc;
  try { doc = SM.parse(text); }
  catch (e) {
    // Chat models often hit their output limit mid-document: unbalanced braces/brackets mean "cut off", not "typo".
    const depth = (text.match(/[{\[]/g) || []).length - (text.match(/[}\]]/g) || []).length;
    const cut = depth > 0;
    throw Object.assign(fail('parse', cut ? 'The reply looks cut off — it ends before the JSON is complete. Ask the AI to resend the complete document (a little more concise if needed).'
                                           : 'The reply is not valid JSON: ' + (e.message || e), cut ? [] : [String(e.message || e)]), { smgenTruncated: cut });
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw fail('parse', 'Expected a JSON object (the sheet document).');

  const warnings = []; let fixes = 0, r = null, fitErr = null;
  const attempt = d => { r = smgenRender(SM, d); if (!r.pdf) r = null; return r; };
  try { attempt(doc); }
  catch (e) {
    if (!e || !Array.isArray(e.diagnostics)) throw e;
    let fixed = null;
    try { const f = SM.fix(doc); if (f && f.doc) { fixed = f.doc; fixes = (f.applied || []).length; } } catch (_) { /* unfixable */ }
    if (fixed && fixes) {
      try { attempt(fixed); doc = fixed; }
      catch (e2) { const lines = smgenDiagLines(e2.diagnostics || e.diagnostics); throw fail('schema', smgenErrorMessage(e2), lines); }
    } else {
      throw fail('schema', smgenErrorMessage(e), smgenDiagLines(e.diagnostics));
    }
  }
  if (!r) {                                                         // valid, but the page budget can't be met
    let fitRep = null; try { fitRep = SM.fit(doc); } catch (_) {}
    const target = (fitRep && fitRep.targetPages) || (doc.fit && doc.fit.targetPages) || '?';
    const actual = fitRep && fitRep.actualPages;
    const sug = ((fitRep && fitRep.suggestions) || []).slice(0, 4).map(x => `remove ${x.patch && x.patch.path} (${x.reason || 'low priority'})`);
    const lines = [`needs ${actual || 'more'} page(s) but the budget is ${target}`].concat(sug);
    try { r = smgenRender(SM, doc, { draft: true }); } catch (e) { throw fail('fit', smgenErrorMessage(e), lines); }
    warnings.push(`does not fit ${target} page(s) — built as a ${r.pages}-page draft`);
    fitErr = fail('fit', warnings[0], lines);                        // surfaced as a warning + fix request; the draft itself is still usable
  }
  (r.report && r.report.diagnostics || []).filter(d => d.severity === 'warn').slice(0, 3).forEach(d => warnings.push((d.path ? d.path + ': ' : '') + d.message));
  let title = ''; try { title = (doc.meta && typeof doc.meta.title === 'string') ? doc.meta.title.trim() : ''; } catch (_) {}
  let jsonText; try { jsonText = JSON.stringify(SM.format(doc), null, 2); } catch (_) { jsonText = JSON.stringify(doc, null, 2); }
  const stem = (title || 'cram-sheet').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'cram-sheet';
  return { doc, jsonText, title, stem, pdfFile: new File([r.pdf], stem + '.pdf', { type: 'application/pdf' }), pages: r.pages, warnings, fixes, fitErr };
}

function smgenFixRequestText(err) {
  const lines = (err.smgenLines || []).map(l => '- ' + l).join('\n');
  if (err.smgenTruncated) return 'Your last reply was cut off before the JSON was complete. Reply again with the COMPLETE SMgen document in one ```json block and nothing else — keep it a little more concise so it fits.';
  if (err.smgenKind === 'fit') {
    return 'The SMgen sheet you wrote is valid but does not fit the page budget.\n' + lines +
      '\n\nReduce the content (remove or merge the lowest-value blocks, lower their priority, or widen a span). Do NOT raise the page budget. Reply with the COMPLETE corrected document in one ```json block and nothing else.';
  }
  return 'The SMgen JSON you wrote failed validation. Fix exactly these problems, keep everything else, and reply with the COMPLETE corrected document in one ```json block and nothing else:\n' +
    (lines || '- ' + err.message);
}

async function ensurePdfJsLib() {
  if (window.pdfjsLib) return;
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = assetUrl('lib/pdf.min.js'); s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = assetUrl('lib/pdf.worker.min.js');
}

// Small first-page preview with a pager; purely cosmetic, so every failure just leaves the box empty.
async function renderSheetPreview(pdfFile, host) {
  host.replaceChildren();
  try {
    await ensurePdfJsLib();
    const pdf = await window.pdfjsLib.getDocument({ data: await pdfFile.arrayBuffer(), isEvalSupported: false }).promise;
    let n = 1, chain = Promise.resolve();
    const canvas = el('canvas', { class: 'smgen-preview-canvas', style: 'width:100%;border-radius:8px;border:1px solid var(--border);background:#fff;display:block' });
    const label = el('span', { style: 'font-size:11px;color:var(--muted);flex:1;text-align:center' });
    const draw = async () => {
      const page = await pdf.getPage(n);
      const w0 = page.getViewport({ scale: 1 }).width;
      const vp = page.getViewport({ scale: (Math.min(host.clientWidth || 420, 560) / w0) * (window.devicePixelRatio || 1) });
      canvas.width = vp.width; canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      label.textContent = `Page ${n} of ${pdf.numPages}`;
    };
    const go = d => { const m = Math.min(pdf.numPages, Math.max(1, n + d)); if (m === n) return; n = m; chain = chain.then(draw).catch(() => {}); };
    host.append(canvas, el('div', { style: 'display:flex;align-items:center;gap:8px;margin-top:6px' },
      btn('‹', 'ghost', { small: true, ariaLabel: 'Previous page', onclick: () => go(-1) }), label,
      btn('›', 'ghost', { small: true, ariaLabel: 'Next page', onclick: () => go(1) })));
    await draw();
  } catch (e) { host.replaceChildren(); }
}

function smgenDownload(blobParts, type, filename) {
  const url = URL.createObjectURL(new Blob(blobParts, { type }));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function renderSmgenGenerator(wrap, defaultFolderId) {
  const lab = (t, top) => el('div', { style: `font-size:11px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:0.05em;margin:${top ? 16 : 0}px 0 6px` }, t);
  const taStyle = 'width:100%;padding:12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border);color:var(--text);font-size:13px;resize:vertical;font-family:inherit;box-sizing:border-box;outline:none';
  let built = null;

  // ── 1 · request ──────────────────────────────────────────────
  const topicArea = el('textarea', { rows: '6', 'aria-label': 'Topic or notes for the cram sheet', placeholder: 'What should the sheet cover? Name the topic / syllabus points, or paste your notes…', style: taStyle });
  const pagesSel = el('select', { class: 'u-input', 'aria-label': 'Page budget' });
  [1, 2, 3, 4].forEach(n => { const o = el('option', { value: String(n), class: 'u-bg' }, `${n} page${n === 1 ? '' : 's'}`); if (n === 2) o.selected = true; pagesSel.appendChild(o); });
  const paperSel = el('select', { class: 'u-input', 'aria-label': 'Paper size' });
  [['a4', 'A4'], ['letter', 'US Letter']].forEach(([v, l]) => { const o = el('option', { value: v, class: 'u-bg' }, l); o.selected = v === 'a4'; paperSel.appendChild(o); });
  const extraField = createField('Extra instructions (optional)', 'text', 'e.g. AQA A-level, UK spelling, focus on calculations');
  const promptFallback = el('textarea', { readonly: true, rows: '6', style: 'display:none;margin-top:8px;font-family:monospace;font-size:11px;' + taStyle });
  loadSmgenPrompt().catch(() => {});                                // warm the cache so the Copy click needs no network (clipboard needs the user gesture)

  const copyBtn = btn([scIcon('clipboard'), ' Copy Prompt'], 'primary', { full: true, onclick: async () => {
    const topic = topicArea.value.trim();
    if (!topic) { showToast('Describe the topic first'); topicArea.focus(); return; }
    let manual;
    try { manual = await loadSmgenPrompt(); } catch (e) { showToast('Couldn’t load the prompt file — check your connection and retry'); return; }
    const prompt = manual.trim() + buildSmgenRequestText({ topic, pages: Number(pagesSel.value) || 1, paper: paperSel.value, extra: extraField.querySelector('input').value.trim() });
    if (await copyTextToClipboard(prompt)) { promptFallback.style.display = 'none'; showToast('Prompt copied — paste it into ChatGPT, Claude, Gemini, etc. ✨'); }
    else { promptFallback.value = prompt; promptFallback.style.display = ''; promptFallback.select(); showToast('Couldn’t copy automatically — select the text below and copy it manually'); }
  } });

  // ── 2 · reply ────────────────────────────────────────────────
  const replyArea = el('textarea', { rows: '6', 'aria-label': 'The AI’s JSON reply', placeholder: 'Paste the AI’s reply here (the ```json block is fine)…', style: taStyle });
  const fileIn = el('input', { type: 'file', accept: '.json,.txt,.md,.smgen.json', style: 'display:none', onchange: async e => {
    const f = e.target.files?.[0]; if (!f) return;
    try { replyArea.value = await f.text(); showToast('File loaded — now Build Cram Sheet'); } catch (_) { showToast('Couldn’t read that file'); }
    e.target.value = '';
  } });

  const errEl = el('div', { class: 'error-msg', style: 'display:none;white-space:pre-wrap;margin-top:10px' });
  const fixBtn = btn([scIcon('clipboard'), ' Copy fix request for the AI'], 'ghost', { full: true, onclick: async () => {
    if (!fixBtn._err) return;
    if (await copyTextToClipboard(smgenFixRequestText(fixBtn._err))) showToast('Fix request copied — paste it into the same chat, then paste the new reply above');
    else showToast('Couldn’t copy automatically');
  } });
  fixBtn.style.display = 'none'; fixBtn.style.marginTop = '8px';
  const statusEl = el('div', { class: 'success-badge', style: 'display:none;margin-top:10px' });
  const warnEl = el('div', { style: 'display:none;margin-top:6px;font-size:12px;color:var(--muted);white-space:pre-wrap' });
  const previewHost = el('div', { style: 'margin-top:10px' });
  const nameField = createField('Library title', 'text', 'e.g. Cellular Respiration — Cram Sheet');
  const resultBox = el('div', { style: 'display:none' });

  const buildBtn = btn([scIcon('sparkles'), ' Build Cram Sheet'], 'primary', { full: true, onclick: async () => {
    const raw = replyArea.value.trim();
    if (!raw) { showToast('Paste the AI’s reply first'); replyArea.focus(); return; }
    errEl.style.display = 'none'; fixBtn.style.display = 'none'; warnEl.style.display = 'none'; resultBox.style.display = 'none'; built = null;
    buildBtn.disabled = true; buildBtn.replaceChildren(scLbl('hourglass', ' Building…'));
    try {
      const SM = await ensureSmgenLib();
      built = await buildSheetFromReply(raw, SM);
      nameField.querySelector('input').value = built.title || '';
      statusEl.textContent = `✓ ${nOf(built.pages, 'page')} · ${built.doc.blocks ? nOf(built.doc.blocks.length, 'block') : 'sheet'}${built.fixes ? ` · ${nOf(built.fixes, 'automatic fix', 'automatic fixes')} applied` : ''}`;
      resultBox.style.display = '';
      if (built.warnings.length) { warnEl.textContent = '⚠ ' + built.warnings.join('\n⚠ '); warnEl.style.display = ''; }
      if (built.fitErr) { fixBtn._err = built.fitErr; fixBtn.style.display = ''; }
      renderSheetPreview(built.pdfFile, previewHost);
    } catch (e) {
      errEl.textContent = e.smgenLines && e.smgenLines.length ? `${e.message}\n\n${e.smgenLines.map(l => '• ' + l).join('\n')}` : (e.message || 'Could not build the sheet.');
      errEl.style.display = '';
      if (e.smgenKind) { fixBtn._err = e; fixBtn.style.display = ''; }
    } finally {
      buildBtn.disabled = false; buildBtn.replaceChildren(scIcon('sparkles'), ' Build Cram Sheet');
    }
  } });

  const addBtn = btn([scIcon('book-open'), ' Add to Library'], 'primary', { full: true, onclick: async () => {
    if (!built) return;
    const name = nameField.querySelector('input').value.trim() || built.title || 'Cram sheet';
    addBtn.disabled = true;
    try {
      const { content, pdfTextVer, pdfPageOffsets } = await extractFileText(built.pdfFile);
      if (!content) { showToast('No text found in the sheet'); return; }
      const u8 = new Uint8Array(await built.pdfFile.arrayBuffer()); let b64 = ''; const CH = 8192;
      for (let i = 0; i < u8.length; i += CH) b64 += String.fromCharCode(...u8.subarray(i, i + CH));
      const id = uid('s');
      await blobStore.setChunks('pdf', id, 'data:application/pdf;base64,' + btoa(b64));
      const src = { id, name, type: 'pdf', content, chapters: [], hasPdf: true, ...(pdfPageOffsets ? { pdfTextVer, pdfPageOffsets } : {}),
        hasHtml: false, libraryFolderId: defaultFolderId || null, subjectKey: null, timeSpentSec: 0, charsRead: 0 };
      state.sources.push(src);
      hashContent(content).then(h => { if (h) { src.contentHash = h; scheduleSave(); } });
      scheduleSave(); closeModal(); renderView('library'); showToast(`Cram sheet added: ${name} 📖`);
    } catch (e) { showToast('Could not add the sheet: ' + (e?.message || e)); }
    finally { addBtn.disabled = false; }
  } });
  addBtn.style.marginTop = '12px'; copyBtn.style.marginTop = '12px';
  const dlRow = el('div', { style: 'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap' },
    btn([scIcon('download'), ' PDF'], 'ghost', { small: true, onclick: () => built && smgenDownload([built.pdfFile], 'application/pdf', built.stem + '.pdf') }),
    btn([scIcon('download'), ' .smgen.json'], 'ghost', { small: true, title: 'Keep the editable source — import it again any time', onclick: () => built && smgenDownload([built.jsonText], 'application/json', built.stem + '.smgen.json') }));
  resultBox.append(statusEl, warnEl, previewHost, el('div', { style: 'margin-top:10px' }, nameField), addBtn, dlRow);

  wrap.append(
    el('div', { class: 'u-muted-11', style: 'margin-bottom:12px;line-height:1.5' }, 'Describe a topic, copy the prompt into any chat AI (ChatGPT, Gemini, Qwen, Claude, etc.), alongside any supporting files you may wish to use, paste its JSON reply back, and the Library builds a printable cram-sheet PDF — entirely in your browser.'),
    lab('1 · What should it cover?'), topicArea,
    el('div', { class: 'grid-2', style: 'margin-top:10px' }, el('div', { class: 'field' }, el('label', {}, 'Length'), pagesSel), el('div', { class: 'field' }, el('label', {}, 'Paper'), paperSel)),
    extraField, copyBtn, promptFallback,
    lab('2 · Paste the AI’s reply', true), replyArea,
    el('div', { style: 'display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap' },
      btn([scIcon('upload'), ' Import .json'], 'ghost', { small: true, onclick: () => fileIn.click() }), fileIn,
      el('div', { style: 'font-size:11px;color:var(--muted)' }, 'or paste the reply above directly')),
    el('div', { style: 'margin-top:12px' }, buildBtn), errEl, fixBtn, resultBox);
}

function openAddSourceModal(defaultFolderId) {
  openModal('Add Source Text', body => {
    // Pill tab bar (same anatomy as the Create Deck modal's tabs): Text / File | ✨ AI Cram Sheet
    const tabStyle = 'flex:1;padding:8px;font-size:12px;font-weight:700;font-family:inherit;border:none;cursor:pointer;';
    const tabText  = el('button', { style: tabStyle + 'background:var(--blue);color:#fff', onclick: () => switchSourceTab('text') }, scLbl('file-text', ' Text / File'));
    const tabSheet = el('button', { style: tabStyle + 'background:rgba(255,255,255,0.06);color:var(--muted)', onclick: () => switchSourceTab('sheet') }, scLbl('sparkles', ' AI Cram Sheet'));
    body.appendChild(el('div', { style: 'display:flex;gap:0;margin-bottom:10px;border-radius:8px;overflow:hidden;border:1px solid rgba(255,255,255,0.1)' }, tabText, tabSheet));
    const addPane = el('div'), sheetPane = el('div', { style: 'display:none' });
    body.append(addPane, sheetPane);
    let sheetBuilt = false;
    function switchSourceTab(t) {
      const on = 'background:var(--blue);color:#fff', off = 'background:rgba(255,255,255,0.06);color:var(--muted)';
      tabText.style.cssText = tabStyle + (t === 'text' ? on : off);
      tabSheet.style.cssText = tabStyle + (t === 'sheet' ? on : off);
      addPane.style.display = t === 'text' ? '' : 'none';
      sheetPane.style.display = t === 'sheet' ? '' : 'none';
      if (t === 'sheet' && !sheetBuilt) { sheetBuilt = true; renderSmgenGenerator(sheetPane, defaultFolderId); }
    }
    const nameField=createField('Title / Name','text','e.g. Of Mice and Men — Steinbeck');
    const typeWrap=el('div',{class:'field'},el('label',{},'Source Type'));
    const typeSel=el('select',{class:'u-input'});
    [['text','Plain text (paste below)'],['file','File (.txt, .pdf, .epub, .mobi, .smgen.json)']].forEach(([v,l])=>typeSel.appendChild(el('option',{value:v,class:'u-bg'},l)));
    typeWrap.appendChild(typeSel);
    const contentWrap=el('div',{});

    function renderContentInput(){
      contentWrap.innerHTML='';
      if(typeSel.value==='text'){
        const tf=createField('Text Content','text','Paste the full text here…',true);
        tf.querySelector('textarea').rows=10; tf.querySelector('textarea').style.maxHeight='240px';
        contentWrap.appendChild(tf);
      } else {
        const statusEl=el('div',{style:'display:none'}), errEl=el('div',{class:'error-msg',style:'display:none'});
        const zone=el('label',{class:'pdf-zone'},
          el('input',{type:'file',accept:'.pdf,.txt,.epub,.mobi,.smgen.json,.smgen',onchange:async e=>{
            const raw=e.target.files?.[0]; if(!raw)return;
            zone.querySelector('.pdf-zone-name').textContent=raw.name;
            statusEl.style.display='none'; errEl.style.display='none';
            zone._extractedText=''; zone._extractedChapters=[]; zone._extractedHtmlChapters=null; zone._extractedPdfMeta=null; zone._pdfDataUrl=null;   // a failed pick must not leave the previous file's data behind
            statusEl.textContent=isSmgenFile(raw)?'⏳ Converting SMgen sheet to PDF…':'⏳ Extracting…'; statusEl.className=''; statusEl.style.display='';
            try{
              const conv=await libraryFileFrom(raw), file=conv.file;       // .smgen.json → PDF File; anything else unchanged
              if(conv.title){ const ni=nameField.querySelector('input'); if(!ni.value.trim()) ni.value=conv.title; }
              const {content, chapters, htmlChapters, pdfTextVer, pdfPageOffsets}=await extractFileText(file);
              zone._extractedPdfMeta=pdfPageOffsets?{pdfTextVer,pdfPageOffsets}:null;
              zone._extractedText=content;
              zone._extractedChapters=chapters;
              zone._extractedHtmlChapters=htmlChapters||null;
              // For PDFs, also store a base64 data URL for visual rendering
              if(file.name.toLowerCase().endsWith('.pdf')){
                const buf2=await file.arrayBuffer();
                const u8=new Uint8Array(buf2);let b64='';const BCHUNK=8192;for(let _i=0;_i<u8.length;_i+=BCHUNK)b64+=String.fromCharCode(...u8.subarray(_i,_i+BCHUNK));b64=btoa(b64);
                zone._pdfDataUrl='data:application/pdf;base64,'+b64;
              }
              statusEl.textContent=`✓ ${conv.pages?`SMgen sheet → ${nOf(conv.pages,'page')} PDF · `:''}Extracted ${nOf(content.length,'character')}${chapters.length?` · ${chapters.length} chapter${chapters.length!==1?'s':''} found`:''}${conv.warning?' · '+conv.warning:''}`; statusEl.className='success-badge'; statusEl.style.display='';
            }catch(err){ statusEl.style.display='none'; errEl.textContent='Could not read file: '+(err?.message||String(err)); errEl.style.display=''; }
          }}),
          el('div',{style:'font-size:34px'},scIcon('folder-open')),el('div',{class:'pdf-zone-name',style:'font-size:13px;font-weight:700'},'Click to choose file'),
          el('div',{class:'u-muted-11'},'.txt · .pdf · .epub · .mobi · .smgen.json')
        );
        contentWrap.append(zone,statusEl,errEl);
      }
    }
    typeSel.addEventListener('change',renderContentInput); renderContentInput();

    addPane.append(nameField,typeWrap,contentWrap,btn('Add Source','primary',{full:true,onclick:()=>{
      const name=nameField.querySelector('input').value.trim(); if(!name){ showToast('Enter a title'); return; }
      let content='', chapters=[], htmlChapters=null;
      if(typeSel.value==='text') content=contentWrap.querySelector('textarea')?.value.trim()||'';
      else {
        const zoneLabel=contentWrap.querySelector('label');
        content=zoneLabel?._extractedText||'';
        chapters=zoneLabel?._extractedChapters||[];
        htmlChapters=zoneLabel?._extractedHtmlChapters||null;
      }
      if(!content){ showToast('No content found'); return; }
      const zoneLabel2=contentWrap.querySelector('label');
      const pdfDataUrl=zoneLabel2?._pdfDataUrl||null;
      const newSrcId=uid('s');
      // Store PDF data via the blobStore chunk seam (chrome.storage.local chunks in the
      // extension, a single localStorage entry on the site — see dashboard-blobstore.js).
      if(pdfDataUrl) blobStore.setChunks('pdf', newSrcId, pdfDataUrl);
      if(htmlChapters) saveHtmlChapters(newSrcId, htmlChapters);
      const newSrc={id:newSrcId,name,type:typeSel.value,content,chapters,hasPdf:!!pdfDataUrl,...(pdfDataUrl&&zoneLabel2?._extractedPdfMeta?zoneLabel2._extractedPdfMeta:{}),hasHtml:!!(htmlChapters?.length),libraryFolderId:defaultFolderId||null,subjectKey:null,timeSpentSec:0,charsRead:0};
      state.sources.push(newSrc);
      hashContent(content).then(h=>{ if(h){ newSrc.contentHash=h; scheduleSave(); } });
      scheduleSave(); closeModal(); renderView('library'); showToast(`Source added: ${name} 📖`);
    }}));
  });
}

function openLibraryReader(sourceId) {
  const source=state.sources.find(s=>s.id===sourceId); if(!source)return;
  // Reader at z-index:900 so modal (1000+) renders on top
  const overlay=el('div',{id:'library-reader-overlay',style:`
    position:fixed;inset:0;z-index:900;background:var(--bg);display:flex;flex-direction:column;
    animation:fadeIn 0.2s ease;
  `});

  // The fixed top-left chrome buttons (ⓘ page help and the ≡ nav mark) sit
  // ABOVE the reader's z-index, so they have to be hidden explicitly while
  // the reader is open (restored in closeReader) — otherwise the floating
  // circles land on top of the reader's own header, which on phone widths
  // (where the header wraps to two rows) covers the title outright. The
  // reader is a full-screen surface: ✕ Close returns you to the dashboard
  // chrome, exactly like the scratchpad sheet covering them at z-1080.
  const infoBtn = document.getElementById('info-btn');
  if (infoBtn) infoBtn.style.display = 'none';
  const logoBtn = document.getElementById('logo-icon');
  if (logoBtn) logoBtn.style.display = 'none';

  let activeChapterId='';
  // Forward reference — the real renderText is defined inside the non-PDF branch below.
  // The chapter sidebar is built before that branch runs, so its click handlers call
  // this wrapper instead of capturing the not-yet-defined inner function directly.
  let renderText = () => {};

  // ── PDF state & helpers ───────────────────────────────────────────────────
  // Declared up front (rather than nested inside a later `if(IS_PDF)` block) so
  // the header's zoom controls and the selection/scroll logic further down can
  // all close over the same variables/functions regardless of where they're
  // wired up relative to where the canvases actually get built.
  const IS_PDF = !!(source.pdfDataUrl || source.hasPdf);

  // ── Reading-time tracker ─────────────────────────────────────────────────
  // Accumulates active view-time in `source.timeSpentSec` (persisted in state).
  // Pauses when the window loses focus or the user hides the tab; resumes on
  // focusin. closeReader() does a final flush so every last second is captured.
  let _readerTimerInterval = null;
  let _readerLastTick = null;
  function _startReadingTimer() {
    if (_readerTimerInterval) return;
    _readerLastTick = Date.now();
    _readerTimerInterval = setInterval(() => {
      const now = Date.now();
      source.timeSpentSec = (source.timeSpentSec || 0) + (now - _readerLastTick) / 1000;
      _readerLastTick = now;
    }, 1000);
  }
  function _pauseReadingTimer() {
    clearInterval(_readerTimerInterval);
    _readerTimerInterval = null;
    if (_readerLastTick) {
      source.timeSpentSec = (source.timeSpentSec || 0) + (Date.now() - _readerLastTick) / 1000;
      _readerLastTick = null;
    }
  }
  const _onReaderBlur  = () => _pauseReadingTimer();
  const _onReaderFocus = () => _startReadingTimer();
  window.addEventListener('blur',  _onReaderBlur);
  window.addEventListener('focus', _onReaderFocus);
  _startReadingTimer();

  const PDF_BASE_SCALE = 1.6;     // "100%" zoom — the default comfortable reading size
  const PDF_ZOOM_MIN = 0.5, PDF_ZOOM_MAX = 3, PDF_ZOOM_STEP = 0.2;
  let pdfZoom = 1;                // user zoom multiplier on top of PDF_BASE_SCALE
  let pdfDoc = null;
  let pdfRenderedPages = 0;
  const PDF_PAGE_BATCH = 3;       // render N pages at a time
  let pdfPageOffsets = {};        // pageNum -> char offset of that page's text within source.content
  let pdfPageTextLengths = {};    // pageNum -> length (chars) of that page's extracted text
  let pdfRunningOffset = 0;
  let pdfLoadingEl = null;
  let zoomLabel = null;
  let pdfStoredOffsets = (IS_PDF && source.pdfTextVer >= 2 && Array.isArray(source.pdfPageOffsets)) ? source.pdfPageOffsets : null;

  // ── PDF internal links ───────────────────────────────────────────────────
  // PDFs carry their own cross-references (equation / figure / citation / TOC
  // links) as Link annotations. We overlay a transparent hotspot per link on
  // each rendered page (see addPdfLinkLayer) and resolve it to a page + y
  // position on click. Before jumping, the reader's position is pushed on
  // pdfLinkBackStack so "← Back" / Alt+← returns to the sentence you were
  // reading, the way math-paper readers behave after following an (eq. 3).
  const PDF_LINK_STACK_MAX = 50;
  let pdfLinkBackStack = [];      // [{page, frac}] — page + fractional offset, zoom-independent
  let pdfRenderChain = Promise.resolve();   // serialises page-render batches (Load more vs link jumps)
  const pdfDestCache = new Map(); // String(dest) -> Promise<{page, yFrac}|null>
  const pdfBackBtn = IS_PDF ? el('button', {
    id:'pdf-link-back', hidden:'', title:'Back to where you were (Alt+←)', 'aria-label':'Back to previous reading position'
  }, [scIcon('undo'), el('span', { class:'pdf-link-back-label' }, 'Back')]) : null;
  if (pdfBackBtn) pdfBackBtn.addEventListener('click', () => pdfLinkGoBack());

  // cssScale() is what the page *looks* like on screen (CSS px); effectiveRenderScale()
  // is what it's actually rasterised at — bumped by devicePixelRatio so default zoom is
  // crisp on hi-DPI screens, and re-derived on every zoom change so the canvas is always
  // re-rendered at real (vector-sourced) resolution instead of being CSS-stretched & blurry.
  // ── Two-page spread ────────────────────────────────────────────────────────
  // Spread mode lays pages out as facing pairs (.pdf-spread rows: [left][right]). "Cover alone" shifts the
  // pairing so page 1 sits by itself on the right and EVEN pages are on the left, like a printed book.
  // A short row is padded with an invisible .pdf-spread-blank (kept the same size as its page by a
  // ResizeObserver) so every page keeps the same column whether or not it has a partner yet. Below the
  // reader's 820px breakpoint the spread is ignored — two pages on a phone would be unreadable.
  const PDF_SPREAD_PAD = 16;
  let pdfPage1W = 0;                    // page 1's width at scale 1: what a spread is sized to fit the pane with
  let pdfLastRow = null;
  let pdfLaidOutSpread = false;
  let pdfBodyRO = null;
  const pdfNarrowMQ = (typeof window.matchMedia === 'function') ? window.matchMedia('(max-width: 820px)') : null;
  function pdfSpreadOn(){ return !!state.settings.pdfSpread && !(pdfNarrowMQ && pdfNarrowMQ.matches); }
  function pdfSpreadCover(){ return !!state.settings.pdfSpreadCover; }
  // In a spread, "100%" zoom means "two pages fit the pane" (capped at the single-page size).
  function pdfBaseScale(){
    if (!pdfSpreadOn() || !pdfPage1W) return PDF_BASE_SCALE;
    const avail = textBody.clientWidth - 2 * PDF_SPREAD_PAD - 8;
    return Math.max(0.3, Math.min(PDF_BASE_SCALE, avail / (2 * pdfPage1W)));
  }
  function cssScale(){ return pdfBaseScale() * pdfZoom; }

  const pdfSpreadRO = (IS_PDF && typeof ResizeObserver !== 'undefined') ? new ResizeObserver(entries => {
    for (const e of entries) {
      const row = e.target.parentElement;
      if (!row || !row.classList.contains('pdf-spread')) continue;
      row.querySelectorAll(':scope > .pdf-spread-blank').forEach(b => {
        b.style.width = e.target.offsetWidth + 'px'; b.style.height = e.target.offsetHeight + 'px';
      });
    }
  }) : null;
  function pdfIsLeftPage(n){ return pdfSpreadCover() ? n % 2 === 0 : n % 2 === 1; }
  function placePdfPageWrap(n, wrap){
    if (!pdfSpreadOn()) { textBody.appendChild(wrap); return; }
    const blank = () => el('div', { class:'pdf-spread-blank', 'aria-hidden':'true' });
    if (pdfIsLeftPage(n)) {
      const row = el('div', { class:'pdf-spread', 'data-right-for':String(n + 1) });
      row.append(wrap, blank());
      textBody.appendChild(row); pdfLastRow = row;
    } else if (pdfLastRow && pdfLastRow.dataset.rightFor === String(n)) {
      pdfLastRow.replaceChild(wrap, pdfLastRow.querySelector(':scope > .pdf-spread-blank'));
      delete pdfLastRow.dataset.rightFor;
    } else {                                                  // a right-hand page with no left partner (the cover)
      const row = el('div', { class:'pdf-spread' });
      row.append(blank(), wrap);
      textBody.appendChild(row); pdfLastRow = row;
    }
    if (pdfSpreadRO) pdfSpreadRO.observe(wrap);
  }
  // Re-flow the already-rendered pages into the current layout (mode or pairing changed) without
  // re-rasterising from scratch, keeping the reading position.
  async function relayoutPdf(){
    if (!pdfDoc) return;
    const here = pdfPageInfoAt(textBody, '.pdf-page-wrap');
    const wraps = Array.from(textBody.querySelectorAll('.pdf-page-wrap'));
    const loadMore = textBody.querySelector('.pdf-load-more');
    if (pdfSpreadRO) pdfSpreadRO.disconnect();
    wraps.forEach(w => w.remove());
    textBody.querySelectorAll('.pdf-spread').forEach(r => r.remove());
    pdfLastRow = null;
    pdfLaidOutSpread = pdfSpreadOn();
    wraps.forEach(w => placePdfPageWrap(parseInt(w.dataset.page, 10), w));
    if (loadMore) textBody.appendChild(loadMore);
    await applyInstantPdfZoomCss();
    clearTimeout(pdfZoomRerenderTimer);
    pdfZoomRerenderTimer = setTimeout(rerenderPdfPagesAtCurrentZoom, 220);
    if (here) scrollContainerToPageFrac(textBody, '.pdf-page-wrap', here.page, here.frac);
    maybeAutoLoadPdfPages();
  }

  // ── Auto-load: with Settings → "Auto-load PDF pages" on, render the next batch as soon as the reader
  // is within one page-height of the end of what's loaded, instead of waiting for the Load-more button.
  let pdfAutoBusy = false;
  function pdfAutoLoadOn(){ return state.settings.pdfAutoLoad === true; }
  function maybeAutoLoadPdfPages(){
    if (!pdfDoc || !pdfAutoLoadOn() || pdfAutoBusy || pdfRenderedPages >= pdfDoc.numPages) return;
    const wraps = textBody.querySelectorAll('.pdf-page-wrap');
    const last = wraps[wraps.length - 1];
    if (!last) return;
    const remaining = textBody.scrollHeight - textBody.scrollTop - textBody.clientHeight;
    if (remaining > (last.offsetHeight || textBody.clientHeight)) return;
    pdfAutoBusy = true;
    loadMorePdfPages().finally(() => { pdfAutoBusy = false; requestAnimationFrame(maybeAutoLoadPdfPages); });
  }
  function effectiveRenderScale(){ return cssScale() * (window.devicePixelRatio || 1); }

  async function ensurePdfJs() {
    if (!window.pdfjsLib) {
      await new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = assetUrl('lib/pdf.min.js');
        s.onload = res; s.onerror = rej;
        document.head.appendChild(s);
      });
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = assetUrl('lib/pdf.worker.min.js');
    }
  }

  async function renderPdfPageCanvas(pageNum, wrap, canvas) {
    const page = await pdfDoc.getPage(pageNum);
    const cssViewport = page.getViewport({ scale: cssScale() });
    const renderViewport = page.getViewport({ scale: effectiveRenderScale() });
    canvas.width = Math.floor(renderViewport.width);
    canvas.height = Math.floor(renderViewport.height);
    canvas.style.width = Math.floor(cssViewport.width) + 'px';
    canvas.style.height = Math.floor(cssViewport.height) + 'px';
    wrap.style.width = Math.floor(cssViewport.width) + 'px';
    wrap.style.height = Math.floor(cssViewport.height) + 'px';
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: renderViewport }).promise;
  }

  async function renderPdfPages(fromPage, toPage) {
    for (let pageNum = fromPage; pageNum <= toPage; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);

      const wrap = el('div', { class:'pdf-page-wrap', 'data-page':String(pageNum) });
      wrap.appendChild(el('div',{class:'pdf-page-badge'},`${pageNum} / ${pdfDoc.numPages}`));
      const canvas = document.createElement('canvas');
      wrap.appendChild(canvas);
      placePdfPageWrap(pageNum, wrap);
      await renderPdfPageCanvas(pageNum, wrap, canvas);
      await addPdfLinkLayer(pageNum, page, wrap);

      // Page text for the sidebar and the char-offset map. Sources imported with text recovery
      // (pdfTextVer 2) keep per-page offsets: the page is simply sliced back out of source.content, so
      // the sidebar is by construction the text bookmarks/citations index into. Older sources re-extract
      // with the legacy join, which matches how their source.content was built.
      let pageStr;
      if (pdfStoredOffsets) {
        pageStr = source.content.slice(pdfStoredOffsets[pageNum - 1], pdfStoredOffsets[pageNum]);
        pdfPageOffsets[pageNum] = pdfStoredOffsets[pageNum - 1];
        pdfPageTextLengths[pageNum] = pageStr.length;
      } else {
        const textContent = await page.getTextContent();
        pageStr = textContent.items.map(x=>x.str).join(' ') + '\n';
        pdfPageOffsets[pageNum] = pdfRunningOffset;
        pdfPageTextLengths[pageNum] = pageStr.length;
        pdfRunningOffset += pageStr.length;
      }

      if (pdfTextSidebar) {
        const pageSec = el('div', { class:'pdf-text-page', 'data-page':String(pageNum) });
        pageSec.appendChild(el('div', { class:'pdf-text-page-label' }, `Page ${pageNum}`));
        const contentEl = el('div', { class:'pdf-text-page-content' });
        contentEl.appendChild(document.createTextNode(pageStr));
        pageSec.appendChild(contentEl);
        pdfTextSidebar.appendChild(pageSec);
      }
    }
    pdfRenderedPages = toPage;
  }

  // Renders the next batch of pages — or, when `upTo` is given (link jumps), as
  // many batches' worth as needed to include that page in ONE pass, so the
  // sidebar offset map (which is cumulative) stays sequential. Calls are chained
  // so a link jump and a "Load more" click can never render the same page twice.
  function loadMorePdfPages(upTo) {
    const target = typeof upTo === 'number' ? upTo : 0;   // onclick passes an Event — ignore it
    pdfRenderChain = pdfRenderChain
      .then(() => _loadMorePdfPages(target))
      .catch(err => console.warn('[SCIMA] PDF page render failed:', err));
    return pdfRenderChain;
  }
  async function _loadMorePdfPages(upTo) {
    if (!pdfDoc || pdfRenderedPages >= pdfDoc.numPages) return;
    const prevBtn = textBody.querySelector('.pdf-load-more');
    if (prevBtn) prevBtn.remove();
    const next = Math.min(pdfDoc.numPages, Math.max(pdfRenderedPages + PDF_PAGE_BATCH, upTo));
    await renderPdfPages(pdfRenderedPages + 1, next);
    if (pdfLoadingEl) { pdfLoadingEl.remove(); pdfLoadingEl = null; }
    if (next < pdfDoc.numPages && !pdfAutoLoadOn()) {
      const rem = pdfDoc.numPages - next;
      const loadMoreBtn = el('div', { class: 'pdf-load-more' },
        el('button', { class:'pdf-load-more-btn', onclick: loadMorePdfPages },
          `Load ${Math.min(PDF_PAGE_BATCH, rem)} more pages (${rem} remaining)`)
      );
      textBody.appendChild(loadMoreBtn);
    }
  }

  // Instantly resize every already-rendered page's CSS box to the new zoom level (cheap —
  // just layout, the bitmap keeps stretching to fill it) so zooming feels immediate, then
  // debounce a real re-render at the new (vector-sourced) resolution so it sharpens up a
  // moment later instead of staying blurry — the same two-step trick desktop PDF readers use.
  function applyInstantPdfZoomCss() {
    if (!pdfDoc) return Promise.resolve();
    const jobs = [];
    textBody.querySelectorAll('.pdf-page-wrap').forEach(wrap => {
      const pageNum = parseInt(wrap.dataset.page, 10);
      const canvas = wrap.querySelector('canvas');
      if (!canvas) return;
      jobs.push(pdfDoc.getPage(pageNum).then(page => {
        const v = page.getViewport({ scale: cssScale() });
        wrap.style.width = Math.floor(v.width) + 'px';
        wrap.style.height = Math.floor(v.height) + 'px';
        canvas.style.width = Math.floor(v.width) + 'px';
        canvas.style.height = Math.floor(v.height) + 'px';
      }));
    });
    return Promise.all(jobs);
  }
  let pdfZoomRerenderTimer = null;
  async function rerenderPdfPagesAtCurrentZoom() {
    for (const wrap of Array.from(textBody.querySelectorAll('.pdf-page-wrap'))) {
      const pageNum = parseInt(wrap.dataset.page, 10);
      const canvas = wrap.querySelector('canvas');
      if (!canvas) continue;
      await renderPdfPageCanvas(pageNum, wrap, canvas);
    }
  }
  function setPdfZoom(z) {
    const clamped = Math.min(PDF_ZOOM_MAX, Math.max(PDF_ZOOM_MIN, z));
    if (Math.abs(clamped - pdfZoom) < 0.001) return;
    pdfZoom = clamped;
    if (zoomLabel) zoomLabel.textContent = Math.round(pdfZoom * 100) + '%';
    applyInstantPdfZoomCss();
    clearTimeout(pdfZoomRerenderTimer);
    pdfZoomRerenderTimer = setTimeout(rerenderPdfPagesAtCurrentZoom, 220);
  }

  // Scroll sync between the PDF canvas column and the extracted-text sidebar: find
  // which page is under a reference line near the top of whichever pane the user is
  // scrolling, then scroll the *other* pane so the same page sits at the same
  // fractional position. A syncing flag stops the two scroll listeners from feeding
  // back into each other.
  function pdfPageInfoAt(container, itemSelector) {
    const items = container.querySelectorAll(itemSelector);
    if (!items.length) return null;
    const contRect = container.getBoundingClientRect();
    const refY = contRect.top + contRect.height * 0.25;
    let best = null;
    for (const it of items) {
      const r = it.getBoundingClientRect();
      if (r.bottom >= refY) { best = it; break; }
    }
    if (!best) best = items[items.length - 1];
    const r = best.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (refY - r.top) / (r.height || 1)));
    return { page: parseInt(best.dataset.page, 10), frac };
  }
  function scrollContainerToPageFrac(container, itemSelector, page, frac) {
    if (!container) return;
    const target = container.querySelector(`${itemSelector}[data-page="${page}"]`);
    if (!target) return;
    const contRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const currentRefY = contRect.top + contRect.height * 0.25;
    const targetY = tRect.top + frac * tRect.height;
    container.scrollTop += (targetY - currentRefY);
  }
  function pdfPageForOffset(charStart) {
    let page = null;
    for (const p of Object.keys(pdfPageOffsets)) {
      const pn = parseInt(p, 10);
      if (pdfPageOffsets[pn] <= charStart) { if (page === null || pn > page) page = pn; }
    }
    return page;
  }
  let _pdfScrollSyncing = false;
  function setupPdfScrollSync() {
    if (!pdfTextSidebar) return;
    const sync = (from, to, fromSel, toSel) => {
      if (_pdfScrollSyncing) return;
      const info = pdfPageInfoAt(from, fromSel);
      if (!info) return;
      _pdfScrollSyncing = true;
      scrollContainerToPageFrac(to, toSel, info.page, info.frac);
      requestAnimationFrame(() => { _pdfScrollSyncing = false; });
    };
    textBody.addEventListener('scroll', () => sync(textBody, pdfTextSidebar, '.pdf-page-wrap', '.pdf-text-page'));
    pdfTextSidebar.addEventListener('scroll', () => sync(pdfTextSidebar, textBody, '.pdf-text-page', '.pdf-page-wrap'));
  }

  // ── PDF internal links: hotspots, destination resolution, jump + back ─────
  // Hotspots are positioned in PERCENT of the page box, so they follow every
  // zoom level for free (setPdfZoom only resizes the page wrapper) and never
  // need rebuilding when pages are re-rasterised.
  async function addPdfLinkLayer(pageNum, page, wrap) {
    let annots;
    try { annots = await page.getAnnotations({ intent: 'display' }); }
    catch (e) { return; }   // no links is the same as a page without annotations
    const links = (annots || []).filter(a =>
      a && a.subtype === 'Link' && a.dest && Array.isArray(a.rect) && a.rect.length === 4);
    if (!links.length) return;
    const vp = page.getViewport({ scale: 1 });
    const pct = v => (Math.round(v * 10000) / 100).toFixed(2);
    const layer = el('div', { class: 'pdf-link-layer' });
    for (const a of links) {
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
      const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
      if (w < 1 || h < 1) continue;
      const link = el('a', {
        class: 'pdf-link', role: 'link', tabindex: '0',
        'aria-label': 'Jump to linked location in this document',
        title: 'Jump to linked location (Alt+← to come back)',
        style: `left:${pct(Math.min(x1, x2) / vp.width)}%;top:${pct(Math.min(y1, y2) / vp.height)}%;` +
               `width:${pct(w / vp.width)}%;height:${pct(h / vp.height)}%`
      });
      // Name the destination page in the tooltip the first time the link is
      // approached (resolving needs async pdf.js calls — not worth doing for
      // every link up front).
      const labelOnce = () => resolvePdfDest(a.dest).then(t => {
        if (t) {
          link.title = `Go to page ${t.page} (Alt+← to come back)`;
          link.setAttribute('aria-label', `Jump to page ${t.page}`);
        }
      });
      link.addEventListener('mouseenter', labelOnce, { once: true });
      link.addEventListener('focus', labelOnce, { once: true });
      link.addEventListener('click', e => { e.preventDefault(); goToPdfDest(a.dest); });
      link.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goToPdfDest(a.dest); }
      });
      layer.appendChild(link);
    }
    if (layer.childNodes.length) wrap.appendChild(layer);
  }

  // dest → { page (1-based), yFrac (0 = top of page … 1 = bottom) } | null.
  // Handles named destinations (string) and explicit arrays, with the view
  // types that carry a vertical anchor: XYZ, FitH/FitBH (top), FitR (top edge).
  // Everything else (Fit, FitV…) lands at the top of the page.
  function resolvePdfDest(dest) {
    const key = typeof dest === 'string' ? 's:' + dest : 'a:' + JSON.stringify(dest);
    if (!pdfDestCache.has(key)) pdfDestCache.set(key, _resolvePdfDest(dest).catch(() => null));
    return pdfDestCache.get(key);
  }
  async function _resolvePdfDest(dest) {
    if (!pdfDoc) return null;
    let explicit = dest;
    if (typeof dest === 'string') explicit = await pdfDoc.getDestination(dest);
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const ref = explicit[0];
    let pageIdx;
    if (ref && typeof ref === 'object') pageIdx = await pdfDoc.getPageIndex(ref);
    else if (Number.isInteger(ref)) pageIdx = ref;       // some producers use a 0-based page number
    else return null;
    if (!(pageIdx >= 0 && pageIdx < pdfDoc.numPages)) return null;
    const view = explicit[1] && explicit[1].name;
    let x = null, y = null;
    if (view === 'XYZ') { x = explicit[2]; y = explicit[3]; }
    else if (view === 'FitH' || view === 'FitBH') { y = explicit[2]; }
    else if (view === 'FitR') { x = explicit[2]; y = explicit[5]; }
    let yFrac = 0;
    if (typeof y === 'number' && isFinite(y)) {
      const pg = await pdfDoc.getPage(pageIdx + 1);
      const vp = pg.getViewport({ scale: 1 });
      const pt = vp.convertToViewportPoint(typeof x === 'number' ? x : 0, y);
      yFrac = Math.min(1, Math.max(0, pt[1] / vp.height));
    }
    return { page: pageIdx + 1, yFrac };
  }

  function updatePdfBackBtn() {
    if (!pdfBackBtn) return;
    const n = pdfLinkBackStack.length;
    pdfBackBtn.hidden = n === 0;
    const label = pdfBackBtn.querySelector('.pdf-link-back-label');
    if (label) label.textContent = n > 1 ? `Back (${n})` : 'Back';
  }

  function flashPdfTarget(page, yFrac) {
    const wrap = textBody.querySelector(`.pdf-page-wrap[data-page="${page}"]`);
    if (!wrap) return;
    wrap.querySelectorAll('.pdf-link-flash').forEach(n => n.remove());
    const f = el('div', { class: 'pdf-link-flash', style: `top:${(yFrac * 100).toFixed(2)}%` });
    wrap.appendChild(f);
    setTimeout(() => f.remove(), 1700);
  }

  async function goToPdfDest(dest) {
    if (!pdfDoc) return;
    const t = await resolvePdfDest(dest);
    if (!t) { showToast('Link target not found in this PDF'); return; }
    // Remember where the reader was before moving away.
    const here = pdfPageInfoAt(textBody, '.pdf-page-wrap');
    // The target may be beyond the pages rendered so far — render forward to it.
    if (t.page > pdfRenderedPages) {
      if (t.page - pdfRenderedPages > PDF_PAGE_BATCH) showToast(`Loading pages up to ${t.page}…`);
      await loadMorePdfPages(t.page);
    }
    if (!textBody.querySelector(`.pdf-page-wrap[data-page="${t.page}"]`)) return;
    if (here) {
      pdfLinkBackStack.push(here);
      if (pdfLinkBackStack.length > PDF_LINK_STACK_MAX) pdfLinkBackStack.shift();
      updatePdfBackBtn();
    }
    // Instant jump, not smooth: the canvas↔sidebar scroll sync writes scrollTop
    // on every scroll event, which would cancel an in-flight smooth scroll.
    scrollContainerToPageFrac(textBody, '.pdf-page-wrap', t.page, t.yFrac);
    flashPdfTarget(t.page, t.yFrac);
  }

  function pdfLinkGoBack() {
    const prev = pdfLinkBackStack.pop();
    updatePdfBackBtn();
    if (!prev) return;
    scrollContainerToPageFrac(textBody, '.pdf-page-wrap', prev.page, prev.frac);
  }
  // Alt+← = Back (browsers' own shortcut for history-back, so claim it while the
  // reader has somewhere to go back to).
  const onPdfLinkKey = (e) => {
    if (!IS_PDF || !e.altKey || e.ctrlKey || e.metaKey || e.key !== 'ArrowLeft') return;
    if (!pdfLinkBackStack.length) return;
    e.preventDefault();
    pdfLinkGoBack();
  };
  if (IS_PDF) document.addEventListener('keydown', onPdfLinkKey);

  // Selection toolbar — sits above reader (z:950) but below modal (z:1000)
  const selectionToolbar=el('div',{id:'reader-sel-toolbar',style:`
    display:none;position:fixed;z-index:950;background:var(--surface2);border:1px solid var(--border);
    border-radius:10px;padding:8px 10px;gap:6px;box-shadow:0 8px 32px rgba(0,0,0,0.6);
    flex-direction:column;min-width:240px;
  `});

  const selInfo=el('div',{style:'font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap'});

  // Citation placement toggle — front / back / neither
  const placements=[
    {value:'front', icon:'book-open', label:'As front'},
    {value:'back',  icon:'pencil',    label:'As back'},
    {value:'none',  icon:'link',      label:'Ref only'},
  ];
  let citPlacement='front';
  const placementRow=el('div',{style:'display:flex;gap:4px'});
  function refreshPlacementBtns(){
    placementRow.querySelectorAll('button').forEach((b,i)=>{
      const active=placements[i].value===citPlacement;
      b.style.background=active?'rgba(var(--blue-rgb),0.2)':'rgba(255,255,255,0.05)';
      b.style.color=active?'var(--blue)':'var(--muted)';
      b.style.borderColor=active?'rgba(var(--blue-rgb),0.4)':'rgba(255,255,255,0.1)';
    });
  }
  placements.forEach(p=>{
    const pb=el('button',{
      title:p.title,
      style:'flex:1;padding:4px 6px;border-radius:6px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.05);color:var(--muted);cursor:pointer;font-size:10px;font-weight:700;font-family:inherit;white-space:nowrap;transition:all 0.12s;'
    },scLbl(p.icon,p.label));
    pb.addEventListener('click',()=>{ citPlacement=p.value; refreshPlacementBtns(); });
    placementRow.appendChild(pb);
  });
  refreshPlacementBtns();

  const createCardBtn=el('button',{style:'width:100%;padding:6px 10px;border-radius:7px;border:none;background:var(--grad);color:var(--on-gradient);cursor:pointer;font-size:11px;font-weight:800;font-family:inherit;'},[scIcon('card'),' Create Flashcard']);
  const defineBtn=el('button',{style:'width:100%;padding:6px 10px;border-radius:7px;border:1px solid rgba(var(--blue-rgb),0.4);background:rgba(var(--blue-rgb),0.1);color:var(--blue);cursor:pointer;font-size:11px;font-weight:800;font-family:inherit;'},[scIcon('search'),' Define']);
  // Highlight/annotate — txt/epub/mobi only (PDF text lives in canvas-rendered pages,
  // no reliable way to overlay a highlight span there, so this button is left off the
  // toolbar entirely for PDF sources rather than offered and silently doing nothing).
  const highlightBtn=el('button',{style:'width:100%;padding:6px 10px;border-radius:7px;border:1px solid rgba(251,146,60,0.4);background:rgba(251,146,60,0.12);color:#fb923c;cursor:pointer;font-size:11px;font-weight:800;font-family:inherit;'},[scIcon('highlighter'),' Highlight']);
  selectionToolbar.append(selInfo, placementRow, createCardBtn, defineBtn);
  if(!IS_PDF) selectionToolbar.appendChild(highlightBtn);
  document.body.appendChild(selectionToolbar);

  // ── Bookmark system ──────────────────────────────────────────────────────
  // state.sources[i].bookmarks = [{id, charStart, charEnd, text, name, color, note, createdAt}]
  // state.sources[i].autoBookmark = {charStart, charEnd, scrollRatio}
  if(!source.bookmarks) source.bookmarks=[];
  const BM_COLORS=['#f87171','#fb923c','#facc15','#4ade80','#60a5fa','#c084fc','#f472b6'];
  // Word/Docs-style text-selection annotations reuse the exact same source.bookmarks[]
  // records as the older "jump to this spot" bookmarks (charStart===charEnd for those,
  // charEnd>charStart for a real highlighted range) — see bookmark system comment above.
  // Keeping one array means export/import, the sidebar panel, and edit/delete all just
  // work for annotations with no schema changes. ANNOT_DEFAULT_COLOR is only the *default*
  // for newly-created highlights; the same BM_COLORS palette remains user-changeable.
  const ANNOT_DEFAULT_COLOR='#fb923c'; // orange
  function rangeAnnotations(){ return (source.bookmarks||[]).filter(b=>b.charEnd>b.charStart); }

  function ensureAnnotCss(){
    if(document.getElementById('scima-annot-css')) return;
    const style=document.createElement('style');
    style.id='scima-annot-css';
    style.textContent=`
      .scima-annot{ --annot-color:${ANNOT_DEFAULT_COLOR}; border-bottom:2px solid var(--annot-color);
        background:color-mix(in srgb, var(--annot-color) 18%, transparent); border-radius:2px;
        padding:0 1px; cursor:pointer; transition:background 0.12s; }
      .scima-annot:hover{ background:color-mix(in srgb, var(--annot-color) 34%, transparent); }
      .annot-popover{ position:fixed; z-index:10000; width:240px; padding:12px;
        background:var(--surface2); border:1px solid var(--border); border-radius:var(--r-sm);
        box-shadow:0 0 24px var(--glow), 0 12px 32px rgba(0,0,0,0.55);
        display:flex; flex-direction:column; gap:8px;
        opacity:0; transform:translateY(-4px); transition:opacity 0.12s, transform 0.12s; }
      .annot-popover.open{ opacity:1; transform:translateY(0); }
    `;
    document.head.appendChild(style);
  }
  ensureAnnotCss();

  // Wraps the sub-ranges of a single (just-created, not-yet-inserted-content) text node
  // that fall inside any range-annotation, given the node's absolute char offset into
  // source.content. Used for the plain-text renderer, where offsets are exact.
  function wrapAnnotationsInTextNode(textNode, nodeAbsStart){
    const nodeLen=textNode.textContent.length;
    const nodeAbsEnd=nodeAbsStart+nodeLen;
    const hits=rangeAnnotations().filter(b=>b.charStart<nodeAbsEnd && b.charEnd>nodeAbsStart)
      .sort((a,b)=>a.charStart-b.charStart);
    if(!hits.length) return;
    const text=textNode.textContent;
    const frag=document.createDocumentFragment();
    let cursor=0;
    hits.forEach(bm=>{
      const localStart=Math.max(0, bm.charStart-nodeAbsStart);
      const localEnd=Math.min(nodeLen, bm.charEnd-nodeAbsStart);
      if(localStart<cursor) return; // overlapping annotations — keep it simple, first one wins
      if(localStart>cursor) frag.appendChild(document.createTextNode(text.slice(cursor,localStart)));
      const span=document.createElement('span');
      span.className='scima-annot';
      span.dataset.annId=bm.id;
      span.style.setProperty('--annot-color', bm.color||ANNOT_DEFAULT_COLOR);
      span.appendChild(document.createTextNode(text.slice(localStart,localEnd)));
      frag.appendChild(span);
      cursor=localEnd;
    });
    if(cursor<text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
    textNode.replaceWith(frag);
  }

  // HTML (EPUB/MOBI) chapter rendering doesn't preserve exact char offsets against
  // source.content (the stored HTML keeps its own original whitespace/markup, while
  // offsets were computed from htmlToPlainText's collapsed/newline-normalised output —
  // see htmlToPlainText above). Rather than fight that drift, search for the
  // annotation's own captured excerpt text directly inside the rendered container and
  // wrap whatever DOM text nodes that match spans. Skips (leaves unhighlighted) if the
  // excerpt can't be found — safer than guessing wrong and highlighting the wrong text.
  function highlightTextInContainer(container, bm){
    const searchText=(bm.text||'').trim();
    if(!searchText) return;
    if(container.querySelector(`[data-ann-id="${bm.id}"]`)) return;
    const walker=document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes=[]; let concat='';
    let n;
    while((n=walker.nextNode())){
      nodes.push({node:n, start:concat.length, end:concat.length+n.textContent.length});
      concat+=n.textContent;
    }
    let idx=concat.indexOf(searchText);
    let matchLen=searchText.length;
    if(idx===-1){
      // Fallback: collapse whitespace runs on both sides. Only safe within a single
      // contiguous match (not remapping every node boundary) — good enough to recover
      // most near-misses caused by line-wrap whitespace differences.
      const normSearch=searchText.replace(/\s+/g,' ');
      const normConcat=concat.replace(/\s+/g,' ');
      const normIdx=normConcat.indexOf(normSearch);
      if(normIdx!==-1){ idx=normIdx; matchLen=normSearch.length; }
    }
    if(idx===-1) return;
    const rangeEnd=idx+matchLen;
    nodes.filter(({start,end})=>end>idx && start<rangeEnd).forEach(({node,start})=>{
      const text=node.textContent;
      const localStart=Math.max(0, idx-start);
      const localEnd=Math.min(text.length, rangeEnd-start);
      const frag=document.createDocumentFragment();
      if(localStart>0) frag.appendChild(document.createTextNode(text.slice(0,localStart)));
      const span=document.createElement('span');
      span.className='scima-annot';
      span.dataset.annId=bm.id;
      span.style.setProperty('--annot-color', bm.color||ANNOT_DEFAULT_COLOR);
      span.appendChild(document.createTextNode(text.slice(localStart,localEnd)));
      frag.appendChild(span);
      if(localEnd<text.length) frag.appendChild(document.createTextNode(text.slice(localEnd)));
      node.replaceWith(frag);
    });
  }

  // Loose pre-filter before the text search above — avoids searching every annotation
  // against every part. part.start is an exact plain-text offset; part length in the
  // *raw* HTML is only an upper bound on its plain-text length (markup inflates it), so
  // the window is intentionally generous rather than exact.
  function highlightAnnotationsInPart(partDiv, part){
    const anns=rangeAnnotations();
    if(!anns.length) return;
    const partStart=part.start!=null ? part.start : (_htmlPartOffsets && _htmlPartOffsets[part.id]!=null ? _htmlPartOffsets[part.id] : null);
    let candidates=anns;
    if(partStart!=null){
      const windowEnd=partStart+(part.html?part.html.length:Infinity)+2000;
      const windowStart=partStart-2000;
      candidates=anns.filter(b=>b.charStart<windowEnd && b.charEnd>windowStart);
    }
    candidates.forEach(bm=>highlightTextInContainer(partDiv, bm));
  }

  // ── Annotation hover popover (edit name/note/colour, or remove, without leaving the page) ──
  let annotPopoverEl=null, annotPopoverTimer=null, annotPopoverBmId=null;
  function closeAnnotPopover(){
    if(annotPopoverEl){ annotPopoverEl.remove(); annotPopoverEl=null; annotPopoverBmId=null; }
  }
  function scheduleCloseAnnotPopover(){ clearTimeout(annotPopoverTimer); annotPopoverTimer=setTimeout(closeAnnotPopover,260); }
  function cancelCloseAnnotPopover(){ clearTimeout(annotPopoverTimer); }

  function openAnnotPopover(span, bm){
    if(annotPopoverBmId===bm.id) return;
    closeAnnotPopover();
    annotPopoverBmId=bm.id;
    const inputStyle='width:100%;padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.06);border:1px solid var(--border);color:var(--text);font-size:12px;font-family:inherit;outline:none;box-sizing:border-box;';
    const excerpt=el('div',{style:'font-size:11px;color:var(--muted);line-height:1.5;max-height:56px;overflow:hidden;font-style:italic'},
      `"${searchExcerpt(bm.text)}"`);
    const nameInput=el('input',{type:'text',placeholder:'Add a label…',style:inputStyle});
    nameInput.value=bm.name||'';
    const noteInput=el('textarea',{placeholder:'Add a note…',rows:'2',style:inputStyle+'resize:vertical;'});
    noteInput.value=bm.note||'';
    const colorRow=el('div',{style:'display:flex;gap:6px;'});
    function refreshColorRow(){
      Array.from(colorRow.children).forEach((d,i)=>{ d.style.borderColor=BM_COLORS[i]===bm.color?'var(--text)':'transparent'; });
    }
    BM_COLORS.forEach(c=>{
      const sw=el('div',{
        style:`width:18px;height:18px;border-radius:50%;background:${c};cursor:pointer;border:2px solid transparent;transition:border 0.1s`,
        onclick:()=>{ bm.color=c; span.style.setProperty('--annot-color', c); refreshColorRow(); scheduleSave(); }
      });
      colorRow.appendChild(sw);
    });
    refreshColorRow();
    const saveBtn=el('button',{
      style:'flex:1;padding:6px 8px;border-radius:6px;border:none;background:var(--grad);color:var(--on-gradient);cursor:pointer;font-size:11px;font-weight:800;font-family:inherit;',
      onclick:()=>{ bm.name=nameInput.value.trim(); bm.note=noteInput.value.trim(); scheduleSave(); if(bmPanelOpen) renderBmPanel(); showToast('Annotation updated'); }
    },'Save');
    let _rmArmed=false, _rmTimer=null;
    const removeBtn=el('button',{
      style:'flex:1;padding:6px 8px;border-radius:6px;border:1px solid rgba(248,113,113,0.4);background:rgba(248,113,113,0.1);color:#f87171;cursor:pointer;font-size:11px;font-weight:800;font-family:inherit;',
      onclick:()=>{
        if(!_rmArmed){           // first tap arms it ("are you sure?")
          _rmArmed=true; removeBtn.textContent='Sure? Remove';
          _rmTimer=setTimeout(()=>{ _rmArmed=false; removeBtn.textContent='Remove'; },2500);
          return;
        }
        clearTimeout(_rmTimer);
        const bmIdx=source.bookmarks.findIndex(b=>b.id===bm.id);
        source.bookmarks=source.bookmarks.filter(b=>b.id!==bm.id);
        scheduleSave(); closeAnnotPopover(); renderText(); if(bmPanelOpen) renderBmPanel();
        undoToast('Annotation removed 🗑️', () => {
          source.bookmarks.splice(Math.min(bmIdx<0?source.bookmarks.length:bmIdx,source.bookmarks.length),0,bm);
          scheduleSave(); renderText(); if(bmPanelOpen) renderBmPanel();
          showToast('Annotation restored ↩');
        });
      }
    },'Remove');
    const pop=el('div',{class:'annot-popover'}, excerpt, nameInput, noteInput, colorRow,
      el('div',{style:'display:flex;gap:8px;margin-top:2px'}, saveBtn, removeBtn));
    document.body.appendChild(pop);
    const r=span.getBoundingClientRect();
    pop.style.left=Math.max(8,Math.min(window.innerWidth-256,r.left))+'px';
    pop.style.top=Math.min(window.innerHeight-260,r.bottom+8)+'px';
    requestAnimationFrame(()=>pop.classList.add('open'));
    pop.addEventListener('mouseenter',cancelCloseAnnotPopover);
    pop.addEventListener('mouseleave',scheduleCloseAnnotPopover);
    annotPopoverEl=pop;
  }
  function searchExcerpt(t){ t=t||''; return t.length>140?t.slice(0,140)+'…':t; }

  function getScrollRatio(){ return textBody.scrollTop/(textBody.scrollHeight-textBody.clientHeight||1); }

  function getCurrentCharPos(){
    // Use selected text range if available, else estimate from scroll
    if(currentSel && currentSel.text){
      return {charStart:currentSel.start, charEnd:currentSel.end, text:currentSel.text};
    }
    if(IS_PDF){
      const info=pdfPageInfoAt(textBody,'.pdf-page-wrap');
      let charStart=0;
      if(info && pdfPageOffsets[info.page]!=null){
        charStart=pdfPageOffsets[info.page]+Math.floor((pdfPageTextLengths[info.page]||0)*info.frac);
      }
      return {charStart, charEnd:charStart, text:''};
    }
    // Estimate center-of-viewport character position via caret from point
    const cx=textBody.getBoundingClientRect().left+textBody.clientWidth/2;
    const cy=textBody.getBoundingClientRect().top+textBody.clientHeight/2;
    let charStart=0;
    try{
      const r=document.caretRangeFromPoint(cx,cy);
      if(r && textBody.contains(r.startContainer)){
        charStart=getCharOffsetInTextBody(r.startContainer,r.startOffset);
        const chapOffset=activeChapterId?((source.chapters||[]).find(c=>c.id===activeChapterId)?.start||0):0;
        charStart+=chapOffset;
      } else {
        charStart=Math.floor((source.content||'').length*getScrollRatio());
      }
    } catch(e){ charStart=Math.floor((source.content||'').length*getScrollRatio()); }
    return {charStart, charEnd:charStart, text:''};
  }

  function scrollToChar(charStart){
    if(IS_PDF){
      const page=pdfPageForOffset(charStart);
      if(page==null) return; // page hasn't been rendered/measured yet
      const startOff=pdfPageOffsets[page]||0;
      const len=pdfPageTextLengths[page]||1;
      const frac=Math.min(1,Math.max(0,(charStart-startOff)/len));
      scrollContainerToPageFrac(textBody,'.pdf-page-wrap',page,frac);
      scrollContainerToPageFrac(pdfTextSidebar,'.pdf-text-page',page,frac);
      return;
    }
    const ratio=charStart/Math.max(1,(source.content||'').length);
    textBody.scrollTop=ratio*(textBody.scrollHeight-textBody.clientHeight);
  }

  function saveAutoBookmark(){
    source.autoBookmark={charStart:Math.floor((source.content||'').length*getScrollRatio()), scrollRatio:getScrollRatio(), savedAt:Date.now()};
    // Chars-read: track the high-water scroll ratio and derive chars seen.
    // This isn't perfect (rendered chars ≠ raw content chars for EPUB/PDF),
    // but it's a consistent, cheap proxy across all source types.
    const ratio = getScrollRatio();
    const contentLen = (source.content||'').length;
    if (contentLen > 0) {
      const charsSeenNow = Math.floor(contentLen * Math.min(1, ratio + 0.15)); // +15% for viewport height
      source.charsRead = Math.max(source.charsRead || 0, charsSeenNow);
    }
    scheduleSave();
  }

  // On open: restore position from auto-bookmark or furthest manual bookmark
  function restoreReadPosition(){
    const useManual=state.settings.bookmarkRestore==='manual';
    if(useManual && source.bookmarks.length){
      const furthest=source.bookmarks.reduce((a,b)=>a.charStart>b.charStart?a:b);
      setTimeout(()=>scrollToChar(furthest.charStart),120);
    } else if(source.autoBookmark){
      setTimeout(()=>scrollToChar(source.autoBookmark.charStart),120);
    }
  }

  // Bookmark panel state
  let bmPanelOpen=false;
  const bmPanel=el('div',{style:`
    position:absolute;top:0;right:0;width:280px;height:100%;background:var(--surface2);
    border-left:1px solid var(--border);display:flex;flex-direction:column;
    transform:translateX(100%);transition:transform 0.22s cubic-bezier(.4,0,.2,1);z-index:10;
  `});

  function renderBmPanel(){
    bmPanel.innerHTML='';
    const ph=el('div',{style:'padding:14px 14px 10px;border-bottom:1px solid var(--border);font-size:12px;font-weight:800;letter-spacing:0.04em;color:var(--muted);text-transform:uppercase;flex-shrink:0'},'Bookmarks');
    const list=el('div',{style:'flex:1;overflow-y:auto;padding:8px 8px'});

    if(!source.bookmarks.length){
      list.appendChild(el('div',{style:'color:var(--muted);font-size:12px;text-align:center;padding:32px 12px;line-height:1.6'},'No bookmarks yet.\nPress [+] to add one.'));
    } else {
      const sorted=[...source.bookmarks].sort((a,b)=>a.charStart-b.charStart);
      sorted.forEach(bm=>{
        const dot=el('div',{style:`width:10px;height:10px;border-radius:50%;background:${bm.color||'var(--blue)'};flex-shrink:0;margin-top:3px`});
        const nameEl=el('div',{style:'font-size:13px;font-weight:700;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap'},bm.name||'Bookmark');
        const noteEl=el('div',{style:'font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px'},bm.note||bm.text||'');
        const editBtn=el('button',{
          style:'flex-shrink:0;padding:3px 8px;border-radius:5px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-size:10px;font-weight:700;font-family:inherit',
          onclick:e=>{e.stopPropagation();openBmEditModal(bm);}
        },'Edit');
        const row=el('div',{
          style:'display:flex;align-items:flex-start;gap:8px;padding:8px 8px;border-radius:8px;cursor:pointer;margin-bottom:2px;transition:background 0.1s',
          onclick:()=>{ scrollToChar(bm.charStart); if(bmPanelOpen) toggleBmPanel(); }
        }, dot, el('div',{style:'flex:1;min-width:0'},nameEl,noteEl), editBtn);
        row.addEventListener('mouseenter',()=>row.style.background='rgba(255,255,255,0.05)');
        row.addEventListener('mouseleave',()=>row.style.background='transparent');
        list.appendChild(row);
      });
    }
    bmPanel.append(ph,list);
  }

  function toggleBmPanel(){
    bmPanelOpen=!bmPanelOpen;
    bmPanel.style.transform=bmPanelOpen?'translateX(0)':'translateX(100%)';
    hamburgerBtn.style.background=bmPanelOpen?'rgba(var(--blue-rgb),0.2)':'rgba(255,255,255,0.07)';
    hamburgerBtn.style.color=bmPanelOpen?'var(--blue)':'var(--text)';
    if(bmPanelOpen) renderBmPanel();
  }

  function openBmEditModal(bm){
    openModal('Edit Bookmark', body=>{
      const nameF=createField('Name','text',bm.name||'Bookmark');
      nameF.querySelector('input').value=bm.name||'';
      const noteF=createField('Note','text',bm.note||'');
      noteF.querySelector('input').value=bm.note||'';
      const colorRow=el('div',{style:'display:flex;gap:8px;flex-wrap:wrap;margin:8px 0'});
      BM_COLORS.forEach(c=>{
        const sw=el('div',{
          style:`width:24px;height:24px;border-radius:50%;background:${c};cursor:pointer;border:2px solid ${bm.color===c?'var(--text)':'transparent'};transition:border 0.1s`,
          onclick:()=>{ bm.color=c; colorRow.querySelectorAll('div').forEach((d,i)=>d.style.borderColor=BM_COLORS[i]===c?'var(--text)':'transparent'); }
        });
        colorRow.appendChild(sw);
      });
      const deleteBtn=btn('Delete Bookmark','danger',{full:true,onclick:()=>{
        source.bookmarks=source.bookmarks.filter(b=>b.id!==bm.id);
        scheduleSave(); closeModal(); renderBmPanel(); renderText();
      }});
      const saveBtn=btn('Save','primary',{full:true,onclick:()=>{
        bm.name=nameF.querySelector('input').value.trim()||'Bookmark';
        bm.note=noteF.querySelector('input').value.trim();
        scheduleSave(); closeModal(); renderBmPanel(); renderText();
      }});
      body.append(nameF,el('div',{style:'font-size:11px;color:var(--muted);margin:4px 0 2px'},'Colour'),colorRow,noteF,saveBtn,el('div',{style:'margin-top:8px'}),deleteBtn);
    });
  }

  function addBookmark(){
    const pos=getCurrentCharPos();
    const bm={id:uid('bm'),charStart:pos.charStart,charEnd:pos.charEnd,text:pos.text,name:'',color:BM_COLORS[source.bookmarks.length%BM_COLORS.length],note:'',createdAt:Date.now()};
    source.bookmarks.push(bm);
    scheduleSave();
    showToast('Bookmark added — tap Edit to name it 🔖');
    if(bmPanelOpen) renderBmPanel();
    else { toggleBmPanel(); }
  }

  // ── Editable source text ─────────────────────────────────────────────────
  // Only plain text — pasted (`type:'text'`) or an uploaded .txt (`type:'file'`, no
  // htmlChapters, no PDF) — is offered as editable. EPUB/MOBI (hasHtml) keep their
  // original formatting/images and are annotate-only; PDF is rendered from the
  // original binary and isn't editable at all.
  const isEditableSource = !IS_PDF && !source.hasHtml;
  let editMode=false, editArea=null;

  // Best-effort: after the text changes, try to relocate every existing bookmark/
  // annotation by its captured excerpt so highlights survive small edits elsewhere in
  // the source. If an annotation's exact text can no longer be found (the user edited
  // or deleted that passage), it's left with its old, now-stale offsets — it just won't
  // find a match to highlight next render, rather than highlighting the wrong text.
  function remapBookmarksAfterEdit(newContent){
    (source.bookmarks||[]).forEach(bm=>{
      if(bm.charEnd<=bm.charStart){ // point bookmark, not a text range
        bm.charStart=Math.min(bm.charStart, newContent.length);
        bm.charEnd=bm.charStart;
        return;
      }
      if(newContent.slice(bm.charStart, bm.charStart+bm.text.length)===bm.text) return; // still lines up
      const idx=bm.text?newContent.indexOf(bm.text):-1;
      if(idx!==-1){ bm.charStart=idx; bm.charEnd=idx+bm.text.length; }
    });
  }

  function enterEditMode(){
    editMode=true;
    closeAnnotPopover();
    selectionToolbar.style.display='none';
    textBody.innerHTML='';
    if(textBody._lazyObserver){ textBody._lazyObserver.disconnect(); textBody._lazyObserver=null; }
    editArea=el('div',{
      contenteditable:'true', spellcheck:'true',
      style:'max-width:720px;margin:0 auto;padding:32px 20px;line-height:1.85;font-size:14px;color:var(--text);font-family:\'Georgia\',serif;box-sizing:border-box;width:100%;white-space:pre-wrap;outline:none;min-height:100%;cursor:text;caret-color:var(--text);'
    });
    editArea.textContent=source.content;
    textBody.appendChild(editArea);
    editArea.focus();
    editToggleBtn.style.display='none';
    editSaveBtn.style.display='';
    editCancelBtn.style.display='';
    quickAddBtn.style.display='none';
    hamburgerBtn.style.display='none';
  }

  function exitEditMode(save){
    if(save && editArea){
      const newContent=(editArea.innerText||'').replace(/\r\n/g,'\n');
      if(newContent!==source.content){
        remapBookmarksAfterEdit(newContent);
        source.content=newContent;
        source.contentHash=null; // stale — recomputed lazily below, same pattern as first export
        hashContent(newContent).then(h=>{ if(h){ source.contentHash=h; scheduleSave(); } });
        scheduleSave();
        showToast('Source updated ✓');
      }
    }
    editMode=false;
    closeReader();
    openLibraryReader(source.id);
  }

  // Header buttons
  const quickAddBtn=el('button',{
    title:'Add bookmark here',
    style:'background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text);width:34px;height:34px;cursor:pointer;font-size:16px;font-family:inherit;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0',
    onclick:addBookmark
  },scIcon('plus'));
  const hamburgerBtn=el('button',{
    title:'Bookmarks',
    style:'background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text);width:34px;height:34px;cursor:pointer;font-size:15px;font-family:inherit;display:flex;align-items:center;justify-content:center;flex-shrink:0',
    onclick:toggleBmPanel
  },scIcon('list'));

  const editToggleBtn=el('button',{
    title:'Edit source text',
    style:`background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text);padding:6px 10px;cursor:pointer;font-size:12px;font-family:inherit;font-weight:700;display:${isEditableSource?'flex':'none'};align-items:center;gap:4px;flex-shrink:0`,
    onclick:()=>enterEditMode()
  },[scIcon('pencil'),' Edit']);
  const editSaveBtn=el('button',{
    style:'background:var(--grad);border:none;border-radius:8px;color:var(--on-gradient);padding:6px 10px;cursor:pointer;font-size:12px;font-family:inherit;font-weight:800;display:none;align-items:center;gap:4px;flex-shrink:0',
    onclick:()=>exitEditMode(true)
  },[scIcon('check'),' Save']);
  const editCancelBtn=el('button',{
    style:'background:transparent;border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--muted);padding:6px 10px;cursor:pointer;font-size:12px;font-family:inherit;font-weight:700;display:none;align-items:center;gap:4px;flex-shrink:0',
    onclick:()=>exitEditMode(false)
  },[scIcon('close'),' Cancel']);

  // Zoom controls — PDF only. Re-rasterises the current pages at the new resolution
  // (see setPdfZoom above) rather than just CSS-stretching the existing bitmaps.
  let zoomControls=null;
  if(IS_PDF){
    const zoomBtnStyle='background:transparent;border:none;color:var(--text);width:26px;height:26px;cursor:pointer;font-size:15px;font-family:inherit;font-weight:700;display:flex;align-items:center;justify-content:center;border-radius:6px;';
    const zoomOutBtn=el('button',{title:'Zoom out',style:zoomBtnStyle,onclick:()=>setPdfZoom(pdfZoom-PDF_ZOOM_STEP)},'−');
    zoomLabel=el('div',{style:'font-size:11px;font-weight:700;color:var(--muted);min-width:38px;text-align:center;user-select:none'},'100%');
    const zoomInBtn=el('button',{title:'Zoom in',style:zoomBtnStyle,onclick:()=>setPdfZoom(pdfZoom+PDF_ZOOM_STEP)},'+');
    zoomControls=el('div',{style:'display:flex;align-items:center;gap:1px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:2px;flex-shrink:0'},zoomOutBtn,zoomLabel,zoomInBtn);
  }

  // Page layout controls — PDF only, desktop only (the spread is ignored on narrow screens).
  // Persisted in Settings (pdfSpread / pdfSpreadCover) so the choice sticks across sources.
  let spreadControls=null, updateSpreadUi=()=>{};
  if(IS_PDF){
    const svg=(inner)=>{ const w=document.createElement('span'); w.style.display='inline-flex';
      w.innerHTML='<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">'+inner+'</svg>'; return w; };
    const oneBtn=el('button',{class:'pdf-seg-btn',title:'Single page',onclick:()=>setPdfSpread(false)},svg('<rect x="7" y="4" width="10" height="16" rx="1.5"/>'));
    const twoBtn=el('button',{class:'pdf-seg-btn',title:'Two-page spread',onclick:()=>setPdfSpread(true)},svg('<rect x="2.5" y="5" width="9" height="14" rx="1.5"/><rect x="12.5" y="5" width="9" height="14" rx="1.5"/>'));
    const coverBtn=el('button',{class:'pdf-seg-btn pdf-seg-text',title:'Show page 1 alone on the right, so even pages sit on the left (like a printed book)',onclick:()=>setPdfSpread(undefined,!pdfSpreadCover())},'Cover alone');
    spreadControls=el('div',{class:'pdf-seg reader-desktop-only',role:'group','aria-label':'Page layout'},oneBtn,twoBtn,coverBtn);
    updateSpreadUi=()=>{
      const on=!!state.settings.pdfSpread, cov=!!state.settings.pdfSpreadCover;
      oneBtn.classList.toggle('active',!on); twoBtn.classList.toggle('active',on);
      oneBtn.setAttribute('aria-pressed',String(!on)); twoBtn.setAttribute('aria-pressed',String(on));
      coverBtn.style.display=on?'':'none'; coverBtn.classList.toggle('active',cov); coverBtn.setAttribute('aria-pressed',String(cov));
    };
    updateSpreadUi();
  }
  function setPdfSpread(on,cover){
    if(on!==undefined) state.settings.pdfSpread=!!on;
    if(cover!==undefined) state.settings.pdfSpreadCover=!!cover;
    scheduleSave(); updateSpreadUi(); relayoutPdf();
  }

  function closeReader() {
    _pauseReadingTimer();
    scheduleSave(); // persist timeSpentSec
    window.removeEventListener('blur',  _onReaderBlur);
    window.removeEventListener('focus', _onReaderFocus);
    document.removeEventListener('keydown', onPdfLinkKey);
    if (pdfSpreadRO) pdfSpreadRO.disconnect();
    if (pdfBodyRO) pdfBodyRO.disconnect();
    saveAutoBookmark();
    closeAnnotPopover();
    clearTimeout(annotPopoverTimer);
    document.removeEventListener('selectionchange',onSelChange);
    document.removeEventListener('selectionchange',onSelTouchChange);
    clearTimeout(_selTouchTimer);
    selectionRoot.removeEventListener('mouseup',onSelFinalize);
    selectionRoot.removeEventListener('keyup',onSelFinalize);
    textBody.removeEventListener('scroll',onSelectionScroll);
    if(pdfTextSidebar) pdfTextSidebar.removeEventListener('scroll',onSelectionScroll);
    selectionToolbar.remove();
    if (onSidebarResizeMove) document.removeEventListener('mousemove', onSidebarResizeMove);
    if (onSidebarResizeEnd) document.removeEventListener('mouseup', onSidebarResizeEnd);
    if (infoBtn) infoBtn.style.display = '';
    if (logoBtn) logoBtn.style.display = '';
    overlay.remove();
  }

  const closeBtn=el('button',{style:'background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text);padding:6px 14px;cursor:pointer;font-size:13px;font-family:inherit;font-weight:700'},[scIcon('close'),' Close']);
  closeBtn.addEventListener('click', closeReader);

  const readerExportBtn=el('button',{
    title:'Export source file + bookmarks',
    style:'background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text);padding:6px 10px;cursor:pointer;font-size:12px;font-family:inherit;font-weight:700;display:flex;align-items:center;gap:4px;flex-shrink:0',
    onclick:()=>exportSourceWithBookmarks(source.id)
  },[scIcon('download'),' Export']);

  // ── Mobile sidebar toggles ────────────────────────────────────────────────
  // On narrow screens the chapter list / extracted-text sidebar stop being
  // docked columns (they'd eat the whole viewport) and become slide-over
  // panels — see dashboard.css's reader @media block. These buttons are the
  // openers; .reader-mobile-only keeps them hidden on desktop, where the
  // sidebars are permanently docked as before.
  const readerHdrBtnStyle='background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text);width:34px;height:34px;cursor:pointer;font-size:15px;font-family:inherit;display:flex;align-items:center;justify-content:center;flex-shrink:0';
  const chaptersToggleBtn=(!IS_PDF && source.chapters?.length) ? el('button',{
    class:'reader-mobile-only',title:'Chapters','aria-label':'Toggle chapter list',style:readerHdrBtnStyle,
    onclick:()=>overlay.classList.toggle('reader-chapters-open')
  },scIcon('tabs')) : null;
  const pdfTextToggleBtn=IS_PDF ? el('button',{
    class:'reader-mobile-only',title:'Extracted text','aria-label':'Toggle extracted-text sidebar',style:readerHdrBtnStyle,
    onclick:()=>overlay.classList.toggle('reader-pdfside-open')
  },scIcon('file-text')) : null;

  const header=el('div',{class:'reader-header',style:'display:flex;align-items:center;justify-content:space-between;padding:14px 24px;border-bottom:1px solid var(--border);flex-shrink:0;gap:12px'},
    el('div',{style:'display:flex;align-items:center;gap:10px;min-width:0'},
      el('span',{style:'font-size:17px;display:inline-flex'},scIcon(sourceTypeIcon(source))),
      el('div',{style:'min-width:0'},
        el('div',{style:'font-weight:800;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'},source.name),
        el('div',{style:'font-size:11px;color:var(--muted);margin-top:1px'},`${nOf(source.content.length,'char')} · ${IS_PDF?'Select text on the right to create flashcards':'Select text to create flashcards'}`)
      )
    ),
    el('div',{class:'ui-action-group',style:'display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end'},
      zoomControls,
      spreadControls,
      editToggleBtn,
      editSaveBtn,
      editCancelBtn,
      chaptersToggleBtn,
      pdfTextToggleBtn,
      quickAddBtn,
      hamburgerBtn,
      readerExportBtn,
      closeBtn
    )
  );

  // Chapter sidebar — left-hand jump list, like the heading navigator in Word/Docs
  let _htmlChapters = null; // declared here so renderChapterSidebar can reference it
  let _htmlPartOffsets = null; // cached per-part char offsets, built once after _htmlChapters loads
  const chapterSidebar = source.chapters?.length ? el('div',{class:'reader-chapter-sidebar',style:'width:220px;flex-shrink:0;overflow-y:auto;border-right:1px solid var(--border);padding:14px 8px'}) : null;
  function renderChapterSidebar(){
    if(!chapterSidebar) return;
    chapterSidebar.innerHTML='';
    chapterSidebar.appendChild(el('div',{style:'font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);padding:6px 10px;margin-bottom:4px'},'Chapters'));
    const items=[{id:'',title:scLbl('file-text','Full text')}, ...source.chapters.map(ch=>({id:ch.id,title:ch.title}))];
    items.forEach(it=>{
      const active=activeChapterId===it.id;
      const itemEl=el('div',{style:`padding:7px 10px;border-radius:7px;font-size:12px;cursor:pointer;margin-bottom:2px;font-weight:${active?'700':'500'};color:${active?'var(--blue)':'var(--muted)'};background:${active?'rgba(var(--blue-rgb),0.12)':'transparent'};border-left:2px solid ${active?'var(--blue)':'transparent'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background 0.12s`},it.title);
      itemEl.addEventListener('click',()=>{ activeChapterId=it.id; renderText(); renderChapterSidebar(); if(!_htmlChapters) textBody.scrollTop=0; });
      itemEl.addEventListener('mouseenter',()=>{ if(activeChapterId!==it.id) itemEl.style.background='rgba(255,255,255,0.05)'; });
      itemEl.addEventListener('mouseleave',()=>{ if(activeChapterId!==it.id) itemEl.style.background='transparent'; });
      chapterSidebar.appendChild(itemEl);
    });
  }
  renderChapterSidebar();

  // ── PDF visual renderer ──────────────────────────────────────────────────
  // IS_PDF and all the zoom/pagination/offset-mapping helpers were declared
  // near the top of this function (see "PDF state & helpers" above) so the
  // header's zoom controls could close over them too.

  const textBody = el('div', { style: `flex:1;overflow-y:auto;${IS_PDF?'padding:24px 0;background:#525659;user-select:none;':'caret-color:transparent;user-select:text;'}` });

  // Delegated hover — spans are re-created on every render, so listen on textBody once.
  textBody.addEventListener('mouseover', e=>{
    const span=e.target.closest?.('.scima-annot');
    if(!span || !textBody.contains(span)) return;
    const bm=(source.bookmarks||[]).find(b=>b.id===span.dataset.annId);
    if(!bm) return;
    cancelCloseAnnotPopover();
    openAnnotPopover(span, bm);
  });
  textBody.addEventListener('mouseout', e=>{
    if(!e.target.closest?.('.scima-annot')) return;
    scheduleCloseAnnotPopover();
  });
  textBody.addEventListener('scroll', closeAnnotPopover);

  // Extracted-text sidebar (PDF only) — this is the *only* place selection happens
  // for PDF sources now, instead of an invisible text layer overlaid on the canvas
  // that never quite lined up with the rendered glyphs.
  const PDF_SIDEBAR_MIN_WIDTH = 260;
  const PDF_SIDEBAR_MAX_WIDTH = 720;
  const PDF_SIDEBAR_DEFAULT_WIDTH = 380;
  let pdfSidebarWidth = PDF_SIDEBAR_DEFAULT_WIDTH;
  if (IS_PDF) {
    try {
      const saved = parseInt(localStorage.getItem('scima_pdf_text_sidebar_width'), 10);
      if (!isNaN(saved)) pdfSidebarWidth = Math.min(PDF_SIDEBAR_MAX_WIDTH, Math.max(PDF_SIDEBAR_MIN_WIDTH, saved));
    } catch (e) { /* localStorage unavailable — fall back to default width */ }
  }
  const pdfTextSidebar = IS_PDF ? el('div', { id:'pdf-text-sidebar', style:`width:${pdfSidebarWidth}px` }) : null;
  if (pdfTextSidebar) {
    pdfTextSidebar.appendChild(el('div', { class:'pdf-text-sidebar-header' }, 'Extracted Text'));
  }
  const selectionRoot = IS_PDF ? pdfTextSidebar : textBody;

  // Drag handle to resize the extracted-text sidebar. Dragging left grows it (the
  // sidebar sits on the right edge), dragging right shrinks it. Width is clamped and
  // persisted across sessions so the reader remembers the reader's preferred size.
  let pdfSidebarResizeHandle = null;
  let onSidebarResizeMove = null;
  let onSidebarResizeEnd = null;
  if (IS_PDF) {
    // Drag the bar to resize. Drag it (almost) all the way right and the panel snaps shut, leaving a small
    // pull tab on the right edge; click or drag the tab to bring it back at its last width.
    const COLLAPSE_BELOW = 150;
    const clampW = (w) => Math.min(PDF_SIDEBAR_MAX_WIDTH, Math.max(PDF_SIDEBAR_MIN_WIDTH, w));
    const HINT_OPEN = 'Drag to resize · drag fully right to hide';
    let collapsed = false, lastWidth = pdfSidebarWidth;
    try { collapsed = localStorage.getItem('scima_pdf_text_sidebar_collapsed') === '1'; } catch (e) { /* storage unavailable */ }
    pdfSidebarResizeHandle = el('div', { id:'pdf-text-sidebar-resize', title:HINT_OPEN, role:'separator', 'aria-orientation':'vertical', 'aria-label':'Resize extracted text panel', tabindex:'0' });
    const persistWidth = () => { try { localStorage.setItem('scima_pdf_text_sidebar_width', String(Math.round(lastWidth))); } catch (e) { /* width just won't persist */ } };
    const applyCollapsed = (c, silent) => {
      collapsed = c;
      pdfTextSidebar.classList.toggle('collapsed', c);
      pdfSidebarResizeHandle.classList.toggle('collapsed', c);
      pdfSidebarResizeHandle.classList.remove('will-collapse');
      pdfSidebarResizeHandle.title = c ? 'Show extracted text' : HINT_OPEN;
      pdfSidebarResizeHandle.setAttribute('role', c ? 'button' : 'separator');
      pdfSidebarResizeHandle.setAttribute('aria-label', c ? 'Show extracted text' : 'Resize extracted text panel');
      if (!c) pdfTextSidebar.style.width = lastWidth + 'px';
      if (!silent) {
        try { localStorage.setItem('scima_pdf_text_sidebar_collapsed', c ? '1' : '0'); } catch (e) { /* not persisted */ }
        textBody.dispatchEvent(new Event('scroll'));          // re-sync the text pane to the canvas after it was hidden
      }
    };
    if (collapsed) applyCollapsed(true, true);

    let dragStartX = 0, dragStartWidth = 0, raw = 0, moved = false;
    onSidebarResizeMove = (e) => {
      const dx = dragStartX - e.clientX;
      if (Math.abs(dx) > 3) moved = true;
      if (!moved) return;
      raw = dragStartWidth + dx;
      const w = Math.min(PDF_SIDEBAR_MAX_WIDTH, Math.max(0, raw));
      if (pdfTextSidebar.classList.contains('collapsed')) {   // dragging out of the tab: reveal the panel live
        pdfTextSidebar.classList.remove('collapsed'); pdfSidebarResizeHandle.classList.remove('collapsed');
      }
      pdfTextSidebar.style.width = w + 'px';
      pdfSidebarResizeHandle.classList.toggle('will-collapse', raw < COLLAPSE_BELOW);
    };
    onSidebarResizeEnd = () => {
      document.removeEventListener('mousemove', onSidebarResizeMove);
      document.removeEventListener('mouseup', onSidebarResizeEnd);
      pdfSidebarResizeHandle.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (!moved) applyCollapsed(!collapsed);                  // a plain click on the bar/tab toggles
      else if (raw < COLLAPSE_BELOW) applyCollapsed(true);
      else { lastWidth = clampW(raw); persistWidth(); applyCollapsed(false); }
    };
    pdfSidebarResizeHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragStartX = e.clientX; moved = false; raw = 0;
      dragStartWidth = collapsed ? 0 : pdfTextSidebar.getBoundingClientRect().width;
      if (!collapsed) lastWidth = clampW(dragStartWidth);
      pdfSidebarResizeHandle.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onSidebarResizeMove);
      document.addEventListener('mouseup', onSidebarResizeEnd);
    });
    pdfSidebarResizeHandle.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); applyCollapsed(!collapsed); }
      else if (!collapsed && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        lastWidth = clampW(lastWidth + (e.key === 'ArrowLeft' ? 24 : -24));
        pdfTextSidebar.style.width = lastWidth + 'px'; persistWidth();
      }
    });
  }

  if (IS_PDF && !document.getElementById('pdf-reader-css')) {
    const style = document.createElement('style');
    style.id = 'pdf-reader-css';
    style.textContent = `
      .pdf-page-wrap { position:relative; margin:0 auto 16px; box-shadow:0 2px 16px rgba(0,0,0,0.5); }
      .pdf-page-badge { position:absolute; top:6px; right:8px; font-size:10px; background:rgba(0,0,0,0.5); color:#fff; padding:2px 6px; border-radius:4px; z-index:2; pointer-events:none; }
      .pdf-link-layer { position:absolute; inset:0; z-index:1; pointer-events:none; mix-blend-mode:multiply; }
      /* a faint glow at rest says "this is clickable"; multiply blending keeps the text under it crisp */
      .pdf-link { position:absolute; display:block; pointer-events:auto; cursor:pointer; border-radius:3px; outline:none; background:rgba(56,152,236,0.07); box-shadow:0 0 6px 1px rgba(56,152,236,0.34); transition:background .14s, box-shadow .14s; }
      .pdf-link:hover, .pdf-link:focus-visible { background:rgba(56,152,236,0.22); box-shadow:0 0 0 1px rgba(56,152,236,0.85), 0 0 10px 2px rgba(56,152,236,0.45); }
      .pdf-spread { display:flex; justify-content:center; align-items:flex-start; gap:6px; margin:0 auto 16px; width:max-content; min-width:100%; box-sizing:border-box; padding:0 16px; }
      .pdf-spread > .pdf-page-wrap { margin:0; flex:0 0 auto; }
      .pdf-spread-blank { flex:0 0 auto; }
      .pdf-seg { display:flex; align-items:center; gap:1px; background:rgba(255,255,255,0.07); border:1px solid rgba(255,255,255,0.1); border-radius:8px; padding:2px; flex-shrink:0; }
      .pdf-seg-btn { background:transparent; border:none; color:var(--muted); height:26px; min-width:28px; padding:0 6px; cursor:pointer; font-size:11px; font-weight:700; font-family:inherit; display:flex; align-items:center; justify-content:center; border-radius:6px; }
      .pdf-seg-btn:hover { color:var(--text); }
      .pdf-seg-btn.active { background:rgba(91,206,250,0.2); color:var(--text); }
      @media (min-width: 821px) {
        #pdf-text-sidebar.collapsed { width:0 !important; padding:0 !important; border-left:none !important; overflow:hidden; visibility:hidden; }
        #pdf-text-sidebar-resize.collapsed { position:absolute; right:0; top:50%; transform:translateY(-50%); width:20px; height:76px; border-radius:10px 0 0 10px; background:var(--surface2); border:1px solid var(--border); border-right:none; cursor:pointer; z-index:5; display:flex; align-items:center; justify-content:center; box-shadow:-2px 0 10px rgba(0,0,0,0.35); }
        #pdf-text-sidebar-resize.collapsed::after, #pdf-text-sidebar-resize.collapsed:hover::after { content:'‹'; position:static; width:auto; background:none; color:var(--muted); font-size:20px; font-weight:700; line-height:1; border-radius:0; }
        #pdf-text-sidebar-resize.collapsed:hover::after { color:var(--text); }
      }
      #pdf-text-sidebar-resize.will-collapse::after { background:rgba(244,114,182,0.75) !important; }
      #pdf-text-sidebar-resize:focus-visible { outline:2px solid rgba(91,206,250,0.7); outline-offset:-2px; }
      .pdf-link-flash { position:absolute; left:4%; right:4%; height:26px; margin-top:-13px; border-radius:6px; background:rgba(91,206,250,0.28); box-shadow:0 0 0 2px rgba(91,206,250,0.85); pointer-events:none; z-index:1; animation:pdf-link-flash 1.6s ease-out forwards; }
      @keyframes pdf-link-flash { 0% { opacity:0; } 12% { opacity:1; } 100% { opacity:0; } }
      @media (prefers-reduced-motion: reduce) { .pdf-link-flash { animation:none; opacity:1; } }
      #pdf-link-back { position:absolute; left:16px; bottom:16px; z-index:6; display:flex; align-items:center; gap:6px; padding:8px 14px; border-radius:999px; background:var(--surface2); color:var(--text); border:1px solid var(--border); box-shadow:0 4px 18px rgba(0,0,0,0.45); font-family:inherit; font-size:12px; font-weight:700; cursor:pointer; }
      #pdf-link-back[hidden] { display:none; }
      #pdf-link-back:hover { border-color:rgba(91,206,250,0.6); }
      .pdf-load-more { text-align:center; padding:16px 0; }
      .pdf-load-more-btn { padding:8px 24px; border-radius:8px; background:rgba(255,255,255,0.12); border:1px solid rgba(255,255,255,0.2); color:#fff; cursor:pointer; font-size:12px; font-weight:700; font-family:inherit; }
      #pdf-text-sidebar { flex-shrink:0; overflow-y:auto; overflow-x:hidden; border-left:1px solid var(--border); background:var(--surface2); padding:0 20px 24px; font-size:13.5px; line-height:1.7; color:var(--text); user-select:text; caret-color:transparent; }
      .pdf-text-sidebar-header { position:sticky; top:0; background:var(--surface2); padding:16px 0 10px; font-size:10px; font-weight:800; text-transform:uppercase; letter-spacing:0.05em; color:var(--muted); }
      .pdf-text-page-label { font-size:10px; font-weight:800; color:var(--muted); text-transform:uppercase; letter-spacing:0.05em; margin:16px 0 6px; user-select:none; }
      .pdf-text-page-content { white-space:pre-wrap; }
      #pdf-text-sidebar ::selection { background:rgba(91,206,250,0.35); }
      #pdf-text-sidebar-resize { width:6px; flex-shrink:0; cursor:col-resize; background:transparent; position:relative; }
      #pdf-text-sidebar-resize::after { content:''; position:absolute; top:0; bottom:0; left:2px; width:2px; border-radius:1px; background:transparent; }
      #pdf-text-sidebar-resize:hover::after, #pdf-text-sidebar-resize.dragging::after { background:rgba(91,206,250,0.5); }
    `;
    document.head.appendChild(style);
  }

  if (IS_PDF) {
    pdfLoadingEl = el('div', { style: 'text-align:center;padding:40px;color:#ccc;font-size:14px' }, '⏳ Loading PDF…');
    textBody.appendChild(pdfLoadingEl);

    (async () => {
      await ensurePdfJs();
      // PDF data may be stored inline (legacy) or in chunks
      let dataUrl = source.pdfDataUrl;
      if (!dataUrl && source.hasPdf) {
        dataUrl = await blobStore.getChunks('pdf', source.id);
      }
      if (!dataUrl) { textBody.appendChild(el('div',{style:'color:#f87171;padding:24px;text-align:center'},'⚠ PDF data not found. Re-import the file to view it visually.')); return; }
      const data = atob(dataUrl.split(',')[1]);
      const buf = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) buf[i] = data.charCodeAt(i);
      // isEvalSupported:false — CVE-2024-4367 mitigation (see the matching
      // comment at the text-extraction getDocument call above): the vendored
      // 3.11 legacy pdf.js has no upstream eval-removal patch, so eval must
      // stay disabled or a crafted PDF executes JS in this origin.
      pdfDoc = await window.pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
      if (pdfStoredOffsets && pdfStoredOffsets.length !== pdfDoc.numPages + 1) pdfStoredOffsets = null;   // PDF no longer matches the stored map
      try { pdfPage1W = (await pdfDoc.getPage(1)).getViewport({ scale: 1 }).width; } catch (e) { pdfPage1W = 0; }
      pdfLaidOutSpread = pdfSpreadOn();
      await loadMorePdfPages();
      setupPdfScrollSync();
      textBody.addEventListener('scroll', maybeAutoLoadPdfPages, { passive: true });
      maybeAutoLoadPdfPages();
      if (typeof ResizeObserver !== 'undefined') {
        let lastW = textBody.clientWidth, t = null;
        pdfBodyRO = new ResizeObserver(() => {
          const w = textBody.clientWidth;
          if (Math.abs(w - lastW) < 2) return;
          lastW = w;
          clearTimeout(t);
          t = setTimeout(() => {
            if (!pdfDoc) return;
            if (pdfSpreadOn() !== pdfLaidOutSpread) relayoutPdf();                 // crossed the mobile breakpoint
            else if (pdfSpreadOn()) {                                              // the spread is sized to the pane
              applyInstantPdfZoomCss();
              clearTimeout(pdfZoomRerenderTimer);
              pdfZoomRerenderTimer = setTimeout(rerenderPdfPagesAtCurrentZoom, 220);
              maybeAutoLoadPdfPages();
            }
          }, 120);
        });
        pdfBodyRO.observe(textBody);
      }
    })();

    // Ctrl/Cmd + scroll wheel zoom, like every other PDF/image viewer
    textBody.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setPdfZoom(pdfZoom + (e.deltaY < 0 ? PDF_ZOOM_STEP : -PDF_ZOOM_STEP));
    }, { passive: false });
  } else {
    // HTML chapter renderer (EPUB/MOBI with images) or plain text fallback
    const LAZY_CHUNK = 10000;
    let lazyOffset = 0;

    const PROSE_STYLE = 'max-width:720px;margin:0 auto;padding:32px 20px;line-height:1.85;font-size:14px;color:var(--text);font-family:\'Georgia\',serif;box-sizing:border-box;width:100%;';

    function renderPlainText(content) {
      textBody.innerHTML = '';
      lazyOffset = 0;
      textBody._fullContent = content;
      textBody._plainWrapper = el('div', { style: PROSE_STYLE + 'white-space:pre-wrap;' });
      textBody.appendChild(textBody._plainWrapper);
      appendTextChunk();
    }

    function appendTextChunk() {
      const content = textBody._fullContent || '';
      const wrapper = textBody._plainWrapper;
      const prev = wrapper.querySelector('.lazy-load-more');
      if (prev) prev.remove();
      const chunkStart = lazyOffset;
      const chunk = content.slice(lazyOffset, lazyOffset + LAZY_CHUNK);
      const textNode = document.createTextNode(chunk);
      wrapper.appendChild(textNode);
      const chapOffset = activeChapterId ? ((source.chapters || []).find(c => c.id === activeChapterId)?.start || 0) : 0;
      wrapAnnotationsInTextNode(textNode, chapOffset + chunkStart);
      lazyOffset += chunk.length;
      if (lazyOffset < content.length) {
        const remaining = content.length - lazyOffset;
        const loadMore = el('div', { class: 'lazy-load-more', style: 'margin:16px 0;text-align:center' },
          el('button', {
            style: 'padding:8px 20px;border-radius:8px;background:rgba(255,255,255,0.07);border:1px solid var(--border);color:var(--text);cursor:pointer;font-size:12px',
            onclick: () => appendTextChunk()
          }, `Load more (${nOf(remaining,'char')} remaining)`)
        );
        wrapper.appendChild(loadMore);
      }
    }

    // Render a single spine part into a div and append/prepend to wrapper.
    function buildPartDiv(part) {
      const partDiv = document.createElement('div');
      partDiv.style.cssText = 'margin-bottom:2em;';
      partDiv.dataset.partId = part.id;
      const parsed = new DOMParser().parseFromString(part.html || '', 'text/html');
      scSanitizeBookDom(parsed);
      // Stash data: src values before innerHTML — CSP blocks data: URLs during re-parse
      const imgSrcs = [];
      parsed.querySelectorAll('img').forEach((img, i) => {
        imgSrcs.push(img.getAttribute('src') || '');
        img.setAttribute('data-src-idx', i);
        img.removeAttribute('src');
        img.style.maxWidth = '100%'; img.style.height = 'auto';
        img.style.display = 'block'; img.style.margin = '1em auto';
        img.style.borderRadius = '4px';
      });
      parsed.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => {
        h.style.color = 'var(--text)';
        h.style.fontFamily = "\'Georgia\',serif";
        h.style.marginTop = '1.5em';
      });
      partDiv.innerHTML = (parsed.body || parsed.documentElement).innerHTML;
      // Reattach src via JS so CSP allows data: URLs
      partDiv.querySelectorAll('img[data-src-idx]').forEach(img => {
        const idx = parseInt(img.getAttribute('data-src-idx'), 10);
        img.removeAttribute('data-src-idx');
        if (imgSrcs[idx]) img.src = imgSrcs[idx];
      });
      highlightAnnotationsInPart(partDiv, part);
      return partDiv;
    }


    function renderHtmlChapter(chapId) {
      if (DEBUG) {
        console.group('[SCIMA] renderHtmlChapter');
        console.log('chapId:', chapId);
        console.log('_htmlChapters count:', (_htmlChapters||[]).length);
        console.log('_htmlPartOffsets:', _htmlPartOffsets ? (Object.keys(_htmlPartOffsets).length + ' entries') : 'NULL');
        console.log('_htmlPartOffsets sample:', Object.entries(_htmlPartOffsets||{}).slice(0,3));
        console.log('source.chapters sample:', (source.chapters||[]).slice(0,3).map(c=>({id:c.id,title:c.title,start:c.start})));
      }

      textBody.innerHTML = '';
      if (textBody._lazyObserver) { textBody._lazyObserver.disconnect(); textBody._lazyObserver = null; }

      const parts = _htmlChapters || [];
      if (!parts.length) { if (DEBUG) { console.warn('No parts!'); console.groupEnd(); } return; }

      const wrapper = document.createElement('div');
      wrapper.style.cssText = PROSE_STYLE;
      textBody.appendChild(wrapper);

      let startIdx = 0;
      if (chapId) {
        const ch = (source.chapters || []).find(c => c.id === chapId);
        if (DEBUG) console.log('Matched chapter:', ch);
        if (ch) {
          if (ch.partId) {
            // New imports: exact spine part id stored at import time
            const idx = parts.findIndex(p => p.id === ch.partId);
            if (DEBUG) console.log('partId lookup:', ch.partId, '->', idx);
            if (idx >= 0) startIdx = idx;
          } else if (_htmlPartOffsets) {
            // Fallback for existing imports
            let best = -1;
            for (let i = 0; i < parts.length; i++) {
              const s = _htmlPartOffsets[parts[i].id];
              if (s != null && s <= ch.start) best = i;
            }
            if (DEBUG) console.log('offset fallback best:', best);
            if (best >= 0) startIdx = best;
          }
        }
      }
      if (DEBUG) console.log('startIdx:', startIdx, 'parts[startIdx].id:', parts[startIdx]?.id);


      const BATCH = 5;
      let renderedMin = startIdx;
      let renderedMax = Math.min(parts.length - 1, startIdx + BATCH - 1);
      for (let i = renderedMin; i <= renderedMax; i++) {
        if (parts[i].html) wrapper.appendChild(buildPartDiv(parts[i]));
      }
      textBody.scrollTop = 0;
      if (DEBUG) console.groupEnd();

      if (parts.length <= BATCH) return;

      const topSentinel = el('div', {style: 'height:1px'});
      const botSentinel = el('div', {style: 'height:1px'});
      wrapper.prepend(topSentinel);
      wrapper.appendChild(botSentinel);

      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target === botSentinel && renderedMax < parts.length - 1) {
            const next = Math.min(renderedMax + BATCH, parts.length - 1);
            for (let i = renderedMax + 1; i <= next; i++) {
              if (parts[i].html) wrapper.insertBefore(buildPartDiv(parts[i]), botSentinel);
            }
            renderedMax = next;
            if (renderedMax >= parts.length - 1) observer.unobserve(botSentinel);
          }
          if (entry.target === topSentinel && renderedMin > 0) {
            const prev = Math.max(renderedMin - BATCH, 0);
            const scrollBefore = textBody.scrollHeight;
            for (let i = renderedMin - 1; i >= prev; i--) {
              if (parts[i].html) wrapper.insertBefore(buildPartDiv(parts[i]), wrapper.children[1]);
            }
            textBody.scrollTop += textBody.scrollHeight - scrollBefore;
            renderedMin = prev;
            if (renderedMin <= 0) observer.unobserve(topSentinel);
          }
        }
      }, { root: textBody, rootMargin: '200px' });

      observer.observe(topSentinel);
      observer.observe(botSentinel);
      textBody._lazyObserver = observer;
    }



    renderText = function renderText() {
      if (_htmlChapters) {
        renderHtmlChapter(activeChapterId);
      } else {
        // Plain text fallback while html loads (or if no html stored)
        let content = source.content;
        if (activeChapterId) {
          const ch = (source.chapters || []).find(c => c.id === activeChapterId);
          if (ch) content = source.content.slice(ch.start, ch.end);
        }
        renderPlainText(content);
      }
    };

    // Kick off initial render immediately with plain text, then upgrade to HTML if available
    renderText();
    if (source.hasHtml) {
      loadHtmlChapters(source.id).then(hc => {
        if (!hc) showToast('⚠ Images couldn\'t be loaded — please re-import this book to restore them', 6000);
        if (hc?.length) {
          _htmlChapters = hc;
          // Build offset lookup from stored p.start values (new imports).
          // Fallback for existing imports: find each part's text in source.content
          // by searching for a unique prefix, avoiding the drift from re-extracting HTML.
          _htmlPartOffsets = {};
          const hasStoredOffsets = hc.some(p => p.start != null);
          if (hasStoredOffsets) {
            for (const p of hc) {
              if (p.start != null) _htmlPartOffsets[p.id] = p.start;
            }
          } else {
            // Fallback: locate each part by searching for its plain-text prefix in source.content.
            let searchFrom = 0;
            for (const p of hc) {
              const pt = htmlToPlainText(p.html || '').trim();
              if (!pt) { _htmlPartOffsets[p.id] = searchFrom; continue; }
              const prefix = pt.slice(0, 40);
              const idx = source.content.indexOf(prefix, searchFrom);
              if (idx >= 0) { _htmlPartOffsets[p.id] = idx; searchFrom = idx; }
              else { _htmlPartOffsets[p.id] = searchFrom; }
            }
          }
          renderText(); // re-render with images
          if (!IS_PDF) restoreReadPosition();
        }
      });
    }
  }

  const bodyRow=el('div',{style:'flex:1;display:flex;overflow:hidden;position:relative'});
  if(!IS_PDF && chapterSidebar) bodyRow.appendChild(chapterSidebar);
  bodyRow.appendChild(textBody);
  if(pdfSidebarResizeHandle) bodyRow.appendChild(pdfSidebarResizeHandle);
  if(pdfTextSidebar) bodyRow.appendChild(pdfTextSidebar);
  if(pdfBackBtn) bodyRow.appendChild(pdfBackBtn);
  bodyRow.appendChild(bmPanel);

  overlay.append(header, bodyRow);
  document.body.appendChild(overlay);

  // Restore read position after layout is painted
  if(!IS_PDF) restoreReadPosition();

  // Re-anchor scroll position when textBody width changes (window resize, sidebar toggle).
  // Snapshot the current char position before reflow, restore it after.
  {
    let _resizeCharPos = null;
    let _resizeRaf = null;
    const _resizeObserver = new ResizeObserver(() => {
      if (_resizeCharPos === null) {
        const ratio = getScrollRatio();
        _resizeCharPos = Math.floor((source.content || '').length * ratio);
      }
      cancelAnimationFrame(_resizeRaf);
      _resizeRaf = requestAnimationFrame(() => {
        if (_resizeCharPos !== null) { scrollToChar(_resizeCharPos); _resizeCharPos = null; }
      });
    });
    _resizeObserver.observe(textBody);
    overlay.addEventListener('remove', () => _resizeObserver.disconnect(), {once:true});
  }

  let currentSel={start:0,end:0,text:''};
  let currentSelRange=null; // clone of the Range behind currentSel, used to reposition the toolbar on scroll
  function getCharOffsetInTextBody(node,offset){
    const walker=document.createTreeWalker(textBody,NodeFilter.SHOW_TEXT);
    let total=0;
    while(walker.nextNode()){
      if(walker.currentNode===node) return total+offset;
      total+=walker.currentNode.textContent.length;
    }
    return total+offset;
  }
  // For PDF sources: selection happens inside the sidebar's per-page `.pdf-text-page-content`
  // blocks, whose text was built with the exact same join logic used to populate
  // source.content on import — so a plain in-page tree-walker offset, plus that page's
  // known starting offset, gives an exact character position (no fuzzy string search needed).
  function getCharOffsetInPdfSidebar(node,offset){
    const pageContentEl = node.nodeType===Node.ELEMENT_NODE
      ? node.closest('.pdf-text-page-content')
      : node.parentElement?.closest('.pdf-text-page-content');
    const pageEl = pageContentEl?.closest('.pdf-text-page');
    if(!pageContentEl || !pageEl) return 0;
    const pageNum = parseInt(pageEl.dataset.page,10);
    const base = pdfPageOffsets[pageNum]||0;
    const walker=document.createTreeWalker(pageContentEl,NodeFilter.SHOW_TEXT);
    let total=0;
    while(walker.nextNode()){
      if(walker.currentNode===node) return base+total+offset;
      total+=walker.currentNode.textContent.length;
    }
    return base+total+offset;
  }

  // Selecting text fires `selectionchange` continuously while the mouse is still
  // dragging — repositioning the toolbar on every one of those events is what
  // caused it to flicker/jump. So `selectionchange` is only used to hide the
  // toolbar reactively (the instant the selection collapses, e.g. a stray click),
  // while showing/positioning it is deferred to the *end* of the selection gesture
  // (mouseup, or keyup for Shift+Arrow selection), via requestAnimationFrame so the
  // browser has committed the final selection rect first.
  let posRAF=null;
  function onSelChange(){
    if(!document.body.contains(overlay)){
      document.removeEventListener('selectionchange',onSelChange);
      if(document.body.contains(selectionToolbar)) selectionToolbar.remove();
      return;
    }
    const sel=window.getSelection();
    if(!sel?.toString().trim()||sel.rangeCount===0||!selectionRoot.contains(sel.anchorNode)){
      selectionToolbar.style.display='none';
      currentSelRange=null;
    }
  }
  function onSelFinalize(){
    if(editMode){ selectionToolbar.style.display='none'; return; }
    if(posRAF) cancelAnimationFrame(posRAF);
    posRAF=requestAnimationFrame(()=>{
      const sel=window.getSelection();
      const txt=sel?.toString().trim();
      if(!txt||sel.rangeCount===0||!selectionRoot.contains(sel.anchorNode)){
        selectionToolbar.style.display='none'; return;
      }
      const range=sel.getRangeAt(0);
      let start, end;
      if(IS_PDF){
        start=getCharOffsetInPdfSidebar(range.startContainer,range.startOffset);
        end=getCharOffsetInPdfSidebar(range.endContainer,range.endOffset);
      } else {
        start=getCharOffsetInTextBody(range.startContainer,range.startOffset);
        const chapOffset=activeChapterId ? ((source.chapters||[]).find(c=>c.id===activeChapterId)?.start||0) : 0;
        start+=chapOffset; end=start+txt.length;
      }
      currentSel={start, end, text:txt};
      currentSelRange=range.cloneRange();
      selInfo.textContent=`"${txt.slice(0,42)}${txt.length>42?'…':''}"`; 
      if(/\p{Script=Han}/u.test(txt) && state.settings.showPinyin!==false){
        fetchPinyin(txt).then(py=>{ if(py) selInfo.textContent+=`  · ${py}`; }).catch(()=>{});
      }
      selectionToolbar.style.display='flex';
      positionSelectionToolbar(range);
    });
  }
  // Positions the toolbar above the given range's on-screen rect. Called on initial
  // selection and again on scroll (with the cloned range) so the toolbar tracks the
  // selected text instead of staying pinned to where the selection started.
  function positionSelectionToolbar(range){
    const rect=range.getBoundingClientRect();
    selectionToolbar.style.left=Math.max(8,Math.min(window.innerWidth-256,rect.left+rect.width/2-120))+'px';
    selectionToolbar.style.top=Math.max(8,rect.top-116)+'px';
  }
  let scrollRAF=null;
  function onSelectionScroll(){
    if(selectionToolbar.style.display==='none'||!currentSelRange) return;
    if(scrollRAF) cancelAnimationFrame(scrollRAF);
    scrollRAF=requestAnimationFrame(()=>positionSelectionToolbar(currentSelRange));
  }
  // Touch devices never fire the mouseup that finalizes a selection: the
  // native long-press + drag handles only fire selectionchange. Debounce a
  // finalize ~280 ms after the selection settles so the toolbar appears for
  // finger-selected text too (coarse pointers only — desktop keeps its exact
  // mouseup/keyup behaviour).
  let _selTouchTimer=null;
  function onSelTouchChange(){
    if(!document.body.contains(overlay)){
      document.removeEventListener('selectionchange',onSelTouchChange);
      return;
    }
    clearTimeout(_selTouchTimer);
    _selTouchTimer=setTimeout(onSelFinalize,280);
  }
  const _coarsePointer = typeof matchMedia==='function' && matchMedia('(pointer: coarse)').matches;
  if (_coarsePointer) document.addEventListener('selectionchange',onSelTouchChange);
  document.addEventListener('selectionchange',onSelChange);
  selectionRoot.addEventListener('mouseup',onSelFinalize);
  selectionRoot.addEventListener('keyup',onSelFinalize);
  textBody.addEventListener('scroll',onSelectionScroll);
  if(pdfTextSidebar) pdfTextSidebar.addEventListener('scroll',onSelectionScroll);

  createCardBtn.addEventListener('click',()=>{
    if(!currentSel.text){ showToast('Select some text first'); return; }
    if(!state.decks.length){ showToast('Create a deck first', 4000, {label:'+ Create Deck', onClick:()=>openCreateDeckModal()}); return; }
    const citation={sourceId:source.id, charStart:currentSel.start, charEnd:currentSel.end, chapterId:null};
    const ch=(source.chapters||[]).find(c=>currentSel.start>=c.start&&currentSel.end<=c.end);
    if(ch) citation.chapterId=ch.id;
    openCreateCardFromReaderModal(currentSel.text, citation, citPlacement);
  });

  defineBtn.addEventListener('click',()=>{
    if(!currentSel.text){ showToast('Select some text first'); return; }
    if(!state.decks.length){ showToast('Create a deck first', 4000, {label:'+ Create Deck', onClick:()=>openCreateDeckModal()}); return; }
    const citation={sourceId:source.id, charStart:currentSel.start, charEnd:currentSel.end, chapterId:null};
    const ch=(source.chapters||[]).find(c=>currentSel.start>=c.start&&currentSel.end<=c.end);
    if(ch) citation.chapterId=ch.id;
    openDefineFromReaderModal(currentSel.text, citation);
  });

  highlightBtn.addEventListener('click',()=>{
    if(!currentSel.text){ showToast('Select some text first'); return; }
    const bm={id:uid('bm'), charStart:currentSel.start, charEnd:currentSel.end, text:currentSel.text,
      name:'', color:ANNOT_DEFAULT_COLOR, note:'', createdAt:Date.now()};
    source.bookmarks.push(bm);
    scheduleSave();
    selectionToolbar.style.display='none';
    window.getSelection()?.removeAllRanges();
    renderText();
    if(bmPanelOpen) renderBmPanel();
    showToast('Highlighted 🖍 — hover it to add a note');
  });
}

function openDefineFromReaderModal(term, citation) {
  openModal(scLbl('search','Define & Add'), body => {
    const termEl=el('div',{style:'font-size:16px;font-weight:700;padding:8px 0;color:var(--blue)'},term);
    const resultEl=el('div',{style:'font-size:13px;color:var(--muted);line-height:1.6;min-height:48px'},'Loading definition…');
    const deckSel=el('select',{style:'width:100%;padding:8px 12px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid var(--border);color:var(--text);font-size:13px;font-family:inherit;outline:none;margin:10px 0'});
    state.decks.forEach(d=>deckSel.appendChild(el('option',{value:d.id,class:'u-bg'},d.name)));
    const saveBtn=btn('Save as Card','primary',{full:true});
    saveBtn.style.display='none';
    body.append(termEl, resultEl, deckSel, saveBtn);

    let cardBack='', cardHint='';
    const opts={showPinyin:state.settings.showPinyin!==false, singleWordDefinition:state.settings.singleWordDefinition!==false};
    defineTerm(term, state.settings.defineLang||'en', opts).then(({kind,back,hint,pinyin})=>{
      cardBack=back; cardHint=hint;
      if(kind==='pinyin'){
        resultEl.replaceChildren(el('div',{style:'font-size:15px;font-weight:700;color:var(--blue);margin-bottom:6px'},pinyin?scLbl('translate',pinyin):''),el('div',{},back));
      } else if(kind==='translation'){
        resultEl.replaceChildren(el('div',{style:'font-size:11px;color:var(--blue);margin-bottom:4px'},scLbl('globe',hint)),el('div',{},back));
      } else {
        resultEl.replaceChildren(hint?el('em',{},hint):null,el('div',{},back));
      }
      saveBtn.style.display='block';
      saveBtn.onclick=()=>{
        const deck=state.decks.find(d=>d.id===deckSel.value); if(!deck)return;
        deck.cards.push({id:uid('c'),front:`Define: ${term}`,back:cardBack,hint:cardHint,tags:['definition','vocabulary'],created:Date.now(),citation});
        scheduleSave(); closeModal(); showToast('Definition saved 📖');
      };
    }).catch(()=>{ resultEl.textContent='Could not fetch definition.'; });
  });
}

function openCreateCardFromReaderModal(selectedText, citation, placement) {
  // placement: 'front' | 'back' | 'none'
  openModal('Create Flashcard', body => {
    const deckSel=el('select',{style:'width:100%;padding:8px 12px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid var(--border);color:var(--text);font-size:13px;font-family:inherit;outline:none;margin-bottom:10px'});
    state.decks.forEach(d=>deckSel.appendChild(el('option',{value:d.id,class:'u-bg'},d.name)));

    const citBadge=el('div',{style:'font-size:11px;color:var(--blue);background:rgba(var(--blue-rgb),0.1);border:1px solid rgba(var(--blue-rgb),0.2);border-radius:6px;padding:4px 10px;display:inline-block;margin-bottom:10px'},
      scLbl('paperclip', `Linked to "${state.sources.find(s=>s.id===citation.sourceId)?.name||'source'}"`));

    const frontField=createField('Front','text','',true);
    const frontTA=frontField.querySelector('textarea'); frontTA.rows=4;
    const backField=createField('Back','text','',true);
    const backTA=backField.querySelector('textarea'); backTA.rows=3;

    if(placement==='front')      { frontTA.value=selectedText; setTimeout(()=>backTA.focus(),60); }
    else if(placement==='back')  { backTA.value=selectedText;  setTimeout(()=>frontTA.focus(),60); }
    // 'none': both blank, user writes freely

    body.append(deckSel, citBadge, frontField, backField,
      btn('Add Card','primary',{full:true,onclick:()=>{
        const deck=state.decks.find(d=>d.id===deckSel.value); if(!deck) return;
        const f=frontTA.value.trim(), b=backTA.value.trim();
        if(!f){ showToast('Front is required'); return; }
        deck.cards.push({id:uid('c'),front:f,back:b,hint:'',tags:[],created:Date.now(),citation});
        scheduleSave(); closeModal(); showToast('Card added! 🃏');
      }})
    );
  });
}

function openChaptersModal(sourceId) {
  const source=state.sources.find(s=>s.id===sourceId); if(!source)return;
  openModal(`Chapters: ${source.name}`, body => {
    const listEl=el('div',{});
    function renderChapters(){
      listEl.innerHTML='';
      if(!source.chapters?.length){ listEl.appendChild(el('div',{style:'color:var(--muted);font-size:12px;padding:12px 0;text-align:center'},'No chapters yet — use the form below to add one.')); return; }
      source.chapters.forEach(ch=>{
        listEl.appendChild(el('div',{class:'chapter-item'},
          el('span',{style:'flex:1;font-size:12px;font-weight:600'},ch.title),
          el('span',{style:'font-size:10px;color:var(--muted);margin-right:8px'},`${ch.start}–${ch.end}`),
          btn('×','danger',{small:true,onclick:()=>{ source.chapters=source.chapters.filter(c=>c.id!==ch.id); scheduleSave(); renderChapters(); }})
        ));
      });
    }
    renderChapters();

    const addSection=el('div',{style:'border-top:1px solid var(--border);padding-top:14px;margin-top:10px'},
      el('div',{style:'font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:10px'},'Add Chapter')
    );
    const chTitle=createField('Chapter Title','text','e.g. Chapter 1 — The River');
    const chStart=createField('Start character position','number','0');
    const chEnd=createField('End character position','number',String(source.content.length));

    addSection.append(chTitle,
      el('div',{style:'display:grid;grid-template-columns:1fr 1fr;gap:8px'},chStart,chEnd),
      btn('Auto-detect from title','ghost',{onclick:()=>{
        const t=chTitle.querySelector('input').value.trim(); if(!t)return;
        const idx=source.content.indexOf(t);
        if(idx!==-1){ chStart.querySelector('input').value=idx; showToast(`Found "${t}" at position ${idx}`); }
        else showToast('Title not found in source text');
      }}),
      btn('Add Chapter','primary',{full:true,onclick:()=>{
        const title=chTitle.querySelector('input').value.trim(); if(!title)return;
        const start=parseInt(chStart.querySelector('input').value)||0;
        const end=parseInt(chEnd.querySelector('input').value)||source.content.length;
        source.chapters=source.chapters||[];
        source.chapters.push({id:uid('ch'),title,start,end});
        source.chapters.sort((a,b)=>a.start-b.start);
        scheduleSave(); chTitle.querySelector('input').value=''; renderChapters();
      }})
    );
    body.append(listEl,addSection);
  });
}
