# 第 undefined 章 CSS 与样式工程 · 选题清单

> 本章共 22 题，题号 Q13-001 ~ Qundefined-022。
> 以对方 css/ 目录 20 题的覆盖度为底座，现代化纠偏后重写，再补 2026 值得问的新特性。
> 格式与规则见 `docs/superpowers/specs/_expansion-contract.md`（它是 `_writer-brief.md` 的增量）。

## 题目清单（必须全部覆盖，顺序可微调）

1. CSS 动画有哪些实现方式？transition、transform、animation 各自适用什么场景？
2. 什么是 BFC（块级格式化上下文）？哪些属性会创建 BFC？它能解决什么问题、不能解决什么？
3. 标准盒模型与 IE 盒模型的区别？box-sizing 该怎么设才对？
4. 元素水平垂直居中有哪些方法？元素不定宽高时怎么办？
5. 两栏布局怎么实现？三栏布局中间自适应怎么做？有哪些方案、各自代价？
6. CSS 这几年新增了哪些值得用的能力？@layer、:has()、容器查询、逻辑属性、CSS 嵌套各自解决什么问题？
7. 提升 CSS 性能有哪些手段？哪些是负收益？
8. 设备像素、CSS 像素、设备独立像素、DPR、PPI 有什么区别？
9. em、px、rem、vh、vw、ch、ex 各是什么？该怎么选？
10. Flexbox 的核心机制是什么？哪些属性最容易被误用？
11. Grid 网格布局的定位方式有哪些？什么时候该用 Grid 而不是 Flex？
12. CSS 中有哪些方式可以隐藏元素？display:none、visibility:hidden、opacity:0、clip-path 的区别与可访问性影响？
13. 回流（reflow）与重绘（repaint）分别由什么触发？contain 与 content-visibility 能做什么？
14. 如何让 Chrome 支持小于 12px 的文字？各方案代价是什么？
15. 响应式设计的原理是什么？媒体查询、容器查询、弹性单位该怎么选？
16. CSS 预处理器与 CSS 原生嵌套有什么区别？变量、函数、mixin 的取舍？
17. CSS 选择器有哪些？优先级怎么算？哪些属性可以继承？
18. 单行/多行文本溢出省略怎么实现？ellipsis 在哪些场景会失效？
19. 用 CSS 画三角形的原理是什么？还有哪些纯 CSS 图形技巧？
20. 如何实现视差滚动效果？CSS 方案与 JS 方案的取舍？
21. CSS 作用域隔离怎么做？Shadow DOM 的代价是什么？
22. 滚动驱动动画（scroll-driven animation）能做什么？适合什么场景？