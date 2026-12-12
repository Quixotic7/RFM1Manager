// RFM1Manager UI (vanilla JS)
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const status = (t) => { $("#status").textContent = t; };
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: opts.body && !(opts.body instanceof Blob) ? { "Content-Type": "application/json" } : {}, ...opts,
    body: opts.body && !(opts.body instanceof Blob) && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body });
  const t = r.headers.get("content-type") || "";
  const v = t.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error(v.error || v);
  return v;
}
// "Test in RemoteFM1": the manager's copy of the site with this file loaded (lib/site.js, public/rfm1m/loader.js)
const testUrl = (file, id) => `/rfm1/site/?rfm1=${encodeURIComponent(file)}&rfm1id=${encodeURIComponent(id)}`;
const testLink = (href, text = "Test in RemoteFM1") => `<a class="btn" href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;
const fmtSize = (n) => n == null ? "" : n > 1e6 ? (n / 1048576).toFixed(2) + " MiB" : (n / 1024).toFixed(0) + " KiB";

// tabs
for (const b of document.querySelectorAll("#tabs button")) b.onclick = () => {
  document.querySelectorAll("#tabs button, .tab").forEach((x) => x.classList.remove("on"));
  b.classList.add("on"); $("#" + b.dataset.tab).classList.add("on");
  ({ jobs: loadJobs, decisions: loadDecisions, hub: () => !HUB && loadHub(), meta: loadMeta, readme: () => !$("#rd-text").value && loadReadme(), move: loadMove })[b.dataset.tab]?.();
};

// ---------- catalog ----------
let CAT = null, CAT_MOVE = null, CAT_UP = false;
// the Move catalog's state for one id: its row in /api/move (only firmwares with a released .rfm1 are there), or none
const moveOf = (id) => CAT_MOVE?.firmwares?.find((m) => m.id === id) || CAT_MOVE?.firmwares?.find((m) => m.id === id.replace(/_/g, "")) || null;
// why a catalog firmware is not on RemoteFM1 / the Move (null: it is on both)
function catWhy(f) {
  const out = [], m = moveOf(f.id);
  const twin = !f.releaseFile && f.repo && CAT.firmwares.find((x) => x !== f && x.releaseFile && x.repo && x.repo.toLowerCase() === f.repo.toLowerCase());
  if (twin) return `Listed as ${twin.id} (${twin.releaseFile}): this glue is not the released file`;
  if (!f.releaseFile) out.push(f.glue?.gated && !f.hostedDespiteGate ? `Gated, not built as .rfm1: ${f.glue.gated}` : !f.glue?.rfm1 ? "A native core only: no .rfm1 glue" : "Ported: waiting for the next release (the Move follows it)");
  else if (CAT_MOVE && !m) out.push("Move: not in its catalog yet (built after the release)");
  else if (CAT_MOVE && m.state !== "live") out.push(`Move: ${m.state}${m.why ? `: ${m.why}` : ""}`);
  return out.length ? out.join(" · ") : null;
}
const onMove = (f) => moveOf(f.id)?.state === "live";   // (moveOf is defined above; it matches ids without their underscores, as the Move's are)
$("#cat-show").value = (() => { try { return localStorage.getItem("rfm1m.cat.show") || "all"; } catch { return "all"; } })();
$("#cat-show").onchange = () => { try { localStorage.setItem("rfm1m.cat.show", $("#cat-show").value); } catch {} renderCatalog(CAT_UP); };
async function loadCatalog(upstream = false, force = false) {
  status(upstream ? "checking upstream releases…" : "loading catalog…");
  try {
    await loadWhy();
    [CAT, CAT_MOVE] = await Promise.all([api(`/api/catalog?upstream=${upstream ? 1 : 0}&force=${force ? 1 : 0}`), api("/api/move").catch(() => null)]);
    CAT_UP = upstream;
    const hubInfo = CAT.hub ? `, firmware hub ${CAT.hub.from ? `via ${CAT.hub.from === "hub" ? "thefirmwarehub.com" : "remotefm1.com (fallback)"} ${esc(CAT.hub.updated || "")}${CAT.hub.stale ? " (stale copy)" : ""}` : '<span class="warn">unreachable</span>'}` : "";
    $("#cat-info").innerHTML = `release <a href="${esc(CAT.release.url)}" target="_blank" rel="noopener">${esc(CAT.release.tag)}</a> (${CAT.release.assets} assets), glue from branch <code>${esc(CAT.glueRef)}</code>${hubInfo}`;
    renderCatalog(upstream);
    status("");
  } catch (e) { status("error: " + e.message); }
}
function renderCatalog(up) {
  const tb = $("#cat-table tbody");
  const show = $("#cat-show").value, noRfm1 = (f) => !f.releaseFile;
  const list = CAT.firmwares.filter((f) => show === "all" || (show === "rfm1" && noRfm1(f)) || (show === "move" && !onMove(f)) ||
    (show === "missing" && !!catWhy(f) && !/^Listed as /.test(catWhy(f))) || (show === "hosted" && f.hostedDespiteGate));
  $("#cat-count").textContent = `${list.length} of ${CAT.firmwares.length} shown · ${CAT.firmwares.filter(noRfm1).length} not released as .rfm1 · ${CAT_MOVE ? CAT.firmwares.filter((f) => !onMove(f)).length + " not on the Move" : "Move catalog unread"}`;
  tb.innerHTML = list.map((f) => {
    const u = f.upstream;
    const h = f.hub;
    const ghCell = u?.tag ? `<code>${esc(u.tag)}</code> <span class="mut">${esc((u.sha || "").slice(0, 7))} (GitHub ${esc(u.source)})</span>` : `<span class="warn">${esc(u?.error || "?")}</span>`;
    const hubCell = !h ? "" : h.ok ? `<br><code>${esc(h.raw)}</code> <span class="mut">${esc((h.sha || "").slice(0, 7))} (hub release)</span>`
      : h.raw ? `<br><span class="mut" title="${esc(h.reason || "")}">hub ${esc(h.raw)}${h.reason && !/not newer/.test(h.reason) ? " (not used)" : ""}</span>` : "";
    // the author's target (their RemoteFM1Metadata.json) and the owner's pin (pins.json), with the pick's warnings
    const pw = (f.pickWarnings || []).join("\n");
    const tgtCell = !up ? "" : (f.authorTarget ? `<br><span class="${pw ? "warn" : "mut"}" title="${esc(pw)}">author's target: <code>${esc(f.authorTarget)}</code></span>` : pw ? `<br><span class="warn" title="${esc(pw)}">pick warnings</span>` : "")
      + (f.ownerPin ? `<br><span class="pill warn">owner: ${esc(f.ownerPin.tag || (f.ownerPin.ignoreTarget ? "ignore target" : "") || (f.ownerPin.allowDowngrade ? "allow downgrade" : ""))}</span>` : "")
      + (f.glue?.rfm1 ? ` <button class="mini" data-pin="${esc(f.id)}" title="the owner's pin: a tag, 'ignore' (the author's target) or 'downgrade' (allow it); empty clears">pin…</button>` : "");
    const upCell = !up ? '<span class="mut">—</span>' : ghCell + hubCell + tgtCell;
    const src = f.update ? (f.update.source === "hub" ? "hub release" : f.update.source === "target" ? "author's target" : f.update.source === "owner" ? "owner's pin" : `GitHub ${f.update.source}`) : "";
    const flag = !up ? "" : f.updateAvailable ? `<span class="pill warn" title="${esc(f.update.version)} at ${esc(f.update.sha.slice(0, 7))}">update: ${esc(f.update.version)}</span><br><span class="mut">${esc(src)}</span>` : f.pinMatchesStable ? '<span class="pill ok">at stable</span>' : u?.tag ? '<span class="pill mut">pin ≠ tag</span>' : "";
    const pinOk = f.glue?.pin && f.releaseCommit && f.glue.pin.startsWith(f.releaseCommit) ? "" : f.releaseCommit ? ' <span class="warn" title="the release file was built from another commit">≠ release</span>' : "";
    return `<tr>
      <td><b>${esc(f.id)}</b>${f.hostedDespiteGate ? ' <span class="pill warn" title="' + esc(f.hostedDespiteGate) + '">hosted only</span>' : ""}${f.virtual ? ' <span class="pill" title="runs in RemoteFM1 apps only, never on an FM-1">Fantasy CFW</span>' : ""}</td>
      <td>${esc(f.name)} ${esc(f.version || "")}<br><span class="mut">${esc(f.authors.join(", "))} · ${esc(f.license || "")}</span></td>
      <td>${f.releaseFile ? `<code>${esc(f.releaseFile)}</code><br><span class="mut">${fmtSize(f.size)}</span>` : `<span class="warn">not released</span>${f.glue?.gated && !f.hostedDespiteGate ? `<br><span class="mut" title="${esc(f.glue.gated)}">gated</span>` : !f.glue?.rfm1 ? '<br><span class="mut">no .rfm1 glue</span>' : ""}`}</td>
      <td>${(() => { const m = moveOf(f.id); return !CAT_MOVE ? '<span class="mut">?</span>' : !m ? '<span class="warn">not listed</span>' : m.state === "live" ? `<span class="ok">${esc(m.live || "live")}</span>` : `<span class="warn" title="${esc(m.why || "")}">${esc(m.state)}</span>${m.why ? `<br><span class="mut">${esc(m.why)}</span>` : ""}`; })()}</td>
      <td>${(() => { const w = catWhy(f), n = WHY[f.id] || (f.repo && WHY[f.repo.toLowerCase()]); return !w && !n ? '<span class="ok">listed</span>' : `${w ? `<span class="warn">${esc(w)}</span>` : ""}${n ? `<br><span class="mut" title="${esc(n.date)}">${esc(n.by)}: ${esc(n.why)}</span>` : ""}<br>${reqButton(f.id, f.name || f.id, "catalog", [w, n?.why].filter(Boolean).join(" · "))}`; })()}</td>
      <td>${f.repo ? `<a href="https://github.com/${esc(f.repo)}" target="_blank" rel="noopener">${esc(f.repo)}</a>` : ""}<br><span class="mut">${esc(f.glue?.family || "")}</span></td>
      <td>${esc(f.glue?.version || (f.glue?.versionFile ? "file" : ""))}</td>
      <td><code>${esc((f.glue?.pin || "").slice(0, 7))}</code>${pinOk}</td>
      <td>${upCell}</td><td>${flag}</td>
      <td>${f.releaseFile || f.glue?.rfm1 ? testLink(`/rfm1m/open/${f.id}`) + " " : ""}${f.glue?.rfm1 ? `<button data-b="${esc(f.id)}">Rebuild</button> <button data-u="${esc(f.id)}"${up && !f.updateAvailable ? " disabled" : ""}>Update + build</button>` : '<span class="mut">no fm1_add_rfm1</span>'}</td></tr>`;
  }).join("");
  wireReq(tb, () => renderCatalog(CAT_UP));
  tb.querySelectorAll("button[data-b]").forEach((b) => b.onclick = () => startBuild(b.dataset.b, false));
  tb.querySelectorAll("button[data-u]").forEach((b) => b.onclick = () => startBuild(b.dataset.u, true));
  tb.querySelectorAll("button[data-pin]").forEach((b) => b.onclick = async () => {
    const f = CAT.firmwares.find((x) => x.id === b.dataset.pin), o = f.ownerPin || {};
    const v = prompt(`Owner's pin for ${f.id}: a tag to build (wins over everything), "ignore" (the manager's own pick, not the author's target), "downgrade" (allow the author's older target), or empty to clear`, o.tag || (o.ignoreTarget ? "ignore" : o.allowDowngrade ? "downgrade" : ""));
    if (v === null) return;
    const t = v.trim(), body = t === "ignore" ? { ignoreTarget: true } : t === "downgrade" ? { allowDowngrade: true } : t ? { tag: t } : {};
    try { await api(`/api/pins/${f.id}`, { method: "PUT", body }); loadCatalog(true, true); } catch (e) { alert(e.message); }
  });
}
async function startBuild(id, update) {
  try { const j = await api("/api/build", { method: "POST", body: { id, update } }); openJobTab(j.id); }
  catch (e) { alert(e.message); }
}
async function loadSite() {
  try {
    const s = await api("/api/site");
    $("#site-info").innerHTML = s.commit ? `site <code>${esc(s.commit.slice(0, 7))}</code> ${esc(s.subject || "")}${s.current ? "" : ` <span class="warn">origin/main is ${esc((s.originMain || "?").slice(0, 7))}: refresh</span>`}` : '<span class="mut">site not exported yet (the first test exports it)</span>';
  } catch (e) { $("#site-info").textContent = e.message; }
}
$("#site-refresh").onclick = async () => {
  $("#site-info").textContent = "fetching RemoteFM1 origin/main…";
  try { await api("/api/site/refresh", { method: "POST" }); } catch (e) { alert(e.message); }
  loadSite();
};
loadSite();
$("#cat-load").onclick = () => loadCatalog(false, true);
$("#cat-up").onclick = () => loadCatalog(true, true);
$("#cat-update-all").onclick = async () => {
  if (!confirm("Update every firmware with a newer stable release (GitHub, or the firmware hub's non-beta release), and build each?")) return;
  try { const j = await api("/api/build-all", { method: "POST", body: { update: true } }); openJobTab(j.id); } catch (e) { alert(e.message); }
};

