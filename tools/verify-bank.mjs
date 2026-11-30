#!/usr/bin/env node
/**
 * 面试题库验收脚本（可复算）
 * 用法：node tools/verify-bank.mjs            # 在仓库根目录执行
 * 校验项：
 *   1. 每章题数与题号连续性
 *   2. 每题三段结构齐全：考察点 / 参考答案 / 面试官追问
 *   3. 每题答案正文（剔除代码块）中文字符数 >= 450，且正文 + 代码块总长 >= 600
 *   4. 占位符扫描（TBD/TODO/待补充/同上/略/XXX/待定 等）
 *      「同上」按「后接终止符」判定，兼顾「结论同上：」与「连同上下文」两类写法
 *   5. 空代码块 / 未闭合围栏 / BOM
 *   6. 事实基线外版本号扫描（React 20 等编造版本）
 *   7. 全库总题数
 *   8. 追问要点契约：条数一一对应、中文 40~90 字（与内容规格一致）
 *
 * 可选环境变量：MCB_BANK_DIR=<题库目录>（默认仓库内 题库/），供 tools/test-gates.mjs 的
 * 变异台子指向临时副本；指定后跳过「合并版题数」这一项（合并版属于仓库，不属于副本）。
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANK_DIR = process.env.MCB_BANK_DIR ? resolve(process.env.MCB_BANK_DIR) : join(ROOT, "题库");

const EXPECT = {
  "01-JavaScript语言核心.md": 28,
  "02-TypeScript类型系统.md": 20,
  "03-浏览器原理与Web平台.md": 25,
  "04-性能优化与可观测性.md": 24,
  "05-构建与工程化.md": 28,
  "06-React深入.md": 29,
  "07-Vue深入.md": 27,
  "08-前端架构设计.md": 20,
  "09-Node-BFF与服务端协作.md": 25,
  "10-跨端与桌面端.md": 19,
  "11-AI应用前端工程.md": 28,
  "12-协作-故障-面试实战.md": 33,
  "13-CSS与样式工程.md": 22,
  "14-网络协议与HTTP.md": 20,
  "15-算法与数据结构.md": 20,
  "16-设计模式与面向对象.md": 12,
  "17-Git与研发协作.md": 12,
};

/* 「同上」占位符的判定：只看**后接**是不是终止符（行尾 / 标点 / 括号 / 冒号），
   前接什么都行。
   为什么不用「前后都要标点」：那会漏掉「结论同上：」这类写法（前一字是汉字「论」），
   2026-11-30 第二轮独立复核实测踩到过——补前置字符集对它完全无效。
   为什么后接终止符就够：正常词组里「同上」后面跟的是汉字（「连同上下文」「共同上报」
   「同上表」「把同上代码」），不会被误伤。
   终止符含全角/半角的问号与叹号，「同上？」「结论同上！」这类问句式占位同样拦得住。 */
