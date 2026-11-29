'use strict';
/* pdf-text.js — page-text reconstruction for the library's PDF import/reader,
   with best-effort LaTeX recovery.

   Why: pdf.js hands back one item per positioned run of glyphs. Typeset maths
   is a pile of tiny runs at different baselines (numerators, denominators,
   super/subscripts, limits), and joining them with ' ' in stream order
   produces word salad:  "E m = M c 2 − L M = c 2 − L M , (1)".  The positions
   and sizes are all still in the items, though, and the horizontal rules
   (fraction bars, radical overbars) are in the operator list, so most of the
   structure can be rebuilt:

     E m = M c 2 − L M …   →   $$\frac{E}{m} = \frac{M c^{2} - L}{M} = … $$ (1)

   Pure logic (no DOM, no pdf.js import): scPdfPageText() takes plain data and
   is Node-testable, like adaptive-core.js. scPdfCollectPage() is the one
   pdf.js-facing helper. Honest limits: it only recovers what the PDF encodes
   as real Unicode text + vector rules. Fonts without a ToUnicode map (older
   TeX output), glyphs drawn as vector paths, matrices/arrays, and multi-line
   constructs are left as the plain reflowed text.

   OFFSET CONTRACT: the string returned for a page is what lands in
   source.content on import (pages concatenated). The reader slices pages back
   out of source.content with stored offsets (source.pdfPageOffsets), so this
   function never needs to be re-run, or be deterministic, at read time.
   Sources imported before this existed (no pdfTextVer) keep the legacy join. */

const SC_PDF_TEXT_VER = 2;

// ── symbol table: Unicode (as pdf.js decodes TeX fonts) → LaTeX ──────────────
const SC_TEX_SYMBOLS = {
  'α':'\\alpha','β':'\\beta','γ':'\\gamma','δ':'\\delta','ε':'\\varepsilon','ϵ':'\\epsilon','ζ':'\\zeta','η':'\\eta',
  'θ':'\\theta','ϑ':'\\vartheta','ι':'\\iota','κ':'\\kappa','λ':'\\lambda','μ':'\\mu','ν':'\\nu','ξ':'\\xi','π':'\\pi',
  'ϖ':'\\varpi','ρ':'\\rho','ϱ':'\\varrho','σ':'\\sigma','ς':'\\varsigma','τ':'\\tau','υ':'\\upsilon','φ':'\\varphi',
  'ϕ':'\\phi','χ':'\\chi','ψ':'\\psi','ω':'\\omega',
  'Γ':'\\Gamma','Δ':'\\Delta','∆':'\\Delta','Θ':'\\Theta','Λ':'\\Lambda','Ξ':'\\Xi','Π':'\\Pi','Σ':'\\Sigma','Υ':'\\Upsilon',
  'Φ':'\\Phi','Ψ':'\\Psi','Ω':'\\Omega',
  '−':'-','–':'-','×':'\\times','·':'\\cdot','⋅':'\\cdot','∗':'*','÷':'\\div','±':'\\pm','∓':'\\mp','∘':'\\circ',
  '≤':'\\leq','≥':'\\geq','≪':'\\ll','≫':'\\gg','≠':'\\neq','≈':'\\approx','≃':'\\simeq','≅':'\\cong','∼':'\\sim','∝':'\\propto',
  '≡':'\\equiv','→':'\\to','←':'\\leftarrow','↔':'\\leftrightarrow','⇒':'\\Rightarrow','⇐':'\\Leftarrow','⇔':'\\Leftrightarrow',
  '↦':'\\mapsto','∞':'\\infty','∂':'\\partial','∇':'\\nabla','∑':'\\sum','∏':'\\prod','∫':'\\int','∮':'\\oint',
  '√':'\\surd','∈':'\\in','∉':'\\notin','⊂':'\\subset','⊆':'\\subseteq','⊃':'\\supset','⊇':'\\supseteq','∪':'\\cup','∩':'\\cap',
  '∀':'\\forall','∃':'\\exists','∅':'\\emptyset','¬':'\\neg','∧':'\\wedge','∨':'\\vee','⊕':'\\oplus','⊗':'\\otimes',
  '⟨':'\\langle','⟩':'\\rangle','ℓ':'\\ell','ℏ':'\\hbar','′':"'",'″':"''",'†':'\\dagger','‡':'\\ddagger','…':'\\ldots','⋯':'\\cdots',
  '∥':'\\parallel','⊥':'\\perp','∠':'\\angle','°':'^{\\circ}','ℝ':'\\mathbb{R}','ℕ':'\\mathbb{N}','ℤ':'\\mathbb{Z}','ℚ':'\\mathbb{Q}','ℂ':'\\mathbb{C}',
  '{':'\\{','}':'\\}','%':'\\%','#':'\\#','&':'\\&','$':'\\$','_':'\\_','~':'\\sim','\\':'\\backslash','^':'\\^{}',
  '⌊':'\\lfloor','⌋':'\\rfloor','⌈':'\\lceil','⌉':'\\rceil'
};
// CMEX (TeX's extension font) has no Unicode map: its big operators come out as plain ASCII letters.
const SC_CMEX_OPS = { P:'\\sum', X:'\\sum', Q:'\\prod', Y:'\\prod', R:'\\int', Z:'\\int', I:'\\oint', H:'\\oint',
                      S:'\\bigcup', '[':'\\bigcup', T:'\\bigcap', '\\':'\\bigcap' };
