// SPDX-License-Identifier: GPL-3.0-only
// node tests/move.test.mjs: the Move catalog (lib/move.js). What needs a build (movePlan), what a merged index may
// change (checkMerge), and the checkout: made at origin/main, moved on with it, refused when it is somebody's work
// (git is real, on temp repositories); and the uploads movePublish refuses (against a fake `gh`: one that only reads a
// release made here, and fails on anything else). No network.
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const T = mkdtempSync(join(tmpdir(), "rfm1m-move-"));
const moveSource = join(T, "src"), moveRepo = join(T, "own"), bare = join(T, "origin.git");
writeFileSync(join(T, "config.json"), JSON.stringify({ moveSource, moveRepo, venv: T }));
process.env.RFM1M_CONFIG = join(T, "config.json");
const { movePlan, checkMerge, moveCheckout, movePublish } = await import("../lib/move.js");

// ---- the plan
const live = (id, sha, version = "1.0", file = id) => ({ id, name: id, rfm1: { sha256: sha, version, fileName: `${file}-${version}.rfm1` } });
const pub = (id, sha, thumb = "t", version = "1.0") => ({ id, name: id, version, thumb, rfm1: { sha256: sha }, files: [] });
const cards = { a: { image: "images/a.png" }, chord_run: { image: "images/chord_run.webp" }, plain: {}, x_y: { image: "images/x_y.png" } };
const plan = (o) => Object.fromEntries(movePlan(o).map((r) => [r.id, r]));
let p = plan({ cards, live: [live("a", "1"), live("b", "2", "1.1"), live("c", "3"), live("chordrun", "4", "1.0", "chord_run"), live("plain", "5"), live("xy", "6")],
  published: [pub("a", "1"), pub("b", "old"), pub("chordrun", "4", null), pub("plain", "5", null), pub("xy", "6", null), pub("gone", "9")] });
assert.deepEqual(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.state])), {
  a: "live", b: "needs build", c: "needs build", chordrun: "needs picture", plain: "live",
  xy: "live",   // (its file is not x_y's: not that card's picture)
  gone: "not in the catalog" });
assert.deepEqual(Object.values(p).filter((r) => r.build).map((r) => r.id).sort(), ["b", "c", "chordrun"]);
// a pending build counts only when it is the catalog's file; one left out says why, and is tried again
p = plan({ cards, live: [live("b", "2"), live("c", "3"), live("d", "4")], published: [pub("b", "old")], pending: [pub("b", "2"), pub("c", "older")],
  leftOut: [{ id: "d", version: "1.0", why: " no sound " }] });
assert.deepEqual([p.b.state, p.c.state, p.d.state, p.d.why, p.d.build], ["pending upload", "needs build", "left out", "no sound", true]);
// the same version rebuilt (another SHA-256) is a build too
assert.equal(plan({ live: [live("b", "2")], published: [pub("b", "1")] }).b.state, "needs build");
// hosted only as the README says, by the .rfm1's id: a row of another version counts; no row, no change
const readme = { loom_x: { hosted: true }, open: { hosted: false }, same: { hosted: true } };
const flag = (id, hosted_only, s = "1") => ({ ...pub(id, s), hosted_only });
p = plan({ readme, live: [live("loomx", "1", "0.20.1", "loom_x"), live("open", "1"), live("same", "1"), live("norow", "1")],
  published: [flag("loomx", false), flag("open", true), flag("same", true), flag("norow", true)], pending: [flag("open", false)] });
assert.deepEqual(["loomx", "open", "same", "norow"].map((k) => [p[k].state, p[k].build]),
  [["needs hosted-only flag", true], ["pending upload", true], ["live", false], ["live", false]]);
// a new build with the wrong flag is not ready for an upload
assert.equal(plan({ readme, live: [live("loomx", "2", "0.20.1", "loom_x")], published: [flag("loomx", true)],
  pending: [flag("loomx", false, "2")] }).loomx.state, "needs build");
console.log("ok  the plan");

// ---- the merge
const was = [pub("a", "1"), pub("b", "2")];
assert.deepEqual(checkMerge(was, [pub("a", "1"), pub("b", "3"), pub("c", "4")], ["b", "c"]), []);
assert.match(checkMerge(was, [pub("b", "2")], []).join(), /a is gone/);
assert.match(checkMerge(was, [pub("a", "0"), pub("b", "3")], ["b"]).join(), /a changed but was not built/);
assert.match(checkMerge(was, [...was, pub("c", "4")], []).join(), /c was added but was not built/);
assert.match(checkMerge(was, was, ["c"]).join(), /c was built but is not in it/);
assert.match(checkMerge(was, [...was, pub("a", "1")], []).join(), /listed twice/);
console.log("ok  the merge check");

