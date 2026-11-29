// SPDX-License-Identifier: GPL-3.0-only
// The Move catalog (RemoteFM14Move: FM-1 firmwares on the Ableton Move). Each .rfm1 of the catalog gets a native
// linux-aarch64 build (.rfm1m); the Move downloads them from a signed index.json on a GitHub release (tag
// move-catalog). The work is the remoteFM14Move repository's own tools, never copied here, run in a checkout of the
// manager's own (moveRepo: a detached worktree, put on origin/main before every build; never a session's):
//   tools/build_move_catalog.py --only  builds and checks the firmwares whose published Move build is missing, is not
//                                       of the live catalog's .rfm1 (by SHA-256), has no picture where the card has
//                                       one, or whose hosted_only is not README.md's (its †); -> dist/move-catalog-new
//   tools/partial_move_catalog.py       the PUBLISHED index with only those entries replaced or added, and their
//                                       files -> dist/move-catalog-partial; checked here (checkMerge), then signed
//   tools/publish_move_catalog.py       uploads only the files the release lacks (by sha256), then the signature and
//                                       the index, back to back; --dry-run plans; --prune deletes old versions
// dist/move-catalog-pending.json says which published index the merge was made from (base) and what it is (index):
// an upload is refused when the published index is another one by now, or when the merge is not the dry run's.
// The signing key stays in ~/.config/remotefm14move/ (tools/sign_index.py reads it there): the manager never reads,
// shows or uploads it; it only says whether the file is there.
import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { cfg, run, runOk, git, moveAside } from "./util.js";
import { readMeta } from "./meta.js";
import { readReadme } from "./readme.js";
import { parseReadmeTable } from "./catalog.js";

const repoDir = () => cfg.moveRepo;
const GH = () => cfg.moveGh || "Quixotic7/remoteFM14Move";
const TAG = () => cfg.moveTag || "move-catalog";
const IMAGE = "rfm14move-build-manager";   // (its own tag: other worktrees build theirs)
const dist = (...a) => join(repoDir(), "dist", ...a);
const NEW = "move-catalog-new", PARTIAL = "move-catalog-partial", PENDING = "move-catalog-pending.json";
const KEY = () => process.env.CATALOG_SIGNING_KEY || join(homedir(), ".config", "remotefm14move", "catalog-signing-key.pem");
const readJson = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch (_) { return null; } };
const shaOf = (p) => { try { return createHash("sha256").update(readFileSync(p)).digest("hex"); } catch (_) { return null; } };

// one Move job at a time (the build and the upload share dist/); separate from the FM1VST build lock
let busy = null;
export const moveBusy = () => busy;
export function moveLock(id) {
  if (busy) throw Object.assign(new Error(`a Move catalog job is running (job ${busy})`), { status: 409 });
  busy = id;
}
export const moveUnlock = (id) => { if (busy === id) busy = null; };

// the release's assets: name -> sha256 (GitHub's digest), and the index the Move sees now with its SHA-256; null: no
// such release
async function releaseState() {
  const r = await run("gh", ["api", `repos/${GH()}/releases/tags/${TAG()}`]);
  if (r.code !== 0) {
    if (/Not Found/.test(r.err + r.out)) return null;
    throw new Error(`gh: the release ${GH()} ${TAG()}: ${(r.err || r.out).trim().slice(0, 300)}`);
  }
  const rel = JSON.parse(r.out);
  const assets = {};
  for (let page = 1; ; page++) {
    const a = await run("gh", ["api", `repos/${GH()}/releases/${rel.id}/assets?per_page=100&page=${page}`]);
    if (a.code !== 0) throw new Error(`gh: the release's assets: ${a.err.trim().slice(0, 300)}`);
    const batch = JSON.parse(a.out);
    for (const x of batch) assets[x.name] = { sha256: (x.digest || "").replace(/^sha256:/, "") || null, size: x.size, id: x.id };
    if (batch.length < 100) break;
  }
  if (!assets["index.json"]) throw new Error(`the release ${GH()} ${TAG()} has no index.json`);
  // (to a file: its bytes, not decoded on the way)
  const f = join(cfg.cache, "move-published-index.json");
  await runOk("gh", ["release", "download", TAG(), "-R", GH(), "-p", "index.json", "-O", f, "--clobber"]);
  const indexSha = shaOf(f), index = readJson(f);
  if (!index?.firmwares?.length || (assets["index.json"].sha256 && assets["index.json"].sha256 !== indexSha)) {
    throw new Error("the published index.json could not be read, or changed while it was read: try again");
  }
  return { url: rel.html_url, assets, index, indexSha };
}

