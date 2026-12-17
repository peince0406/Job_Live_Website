/* ============================================================
   GTechJobs — app.js
   Real-time IT job portal for Ahmedabad & Vadodara
   Data: jobs.json (fetched at load; localStorage cache fallback)
   ============================================================ */
"use strict";

/* ---------- tiny DOM helpers ---------- */
const $  = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g,
  m => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));

const MIN = 60000, HOUR = 3600000, DAY = 86400000;

/* ---------- state ---------- */
let COMPANIES = {};   // name -> {city, logo, color, careers, website}
let jobs = [];        // active job objects
let savedIds  = JSON.parse(localStorage.getItem("gtj_saved")  || "[]");
let alerts    = JSON.parse(localStorage.getItem("gtj_alerts")  || "[]");
let syncLog   = JSON.parse(localStorage.getItem("gtj_log")     || "[]");
let settings  = Object.assign({interval: 60, demo: true},
                 JSON.parse(localStorage.getItem("gtj_set") || "{}"));
let knownIds = new Set();       // every job id ever seen this session
let newIds   = new Set();       // discovered since page open -> "JUST POSTED"
let detailId = null;

/* active filter state */
const F = { q: "", city: "all", exp: "all", skill: null, date: "all" };

const persist = (k, v) => localStorage.setItem("gtj_" + k, JSON.stringify(v));

/* ---------- time formatting ---------- */
function ago(t){
  const d = Date.now() - t;
  if (d < 0) return "just now";
  if (d < MIN)     return Math.max(1, Math.round(d / MIN)) + " min ago";
  if (d < DAY)     return Math.round(d / HOUR) + " hrs ago";
  return Math.round(d / DAY) + " days ago";
}
function badge(t){
  const d = Date.now() - t;
  if (d < 30 * MIN) return {cls: "new", txt: "🆕 Just Posted"};
  if (d < DAY)      return {cls: "new", txt: "New Today"};
  return null;
}

