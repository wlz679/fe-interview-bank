# 第 07 章 Vue 深入

> 本章共 27 题，覆盖：Vue 3.5 稳定能力与 3.6 rc 的 Vapor Mode（opt-in、编译期直写 DOM、不建 VNode 不做树 diff）、alien-signals 重构后的 @vue/reactivity、Proxy 响应式与依赖收集触发、ref/reactive/computed/watch/watchEffect 的差异与 flush 时机、effectScope 与组件卸载时的副作用清理、模板编译（静态提升、block tree、patch flag）、Patch 算法与 diff 策略、组件通信（props/emit/v-model/slot）与作用域插槽、provide/inject 的适用边界、Pinia 状态设计与持久化、组合式函数与自定义指令的抽象边界、Vue Router 与 SSR/CSR、hydration 与不匹配处理、Nuxt 的数据获取与渲染模式、Teleport/Suspense/Transition、Vue 与 React 的选型及编译期优化路线的取舍、测试与性能度量。建议投入 8 小时。

---

### Q07-001. Vue 3.5 稳定版和 3.6 rc 在架构上有什么差别？Vapor Mode 现在到什么阶段，能不能上生产？

**考察点**：Vue 3.5 稳定线，3.6 rc 版本，Vapor Mode 定位，opt-in 未稳定，Nuxt 4.6 支持

**参考答案**

先给结论：截至 2026 年 9 月，Vue 的稳定线是 3.5.x（当月为 3.5.43），3.6 仍处于 rc 阶段（3.6.0-rc.10，2026-09-30）。所以"Vapor 已经是 Vue 3 的默认渲染方式"这句话在今天是错的。Vapor Mode 是 3.6 的招牌能力，但它是一个可选启用、尚未稳定的功能。

3.5 是稳定能力线，这一代主要在响应式工程化和开发者体验上打磨：`useTemplateRef`、`useId`、`onWatcherCleanup`、响应式 props 解构的稳定化、`defineExpose` 的类型推断改进等。基线里可以确定的是 3.6 的两个招牌：一是 Vapor Mode，二是把 `@vue/reactivity` 基于 alien-signals 重构。

Vapor Mode 的定位：默认情况下 3.6 仍然走 VDOM 路径。要用 Vapor，需要在 SFC 里显式写 `<script setup vapor>` 或 `<template vapor>`，也就是说 opt-in 是写在文件粒度上的，而不是一个全局开关。

它改变了什么：把"运行时维护虚拟树、再 diff、再 patch"换成"编译期把模板分析成一段直接操作 DOM 的代码"，运行时不再创建 VNode，也不再对树做 diff。收益路径是消掉中间表示和 diff 开销；代价是失去一套运行时动态能力——运行时才决定渲染什么结构、怎么重排的逻辑，得换别的写法来表达。

3.6 的另一个变化是把 `@vue/reactivity` 换成基于 alien-signals 的实现。alien-signals 是一套面向细粒度响应式的信号实现思路，特点是按需订阅加紧凑的标记结构，把依赖追踪做得更精确，目标是减少过度触发。Vue 把核心重写换过去，但 ref/reactive/computed/watch 的公开 API 保持不变，迁移成本基本为零。这是典型的"内部实现换代、外部契约不变"。

能不能上生产：可以，但要按实验特性对待。我会用三条判断：一，业务模板结构是否稳定（Vapor 最怕运行时才决定结构）；二，团队是否接受了调试方式的变化（Vapor 下没有可遍历的 VNode 树，devtools 表现、错误栈、部分社区工具链需要重新评估）；三，是否有兜底路径（Vapor 组件和 VDOM 组件可以混用，`vaporInteropPlugin` 就是干这个的，所以能按模块灰度而不是全量切换）。Nuxt 4.6 已经支持 Vapor，在 Nuxt 项目里做灰度的成本比纯 Vite 项目更低。

怎么自己测出差异、怎么读源码确认

差异不能靠文档背，得自己测。三个层次，从便宜到贵。

编译产物层最省事：构建完直接 grep `createVNode`。默认 VDOM 构建必然命中；开了 Vapor 的那份如果几乎不命中（只剩 interop 边界上的少量残留），说明这条链路确实走了 Vapor 路径。十几秒出结论，先做这一步再谈别的。

运行时层要一个能量化的探针。同一段细粒度更新逻辑在两种构建下各跑一遍，比 perUpdate 和产物体积：

```ts
// runtime/probe.ts —— 同一份模板，VDOM 构建与 Vapor 构建各挂一次
import { createApp, nextTick, ref } from 'vue';

export async function probeUpdates(ticks = 2000) {
  const n = ref(0);
  const App = {
    setup: () => ({ n }),
    template: `<div><span>{{ n }}</span><em>{{ n }}</em></div>`,
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp(App);
  app.mount(host);

  const t0 = performance.now();
  for (let i = 0; i < ticks; i++) {
    n.value++;
    await nextTick();
  }
  const total = performance.now() - t0;

  app.unmount();
  host.remove();
  return { ticks, total: +total.toFixed(1), perUpdate: +(total / ticks).toFixed(3) };
}
```

这个数字只在“结构静态 + 细粒度更新频繁”的场景下有意义。纯展示页两种模式几乎一样，别拿它当 Vapor 收益的通用结论；列表整体替换的场景，收益也会被数据结构本身的拷贝成本吃掉。

源码层该读什么：Vapor 的收益不来自“diff 变快”，而来自“没有 diff”，所以要看的不是 patch 算法，而是编译器对同一个 AST 节点到底吐出了什么——一条路径产出 VNode 构造调用，另一条直接产出改 DOM 的语句，两者在编译器里是分开的两段代码。响应式侧的换代发生在 `@vue/reactivity` 内部，公开 API 没变，所以升级前后的 ref/reactive 行为差异只能靠现有单测兜底，读文档读不出来。

还有一条要在切之前确认：Vapor 组件在 devtools 里不再有一棵可遍历的 VNode 树，组件树与源码不同构。团队排障高度依赖 devtools，这个习惯断了必须先有新方案，否则上线后“组件为什么重渲染了”会变成无解问题。

迁移影响面与升级回归清单

最容易踩的坑不在代码，在版本范围。`package.json` 里写 `^3.5.0`，caret 允许 minor 升级，3.6 正式版发布后，一次 `npm update`、一次 lockfile 被重建（CI 上删缓存重装，或别的依赖升级连带刷新），vue 就从 3.5 跳到 3.6，不需要任何人改代码。rc 反而不会被 `^3.5.0` 匹配到——semver 的预发布规则要求范围里显式声明同版本号的 prerelease——所以试 rc 必须显式写版本号，升级器不会偷偷装 rc，但正式版会偷偷升。想留在 3.5 就锁 `~3.5.x`，想主动升就显式改版本，并在 changelog 里写清为什么。

真正要评估的影响面有五类：

1. 依赖 VNode 树的东西。序列化 VNode 的组件快照测试、vue-test-utils 通过 wrapper 访问内部实例、按组件层级写的 E2E 选择器、devtools 的组件树可视化——Vapor 下这四样都要重新确认。
2. interop 边界。JSX 与渲染函数写的组件仍是 VDOM，Vapor 父组件引用它们时每次更新都要跨边界同步，边界密集的页面收益会被同步成本吃掉。
3. 第三方库。直接依赖 `vue` 包内部实现（非公开导出路径）的库，升级后可能拿到不同实现，升级前先查上游是否已适配。
4. 运行时动态性。动态组件名、依赖 props 的 v-if 分支、动态 slot 这类“运行时才决定结构”的写法在 Vapor 下要改写，这是真正的改造工作量，加个标记省不掉。
5. SSR 与 hydration。Vapor 与服务端渲染的组合要单独验证，hydration 不匹配的表现和排查路径都和 VDOM 不一样。

升到 3.6 的回归清单，逐条打勾：

- 单测全绿，重点盯响应式：props 解构、`watch` 的 flush 时机、`onWatcherCleanup` 的触发顺序、`computed` 的缓存失效、`useId` 在 SSR 与客户端是否一致、`defineExpose` 的类型推断（用 vue-tsc 跑一遍）。
- 快照与结构断言：所有序列化 VNode 的快照要么迁成 DOM 断言，要么确认它落在 interop 边界内仍然成立。
- E2E：依赖组件文本层级和 DOM 结构的用例重跑，Vapor 产出的 DOM 层次可能与源码不同。
- 视觉回归：截图做像素级对比，Vapor 与 VDOM 的渲染结果应当一致，不一致是 bug 而不是可接受的差异。
- 性能基线：用上面的 probe 在升级前后各跑一次，同时量首屏和一次高频更新场景，收益不显著就说明这个页面不值得开 Vapor。
- 灰度与回退：Vapor 与 VDOM 可混用，所以按路由或按模块灰度，出问题把该模块的 `vapor` 标记去掉即可回退——这条回退路径要先演练过一次，别等出事才第一次试。

取舍的边界就一句话：Vapor 的收益集中在“结构静态 + 更新细粒度”的界面，代价（调试方式变化、工具链要重新评估、interop 边界成本）是全局的。所以该问的不是“Vapor 好不好”，而是“这个页面的更新热点是否落在模板的细粒度绑定上”。

**面试官追问**
- 3.6 换成 alien-signals 之后，`computed` 的求值时机和缓存失效策略变了吗？为什么"API 不变"不等于"内部行为不变"？
  - 回答：结论先说：对外契约没变——computed 依然是读到才算、依赖变更只标脏、下一次读取才重算；变的是底层依赖怎么记、变更怎么传播。原理上，公开 API 规定的是调用方式，不是求值发生在哪个微任务、依赖图里存了什么。alien-signals 换掉了依赖表示和传播算法，批处理粒度与失效顺序都可能不同，于是同一个 tick 内读到的值是否已经重算这类边角行为无法从 API 推出。落地我会写一个求值计数测试：在 getter 里放计数器，改依赖后立刻读一次、再等一个 tick 读一次，在 3.5 与 3.6 上各跑一遍对比计数和时刻。边界是，若业务偷偷依赖了某个重算时刻，应该先改成显式 watch，再升级。
- Vapor 是按文件 opt-in 的，那一个 SFC 里能同时存在 Vapor 模板和 VDOM 渲染函数吗？边界在哪里？
  - 回答：结论：一个 SFC 内部不能混着来，边界画在组件之间，不画在一个组件内部。同一文件里的模板和脚本属于一次编译产物，编译器要么整份走 Vapor 直写代码，要么整份走 VDOM；写了 vapor 标记的文件里再塞一个手写渲染函数没有意义，因为渲染函数本身没有模板可静态分析。落地上遇到这种文件就拆成两个组件：SFC 只做模板与数据，另一个用渲染函数写的组件作为独立 VDOM 组件被引用。边界与坑：跨过去的那一层就是 interop 边界，更新要同步两套运行时，所以拆分粒度要按组件且稳定，不能把边界切在高频刷新的热区里。
- 如果你的项目在 3.5 上稳定运行，你会用什么信号判断该不该升到 3.6？
  - 回答：结论：看三件事——模板结构是否稳定、团队能否接受没有可遍历 VNode 树的排障方式、灰度与回退路径是否演练过。原理上，Vapor 的收益前提是编译期能确定结构，运行时才决定分支的模板拿不到主要好处，收益无从谈起；而调试模型的改变是全局成本，不是某个页面的成本。落地我会先在开发分支给一个真实模块打开标记，用 grep 构建产物确认没走 createVNode，再用 Performance 面板比高频更新页面的每帧耗时；同时把版本范围锁成 ~3.5.x，避免一次 npm update 悄悄跳版本。边界是收益不显著就别切，回退演练必须先做过。

---

### Q07-002. Vapor Mode 在编译期到底做了什么？为什么说它"不建 VNode、不做树 diff"？

**考察点**：Vapor 编译期代码生成，静态提升，block tree，DOM 直写，细粒度绑定

**参考答案**

先给结论：Vapor 的核心不是"更快的 diff"，而是"没有 diff"。传统 VDOM 路径是模板到渲染函数到 VNode 树到 patch 到 DOM；Vapor 路径是模板到编译期分析到直接操作 DOM 的代码到 DOM。中间没有 VNode 这个中间表示，也就没有"比较新旧两棵树"这个环节。

编译期为什么能做到：模板结构在编译期基本已知——哪些节点是静态的、哪些绑定是动态的、`v-if`/`v-for` 有哪些分支，都可以从 AST 分析出来。所以编译器可以在编译期把"哪些节点会变、变成什么"直接编码进代码。运行时某个响应式值变化时，生成的代码只去改那一个 DOM 属性或文本节点，而不是从根节点开始树 diff 再 patch。这和 Solid、Svelte 的思路同源：把变化传播到哪里在编译期确定，运行时只做最小更新。

Vue 传统的三个编译期优化在 Vapor 语境下含义变了。静态提升在 VDOM 里的作用是避免每次渲染重复创建静态 VNode；block tree 是把动态节点收成一条扁平小树，让 patch 只遍历动态部分；patch flag 是标记哪些 props 需要更新。这三者在 VDOM 路径里本质都是"缩小 diff 范围"，仍然有 diff。在 Vapor 里，终点变成了连 diff 的必要都没有：静态部分根本不进运行时，动态部分精确到单个绑定。

对比 React 的编译器路线更清楚。React Compiler（v1 稳定版已随 Next.js 16 内置集成）走的是自动 memoization：编译期插入缓存让 React 跳过不必要的 re-render，但它保留 React 的运行时分发模型——组件函数仍会执行、协调与 diff 仍会发生。Vapor 更激进，直接跨过组件重渲染这件事。

下面是对比示意（伪码，用来展示结构差异，不是逐字真实产物）：

```js
// VDOM 路径（Vue 3.5 风格）：运行时建树、比树、落 DOM
const vnode = createVNode('div', { class: cls }, [
  createVNode('span', null, text.value)
])
patch(prevTree, vnode, container)
```

```js
// Vapor 路径：编译期产出，运行时只执行
const el = document.createElement('div')
const textEl = document.createTextNode('')
el.appendChild(textEl)
container.appendChild(el)
setText(textEl, () => text.value)
setClass(el, () => cls.value)
```

边界与代价必须一起讲：
1. 动态性受限。运行时才知道结构的场景（动态组件名、依赖运行时数据的 `v-if` 分支、复杂动态 slot），编译器无法在编译期摊平，需要退化到 VDOM 或用专门机制表达。
2. 组件边界。Vapor 组件与 VDOM 组件互相嵌套要走 interop，跨边界时仍要构造和更新 VNode 子树，边界处有成本。
3. 可调试性。运行时没有那棵可遍历的 VNode 树，devtools 里看到的组件树与源码结构不再同构，排查手段变了。
4. 不是"到处都快"。静态组件本来就没什么可 diff 的，Vapor 在它身上省不下多少；列表整体替换的场景，收益会被数据结构本身的拷贝成本吃掉。Vapor 收益最大的是"大量细粒度更新"的界面。

**面试官追问**
- Vapor 组件里用 `<component :is="dynamicName">` 会发生什么？编译器能把它优化掉吗？
  - 回答：结论：编译器摊不平，动态组件名在编译期不可知，只能退到 VDOM 路径或用专门机制表达。原理上，Vapor 靠静态分析把哪个绑定会变、变成什么直接编进代码，而动态组件名要等运行时才知道渲染哪个组件，这正是编译期优化的边界。落地我会把动态部分收敛：能用 v-if 枚举的几种形态就展开成静态分支，组件数量多且确实由后端配置决定时，就把这块单独留成 VDOM 子组件，让它成为 interop 边界上的一个实例。边界与坑：不要指望加个标记能绕过去，退化是设计上的结果，硬改只会把动态性伪装成静态而埋下更新不同步的问题。
- React Compiler 的自动 memoization 和 Vapor 的直写 DOM，都想"减少不必要的更新"，哪个更接近编译期优化的理想形态，各自牺牲了什么？
  - 回答：结论：Vapor 更接近编译期优化的理想形态，React Compiler 更保守。原理上，理想形态是把哪里会变在编译期定死，运行时只做最小更新；Vapor 直接跳过组件重渲染和 diff，React Compiler 只是插入缓存让 React 跳过不必要的重渲染，协调与 diff 仍在。落地选型时我看页面的动态性占比：结构静态、更新细粒度的界面更适合走 Vapor 那条路；动态结构多、依赖运行时数据的表单类页面，走 React Compiler 风险小得多。边界是各自的代价不同：Vapor 牺牲运行时动态能力、调试模型和工具链，React Compiler 牺牲的是收益上限，兼容性最好但天花板低。
- 你怎么判断一个页面适不适合切 Vapor，是看模板行数还是看更新频率？
  - 回答：结论：看更新频率和更新粒度，不看模板行数。原理上，Vapor 省掉的是建树和 diff 的开销，模板静态部分本来就被提升、遍历成本有限；真正吃成本的是一次更新里有多少个绑定被重新求值、组件被重跑多少次。落地我会在页面上做一次真实操作的高频路径录制，数更新次数和单次更新耗时，再看这个更新是落在少数文本节点上还是整棵树重跑；模板长但一年不动一次，说明不了任何问题。边界是列表整体替换的场景收益会被数据结构本身的拷贝成本吃掉，此时该先优化数据结构而不是急着切 Vapor。

---

### Q07-003. 全 Vapor 应用怎么搭？Vapor 组件和 VDOM 组件混用的边界在哪里？

**考察点**：createVaporApp，vaporInteropPlugin，混用边界，渲染函数与 JSX 组件仍是 VDOM，灰度策略

**参考答案**

先给结论：3.6 里 Vapor 是文件级 opt-in 的。全站都用 Vapor，入口用 `createVaporApp()` 代替 `createApp()`；只有部分组件想用 Vapor、其余仍是 VDOM（这是更常见的现实情况），就用 `vaporInteropPlugin` 让两套运行时互通。

要分清三条互不相同的边界，面试时最容易答错的是第三条。

第一条是编译产物层面的边界。`<script setup vapor>` 或 `<template vapor>` 标记的 SFC 走 Vapor 编译路径，没标记的走传统 VDOM 编译路径，产出两种不同的运行时组件类型。

第二条是运行时互操作边界。`vaporInteropPlugin` 让 Vapor 组件能渲染 VDOM 组件，反向同理。跨越这个边界时，需要把 VDOM 那一侧挂进 Vapor 的更新体系：Vapor 侧更新时，interop 层要把变化同步回 VDOM 侧，必要时构造或更新 VNode 子树。

第三条，也是最容易错的一条：渲染函数和 JSX 写的组件仍然是 VDOM 组件。3.6 的 Vapor 不会把 `defineComponent` 加 `h()` 或 JSX 编译产物变成 Vapor 代码——这类组件没有 SFC 模板可供静态分析，编译器拿不到"模板结构"这个前提。所以一个用 JSX 写的图表组件被 Vapor 父组件引用时，它天然就是 interop 边界上的一个实例。

下面是一个部分 Vapor 化的混用示例：

```ts
// main.ts
import { createApp } from 'vue'
import { vaporInteropPlugin } from 'vue'   // 3.6 rc 引入的互操作插件
import App from './App.vue'

const app = createApp(App)
app.use(vaporInteropPlugin)                 // 允许 Vapor 与 VDOM 组件混用
app.mount('#app')
```

```vue
<!-- App.vue -->
<script setup vapor>
import { ref } from 'vue'
import LegacyForm from './LegacyForm.vue'   // 普通 SFC，VDOM 组件
import JsxChart from './JsxChart.tsx'       // JSX 组件，仍是 VDOM

const count = ref(0)
</script>

<template vapor>
  <div>
    <button @click="count++">{{ count }}</button>
    <!-- 跨边界渲染 VDOM 组件：interop 负责同步 -->
    <LegacyForm :value="count" />
    <JsxChart :points="[1, 2, 3]" />
  </div>
</template>
```