// ---------- jobs & logs ----------
let follow = null, jobsTimer = null;
function openJobTab(id) { $('#tabs button[data-tab="jobs"]').click(); watchJob(id); }
async function loadJobs() {
  const [jobs, logs] = await Promise.all([api("/api/jobs"), api("/api/logs")]);
  $("#job-list").innerHTML = jobs.reverse().map((j) => `<li data-j="${j.id}"><span class="${j.status === "ok" ? "ok" : j.status === "failed" ? "bad" : "warn"}">●</span> #${j.id} ${esc(j.label)} <span class="mut">${esc(j.status)}</span>${j.status === "queued" ? ` <button class="cancel" data-c="${j.id}" title="take it out of the queue">cancel</button>` : ""}</li>`).join("") || '<li class="mut">none yet</li>';
  $("#job-list").querySelectorAll("button[data-c]").forEach((b) => b.onclick = async (e) => { e.stopPropagation(); try { await api(`/api/jobs/${b.dataset.c}`, { method: "DELETE" }); } catch (x) { status(x.message); } loadJobs(); });
  clearTimeout(jobsTimer);
  if (jobs.some((j) => j.status === "running" || j.status === "queued")) jobsTimer = setTimeout(loadJobs, 3000);
  $("#log-list").innerHTML = logs.map((l) => `<li data-l="${esc(l.name)}"><span class="${l.ok ? "ok" : l.ok === false ? "bad" : "mut"}">●</span> ${esc(l.name)}</li>`).join("");
  $("#job-list").querySelectorAll("li[data-j]").forEach((li) => li.onclick = () => watchJob(li.dataset.j));
  $("#log-list").querySelectorAll("li[data-l]").forEach((li) => li.onclick = () => showBundle(li.dataset.l));
}
async function watchJob(id) {
  if (follow) clearTimeout(follow);
  let since = 0;
  $("#view").textContent = "";
  const tick = async () => {
    const j = await api(`/api/jobs/${id}?since=${since}`);
    since += j.lines.length;
    $("#view-title").textContent = `job #${j.id} ${j.label}: ${j.status}`;
    const v = $("#view"), atEnd = v.scrollTop + v.clientHeight >= v.scrollHeight - 30;
    v.textContent += j.lines.map((l) => l + "\n").join("");
    if (atEnd) v.scrollTop = v.scrollHeight;
    if (j.bundle) {
      const name = j.bundle.split("/").pop();
      $("#view-files").innerHTML = ["SUMMARY-FOR-LLM.md", "error-excerpt.txt", "build.log", "commands.txt", "versions.txt", "env.txt", "result.json"]
        .map((f) => `<a href="#" data-bf="${esc(name)}/${f}">${f}</a>`).join(" · ");
      $("#view-files").querySelectorAll("a").forEach((a) => a.onclick = (e) => { e.preventDefault(); if (follow) clearTimeout(follow); showFile(a.dataset.bf); });
    }
    const out = j.result?.out?.split("/").pop();
    if (out && j.result.manifest?.id) $("#view-files").insertAdjacentHTML("beforeend", " " + testLink(testUrl(`/files/out/${out}`, j.result.manifest.id)));
    if (j.status === "running" || j.status === "queued") follow = setTimeout(tick, 1200); else { follow = null; loadJobs(); if (j.type === "build" && CAT) loadCatalog(false); }
  };
  tick();
}
async function showBundle(name) {
  if (follow) clearTimeout(follow);
  const logs = await api("/api/logs");
  const l = logs.find((x) => x.name === name);
  $("#view-files").innerHTML = l.files.map((f) => `<a href="#" data-bf="${esc(name)}/${esc(f)}">${esc(f)}</a>`).join(" · ");
  $("#view-files").querySelectorAll("a").forEach((a) => a.onclick = (e) => { e.preventDefault(); showFile(a.dataset.bf); });
  if (l.files.includes("result.json")) api(`/api/logs/${name}/result.json`).then((r) => {
    const out = r.out?.split("/").pop();
    if (out && r.manifest?.id) $("#view-files").insertAdjacentHTML("beforeend", " " + testLink(testUrl(`/files/out/${out}`, r.manifest.id)));
  }).catch(() => {});
  showFile(`${name}/${l.files.includes("SUMMARY-FOR-LLM.md") ? "SUMMARY-FOR-LLM.md" : "build.log"}`);
}
async function showFile(p) {
  $("#view-title").textContent = p;
  $("#view").textContent = p.endsWith(".wav") ? "(audio file: open /api/logs/" + p + ")" : await api(`/api/logs/${p}`).then((x) => typeof x === "string" ? x : JSON.stringify(x, null, 1));
}
$("#copy-view").onclick = () => navigator.clipboard.writeText($("#view").textContent).then(() => status("copied"));

