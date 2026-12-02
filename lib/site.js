// SPDX-License-Identifier: GPL-3.0-only
// "Test in RemoteFM1": a read-only copy of the RemoteFM1 site (origin/main of the RemoteFM1 repo, `git archive`d into
// cache/site-<commit>/), served by the manager at /rfm1/ in the site's dev layout (the page at /rfm1/site/, its
// catalog's "../engines/..", "../remote/.." next to it). The served index.html loads the manager's loader
// (public/rfm1m/loader.js) in place of js/main.js: it puts the manager's .rfm1 into the site's own library
// (js/library.js) and then starts the site. The RemoteFM1 repo is only fetched and read; nothing in it is touched.
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, statSync, unlinkSync, copyFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { cfg, runOk, git, moveAside } from "./util.js";

const STATE = () => join(cfg.cache, "site.json");
const PARTS = ["web/site", "web/engines", "web/remote"];   // what the page loads (web/build, web/vendor: not in a plain tree)
// The page's static imports also reach into vendored submodules (web/vendor/<name>: gitlinks, so not in a git archive).
// Each one's parts the page loads, from the commit RemoteFM1 pins, go into the copy (exportVendor below).
const VENDOR = [{ name: "rfm1cs-abletonmove", parts: ["web"] }];   // js/move-core.js imports its web/move-core.js
const SERVED = [...PARTS, ...VENDOR.flatMap((v) => v.parts.map((p) => `web/vendor/${v.name}/${p}`))];

export function siteState() {
  try { const s = JSON.parse(readFileSync(STATE(), "utf8")); return existsSync(s.dir) ? s : null; } catch (_) { return null; }
}

export async function siteStatus() {
  const s = siteState();
  let originMain = null;
  try { originMain = (await git(cfg.remotefm1, ["rev-parse", "origin/main"])).trim(); } catch (_) {}
  return { ...(s || {}), originMain, current: !!s && s.commit === originMain, repo: cfg.remotefm1 };
}

let busy = null;
export function refreshSite() {
  if (!busy) busy = doRefresh().finally(() => { busy = null; });
  return busy;
}
async function doRefresh() {
  await git(cfg.remotefm1, ["fetch", "origin", "main"], { timeoutMs: 120e3 });
  const commit = (await git(cfg.remotefm1, ["rev-parse", "origin/main"])).trim();
  const dir = join(cfg.cache, `site-${commit.slice(0, 12)}`);
  if (!existsSync(join(dir, "web", "site", "index.html"))) {
    const tmp = `${dir}.tmp-${Date.now()}`, tar = `${tmp}.tar`;
    mkdirSync(tmp, { recursive: true });
    await git(cfg.remotefm1, ["archive", "--format=tar", "-o", tar, commit, ...PARTS]);
    await runOk("tar", ["-xf", tar, "-C", tmp]);
    unlinkSync(tar);
    renameSync(tmp, dir);
  }
  await exportVendor(commit, dir).catch((e) => console.error(`site vendor: ${e.message}`));
  const subject = (await git(cfg.remotefm1, ["log", "-1", "--format=%s", commit])).trim();
  const s = { commit, dir, subject, exported: new Date().toISOString() };
  writeFileSync(STATE(), JSON.stringify(s, null, 1));
  return { ...s, originMain: commit, current: true };
}

// The vendored parts (VENDOR) of the copy at `commit`: each submodule's pinned commit is fetched (that one commit,
// depth 1) into the manager's own bare mirror, cache/vendor/<name>.git, from the URL RemoteFM1's .gitmodules gives,
// and its parts are archived into the copy. Nothing outside the cache is touched. Already there: skipped.
async function exportVendor(commit, dir) {
  const mods = await git(cfg.remotefm1, ["show", `${commit}:.gitmodules`]).catch(() => "");
  for (const v of VENDOR) {
    const path = `web/vendor/${v.name}`, dest = join(dir, path);
    if (v.parts.every((p) => existsSync(join(dest, p)))) continue;
    const m = /^160000 commit ([0-9a-f]{40})\t/.exec((await git(cfg.remotefm1, ["ls-tree", commit, path])).trim());
    const u = new RegExp(`path = ${path.replace(/[.]/g, "\\.")}\\s*\\n\\s*url = (\\S+)`).exec(mods);
    if (!m || !u) throw new Error(`${path}: not a submodule at ${commit.slice(0, 7)}`);
    const bare = join(cfg.cache, "vendor", `${v.name}.git`);
    if (!existsSync(join(bare, "HEAD"))) {
      mkdirSync(bare, { recursive: true });
      await git(bare, ["init", "-q", "--bare"]);
    }
    const have = await git(bare, ["cat-file", "-e", `${m[1]}^{commit}`]).then(() => true, () => false);
    if (!have) await git(bare, ["fetch", "-q", "--depth", "1", u[1], m[1]], { timeoutMs: 120e3 });
    const tar = `${dest}.tar`;
    mkdirSync(dest, { recursive: true });
    await git(bare, ["archive", "--format=tar", "-o", tar, m[1], ...v.parts]);
    await runOk("tar", ["-xf", tar, "-C", dest]);
    unlinkSync(tar);
  }
}
let vendorBusy = null;