实践判断要给出边界。全 Vapor（`createVaporApp`）适合模板驱动、动态性低的业务，比如后台表单、列表页、内容页。部分 Vapor（`createApp` 加 `vaporInteropPlugin`）适合渐进式改造，一屏一屏地换，边界处付 interop 成本。有一类组件天然不适合 Vapor：结构依赖运行时才决定的东西，比如后端下发配置驱动的动态菜单、按 schema 生成的表单，这类更适合留在 VDOM。

混用不是免费的：每跨一次边界，interop 层要维护两侧的更新同步。边界太多会退化，甚至不如全 VDOM 或全 Vapor。所以边界应该画在"组件粒度且稳定"的地方，而不是随手切。另外要注意 SSR：Vapor 组件在服务端如何序列化、interop 在服务端如何降级，是灰度前必须先验证的一环。

**面试官追问**
- 为什么 JSX 组件不能被编译成 Vapor？有没有办法让 JSX 组件也享受直写优化？
  - 回答：结论：JSX 组件永远是 VDOM 组件，没有捷径。原理上，Vapor 的前提是编译器能从 SFC 模板里静态分析出节点结构、动态绑定和分支；JSX 是 JS 表达式，编译器拿不到模板结构，也没有可分析的静态信息，只能按运行时渲染函数处理。落地上想让它享受直写优化，只能改写成 SFC，把结构和绑定挪进模板里，让编译器有东西可分析。边界与坑：把 JSX 组件塞进 Vapor 父组件并不是错误，它就是 interop 边界上的实例；真正的问题是边界密度，每多一个 JSX 子组件就多一次跨运行时同步，收益可能被同步成本吃掉，所以改造要成片做而不是零散替换。
- 如果一个 Vapor 组件的 props 同时被一个 VDOM 子组件消费，更新顺序是怎么保证的？会不会出现更新丢失？
  - 回答：结论：更新顺序由两侧调度体系统一保证，不会丢更新，但每跨一次边界都要付同步成本。原理上，Vapor 侧的值变化触发更新时，interop 层要把变化同步到 VDOM 一侧，必要时构造或更新 VNode 子树，让两个运行时看到同一份状态，这层同步是显式的。落地排查这类问题时，我会在父子两侧各打一个日志看写入与读取的先后，确认是同步层把值搬过去了，而不是某侧漏了订阅；重点看被消费的那个 prop 在 VDOM 子组件里是否被缓存成了旧值。边界是边界密集的页面同步成本会吃掉 Vapor 本身的收益，props 逐个透传很多层是最容易踩的形态，改造时优先把消费点往回收拢。
- 正式版发布前，你会用什么信号判断 `vaporInteropPlugin` 是否值得引入生产？
  - 回答：结论：看它是否已稳定在正式版 API 上、边界密度是否可控、团队是否接受没有可遍历 VNode 树的排障方式，三条都满足才值得。原理上，interop 是把 VDOM 一侧挂进 Vapor 的更新体系，边界每多一处就多一处同步，收益可能被边界成本吃掉；同时它把项目推向一条调试方式不同的路径，这是全局性改变，不是某个模块的事。落地我会在一个真实模块先装插件做灰度，统计跨边界组件的比例，演练一次去掉 vapor 标记的回退，并把回退路径写进发布检查单。边界是正式版之前不要把它当稳定依赖锁进生产，用例要覆盖 SSR 与 hydration。

---

### Q07-004. 3.6 基于 alien-signals 重构了 @vue/reactivity，为什么内部要换？公开 API 不变意味着什么？

**考察点**：alien-signals，细粒度依赖追踪，精确触发，API 稳定性，回归验证

**参考答案**

先给结论：3.6 把 `@vue/reactivity` 的内部实现换成了基于 alien-signals 的版本，动机是提高依赖追踪精度、减少不必要的触发；但 ref/reactive/computed/watch 的公开 API 完全不变，所以这本质是一次内部换代，不是 breaking change。

先说 alien-signals 是什么类型的东西。它是一个独立的细粒度响应式实现，"signal"（信号）是核心抽象：每个可变状态是一个信号，读取时建立订阅，写入时沿订阅图传播。相对于经典的"Proxy 拦截加依赖集合"模型，signals 路线的特点是用更紧凑的标记结构表示"哪些订阅者已被标记"，在一次写入传播中能高效地把订阅分成"需要重算的"和"需要重新通知的"两类，从而减少级联触发中的重复工作。

Vue 3.5 的经典模型大致是：reactive 对象被读取时，get 拦截从 targetMap 里找到 target 对应 key 的 dep，把当前 activeEffect 挂上去；写入时 trigger 遍历这个 dep 的订阅者并分流——computed 订阅者标记为脏、需要重算，普通 effect（渲染 effect、watch 回调）标记为需要调度。Vue 把 effect 的调度放进微任务队列，这就是异步批处理的来源。computed 在其中是特殊订阅者，有自己独立的 dep。

换实现之后，Vue 想拿到的收益通常在三个方向：依赖收集更精确（模板里多处用同一个值只触发一次；动态分支切走后不再触发已移除分支的订阅）；更新调度更紧凑（批量标记取代逐个遍历）；内存与 GC 压力更低（响应式系统的开销在大型应用里可观，依赖结构的大小直接影响长列表页面的性能）。

"API 不变"要讲清两面。好的一面是迁移几乎零成本，useRef、useComputed、useWatch 的写法、组合式函数、库生态都不用改。警惕的一面是：API 不变不等于行为完全不变。任何重写都可能在边界行为上产生差异——触发时机的批处理粒度、computed 失效后是否在同一个 tick 内被重算、watch 的 flush 时机在特定嵌套结构下的表现、DevTools 展示的依赖关系细节。面试里能说出"API 契约稳定，但内部行为需要回归验证"这一层，比只背"我们换了信号库"要深得多。

还要划清一个常被混用的点：alien-signals 是 Vue 3.6 内部采用的方案，不等于 Vue 内部提供了"另一个 reactivity 包"让用户选。它解决的是运行时实现的精度与性能问题，和 Vapor Mode 是同一代发布的两个不同方向：一个减少 diff，一个减少触发。两者可以叠加——Vapor 让组件重渲染本身更少，但状态到 DOM 的绑定粒度仍然由响应式系统决定。

边界：如果项目里有大量手写响应式逻辑（深度 watch、动态 key 的 reactive 对象、很长的 computed 链），升级到 3.6 后这类代码最值得回归测试，因为它们最依赖依赖图的精确性。

**面试官追问**
- alien-signals 相比 Proxy 加 dep 模型，最大的改进点在依赖表示还是传播算法？为什么这两件事要分开看？
  - 回答：结论：两处都有改进，分开看才好定位收益。原理上，依赖表示决定哪些订阅者被标记、标记结构占多少内存，传播算法决定一次写入要通知谁、通知后各自做什么，前者是内存与追踪精度，后者是触发精度与级联开销，两条链路可以独立优化。落地排查时我会分开归因：先看依赖集合规模与长列表页面的内存占用，判断是不是标记结构的问题；再看同一次写入触发了几次重算，判断是不是传播算法把订阅者分流得太粗。边界是只换其中一条时收益和风险都不同，混着评估容易把两边的收益算到同一个改动头上。
- 你怎么设计一组测试来验证"3.6 的响应式行为和 3.5 一致"，会覆盖哪些边界场景？
  - 回答：结论：设计成同一份断言跑两套版本的差分测试，重点压在依赖图最吃精度的场景。原理上，API 不变只是契约不变，行为差异会出现在依赖收集范围、失效传播时机和调度批次这些契约没写死的地方，所以测试要直接观测重算次数与触发时机，而不是只断言最终值。落地我会覆盖深度 watch、动态 key 的 reactive 对象、很长的 computed 链，再加 watch 的 flush 时机、清理回调的触发顺序、computed 缓存失效，以及 props 解构和 useId 在服务端与客户端是否一致。边界是这类差异往往只在特定嵌套下出现，测试要留组合用例，别只测单一场景。
- 如果一个项目只需要 Vapor 和新 reactivity 中的一个，应该先做哪个？为什么？
  - 回答：结论：先做新 reactivity。原理上，它对外 API 完全不变，迁移成本接近零，收益却落在所有响应式代码上；而 Vapor 要按文件 opt-in，要改写运行时才决定结构的模板，还要改团队排障习惯，风险和改造量都大一个量级。落地我会先在 3.6 上跑一遍响应式回归，把行为差异记录在案，确认收益方向符合预期，再评估哪些页面值得开 Vapor。边界是如果项目的主要瓶颈恰好是大列表的高频细粒度更新、且结构静态，那 Vapor 的收益可能更可观，但仍然建议先用响应式验证基线，避免把两个变量混在一次升级里。

---

### Q07-005. Vue 的响应式是怎么实现的？Proxy 拦截了什么，依赖是怎么收集和触发的？

**考察点**：Proxy get/set 拦截，targetMap，dep，activeEffect，track 与 trigger，cleanupDep，数组插桩

**参考答案**

先给结论：Vue 3 用 Proxy 拦截对象的读写。读的时候把当前正在执行的副作用登记进这个属性对应的依赖集合；写的时候遍历这个依赖集合，把订阅它的副作用标记为需要重新执行。核心数据结构是 `targetMap`（原始对象到该对象依赖表的映射）和每个 key 对应的 dep（依赖集合）。

读路径：`reactive(target)` 用 Proxy 包装，handler 里 get/set/deleteProperty/has/ownKeys 都被拦截。get 拦截里除了返回值还要做两件事。一是 `track(target, 'get', key)`，把当前 activeEffect 订阅到 `targetMap.get(target).get(key)` 这个 dep；二是对返回的对象值做深层转换——reactive 里嵌套的普通对象读出来时会被再包一层 reactive，这就是深响应式。

写路径：set 拦截先比较新旧值，相同直接返回（避免无谓触发）；有变化则 `trigger(target, 'set', key)`，trigger 拿到这个 key 的 dep，把订阅者按优先级分流：computed 订阅者标记为脏、需要重算；普通 effect（渲染 effect、watch 回调）标记为需要调度。effect 的调度被放进微任务队列，所以一次同步代码里的多次写入会合并成一次更新——这是"异步批量"的来源。

为什么需要 targetMap：Proxy 的 target 就是原始对象，同一个原始对象被多次 reactive 会返回同一个代理（通过 proxyMap 缓存），所以用原始对象做 key 存依赖表是安全的。

嵌套收集：reactive 是深层的，所以 `state.user.name` 的依赖会分别登记在 `state` 的 `user` key 和 `state.user` 的 `name` key 上，读取路径上的每一层都建立订阅。

副作用栈与依赖清理：effect 执行时被 push 到 activeEffect 栈顶，嵌套 effect 正确归属；effect 重新执行前会先 `cleanupDep` 清掉旧的依赖订阅。这一步很容易被忽略但很关键：如果不清理，条件分支切换后，已移除分支里读过的值仍留在依赖表里，写那个值会触发一次无意义的重跑。

对比 Vue 2 的 Object.defineProperty：Vue 2 无法拦截新增和删除属性，也检测不到数组下标赋值与 length 变化，才需要 `Vue.set`/`Vue.delete` 这类补丁。Vue 3 的 Proxy 天然覆盖这些，所以 `delete obj.x`、给对象加新 key、`arr[0] = 1` 都是响应式的。

边界：Proxy 只能代理对象，原始值（number、string、boolean）无法被代理，所以要响应式地持有原始值必须用 ref——ref 内部用一个带 value 的包装对象，拦截挂在包装对象上。数组在 Vue 3 里被特殊处理过（instrumentations），让 push/pop/splice 等变更方法的读取也能被追踪到。另外，`reactive` 的深层代理会在对象里到处创建代理，深度嵌套或超大对象上会带来内存开销，这是 `shallowReactive` 存在的理由。

**面试官追问**
- `reactive` 为什么会是"深"的？如果要做浅响应式，Vue 提供了什么、代价是什么？
  - 回答：结论：因为 get 拦截返回嵌套对象时会再包一层代理，读取路径上每一层都被代理并登记依赖。原理上，深响应式是代理嵌套的必然结果：读 state.user.name 时，state 的 user 键和 state.user 的 name 键都会记下当前副作用，任意一层写入都能触发更新。落地要看对象规模：几十个字段的表单模型用 reactive 很顺手，几千字段或者带第三方实例的对象就换成浅层版本，把需要细粒度追踪的字段单独拆出来做 ref。边界是浅响应式里顶层属性写入仍然触发，嵌套字段的变化不触发，视图拿到的是同一份内部对象，改了它页面不动，这个差异必须让使用方知道否则排查成本很高。
- 一次 `state.count++` 到底触发了几次渲染？在 Vue 3.5 的调度下组件更新是同步还是异步？
  - 回答：结论：一次写入，一次依赖通知，组件更新是异步的。原理上，state.count++ 触发 set 拦截，把订阅这个键的副作用标记为待调度，调度任务进入微任务队列，同一段同步代码里的多次写入会被合并，等这一轮同步代码跑完才统一刷新。落地排查时我会在渲染函数里打日志而不是靠猜：同步代码里连续改三次只应看到一次更新日志；如果看到多次，多半是写到了不同的响应式源上，绕过了同一个依赖集合。边界是如果误用同步 flush 的 watch 或在渲染过程中直接改状态，更新次数就不再是一这个数，所以这个结论有前提。
- 为什么 Proxy 方案下 `Object.keys()`、`for...in` 也能被追踪？
  - 回答：结论：因为 Proxy 的 handler 除了 get 和 set，还拦了 ownKeys 和 has，枚举操作拿到的也是响应式对象，读取键集合时同样登记依赖。原理上，代理把对象的所有可观察操作都收拢到拦截器里，键集合本身也是一个可变化的状态；Vue 在这些拦截点里做依赖登记和触发，所以新增或删除键能触发更新。落地实践上，改数据结构时优先整体替换而不是频繁增删键，尤其是大对象，增删键会让订阅集合频繁变动。边界是枚举拿到的是快照还是实时视图，取决于你是在同一个同步块里用完还是把结果缓存下来，缓存下来的键列表不会自动跟着对象变化。

---

### Q07-006. ref 和 reactive 有什么区别？什么场景必须用 ref？

**考察点**：ref 与 reactive，深层解包，ref 类型，shallowRef，toRefs，解构丢响应性，triggerRef

**参考答案**

先给结论：两者本质是同一响应式系统的两个入口，区别在于 ref 包装原始值并提供 `.value`，reactive 直接代理对象。实践上有一条硬规则：在组合式函数和任何可能被解构的地方用 ref；只有在明确要整体操作一个对象且确定不会被解构时才用 reactive。

机制差异。`ref(0)` 内部是一个带 value 的包装对象，加上深层转换：读 `count.value` 会走包装对象的 get 拦截并建立依赖，写 `count.value = 1` 触发依赖。ref 有自动解包：模板里写 `{{ count }}` 不需要写 `.value`，因为模板编译产物会对 setup 返回值做 unref 处理；在 JS 里必须显式写 `.value`。`reactive(obj)` 返回 Proxy，读写直接来，不用 `.value`。类型上 ref 是 `Ref<T>`，可以放进数组、Map、对象里；reactive 返回解包后的类型，嵌套用 `UnwrapRef` 处理。

最重要的一段是解构陷阱：

```ts
const state = reactive({ count: 0 })
const { count } = state      // 此刻 count 是一个普通 number 0
state.count = 1
console.log(count)          // 0 —— 不是响应式的
```

原因在于解构那一刻读取的是 `state.count` 的当前值，赋给了一个新的常量。代理上的 get 拦截确实建立过依赖，但那个依赖属于"读取发生的那个 effect"，与后续的赋值没有任何联系。

三种正确写法：

```ts
// 1. toRefs：把对象的每个 key 转成 ref，保留结构
const { count } = toRefs(state)
// 2. 保持对象引用不解构
state.count = 1
// 3. 需要"引用对象整体"时用 ref 包对象
const state = ref({ count: 0 })
state.value.count = 1
```

另一个高频坑是用 reactive 存会被整体替换的对象。`const list = reactive([])` 之后想直接 `list = []` 是无效的（reactive 返回的是常量代理），而 `const list = ref([])` 可以直接 `list.value = []`，触发一次更新。凡是涉及"整体替换"的场景一律用 ref。

`ref` 默认是深层的，对象值会被转成 reactive。当不需要深层追踪时用 `shallowRef` 加 `triggerRef`：

```ts
const state = shallowRef({ count: 0 })
state.value.count = 1     // 不触发更新——shallow 不做深层代理
triggerRef(state)        // 手动触发
```

典型场景是存一个大对象或第三方实例（图表配置、地图实例、Canvas 上下文），内部变化很多但视图只需要在某些时刻整体刷新。用 shallowRef 加 triggerRef 能避免为大量内部属性建立依赖。

选型结论：基础类型、可能被解构、需要放进数组或 Map、可能被整体替换，都用 ref；一个明确的对象视图、确实需要整体深度操作且确定不解构，reactive 可以用，但收益有限，团队统一用 ref 一致性更好；对外暴露状态一律用 ref，因为 `.value` 显式，误用概率低。

**面试官追问**
- `shallowRef` 配合 `triggerRef` 的典型使用场景是什么？和 `shallowReactive` 的 `trigger` 有什么区别？
  - 回答：结论：典型场景是存图表配置、地图实例这类第三方对象，内部变化很多但视图只需要在某些时刻整体刷新。原理上，shallowRef 不对内部字段做深层代理，改内部属性不会建立依赖、也就不会触发更新，必须手动 triggerRef 才会让依赖它的副作用重新执行。落地我会用 shallowRef 存图表实例或第三方 SDK 实例，把对外可见的几个状态单独拆成普通 ref，然后把 triggerRef 放在真正需要刷新的时机上。边界是与 shallowReactive 的差别在触发粒度——shallowReactive 在顶层属性写入时就会触发，shallowRef 连顶层写入也要手动触发，选错了就是页面完全不更新。
- 为什么说"统一用 ref"在团队规范上更优？有没有 ref 方案明显更啰嗦的场景？
  - 回答：结论：统一用 ref 更稳，因为 .value 是显式的，误用概率低，而且能整体替换。原理上，ref 包装值并提供统一入口，既能被解构（解构出的是 ref 本身，不丢响应性），又能放进数组或 Map，还能整体替换成新值；reactive 返回的是常量代理，一旦被解构或被整体赋值就出问题，而这两类操作在真实代码里很常见。落地我会把它写进 lint 规则和脚手架模板里，让新人第一份代码就按这个来，团队风格统一。边界是确实要整体深度操作一个对象视图时，reactive 少写 .value 更顺手，那种场景用 reactive 也没错，关键是别在同一个文件里混用两种风格。
- `toRefs` 出来的 ref 和手动写 `computed(() => state.count)` 在依赖追踪上有什么差别？
  - 回答：结论：依赖追踪上两者等价，差别在可写性。原理上，读取时都会走到 state.count 这个键并登记依赖，追踪的粒度完全一样，不存在谁更精确的问题，两者在依赖图里留下的订阅也是同一条。落地我会按需要选：只读就用 computed，写回源数据要用带 setter 的 computed，而 toRefs 得到的 ref 写回会同步到原对象，还能保持和原对象同构的多个字段，改其中一个不影响其他字段。边界是 toRefs 依赖 reactive 对象，对普通对象调用拿不到 ref；computed 是只读引用，改了源对象它会跟着变，这两者的语义差别要跟使用方讲清楚，否则会写出互相覆盖的代码，排查起来很费时间。

---

### Q07-007. computed 的求值机制是什么？什么时候不该用 computed？

**考察点**：computed 惰性求值，缓存与依赖失效，dirty 标记，可写 computed，与 watch 的差异

**参考答案**

