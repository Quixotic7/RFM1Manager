// SPDX-License-Identifier: GPL-3.0-only
// node tests/gh-slug.test.mjs: ghSlug (lib/catalog.js), a GitHub URL to owner/name. Repository names may hold dots
// (Spampy-Droid/SPAMPY-0.0-r949: the add form refused it). No network.
import assert from "node:assert/strict";
import { ghSlug } from "../lib/catalog.js";

const cases = [
  ["https://github.com/Spampy-Droid/SPAMPY-0.0-r949", "Spampy-Droid/SPAMPY-0.0-r949"],
  ["https://github.com/Spampy-Droid/SPAMPY-0.0-r949/", "Spampy-Droid/SPAMPY-0.0-r949"],
  ["https://github.com/Spampy-Droid/SPAMPY-0.0-r949.git", "Spampy-Droid/SPAMPY-0.0-r949"],
  ["https://github.com/owner/name.js", "owner/name.js"],
  ["https://github.com/dmajka/elixir", "dmajka/elixir"],
  ["https://github.com/dmajka/elixir.git", "dmajka/elixir"],
  ["git@github.com:Quixotic7/FM1VST.git", "Quixotic7/FM1VST"],
  ["https://github.com/dmajka/elixir/tree/v1.5.4", null],
  ["https://github.com/dmajka", null],
  ["https://example.com/a/b", null],
  ["", null],
  [null, null],
];
for (const [url, want] of cases) assert.equal(ghSlug(url), want, String(url));
console.log(`ok   ghSlug: ${cases.length} URLs (dots in a repository name, .git, trailing slash, ssh; tree links and other hosts refused)`);