// "Use my FM-1" loads build/remote/remotefm1.mjs: libremotefm1 in WebAssembly, a build output (RemoteFM1's Pages
// workflow runs web/remote/build.sh), so not in the exported tree. The first request builds it from the served commit
// (an archive of what the script compiles, in a scratch dir beside the copy; Emscripten from ~/emsdk) and keeps it
// in the copy. No Emscripten: a 404, as before, and the page keeps its Use my FM-1 stub.
const REMOTE = "build/remote/remotefm1.mjs";
let remoteBusy = null;
async function buildRemote(s) {
  const tmp = `${s.dir}.remote-${Date.now()}`, tar = `${tmp}.tar`;
  mkdirSync(tmp, { recursive: true });
  try {
    await git(cfg.remotefm1, ["archive", "--format=tar", "-o", tar, s.commit, "host", "proto", "firmware/src", "web/remote"]);
    await runOk("tar", ["-xf", tar, "-C", tmp]);
    unlinkSync(tar);
    await runOk("sh", [join(tmp, "web", "remote", "build.sh")], { timeoutMs: 300e3 });
    mkdirSync(join(s.dir, "web", "build", "remote"), { recursive: true });
    copyFileSync(join(tmp, "web", REMOTE), join(s.dir, "web", REMOTE));
  } finally {
    if (existsSync(tar)) unlinkSync(tar);
    moveAside(tmp);
  }
}
async function remoteModule(s) {
  const p = join(s.dir, "web", REMOTE);
  if (!existsSync(p)) {
    if (!remoteBusy) remoteBusy = buildRemote(s).catch((e) => console.error(`remotefm1.mjs: ${e.message}`)).finally(() => { remoteBusy = null; });
    await remoteBusy;
  }
  return existsSync(p) ? { path: p, body: readFileSync(p) } : null;
}

// /rfm1/<rest> -> a file of the exported tree (null: not one of its parts). index.html comes back rewritten.
export async function siteFile(rest) {
  let s = siteState();
  if (!s) s = await refreshSite();
  const web = join(s.dir, "web");
  if (rest === REMOTE) return remoteModule(s);
  if (rest === "site" || rest === "site/") rest = "site/index.html";
  const p = normalize(join(web, rest));
  if (!SERVED.some((part) => p.startsWith(join(s.dir, part) + "/"))) return null;
  if (rest.startsWith("vendor/") && !existsSync(p)) {   // (a copy exported before the vendored parts: add them now)
    if (!vendorBusy) vendorBusy = exportVendor(s.commit, s.dir).catch((e) => console.error(`site vendor: ${e.message}`))
      .finally(() => { vendorBusy = null; });
    await vendorBusy;
  }
  if (!existsSync(p) || statSync(p).isDirectory()) return null;
  if (rest !== "site/index.html") return { path: p, body: readFileSync(p) };
  const html = readFileSync(p, "utf8");
  const tag = '<script type="module" src="js/main.js"></script>';
  if (!html.includes(tag)) throw new Error("the site's index.html no longer loads js/main.js as expected: the manager's loader can't be injected");
  return { path: p, body: html.replace(tag, `<script type="module" src="/rfm1m/loader.js"></script>`) };
}

// Before a Test / Capture: the site copy follows RemoteFM1's main (a new player, such as Fantasy CFW support, must
// not be missed): fetch at most every 5 minutes, export again when behind. A failed fetch keeps the copy there is.
let lastFetch = 0;
export async function ensureSiteCurrent() {
  if (Date.now() - lastFetch > 5 * 60e3) {
    lastFetch = Date.now();
    try { await git(cfg.remotefm1, ["fetch", "-q", "origin", "main"], { timeoutMs: 30e3 }); } catch (_) { return siteStatus(); }
  }
  const s = await siteStatus();
  return s.current ? s : refreshSite();
}
