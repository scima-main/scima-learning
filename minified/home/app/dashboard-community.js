"use strict";!function(){let n=null;const e=e=>n.querySelector(`[id="${e}"]`),i=e=>n.querySelectorAll(e);let t=null,s=null;function o(){if("function"!=typeof scReplaceHash)return;const e=t?"community/"+encodeURIComponent(t):"community";scReplaceHash(e),s=e}window.SCIMA_URL_SYNC=window.SCIMA_URL_SYNC||{},window.SCIMA_URL_SYNC.community=function(){const e="function"==typeof scParseHash?scParseHash():null;e&&"community"===e.segs[0]&&e.segs[1]&&s!==e.raw&&!t||o()};const a=`<div class="sc-root-bar"><span class="dot" id="api-dot"></span><span id="api-label">checking API…</span></div>
<!-- ───────────────────────────────────────────────────────────── -->
  <!-- Community -->
  <!-- ───────────────────────────────────────────────────────────── -->

  <section id="screen-search" class="screen active">

    <h1>Community decks</h1>
    <p class="section-sub">
      Search and discover decks shared by the SCIMA community.
    </p>

    <!-- Search -->
    <div class="search-row">
      <input
        id="search-input"
        type="search"
        autocomplete="off"
        placeholder="Search decks…"
        maxlength="200"
      >

      <select id="search-sort" class="sc-select" style="width:auto;min-width:140px">
        <option value="relevance">Relevance</option>
        <option value="newest">Newest</option>
        <option value="popularity">Popularity</option>
      </select>

      <button class="btn btn-primary" id="search-btn">
        Search
      </button>
    </div>

    <!-- Search results -->
    <div id="search-results-section" style="display:none">
      <div
        style="
          display:flex;
          align-items:center;
          justify-content:space-between;
          margin-bottom:12px;
        "
      >
        <h3 style="margin:0;font-size:14px" id="results-title">
          Search results
        </h3>

        <span
          id="results-count"
          style="font-size:11px;color:var(--muted)"
        ></span>
      </div>

      <div id="search-results" class="deck-grid"></div>

      <div
        id="search-empty"
        class="empty-state"
        style="display:none"
      >
        <div class="big-emoji">${scIconSvg("search")}</div>
        <div>No decks matched your search.</div>
      </div>
    </div>

    <!-- Popular -->
    <section id="popular-section">

      <div
        style="
          display:flex;
          align-items:center;
          justify-content:space-between;
          margin-bottom:12px;
        "
      >
        <div>
          <h3 style="margin:0;font-size:15px">
            Most downloaded
          </h3>
          <p
            style="
              margin:3px 0 0;
              color:var(--muted);
              font-size:11px;
            "
          >
            The five most downloaded decks of all time
          </p>
        </div>
      </div>

      <div id="popular-grid" class="deck-grid"></div>

      <div
        id="popular-empty"
        class="empty-state"
        style="display:none"
      >
        <div class="big-emoji">${scIconSvg("mailbox")}</div>
        <div>No decks have been published yet.</div>
      </div>

    </section>

    <!-- Upload -->
    <section id="upload-panel">

      <h3>${scLblSvg("upload","Upload a deck")}</h3>

      <p>
        Publish a SCIMA deck export to the community registry.
      </p>

      <!-- File -->
      <label class="sc-field-label" for="upload-file">
        Deck file
      </label>

      <div
        id="upload-dropzone"
        style="
          border:1px dashed var(--border);
          border-radius:10px;
          padding:18px;
          text-align:center;
          cursor:pointer;
          background:rgba(255,255,255,0.025);
          transition:border-color .15s,background .15s;
        "
      >
        <div
          id="upload-file-name"
          style="
            font-size:13px;
            font-weight:700;
            margin-bottom:4px;
          "
        >
          Drop a SCIMA JSON export here
        </div>

        <div
          style="
            color:var(--muted);
            font-size:11px;
          "
        >
          or click to pick one of your own decks
        </div>

        <input
          type="file"
          id="upload-file"
          accept=".json,application/json"
          hidden
        >
      </div>

      <!-- Extracted metadata preview -->
      <div
        id="upload-extracted"
        style="
          display:none;
          margin-top:12px;
          padding:12px;
          border-radius:10px;
          background:rgba(91,206,250,0.06);
          border:1px solid rgba(91,206,250,0.15);
        "
      >
        <div
          style="
            font-size:10px;
            color:var(--muted);
            text-transform:uppercase;
            letter-spacing:.05em;
            font-weight:700;
            margin-bottom:8px;
          "
        >
          Deck detected
        </div>

        <div
          id="upload-extracted-name"
          style="
            font-weight:800;
            font-size:14px;
          "
        ></div>

        <div
          id="upload-extracted-meta"
          style="
            margin-top:4px;
            color:var(--muted);
            font-size:11px;
          "
        ></div>
      </div>

      <!-- Description -->
      <label class="sc-field-label" for="upload-desc">
        Description
      </label>

      <textarea
        id="upload-desc"
        class="quiz-input-area"
        placeholder="A short description of this deck…"
        style="min-height:80px"
      ></textarea>

      <!-- Author -->
      <label class="sc-field-label" for="upload-author">
        Author
      </label>

      <input
        id="upload-author"
        class="sc-text-input"
        type="text"
        placeholder="Creator name (optional)"
        autocomplete="name"
      >

      <!-- Tags -->
      <label class="sc-field-label" for="upload-tag-input">
        Tags
      </label>

      <div
        id="tag-input-container"
        style="
          display:flex;
          flex-wrap:wrap;
          gap:6px;
          align-items:center;
          min-height:40px;
          padding:6px 8px;
          background:rgba(255,255,255,0.06);
          border:1px solid var(--border);
          border-radius:8px;
        "
      >
        <div
          id="upload-tags-list"
          style="
            display:flex;
            flex-wrap:wrap;
            gap:5px;
          "
        ></div>

        <input
          id="upload-tag-input"
          type="text"
          placeholder="Add a tag…"
          autocomplete="off"
          style="
            flex:1;
            min-width:100px;
            background:none;
            border:none;
            outline:none;
            color:var(--text);
            font:inherit;
            font-size:12px;
            padding:4px;
          "
        >
      </div>

      <div
        style="
          margin-top:4px;
          font-size:10px;
          color:var(--muted);
        "
      >
        Press Enter or comma to add a tag.
      </div>

      <!-- Subject / level -->
      <div class="field-row" style="margin-top:10px">

        <div style="flex:1;min-width:160px">
          <label class="sc-field-label" for="upload-subject">
            Subject
          </label>

          <select id="upload-subject" class="sc-select">
            <option value="">Select a subject</option>
            <option value="biology">Biology</option>
            <option value="chemistry">Chemistry</option>
            <option value="physics">Physics</option>
            <option value="mathematics">Mathematics</option>
            <option value="computer science">Computer Science</option>
            <option value="english">English</option>
            <option value="geography">Geography</option>
            <option value="history">History</option>
            <option value="languages">Languages</option>
            <option value="other">Other</option>
          </select>
        </div>

        <div style="flex:1;min-width:160px">
          <label class="sc-field-label" for="upload-level">
            Level
          </label>

          <select id="upload-level" class="sc-select">
            <option value="">Select a level</option>
            <option value="KS3">KS3</option>
            <option value="GCSE">GCSE</option>
            <option value="A Level">A Level</option>
            <option value="University">University</option>
          </select>
        </div>

      </div>

      <!-- Exam board -->
      <label class="sc-field-label" for="upload-exam-board">
        Exam Board
      </label>

      <select id="upload-exam-board" class="sc-select">
        <option value="">Not applicable</option>
        <option value="AQA">AQA</option>
        <option value="Edexcel">Edexcel</option>
        <option value="OCR">OCR</option>
        <option value="Eduqas">Eduqas</option>
        <option value="WJEC">WJEC</option>
        <option value="CCEA">CCEA</option>
        <option value="Cambridge">Cambridge</option>
        <option value="Other">Other</option>
      </select>

      <button
        class="btn btn-primary btn-sm"
        id="upload-btn"
        style="margin-top:16px"
      >
        Upload deck
      </button>

      <div id="upload-status"></div>

    </section>

  </section>


  <!-- ───────────────────────────────────────────────────────────── -->
  <!-- Deck detail -->
  <!-- ───────────────────────────────────────────────────────────── -->

  <section id="screen-deck" class="screen">

    <button
      class="btn btn-ghost btn-sm"
      id="back-to-search"
    >
      ${scLblSvg("arrow-left","Back to decks")}
    </button>

    <div
      id="deck-detail"
      style="margin-top:16px"
    ></div>

  </section>`;function r(){const u=window.SCIMA_API_BASE||"/api/v1";function C(e){return(new TextEncoder).encode((e||"")+"").length}function a(t,n={},...s){const e=document.createElement(t);for(const[t,s]of Object.entries(n))"class"===t?e.className=s:"text"===t?e.textContent=s:t.startsWith("on")?e.addEventListener(t.slice(2),s):e.setAttribute(t,s);for(const t of s.flat())t!=null&&e.append("string"==typeof t?document.createTextNode(t):t);return e}function g(e,t="primary",n={}){const s=a("button",{class:`btn btn-${t}${n.small?" btn-sm":""}${n.full?" btn-full":""}`},e);return n.disabled&&(s.disabled=!0),n.onclick&&s.addEventListener("click",n.onclick),s}function j(e){return a("span",{class:"tag"},e)}async function p(e,t){if(429===e.status){const t=e.headers.get("Retry-After"),n=await e.json().catch(()=>({}));throw Error(n.detail||`Too many requests${t?` — try again in ${t}s`:""}.`)}const n=await e.json().catch(()=>({}));let s=t;throw n?.detail&&(s="string"==typeof n.detail?n.detail:JSON.stringify(n.detail)),Error(s)}const h={async health(){const e=await fetch(u+"/health");return e.ok||await p(e,"API health check failed."),e.json()},async listDecks(e={}){const t=new URLSearchParams;for(const[s,n]of Object.entries(e))n!=null&&""!==n&&t.set(s,n);const s=""+t?"?"+t:"",n=await fetch(`${u}/decks${s}`);return n.ok||await p(n,"Could not load decks."),n.json()},async search(e,t={}){if(e.length>200)throw Error("Search query is too long.");const s=new URLSearchParams({q:e});for(const[n,e]of Object.entries(t))e!=null&&""!==e&&s.set(n,e);const n=await fetch(`${u}/search?${""+s}`);return n.ok||await p(n,"Search failed."),n.json()},async getDeck(e){const t=await fetch(`${u}/decks/${encodeURIComponent(e)}`);return t.ok||await p(t,"Deck not found."),t.json()},async exportDeck(e){const t=await fetch(`${u}/decks/${encodeURIComponent(e)}/export`);return t.ok||await p(t,"Could not download deck."),t.json()},async createDeck(e){const n=JSON.stringify(e);if(C(n)>5242880)throw Error("This deck is too large to upload.");const t=await fetch(u+"/decks",{method:"POST",headers:{"Content-Type":"application/json"},body:n});return t.ok||await p(t,"Upload failed."),t.json()}},y={englishLanguage:{name:"English Language",defaultColor:"#1B3A6B"},englishLiterature:{name:"English Literature",defaultColor:"#5FA820"},mathematics:{name:"Mathematics",defaultColor:"#E07B00"},furtherMathematics:{name:"Further Mathematics",defaultColor:"#C93A2A"},biology:{name:"Biology",defaultColor:"#27AE60"},chemistry:{name:"Chemistry",defaultColor:"#00ACC1"},physics:{name:"Physics",defaultColor:"#D32F2F"},computerScience:{name:"Computer Science",defaultColor:"#7B5EA7"},economics:{name:"Economics",defaultColor:"#C8960A"},french:{name:"French",defaultColor:"#C2185B"},geography:{name:"Geography",defaultColor:"#7B1FA2"},music:{name:"Music",defaultColor:"#C5A800"},misc:{name:"Miscellaneous",defaultColor:"#AAAAAA"}},v="misc";function A(e="id"){return`${e}_${Date.now()}_${Math.random().toString(36).slice(2,7)}`}const O={load:()=>({decks:state.decks,folders:state.folders,settings:state.settings}),save(){scheduleSave()},addDeckToDashboard(e,t,n,s){const i=(e.deck.cards||[]).map(e=>sanitizeCard({...e,id:e.id||A("c")})),o=sanitizeDeck({id:A("d"),name:e.deck.name||t.name,emoji:e.deck.emoji||"book-open",image:e.deck.image||null,subject:n||v,folderId:s||null,color:"var(--blue)",cards:i});return state.decks.push(o),scheduleSave(),"function"==typeof renderSidebar&&renderSidebar(),o},createFolder(e,t,n){const s={id:A("f"),name:e,subjectKey:t||v,parentId:n||null};return state.folders.push(s),scheduleSave(),s}};function E(){i(".sc-modal-overlay").forEach(e=>e.remove()),n.classList.remove("sc-modal-open")}const r={currentDeck:null,popularLoaded:!1,search:{query:"",sort:"relevance"},upload:{parsed:null,tags:[]}};function x(e){i(".screen").forEach(t=>{t.classList.toggle("active",t.id==="screen-"+e)}),"search"===e&&t&&(t=null,o()),window.scrollTo({top:0,behavior:"smooth"})}function R(e){if(!e)return"Unknown";const t=new Date(e);return Number.isNaN(t.getTime())?e+"":t.toLocaleDateString(0[0],{year:"numeric",month:"short",day:"numeric"})}function L(e){const t=[];e.subject&&t.push(j(e.subject)),e.level&&t.push(j(e.level)),e.examBoard&&t.push(j(e.examBoard));for(const n of e.tags||[]){if(t.length>=5)break;t.push(j(n))}return t}function H(e){const t=a("div",{class:"deck-card"},a("div",{class:"deck-emoji"},scAuto(e.emoji||"book-open")),a("div",{class:"deck-name"},e.name||"Untitled deck"),a("div",{class:"deck-desc"},e.description||"No description provided."),a("div",{class:"deck-meta"},a("span",{},(e.cardCount??0)+" cards"),a("span",{},scLbl("download",(e.downloads??0)+""))),a("div",{class:"deck-tags"},L(e)));return t.addEventListener("click",()=>N(e.id)),t}function M(e,t,n){if(e.innerHTML="",t?.length){n.style.display="none";for(const n of t)e.appendChild(H(n))}else n.style.display=""}async function D(){const n=e("popular-grid"),t=e("popular-empty");try{M(n,(await h.listDecks({sort:"popularity",limit:5,offset:0})).items||[],t),r.popularLoaded=!0}catch{n.innerHTML="",t.style.display="",t.querySelector("div:nth-child(2)").textContent="Could not load community decks."}}async function k(){const c=e("search-input"),n=e("search-sort").value,s=c.value.trim(),o=e("search-results-section"),a=e("search-results"),i=e("search-empty"),d=e("results-count"),u=e("results-title");if(!s)return o.style.display="none",void(e("popular-section").style.display="");if(s.length>200)return void l(null,"Search query is too long.",!0);const t=e("search-btn");if(!t.disabled){t.disabled=!0,t.textContent="Searching…";try{const t=await h.search(s,{sort:n,limit:50,offset:0}),c=t.items||[];o.style.display="",e("popular-section").style.display="none",u.textContent="relevance"===n?"Search results":"newest"===n?"Newest matches":"Most popular matches",d.textContent="number"==typeof t.total?`${t.total} result${1===t.total?"":"s"}`:`${c.length} result${1===c.length?"":"s"}`,M(a,c,i),r.search.query=s,r.search.sort=n}catch(e){o.style.display="",a.innerHTML="",i.style.display="",i.querySelector("div:nth-child(2)").textContent=e.message||"Search failed."}finally{t.disabled=!1,t.textContent="Search"}}}function _(e){const t=Error(e);return t.uploadValidation=!0,t}function F(e,t){const n=[];if(!e||"object"!=typeof e)return n.push("The selected file is not a valid SCIMA export."),n;if(!e.deck||"object"!=typeof e.deck||!Array.isArray(e.deck.cards))return n.push("The selected file is not a recognized SCIMA deck export."),n;const s=e.deck;"string"==typeof s.name&&s.name.trim()||n.push("The deck does not contain a valid name."),s.name&&s.name.length>200&&n.push("The deck name is too long."),s.cards.length>5e3&&n.push("This deck contains too many cards.");for(let e=0;e<s.cards.length;e++){const t=s.cards[e];if(!t||"object"!=typeof t){n.push(`Card ${e+1} is invalid.`);break}for(const e of["front","back","hint"])if("string"==typeof t[e]&&C(t[e])>102400){n.push("One or more cards contain too much text.");break}if(n.length)break}C(t.description)>25600&&n.push("The description is too long."),t.author.length>200&&n.push("The author name is too long."),t.tags.length>30&&n.push("Too many tags were added.");for(const e of t.tags)if(e.length>50){n.push("One or more tags are too long.");break}return n}function w(){const t=e("upload-tags-list");t.innerHTML="",r.upload.tags.forEach((e,n)=>{const s=a("button",{type:"button",title:"Remove tag",style:`
            border:none;
            background:none;
            color:inherit;
            cursor:pointer;
            padding:0 0 0 3px;
            font:inherit;
          `},"×");s.addEventListener("click",()=>{r.upload.tags.splice(n,1),w()});const o=a("span",{class:"tag",style:`
            background:rgba(var(--blue-rgb),0.12);
            color:var(--blue);
            border:1px solid rgba(var(--blue-rgb),0.2);
          `},e,s);t.appendChild(o)})}function S(e){const t=((e||"")+"").trim().replace(/,$/,"").trim();t&&(r.upload.tags.some(e=>e.toLowerCase()===t.toLowerCase())||r.upload.tags.length>=30||t.length>50||(r.upload.tags.push(t),w()))}e("back-to-search").addEventListener("click",()=>{x("search")}),document.getElementById("search-btn").addEventListener("click",k),document.getElementById("search-sort").addEventListener("change",()=>{document.getElementById("search-input").value.trim()&&k()}),document.getElementById("search-input").addEventListener("keydown",e=>{"Enter"===e.key&&(e.preventDefault(),k())});const c=e("upload-tag-input");function l(t,n,s=!1){const o=e("upload-status");o&&(o.className=s?"err":"ok",o.textContent=n||t||"")}function T(t,n){const s=t.deck,o=F(t,{description:e("upload-desc").value,author:e("upload-author").value.trim(),tags:[...r.upload.tags]});if(o.length)throw _(o.join(" "));r.upload.parsed=t,e("upload-file-name").textContent=n,e("upload-extracted").style.display="",e("upload-extracted-name").textContent=s.name,e("upload-extracted-meta").textContent=[s.cards.length+" cards",s.id?"source ID "+s.id:"no source ID",null!=t.version?"export v"+t.version:"unknown export version",t.exportedAt?"exported "+R(t.exportedAt):"unknown export date"].join(" · "),l(null,"Deck ready to upload.",!1)}async function z(t){if(t){l(null,"",!1),e("upload-file-name").textContent=t.name;try{const n=await t.text();let e;try{e=JSON.parse(n)}catch{throw _("Could not parse the selected file as JSON.")}if("function"==typeof scimaClassify){const s=scimaClassify(e),n=scimaToFullDeck(e);if(!s||!n||"deck"!==s.kind&&"cards"!==s.kind)throw _("The selected file is not a recognized SCIMA deck export.");"string"==typeof n.name&&n.name.trim()||(n.name=t.name.replace(/\.[^.]+$/,"")||"Imported deck"),e="cards"===s.kind?scimaStamp({version:2,exportedAt:(new Date).toISOString(),deck:n,citedSources:[]},"share","deck"):{...e,deck:n}}else if(!e||!e.deck||!Array.isArray(e.deck.cards))throw _("The selected file is not a recognized SCIMA deck export.");T(e,t.name)}catch(t){r.upload.parsed=null,e("upload-extracted").style.display="none",l(null,t.message||"Could not read this deck.",!0)}}}c.addEventListener("keydown",e=>{"Enter"!==e.key&&","!==e.key||(e.preventDefault(),S(c.value),c.value=""),"Backspace"===e.key&&!c.value&&r.upload.tags.length&&(r.upload.tags.pop(),w())}),c.addEventListener("blur",()=>{c.value.trim()&&(S(c.value),c.value="")});const m=e("upload-file"),d=e("upload-dropzone");d.addEventListener("click",t=>{t.target!==m&&("function"==typeof openDeckExplorerOverlay&&state.decks.length?openDeckExplorerOverlay({singleDeck:!0,title:"Choose a Deck to Upload",confirmLabel:"Use this deck",footerButtons:[{label:scLbl("file-text","Choose a JSON file instead…"),variant:"ghost",onClick(e){e(),m.click()}}],onConfirm(t){!function(t){if(t){l(null,"",!1);try{T(function(e){const t={...e,cards:(e.cards||[]).map(e=>{if(!e.citation)return e;const t=(state.sources||[]).find(t=>t.id===e.citation.sourceId),n=e.citation.chapterId&&t?.chapters?.find(t=>t.id===e.citation.chapterId),s=t?((t.content||"")+"").slice(e.citation.charStart,e.citation.charEnd):"";return{...e,citation:{...e.citation,sourceName:t?.name||null,chapterTitle:n?.title||null,excerpt:s||null}}})},s=new Set(t.cards.map(e=>e.citation?.sourceId).filter(Boolean)),o=(state.sources||[]).filter(e=>s.has(e.id)),i="function"==typeof scimaDeckToShare?scimaDeckToShare(t):(()=>{const e={...t};return delete e.id,delete e.pinned,e.cards=(e.cards||[]).map(e=>{const t={...e};return["id","ease","interval","reps","lapses","due","state","created","lastRated","suspended","leech"].forEach(e=>delete t[e]),t}),e})(),n={version:2,exportedAt:(new Date).toISOString(),deck:i,citedSources:o};return"function"==typeof scimaStamp?scimaStamp(n,"share","deck"):n}(t),scPrefix(t.emoji||"books")+(t.name+" — from your decks"));const n=e("upload-subject"),s=I[t.subject];s&&!n.value&&(n.value=s)}catch(t){r.upload.parsed=null,e("upload-extracted").style.display="none",l(null,t.message||"Could not read this deck.",!0)}}}(t)}}):m.click())}),m.addEventListener("change",()=>{z(m.files[0])}),d.addEventListener("dragover",e=>{e.preventDefault(),d.style.borderColor="rgba(var(--blue-rgb),0.6)",d.style.background="rgba(var(--blue-rgb),0.06)"}),d.addEventListener("dragleave",()=>{d.style.borderColor="",d.style.background=""}),d.addEventListener("drop",e=>{e.preventDefault(),d.style.borderColor="",d.style.background="";const t=e.dataTransfer.files[0];if(t){try{const e=new DataTransfer;e.items.add(t),m.files=e.files}catch{}z(t)}});const I={biology:"biology",chemistry:"chemistry",physics:"physics",mathematics:"mathematics",furtherMathematics:"mathematics",computerScience:"computer science",englishLanguage:"english",englishLiterature:"english",geography:"geography",french:"languages"};async function N(s){t=s,o();const i=e("deck-detail");i.innerHTML="",i.append(a("div",{style:`
          text-align:center;
          color:var(--muted);
          padding:50px 0;
        `},"Loading deck…")),x("deck");try{const t=await h.getDeck(s);r.currentDeck=t,function(t){const o=e("deck-detail");o.innerHTML="";const s=t.export||null,i=s?.deck||null,r=a("div",{class:"deck-detail-header"},a("div",{class:"deck-detail-emoji"},scAuto(i?.emoji||"book-open")),a("div",{},a("h2",{class:"deck-detail-title"},t.name||"Untitled deck"),a("div",{class:"section-sub",style:"margin:0"},t.description||"No description provided."),a("div",{style:"margin-top:8px;display:flex;gap:5px;flex-wrap:wrap"},L(t)))),c=a("div",{class:"deck-detail-stats",style:"flex-wrap:wrap"},b(t.cardCount??"—","Cards"),b(t.downloads??0,"Downloads"),b(null!=t.rating?.average?Number(t.rating.average).toFixed(1):"—",null!=t.rating?.count?t.rating.count+" ratings":"Rating"),b(t.author||"—","Author")),l=a("div",{style:`
          margin:18px 0;
          padding:16px;
          background:var(--surface);
          border:1px solid var(--border);
          border-radius:var(--r-sm);
        `},f("Source deck ID",i?.id),f("Export version",s?.version),f("Exported",s?.exportedAt?R(s.exportedAt):null),f("Subject",t.subject),f("Level",t.level),f("Exam board",t.examBoard)),d=a("div",{style:"display:flex;gap:10px;flex-wrap:wrap"},(()=>{const e=g([scIcon("download")," Download deck"],"primary");return e.addEventListener("click",()=>async function(e,t){if(!t.disabled){t.disabled=!0,t.textContent="Downloading…";try{const s=await h.exportDeck(e.id),o=JSON.stringify(s,null,2),i=new Blob([o],{type:"application/json"}),n=URL.createObjectURL(i),t=document.createElement("a");t.href=n,t.download=function(e){return`${P(e.subject)||"misc"}__${P(e.name)}.json`}(e),document.body.appendChild(t),t.click(),t.remove(),setTimeout(()=>URL.revokeObjectURL(n),1e3)}catch(e){alert("Download failed: "+e.message)}finally{t.disabled=!1,t.replaceChildren(scIcon("download")," Download deck")}}}(t,e)),e})(),(()=>{const e=g("＋ Add to dashboard","ghost");return e.addEventListener("click",()=>function(e){!function(t){const s=a("div",{class:"sc-modal-overlay",onclick:e=>{e.target===s&&E()}}),o=a("div",{class:"sc-modal-box"},a("div",{class:"sc-modal-header"},a("h3",{class:"sc-modal-title"},t),a("button",{class:"sc-modal-close","aria-label":"Close",onclick:()=>E()},scIcon("close"))),a("div",{class:"sc-modal-body"}));s.appendChild(o),n.appendChild(s),(t=>{const c=O.load(),d=Array.isArray(c.folders)?c.folders:[],s=a("div",{class:"sc-modal-status"}),u=a("label",{class:"sc-field-label"},"Subject"),o=a("select",{class:"sc-select"});Object.entries(y).forEach(([t,n])=>{const s=a("option",{value:t},n.name);t===(e.subject&&y[e.subject]?e.subject:v)&&(s.selected=!0),o.appendChild(s)});const m=a("label",{class:"sc-field-label"},"Folder (optional)"),n=a("select",{class:"sc-select"});function l(){const e=o.value;n.innerHTML="",n.appendChild(a("option",{value:""},"— No folder (top level) —")),d.filter(t=>t.subjectKey===e).forEach(e=>{n.appendChild(a("option",{value:e.id},e.name))}),n.appendChild(a("option",{value:"__new__"},"+ New folder…"))}l(),o.addEventListener("change",l);const i=a("input",{type:"text",class:"sc-text-input",placeholder:"New folder name",style:"display:none;margin-top:8px"});n.addEventListener("change",()=>{i.style.display="__new__"===n.value?"":"none"});const r=g("Add to dashboard","primary",{full:!0});r.addEventListener("click",async()=>{s.className="sc-modal-status",s.textContent="",r.disabled=!0;try{const t=o.value||v;let a=n.value||null;if("__new__"===a){const e=i.value.trim();if(!e)throw i.focus(),Error("Enter a name for the new folder.");a=O.createFolder(e,t,null).id}const r=await h.exportDeck(e.id);try{"function"==typeof ensureSubjectKeyExists&&ensureSubjectKeyExists(t,y[t]?.name)}catch(e){console.warn("[SCIMA] community import: could not seed subject",t,e)}O.addDeckToDashboard(r,e,t,a),s.className="sc-modal-status ok",s.textContent=`Added to ${y[t]?.name||t} ✓`,setTimeout(()=>E(),900)}catch(e){s.className="sc-modal-status err",s.textContent=e.message}finally{r.disabled=!1}}),t.append(u,o,m,n,i,a("div",{style:"margin-top:16px"},r),s)})(o.querySelector(".sc-modal-body")),n.classList.add("sc-modal-open")}(`Add "${e.name}" to dashboard`)}(t)),e})(),(()=>{const e=g([scIcon("link")," Copy link"],"ghost");return e.addEventListener("click",async()=>{const s=function(e){return`${location.origin+location.pathname.replace(/index\.html$/,"")}#community/${encodeURIComponent(e)}`}(t.id),n="function"==typeof copyTextToClipboard&&await copyTextToClipboard(s);"function"==typeof showToast&&showToast(n?"Deck link copied ✓":"Copy failed — link: "+s,n?2500:6e3),n&&e.replaceChildren(scIcon("check")," Copied")}),e})());o.append(r,c,l,d)}(t)}catch(e){i.innerHTML="",i.append(a("div",{class:"empty-state"},a("div",{class:"big-emoji"},scIcon("alert")),a("div",{},e.message),g("Back to decks","ghost",{small:!0,onclick:()=>x("search")})))}}function b(e,t){return a("div",{class:"stat-box"},a("div",{class:"stat-num"},e+""),a("div",{class:"stat-lab"},t))}function f(e,t){return a("div",{style:`
        display:flex;
        justify-content:space-between;
        gap:20px;
        padding:5px 0;
        font-size:12px;
      `},a("span",{style:"color:var(--muted)"},e),a("span",{style:"text-align:right;font-weight:700;overflow-wrap:anywhere"},t==null||""===t?"—":t+""))}function P(e){return((e||"deck")+"").trim().replace(/[^a-z0-9-_ ]/gi,"").replace(/\s+/g,"_").slice(0,80)||"deck"}return document.getElementById("upload-btn").addEventListener("click",async()=>{const t=e("upload-btn");if(t.disabled)return;if(!r.upload.parsed)return void l(null,"Choose a valid SCIMA deck export first.",!0);c.value.trim()&&(S(c.value),c.value="");const s=e("upload-desc").value,o=e("upload-author").value.trim(),a=e("upload-subject").value,d=e("upload-level").value,u=e("upload-exam-board").value,f={description:s,author:o,tags:[...r.upload.tags]},i=F(r.upload.parsed,f);if(i.length)l(null,i.join(" "),!0);else{t.disabled=!0,t.textContent="Uploading…",l(null,"",!1);try{const i=(n=r.upload.parsed.deck,{...n,cards:n.cards.map(e=>({...e,frontImage:null,backImage:null}))}),t={version:r.upload.parsed.version,exportedAt:r.upload.parsed.exportedAt,deck:{...i,subject:a,level:d,examBoard:u},citedSources:Array.isArray(r.upload.parsed.citedSources)?r.upload.parsed.citedSources:[],meta:{description:s,author:o,tags:[...r.upload.tags]}};l(null,`Uploaded ✓ "${(await h.createDeck("function"==typeof scimaStamp?scimaStamp(t,"share","deck"):t)).name}"`,!1),r.upload.parsed=null,r.upload.tags=[],m.value="",e("upload-file-name").textContent="Drop a SCIMA JSON export here",e("upload-extracted").style.display="none",e("upload-desc").value="",e("upload-author").value="",e("upload-subject").value="",e("upload-level").value="",e("upload-exam-board").value="",c.value="",w(),await D()}catch(e){l(null,"Upload failed: "+e.message,!0)}finally{t.disabled=!1,t.textContent="Upload deck"}var n}}),async function(){await async function(){const t=e("api-dot"),n=e("api-label");t.classList.remove("ok");try{const e=await h.health();if("ok"!==e?.status)throw Error("Unexpected health response");t.classList.add("ok"),n.textContent="Server online at "+u}catch{n.textContent="Server temporarily offline at "+u}}(),await D();const t="function"==typeof scParseHash?scParseHash():null;t&&"community"===t.segs[0]&&t.segs[1]&&(s=t.raw,N(t.segs[1]))}}window.renderCommunity=function(e){t=null,e.classList.add("sc-root"),e.innerHTML=a,n=e;const s=r();"function"==typeof s&&s()}}()