// CMEX big delimiters (the \left( \right) family) and radicals, by glyph code.
const SC_CMEX_DELIMS = { '\x10':'(', '\x12':'(', '\x20':'(', '\x30':'(', '\x11':')', '\x13':')', '\x21':')', '\x31':')',
                         '\x14':'[', '\x22':'[', '\x32':'[', '\x15':']', '\x23':']', '\x33':']',
                         '\x1a':'\\{', '\x28':'\\{', '\x38':'\\{', '\x1b':'\\}', '\x29':'\\}', '\x39':'\\}' };
const SC_BIGOP_CHARS = new Set(['∑','∏','∫','∮','⋃','⋂']);
const SC_TEX_FUNCS = new Set(['sin','cos','tan','cot','sec','csc','sinh','cosh','tanh','log','ln','exp','lim','max','min',
                              'sup','inf','det','dim','ker','arg','gcd','deg','Pr']);
// Short ordinary words that must not be swallowed by the "1–2 letter token is a variable" rule
// (only consulted when the font gives no better evidence).
const SC_STOPWORDS = new Set(['a','i','an','as','at','be','by','do','go','he','if','in','is','it','me','my','no','of','on','or',
                              'so','to','up','us','we','am','A','I','An','As','At','Be','By','If','In','Is','It','No','Of','On',
                              'Or','So','To','We','Up','Us','He','Me','My']);