/* ---------- toasts ---------- */
function toast(html, title){
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<span class="t">${esc(title || "Live")}</span><span>${html}</span>`;
  const box = $("#toasts");
  if (box.children.length > 4) box.firstElementChild.remove();
  box.appendChild(el);
  setTimeout(() => { el.style.transition = "opacity .4s"; el.style.opacity = 0;
                     setTimeout(() => el.remove(), 400); }, 5200);
}

/* ============================================================
   SEARCH + FILTER LOGIC  (the fixed engine)
   - real-time: fires on every input keystroke (no button needed)
   - case-insensitive everywhere
   - multi-word: EVERY word must match somewhere (word-AND),
     so "python django" narrows, "simform react" finds the right card
   - searched fields: title, company, city, skills, level, salary, summary
   - combines with City / Experience / Skill-chip / Date filters
   ============================================================ */
function jobHaystack(j){
  // one lowercase string with all searchable content (cached on the job)
  if (!j._hay) {
    j._hay = [j.title, j.company, j.city, j.level, j.salary,
              (j.skills || []).join(" "), j.summary || ""]
              .join(" \u0001 ").toLowerCase();
  }
  return j._hay;
}

function matchesSearch(j){
  if (!F.q) return true;
  const hay = jobHaystack(j);
  // every whitespace-separated word must appear somewhere
  return F.q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

function matchesFilters(j){
  if (F.city !== "all" && j.city !== F.city) return false;
  if (F.exp  !== "all" && j.experience !== F.exp) return false;
  if (F.skill && !(j.skills || []).some(s =>
        s.toLowerCase().includes(F.skill.toLowerCase()))) return false;
  if (F.date !== "all") {
    const d = Date.now() - j.posted;
    if (F.date === "1" && d > HOUR)      return false;
    if (F.date === "0" && d > DAY)       return false;
    if (F.date === "7" && d > 7 * DAY)   return false;
  }
  return true;
}

const visibleJobs = () =>
  jobs.filter(j => matchesSearch(j) && matchesFilters(j))
      .sort((a, b) => b.posted - a.posted);   // latest first, always

/* ============================================================
   RENDERING
   ============================================================ */
function jobCard(j){
  const c = COMPANIES[j.company] || {logo: "??", color: "#64748b"};
  const b = badge(j.posted);
  const isSaved = savedIds.includes(j.id);
  const flash = newIds.has(j.id) ? " flash" : "";
  const isLI = j.source === "linkedin";
  return `<article class="jcard${flash}" data-id="${j.id}">
    ${b ? `<span class="bmsg ${b.cls}">${b.txt}</span>` : ""}
    ${isLI ? `<span class="bmsg li" title="Synced live from LinkedIn">in LinkedIn</span>` : ""}
    <div class="jtop" style="padding-top:${b || isLI ? "18px" : "0"}">
      <div class="jlogo" style="background:${isLI ? "#0a66c2" : c.color}">${esc(c.logo)}</div>
      <div class="jmain">
        <div class="jtitle" data-open="${j.id}">${esc(j.title)}</div>
        <div class="jcomp">${esc(j.company)}</div>
        <div class="jloc">📍 ${esc(j.city)}</div>
      </div>
    </div>
    <div class="jmeta">
      ${j.salary ? `<span class="tag sal">💰 ${esc(j.salary)}</span>` : ""}
      <span class="tag ${j.experience === "fresher" ? "fresh" : "exp"}">
        ${j.experience === "fresher" ? "🌱 Fresher" : "🧑‍💻 " + esc(j.level)}</span>
      ${(j.skills || []).slice(0, 4).map(s => `<span class="tag">${esc(s)}</span>`).join("")}
    </div>
    <div class="jfoot">
      <span class="ptime">🕒 ${ago(j.posted)}</span>
      <button class="bkm ${isSaved ? "on" : ""}" data-save="${j.id}"
              title="${isSaved ? "Remove from saved" : "Save job"}">${isSaved ? "★" : "☆"}</button>
      <a class="btn apply sm" href="${j.applyUrl}" target="_blank"
         rel="noopener noreferrer">Apply Now ↗</a>
    </div>
  </article>`;
}

function renderJobs(){
  const list = visibleJobs();
  $("#jobs-grid").innerHTML = list.length
    ? list.map(jobCard).join("")
    : `<div class="empty" style="grid-column:1/-1">
         <div class="ic">🔍</div><b>No jobs match your filters</b><br>
         Try a different keyword or <button class="linklike" data-clear="1">clear all filters</button>.
       </div>`;
  $("#res-count").innerHTML =
    `Showing <b>${list.length}</b> of ${jobs.length} jobs`;
  const activeChips = [];
  if (F.q)          activeChips.push(`“${F.q}”`);
  if (F.city !== "all") activeChips.push(F.city);
  if (F.exp  !== "all") activeChips.push(F.exp === "fresher" ? "Fresher" : "Experienced");
  if (F.skill)     activeChips.push(F.skill);
  if (F.date !== "all") activeChips.push(
    F.date === "1" ? "Last hour" : F.date === "0" ? "Today" : "This week");
  $("#active-filters").innerHTML = activeChips.length
    ? `<span class="lbl" style="margin:0">Filters:</span>` +
      activeChips.map(a => `<span class="chip on">${esc(a)}</span>`).join("")
    : "";
  $("#btn-clear").style.display = activeChips.length ? "" : "none";
}

/* ---------- saved / alerts / stats / admin renders ---------- */
function renderSaved(){
  const list = jobs.filter(j => savedIds.includes(j.id))
                   .sort((a, b) => b.posted - a.posted);
  $("#saved-grid").innerHTML = list.length ? list.map(jobCard).join("")
    : `<div class="empty" style="grid-column:1/-1"><div class="ic">☆</div>
       <b>No saved jobs yet</b><br>Tap the star on any job card to bookmark it here.</div>`;
  $("#saved-count").innerHTML =
    `<b>${list.length}</b> saved job${list.length !== 1 ? "s" : ""}`;
}

function renderAlerts(){
  const g = $("#alerts-grid");
  if (!alerts.length) {
    g.innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="ic">🔔</div>
      <b>No alerts yet</b><br>Add a keyword above — you'll get an instant popup
      when a new matching job syncs in.</div>`;
    return;
  }
  g.innerHTML = alerts.map((a, i) => {
    const hay = j => (j.title + " " + j.skills.join(" ")).toLowerCase();
    const n = jobs.filter(j => hay(j).includes(a.kw.toLowerCase())).length;
    return `<div class="jcard"><div class="jtop">
      <div class="jlogo" style="background:#fbbf24">🔔</div>
      <div class="jmain">
        <div class="jtitle">“${esc(a.kw)}”</div>
        <div class="jcomp">${n} matching job${n !== 1 ? "s" : ""} right now</div>
        <div class="jloc">Created ${ago(a.t)}</div>
      </div></div>
      <div class="jfoot">
        <button class="bkm on" data-delalert="${i}" title="Delete alert">🗑</button>
      </div></div>`;
  }).join("");
}

