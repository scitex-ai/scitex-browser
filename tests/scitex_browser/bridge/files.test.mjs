// Files in the panel chat (files.js): which ones he can send, told by their
// bytes and their name together. The relay's side is in test__files.py, with
// the same cases.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  checkFile, cleanFiles, cleanName, earlyRefusal, extOf, sizeText, sniffDocument, zipNames,
  DOC_MAX_BYTES, FILES_MAX, FILE_ACCEPT, NAME_MAX, TOO_MANY,
} from "../../../src/scitex_browser/bridge/extension/files.js";
import { IMAGE_MAX_BYTES } from "../../../src/scitex_browser/bridge/extension/images.js";

const pkg = (name) => readFile(new URL("../../../src/scitex_browser/bridge/" + name, import.meta.url), "utf8");
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const decode = (text) => Uint8Array.from(Buffer.from(text, "base64"));
const utf8 = (text) => Uint8Array.from(Buffer.from(text));
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(32).fill(0)]);
const PDF = Uint8Array.from(Buffer.concat([Buffer.from("%PDF-1.7\n%"), Buffer.from([0xe2, 0xe3, 0, 0xff])]));

// A ZIP of empty stored entries: what an Office file looks like from its directory.
function zip(...names) {
  const local = [];
  const central = [];
  let at = 0;
  for (const n of names) {
    const name = Buffer.from(n);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    local.push(l, name);
    central.push(c, name);
    at += 30 + name.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Uint8Array.from(Buffer.concat([...local, dir, end]));
}
const TYPES = "[Content_Types].xml";
const DOCX = zip(TYPES, "word/document.xml");
const XLSX = zip(TYPES, "xl/workbook.xml", "xl/media/image1.png");
const PPTX = zip(TYPES, "ppt/presentation.xml", "ppt/embeddings/sheet.xlsx");

test("TAKEN: images, PDF, text and Office files whose name and bytes agree", () => {
  const cases = [
    ["a.pdf", PDF, "pdf"], ["A.PDF", PDF, "pdf"], ["メモ.txt", utf8("こんにちは\n"), "text"], ["a.csv", utf8("\ufeffa,b\r\n1,2\r\n"), "text"],
    ["a.md", utf8("# title\n<p align=center>x</p>\n"), "text"], ["a.tsv", utf8("a\tb"), "text"], ["a.json", utf8('{"a": 1}'), "text"],
    ["a.log", utf8("x"), "text"], ["a.yaml", utf8("a: 1"), "text"], ["a.yml", utf8("a: 1"), "text"],
    ["a.docx", DOCX, "docx"], ["a.xlsx", XLSX, "xlsx"], ["a.pptx", PPTX, "pptx"],
  ];
  for (const [name, bytes, kind] of cases) {
    assert.deepEqual(checkFile(name, bytes), { ok: true, group: "document", kind, name, size: bytes.length }, name);
    assert.ok(FILE_ACCEPT.split(",").includes("." + extOf(name)), name);
  }
  for (const name of ["image.png", "a.jpg", "a.webp", "screenshot"]) assert.equal(checkFile(name, PNG).group, "image", name);
});

test("REFUSED: every refusal names the file and says why, in plain Japanese", () => {
  const cases = [
    ["a.txt", PDF, "名前の拡張子と中身が合いません"], ["a.pdf", utf8("plain"), "名前の拡張子と中身が合いません"],
    ["a.docx", XLSX, "名前の拡張子と中身が合いません"], ["a.pdf", PNG, "名前の拡張子と中身が合いません"], ["a.txt", PNG, "名前の拡張子と中身が合いません"],
    ["a.png", utf8("not an image at all"), "名前の拡張子と中身が合いません"], ["a.xlsx", utf8("PK\u0003\u0004 broken"), "名前の拡張子と中身が合いません"],
    ["a.docx", zip("word/document.xml"), "名前の拡張子と中身が合いません"], ["a.docx", zip(TYPES, "word/a", "xl/b"), "名前の拡張子と中身が合いません"],
    ["a.docx", zip(TYPES, "other/x"), "名前の拡張子と中身が合いません"], ["a.docx", DOCX.slice(0, -30), "名前の拡張子と中身が合いません"],
    ["a.docm", DOCX, "マクロ付き"], ["a.xlsm", XLSX, "マクロ付き"], ["a.pptm", PPTX, "マクロ付き"],
    ["a.docx", zip(TYPES, "word/document.xml", "word/vbaProject.bin"), "マクロ付き"], ["a.xlsx", zip(TYPES, "xl/workbook.xml", "xl/macrosheets/sheet1.xml"), "マクロ付き"],
    ["a.doc", utf8("x"), "古い形式"], ["a.html", utf8("x"), "HTML・SVG"], ["a.svg", utf8("x"), "HTML・SVG"],
    ["a.txt", utf8("<!DOCTYPE html><html>"), "HTML・SVG"], ["a.md", utf8("\ufeff  <SCRIPT>alert(1)</SCRIPT>"), "HTML・SVG"],
    ["a.txt", utf8("<?xml version='1.0'?>\n<!-- a --><!-- b -->\n<svg xmlns='x'/>"), "HTML・SVG"],
    ["a.sh", utf8("x"), "プログラムやスクリプト"], ["a.js", utf8("x"), "プログラムやスクリプト"], ["invoice.pdf.exe", PDF, "プログラムやスクリプト"],
    ["a.txt", utf8("#!/bin/sh\nrm -rf ~\n"), "プログラムやスクリプト"], ["a.txt", utf8("MZ\u0000\u0001"), "プログラムやスクリプト"],
    ["a.txt", Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 1]), "プログラムやスクリプト"],
    ["a.zip", DOCX, "この種類は受け取れません"], ["a.gif", utf8("GIF89a......"), "この種類は受け取れません"], ["README", utf8("hello"), "この種類は受け取れません"],
    ["a.csv", Uint8Array.from([0x93, 0xfa, 0x01, 0x7b]), "UTF-8 で保存し直して"], ["a.txt", Uint8Array.from([0xff, 0xfe, 0x42, 0x30]), "UTF-8 で保存し直して"], ["a.txt", utf8("a\u0000b"), "UTF-8 で保存し直して"],
    ["a.txt", new Uint8Array(0), "中身が空です"], ["a.txt", new Uint8Array(DOC_MAX_BYTES + 1).fill(97), "書類は1件 5 MB までです"],
    ["a.png", new Uint8Array(IMAGE_MAX_BYTES + 1).fill(97), "画像は1枚 4 MB までです"],
  ];
  for (const [name, bytes, why] of cases) {
    const r = checkFile(name, bytes);
    assert.equal(r.ok, false, name);
    assert.ok(r.reason.startsWith("「" + name + "」は送れません：") && r.reason.includes(why), name + ": " + r.reason);
    assert.equal(/[a-z]+ (is|not|the) /i.test(r.reason), false, r.reason);
  }
  // what the name or the size alone rules out is said before the file is read
  assert.ok(earlyRefusal("movie.mp4", 9e9).includes("この種類は受け取れません"));
  assert.ok(earlyRefusal("a.pdf", DOC_MAX_BYTES + 1).includes("5 MB"));
  assert.equal(earlyRefusal("a.pdf", DOC_MAX_BYTES), "");
  assert.equal(earlyRefusal("a.docx", 10), "");
});