// the live RemoteFM1 catalog's .rfm1 firmwares (what the Move builds are made from)
async function liveCatalog() {
  const r = await fetch(`${cfg.rfm1Feed}?x=${Date.now()}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`${cfg.rfm1Feed}: HTTP ${r.status}`);
  const c = await r.json();
  const firmwares = (c.firmwares || []).filter((f) => f.rfm1?.sha256);
  if (!firmwares.length) throw new Error(`${cfg.rfm1Feed}: no .rfm1 firmwares`);
  return { generated: c.generated || null, firmwares };
}

// Each firmware's state, from the live catalog, the published index, the cards, the README's table (parseReadmeTable)
// and the pending merge's entries. `build`: it needs (re)building. Ids are the site's, in the Move's index too; a card
// and a README row go by the .rfm1's own id (with its _): the one its file name starts with. A row counts for every
// version: the nightly author sync updates a file without its row.
export function movePlan({ live, published, cards = {}, readme = {}, pending = [], leftOut = [] }) {
  const pub = new Map(published.map((f) => [f.id, f])), pen = new Map(pending.map((f) => [f.id, f])), out = new Map(leftOut.map((f) => [f.id, f]));
  const rows = live.map((f) => {
    const p = pub.get(f.id), n = pen.get(f.id), sha = f.rfm1.sha256, file = f.rfm1.fileName || f.rfm1.file?.split("/").pop() || "";
    const card = cards[f.id] || cards[Object.keys(cards).find((id) => id.replace(/_/g, "") === f.id && file.startsWith(`${id}-`))];
    const row = readme[file.replace(/-.*$/, "")];
    const todo = (e) => (!e ? "needs build" : e.rfm1?.sha256 !== sha ? "needs build" : !e.thumb && card?.image ? "needs picture"
      : row && !!e.hosted_only !== row.hosted ? "needs hosted-only flag" : null);
    const need = todo(p), lo = out.get(f.id);
    const state = !need ? "live" : n && !todo(n) ? "pending upload" : lo && lo.version === f.rfm1.version ? "left out" : need;
    return { id: f.id, name: f.name, catalog: f.rfm1.version || null, built: n?.version || null, live: p?.version || null,
      state, build: !!need, why: state === "left out" ? lo.why?.trim() || null : null };
  });
  const ids = new Set(live.map((f) => f.id));
  for (const p of published) if (!ids.has(p.id)) rows.push({ id: p.id, name: p.name, catalog: null, built: null, live: p.version, state: "not in the catalog", build: false, why: null });
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}

// the merge must be the published index with only `ids` replaced or added: what is wrong with it ([]: nothing)
export function checkMerge(published, merged, ids) {
  const named = new Set(ids), bad = [], m = new Map(merged.map((f) => [f.id, f])), was = new Set(published.map((f) => f.id));
  if (m.size !== merged.length) bad.push("an id is listed twice");
  for (const f of published) {
    if (!m.has(f.id)) bad.push(`${f.id} is gone`);
    else if (!named.has(f.id) && JSON.stringify(m.get(f.id)) !== JSON.stringify(f)) bad.push(`${f.id} changed but was not built`);
  }
  for (const f of merged) if (!was.has(f.id) && !named.has(f.id)) bad.push(`${f.id} was added but was not built`);
  for (const id of ids) if (!m.has(id)) bad.push(`${id} was built but is not in it`);
  return bad;
}

// the pending merge: what dist/ holds, when it is whole and made from the index published now (or is that index)
function pendingMerge(indexSha) {
  const p = existsSync(dist(PENDING)) ? readJson(dist(PENDING)) : null;
  if (!p || shaOf(dist(PARTIAL, "index.json")) !== p.index) return null;
  return { ...p, done: p.index === indexSha, usable: p.base === indexSha || p.index === indexSha };
}

export async function moveStatus() {
  let rel, live;
  try {
    [rel, live] = await Promise.all([releaseState(), liveCatalog()]);
    if (!rel) throw new Error(`no release ${TAG()} on ${GH()}`);
  } catch (e) { return { ok: false, error: e.message }; }
  const pm = pendingMerge(rel.indexSha), use = pm && pm.usable && !pm.done;
  const local = use ? readJson(dist(PARTIAL, "index.json")) : null;
  const report = readJson(dist(`${NEW}-report.json`));
  const rows = movePlan({ live: live.firmwares, published: rel.index.firmwares, cards: readMeta().firmwares,
    readme: parseReadmeTable(readReadme()), pending: local ? local.firmwares.filter((f) => pm.ids.includes(f.id)) : [], leftOut: report?.left_out || [] });
  let pendingFiles = 0, pendingBytes = 0;
  for (const row of rows) {
    const e = local && pm.ids.includes(row.id) ? local.firmwares.find((f) => f.id === row.id) : null;
    const up = (e?.files || []).filter((f) => rel.assets[f.name]?.sha256 !== f.sha256);
    row.pending = up.length;
    for (const f of up) { pendingFiles++; try { pendingBytes += statSync(dist(PARTIAL, f.name)).size; } catch (_) { /* counted without a size */ } }
  }
  const wanted = new Set(rel.index.firmwares.flatMap((f) => f.files.map((x) => x.name)));
  const count = (...s) => rows.filter((r) => s.includes(r.state)).length;
  return {
    ok: true, repo: repoDir(), gh: GH(), tag: TAG(), release: { url: rel.url, assets: Object.keys(rel.assets).length, generated: rel.index.generated, firmwares: rel.index.firmwares.length },
    key: existsSync(KEY()), busy,
    pending: pm && !pm.done ? { generated: local?.generated || null, ids: pm.ids, commit: pm.commit, usable: pm.usable } : null,
    live: { generated: live.generated, firmwares: live.firmwares.length },
    summary: { needsBuild: count("needs build", "needs picture", "needs hosted-only flag"), pendingUpload: count("pending upload"), live: count("live"), leftOut: count("left out"),
      pendingFiles, pendingBytes, stale: Object.keys(rel.assets).filter((n) => !wanted.has(n) && n !== "index.json" && n !== "index.json.sig").length },
    firmwares: rows,
  };
}

// The manager's own checkout, at origin/main: made (a detached worktree of moveSource) when missing. One on a branch,
// with changes or with commits of its own is somebody's work: refused, never touched.
export async function moveCheckout(log) {
  const dir = repoDir(), src = cfg.moveSource;
  if (!existsSync(dir)) {
    if (!existsSync(join(src, ".git"))) throw new Error(`no remoteFM14Move checkout at ${src} (config.json moveSource)`);
    await git(src, ["fetch", "-q", "origin", "main"], { log });
    await git(src, ["worktree", "add", "--detach", dir, "origin/main"], { log });
  } else {
    const on = await run("git", ["symbolic-ref", "-q", "--short", "HEAD"], { cwd: dir });
    if (on.code === 0) throw new Error(`${dir} is on the branch ${on.out.trim()}: the Move catalog needs a checkout of its own (config.json moveRepo)`);
    const dirty = (await git(dir, ["status", "--porcelain", "--untracked-files=no"])).trim();
    if (dirty) throw new Error(`${dir} has changes: ${dirty.split("\n").slice(0, 5).join("; ")}`);
    await git(dir, ["fetch", "-q", "origin", "main"], { log });
    const own = await run("git", ["merge-base", "--is-ancestor", "HEAD", "origin/main"], { cwd: dir });
    if (own.code !== 0) throw new Error(`${dir} is at a commit that origin/main does not have`);
    await git(dir, ["checkout", "-q", "--detach", "origin/main"], { log });
  }
  // (file: a worktree's submodule URLs can name another checkout on this Mac)
  await git(dir, ["-c", "protocol.file.allow=always", "submodule", "update", "--init"], { log });
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

// Builds what the published index lacks, merges it into that index, checks the merge and signs it. Nothing is uploaded.
export async function moveBuild(job) {
  if (!existsSync(KEY())) throw new Error("no Move catalog signing key in ~/.config/remotefm14move/ (tools/sign_index.py signs index.json with it)");
  const d = await run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (d.code !== 0) throw new Error("Docker is not running (the .rfm1m files are built in its image)");
  const [rel, live] = await Promise.all([releaseState(), liveCatalog()]);
  if (!rel) throw new Error(`no release ${TAG()} on ${GH()}`);
  const rows = movePlan({ live: live.firmwares, published: rel.index.firmwares, cards: readMeta().firmwares, readme: parseReadmeTable(readReadme()) });
  const ids = rows.filter((r) => r.build).map((r) => r.id);
  if (!ids.length) { job.log("Every firmware of the catalog is live on the Move: nothing to build."); return { ids: [] }; }
  for (const r of rows.filter((x) => x.build)) job.log(`${r.id}: ${r.state}${r.live ? ` (the Move has ${r.live}, the catalog ${r.catalog})` : ` (${r.catalog}, new on the Move)`}`);

  const dir = repoDir(), o = { cwd: dir, log: job.log, commands: job.commands };
  const commit = await moveCheckout(job.log);
  job.log(`remoteFM14Move at ${commit} (origin/main)`);
  // the wasm3 reference (FM1VST's rfm1_run) again when its branch moved
  const ref = (await git(cfg.fm1vst, ["rev-parse", "origin/rfm1-manager"])).trim(), done = join(dir, "build", "ref", ".done");
  if (existsSync(done) && readFileSync(done, "utf8").trim() !== ref) moveAside(join(dir, "build", "ref"));
  // (no FIRMWARES: the tests' inputs, not the catalog's)
  await runOk("make", ["image", "inputs", "buildinfo", `IMAGE=${IMAGE}`, "FIRMWARES=", "TEST_FIRMWARES=", `FM1VST=${cfg.fm1vst}`], o);
  const env = { ...process.env, IMAGE, PATH: [join(cfg.venv, "bin"), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH].join(":") };
  for (const n of [NEW, PARTIAL, PENDING]) moveAside(dist(n));
  await runOk("python3", ["tools/build_move_catalog.py", "--only", ids.join(","), "--out", `dist/${NEW}`], { ...o, env });
  const report = readJson(dist(`${NEW}-report.json`)), leftOut = (report?.left_out || []).map((f) => ({ id: f.id, version: f.version, why: f.why?.trim() }));
  for (const f of leftOut) job.log(`left out: ${f.id} ${f.version || ""}: ${f.why}`);
  // (only what was built from the catalog's file as it was read above)
  const want = new Map(live.firmwares.map((f) => [f.id, f.rfm1.sha256]));
  const built = (readJson(dist(NEW, "index.json"))?.firmwares || []).filter((f) => ids.includes(f.id) && f.rfm1?.sha256 === want.get(f.id)).map((f) => f.id);
  if (!built.length) return { ids: [], leftOut };

  await runOk("python3", ["tools/partial_move_catalog.py", "--ids", ...built, "--from", `dist/${NEW}`, "--out", `dist/${PARTIAL}`, "--repo", GH(), "--tag", TAG()], o);
  const merged = readJson(dist(PARTIAL, "index.json"))?.firmwares || [];
  const bad = checkMerge(rel.index.firmwares, merged, built);
  if (bad.length) throw new Error(`the merged index is not the published one with only the built firmwares changed: ${bad.slice(0, 8).join("; ")}`);
  await runOk("python3", ["tools/sign_index.py", "--key", KEY(), "--expect", "src/catalog_key.h", `dist/${PARTIAL}/index.json`], o);
  const index = shaOf(dist(PARTIAL, "index.json"));
  writeFileSync(dist(PENDING), JSON.stringify({ base: rel.indexSha, index, ids: built, commit, at: new Date().toISOString() }, null, 1) + "\n");
  job.log(`ready: ${built.length} of ${merged.length} firmwares new or changed, the other ${merged.length - built.length} as published (index ${index.slice(0, 12)})`);
  return { ids: built, firmwares: merged.length, index, leftOut };
}

// The delta upload (a dry run plans; a real one needs the owner's confirm upstream of this call, and `index`: the
// SHA-256 of the merged index the dry run showed).
export async function movePublish(job, { dryRun = true, prune = false, index = null } = {}) {
  const dir = repoDir(), rel = await releaseState();
  if (!rel) throw new Error(`no release ${TAG()} on ${GH()}`);
  const pm = pendingMerge(rel.indexSha);
  if (!pm) throw new Error("nothing is built for an upload: run Build first");
  if (!pm.usable) throw new Error("the published Move index changed after this build: run Build again");
  if (!dryRun && index !== pm.index) throw new Error("this build is not the one the dry run showed: run the dry run again");
  const bad = pm.done ? [] : checkMerge(rel.index.firmwares, readJson(dist(PARTIAL, "index.json"))?.firmwares || [], pm.ids);
  if (bad.length) throw new Error(`the merged index is not the published one with only the built firmwares changed: ${bad.slice(0, 8).join("; ")}`);
  const o = { cwd: dir, log: job.log, commands: job.commands };
  await runOk("python3", ["tools/sign_index.py", "--check", "--pub", "src/catalog_key.h", `dist/${PARTIAL}/index.json`], o);
  const args = ["tools/publish_move_catalog.py", "--dir", `dist/${PARTIAL}`, "--repo", GH(), "--tag", TAG()];
  if (dryRun) args.push("--dry-run");
  if (prune) args.push("--prune");
  const r = await run("python3", args, o);
  if (r.code !== 0) throw new Error(`publish_move_catalog.py: exit ${r.code}: ${(r.err || r.out).trim().split("\n").pop()}`);
  return { dryRun, prune, index: pm.index, ids: pm.ids, out: `firmwares: ${pm.ids.join(", ")}\n${r.out.trim()}` };
}