先给结论：computed 是一个有缓存的惰性求值派生值。它在第一次被读取时才计算，之后只要依赖没变就复用上次的值；依赖变化时把自己标记为脏，但不会立刻重算，而是等到下一次被读取时才重算。这就是它和 watch 最核心的差别：computed 是"拉"（pull）模型，watch 是"推"（push）模型。

机制上，computed 内部是一个特殊 effect，但它不会自动进入组件更新队列，它有自己的 dep。读 `computedRef.value` 时检查脏标记：脏则重新执行 getter 并重新收集依赖，不脏则直接返回缓存值。依赖变化时，trigger 传播到 computed 的 dep，Vue 把 computed 标为脏，同时把依赖它的渲染 effect 标为需要更新。也就是说依赖变化会通知下游，但重算本身被推迟到读取时刻——这正是它比 watch 省的一个原因：没人读就不重算。

可写 computed 通过 getter/setter 形式支持：

```ts
const firstName = ref('A')
const fullName = computed({
  get: () => firstName.value + ' 中',
  set: (v) => { firstName.value = v.split(' ')[0] }
})
fullName.value = 'B 中'   // 触发 setter，写回 ref
```

什么时候不该用 computed，有四种典型情况。

第一，有副作用的逻辑。把请求、写 localStorage、操作 DOM 放进 computed 是错的：求值时机由"谁读它"决定，没人读就永远不发生，被多处读还可能重复发生。副作用应该放进 watch 或 watchEffect。

第二，需要"派生值变化时做点什么"。computed 不提供这个钩子，要发请求、打埋点，应该用 `watch(派生值, cb)`。

第三，异步。computed 的 getter 应保持同步纯函数；有 await 的派生链路不能依赖 computed 的缓存语义，因为 await 之后的追踪窗口已经断了。

第四，依赖每次读都变的 getter，比如里面直接用 `new Date()` 或 `Math.random()`。这种情况下缓存会失效且每次结果都不同，computed 就没有意义了。

computed 与 watch 的差异可以一句话概括：computed 表达"这个值是由那些值算出来的"，watch 表达"当这些值变化时做点什么"。用 watch 加一个 ref 可以模拟 computed，但写法更多，还多了调度时机和清理的复杂度。

性能注意点：computed 链会形成依赖图，重算沿链传播。链很长（十几个 computed 串起来）时，排查性能要用 DevTools 的 performance 面板看重算次数，而不是凭感觉。另外 computed 的缓存只在依赖图变化时失效，手动修改一个不参与依赖的外部变量不会让缓存失效。

**面试官追问**
- 为什么 computed 依赖变化时不立刻重算，而是标脏等到读的时候？这对性能意味着什么？
  - 回答：结论：因为 computed 是拉模型，依赖变化只标脏并通知下游，重算推迟到下一次读取。原理上，这种惰性让没人读的派生值不产生任何计算成本，同时把同一批依赖变更后的多次读取合并成一次重算。落地排查时我会看 DevTools 性能面板里的重算次数和耗时，判断是依赖面太宽还是链太长；如果一个 computed 的 getter 里做重活，会把成本推到所有读它的地方。边界是如果业务在 getter 里做副作用，重算时机就变成了不确定事件，谁读谁触发，这类代码应该拆出来放进 watch 或普通函数。
- 一个 computed 被多个组件读取，其中一个更新了，另一个会重新读吗？跨组件共享同一个 computed ref 有什么风险？
  - 回答：结论：会重读，所有读它的组件都会重新求值并各自触发更新。原理上，computed 只有一个实例和一份缓存，依赖变化时它被标脏，订阅它的每个渲染副作用都会被通知到，谁读了谁重算。落地上我会把共享的 computed 提到模块层或 store 里创建一次，而不是在每个组件的 setup 里各建一份，否则缓存共享的意义就没了。边界是风险点：共享之后它就成了跨组件的隐式状态，谁改了依赖都会影响所有使用者，重构时很难看出影响面；如果不同组件其实需要不同的派生逻辑，宁可各写各的，别硬共享。
- 手写一个等价的 computed（不使用 Vue 的 API），你会怎么实现缓存和失效？
  - 回答：结论：用脏标记加缓存值实现，读取时判断是否需要重算。原理上，缓存要成立必须同时解决两件事：怎么知道依赖变了，以及变了以后怎么让缓存失效；前者要求读取依赖时把自己登记进去，后者要求依赖写入时反向找到所有订阅者并把脏标记置上。落地我会给每个被读取的值配一个订阅集合，读的时候把当前计算过程挂进去，写的时候遍历订阅集合打脏标记并清空上一次的订阅。边界是难点在依赖收集与失效传播的嵌套与重入，手写版本容易在分支切换时留下脏订阅，所以它能用来理解原理，生产里还是用框架提供的实现。

---

### Q07-008. watch 和 watchEffect 有什么区别？flush 时机有哪些，怎么选？

**考察点**：watch 与 watchEffect，依赖收集方式，flush 的 pre/post/sync，immediate，onCleanup，竞态处理

**参考答案**

先给结论：watch 是显式声明依赖，`watch(source, cb)` 里 source 明确写出要监听什么（一个 ref、一个 getter、一个数组）；watchEffect 是自动收集依赖，只要在回调体里同步访问到的响应式数据，就自动成为依赖，典型写法是 `watchEffect(() => { doSomething(state.a, state.b) })`。前者依赖面由你控制，后者由代码里读了什么决定。

这带来一个实践分野：watch 的依赖显式、可预测；watchEffect 的依赖隐式，会随着回调体改动而漂移。副作用多的场景（一次请求依赖七八个值）用 watchEffect 省事，但重构回调体时依赖可能悄悄变化，这是 watchEffect 的维护成本。

flush 时机是必考点。默认是 `'pre'`：回调在组件更新之前、也就是 DOM 更新之前执行。同一父组件内的多个 watcher，pre 队列按 watcher 的创建顺序排，父组件的 watcher 在子组件的 watcher 之前跑。`'post'` 在 DOM 更新之后执行，适合访问更新后的 DOM、聚焦、测量尺寸。`'sync'` 同步执行、不做批处理，回调在每次触发时立刻跑；适合必须立即看到效果的场景，但会破坏批处理、可能一次变更触发多次执行。

`immediate: true` 让回调在创建时立即执行一次，常用于"挂载时初始化请求"。

清理与竞态是最常被追问的点：

```ts
watch(keyword, async (newVal, oldVal, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())   // 下一次触发前调用
  const res = await fetch('/api?q=' + newVal, { signal: controller.signal })
  results.value = await res.json()
})
```

如果不做清理，快速切换关键词时先发的请求后到，会把旧结果覆盖到新结果上——这是搜索框最经典的 bug。onCleanup 会在同一个 watcher 再次触发前被调用，而且它自己也可以是异步的。watchEffect 有同样的能力，形式是 `onWatcherCleanup(() => {...})`，写在 effect 回调内部。

watch 的 source 还支持多源：`watch([a, b], ([va, vb]) => {...})`。watch 一个返回对象的 getter 时，如果需要感知内部变化就得加 deep。

边界与坑。第一，watchEffect 里如果写了 await，依赖收集只覆盖 await 之前同步执行的部分，之后读取的值不会被追踪，因为依赖收集窗口是同步的；要处理异步依赖应该用 watch 显式声明。第二，在 setup 里写 watch 而不是等 onMounted 再写，因为 setup 里的 watch 会拿到 props 的初始值，并且能参与组件的更新节奏。第三，watch 一个 getter 时，读的是 `props.someObj` 这种引用，父组件整体替换对象会触发，即使内部字段没变。

**面试官追问**
- watchEffect 里写了 await 之后的部分还能不能建立依赖？该怎么补？
  - 回答：结论：不能，依赖收集窗口是同步的，await 之后读到的值不会被追踪。原理上，副作用执行期间才登记依赖，一旦遇到 await，执行栈就断了，运行时认为这次追踪已经结束，后面再读响应式数据时没有活跃的收集上下文。落地我会改用 watch 显式声明 source，把要响应的值写进依赖列表，这样即使回调是异步的，依赖关系也不依赖回调体读了什么。边界是 watchEffect 里把请求写成 await 拿到的结果赋给一个普通变量是最容易踩的写法，看起来有响应式其实没有，改成显式 watch 才是根治办法。
- 如果需要在 watch 回调里读更新后的 DOM，flush 该选什么？为什么默认是 pre？
  - 回答：结论：选 post。原理上，flush 为 post 的回调排在组件 DOM 更新完成之后执行，此时读到的尺寸、位置和焦点状态都是新值；而默认的 pre 排在更新之前执行，此时 DOM 还是旧的，量出来的是上一版布局。落地我会把这类读 DOM 的 watch 显式标成 post，或者干脆用 onUpdated 钩子，避免依赖默认值，也避免同事改了默认值后行为突然变了。边界是默认用 pre 是因为绝大多数副作用只需要在更新前把数据同步好，提前执行能减少 DOM 抖动；post 有代价，它必然推迟到渲染之后，链式依赖多时整体延迟会变长，所以别把不需要读 DOM 的副作用也改成 post。
- 同一组件里两个 watch 依赖同一个 ref，一个 flush 为 pre 一个为 post，执行顺序由什么决定？
  - 回答：结论：它们不在同一批队列里，pre 那条先跑、post 那条后跑。原理上，pre 回调进入组件更新前的队列，post 回调进入更新后的队列，两者是两个阶段；同一阶段内多个 pre 回调按 watcher 的创建顺序排，父组件的 watcher 排在子组件的之前。落地如果两条 watcher 有先后依赖，我会把顺序写进代码而不是依赖创建顺序，用同一个 flush 时机加显式调用顺序来表达。边界是同一个 ref 同时被两个不同 flush 的 watcher 订阅时，中间状态是可以被观察到的，pre 里改的值会让 post 看到更新后的版本，这种隐式耦合在排查时容易误判。

---

### Q07-009. watch 的深度监听有什么性能代价？数组和 Map/Set 的修改为什么有时不触发更新？

**考察点**：deep watch 递归遍历，依赖收集范围，遍历开销，数组变更边界，Map/Set 插桩，shallow 替代方案

**参考答案**

先给结论：deep watch 的代价是每次触发都要递归遍历整个被监听对象来建立和刷新依赖，代价随对象规模线性增长、深则更糟；同时它把"任意后代属性变化"都变成触发条件。另外，深度监听的触发边界和直觉并不总一致：数组的下标赋值、length 修改、Map/Set 的部分操作，在某些写法下不会如预期地触发。

先讲 deep 的工作方式。`watch(obj, cb, { deep: true })`（或 watch 一个返回对象的 getter）会在遍历过程中强制读取每一层属性，因为读取才会建立依赖。于是整个对象树被"点亮"成依赖图的一整片。触发时 Vue 不区分是哪个叶子变了，任意深层属性写入都会让 watcher 触发一次；而且回调收到的 oldValue 和 newValue 是同一个对象引用，所以拿不到"变化前"的值，这是 deep watch 最常见的困惑。

代价主要有三条。第一是遍历开销：每次触发都要保证依赖图是最新的，深层遍历意味着对象越大、层级越深，每次触发付出的遍历成本越高；一个上千个字段的表单模型开 deep watch，会在每次按键时遍历整个模型。第二是回调频率：深度依赖下任意子字段变化都触发，输入一个字符可能触发多次。第三是缓存失效：deep watch 本身让 getter 每次都重新求值，失去了 computed 那种"依赖不变就不重算"的短路。

什么时候该用、什么时候该替代。该用的场景是确实要"整个子树任意变化都响应"且对象规模小（几十个字段的表单对象）。该替代的场景有三种：只关心某几个字段时，用 watch 一个返回具体字段的 getter（`watch(() => form.user.name, cb)`），依赖只落在那个字段上；只关心整体引用是否变化时，`watch(form, cb)` 不加 deep，引用替换会触发；大列表不要 deep watch 整个数组，改成 watch 长度或对列表项单独 watch。

陷阱部分讲具体行为：

```ts
const arr = ref([1, 2, 3])
watch(arr, cb, { deep: true })
```

在 Vue 3 里，因为数组被特殊代理（拦截了 push/pop/splice 等变更方法），`arr.value.push(4)` 是能触发 watch 的；`arr.value[0] = 9` 也能触发（Proxy 的 set 拦截覆盖了下标赋值，Vue 3 不再需要 `Vue.set`）；`arr.value.length = 0` 同样能触发。

真正的坑在于绕过代理：如果数组是 reactive 对象的属性，而你在代理之外拿到原始数组再改（比如先 `toRaw(arr)` 再改 raw），修改完全绕过了 Proxy，就不会有任何更新。这是最常见的"我改了数组页面没动"的来源。另一个是 `watch(arr, cb)` 在 deep 模式下，oldValue 和 newValue 是同一个代理引用，写 `newValue !== oldValue` 永远为 false，看起来像"没触发"。

Map/Set 的响应式是另一层。Vue 3 的 reactive 对 Map/Set 做了专门插桩，提供 get/set/add/delete/clear/has/forEach 等方法，调用它们能触发更新，forEach 回调里读到的 value 是响应式包装的。坑在于：`map.get('a')` 返回的对象本身是 reactive 的（插桩会 wrap），但如果你把它解构出来或存到别处再改，链路就断了；`map.keys()` 返回的迭代器不是响应式的，改动 Map 后继续用旧迭代器不会重新遍历。

判断方法：不要靠猜，用 DevTools 的组件追踪或在 watch 回调里打日志看是否触发。更稳的做法是把状态设计成扁平、可预测的形状，用显式的 id 或版本号来触发更新，而不是依赖深层自动追踪。

**面试官追问**
- deep watch 里 oldValue 和 newValue 为什么会是同一个对象？有没有办法拿到变更前快照？
  - 回答：结论：深度监听靠遍历强制读取每一层属性建立依赖，框架拿不到变化前的旧树，所以两个参数是同一个代理引用。原理上，代理拦截的是现在是什么，不是之前是什么，旧值只有在浅层引用被整体替换时才天然保留。落地想要变更前快照，只能自己在 watch 之前手动做一份深拷贝保存，或者改用浅层 watch 加显式的字段对比。边界是深拷贝本身有成本，对大对象做全量拷贝会把深 watch 的开销又放大一遍；更实际的做法是只对真正需要旧值的字段单独留存快照。
- 一个有一万条数据的数组，你会怎么设计 watch 来避免全量深遍历？
  - 回答：结论：不开 deep，把依赖收敛到真正关心的位置。原理上，深监听的代价来自每次触发都要遍历整棵对象树刷新依赖，一万条数据就是一万次属性读取；改成浅层 watch 后依赖只落在引用本身或某个派生值上。落地我会先确定业务上真正要监听的是什么：是长度变化、是某条记录被更新、还是整表替换；前者 watch 长度或统计值，后者用一条显式的版本号字段触发；列表项要单独响应就按 id 逐项 watch。边界是数据量大时更该配合虚拟列表，否则渲染成本会盖过 watch 本身；用版本号时要保证每次真实变更都自增，否则会漏触发。
- reactive 的 Map，forEach 回调参数和 get 返回值分别是不是响应式的？哪些写法会让更新丢失？
  - 回答：结论：都是响应式的。原理上，Vue 对 Map 和 Set 做了专门插桩，forEach 回调里读到的值会被包装成响应式对象，get 返回的也是包装后的响应式值，方法调用本身会触发依赖。落地排查更新丢失时，我先确认改动是不是走了代理：常见原因是先取出原始对象再改，或者把 get 的结果解构出来单独存着再改，链路一断就不再有依赖。边界是迭代器不是响应式的，keys 拿到的迭代器不会因为 Map 变了而重新遍历；Map 本身也不能当普通对象用深度监听，遍历的成本和对象完全不是一个量级。

---

### Q07-010. effectScope 是做什么的？组件卸载时副作用是怎么被清理的？能手写一个 watchEffect 的等价实现吗？

**考察点**：effectScope，onScopeDispose，组件卸载清理，作用域嵌套，手写依赖收集与调度

**参考答案**

先给结论：effectScope 提供一个显式的副作用作用域，把一组响应式副作用（watch、watchEffect、computed、事件监听、定时器等）收拢在一起，作用域被 dispose 时里面的副作用一次性停止。组件卸载时的自动清理，本质上就是组件内部存在一个隐式 scope，卸载时 dispose 它。

机制上，每个组件实例在 setup 执行时会创建 effectScope，setup 期的所有副作用都登记在这个 scope 上；组件卸载时调用 `scope.stop()`，其中登记的每一个 effect 都会被 stop：effect 从依赖图里摘掉、定时器被清理、事件监听被移除。

手动场景是你的逻辑不在组件里（一个全局 store、路由守卫、手工创建的实例），组件卸载不会帮你清理，这时要自己 `const scope = effectScope()`，用 `scope.run(() => {...})` 登记，结束时 `scope.stop()`。`onScopeDispose(fn)` 用于在当前 scope 停止时执行清理，注册的是非响应式资源（取消请求、关连接）。scope 支持嵌套，父 scope 停止会连带停止子 scope。

组件卸载时的清理细节常被追问。setup 里创建的 watch 和 watchEffect 随组件卸载自动停止；模板上的事件监听随 DOM 移除释放。但 `onMounted` 里用 `window.addEventListener` 注册的监听、`setInterval`、以及未结束的 fetch，不会自动清理——它们不是响应式副作用，必须在 `onUnmounted` 或 `onScopeDispose` 里手动移除或清除。这是内存泄漏最常见的来源之一。组合式函数里注册定时器同理：不主动清理，组件卸载后定时器还在跑。

手写等价实现是本题的代码部分。下面是一个最小可用的响应式核心加 watchEffect：

```ts
type Cleanup = () => void
interface Effect {
  fn: () => void
  deps: Set<Set<Effect>>
  cleanups: Cleanup[]
  active: boolean
}

const effectStack: Effect[] = []
let activeEffect: Effect | undefined

function track(target: object, key: string) {
  if (!activeEffect) return
  const map = (target as any).__deps ??= new Map()
  let dep = map.get(key)
  if (!dep) { dep = new Set(); map.set(key, dep) }
  dep.add(activeEffect)
  activeEffect.deps.add(dep)
}

function trigger(target: object, key: string) {
  const dep = (target as any).__deps?.get(key)
  if (!dep) return
  for (const e of [...dep]) {
    if (!e.active) continue
    cleanupEffect(e)
    e.fn()
  }
}

function cleanupEffect(e: Effect) {
  for (const dep of e.deps) dep.delete(e)
  e.deps.clear()
  for (const c of e.cleanups) c()
  e.cleanups.length = 0
}

// 手写 watchEffect：立即执行、自动收集依赖、重跑前清理
function watchEffect(fn: () => void | Cleanup) {
  const e: Effect = {
    fn: () => {},
    deps: new Set(),
    cleanups: [],
    active: true
  }
  e.fn = () => {
    cleanupEffect(e)
    effectStack.push(e)
    try {
      const cleanup = fn()
      if (typeof cleanup === 'function') e.cleanups.push(cleanup)
    } finally {
      effectStack.pop()
    }
  }
  effectStack.push(e)
  try { e.fn() } finally { effectStack.pop() }
  return () => { e.active = false; cleanupEffect(e) }
}
```

要点解释，也是这道题的技术分：依赖收集发生在 effect 执行期间——读到哪个值，哪个值就记住这个 effect。依赖变化时 effect 重跑，重跑前必须先清理旧的依赖订阅，这就是"依赖要重新收集"的原因：条件分支可能改变依赖集合，不清理就会产生幽灵触发。和 Vue 真实实现的差距也要讲清楚：这个实现是同步的，而 Vue 的调度是异步批处理；Vue 还有调度器（多次触发合并到一个 tick）、递归安全、组件级 scope 管理，以及 watch 的 getter 与 flush 时机。