function renderStats(){
  const ahm   = jobs.filter(j => j.city === "Ahmedabad").length;
  const vad   = jobs.filter(j => j.city === "Vadodara").length;
  const rem   = jobs.filter(j => j.city === "Remote").length;
  const li    = jobs.filter(j => j.source === "linkedin").length;
  const fresh = jobs.filter(j => j.experience === "fresher").length;
  const today = jobs.filter(j => Date.now() - j.posted < DAY).length;
  $("#stats-kpis").innerHTML = `
    <div class="kpi"><div class="n">${jobs.length}</div><div class="l">Total live jobs</div></div>
    <div class="kpi"><div class="n g">${today}</div><div class="l">Posted in last 24 hrs</div></div>
    <div class="kpi"><div class="n">${ahm}</div><div class="l">Ahmedabad jobs</div></div>
    <div class="kpi"><div class="n">${vad}</div><div class="l">Vadodara jobs</div></div>
    <div class="kpi"><div class="n w">${rem}</div><div class="l">Remote / Hybrid</div></div>
    <div class="kpi"><div class="n" style="color:#0a66c2">${li}</div><div class="l">From LinkedIn</div></div>
    <div class="kpi"><div class="n w">${fresh}</div><div class="l">Fresher openings</div></div>
    <div class="kpi"><div class="n">${new Set(jobs.map(j => j.company)).size}</div><div class="l">Hiring companies</div></div>`;

  const bySkill = {};
  jobs.forEach(j => (j.skills || []).forEach(s => bySkill[s] = (bySkill[s] || 0) + 1));
  const top = Object.entries(bySkill).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = top[0] ? top[0][1] : 1;
  $("#stats-charts").innerHTML = `<div class="kpi" style="grid-column:1/-1">
    <h4 style="color:var(--tx3);font-size:12.5px;text-transform:uppercase;
       letter-spacing:.7px;margin-bottom:14px">In-demand skills (openings per skill)</h4>
    ${top.map(([s, n]) => `<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
      <span style="width:96px;font-size:13px;color:var(--tx2);flex:none">${esc(s)}</span>
      <div style="flex:1;background:var(--bg2);border-radius:6px;height:20px;overflow:hidden">
        <div style="width:${Math.round(n / max * 100)}%;height:100%;
             background:var(--grad);border-radius:6px"></div>
      </div><b style="width:26px;font-size:13px;color:var(--acc)">${n}</b></div>`).join("")}
  </div>`;

  const byComp = {};
  jobs.forEach(j => byComp[j.company] = (byComp[j.company] || 0) + 1);
  const tc = Object.entries(byComp).sort((a, b) => b[1] - a[1]).slice(0, 10);
  $("#stats-top").innerHTML =
    `<tr><th>Company</th><th>City</th><th>Openings</th><th>Fresher roles</th><th>Newest post</th></tr>` +
    tc.map(([c, n]) => {
      const cj = jobs.filter(j => j.company === c);
      return `<tr><td style="color:var(--tx);font-weight:600">${esc(c)}</td>
        <td>${esc(cj[0].city)}</td><td class="ok">${n}</td>
        <td>${cj.filter(j => j.experience === "fresher").length}</td>
        <td>${ago(Math.max(...cj.map(j => j.posted)))}</td></tr>`;
    }).join("");
}

function renderAdmin(){
  $("#admin-kpis").innerHTML = `
    <div class="kpi"><div class="n">${jobs.length}</div><div class="l">Jobs in index</div></div>
    <div class="kpi"><div class="n g">${SYNC.count}</div><div class="l">Syncs this session</div></div>
    <div class="kpi"><div class="n">${Object.keys(COMPANIES).length}</div><div class="l">Companies tracked</div></div>
    <div class="kpi"><div class="n w">${settings.demo ? "ON" : "OFF"}</div><div class="l">Live-posting demo</div></div>`;
  $("#admin-src").innerHTML =
    `<tr><th>Company</th><th>City</th><th>Careers page (apply link)</th></tr>` +
    Object.entries(COMPANIES).map(([n, c]) =>
      `<tr><td style="color:var(--tx);font-weight:600">${esc(n)}</td><td>${esc(c.city)}</td>
       <td><a href="${c.careers}" target="_blank" rel="noopener"
        style="font-size:12px;word-break:break-all">${esc(c.careers)}</a></td></tr>`
    ).join("");
}

function renderAdminLog(){
  const el = $("#admin-log"); if (!el) return;
  el.innerHTML = `<tr><th>Time</th><th>Sync event</th></tr>` +
    (syncLog.length
      ? syncLog.map(l => `<tr>
          <td style="white-space:nowrap">${new Date(l.t).toLocaleTimeString("en-IN")}</td>
          <td>${esc(l.msg)}</td></tr>`).join("")
      : `<tr><td colspan="2" class="pnd">No sync yet — engine starts on load.</td></tr>`);
}