// ---------- why a firmware is not listed, and the owner's re-investigate requests ----------
let WHY = {}, REQ = [];
async function loadWhy() {
  try { [WHY, REQ] = await Promise.all([api("/api/whynot"), api("/api/requests")]); } catch { /* hints only */ }
}
const openReq = (key) => REQ.find((r) => r.key === String(key).toLowerCase() && (r.state === "open" || r.state === "working"));
const reqButton = (key, name, where, why) => openReq(key) ? `<span class="pill warn" title="${esc(openReq(key).note || "")}">re-investigation ${esc(openReq(key).state)}</span>`
  : `<button class="mini reinv" data-key="${esc(key)}" data-name="${esc(name)}" data-where="${esc(where)}" data-why="${esc(why)}">Re-investigate</button>`;
function wireReq(root, after) {
  root.querySelectorAll("button.reinv").forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    const note = prompt(`Re-investigate ${b.dataset.name}${b.dataset.why ? `\n\nNow: ${b.dataset.why}` : ""}\n\nAnything Claude should know or try? (optional)`, "");
    if (note === null) return;
    try { await api("/api/requests", { method: "POST", body: { key: b.dataset.key, name: b.dataset.name, where: b.dataset.where, why: b.dataset.why, note } }); status("request saved: Claude picks it up from the Decisions tab"); }
    catch (x) { return alert(x.message); }
    await loadWhy(); loadDecisions(); after?.();
  });
}

// ---------- decisions: the owner's answers to questions asked through /api/decisions ----------
let DEC = [];
const decDraft = {};   // id -> { answer, note } typed but not saved (kept across re-renders)
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<>"]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
const when = (t) => t ? new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
async function loadDecisions() {
  await loadWhy();
  try { DEC = await api("/api/decisions"); } catch (e) { $("#dec-info").textContent = "error: " + e.message; return; }
  const open = DEC.filter((d) => d.state === "open").length;
  $("#dec-badge").textContent = open; $("#dec-badge").classList.toggle("hidden", !open);   // (requests are the owner's own: not counted)
  renderDecisions();
}
function renderDecisions() {
  const show = $("#dec-show").value;
  const list = DEC.filter((d) => show === "all" || (show === "done" ? ["applied", "withdrawn"].includes(d.state) : d.state === show))
    .sort((a, b) => show === "done" ? String(b.applied || b.asked).localeCompare(String(a.applied || a.asked)) : String(a.asked).localeCompare(String(b.asked)));
  const n = (s) => DEC.filter((d) => d.state === s).length;
  $("#dec-info").textContent = `${n("open")} waiting · ${n("answered")} answered · ${n("applied") + n("withdrawn")} done`;
  const reqs = REQ.filter((r) => show === "all" || (show === "done" ? ["done", "cancelled"].includes(r.state) : ["open", "working"].includes(r.state)));
  $("#dec-reqs").innerHTML = !reqs.length ? "" : `<h2>Your requests to Claude</h2>` + reqs.map((r) => `<div class="dec ${r.state === "done" ? "applied" : r.state === "cancelled" ? "withdrawn" : "answered"}">` +
    `<div class="meta">${esc(r.where)} · asked ${esc(when(r.asked))} · ${esc(r.state)}</div><h3>${esc({ issue: "Issue", metadata: "Card change", reinvestigate: "Re-investigate" }[r.kind] || "Re-investigate")}: ${esc(r.name)}</h3>` +
    (r.why ? `<div class="ctx mut">${esc(r.why)}</div>` : "") + (r.note ? `<div class="ctx">“${esc(r.note)}”</div>` : "") +
    (r.outcome ? `<div class="ans">${linkify(r.outcome)}</div>` : "") +
    (r.state === "open" ? `<div class="bar"><button class="mini rq-cancel" data-r="${esc(r.id)}">cancel</button></div>` : "") + `</div>`).join("") + (list.length ? "<h2>Questions</h2>" : "");
  $("#dec-reqs").querySelectorAll(".rq-cancel").forEach((b) => b.onclick = async () => { await api(`/api/requests/${b.dataset.r}`, { method: "PUT", body: { state: "cancelled" } }); loadDecisions(); });
  $("#dec-list").innerHTML = list.map((d) => {
    const dr = decDraft[d.id] || { answer: d.answer, note: d.answerNote || "" };
    const live = d.state === "open" || d.state === "answered";
    const opt = d.options.find((o) => o.value === d.answer);
    return `<div class="dec ${d.state}" data-id="${esc(d.id)}">` +
      `<div class="meta">${d.group ? `${esc(d.group)} · ` : ""}asked ${esc(when(d.asked))} by ${esc(d.by)}${d.state !== "open" ? ` · ${esc(d.state)}` : ""}</div>` +
      `<h3>${esc(d.title)}</h3>` +
      (d.context ? `<div class="ctx">${linkify(d.context)}</div>` : "") +
      (d.links.length ? `<div class="meta">${d.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join(" · ")}</div>` : "") +
      (live ? (d.options.length ? `<div class="opts">${d.options.map((o) => `<button class="opt${dr.answer === o.value ? " on" : ""}" data-v="${esc(o.value)}"><b>${esc(o.label)}</b>${o.hint ? `<small>${esc(o.hint)}</small>` : ""}</button>`).join("")}</div>` : "") +
        (d.note ? `<textarea placeholder="${d.options.length ? "note (optional)" : "your answer"}">${esc(dr.note)}</textarea>` : "") +
        `<div class="bar"><button class="primary save">${d.state === "answered" ? "Change answer" : "Save decision"}</button>${d.state === "answered" ? `<span class="ok">saved ${esc(when(d.answered))}</span>` : ""}</div>`
      : `<div class="ans">You chose: <b>${esc(opt ? opt.label : d.answer || "—")}</b>${d.answerNote ? ` · “${esc(d.answerNote)}”` : ""}${d.outcome ? `<br><span class="mut">${linkify(d.outcome)}</span>` : ""}</div>`) +
      `</div>`;
  }).join("") || `<p class="mut">${show === "open" ? "Nothing waiting for you." : "nothing here"}</p>`;
  $("#dec-list").querySelectorAll(".dec").forEach((el) => {
    const id = el.dataset.id, d = DEC.find((x) => x.id === id);
    const dr = () => (decDraft[id] ||= { answer: d.answer, note: d.answerNote || "" });
    el.querySelectorAll(".opt").forEach((b) => b.onclick = () => { dr().answer = b.dataset.v; el.querySelectorAll(".opt").forEach((x) => x.classList.toggle("on", x === b)); });
    const ta = el.querySelector("textarea"); if (ta) ta.oninput = () => { dr().note = ta.value; };
    const sv = el.querySelector(".save"); if (sv) sv.onclick = async () => {
      try { await api(`/api/decisions/${encodeURIComponent(id)}`, { method: "PUT", body: dr() }); delete decDraft[id]; status("decision saved"); loadDecisions(); }
      catch (e) { status(e.message); }
    };
  });
}
$("#dec-show").onchange = renderDecisions;
$("#dec-load").onclick = loadDecisions;
loadDecisions();
setInterval(() => { if (!document.hidden && !Object.keys(decDraft).length) loadDecisions(); }, 60000);