// Characters that on their own mark a word as maths. ASCII operators only count as a whole word.
const SC_MATH_CHAR_RE = /[\ud835][\udc00-\udfff]|[\u210e\u2102\u2115\u211a\u211d\u2124]|[\u0370-\u03ff\u2190-\u22ff\u2a00-\u2aff\u2200-\u22ff\u2032\u2033\u2113\u210f\u2111\u211c\u2118\u2145-\u2149\u27e8\u27e9\u2308-\u230b\u2206\u00b1\u00d7\u00f7\u22c5\u00b7\u2212]/;
const SC_BRIDGE_RE = /^[0-9.,;:()\[\]|/*!'=+<>\-−]+$/;     // digits & punctuation: maths only between maths
const SC_EQNUM_RE = /^\(\d+(?:\.\d+)*[a-z]?\)$/;

// Unicode "Mathematical Alphanumeric Symbols" (U+1D400–1D7FF) → TeX. OpenType-math engines (XeTeX/LuaTeX,
// Word, STIX) emit every math italic/bold letter as one of these instead of an ASCII letter.
const SC_MA_GREEK = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ';   // 58 per style block
function scMathAlnum(ch) {
  const cp = ch.codePointAt(0);
  if (cp === 0x210e) return 'h';
  const L = (base, n) => String.fromCharCode(base + n);
  const lat = (start, wrap) => {                           // 26 caps then 26 smalls
    const k = cp - start; const c = k < 26 ? L(65, k) : L(97, k - 26);
    return wrap ? `\\${wrap}{${c}}` : c;
  };
  if (cp >= 0x1d400 && cp <= 0x1d433) return lat(0x1d400, 'mathbf');
  if (cp >= 0x1d434 && cp <= 0x1d467) return lat(0x1d434, '');
  if (cp >= 0x1d468 && cp <= 0x1d49b) return lat(0x1d468, 'mathbf');
  if (cp >= 0x1d49c && cp <= 0x1d4cf) return lat(0x1d49c, 'mathcal');
  if (cp >= 0x1d4d0 && cp <= 0x1d503) return lat(0x1d4d0, 'mathcal');
  if (cp >= 0x1d504 && cp <= 0x1d537) return lat(0x1d504, 'mathfrak');
  if (cp >= 0x1d538 && cp <= 0x1d56b) return lat(0x1d538, 'mathbb');
  if (cp >= 0x1d56c && cp <= 0x1d59f) return lat(0x1d56c, 'mathfrak');
  if (cp >= 0x1d5a0 && cp <= 0x1d66f) return lat(0x1d5a0 + Math.floor((cp - 0x1d5a0) / 52) * 52, '');
  if (cp >= 0x1d670 && cp <= 0x1d6a3) return lat(0x1d670, 'mathtt');
  if (cp >= 0x1d6a8 && cp <= 0x1d7c9) {
    const blk = Math.floor((cp - 0x1d6a8) / 58), k = (cp - 0x1d6a8) % 58;
    const g = SC_MA_GREEK[k]; const t = SC_TEX_SYMBOLS[g] || g;
    return (blk === 0 || blk === 2 || blk === 3 || blk === 4) && /^\\[a-zA-Z]+$/.test(t) ? `\\boldsymbol{${t}}` : t;
  }
  if (cp >= 0x1d7ce && cp <= 0x1d7ff) return String((cp - 0x1d7ce) % 10);
  return ch;
}

function scPdfFontKind(psName) {
  if (!psName) return 'unknown';
  const n = String(psName).replace(/^[A-Z]{6}\+/, '');
  if (/CMEX/i.test(n)) return 'cmex';
  if (/Math/i.test(n) && !/Mathematica/i.test(n)) return 'math';          // LatinModernMath, STIXMath, CambriaMath, XITSMath…
  if (/^(CM(MI|SY|BSY|MIB)|MSAM|MSBM|EUSM|EUFM|RSFS|LMMath|LMRoman.*Math|STIX.*Math|Cambria.?Math|XITS.*Math|Asana.*Math|Math|Symbol|MathematicalPi|MT-?Extra|MTSY|MnSymbol|txsy|pxsy|rsfs)/i.test(n)
      || /Math(ematical)?(Pi|Italic)|-?Math$/i.test(n)) return 'math';
  return 'text';
}

// ── rules (fraction bars / radical overbars) from a pdf.js operator list ─────
// Tracks the CTM through save/restore/transform/form-XObject and records every
// thin horizontal stroke or filled rectangle in PAGE USER SPACE, the same space
// text-item transforms live in.
function scPdfExtractRules(opList, OPS) {
  const rules = [];
  if (!opList || !OPS) return rules;
  const fn = opList.fnArray, args = opList.argsArray;
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const compose = (o, a) => [o[0]*a[0] + o[2]*a[1], o[1]*a[0] + o[3]*a[1], o[0]*a[2] + o[2]*a[3],
                             o[1]*a[2] + o[3]*a[3], o[0]*a[4] + o[2]*a[5] + o[4], o[1]*a[4] + o[3]*a[5] + o[5]];
  const ap = (x, y) => [m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]];
  const addSeg = (x0, y0, x1, y1) => {
    const p = ap(x0, y0), q = ap(x1, y1);
    if (Math.abs(p[1] - q[1]) < 0.06 && Math.abs(p[0] - q[0]) >= 2)
      rules.push({ x1: Math.min(p[0], q[0]), x2: Math.max(p[0], q[0]), y: (p[1] + q[1]) / 2 });
  };
  for (let i = 0; i < fn.length; i++) {
    const op = fn[i], a = args[i];
    if (op === OPS.save) stack.push(m.slice());
    else if (op === OPS.restore) { if (stack.length) m = stack.pop(); }
    else if (op === OPS.transform) m = compose(m, a);
    else if (op === OPS.paintFormXObjectBegin) { stack.push(m.slice()); if (a && a[0]) m = compose(m, a[0]); }
    else if (op === OPS.paintFormXObjectEnd) { if (stack.length) m = stack.pop(); }
    else if (op === OPS.constructPath && Array.isArray(a) && a[0] && a[1]) {
      const pops = a[0], c = a[1];
      let k = 0, cx = 0, cy = 0;
      for (const po of pops) {
        if (po === OPS.moveTo) { cx = c[k]; cy = c[k + 1]; k += 2; }
        else if (po === OPS.lineTo) { addSeg(cx, cy, c[k], c[k + 1]); cx = c[k]; cy = c[k + 1]; k += 2; }
        else if (po === OPS.curveTo) { cx = c[k + 4]; cy = c[k + 5]; k += 6; }
        else if (po === OPS.curveTo2 || po === OPS.curveTo3) { cx = c[k + 2]; cy = c[k + 3]; k += 4; }
        else if (po === OPS.rectangle) {
          const x = c[k], y = c[k + 1], w = c[k + 2], h = c[k + 3]; k += 4;
          const p = ap(x, y), q = ap(x + w, y + h);
          if (Math.abs(q[1] - p[1]) <= 1.6 && Math.abs(q[0] - p[0]) >= 2.5)
            rules.push({ x1: Math.min(p[0], q[0]), x2: Math.max(p[0], q[0]), y: (p[1] + q[1]) / 2 });
        }
      }
    }
  }
  return rules;
}

// pdf.js-facing helper: everything scPdfPageText needs from one page.
// Never throws — on any failure the caller gets { items } and falls back to the
// plain join.
async function scPdfCollectPage(page, OPS) {
  const tc = await page.getTextContent();
  const out = { items: tc.items.map(it => ({ str: it.str, transform: it.transform, width: it.width, height: it.height, fontName: it.fontName })),
                rules: [], fontNames: {}, pageWidth: 0 };
  try { const v = page.getViewport({ scale: 1 }); out.pageWidth = v.width; } catch (e) {}
  try {
    const ol = await page.getOperatorList();
    out.rules = scPdfExtractRules(ol, OPS);
    for (const it of tc.items) {
      if (!it.fontName || it.fontName in out.fontNames) continue;
      try { const f = page.commonObjs.get(it.fontName); out.fontNames[it.fontName] = (f && (f.name || f.fallbackName)) || ''; }
      catch (e) { out.fontNames[it.fontName] = ''; }
    }
  } catch (e) { /* rules/fonts are an enhancement; text alone still reflows */ }
  return out;
}

const scLegacyPageText = items => items.map(x => x.str).join(' ') + '\n';

// ── the reconstruction ───────────────────────────────────────────────────────
function scPdfPageText(data, opts) {
  const o = opts || {};
  const raw = (data && data.items) || [];
  if (o.recover === false) return scLegacyPageText(raw);
  try { return _scPdfRecover(data, o); }
  catch (e) { return scLegacyPageText(raw); }
}