function renderHeader(){
  $("#h-total").textContent    = jobs.length;
  $("#h-new").textContent      = jobs.filter(j => Date.now() - j.posted < DAY).length;
  $("#h-companies").textContent = new Set(jobs.map(j => j.company)).size;
}

function renderAll(){
  renderJobs(); renderSaved(); renderAlerts(); renderStats();
  renderAdmin(); renderAdminLog(); renderHeader();
}

/* ============================================================
   JOB DETAIL VIEW
   ============================================================ */
function openDetail(id){
  const j = jobs.find(x => x.id === id); if (!j) return;
  detailId = id;
  const c = COMPANIES[j.company] || {logo: "??", color: "#64748b"};
  const b = badge(j.posted);
  const isSaved = savedIds.includes(j.id);
  $("#detail-root").innerHTML = `
    <button class="back" data-view="jobs">← Back to all jobs</button>
    <div class="dhero">
      ${b ? `<span class="bmsg ${b.cls}" style="top:18px;right:18px">${b.txt}</span>` : ""}
      <div class="jtop">
        <div class="jlogo" style="background:${c.color};width:64px;height:64px;
             font-size:20px;border-radius:14px">${esc(c.logo)}</div>
        <div class="jmain">
          <h2>${esc(j.title)}</h2>
          <div class="jcomp" style="font-size:15px">${esc(j.company)}</div>
          <div class="jloc" style="font-size:13px">📍 ${esc(j.city)} · 🕒 Posted ${ago(j.posted)}</div>
        </div>
      </div>
      <div class="jmeta" style="margin-top:16px">
        ${j.salary ? `<span class="tag sal">💰 ${esc(j.salary)}</span>` : ""}
        <span class="tag ${j.experience === "fresher" ? "fresh" : "exp"}">
          ${j.experience === "fresher" ? "🌱 Fresher friendly" : "🧑‍💻 " + esc(j.level)}</span>
        ${(j.skills || []).map(s => `<span class="tag">${esc(s)}</span>`).join("")}
      </div>
    </div>
    <div class="dgrid">
      <div class="dbody jd">
        <h3>Job Description</h3>
        <p>${esc(j.summary) || "Full description available on the company's official career page."}</p>
        <h3>Responsibilities</h3>
        <ul>
          <li>Build and ship features using <b>${esc((j.skills || []).slice(0, 3).join(", ") || "the core stack")}</b> as part of the ${esc(j.company)} engineering team.</li>
          <li>Collaborate with designers, QA and project managers across the delivery lifecycle.</li>
          <li>Write clean, tested and documented code following team standards.</li>
          <li>Participate in code reviews, sprint planning and continuous improvement.</li>
        </ul>
        <h3>Qualifications &amp; Eligibility</h3>
        <ul>
          <li>${j.experience === "fresher"
              ? "Any graduate (BE / B.Tech / MCA / BCA) from the 2024–2026 batches may apply."
              : "Relevant degree plus hands-on experience matching the level mentioned above."}</li>
          <li>Strong fundamentals in ${esc((j.skills || [])[0] || "software development")} and problem solving.</li>
          <li>Good written &amp; verbal English communication.</li>
          <li>Willing to work from the ${esc(j.city)} office${j.experience === "experienced" ? " (hybrid options may apply)" : ""}.</li>
        </ul>
        <h3>Perks &amp; Benefits</h3>
        <ul>
          <li>Health insurance, paid leave and festival perks.</li>
          <li>Learning budget and certification support.</li>
          <li>Five-day work week with flexible hours.</li>
        </ul>
      </div>
      <div class="dside">
        <div class="sbox">
          <h4>Job Summary</h4>
          <div class="kv"><span class="k">Company</span><span class="v">${esc(j.company)}</span></div>
          <div class="kv"><span class="k">Location</span><span class="v">${esc(j.city)}</span></div>
          <div class="kv"><span class="k">Experience</span><span class="v">${j.experience === "fresher" ? "Fresher" : esc(j.level)}</span></div>
          <div class="kv"><span class="k">Salary</span><span class="v">${j.salary ? esc(j.salary) : "Not disclosed"}</span></div>
          <div class="kv"><span class="k">Posted</span><span class="v">${ago(j.posted)}</span></div>
          <div class="kv"><span class="k">Source</span><span class="v">${j.source === "linkedin" ? "🔗 LinkedIn (live sync)" : "Official careers page"}</span></div>
        </div>
        <a class="btn apply" style="width:100%" href="${j.applyUrl}" target="_blank"
           rel="noopener noreferrer">Apply Now — Official Site ↗</a>
        <button class="btn ghost" style="width:100%" data-save="${j.id}">
          ${isSaved ? "★ Saved — view in Saved tab" : "☆ Save this Job"}</button>
        <div style="font-size:11.5px;color:var(--tx3);text-align:center;line-height:1.5">
          You will be redirected directly to <b>${esc(j.company)}</b>'s official
          careers portal. We never ask for your resume or personal data.</div>
      </div>
    </div>`;
  showView("detail");
}

