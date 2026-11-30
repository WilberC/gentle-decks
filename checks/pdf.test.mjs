// `decks pdf` (S4): the static deliverable comes from the CLI, not from the browser print dialog.
// Run: node --test checks/*.test.mjs   (needs Chrome/Chromium; set BROWSER or CHROME_PATH to choose)
// The PDF producing tests skip on hosts without a Chromium-based browser; the failure paths always run.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLI = path.resolve("bin/decks.js");
// User themes come from GENTLE_DECKS_THEMES, else $XDG_CONFIG_HOME, else ~/.config. Every run gets
// an explicit, empty location so the developer's own themes never leak into a test.
const scratch = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "decks-pdf-"));
  scratch.push(dir);
  return dir;
};
after(() => {
  for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
});
const ENV = { ...process.env, GENTLE_DECKS_THEMES: tmp() };
const runEnv = (env, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env, timeout: 120000 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
const run = (...args) => runEnv(ENV, ...args);

// Mirrors the CLI probe (src/pdf.js): a browser is only needed to run the PDF assertions.
const BROWSER_CANDIDATES = [
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
const browser = [process.env.BROWSER, process.env.CHROME_PATH, ...BROWSER_CANDIDATES].find(
  (file) => file && fs.existsSync(file),
);
const needsBrowser = browser ? {} : { skip: "no Chromium-based browser found (set BROWSER)" };

const DECK = `---
title: Pdf fixture
theme: gentleman-cute
brand: decks
---

kicker: Uno
# Primera diapositiva

---

kicker: Dos
## Segunda diapositiva
`;

function makeDeck() {
  const dir = tmp();
  const file = path.join(dir, "pdf-probe.md");
  fs.writeFileSync(file, DECK);
  return { dir, file };
}

const header = (file) => fs.readFileSync(file).subarray(0, 5).toString("latin1");

test("pdf writes <deck>.pdf next to the deck markdown", needsBrowser, () => {
  const { dir, file } = makeDeck();
  const r = run("pdf", file);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, "");
  const out = path.join(dir, "pdf-probe.pdf");
  assert.equal(r.stdout, `pdf -> ${out}\n`);
  assert.equal(header(out), "%PDF-");
  assert.ok(fs.statSync(out).size > 1000, `pdf too small: ${fs.statSync(out).size} bytes`);
});

test("pdf -o writes the PDF at the given path", needsBrowser, () => {
  const { dir, file } = makeDeck();
  const out = path.join(dir, "nested", "deck.pdf");
  const r = run("pdf", file, "-o", out);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `pdf -> ${out}\n`);
  assert.equal(header(out), "%PDF-");
});

test("pdf fails clearly, and writes nothing, when no Chrome can be found", () => {
  const { dir, file } = makeDeck();
  const env = { ...ENV, BROWSER: "/nonexistent/chrome" };
  delete env.CHROME_PATH;
  const r = runEnv(env, "pdf", file);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "");
  // The message names every source it tried, so a typo in BROWSER is not a silent mystery.
  assert.match(r.stderr, /^pdf: no Chrome found/);
  assert.match(r.stderr, /BROWSER=\/nonexistent\/chrome/);
  assert.match(r.stderr, /CHROME_PATH/);
  assert.deepEqual(fs.readdirSync(dir), ["pdf-probe.md"]);
});

test("pdf without a deck prints usage and exits 2", () => {
  const r = run("pdf");
  assert.equal(r.code, 2);
  assert.match(r.stderr, /decks pdf <deck\.md>/);
});

// Viewer cost (S4): a page-sized background painted through alpha makes every PDF page a soft-masked
// transparency group that viewers re-blend on each page turn and zoom. The built-in themes keep the
// same look in print by baking the wash into opaque gradients (stops pre-mixed with the ground).
const printBlock = (css) => {
  const start = css.indexOf("@media print");
  assert.ok(start >= 0, "theme has no @media print block");
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error("unterminated @media print block");
};
const ALPHA = /transparent|rgba\(|hsla\(|#[0-9a-f]{8}\b|#[0-9a-f]{4}\b|\/\s*[\d.]+%?\s*\)|var\(--wash\)/i;

for (const name of ["gentleman-cute", "fair-test", "fair-test-gentle"]) {
  test(`${name} prints the slide background without alpha layers`, () => {
    const block = printBlock(fs.readFileSync(path.resolve("themes", `${name}.css`), "utf8"));
    const rule = block.match(/\.slide\s*\{[^}]*\bbackground\s*:[^;}]*/g);
    assert.ok(rule, "print block sets no .slide background");
    for (const decl of rule) assert.doesNotMatch(decl.replace(/^[^{]*\{/, ""), ALPHA, decl);
  });
}

// Size (S4): Chrome's PDF backend cannot keep `background-clip: text` vector and embeds every gradient
// text run as a large bitmap. The export redraws those runs as SVG text with the same gradient, so the
// PDF carries no image for them and the words stay real, selectable text.
const GRAD_DECK = `---
title: Grad fixture
theme: gentleman-cute
---

# Presentar ya no es [[grad|escribir HTML a mano con un titulo largo que parte en dos lineas]].
`;
test("pdf keeps gradient text vector: no bitmap, the words stay text", needsBrowser, () => {
  const dir = tmp();
  const file = path.join(dir, "grad.md");
  fs.writeFileSync(file, GRAD_DECK);
  const r = run("pdf", file);
  assert.equal(r.code, 0, r.stderr);
  const pdf = fs.readFileSync(path.join(dir, "grad.pdf")).toString("latin1");
  assert.doesNotMatch(pdf, /\/Subtype\s*\/Image/);
});

// Navigation (S4): the PDF carries an outline (bookmarks) built from the slide headings, so a reader
// can jump to a slide from the viewer's sidebar instead of paging through the whole deck.
test("pdf has bookmarks named after the slide headings", needsBrowser, () => {
  const { dir, file } = makeDeck();
  const r = run("pdf", file);
  assert.equal(r.code, 0, r.stderr);
  const pdf = fs.readFileSync(path.join(dir, "pdf-probe.pdf")).toString("latin1");
  assert.match(pdf, /\/Outlines\s+\d+ 0 R/);
  // Titles are PDF text strings (UTF-16BE hex or literal); decode both and look for the headings.
  const titles = [...pdf.matchAll(/\/Title\s*(<[0-9A-Fa-f]+>|\((?:\\.|[^\\)])*\))/g)].map(([, raw]) =>
    raw.startsWith("<")
      ? Buffer.from(raw.slice(1, -1), "hex").swap16().toString("utf16le").replace(/^\uFEFF/, "")
      : raw.slice(1, -1),
  );
  assert.ok(titles.some((t) => t.includes("Primera diapositiva")), titles.join(" | "));
  assert.ok(titles.some((t) => t.includes("Segunda diapositiva")), titles.join(" | "));
});