const PLACEHOLDER = /(TBD|TODO|FIXME|XXX|待补充|待完善|同上(?=$|[\s。；;、,，)）】\]"'（(【:：？！?!])|\(略\)|（略）|待定|\.\.\.\s*$)/gm;
const BANNED_FACTS = [
  /React\s*20/, /React\s*21/,
  /Vue\s*3\.6\s*已(经)?(全量)?稳定/,
  /Angular\s*17/,
];

const MIN_ANSWER_CHARS = 450;  // 答案正文（剔除代码块）的中文字符下限
const MIN_TOTAL = 600;        // 正文 + 代码块的总字符下限（约为全库总长中位数的一半）
/* 追问回答的字数按前缀分档：试点期「回答：」与「要点：」并存（扩写前是 40~90 字的要点档），
   全量扩写完成后「要点」档归零，届时把该档标记为废弃即可，不必再改门禁逻辑。 */
const PROBE_BANDS = {
  "回答": { min: 180, max: 220 },
  "要点": { min: 40, max: 90 },
};
let total = 0;
let problems = [];
const bandCount = {};   // 追问回答前缀分布：「回答」=180~220 字档，「要点」=40~90 字档

for (const [file, expectN] of Object.entries(EXPECT)) {
  const p = join(BANK_DIR, file);
  if (!existsSync(p)) { problems.push(`[缺失] ${file}`); continue; }
  const raw = readFileSync(p, "utf8");
  if (raw.charCodeAt(0) === 0xfeff) problems.push(`[BOM] ${file}`);
  const lines = raw.split(/\r?\n/);

  const blocks = [];
  let cur = null;
  for (const line of lines) {
    const m = line.match(/^###\s+(Q\d{2}-\d{3})\.\s*(.*)$/);
    if (m) { if (cur) blocks.push(cur); cur = { id: m[1], title: m[2], lines: [line] }; }
    else if (cur) cur.lines.push(line);
  }
  if (cur) blocks.push(cur);

  if (blocks.length !== expectN) problems.push(`[题数] ${file}: 实际 ${blocks.length}，期望 ${expectN}`);
  const intro = raw.match(/^>\s*本章共\s*(\d+)\s*题/m);
  if (!intro) problems.push(`[章首题数] ${file}: 缺少章首「本章共 N 题」说明，无法核对题数`);
  else if (Number(intro[1]) !== blocks.length) problems.push(`[章首题数] ${file}: 章首写 ${intro[1]}，实际 ${blocks.length}`);
  total += blocks.length;

  const prefix = file.slice(0, 2);
  blocks.forEach((b, i) => {
    const want = `Q${prefix}-${String(i + 1).padStart(3, "0")}`;
    if (b.id !== want) problems.push(`[题号] ${file}: 第 ${i + 1} 个题号为 ${b.id}，期望 ${want}`);
    const body = b.lines.join("\n");
    for (const seg of ["**考察点**", "**参考答案**", "**面试官追问**"]) {
      if (!body.includes(seg)) problems.push(`[结构] ${b.id} 缺少 ${seg}`);
    }
    const answer = body.split("**参考答案**")[1]?.split("**面试官追问**")[0] ?? "";
    const noCode = answer.replace(/\`\`\`[\s\S]*?\`\`\`/g, "");
    const cn = (noCode.match(/[\u4e00-\u9fa5]/g) || []).length;
    if (cn < MIN_ANSWER_CHARS) problems.push(`[字数] ${b.id} 答案中文字符 ${cn} < ${MIN_ANSWER_CHARS}`);
    const totalLen = cn + (answer.match(/```[\s\S]*?```/g) || []).reduce((s, c) => s + c.length, 0);
    if (totalLen < MIN_TOTAL) problems.push(`[总长] ${b.id} 正文+代码 ${totalLen} < ${MIN_TOTAL}`);
    const ph = body.match(PLACEHOLDER);
    if (ph) problems.push(`[占位符] ${b.id} 命中 ${[...new Set(ph)].slice(0, 3).join(",")}`);
    for (const re of BANNED_FACTS) {
      if (re.test(body)) problems.push(`[事实] ${b.id} 命中禁用表述 ${re}`);
    }
    if (/^\`\`\`[^\n]*\n(?:[ \t]*\n)*[ \t]*\`\`\`[ \t]*$/m.test(body)) problems.push(`[空代码块] ${b.id}`);

    /* 追问要点：顶层 bullet 是追问，缩进 bullet 是该追问的要点，必须一一对应且非空 */
    const probeLines = (body.split("**面试官追问**")[1] ?? "").split("\n");
    let probeN = 0, ansN = 0, ansShort = 0, ansLong = 0, ansBadPrefix = 0;
    for (const line of probeLines) {
      if (/^[-*]\s+\S/.test(line)) { probeN++; continue; }
      const sub = line.match(/^\s{2,}[-*]\s+(.+)$/);
      if (!sub) continue;
      ansN++;
      /* 前缀是格式标记，不算正文字数；前缀缺失或非法要报错 */
      const m = sub[1].match(/^(回答|要点)[:：]\s*([\s\S]*)$/);
      if (!m) { ansBadPrefix++; continue; }
      const band = PROBE_BANDS[m[1]];
      bandCount[m[1]] = (bandCount[m[1]] || 0) + 1;
      const cn = (m[2].match(/[\u4e00-\u9fa5]/g) || []).length;
      if (cn < band.min) ansShort++;
      if (cn > band.max) ansLong++;
    }
    if (probeN !== ansN) problems.push(`[追问要点] ${b.id} 追问 ${probeN} 条、回答 ${ansN} 条，必须一一对应`);
    if (ansBadPrefix) problems.push(`[追问要点] ${b.id} 有 ${ansBadPrefix} 条回答缺少「回答：」或「要点：」前缀`);
    if (ansShort) problems.push(`[追问要点] ${b.id} 有 ${ansShort} 条回答字数低于所属档位下限`);
    if (ansLong) problems.push(`[追问要点] ${b.id} 有 ${ansLong} 条回答字数高于所属档位上限`);
  });

  const fences = (raw.match(/\`\`\`/g) || []).length;
  if (fences % 2 !== 0) problems.push(`[围栏] ${file} 代码围栏数 ${fences} 为奇数，未闭合`);
  lines.forEach((line, li) => {
    const t = line.trim();
    if (!t.includes("```")) return;
    if (!/^```[a-zA-Z0-9]*$/.test(t)) problems.push("[围栏] " + file + ":" + (li + 1) + " 代码围栏必须独占一行（只能是三个反引号，或三个反引号加语言标记），否则渲染器会吞掉行尾正文");
  });
}

const merged = join(ROOT, "前端面试题库-全.md");
if (process.env.MCB_BANK_DIR) {
  console.log("（MCB_BANK_DIR 已指定，跳过合并版题数核对）");
} else if (existsSync(merged)) {
  const raw = readFileSync(merged, "utf8");
  const n = (raw.match(/^###\s+Q\d{2}-\d{3}\.\s/gm) || []).length;
  if (n !== total) problems.push(`[合并版] 合并版题数 ${n} 与分章合计 ${total} 不一致`);
}

console.log(`题库文件：${Object.keys(EXPECT).length} 个`);
console.log(`题目总数：${total}`);
console.log(`追问回答前缀分布：${Object.entries(bandCount).map(([k, v]) => k + "=" + v).join(" ") || "（无）"}`);
if (problems.length) {
  console.log(`\n发现问题 ${problems.length} 条：`);
  problems.slice(0, 80).forEach((x) => console.log("  - " + x));
  if (problems.length > 80) console.log(`  ... 其余 ${problems.length - 80} 条省略`);
  process.exit(1);
} else {
  console.log("\n全部校验通过 ✅");
}
