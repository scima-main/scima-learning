'use strict';
/* dashboard-settings.js — the entire Settings view — one large self-contained
   function. Part of the dashboard-*.js split; see dashboard-core.js's header
   for the full rationale and load-order rules.

   PANEL LAYOUT: a full-width Help card, one grid-2 of eight evenly-sized
   domain panels, and a full-width Data Management card (panel icons come
   from the shared SVG set — assets/svg/):
     books   Study & Scheduling │ pen      Scratchpad
     palette Appearance & Theme │ book     Subjects
     access. Accessibility      │ robot    AI & Integrations
     book-open Library & Reading│ dividers Navigation

   (rows pair panels of similar height; the grid collapses to one column on
   phone widths — see dashboard.css). The same regrouping that used to live
   in "Algorithm & Notifications" + one giant "Study & Accessibility" card is
   now split by domain: scheduling/SRS knobs in Study, the display & sound
   assist toggles in Accessibility, LLM integrations in AI,
   and the reader's language/definition options in Library. The Theme
   Schedule became a subsection of Appearance & Theme.

   SITE PORT NOTES: this is the flashcard-side Settings only — the Mark
   Tracker has its own separate Tracker Settings view (renderTrackerSettings
   in dashboard-tracker.js, not ported here; still stubbed). One chrome
   dependency removed: Clear All Data's chrome.storage.local.remove('mf_state')
   call — the site build has no chrome.storage.local to begin with (see
   isExtension in dashboard-core.js), so that branch never ran on the site
   anyway; the localStorage.removeItem('mf_state') branch below it (which
   the extension itself also runs, since Phase 0 moved all reads/writes to
   localStorage-first — see dashboard-core.js's storage-adapter comment) is
   unchanged and is what actually clears the site's data. Also requires
   shared/translate-shared.js (LANGS/translateText/fetchPinyin — used by the
   Define Target Language dropdown here, and by Library's Smart Define
   feature) to be loaded before dashboard-core.js; see dashboard.html's
   script order. */

// ── Settings deep links + reusable panels (module level) ────────────────────
// These live OUTSIDE renderSettings on purpose: the site build splits views
// across route pages, and the decks page now loads this module so its
// "📚 Manage Subjects" / "✏️ Edit Subject" actions can open the subjects
// editor in a modal (openSettingsPanelModal) instead of redirecting the whole
// page to Settings. gotoSettingsPanel likewise must exist before any view
// renders — other modules feature-detect it with typeof guards.

const PANEL_ALIASES = {
  study:'study', scheduling:'study', srs:'study',
  scratch:'scratch', scratchpad:'scratch',
  appearance:'appearance', themes:'appearance', theme:'appearance',
  subjects:'subjects',
  accessibility:'accessibility', a11y:'accessibility', notifications:'accessibility',
  ai:'ai', integrations:'ai', llm:'ai',
  library:'library', reading:'library',
  smgen:'smgen', sheets:'smgen', cramsheets:'smgen',
  navigation:'navigation', nav:'navigation',
  data:'data', backup:'data',
  help:'help',
};

/** Canonical panel key for a #settings/<key> payload (alias-resolved). */
function scSettingsPanelKey(key) {
  return PANEL_ALIASES[String(key == null ? '' : key).toLowerCase()] || key;
}

function panelHeader(label, key, color) {
  const labelText = typeof label === 'string' ? label : (label && label.textContent) || key;
  return el('div',{style:'display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px'},
    el('div',{style:`font-weight:800;${color ? `color:${color};` : ''}`}, label),
    el('button',{class:'btn btn-ghost btn-sm', title:'Copy link to this section',
      'aria-label':`Copy a link that opens Settings at ${labelText}`,
      style:'padding:3px 8px;font-size:11px;opacity:0.8',
      onclick:async e=>{ e.stopPropagation();
        const url = location.origin + location.pathname.replace(/index\.html$/, '') + '#settings/' + key;
        const ok = (typeof copyTextToClipboard === 'function') && await copyTextToClipboard(url);
        showToast(ok ? 'Section link copied ✓' : url, ok ? 2500 : 6000);
      }},scIcon('link')));
}

/** Jump to one Settings panel. The Settings page and single-document builds
 *  (extension) switch in-page — mirror the hash, navigate, and let
 *  scSettingsApplyHash scroll + flash the panel. Any other route page in the
 *  site build hands the deep-link URL to gotoViewPage so the jump lands on
 *  settings/#settings/<panel> instead of the top of Settings. */
function gotoSettingsPanel(key) {
  const canon = scSettingsPanelKey(key);
  if (typeof scReplaceHash === 'function') scReplaceHash('settings/' + canon);
  window._scSettingsLastHash = null;          // this jump must flash
  if (!isExtension && typeof PAGE_VIEWS !== 'undefined' && !PAGE_VIEWS.includes('settings')
      && typeof gotoViewPage === 'function') {
    gotoViewPage('settings', settingsPanelUrl(canon));
    return;
  }
  if (typeof navigate === 'function') navigate('settings');
  else renderView('settings');
}

/** The 📘 Subjects panel — extracted verbatim from renderSettings so it can
 *  render in TWO places: the Settings view (default onChange = re-render
 *  Settings + sidebar, exactly the old behaviour) and the decks page's
 *  "Manage Subjects" modal (embedded:true — no panel header / tutorial ids;
 *  caller passes an onChange that refreshes the card in place via
 *  card._scRefresh and the view behind the modal). */
function scBuildSubjectsCard(opts = {}) {
  const embedded = !!opts.embedded;
  const onChange = typeof opts.onChange === 'function' ? opts.onChange
    : () => { renderView('settings'); renderSidebar(); };
  // ── Subjects ──────────────────────────────────────────────────────────────
  // Subjects group decks and folders. They used to be a fixed built-in list that
  // only the (unported) Mark Tracker could extend, so this card is the
  // dashboard's own editor over the same config.customSubjects store — a subject
  // added here shows up in every deck/folder picker immediately. Hidden subjects
  // are kept (their decks keep their tag) and can be restored.
  const subjectsCard = el('div', { class:'card', style:'padding:20px' });
  if (!embedded) subjectsCard.id = 'tutorial-target-subjects-card';
  if (!embedded) subjectsCard.appendChild(panelHeader(scLbl('book','Subjects'),'subjects'));
  subjectsCard.appendChild(el('div', { style:'font-size:12px;color:var(--muted);margin-bottom:14px' },
    'Subjects group your decks and folders. Pick one when you create a deck — it drives the deck\u2019s colour tag, its breadcrumb, its XP multiplier and the Analytics breakdown. Deleting one \u2014 built-ins included \u2014 offers to move its decks elsewhere first, and leaves a \u21a9 Restore row here in case you change your mind.'));

  const subjectList = el('div', { style:'display:flex;flex-direction:column;gap:4px' });
  subjectsCard.appendChild(subjectList);

  /** The Add/Edit dialog. `key` null = create; otherwise edit that subject. */
  function openSubjectModal(key) {
    const existing = key ? getAllSubjects()[key] : null;
    const isBuiltin = !!key && !!SUBJECTS[key];
    let color = existing?.defaultColor || MISC_SUBJECT.defaultColor;

    openModal(existing ? `Edit ${existing.name}` : 'Add Subject', body => {
      const nameField  = createField('Subject Name', 'text', 'e.g. Miscellaneous');
      const shortField = createField('Short Name', 'text', 'Shown on tags — e.g. Misc');
      const boardField = createField('Exam Board', 'text', 'AQA, OCR, Edexcel… or N/A');
      const marksField = createField('Total Exam Marks', 'number', '100');
      nameField.querySelector('input').id = 'tutorial-target-subject-name-input';
      if (existing) {
        nameField.querySelector('input').value  = existing.name || '';
        shortField.querySelector('input').value = existing.short || '';
        boardField.querySelector('input').value = existing.board || '';
        marksField.querySelector('input').value = String(existing.examMarks || MISC_SUBJECT.examMarks);
      } else {
        boardField.querySelector('input').value = 'N/A';
        marksField.querySelector('input').value = String(MISC_SUBJECT.examMarks);
      }

      const swatch = mkColorSwatch(color, hex => { color = hex; });
      const colorRow = el('div', { style:'display:flex;align-items:center;gap:10px;padding:10px 0' },
        el('div', { style:'flex:1' },
          el('div', { style:'font-size:12px;font-weight:600;margin-bottom:2px' }, 'Colour'),
          el('div', { class:'u-muted-11' }, 'Used for the subject\u2019s tag and accent')),
        swatch);

      const errEl = el('div', { style:'font-size:12px;color:#ef4444;margin-top:8px;min-height:16px' });
      const submit = btn(existing ? 'Save Subject' : 'Add Subject', 'primary', { full:true, onclick: () => {
        const draft = {
          name:  nameField.querySelector('input').value,
          short: shortField.querySelector('input').value,
          board: boardField.querySelector('input').value,
          examMarks: marksField.querySelector('input').value,
          defaultColor: color,
        };
        const res = existing ? updateSubject(key, draft) : addSubject(draft);
        if (!res.ok) { errEl.textContent = res.error; return; }
        closeModal(); onChange();
        showToast(existing ? `Subject updated \u2713` : `Subject "${draft.name.trim()}" added \u2713`);
      }});
      submit.id = 'tutorial-target-subject-submit';

      body.append(
        nameField, shortField, boardField, marksField, colorRow,
        isBuiltin ? el('div', { class:'u-muted-11', style:'margin-bottom:8px' },
          'This is a built-in subject — editing it saves your own overrides on top of it.') : null,
        errEl, submit);
    });
  }

  /** Delete confirmation. Built-ins get deleted exactly like user subjects —
   *  the only difference deleteSubject() makes is where the tombstone lands —
   *  so the dialog's job is the part that ISN'T reversible-by-default: what
   *  happens to the decks and folders currently tagged with it. */
  function openDeleteSubjectModal(key) {
    const subject = getAllSubjects()[key];
    if (!subject) return;
    const decks   = state.decks.filter(d => (d.subject || DEFAULT_SUBJECT_KEY) === key);
    const folders = state.folders.filter(f => (f.subjectKey || DEFAULT_SUBJECT_KEY) === key);
    const affected = decks.length + folders.length;
    const isCatchAll = key === DEFAULT_SUBJECT_KEY;

    openModal(`Delete ${subject.name}?`, body => {
      body.appendChild(el('div', { style:'font-size:13px;line-height:1.6;margin-bottom:14px' },
        affected
          ? el('span', {}, `${nOf(decks.length, 'deck')}${folders.length ? ` and ${nOf(folders.length, 'folder')}` : ''} are filed under this subject. Move them somewhere else first, or delete it anyway and let them fall back to the untagged bucket.`)
          : el('span', {}, 'Nothing is filed under this subject, so deleting it changes nothing but the pickers.')));
      if (isCatchAll) {
        body.appendChild(el('div', { style:'font-size:12px;line-height:1.6;color:var(--muted);margin-bottom:14px;padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' },
          'This is the catch-all that untagged decks fall back to. Deleting it is allowed and it stays deleted \u2014 but anything left untagged will show as a plain grey \u201cMiscellaneous\u201d until you file it under a real subject.'));
      }

      const others = Object.entries(getAllSubjects()).filter(([k]) => k !== key);
      let reassignTo = others.length ? others[0][0] : null;
      let doReassign = affected > 0 && others.length > 0;

      const sel = el('select', { class:'u-input', onchange: e => { reassignTo = e.target.value; } });
      others.forEach(([k, sub]) => {
        const o = el('option', { value:k, class:'u-bg' }, sub.name);
        if (k === DEFAULT_SUBJECT_KEY) o.selected = true;
        sel.appendChild(o);
      });
      if (others.some(([k]) => k === DEFAULT_SUBJECT_KEY)) reassignTo = DEFAULT_SUBJECT_KEY;

      const moveRow = el('div', { style:'display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px' },
        (() => {
          const knob = el('div', { class:'toggle-knob' });
          const sw = el('button', { type:'button', role:'switch',
            class:`toggle${doReassign ? ' on' : ''}`,
            'aria-checked':String(!!doReassign),
            'aria-label':'Move its decks & folders to', onclick: () => {
            doReassign = !doReassign;
            sw.classList.toggle('on', doReassign);
            sw.setAttribute('aria-checked', String(!!doReassign));
          }}, knob);
          return el('div', { style:'display:flex;align-items:center;gap:10px' }, sw,
            el('div', { style:'font-size:12px;font-weight:600' }, 'Move its decks & folders to'));
        })(),
        sel);
      if (!others.length || !affected) moveRow.style.display = 'none';

      const errEl = el('div', { style:'font-size:12px;color:#ef4444;margin-top:10px;min-height:16px' });
      const confirmBtn = btn('Delete subject', 'danger', { full:true, onclick: () => {
        const r = deleteSubject(key, { reassignTo: doReassign ? reassignTo : null });
        if (!r.ok) { errEl.textContent = r.error; return; }
        closeModal(); onChange();
        showToast(`Deleted \u201c${subject.name}\u201d${r.reassignTo ? ` \u2014 moved to ${getSubjectSafe(r.reassignTo).name}` : ''}`, 5000,
          { label:'Undo', onClick: () => { restoreSubject(key); onChange(); } });
      }});

      body.append(moveRow, errEl, confirmBtn,
        el('div', { class:'u-muted-11', style:'margin-top:10px' },
          'Built-in subjects can be deleted too. Deleting leaves a row here with \u21a9 Restore, in case you change your mind.'));
    });
  }

  function renderSubjectEditor() {
    subjectList.innerHTML = '';
    const all = getAllSubjects();
    const deletedKeys = new Set(Object.entries(
      state.trackerState?.config?.customSubjects || {}).filter(([, s]) => s?._removed).map(([k]) => k));
    const rows = [...Object.entries(all), ...[...deletedKeys].filter(k => !all[k]).map(k => {
      const rec = state.trackerState.config.customSubjects[k];
      return [k, { ...MISC_SUBJECT, ...rec, name: rec?.name || k }];
    })];

    if (!rows.length) {
      subjectList.appendChild(el('div', { class:'u-muted-12', style:'padding:10px 0' },
        'No subjects yet \u2014 add one below so your decks have somewhere to live.'));
    }

    rows.forEach(([key, s]) => {
      const isDeleted = deletedKeys.has(key);
      const deckCount  = state.decks.filter(d => (d.subject || DEFAULT_SUBJECT_KEY) === key).length;
      const folderCount = state.folders.filter(f => f.subjectKey === key).length;
      const row = el('div', { class:'subject-edit-row', style:`display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,${isDeleted?'0.02':'0.04'});border:1px solid var(--border);opacity:${isDeleted?0.55:1}` });
      row.append(
        el('span', { style:`width:14px;height:14px;border-radius:4px;flex-shrink:0;background:${s.defaultColor || '#888'}` }),
        el('div', { style:'flex:1;min-width:0' },
          el('div', { style:`font-size:13px;font-weight:600;color:${isDeleted?'var(--muted)':'var(--text)'};overflow:hidden;text-overflow:ellipsis;white-space:nowrap` },
            s.name || key,
            SUBJECTS[key] ? el('span', { class:'u-muted-11', style:'margin-left:6px;font-weight:500' }, 'built-in') : null),
          el('div', { class:'u-muted-11', style:'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' },
            `${s.short || '\u2014'} \u00b7 ${s.board || 'N/A'} \u00b7 ${nOf(deckCount, 'deck')}${folderCount ? ` \u00b7 ${nOf(folderCount, 'folder')}` : ''}${isDeleted ? ' \u00b7 deleted' : ''}`)),
        isDeleted
          ? el('button', { class:'btn btn-ghost btn-sm', title:'Bring this subject back', style:'padding:2px 10px;font-size:12px', onclick: () => { const r = restoreSubject(key); if (!r.ok) { showToast(r.error); return; } onChange(); } }, '\u21a9 Restore')
          : el('button', { class:'btn btn-ghost btn-sm', title:'Edit subject','aria-label':`Edit subject ${s.name}`, style:'padding:2px 8px;font-size:12px', onclick: () => openSubjectModal(key) }, '\u270e'),
        isDeleted ? null : el('button', { class:'btn btn-ghost btn-sm', title:`Delete ${s.name}`, style:'padding:2px 8px;font-size:12px', onclick: () => openDeleteSubjectModal(key) }, '\ud83d\uddd1')
      );
      subjectList.appendChild(row);
    });
  }
  renderSubjectEditor();

  const addSubjectBtn = btn('+ Add Subject', 'primary', { onclick: () => openSubjectModal(null) });
  if (!embedded) addSubjectBtn.id = 'tutorial-target-add-subject';
  subjectsCard.appendChild(el('div', { style:'display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;align-items:center' },
    addSubjectBtn,
    el('span', { class:'u-muted-11' }, 'Defaults come from shared.js\u2019s SUBJECTS; anything you add or change is stored with your own data.')));
  subjectsCard._scRefresh = renderSubjectEditor;
  return subjectsCard;
}

