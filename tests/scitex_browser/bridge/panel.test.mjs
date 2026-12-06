// Panel, markdown and update rules of the extension (0.3.1), tested as plain
// data and source text. The security rules proper are in guard.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { cleanVersion, newerVersion } from "../../../src/scitex_browser/bridge/extension/guard.js";
import { parseInline, parseMarkdown, buildMarkdown } from "../../../src/scitex_browser/bridge/extension/markdown.js";

const EXT = "../../../src/scitex_browser/bridge/extension/";
const src = (name) => readFile(new URL(EXT + name, import.meta.url), "utf8");
const code = async (name) => (await src(name)).replace(/^\s*\/\/.*$/gm, "");
const JS = ["background.js", "chat.js", "target.js", "panelscope.js", "panel.js", "markdown.js", "page.js", "guard.js", "denylist.js", "config.js"];

// A stand-in document: records what is built, and has no way to take HTML.
function fakeDoc() {
  const node = (tag) => ({
    tag, children: [], textContent: "", className: "",
    append(...kids) { this.children.push(...kids); },
  });
  return {
    createElement: (tag) => node(tag),
    createTextNode: (text) => ({ tag: "#text", textContent: text, children: [] }),
    createDocumentFragment: () => node("#fragment"),
  };
}
const flat = (n) => (n.tag === "#fragment" ? n.children.flatMap(flat) : [n]);
const kids = (n) => n.children.flatMap(flat);
const text = (n) => (n.children.length ? kids(n).map(text).join("") : n.textContent);

// ================================================================== identity
test("NAME: the extension, its toolbar title and the panel header all say SciTeX Agents", async () => {
  const m = JSON.parse(await src("manifest.json"));
  assert.equal(m.name, "SciTeX Agents");
  assert.equal(m.action.default_title, "SciTeX Agents");
  const html = await src("panel.html");
  assert.match(html, /<title>SciTeX Agents<\/title>/);
  assert.match(html, /<div class="title">SciTeX Agents <span id="version"><\/span><\/div>/);
  assert.match(await src("hint.html"), /<title>SciTeX Agents<\/title>/);
});

test("VERSION: the header shows (vX.Y.Z) read from the manifest, never a number typed into the page", async () => {
  const panel = await code("panel.js");
  assert.match(panel, /const VERSION = chrome\.runtime\.getManifest\(\)\.version;/);
  assert.match(panel, /\$\("version"\)\.textContent = "\(v" \+ VERSION \+ "\)";/);
  const m = JSON.parse(await src("manifest.json"));
  for (const name of ["panel.html", "panel.js", "background.js", "hint.html"]) {
    assert.equal((await src(name)).includes(m.version), false, name);
  }
  // the title line is never cut: it does not shrink, wrap or ellipsize
  const html = await src("panel.html");
  assert.match(html, /header \.title \{[^}]*white-space: nowrap;[^}]*\}/);
  assert.equal(/header \.title \{[^}]*(overflow|text-overflow)/.test(html), false);
});

// ==================================================================== update
test("UPDATE: versions are digits and dots only", () => {
  for (const ok of ["0.3.1", "1", "10.20.30.40", "0.3"]) assert.equal(cleanVersion(ok), ok);
  for (const bad of [null, undefined, "", "v0.3.1", "0.3.1-rc1", "0.3.1; rm", "<b>1</b>", "1.2.3.4.5", "999999", 3, {}, ["1"]]) {
    assert.equal(cleanVersion(bad), "", String(bad));
  }
});

test("UPDATE: the line is offered only when the copy on disk is higher than the one running", () => {
  assert.equal(newerVersion("0.3.2", "0.3.1"), true);
  assert.equal(newerVersion("0.4", "0.3.9"), true);
  assert.equal(newerVersion("0.10.0", "0.9.9"), true); // numbers, not text
  assert.equal(newerVersion("1", "0.99.99"), true);
  for (const [staged, running] of [["0.3.1", "0.3.1"], ["0.3.0", "0.3.1"], ["0.3", "0.3.0"], ["", "0.3.1"], ["0.3.2", ""],
    ["latest", "0.3.1"], [null, "0.3.1"], ["0.3.2", undefined], ["9.9.9<script>", "0.3.1"]]) {
    assert.equal(newerVersion(staged, running), false, staged + " vs " + running);
  }
});