test("ZIP: only the directory is read; anything odd is no Office file", () => {
  assert.deepEqual(zipNames(DOCX), [TYPES, "word/document.xml"]);
  for (const bad of [null, [], utf8("PK\u0003\u0004"), DOCX.slice(4), Uint8Array.from([...utf8("MZ"), ...DOCX]), Uint8Array.from([...DOCX, 0])]) assert.equal(zipNames(bad), null);
  const lie = Uint8Array.from(DOCX);
  new DataView(lie.buffer).setUint16(lie.length - 12, 60000, true); // claims more entries than it has
  assert.equal(zipNames(lie), null);
  assert.equal(sniffDocument(lie).kind, "");
});

test("NAME: the last path part, no control or direction characters, bounded", () => {
  assert.equal(cleanName("C:\\Users\\x\\見積 1.pdf"), "見積 1.pdf");
  assert.equal(cleanName("../../etc/passwd.txt"), "passwd.txt");
  assert.equal(cleanName("a\u202etxt.exe"), "atxt.exe");
  assert.equal(cleanName("a\nb.txt"), "ab.txt");
  assert.equal(cleanName("a.docm. "), "a.docm"); // Windows drops a trailing dot: it does not hide the type
  assert.equal(cleanName(null), "");
  const long = cleanName("長".repeat(300) + ".pdf");
  assert.ok([...long].length <= NAME_MAX && long.endsWith(".pdf"));
  assert.deepEqual([sizeText(12), sizeText(2048), sizeText(1572864), sizeText(undefined)], ["12 B", "2 KB", "1.5 MB", "0 B"]);
});