// ── Settings-panel modals ───────────────────────────────────────────────────
// App-wide pattern for "places that redirect to Settings": instead of
// navigating away (and landing on the full default Settings page, losing the
// current context), a cross-link opens the target panel INSIDE a modal — the
// real, live controls — with a footer button that opens the full Settings
// page in a new tab for everything else. Panels without a modal builder fall
// back to the new-tab deep link directly. The scratchpad uses the same
// pattern with its ⋯ popover as the "modal" (see dashboard-scratchpad.js).
const SETTINGS_PANEL_MODALS = {
  subjects: {
    title: scLbl('book','Manage Subjects'),
    cta: 'Open full Settings',
    hint: 'The same editor Settings shows — changes save as you go.',
    build: opts => scBuildSubjectsCard(opts),
  },
};
function openSettingsPanelModal(key) {
  const canon = scSettingsPanelKey(key);
  const spec = SETTINGS_PANEL_MODALS[canon];
  if (!spec) { openSettingsInNewTab(canon); return; }
  openModal(spec.title, body => {
    let card = null;
    const refreshHost = () => {
      try { renderSidebar(); } catch (e) {}
      try {
        if (typeof state !== 'undefined' && state.view && state.view !== 'settings') renderView(state.view);
      } catch (e) {}
    };
    card = spec.build({
      embedded: true,
      onChange: () => { if (card && typeof card._scRefresh === 'function') card._scRefresh(); refreshHost(); },
    });
    body.appendChild(card);
    body.appendChild(el('div', { class: 'settings-modal-foot',
      style: 'display:flex;align-items:center;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid var(--border)' },
      el('span', { class: 'u-muted-11', style: 'flex:1' }, spec.hint),
      btn(spec.cta, 'ghost', { title: 'Open the full Settings page in a new tab',
        onclick: () => openSettingsInNewTab(canon) })));
  });
}