test("UPDATE: the button reloads the installed extension from its own folder and does nothing else", async () => {
  const bg = await code("background.js");
  // one place, behind the panel-only message gate, with no argument
  assert.equal([...bg.matchAll(/chrome\.runtime\.reload\(/g)].length, 1);
  assert.match(bg, /if \(m\.type === "update"\) \{ setTimeout\(\(\) => chrome\.runtime\.reload\(\), 200\); reply\(done\(\)\); return false; \}/);
  const gate = bg.indexOf("if (!m || !isPanelSender(sender, chrome.runtime.id, PANEL_URL)) return false;");
  assert.ok(gate > 0 && gate < bg.indexOf('m.type === "update"'));
  // nothing is downloaded or installed: no update URL, no update check, no fetch, no remote or built code
  const manifest = await src("manifest.json");
  assert.equal(/update_url|"key"|content_security_policy|sandbox/.test(manifest), false);
  for (const name of JS.concat(["panel.html", "hint.html"])) {
    const t = await src(name);
    assert.equal(/requestUpdateCheck|onUpdateAvailable|\bfetch\(|XMLHttpRequest|importScripts|\bimport\(|eval\(|new Function/.test(t), false, name);
    assert.equal(/<script(?![^>]*src="panel\.js")/.test(t), false, name);
  }
  // what the bridge says about the copy on disk is used as a version and nothing else
  assert.match(bg, /if \(msg\.type === "staged"\) \{\s*staged = cleanVersion\(msg\.version\);\s*return;\s*\}/);
  assert.match(bg, /staged = cleanVersion\(msg\.staged\);/);
  assert.equal([...bg.matchAll(/\bstaged\b = /g)].length, 3); // the declaration and those two
  assert.match(bg, /staged, update: newerVersion\(staged, VERSION\),/);
  // the panel: banner button and menu item send the same single message
  const panel = await code("panel.js");
  assert.equal([...panel.matchAll(/type: "update"/g)].length, 1);
  assert.equal(panel.includes("runtime.reload"), false);
  // pairing lives in storage.local, which a reload keeps; reload removes nothing from it
  assert.equal(/storage\.local\.(clear|remove)\([^)]*pairSecret/.test(bg), false);
});

// ================================================================== composer
test("COMPOSER: Enter sends, Shift+Enter breaks the line, an Enter that confirms Japanese input never sends", async () => {
  const panel = await code("panel.js");
  assert.match(panel, /if \(e\.key !== "Enter" \|\| e\.shiftKey\) return;\s*if \(e\.isComposing \|\| e\.keyCode === 229\) return;\s*e\.preventDefault\(\);\s*sendChat\(\);/);
  const html = await src("panel.html");
  assert.match(html, /<textarea id="chatText" rows="3"/);
  assert.match(html, /#chatText \{[^}]*min-height: 4\.5em;[^}]*max-height: 192px;/);
  // a failed send keeps what he wrote
  assert.match(panel, /if \(r && r\.ok\) \{\s*\$\("chatText"\)\.value = "";/);
});

test("RENDERING: his lines, agent replies and system lines are three different things", async () => {
  const panel = await code("panel.js");
  assert.match(panel, /if \(m\.kind === "out"\) \{\s*const d = el\("div", "msg out"\);\s*d\.append\(el\("div", "bubble", m\.text\), stamp\(m\.ts\)\);/);
  assert.match(panel, /meta\.append\(el\("span", "who", m\.agent \|\| "agent"\), stamp\(m\.ts\)\);\s*body\.append\(meta, buildMarkdown\(document, m\.text\)\);/);
  assert.match(panel, /return el\("div", "msg sys", m\.text\);/);
  // markdown is applied to agent replies only; his own text and system lines stay literal
  assert.equal([...panel.matchAll(/buildMarkdown\(/g)].length, 1);
  const html = await src("panel.html");
  assert.match(html, /\.msg\.out \{ align-self: flex-end;/);
  assert.match(html, /\.msg\.in \{ align-self: stretch;/);
  assert.match(html, /\.msg\.sys \{ align-self: center;/);
  assert.match(html, /prefers-color-scheme: dark/);
});

// ================================================================== markdown
test("MARKDOWN: paragraphs, headings, lists, code and bold are read", () => {
  const blocks = parseMarkdown("# 結果\n\n確認しました。\n続きです。\n\n- ドメイン **3件**\n- 更新日は `2027-01-10`\n\n1. 一つ目\n2. 二つ目\n\n```\nls -la\n<b>x</b>\n```\n");
  assert.deepEqual(blocks.map((b) => b.t), ["h", "p", "ul", "ol", "code"]);
  assert.equal(blocks[1].inl[0].text, "確認しました。\n続きです。");
  assert.deepEqual(blocks[2].items[0], [{ t: "text", text: "ドメイン " }, { t: "b", text: "3件" }]);
  assert.deepEqual(blocks[2].items[1][1], { t: "code", text: "2027-01-10" });
  assert.equal(blocks[3].items.length, 2);
  assert.equal(blocks[4].text, "ls -la\n<b>x</b>");
  assert.deepEqual(parseMarkdown(""), []);
  assert.deepEqual(parseMarkdown(null), []);
  // two lists separated by text stay two lists; an unclosed code block ends with the text
  assert.deepEqual(parseMarkdown("- a\n\n文\n\n- b").map((b) => b.t), ["ul", "p", "ul"]);
  assert.deepEqual(parseMarkdown("```\nabc").map((b) => [b.t, b.text]), [["code", "abc"]]);
});

test("MARKDOWN: only https links become links", () => {
  assert.deepEqual(parseInline("見てください https://example.com/a?b=1 。"), [
    { t: "text", text: "見てください " }, { t: "a", text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" }, { t: "text", text: " 。" }]);
  assert.deepEqual(parseInline("[設定](https://example.com/x)"), [{ t: "a", text: "設定", href: "https://example.com/x" }]);
  assert.equal(parseInline("https://example.com/a。次の文")[0].href, "https://example.com/a");
  for (const bad of ["[x](javascript:alert(1))", "[x](http://example.com)", "[x](data:text/html,1)", "[x](//example.com)",
    "javascript:alert(1)", "http://example.com", "chrome://extensions", "file:///etc/passwd", "[x](chrome-extension://abc/panel.html)"]) {
    assert.equal(parseInline(bad).some((p) => p.t === "a"), false, bad);
  }
});

test("MARKDOWN: what an agent writes becomes text nodes, never markup", async () => {
  const hostile = '<img src=x onerror=alert(1)> **<script>alert(2)</script>** `<svg onload=1>`\n\n- <a href="javascript:1">x</a>\n\n```\n</pre><iframe>\n```';
  const root = buildMarkdown(fakeDoc(), hostile);
  const tags = new Set();
  const walk = (n) => { tags.add(n.tag); kids(n).forEach(walk); };
  walk(root);
  assert.deepEqual([...tags].sort(), ["#text", "code", "div", "li", "p", "pre", "strong", "ul"]);
  assert.ok(text(root).includes("<img src=x onerror=alert(1)>"));
  assert.ok(text(root).includes("<script>alert(2)</script>"));
  // a link is built only for https, opens in a new tab and carries no opener
  const link = kids(kids(buildMarkdown(fakeDoc(), "[規約](https://example.com/t)"))[0])[0];
  assert.deepEqual([link.tag, link.href, link.target, link.rel, link.textContent], ["a", "https://example.com/t", "_blank", "noopener noreferrer", "規約"]);
  // the builder has no way to take HTML, and the only tags it can make are these
  const md = await code("markdown.js");
  for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "DOMParser", "document.write", "setAttribute", "eval(", "new Function"]) {
    assert.equal(md.includes(bad), false, bad);
  }
  const made = [...md.matchAll(/createElement\(([^)]*)\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(made, ['"a"', '"code"', '"code"', '"div"', '"li"', '"pre"', '"strong"', 'b.t', 'tag']);
});
