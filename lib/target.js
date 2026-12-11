// SPDX-License-Identifier: GPL-3.0-only
// Which release to build. The manager's own pick (newest stable GitHub release / tag, or the Firmware Hub's non-beta
// release: hub.js chooseUpdate) gives way to the author's `target` (RemoteFM1Metadata.json at the tip of the default
// branch: the one field read there, since it decides the commit), and both give way to the owner's pin (pins.json).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP, run, verOf } from "./util.js";
import { META_FILE } from "./authormeta.js";

const TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9._+\-/]{0,99}$/;
const cache = new Map();

// a tag of the repository -> { tag, sha } | null (a tag only: never a branch of the same name)
export async function resolveTag(slug, name) {
  const tries = [name];
  if (!/^v/i.test(name)) tries.push(`v${name}`);
  for (const t of tries) {
    const r = await run("gh", ["api", `repos/${slug}/commits/${encodeURIComponent(`refs/tags/${t}`).replace(/%2F/g, "/")}`, "-q", ".sha"]);
    const sha = r.code === 0 ? r.out.trim() : "";
    if (/^[0-9a-f]{40}$/.test(sha)) return { tag: t, sha };
  }
  return null;
}

// the author's target: { found: false } | { found: true, target, tag?, sha?, version?, error? }
export async function authorTarget(slug, force = false) {
  if (!slug) return { found: false };
  const hit = cache.get(slug);
  if (!force && hit && Date.now() - hit.t < 15 * 60e3) return hit.v;
  let v = { found: false };
  // no ref: the default branch's tip
  const r = await run("gh", ["api", "-H", "Accept: application/vnd.github.raw", `repos/${slug}/contents/${META_FILE}`]);
  if (r.code === 0) {
    let j = null;
    try { j = JSON.parse(r.out); } catch (_) { v = { found: true, error: `${META_FILE} on the default branch is not valid JSON: no target` }; }
    if (j && typeof j === "object" && "target" in j) {
      const t = j.target;
      if (typeof t !== "string" || !TARGET_RE.test(t)) v = { found: true, target: String(t), error: `target ${JSON.stringify(t)} is not a tag name: ignored` };
      else {
        const tag = await resolveTag(slug, t);
        v = tag ? { found: true, target: t, ...tag, version: verOf(tag.tag) } : { found: true, target: t, error: `target ${t}: no such tag in ${slug}: ignored` };
      }
    }
  }
  cache.set(slug, { t: Date.now(), v });
  return v;
}

// the owner's pins (RFM1Manager/pins.json, the manager's own: never in a repository)
//   { "<id>": { "tag": "v1.2" } }            build that tag (wins over everything; a downgrade too)
//   { "<id>": { "ignoreTarget": true } }     the manager's own pick, whatever the author's target says
//   { "<id>": { "allowDowngrade": true } }   the author's target even when it is older than the current version
//   { "<id>": { "stableFile": "web/STABLE", "versionFile": "web/PUBLIC_RELEASE.json" } }
//                                            follow the commit a file on the author's default branch names (JIANT's
//                                            installer pointer); its version is versionFile's "version" when that file's
//                                            "source" is the same commit, else the build's own. A changed commit is an
//                                            update even when the author's numbering went down (their stable is the stable)
//   { "<id>": { "versionsUrl": "https://<owner>.github.io/<repo>/firmware/versions.json" } }
//                                            follow the first entry of the author's installer list that names a "commit"
//                                            (JIANT BYTE); its version is that entry's number ("BYTE v1.8.1-b8a99dc" -> 1.8.1)
const PINS = () => join(APP, "pins.json");
const FILE_RE = /^[\w.-]+(\/[\w.-]+)*$/;
const URL_RE = /^https:\/\/[\w-]+\.github\.io\/[\w.\/-]+\.json$/;
export const readPins = () => (existsSync(PINS()) ? JSON.parse(readFileSync(PINS(), "utf8")) : {});
export function setPin(id, pin) {
  const p = readPins();
  const clean = {};
  if (pin && typeof pin.tag === "string" && TARGET_RE.test(pin.tag)) clean.tag = pin.tag;
  if (pin?.ignoreTarget) clean.ignoreTarget = true;
  if (pin?.allowDowngrade) clean.allowDowngrade = true;
  for (const k of ["stableFile", "versionFile"]) if (typeof pin?.[k] === "string" && FILE_RE.test(pin[k])) clean[k] = pin[k];
  if (clean.versionFile && !clean.stableFile) delete clean.versionFile;
  if (typeof pin?.versionsUrl === "string" && URL_RE.test(pin.versionsUrl)) clean.versionsUrl = pin.versionsUrl;
  if (Object.keys(clean).length) p[id] = clean; else delete p[id];
  writeFileSync(PINS(), JSON.stringify(Object.fromEntries(Object.entries(p).sort()), null, 1) + "\n");
  return p[id] || null;
}