function renderSettings(c) {
  function makeToggle(label,desc,key){
    const knob=el('div',{class:'toggle-knob'});
    // A11y: the knob is a real switch — role="switch" + aria-checked expose
    // its state, aria-label names it (the visible label sits in a sibling
    // div, which alone gives the button no accessible name), and the desc
    // doubles as a tooltip. Kept in sync with the .on class on every flip.
    const sw=el('button',{type:'button',role:'switch',
      class:`toggle${state.settings[key]?' on':''}`,
      'aria-checked':String(!!state.settings[key]),
      'aria-label':label,title:desc||label,onclick:()=>{
      state.settings[key]=!state.settings[key];
      sw.classList.toggle('on',state.settings[key]);
      sw.setAttribute('aria-checked',String(!!state.settings[key]));
      if(key==='powerSaving') document.documentElement.classList.toggle('power-saving',state.settings[key]);
      if(key==='dyslexia') document.documentElement.classList.toggle('dyslexia-mode',state.settings[key]);
      if(key==='highContrast') document.documentElement.classList.toggle('a11y-high-contrast',state.settings[key]);
      scheduleSave();
    }},knob);
    return el('div',{class:'toggle-row'},el('div',{class:'toggle-info'},el('div',{class:'toggle-label'},label),desc?el('div',{class:'toggle-desc'},desc):null),sw);
  }
  function makeRange(label,key,min,max,color){
    const valSpan=el('span',{},String(state.settings[key]||0));
    const input=el('input',{type:'range','aria-label':label.replace(/[:\s]+$/,''),min:String(min),max:String(max),value:String(state.settings[key]),style:`accent-color:${color}`,oninput:e=>{ state.settings[key]=Number(e.target.value); valSpan.textContent=e.target.value; scheduleSave(); }});
    return el('div',{style:'padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.05)'},el('div',{style:'font-size:13px;font-weight:600;margin-bottom:2px;display:flex;gap:6px'},label,valSpan),input);
  }

  /** Panel header row with a 🔗 button that copies a deep link straight to
   *  this section (#settings/<key> — see scSettingsApplyHash below). */

  const grid=el('div',{class:'grid-2'});
  const helpCard=el('div',{class:'card',style:'padding:20px;margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap'},
    el('div',{},
      el('div',{style:'font-weight:800;margin-bottom:4px'},scLbl('help','Help')),
      el('div',{style:'font-size:12px;color:var(--muted)'},'Rewatch the guided walkthrough: subjects, decks, flashcards, studying, the sidebar and the shortcuts. It builds a real practice deck as it goes \u2014 you can keep it or discard it at the end.')
    ),
    btn('Replay tutorial','primary',{onclick:()=>startTutorial(0,'replay')}),
    el('div',{style:'font-size:12px;color:var(--muted);margin-top:14px'},
      'Legal: ',
      el('a',{href:'../privacy/',style:'color:var(--blue)'},'Privacy Policy'),' · ',
      el('a',{href:'../terms/',style:'color:var(--blue)'},'Terms of Service'),' · ',
      el('a',{href:'../cookies/',style:'color:var(--blue)'},'Cookies Policy'))
  );


  // ── 1. 📚 Study & Scheduling — the SRS engine and session-shaping knobs ──
  const studyCard=el('div',{class:'card',style:'padding:20px'},panelHeader(scLbl('books','Study & Scheduling'),'study','var(--pink)'));
  const algoSel=el('select',{class:'u-input','aria-label':'SRS scheduling algorithm',onchange:e=>{ state.settings.algorithm=e.target.value; scheduleSave(); }});
  [['fsrs','FSRS (Recommended)'],['sm2','SM-2 (Classic)'],['crucible','Crucible (Adaptive, in-house)']].forEach(([v,t])=>{ const o=el('option',{value:v,class:'u-bg'},t); if(state.settings.algorithm===v)o.selected=true; algoSel.appendChild(o); });
  // ── Crucible learning profile: calibration state + weak-word map ──
  const prof0 = state.adaptive || (state.adaptive = scCrucibleDefaults());
  const calibNow = Math.min(prof0.samples||0, CRUCIBLE_MIN_GLOBAL_SAMPLES);
  const weakWords = scCrucibleWeakWords(prof0, 8);
  const profWrap = el('div',{style:'padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.05)'});
  profWrap.append(
    el('div',{style:'display:flex;align-items:center;justify-content:space-between;gap:10px'},
      el('div',{style:'font-size:13px;font-weight:600'},'Learning profile (Crucible)'),
      el('div',{style:'font-size:11px;color:var(--muted)'}, scCrucibleCalibrated(prof0)?'calibrated':'calibrating')),
    el('div',{style:'height:6px;border-radius:3px;background:rgba(255,255,255,0.08);overflow:hidden;margin:8px 0'},
      el('div',{style:`height:100%;width:${Math.round(100*calibNow/CRUCIBLE_MIN_GLOBAL_SAMPLES)}%;background:var(--grad);transition:width .4s ease`})),
    el('div',{style:'font-size:11px;color:var(--muted);line-height:1.6'},
      scCrucibleCalibrated(prof0)
        ? `${prof0.samples} valid samples · ${prof0.anomalies||0} anomalies filtered · personalisation active while Crucible is the selected algorithm.`
        : `Personalisation stays off until ${CRUCIBLE_MIN_GLOBAL_SAMPLES} valid reviews exist (now ${prof0.samples||0}) — until then sessions schedule exactly like the base algorithm, so early data can’t bias it.`),
    weakWords.length ? el('div',{style:'margin-top:10px'},
      el('div',{style:'font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin-bottom:6px'},'Words you miss most — tested more often'),
      el('div',{style:'display:flex;gap:6px;flex-wrap:wrap'}, ...weakWords.map(w=>el('span',{style:'font-size:11px;padding:3px 9px;border-radius:99px;background:rgba(var(--pink-rgb),0.10);border:1px solid rgba(var(--pink-rgb),0.3);color:var(--pink)'}, `${w.word} · ${Math.round(w.rate*100)}%`)))) : null,
    el('div',{style:'margin-top:10px'},
      btn('Reset profile','ghost',{small:true,onclick:()=>{ confirmDestructive('Reset learning profile?',
        'All Crucible difficulty estimates, weak-word stats and timing baselines will be discarded. Decks, cards and review history are untouched.',
        'Reset', ()=>{ state.adaptive = scCrucibleDefaults(); scheduleSave(); renderView('settings'); showToast('Learning profile reset 🗑️'); }); }}))
  );
  studyCard.append(
    el('div',{style:'padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.05)'},el('div',{style:'display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px'},el('div',{style:'font-size:13px;font-weight:600'},'SRS Algorithm'),makeHelpBtn('FSRS vs SM-2 vs Crucible — how reviews get scheduled', ()=>openAlgorithmHelp(), false)),algoSel, profWrap),
    makeToggle('Auto-suspend leeches','Suspend cards after too many lapses','autoSuspend'),
    makeRange('Daily Review Goal: ','dailyGoal',5,100,'var(--blue)'),
    makeRange('New Cards Per Day: ','newCardsPerDay',1,50,'var(--pink)'),
    makeRange('Leech Threshold: ','leechThreshold',3,20,'#FB923C'),
    makeRange('Gap density %: ','gapPercent',5,100,'#34D399'),
    makeRange('Max gaps per card: ','gapMax',1,8,'#34D399'),
    makeRange('Auto-next countdown (s, 0 = manual): ','autoNextSeconds',0,30,'var(--blue)'));

  // ── Day boundary: timezone in which streaks / daily goal / history roll over ──
  const tzWrap=el('div',{style:'padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.05)'});
  const tzPreview=el('span',{style:'color:var(--muted);font-size:11px;margin-left:6px'},`(today: ${today()})`);
  const tzSel=el('select',{class:'u-input',style:'margin-top:6px','aria-label':'Day boundary timezone'});
  let tzSupported=[];
  try { tzSupported = typeof Intl.supportedValuesOf==='function' ? Intl.supportedValuesOf('timeZone') : []; } catch(e){}
  const tzCur=state.settings.dayTimezone||'utc';
  [['utc','UTC (default)'],['local','System local time']]
    .concat(tzSupported.map(z=>[z,z.replace(/_/g,' ')]))
    .forEach(([v,t])=>{ const o=el('option',{value:v,class:'u-bg'},t); if(v===tzCur) o.selected=true; tzSel.appendChild(o); });
  if(!tzSel.querySelector(`option[value="${CSS.escape(tzCur)}"]`)){
    const o=el('option',{value:tzCur,class:'u-bg'},tzCur); o.selected=true; tzSel.appendChild(o);
  }
  tzSel.addEventListener('change',()=>{
    state.settings.dayTimezone=tzSel.value; scheduleSave();
    tzPreview.textContent=`(today: ${today()})`;
  });
  tzWrap.append(
    el('div',{style:'font-size:13px;font-weight:600;display:flex;gap:6px;align-items:baseline'},scLbl('globe','Day boundary timezone'),tzPreview),
    el('div',{style:'font-size:11px;color:var(--muted);margin:2px 0 6px'},'Streaks, the daily goal and review history roll over at midnight in this zone instead of UTC.'),
    tzSel);
  studyCard.appendChild(tzWrap);

  // ── 5. ♿ Accessibility & Notifications — display/sound assists + reminders ──
  const a11yCard=el('div',{class:'card',style:'padding:20px'},panelHeader(scLbl('accessibility','Accessibility & Notifications'),'accessibility','var(--blue)'));
  a11yCard.append(
    makeToggle(scLbl('type','Dyslexia-Friendly Mode'),'Wider letter/word/line spacing and an evenly-spaced font throughout the app','dyslexia'),
    makeToggle(scLbl('contrast','High Contrast'),'Boost text contrast and border visibility on top of your current theme','highContrast'),
    makeToggle('Power Saving Mode','Disables animations and visual effects for better performance','powerSaving'),
    makeToggle('Text-to-Speech','Read cards aloud during study','tts'),
    makeToggle('Push Notifications','Daily review reminders','notifications')
  );

  // ── 7b. 📄 SMgen Sheets — how imported / AI-built SMgen study sheets are rendered to PDF ──
  // Stored as state.settings.smgenRender (same shape as SMgen.appearance.defaultSettings(), which is what the
  // Library normalises it with at render time — so a stale or hand-edited value can never reach the engine).
  // This page doesn't load the SMgen engine, hence the small inline default.
  const smgenCard=el('div',{class:'card',style:'padding:20px'},panelHeader(scLbl('file-text','SMgen Sheets'),'smgen','var(--blue)'));
  (function buildSmgenCard(){
    const D=()=>({v:1,themeSync:{enabled:false,paper:'theme'},overrides:{enabled:false,page:{margins:null,gutter:null,gap:null,boxPadding:null,columns:null,boxes:null},density:null},performance:{preset:'default',fill:null,polish:null,shuffleWindow:null,autoSpan:null}});
    // Fill in any missing keys IN PLACE (never replace existing nested objects: controls hold references to them).
    const fillMissing=(t,d)=>{ for(const k of Object.keys(d)){ if(d[k]&&typeof d[k]==='object'){ if(!t[k]||typeof t[k]!=='object')t[k]={}; fillMissing(t[k],d[k]); } else if(!(k in t))t[k]=d[k]; } return t; };
    const cur=()=>{ if(!state.settings.smgenRender||typeof state.settings.smgenRender!=='object')state.settings.smgenRender={}; return fillMissing(state.settings.smgenRender,D()); };
    const save=()=>{ scheduleSave(); };
    const sub=(t)=>el('div',{style:'font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin:16px 0 8px'},t);
    const hint=(t)=>el('div',{style:'font-size:11px;color:var(--muted);margin-top:6px'},t);
    const toggle=(label,desc,get,set)=>{
      const sw=el('button',{type:'button',role:'switch',class:'toggle'+(get()?' on':''),'aria-checked':String(!!get()),'aria-label':label,title:desc,onclick:()=>{ set(!get()); sw.classList.toggle('on',!!get()); sw.setAttribute('aria-checked',String(!!get())); save(); refresh(); }},el('div',{class:'toggle-knob'}));
      return el('div',{class:'toggle-row'},el('div',{class:'toggle-info'},el('div',{class:'toggle-label'},label),el('div',{class:'toggle-desc'},desc)),sw);
    };
    const select=(label,opts,get,set)=>{
      const sel=el('select',{class:'u-input','aria-label':label,onchange:e=>{ set(e.target.value===''?null:e.target.value); save(); }});
      opts.forEach(([v,t])=>{ const o=el('option',{value:v,class:'u-bg'},t); if(String(get()===null?'':get())===v)o.selected=true; sel.appendChild(o); });
      return el('label',{style:'display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--muted)'},label,sel);
    };
    const mm=(label,key,max)=>{
      const c=cur().overrides.page, inp=el('input',{type:'number',class:'u-input','aria-label':label+' (mm)',min:'0',max:String(max),step:'0.5',placeholder:'doc',style:'width:80px',value:c[key]===null?'':String(parseFloat(c[key])),
        oninput:e=>{ const v=e.target.value; if(v===''){ c[key]=null; inp.style.borderColor=''; save(); return; } const n=Number(v); if(n>=0&&n<=max){ c[key]=n+'mm'; inp.style.borderColor=''; save(); } else inp.style.borderColor='rgba(239,68,68,0.6)'; }});
      return el('label',{style:'display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--muted)'},label+' (mm)',inp);
    };
    const tri=[['','Preset / doc'],['true','On'],['false','Off']];
    const triGet=(o,k)=>o[k]===null?'':String(o[k]), triSet=(o,k)=>v=>{ o[k]=v===null?null:v==='true'; };
    const body=el('div');
    function refresh(){
      body.replaceChildren();
      const c=cur();
      body.append(
        toggle('Match my SCIMA theme','Colour imported and AI-built sheets with your current Appearance theme (including scheduled themes). Mono, ink-saver and dyslexia sheets keep their own colours',()=>c.themeSync.enabled,v=>{ c.themeSync.enabled=v; })
      );
      if(c.themeSync.enabled) body.append(el('div',{style:'padding:6px 0 4px'},select('Page background',[['theme','Theme background (dark themes use a lot of ink)'],['white','Keep white — print-friendly']],()=>c.themeSync.paper,v=>{ c.themeSync.paper=v==='white'?'white':'theme'; })));
      body.append(sub('Rendering overrides'),toggle('Override sheet layout','Replace the document’s own margins, padding and columns. Blank fields keep the sheet’s value',()=>c.overrides.enabled,v=>{ c.overrides.enabled=v; }));
      if(c.overrides.enabled){
        const p=c.overrides.page;
        body.append(
          el('div',{style:'display:flex;gap:12px;flex-wrap:wrap;margin:6px 0'},mm('Margins','margins',40),mm('Gutter','gutter',20),mm('Block gap','gap',15),mm('Box padding','boxPadding',10)),
          el('div',{style:'display:flex;gap:12px;flex-wrap:wrap;margin:6px 0'},
            select('Columns',[['','Sheet'],['1','1'],['2','2'],['3','3'],['4','4'],['5','5'],['6','6'],['auto','Auto']],()=>p.columns,v=>{ p.columns=v===null?null:(v==='auto'?'auto':Number(v)); }),
            select('Density',[['','Sheet'],['comfortable','Comfortable'],['compact','Compact'],['dense','Dense']],()=>c.overrides.density,v=>{ c.overrides.density=v; }),
            select('Boxes',tri.map(([a,b])=>[a,a===''?'Sheet':b]),()=>triGet(p,'boxes'),triSet(p,'boxes'))),
          hint('If your padding makes a sheet miss its page target, it is rendered without the layout overrides instead of failing.'));
      }
      const f=c.performance;
      body.append(sub('Performance'),
        el('div',{style:'display:flex;gap:12px;flex-wrap:wrap;margin:6px 0'},
          select('Preset',[['default','Default — best layout'],['fast','Fast — no fill, no polish (≈10× quicker)'],['fastest','Fastest — also fixed 3 columns']],()=>f.preset,v=>{ f.preset=v||'default'; }),
          select('Fill pages',tri,()=>triGet(f,'fill'),triSet(f,'fill')),
          select('Polish layout',tri,()=>triGet(f,'polish'),triSet(f,'polish')),
          select('Auto-widen blocks',tri,()=>triGet(f,'autoSpan'),triSet(f,'autoSpan'))),
        hint('Fill and polish tidy the page layout and account for nearly all render time; turning them off keeps the same page count.'));
      body.append(el('div',{style:'margin-top:14px'},btn([scIcon('rotate-ccw'),' Reset SMgen settings'],'ghost',{onclick:()=>{ state.settings.smgenRender=D(); save(); refresh(); }})));
    }
    smgenCard.append(el('div',{style:'font-size:12px;color:var(--muted);margin-bottom:6px'},'How .smgen sheets you import, and cram sheets the AI builds, are rendered to PDF. Applies to sheets added from now on.'),body);
    refresh();
  })();

  // ── 7. 📖 Library & Reading — the reader's language/definition options ──
  const libraryCard=el('div',{class:'card',style:'padding:20px'},panelHeader(scLbl('book-open','Library & Reading'),'library','var(--blue)'));
  const defineLangSel=el('select',{class:'u-input','aria-label':'Define target language',onchange:e=>{ state.settings.defineLang=e.target.value; scheduleSave(); }});
  Object.entries(LANGS).forEach(([code,name])=>{ const o=el('option',{value:code,class:'u-bg'},name); if((state.settings.defineLang||'en')===code)o.selected=true; defineLangSel.appendChild(o); });
  libraryCard.append(
    el('div',{style:'padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.05)'},
      el('div',{style:'font-size:13px;font-weight:600;margin-bottom:2px'},scLbl('search','Define Target Language')),
      el('div',{style:'font-size:11px;color:var(--muted);margin-bottom:8px'},'Smart Definition translates terms into this language if they aren\u2019t already in it'),
      defineLangSel
    ),
    makeToggle(scLbl('translate','Show Pinyin'),'Display Mandarin pinyin when selecting Chinese characters while reading','showPinyin'),
    makeToggle(scLbl('refresh','Auto-load PDF Pages'),'While reading a PDF, load the next pages automatically when you get within a page of the end, instead of pressing Load more','pdfAutoLoad'),
    makeToggle(scLbl('book-open','Two-Page Spread'),'Show PDFs as facing pages (also switchable from the reader header). Desktop only','pdfSpread'),
    makeToggle('Cover Page Alone','In a spread, show page 1 on its own so even pages sit on the left, like a printed book','pdfSpreadCover'),
    makeToggle(scLbl('sparkles','Recover Math from PDFs'),'When importing a PDF, rebuild equations in the extracted text as LaTeX where the file allows it. Applies to newly imported PDFs; existing sources keep their text','pdfRecoverMath'),
    makeToggle(scLbl('type','Single-Word Definitions'),'For a single word in a spaced script (Latin, Cyrillic, Arabic, etc.), show a definition in its own language instead of translating it','singleWordDefinition'),
    (()=>{
      const wrap=el('div',{style:'display:flex;align-items:center;justify-content:space-between;padding:14px 0;border-top:1px solid rgba(255,255,255,0.05);margin-top:4px;gap:10px;flex-wrap:wrap'});
      const lbl=el('div',{},
        el('div',{style:'font-size:13px;font-weight:600'},scLbl('bookmark','Open book at…')),
        el('div',{style:'font-size:11px;color:var(--muted);margin-top:2px'},'Where to resume when re-opening a source')
      );
      const sel=el('select',{style:'padding:5px 10px;border-radius:7px;background:rgba(255,255,255,0.06);border:1px solid var(--border);color:var(--text);font-size:12px;font-family:inherit;cursor:pointer'});
      [['auto','Last position (auto)'],['manual','Furthest manual bookmark']].forEach(([v,t])=>{
        const o=el('option',{value:v,class:'u-bg'},t);
        if((state.settings.bookmarkRestore||'auto')===v) o.selected=true;
        sel.appendChild(o);
      });
      sel.addEventListener('change',()=>{ state.settings.bookmarkRestore=sel.value; scheduleSave(); });
      wrap.append(lbl,sel);
      return wrap;
    })());

  // ── 6. 🤖 AI & Integrations — the local LLM endpoint ──────
  const aiCard=el('div',{class:'card',style:'padding:20px'},
    panelHeader(scLbl('robot','AI & Integrations'),'ai','var(--blue)'),
    el('div',{style:'font-size:12px;color:var(--muted);margin-bottom:14px'},'AI Card Generation: generate flashcards from pasted text using a local LLM server on your own machine — nothing is sent to a hosted API, and there\u2019s no API key to store. Works with LM Studio, Ollama\u2019s OpenAI-compatible endpoint, llama.cpp server, or anything else that speaks the OpenAI chat-completions format.')
  );
  const endpointInput=el('input',{type:'text',class:'u-input',placeholder:'http://127.0.0.1:1234',value:state.settings.aiEndpoint||'',
    oninput:e=>{ state.settings.aiEndpoint=e.target.value.trim(); scheduleSave(); }});
  const modelInput=el('input',{type:'text',class:'u-input',placeholder:'Leave blank to use whatever model is currently loaded',value:state.settings.aiModel||'',
    oninput:e=>{ state.settings.aiModel=e.target.value.trim(); scheduleSave(); }});
  const testStatus=el('div',{style:'font-size:12px;margin-top:8px'});
  const testBtn=btn('Test Connection','ghost',{onclick:async()=>{
    testBtn.disabled=true; const prevText=testBtn.textContent; testBtn.textContent='Testing…';
    testStatus.textContent=''; testStatus.style.color='var(--muted)';
    const result=await testAIConnection();
    testBtn.disabled=false; testBtn.textContent=prevText;
    if(result.ok){
      testStatus.style.color='#22c55e';
      testStatus.textContent=`✓ Connected${result.model?` — loaded model: ${result.model}`:''}`;
    } else {
      testStatus.style.color='#ef4444';
      testStatus.textContent=`✕ ${result.error}`;
    }
  }});
  aiCard.append(
    el('div',{style:'padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.05)'},
      el('div',{style:'font-size:13px;font-weight:600;margin-bottom:6px'},'Server Address'),
      endpointInput
    ),
    el('div',{style:'padding:14px 0;border-bottom:1px solid rgba(255,255,255,0.05)'},
      el('div',{style:'font-size:13px;font-weight:600;margin-bottom:6px'},'Model ID (optional)'),
      modelInput
    ),
    el('div',{style:'padding-top:14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap'},testBtn,testStatus)
  );

  // ✍️ Scratchpad defaults (spec §32) — persisted under state.settings.scratch
  // via dashboard-scratchpad.js's spSetting()/spSetSetting() (loaded before
  // this file on the settings route). Guarded so a stale cache without the
  // scratchpad module still renders the rest of Settings.
  const scratchCard = el('div', { class:'card', style:'padding:20px' });
  scratchCard.appendChild(panelHeader(scLbl('pen','Scratchpad'),'scratch','var(--blue)'));
  scratchCard.appendChild(el('div', { style:'font-size:12px;color:var(--muted);margin-bottom:10px' },
    'Defaults for the per-question drawing pad in study sessions. Pads are ephemeral — kept only while you answer a question, deleted the moment you answer it, and wiped when the session ends.'));
  if (typeof spSetting === 'function' && typeof SP_SWATCHES !== 'undefined') {
    const spRow = (label, desc, node) => scratchCard.appendChild(el('div', { style:'padding:12px 0;border-bottom:1px solid rgba(255,255,255,0.05)' },
      el('div', { style:'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap' },
        el('div', {},
          el('div', { style:'font-size:13px;font-weight:600' }, label),
          desc ? el('div', { style:'font-size:11px;color:var(--muted)' }, desc) : null),
        node)));
    const spToggle = (label, desc, key) => {
      const knob = el('div', { class:'toggle-knob' });
      const sw = el('button', { type:'button', role:'switch',
        class:`toggle${spSetting(key) ? ' on' : ''}`,
        'aria-label': label, 'aria-checked':String(!!spSetting(key)),
        onclick: () => {
        spSetSetting(key, !spSetting(key));
        sw.classList.toggle('on', !!spSetting(key));
        sw.setAttribute('aria-checked', String(!!spSetting(key)));
      }}, knob);
      spRow(label, desc, sw);
    };
    // Default pen color — quick swatches + custom picker
    const swatchRow = el('div', { style:'display:flex;gap:6px;flex-wrap:wrap;align-items:center' });
    const redrawSwatches = () => {
      swatchRow.innerHTML = '';
      for (const c of SP_SWATCHES) {
        swatchRow.appendChild(el('button', {
          type:'button', class:'sp-swatch' + (String(spSetting('color')).toLowerCase() === c.toLowerCase() ? ' active' : ''),
          'aria-label': `Default scratchpad color ${c}`, title: c, style:`background:${c}`,
          onclick: () => { spSetSetting('color', c); redrawSwatches(); },
        }));
      }
      swatchRow.appendChild(el('button', {
        type:'button', class:'sp-mini-btn', 'aria-label':'Custom default scratchpad color', title:'Custom color…',
        onclick: e => { try { openColorPicker(e.currentTarget, spSetting('color'), c => { spSetSetting('color', c); redrawSwatches(); }); } catch (err) {} },
      }, scIcon('palette')));
    };
    redrawSwatches();
    spRow('Default pen color', 'Applied to fresh pads and new strokes', swatchRow);
    // Default stroke width
    const widthRow = el('div', { style:'display:flex;gap:6px' });
    const redrawWidths = () => {
      widthRow.innerHTML = '';
      for (const w of SP_WIDTHS) {
        widthRow.appendChild(el('button', {
          type:'button', class:'sp-mini-btn' + (Number(spSetting('width')) === w ? ' active' : ''),
          'aria-label': `Default stroke width ${w} pixels`,
          onclick: () => { spSetSetting('width', w); redrawWidths(); },
        }, String(w)));
      }
    };
    redrawWidths();
    spRow('Default stroke width', 'Pen / shape outline thickness', widthRow);
    // Default background style
    const bgSel = el('select', { class:'u-input', style:'max-width:180px', 'aria-label':'Default scratchpad background', onchange: e => spSetSetting('bg', e.target.value) });
    for (const b of SP_BG_STYLES) {
      const o = el('option', { value: b.id }, b.label);
      if (spSetting('bg') === b.id) o.selected = true;
      bgSel.appendChild(o);
    }
    spRow('Default background', 'Paper style behind the drawing canvas', bgSel);
    // Ranges
    const SMOOTH_LABELS = ['Off', 'Light', 'Medium', 'Strong'];
    const spRange = (label, desc, key, min, max, step, fmtv) => {
      const valSpan = el('span', { style:'font-size:12px;color:var(--muted);min-width:56px;text-align:right' }, fmtv(spSetting(key)));
      const input = el('input', {
        type:'range', min:String(min), max:String(max), step:String(step), value:String(spSetting(key)),
        style:'accent-color:var(--blue);flex:1', 'aria-label': label,
        oninput: e => { const v = Number(e.target.value); spSetSetting(key, v); valSpan.textContent = fmtv(v); },
      });
      spRow(label, desc, el('div', { style:'display:flex;align-items:center;gap:10px;min-width:200px;flex:1' }, input, valSpan));
    };
    spRange('Stroke smoothing', 'Filters jitter out of freehand lines', 'smoothing', 0, 3, 1, v => SMOOTH_LABELS[v] || 'Medium');
    spRange('Undo history steps', 'How many undos a pad remembers', 'undoSteps', 20, 300, 20, v => `${v} steps`);
    // Toggles
    spToggle('Show grid on open', 'Start new pads with the background grid visible', 'gridVisible');
    spToggle('Snap to grid', 'Drawing and dragging snap to the (rotated) grid', 'snap');
    spToggle('Autosave while answering', 'Restore the pad if you close and reopen it on the same question', 'autosave');
    spToggle('Confirm before clearing', 'Ask before Clear pad wipes the drawing', 'confirmClear');
    spToggle('Open in fullscreen', 'The pad covers the whole window instead of docking to the side', 'fullscreen');
  }



  // ── 3. 🎨 Appearance & Theme — colours, presets, patterns + the theme
  //         schedule (its own card before the regrouping; the schedule is
  //         appearance, so it now lives here as a subsection). ──────────────
  const sched = state.settings.themeSchedule || DEFAULT_SCHEDULE;
  // ── Appearance ────────────────────────────────────────────────────────────
  const appearCard = el('div', { class:'card', style:'padding:20px' });
  appearCard.appendChild(panelHeader(scLbl('palette','Appearance & Theme'),'appearance','var(--blue)'));

  // Schedule-override notice
  if (sched.enabled && resolveScheduledTheme(sched, state.settings.customPresets)) {
    const scheduledNow = resolveScheduledTheme(sched, state.settings.customPresets);
    const matchKey = getAllPresets().find(p => p.theme.blue === scheduledNow.blue && p.theme.pink === scheduledNow.pink)?.name || 'scheduled';
    appearCard.appendChild(el('div', {
      style:'font-size:11px;color:var(--blue);background:rgba(var(--blue-rgb),0.08);border:1px solid rgba(var(--blue-rgb),0.2);border-radius:8px;padding:8px 12px;margin-bottom:14px;display:flex;align-items:center;gap:6px'
    }, scIcon('clock'), ` Schedule active — currently showing "${matchKey}" theme. Manual theme applies when schedule is off.`));
  }

  // ── Preset swatches (built-in + custom) ──────────────────────────────
  appearCard.appendChild(el('div', { style:'font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin-bottom:8px' }, 'Presets'));
  const presetRow = el('div', { style:'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px;align-items:center' });

  function renderPresetSwatches() {
    presetRow.innerHTML = '';
    getAllPresets().forEach(({ key, name, theme: preset, isCustom }) => {
      const active = state.settings.theme?.blue === preset.blue && state.settings.theme?.bg === preset.bg;
      const grad = `linear-gradient(135deg,${preset.blue||'#5BCEFA'},${preset.pink||'#F5A9B8'})`;
      const wrap = el('div', { style:'position:relative;flex-shrink:0' });
      const swatch = el('button', {
        title: name,
        style:`background:${grad};border:2px solid ${active?preset.blue:'transparent'};
          border-radius:99px;width:32px;height:32px;cursor:pointer;transition:all 0.15s;
          box-shadow:${active?`0 0 0 2px var(--bg),0 0 0 4px ${preset.blue}`:'none'}`,
        onclick: () => {
          const { name: _, ...colors } = preset;
          // Preset colours (bg/surface/text/muted/blue/pink) should replace the palette,
          // but borderColor/bgPattern are the user's own customisations and are orthogonal
          // to which preset is active — preserve them unless the preset itself overrides
          // them (built-in presets generally don't; 'highcontrast' deliberately sets
          // bgPattern:null, and custom presets snapshot the full theme including both).
          state.settings.theme = { ...DEFAULT_THEME, ...state.settings.theme, ...colors };
          applyThemeVars(state.settings.theme);
          scheduleSave(); renderView('settings'); renderSidebar();
        }
      });
      wrap.appendChild(swatch);
      // Delete button for custom presets
      if (isCustom) {
        const del = el('button', { title:'Delete preset', style:'position:absolute;top:-4px;right:-4px;width:14px;height:14px;border-radius:50%;background:rgba(239,68,68,0.9);border:none;cursor:pointer;color:#fff;font-size:9px;line-height:14px;text-align:center;padding:0', onclick: e => {
          e.stopPropagation();
          const idx = (state.settings.customPresets||[]).findIndex(p => p.key === key);
          if (idx < 0) return;
          const preset = state.settings.customPresets[idx];
          confirmDestructive('Delete preset?',
            `Are you sure you want to delete the preset "${name}"?`,
            'Delete', () => {
              state.settings.customPresets.splice(idx, 1);
              scheduleSave(); renderView('settings');
              undoToast(`Deleted preset "${name}" 🗑️`, () => {
                state.settings.customPresets.splice(Math.min(idx, state.settings.customPresets.length), 0, preset);
                scheduleSave(); renderView('settings');
                showToast('Preset restored ↩');
              });
            });
        }}, '×');
        wrap.appendChild(del);
      }
      presetRow.appendChild(wrap);
    });

    // "Save current as preset" button
    presetRow.appendChild(el('button', { class:'btn btn-ghost btn-sm', title:'Save current colours as a new preset','aria-label':'Save current colours as a new preset', style:'border-radius:99px;width:32px;height:32px;padding:0;font-size:16px;flex-shrink:0', onclick: () => {
      const name = prompt('Name for this preset:', 'My Preset');
      if (!name) return;
      const key = 'custom_' + Date.now();
      if (!state.settings.customPresets) state.settings.customPresets = [];
      state.settings.customPresets.push({ key, name, theme: { ...state.settings.theme } });
      scheduleSave(); renderView('settings');
    }}, '+'));
  }
  renderPresetSwatches();
  appearCard.appendChild(presetRow);

  // Export / import custom presets
  const presetIORow = el('div', { style:'display:flex;gap:8px;margin-bottom:18px;flex-wrap:wrap' });
  presetIORow.appendChild(el('button', { class:'btn btn-ghost btn-sm', onclick: () => {
    const presets = state.settings.customPresets || [];
    const hasImages = presets.some(p => p.theme?.bgPattern?.type === 'image' && p.theme.bgPattern.imageDataUrl);
    // Strip image data URLs from export by default — they can be MBs each and don't survive JSON share well
    const exportable = presets.map(p => {
      if (!p.theme?.bgPattern?.imageDataUrl) return p;
      return { ...p, theme: { ...p.theme, bgPattern: { ...p.theme.bgPattern, imageDataUrl: null, _imageStripped: true } } };
    });
    const data = JSON.stringify({ scima_presets: exportable }, null, 2);
    const a = document.createElement('a');
    a.href = 'data:application/json,' + encodeURIComponent(data);
    a.download = 'scima-presets.json'; a.click();
    if (hasImages) showToast('Note: image backgrounds were stripped from export (file size)');
  }}, [scIcon('upload'),' Export presets']));
  const presetImportInput = el('input', { type:'file', accept:'.json', style:'display:none', onchange: async e => {
    try {
      const data = JSON.parse(await e.target.files[0].text());
      const imported = data.scima_presets || (Array.isArray(data) ? data : []);
      if (!imported.length) { showToast('No presets found in file'); return; }
      const existing = new Set((state.settings.customPresets||[]).map(p=>p.key));
      let added = 0;
      imported.forEach(p => { if (p.key && p.name && p.theme && !existing.has(p.key)) { state.settings.customPresets.push(p); added++; } });
      scheduleSave(); showToast(`Imported ${added} preset${added!==1?'s':''} ✓`); renderView('settings');
    } catch { showToast('Could not read preset file'); }
    presetImportInput.value = '';
  }});
  presetIORow.appendChild(el('button', { class:'btn btn-ghost btn-sm', onclick: () => presetImportInput.click() }, [scIcon('download'),' Import presets']));
  presetIORow.appendChild(presetImportInput);
  appearCard.appendChild(presetIORow);

  // ── Per-group colour pickers ──────────────────────────────────────────
  appearCard.appendChild(el('div', { style:'font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin-bottom:8px' }, 'Colours'));
  const colourGroups = [
    { key:'bg',      label:'Background',   desc:'Main page background'               },
    { key:'surface', label:'Surface',       desc:'Cards & panels'                     },
    { key:'text',    label:'Text',          desc:'Primary text colour'                },
    { key:'muted',   label:'Muted text',    desc:'Secondary / caption text'           },
    { key:'blue',    label:'Gradient 1',    desc:'Primary accent & gradient start'    },
    { key:'pink',    label:'Gradient 2',    desc:'Secondary accent & gradient end'    },
  ];
  const pickerGrid = el('div', { style:'display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:18px' });
  colourGroups.forEach(({ key, label, desc }) => {
    const currentVal = (state.settings.theme || DEFAULT_THEME)[key] || DEFAULT_THEME[key];
    const swatch = mkColorSwatch(currentVal, hex => {
      if (!state.settings.theme) state.settings.theme = { ...DEFAULT_THEME };
      state.settings.theme[key] = hex;
      applyThemeVars(state.settings.theme);
      scheduleSave();
    });
    pickerGrid.appendChild(el('div', { style:'display:flex;align-items:center;gap:10px;padding:10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' },
      swatch,
      el('div', {},
        el('div', { style:'font-size:12px;font-weight:700' }, label),
        el('div', { style:'font-size:10px;color:var(--muted)' }, desc)
      )
    ));
  });
  appearCard.appendChild(pickerGrid);

  // ── Background pattern picker ─────────────────────────────────────────
  appearCard.appendChild(el('div', { style:'font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin-bottom:8px' }, 'Background Pattern'));

  const patternSection = el('div', { style:'margin-bottom:16px' });
  const curPattern = state.settings.theme?.bgPattern || { type:'none', opacity:0.14, scale:1 };

  function updatePattern(patch) {
    if (!state.settings.theme) state.settings.theme = { ...DEFAULT_THEME };
    if (!state.settings.theme.bgPattern || state.settings.theme.bgPattern.type === 'none') {
      state.settings.theme.bgPattern = { type:'none', opacity:0.14, scale:1, ...patch };
    } else {
      Object.assign(state.settings.theme.bgPattern, patch);
    }
    applyThemeVars(state.settings.theme);
    scheduleSave();
  }

  // Pattern type buttons — SVG presets + custom image
  const patternTiles = el('div', { style:'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px' });
  Object.entries(BG_PATTERNS).forEach(([type, def]) => {
    const isActive = (curPattern.type||'none') === type;
    patternTiles.appendChild(el('button', {
      title: def.name,
      class: `btn btn-sm ${isActive ? 'btn-primary' : 'btn-ghost'}`,
      style: 'font-size:11px;padding:5px 10px;',
      onclick: () => {
        if (!state.settings.theme) state.settings.theme = { ...DEFAULT_THEME };
        if (type === 'none') {
          state.settings.theme.bgPattern = null;
        } else if (type === 'image') {
          // Don't wipe the image if already selected — just re-select
          if (curPattern.type !== 'image') {
            state.settings.theme.bgPattern = { type:'image', opacity:0.5, scale:1, imageSize:null, imageDataUrl: curPattern.imageDataUrl||null };
          }
        } else {
          state.settings.theme.bgPattern = { type, opacity: curPattern.opacity||0.14, scale: curPattern.scale||1 };
        }
        applyThemeVars(state.settings.theme);
        scheduleSave(); renderView('settings');
      }
    }, def.name));
  });
  patternSection.appendChild(patternTiles);

  const isImagePattern = curPattern.type === 'image';
  const hasSvgPattern  = curPattern.type && curPattern.type !== 'none' && !isImagePattern;

  // ── Custom image controls (shown only when type === 'image') ─────────
  if (isImagePattern) {
    const imgBox = el('div', { style:'padding:14px;border-radius:12px;background:rgba(255,255,255,0.04);border:1px solid var(--border);margin-bottom:12px' });

    // Preview thumbnail if an image is loaded
    if (curPattern.imageDataUrl) {
      const thumb = el('div', { style:`height:80px;border-radius:8px;background:url("${curPattern.imageDataUrl}") center/cover no-repeat;margin-bottom:10px;border:1px solid var(--border);position:relative;overflow:hidden` });
      const removeBtn = el('button', { style:'position:absolute;top:6px;right:6px;background:rgba(0,0,0,0.7);border:none;border-radius:6px;color:#fff;font-size:11px;padding:3px 8px;cursor:pointer', onclick: () => {
        updatePattern({ imageDataUrl: null });
        renderView('settings');
      }}, '× Remove');
      thumb.appendChild(removeBtn);
      imgBox.appendChild(thumb);
    } else {
      imgBox.appendChild(el('div', { style:'font-size:12px;color:var(--muted);margin-bottom:10px;text-align:center;padding:16px 0' }, 'No image selected — upload or paste a URL below'));
    }

    // Upload button
    const fileIn = el('input', { type:'file', accept:'image/*', style:'display:none', onchange: e => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) { showToast('Image must be under 2 MB'); return; }
      const reader = new FileReader();
      reader.onload = ev => { updatePattern({ imageDataUrl: ev.target.result }); renderView('settings'); };
      reader.readAsDataURL(file);
    }});
    const uploadBtn = btn([scIcon('upload'),' Upload image'], 'ghost', { onclick: () => fileIn.click(), style:'width:100%;margin-bottom:8px' });

    // URL paste
    const urlRow = el('div', { style:'display:flex;gap:6px;margin-bottom:10px' });
    const urlInput = el('input', { type:'text', placeholder:'https://… or data:image/…', style:'flex:1;padding:7px 10px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:var(--text);font-size:12px;font-family:inherit;outline:none' });
    const urlApply = btn('Use', 'ghost', { onclick: () => {
      const url = urlInput.value.trim();
      if (!url) return;
      if (!url.startsWith('http') && !url.startsWith('data:')) { showToast('Enter a valid http(s) or data: URL'); return; }
      // For http URLs we proxy through the browser's fetch (extension context has no CORS issues)
      if (url.startsWith('http')) {
        fetch(url).then(r => r.blob()).then(blob => {
          if (blob.size > 2 * 1024 * 1024) { showToast('Image at that URL is over 2 MB'); return; }
          const reader = new FileReader();
          reader.onload = ev => { updatePattern({ imageDataUrl: ev.target.result }); renderView('settings'); };
          reader.readAsDataURL(blob);
        }).catch(() => showToast('Could not load image from that URL'));
      } else {
        updatePattern({ imageDataUrl: url }); renderView('settings');
      }
    }});
    urlRow.append(urlInput, urlApply);

    // Image size mode
    const sizeModeRow = el('div', { style:'display:flex;gap:6px;margin-bottom:10px' });
    [['tile','Tile'],['cover','Cover'],['contain','Contain']].forEach(([val, label]) => {
      const active = (curPattern.imageSize||'tile') === val;
      sizeModeRow.appendChild(el('button', {
        class: `btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}`,
        style:'font-size:11px;flex:1',
        onclick: () => { updatePattern({ imageSize: val === 'tile' ? null : val }); renderView('settings'); }
      }, label));
    });

    // Opacity slider (image)
    const imgOpVal = el('span', { style:'min-width:32px;font-size:11px;color:var(--muted);text-align:right' }, Math.round((curPattern.opacity??0.5)*100)+'%');
    const imgOpSlider = el('input', { type:'range', min:'5', max:'100', value:String(Math.round((curPattern.opacity??0.5)*100)),
      oninput: e => { imgOpVal.textContent = e.target.value+'%'; updatePattern({ opacity: Number(e.target.value)/100 }); }
    });

    // Scale slider (only for tile mode)
    let scaleRow = null;
    if (!curPattern.imageSize) {
      const imgScVal = el('span', { style:'min-width:32px;font-size:11px;color:var(--muted);text-align:right' }, (curPattern.scale??1).toFixed(1)+'×');
      const imgScSlider = el('input', { type:'range', min:'10', max:'1000', value:String(Math.round((curPattern.scale??1)*100)),
        oninput: e => { imgScVal.textContent = (Number(e.target.value)/100).toFixed(1)+'×'; updatePattern({ scale: Number(e.target.value)/100 }); }
      });
      scaleRow = el('div', { style:'padding:10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border);margin-top:8px' },
        el('div', { style:'display:flex;justify-content:space-between;font-size:11px;font-weight:600;margin-bottom:4px' }, 'Tile size', imgScVal),
        imgScSlider
      );
    }

    imgBox.append(
      fileIn, uploadBtn, urlRow,
      el('div', { style:'font-size:11px;font-weight:600;margin-bottom:6px' }, 'Display mode'), sizeModeRow,
      el('div', { style:'padding:10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' },
        el('div', { style:'display:flex;justify-content:space-between;font-size:11px;font-weight:600;margin-bottom:4px' }, 'Opacity', imgOpVal),
        imgOpSlider
      ),
      ...(scaleRow ? [scaleRow] : [])
    );
    patternSection.appendChild(imgBox);
  }

  // ── SVG pattern sliders (opacity + scale) ────────────────────────────
  if (hasSvgPattern) {
    const opVal   = el('span', { style:'min-width:30px;font-size:11px;color:var(--muted);text-align:right' }, Math.round((curPattern.opacity??0.14)*100)+'%');
    const scVal   = el('span', { style:'min-width:30px;font-size:11px;color:var(--muted);text-align:right' }, (curPattern.scale??1).toFixed(1)+'×');
    const opSlider = el('input', { type:'range', min:'2', max:'60', value:String(Math.round((curPattern.opacity??0.14)*100)),
      oninput: e => { opVal.textContent = e.target.value+'%'; updatePattern({ opacity: Number(e.target.value)/100 }); }
    });
    const scSlider = el('input', { type:'range', min:'30', max:'300', value:String(Math.round((curPattern.scale??1)*100)),
      oninput: e => { scVal.textContent = (Number(e.target.value)/100).toFixed(1)+'×'; updatePattern({ scale: Number(e.target.value)/100 }); }
    });
    patternSection.appendChild(el('div', { style:'display:grid;grid-template-columns:1fr 1fr;gap:10px' },
      el('div', { style:'padding:10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' },
        el('div', { style:'display:flex;justify-content:space-between;font-size:11px;font-weight:600;margin-bottom:4px' }, 'Opacity', opVal),
        opSlider
      ),
      el('div', { style:'padding:10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' },
        el('div', { style:'display:flex;justify-content:space-between;font-size:11px;font-weight:600;margin-bottom:4px' }, 'Scale', scVal),
        scSlider
      )
    ));
    // Pattern color picker
    const patColSwatch = mkColorSwatch(curPattern.color || state.settings.theme?.text || DEFAULT_THEME.text, hex => updatePattern({ color: hex }));
    patternSection.appendChild(el('div', { style:'display:flex;align-items:center;gap:10px;margin-top:10px;padding:10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' },
      el('div', { style:'font-size:11px;font-weight:600;flex:1' }, 'Pattern Color',
        el('div', { style:'font-size:10px;font-weight:400;color:var(--muted)' }, 'Defaults to the text colour so it stays visible on any preset')),
      btn('Auto', 'ghost', { small:true, title:'Follow the theme text colour',
        onclick: () => { updatePattern({ color: null }); renderView('settings'); } }),
      patColSwatch
    ));
  }
  appearCard.appendChild(patternSection);

  // ── Border color picker ───────────────────────────────────────────────────
  const curBorder = state.settings.theme?.borderColor || '';
  const borderColSwatch = mkColorSwatch(curBorder || '#ffffff', hex => {
    if (!state.settings.theme) state.settings.theme = { ...DEFAULT_THEME };
    state.settings.theme.borderColor = hex;
    applyThemeVars(state.settings.theme); scheduleSave();
  });
  const borderReset = el('button', { style:'font-size:11px;color:var(--muted);background:none;border:none;cursor:pointer;padding:0', onclick: () => {
    if (state.settings.theme) state.settings.theme.borderColor = null;
    applyThemeVars(state.settings.theme); scheduleSave(); renderView('settings');
  }}, 'Reset');
  appearCard.appendChild(el('div', { style:'display:flex;align-items:center;gap:10px;margin-top:10px;padding:12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' },
    el('div', { style:'flex:1' },
      el('div', { style:'font-size:13px;font-weight:600;margin-bottom:2px' }, 'Border Color'),
      el('div', { class:'u-muted-11' }, 'Color of card and panel borders')
    ),
    borderReset, borderColSwatch
  ));

  // Reset button
  appearCard.appendChild(btn([scIcon('rotate-ccw'),' Reset to Default'], 'ghost', { onclick: () => {
    state.settings.theme = { ...DEFAULT_THEME };
    applyThemeVars(state.settings.theme);
    scheduleSave(); renderView('settings'); renderSidebar();
  }}));


  // ── Theme Schedule ────────────────────────────────────────────────────────
  // Timed automatic theme switching. Three modes:
  //  daily  — same time-slots repeat every day
  //  weekly — different slots per weekday (great for "lighter on weekends")
  //  sun    — switch at sunrise/sunset with per-slot offsets (uses browser geolocation)
  // (`sched` itself is declared above the Appearance card — its schedule-
  // override notice reads it before this section renders.)

  const schedSection = el('div');
  schedSection.appendChild(el('div', { style:'font-weight:800;margin-bottom:4px' }, scLbl('clock','Theme Schedule')));
  schedSection.appendChild(el('div', { style:'font-size:12px;color:var(--muted);margin-bottom:14px' }, 'Automatically switch themes at set times or based on sunrise/sunset.'));

  // Enable toggle
  const schedKnob = el('div', { class:'toggle-knob' });
  const schedSw   = el('button', { type:'button', role:'switch',
    class:`toggle${sched.enabled?' on':''}`,
    'aria-checked':String(!!sched.enabled),
    'aria-label':'Enable scheduling',
    title:'Override manual theme at set times',
    onclick: () => {
    sched.enabled = !sched.enabled;
    schedSw.classList.toggle('on', sched.enabled);
    schedSw.setAttribute('aria-checked', String(!!sched.enabled));
    scheduleSave(); tickThemeSchedule(); renderSchedBody();
  }}, schedKnob);
  schedSection.appendChild(el('div', { class:'toggle-row', style:'margin-bottom:14px' },
    el('div', { class:'toggle-info' }, el('div', { class:'toggle-label' }, 'Enable scheduling'), el('div', { class:'toggle-desc' }, 'Override manual theme at set times')),
    schedSw
  ));

  // Mode selector tabs
  const modeBar = el('div', { style:'display:flex;gap:6px;margin-bottom:16px;flex-wrap:wrap' });
  [['daily','calendar','Daily'],['weekly','calendar-days','Weekly'],['sun','sunrise','Sunrise/Sunset']].forEach(([m,ico,label]) => {
    const b = el('button', { class:`btn btn-sm ${sched.mode===m?'btn-primary':'btn-ghost'}`, onclick:()=>{
      sched.mode = m; scheduleSave(); tickThemeSchedule(); renderSchedBody();
    }}, scLbl(ico,label));
    modeBar.appendChild(b);
  });
  schedSection.appendChild(modeBar);

  const schedBody = el('div');
  schedSection.appendChild(schedBody);

  // ── Shared helpers ───────────────────────────────────────────────────────
  const PRESET_OPTIONS = getAllPresets().map(({ key, name }) => [key, name]);

  function makePresetSel(currentKey, onChange) {
    const s = el('select', { style:'padding:6px 10px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid var(--border);color:var(--text);font-size:12px;font-family:inherit;outline:none', onchange: e => onChange(e.target.value) });
    PRESET_OPTIONS.forEach(([k,name]) => { const o = el('option',{value:k,class:'u-bg'},name); if(k===currentKey)o.selected=true; s.appendChild(o); });
    return s;
  }

  function makeTimePicker(val, onChange) {
    return el('input',{type:'time',value:val||'08:00',style:'padding:6px 10px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:var(--text);font-size:12px;font-family:inherit;outline:none',onchange:e=>onChange(e.target.value)});
  }

  function makeSlotRow(slot, onDelete, onChange) {
    const swatch = el('span', { style:`width:18px;height:18px;border-radius:4px;background:linear-gradient(135deg,${(THEME_PRESETS[slot.presetKey]||THEME_PRESETS.default).blue||'#5BCEFA'},${(THEME_PRESETS[slot.presetKey]||THEME_PRESETS.default).pink||'#F5A9B8'});display:inline-block;flex-shrink:0;border:1px solid rgba(255,255,255,0.15)` });
    const timePick = makeTimePicker(slot.time, v => { slot.time = v; scheduleSave(); tickThemeSchedule(); swatch.style.background = `linear-gradient(135deg,${(THEME_PRESETS[slot.presetKey]||THEME_PRESETS.default).blue},${(THEME_PRESETS[slot.presetKey]||THEME_PRESETS.default).pink})`; });
    const presetSel = makePresetSel(slot.presetKey, k => { slot.presetKey = k; scheduleSave(); tickThemeSchedule(); swatch.style.background = `linear-gradient(135deg,${(THEME_PRESETS[k]||THEME_PRESETS.default).blue},${(THEME_PRESETS[k]||THEME_PRESETS.default).pink})`; });
    const del = el('button', { class:'btn btn-ghost btn-sm', style:'padding:3px 8px;color:var(--muted)', title:'Remove slot', onclick:onDelete }, '×');
    return el('div', { style:'display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)' }, swatch, timePick, presetSel, del);
  }

  function addSlotBtn(onClick) {
    return btn('+ Add Slot', 'ghost', { onclick: onClick, style:'margin-top:4px;width:100%' });
  }

  // ── Mode renderers ───────────────────────────────────────────────────────
  function renderSchedBody() {
    schedBody.innerHTML = '';
    if (!sched.enabled) {
      schedBody.appendChild(el('div', { style:'font-size:12px;color:var(--muted);padding:6px 0' }, 'Enable scheduling above to configure time slots.'));
      return;
    }

    if (sched.mode === 'daily') {
      if (!sched.daily) sched.daily = [...DEFAULT_SCHEDULE.daily];
      const slotList = el('div');
      const refresh = () => {
        slotList.innerHTML = '';
        [...sched.daily].sort((a,b) => hhmm2min(a.time)-hhmm2min(b.time)).forEach((slot,i) => {
          slotList.appendChild(makeSlotRow(slot,
            () => { sched.daily.splice(sched.daily.indexOf(slot),1); scheduleSave(); tickThemeSchedule(); refresh(); },
            () => {}
          ));
        });
      };
      refresh();
      schedBody.append(slotList, addSlotBtn(() => {
        sched.daily.push({ time:'12:00', presetKey:'light' });
        scheduleSave(); tickThemeSchedule(); refresh();
      }));
    }

    else if (sched.mode === 'weekly') {
      if (!sched.weekly) sched.weekly = { ...DEFAULT_SCHEDULE.weekly };
      const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
      DAY_NAMES.forEach((dayName, d) => {
        if (!sched.weekly[d]) sched.weekly[d] = [];
        const daySection = el('div', { style:'margin-bottom:12px' });
        daySection.appendChild(el('div', { style:'font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted);margin-bottom:6px' }, dayName));
        const slotList = el('div');
        const refresh = () => {
          slotList.innerHTML = '';
          [...sched.weekly[d]].sort((a,b)=>hhmm2min(a.time)-hhmm2min(b.time)).forEach(slot => {
            slotList.appendChild(makeSlotRow(slot,
              () => { sched.weekly[d].splice(sched.weekly[d].indexOf(slot),1); scheduleSave(); tickThemeSchedule(); refresh(); },
              () => {}
            ));
          });
          if (!sched.weekly[d].length) slotList.appendChild(el('div',{style:'font-size:11px;color:var(--muted);padding:4px 0;font-style:italic'},'No slots — inherits from previous day'));
        };
        refresh();
        daySection.append(slotList, el('button',{class:'btn btn-ghost btn-sm',style:'font-size:11px;padding:4px 10px',onclick:()=>{ sched.weekly[d].push({time:'08:00',presetKey:'light'}); scheduleSave(); tickThemeSchedule(); refresh(); }},'+ Add'));
        schedBody.appendChild(daySection);
      });
    }

    else if (sched.mode === 'sun') {
      if (!sched.sun) sched.sun = { ...DEFAULT_SCHEDULE.sun };
      const sun = sched.sun;

      // Validate helper
      const validCoord = (v, min, max) => v !== '' && !isNaN(v) && Number(v) >= min && Number(v) <= max;

      // Inline editable lat/lng inputs — always visible, geoBtn fills them automatically
      function makeCoordInput(val, min, max, placeholder, onChange) {
        const inp = el('input', {
          type: 'text', inputmode: 'decimal', placeholder,
          value: val != null ? String(val) : '',
          style: 'width:90px;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:var(--text);font-size:12px;font-family:inherit;outline:none;text-align:right;transition:border-color 0.15s',
          oninput: e => {
            const v = e.target.value;
            inp.style.borderColor = validCoord(v, min, max) ? 'rgba(var(--blue-rgb),0.5)' : 'rgba(239,68,68,0.6)';
            if (validCoord(v, min, max)) onChange(parseFloat(parseFloat(v).toFixed(4)));
          },
          onblur: e => {
            if (!validCoord(e.target.value, min, max)) {
              inp.style.borderColor = 'rgba(239,68,68,0.6)';
              inp.title = `Must be between ${min} and ${max}`;
            }
          }
        });
        return inp;
      }

      const latInput = makeCoordInput(sun.lat, -90, 90, '51.5074', v => {
        sun.lat = v; scheduleSave(); refreshSunPreview();
      });
      const lngInput = makeCoordInput(sun.lng, -180, 180, '-0.1278', v => {
        sun.lng = v; scheduleSave(); refreshSunPreview();
      });

      const geoBtn = el('button', { class:'btn btn-ghost btn-sm', style:'font-size:11px;white-space:nowrap', onclick: async () => {
        geoBtn.textContent = 'Requesting…'; geoBtn.disabled = true;
        try {
          const { lat, lng } = await fetchGeoForSchedule();
          latInput.value = String(lat); lngInput.value = String(lng);
          latInput.style.borderColor = ''; lngInput.style.borderColor = '';
          showToast('Location saved ✓'); refreshSunPreview(); tickThemeSchedule();
        } catch(e) { showToast('Location error: ' + (e.message||'denied')); }
        geoBtn.replaceChildren(scIcon('map-pin'),' Detect'); geoBtn.disabled = false;
      }}, [scIcon('map-pin'),' Detect']);

      // Sun-times preview (updates when inputs change)
      const sunPreviewEl = el('div', { style:'font-size:11px;color:var(--muted);margin:6px 0 12px;min-height:16px' });
      function refreshSunPreview() {
        if (sun.lat == null || sun.lng == null) { sunPreviewEl.textContent = ''; return; }
        const times = calcSunTimes(sun.lat, sun.lng, new Date());
        if (!times) { sunPreviewEl.textContent = '⚠️ Polar day/night — no sunrise/sunset today'; return; }
        const fmt = m => { const mm = ((m%1440)+1440)%1440; return String(Math.floor(mm/60)).padStart(2,'0')+':'+String(Math.round(mm%60)).padStart(2,'0'); };
        const riseM = times.rise + (sun.riseOffset||0), setM = times.set + (sun.setOffset||0);
        sunPreviewEl.replaceChildren('Today: ', scIcon('sun'), ' '+fmt(riseM)+'  ', scIcon('moon'), ' '+fmt(setM));
      }
      refreshSunPreview();

      // Offset inputs
      function makeOffsetInput(val, onChange) {
        return el('input',{type:'number',value:String(val||0),min:'-180',max:'180',
          style:'width:72px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:var(--text);font-size:12px;font-family:inherit;outline:none;text-align:right',
          oninput:e=>{onChange(Number(e.target.value));scheduleSave();tickThemeSchedule();refreshSunPreview();}});
      }

      schedBody.append(
        // Location row: lat / lng inputs + detect button
        el('div', { style:'margin-bottom:4px' },
          el('div',{style:'font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin-bottom:6px'},'Location'),
          el('div',{style:'display:flex;align-items:center;gap:8px;flex-wrap:wrap'},
            el('label',{style:'font-size:11px;color:var(--muted);display:flex;align-items:center;gap:5px'},'Lat', latInput),
            el('label',{style:'font-size:11px;color:var(--muted);display:flex;align-items:center;gap:5px'},'Lng', lngInput),
            geoBtn,
            el('span',{style:'font-size:10px;color:var(--muted)'},'or enter manually (±90° / ±180°)')
          )
        ),
        sunPreviewEl,
        el('div',{style:'display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:4px'},
          el('div',{style:'padding:12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)'},
            el('div',{style:'font-size:12px;font-weight:700;margin-bottom:8px'},scLbl('sun','Daytime theme')),
            el('div',{style:'font-size:11px;color:var(--muted);margin-bottom:6px'},'Applied at sunrise'),
            makePresetSel(sun.dayPreset||'light', k=>{sun.dayPreset=k;scheduleSave();tickThemeSchedule();}),
            el('div',{style:'font-size:11px;color:var(--muted);margin-top:8px;margin-bottom:4px'},'Offset (min)'),
            makeOffsetInput(sun.riseOffset, v=>sun.riseOffset=v)
          ),
          el('div',{style:'padding:12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--border)'},
            el('div',{style:'font-size:12px;font-weight:700;margin-bottom:8px'},scLbl('moon','Nighttime theme')),
            el('div',{style:'font-size:11px;color:var(--muted);margin-bottom:6px'},'Applied at sunset'),
            makePresetSel(sun.nightPreset||'default', k=>{sun.nightPreset=k;scheduleSave();tickThemeSchedule();}),
            el('div',{style:'font-size:11px;color:var(--muted);margin-top:8px;margin-bottom:4px'},'Offset (min)'),
            makeOffsetInput(sun.setOffset, v=>sun.setOffset=v)
          )
        )
      );
    }
  }
  renderSchedBody();


  appearCard.appendChild(el('div',{style:'border-top:1px solid rgba(255,255,255,0.05);margin:18px 0 14px'}));
  appearCard.appendChild(schedSection);

  // ── Subjects ──────────────────────────────────────────────────────────────
  // Built at the module top (scBuildSubjectsCard) so the decks page can embed
  // the very same editor in its "Manage Subjects" modal — see
  // openSettingsPanelModal below. Here the default onChange (full Settings
  // re-render + sidebar) keeps the refresh behaviour exactly as before.
  const subjectsCard = scBuildSubjectsCard();

  // ── Navigation ────────────────────────────────────────────────────────────
  // Reorder sidebar tabs (drag not available here — use up/down arrows) and
  // toggle their visibility. Hidden tabs move to the drawer at the bottom of
  // the sidebar (accessible but not cluttering the main nav list).
  const navCard = el('div', { class:'card', style:'padding:20px' });
  navCard.appendChild(panelHeader(scLbl('dividers','Navigation'),'navigation'));
  navCard.appendChild(el('div', { style:'font-size:12px;color:var(--muted);margin-bottom:14px' }, 'Reorder or hide sidebar tabs. Hidden tabs go to the drawer at the bottom of the sidebar.'));

  function renderNavEditor() {
    navCard.querySelectorAll('.nav-edit-row').forEach(r => r.remove());
    const ordered = getOrderedNavItems();
    const hidden = new Set(state.settings.hiddenTabs || []);
    ordered.forEach((item, i) => {
      const isHidden = hidden.has(item.id);
      const row = el('div', { class:'nav-edit-row', style:`display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;margin-bottom:4px;background:rgba(255,255,255,${isHidden?'0.02':'0.04'});border:1px solid var(--border);opacity:${isHidden?0.55:1}` });
      // Up / Down
      const upBtn  = el('button', { class:'btn btn-ghost btn-sm', disabled: i === 0, 'aria-label':`Move ${item.label} tab up`, style:'padding:2px 8px;font-size:11px', onclick: () => {
        const order = getOrderedNavItems().map(n => n.id);
        [order[i-1], order[i]] = [order[i], order[i-1]];
        state.settings.navOrder = order; scheduleSave(); renderSidebar(); renderNavEditor();
      }}, scIcon('chevron-up'));
      const downBtn = el('button', { class:'btn btn-ghost btn-sm', disabled: i === ordered.length-1, 'aria-label':`Move ${item.label} tab down`, style:'padding:2px 8px;font-size:11px', onclick: () => {
        const order = getOrderedNavItems().map(n => n.id);
        [order[i], order[i+1]] = [order[i+1], order[i]];
        state.settings.navOrder = order; scheduleSave(); renderSidebar(); renderNavEditor();
      }}, scIcon('chevron-down'));
      // Hide/show toggle
      const eyeBtn = el('button', { class:'btn btn-ghost btn-sm', title: isHidden ? 'Show in sidebar' : 'Hide (move to drawer)', 'aria-label': isHidden ? `Show ${item.label} in sidebar` : `Hide ${item.label} (move to drawer)`, style:'padding:2px 8px;font-size:13px', onclick: () => {
        const h = new Set(state.settings.hiddenTabs || []);
        isHidden ? h.delete(item.id) : h.add(item.id);
        state.settings.hiddenTabs = [...h]; scheduleSave(); renderSidebar(); renderNavEditor();
      }}, scIcon(isHidden ? 'eye' : 'eye-off'));
      row.append(
        el('span', { style:'font-size:15px;width:20px;text-align:center;display:inline-flex;align-items:center;justify-content:center' }, scAuto(item.icon)),
        el('span', { style:`font-size:13px;font-weight:600;flex:1;color:${isHidden?'var(--muted)':'var(--text)'}` }, item.label),
        upBtn, downBtn, eyeBtn
      );
      navCard.appendChild(row);
    });
  }
  renderNavEditor();
  navCard.appendChild(el('div', { style:'margin-top:10px' },
    btn([scIcon('rotate-ccw'),' Reset Tab Order'], 'ghost', { onclick: () => {
      state.settings.navOrder = [...NAV_ITEMS_DEFAULT_ORDER];
      state.settings.hiddenTabs = [];
      scheduleSave(); renderSidebar(); renderNavEditor();
    }})
  ));


  const dataCard=el('div',{class:'card',style:'padding:20px;margin-top:16px'},
    el('div',{style:'font-weight:800;margin-bottom:6px'},scLbl('database','Data Management')),
    el('div',{style:'font-size:12px;color:var(--muted);margin-bottom:14px'},`${nOf(state.decks.length,'deck')} · ${nOf(state.decks.flatMap(d=>d.cards).length,'card')} · ${nOf(state.sources.length,'source')} · ${nOf(state.folders.length,'folder')}`)
  );
  const btnRow=el('div',{style:'display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px'});

  btnRow.appendChild(btn([scIcon('upload'),' Export All Data (.zip)'],'ghost',{onclick:()=>{ exportAllDataZip(); }}));
  btnRow.appendChild(btn([scIcon('box'),' Export Decks Only'],'ghost',{onclick:()=>{
    const a=document.createElement('a');
    const citedSourceIds=new Set(state.decks.flatMap(d=>d.cards).map(c=>c.citation?.sourceId).filter(Boolean));
    const citedSources=(state.sources||[]).filter(s=>citedSourceIds.has(s.id));
    function resolveDecks(decks){
      return decks.map(d=>({...d,cards:d.cards.map(c=>{
        if(!c.citation)return c;
        const src=citedSources.find(s=>s.id===c.citation.sourceId);
        const chap=c.citation.chapterId&&src?.chapters?.find(ch=>ch.id===c.citation.chapterId);
        const excerpt=src?src.content.slice(c.citation.charStart,c.citation.charEnd):'';
        return {...c,citation:{...c.citation,sourceName:src?.name||null,chapterTitle:chap?.title||null,excerpt:excerpt||null}};
      })}));
    }
    a.href='data:application/json,'+encodeURIComponent(JSON.stringify(scimaStamp({version:2,decks:resolveDecks(state.decks).map(d=>scimaDeckToShare(d)),folders:state.folders,citedSources},'share','collection'),null,2));
    a.download=`SCIMA-decks-${today()}.json`; a.click();
  }}));

  const importInput=el('input',{type:'file',accept:'.zip,.json',style:'display:none',onchange:async e=>{
    const file=e.target.files?.[0]; if(!file)return;
    try{
      let data, pdfFiles={}, htmlFiles={};
      if(file.name.toLowerCase().endsWith('.zip')){
        const buf=new Uint8Array(await file.arrayBuffer());
        const unzipped=fflate.unzipSync(buf);
        const dataBytes=unzipped['data.json'];
        if(!dataBytes) throw new Error('data.json not found in archive');
        data=JSON.parse(new TextDecoder().decode(dataBytes));
        Object.keys(unzipped).forEach(name=>{
          if(name.startsWith('pdf/')&&name.endsWith('.pdf')) pdfFiles[name.slice(4,-4)]=unzipped[name];
          if(name.startsWith('html/')&&name.endsWith('.json')) htmlFiles[name.slice(5,-5)]=unzipped[name];
        });
      } else {
        data=JSON.parse(await file.text());
      }

      const clsI = scimaClassify(data);
      if (!clsI || (clsI.kind!=='account' && clsI.kind!=='collection')) {
        showToast(clsI ? 'That file is a deck/folder export — import it from Decks → + New Deck → Import JSON' : 'Unrecognized file — not a SCIMA backup (schema check failed)');
        return;
      }
      openModal('Import Data', body=>{
        const deckCount=data.decks?.length||0, folderCount=data.folders?.length||0, sourceCount=data.sources?.length||0;
        const libFolderCount=data.libraryFolders?.length||0, pdfCount=Object.keys(pdfFiles).length, htmlCount=Object.keys(htmlFiles).length;
        body.appendChild(el('div',{style:'padding:14px;border-radius:10px;background:rgba(var(--blue-rgb),0.08);border:1px solid rgba(var(--blue-rgb),0.2);margin-bottom:16px'},
          el('div',{style:'font-weight:700;color:var(--blue);margin-bottom:8px'},scLbl('box','Import Contents')),
          deckCount?el('div',{class:'u-muted-12'},scLbl('books',` ${deckCount} deck${deckCount!==1?'s':''}`)):'',
          folderCount?el('div',{class:'u-muted-12'},scLbl('folder',` ${folderCount} folder${folderCount!==1?'s':''}`)):'',
          sourceCount?el('div',{class:'u-muted-12'},scLbl('book-open',` ${sourceCount} source${sourceCount!==1?'s':''}`)):'',
          libFolderCount?el('div',{class:'u-muted-12'},scLbl('dividers',` ${libFolderCount} library folder${libFolderCount!==1?'s':''}`)):'',
          pdfCount?el('div',{class:'u-muted-12'},scLbl('file-text',` ${pdfCount} PDF${pdfCount!==1?'s':''} bundled`)):'',
          htmlCount?el('div',{class:'u-muted-12'},scLbl('image',` ${htmlCount} illustrated book${htmlCount!==1?'s':''} bundled`)):'',
          data.reviewHistory?el('div',{class:'u-muted-12'},scLbl('calendar',' Review history included')):'',
          data.trackerState?el('div',{class:'u-muted-12'},scLbl('star',' XP/tracker data included')):'',
          data.streak!==undefined?el('div',{class:'u-muted-12'},scLbl('flame',' Streak included')):'',
          data.settings?el('div',{class:'u-muted-12'},scLbl('gear',' Settings/preferences included')):'',
          data.settings?.theme?el('div',{class:'u-muted-12'},scLbl('palette',' Appearance/theme included')):''
        ));

        async function restoreBinaries(){
          for(const [srcId,bytes] of Object.entries(pdfFiles)){
            let bin=''; const CH=8192; for(let i=0;i<bytes.length;i+=CH) bin+=String.fromCharCode(...bytes.subarray(i,i+CH));
            await writePdfChunks(srcId, 'data:application/pdf;base64,'+btoa(bin));
          }
          for(const [srcId,bytes] of Object.entries(htmlFiles)){
            try{ await saveHtmlChapters(srcId, JSON.parse(new TextDecoder().decode(bytes))); }
            catch(e){ console.warn(`[SCIMA] import: failed to restore HTML/EPUB content for source ${srcId} — the source entry exists but its content will be empty:`, e); }
          }
        }

        body.append(
          btn('Merge (keep existing + add imported)','primary',{full:true,onclick:async ()=>{
            const mf = sanitizeMfState(data);
            if(data.decks){ const ids=new Set(state.decks.map(d=>d.id)); state.decks.push(...mf.decks.filter(d=>!ids.has(d.id))); }
            if(data.folders){ const ids=new Set(state.folders.map(f=>f.id)); state.folders.push(...mf.folders.filter(f=>!ids.has(f.id))); }
            if(data.libraryFolders){ if(!state.libraryFolders)state.libraryFolders=[]; const ids=new Set(state.libraryFolders.map(f=>f.id)); state.libraryFolders.push(...mf.libraryFolders.filter(f=>!ids.has(f.id))); }
            if(data.sources){ const ids=new Set(state.sources.map(s=>s.id)); state.sources.push(...mf.sources.filter(s=>!ids.has(s.id))); }
            if(data.recentStudyScopes){ const keys=new Set(state.recentStudyScopes.map(r=>r.key)); state.recentStudyScopes.push(...mf.recentStudyScopes.filter(r=>!keys.has(r.key))); }
            // reviewHistory entries are keyed by date — keep the existing entry for any
            // date already present locally, and only add dates the import doesn't overlap.
            if(data.reviewHistory){ if(!state.reviewHistory)state.reviewHistory=[]; const dates=new Set(state.reviewHistory.map(r=>r.date)); state.reviewHistory.push(...mf.reviewHistory.filter(r=>!dates.has(r.date))); }
            // achievements are plain unlocked-id strings — union, don't overwrite.
            if(data.achievements){ if(!state.achievements)state.achievements=[]; const ids=new Set(state.achievements); mf.achievements.forEach(a=>{ if(!ids.has(a)){ state.achievements.push(a); ids.add(a); } }); }
            if(data.settings) Object.assign(state.settings, mf.settings);
            // Daily streak: was previously dropped entirely on Merge (even though the
            // export includes it) — keep whichever side's lastStreakDate is more
            // recent, so a fresher local streak isn't clobbered by an older backup
            // and vice versa; fall back to the higher count if dates tie or are missing.
            if(data.streak!==undefined || data.lastStreakDate!==undefined){
              const importedIsFresher = mf.lastStreakDate && (!state.lastStreakDate || mf.lastStreakDate > state.lastStreakDate);
              if(importedIsFresher){ state.streak=mf.streak; state.lastStreakDate=mf.lastStreakDate; }
              else if(!state.lastStreakDate && !mf.lastStreakDate){ state.streak=Math.max(state.streak||0, mf.streak||0); }
            }
            // Was previously silently dropped on import even though the export
            // includes it (and the summary above literally says "XP/tracker data
            // included") — now a real merge (see mergeTrackerState in shared.js)
            // instead of a blind overwrite, so existing Mark Tracker progress
            // (subject XP/marks, predicted grades, streak) is combined with the
            // imported backup rather than replaced by it.
            if(data.trackerState) state.trackerState=mergeTrackerState(state.trackerState, data.trackerState);
            await restoreBinaries();
            tickThemeSchedule(); scheduleSave(); closeModal(); renderView('settings'); renderSidebar(); showToast('Data merged ✓');
          }}),
          btn('Replace (overwrite all existing data)','danger',{full:true,onclick:async ()=>{
            if(!confirm('Replace ALL your existing data?'))return;
            const mf = sanitizeMfState(data);
            if(data.decks)state.decks=mf.decks; if(data.folders)state.folders=mf.folders;
            if(data.libraryFolders)state.libraryFolders=mf.libraryFolders;
            if(data.sources)state.sources=mf.sources; if(data.reviewHistory)state.reviewHistory=mf.reviewHistory;
            if(data.achievements)state.achievements=mf.achievements; if(data.settings)Object.assign(state.settings,mf.settings);
            if(data.streak!==undefined)state.streak=mf.streak; if(data.lastStreakDate!==undefined)state.lastStreakDate=mf.lastStreakDate;
            if(data.recentStudyScopes)state.recentStudyScopes=mf.recentStudyScopes;
            // Same fix as Merge above: this was silently dropped despite being exported.
            if(data.trackerState) state.trackerState=sanitizeState(data.trackerState);
            await restoreBinaries();
            tickThemeSchedule(); scheduleSave(); closeModal(); renderView('settings'); renderSidebar(); showToast('Data replaced ✓');
          }})
        );
      });
    }catch(err){ showToast('Could not read file: '+(err?.message||String(err))); }
    importInput.value='';
  }});
  btnRow.appendChild(btn([scIcon('download'),' Import'],'ghost',{onclick:()=>importInput.click()}));
  dataCard.append(btnRow, importInput,
    el('div',{style:'padding-top:14px;border-top:1px solid rgba(255,255,255,0.05)'},
      btn([scIcon('trash'),' Clear All Data'],'danger',{onclick:()=>{
        confirmDestructive('Delete ALL flashcard data?',
          'Are you sure you want to delete every deck, card, source, stat and setting in this browser? This cannot be undone — export a backup first if in doubt.',
          'Delete forever', () => {
            try{localStorage.removeItem('mf_state');}catch(e){ console.warn('[SCIMA] Clear All Data: localStorage.removeItem failed:', e); }
            location.reload();
          });
      }})
    )
  );

  // -- URL deep links: #settings/<panel> ------------------------------------
  // Share/target links for individual panels: the scratchpad ⋯ popover's
  // "Edit Defaults" footer button, the
  // 🔗 header buttons and hand-typed URLs all land here. The payload is an
  // alias-resolved panel key; the applier scrolls the panel into view inside
  // #main and pulses it (.settings-flash) so "change my scratchpad defaults"
  // links point at the exact control group, not the top of Settings.
  [[helpCard,'help'],[studyCard,'study'],[scratchCard,'scratch'],
   [appearCard,'appearance'],[subjectsCard,'subjects'],[a11yCard,'accessibility'],
   [aiCard,'ai'],[libraryCard,'library'],[smgenCard,'smgen'],[navCard,'navigation'],[dataCard,'data']]
    .forEach(([cardEl, key]) => cardEl.setAttribute('data-settings-panel', key));

  function scSettingsFlash(panel) {
    panel.classList.add('settings-flash');
    setTimeout(() => panel.classList.remove('settings-flash'), 2600);
  }
  function scSettingsApplyHash(container) {
    const h = (typeof scParseHash === 'function') ? scParseHash() : null;
    if (!h || h.segs[0] !== 'settings' || !h.segs[1]) return null;
    // once per hash value: re-renders (theme clicks, subject edits…) must not
    // re-scroll/re-flash; a NEW payload (hashchange, goto, fresh load) does.
    if (window._scSettingsLastHash === h.raw) return null;
    const key = PANEL_ALIASES[String(h.segs[1]).toLowerCase()] || null;
    const panel = key && container && container.querySelector(`[data-settings-panel="${key}"]`);
    if (!panel) return null;
    window._scSettingsLastHash = h.raw;
    // deferred one tick so the view is laid out (and #main can measure it)
    setTimeout(() => {
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      scSettingsFlash(panel);
    }, 80);
    return key;
  }
  // Same-document hash moves (clicking a #settings/<key> link while the app
  // is open, back/forward onto a payload): switch into Settings if needed,
  // otherwise re-run the applier against the live view. Registered once.
  if (!window._scSettingsHashWired) {
    window._scSettingsHashWired = true;
    window.addEventListener('hashchange', () => {
      const h = (typeof scParseHash === 'function') ? scParseHash() : null;
      if (!h || h.segs[0] !== 'settings' || !h.segs[1]) return;
      if (typeof state === 'undefined') return;
      if (state.view !== 'settings' && typeof navigate === 'function') {
        navigate('settings');                   // render applies the payload
        return;
      }
      scSettingsApplyHash(document.getElementById('view-settings'));
    });
  }

  // Panel pairing (rows of the grid): study|scratchpad, appearance|subjects,
  // accessibility|AI, library|navigation — similar-height neighbours, and a
  // logical reading order once the grid collapses to one column on phones.
  grid.append(studyCard, scratchCard, appearCard, subjectsCard, a11yCard, aiCard, libraryCard, smgenCard, navCard);

  c.append(
    el('div', { style:'margin-bottom:24px' }, el('div', { class:'section-title' }, 'Settings')),
    helpCard, grid, dataCard
  );
  scSettingsApplyHash(c);   // panels exist now — scroll + flash a #settings/<key> payload
}