function _scPdfRecover(data, o) {
  const rules = data.rules || [];
  const fontNames = data.fontNames || {};
  const kindOf = {};
  const kindForFont = fn => (fn in kindOf) ? kindOf[fn] : (kindOf[fn] = scPdfFontKind(fontNames[fn]));

  // 1. normalise items
  let idx = 0;
  const pool = [];
  const rotated = [];
  for (const it of data.items) {
    const t = it.transform;
    if (!t || typeof it.str !== 'string') continue;
    const str = it.str;
    if (!str.trim()) { idx++; continue; }                 // spacing comes from geometry, not from space-only runs
    const size = Math.hypot(t[2], t[3]) || Math.abs(t[0]) || 10;
    const rot = Math.abs(t[1]) > 0.2 * Math.abs(t[0]) || Math.abs(t[2]) > 0.2 * size;
    const item = { str, x: t[4], y: t[5], w: it.width || 0, size, idx: idx++, kind: kindForFont(it.fontName), fn: it.fontName, atom: false,
                   bold: /Bold|CMBX|CMBSY|CMMIB|-Bd\b/i.test(fontNames[it.fontName] || '') };
    if (rot) rotated.push(item); else pool.push(item);
  }
  if (!pool.length && !rotated.length) return '\n';

  const median = a => { const s = a.slice().sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };

  // 2. fractions and radicals from rules (narrowest bar first, so nested ones build inside-out)
  const bars = (rules.length > 600 ? [] : rules).slice().sort((a, b) => (a.x2 - a.x1) - (b.x2 - b.x1));   // plots/drawings: thousands of rules, none are fractions
  const pageW = data.pageWidth || 0;
  const isRadical = it => /√$/.test(it.str.trim()) || (it.kind === 'cmex' && /^[pqrst]$/.test(it.str.trim()));
  const proseish = set => set.some(i => !i.atom && (i.kind === 'text' || i.kind === 'unknown') && /[A-Za-z]{4,}/.test(i.str));
  for (const r of bars) {
    const len = r.x2 - r.x1;
    if (len < 3 || (pageW && len > 0.6 * pageW)) continue;            // page-wide rules are tables/headers, never fractions
    const near = pool.filter(it => it.x + it.w / 2 >= r.x1 - 1 && it.x + it.w / 2 <= r.x2 + 1 && Math.abs(it.y - r.y) <= 3 * it.size);
    // the bar's own em = the size of whatever sits closest to it (an inner atom or an outer numerator may differ)
    let em = 0, best = Infinity;
    for (const it of near) { const d = Math.abs(it.y - r.y); if (d <= 2.2 * it.size && d < best) { best = d; em = it.size; } }
    if (!em) continue;
    const sized = near.filter(it => it.size <= 1.25 * em);
    const fits = it => it.x >= r.x1 - (0.35 * em + 1) && it.x + it.w <= r.x2 + (0.35 * em + 1);
    const above = sized.filter(it => { const d = (it.y - r.y) / em; return d >= 0.15 && d <= 1.5 && fits(it); });
    const below = sized.filter(it => { const d = (r.y - it.y) / em; return d >= 0.3 && d <= 1.7 && fits(it); });
    const centred = set => {
      if (!set.length) return false;
      const a = Math.min(...set.map(i => i.x)), b = Math.max(...set.map(i => i.x + i.w));
      return Math.abs((a + b) / 2 - (r.x1 + r.x2) / 2) <= Math.max(2.5, 0.2 * len);
    };
    // a numerator/denominator is ONE tight cluster; table columns and headings are spread out or wordy
    const tight = set => {
      const s2 = set.slice().sort((p, q) => p.x - q.x);
      for (let i = 1; i < s2.length; i++) if (s2[i].x - (s2[i - 1].x + s2[i - 1].w) > 1.2 * em) return false;
      return s2.length <= 24;
    };
    const ok = set => centred(set) && tight(set) && !proseish(set);
    if (above.length && below.length && ok(above) && ok(below)) {
      const used = new Set([...above, ...below]);
      const num = _scLineTex(above, o), den = _scLineTex(below, o);
      if (!num || !den) continue;
      const sz = Math.max(...[...used].map(i => i.size));
      for (let i = pool.length - 1; i >= 0; i--) if (used.has(pool[i])) pool.splice(i, 1);
      pool.push({ str: `\\frac{${num}}{${den}}`, x: r.x1, y: r.y - 0.25 * sz, w: len, size: sz, idx: Math.min(...[...used].map(i => i.idx)),
                  kind: 'math', atom: true });
      continue;
    }
    if (!above.length && near.length && tight(near.filter(it => (r.y - it.y) / it.size >= 0.3 && (r.y - it.y) / it.size <= 1.5)) &&
        !proseish(near)) {
      // radical: a root glyph ends where the overbar begins, the radicand sits under the bar
      const rad = pool.find(it => isRadical(it) && Math.abs(it.x + it.w - r.x1) <= 3);
      // radicand = everything under the bar, scripts included (their nearness must not skew the em)
      const inner = near.filter(it => it !== rad && it.x >= r.x1 - 2 && it.x + it.w <= r.x2 + 0.4 * it.size + 2 &&
                                       (r.y - it.y) / it.size >= 0.3 && (r.y - it.y) / it.size <= 1.5);
      if (rad && inner.length) {
        const used = new Set(inner);
        let body = _scLineTex(inner, o);
        if (!body) continue;
        let trail = '';
        const tm = body.match(/\s*([,.;:])$/);          // 'π,' is ONE glyph run: the comma is outside the bar
        if (tm) { trail = tm[1]; body = body.slice(0, tm.index); }
        for (let i = pool.length - 1; i >= 0; i--) if (used.has(pool[i]) || pool[i] === rad) pool.splice(i, 1);
        pool.push({ str: `\\sqrt{${body}}${trail}`, x: rad.x, y: median(inner.map(i => i.y)), w: r.x2 - rad.x, size: Math.max(...inner.map(i => i.size)),
                    idx: Math.min(rad.idx, ...inner.map(i => i.idx)), kind: 'math', atom: true });
      }
    }
  }

  // 3. big operators with limits → atoms (limits sit outside any normal script window)
  _scAbsorbLimits(pool, o);

  // 4. stream-order line groups (hanging glyphs — big delimiters/operators — are placed afterwards, by proximity)
  pool.sort((a, b) => a.idx - b.idx);
  const groups = [];
  let cur = null;
  const baseOf = g => Math.max(...g.items.map(i => i.size), 10 * 0);
  for (const it of pool) {
    if (it.flex) continue;
    if (!cur) { cur = { items: [it], baseY: it.y }; groups.push(cur); continue; }
    const bs = baseOf(cur);
    const dy = Math.abs(it.y - cur.baseY);
    const script = it.size < 0.85 * bs;
    if ((script && dy <= 0.95 * bs) || (!script && dy <= 0.5 * bs)) {
      if (!script && cur.items.every(i => i.size < 0.85 * it.size)) cur.baseY = it.y;
      cur.items.push(it);
    } else { cur = { items: [it], baseY: it.y }; groups.push(cur); }
  }
  for (const it of pool) {
    if (!it.flex) continue;
    let best = null, bd = Infinity;
    const cy = it.y - 0.6 * it.size;                         // these glyphs hang down from their origin: centre sits ~0.6em lower
    for (const g of groups) for (const m of g.items) {
      const dx = Math.max(0, it.x - (m.x + m.w), m.x - (it.x + it.w));
      const dy = Math.abs(cy - (m.y + 0.3 * m.size));
      const d = Math.hypot(dx, dy);
      if (d < bd) { bd = d; best = g; }
    }
    if (best && bd <= 2.2 * it.size) best.items.push(it); else groups.push({ items: [it], baseY: it.y });
  }
  for (const r of rotated) groups.push({ items: [r], baseY: r.y, rotated: true });

  // 5. render each group
  const lines = [];
  for (const g of groups) {
    const info = _scRenderGroup(g, o);
    if (info) lines.push(info);
  }

  // 6. assemble: prose lines flow together, display maths stands alone, paragraphs break on big gaps.
  // A line is DISPLAY maths only if it is pure maths AND (numbered OR indented clear of the text margin);
  // a pure-maths line at the margin is just a wrapped line of a paragraph and stays inline.
  const margins = [];
  for (const L of lines) if (L.hasProse && L.x0 != null) margins.push(Math.round(L.x0 / 3) * 3);
  const mset = [...new Set(margins)];
  const marginFor = x => {
    const c = mset.filter(m => m <= x + 1).sort((a, b) => b - a);
    return c.length ? c[0] : (lines.length ? Math.min(...lines.map(l => l.x0 == null ? Infinity : l.x0)) : x);
  };
  let out = '';
  let prev = null;
  for (const L of lines) {
    const display = !L.rotated && L.displayText != null && (L.eqnum || (L.x0 - marginFor(L.x0)) >= 2.5 * L.size);
    if (display) { if (out && !out.endsWith('\n')) out += '\n'; out += L.displayText + '\n'; prev = null; continue; }
    if (prev && !L.rotated && !prev.rotated) {
      const gap = prev.baseY - L.baseY;
      out += (gap < 0 || gap > 1.8 * Math.max(prev.size, L.size)) ? '\n' : ' ';
    } else if (out && !out.endsWith('\n')) out += '\n';
    out += L.text;
    prev = L;
  }
  out = out.replace(/[ \t]+\n/g, '\n').replace(/^\s+/, '');
  return (out.endsWith('\n') ? out : out + '\n');
}

