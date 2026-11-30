#!/usr/bin/env node
/**
 * 合并 12 个分章文件为单文件版：前端面试题库-全.md
 * 用法：node tools/merge-bank.mjs
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANK = join(ROOT, "题库");
const OUT = join(ROOT, "前端面试题库-全.md");

const files = readdirSync(BANK).filter((f) => f.endsWith(".md")).sort();

let toc = "";
let body = "";
let total = 0;
for (const f of files) {
  const content = readFileSync(join(BANK, f), "utf8").replace(/\r\n/g, "\n").trim();
  const title = (content.match(/^#\s+(.+)$/m) || [, f])[1];
  const n = (content.match(/^###\s+Q\d{2}-\d{3}\.\s/gm) || []).length;
  total += n;
  toc += `  - [${title}](#${title.replace(/\s+/g, "-")}) —— ${f}（${n} 题）\n`;
  body += `\n\n---\n\n${content}\n`;
}

const head = `# 高级前端面试题库（2026）

面向阿里 / 京东 / 百度 / 腾讯的高级前端岗位。共 **${total} 题**，${files.length} 章。
事实基线为 2026-11 核实状态（React 19.2 / Vue 3.5 稳定 + 3.6 rc / Vite 8 / TypeScript 6 beta / Node 26 / Next.js 16）。

## 目录

${toc}
## 用法建议

- 每题先出声答 3 分钟，再翻答案；答不出来的标记为「红题」。
- 第二轮只刷红题 + 每章最后 1~2 道综合设计题。
- 详细刷题路径与公司侧重速查见仓库根目录 README.md。
`;

writeFileSync(OUT, head + body, "utf8");
console.log(`已合并 ${files.length} 章，共 ${total} 题 -> ${OUT}`);