/* ============================================================
   SYNC ENGINE — re-checks jobs.json (the "source of truth")
   every N seconds; new ids surface with a "Just Posted" flash,
   a toast and alert-keyword checks. postDelayMinutes entries are
   held back by the sync engine so they appear "live" later.
   ============================================================ */
const SYNC = { running: false, count: 0 };

function ingest(raw, isInitial){
  let added = 0;
  const pending = [];
  raw.jobs.forEach(o => {
    if (knownIds.has(o.id)) return;
    knownIds.add(o.id);
    const delay = (o.postDelayMinutes || 0) * MIN;
    if (!isInitial && delay === 0) {
      // genuinely new since last sync — goes live immediately
      addJob(o, 0); added++;
    } else if (isInitial && delay > 0) {
      pending.push(o);                       // staged demo posting
    } else {
      addJob(o, o.postedMinutesAgo * MIN);   // part of initial dataset
    }
  });
  return { added, pending };
}

function addJob(o, ageMs){
  let posted;
  if (o.postedIso) {                    // LinkedIn/sync format
    let iso = o.postedIso;
    if (iso.length === 10) iso += "T09:00:00Z";
    posted = new Date(iso).getTime();
  } else {
    posted = Date.now() - ageMs;
  }
  const j = {
    id: o.id, title: o.title, company: o.company,
    city: o.city || (COMPANIES[o.company] || {}).city || "",
    salary: o.salary || "", experience: o.experience || "experienced",
    level: o.level || "", skills: o.skills || [], summary: o.summary || "",
    applyUrl: o.applyUrl || (COMPANIES[o.company] || {}).careers || "#",
    source: o.source || "curated", liUrn: o.liUrn || null,
    posted: isNaN(posted) ? Date.now() : posted,
  };
  jobs.push(j);
  if (ageMs === 0 && !o.postedIso) newIds.add(j.id);
  return j;
}

/* ============================================================
   LINKEDIN LIVE FETCH (client-side, best-effort)
   Tries LinkedIn's guest jobs API directly from the visitor's
   browser. If the network blocks it (CORS / 429), the portal
   simply keeps serving jobs.json — the GitHub Actions workflow
   refreshes that file every hour, so nothing is lost.
   ============================================================ */
const LI_KEYWORDS = ["software developer", "web developer", "python",
                     "react developer", "data analyst", "devops", "QA", "fresher"];
const LI_STATE = { ran: false, added: 0, failed: false };

function liParseHTML(html){
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll(".base-search-card")].map(x => ({
    u: x.getAttribute("data-entity-urn") || "",
    t: (x.querySelector(".base-search-card__title")?.textContent || "").trim(),
    c: (x.querySelector(".base-search-card__subtitle")?.textContent || "").trim(),
    l: (x.querySelector(".job-search-card__location")?.textContent || "").trim(),
    d: x.querySelector("time")?.getAttribute("datetime") || "",
    a: x.querySelector(".base-card__full-link")?.getAttribute("href") || "",
  })).filter(o => o.u && o.t);
}

async function liFetchOne(kw, city){
  const u = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=" +
            encodeURIComponent(kw) + "&location=" + encodeURIComponent(city + ", Gujarat, India") +
            "&f_TPR=r2592000&sortBy=DD&start=0";
  const r = await fetch(u, {cache: "no-store"});
  if (!r.ok) throw new Error("HTTP " + r.status);
  return liParseHTML(await r.text());
}

function liCity(loc){
  const s = loc.toLowerCase();
  if (s.includes("ahmedabad") || s.includes("gandhinagar")) return "Ahmedabad";
  if (s.includes("vadodara") || s.includes("baroda")) return "Vadodara";
  if (s.includes("remote") || s.includes("hybrid")) return "Remote";
  return null;
}

const LI_IT = /developer|engineer|software|analyst|qa|tester|devops|data|cloud|admin|flutter|react|angular|python|java|\.net|php|node|android|ios|machine learning|ai|full ?stack|programmer|ui.?ux|scrum/i;
const LI_NOT_IT = /sales|marketing|recruiter|accountant|finance|nurse|teacher|civil|mechanical|electrical/i;

