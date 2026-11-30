#!/usr/bin/env node
/** 追问解析单测（tools/build-web.mjs 用的那个解析器）
 * 用法（仓库根）：node --test tools/test-build-web.mjs
 *
 * 为什么单独测：追问的 {q, a} 数据模型是「顶层 bullet = 追问原句、缩进 bullet = 要点」，
 * 这条契约一旦被改坏，计数类门禁发现不了（条数照样对得上），只会渲染出错位的内容。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseProbes } from "./lib/parse-probes.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TICK = String.fromCharCode(96);
const codeify = (s) => s.replace(new RegExp(TICK + "([^" + TICK + "]+)" + TICK, "g"), "<code>$1</code>");

test("1 顶层 bullet 是追问、缩进 bullet 是该追问的要点，一一对应", () => {
  const md = ["- 追问一？", "  - 要点：答案一。", "- 追问二？", "  - 要点：答案二。"].join("\n");
  const p = parseProbes(md, (s) => s);
  assert.equal(p.length, 2);
  assert.deepEqual(p[0], { q: "追问一？", a: "答案一。" });
  assert.deepEqual(p[1], { q: "追问二？", a: "答案二。" });
});

test("2 「要点：」前缀被剥掉；追问原句一个字都不改", () => {
  const p = parseProbes("- 追问原句，标点也保留？\n  - 要点：这里是要点。", (s) => s);
  assert.equal(p[0].q, "追问原句，标点也保留？");
  assert.equal(p[0].a, "这里是要点。");
});

test("3 旧格式（没有要点）解析成空串，网页仍能渲染", () => {
  const p = parseProbes("- 只有问题？\n- 第二个问题？", (s) => s);
  assert.equal(p.length, 2);
  assert.equal(p[0].a, "");
  assert.equal(p[1].a, "");
});

test("4 渲染函数作用在追问与要点上（行内代码变 code 标签）", () => {
  const md = "- 用 " + TICK + "next()" + TICK + " 吗？\n  - 要点：用 " + TICK + "Promise.all" + TICK + "。";
  const p = parseProbes(md, codeify);
  assert.equal(p[0].q, "用 <code>next()</code> 吗？");
  assert.equal(p[0].a, "用 <code>Promise.all</code>。");
});

test("5 多余的缩进 bullet 不会顶掉已有要点", () => {
  const p = parseProbes("- 问题？\n  - 要点：答案。\n  - 多余的一行", (s) => s);
  assert.equal(p.length, 1);
  assert.equal(p[0].a, "答案。");
});

test("7 两种前缀都能剥掉；没有前缀时原文保留", () => {
  const a = parseProbes("- 问题？\n  - 回答：答案。", (s) => s);
  assert.equal(a[0].a, "答案。");
  const b = parseProbes("- 问题？\n  - 要点：旧格式。", (s) => s);
  assert.equal(b[0].a, "旧格式。");
  const c = parseProbes("- 问题？\n  - 没有前缀的正文。", (s) => s);
  assert.equal(c[0].a, "没有前缀的正文。");
});

test("6 真实题库：每条追问都解析出非空回答（不写死条数，条数由 verify-bank 守）", () => {
  const dir = join(ROOT, "题库");
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  let probes = 0, withAnswer = 0;
  for (const f of files) {
    const raw = readFileSync(join(dir, f), "utf8");
    for (const block of raw.split(/^###\s+Q\d{2}-\d{3}\.\s*/m).slice(1)) {
      const pIdx = block.indexOf("**面试官追问**");
      if (pIdx < 0) continue;
      for (const p of parseProbes(block.slice(pIdx + "**面试官追问**".length), (s) => s)) {
        probes++;
        if (p.a) withAnswer++;
      }
    }
  }
  assert.ok(probes > 0, "题库里应该解析出追问");
  assert.equal(withAnswer, probes, "每条追问都应解析出非空要点");
});