// ---------- the Firmware Hub: browse, pick, add ----------
// Each Hub entry is marked against our cores (by the entry FM1VST's glue resolves to, else by repository) and the
// manager's add jobs; the picked ones go to /api/add one by one (queued, run in turn), as the Add tab's list does.
let HUB = null;
const hubSel = new Set();
const hubPref = (k, d) => { try { return localStorage.getItem(`rfm1m.hub.${k}`) ?? d; } catch { return d; } };
const hubSave = (k, v) => { try { localStorage.setItem(`rfm1m.hub.${k}`, v); } catch {} };
$("#hub-show").value = hubPref("show", "new");
$("#hub-sort").value = hubPref("sort", "added");
$("#hub-nobeta").checked = hubPref("nobeta", "0") === "1";
$("#hub-target").value = hubPref("target", "scratch");
const hubBusy = (f) => f.job && (f.job.status === "queued" || f.job.status === "running");
const hubOurs = (f) => f.ours.length > 0;
const hubNote = (f) => (f.repo && WHY[f.repo.toLowerCase()]) || null;
const hubPickable = (f) => !!f.url && !hubOurs(f) && !hubBusy(f);
function hubState(f) {
  if (f.ours.some((o) => o.match === "entry" && o.rfm1)) return ["ok", `in catalog: ${f.ours.map((o) => o.id).join(", ")}`];
  if (f.ours.some((o) => o.match === "entry")) return ["warn", `core ${f.ours.map((o) => o.id).join(", ")}, not an .rfm1${f.ours.some((o) => o.gated) ? " (gated)" : ""}`];
  if (hubOurs(f)) return ["mut", `same repo as ${f.ours.map((o) => o.id).join(", ")}`];
  const jn = f.job?.id ? `#${f.job.id}` : "earlier run";
  if (hubBusy(f)) return ["warn", `add ${f.job.status} (${jn})`];
  if (hubNote(f)) return ["mut", "not ported (see note)"];
  if (f.job?.status === "failed") return ["bad", `add failed (${jn})`];
  if (f.job?.status === "ok") return ["ok", `added (${jn}), not released yet`];
  return ["", ""];
}
async function loadHub(force = false) {
  $("#hub-info").textContent = "reading the Hub…";
  try {
    [HUB] = await Promise.all([api(`/api/hub/browse${force ? "?force=1" : ""}`), loadWhy()]);
    for (const id of [...hubSel]) if (!HUB.firmwares.some((f) => f.repo === id && hubPickable(f))) hubSel.delete(id);
    renderHub();
  } catch (e) { $("#hub-info").textContent = "error: " + e.message; }
}
async function hubQueueUpdates(ids) {
  if (!ids.length || !confirm(`Queue ${ids.length} update${ids.length > 1 ? "s" : ""} + build (one at a time, in the manager worktree)?\n\n${ids.join(", ")}`)) return;
  try {
    if (ids.length === 1) { const j = await api("/api/build", { method: "POST", body: { id: ids[0], update: true } }); status(`update ${ids[0]}: job #${j.id}`); }
    else { const j = await api("/api/build-all", { method: "POST", body: { update: true, ids } }); status(`${ids.length} updates queued: job #${j.id}`); }
  } catch (x) { alert(x.message); }
}
// the card editor: our catalog card for one id (tag, what, category, site, editor, port, picture), or a refill from the Hub
async function cardEditor(id, hubEntry) {
  const meta = await api("/api/meta"), c = (meta.firmwares || {})[id] || {};
  const d = $("#card-dlg"), F = ["tag", "what", "category", "author", "site", "editor", "port"];
  $("#card-dlg-title").textContent = `Card: ${id}`;
  for (const k of F) $(`#cd-${k}`).value = c[k] ?? "";
  $("#cd-img").src = c.image ? `/api/meta/${c.image}?t=${Date.now()}` : ""; $("#cd-file").value = "";
  $("#cd-hub").textContent = hubEntry ? `Hub: ${hubEntry.what || ""}` : "";
  $("#cd-out").textContent = "";
  $("#cd-save").onclick = async () => {
    const body = {};
    for (const k of F) { const v = $(`#cd-${k}`).value.trim(); if (v !== (c[k] ?? "")) body[k] = v; }
    try {
      if (Object.keys(body).length) await api(`/api/meta/${id}`, { method: "PUT", body });
      const file = $("#cd-file").files[0];
      if (file) await api(`/api/meta/${id}/image`, { method: "POST", body: file });
      $("#cd-out").textContent = `saved${Object.keys(body).length ? ": " + Object.keys(body).join(", ") : ""}${file ? " + picture" : ""} (goes out with the next release)`;
      loadHub();
    } catch (x) { $("#cd-out").textContent = "error: " + x.message; }
  };
  $("#cd-fill").onclick = async () => {
    try { const r = await api("/api/meta/hub-fill", { method: "POST", body: { ids: [id] } }); $("#cd-out").textContent = r.changed?.[id] ? `from the Hub: ${r.changed[id].join("; ") || "filled"}` : "nothing to fill: every field is set or the Hub has no fmhub.json"; cardEditor(id, hubEntry); }
    catch (x) { $("#cd-out").textContent = "error: " + x.message; }
  };
  $("#cd-req").onclick = async () => {
    const note = prompt(`What should change on ${id}'s card? (Claude picks this up)`, "");
    if (!note || !note.trim()) return;
    try { await api("/api/requests", { method: "POST", body: { kind: "metadata", key: id, name: c.name || id, where: "card editor", note } }); $("#cd-out").textContent = "request saved (Decisions tab)"; loadDecisions(); }
    catch (x) { $("#cd-out").textContent = "error: " + x.message; }
  };
  d.showModal();
}
function renderHub() {
  if (!HUB) return;
  const q = $("#hub-q").value.trim().toLowerCase(), show = $("#hub-show").value, sort = $("#hub-sort").value, nobeta = $("#hub-nobeta").checked;
  let list = HUB.firmwares.filter((f) =>
    (show === "all" || (show === "new" && !hubOurs(f)) || (show === "ours" && hubOurs(f)) || (show === "failed" && f.job?.status === "failed" && !hubOurs(f) && !hubNote(f)) || (show === "outdated" && !!f.outdated && (!nobeta || f.outdated === "stable"))) &&
    (!nobeta || !f.beta) &&
    (!q || [f.name, f.author, f.repo, f.what, f.id].some((s) => String(s || "").toLowerCase().includes(q))));
  const ourDate = (f) => f.ours.map((o) => o.updated || "").sort().pop() || "";
  const by = { ours: (a, b) => ourDate(b).localeCompare(ourDate(a)), added: (a, b) => String(b.added || "").localeCompare(String(a.added || "")), date: (a, b) => String(b.date || "").localeCompare(String(a.date || "")),
    stars: (a, b) => (b.stars || 0) - (a.stars || 0), name: (a, b) => String(a.name).localeCompare(String(b.name)) }[sort];
  list.sort(by);
  HUB.shown = list;
  const notOurs = HUB.firmwares.filter((f) => !hubOurs(f)).length;
  $("#hub-info").textContent = `${list.length} shown · ${HUB.firmwares.length} on the Hub, ${notOurs} not in our catalog · read ${HUB.updated || "?"}${HUB.stale ? " (stale copy)" : ""}${HUB.from === "remotefm1" ? " via remotefm1.com" : ""}`;
  $("#hub-list").innerHTML = list.map((f) => {
    const [cls, st] = hubState(f), pick = hubPickable(f), on = hubSel.has(f.repo);
    return `<div class="hubcard${on ? " sel" : ""}${pick ? "" : " off"}" data-r="${esc(f.repo || "")}">` +
      (() => { const mine = f.ours.find((o) => o.image);
        const hub = f.card ? `<img loading="lazy" src="${esc(f.card)}" alt="" title="the Hub's picture">` : `<div class="noimg" title="no picture on the Hub"></div>`;
        return !hubOurs(f) ? hub : `<div class="pair">${hub}<span>Hub</span>${mine ? `<img loading="lazy" src="${esc(mine.image)}" alt="" title="our card's picture">` : '<div class="noimg" title="our card has no picture"></div>'}<span>ours</span></div>`; })() +
      `<div class="b"><div class="t">${pick ? `<input type="checkbox"${on ? " checked" : ""} tabindex="-1">` : ""}<span>${esc(f.name)}</span> <span class="mut">${esc(f.version || "")}</span>${f.beta ? ' <span class="pill warn">beta</span>' : ""}</div>` +
      `<div class="m"><span>${esc(f.author || "")}</span>·<span>${esc(f.kind || "")}</span>${f.stars != null ? `·<span>★ ${f.stars}</span>` : ""}${f.lic ? `·<span>${esc(f.lic)}</span>` : ""}</div>` +
      `<div class="w" title="${esc(f.what)}">${esc(f.what)}</div>` +
      `<div class="m">${f.url ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.repo)}</a>` : '<span class="bad">no GitHub repo</span>'}${f.editor ? ` · <a href="${esc(f.editor)}" target="_blank" rel="noopener">editor</a>` : ""}${f.fwsc ? ` · <a href="https://remotefm1.com/?fwsc=${encodeURIComponent(f.fwsc)}" target="_blank" rel="noopener" title="the Hub's ${esc(f.fwsc)} in remotefm1.com">try the Hub's .fwsc</a>` : ""}${f.ours.filter((o) => o.rfm1).map((o) => ` · <a href="/rfm1m/open/${esc(o.id)}" target="_blank" rel="noopener" title="our ${esc(o.id)} .rfm1 (the newest built, else the released one) in the manager's copy of RemoteFM1">try our .rfm1${f.ours.length > 1 ? ` (${esc(o.id)})` : ""}</a>`).join("")}${f.linkOnly ? ' · <span class="warn">link only on the Hub</span>' : ""}</div>` +
      (st ? `<div class="m"><span class="${cls}">${esc(st)}</span></div>` : "") +
      f.ours.filter((o) => o.match === "entry").map((o) => `<div class="m">ours: <b>${esc(o.id)}</b> ${esc(o.version || "")}${o.released ? "" : ' <span class="warn">not released</span>'}${o.hosted ? ' <span class="pill warn">hosted only</span>' : ""}${o.updated ? ` · updated ${esc(o.updated.slice(0, 10))}` : ""}${f.outdated ? ` · <span class="pill ${f.outdated === "stable" ? "bad" : "warn"}">Hub has ${esc(f.version)}${f.outdated === "beta" ? " (beta)" : ""}</span>` : ""}</div>` +
        `<div class="m acts">${o.rfm1 ? `<button class="mini h-upd" data-id="${esc(o.id)}" title="queue an update + build: the newest stable GitHub release, or the Hub's non-beta release">Queue update</button>` : ""}<button class="mini h-edit" data-id="${esc(o.id)}">Edit card</button><button class="mini h-issue" data-id="${esc(o.id)}" data-name="${esc(f.name)}">Report issue</button></div>`).join("") +
      (!hubOurs(f) && f.job?.status === "failed" && f.job.why ? `<div class="m" title="${esc(f.job.why)}"><code class="w">${esc(f.job.why)}</code></div>` : "") +
      (!hubOurs(f) && f.repo && WHY[f.repo.toLowerCase()] ? `<div class="m"><span>${esc(WHY[f.repo.toLowerCase()].by)}: ${esc(WHY[f.repo.toLowerCase()].why)}</span></div>` : "") +
      (!hubOurs(f) && f.repo && !hubBusy(f) && (f.job || WHY[f.repo.toLowerCase()]) ? `<div class="m">${reqButton(f.repo, f.name, "Firmware Hub", [f.job?.why, WHY[f.repo.toLowerCase()]?.why].filter(Boolean).join(" · "))}</div>` : "") + `</div></div>`;
  }).join("") || '<p class="mut">nothing to show</p>';
  wireReq($("#hub-list"), renderHub);
  $("#hub-list").querySelectorAll(".h-upd").forEach((b) => b.onclick = async (e) => { e.stopPropagation(); await hubQueueUpdates([b.dataset.id]); });
  $("#hub-list").querySelectorAll(".h-edit").forEach((b) => b.onclick = (e) => { e.stopPropagation(); cardEditor(b.dataset.id, HUB.firmwares.find((f) => f.ours.some((o) => o.id === b.dataset.id))); });
  $("#hub-list").querySelectorAll(".h-issue").forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    const note = prompt(`Report an issue with ${b.dataset.name} (${b.dataset.id}): what is wrong?`, "");
    if (!note || !note.trim()) return;
    try { await api("/api/requests", { method: "POST", body: { kind: "issue", key: b.dataset.id, name: b.dataset.name, where: "Firmware Hub", note } }); status("issue saved: Claude picks it up from the Decisions tab"); await loadWhy(); loadDecisions(); }
    catch (x) { alert(x.message); }
  });
  $("#hub-updall").classList.toggle("hidden", $("#hub-show").value !== "outdated" || !list.some((f) => f.outdated));
  $("#hub-list").querySelectorAll(".hubcard:not(.off)").forEach((el) => el.onclick = (e) => {
    if (e.target.closest("a, button")) return;
    const r = el.dataset.r;
    hubSel.has(r) ? hubSel.delete(r) : hubSel.add(r);
    el.classList.toggle("sel", hubSel.has(r)); el.querySelector("input").checked = hubSel.has(r);
    hubFoot();
  });
  hubFoot();
}
function hubFoot() {
  $("#hub-foot").classList.toggle("hidden", !hubSel.size && !$("#hub-out").textContent);
  $("#hub-n").textContent = `${hubSel.size} selected`;
  $("#hub-add").disabled = !hubSel.size;
}
$("#hub-q").addEventListener("input", renderHub);
$("#hub-show").onchange = () => { hubSave("show", $("#hub-show").value); renderHub(); };
$("#hub-sort").onchange = () => { hubSave("sort", $("#hub-sort").value); renderHub(); };
$("#hub-nobeta").onchange = () => { hubSave("nobeta", $("#hub-nobeta").checked ? "1" : "0"); renderHub(); };
$("#hub-target").onchange = () => hubSave("target", $("#hub-target").value);
$("#hub-reload").onclick = () => loadHub(true);
$("#hub-updall").onclick = () => hubQueueUpdates([...new Set((HUB?.shown || []).filter((f) => f.outdated).flatMap((f) => f.ours.filter((o) => o.match === "entry" && o.rfm1).map((o) => o.id)))]);
$("#hub-all").onclick = () => { for (const f of HUB?.shown || []) if (hubPickable(f)) hubSel.add(f.repo); renderHub(); };
$("#hub-none").onclick = () => { hubSel.clear(); $("#hub-out").textContent = ""; renderHub(); };
$("#hub-add").onclick = async () => {
  const repos = [...hubSel];
  if (!repos.length || !confirm(`Queue ${repos.length} add${repos.length > 1 ? "s" : ""} (scaffold + build, ${$("#hub-target").value} worktree)?\n\n${repos.join("\n")}`)) return;
  $("#hub-add").disabled = true;
  let ok = 0; const bad = [];
  for (const r of repos) {
    try { await api("/api/add", { method: "POST", body: { url: `https://github.com/${r}`, mode: "scaffold", target: $("#hub-target").value } }); ok++; hubSel.delete(r); }
    catch (e) { bad.push(`${r}: ${e.message}`); }
  }
  $("#hub-out").textContent = `${ok} queued (they run one at a time: Builds & logs)` + (bad.length ? ` · refused: ${bad.join("; ")}` : "");
  loadHub();
};