async function linkedinLiveFetch(){
  if (LI_STATE.ran) return;
  LI_STATE.ran = true;
  let ok = 0, fail = 0, added = 0;
  const el = $("#li-status");
  for (const city of ["Ahmedabad", "Vadodara"]) {
    for (const kw of LI_KEYWORDS) {
      try {
        const cards = await liFetchOne(kw, city);
        ok++;
        const raw = { jobs: cards.map(o => {
          const c = liCity(o.l);
          if (!c) return null;
          const title = o.t;
          if (!LI_IT.test(title) || LI_NOT_IT.test(title)) return null;
          const key = o.u.replace("urn:li:jobPosting:", "");
          return { id: "L" + key.slice(-8), title, company: o.c || "Unknown",
                   city: c, experience: /intern|trainee|fresher|graduate/i.test(title) ? "fresher" : "experienced",
                   level: /senior|lead|principal|architect/i.test(title) ? "5-10 yrs" : "1-5 yrs",
                   skills: [kw.split(" ")[0].replace(/^./, m => m.toUpperCase())],
                   summary: "Live posting synced from LinkedIn — " + o.l +
                            ". Click Apply to view the full description and apply on LinkedIn.",
                   applyUrl: (o.a || "").split("?")[0] || "https://www.linkedin.com/jobs/",
                   postedIso: o.d || new Date().toISOString().slice(0, 10),
                   source: "linkedin", liUrn: key };
        }).filter(Boolean) };
        raw.jobs = raw.jobs.filter(o => !knownIds.has(o.id));
        if (raw.jobs.length) {
          raw.companies = {};   // li jobs carry their own company info
          ingest(raw, false);
          added += raw.jobs.length;
        }
      } catch (e) { fail++; }
    }
  }
  LI_STATE.added = added; LI_STATE.failed = fail > ok;
  if (el) el.innerHTML = fail === 16
    ? `<span class="chip" style="border-color:#f87171;color:#f87171">Browser can't reach LinkedIn directly (CORS) — jobs.json auto-sync (hourly) is your data source</span>`
    : `<span class="chip" style="border-color:#34d399;color:#34d399">Live from LinkedIn: ${added} new · ${ok}/16 queries OK${fail ? " · " + fail + " blocked" : ""}</span>`;
  if (added > 0) {
    toast(`🔗 LinkedIn live: <b>${added}</b> new job${added > 1 ? "s" : ""} added!`, "in");
    log(`LinkedIn live fetch: +${added} jobs (${ok} ok / ${fail} blocked)`);
    checkAlerts(jobs.filter(j => j.source === "linkedin" && (Date.now() - j.posted) < 3600000));
    renderAll();
  } else {
    log(`LinkedIn live fetch: no new postings (${ok} ok / ${fail} blocked)`);
  }
}

async function fetchJobsJSON(){
  try {
    const r = await fetch("jobs.json", {cache: "no-store"});
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    persist("cache", d);                 // cache for offline fallback
    return d;
  } catch (e) {
    const c = localStorage.getItem("gtj_cache");
    if (c) { log("Network fetch failed — using cached jobs.json"); return JSON.parse(c); }
    throw e;
  }
}

async function runSync(manual){
  if (SYNC.running) return;
  SYNC.running = true;
  $("#h-sync").textContent = "…";
  try {
    const raw = await fetchJobsJSON();
    COMPANIES = raw.companies || COMPANIES;
    const { added } = ingest(raw, false);
    if (added > 0) {
      toast(`<b>${added}</b> new job${added > 1 ? "s" : ""} just went live — check the top of the list!`, "⟳ Sync");
      const fresh = jobs.filter(j => newIds.has(j.id));
      checkAlerts(fresh);
    }
    if (manual) toast(`Sync done — index refreshed, ${added} new job${added !== 1 ? "s" : ""}.`, "⟳ Manual sync");
    log(`Sync ${manual ? "(manual)" : ""}: ${added} new · ${jobs.length} total`);
    $("#h-sync").textContent = "just now";
  } catch (e) {
    if (manual) toast("Sync failed — jobs.json unreachable (offline?).", "⚠");
    log("Sync failed: " + e.message);
    $("#h-sync").textContent = "offline";
  }
  SYNC.running = false; SYNC.count++;
  renderAll();
}