**面试官追问**
- 如果 watchEffect 里读了 `props.a` 和 `props.b`，组件重渲染时 props.a 不变、props.b 变了，effect 会重跑吗？为什么？
  - 回答：结论：会重跑。原理上，watchEffect 的依赖就是回调体里同步读到的那些值，props.b 变了说明依赖集合发生了变化，运行时就会安排一次重跑并重新收集依赖；props.a 没变只是其中一项没变，不构成不触发的理由。落地如果我其实只关心 props.a，可以在回调里只用 props.a，或者干脆改成 watch 显式声明 source，把依赖面收到最小，避免无关字段变化也带来一次重跑。边界是父组件整体替换 props 对象时，即使字段值相同，引用变化也可能让依赖重新建立，这类重跑但什么也没变的次数在性能面板上能看出来，别误判成 bug。
- effectScope 停止之后重新 run 会怎样？需要重建吗？
  - 回答：结论：停止的 scope 是失效的，里面的副作用已经被摘出依赖图，不会再响应变化，继续在它上面 run 会得到警告，Vue 也会拦住这种用法。原理上，停止的语义是彻底销毁而不是暂停：依赖订阅被解除、清理函数被执行过，资源已经释放，重新 run 拿不回这些副作用。落地如果需要可复用的作用域，就保留一个工厂函数，每次需要时新建一个 scope 并重新登记，而不是复用一个已经 stop 过的实例。边界是组件卸载时会自动 stop 掉它内部的 scope，所以把 scope 存在组件外部的模块级变量里共享给多个组件是危险的，stop 之后所有用它的组件都会失效。
- 在组合式函数里注册 setInterval，组件卸载后为什么还在跑？正确写法是什么？
  - 回答：结论：因为定时器不是响应式副作用，它没有登记到 scope 上，组件卸载时框架不知道它的存在，自然不会清理。原理上，组件卸载只会停止登记过的响应式副作用和移除 DOM 上的监听；setInterval 属于浏览器定时器，不在任何依赖图里，框架没有理由替它做清理。落地我会把创建和清理写在同一处：在组合式函数里用 onScopeDispose 注册 clearInterval，这样清理逻辑跟着组合式函数走，不会出现创建在一个文件、清理在另一个文件的割裂。边界是异步请求也一样，组件卸载后未完成的请求仍然会回来并可能写进已经销毁的状态，除了取消请求，还要在回调里判空或加一个失效标记。

---

### Q07-011. Vue 的模板编译器做了哪些优化？静态提升、block tree、patch flag 分别解决什么问题？

**考察点**：模板编译，静态提升 hoistStatic，block tree，patch flag，v-once 与 v-memo，编译缓存

**参考答案**

先给结论：Vue 3 的编译器做的是把模板变成一棵带优化标记的 VNode 树。三个核心优化各管一件事：静态提升消灭"每次渲染都要重新创建的静态节点"，block tree 消灭"每次 patch 都要遍历的静态子树"，patch flag 消灭"每次 patch 都要 diff 的 props"。共同目标是缩小 diff 范围，但没有取消 diff——这正是 Vapor Mode 想做的事。

静态提升（hoistStatic）：模板里不含动态绑定的节点（纯文本、纯静态属性）会在编译期被提到渲染函数外层，成为模块级常量，渲染时复用同一个 VNode 对象而不是重新创建，效果是渲染函数里少了一批创建调用。判断依据是节点及其子树内没有任何动态绑定（`:`、`@`、`v-if`、`v-for`、插值等）。`v-once` 是显式版本。配合 patch flag 里的 HOISTED 标记，patch 阶段遇到被提升的节点会直接跳过。

block tree（块树）：传统做法是渲染函数返回一棵完整 VNode 树，patch 时必须遍历整棵树才能找到动态部分，因为结构上没法"跳过"静态子树。block 的思路是把动态节点收成一条扁平的链（父 block 指向子 block），每个 block 只包含自己和动态后代，静态子树被折叠在动态节点的 props 里；patch 时只遍历 block 链，遇到静态内容直接跳过。这就是编译产物里 `createBlock`、`openBlock` 这些调用的来源。

patch flag（补丁标记）：给每个 vnode 打位标记，标明哪些 props 需要更新。动态 class 打 CLASS 标记，动态文本打 TEXT 标记，事件绑定打 PROPS 标记，组件带动态 props 打 FULL_PROPS。patch 阶段读到这个 flag 就只走对应分支（patchClass、patchEvent、patchDOMProp），不走通用的全量比对。优化组合起来的效果是：典型列表页的 patch 阶段实际参与比较的往往只有文本内容和少数几个属性。

其他值得知道的编译器行为：`v-memo` 可以手动指定依赖数组，依赖不变就跳过这个子树的更新；`v-if` 各分支里的静态部分也会被提升；同样的模板字符串编译结果会被缓存（SFC 编译产物还会进构建工具的缓存目录），这是 SFC 首次加载慢的一个来源，也是构建插件做持久化缓存的原因；scoped CSS 依赖编译期给元素加 data-v 属性并改写选择器。

边界与坑：编译器按语法而不是运行时语义判断静态。`{{ 1 + 1 }}` 这类可常量求值的表达式会被当作静态内容提升，之后即使相关状态变化也不会重新求值；方法调用不会被提升，但每次组件重渲染都会重新调用一次，所以方法里读到的响应式值必须是通过 ref/reactive 暴露的，而不是靠闭包捕获的局部快照。另一个坑是 `v-once` 与 `v-memo` 的缓存不随外部状态失效，写代码时要清楚它们的失效条件。

**面试官追问**
- 静态提升和 `v-once` 有什么区别，分别适用于什么场景？
  - 回答：结论：静态提升是编译器自动判定的，v-once 是作者显式声明的。原理上，静态提升的判定条件是节点及其整棵子树里没有任何动态绑定，编译期就能确定，提到渲染函数外层成为模块级常量，每次渲染复用同一个对象；v-once 则是在有动态绑定的子树里，作者主动要求这段内容只渲染一次。落地上纯粹静态的说明文字、图标、纯样式容器交给自动提升即可，不用手写 v-once；v-once 适合混在动态内容里、且业务上确定不再变化的那一小块。边界是 v-once 的缓存不会因为外部状态变化而失效，写错了要手动改 key 才会重新渲染。
- 为什么 patch flag 不能完全替代 diff？如果它能，Vue 就不用 VDOM 了。
  - 回答：结论：因为 patch flag 只描述哪些 props 要更新，不描述树的哪部分还是原来那个节点。原理上，判断一个节点能否复用、要不要移动、要不要重建，靠的是节点类型与 key 的比对，这属于结构层面的信息，patch flag 这套位标记表达不了；它能省掉的是 props 的逐个比较，省不掉的是要在树里找到对应位置这一步。落地如果一个列表里结构频繁变化，靠加 patch flag 没有用，要靠 key 保证复用正确。边界是 Vue 的做法是两者叠加——block tree 把要遍历的范围缩到最小，patch flag 再把每个节点的比较缩到最小，但遍历本身仍在，这正是 Vapor 想省掉的那一层。
- 模板里写 `{{ formatDate(date) }}` 和 `{{ date }}`，重渲染行为有什么区别？编译器分别怎么处理？
  - 回答：结论：两者在重渲染时都会重新求值，但前者每次都调用方法、后者是文本绑定，编译器处理不同。原理上，编译器会识别出可以常量求值的表达式并提升，但方法调用不属于可静态求值的范畴，所以 formatDate(date) 不会被提升，每次组件重渲染都会再调一次；date 是插值，走动态文本绑定，patch 时只更新文本节点。落地要注意方法调用会读到什么：它读到的是响应式源就仍会被追踪，读到闭包里的快照就永远不会更新。边界是把格式化这种纯计算放进 computed 或方法都行，但别在方法里做请求或改状态，那是副作用，会跟着每次重渲染重复发生。

---

### Q07-012. Vue 的 Patch 算法和 diff 策略是什么？keyed 和 unkeyed 有什么区别？大列表更新为什么会慢？

**考察点**：双端 diff，keyed diff，sameVnode，最长递增子序列，block tree 与 patch flag，key 的选择

**参考答案**

先给结论：Vue 3 的 patch 是"同层比较加双端头尾比对加最长递增子序列"的经典算法。keyed diff 通过 key 精确匹配节点，unkeyed diff 靠同位置同类型比较。核心目标不是"最少 DOM 操作"，而是"让结构对齐且 DOM 操作尽量少"——因为 DOM 的移动和重排代价远高于 JS 里的比较。

整体流程上，patch 是同层比较，不跨层，因为 DOM 是树形结构，跨层搬动需要大量操作。第一步判断 `n1.type === n2.type`（加上 key 相同才认为是同一个 vnode，可以复用而不是重建），类型不同就整体替换。

keyed diff 的核心步骤：第一步头尾比对，从头部比较 oldStart/newStart、尾部比较 oldEnd/newEnd，相同就复用并把指针向内收缩，这一步顺手解决头部插入、尾部插入、尾部删除等常见情况。第二步同位交叉比较，若头部都没匹配上，先看 oldStart 能否与 newEnd 复用、oldEnd 能否与 newStart 复用，对应"元素被移到另一端"的情况。第三步快速尾部扫描，用旧序列尾部的 key 集合去新区间做一次命中检查，若全部命中则直接按新顺序移动复用，不进入慢路径。第四步最长递增子序列（LIS），这是最核心的一步：新序列与旧序列没有公共头尾时，需要把旧节点映射到新位置，算法对新序列的旧索引算一次最长递增子序列，LIS 中的节点相对顺序不变，只需移动即可，不在 LIS 中的节点需要移动，移动次数等于旧序列长度减去 LIS 长度。Vue 的实现很巧：把不在 LIS 中的旧节点在数组里标记为 undefined，然后在新序列上遍历，遇到 undefined 就把对应旧节点用 insertBefore 插到锚点之前。

LIS 的意义是最小化 DOM 的 insertBefore 调用次数。insertBefore 是昂贵的 DOM 操作，会触发浏览器的节点移动以及后续样式重算，所以减少移动次数是性能关键。

unkeyed diff 没有 key，只能按索引和类型比较：oldStart 和 newStart 类型一样就复用。后果是列表中间插入一项时，后面所有项的复用都会错位——Vue 会复用同一 DOM 节点改写内容，代价是每个被复用的节点都要更新文本和属性；而 keyed 的做法是大部分节点原样不动，只移动必要的几个。

keyed 什么时候更差也必须讲：列表完全整体替换（key 全变）时，keyed 要做 LIS 计算和大量 insertBefore，可能比 unkeyed 的"直接改文本"更慢；列表项结构复杂且大部分都变时收益也下降；keyed 本身还有计算 key、维护映射表的 CPU 与内存开销。

key 的常见错误有三类。用 index 做 key：在列表中间插入、删除或排序时会导致节点复用错位，表现是输入框内容串到别的行、动画错乱。index 只在列表永不重排永不删除的静态场景下才安全。用随机数或时间戳做 key：每次渲染都变，等于没有 key，还额外制造销毁重建。key 重复：Vue 会报警告且行为不确定。

性能判断方法：打开 DevTools Performance 面板录制一次列表更新，看 Recalculate Style 与 Layout 的时长，并数一下更新时有多少个 DOM 节点被移动。一个上千行、每行几个响应式绑定的表格，如果每次更新都要全量重排，通常是 key 或数据结构的问题，而不是框架的问题。

**面试官追问**
- LIS 算的是最长严格递增子序列还是非严格递增？用非严格会出什么问题？
  - 回答：结论：算的是最长严格递增子序列。原理上，keyed diff 把新旧序列的 key 映射成旧索引，新序列的旧索引序列里，递增的那些节点相对顺序不变、只需要移动，其余节点必须移动；用非严格递增会把相等或倒序的旧索引也算进顺序不变的那一组，于是本该移动的节点被判定为原地不动。落地表现是 DOM 顺序和数据顺序对不上：内容没错但排列乱了，列表里出现行错位、选中项跑位。边界是这个 bug 只在特定排序和重复 key 组合下出现，测试里要覆盖从中间插入、删除和重排三种操作，否则容易漏过去。
- key 用 index 在什么场景下是安全的？给出一个可操作的判断标准。
  - 回答：结论：只有列表永不重排、永不删除、永不插入的静态场景才安全。原理上，key 的作用是告诉 diff 算法这是同一个逻辑项，用 index 当 key 时，位置变了就意味着 key 变了，算法会认为这是两个不同的项而重建节点，节点里维护的内部状态——输入框的值、局部勾选、动画进度——就会串到别的行。落地上我给团队的可操作标准是：看排序或筛选之后用户是否仍期待这一行跟着这条数据走，如果期待就必须换成稳定业务 id。边界是分页、tab 切换、树形结构展开收起这些看起来像静态列表的场景其实会重排，也要用 id。
- Vue 自身提供虚拟滚动吗？一万行表格你会怎么设计？
  - 回答：结论：Vue 核心没有内置虚拟滚动组件，得自己实现或引入虚拟列表方案。原理上，一万行如果全量渲染，瓶颈通常不在 diff 而在 DOM 节点数量和内存上，浏览器为上万个元素做布局和样式计算才是真正的开销；虚拟滚动的思路是只渲染可视窗口加少量缓冲，其余用占位高度撑开。落地上我会用固定行高加偏移量定位，行高不齐的场景要维护高度缓存，配稳定的业务 id 作 key，同时把列宽和排序状态提到虚拟列表之外。边界是表头表尾的吸附、选中行、键盘导航都要单独处理，搜索定位到某行这类操作在虚拟滚动下需要额外的滚动到索引能力。

---

### Q07-013. 组件通信有哪几种方式？props、emit、v-model、slot 各自适合什么场景？

**考察点**：props 单向数据流，emit 事件，defineModel，v-model 多绑定，slot 内容分发，attrs 透传

**参考答案**

先给结论：Vue 的组件通信是"单向数据流加内容分发"的组合。props 向下、emit 向上、slot 把父组件的内容和结构交给子组件决定怎么摆、v-model 是 props 加 emit 的语法糖。边界清楚时组件最好维护；混用（比如既用 v-model 又用 slot 传同一份数据）就会出现两个真相来源。

props 向下：父传子。传值用 `:prop="value"`；回调函数也可以直接作为 prop 传（函数类型 prop 是 Vue 里的常见模式，表单组件常把 onChange 当 prop 传下去）。边界是不能直接给 props 赋值（会告警，且父状态不会因此更新）；改 prop 的正规做法是发 emit 让父改，或者本地维护派生副本（computed 加本地 ref 的组合），后者要处理"父组件改回来"的同步问题。

emit 向上：子触发父的行为。`defineEmits` 声明事件名和 payload 类型。本质是"父把函数当 prop 传进来，子调用它"，Vue 把它做成了更明确的事件语义。命名上，组件内原生事件是 onXxx，自定义事件建议用动词短语（submit、change、remove），除非它就是 v-model 的约定，不要随便占用 `update:xxx`。

v-model：本质是 `modelValue` prop 加 `update:modelValue` 事件。Vue 3.4 起支持多个 v-model（`v-model:title`、`v-model:visible`），每个对应一个 prop 和一个 update 事件。`defineModel()` 宏是 3.4 引入并稳定下来的写法：

```vue
<script setup>
const model = defineModel()            // 双向绑定
const title = defineModel('title')     // 具名 v-model:title
</script>
```

`defineModel` 带来两个便利：一是省掉手写 prop 加 emit 的一对代码；二是它返回的是可写 ref，父组件传下来的新值会同步到本地，本地修改也会 emit 出去——这解决了大量手写实现的同步 bug。要注意它有"回弹"特性：本地改了之后如果父组件没有回传新值，本地值会被改回来，乐观更新场景要清楚这一点。

slot 是 Vue 里最独特的能力，也是 React 里最难等价实现的（React 靠 children、render props、组合）。它让子组件拥有结构控制权，同时复用父组件的数据与状态。传一段内容用默认插槽，按名字分发用具名插槽，把子组件的数据交给父组件的渲染逻辑用作用域插槽，父组件完全接管渲染用 scoped slot。

什么时候用哪个：父传子的数据用 props；子触发父的行为用 emit（或把回调当 prop）；父要读写子的内部状态用 v-model；父要提供一段结构给子渲染用 slot；跨多层、且不属于业务数据流的东西（主题、当前用户、locale）用 provide/inject。

常见反模式有三个。一个组件同时用 v-model 和 slot 传同一个值，形成两个真相来源。用 props 传一堆布尔开关（isBig、isSmall、isPrimary），应该改成 variants 之类的配置对象或用 slot。子组件直接改父传来的对象内部属性——Vue 只对"直接给 props 赋值"告警，对深层属性修改不告警，所以这会静默破坏单向数据流，这是很多人踩的坑。

**面试官追问**
- 子组件直接修改 props 对象的内部属性，Vue 会警告吗？为什么这仍然是坏味道？
  - 回答：结论：不会警告，但这仍然是坏味道。原理上，Vue 只对给 props 整体赋值这一种情况发警告，因为那是最直白的破坏单向数据流；改内部属性时代理层面看不出意图，框架无法区分我只是想改个内部字段和我在偷偷改父的状态，所以选择了沉默。落地我会把这类改法列成禁止项，改成发事件让父组件去改，或者在子组件内部维护一份派生副本并在父组件传值变化时同步回来。边界是这类 bug 的杀伤力在于父组件重渲染时会把值覆盖回去，界面上出现改了又跳回去的诡异表现，且不会报任何错，排查时极难定位。
- 多个 v-model 的实现原理是什么，和单个 v-model 差别在哪？
  - 回答：结论：单个 v-model 是 modelValue 属性加 update:modelValue 事件，多个只是把名字参数化。原理上，编译器遇到 v-model:title 会展开成 title 属性和 update:title 事件，两者一一对应；defineModel('title') 返回一个可写的 ref，父组件传下来的新值会同步进这个 ref，本地改它又会发事件通知父组件。落地上我会用 defineModel 承接所有双向绑定，这样父子同步由框架保证，不容易漏掉某一侧；手写的版本最常见的问题就是父子两边各写一套，只改了一边却以为已经同步。边界是 defineModel 有回弹特性，本地改了但父组件没回传新值时，本地值会被改回去，乐观更新场景要清楚这个约定。
- 一个组件既需要父传数据又需要父传结构，slot 和 props 怎么分工？
  - 回答：结论：数据和配置走 props，结构和内容走 slot。原理上，props 是给子组件的输入，slot 是把内容怎么摆的决定权交给子组件；两者职责正交，混着用同一份数据就会冒出两个真相来源——一边 props 变了、slot 里却用的是另一份从父组件闭包里读的值，界面会自相矛盾。落地上我会按数据从哪来、形状由谁定来分工：字段、开关、配置对象用 props；表格列、卡片内容、页脚这些结构用 slot。边界是 slot 里的作用域插槽如果又去读父组件的同一份数据，就等于绕过了 props 这条契约，把两套传参路径接到了一起。

---

### Q07-014. 插槽有哪几种？作用域插槽是怎么编译出来的？它的性能边界在哪？

**考察点**：默认插槽，具名插槽，作用域插槽，动态插槽名，编译产物差异，性能边界

**参考答案**

先给结论：Vue 的插槽分三类：默认插槽、具名插槽（按 name 分发）、作用域插槽（子组件把作用域对象传给插槽内容，让父组件的渲染函数拿到子组件的数据）。作用域插槽在编译产物上和其他插槽有本质区别：它不是一段静态内容，而是一个函数。

默认与具名插槽的写法是父组件写内容、子组件决定位置：

```vue
<!-- 父组件 -->
<template>
  <Card>
    <p>默认内容</p>
    <template #footer>
      <button>确定</button>
    </template>
  </Card>
</template>
```

```vue
<!-- 子组件 -->
<template>
  <div class="card">
    <slot />
    <slot name="footer">
      <button>默认确定</button>   <!-- fallback：父没提供时显示 -->
    </slot>
  </div>
</template>
```

