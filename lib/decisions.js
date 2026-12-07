// SPDX-License-Identifier: GPL-3.0-only
// Decisions: questions for the owner (gates, pins, names, anything a port or a release needs their call on), asked by
// the agent that maintains the catalog and answered on the Decisions tab. Stored in decisions.json (local, git-ignored).
// A decision: { id, asked, by, title, context, links: [{ label, url }], options: [{ value, label, hint }], note: bool,
//   group, state: "open" | "answered" | "applied" | "withdrawn", answer, answerNote, answered, applied, outcome }
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { APP } from "./util.js";

const FILE = join(APP, "decisions.json");
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const str = (s, max) => typeof s === "string" && s.trim().length <= max ? s.trim() : "";

export function readDecisions() {
  if (!existsSync(FILE)) return [];
  return JSON.parse(readFileSync(FILE, "utf8")).decisions || [];
}
function save(list) {
  writeFileSync(FILE + ".tmp", JSON.stringify({ decisions: list }, null, 1));
  renameSync(FILE + ".tmp", FILE);
}

// a new question (or several: an array); returns the stored ones
export function askDecisions(input) {
  const list = readDecisions();
  const out = [];
  for (const d of Array.isArray(input) ? input : [input]) {
    const title = str(d.title, 300);
    if (!title) throw bad("a decision needs a title");
    const options = (Array.isArray(d.options) ? d.options : []).map((o) => typeof o === "string" ? { value: o, label: o } : o)
      .map((o) => ({ value: str(String(o.value ?? o.label ?? ""), 80), label: str(String(o.label ?? o.value ?? ""), 120), hint: str(o.hint || "", 400) }))
      .filter((o) => o.value && o.label);
    if (!options.length && d.note === false) throw bad("a decision needs options or a note field");
    let id = str(d.id || "", 64).replace(/[^A-Za-z0-9_.-]/g, "-");
    if (!id) id = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    if (list.some((x) => x.id === id)) throw bad(`decision ${id} exists`);
    const links = (Array.isArray(d.links) ? d.links : []).filter((l) => l && /^https?:\/\//.test(l.url || "")).map((l) => ({ label: str(l.label || l.url, 120), url: l.url }));
    const v = { id, asked: new Date().toISOString(), by: str(d.by || "Claude", 60), group: str(d.group || "", 80), title,
      context: str(d.context || "", 8000), links, options, note: d.note !== false, state: "open", answer: null, answerNote: "", answered: null, applied: null, outcome: "" };
    list.push(v); out.push(v);
  }
  save(list);
  return out;
}

// the owner's answer ({ answer, note }), or the asker's follow-up ({ state: "applied" | "withdrawn" | "open", outcome })
export function updateDecision(id, b) {
  const list = readDecisions();
  const d = list.find((x) => x.id === id);
  if (!d) throw Object.assign(new Error(`no decision ${id}`), { status: 404 });
  if (b.state) {
    if (!["applied", "withdrawn", "open"].includes(b.state)) throw bad("state: applied, withdrawn or open");
    d.state = b.state;
    if (b.state === "applied") d.applied = new Date().toISOString();
    if (b.state === "open") { d.answer = null; d.answerNote = ""; d.answered = null; }
    if (typeof b.outcome === "string") d.outcome = str(b.outcome, 2000);
  } else {
    if (d.state === "applied" || d.state === "withdrawn") throw Object.assign(new Error(`decision ${id} is ${d.state}`), { status: 409 });
    const answer = b.answer == null ? null : str(String(b.answer), 80);
    if (answer && d.options.length && !d.options.some((o) => o.value === answer)) throw bad(`answer: one of ${d.options.map((o) => o.value).join(", ")}`);
    const note = str(b.note || "", 4000);
    if (!answer && !note) throw bad("pick an option or write a note");
    Object.assign(d, { answer, answerNote: note, answered: new Date().toISOString(), state: "answered" });
  }
  save(list);
  return d;
}
