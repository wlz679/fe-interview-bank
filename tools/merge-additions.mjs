#!/usr/bin/env node
/**
 * 把 题库/_增补/NN.md 的增补题合并进对应章节文件，并删除 _增补 目录。
 * 用法：node tools/merge-additions.mjs
 * 合并规则：章节尾部保留原样，追加 增补题目 + 署名行 + "---"。
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANK = join(ROOT, "题库");
const ADD = join(BANK, "_增补");

const TARGETS = ["01", "03", "05", "06", "07", "09", "10", "12"];

// 只剥掉增补文件最外层的 --- 分隔线，保留题与题之间的 ---
// （用全局 multiline 正则会把题目之间的分隔符一起吃掉，合并后格式就不一致了）
function stripOuterFences(text) {
  let t = text.trim();
  t = t.replace(/^(?:---\s*\n)+/, "");
  t = t.replace(/(?:\n---\s*)+$/, "");
  return t.trim();
}

if (!existsSync(ADD)) {
  console.log("没有 _增补 目录，无需合并");
  process.exit(0);
}

let merged = 0;
for (const nn of TARGETS) {
  const addPath = join(ADD, nn + ".md");
  if (!existsSync(addPath)) { console.log("跳过 " + nn + "（无增补文件）"); continue; }
  const chapterFile = readdirSync(BANK).find((f) => f.startsWith(nn + "-") && f.endsWith(".md"));
  if (!chapterFile) { console.error("找不到第 " + nn + " 章文件"); process.exit(1); }
  const chapterPath = join(BANK, chapterFile);

  const chapter = readFileSync(chapterPath, "utf8").replace(/\r\n/g, "\n").replace(/\s+$/, "");
  const addition = stripOuterFences(readFileSync(addPath, "utf8").replace(/\r\n/g, "\n"));

  // chapter 结尾已是 "---"，直接续接；增补内部的分隔符原样保留
  const out = chapter + "\n\n" + addition + "\n\n---\n\n";
  writeFileSync(chapterPath, out, "utf8");
  merged++;
  console.log("已合并 " + nn + " -> " + chapterFile + "（" + out.length + " 字符）");
}

rmSync(ADD, { recursive: true, force: true });
console.log("\n合并完成，共 " + merged + " 章；_增补 目录已清理");