具名插槽必须用 `<template #name>` 语法，不能把内容直接写在子组件标签里（那样会被当作默认插槽）。fallback 内容是插槽没被提供时的兜底，很实用。

作用域插槽是子组件把数据传给插槽内容：

```vue
<!-- 子组件 List -->
<template>
  <ul>
    <li v-for="(item, i) in items" :key="item.id">
      <slot :item="item" :index="i">{{ item.text }}</slot>
    </li>
  </ul>
</template>
```

```vue
<!-- 父组件 -->
<template>
  <List :items="data">
    <template #default="{ item }">
      <strong>{{ item.title }}</strong>
    </template>
  </List>
</template>
```

编译产物差异是本题的技术分：普通插槽内容被编译成父组件渲染函数里一段创建 VNode 的代码，作为 children 传给子组件；作用域插槽则被编译成一个函数（编译形态类似带上下文绑定的包装函数），挂在 children 对象上作为 `slots.default`。子组件渲染时调用这个函数并传入自己的作用域参数，从而拿到 item 和 index。

这个差异带来几个实际后果。第一，作用域插槽的内容是延迟渲染的，它在子组件的作用域位置执行；同时父组件的渲染上下文依然可访问，编译产物里那层上下文绑定就是为此存在的，它让当前渲染实例能正确切换。第二，具名动态插槽 `v-slot:[dynamicName]` 的插槽名是动态键，编译时按表达式求值。第三，有多个具名插槽时不能混用 default。

性能边界要说清楚。作用域插槽让子组件每行调用一次父的渲染函数，列表有一万行且每行都有插槽时，父组件的一次重渲染会产生上万次插槽函数调用，所以大数据表格里慎用逐行作用域插槽，通常改成传数据让子组件自己渲染，或者用虚拟列表。普通插槽内容是父组件渲染时创建 VNode 传给子组件，子组件更新时如果该插槽没变可以复用；作用域插槽则每次父重渲染都会产生新的函数引用，导致子组件无法跳过这块更新，所以作用域插槽对引用稳定性更敏感。一个常见优化是把插槽内容包成稳定的组件，或用 `v-memo` 手动指定依赖。

还有两个容易踩的点。插槽内容编译在父组件的作用域里，scoped 样式带的是父组件的 data-v 标识；子组件想给插槽内容加样式要用 `:slotted()` 选择器。插槽内容里的 ref 指向的是父组件作用域里的元素，虽然物理上在子组件的容器内，取 DOM 时顺序容易出错。

**面试官追问**
- 作用域插槽在编译产物上为什么必须是个函数？如果编译成 VNode 数组会怎样？
  - 回答：结论：作用域插槽的本质是子组件在渲染时调用父组件的函数并传参，所以只能是函数。原理上，编译成 VNode 数组就把创建时机固定在了父组件渲染那一刻，而作用域数据（当前项、索引）要到子组件渲染时才知道；函数形态让子组件拿到数据后再回调父组件的渲染上下文，那层上下文绑定就是为此存在的。落地上我会在设计组件时确认插槽内容是否需要在子组件的循环或条件里才实例化，需要就必须是作用域插槽。边界是函数形态带来性能和引用稳定性的代价，父组件每次重渲染都会产生新的函数引用，子组件无法跳过这块更新。
- 插槽内容里的 ref 指向哪个组件实例？用 `:slotted()` 写样式要注意什么？
  - 回答：结论：ref 指向父组件作用域里的元素，因为插槽内容是在父组件的渲染上下文中编译和执行的，虽然物理上被渲染在子组件的容器里。原理上，组件树和 DOM 树是两回事，插槽内容在组件树里属于父组件，所以模板引用和 ref 解析都按父组件算。落地上取 DOM 时要注意顺序，父组件里 ref 的数组顺序反映的是父模板中的书写顺序，而不是最终在 DOM 里的先后。边界是样式：插槽内容带着父组件的作用域标识编译，父组件的 scoped 样式能命中它，而子组件想给插槽内容加样式必须用 :slotted() 选择器，普通的后代选择器选不中。
- 在一万行的表格里用作用域插槽，性能会怎么变，你会怎么改？
  - 回答：结论：父组件一次重渲染会产生上万次插槽函数调用，开销被放大到不可接受。原理上，作用域插槽让子组件每渲染一行就调用一次父的渲染函数，一万行就是一万次；而且每次父重渲染都会产生新的函数引用，子组件无法跳过这块更新，整张表的渲染成本全压在父组件上。落地上我会改成传数据让子组件自己渲染，把格式化逻辑放进子组件内部；或者改用虚拟列表只渲染可视区。边界是父组件里那些和表格无关的状态更新也会触发整表重渲染，所以切分组件边界时要把表格单独拆成一个组件，让它只依赖必要的数据。

---

### Q07-015. provide/inject 适合什么场景？它的边界在哪里？

**考察点**：provide/inject，响应性传递，InjectionKey，隐式耦合，SSR 串号，与 Pinia 的取舍

**参考答案**

先给结论：provide/inject 解决的是"跨多层组件传递同一份上下文"，它把父子链变成祖先到后代的直连。正确用途是与组件树结构绑定的上下文（主题、i18n、当前登录用户、表单的分组配置），而不是业务数据总线。误用最大的代价是组件与祖先之间产生隐式依赖，组件变得无法独立复用和测试。

机制上，`provide(key, value)` 在当前组件实例上登记键值，后代用 `inject(key, default)` 向上查找。查找沿组件树自下而上：后代先查自己的父级，逐级上溯直到找到提供者。所以如果中间有一层也 provide 了同一个 key，下游拿到的是最近的那个——这既是特性（可覆盖）也是坑（覆盖关系是隐式的）。key 通常用 Symbol 避免命名冲突：

```ts
// keys.ts
export const ThemeKey = Symbol('theme') as InjectionKey<Ref<Theme>>
// provider
provide(ThemeKey, themeRef)
// consumer
const theme = inject(ThemeKey, defaultTheme)
```

响应性方面：provide 的是 ref 或 reactive 对象时，inject 拿到的是同一个引用，修改会被追踪。provide 的是普通对象时，inject 之后修改不会触发任何更新——这是最常见的"provide 了但不响应"的困惑。`inject` 应该在 setup 的同步阶段调用；异步 setup 里 await 之后再调用会失去组件实例上下文并触发警告。

边界与坑要讲全。第一是隐式耦合：消费者没有 props 声明就知道自己依赖了某个祖先，组件单测时必须手工 provide 一份 mock，换一个宿主可能就失效；组件层次一深、团队一大，这类问题会持续消耗排查时间。第二是注入失败是静默的：拿不到时返回默认值或 undefined，组件可能渲染出一个空壳却不报错，所以关键注入应当提供明确默认值或做断言。第三是类型：默认 inject 不带类型约束，用 `InjectionKey` 这样的类型化 key 才能同时约束 key 和值类型。第四是它不是全局状态管理：全局 store 在子树卸载时难以清理、难以跨根组件通信、难以做持久化和 devtools 时间旅行，它能做但不该。第五是 SSR：每次请求都必须重新 provide，否则会把上一个请求的状态串到下一个请求，这是 SSR 下的经典串号问题。

替代方案要给出判断标准：跨层级的业务数据用 Pinia（可时间旅行、可持久化、有插件生态）；只跨一层就用 props；只是"命令式调用祖先"就用 expose 加 ref；纯粹的跨层通知用事件总线，但必须考虑监听解绑。

**面试官追问**
- provide 的值是普通对象和是 ref，inject 之后的响应性差别是什么？
  - 回答：结论：provide ref 或 reactive 对象时，inject 拿到同一个引用，修改会被追踪；provide 普通对象时，inject 之后修改不触发任何更新。原理上，inject 本身只是取值，不会为普通对象建立依赖——依赖是在读取它的响应式属性时才登记的，普通对象里没有响应式属性，自然也就没有订阅关系。落地上我会在 provide 时一律传 ref，即使消费方当前只读，这样将来改成写的时候不需要改上游。边界是改的是普通对象的内部字段时，即使下游组件重渲染了，读到的也可能是缓存下来的旧值，表现为数据明明改了但界面不动，这类问题排查起来很费时间。
- 同一个 key 被多层 provide，下游拿到哪个？上游组件卸载后这个 provide 会怎样？
  - 回答：结论：下游拿到的是最近那个提供者的值，查找沿组件树自下而上逐级上溯，先命中谁就是谁。原理上，inject 的查找是从消费者自身开始向父级逐级上溯，遇到第一个匹配的键就停止，所以离得近的覆盖离得远的，这是设计上的可覆盖语义。落地如果我确实想全局统一而不是就近覆盖，会用更明确的机制，比如 Pinia 或者把键设计成分层的。边界在上游卸载之后：provide 登记在组件实例上，实例没了这条记录就没了，下游会退回到默认值或拿到 undefined，所以关键注入必须给明确默认值或做断言，否则是静默的空壳。
- 在 SSR 项目里用 provide 传递用户信息，怎么避免请求之间串号？
  - 回答：结论：每次请求都要在这次请求新建的组件树实例上重新 provide，不能跨请求复用实例或模块级单例。原理上，SSR 下服务端的组件树是按请求创建的，如果把用户信息放在模块顶层变量里，或者复用同一个应用实例，所有并发请求会共享同一份可变状态，后一个请求就可能看到前一个用户的数据，这是安全漏洞级别的问题。落地上我会把用户信息放进请求上下文对象，在应用创建时通过 provide 注入，并保证这个上下文随请求结束被丢弃。边界是这类问题在低并发下测不出来，要用并发压测或直接在测试里模拟两个请求交错来验证。

---

### Q07-016. Pinia 的状态应该怎么设计？持久化怎么做才不会翻车？

**考察点**：Pinia setup store，状态设计原则，规范化，派生状态，持久化插件，schema 迁移，SSR 水合

**参考答案**

先给结论：Pinia 是 Vue 官方的状态管理方案，它的核心不是"提供一个全局 store"，而是把状态的作用域从"模块"变成"store 定义"——一个 store 就是一个显式的、类型化的状态容器。设计第一原则是：能被 props 传下去的状态，就不要放进 store，store 只承载真正跨页面跨层级共享的状态。

状态设计的判据有五条。第一是单一来源：同一份数据不要同时存在于组件本地 state 和 store 里，常见病是 store 里有 user、组件本地又存了一份 userName，两个真相来源必然不同步。第二是按业务域拆而不是按页面拆，store 按领域划分（user、cart、order），同一个业务对象会出现在多个页面。第三是规范化：列表用 `{ byId: {}, allIds: [] }` 而不是数组，好处是按 id 更新是常数复杂度，并且天然避免了"同一对象在多处引用，一处修改全局受影响"的坑，代价是代码更啰嗦。第四是可派生的不要存：能从已有状态算出来的（比如未读数）用 getter 算，不要单独存一份去手动同步。第五是区分服务端状态和客户端状态：服务端数据本质是缓存，有过期和失效语义；客户端状态是本地的，硬塞进同一个 store 会让"什么时候该重新拉"说不清楚。

setup store 是推荐写法，因为它与组合式函数同构、可组合、类型推导好：

```ts
export const useCartStore = defineStore('cart', () => {
  const items = ref<CartItem[]>([])
  const coupon = ref<string | null>(null)

  const total = computed(() => items.value.reduce((s, i) => s + i.price * i.count, 0))
  const count = computed(() => items.value.length)

  function add(item: CartItem) {
    const exist = items.value.find(i => i.id === item.id)
    if (exist) exist.count += 1
    else items.value.push(item)
  }
  function clear() { items.value = []; coupon.value = null }

  return { items, coupon, total, count, add, clear }
})
```

注意 setup store 返回的是 ref 本身，Pinia 会自动解包；用选项式写法则要在 state 里返回 state 对象、getter 里用 this。

持久化有六个坑要讲清。第一，不要持久化派生数据，total 是算出来的，持久化它会在版本迭代后出现旧格式残留。第二，必须带版本号并写迁移函数：存储里存一个 schema version，改结构时按版本迁移，否则老用户刷新拿到不兼容的 state 直接白屏，这是最容易翻车的地方。第三，不要持久化敏感信息，token 和隐私数据放 localStorage 有 XSS 风险，至少要明确"被 XSS 读到就算泄露"这个假设。第四，SSR 必须区分服务端与客户端：localStorage 在服务端不存在，持久化插件只能在客户端执行；服务端渲染的初始 state 要通过 Nuxt 的 payload 之类的机制传给客户端，否则会出现首屏无数据、客户端再拉一次、界面闪烁。第五是写放大：每次 state 变化都同步写 localStorage 会造成主线程抖动，localStorage 是同步 API，大对象写入会阻塞主线程，应该做防抖并在页面隐藏时批量写。第六是每个 store 要显式声明要持久化哪些字段，而不是整个 state。

Pinia 的其他能力：store 之间可以互相调用，devtools 的时间旅行依赖 state 快照，所以 state 必须可序列化，不要把 DOM 节点、类实例放进 state；插件机制可以统一做持久化、埋点和日志；store 本身适合单测——在测试里直接调用 store 实例的方法，不需要 mock 整个应用。

**面试官追问**
- 为什么说"能 props 传的状态不要进 store"？给一个具体的反例。
  - 回答：结论：store 的作用域是全应用，进 store 等于把一个页面私有的状态开放给所有页面读写，误用和冲突的风险都被放大。原理上，props 把状态的可见范围限制在父子链上，边界清晰；store 则是全局单例，任何模块都能拿到它、也能改它，出问题时很难定位是谁改的。落地上我会拿列表页的当前筛选条件做例子——它只服务这一页，进 store 之后别的模块可能顺手改掉它，页面行为变得不可预测。边界是如果某个状态确实同时被多处读写，或者需要跨路由保留，那就该进 store，判断依据是使用范围而不是状态本身有多复杂。
- 持久化的 schema 迁移怎么做？没有迁移机制会出什么问题？
  - 回答：结论：存储里必须带一个 schema 版本号，改结构时按版本写迁移函数逐级升级。原理上，持久化的数据是跨越版本存在的，而代码里的结构假设是会变的；没有版本号时，客户端读到旧结构的数据，运行时按新结构访问就会拿到 undefined 或类型不符的值，页面往往直接白屏。落地上我会给每个 store 声明要持久化的字段清单和版本号，读的时候先比对版本，低版本走迁移函数转换到当前版本再进内存，迁移函数要逐级写、保证任意旧版本都能升上来。边界是迁移失败要有兜底，宁可清空这份本地数据重新拉，也不要让页面卡在白屏。
- devtools 时间旅行要求 state 可序列化，把一个 class 实例放进 state 会发生什么？
  - 回答：结论：快照回放时拿不到等价对象，行为不可复现。原理上，devtools 的时间旅行依赖对 state 做可序列化的快照，class 实例的原型方法、闭包和内部私有字段都无法被完整地记录下来，回放时还原出来的只是一个壳。落地上我会把 class 实例改成普通数据加纯函数的组合：状态里只留可序列化的字段，需要实例行为时在组件或组合式函数里按需构造。边界是持久化场景下这个问题更严重——序列化会把实例悄悄降级成普通对象，方法丢失却没有任何报错，所以状态设计阶段就要把这条约束定下来。

---

### Q07-017. 组合式函数和自定义指令的抽象边界在哪里？什么时候不该抽象？

**考察点**：composable 设计约定，use 前缀，可解构返回，指令生命周期钩子，指令与组件的边界，过度抽象

**参考答案**

先给结论：组合式函数抽象的是状态与行为（有响应式数据、有生命周期），自定义指令抽象的是对 DOM 的命令式操作（聚焦、拖拽、权限移除、无限滚动加载）。两者的分界线是"这个逻辑是否需要 DOM 元素作为输入"。需要元素就做成指令更自然，主要在操作状态就做成组合式函数。

组合式函数的约定与设计要点：命名用 use 开头，让 ESLint 规则能识别"组合式函数调用"并做自动导入与依赖检查；返回值应该是可解构的原始值或 ref，而不是一个大对象，这样调用方能自由取用，内部状态用 ref 包住而不是 reactive，避免解构丢响应性；如果内部有 watch 或 computed，应提供停止的出口（返回 stop 方法或返回 effectScope），或者依赖 effectScope 让宿主组件卸载时自动清理；组合式函数本身应该是声明式的描述，副作用交给 watchEffect 之类的显式机制，而不是调用时立即发请求；输入参数尽量做成既支持 ref 又支持普通值的形态，Vue 3.3 之后可以用 `toValue` 统一处理 ref、getter 和原始值：

```ts
import { toValue, watchEffect, type MaybeRefOrGetter } from 'vue'

export function useCounter(source: MaybeRefOrGetter<number>) {
  const count = ref(0)
  watchEffect(() => { count.value = Number(toValue(source)) })
  const inc = () => count.value++
  const reset = () => { count.value = 0 }
  return { count, inc, reset }   // 可解构
}
```

自定义指令方面：生命周期钩子有 created、mounted、beforeUpdate、updated、beforeUnmount、unmounted，参数是 `(el, binding, vnode, prevVnode)`，`binding.value` 是绑定值、`binding.arg` 是参数、`binding.modifiers` 是修饰符。指令与组件的边界可以用一句话概括：指令是行为，组件是内容。需要渲染模板、提供插槽、包装样式的做成组件；只是让某个元素获得某种行为的做成指令。指令的局限是只能作用于元素、拿不到组件实例、不能复用模板结构；SSR 时与 DOM 相关的钩子在服务端不执行，必须为服务端提供降级处理。

什么时候不该抽象，有四种情况。第一是只用一次：为了"将来可能复用"而提前抽象是前端最常见的过度设计，代价是多一层跳转、一层命名、一份独立测试。判断标准是第二个使用点出现，或者逻辑本身复杂到需要独立测试和命名。第二是抽象层级不对：把业务强相关的逻辑抽成通用组合式函数，会得到一个带三十个布尔开关的万能函数，复杂度只是被转移了而没有降低。第三是过度碎片化：把两百行的表单逻辑拆成八个小钩子，调用方要自己拼装，反而更难读。第四是抽象泄漏：抽象应当隐藏实现细节，如果调用方必须知道"这个组合式函数必须在 setup 里同步调用"或"这个需要挂载后手动 start"，说明抽象没封好。好的组合式函数是调用即生效、卸载即停止。

判断流程可以给成一个可操作的顺序：先看是否需要 DOM（决定指令还是组合式函数）；再看是否有模板结构（决定组件）；再看是否有第二个使用点（决定抽不抽）；最后检查返回值是否可解构、副作用是否随宿主卸载而清理。

**面试官追问**
- 为什么 Vue 3 官方推荐用 use 前缀命名组合式函数，它带来了哪些工具链支持？
  - 回答：结论：use 前缀是给工具看的信号，让静态分析能认出这是一次组合式函数调用。原理上，Vue 官方为此提供了 ESLint 规则，识别出调用点之后可以做几件事：自动导入、依赖关系检查、以及在组合式函数里调用其他组合式函数时提示必须写在 setup 的同步阶段。落地上我会把这条写进项目的 ESLint 配置并在脚手架里统一模板化，新人写错命名能在保存时就报错。边界是它只覆盖命名约定，不能替代代码评审对抽象粒度的判断；名字叫对了但里面塞了三十个布尔开关的函数，工具一样不会拦你。
- 一个指令要读写组件状态该怎么设计？为什么不能直接访问 setup 里的变量？
  - 回答：结论：指令只能作用于元素，拿不到组件实例的作用域，所以状态必须通过绑定值传进去。原理上，指令的钩子参数是元素、绑定对象、虚拟节点这些渲染层的信息，它运行在 DOM 操作这一层，没有组件实例的上下文，也就无法访问 setup 里声明的变量。落地上我会让组件用 props 把数据交给指令、用 emit 把指令的结果回报上来，比如一个开关指令接收绑定值并在点击时发事件；组件状态本身仍由组件掌管。边界是指令拿不到组件实例也意味着没法直接调用组件暴露的方法，需要组件通过 expose 配合模板引用把能力递出来。