// ---- the checkout
const g = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
execFileSync("git", ["clone", "-q", bare, moveSource], { stdio: "ignore" });
const commit = (text) => { writeFileSync(join(moveSource, "f"), text); g(moveSource, "add", "f"); g(moveSource, "commit", "-qm", text); g(moveSource, "push", "-q", "origin", "HEAD:main"); return g(moveSource, "rev-parse", "HEAD"); };
const log = () => {};
const c1 = commit("one");
g(moveSource, "checkout", "-q", "-b", "old-work");   // (the source's own branch does not matter)
assert.equal(await moveCheckout(log), c1);
g(moveSource, "checkout", "-q", "main");
const c2 = commit("two");
assert.equal(await moveCheckout(log), c2);
assert.equal(readFileSync(join(moveRepo, "f"), "utf8"), "two");
writeFileSync(join(moveRepo, "f"), "mine");
await assert.rejects(moveCheckout(log), /has changes/);
assert.equal(readFileSync(join(moveRepo, "f"), "utf8"), "mine");
g(moveRepo, "commit", "-qam", "mine");
await assert.rejects(moveCheckout(log), /a commit that origin\/main does not have/);
g(moveRepo, "checkout", "-q", "-b", "somebody");
await assert.rejects(moveCheckout(log), /is on the branch somebody/);
console.log("ok  the checkout");

// ---- the refused uploads (T/bin comes first on every child's PATH: the fake gh and python3)
const sha = (t) => createHash("sha256").update(t).digest("hex");
const ran = join(T, "ran"), relIndex = join(T, "rel-index.json"), assets = join(T, "assets.json");
mkdirSync(join(T, "bin")); writeFileSync(ran, "");
writeFileSync(join(T, "bin", "gh"), `#!/bin/sh
case "$1 $2 $3" in
  "api repos/"*"/releases/tags/"*) echo '{"id":1,"html_url":"https://example.com/r"}';;
  "api repos/"*"/assets?"*) cat "${assets}";;
  "release download "*) while [ "$1" != -O ]; do shift; done; cp "${relIndex}" "$2";;
  *) echo "gh $*" >> "${ran}"; exit 1;;
esac
`, { mode: 0o755 });
writeFileSync(join(T, "bin", "python3"), `#!/bin/sh\necho "$*" >> "${ran}"\n`, { mode: 0o755 });
const release = (fws) => { const t = JSON.stringify({ firmwares: fws }); writeFileSync(relIndex, t); writeFileSync(assets, JSON.stringify([{ name: "index.json", digest: `sha256:${sha(t)}`, size: t.length, id: 2 }])); return sha(t); };
const build = (fws, base, ids) => {
  mkdirSync(join(moveRepo, "dist", "move-catalog-partial"), { recursive: true });
  const t = JSON.stringify({ firmwares: fws });
  writeFileSync(join(moveRepo, "dist", "move-catalog-partial", "index.json"), t);
  writeFileSync(join(moveRepo, "dist", "move-catalog-pending.json"), JSON.stringify({ base, index: sha(t), ids }));
  return sha(t);
};
const job = { log, commands: [] }, up = (o) => movePublish(job, o);
const base = release(was);
await assert.rejects(up({ dryRun: true }), /nothing is built/);
const merged = build([pub("a", "1"), pub("b", "3")], base, ["b"]);
await assert.rejects(up({ dryRun: false }), /not the one the dry run showed/);
await assert.rejects(up({ dryRun: false, index: base }), /not the one the dry run showed/);
release([pub("a", "1"), pub("b", "2"), pub("z", "9")]);   // (somebody else published meanwhile)
await assert.rejects(up({ dryRun: false, index: merged }), /changed after this build/);
release(was);
const lost = build([pub("b", "3")], base, ["b"]);
await assert.rejects(up({ dryRun: false, index: lost }), /a is gone/);
writeFileSync(join(moveRepo, "dist", "move-catalog-partial", "index.json"), "{}");   // (edited after the build)
await assert.rejects(up({ dryRun: false, index: lost }), /nothing is built/);
assert.equal(readFileSync(ran, "utf8"), "");   // none of them got as far as a tool
const good = build([pub("a", "1"), pub("b", "3")], base, ["b"]);
assert.equal((await up({ dryRun: true })).index, good);
assert.match(readFileSync(ran, "utf8"), /^tools\/sign_index\.py --check .*\ntools\/publish_move_catalog\.py .*--dry-run\n$/);
console.log("ok  the refused uploads");