// Items → one TeX/plain string for a *sub-expression* (numerator, radicand, limit): math context, no $.
function _scLineTex(items, o) {
  const g = { items: items.slice(), baseY: median2(items.map(i => i.y)) };
  const info = _scRenderGroup(g, o, true);
  return info ? info.text : '';
}
function median2(a) { const s = a.slice().sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; }

function _scAbsorbLimits(pool, o) {
  for (const it of pool) {                                   // big delimiters: decode, and let them find their line by proximity
    if (it.kind !== 'cmex' || it.atom) continue;
    const c = it.str.trim();
    if (c in SC_CMEX_DELIMS) { it.str = SC_CMEX_DELIMS[c]; it.atom = true; it.flex = true; it.kind = 'math'; it.delim = true; }
  }
  // \binom: two stacked rows between a bar-less '(' … ')' pair of the same height
  for (const op of pool.filter(d => d.delim && d.str === '(')) {
    const cl = pool.filter(c => c.delim && c.str === ')' && c.x > op.x && Math.abs(c.y - op.y) < 1 && c.x - op.x < 14 * op.size).sort((a, b) => a.x - b.x)[0];
    if (!cl) continue;
    const mem = pool.filter(it => !it.delim && it.x >= op.x + op.w - 1 && it.x + it.w <= cl.x + 1 && it.y <= op.y + 0.2 * it.size && it.y >= op.y - 2.4 * it.size);
    if (mem.length < 2) continue;
    const hi = Math.max(...mem.map(i => i.y)), lo = Math.min(...mem.map(i => i.y));
    if (hi - lo < 0.8 * op.size) continue;
    const top = mem.filter(i => i.y > (hi + lo) / 2), bot = mem.filter(i => i.y <= (hi + lo) / 2);
    const t = _scLineTex(top, o), b2 = _scLineTex(bot, o);
    if (!t || !b2) continue;
    const used = new Set([op, cl, ...mem]);
    for (let i = pool.length - 1; i >= 0; i--) if (used.has(pool[i])) pool.splice(i, 1);
    pool.push({ str: `\\binom{${t}}{${b2}}`, x: op.x, y: (hi + lo) / 2, w: cl.x + cl.w - op.x, size: op.size,
                idx: Math.min(...[...used].map(i => i.idx)), kind: 'math', atom: true });
  }
  // a small run touching the right edge of a closing delimiter is its exponent: \left( … \right)^{2}
  for (const d of pool.filter(d => d.delim && /^[)\]]$|^\\}$/.test(d.str))) {
    const sup = pool.filter(it => !it.atom && it.size <= 0.85 * d.size && it.x >= d.x + d.w - 1 && it.x <= d.x + d.w + 0.4 * d.size &&
                                    Math.abs(it.y - d.y) <= 0.6 * d.size);
    if (!sup.length) continue;
    const tex = _scLineTex(sup, o);
    if (!tex) continue;
    for (let i = pool.length - 1; i >= 0; i--) if (sup.includes(pool[i])) pool.splice(i, 1);
    d.str += `^{${tex}}`;
    d.idx = Math.min(d.idx, ...sup.map(i => i.idx));
  }
  const ops = pool.filter(it => !it.atom && _scBigOp(it));
  const eligible = (op, it) => it !== op && !it.atom && it.size <= 0.85 * op.size &&
      it.x >= op.x - 0.5 * op.size && it.x <= op.x + op.w + 0.6 * op.size && Math.abs(it.y - op.y) <= 2.2 * op.size;
  const claim = new Map();                                   // candidate -> the operator it is closest to
  for (const it of pool) {
    let best = null, bd = Infinity;
    for (const op of ops) if (eligible(op, it)) { const d = Math.hypot(it.x - (op.x + op.w / 2), it.y - op.y); if (d < bd) { bd = d; best = op; } }
    if (best) claim.set(it, best);
  }
  for (const op of ops) {
    const sym = _scBigOp(op);
    const em = op.size;
    let cand = pool.filter(it => claim.get(it) === op);
    // inline sums/integrals use ordinary scripts (handled by the line renderer); only display-style limits sit far off
    if (op.kind !== 'cmex' && !cand.some(c => Math.abs(c.y - op.y) > 0.7 * em)) continue;
    // CMEX glyphs hang below their baseline: estimate where the *line* baseline is instead.
    const hang = op.kind === 'cmex' ? (/int|oint/.test(sym) ? 1.36 : 0.95) * em : 0;
    if (!cand.length) { op.str = sym; op.atom = true; op.kind = 'math'; op.big = true; op.flex = true; continue; }
    const sorted = cand.slice().sort((a, b) => b.y - a.y);
    const sup = [], sub = [];
    const gapTop = sorted.length > 1 ? sorted[0].y - sorted[sorted.length - 1].y : 0;
    for (const it of sorted) {
      let up;
      if (gapTop > 0.8 * em) up = it.y > (sorted[0].y + sorted[sorted.length - 1].y) / 2;
      else up = it.y > op.y - 0.45 * em;
      (up ? sup : sub).push(it);
    }
    const used = new Set(cand);
    const tex = (set) => set.length ? _scLineTex(set.sort((a, b) => a.x - b.x), o) : '';
    const lo = tex(sub), hi = tex(sup);
    const baseline = (lo && hi) ? (Math.max(...sup.map(i => i.y)) + Math.min(...sub.map(i => i.y))) / 2 : op.y - hang;
    for (let i = pool.length - 1; i >= 0; i--) if (used.has(pool[i]) || pool[i] === op) pool.splice(i, 1);
    pool.push({ str: sym + (lo ? `_{${lo}}` : '') + (hi ? `^{${hi}}` : ''), x: op.x, y: baseline, w: op.w, size: op.size,
                idx: Math.min(op.idx, ...cand.map(i => i.idx)), kind: 'math', atom: true, big: true });
  }
}
function _scBigOp(it) {
  const s = it.str.trim();
  if (it.kind === 'cmex' && SC_CMEX_OPS[s]) return SC_CMEX_OPS[s];
  if (s.length === 1 && SC_BIGOP_CHARS.has(s)) return SC_TEX_SYMBOLS[s] || s;
  return null;
}