function checkAlerts(newJobs){
  if (!newJobs?.length || !alerts.length) return;
  newJobs.forEach(j => {
    const hay = (j.title + " " + j.skills.join(" ") + " " + j.company).toLowerCase();
    alerts.forEach(a => {
      if (hay.includes(a.kw.toLowerCase()))
        toast(`New match for “<b>${esc(a.kw)}</b>” — <b>${esc(j.title)}</b> at ${esc(j.company)}`, "🔔 Alert");
    });
  });
}

function log(msg){
  syncLog.unshift({ t: Date.now(), msg });
  syncLog = syncLog.slice(0, 40);
  persist("log", syncLog);
  renderAdminLog();
}

/* countdown ticker */
let syncTimer = null, cdTimer = null, cd = 60;
function restartTicker(){
  clearInterval(syncTimer); clearInterval(cdTimer);
  const secs = settings.interval || 60;
  cd = secs;
  $("#sync-cd").textContent = cd;
  $("#sync-min").textContent = Math.round(secs / 60);
  syncTimer = setInterval(() => { runSync(false); cd = secs; }, secs * 1000);
  cdTimer  = setInterval(() => { cd = Math.max(0, cd - 1);
                                const el = $("#sync-cd"); if (el) el.textContent = cd; }, 1000);
}

/* ============================================================
   ACTIONS
   ============================================================ */
function toggleSave(id){
  const i = savedIds.indexOf(id);
  if (i >= 0) { savedIds.splice(i, 1); toast("Removed from saved jobs", "☆"); }
  else { savedIds.push(id); toast("Job saved! Find it under the <b>Saved</b> tab.", "★"); }
  persist("saved", savedIds);
  renderAll();
  if (detailId === id) openDetail(id);
}
function delAlert(i){ alerts.splice(i, 1); persist("alerts", alerts); renderAlerts(); }
function addAlert(){
  const kw = $("#al-kw").value.trim();
  if (!kw) { toast("Type a keyword first", "🔔"); return; }
  if (alerts.some(a => a.kw.toLowerCase() === kw.toLowerCase()))
    { toast("This alert already exists", "🔔"); return; }
  alerts.push({ kw, t: Date.now() }); persist("alerts", alerts);
  $("#al-kw").value = ""; renderAlerts();
  toast(`Alert added for “<b>${esc(kw)}</b>” — you'll be notified on new matches`, "🔔");
}

/* Clear ALL filters in one click */
function clearFilters(){
  F.q = ""; F.city = "all"; F.exp = "all"; F.skill = null; F.date = "all";
  $("#q").value = ""; $("#f-city").value = "all"; $("#f-exp").value = "all";
  $$(".f-skill").forEach(x => x.classList.remove("on"));
  $$(".f-date").forEach(x => x.classList.toggle("on", x.dataset.d === "all"));
  renderJobs();
}

function showView(v){
  ["jobs", "detail", "saved", "stats", "alerts", "admin"].forEach(x =>
    $("#v-" + x).classList.toggle("hide", x !== v));
  $$("#nav .nv").forEach(b => b.classList.toggle("on", b.dataset.v === v));
  if (v !== "detail") window.scrollTo({ top: 0 });
}

/* ============================================================
   EVENT WIRING (delegated — survives re-renders)
   ============================================================ */
document.addEventListener("click", e => {
  const t = e.target.closest("[data-open],[data-save],[data-view],[data-delalert],[data-clear]");
  if (!t) return;
  if (t.dataset.open)  { openDetail(t.dataset.open); return; }
  if (t.dataset.save)  { toggleSave(t.dataset.save); return; }
  if (t.dataset.view)  { showView(t.dataset.view); renderAll(); return; }
  if (t.dataset.delalert !== undefined) { delAlert(+t.dataset.delalert); return; }
  if (t.dataset.clear) { clearFilters(); return; }
});

/* ---- THE REAL-TIME SEARCH FIX: filter on every keystroke ---- */
let qTimer = null;
$("#q").addEventListener("input", e => {
  F.q = e.target.value.trim();
  clearTimeout(qTimer);
  qTimer = setTimeout(renderJobs, 80);   // tiny debounce for smoothness
});
$("#q").addEventListener("keydown", e => {
  if (e.key === "Enter") { e.preventDefault(); clearTimeout(qTimer); renderJobs(); }
});

$("#f-city").addEventListener("change", e => { F.city = e.target.value; renderJobs(); });
$("#f-exp").addEventListener("change",  e => { F.exp  = e.target.value; renderJobs(); });
$("#btn-search").addEventListener("click", () => {
  F.q = $("#q").value.trim(); renderJobs();
});
$("#btn-clear").addEventListener("click", clearFilters);