// ---------- add firmware ----------
async function add(mode) {
  const urls = $("#add-url").value.split(/[\s,]+/).map((u) => u.trim()).filter(Boolean);
  if (!urls.length) return;
  const one = urls.length === 1;
  if (one && mode === "scaffold") await checkExisting();
  const out = [];
  for (const url of urls) {
    try {
      const j = await api("/api/add", { method: "POST", body: { url, id: one ? $("#add-id").value.trim() || undefined : undefined, mode, target: $("#add-target").value, hostedDespiteGate: one ? $("#add-hdg").value.trim() || undefined : undefined } });
      out.push(`job #${j.id} ${j.status}: ${url}`);
      if (one) openJobTab(j.id);
    } catch (e) { out.push(`error: ${url}: ${e.message}`); }
  }
  $("#add-out").textContent = out.join("\n") + (one ? "\nfollowing in Builds & logs" : "\nqueued jobs run one at a time: see Builds & logs");
  if (!one) loadJobs();
}
// a repository that is already a core in FM1VST is never scaffolded as a copy: Add enables it as .rfm1 + updates it
let addExisting = null, addTimer = null;
async function checkExisting() {
  const url = $("#add-url").value.trim();
  addExisting = null;
  $("#add-scaffold").textContent = "Scaffold + build";
  $("#add-existing").classList.add("hidden");
  $("#add-hdg-l").classList.add("hidden");
  if (!/github\.com\/[^/]+\/[^/\s]+/.test(url)) return null;
  try {
    const r = await api(`/api/existing?url=${encodeURIComponent(url)}`);
    if (r.cores && r.cores.length) {
      const c = r.cores.find((x) => !x.rfm1) || r.cores[0];
      addExisting = c;
      $("#add-scaffold").textContent = c.rfm1 ? "Update + build" : "Enable as .rfm1 + update";
      $("#add-existing").textContent = `already a core in FM1VST (${c.id}, ${c.file}): ${c.action}. No copy is scaffolded; it runs in the manager worktree and commits only when every check passes.`;
      $("#add-existing").classList.remove("hidden");
      $("#add-hdg-l").classList.toggle("hidden", !(c.gated && !c.rfm1));
      if (c.gated && !c.rfm1) $("#add-existing").textContent += ` It is GATED (${c.gated}): enabling it needs your reason for hosting it (HOSTED_DESPITE_GATE, built with FM1_PUBLIC_BUILD=OFF).`;
    }
  } catch { /* the check is a hint only */ }
  return addExisting;
}
$("#add-url").addEventListener("input", () => { clearTimeout(addTimer); addTimer = setTimeout(checkExisting, 400); });
$("#add-detect").onclick = () => add("detect");
$("#add-scaffold").onclick = () => add("scaffold");