// The choice. normal: chooseUpdate's result (null: nothing newer); author: authorTarget's; owner: the pin entry, with
// owner.resolved = { tag, sha } (or owner.error) when it names a tag; cur: the version pinned / published.
// -> { up (null: nothing to build), why, warnings: [], authorTarget: label | null }
export function choosePick({ normal, author, owner, cur, pin, slug, cmpVer }) {
  const warnings = [];
  const label = author?.found && author.target ? author.target : null;
  if (owner?.tag || owner?.stableFile || owner?.versionsUrl) {
    const name = owner.tag || `following ${owner.stableFile || owner.versionsUrl}`;
    if (owner.resolved) {
      const r = owner.resolved;
      const up = r.sha === pin ? null : { slug, tag: r.tag, sha: r.sha, version: r.tag ? verOf(r.tag) : r.version || null, source: "owner", stableFile: owner.stableFile || owner.versionsUrl || null };
      if (label && label !== owner.tag) warnings.push(`the owner's pin ${name} wins over the author's target ${label}`);
      return { up, why: up ? `the owner's pin ${name}` : `at the owner's pin ${name}`, warnings, authorTarget: label };
    }
    warnings.push(`the owner's pin ${name}: ${owner.error || "no such tag"}: not used`);
  }
  if (author?.found && author.error) warnings.push(`author's target: ${author.error}`);
  if (author?.found && author.sha && !owner?.ignoreTarget) {
    if (cur && cmpVer(author.version, cur) < 0 && !owner?.allowDowngrade) {
      warnings.push(`the author's target ${author.target} (${author.version}) is older than ${cur}: a downgrade, not done without the owner's allowDowngrade: the manager's own pick instead`);
    } else {
      const up = author.sha === pin ? null : { slug, tag: author.tag, sha: author.sha, version: author.version, source: "target" };
      return { up, why: up ? `the author's target ${author.target}` : `at the author's target ${author.target}`, warnings, authorTarget: label };
    }
  } else if (author?.sha && owner?.ignoreTarget) warnings.push(`the author's target ${author.target} is ignored (the owner's ignoreTarget)`);
  return { up: normal || null, why: normal ? "the manager's pick" : "no newer release", warnings, authorTarget: label };
}

// owner's pin entry with its tag resolved
export async function ownerPin(id, slug) {
  const o = readPins()[id];
  if (!o) return null;
  if (o.tag) { const r = await resolveTag(slug, o.tag); return r ? { ...o, resolved: r } : { ...o, error: `no tag ${o.tag} in ${slug}` }; }
  if (o.stableFile || o.versionsUrl) {
    const r = o.stableFile ? await resolveStableFile(slug, o) : await resolveVersionsUrl(slug, o);
    return r.sha ? { ...o, resolved: r } : { ...o, error: r.error };
  }
  return o;
}

// a file on the default branch naming the stable commit -> { tag: null, sha, version } | { error }
async function fileText(slug, path) {
  const r = await run("gh", ["api", `repos/${slug}/contents/${path}`, "-q", ".content"]);
  return r.code ? null : Buffer.from(r.out.replace(/\s+/g, ""), "base64").toString("utf8");
}
export async function resolveStableFile(slug, o) {
  const t = await fileText(slug, o.stableFile);
  const sha = (/^\s*([0-9a-f]{40})\b/.exec(t || "") || [])[1];
  if (!sha) return { error: `${o.stableFile} in ${slug}: ${t === null ? "not found" : "names no full commit"}` };
  const c = await run("gh", ["api", `repos/${slug}/commits/${sha}`, "-q", ".sha"]);
  if (c.out.trim() !== sha) return { error: `${o.stableFile} in ${slug} names ${sha.slice(0, 7)}, not a commit of ${slug}` };
  let version = null;
  if (o.versionFile) {
    try { const j = JSON.parse(await fileText(slug, o.versionFile)); if (j?.source === sha && typeof j.version === "string") version = verOf(j.version); } catch (_) {}
  }
  return { tag: null, sha, version };
}

// the author's installer list (versions.json on their Pages site) -> { tag: null, sha, version } | { error }
export async function resolveVersionsUrl(slug, o) {
  let list;
  try { const r = await fetch(`${o.versionsUrl}?x=${Date.now()}`, { cache: "no-store" }); if (!r.ok) throw new Error(`HTTP ${r.status}`); list = await r.json(); }
  catch (e) { return { error: `${o.versionsUrl}: ${e.message}` }; }
  const e = Array.isArray(list) ? list.find((x) => /^[0-9a-f]{40}$/.test(x?.commit || "")) : null;
  if (!e) return { error: `${o.versionsUrl}: no entry names a full commit` };
  const c = await run("gh", ["api", `repos/${slug}/commits/${e.commit}`, "-q", ".sha"]);
  if (c.out.trim() !== e.commit) return { error: `${o.versionsUrl} names ${e.commit.slice(0, 7)}, not a commit of ${slug}` };
  const v = (/\d+(?:\.\d+){1,3}/.exec(String(e.version || "")) || [])[0] || null;
  return { tag: null, sha: e.commit, version: v };
}