- 怎么判断一个逻辑该抽还是不该抽，给出一个可操作的判断流程。
  - 回答：结论：按四步判断：要不要 DOM、要不要模板结构、有没有第二个使用点、副作用能不能随宿主清理。原理上，前两步决定形态——需要元素就做指令，需要模板结构就做组件，剩下的是状态和逻辑才做组合式函数；第三步决定抽不抽，第四步决定封装是否合格。落地上我会先在需求所在文件里直白地写一遍，等第二个使用点出现再抽，抽完立刻补上返回值可解构和清理出口的检查。边界是将来可能复用不算使用点，提前抽象会把复杂度从一个地方搬到另一个地方而没有减少，这是前端最常见的过度设计。

---

### Q07-018. Teleport、Suspense、Transition 分别解决什么问题？边界在哪里？

**考察点**：Teleport 传送到 body，Suspense 异步依赖与 fallback，Transition 过渡钩子，内置组件的边界

**参考答案**

先给结论：这三个是 Vue 的内置组件，各自解决一个渲染结构与渲染时序上的问题：Teleport 解决 DOM 位置（内容渲染在别处，但逻辑上仍属于原组件树），Suspense 解决异步依赖的等待（数据就绪前显示降级内容），Transition 解决元素进出场（CSS 过渡与动画的生命周期编排）。

Teleport 的使用是 `<Teleport to="body"><div class="modal">...</div></Teleport>`。它解决的真实问题是弹窗、抽屉、下拉菜单需要挂到 body 下才能脱离父级的 overflow、transform、z-index 约束，否则会被父容器裁剪。关键边界是：DOM 位置变了，组件树关系没变。被传送的内容仍然是父组件的子组件，provide/inject、组件事件、`$parent`/`$root` 都按原组件树计算，但 DOM 事件仍然按真实 DOM 树冒泡——这两棵树不一致，正是很多诡异现象的来源。最常见的坑是 CSS：`.wrapper .modal` 选不中它，因为 DOM 上它不在 .wrapper 里；Teleport 的内容仍然带父组件的作用域样式标识，父组件的 scoped 样式能生效，但基于 DOM 结构的层级选择器不能。其他细节：to 可以是选择器、HTMLElement 或动态值，多个 Teleport 指向同一目标时内容按挂载顺序追加。

Suspense 解决的是"组件树里有异步依赖时，不希望子组件以半成品形态渲染"：

```vue
<Suspense>
  <template #default>
    <AsyncUser :id="id" />
  </template>
  <template #fallback>
    <Loading />
  </template>
</Suspense>
```

机制是 Suspense 等所有异步依赖完成后才挂载默认分支，等待期间渲染 fallback。边界要说清：Suspense 主要面向 async setup 组件，不是数据获取库驱动的流式 SSR；fallback 只覆盖"尚未挂载"阶段，不覆盖后续的异步更新——数据到了之后组件内部再发请求，Suspense 不再介入；Suspense 也不帮你做数据获取，它只是等 async setup 的 Promise。实践中很多团队会自己写一个异步边界组件统一"加载、错误、空"三态，因为 Suspense 只管加载不管错误。

Transition 编排进出场动画：`<Transition>` 处理单个元素或组件，`<TransitionGroup>` 处理列表。原理是 Vue 在过渡期间给元素加上进入前、进行中、进入后的 class，配合 CSS transition 或 animation 实现，并暴露 JS 钩子（before-enter、enter、after-enter、enter-cancelled、leave 等）。在 JS 钩子里必须显式调用 done 回调，Vue 才知道过渡何时结束。TransitionGroup 用 FLIP 技术处理列表移动：先测量位置，做 transform，再还原。

Transition 的边界：必须给元素唯一的 key，否则状态跟踪会错；过渡元素需要有确定的初始状态，display none 起步就没有过渡；Transition 只能包裹单个根元素或组件；忘记调用 done 会让过渡永远处于进行中状态，后续的进入和离开会错乱；appear 属性让首次挂载也有进入动画。

三者的共同边界是：它们是渲染层的编排能力，不解决数据管理。把它们和响应式、状态管理混在一起讨论就会失焦。

**面试官追问**
- Teleport 之后组件的 `$parent` 还是原来的父组件吗？父组件的 scoped 样式还能生效吗？
  - 回答：结论：$parent 还是原来的父组件，父组件的 scoped 样式仍然生效。原理上，Teleport 改变的只是 DOM 位置，组件树关系完全没变，被传送的内容仍然是父组件的子组件，provide/inject、事件冒泡路径都按组件树算。落地上要注意的是 DOM 树和组件树不一致带来的影响：事件在真实 DOM 上照常冒泡，基于 DOM 结构的层级选择器也选不中它，因为 DOM 上它已经不在父容器里了。边界是样式：被传送的内容带着父组件的作用域标识，父组件的 scoped 选择器能命中它，但子组件想给插槽或传送内容加样式需要用 :slotted()，这是两个方向的规则，不要混。
- Suspense 的 fallback 只在什么时候显示，组件内部后续的异步请求会再触发 fallback 吗？
  - 回答：结论：fallback 只在尚未挂载这个阶段显示，组件内部后续的异步请求不会再次触发它。原理上，Suspense 等的是异步 setup 组件返回的 Promise，全部依赖就绪后一次性挂载默认分支；数据到了之后组件内部再发请求，属于组件自身的生命周期，Suspense 已经退出了。落地上如果希望页面在二次请求时也有明确的加载反馈，得自己写状态而不是指望 Suspense。边界是 Suspense 只管等待，不管错误也不管空态，实践中很多团队会自己包一个统一处理加载、错误、空三态的异步边界组件，Suspense 只承担首次挂载前不要露出半成品这一件事。
- Transition 的 JS 钩子里不调用 done 会发生什么，怎么排查？
  - 回答：结论：Vue 不知道过渡什么时候结束，元素会一直停在进行中状态，后面的进出场跟着错乱。原理上，CSS 过渡由浏览器结束时触发 transitionend，Vue 得以据此推进状态机；而 JS 钩子接管后，结束时机只能靠钩子作者调用 done 回调来告知，不调用就等于这条状态永远等不到推进。落地上排查我会先看过渡 class 有没有正常加上又移除，再看钩子里是不是有提前 return 或者抛错——抛错会中断后续逻辑，done 就没人调了。边界是同一次过渡里如果既写了 CSS 过渡又写了 JS 钩子，要明确谁负责收尾，否则会出现状态推了两遍的情况。

---

### Q07-019. Vue Router 在 SSR 和 CSR 两种场景下分别要注意什么？

**考察点**：history 与 hash 与 memory 模式，导航守卫顺序，SSR 的 isReady，router 实例隔离，动态路由

**参考答案**

先给结论：Vue Router 的核心模型在两种场景下一致（路由表、当前路由、导航守卫、视图组件），差别在于服务端没有 URL 变更事件、没有 history 对象、渲染时机也不同。所以 SSR 下的 router 主要被"读取"而不是被"驱动"。

CSR 下的要点有四个。路由模式：history 需要服务端把未知路径 fallback 到 index.html；hash 不需要服务端配合，静态托管友好但地址带井号；memory 用于 SSR 或测试环境。导航守卫是异步的，`beforeEach` 可以返回 false 取消导航、返回路由对象重定向、返回 Promise；执行顺序是全局前置、路由前置、组件前置、全局后置、路由后置、组件后置，组件内的守卫由 `onBeforeRouteUpdate` 这类组合式 API 提供。动态路由和权限路由是最高频的坑：登录后按权限 `router.addRoute()` 添加路由，必须在 `await router.isReady()` 之后再添加，否则第一次导航时路由表还没建好，直接访问该 URL 会白屏。滚动行为、浏览器前进后退、配合路由 meta 控制 keep-alive 缓存也在这一层。

SSR 下的要点更多。第一，服务端没有 window 和 history，服务端必须用 `createMemoryHistory()` 而不是 `createWebHistory()`，后者在服务端会直接抛错。第二，服务端不会触发 popstate，导航要靠主动 `router.push(url)` 触发，而 push 是异步的，服务端必须 `await router.isReady()` 之后再 push 并等它完成，否则渲染出来的是空的路由视图——这是最常见的 SSR bug。第三，每个请求都要新建一个 router 实例，如果模块级单例化了 router，请求之间会共享当前路由，A 用户可能看到 B 用户的页面，这是安全漏洞级别的问题。第四，鉴权要在服务端做，服务端才有 session 和 cookie，不能只依赖前端守卫。第五，要处理 catch-all 路由并返回正确的 HTTP 状态码，SSR 的一个核心价值就是给搜索引擎返回真实状态码和内容。第六，客户端水合时必须与服务端的路由状态一致（当前 URL、路由参数），否则会出现 hydration mismatch。

选型层面：纯 CSR 服务端最简单但首屏白屏长、SEO 差；SSR 首屏快、SEO 好但服务端成本高且有 hydration 成本；SSG 对营销页和内容页最友好，CDN 直接命中；常见折中是营销页 SSG 加应用页 CSR，或者用增量再生成类的方案。Nuxt 这类框架把路由封装成了约定，但自定义路由场景仍要遵守上面服务端那几条。

**面试官追问**
- SSR 里为什么必须 `await router.isReady()`，不 await 会发生什么？
  - 回答：结论：不 await 就渲染，路由视图是空的，页面直接白屏。原理上，服务端没有 popstate，URL 变化不会自动触发导航，只能靠主动 push 触发，而 push 是异步的：路由表解析、守卫执行、组件解析都要走完，isReady 就是在等这个过程结束。落地上服务端渲染的入口要把创建实例、push 目标地址、等 ready 这三步串成异步流程，任何一步没等完就进入渲染，产出的就是空视图。边界是这只是服务端这一侧；客户端水合时路由状态必须和服务端一致，否则会出现 hydration 不匹配，所以 isReady 的时机要和首屏渲染的时机对齐。
- 服务端单例 router 会造成什么问题，怎么避免？
  - 回答：结论：并发请求会共享同一份当前路由状态，A 用户可能看到 B 用户的页面，这是安全漏洞级别的问题。原理上，router 实例内部持有当前路由、导航状态这些可变数据，单例化之后这些状态就在所有请求之间共享，而服务端每个请求的 URL 是不同的。落地上我会把 router 的创建放进一个工厂函数，每次请求调用一次拿到新实例，同时用 createMemoryHistory 而不是 createWebHistory，因为后者依赖浏览器的 history 对象，在服务端会直接抛错。边界是别只修 router：store、provide 出去的上下文、模块级的缓存变量同样是共享的，都要一并检查，否则修了一处还会在别处串号。
- 动态添加路由为什么必须在 isReady 之后，晚一点加会怎样？
  - 回答：结论：晚一点加，第一次访问那个 URL 会白屏。原理上，导航开始时 Vue Router 拿当前路由表去匹配地址，如果权限路由还没被加进来，匹配不到就是一条空记录，渲染出来是空的。登录后按权限动态加路由是常见做法，而鉴权信息通常要等用户信息回来才有，所以加路由的时机天然晚于路由表的首次建立。落地上我会把 addRoute 放在拿到权限信息之后、并且在 isReady 之后执行，同时提前准备好一条兜底的重定向或 404 路由。边界是动态加进来的路由还涉及 keep-alive 的 name 匹配和面包屑的路径信息，这些都得跟着注册，否则缓存不生效、导航栏显示也不对。

---

### Q07-020. hydration 是怎么工作的？不匹配（mismatch）是怎么产生和处理的？

**考察点**：hydration 原理，服务端客户端一致性，mismatch 成因与后果，key 不一致，无效 HTML，生产环境行为

**参考答案**

先给结论：hydration 的目标是复用服务端已经渲染好的 DOM，而不是重新创建它，这样才能同时拿到 SSR 的首屏速度和客户端的交互能力。它要求服务端和客户端的首次渲染结果完全一致；一旦不一致就出现 mismatch，Vue 在开发环境给出警告，生产环境则可能做局部修正甚至整块重建。

工作过程可以这样理解：服务端把组件树执行一次，产出 VNode 再转成 HTML 字符串；客户端下载 JS 后创建组件实例、执行 setup 和 render，本来会产出一棵新的 VNode 树，但在 hydration 模式下不做替换，而是把新 VNode 和已有的真实 DOM 做匹配，也就是走 patch 的 hydrate 分支：对每个节点复用真实 DOM 元素，只绑定事件、注入属性，并挂上响应式 effect 让后续更新走正常 patch；匹配成功的节点被"认领"，没有匹配上的真实 DOM 节点被移除，未匹配的 VNode 则被创建。

不匹配的成因是本题重点，要能逐条给出。浏览器扩展往 DOM 里插节点，破坏结构，表现为随机出现、只在特定环境复现。数据不一致：服务端渲染用的数据和客户端首次渲染用的数据不同，典型的是服务端有数据而客户端首屏还没拿到，或者时间戳、随机数、相对时间格式化在两端结果不同。列表用 index 做 key 且服务端与客户端的顺序不一致。不稳定的 HTML：服务端输出里有浏览器会自动纠正的结构，比如 table 里直接放 div、p 里嵌套块级元素，浏览器解析后的 DOM 与源字符串不一致。条件渲染依赖客户端能力，比如按 userAgent 渲染不同内容。随机或时间相关的内容直接参与首屏渲染。

后果要分环境说。开发环境 Vue 会打印警告并指出不匹配的位置，是最好的排查时机。生产环境不打印警告是有意为之（避免泄漏实现细节、增加包体积），此时 Vue 可能 patch 掉不匹配的子树、重新创建 DOM，这会丢失局部状态（输入框的值、滚动位置），并且这次重建本身有性能代价，整块不匹配时等价于客户端重渲染那块区域。

预防手段要落到具体做法。让两端首次渲染的输入一致：数据放服务端并随 payload 传给客户端，客户端首屏直接复用。不稳定内容延后：时间戳、随机数、相对时间这类每次渲染都不同的内容，放到 `onMounted` 之后再设置，不要参与 SSR 首屏。修 HTML 有效性：表格用组件库渲染而不是手写非法结构。保持 key 稳定且与服务端数据顺序一致。不要在 SSR 首屏访问浏览器 API，统一在 `onMounted` 里做。

怎么测也要给出来：可以在测试环境里分别调用服务端的渲染函数和客户端的渲染函数，比对两份 HTML 的差异，把差异作为断言；更实用的做法是在 CI 里对关键页面跑一次真实的服务端渲染加客户端挂载，捕获控制台的 mismatch 警告；再配合真实浏览器（Playwright 之类）加载 SSR 页面并监听控制台，把 hydration 警告当成测试失败条件，这样能覆盖到扩展之外的真实不一致。

**面试官追问**
- hydration 的性能成本主要在哪，它和"客户端重新渲染一遍"有什么区别？
  - 回答：结论：成本主要在认领已有 DOM——把新虚拟节点与真实 DOM 逐个匹配、复用元素、挂上响应式副作用，而不是重新创建 DOM。原理上，客户端重渲染要把整棵树重新创建出来再 patch，多了创建、销毁和替换三部分开销；hydration 直接复用服务端产出的节点，只做匹配和绑定。落地上衡量时我会对比首屏的 DOM 节点创建数和时间分配，看时间花在节点创建还是在样式计算上。边界是 hydration 省下的是创建成本，不是全部成本：匹配本身、事件绑定、挂响应式副作用都得做一遍，所以 SSR 的收益主要体现在首屏可见时间和 SEO 上，交互密集的页面后续还是要靠客户端更新。
- 开发环境有警告、生产环境没有，为什么这么设计？生产环境遇到 mismatch 会怎样？
  - 回答：结论：开发环境打印警告是为了指出不匹配的位置，生产环境不打印是刻意的取舍，遇到 mismatch 时生产环境可能把不匹配的子树 patch 掉甚至整块重建。原理上，警告内容会暴露组件结构、渲染细节这些实现信息，同时警告字符串会进包体，而生产环境用户拿到的是坏结果而不是警告，功能上必须能自我修复。落地上排查要靠开发环境和测试环境，线上只能靠监控。边界是整块重建会丢局部状态——输入框的值、滚动位置、展开的折叠态都会没了，用户感知是页面莫名其妙重置了一下，比直接报错更难解释。
- 怎么写一个测试来自动检测 SSR 场景下的 hydration mismatch？
  - 回答：结论：把控制台的 hydration 警告当成测试失败条件，在 CI 里对关键页面跑一遍真实的服务端渲染加客户端挂载。原理上，警告只在客户端真正完成水合时才产生，只比对两边渲染函数的输出覆盖不到那些由浏览器解析规则、扩展注入、随机值引起的差异。落地上我会用真实的浏览器引擎跑一次，把控制台消息收集起来做断言，警告文本出现就判失败。边界是这类测试比普通单测重、也更容易受环境影响不稳定，所以要限定在关键页面而不是全量跑；开发环境才有警告这一点也意味着测试必须跑在开发模式的构建下。

---

### Q07-021. Nuxt 的数据获取和渲染模式是怎么回事？它和纯 Vue 加 Vue Router 做 SSR 有什么不同？

**考察点**：useAsyncData 与 useFetch，payload 与水合，SSR/CSR/SSG/ISR 渲染模式，key 与去重，错误处理

**参考答案**

先给结论：Nuxt 把 Vue 应用的一个确定子集做成了约定式框架：文件路由、约定式数据获取、项目级渲染模式。它相比"Vue 加 Vue Router 再手写 SSR"的差别，主要在于把数据获取和渲染模式变成了项目级的配置，而不是每个页面自己搭。

数据获取方面，`useAsyncData(key, handler)` 在 setup 阶段发起异步操作，返回 data、pending、error、refresh、execute。它有两个关键特征：一是在 SSR 期间服务端也会执行这个 handler；二是执行结果会被序列化进 HTML 的 payload，客户端水合时直接复用、不再重复请求——这是避免 SSR 双重请求的核心。`useFetch(url)` 是 `useAsyncData` 加 `$fetch` 的语法糖，额外提供自动请求去重、参数变化时自动重新请求、以及基于 key 的缓存。key 的设计很重要：默认 key 由 URL 和参数推导，如果两处用同一个 key 调用而 handler 不同会互相覆盖，所以显式指定稳定 key 是最佳实践。`useState` 则把状态放进 Nuxt 的 payload，作用是跨组件共享且 SSR 安全。

去重与竞态方面，Nuxt 会在同一轮渲染里对相同 key 的请求去重，避免请求瀑布。错误处理上，`useAsyncData` 的 error 不会自动让页面返回 500，需要显式处理，只有 `createError` 才会触发错误页并设置正确的 HTTP 状态码，这是很容易漏的一步。

渲染模式有几种。SSR 是默认，每个请求服务端渲染 HTML，适合后台和电商详情这类交互页面。CSR（`ssr: false`）是纯客户端渲染，首屏是空壳，适合纯后台管理系统、SEO 无要求或强依赖浏览器能力的页面。SSG 在构建时预渲染静态 HTML，适合文档、营销页、博客，运行时不需要服务端，构建期要抓的数据也在那时抓。ISR 或混合模式让部分页面预渲染、运行时再生成，适合内容更新不频繁但需要一定新鲜度的页面。边缘与流式渲染把渲染推到更靠近用户的位置，降低 TTFB。

Nuxt 4.6 已经支持 Vapor Mode，这让 Nuxt 项目多了一个性能选项：应用可以开启 Vapor 获得更小的运行时和更快的更新，但它是可选项而不是默认行为。