$$(".f-skill").forEach(b => b.addEventListener("click", () => {
  const wasOn = b.classList.contains("on");
  $$(".f-skill").forEach(x => x.classList.remove("on"));
  if (wasOn) F.skill = null;
  else { b.classList.add("on"); F.skill = b.dataset.s; }
  renderJobs();
}));
$$(".f-date").forEach(b => b.addEventListener("click", () => {
  $$(".f-date").forEach(x => x.classList.remove("on"));
  b.classList.add("on"); F.date = b.dataset.d; renderJobs();
}));

$$("#nav .nv").forEach(b => b.addEventListener("click", () => {
  showView(b.dataset.v); renderAll();
}));

$("#al-add").addEventListener("click", addAlert);
$("#sync-now").addEventListener("click", () => { toast("Sync started…", "⟳"); runSync(true); });
$("#sync-int").addEventListener("change", e => {
  settings.interval = +e.target.value; persist("set", settings);
  restartTicker(); toast("Auto-sync interval set to " + e.target.value + "s", "⚙");
});

/* manual job add (admin) */
$("#aj-add").addEventListener("click", () => {
  const title = $("#aj-title").value.trim(), comp = $("#aj-comp").value.trim();
  if (!title || !comp) { toast("Job title and company are required", "⚠"); return; }
  const o = {
    id: "A" + Date.now(), title, company: comp,
    city: $("#aj-city").value,
    salary: $("#aj-sal").value.trim(),
    experience: $("#aj-exp").value,
    level: $("#aj-exp").value === "fresher" ? "0-1 yrs" : "1-3 yrs",
    skills: $("#aj-skills").value.split(",").map(s => s.trim()).filter(Boolean),
    summary: $("#aj-jd").value.trim(),
    applyUrl: $("#aj-url").value.trim() || "https://www.google.com/search?q=" +
              encodeURIComponent(comp + " careers"),
    postedMinutesAgo: Math.max(0, +$("#aj-time").value || 0),
  };
  if (!COMPANIES[comp])
    COMPANIES[comp] = { city: o.city, logo: comp.slice(0, 2).toUpperCase(),
                        color: "#64748b", careers: o.applyUrl, website: o.applyUrl };
  knownIds.add(o.id);
  const j = addJob(o, o.postedMinutesAgo * MIN);
  ["#aj-title", "#aj-comp", "#aj-sal", "#aj-url", "#aj-skills", "#aj-jd", "#aj-time"]
    .forEach(s => $(s).value = "");
  log(`Manual add: "${title}" @ ${comp}`);
  toast("Job added and published", "✅");
  checkAlerts([j]);
  renderAll();
});

$("#md-close").addEventListener("click", () => $("#modal-bg").classList.remove("show"));
$("#modal-bg").addEventListener("click", e => {
  if (e.target.id === "modal-bg") e.target.classList.remove("show");
});

/* ============================================================
   BOOT
   ============================================================ */
(async function init(){
  $("#sync-int").value = String(settings.interval || 60);
  try {
    const raw = await fetchJobsJSON();
    COMPANIES = raw.companies || {};
    ingest(raw, true);
    log(`Loaded ${jobs.length} jobs from ${Object.keys(COMPANIES).length} Gujarat companies`);
  } catch (e) {
    log("Boot failed — jobs.json unreachable: " + e.message);
    $("#jobs-grid").innerHTML =
      `<div class="empty" style="grid-column:1/-1"><div class="ic">⚠</div>
       <b>Could not load jobs.json</b><br>Open this portal via a local server
       (see README) — file:// fetch is blocked by browsers.</div>`;
  }
  renderAll();
  restartTicker();
  runSync(false);          // immediate first sync
  linkedinLiveFetch();     // best-effort live LinkedIn pull (see LI_STATE)

  /* staged "live posting" demo: a brand-new Radixweb junior role
     drops into the list ~2.5 min after the page opens (postDelayMinutes) */
  if (settings.demo) {
    setTimeout(async () => {
      try {
        const raw = await fetchJobsJSON();
        raw.jobs = raw.jobs.filter(o => o.postDelayMinutes);
        const staged = raw.jobs.filter(o => !knownIds.has(o.id));
        if (staged.length) {
          ingest({ jobs: staged }, false);
          toast(`🆕 New job just posted: <b>${esc(staged[0].title)}</b> at
                 <b>${esc(staged[0].company)}</b> — it's at the top now!`, "Live");
          log(`New posting detected: "${staged[0].title}" @ ${staged[0].company}`);
          const fresh = jobs.filter(j => newIds.has(j.id));
          checkAlerts(fresh);
          renderAll();
        }
      } catch (e) { /* demo only */ }
    }, 150000);
  }
})();