// ---------- metadata ----------
// the filter and sort survive a reload (a per-viewer convenience)
const metaPref = (k, d) => { try { return localStorage.getItem(`rfm1m.meta.${k}`) || d; } catch { return d; } };
const metaSave = (k, v) => { try { localStorage.setItem(`rfm1m.meta.${k}`, v); } catch {} };
$("#meta-filter").value = metaPref("filter", "all");
$("#meta-sort").value = metaPref("sort", "name");
$("#meta-filter").onchange = () => { metaSave("filter", $("#meta-filter").value); loadMeta(); };
$("#meta-sort").onchange = () => { metaSave("sort", $("#meta-sort").value); loadMeta(); };
const META_NEEDED = ["image", "what", "tag", "category"];
// where a card field's value comes from: the author's RemoteFM1Metadata.json, the owner's override of it, or the owner
function origin(e, k) {
  const am = e.author_meta, ov = (e.overrides || []).includes(k), hasA = !!am && k in (am.fields || {});
  if (ov) return `<span class="pill warn" title="${hasA ? esc(`the author file says: ${am.fields[k]}`) : "set by hand"}">override</span>${hasA || (k === "image" && am?.fields?.image) ? ` <button class="mini" data-clear="${k}" title="use the author's value">use author's</button>` : ""}`;
  if (hasA) return `<span class="pill ok">author</span>`;
  return e[k] !== undefined ? `<span class="pill mut">owner</span>` : "";
}
function authorLine(e) {
  const am = e.author_meta;
  if (!am) return `<div class="mut">author file: none <button class="mini" data-reread>Read again</button></div>`;
  const lab = am.labels ? `${am.labels.buttons} buttons, ${am.labels.knobs} knobs` : "none";
  const w = am.warnings || [];
  return `<div class="mut">author file at <code>${esc((am.commit || "").slice(0, 10))}</code> · skin: ${am.skin ? "yes" : "no"} · labels: ${esc(lab)}
    <button class="mini" data-reread>Read again</button>
    ${w.length ? `<details><summary class="warn">${w.length} warning${w.length > 1 ? "s" : ""}</summary><ul class="warns">${w.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>` : ""}</div>`;
}

async function loadMeta() {
  if (!CAT) await loadCatalog(false);
  const [m, upd] = await Promise.all([api("/api/meta"), api("/api/meta/updated").catch(() => ({}))]);
  const F = ["tag", "category", "author", "site", "editor", "port"];
  const L = { tag: "tag (the line under the name)", editor: "editor (https: the author's own web editor / manager)", port: "port (its USB MIDI port name)" };
  const filter = $("#meta-filter").value, sort = $("#meta-sort").value;
  const missing = (e) => META_NEEDED.filter((k) => !e[k]);
  let list = CAT.firmwares.filter((f) => {
    const miss = missing(m.firmwares[f.id] || {});
    return filter === "all" || (filter === "any" ? miss.length > 0 : miss.includes(filter));
  });
  list = list.sort(sort === "updated"
    ? (a, b) => (upd[b.id] || "").localeCompare(upd[a.id] || "") || a.name.localeCompare(b.name)
    : (a, b) => a.name.localeCompare(b.name));
  $("#meta-count").textContent = `${list.length} of ${CAT.firmwares.length}`;
  $("#meta-list").innerHTML = list.map((f) => {
    const e = m.firmwares[f.id] || {};
    const miss = missing(e), when = upd[f.id] ? upd[f.id].slice(0, 10) : "";
    return `<div class="card" data-id="${esc(f.id)}">
      <div class="row"><img src="${e.image ? "/api/meta/" + esc(e.image) + "?t=" + Date.now() : ""}" alt="">
        <div><b>${esc(f.name)}</b> <span class="mut">${esc(f.id)} ${esc(f.version || "")}</span>
          ${when ? `<br><span class="mut">updated ${esc(when)}</span>` : ""}
          ${miss.length ? `<br><span class="warn">missing: ${miss.map((k) => k === "image" ? "thumbnail" : k === "what" ? "description" : k).join(", ")}</span>` : ""}
          <br><input type="file" accept="image/png,image/jpeg,image/webp"> ${origin(e, "image")}</div></div>
      ${authorLine(e)}
      <label class="mut">description (shown in RemoteFM1 when selected) ${origin(e, "what")}<textarea data-k="what" rows="5">${esc(e.what || "")}</textarea></label>
      ${F.map((k) => `<label class="mut">${L[k] || k} ${origin(e, k)} <input data-k="${k}" value="${esc(e[k] || "")}"></label>`).join("")}
      <label class="mut"><input type="checkbox" data-k="beta"${e.beta ? " checked" : ""}> beta</label>
      <div class="bar"><button data-save>Save</button>${testLink(`/rfm1m/open/${f.id}`, "Capture from RemoteFM1")}<span class="mut" data-msg></span></div></div>`;
  }).join("");
  $("#meta-list").querySelectorAll(".card").forEach((c) => {
    const id = c.dataset.id, msg = c.querySelector("[data-msg]");
    c.querySelector("[data-save]").onclick = async () => {
      const body = {};
      c.querySelectorAll("[data-k]").forEach((i) => body[i.dataset.k] = i.type === "checkbox" ? i.checked : i.value);
      try { await api(`/api/meta/${id}`, { method: "PUT", body }); msg.textContent = "saved"; loadMeta(); } catch (e) { msg.textContent = e.message; }
    };
    c.querySelectorAll("[data-clear]").forEach((b) => b.onclick = async (ev) => {
      ev.preventDefault();
      try { await api(`/api/meta/${id}/clear-override`, { method: "POST", body: { field: b.dataset.clear } }); loadMeta(); } catch (e) { msg.textContent = e.message; }
    });
    c.querySelector("[data-reread]").onclick = async () => {
      msg.textContent = "reading...";
      try {
        const r = await api(`/api/meta/${id}/author-read`, { method: "POST", body: {} });
        msg.textContent = r.read.found ? `read at ${r.read.commit.slice(0, 10)}${r.applied.notes.length ? ": " + r.applied.notes.join("; ") : ": no change"}` : `no RemoteFM1Metadata.json at ${r.read.commit.slice(0, 10)}`;
        if (r.applied.changed) setTimeout(loadMeta, 1500);
      } catch (e) { msg.textContent = e.message; }
    };
    c.querySelector('input[type="file"]').onchange = async (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      try { const r = await api(`/api/meta/${id}/image`, { method: "POST", body: f }); c.querySelector("img").src = "/api/meta/" + r.image + "?t=" + Date.now(); msg.textContent = "image saved"; }
      catch (e) { msg.textContent = e.message; }
    };
  });
}

$("#meta-import").onclick = async () => {
  const overwrite = confirm("Fills empty fields and images. Also REPLACE the ones you already set? (Cancel keeps them)");
  const msg = $("#meta-import-msg"); msg.textContent = "importing...";
  try {
    const r = await api("/api/meta-import", { method: "POST", body: { overwrite } });
    msg.textContent = Object.entries(r).map(([id, x]) => `${id}: ${x.filled.length ? "filled " + x.filled.join(",") : "nothing filled"}${x.skipped.length ? "; kept " + x.skipped.join(",") : ""}${x.missing.length ? "; no " + x.missing.join(",") : ""}`).join(" | ");
    loadMeta();
  } catch (e) { msg.textContent = e.message; }
};

// ---------- README ----------
function mdLite(md) {
  return md.split("\n").map((l) => {
    let h = esc(l).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    if (/^#+ /.test(l)) return `<h3>${h.replace(/^#+ /, "")}</h3>`;
    if (/^\|/.test(l)) return /^\| ---/.test(l) ? "" : `<div style="font-size:12px;border-bottom:1px solid var(--line)">${h.split("|").slice(1, -1).join(" │ ")}</div>`;
    return l.trim() ? `<p style="margin:4px 0">${h}</p>` : "";
  }).join("");
}
async function loadReadme() { const r = await api("/api/readme"); $("#rd-text").value = r.md; $("#rd-prev").innerHTML = mdLite(r.md); $("#rd-info").textContent = "loaded"; }
$("#rd-load").onclick = loadReadme;
$("#rd-text").oninput = () => { $("#rd-prev").innerHTML = mdLite($("#rd-text").value); $("#rd-info").textContent = "unsaved"; };
$("#rd-refresh").onclick = async () => {
  $("#rd-info").textContent = "generating…";
  try { const r = await api("/api/readme/refresh", { method: "POST", body: { md: $("#rd-text").value } }); $("#rd-text").value = r.md; $("#rd-prev").innerHTML = mdLite(r.md); $("#rd-info").textContent = "generated (unsaved)"; }
  catch (e) { $("#rd-info").textContent = e.message; }
};
$("#rd-save").onclick = async () => { try { await api("/api/readme", { method: "PUT", body: { md: $("#rd-text").value } }); $("#rd-info").textContent = "saved to RemoteFM1FW/README.md (not committed)"; } catch (e) { $("#rd-info").textContent = e.message; } };

// ---------- publish ----------
let PV = null;
$("#pb-tag").value = new Date().toISOString().slice(0, 10);
$("#pb-stage").onclick = async () => {
  const tag = $("#pb-tag").value.trim();
  $("#pb-out").textContent = "staging…"; $("#pb-confirm").classList.add("hidden");
  try {
    PV = await api("/api/stage", { method: "POST", body: { tag, notes: $("#pb-notes").value, exclude: $("#pb-exclude").value.split(",").map((s) => s.trim()).filter(Boolean) } });
    const total = PV.files.reduce((a, f) => a + f.size, 0);
    $("#pb-prev").innerHTML = `<h2>Preview: ${esc(PV.tag)} on ${esc(PV.repo)} (previous ${esc(PV.previous)}) — ${PV.files.length} files, ${fmtSize(total)}${PV.dated ? `; the dated release gets ${PV.dated.length}${PV.removed?.length ? `, ${PV.removed.length} leave current` : ""}` : ""}</h2>
      ${PV.problems.length ? `<div class="danger"><b class="bad">Problems (publish is blocked):</b><ul>${PV.problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>` : '<p class="ok">No problems found.</p>'}
      <table><thead><tr><th>File</th><th>Size</th><th>SHA-256</th><th>From</th><th>Licence</th><th>Source</th><th></th></tr></thead><tbody>
      ${PV.files.map((f) => `<tr><td><code>${esc(f.file)}</code>${f.hosted ? ' <span class="pill warn">hosted only</span>' : ""}${f.virtual ? ' <span class="pill">Fantasy CFW</span>' : ""}</td><td>${fmtSize(f.size)}</td><td><code>${esc(f.sha256)}</code></td><td>${esc(f.origin)}</td><td>${esc(f.license)} (${f.licenses} texts)</td><td><code>${esc(f.source_url)}</code></td><td>${f.changed ? '<span class="pill warn">new/changed</span>' : ""} ${testLink(testUrl(`/files/staging/${PV.tag}/${f.file}`, f.id), "Test")}</td></tr>`).join("")}
      </tbody></table><h2>SHA256SUMS</h2><pre>${esc(PV.sums)}</pre><h2>Release notes</h2><pre>${esc(PV.notes)}</pre>
      <p class="mut">README ${PV.readmeChanged ? "will change (staging/" + esc(PV.tag) + "/README.preview.md)" : "unchanged"}. Staged in <code>${esc(PV.dir)}</code>.</p>`;
    $("#pb-out").textContent = "";
    if (!PV.problems.length) { $("#pb-confirm").classList.remove("hidden"); $("#pb-confirm-tag").value = ""; $("#pb-go").disabled = true; }
  } catch (e) { $("#pb-out").textContent = "error: " + e.message; }
};
$("#pb-confirm-tag").oninput = () => { $("#pb-go").disabled = !PV || $("#pb-confirm-tag").value !== PV.tag; };
async function runPublish(dryRun) {
  const tag = $("#pb-tag").value.trim();
  try {
    const j = await api("/api/publish", { method: "POST", body: { tag, dryRun, confirm: dryRun ? undefined : $("#pb-confirm-tag").value } });
    const poll = async () => {
      const v = await api(`/api/jobs/${j.id}`); $("#pb-out").textContent = `${v.status}\n` + JSON.stringify(v.result || v.error, null, 1);
      if (v.status === "running" || v.status === "queued") setTimeout(poll, 1000);
      else if (!dryRun && v.status === "ok") $("#pb-move").classList.remove("hidden"); // a catalog change: offer the Move catalog
    };
    poll();
  } catch (e) { $("#pb-out").textContent = "error: " + e.message; }
}
$("#pb-dry").onclick = () => runPublish(true);

// ---------- the Move catalog ----------
let MV = null, mvDry = null;   // (mvDry: the merged index the last good dry run showed)
async function loadMove() {
  $("#mv-info").textContent = "loading…";
  try {
    MV = await api("/api/move");
    if (!MV.ok) { $("#mv-info").textContent = MV.error; return; }
    const s = MV.summary;
    $("#mv-info").innerHTML = `<a href="${esc(MV.release.url)}" target="_blank" rel="noopener">${esc(MV.tag)}</a> (${MV.release.firmwares} firmwares, ${esc(MV.release.generated || "?")}); ` +
      `<b>${s.needsBuild}</b> to build, <b>${s.pendingUpload}</b> to upload (${s.pendingFiles} files, ${fmtSize(s.pendingBytes) || "0"}), ${s.live} live, ${s.leftOut} left out` +
      `${MV.pending && !MV.pending.usable ? ', <span class="warn">the last build is out of date (the published index changed): build again</span>' : ""}` +
      `${s.stale ? `, ${s.stale} old assets` : ""}${MV.key ? "" : ', <span class="bad">no signing key</span>'}${MV.busy ? `, job ${esc(MV.busy)} running` : ""}`;
    const cls = { live: "ok", "left out": "bad", "needs build": "warn", "needs picture": "warn", "needs hosted-only flag": "warn", "pending upload": "warn" };
    $("#mv-table tbody").innerHTML = MV.firmwares.map((f) => `<tr><td>${esc(f.id)}</td><td>${esc(f.name)}</td><td>${esc(f.catalog || "")}</td><td>${esc(f.built || "")}</td><td>${esc(f.live || "")}</td>` +
      `<td class="${cls[f.state] || "mut"}">${esc(f.state)}</td><td>${f.pending || ""}</td><td class="mut">${esc(f.why || "")}</td></tr>`).join("");
  } catch (e) { $("#mv-info").textContent = "error: " + e.message; }
}
function moveJob(path, body, after) {
  return api(path, { method: "POST", body }).then((j) => {
    const poll = async () => {
      const v = await api(`/api/jobs/${j.id}`);
      $("#mv-out").textContent = `job #${v.id} ${v.label}: ${v.status}\n` + (v.error ? v.error + "\n" : "") + (v.result?.out || "");
      if (v.status === "running" || v.status === "queued") setTimeout(poll, 1500); else { loadMove(); after?.(v); }
    };
    poll();
  }).catch((e) => { $("#mv-out").textContent = "error: " + e.message; });
}
$("#mv-load").onclick = loadMove;
$("#mv-build").onclick = () => { mvDry = null; $("#mv-confirm").classList.add("hidden"); moveJob("/api/move/build", {}, (v) => { if (v.status === "ok") { $("#mv-out").textContent += `\nbuilt: ${(v.result?.ids || []).join(", ") || "nothing new"}; left out: ` + ((v.result?.leftOut || []).map((f) => `${f.id} (${f.why})`).join("; ") || "none") + `\nfull log: job #${v.id} in Builds & logs`; } }); };
$("#mv-dry").onclick = () => { mvDry = null; $("#mv-confirm").classList.add("hidden"); moveJob("/api/move/publish", { dryRun: true, prune: $("#mv-prune").checked }, (v) => {
  mvDry = v.status === "ok" ? v.result?.index : null;
  $("#mv-confirm").classList.toggle("hidden", !mvDry); $("#mv-confirm-tag").value = ""; $("#mv-go").disabled = true; }); };
$("#mv-prune").onchange = () => { mvDry = null; $("#mv-confirm").classList.add("hidden"); };
$("#mv-confirm-tag").oninput = () => { $("#mv-go").disabled = !mvDry || $("#mv-confirm-tag").value !== "move-catalog"; };
$("#mv-go").onclick = () => {
  if (!confirm(`Upload the Move catalog delta to ${MV?.gh} (${MV?.tag})${$("#mv-prune").checked ? ", deleting old versions" : ""}? This is public.`)) return;
  $("#mv-confirm").classList.add("hidden");
  moveJob("/api/move/publish", { dryRun: false, prune: $("#mv-prune").checked, index: mvDry, confirm: $("#mv-confirm-tag").value });
};
$("#pb-move-go").onclick = () => { $('#tabs button[data-tab="move"]').click(); };
$("#pb-go").onclick = () => { if (confirm(`Publish ${PV.tag} to ${PV.repo} now? This pushes and creates a public release.`)) runPublish(false); };

loadCatalog(false);