// Render one line group to { text, display, baseY, size }.
function _scRenderGroup(g, o, inner) {
  const items = g.items.slice().sort((a, b) => a.x - b.x || a.idx - b.idx);
  if (!items.length) return null;
  if (g.rotated) return { text: items[0].str.trim(), displayText: null, baseY: g.baseY, size: items[0].size, rotated: true, x0: items[0].x };

  const real = items.filter(i => !i.flex || !i.delim);
  const baseSize = Math.max(...(real.length ? real : items).map(i => i.size));
  const full = real.filter(i => i.size >= 0.85 * baseSize);
  const baseY = full.length ? median2(full.map(i => i.y)) : g.baseY;

  // words (tokens). script runs attach to the previous word.
  const words = [];
  let runs = { sup: null, sub: null };
  let prevEnd = -Infinity;
  const flushRuns = () => {
    for (const kind of ['sub', 'sup']) if (runs[kind]) prevEnd = Math.max(prevEnd, runs[kind].end);
    const parts = [];
    for (const kind of ['sub', 'sup']) {
      const r = runs[kind]; if (!r) continue;
      const tex = _scLineTex(r.items, o);
      if (tex) parts.push((kind === 'sub' ? '_' : '^') + '{' + tex + '}');
    }
    runs = { sup: null, sub: null };
    if (!parts.length) return;
    const last = words[words.length - 1];
    // a lone letter that carries a script is a variable (x²), even when its font gives no hint
    if (last && last.cls === 'T' && /^[A-Za-z]$/.test(last.raw || '') && !SC_STOPWORDS.has(last.raw)) last.cls = 'M';
    if (last && last.cls !== 'T') { last.post = (last.post || '') + parts.join(''); last.cls = 'M'; }
    else words.push({ text: '', post: parts.join(''), cls: 'M', glue: !!last, script: true });
  };
  for (const it of items) {
    const dy = it.y - baseY;
    const isScript = !it.atom && it.size < 0.85 * baseSize && Math.abs(dy) <= 0.95 * baseSize;
    if (isScript) {
      const kind = dy > 0.2 * baseSize ? 'sup' : 'sub';
      const r = runs[kind];
      if (r && it.x - r.end <= 0.9 * baseSize) { r.items.push(it); r.end = Math.max(r.end, it.x + it.w); }
      else runs[kind] = { items: [it], end: it.x + it.w };
      continue;
    }
    if (runs.sub || runs.sup) flushRuns();
    const gap = it.x - prevEnd;
    prevEnd = it.x + it.w;
    const lastW = words[words.length - 1];
    _scPushWords(words, it, gap > 0.12 * it.size || !words.length || (lastW && lastW.script && !lastW.glue), o, gap / it.size);
  }
  if (runs.sub || runs.sup) flushRuns();
  if (!words.length) return null;

  const x0 = Math.min(...(real.length ? real : items).map(i => i.x));
  return _scBuildLine(words, g.baseY != null ? g.baseY : baseY, baseSize, inner, x0);
}