test("WORKER: the whole list is good or the message is not sent; nothing the panel claimed is believed", () => {
  assert.deepEqual(cleanFiles(undefined, decode), { ok: true, files: [] });
  const r = cleanFiles([{ base64: b64(PNG), name: "a.png", thumb: "javascript:alert(1)" }, { base64: b64(PDF), name: "x/b.pdf", thumb: "data:image/jpeg;base64,AAAA", kind: "text" }], decode);
  assert.equal(r.ok, true);
  assert.deepEqual(r.files.map((f) => [f.group, f.kind, f.name, f.size, f.thumb]), [["image", "png", "a.png", PNG.length, ""], ["document", "pdf", "b.pdf", PDF.length, ""]]);
  // an image without a name, as an older panel sent it
  assert.equal(cleanFiles([{ base64: b64(PNG) }], decode).files[0].group, "image");
  assert.ok(cleanFiles([{ base64: b64(PNG), name: "a.png" }, { base64: b64(PDF), name: "b.txt" }], decode).reason.startsWith("「b.txt」"));
  assert.deepEqual(cleanFiles(new Array(FILES_MAX + 1).fill({ base64: b64(PDF), name: "a.pdf" }), decode), { ok: false, reason: TOO_MANY });
  for (const bad of ["x", 5, {}, [null], [{}], [{ base64: "!!", name: "a.txt" }], [{ base64: 5, name: "a.txt" }]]) assert.equal(cleanFiles(bad, decode).ok, false, JSON.stringify(bad));
  assert.equal(cleanFiles([{ base64: b64(PDF), name: "a.pdf" }], () => { throw new Error("x"); }).ok, false);
});

test("LIMITS: the same numbers and types on both sides, and one document fits one relay message", async () => {
  const relay = await pkg("_files.py");
  assert.equal(DOC_MAX_BYTES, 5 * 1024 * 1024);
  assert.match(relay, /^DOC_MAX_BYTES = 5 \* 1024 \* 1024/m);
  assert.ok(Math.ceil(DOC_MAX_BYTES / 3) * 4 + 65536 < 8 * 1024 * 1024);
  const table = relay.slice(relay.indexOf("DOC_SUFFIX = {"), relay.indexOf("}", relay.indexOf("DOC_SUFFIX = {")));
  const theirs = [...table.matchAll(/"(\.\w+)": "\w+"/g)].map((m) => m[1]).sort();
  assert.deepEqual(theirs, FILE_ACCEPT.split(",").filter((e) => !/png|jpe?g|webp/.test(e)).sort());
});

test("NOTHING IS RUN: files.js reads bytes only - no DOM, no storage, no network, no unpacking", async () => {
  const text = (await pkg("extension/files.js")).replace(/^\s*\/\/.*$/gm, "");
  for (const bad of ["chrome.", "document.", "fetch(", "eval(", "Function(", "innerHTML", "DecompressionStream", "DOMParser", "URL."]) assert.equal(text.includes(bad), false, bad);
  // the panel shows a sent document as text: its name and size
  const panel = await pkg("extension/panel.js");
  assert.ok(panel.includes('for (const f of m.docs || []) d.append(el("div", "doc", f.name + "（" + sizeText(f.size) + "）"));'));
});

test("Shift_JIS text, as Japanese Excel saves a CSV, is accepted; the page and script rules still hold", () => {
  const nihon = [0x93, 0xfa, 0x96, 0x7b]; // 日本
  assert.equal(checkFile("a.csv", Uint8Array.from([...nihon, ...utf8(",1\r\n")])).kind, "text");
  assert.equal(checkFile("a.txt", Uint8Array.from([...utf8("<html>"), ...nihon])).ok, false);
  assert.equal(checkFile("a.txt", Uint8Array.from([...utf8("#!/bin/sh "), ...nihon])).ok, false);
});
