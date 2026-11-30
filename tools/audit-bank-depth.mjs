#!/usr/bin/env node
/**
 * 题库深度体检（可复算）
 * 用法（仓库根）：node tools/audit-bank-depth.mjs
 * 输出：
 *   1. 每章题量 / 正文中文均字 / 含代码总长 / 代码块 / 追问数
 *   2. 越界题清单（正文中文 < MIN_CN，含代码总长 < MIN_TOTAL）
 *   3. 主题覆盖表（常考主题命中题数）
 * 存在越界题时退出码 1。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANK = join(ROOT, "题库");
const MIN_CN = 450;      // 与 tools/verify-bank.mjs 保持一致
const MIN_TOTAL = 600;   // 正文 + 代码块的总字符下限（约为全库总长中位数的一半，用于拦住明显偏薄的尾部）

const files = readdirSync(BANK).filter((f) => f.endsWith(".md")).sort();
const chapters = [];
for (const f of files) {
  const raw = readFileSync(join(BANK, f), "utf8");
  const blocks = [];
  let cur = null;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^###\s+(Q\d{2}-\d{3})\.\s*(.*)$/);
    if (m) { if (cur) blocks.push(cur); cur = { id: m[1], title: m[2], lines: [line] }; }
    else if (cur) cur.lines.push(line);
  }
  if (cur) blocks.push(cur);
  const intro = (raw.match(/^>\s*本章共\s*(\d+)\s*题/m) || [])[1];
  chapters.push({ file: f, blocks, intro: intro === undefined ? null : Number(intro) });
}

let total = 0;
const violations = [];
const rows = [];
for (const ch of chapters) {
  let cnSum = 0, totalSum = 0, codeSum = 0, probeSum = 0, ansSum = 0, noProbe = 0;
  for (const b of ch.blocks) {
    const body = b.lines.join("\n");
    const ans = body.split("**参考答案**")[1]?.split("**面试官追问**")[0] ?? "";
    const codeBlocks = ans.match(/```[\s\S]*?```/g) || [];
    const codeChars = codeBlocks.reduce((s, c) => s + c.length, 0);
    const cn = (ans.replace(/```[\s\S]*?```/g, "").match(/[\u4e00-\u9fa5]/g) || []).length;
    const totalLen = cn + codeChars;
    /* 追问计数只数顶层 bullet；缩进 bullet 是该追问的要点，单独统计 */
    let probe = 0, probeAns = 0;
    for (const line of (body.split("**面试官追问**")[1] ?? "").split("\n")) {
      if (/^[-*]\s+\S/.test(line)) probe++;
      else if (/^\s{2,}[-*]\s+\S/.test(line)) probeAns++;
    }
    cnSum += cn; totalSum += totalLen; codeSum += codeBlocks.length; probeSum += probe; ansSum += probeAns;
    if (probe === 0) noProbe++;
    const why = [];
    if (cn < MIN_CN) why.push("正文 " + cn + "字 < " + MIN_CN);
    if (totalLen < MIN_TOTAL) why.push("总长 " + totalLen + " < " + MIN_TOTAL);
    if (why.length) violations.push({ id: b.id, file: ch.file, why: why.join("，") });
  }
  total += ch.blocks.length;
  rows.push({
    file: ch.file.replace(".md", ""), n: ch.blocks.length,
    cnAvg: Math.round(cnSum / ch.blocks.length), totalAvg: Math.round(totalSum / ch.blocks.length),
    code: codeSum, probeAvg: +(probeSum / ch.blocks.length).toFixed(1), noProbe,
    probeSum, ansSum,
    intro: ch.intro,
  });
}

console.log("== 每章体检 ==");
for (const r of rows) {
  const introMark = r.intro === null ? "章首无题数" : (r.intro === r.n ? "章首" + r.intro : "章首" + r.intro + "≠实际" + r.n);
  console.log([r.file, "题" + r.n, "均字" + r.cnAvg, "总均" + r.totalAvg, "代码" + r.code, "追问均" + r.probeAvg, "无追问" + r.noProbe, "要点" + r.ansSum + "/" + r.probeSum, introMark].join(" | "));
}
console.log("\n题库合计：" + total + " 题 / " + chapters.length + " 章");
const probeAll = rows.reduce((s, r) => s + r.probeSum, 0);
const ansAll = rows.reduce((s, r) => s + r.ansSum, 0);
console.log("追问要点覆盖：" + ansAll + "/" + probeAll + "（" + (probeAll ? Math.round((ansAll / probeAll) * 100) : 0) + "%）");
const cnAll = rows.reduce((s, r) => s + r.cnAvg * r.n, 0) / total;
console.log("正文中文均字 " + Math.round(cnAll) + "（下限 " + MIN_CN + "，总长下限 " + MIN_TOTAL + "）");

console.log("\n== 越界题（" + violations.length + "）==");
if (!violations.length) console.log("无");
for (const v of violations) console.log("  " + v.id + " [" + v.file.replace(".md", "") + "] " + v.why);

const GROUPS = {
  "面试软技能": ["自我介绍", "项目介绍", "项目经历", "STAR", "行为面试", "反问", "薪资", "晋升", "绩效", "影响力", "简历", "沟通", "冲突", "推动", "向上管理"],
  "接口协议": ["GraphQL", "gRPC", "protobuf", "REST", "OpenAPI", "WebSocket", "SSE", "轮询"],
  "质量门禁": ["单元测试", "测试覆盖率", "覆盖率", "端到端", "E2E", "集成测试", "快照测试", "视觉回归", "门禁"],
  "可观测性": ["错误监控", "错误平台", "异常监控", "前端监控", "APM", "告警", "崩溃率", "埋点", "追踪"],
  "性能度量": ["Core Web Vitals", "LCP", "INP", "CLS", "TTFB", "长任务", "内存泄漏", "火焰图", "性能预算"],
  "工程链路": ["Vite", "Rolldown", "Oxc", "Turbopack", "pnpm", "monorepo", "Nx", "Turborepo", "changeset", "Docker", "K8s", "Next.js", "Nuxt"],
  "安全": ["CSP", "XSS", "CSRF", "CORS", "OAuth", "JWT", "同源", "沙箱", "密钥", "加密"],
};
const bodies = chapters.flatMap((ch) => ch.blocks.map((b) => b.lines.join("\n")));
console.log("\n== 主题覆盖（命中题数 / " + total + "）==");
for (const [g, list] of Object.entries(GROUPS)) {
  console.log(g + "：" + list.map((k) => k + ":" + bodies.filter((b) => b.includes(k)).length).join("  "));
}

if (violations.length) {
  console.log("\nFAIL 越界题 " + violations.length + " 道（阈值：正文 ≥" + MIN_CN + " 字，总长 ≥" + MIN_TOTAL + "）");
  process.exit(1);
}
console.log("\nOK 深度门禁通过");
