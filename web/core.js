/* 高级前端面试题库 · 纯逻辑（零 DOM）
   同一份源码：浏览器里挂全局 MCB_CORE（由 tools/build-web.mjs 内联），
   Node 里 module.exports（供 tools/test-core.mjs 使用）。
   状态形状：{ chapter, view, pos, qid, cursor, revealed } */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.MCB_CORE = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------- 查找 ---------- */
  function chapterIndex(data, id) {
    for (var i = 0; i < data.chapters.length; i++) if (data.chapters[i].id === id) return i;
    return -1;
  }
  function indexOfId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return i;
    return -1;
  }
  function chapterName(data, id) {
    var i = chapterIndex(data, id);
    return i === -1 ? "" : data.chapters[i].name;
  }

  /* ---------- 状态 ---------- */
  function initial() {
    return { chapter: "all", view: "toc", pos: 0, qid: null, cursor: null, revealed: true };
  }

  /* 当前章节（或全部）的题目，保持题库原序 */
  function listOf(state, data) {
    if (state.chapter === "all") return data.questions;
    return data.questions.filter(function (q) { return q.chapter === state.chapter; });
  }

  /* 下一章的题目列表（仅单章视图；下一章不存在或为空则返回 []） */
  function nextChapterList(state, data) {
    if (state.chapter === "all") return [];
    var i = chapterIndex(data, state.chapter) + 1;
    if (i >= data.chapters.length) return [];
    var nid = data.chapters[i].id;
    return data.questions.filter(function (q) { return q.chapter === nid; });
  }
  function hasNextChapter(state, data) {
    return nextChapterList(state, data).length > 0;
  }

  /* 正文页「上一题 / 下一题」按钮的状态 */
  function navState(state, data) {
    if (state.view !== "q") return { prevEnabled: false, nextEnabled: false, nextLabel: "下一题 →" };
    var list = listOf(state, data);
    var atEnd = state.pos >= list.length - 1;
    var nextCh = hasNextChapter(state, data);
    return {
      prevEnabled: state.pos > 0,
      nextEnabled: !atEnd || nextCh,
      nextLabel: atEnd && nextCh ? "下一章 →" : "下一题 →"
    };
  }

  function openAt(s, list, i) {
    s.view = "q";
    s.pos = i;
    s.qid = list[i].id;
    s.cursor = list[i].id;
    return s;
  }

  function enter(s, list) {
    if (!list.length) return s;
    var i = indexOfId(list, s.cursor);
    return openAt(s, list, i === -1 ? 0 : i);
  }

  function stepQ(s, d, data, list) {
    var n = s.pos + d;
    if (n >= 0 && n < list.length) return openAt(s, list, n);
    if (d > 0) {
      var nl = nextChapterList(s, data); /* 下一章为空：原地不动，不切章 */
      if (nl.length) {
        s.chapter = nl[0].chapter;
        return openAt(s, nl, 0);
      }
    }
    return s;
  }

  /* 纯函数：不修改传入的 state */
  function reduce(state, action, data) {
    var s = {};
    for (var k in state) s[k] = state[k];
    var list = listOf(s, data);
    switch (action.t) {
      case "chapter":
        s.chapter = (action.id === "all" || chapterIndex(data, action.id) >= 0) ? action.id : "all";
        s.view = "toc";
        s.pos = 0;
        s.cursor = indexOfId(listOf(s, data), s.qid) === -1 ? null : s.qid;
        return s;
      case "open": {
        var oi = indexOfId(list, action.id);
        return oi === -1 ? s : openAt(s, list, oi);
      }
      case "toc":
        if (s.view === "q") { s.view = "toc"; s.cursor = s.qid; }
        return s;
      case "step":
        if (s.view === "toc") return action.d > 0 ? enter(s, list) : s;
        return stepQ(s, action.d, data, list);
      case "cursor": {
        if (s.view !== "toc" || !list.length) return s;
        var ci = indexOfId(list, s.cursor);
        if (action.d > 0) ci = ci === -1 ? 0 : Math.min(ci + 1, list.length - 1);
        else ci = ci === -1 ? list.length - 1 : Math.max(ci - 1, 0);
        s.cursor = list[ci].id;
        return s;
      }
      case "enter":
        return s.view === "toc" ? enter(s, list) : s;
      case "reveal":
        if (s.view === "q") s.revealed = !s.revealed;
        return s;
    }
    return s;
  }

  /* 目录分组：全部章节时按章分节，单章时只有一组 */
  function tocOf(state, data) {
    var groups = [];
    var byCh = {};
    listOf(state, data).forEach(function (q) {
      if (!byCh[q.chapter]) {
        byCh[q.chapter] = { chapter: q.chapter, name: chapterName(data, q.chapter), items: [] };
        groups.push(byCh[q.chapter]);
      }
      byCh[q.chapter].items.push(q);
    });
    return groups;
  }

  /* ---------- 持久化 ---------- */
  function persist(state) {
    return { chapter: state.chapter, view: state.view, qid: state.qid };
  }

  /* 把存下来的记录落到合法状态：非法字段回退，qid 不在当前列表则回目录 */
  function normalize(saved, data) {
    var s = initial();
    if (saved && typeof saved === "object") {
      if (saved.chapter === "all" || chapterIndex(data, saved.chapter) >= 0) s.chapter = saved.chapter;
      if (saved.view === "q" || saved.view === "toc") s.view = saved.view;
      if (typeof saved.qid === "string") s.qid = saved.qid;
    }
    var list = listOf(s, data);
    if (!list.length) { s.view = "toc"; s.pos = 0; s.cursor = null; return s; }
    var i = indexOfId(list, s.qid);
    if (s.view === "q") {
      if (i === -1) { s.view = "toc"; s.pos = 0; } else s.pos = i;
    }
    if (s.view === "toc") s.cursor = i === -1 ? null : s.qid;
    return s;
  }

  function brandText(data) {
    return String(data.builtAt || "").slice(0, 4) + " / " + data.total;
  }

  /* ---------- 目录页 HTML（字符串，不碰 DOM） ---------- */
  function tocHtml(state, data) {
    var groups = tocOf(state, data);
    if (!groups.length) {
      return '<div class="empty"><h3>本章暂无题目</h3><p>点左栏「全部章节」或换一章试试。</p></div>';
    }
    var single = state.chapter !== "all";
    var html = [];
    html.push('<div class="crumb">' + esc(single ? "第 " + state.chapter + " 章 · 目录" : "全部章节 · 目录") + '</div>');
    if (single) {
      var c = data.chapters[chapterIndex(data, state.chapter)];
      html.push('<h1 class="qtext toc-title">' + esc(c.name) + '</h1>');
      if (c.intro) html.push('<p class="toc-intro">' + esc(c.intro) + '</p>');
      html.push('<p class="toc-meta">' + groups[0].items.length + ' 题</p>');
    } else {
      html.push('<h1 class="qtext toc-title">全部章节</h1>');
      html.push('<p class="toc-meta">' + listOf(state, data).length + ' 题 · ' + groups.length + ' 章</p>');
    }
    groups.forEach(function (g) {
      html.push('<section class="toc-sec">');
      if (!single) {
        html.push('<h2 class="toc-h"><span class="no">' + esc(g.chapter) + '</span><span class="nm">' + esc(g.name) + '</span><span class="cnt">' + g.items.length + '</span></h2>');
      }
      html.push('<ol class="toc">');
      g.items.forEach(function (q) {
        var cur = q.id === state.cursor;
        html.push('<li><button type="button" class="toc-row' + (cur ? " is-cur" : "") + '" data-id="' + esc(q.id) + '"' +
          (cur ? ' aria-current="true"' : "") + '><span class="no">' + esc(q.id) + '</span><span class="tt">' + esc(q.title) + '</span></button></li>');
      });
      html.push('</ol></section>');
    });
    return html.join("");
  }

  /* ---------- 追问列表 HTML（字符串，不碰 DOM） ----------
     probes: [{ q, a }]；a 为空表示这条追问暂无要点（内容补齐前的旧数据）。
     q / a 是 build-web 已渲染好的 HTML 片段（行内代码等已转成 <code>），这里不再二次转义。 */
  function probeHtml(probes) {
    if (!probes || !probes.length) return "";
    var items = probes.map(function (p, i) {
      var question = typeof p === "string" ? p : p.q;
      var answer = typeof p === "string" ? "" : (p.a || "");
      var delay = 60 + i * 70;
      if (!answer) {
        return '<li class="probe-item" style="animation-delay:' + delay + 'ms">' + question + "</li>";
      }
      return '<li class="probe-item has-a" style="animation-delay:' + delay + 'ms">' +
        '<button type="button" class="probe-q" aria-expanded="false">' + question +
        '<span class="probe-toggle">看回答</span></button>' +
        '<div class="probe-a" hidden>' + answer + "</div></li>";
    });
    return '<ol class="probe-list">' + items.join("") + "</ol>";
  }

  return {
    initial: initial, listOf: listOf, tocOf: tocOf, hasNextChapter: hasNextChapter, navState: navState,
    reduce: reduce, persist: persist, normalize: normalize, brandText: brandText, tocHtml: tocHtml,
    probeHtml: probeHtml, chapterName: chapterName, esc: esc
  };
});