function _scPushWords(words, it, spaceBefore, o, gapEm) {
  if (it.atom) { words.push({ text: it.str, cls: 'M', atom: true, big: !!it.big }); return; }
  const parts = it.str.split(/\s+/).filter(Boolean);
  const startsWithSpace = /^\s/.test(it.str);
  parts.forEach((w, k) => {
    const mathFont = it.kind === 'math' || it.kind === 'cmex';
    let cls;
    if (mathFont) cls = 'M';
    else if (SC_TEX_FUNCS.has(w)) cls = 'B';
    else if (SC_MATH_CHAR_RE.test(w) && !/[A-Za-z]{3,}/.test(w)) cls = 'M';
    else if (/^[=+<>]$/.test(w)) cls = 'M';
    else if (SC_BRIDGE_RE.test(w)) cls = 'B';
    else if (it.kind === 'unknown' && /^[A-Za-z]{1,2}[0-9]?[.,;:)]*$/.test(w) && !SC_STOPWORDS.has(w.replace(/[.,;:)]+$/, ''))) cls = 'B';
    else cls = 'T';
    // an item's first word only gets a leading space when geometry (or its own leading space) says so
    words.push({ text: w, cls, space: k > 0 || spaceBefore || startsWithSpace, raw: w, gapEm: k === 0 ? gapEm : 0, bold: !!it.bold });
  });
}

function _scTexWord(w) {
  return _scTexBase(w) + (w.post || '');
}
function _scTexBase(w) {
  if (w.atom || w.script) return w.text;
  if (w.bold && w.cls === 'M' && /^[A-Za-z]$/.test(w.text)) return `\\mathbf{${w.text}}`;
  if (SC_TEX_FUNCS.has(w.raw)) return '\\' + w.raw;
  let out = '';
  for (let ch of w.text) {
    const cp = ch.codePointAt(0);
    if ((cp >= 0x1d400 && cp <= 0x1d7ff) || cp === 0x210e) { ch = scMathAlnum(ch); out += ch + (/^\\[a-zA-Z]+$/.test(ch) ? ' ' : ''); continue; }
    if (ch in SC_TEX_SYMBOLS) {
      const t = SC_TEX_SYMBOLS[ch];
      out += (/^\\[a-zA-Z]+$/.test(t) ? t + ' ' : t);
    } else out += ch;
  }
  return out.replace(/ $/, '').replace(/(\\[a-zA-Z]+) (?=[^a-zA-Z\\])/g, '$1 ');
}

