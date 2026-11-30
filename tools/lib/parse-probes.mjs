/**
 * 追问解析：顶层 bullet = 追问原句；缩进 bullet = 该追问的回答（一—对应）。
 * 单独成模块，是为了能被 tools/test-build-web.mjs 直接断言——
 * build-web.mjs 本身是「一跑就写产物」的脚本，不便被单测导入。
 *
 * render 是渲染函数（build-web 传 inline，把行内代码转成 <code>）；
 * 单测传恒等函数，断言解析本身的行为。
 */
export function parseProbes(probeMd, render) {
  const r = typeof render === "function" ? render : (s) => s;
  const probes = [];
  for (const line of String(probeMd).split("\n")) {
    const top = line.match(/^[-*]\s+(.+)$/);
    const sub = line.match(/^\s{2,}[-*]\s+(.+)$/);
    if (top) {
      probes.push({ q: r(top[1].trim()), a: "" });
    } else if (sub && probes.length && !probes[probes.length - 1].a) {
      probes[probes.length - 1].a = r(sub[1].trim().replace(/^(回答|要点)[:：]\s*/, ""));
    }
  }
  return probes;
}