取舍要给出成本：SSR 的成本在服务端，每个请求都要跑一遍渲染，CPU 与内存随并发上升，个性化页面还难以被 CDN 缓存；SSG 的成本在构建时，内容多时构建变慢，内容更新需要重新构建或用 ISR；CSR 的成本在用户体验，首屏空白加 SEO 差，但服务端最简单。常见策略是混合：营销页 SSG、应用页 SSR、少数纯工具页 CSR。

Nuxt 与手写 Vue SSR 的差别总结成五条：约定式路由替代手写路由表；数据获取内建 SSR 与 payload 复用，天然避免重复请求和 hydration mismatch；渲染模式在项目级配置而不是每页配置；内建双端兼容的代码约定但仍需自己判断；内建服务端层让部署形态多样。

**面试官追问**
- `useAsyncData` 的 key 重复使用会发生什么，为什么 key 这么重要？
  - 回答：结论：同一个 key 会命中同一份缓存和去重记录，两处用同一个 key 而 handler 不同会互相覆盖，拿到对方的数据。原理上，key 是这份异步结果在服务端序列化进 payload 和在客户端水合时寻址的唯一标识，它同时充当去重依据，所以它必须和请求一一对应。落地上我会给每个调用显式指定稳定的 key，把 key 和它对应的 URL、参数绑定在一起，参数变化时 key 也要跟着变，否则参数变了却命中旧缓存。边界是动态 key 一定要显式声明，否则默认从地址和参数推导，两处地址相同但参数处理不同的调用还是会撞车。
- SSR 模式下 `useFetch` 会在客户端再请求一次吗，为什么不会？
  - 回答：结论：不会再请求一次。原理上，SSR 期间服务端已经执行了 handler，结果被序列化进 HTML 里的 payload，客户端水合时这份数据已经在手，直接复用，不再发请求。落地上如果看到首屏发两次请求，通常是数据来源没走 useAsyncData 或 useFetch，而是自己在 setup 里直接调了请求函数，那份数据既不在 payload 里，也没法在水合时被复用。边界是这个结论有前提：客户端在 payload 之外触发的重新拉取，比如页面切回来需要刷新，或者参数变化触发的自动重新请求，都会真的再发一次请求，那是预期行为而不是缺陷。
- 一个页面既有大量静态内容又有强交互区域，你会怎么选渲染模式？
  - 回答：结论：按区块拆，静态区块预渲染，交互区块按需要选 SSR 还是 CSR，不要整页一种模式。原理上，整页一种模式会把最弱的那个约束强加到所有区块上：整页 SSR 会让纯静态的内容也付服务端的成本，整页 CSR 又让本来可以缓存的内容失去静态化。落地上我的常见折中是营销页和文档这类静态区块走预渲染直接由 CDN 命中，账户、订单这类需要实时数据的区块走 SSR，纯工具型、只跑在内部后台的区块用 CSR。边界是混排的前提是各区块的取数路径彼此独立，如果一个区块的数据依赖另一个区块在客户端才拿到的结果，就没法拆开预渲染。

---

### Q07-022. Vue 和 React 怎么选？Vue 3.6 的 Vapor 和 React Compiler、Solid、Svelte 5 分别走了哪条路？

**考察点**：框架选型，编译期优化与运行时响应式两种范式，Vapor 与 React Compiler 与 Solid 与 Svelte 5，团队与迁移成本，测试与工具链

**参考答案**

先给结论：Vue 和 React 的差别主要在心智模型与默认约定，而在"组件化加单向数据流加需要一个编译层"这三件事上已经高度趋同。真正值得展开的差异是优化发生在哪里：Vue 的传统路线是运行时响应式加编译期缩小 diff 范围，React 的传统路线是运行时协调加自动或手动的记忆化，而 Solid、Svelte 5 和 Vue 3.6 的 Vapor 走的是把更新尽可能推到编译期这条路。

范式 A 是运行时响应式（Vue 3.5 与 React 19.2 的默认）。组件函数在状态变化时重新执行，框架用 diff（Vue）或协调（React）比对新旧输出，把差异落到 DOM。优点是心智模型统一，"状态变了、组件重跑、diff"这一条规则解释所有行为，动态性强（运行时决定渲染什么完全没问题），调试直观。代价是每次更新都要重新生成一棵树再花 CPU 比对，Vue 的 patch flag、block tree 和 React 的 memo、useMemo 都是在这个框架内缩小工作量。

范式 B 是编译期优化（Solid、Svelte 5 的 runes、Vue 3.6 的 Vapor、React Compiler）。编译期分析出哪段 DOM 依赖哪个信号，生成细粒度更新代码：信号变了只更新那一个文本节点或属性，不重新执行组件、不生成中间树。优点是更新成本接近最小，没有中间表示，没有 diff。代价是心智模型分裂（要理解什么是响应式的、什么是普通的），动态能力受限，调试模型、测试工具、部分库对组件结构的假设需要适配，编译产物与源码的映射让报错栈不如原来直观。

逐个对比。Vue 3.6 的 Vapor 保留 Vue 的模板语法和 API，SFC 里按文件 opt-in，把模板编译成直接操作 DOM 的代码；与 Solid、Svelte 的区别是 Vapor 尽量保持 Vue 既有心智（模板加 ref/reactive 加 SFC），不引入"信号与普通值"的双语言，而 Solid 和 Svelte 5 明确要求区分 runes/信号与普通变量，这是它们换取极致性能付出的心智成本。React Compiler 的 v1 稳定版已随 Next.js 16 内置集成，它自动插入缓存让 React 跳过不必要的重渲染，但不改变 React 的运行时模型，协调、diff、hook 规则都在，只是减少了重渲染发生，所以比 Vapor 和 Solid 保守，兼容性最好、风险最低，收益上限也更低。Solid 从一开始就是信号加 JSX 细粒度绑定，没有 VDOM 概念，性能天花板高，但学习曲线陡、库的适配成本高。Svelte 5 的 runes 把状态显式化，编译器生成细粒度更新。

选型建议要给到什么时候用哪个以及什么时候两个都不该用。第一，团队与存量代码优先，团队熟悉度、现有代码库、招聘市场上的人力供给，通常比框架的极限性能更能决定项目成败，企业后台和已有 Vue 团队没有理由为了"Vapor 更快"而重写。第二，性能瓶颈的定位先于框架选择，绝大多数应用的性能问题在图片体积、请求瀑布、第三方脚本、长列表，这些跟框架无关，先测再选。第三，需要动态到极致的界面（运行时配置驱动的表单、schema 渲染、可视化编辑器）更适合运行时响应式，因为编译期优化很难摊平完全动态的结构。第四，需要极致性能或极小体积的营销页和嵌入组件，Svelte 5、Solid 或预渲染加孤岛架构是好选择。第五，两个都不该用的情况是：从零开始做一个高频交互的复杂应用却还没确定需求形态；或者团队已有大量代码和组件库，只因为听说新框架更快就想换——这时换框架的收益通常小于成本。混合是常态，同一产品里营销页用预渲染、内部工具用 Vue 或 React、嵌入式组件用轻量框架，是完全合理的决策。

还要提到两边都在补的短板，这说明差距在收敛：React 19.2 加入了 `useEffectEvent` 解决 effect 内读最新 props 的闭包问题，`<Activity>` 提供 visible 和 hidden 两种模式（hidden 时保持挂载并可预渲染），还有部分预渲染和 SSR 的 Suspense 边界；Vue 3.5 对应的是 `useTemplateRef`、`useId`、`onWatcherCleanup`、响应式 props 解构等。

Vue 3.6 与 Vapor 的状态必须说准：稳定线是 3.5.x（2026-09 为 3.5.43），3.6 处于 rc（3.6.0-rc.10，2026-09-30），Vapor Mode 是可选启用且未稳定，`<script setup vapor>` 与 `<template vapor>` 按文件启用，全 Vapor 应用用 `createVaporApp()`，混用需要 `vaporInteropPlugin`，渲染函数和 JSX 写的组件仍然是 VDOM 组件，Nuxt 4.6 支持 Vapor。所以生产上要么小范围灰度，要么等正式版。

测试与工具链也是选型的一部分：Vue 侧是 Vitest 加 Vue Test Utils，组件挂载后直接断言渲染结果和触发事件；React 侧主流是 Vitest 或 Jest 加 React Testing Library，强调从用户视角交互而不是断言内部状态。两边都有"测行为不测实现"的共同倾向，但 SSR 与 hydration 场景的测试在 Vue 侧需要自己搭服务端渲染对比，工具链成熟度上 React 生态更完整一些，这也是把 hydration mismatch 变成 CI 门禁更容易落地的原因。

**面试官追问**
- React Compiler 和 Vapor 的差别在哪，为什么一个说"编译器自动记忆化"、另一个说"编译期直写 DOM"，各自的兼容性风险是什么？
  - 回答：结论：两者省的不是同一段开销，兼容性风险也不同量级。原理上，React Compiler 在编译期插入缓存让 React 跳过不必要的重渲染，组件函数还是可能执行，协调和 diff 依旧发生，运行时模型没变；Vapor 直接把模板编译成操作 DOM 的代码，跨过了组件重渲染这件事，运行时模型被换掉了。落地选型上我会看兼容性敏感的代码有多少——依赖运行时动态结构、依赖 VNode 树做测试或快照、依赖 devtools 组件树的那些页面，在 Vapor 下都要重新确认。边界是 React Compiler 的收益上限低但风险小，Vapor 的收益上限高但改造和工具链成本都是全局的，两者不能按哪个更快直接比。
- 如果一个页面的瓶颈是首屏加载而不是交互响应，换框架有意义吗，该怎么定位？
  - 回答：结论：基本没意义。原理上，框架主要影响的是组件更新和数据绑定那一段耗时，而首屏时间通常由图片体积、请求瀑布、第三方脚本、字体和主包大小决定，这些和用哪个框架无关。落地上我会先用浏览器的 Performance 面板和构建产物分析把首屏时间拆开，看哪一块占比最大，再决定动哪里——很多时候换掉一个大图片或合并几个请求的收益远大于换框架。边界是有一个例外：如果首屏的瓶颈确实是渲染大量组件，比如首屏就有几千个节点的复杂表格或图表，那渲染模型本身就成了瓶颈，这时候才值得把框架算进候选方案。
- 什么样的界面结构是编译期优化难以处理的，遇到这类结构你会在框架里怎么解决？
  - 回答：结论：运行时才决定结构的界面最难摊平，比如后端配置驱动的动态菜单、按 schema 生成的表单、可视化编辑器。原理上，编译期优化要把哪里会变提前定死，而这类界面的节点数量、层级和分支运行时才知道，编译器无从下手。落地上我会先用运行时响应式的写法实现这类区域，让它留在传统路径上；如果它确实是页面的主要部分，就把结构收敛——把 schema 限定成几种已知的布局类型，菜单改成固定骨架加数据填充，而不是让模板去适配任意结构。边界是收敛会牺牲灵活性，所以要先确认需求是否真的会无限变化，否则是为不存在的问题付代价。

### Q07-023. v-if 和 v-for 的优先级是什么？写在同一个元素上会发生什么？

**考察点**：v-if 与 v-for 优先级，Vue 2 与 Vue 3 行为反转，作用域可见性，同层使用的性能与语义代价，template 拆分与 computed 过滤，eslint-plugin-vue 规则

**参考答案**

结论先行：同一个元素上同时写 v-if 和 v-for，优先级在两个大版本里是相反的。Vue 2 是 v-for 优先级更高，Vue 3 改成了 v-if 更高。所以 `v-for="item in list" v-if="item.visible"` 这种最直觉的写法，在 Vue 2 里能跑，在 Vue 3 里是引用了尚未定义的循环变量，编译阶段就会报错。

一，Vue 3 为什么改。优先级反转带来的直接收益是「先判断、再遍历」成为默认写法。Vue 2 的 v-for 优先意味着即使你把条件写在列表外层，条件为假时整份数组仍然要被迭代一遍、每个元素都要过一次条件判断，数组越大浪费越明显。Vue 3 让 v-if 提前，意味着整个列表都不满足条件时可以在进入循环前就短路，迭代器、临时节点一个都不会被创建。机制上这来自编译器的转换顺序：Vue 3 的编译器把 v-if 的转换排在 v-for 之前，v-if 的表达式先被求值，此时循环作用域还没建立。顺带一提，Vue 3 的迁移指南就是让写错了代码在升级时直接报错，而不是悄悄换语义。

二，同层使用的三个具体问题。第一是语义：Vue 3 里 v-if 拿不到循环变量，你没法在同一个元素上表达「只渲染其中一部分」。第二是性能：条件就算写成与循环变量无关的形式（比如 `v-if="showList"`），Vue 2 的实现仍要在每轮渲染里逐项求值条件，是 O(n) 的额外开销；而 Vue 3 虽然让 v-if 能短路，但一旦条件为真，v-for 依旧要正常遍历整个数组，这部分开销一分没省。第三是可维护性：同层混写让「哪些节点会被渲染」这件事依赖编译器的优先级规则，读者要同时记住两个版本相反的语义，code review 时几乎必然被问。

三，正确的拆分写法有三种，推荐程度递减。其一是用外层 template 承接 v-if，这是 Vue 3 官方迁移指南给的方向，key 落在真实渲染的元素上最稳：

```html
<!-- ✗ Vue 3 里 item 未定义，编译期报错 -->
<li v-for="item in list" v-if="item.visible">{{ item.label }}</li>

<!-- ✓ 把 v-if 挪进 template，作用域恢复正常 -->
<template v-for="item in list">
  <li v-if="item.visible" :key="item.id">{{ item.label }}</li>
</template>
```

其二是用 computed 过滤列表，让模板只负责渲染，这是列表量大时的最优解，因为过滤结果被缓存，重复渲染不会重复过滤：

```ts
const visibleList = computed(() =>
  list.value.filter((item) => item.visible)
)
```

```html
<li v-for="item in visibleList" :key="item.id">{{ item.label }}</li>
```

其三是把判断下沉到子组件内部，让组件自己决定渲不渲染，列表很大时还能减少父组件 patch 时要遍历的节点数。

四，坑与边界。eslint-plugin-vue 的 `no-use-v-if-with-v-for` 规则在 Vue 3 项目里默认按 error 处理，因为此时 v-if 优先级更高、语义必然有问题；在 Vue 2 项目里只有当 v-if 不使用 v-for 作用域变量时才报错。另外在 Vue 3.6 的 Vapor Mode 下这块更敏感：Vapor 的性能前提是编译期能确定结构，运行时才决定分支的写法会削弱它的收益，同一套模板迁到 Vapor 前值得先把这层拆干净。

五，选型判据：过滤条件依赖项本身 → computed 过滤；条件与项无关、且与列表解耦 → v-if 包裹整个 v-for；条件只在某一项内部生效 → 拆到子组件内部。

**面试官追问**
- Vue 3 把优先级改成 v-if 更高，除了短路性能之外还有哪些考虑？为什么直接报错而不是保留兼容行为？
  - 回答：结论：除了短路性能，还有语义和迁移两方面的考虑。原理上，优先级反转之后，先判断再遍历成了唯一需要记住的规则，读代码的人不用同时装两个大版本相反的约定；而且 Vue 3 让 v-if 提前求值后，整个列表都不满足条件时连迭代器和临时节点都不会创建，这不只是少算几次条件，而是整段跳过。落地上我会按迁移指南把写错的写法直接暴露出来而不是保留兼容行为，因为悄悄换语义会让老代码继续跑着却在升级后表现不同，问题拖到更晚才爆。边界是这条迁移是破坏性的，升级前要先扫一遍同层写法，Vue 2 项目里 lint 规则按 error 处理更省事。
- computed 过滤和 template 包裹两种写法，在列表规模大且数据频繁变动时性能差多少？怎么验证？
  - 回答：结论：差距随列表规模和数据变动频率放大，computed 过滤明显更省。原理上，computed 的结果被缓存，只有依赖变化才重新过滤，重复渲染不会重复跑过滤器；template 包裹的写法每次渲染都要把整份数组遍历一遍再逐项判断条件，数组越大、渲染越频繁，浪费越明显。落地上验证我不会凭感觉，会在 DevTools 的性能面板上看渲染耗时和过滤函数的调用次数，对比两种写法在相同数据量下的差距。边界是 computed 过滤会生成一个新数组，数组很大时这个拷贝本身有成本；而且如果每个项的可见性还依赖别的响应式值，computed 的依赖会变多，要确认依赖收集没有意外扩大。
- 如果你在维护一套 Vue 2 遗留代码，`v-if` 和 `v-for` 同层用了上百处，你会按什么顺序改造？
  - 回答：结论：先按影响面排序，再按判据逐处改写。原理上，改造顺序应该由收益决定而不是由代码位置决定：数据量大、渲染频繁、用户能明显感知卡顿的地方优先。落地上我会先跑一次性能分析找出渲染耗时最高的几个页面，然后在这几个页面里把同层写法挑出来，按判据分类——过滤条件依赖项本身就用 computed 过滤，与项无关就用外层 template 包裹，单项内部的条件下沉到子组件。边界是别一次性全量改，改完一处就要跑回归，因为 Vue 3 的语义和 Vue 2 相反，混着改容易把不相关的回归也算到这次改造头上。

---

### Q07-024. keep-alive 是什么？它缓存的到底是组件还是 DOM？有哪些坑？

**考察点**：keep-alive 缓存组件实例，缓存 key 与 LRU 淘汰，include/exclude 匹配规则，activated/deactivated 钩子，缓存组件不卸载的副作用泄漏，storage container 导致的 DOM 测量为 0

**参考答案**

结论先行：keep-alive 是 Vue 内置的抽象组件，作用是缓存被切走的组件实例。缓存的是组件实例及其内部状态，不是 DOM 快照、不是 HTML 字符串。它把「卸载再重建」换成「失活再激活」，代价是实例常驻内存。

一，机制。keep-alive 内部维护一张 key 到 vnode 的缓存表，默认 `max` 是 10，超出后按最近最少使用淘汰，被淘汰的那个才会真正销毁。缓存 key 由组件类型和 vnode 上的 key 共同决定，所以同一个组件用不同参数渲染时，如果不传 key 就会共用一份缓存实例，状态也会串。首次进入时组件正常走完创建与挂载；之后被切走时触发 deactivated 而不是 unmounted，切回来时触发 activated。

二，include 和 exclude 的匹配规则：按组件的 `name` 选项匹配，不是文件名、也不是父组件里写的标签名。支持字符串（逗号分隔）、数组和正则，正则必须写成 `/pattern/` 形式。踩坑最多的场景是路由：

```html
<router-view v-slot="{ Component }">
  <keep-alive :include="['UserList']">
    <component :is="Component" />
  </keep-alive>
</router-view>
```
这里的 include 匹配的是最终渲染出来的页面组件的 name，而 keep-alive 包着的是 router-view，所以必须在页面组件里声明 name（选项式写 `name`，组合式写 `defineOptions({ name: 'UserList' })`），否则匹配不上、缓存根本不生效，而且没有任何报错。

三，本题最该讲的生命周期坑：被缓存的组件不会卸载，unmounted 不会触发，mounted 也不会在重新激活时再执行一次。于是写在 mounted 里启动的 setInterval、WebSocket 订阅、addEventListener 会在多次切换后叠加成多份——表现是内存持续上涨、埋点重复上报、接口请求成倍增加，而这类问题在开发环境切几次看不出来，往往是线上跑半小时才暴露。正确做法是把这类副作用统一放进 activated 里建立、deactivated 里清理，并用 onScopeDispose 或组件卸载钩子兜底。判断标准很简单：凡是「在 mounted 里启动」的东西，都要问一句「它在 deactivated 里停了吗」。

四，另一个高频坑：keep-alive 失活时会把该组件的 DOM 移进一个游离的 storage container，而不是简单加 display:none。这意味着在 deactivated 阶段用 ref 去量 `getBoundingClientRect()` 得到的是 0，因为节点已经不在文档流里；同理，失活组件内部用 querySelector 拿到的节点在文档中并不存在。做尺寸测量要放在 activated 里。