function _scBuildLine(words, baseY, size, inner, x0) {
  const clean = t => t.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  // Inner expressions (numerators, limits…) are maths by construction.
  if (inner) return { text: clean(words.map((w, i) => (i && !w.glue ? ' ' : '') + _scTexWord(w)).join('').replace(/\s+/g, ' ').trim()), baseY, size };

  const n = words.length;
  // an equation number ("(3)") is a short parenthesised integer parked far right of the maths — it is not part of it
  if (n > 1 && SC_EQNUM_RE.test(words[n - 1].raw || '') && words[n - 1].gapEm > 2) words[n - 1].cls = 'T';
  // text-font single letters sandwiched between maths anchors are bold/upright variables (\mathbf{v})
  for (let k = 1; k < n - 1; k++) {
    const w = words[k];
    if (w.cls === 'T' && /^[A-Za-z]$/.test(w.raw || '') && !SC_STOPWORDS.has(w.raw) && words[k - 1].cls === 'M' && words[k + 1].cls === 'M') w.cls = 'M';
  }
  for (let k = 0; k < n; k++) {                              // …and so is a bold/upright letter with a maths anchor on ONE side
    const w = words[k];
    if (w.cls === 'T' && /^[A-Za-z]$/.test(w.raw || '') && !SC_STOPWORDS.has(w.raw) &&
        ((k > 0 && words[k - 1].cls === 'M' && !words[k - 1].script) || (k + 1 < n && words[k + 1].cls === 'M' && !words[k + 1].script))) w.cls = 'M';
  }
  // maths spans: runs of M/B words containing at least one M
  const inSpan = new Array(n).fill(false);
  const isFn = w => SC_TEX_FUNCS.has(w.raw || '');
  let i = 0;
  while (i < n) {
    if (words[i].cls === 'T') { i++; continue; }
    let j = i;
    while (j < n && words[j].cls !== 'T') j++;
    let a = i, b = j - 1;
    // bare leading digits/punctuation stay prose; a function name stays if maths follows it
    const keepB = w => /\d/.test(w.raw || '') || /^[(\[]$/.test(w.raw || '');
    while (a <= b && words[a].cls === 'B' && !keepB(words[a]) && !(isFn(words[a]) && a < b && words[a + 1].cls !== 'T')) a++;
    while (b >= a && words[b].cls === 'B' && !keepB(words[b]) || (b >= a && words[b].cls === 'B' && /^[(\[]$/.test(words[b].raw || ''))) b--;
    if (a <= b && words.slice(a, b + 1).some(w => w.cls === 'M')) {
      let aa = a, bb = b;
      if (aa > i && /^[(\[]$/.test(words[aa - 1].raw || '')) aa--;
      if (bb + 1 < j && /^[)\]]$/.test(words[bb + 1].raw || '')) {
        const span = words.slice(aa, bb + 1).map(w => w.text).join('');
        const op = (span.match(/[(\[]/g) || []).length, cl = (span.match(/[)\]]/g) || []).length;
        if (op > cl) bb++;
      }
      for (let k = aa; k <= bb; k++) inSpan[k] = true;
    }
    i = j;
  }
  const texOf = (a, b) => clean(words.slice(a, b + 1).map((w, k) => (k && !w.glue ? ' ' : '') + _scTexWord(w)).join('').replace(/\s+/g, ' ').trim());

  // inline rendering: wrap each span, keep prose verbatim
  let text = '';
  for (let k = 0; k < n;) {
    const w = words[k];
    if (!inSpan[k]) { text += (text && !w.glue && w.space !== false ? ' ' : '') + clean(w.text); k++; continue; }
    let e = k; while (e + 1 < n && inSpan[e + 1]) e++;
    let tail = '';
    const lw = words[e];
    const saved = { text: lw.text, raw: lw.raw };
    if (!lw.atom && !lw.post && /[.,;:]+$/.test(lw.text) && /[^.,;:]/.test(lw.text)) { tail = lw.text.match(/[.,;:]+$/)[0]; lw.text = lw.text.slice(0, -tail.length); lw.raw = lw.text; }
    text += (text && !w.glue && w.space !== false ? ' ' : '') + '$' + texOf(k, e) + '$' + tail;
    lw.text = saved.text; lw.raw = saved.raw;                // display rendering below must still see the punctuation
    k = e + 1;
  }
  text = text.replace(/\s+/g, ' ').trim().replace(/ ([.,;:!?])(?=\s|$)/g, '$1');

  // display candidate: nothing but maths (+ an optional equation number)
  const eqnumIdx = (n && SC_EQNUM_RE.test(words[n - 1].raw || '')) ? n - 1 : -1;
  const proseNoNum = words.filter((w, k) => w.cls === 'T' && k !== eqnumIdx);
  const spanWords = words.filter((w, k) => inSpan[k]);
  const hasAtom = spanWords.some(w => w.atom && !w.delim);
  const mAnchors = spanWords.filter(w => w.cls === 'M' && !w.script).length;
  const displayable = proseNoNum.length === 0 && spanWords.length > 0 && (hasAtom || mAnchors >= 2);
  let displayText = null;
  if (displayable) {
    const end = eqnumIdx >= 0 ? eqnumIdx - 1 : n - 1;
    let a = 0; while (a <= end && !inSpan[a] && words[a].cls === 'B') a++;
    displayText = `$$${texOf(a, end).replace(/ ([.,;:])$/, '$1')}$$` + (eqnumIdx >= 0 ? ` ${words[eqnumIdx].raw}` : '');
  }
  return { text, displayText, eqnum: eqnumIdx >= 0, hasProse: proseNoNum.length > 0, baseY, size, x0 };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { scPdfPageText, scPdfExtractRules, scPdfCollectPage, scPdfFontKind, SC_PDF_TEXT_VER, scLegacyPageText };
}