五，选型判据与边界。Tab 切换、列表与详情来回、需要保留筛选条件、滚动位置、表单草稿 → 用 keep-alive。页面级路由如果不需要保留任何状态 → 不用，默认 router-view 每次重建更省内存。实例多时必须设 `max` 上限，而不是让它无限缓存。与 Transition 一起使用时顺序应是 `<Transition>` 在外、`<KeepAlive>` 在内，否则重新激活的进出场过渡可能不生效。另外服务端渲染阶段 keep-alive 基本没有意义，缓存的是客户端实例，SSR 与 hydration 场景下不要指望它跨请求保留状态。

**面试官追问**
- keep-alive 缓存的是 vnode 还是组件实例？`max` 淘汰时具体发生了什么？
  - 回答：结论：缓存的是组件实例及其内部状态，不是 DOM 快照也不是 HTML 字符串。原理上，keep-alive 内部维护一张 key 到虚拟节点的缓存表，实例被切走时并不销毁，只是从渲染树里摘出去，等切回来时重新挂载同一份实例，所以组件内的状态都还在。max 有上限，超过之后按最近最少使用淘汰，被淘汰的那个实例才真正走销毁流程，这时才会触发卸载钩子。落地上我会给缓存设合理的上限而不是让它无限增长，实例多的时候内存占用是实打实的。边界是缓存 key 由组件类型和虚拟节点上的 key 共同决定，同一个组件用不同参数渲染而不传 key，就会共用一份实例，状态互相串。
- include 为什么按组件的 name 匹配而不是标签名？路由场景下怎么配置才对？
  - 回答：结论：include 匹配的是组件选项上的 name，既不是文件名也不是父组件里写的标签名。原理上，keep-alive 判断该不该缓存时看的是渲染出来的那个组件实例的 name 选项，这是组件自己声明的标识，跟它在模板里被怎么调用没有关系。落地上路由场景里要用 router-view 的插槽把路由匹配到的组件交给 keep-alive，然后 include 里写页面组件声明的 name；同时要在页面组件里显式声明 name，组合式写法要用 defineOptions 声明，选项式写法就用 name 选项。边界是这个配错完全不报错：匹配不上只是缓存不生效，页面表现是每次切换都重新加载，很容易被当成路由配置问题去查半天。
- 一个被 keep-alive 缓存的页面里挂了 WebSocket，用户来回切了 10 次会有什么现象？怎么改？
  - 回答：结论：会叠加成多份连接，表现为内存持续上涨、埋点重复上报、接口请求成倍增加。原理上，被缓存的组件不会卸载，卸载钩子不触发，重新激活时挂载钩子也不会再执行一次，所以在激活时建立的连接既不会被关掉也不会重建，切十次就是十条连接各自在跑。落地上我会把连接的建立放进 activated、把关闭放进 deactivated，再用卸载钩子兜底；凡是在挂载时启动的东西都要过一遍这个标准。边界是有些连接不能随便关——比如靠心跳维持的长连接，关了重连会有额外开销，这时可以把连接提到组件外部做成单例，让组件只做引用不负责生命周期。

---

### Q07-025. mixin 是什么？它和组合式函数怎么选？

**考察点**：mixin 选项合并规则，生命周期钩子顺序，watch 与 data 的合并差异，来源不可读问题，隐式 inject 与模块顶层状态共享，Vue 3 官方推荐组合式 API

**参考答案**

结论先行：mixin 是选项式的横向复用机制，把一组选项打包成对象，在多个组件里通过 `mixins: [...]` 引入。Vue 3 里它仍然可用、合并行为完全延续 Vue 2，但官方方向是组合式 API，新代码基本不建议再写 mixin。

一，它解决什么问题：让「表单校验规则」「分页逻辑」「埋点上报」这类横切逻辑不必复制到每个组件里。

二，合并规则，这是必答点。同名 data 会合并成一个对象，冲突键以组件自身的为准，组件覆盖 mixin；methods 和 computed 同样是组件覆盖 mixin；watch 不覆盖而是合并成数组，组件和 mixin 的 handler 都会执行；props 合并为对象，冲突时组件优先；生命周期钩子的执行顺序是多个 mixin 按数组书写顺序依次执行、组件自身的钩子永远排在最后；inject 也是组件自身提供的优先于 mixin 提供的。总结成一句话：data、methods、computed、props 是「组件覆盖 mixin」，watch 是「都执行」，钩子是「mixin 先、组件后」。

三，mixin 最大的问题是来源不可读。一个组件里 this.fetchUser 到底来自哪个 mixin、哪个 data 字段被覆盖了，代码里完全看不出来，因为 mixin 是隐式合并，没有作用域边界。冲突时静默生效，没有警告，排查成本极高。其次是隐式依赖：mixin 内部 inject 了某个 key，就默认要求祖先 provide，换个复用位置就炸。还有一个隐蔽的坑——如果把状态写在 mixin 模块的顶层而不是 data 里，那份状态会被所有使用该 mixin 的组件共享，是货真价实的跨实例污染。

四，和组合式函数的取舍。组合式函数是普通函数，参数和返回值都显式，多个 composable 可以自由组合不存在命名冲突，返回值的类型跟着 TS 推断走，测试时也能脱离组件单独调用。mixin 则是 this 绑定加隐式合并的面向对象式复用，TS 下要靠声明合并才能拿到完整类型。这就是 Vue 3 官方推荐组合式函数的根本原因：可读性、可组合性、可测试性三者同时变好。

五，选型判据：跨组件复用的业务逻辑一律用 composable；同一棵树里少数兄弟组件共享状态用 provide/inject 或 Pinia；给所有组件无差别地加一层横切行为（统一埋点、全局错误上报）用 app.mixin 或者更合适的插件；纯遗留 Vue 2 代码继续维护 mixin 可以接受，但迁移期应当逐个改写成 composable。

六，坑与边界：mixin 里启动的副作用（定时器、事件监听、订阅）必须自己清理，一旦漏写就会泄漏到所有使用它的组件，而且因为来源不可读很难排查。组合式函数可以用 onScopeDispose 把创建与清理写在同一处，作用域边界清晰得多。所以「什么时候不该用 mixin」和「什么时候必须用 composable」其实是同一个答案。

**面试官追问**
- mixin 和组件自身的选项冲突时，data、methods、watch、生命周期钩子分别按什么规则合并？
  - 回答：结论：data、methods、computed、props 是组件自身覆盖 mixin；watch 不覆盖而是合并成数组，两边的处理函数都会执行；生命周期钩子按 mixin 在数组里的书写顺序依次执行，组件自身的钩子永远排在最后。原理上，合并策略是按选项类型分别定义的，不是统一的谁后写谁赢，watch 用数组是为了避免一方不小心把另一方的监听覆盖掉。落地上遇到冲突我会在组件里显式重写而不是依赖顺序。边界是这个规则没有冲突提示，冲突时静默生效，所以排查时要把 mixin 全部摊开看；把状态写在 mixin 模块顶层而不是 data 里更糟，那份状态会被所有使用它的组件共享。
- Vue 3 官方为什么不推荐 mixin？组合式函数解决了它的哪几个问题，又留下了什么？
  - 回答：结论：核心问题是隐式合并让来源不可读、冲突静默生效、还容易形成隐式依赖。原理上，mixin 是把选项铺进组件，组件里那个方法到底来自哪个 mixin，代码里看不出来；组合式函数是普通函数，参数和返回值都写在签名上，来源一眼可见。落地上我会用组合式函数替换掉大部分 mixin，参数显式传、返回值可解构、类型交给类型推断推出来，测试时也能脱离组件单独调用。边界是组合式函数并不强制边界，抽象层级选错照样会写出带一堆开关的万能函数，所以它解决的是可见性和可测试性，不是自动解决抽象粒度问题。
- mixin 里写了一个 setInterval，在组件被 keep-alive 缓存的场景下会出什么问题？
  - 回答：结论：定时器停不下来，会在页面切走后继续空转。原理上，mixin 里创建的定时器不在响应式依赖图里，不会随组件卸载被清理；而 keep-alive 缓存的组件根本不卸载，停用时也不会触发卸载钩子，所以定时器既没被关掉也没有重建，等于在用户看不见的地方还在发请求。落地上我会把定时器的建立和清理放在同一处，用 onScopeDispose 或者把清理放进停用与卸载钩子里，让创建和终止成对出现。边界是如果创建逻辑写在会随切换重跑的钩子里，切十次就有十个在跑；模块顶层的定时器更危险，它根本不绑任何组件，多个使用该 mixin 的组件会互相抢同一个定时器。

---

### Q07-026. $nextTick 是什么？它到底在等什么？哪些场景必须用它？

**考察点**：nextTick 的微任务实现，Vue 调度器与回调的先后顺序，DOM 更新后读取尺寸，watch 的 flush 时机，链式调用，误用导致的多轮渲染，与 requestAnimationFrame 的边界

**参考答案**

结论先行：$nextTick 用来表达「等 Vue 把这一轮 DOM 更新做完之后再执行我的回调」，它等的是 Vue 的渲染刷新，不是数据提交、也不是浏览器绘制。本质是把回调挂进一个微任务队列（Promise.then），而 Vue 的组件更新 flush 排在同一个微任务队列里更靠前的位置，所以回调执行时 DOM 已经是新的。

一，实现机制。Vue 3 的 nextTick 返回一个 Promise，内部把回调存进 pending 数组，用 `Promise.resolve().then()` 触发；而 scheduler 刷新组件更新时同样用微任务把 flushJobs 推进队列。数据变更触发更新时 flushJobs 先入队，随后调用的 nextTick 回调后入队，于是 flush 先跑、回调后跑——这正是「nextTick 里能拿到更新后的 DOM」的根本原因，不是巧合。它也提供了全局导出的独立函数形式（从 vue 引入 nextTick），在组件外部也能用。

二，必须使用它的场景有四类：一是数据变更后读取 DOM 的尺寸或位置，比如 offsetHeight、getBoundingClientRect、scrollTop，因为改数据只是改了内存里的状态，DOM patch 是异步批处理的，此刻读到的还是旧值；二是在 watch 里操作 DOM，但更推荐把 watch 改成 `flush: 'post'`，语义更清楚；三是 v-for 更新后拿到新增的节点做下一步操作；四是链式使用，`nextTick(() => a()).then(() => b())`，或者在 async 函数里 `await nextTick()`。

三，误用陷阱，这一条最能区分候选人。在 nextTick 回调里继续改数据，并不是「提前渲染」，而是把这一轮更新再推迟一轮：回调执行时 DOM 已更新，你在回调里改状态会触发新一轮调度，渲染要等到下一个微任务，你还得再等一次 nextTick 才看得到。写成「改数据 → nextTick → 改数据 → nextTick」的链条就会造成多轮渲染，频繁操作时甚至可能打转。规矩很简单：nextTick 回调里只读不写。另一个常见误解是以为 nextTick 等的是浏览器绘制。微任务在渲染之前执行，此时读布局会强制同步回流、拿到的是新值，但用户可能还没看到画面变化；要等下一帧得用 requestAnimationFrame，两者边界不同。

四、其他边界：nextTick 只保证「这一轮 flush 已完成」，不保证后续更新已生效；回调执行前组件被卸载或被 v-if 切掉时，节点已不存在，访问 DOM 前要判空；服务端渲染里 nextTick 依然可用，但那时根本没有 DOM。

五，什么时候不该用 nextTick：能用更声明式的方式就别用。`flush: 'post'` 的 watch、watchPostEffect、onUpdated、onMounted 都比手动 nextTick 更贴合语义，而且依赖关系能被工具读懂、维护成本更低。nextTick 真正的定位是「在组件体系之外也需要等一次渲染」的兜底手段。

**面试官追问**
- nextTick 到底在等什么？为什么它能保证回调执行时 DOM 已经更新？
  - 回答：结论：它等的是 Vue 这一轮渲染刷新做完，不是等数据提交，也不是等浏览器把画面画出来。原理上，nextTick 内部把回调挂进微任务队列，而组件更新的刷新任务同样进微任务队列且排在更前面，先入队的先执行，所以回调执行时 DOM 已经是新的。落地上我会在回调里只读不写，读尺寸、读位置、读新节点都可以，写则会再多等一轮。边界是它只保证这一轮刷新已完成，不保证后续更新已经生效；组件在回调前被卸载或被条件渲染切掉时节点已经不在了，访问前要判空。
- 在 nextTick 回调里再修改响应式数据会发生什么？为什么可能造成多次渲染？
  - 回答：结论：会触发新一轮调度，渲染被推到下一个微任务，所以你还得再等一次才能看到变化。原理上，回调执行时这一轮刷新已经完成，你在回调里改状态等于又产生了一批新的更新任务，调度器把它们排到后面的微任务里，形成改数据、等刷新、再改数据、再等刷新的链条，频繁操作时可能打转。落地上我把 nextTick 回调当成只读窗口，需要串联的写操作直接放进同一个同步块里让批处理合并，或者改用 flush 为 post 的 watch 表达依赖关系。边界是有些场景确实要等 DOM 更新后再改，比如按测量结果调整布局，那就明确写成两轮并接受额外开销，而不是形成隐式链条。
- 想在 DOM 更新后测量元素尺寸，nextTick、watch 的 flush: 'post'、requestAnimationFrame 三者怎么选？
  - 回答：结论：组件内优先用 flush 为 post 的 watch，语义最清楚；nextTick 是在组件体系之外也要等一次渲染时的兜底；requestAnimationFrame 等的是浏览器真正画出下一帧，测的是视觉结果。原理上，post 的 watch 明确挂在 DOM 更新完成这个时点上，工具能读懂它的依赖关系；nextTick 只保证这一轮刷新完成，不承诺画面已经呈现；动画帧回调在渲染之前触发，此时布局是新的但用户可能还没看到变化。落地上量元素尺寸我会用 post 的 watch 或布局相关的钩子，需要保证视觉稳定后再动作的用动画帧。边界是组件被条件渲染切掉时这几者都拿不到节点，测量前都要判空。

---

### Q07-027. 组件和插件有什么区别？插件的安装和使用流程是怎样的？

**考察点**：组件与插件的职责边界，app.use 的执行流程与去重，install 内可用的 app API，全局组件与全局属性注册，指令注册与 provide，插件适用场景，按需引入与 tree-shaking

**参考答案**

结论先行：组件和插件不在同一个维度。组件是可复用的界面单元，靠 props、emit、slot 和外部协作；插件是往应用上安装能力的机制，靠 install 把自身注册进 app 实例。组件解决界面复用，插件解决能力接入。

一，app.use 到底做了什么，按顺序说清楚。第一步检查去重：同一个 app 上重复 use 同一个插件只会生效一次，开发环境会给出「Plugin has already been applied to target app」的提示；而在 SSR 场景里每个请求会创建新的 app 实例，各装一份是正确用法。第二步调用 install：如果插件是对象，就取它的 install 属性；如果插件本身是函数，就直接当 install 用。install 是同步执行的，通常把参数一并透传，而且传参只对第一次安装生效。第三步，install 内部可以调用一整套 app API：`app.component` 注册全局组件、`app.directive` 注册全局指令、`app.provide` 提供应用级依赖、`app.config.globalProperties` 挂全局属性、`app.mixin` 混入全局选项、`app.use` 继续装别的插件、`app.config.errorHandler` 挂全局错误处理。时机上应当在 `app.mount()` 之前调用，因为 mount 之后再注册全局组件，已经渲染出去的树不会回填。

二，什么时候该写插件。全局工具库是最典型的场景：HTTP 客户端、埋点 SDK、国际化、权限控制。UI 组件库也是——组件库里除了组件本身还有配套的自定义指令和样式，把它们统一放进 install 里，一条命令装好整套，这是插件形态最自然的用法。埋点场景同样适合：装完之后既有 `$track` 这样的全局方法，也有 `v-track` 这样的指令，能自动接上路由变化和点击上报。

三，什么时候不该写插件。只有一两个页面用到就直接 import；业务组件一律直接 import 并配合路由懒加载；纯工具函数根本不需要安装仪式。全局注册的代价是真实的：命名空间会被污染——两个库都注册同名组件时不会互相警告，后加载的直接覆盖先加载的；全量安装还会牺牲 tree-shaking，组件库全量 app.use 会把所有组件打进产物，现代做法是配合 unplugin-vue-components 的 resolver 按需引入，插件只是其中的可选一层。

四，全局属性的坑。`app.config.globalProperties.$http = http` 在选项式里用 `this.$http` 访问很方便，但在 `<script setup>` 里拿不到，得通过 `getCurrentInstance().appContext.config.globalProperties` 绕一道；而且 TypeScript 完全不知道它的存在，必须自己写 `declare module 'vue'` 补类型。这类方案的维护成本随着使用点数量线性上升，是全局属性方案最大的隐形成本。同理 `app.mixin` 是 Vue 3 里唯一还值得使用 mixin 的地方，但它同样有来源不可读的问题，只适合统一埋点这种与业务无关的横切逻辑。

五，选型判据：能不全局就不全局，先问一句「这个能力是不是只服务于少数页面」。需要「一条命令装好整套」的时候用插件；只需要几个组件时直接 import 组件而跳过插件反而更干净。判断插件该不该存在的标准是：它是否提供了跨应用的、一次性的、全局的能力接入。

**面试官追问**
- app.use 内部做了哪几件事？为什么同一个插件重复 use 只生效一次，SSR 里却要每个 app 各装一次？
  - 回答：结论：app.use 先做去重检查，再取出 install 同步执行，参数只对第一次安装生效。原理上，插件通过 install 把自身注册进应用实例，去重是靠记录已安装插件的集合实现的，同一个应用上重复安装不会重复注册，开发环境会给出已应用的提示。SSR 场景下每个请求会新建一个应用实例，各装一份才是正确用法——去重是按实例算的，新实例就是新的开始。落地上我会把插件安装写成一个工厂，在创建应用实例的流程里统一调用。边界是去重不等于幂等，install 内部如果自己往全局对象上挂东西，多次安装仍会重复执行，所以全局副作用要自己加保护。
- 全局组件注册和全局属性挂载各自会带来什么问题？为什么按需引入的 resolver 更常用？
  - 回答：结论：全局组件注册会污染命名空间，两个库注册同名组件时后加载的直接覆盖先加载的且不报警；全局属性在 script setup 里拿不到、类型系统也完全不认识，维护成本随使用点线性上升。原理上，全局注册是往一个扁平的全局表里塞东西，没有作用域也没有冲突检测；按需引入的解析器则是构建期根据模板里实际用到的组件做转换，配合摇树把没用的组件完全排除。落地上我会优先用解析器按需引入，把组件库做成构建期依赖而不是运行时安装。边界是动态组件名、按字符串引用的组件这类写法解析器识别不到，需要显式登记。
- 组件库同时提供插件和按需引入两种方式，两者冲突吗？什么团队该选哪种？
  - 回答：结论：不冲突，两者解决的是不同问题：插件提供一条命令装好整套的入口，解析器提供按需引入的路径。原理上，全量安装会把整个组件库的代码打进产物、牺牲摇树；按需引入在构建期只保留用到的组件，但要付出配置和构建约束的成本。落地上判断标准是使用方数量和打包要求：多业务方共用同一个组件库、或者产物体积有硬指标时，应该让解析器做主要路径、插件只做兜底入口；内部只有一两个应用、团队更看重接入简单时，全量插件安装也合理。边界是无论选哪种，都该保证组件库的版本和依赖不会和应用里的其他依赖打架。

---

> 本章部分题干参考自 [febobo/web-interview](https://github.com/febobo/web-interview)（JS每日一题 社群维护的前端面试题库，其声明允许注明出处后转载）；答案、追问与取舍分析为本库原创重写。

---

