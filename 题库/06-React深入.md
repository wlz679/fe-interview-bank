# 第 06 章 React 深入

> 本章共 29 题，覆盖：React 19.2 新增能力（useEffectEvent、cacheSignal、Performance Tracks、`<Activity>`、Partial Pre-rendering、流式 SSR 与 Node 端 Web Streams）、渲染与提交两个阶段、Fiber 与 lane 优先级模型、并发渲染、Hooks 闭包陷阱与陈旧状态、useEffect 与 useLayoutEffect 的时机与依赖数组、React Compiler 与手动 memo、useReducer 与状态建模、Context 性能与拆分、外部 store 订阅与选择器、key 的作用与陷阱、状态管理选型、Server Components 与 Server Actions、hydration 错误与错误边界、表单与合成事件、测试与可访问性、性能排查方法论。建议投入 8~10 小时，其中 Q06-004、Q06-010、Q06-017 三题建议动手写代码。

---

### Q06-001. React 的渲染阶段和提交阶段分别做了什么？为什么 DOM 的修改要等到渲染结束才真正发生？

**考察点**：render 阶段，commit 阶段，Fiber 树，可中断渲染，副作用时机

**参考答案**

先给结论：React 把一次更新切成两段——渲染阶段是纯计算、可中断、可丢弃的过程，它只算出"新的 UI 应该是什么样"；提交阶段是不可逆的副作用阶段，它把这套计算结果一次性作用到真实环境（改 DOM、赋值 ref、跑 effect）。把 DOM 修改压在最后，是为了让渲染阶段可以随时放弃而不留痕迹。

渲染阶段的核心是"纯"和"可重放"。组件函数在这一阶段只允许读 props/state、计算新状态、返回元素描述，不能写 DOM、不能改 ref、不能发请求、不能调用会产生外部副作用的函数。原因是并发模式下同一次渲染可能被调用多次、也可能整段被丢弃重来，任何写操作都会重复生效或作用在最终不会被提交的树上。React 的严格模式在开发环境故意重复调用组件函数，就是为了把不纯的写法逼出来。

渲染阶段产出的是一份"差异清单"而不是最终 DOM。React 把新渲染出来的 Fiber 树和当前树做协调，标记出哪些节点要插入、哪些属性要更新、哪些子树要删除、哪些 effect 要执行。协调完成前，屏幕上一个像素都不会变。

提交阶段负责兑现这份清单，顺序大致是：先做删除与插入所需的 DOM 操作，再更新宿主实例的属性与事件绑定，然后提交 ref（把 ref 指向新节点），最后执行 effect——layout effect 在 commit 内同步执行，useEffect 被推到 commit 之后的独立任务里。这样安排是为了让浏览器有机会先把 paint 出来，再去做埋点、订阅这类可以慢一点的工作。

这个两段式设计带来三个直接收益。一是可中断：渲染被打断时已算出的结果全部作废，DOM 从未被碰过，丢弃成本接近零，用户也不会看到中间状态。二是并发：低优先级更新（输入框的受控回显、列表筛选）可以排到高优先级更新（点击反馈、动画）之后再提交，用户先看到"点了有反应"，再看到"数据变新"。三是原子性：commit 要么整体生效要么整体不生效，浏览器永远看到自洽的页面，不会出现"改了一半"的 DOM。

坑与边界有两处。第一，如果你把副作用写在渲染阶段，React 不会报错，但并发渲染下这次渲染可能根本不会提交，等于做了一次没人看见的脏活。第二，不要把重计算塞进 commit 或 layout effect 里——那是在主线程的关键路径上，React 19.2 的 Performance Tracks 能直接看出这一段的耗时。另外要记住 effect 属于 commit 之后，所以"在 effect 里 setState"是一次新的渲染更新，而不是同步写回，理解这一点能解释很多"为什么会渲染两次"的现象。

**面试官追问**
- 渲染阶段被中断丢弃时，已经执行过的组件函数结果去哪了？为什么说丢弃成本接近零？
  - 要点：组件函数的结果被写进 workInProgress 那棵 Fiber 树，这棵树整体被丢弃、不进入提交。因为渲染阶段全程没有碰过真实 DOM，丢弃只是丢掉内存里的中间产物，用户既看不到中间状态，也不用做任何回滚。
- 提交阶段为什么必须拆成"DOM 操作 → ref → layout effect → passive effect"这个顺序？
  - 要点：DOM 操作在前，layout effect 才能读到最新布局并同步调整；ref 的提交要让 layout effect 拿到真实节点。layout effect 在 commit 内同步执行、浏览器还没 paint，useEffect 被推到 commit 之后的独立任务，留出绘制机会。
- 同一轮里既有同步更新又有 startTransition 的低优先级更新，最终是合并成一次 commit 还是分两次提交？
  - 要点：同一事件内的更新会被批处理，但不同 lane 的更新不会合并成一次提交。同步更新走 SyncLane 会先提交，startTransition 的更新走 TransitionLane，被排到后面单独渲染与提交，未就绪的部分先用 Suspense 的 fallback 占位。

---

### Q06-002. Fiber 解决了什么问题？React 的 lane 和优先级模型是怎么让渲染可以被"打断"的？

**考察点**：Fiber，协作式调度，双缓冲，lane 位掩码，优先级，Suspense

**参考答案**

先给结论：Fiber 是把"递归、不可中断的调用栈"换成"可分片、可暂停、可恢复的任务链表"，解决的是调度能力；lane 模型是配套的优先级实现，用位掩码表示"更新属于哪条优先级通道"，解决的是"同一时刻该先干哪件事"。两者合起来，才让 React 能做到并发渲染——不是并行执行，而是"协作式地抢占与恢复"。

Fiber 先解决三个问题。一是可分片：React 把组件树拆成 Fiber 节点，每个节点记录组件类型、props、state、以及 child/sibling/return 三向指针。遍历时不再像递归那样一口气扎到底，而是用一个 workInProgress 指针在树上推进，每处理完一个节点就把控制权交回调度器，调度器可以在任意节点之间把渲染挂起。二是可中断：渲染循环每轮都会问调度器"有没有更紧急的事"，有就先让路。三是双缓冲：current 树是屏幕上真实的树，workInProgress 树是正在构建的新树，两棵树的节点互相持有引用，提交时只需切换根指针，失败时直接把 workInProgress 丢弃，current 完好无损。这也解释了为什么"渲染阶段写 DOM"是错的——你对一棵可能永远不会被提交的树做了修改。

lane 模型解决优先级。每个更新（useState 的 setState、useReducer 的 dispatch、useSyncExternalStore 的强制更新等）都会被打上一个 lane，React 用一个位掩码表示全部 lane，每条 lane 对应一组 event priority。同步更新走 SyncLane；普通事件里的更新走 DefaultLane；startTransition 标记的更新走 TransitionLane；被隐藏或被延后的子树走 DeferredLane。React 用 renderLanes 描述"本次渲染要处理哪几条 lane"，调度器用取最高优先级的语义挑出下一批。

这里有个关键机制：transition 更新被渲染时，"还没就绪"的部分不会阻塞提交。React 会先把已经完成的 shell（页面骨架）提交出去，把未就绪的子树用 Suspense 的 fallback 占位，同时在后台继续渲染剩余部分，数据到达后原地替换。这就是流式渲染的底层来源，也是 Suspense 存在的技术前提。多个更新落在同一条 lane 上会合并为一次渲染，不同 lane 则可能拆成多次渲染。

坑与边界：优先级不是"谁先调用谁先渲染"，而是"谁先被调度器选中"。同一个事件里连续 setState 会被批处理成一次渲染，组件在开发环境仍可能因为严格模式重复渲染，那是另一个机制。另外 lane 编号是 React 内部实现细节，没有对外公共 API，业务代码不要依赖具体数值；同时"优先级高"不等于"渲染快"，高优先级只是插队，执行成本依旧存在。

**面试官追问**
- 双缓冲为什么比"就地修改 + 出错回滚"更好？
  - 要点：current 树是屏幕上真实的树，workInProgress 树是正在构建的新树，两棵树的节点互相持有引用。提交时只需切换根指针，失败时直接把 workInProgress 丢弃、current 完好无损，不必为回滚写任何补偿逻辑。
- renderLanes、pendingLanes、suspendedLanes 各自解决什么问题？为什么一次渲染可以同时处理多条 lane？
  - 要点：renderLanes 描述本次渲染要处理哪几条 lane，pendingLanes 记录还有哪些更新没被处理，suspendedLanes 标记因依赖未就绪而挂起的 lane。一次渲染处理多条 lane，是为了让同一批更新合并成一次渲染与提交，而不是每条 lane 各渲染一次。
- 调度器靠什么判断"现在该让出主线程"，这个判断发生在渲染循环的哪个位置？
  - 要点：靠时间片与优先级判断。渲染循环每处理完一个节点就把控制权交回调度器，调度器可以判断是否还有更紧急的事、是否到了该让出主线程的时候；有就先让路。Fiber 可分片、可暂停、可恢复正是这个交还点带来的。

---

### Q06-003. startTransition 和 useDeferredValue 有什么区别？一个适合写在事件里，一个适合写在渲染路径上。

**考察点**：startTransition，useDeferredValue，Suspense，并发渲染优先级，交互反馈，动画过渡

**参考答案**

先给结论：两者都服务于"让急的事先走"，但介入的位置不同。startTransition 是你在事件处理器里主动把一批更新标记为"非紧急"，React 保证这些更新可以被打断、被延后；useDeferredValue 是你在渲染路径上声明"这个值可以先用旧的渲染一帧"，React 会在新值算好后再触发一次重渲染，中间那轮可以被中断。一个是"我发起的动作"，一个是"我消费的值"。

startTransition 的典型用法是点击后拉数据并更新列表：

```tsx
const [query, setQuery] = useState('');
const [isPending, startTransition] = useTransition();

function onSearch() {
  startTransition(() => {
    setResults(expensiveSearch(query));   // 这次更新标记为低优先级
  });
}
```
它的价值在于"点击后 UI 立即有反馈，但重活可以晚点完成"。关键边界是：transition 里的更新依然会占主线程，只是可以被中断、可以排在高优先级更新之后；如果你把整个业务逻辑都塞进去，用户依然会卡。

useDeferredValue 的典型场景是"输入框回显要跟手，筛选结果可以慢"：

```tsx
const [text, setText] = useState('');
const deferredText = useDeferredValue(text);
const visible = useMemo(() => filterBigList(items, deferredText), [items, deferredText]);
```
这里 deferredText 在新值算好之前保持旧值，列表因此不会在每个按键都重算一遍。要注意它没有取消昂贵的过滤本身——过滤仍然在主线程跑，只是延后且可中断；真正要省算力，靠的是服务端筛选、分页，或者把计算挪到 Worker。

动画与过渡是这块最容易混的地方。CSS 的 transition/animation 由浏览器合成器执行，不参与 React 的渲染调度，因此"React 更新导致的重排"会让动画跳变，但"React 没更新"不会拖慢 CSS 动画。想让数据变化和视觉过渡对齐，常见做法有两条：用 useDeferredValue 先渲染旧内容、配合样式做平滑过渡；或者使用浏览器的 View Transitions 能力做元素级的视觉连续性，React 侧用 startTransition 触发状态变化，让 React 的更新与浏览器的快照切换对齐——注意 View Transitions 是浏览器能力，不支持该 API 的浏览器要走等价的降级路径，不能假设行为完全等价。

坑有四个。第一，滥用 startTransition 会让界面"点了没反应"，用户以为按钮坏了；正确姿势是立即同步更新一个 loading/pending 状态（这个更新本身要让按钮变成 disabled 或显示 loading），把耗时的部分放进 transition。第二，不要把"需要立刻给用户确认"的操作放进 transition。第三，transition 内不要做 ref 相关的 DOM 写入，React 会在提交阶段统一处理。第四，useDeferredValue 返回的旧值不能用来做"提交时的数据源"——用户点提交的那一刻应该读当前值而不是延迟值。

**面试官追问**
- 如果搜索框必须"输入即搜"，用 useDeferredValue 还是 useTransition？为什么？
  - 要点：用 useDeferredValue。它写在渲染路径上，输入框回显跟手、结果列表延后一轮重算，搜索请求本身仍然每次按键都发起。startTransition 是事件里标记更新为非紧急，适合点击后拉数据并更新列表，不适合要求每次按键立刻出结果的场景。
- Suspense 和 startTransition 在"等待数据"这件事上分别扮演什么角色？
  - 要点：startTransition 决定这次更新可以被中断与延后，让急的事先走；Suspense 负责在数据没就绪时渲染 fallback 占位，并把未就绪的部分推迟提交。两者配合才能既保持交互响应，又避免整页等待。
- 一次交互里既有同步更新又有 transition 更新，用户实际会看到几次不同的界面？
  - 要点：通常至少两次——同步更新先渲染并提交出界面变化，随后 transition 更新再渲染一次并提交。所以 transition 里的重活必须配一个同步的 pending 状态，否则用户会以为点击没反应。

---

### Q06-004. 函数组件里的闭包陷阱是怎么回事？请你手写一个 useEffectEvent 的等价实现。

**考察点**：闭包快照，陈旧状态，函数式更新，ref 逃生舱，useEffectEvent 等价实现

**参考答案**

先给结论：函数组件每次渲染都是一次全新的函数调用，函数体里创建的闭包捕获的是那一次渲染的 props/state 快照。setState 传函数时拿到的永远是本次渲染时的值，而不是最新的值——这就是闭包陷阱的根源。要在"稍后执行"的回调里读到最新值，正确做法是函数式更新、依赖数组补全，或者用专门为此设计的 API。

先看症状。搜索框输入后再点提交，发出的是上一次的关键词；订阅 websocket 消息的回调里打印 count 永远是 0；useEffect 的依赖漏写一个 prop，回调就一直在用旧值。这类 bug 的共同点是：回调是"上一次渲染时创建的那个函数"，它眼里的世界停在了创建那一刻。

修法分三层。第一层是函数式更新：setCount(c => c + 1)。它解决的是"下一个状态基于最新状态计算"，只对状态本身有效。第二层是依赖数组补全：把用到的值都写进依赖，代价是 effect 会因此重跑、重订阅。第三层才是"我既想读到最新值，又不想因此重新订阅"——这正是 useEffectEvent 这类 API 的定位。

下面是一个手写等价实现，机制上与官方实现一致：

```tsx
import { useCallback, useRef, useInsertionEffect } from 'react';

/**
 * useEffectEvent 的等价实现（手写版，用于理解机制）。
 * 1. 用 ref 保存最新回调：调用时读到的是最近一次渲染的 props/state。
 * 2. 对外返回的引用始终稳定：不会因为依赖变化而重新订阅。
 * 3. ref 的写入放在 insertion effect 中：在所有 layout effect / passive effect 之前完成，
 *    同时不会在渲染阶段污染 —— 并发渲染下渲染结果可能被丢弃，渲染期写 ref 不可靠。
 */
function useEffectEvent<Args extends unknown[], R>(fn: (...args: Args) => R) {
  const ref = useRef(fn);

  useInsertionEffect(() => {
    ref.current = fn;
  });

  return useCallback((...args: Args) => ref.current(...args), []);
}
```

用法上，它把"读最新值"和"稳定引用"这两件事分开了：

```tsx
function SearchPanel({ query, onSearch }: { query: string; onSearch: (q: string) => void }) {
  const handleSearch = useEffectEvent(() => onSearch(query));

  useEffect(() => {
    const timer = setInterval(() => handleSearch(), 5000);  // 定时轮询最新关键词
    return () => clearInterval(timer);
  }, [handleSearch]);   // handleSearch 引用稳定，不会因 query 变化而重建定时器
}
```

坑与边界要讲清楚。useInsertionEffect 是给 CSS-in-JS 注入样式用的底层钩子，官方明确不建议在里面做别的副作用，所以这段代码只适合用来理解机制，真实项目应该直接用 React 19.2 提供的官方 useEffectEvent。另一个常见误区是"在渲染期间直接赋值 ref.current = value"——写法更短，但在并发渲染下这行代码可能属于一次最终不会被提交的渲染，导致 ref 里留下的是从未提交过的值；放在 insertion effect 里则保证了写入时机与提交一致。还有一点：函数式更新不能替代这个 API，它只解决状态派生，解决不了"读 props"。

**面试官追问**
- 为什么"在渲染期间写 ref.current"在并发渲染下不可靠，具体是什么场景会出问题？
  - 要点：并发渲染下同一次渲染可能被调用多次，也可能整段被丢弃重来，渲染期写 ref 会把从未提交过的值留在 ref 里，后续读到的就是一个不存在的中间状态；把写入放到 useInsertionEffect 才能让时机与提交一致。
- 如果一个 effect 里同时需要最新 props 和稳定的订阅，你会怎么组织？
  - 要点：把「读最新值」与「稳定引用」分开——用 useEffectEvent 拿到一个引用稳定、调用时读到最新 props 的函数，把它放进依赖数组，订阅就不会因 props 变化而重建。真实项目直接用 React 19.2 的官方实现。
- useEffectEvent 返回的函数能不能放进依赖数组？lint 规则会怎么评价？
  - 要点：可以放，因为它的引用在整个生命周期内稳定，放进依赖数组不会引发重订阅。eslint-plugin-react-hooks v6 会识别它并从「必须依赖」的检查里排除，同时校验它的调用位置与用法是否合法。

---

### Q06-005. React 19.2 提供的 useEffectEvent 解决了什么问题？它有哪些调用约束？

**考察点**：useEffectEvent，effect 语义，依赖数组豁免，eslint-plugin-react-hooks v6

**参考答案**

先给结论：useEffectEvent 是 React 19.2 提供的稳定 API，专门解决"effect 里的回调需要读取最新的 props/state，但不希望因为这些值变化而重新执行 effect 或重新订阅"这一类问题。它返回的函数在组件整个生命周期内引用稳定，但调用时读到的是最近一次渲染的 props 和 state。

为什么不能靠 useCallback 解决，是这道题的核心。useCallback(fn, deps) 想让引用稳定，就要求 deps 不变；一旦把最新的 query 放进 deps，引用就会变，下游的订阅就要重建；如果为了稳定而省略 deps，回调里读到的就是旧值。手动用 ref 同步最新值可以绕过，但你要自己决定 ref 何时写入，还要小心 cleanup 里读到的 ref.current 已经被下一次渲染改掉了——这正是 eslint 的 exhaustive-deps 规则经常报"ref.current 可能已经变化"的原因。useEffectEvent 把这套"最新值 + 稳定引用"的组合做成了语言级能力。

调用约束有四条，答不上来基本就说明没真用过。第一，只能在组件函数或自定义 Hook 的顶层调用，不能放进条件、循环或事件回调里。第二，返回的函数只能在"稍后执行"的场景调用（effect、事件回调、定时器），不能在渲染期直接调用它的结果，否则渲染就不纯了。第三，不能把这个函数作为 prop 传给子组件——它被定位成本地实现细节，官方语义上不允许外传。第四，它的引用是稳定的，因此不应该出现在依赖数组里；官方 lint 规则会识别它并从"必须依赖"的检查里排除，eslint-plugin-react-hooks v6（与 19.2 同期发布）新增了对这个 API 的校验，会检查调用位置与用法是否合法。

还有一条语义要点容易漏：useEffectEvent 不参与渲染。它内部读的值变了，组件不会因此重渲染，只有再次调用它时才拿到新值。所以它适合放进 effect 与回调，绝不适合参与渲染期的计算——那种场合应该直接读值。

边界与坑：使用场景要收窄。如果只是想在 setState 时基于最新状态计算，用函数式更新就够了，不要为了"显得新"就把所有回调都换成 useEffectEvent；如果回调需要在渲染期参与计算（比如决定渲染哪个分支），它完全不适用。另外要注意 effect event 与"事件回调"是两件事——前者是 React 提供的 hook，后者是 addEventListener 之类的原生回调，二者混用时更常见的正确解法是 useSyncExternalStore 或把最新值通过 ref 传出去。

**面试官追问**
- 如果一个 effect event 的函数体里调用了 setState，会发生什么？
  - 要点：调用 setState 会触发一次新的渲染更新，属于「稍后执行」的场景，语义上没问题。要注意 effect event 不参与渲染——它读的值变了组件不会因此重渲染，只有再次调用它时才拿到新值。
- eslint-plugin-react-hooks v6 除了校验 useEffectEvent，还管住了哪些"编译器不友好"的写法？
  - 要点：它会标出 React Compiler 无法证明语义不变的写法，比如渲染期间修改外部变量或 props、渲染期读写 ref、调用无法追踪的动态函数，以及违反 Hooks 规则的条件调用；这些写法会让编译器整体 bail out。
- useEffectEvent 和 useRef + 手写最新值相比，除了写法上的差别，还有什么实质收益？
  - 要点：实质收益是「读最新值」与「稳定引用」由框架保证。手写 ref 要自己决定 ref 何时写入，还要小心 cleanup 里读到的 ref.current 已被下一轮渲染改掉，这正是 exhaustive-deps 经常报警的原因。

---

### Q06-006. useEffect 和 useLayoutEffect 的执行时机差在哪里？什么场景必须用 useLayoutEffect？依赖数组写漏了会发生什么？

**考察点**：effect 时机，commit 阶段，paint 时序，DOM 测量，依赖数组，ref 逃生舱

**参考答案**

先给结论：两者的差别是"浏览器有没有机会先画一帧"。useLayoutEffect 在 commit 阶段同步执行，浏览器还没来得及 paint，读到的 DOM 尺寸是最新的；useEffect 在 commit 之后被调度到后续任务，浏览器通常已经 paint 过一轮，读布局可能拿到旧值。所有"读布局并立即同步修改"的需求必须用 useLayoutEffect，否则会出现闪烁或一帧错位。

选择依据可以这样归纳：需要在浏览器绘制前测量并同步调整（自定义 tooltip 定位、焦点滚动到可视区、测量容器高度做展开动画、避免图片加载后布局跳动），用 useLayoutEffect；不需要阻塞首帧、可以稍后执行的工作（埋点上报、订阅消息流、打印日志、初始化第三方 SDK、非紧急的数据预取），用 useEffect。把埋点放进 layout effect 是常见错误，它白白占用了关键路径；反过来把测量放进 useEffect，会让用户看到一帧位置不对的元素。

依赖数组的三种写法对应三种语义。不写依赖数组 = 每次提交后都执行；写依赖 = 只在这些依赖变化后执行，并且 React 会在依赖变化时先跑 cleanup 再跑新 effect；写漏依赖 = effect 看到的是创建它那一次渲染的快照，形成陈旧闭包。除了陈旧闭包，另一个后果是"行为依赖某个值但 effect 没跟着重建"，比如你注册了一个监听器却没在 cleanup 里注销或没把回调更新进去，导致旧监听器还在、回调里读的还是旧值。

逃生舱有三层，按优先级用。第一层是"依赖齐全但 effect 会频繁重跑"：如果重跑本身开销可接受，那就让依赖齐全，这是最诚实的写法；订阅型 effect 重跑时先清理再重建是正常机制而不是 bug。第二层是"需要最新值但不想重订阅"：用 React 19.2 的 useEffectEvent。第三层是实在无法表达的依赖，用 ref 逃生舱：

```tsx
const latestQuery = useRef(query);
useEffect(() => { latestQuery.current = query; }, [query]);

useEffect(() => {
  const handler = () => send(latestQuery.current);   // 调用时读到最新值
  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}, []);   // 依赖数组里不出现 query
```

这层逃生舱要格外小心：cleanup 执行的时机里 ref.current 可能已经是下一轮渲染的值了，eslint 的 exhaustive-deps 会就此给出提示，这类"静默的错"排查起来非常费时间。所以推荐顺序是：能补依赖就补依赖，能用 useEffectEvent 就用 useEffectEvent，最后才退到 ref。

还有一个常见误区：把 eslint 的 exhaustive-deps 规则直接关掉。这条规则在 v6 里是防止陈旧闭包的主力，用"关闭规则"换来的"不报警"通常意味着把 bug 藏了起来。如果一个 effect 必须禁用规则才能编译，往往说明它承担了太多职责，应该拆成两个 effect，或者把状态下沉到更合适的位置。

**面试官追问**
- 什么情况下必须在 layout effect 里同步改 DOM？给一个真实会闪烁的例子。
  - 要点：需要在浏览器绘制前测量并同步调整的场景——自定义 tooltip 定位、焦点滚动到可视区、测量容器高度做展开动画。例：按测量结果在 layout effect 里同步改 transform，放到 useEffect 里用户会先看到一帧位置不对的元素再跳过去。
- 一个 effect 同时做"订阅 + 埋点 + DOM 测量"，你会怎么拆？
  - 要点：按时机与职责拆开——测量必须用 useLayoutEffect，因为它在 commit 内的关键路径上；订阅用 useEffect 并把依赖写全，重跑时先清理再重建；埋点放回事件回调或异步上报，别占着关键路径。
- 依赖数组里的对象是内联字面量会发生什么？为什么 useMemo 也救不了？
  - 要点：内联字面量每次渲染都是新对象，依赖比较永远不相等，effect 每次提交后都会重跑，等于没写依赖。useMemo 救不了是因为它自己也要靠依赖数组维持引用稳定，把字面量放进 useMemo 的依赖里同样每次失效。

---

### Q06-007. React Compiler 到底做了什么？有了它还需要手写 useMemo 和 useCallback 吗？

**考察点**：React Compiler，反应性分析，自动记忆化，bail out，Next.js 16 集成，eslint 规则

**参考答案**

先给结论：React Compiler 是构建期的代码转换器，不改变 React 运行时语义。它对组件和自定义 Hook 做"反应性分析"，自动插入记忆化——派生值自动缓存、传给子组件的 JSX 自动稳定。Compiler v1 稳定版已经随 Next.js 16 内置集成。所以在编译器覆盖到的代码里，手写 useMemo/useCallback 大多是冗余的；但在编译器覆盖不到或语义上确实需要稳定引用的地方，仍然要手写。

它的工作原理可以拆成三步。第一步是分析：编译器解析组件代码，追踪每个变量来自哪里——props、state、context、模块级变量还是组件内新建值，据此把值分成"响应式"（会随渲染变化）和"非响应式"（每次渲染都新建但内容等价）两类。第二步是插入缓存：对响应式值派生出的计算结果，编译器插入等价于 useMemo 的缓存；把 JSX 传给子组件时，插入等价于 memo 的稳定化，使父组件重渲染但该子树输入未变时不重建。第三步是校验：只有能证明不改变语义时才插入，遇到可能改变语义的写法就整体退出（bail out），不做任何优化。

关键在第三步。常见的 bail out 写法有：在渲染期间修改外部变量或 props；渲染期读写 ref；调用无法追踪的动态函数；以及违反 Hooks 规则的条件调用。编译器不会"猜"，它宁可放弃整个组件的优化也不改变你的语义。eslint-plugin-react-hooks v6 把这类写法标出来，让你改写而不是靠手动 memo 兜底——这是编译器落地的关键配套：先让代码"编译器友好"，再让编译器接管。

那还要不要手写 useMemo/useCallback？需要手写的场合有：一是你要把回调交给非 React 的订阅系统（第三方 SDK、WebSocket、图表库的实例方法），需要一份跨渲染稳定的引用；二是你把值作为依赖传给 useEffect，并且你确实想控制重订阅的频率——注意这条在编译器下也依然成立，编译器不会替你改变你写的依赖语义；三是开了编译器但该文件被 bailout 了，四是给非组件的纯函数或自定义 Hook 做缓存，编译器对非组件代码的覆盖需要单独确认。不需要手写的场合是：纯粹的"防止子组件无谓重渲染"，这正是编译器自动做的那部分；以及给每次都新建的对象做 memo——如果引用每次都变，memo 本来就无效。

坑与边界有几处。编译器是"按文件"分析并在文件级退出的，一个文件里有任何一处不友好的写法，可能连带影响同文件的其它组件，所以升级时的第一件事是看 lint 报告而不是看编译日志。编译产物会变大、可读性会下降，这是用构建期成本换运行期成本的取舍，团队要接受这个交换。另外不要因为"编译器会自动 memo"就放松代码质量：编译器缓存的是派生值，不会替你把混乱的状态建模变清楚，状态该拆还得拆。

**面试官追问**
- 开启编译器后，Context value 每次渲染新建对象导致的全树重渲染会自动消失吗？
  - 要点：不一定。编译器会自动稳定传给子组件的 JSX 与派生值，但 Context 的 value 是显式提供的对象，Provider 每次新建对象时消费者仍会重渲染，拆分 Context 与稳定 value 仍要自己做；若该文件被整体 bail out，编译器更不会介入。
- 怎么验证编译器真的生效了，而不是悄悄 bailout 了？
  - 要点：先看 eslint-plugin-react-hooks 的 lint 报告，编译器会标出让它退出优化的写法，升级时第一件事就是看 lint 报告而不是编译日志；再对比开启前后产物里自动插入的 useMemo 与 useCallback，确认目标组件确实被编译覆盖。
- 编译器对 class 组件、自定义 Hook、非组件的普通函数分别怎么处理？
  - 要点：class 组件吃不到编译器的优化，新特性也全都面向函数组件；自定义 Hook 是分析对象，给非组件的普通函数做缓存要单独确认覆盖范围。编译器按文件分析并在文件级退出，一处不友好的写法会连带影响同文件其它组件。

---

### Q06-008. useState 和 useReducer 应该怎么选？状态建模最常见的三个坑是什么？

**考察点**：useReducer，状态机建模，派生状态，最小完备表示，reducer 纯度

**参考答案**

先给结论：useState 适合"下一个值就是新值"的简单状态；useReducer 适合"下一个状态由当前状态加上一个事件推导出来"的场景。判断标准很直接：如果你打算在 setState 里写 if/else 分支，或者同一类状态变更需要在多个地方触发，那就应该换成 useReducer，把状态机收敛到一处。

useReducer 的价值不在于"更强大"，而在于"把状态转移逻辑集中"。一个典型的 reducer：

```tsx
type Todo = { id: string; title: string; done: boolean };
type State = { items: Todo[]; filter: 'all' | 'active' | 'done' };
type Action =
  | { type: 'add'; item: Todo }
  | { type: 'toggle'; id: string }
  | { type: 'remove'; id: string }
  | { type: 'setFilter'; filter: State['filter'] };

function todoReducer(state: State, action: Action): State {
  switch (action.type) {
    case 'add':
      return { ...state, items: [action.item, ...state.items], filter: 'all' };
    case 'toggle':
      return {
        ...state,
        items: state.items.map((t) => (t.id === action.id ? { ...t, done: !t.done } : t)),
      };
    case 'remove':
      return { ...state, items: state.items.filter((t) => t.id !== action.id) };
    case 'setFilter':
      return { ...state, filter: action.filter };
    default:
      return state;
  }
}
```
注意 action 描述的是"发生了什么"（add、toggle），不是"要把状态改成什么"。写成 setLoading(true)、setTab('b') 这类"设置型 action"，状态机逻辑就又散落回各个组件里了，reducer 只是退化成一个 setter 包装。

状态建模最常见的三个坑。第一，存了可以互相推导的冗余状态。比如既有 items 又有 itemCount，既有 query 又有 filteredItems，query 一改忘了同步 filteredItems，两份数据就不一致了。正确做法是只存"最小的完备表示"，其余用 useMemo 派生。第二，reducer 里写副作用。reducer 必须是纯函数：不能请求、不能读时间、不能生成随机数、不能修改传入的 state。把 fetch 写进 reducer 会让渲染过程出现不可预期的副作用，在并发渲染下尤其糟糕——副作用应该放在 effect 里，action 只描述意图。第三，一个 reducer 塞几十个字段。这样任何一次 dispatch 都会让所有订阅该 reducer 的组件重渲染，因为 reducer 对 state 是整体替换的。遇到这种规模应该拆成多个 reducer 或多个 Context，让更新只影响关心的部分。

边界补充：dispatch 的引用是稳定的，所以"action 对象每次渲染都新建"完全没问题；反过来，在 reducer 之外比较 action 的引用来做优化则是错的。另外 useReducer 不会自动帮你做派生缓存，filteredItems 这类派生值仍需 useMemo——在 React Compiler 开启的项目里这一步可以省掉，但建模原则不变。

**面试官追问**
- reducer 里 return 同一个 state 引用会怎样？React 会跳过渲染吗？
  - 要点：会。React 比较新旧值用 Object.is，同一个引用视为没变化，这次更新被跳过、组件不重新渲染。这正是不可变更新必须产生新引用的原因，否则界面不更新而数据已经被改了。
- 一个组件里有五个 useState 和两个 useReducer，是拆还是合？
  - 要点：先按状态归属拆，能派生的用 useMemo 派生而不是存进 state；同一类状态转移合并成一个 useReducer、用 switch 分支收敛状态机。要点是别让一个 reducer 塞几十个字段，那会让所有订阅者一起重渲染。
- 什么时候该把状态从组件内部提到外部 store？
  - 要点：当状态需要跨组件层级共享、多个不相关子树都要读写同一份数据时；提上去之后要接受新的心智模型与依赖，用带选择器的 store 让「谁关心谁重渲染」，同时接受 DevTools 里丢失这部分状态历史。

---

### Q06-009. Context 为什么容易引发大范围重渲染？有哪些拆分与优化手段？

**考察点**：Context 传播机制，value 引用稳定性，拆分 Context，memo 与 Context 的关系，选择器订阅

**参考答案**

先给结论：Context 的传播是订阅式的，但它没有"选择性订阅"这个能力——Provider 的 value 引用一变，所有消费该 Context 的组件会无条件重渲染，哪怕它们只用了 value 里的一个字段。所以"Context 不是状态管理方案"这句话要落到具体机制：它缺的是按字段/按频率订阅的能力。

最常见的场景是长得很像这样：

```tsx
function App() {
  const [theme, setTheme] = useState('dark');
  const toggle = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  return (
    <ThemeContext.Provider value={{ theme, toggle }}>
      <AppShell />
    </ThemeContext.Provider>
  );
}
```
每次渲染都新建一个对象作为 value，消费方全部重渲染。改进的第一招是把"数据"和"操作"拆成两个 Context：state Context 只放数据（引用稳定时不会触发更新），actions Context 只放稳定的函数引用（用 useCallback 或 useRef 保证不变）。这样只有真正读 state 的组件会因为数据变化而重渲染，只用 toggle 的组件不受影响。第二招是按更新频率拆分：高频状态（比如输入框内容、滚动位置、鼠标位置）单独一个 Context，低频状态（主题、用户信息）一个。第三招是 Provider 组件本身用 memo 包住，value 用 useMemo 稳定。第四招是在高频场景放弃 Context，改用外部 store + 选择器，获得细粒度订阅。

有一个必须点破的误解：React.memo 挡不住 Context 更新导致的重渲染。memo 比较的是 props，而 Context 更新是绕过 props 的独立通道——只要 Provider 的 value 变了，memo 组件照样重新渲染。这解释了为什么很多人加了 memo 却发现"还是有重渲染"。同样，useMemo 包住 value 也只解决"引用不变时不触发"的问题，一旦数据真的变了，所有消费者还是一起重渲染。

适用边界：Context 适合低频变化、数据量小、需要跨越很多层级的少量数据——主题、语言、当前登录用户、路由上下文；不适合高频更新且范围大的共享状态。判断方法是问一句：这个状态一秒钟变几次？如果超过个位数并且影响面超过几个组件，就该上带选择器的 store 了。

另外注意 Provider 的位置：把 Provider 写在应用根部，等于把所有消费者绑在一个更新源上；把它下移到真正需要的子树，可以缩小影响范围，代价是需要在多处重复提供值。

**面试官追问**
- 为什么 memo 无法阻止 Context 变化引发的重渲染？
  - 要点：memo 比较的是 props，而 Context 更新是一条独立于 props 的传播通道——只要 Provider 的 value 引用变了，所有消费该 Context 的组件都会无条件重渲染，跟中间层有没有包 memo 无关。
- 一个 Context 提供 20 个字段而消费方只用 1 个，你会怎么做？
  - 要点：按更新频率与消费面拆分 Context——把数据与操作分成两个 Context，value 用 useMemo 稳定；再把高频字段单独拆出去。只有确实需要细粒度订阅时才换成带选择器的外部 store。
- Context 和外部 store 在"更新如何传播"这件事上的本质差别是什么？
  - 要点：Context 是订阅式的但没有选择性订阅，value 一变所有消费者一起重渲染；外部 store 则让每个组件用选择器订阅自己关心的那一小片数据，选择器结果没变就不重渲染，传播粒度更细。

---

### Q06-010. 外部 store + 选择器订阅是怎么实现的？为什么手写订阅很容易漏掉更新？

**考察点**：useSyncExternalStore，getSnapshot 缓存，选择器与相等性，订阅粒度，SSR 单例

**参考答案**

先给结论：外部 store 的思路是把状态放到 React 之外，用订阅机制通知变化，每个组件通过选择器订阅自己关心的那一小片数据，选择器结果没变就不重渲染。React 提供的 useSyncExternalStore 负责保证并发渲染下的正确性——快照一致、不会撕裂、不会漏更新。手写订阅最容易出的两类错就是：getSnapshot 每次返回新对象导致无限循环，以及选择器返回派生新对象导致每次比较都不相等。

先看一个极简 store 的骨架：

```ts
type Listener = () => void;

export function createStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<Listener>();

  return {
    getState: () => state,                      // 快照必须稳定：两次调用之间状态没变就返回同一个引用
    setState(patch: Partial<T> | ((prev: T) => Partial<T>)) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      const merged = { ...state, ...next };
      if (Object.is(merged, state)) return;
      state = merged;
      listeners.forEach((l) => l());            // 广播
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };   // 返回取消订阅函数
    },
  };
}
```

然后是带选择器的订阅 hook。用 use-sync-external-store 提供的 with-selector 入口是标准做法，它把"快照变化时比较选择器结果，变了才通知"这件事做对了：

```ts
import { useSyncExternalStoreWithSelector } from 'use-sync-external-store/shim/with-selector';

export function useStore<T extends object, S>(
  store: { getState: () => T; subscribe: (l: () => void) => () => void },
  selector: (state: T) => S,
  equalityFn: (a: S, b: S) => boolean = Object.is,
) {
  return useSyncExternalStoreWithSelector(
    store.subscribe,
    store.getState,
    store.getState,     // 服务端快照
    selector,
    equalityFn,
  );
}
```

坑集中在这里。第一个坑是 getSnapshot 必须返回缓存引用。如果它每次都返回新对象（比如写成 `getState: () => ({ ...state })`），React 会认为快照一直在变，触发无限循环，并报出"The result of getSnapshot should be cached to avoid an infinite loop"。第二个坑是选择器返回派生对象：

```ts
// 错误：每次调用都产生新数组，引用一直不相等
const visible = useStore(store, (s) => s.items.filter((i) => i.active));

// 正确：用浅比较或自定义相等性
const visible = useStore(store, selectActiveItems, shallowEqual);
```
第三个坑是选择器里做重计算——每次渲染、每次 store 更新都会执行一次，应把派生逻辑缓存起来（或者依赖 React Compiler 自动缓存）。第四个坑在服务端：store 通常是模块级单例，多请求共享同一个实例会出现数据串号，服务端必须为每个请求创建独立实例，或者干脆不在服务端使用客户端 store。第五个坑是可观测性：外部 store 的写入绕开了 React 的状态模型，DevTools 里看不到状态历史与变更原因，出问题时排查链路比内置状态弱。

另外解释一下为什么要用 useSyncExternalStore 而不是 useState + useEffect 订阅：useEffect 订阅在 React 18 之后存在"渲染与订阅之间的窗口期"，外部状态在渲染期间变化时可能出现撕裂或漏更新；useSyncExternalStore 让 React 在渲染时直接向 store 取快照，并在提交后校验快照是否变化，必要时同步重渲染，正是为并发渲染设计的。

**面试官追问**
- useSyncExternalStore 的 getServerSnapshot 是干什么的？不提供会怎样？
  - 要点：它给服务端渲染提供一份确定的初始快照，让服务端与客户端首帧一致、避免 hydration mismatch；不提供时服务端渲染会因缺少服务端快照而直接失败，拿不到确定的初始值。
- 选择器返回新数组时，除了浅比较还有哪些解法？
  - 要点：可以把选择器的结果本身缓存起来——同一个 state 引用返回同一个派生值；或者把派生计算移出选择器，改在组件里用 useMemo 算并用浅比较兜底；最根本的做法是让选择器只返回原始数据，派生交给 React Compiler 自动缓存。
- SSR 场景下外部 store 单例怎么隔离，会带来什么内存问题？
  - 要点：模块级单例在多个请求间共享会出现数据串号，服务端必须为每个请求创建独立实例，或干脆不在服务端使用客户端 store。按请求创建实例意味着其中的数据要随请求结束被回收，否则长驻进程里会不断累积占用内存。

---

### Q06-011. memo 应该用在哪里？什么该 memo，什么不该 memo？

**考察点**：React.memo，浅比较，props 稳定性，children 失效，React Compiler 下的取舍

**参考答案**

先给结论：memo 是"跳过重渲染"的性能提示，不是语义保证。默认只做浅比较（逐个 props 用 Object.is），只要有一个 prop 的引用变了，优化就失效。判断标准只有一条——被 memo 组件的渲染成本是否明显高于比较成本；高就 memo，低就放弃。

该 memo 的场合：长列表里的行组件（一屏几百行、每行包含多字段与格式化逻辑）；单次渲染计算量大的组件（复杂图表、Markdown/富文本渲染、表格计算）；渲染第三方库封装的组件（它们的内部结构你控制不了，重渲染代价高）；以及需要隔离父组件重渲染的"重叶子"。共同特征是：渲染成本高，且 props 能保持稳定。

不该 memo 的场合有几种。一是本身就很轻的组件：按钮、标签、几行文本——memo 的比较成本加上额外的 Fiber 结构，可能比直接渲染还贵，而且 React.memo 组件本身有一层包装（React DevTools 里会多一层 memo 节点），调试时层级也变深。二是 props 经常变的组件：每次父组件渲染都传新的对象或函数，浅比较永远失败，等于白白付出比较成本。三是传 children 的组件——这是最常见的"memo 没生效"的原因：父组件渲染时 `<Wrapper>{content}</Wrapper>` 里的 children 元素每次都是新对象，浅比较必然不等，memo 形同虚设。要让这类 memo 生效，要么把内容提升为稳定的 props，要么把 memo 放在更内层的纯数据组件上。四是已经开了 React Compiler 的场景：编译器会自动做稳定化，手写 memo 多数变成冗余。

必须澄清的边界：memo 只能挡住"父组件导致的子组件重渲染"。它挡不住子组件自身的 state 变化，也挡不住 Context 变化（上一题讲过原因），更挡不住 effect 里 setState 引发的更新。所以当有人抱怨"我加了 memo 还是重渲染"时，先确认重渲染的来源是不是这三类。另外 memo 会带来纯度约束：被 memo 的组件渲染函数应当是纯的，不能在渲染期产生副作用，也应当避免依赖外部可变状态。

代价要说全：过度 memo 会让代码更难读、props 传递更受限（常常要配合 forwardRef 才能把 ref 透传下去）、并且在团队里容易变成"什么都包一层"的形式主义。React Compiler 之前的行业经验是"先测量再 memo"，这句话在编译器时代依然成立，只是手写 memo 的必要性大幅下降。

**面试官追问**
- React.memo 的比较函数可以自定义吗？默认用 Object.is 而不是 === 有什么考虑？
  - 要点：可以，React.memo 接受第二个参数作为自定义比较函数。默认用 Object.is 是因为它比 === 更严格：Object.is(NaN, NaN) 为真，且能区分 0 与 -0，能更准确地判定「值确实没变」。
- 为什么把 children 作为 props 传会让 memo 失效？有没有绕开的办法？
  - 要点：父组件每次渲染时，<Wrapper>{content}</Wrapper> 里的 children 元素都是新对象，浅比较必然不等，memo 形同虚设。要绕开就把内容提升为稳定 props，或把 memo 放在更内层的纯数据组件上。
- 被 memo 的组件在渲染期有副作用会出什么问题？
  - 要点：被 memo 的组件渲染函数应当是纯的。渲染期产生副作用，一旦父组件跳过它的重渲染，这个副作用就不会按预期执行或重放，出现状态与界面不一致；并发渲染下渲染结果还可能被丢弃。

---

### Q06-012. 排查型：页面里点一次筛选按钮，整页组件都重新渲染了，你怎么一步步定位？

**考察点**：重渲染排查，React DevTools Profiler，火焰图，Context 失效，不稳定 props，渲染次数

**参考答案**

先给结论：整页重渲染几乎不是"React 变慢了"，而是"某个共享状态被放到了过高的位置"，导致一次 setState 唤醒了整棵子树。定位顺序固定为：先用 Profiler 确认重渲染范围，再看"为什么渲染"的提示，最后按根因出现的频率排序去修。

第一步，录制。打开 React DevTools 的 Profiler 页签，点 "Record"，触发一次操作，停止录制，看 commit 的火焰图。重点看两件事：一是这次 commit 涉及多少组件（宽度代表耗时，组件越宽说明渲染越重）；二是哪些组件是"本来就不该渲染"的——典型表现是顶层的 App 或 Layout 出现在渲染列表里，因为它是这次 setState 的源头。

第二步，开"为什么渲染"的原因提示。Profiler 有"Record why each component rendered while profiling"选项，录制后每个被渲染的组件上会给出原因标签：props changed、hook changed、context changed、state update 导致的父级重渲染等。这一步直接给出答案，能省掉大量猜测。

第三步，按根因出现频率排查。第一类：Context 的 value 每次渲染都是新对象——这是最常见的。改成 useMemo 稳定引用，或把数据与操作拆成两个 Context。第二类：状态被放得太高。筛选条件这种只影响列表的状态应该下沉到列表容器里，而不是放在页面根部的 App 里；根部的 setState 必然重渲染整个子树。第三类：props 里传了不稳定值——内联对象字面量 `{ style: { color: 'red' } }`、内联箭头函数 `onChange={() => ...}`、每次渲染新建的数组或 Date.now()，这些会让所有下游 memo 失效。第四类：外部 store 的选择器返回新对象，导致订阅者被判定为"值变了"而重渲染。第五类：key 变化。列表项用了 index 作 key 并伴随插入/删除时，整棵子树会被卸载重挂，重挂载比重渲染更贵。第六类：effect 里 setState 引发的链式更新，尤其是"state A 变化 → effect 把 B 设成新对象 → B 变化 → 又触发 effect"。

第四步，修的时候有优先级。原则是"先修状态位置和 Context，再修 props 稳定性，最后才加 memo"。反过来做（一上来到处包 memo）会把真正的结构问题掩盖掉，还会让代码变难读。修完之后必须用同口径复测：同样的操作、同样的数据量，确认 commit 的组件数与耗时确实降下来了，而不是靠感觉。

量级参考：一次 commit 渲染上百个中等复杂度组件通常就会吃掉一帧（16.7ms）的预算；Profiler 里 commit 时长超过 100ms，基本可以断定是渲染数量或单个组件成本的问题。测量一定要用生产构建，开发模式下严格模式的双调用会让数字虚高一倍。

**面试官追问**
- Profiler 的"why did this render"提示里，props changed 和 context changed 分别意味着什么？
  - 要点：props changed 表示父组件传下来的某个 prop 引用变了，常见原因是内联对象或内联箭头函数；context changed 表示该组件消费的 Context 的 value 引用变了，这类更新绕过 props，中间层的 memo 拦不住。
- 如果重渲染不是 props 引起的，而是父组件无条件重渲染带下来的，你会怎么改结构？
  - 要点：把只影响局部的状态下沉到真正关心它的子树，把共享状态按更新频率拆开并用稳定引用；再对纯展示、无需状态的子树用 memo 隔离。原则是先修状态位置与 Context，再修 props 稳定性，最后才加 memo。
- 怎么判断一个重渲染是"必须"的（比如表单受控输入），而不是浪费？
  - 要点：看这次渲染是否改变了用户可见的结果。受控输入每次按键都要重渲染才能让界面跟手，这是必须；反之如果渲染后界面没有任何变化、只是重算了一遍同样的 DOM，那才是浪费，可以靠状态下沉或 memo 消除。

---

### Q06-013. 排查型：Profiler 的火焰图应该怎么看？什么该 memo、什么不该 memo？

**考察点**：Profiler 火焰图，rank chart，渲染次数与渲染耗时，memo 边界，测量方法

**参考答案**

先给结论：火焰图回答的是"这次渲染花在哪"，rank chart 回答的是"谁被渲染了多少次"。两者要配合看——一次很宽的组件是渲染成本问题，一个出现很多次的组件是渲染次数问题，两者的修法完全不同。只有宽度没有次数，会让你去优化一个其实只渲染了一次但本身很重的组件；只有次数没有宽度，会让你去优化一个本来就很轻、渲染多次也无所谓的小组件。

读火焰图的具体方法：横向是时间宽度，纵向是组件嵌套层级，父组件在上、子组件在下。宽的块代表它自身渲染耗时占大头（注意 React DevTools 的火焰图默认展示的是"包含子组件的累计耗时"，所以要先看最宽的那个父节点，再逐层往下找那个自己就很宽的叶子）。rank chart 则按渲染次数排序，一眼能看出"渲染了 40 次的组件"和"只渲染了 1 次但耗时 200ms 的组件"是两类问题。另外要看每次 commit 的时长条——commit 之间的间隔反映的是"等待"（事件、网络、调度），commit 时长反映的是"渲染"。

据此判断什么该 memo、什么不该。给 memo 的判据是三条同时成立：渲染成本高（一次渲染明显耗时，或子树节点多）、props 可以保持稳定（父组件不传新引用）、它的重渲染不会带来业务语义变化。典型是列表行、复杂格式化组件、图表。给"别 memo"的判据是：渲染成本低到可以忽略（几个 DOM 节点、纯文本）、props 本来就每次都变（内联对象、内联函数）、或者它本身要跟着 Context 一起变（memo 对 Context 无效，加了只是心理安慰）、或者它渲染次数多但每次都很快（这类组件 memo 反而会因为比较成本而变慢）。

最后一步是验证。memo 加完之后，要重新录一次 Profiler，对比三个数字：这次 commit 的总时长、被重渲染的组件数量、以及 Profiler 里标记为"bailout"（跳过渲染）的组件数。如果加了 memo 但数字没变，说明 props 里始终有东西在变，memo 没起作用，应该回去看是哪一个 prop——常见的是回调函数、包装对象、children 元素。

还要避免一个常见误判：把开发环境的测量结论直接搬到生产。开发模式下 React 的严格模式会重复调用渲染函数，Profiler 的耗时也被放大；同时开发版 React 本身更慢。正确的做法是用生产构建在接近真实的设备上测，Profiler 用于定位结构问题，性能指标用 Chrome Performance 面板和真实用户数据验证。

**面试官追问**
- 火焰图里父组件很宽但子组件都很窄，说明什么？该怎么修？
  - 要点：说明耗时集中在父组件自身的渲染逻辑，而不是子组件。注意 DevTools 火焰图默认展示的是包含子组件的累计耗时，所以要先定位那个自己就很宽的叶子；修法是优化父组件的计算，或把重计算拆到更小的子组件里。
- Profiler 里某个组件显示 "bailout" 是什么意思？
  - 要点：表示 React 认为它的输入没变而跳过了这次渲染。但 memo 只挡得住父组件导致的重渲染，挡不住自身的 state 变化、Context 变化与 effect 里 setState 引发的更新；加了 memo 却没有减少渲染，就要回去看是哪一个输入在变。
- 什么时候你会选择"拆组件"而不是"加 memo"来解决重渲染？
  - 要点：当重渲染的根因是状态放得太高或 Context 放大时，拆组件只是把问题切小、没解决触发源；把状态下沉、拆 Context、让 props 稳定之后仍需要隔离纯展示子树时，再加 memo 才划算。

---

### Q06-014. 排查型：一次点击引发连锁重渲染，从排查到修复的完整路径是什么？

**考察点**：连锁更新，effect 触发 setState，状态提升与下沉，Context 放大，订阅粒度，修复优先级

**参考答案**

先给结论：连锁重渲染的典型链条是"事件里 setState → 父组件重渲染 → 子组件重渲染 → 某个 effect 里 setState → 再次渲染"，一次用户操作变成两三轮提交。定位这类问题要抓两件事：每轮 commit 分别是谁触发的，以及这条链上哪一环是可以被去掉的。

怎么抓。用 React DevTools Profiler 录制一次点击，看 commit 的条数：一次点击出现两三个连续 commit，基本就说明存在 effect 触发的二次更新；再看每个 commit 里哪些组件被渲染、原因标签是什么。重点找"第二个 commit 的源头"——如果第二个 commit 里只有一两个组件变了，通常是某个 effect 在写状态。

常见链路按出现频率排序。第一，effect 里同步 setState 且依赖不稳定。比如 `useEffect(() => { setSelected(id) }, [id])`，其中 id 每次渲染都新建对象，或者 effect 里的 setState 又成了下一次 effect 的依赖，形成自激循环。第二，派生状态存进了 state。`const [filtered, setFiltered] = useState([])` 加上 `useEffect(() => setFiltered(filter(items)), [items])`，等于把本该用 useMemo 派生的东西写回了 state，每次 items 或其它依赖变化都要多渲染一轮。第三，Context 放大：共享状态放在根部 Provider，一次更新让所有消费者跟着重渲染，而其中某个消费者的 effect 又 setState 回根部，形成"根 → 消费者 → 根"的抖动。第四，外部 store 的选择器不稳定：选择器每次返回新对象，所有订阅者都被判定为变化，于是每个订阅者的 effect 又各自 setState。

修复的手法要分清"该去掉的轮次"和"该缩小的影响面"。去掉轮次：把派生值从 state 改成 useMemo 派生（或者在开了 React Compiler 的项目里直接写派生表达式，编译器会缓存）；把 effect 里的 setState 改成在事件回调里 setState——事件回调里的 setState 属于同一次事件，会被批处理成一次提交，而不是额外的 commit。缩小影响面：把状态下沉到真正关心它的子树；把 Context 拆成"数据"与"操作"两部分并稳定引用；对高频更新换成带选择器的外部 store；对纯展示、无需状态的子树用 memo 隔离。

再补一个容易被忽略的边界：React 会在事件处理器结束后批量处理更新，但 effect 里的 setState 属于"提交之后"的新一轮渲染，它必然是另一次 commit。所以"把 setState 从 effect 挪到事件回调"不只是写法上的调整，而是把两次提交合并成一次，效果常常立竿见影。

**面试官追问**
- 一次点击产生三次 commit，怎么在 Profiler 里区分"必要的两次"和"多出来的一次"？
  - 要点：看每个 commit 里哪些组件被渲染、原因标签是什么，并找第二个 commit 的源头——如果只涉及一两个组件，通常是某个 effect 在写状态；先确认哪些 commit 真的改变了界面，其余的属于可去掉的轮次。
- effect 里 setState 和事件回调里 setState，在批处理上有什么区别？
  - 要点：事件处理器结束时的更新会被批处理成一次提交；effect 里的 setState 属于「提交之后」的新一轮渲染，必然是另一次 commit。把 setState 从 effect 挪到事件回调，就是把两次提交合并成一次，效果常常立竿见影。
- 怎么避免修复之后引入新的 stale closure？
  - 要点：依赖数组该写全就写全，重订阅型 effect 先清理再重建是正常机制；既想读最新值又不想重订阅时用 useEffectEvent，实在无法表达的依赖才退到 ref 逃生舱，并注意 cleanup 里读到的 ref.current 已经是下一轮渲染的值。

---

### Q06-015. key 到底解决什么问题？用数组下标当 key 会在哪些场景翻车？

**考察点**：key 的身份语义，列表协调，状态错位，重挂载与重渲染，随机 key 的代价

**参考答案**

先给结论：key 是 React 在同一层级的兄弟元素之间识别"这是不是同一个东西"的唯一线索。调和时 React 不是按位置复用节点，而是按 key 匹配：key 相同才复用旧 Fiber 并更新 props，key 不同就卸载旧的、挂载新的。所以 key 决定的是"状态和 DOM 跟谁走"。

正确的用法是给每一条数据一个稳定唯一的标识：

```tsx
// 正确：用数据自身的 id
{list.map((item) => <Row key={item.id} data={item} onSelect={onSelect} />)}
```

用下标当 key（`key={index}`）在以下场景会翻车。列表头部插入一条或删除一条时，React 认为"第 0 行还是第 0 行"，于是复用原来的 DOM 与组件实例，组件内部的状态（输入框里打的字、展开收起状态、动画进度）会跟着位置走而不是跟着数据走。用户看到的是"删掉第一条，第二条的内容变成了第一条"。列表排序、筛选后重新渲染时同样会串。修复方式有两条：一是改用数据 id；二是把行组件做成无状态的（受控 + 状态提升到列表容器），这样复用错位也不会体现为 bug。

第二个坑是把 key 当成"强制刷新"的手段。有人用 `key={count}` 来重置组件内部状态，代价是整棵子树被卸载重挂：局部状态全丢、焦点丢失、正在进行的动画被打断、图片重新加载、effect 全部重跑。现代 React 里更推荐显式的重置模式：把 key 提到真正需要重置的最小节点上，或者用 effect 监听业务 ID 变化后显式重置局部状态。

第三个坑是 key 不稳定。用随机数或 `Date.now()` 作 key，每次渲染身份都变，等于每次都强制重挂载整棵子树——这是比用 index 更糟的做法。key 必须在两次渲染之间保持稳定。

还有几个边界要知道。key 只在兄弟之间起作用，不需要全局唯一，但同一层级内必须唯一，否则 React 的复用逻辑会变得含糊。key 与元素类型的变化是两条独立的复用依据：类型变了即使 key 相同也会重挂载。另一个容易混的概念是"重挂载"与"重渲染"——key 变化导致的是卸载 + 挂载（新实例，state 重置），而 props 变化导致的是重渲染（同一实例，state 保留）。调试时如果发现组件状态莫名其妙清零，先检查 key。

**面试官追问**
- 为什么 key 只在兄弟之间有意义，跨层级重复会有什么后果？
  - 要点：key 只在同一层级的兄弟元素之间用于识别「是不是同一个东西」，React 的调和是在每个父节点的孩子列表里按 key 匹配的；跨层级重复不会互相干扰，因为它们根本不在同一个列表里。
- 列表项里有输入框，用 id 还是 index 作 key？各自的真实后果是什么？
  - 要点：用 id。列表头部插入或删除一条时，用 index 会让 React 以为「第 0 行还是第 0 行」而复用原实例，输入框里打的字会跟着位置走而不是跟着数据走，表现为删掉第一条、第二条的内容却变成了第一条。
- 如果你用 key 来重置表单状态，怎么把影响范围缩到最小？
  - 要点：把 key 提到真正需要重置的最小节点上，只挂在那一个需要清空的组件上；现代 React 更推荐显式的重置模式——用 effect 监听业务 ID 变化后显式重置局部状态，避免整棵子树被卸载重挂导致焦点丢失与动画中断。

---

### Q06-016. React 状态管理怎么选？内置能力、Redux Toolkit、Zustand、Jotai、XState 分别适合什么场景？

**考察点**：状态管理选型，Redux Toolkit，Zustand，Jotai，XState，服务端数据缓存，判据

**参考答案**

先给结论：选型不要从"哪个库更流行"开始，而要按三个问题依次过一遍——这份状态是服务端数据的镜像吗？是有限状态机的状态吗？剩下的才是全局 store，按更新频率与共享范围选型。

第一问：这是服务端数据的镜像吗？如果是（比如商品列表、用户信息、订单），它就不该进全局 store，而应该交给专门的请求缓存层（TanStack Query 这类）来管理。理由是服务端数据有自己的生命周期——过期、重新验证、失效重取、竞态、乐观更新——用一份普通 store 存这些数据，你会同时维护两份缓存（store 一份、缓存库一份），还得手动同步它们，并且很容易出现"页面显示旧数据但接口已更新"的错位。这一步判断错了，后面选什么库都是错的。

第二问：这是有限状态机的状态吗？如果业务有明确的状态、事件、非法转移（比如支付流程、上传与断点续传、审批流、多步骤表单、需要回溯或并行分支的流程），XState 这类状态机方案的价值最大：它把"当前允许做什么"变成显式声明，能避免"用一堆布尔量拼出不可能的状态"（比如 isLoading、isError、isSuccess 同时为 true）。代价是学习成本最高，简单的增删改查用它就是浪费。

第三问：剩下的真正的客户端全局状态，按团队规模和可观测性需求选。React 内置（useState / useReducer / Context）适合局部状态、复杂状态转移用 useReducer、低频小范围共享用 Context；当一个状态每秒变好几次且影响面大时，内置能力就不够了。Redux Toolkit 适合中大型应用：action 语义统一、DevTools 时间旅行与 action 日志、审计与埋点中间件、可预测的单一数据流，代价是样板代码和心智负担，小项目用它是负收益。Zustand 适合中小规模与轻量全局：API 极简，选择器天然支持细粒度订阅，代码量小上手快；代价是 action 语义弱，容易写成随意的 setState，复杂流程与可审计性弱于 Redux。Jotai 适合细粒度、原子化的状态，派生值用原子组合表达，依赖图能自动裁剪订阅；代价是状态关系复杂后依赖图难以追踪。

最后是"两个都不该用"的情况：纯服务端渲染的内容站根本不需要客户端 store；表单用受控组件或专用表单方案；URL 能表达的状态（分页、筛选条件、标签页）放路由参数或 query，不要放 store——放 store 会导致刷新丢失、无法分享链接。

一句话总结：服务端数据交给请求缓存，状态机交给状态机库，剩下的按"团队规模 + 是否需要可追溯"在 Redux Toolkit 与 Zustand 之间选。

**面试官追问**
- 一个中后台项目同时有列表查询、表单流程和实时消息，你会怎么分配这三块状态？
  - 要点：列表查询是服务端数据的镜像，交给请求缓存层管理，不要进全局 store；表单流程若状态与事件明确、存在非法转移可能，就用状态机方案建模；实时消息是高频全局状态，用带选择器的 store 按主题订阅以控制更新影响面。
- Redux Toolkit 的代价具体是什么？什么规模的项目用它明显不划算？
  - 要点：代价是样板代码与心智负担，action 语义、reducer 写法与 store 配置都要额外维护。小项目或状态简单的项目用它明显不划算——内置的 useState、useReducer 与 Context 已经够用，Redux 的可追溯优势发挥不出来。
- 怎么把一个 Zustand 项目迁移到 Redux Toolkit（或者反过来），代价大不大？
  - 要点：主要代价在状态语义改造：Zustand 常写成随意的 setState，迁到 Redux 要把变更收敛成语义化 action 并重写组件里的写入逻辑，还要补上 store 配置与中间件；反向迁移则可以先只把复杂子状态迁过去。

---

### Q06-017. Server Components 和 Server Actions 的边界在哪里？能用代码说明吗？

**考察点**：Server Components，Server Actions，'use client' / 'use server'，序列化边界，RSC 安全

**参考答案**

先给结论：这是两个方向相反但配套的能力。Server Component 让"组件"在服务端执行，把渲染结果（而不是组件代码）发给客户端；Server Action 让"函数"在服务端执行，客户端通过引用调用它。一个管"读"，一个管"写"。

边界在序列化。服务端组件的渲染结果要传给客户端，中间只能传可序列化的东西——字符串、数字、普通对象、React 元素（可以作为 children 传下去）。函数、class 实例、Symbol 不能穿过这条边界，所以服务端组件不能直接给 DOM 元素绑事件处理函数，也不能用 useState、useEffect 这类只在客户端成立的 Hook。交互必须放进标记了 'use client' 的客户端组件里。

服务端组件的例子：

```tsx
// app/products/[id]/page.tsx —— 服务端组件（没有 'use client'）
import { getProduct } from '@/lib/db';
import AddToCartForm from './AddToCartForm';   // 客户端组件

export default async function ProductPage({ params }: { params: { id: string } }) {
  const product = await getProduct(params.id);   // 只在服务端发生，不暴露给客户端

  return (
    <main>
      <h1>{product.name}</h1>
      <p>{product.description}</p>
      <AddToCartForm productId={product.id} />
    </main>
  );
}
```

Server Action 的例子：

```tsx
// app/actions/cart.ts —— Server Action
'use server';

type Result = { ok: boolean; message: string };

export async function addToCart(prev: Result, formData: FormData): Promise<Result> {
  const productId = String(formData.get('productId') ?? '');
  const qty = Number(formData.get('qty') ?? '1');

  if (!productId || !Number.isFinite(qty) || qty <= 0) {
    return { ok: false, message: '参数不合法' };
  }

  const session = await currentSessionId();        // 服务端可信来源，不接受客户端传入身份
  await db.cart.insert({ productId, qty, sessionId: session });
  return { ok: true, message: '已加入购物车' };
}
```

客户端组件消费它：

```tsx
// app/products/[id]/AddToCartForm.tsx —— 客户端组件
'use client';
import { useActionState } from 'react';

export default function AddToCartForm({ productId }: { productId: string }) {
  const [state, formAction, pending] = useActionState(addToCart, { ok: false, message: '' });

  return (
    <form action={formAction}>
      <input type="hidden" name="productId" value={productId} />
      <input type="number" name="qty" defaultValue={1} min={1} />
      <button disabled={pending}>{pending ? '加入中…' : '加入购物车'}</button>
      {state.message ? <p role="status">{state.message}</p> : null}
    </form>
  );
}
```

坑与边界有几处。第一，'use client' 是模块级边界：从那个模块开始，它导入的所有模块都会进客户端 bundle，所以要在文件顶部只标记真正需要的叶子组件，不要把一个大模块整体标成客户端。第二，Server Action 的参数与返回值必须可序列化；Action 本质上是服务端的一个 POST 端点调用，必须自己做鉴权、来源校验，绝不能信任客户端传来的用户身份或价格。第三，服务端组件里可以导入客户端组件，反过来不成立：客户端组件导入服务端模块会报错（通常用 server-only 包来强制这一点）。第四，"能不能在服务端组件里写 hook"要看这个 hook 是不是只能在客户端跑——像 useState/useEffect 只能客户端，而像读取数据库、访问文件系统的模块只能服务端。

最后是安全提醒，这件事有真实案例：2025-12 RSC 相关实现曾曝出严重的远程代码执行与源码泄露问题，修复版本是 19.0.1 / 19.1.2 / 19.2.1。教训是 RSC 是高价值攻击面——不要自行拼接未打补丁的 react-server-dom 相关包，要让框架与服务端渲染相关的依赖保持同步升级，并且不要把不可信输入拼进框架的 RSC 请求路径。

**面试官追问**
- Server Component 里能不能定义并传递一个函数给客户端组件？为什么不行？
  - 要点：不能。服务端组件传给客户端的是渲染结果，中间只能传可序列化的东西——字符串、数字、普通对象、React 元素，函数、class 实例与 Symbol 都穿不过这条边界；交互必须放进标记了 use client 的客户端组件里。
- 一个 Server Action 被直接用 fetch 调用（而不是通过框架的 action 机制），需要注意什么？
  - 要点：Server Action 本质是服务端的一个 POST 端点调用，直接 fetch 要自己带上框架约定的请求格式，并且必须自己做鉴权与来源校验，绝不能信任客户端传来的用户身份或价格；身份要从服务端可信来源取。
- 什么时候你会把一个组件从服务端挪到客户端，代价是什么？
  - 要点：当它需要交互——事件处理、state、effect 这类只在客户端成立的 Hook——时才标成客户端组件。代价是 use client 是模块级边界，从那个模块开始导入的所有模块都会进客户端 bundle，所以只标真正需要的叶子组件，不要把大模块整体标成客户端。

---

### Q06-018. React、React Server Components 和传统 SPA 怎么选？给几条可操作的判据。

**考察点**：选型判据，CSR，SSR，RSC，首屏与 SEO，交互密度，部署形态

**参考答案**

先给结论：这三者不是"新旧替代"关系，而是同一套 React 在不同负载下的三种部署形态。选择时依次问四个判据：首屏要不要被抓取和分享？首屏之后的交互有多密？数据要不要跨服务聚合？你有没有服务端运行时？四个问题的答案组合起来，基本就定了形态。

四个判据逐个展开。第一，首屏是否需要搜索引擎抓取、需要社交卡片预览、需要能被分享后立刻看到内容？需要就必须有服务端产出的 HTML，这排除了纯 CSR。第二，首屏之后的应用属性是什么？如果是高度交互的工具（看板、编辑器、实时协作、拖拽设计器），客户端状态和事件密度都很高，把交互部分做成客户端岛屿、其余走服务端，是合理的；但如果整个应用都是这种属性，RSC 的收益就有限。第三，首屏数据是否需要跨多个后端服务聚合？如果需要又不想在客户端形成请求瀑布，服务端聚合是明显更优的。第四，团队是否有能力运维 Node 或边缘运行时？没有的话纯静态托管（CDN + 对象存储）的形态更省心。

三种形态的具体差异。传统 SPA（CSR）：HTML 里只有一个空壳，数据在客户端取。优点是部署极简（静态托管即可）、交互完全自由、缓存与鉴权逻辑都在前端掌控；代价是首屏白屏、SEO 差、请求瀑布常见、弱网体验差。同构 SSR（一个代码库跑两端并 hydrate）：SEO 与首屏都变好，代价是服务端要跑一遍 React 渲染，hydration 仍要付出全量 JS 下载与 DOM 比对的成本，并且组件必须"同构可写"——不能只在客户端跑的代码要隔离。RSC：组件在服务端执行，客户端只拿到渲染结果和必要的客户端组件代码，首屏 JS 显著减少，服务端组件可以直接用 Node 生态（数据库、文件系统、内部服务），也不再要求组件同构可写；代价是架构约束更强（不能有交互、不能任意传函数）、缓存与副作用模型需要重新设计、可用性取决于框架支持度。

选型上最容易犯的错是"为了新而新"。一个登录后的中后台管理系统，交互密集、无 SEO 需求、部署在静态托管上，硬上 RSC 只会把复杂度推高而收益为零。反过来，一个内容型站点首屏要快、要 SEO，数据来自多个内部服务，RSC 几乎是最优解。还有第三种常见形态：静态生成（SSG）+ 增量再生 + 少量客户端取数，它在内容稳定、更新不频繁时比 SSR 更省服务器资源，选型时应把它一并纳入比较。

一个务实的判断法：如果你的页面首屏内容对用户价值和 SEO 都重要、数据来源异构、交互集中在局部区域（评论区、筛选器、购买按钮），那么"服务端渲染内容 + 客户端岛屿承载交互"是收益最高的组合；如果应用几乎全是交互而几乎没有内容，那本质上是 SPA，套一层 SSR 只是增加首屏时间。

**面试官追问**
- hydration 的成本具体花在哪几块？RSC 从哪几块把它降下来了？
  - 要点：hydration 的成本主要是下载客户端 JS、解析执行，以及在服务端已产出的 DOM 上做比对与事件绑定的初始化。RSC 把服务端组件的执行留在服务端，客户端只拿渲染结果与必要的客户端组件代码，从而省掉这块 JS 与对应的执行。
- 什么内容适合 SSG，什么必须 SSR？判断标准是什么？
  - 要点：判断标准是内容更新频率与是否千人千面。日更以下、整页千人共享的内容走 SSG；更新频率不确定的先按 ISR 设计再调 TTL；整页千人千面、含用户数据的必须 SSR，或把个性化推到客户端取数。
- 一个已有的大型 SPA 想迁到 RSC，迁移顺序应该怎么排、风险在哪？
  - 要点：先按「服务端渲染内容 + 客户端岛屿承载交互」把内容型页面切出去，交互密集的部分留作客户端组件，逐步收敛。风险在于缓存与副作用模型要重新设计、use client 边界标粗就会把大模块打进客户端 bundle，同构不可写的代码也要隔离。

---

### Q06-019. React 19.2 新增的 <Activity> 是什么？visible 和 hidden 两种模式分别用来做什么？

**考察点**：<Activity>，visible/hidden 模式，预渲染，保持挂载，状态保留，副作用生命周期

**参考答案**

先给结论：<Activity> 是 React 19.2 新增的组件，用来表达"这块 UI 在某些时刻可见、在某些时刻不可见但仍然保持挂载"。它有两种模式：mode="visible" 正常显示并可交互；mode="hidden" 把内容从视觉上隐藏（不可见、不占位、不能交互），但组件的状态与 DOM 保持不变（隐藏时它的 effect 会被销毁），并且可以在隐藏期间预先渲染好内容，等切回 visible 时立刻呈现。

它的价值在两个场景。一是"保留现场"：路由切换时把上一页留在 hidden 而不是卸载，返回时表单内容、滚动位置、展开状态都还在，用户感知不到重建。二是"预渲染"：在用户还没点到之前，就在后台把下一个页面的内容渲染好（数据已经就绪时），用户点击时直接显示，体感上是瞬时的。这两件事传统做法都要靠手工管理：要么卸载丢状态，要么用 CSS 隐藏但 React 不知道、依然参与渲染与提交。

必须分清它和 Suspense 的区别：Suspense 解决"数据还没准备好，先显示 fallback"；<Activity> 解决"内容已经就绪，只是暂时不想让它出现在屏幕上"。前者是等待，后者是暂存。

坑与边界有几处。第一，hidden 状态的子树仍然占用内存，组件状态与 DOM 保留，但订阅会被清理、effect 会被销毁，长时间隐藏的大子树会持续占用内存，这是它与卸载的取舍——你换来的是状态保留，付出了内存占用。第二，hidden 里的组件不响应任何用户交互，把它当成"两个页面同时可用"是误用。第三，预渲染需要在合适的时机发生，数据没到位时预渲染没有意义；通常的做法是在隐藏状态下发起数据请求，就绪后切换到 visible 模式。

还有一个实践上的注意点：<Activity> 的模式切换是 React 层面的可见性管理，它保证隐藏时不参与布局与绘制，也保证再次显示时 DOM 与状态是对齐的——这比手写 `display: none` 加上"假装卸载"的做法可靠得多，因为手写方案里组件仍在参与渲染，其 effect 也在跑，你只是骗了自己的眼睛。

先说怎么验证，因为它能一次性把 <Activity> 的语义钉死，也是面试现场区分"真用过"和"看过文档"的试金石。用 `npx create-vite@latest activity-demo --template react-ts` 起一个最小工程，`npm i && npm run dev` 跑起来后先敲 `npm ls react` 确认锁定的版本里确实导出了 <Activity>——这个 API 是 React 19.2 才有的，低版本上 import 直接失败而不是静默降级。再按下面这个最小复现搭两个 tab，来回切 mode，验证点是四个：Elements 面板里被隐藏那棵子树的 DOM 节点还在，节点上挂的是 `display: none`（不是 `visibility: hidden`，节点也没有被移除）；Console 里切到 hidden 打印的是 effect 的 cleanup，切回 visible 打印的是 effect 重新执行；计数器的数值和 textarea 里的草稿都还在；React DevTools Profiler 里能看到隐藏子树仍会因新 props 产生渲染，但这次渲染被推迟到低优先级。React 19.2 的 Performance Tracks 在 Chrome DevTools 的 Performance 面板里能直接印证：Scheduler 轨会显示这段工作被降级延后，Components 轨能看到 Mount 这类标记。开发期挂上 <StrictMode>，它会主动做一轮 Activity 的卸载与挂载，能提前暴露"只在挂载时清理、没写 cleanup"的副作用。

```jsx
// ActivityDemo.tsx —— 验证 <Activity> 语义的最小复现
import { Activity, useEffect, useLayoutEffect, useRef, useState } from 'react';

function Panel({ title }: { title: string }) {
  const [count, setCount] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    console.log('[effect mount]', title);
    return () => console.log('[effect cleanup]', title);
  }, [title]);

  // DOM 副作用不会随 hidden 自动停止，必须自己清理
  useLayoutEffect(() => {
    const el = videoRef.current;
    return () => el?.pause();
  }, []);

  return (
    <section>
      <h2>{title}</h2>
      <button onClick={() => setCount((c) => c + 1)}>count={count}</button>
      <textarea />
      <video ref={videoRef} src="/demo.mp4" muted playsInline />
    </section>
  );
}

export default function App() {
  const [tab, setTab] = useState<'a' | 'b'>('a');
  return (
    <>
      <button onClick={() => setTab('a')}>A</button>
      <button onClick={() => setTab('b')}>B</button>
      <Activity mode={tab === 'a' ? 'visible' : 'hidden'}>
        <Panel title="A" />
      </Activity>
      <Activity mode={tab === 'b' ? 'visible' : 'hidden'}>
        <Panel title="B" />
      </Activity>
    </>
  );
}
```

线上排查按"现象 → 面板 → 根因 → 止损"走。现象是切回上一个页面表单内容空了：先在 Elements 面板确认那块 DOM 还在不在，不在了就说明用的还是条件渲染卸载，或者更隐蔽的一种——把 <Activity> 写在了条件渲染内部（`{open && <Activity>…</Activity>}`），边界跟着父级一起被卸载，Activity 等于没加；止损是把边界提到条件渲染外面。现象是隐藏的 tab 还在上报心跳、<video> 还在出声：Effects 在 hidden 时确实被清理了，但 DOM 侧的副作用不会随隐藏停止，元素还留在文档里；止损是给这类标签补一个带 cleanup 的 useLayoutEffect 主动暂停。现象是预渲染没效果、点过去照样转圈：官方口径是只有能激活 Suspense 边界的数据源（比如用 `use` 读的 Promise）才会在预渲染期被取数，写在 useEffect 里的 fetch Activity 发现不了；止损是把取数下沉到 Suspense 数据层，先让数据就绪、再切 visible。现象是内存只涨不跌：hidden 会保留 DOM 与状态，用 DevTools 的 Memory 面板做两次 heap snapshot 对比就能定位到是哪棵子树。

取舍和边界要讲清三点。第一，hidden 并非"零成本"：DOM 和状态都留着，子树仍会响应新的 props 在低优先级重渲染，被推迟的是 effect 与更新优先级，不是把它冻结；隐藏一棵很大的列表仍有渲染成本，必要时用 memo 或缩小 props 面积。第二，hidden 状态下 effect 不挂载，靠 effect 驱动的逻辑（曝光埋点、焦点管理、入场动画启动）在预渲染阶段根本不会发生，埋点要等真正 visible 之后再打，否则会虚报或重复。第三，什么时候不该用：确认弹窗、Toast、跑完就扔的中间结果这类一次性内容，直接卸载更省内存；Activity 的价值建立在"大概率还会回来"这个前提上，用户可能再也不回来的页面留着它只是纯占用。

反例有两个。一个是拿 CSS 模拟：`opacity: 0`、`visibility: hidden` 或 `height: 0` 的方案里元素仍占位、仍可聚焦、仍参与命中测试，effect 也照跑不误，等于只骗了自己的眼睛；Activity 的 `display: none` 是 React 层面的语义，布局与命中测试都真的失效。另一个是官方文档点名的边界：<Activity mode="hidden"> 包一个只返回文本的组件时，因为没有对应的 DOM 元素可以挂 `display: none`，hidden 状态下它什么都不渲染，visible 时才有文本——所以别拿 Activity 当占位符用。

坑清单收尾：Activity 边界写在条件渲染内部等于没加；把清理逻辑放在 effect 的挂载分支而不是 cleanup 函数里，hidden 时不会执行；预渲染取数放在 useEffect 里不会被提前触发；隐藏子树仍响应新 props 重渲染，大列表要额外做 memo；只渲染文本的子树 hidden 时无输出；Activity 与 ViewTransition 有联动——由 startTransition 触发从 hidden 变 visible 会播 enter 动画、反向会播 exit 动画，页面切换动画要一起设计；最后是版本，<Activity> 是 React 19.2 才引入的 API，19.0/19.1 上并不存在，升级前要确认框架实际锁定的 React 版本与 React DevTools 版本（DevTools 认得 Activity 才能在组件树里看到它）。

**面试官追问**
- <Activity> 隐藏的子树里，effect 会继续跑吗？定时器会被清理吗？
  - 要点：不会。hidden 模式下 effect 会被销毁，依赖 effect 建立的定时器与订阅随之清理；但 DOM 侧的副作用不会随隐藏停止，像 video 还在出声，需要自己写带 cleanup 的 useLayoutEffect 主动暂停。
- 用 <Activity> 做预渲染时，数据请求应该在哪里发起？
  - 要点：取数要下沉到 Suspense 数据层，用能激活 Suspense 边界的数据源（比如 use 读的 Promise），在隐藏状态发起请求、就绪后切到 visible；写在 useEffect 里的 fetch Activity 发现不了，预渲染就没有效果。
- <Activity> 和用 CSS display:none 隐藏相比，差别到底在哪？
  - 要点：Activity 的 hidden 是 React 层面的语义，布局与命中测试真的失效，effect 会被清理，还能预先渲染内容；CSS 方案里元素仍占位、仍可聚焦、仍参与命中测试，effect 也照跑，只是骗了自己的眼睛。

---

### Q06-020. Partial Pre-rendering、流式 SSR、cacheSignal 和 Node 端 Web Streams 分别解决什么问题？

**考察点**：Partial Pre-rendering，流式 SSR，Suspense 边界，cacheSignal，Web Streams，缓存失效

**参考答案**

先给结论：这四个特性服务同一个目标——让服务端渲染里"已经确定的部分"能被缓存、被提前下发，"还没确定的部分"以流的方式补上。它们分别对应缓存、传输、失效判断和运行时适配四个环节。

Partial Pre-rendering（PPR）解决"哪些部分可以缓存"。一棵树被切成静态外壳和动态洞：依赖构建期已知信息或可缓存数据的外壳可以在构建期生成并长期缓存；依赖请求上下文（cookie、用户身份、实时数据）的洞在运行时填充。效果是即使页面里有动态内容，静态部分依然能命中缓存，服务器不需要每次重新生成整棵树的静态部分。Next.js 16 的 Cache Components 就是建立在这套思路之上（基于 PPR 与 use cache）。它和传统 SSR 的区别在于：传统 SSR 每个请求都要重新渲染整棵树。

流式 SSR 解决"什么时候把内容发出去"。服务端不再等整棵树渲染完才返回，而是渲染到一个 Suspense 边界就先 flush 出去，浏览器拿到 shell 立刻渲染出骨架，剩余片段随后到达并替换。Suspense 边界因此成为流式输出的切分单位——你把边界切在哪，就决定了用户多久能看见第一屏内容、后续内容以什么粒度补上。19.2 还支持在 Node 端用 Web Streams（ReadableStream）做 SSR 输出，与流式渲染配套，这样同一套渲染代码既能跑在 Node 服务上，也能跑在边缘运行时里。

cacheSignal 解决"缓存什么时候算过期"。它是 19.2 新增的与缓存失效相关的 API，把失效状态表达成一个可以传递的信号，让缓存层与渲染层对"这份数据是否还能用"给出一致判断，避免服务端刚缓存完、客户端接手时又判定过期而触发一次多余刷新。具体的调用形态以 React 官方文档当前稳定版为准。

坑与边界：流式 SSR 会把渲染期错误推迟到浏览器端才暴露——服务端已经发出了 200 响应头和前半段 HTML，后半段才报错，用户看到的是半屏页面加一个错误提示，而不是一个干净的错误页。所以错误边界要放在 Suspense 边界内部并设计好降级样式；同时要清楚"HTTP 状态码在流式场景下只能反映第一段的情况"，对 SEO 抓取和监控埋点都有影响。另外 PPR 的价值高度依赖你的页面里静态与动态的比例——如果整页都是个性化的动态内容，PPR 帮不上什么。

**面试官追问**
- PPR 和常说的 ISR 是什么关系？两者能同时用吗？
  - 要点：两者都在「构建期预渲染加运行时按需再生」这条线上，ISR 用过期时间做粗粒度控制，PPR 把静态外壳与动态洞拆开、让静态部分长期缓存、动态部分按请求填充；Next.js 16 的 Cache Components 就建立在这套思路上。
- 流式 SSR 下，搜索引擎抓到的会不会是不完整的页面？
  - 要点：可能会。爬虫先拿到的是静态壳，很多爬虫不执行 JS，所以 SEO 关键内容必须落在壳里，否则索引里就是一个空壳页面；流式场景下 HTTP 状态码也只能反映第一段的情况，对抓取与监控埋点都有影响。
- cacheSignal 解决了哪一种"缓存不一致"？没有它的时候会出现什么现象？
  - 要点：它把缓存的失效状态表达成可传递的信号，让缓存层与渲染层对「这份数据还能不能用」给出一致判断，避免服务端刚缓存完、客户端接手时又判定过期而触发一次多余刷新。

---

### Q06-021. 性能排查的方法论是什么？React 19.2 的 Performance Tracks 能帮上什么忙？

**考察点**：性能排查方法论，Chrome Performance，长任务，React Profiler，Performance Tracks，性能预算

**参考答案**

先给结论：性能排查的唯一难点不是工具，而是"先把主观的卡顿翻译成可测量的指标与可定位的阶段"。方法论可以固定成五步：定义指标 → 抓证据 → 归因到阶段 → 一次改一处 → 建立预算。React 19.2 新增的 Performance Tracks 补齐的是第三步里最缺的一环——把 React 内部的关键时间点和浏览器的帧、网络事件画到同一条时间线上。

第一步，定义指标。"页面感觉卡"无法优化。要落到具体问题：是首次可交互时间太长、某次点击后界面无反馈、还是滚动掉帧？分别对应 LCP/TTFB、INP、帧率这类指标。有指标才有"改完是否变好"的判据。

第二步，抓证据。Chrome Performance 面板录制一段交互，看三样东西：主线程的长任务（超过 50ms 就会阻塞输入）、帧与帧之间是否有明显空白（掉帧）、以及时间轴上网络请求与脚本执行谁占了大头。

第三步，React 侧对齐。React DevTools Profiler 录一次操作，看 commit 的数量、每个 commit 的耗时、哪些组件被反复渲染；再打开 19.2 的 Performance Tracks，把 React 的调度、渲染、提交、Suspense 等待等事件与浏览器的帧对齐。这样你才能区分"是 React 渲染次数多"还是"是一次 JS 执行太慢"——这两者的修法完全相反：前者要减少渲染次数或缩小影响面，后者要优化算法、减少数据量或把计算挪出主线程。

第四步，归因到四类之一：网络（接口慢、资源多、TTFB 高）、脚本（bundle 太大、解析与执行耗时、GC 抖动）、渲染（重渲染次数多、DOM 规模大、布局抖动）、内存（对象堆积导致频繁回收）。归因错了，改动就白做。

第五步，一次只改一处，改完用同口径复测，并建立预算。预算要落到 CI 里：bundle 体积上限、关键交互的 INP 阈值、LCP 阈值，达标才算通过。

量级参考：一次 commit 渲染上百个中等复杂度组件通常就会吃掉一帧（16.7ms）的预算；交互延迟超过 200ms 就已经进入"需要改进"的区间；Profiler 里单次 commit 超过 100ms 基本可以断定存在渲染数量或单组件成本问题。测量必须用生产构建——开发模式下严格模式会重复调用渲染函数，数字虚高；Profiler 长时间录制本身也有可观开销。

坑：不要在没有指标的情况下做全量 memo 化，那只会让代码变差而数字不变；也不要只用一个工具下结论，只看 Chrome Performance 会把"React 渲染次数多"误判成"JS 慢"，只看 Profiler 又会忽略网络与浏览器渲染成本。

**面试官追问**
- 开发环境和生产环境的 Profiler 数据差很多，差在哪、该怎么对齐口径？
  - 要点：开发模式下严格模式会重复调用渲染函数，Profiler 的耗时也被放大，开发版 React 本身更慢，数字虚高。正确做法是用生产构建在接近真实的设备上测，Profiler 只用来定位结构问题，性能指标用 Chrome Performance 面板与真实用户数据验证。
- 一个组件渲染 40 次但每次只花 0.2ms，和渲染 1 次花 40ms，你会先修哪个？
  - 要点：先修渲染 1 次花 40ms 的那个，单次成本高是算法或数据量问题，收益立竿见影；渲染 40 次每次 0.2ms 总共 8ms，多半还在一帧预算内。但也要看它是不是无谓重渲染，次数问题往往更容易修。
- 性能预算应该写进 CI 的哪些环节？
  - 要点：把 bundle 体积上限、关键交互的 INP 阈值、LCP 阈值做成 CI 里的硬门禁，超预算在 PR 阶段拦截；再配合分段耗时与缓存命中率上看板告警，把构建时长与产物体积一起纳入治理。

---

### Q06-022. 错误边界能捕获什么、不能捕获什么？hydration 报错又该怎么排查？

**考察点**：错误边界，getDerivedStateFromError，异步错误，hydration mismatch，服务端与客户端不一致

**参考答案**

先给结论：错误边界负责"子树渲染崩溃后的降级"，hydration mismatch 负责"服务端 HTML 与客户端首帧不一致"。两者都不是靠吞掉异常，而是靠边界设计、降级方案和一致的渲染来收敛。

错误边界的捕获范围要说准。它能捕获的是：渲染阶段的错误、生命周期与 effect 中抛出的同步错误（发生在被它包裹的子树内）。它捕获不到的是：事件处理器里抛出的异常、异步回调（setTimeout、Promise.then、原生事件监听）里抛出的异常、服务端渲染期间抛出的错误（那会直接让整个渲染失败）、以及它自己内部抛出的错误（会向上冒泡给它的父级边界）。实践中"事件回调里的错误不会被捕获"是最常被问的一条，原因是事件处理器不在 React 的渲染/提交流程里，React 的错误边界机制根本没有机会介入——这类错误需要自己 try/catch 或使用专门的错误捕获库。

实现上，稳定版的 React 仍然要求用 class 组件：

```tsx
import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
  fallback?: (error: Error, reset: () => void) => ReactNode;
};
type State = { error: Error | null };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportToMonitoring(error, info.componentStack);
  }

  reset = () => this.setState({ error: null });

  render() {
    if (this.state.error) {
      return this.props.fallback?.(this.state.error, this.reset) ?? (
        <div role="alert">页面出错了，请重试</div>
      );
    }
    return this.props.children;
  }
}
```
边界应该放在路由级或功能模块级，而不是每个小组件都包——边界太碎会让用户看到一堆局部错误框，太粗则一个小组件的崩溃会带走整页。另外要给用户一个"重试"路径（reset 重新挂载子树）和一个可读的错误提示；React 19 起还可以在 createRoot 上配置 onCaughtError / onUncaughtError 做全局兜底上报，把"被边界捕获"和"无人捕获"两类错误分开统计。

hydration mismatch 的成因与排查要分清。典型成因：渲染期读取了只在浏览器存在的东西（window、localStorage、navigator）；使用了 Date.now()、Math.random() 这类每次渲染都不同的值；服务端与客户端的时区、locale 不一致；服务端输出的 HTML 结构不合法（例如在 `<p>` 里放 `<div>`，浏览器解析时会自动纠正结构，从而与服务端 DOM 不一致）；浏览器插件修改了 DOM；以及自定义 id 在两端生成不一致。

排查步骤：先看 DevTools 控制台的 hydration 报错，它通常会指出具体的文本差异或节点位置；然后把服务端返回的 HTML 与客户端首帧的 DOM 做对照，找第一处不一致的位置——后面的差异往往是这一处引发的连锁反应。修复原则是让首屏渲染是确定的：浏览器独有的数据放到 effect 之后再用，或者用 useSyncExternalStore 的 getServerSnapshot 给服务端提供一份确定的快照。suppressHydrationWarning 只能压掉一个层级的文本不匹配警告，它不是解决方案，只能在"这个节点确实会变、且我们接受两端不同"时谨慎使用，比如时间戳。

**面试官追问**
- 为什么事件处理器里的异常不会被错误边界捕获？要在哪里兜？
  - 要点：错误边界只接管渲染阶段与生命周期里抛出的同步错误，事件处理器不在 React 的渲染与提交流程里，错误边界机制根本没有机会介入；这类错误要自己 try/catch，或用专门的错误捕获库兜住并上报。
- 浏览器自动纠正非法 HTML 为什么会引发 hydration 失败？
  - 要点：服务端输出的 HTML 结构不合法时，比如在 p 里放 div，浏览器解析会自动纠正结构，于是客户端 DOM 与服务端输出的结构不一致，hydration 就报 mismatch；修复要让两端输出结构合法且一致。
- useSyncExternalStore 的 getServerSnapshot 解决了什么问题，不提供会怎样？
  - 要点：它给服务端渲染提供一份确定的快照，避免服务端与客户端首帧读到的外部状态不同而出现 hydration mismatch；不提供时服务端渲染缺少服务端快照，会直接失败或拿不到确定的初始值。

---

### Q06-023. 受控组件和非受控组件怎么选？React 的事件系统和表单提交又是怎么回事？

**考察点**：受控与非受控，onChange 时机，合成事件与事件委托，React 表单 action，useActionState

**参考答案**

先给结论：受控与非受控的选择取决于"谁是值的唯一来源"和"表单复杂度"。受控把值放在 React state 里，天然支持实时校验、格式化、联动；非受控把值留在 DOM 里，用 ref 或 FormData 读取，更省性能但做联动很别扭。另外要记住 React 的 onChange 不是 DOM 的 change 事件——它是 input 事件，这就是受控输入"行为和原生 value 不一样"的根源。

受控的代价在每次按键都触发一次 setState，一个几十个字段的大表单，每次按键都要跑一遍所有受控组件的渲染。缓解手段有三个：把不参与联动的字段改成非受控；把派生展示（比如格式化后的预览）拆到子组件并 memo；输入量大时用 useDeferredValue 让重计算延后，或干脆用非受控 + 提交时统一校验。反过来，受控的收益也很实在：值来源单一，永远不会出现"DOM 里的值和 state 里的值不一致"；校验与错误提示可以直接基于 state；可以精确实现"输入过程中不格式化、失焦才格式化"这类需求。

事件系统方面，React 17 起事件委托到根容器（createRoot 的容器元素）而不是 document，带来几个可观察的行为差异：e.stopPropagation() 停止的是 React 树内其他元素的处理器，跨出 React 树的原生监听器不受影响；原生的 addEventListener 挂在 document 上时，事件顺序变成"根容器上的 React 监听先触发，然后才是 document 上的原生监听"。触摸与滚轮事件在根容器上按 passive 方式注册，无法通过 preventDefault 阻止默认行为（如页面滚动），需要在目标滚动容器上自己用非 passive 监听。React 17 还移除了合成事件的池化，事件对象不再需要 persist，但跨异步回调使用事件对象时仍要小心：事件对象的 currentTarget 在回调返回后会被置空，需要用时先把它取出来存好。

表单提交方面，React 19 起 `<form>` 的 action 属性可以直接绑定一个 Server Action 或客户端函数，配合 useActionState 管理 pending 状态与校验错误回填，用 useFormStatus 在子组件里读取表单的提交状态。相比 onSubmit + preventDefault + 手动 setState，action 的好处是：pending 态由框架给出、提交状态更新按 transition 处理因而不会阻塞输入、多表单并行提交时状态不会互相覆盖。边界是：需要每键实时校验、需要完全自定义输入行为（例如输入法组合输入、粘贴特殊处理）时，仍然应该用受控组件；简单的登录框、文件上传可以直接用非受控 + action。

几个常见坑要能说出来：在受控输入上给 value={undefined} 会导致 React 在受控与非受控之间切换并报警；给了 value 却没有 onChange 会得到"只读"警告；在 onChange 里把格式化后的值直接写回 state 会让光标位置在每次按键后跳到末尾，正确做法是保存原始值，只在展示层或失焦时格式化。

**面试官追问**
- React 的 onChange 和原生 input/change 事件到底是什么关系？为什么不叫 onInput？
  - 要点：React 的 onChange 实际对应的是原生 input 事件，在输入框里每次按键都触发，所以不叫 onInput 反而容易误解；原生 change 事件是在值被提交（失焦或回车）时才触发，语义完全不同。
- 事件委托到根容器之后，stopPropagation 的行为和 React 16 之前有什么差别？
  - 要点：React 17 起事件委托到根容器而不是 document。e.stopPropagation() 停止的是 React 树内其它元素的处理器，跨出 React 树的原生监听器不受影响；原生 addEventListener 挂在 document 上时，顺序变成根容器上的 React 监听先触发。
- 表单字段很多时，你会怎么设计受控与非受控的边界？
  - 要点：只把参与联动的字段做受控，其余改成非受控，用 ref 或 FormData 在提交时统一读取；派生展示拆到子组件并 memo，输入量大时用 useDeferredValue 让重计算延后，避免每次按键都跑一遍所有受控组件。

---

### Q06-024. React 组件测试应该怎么写？和可访问性有什么关系？

**考察点**：React Testing Library，screen 查询，userEvent，act 警告，Vitest，getByRole，可访问性

**参考答案**

先给结论：组件测试的目标是验证"用户能感知到的行为"，而不是验证内部状态。React Testing Library 的整套设计都围绕这一条：优先用基于语义与可访问性树的查询（getByRole、getByLabelText、getByText），尽量不依赖 DOM 结构，最后才用 getByTestId。所以测试写得好不好，和可访问性做得好不好，其实是同一件事的两个侧面。

基本写法与工程约定：

```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

it('用户可以用键盘完成搜索', async () => {
  const onSearch = vi.fn();
  const user = userEvent.setup();
  render(<SearchBox onSearch={onSearch} />);

  await user.tab();                       // 焦点应当落在输入框上
  expect(screen.getByRole('textbox')).toHaveFocus();

  await user.keyboard('react{Enter}');
  expect(onSearch).toHaveBeenCalledWith('react');
});
```
查询一律从 screen 出发，screen 与渲染容器解耦，组件结构调整时测试不会被牵连。交互用 userEvent 而不是 fireEvent：userEvent 会模拟完整的指针与键盘序列（focus、keydown、keypress、input、change），fireEvent 只派发单个事件，因此后者测出来的常常不是真实交互路径，真实用户才会暴露的问题反而测不出来。异步等待用 findBy*（等待元素出现）与 waitFor（等待某个条件成立），不要用固定 sleep。

最常见的失败信号是 act 警告："An update to X inside a test was not wrapped in act(...)"。它说明测试里有一个状态更新没有被等待——要么你应该 await 那个触发更新的操作（userEvent 的 Promise 要 await），要么需要显式用 act 包裹手动触发的更新。工具链上，Vite 生态下常用 Vitest + jsdom（或 happy-dom）+ @testing-library/react + @testing-library/jest-dom，断言用 jest-dom 的语义化匹配器（toBeInTheDocument、toHaveAccessibleName）；CRA 已于 2025-02 废弃，新项目不该再以 CRA 作为脚手架起点。

可访问性那一侧，最小要求是：能用 button 就不用 div 加 onClick（button 自带 role、键盘可达与焦点）；表单控件必须有 label 关联（htmlFor/id 或用 label 包裹），否则屏幕阅读器读不出字段名；ARIA 只在语义不足时补（role、aria-label、aria-describedby），不要给原生元素加错 role，也不要用 aria-hidden 藏掉可聚焦元素；弹层打开时焦点要进去、关闭时回到触发元素；键盘可达顺序与可见焦点样式要保留（不要 outline: none 了事）。自动化检查只能覆盖一部分问题，键盘走查和读屏实测仍然必要，但把 getByRole 作为主要查询手段，本身就在持续逼迫你保持语义正确——写不出 getByRole('button', { name: '加入购物车' }) 的界面，多半对读屏用户也是不友好的。

边界与反模式：不要为了测试方便到处塞 data-testid，那会掩盖可访问性缺陷；也不要用整树快照代替断言，快照对实现改动极其敏感、噪音大，快照只适合稳定的小片段。

**面试官追问**
- 为什么 RTL 推荐用 getByRole 而不是 getByTestId？各自会在什么场景下失效？
  - 要点：getByRole 基于语义与可访问性树查询，能同时验证界面是否对读屏用户友好；getByTestId 只认测试专用属性，与可访问性无关。getByRole 在语义缺失时找不到元素（没有正确 role 或无可访问名称），getByTestId 则在没埋测试 id 时找不到。
- userEvent 和 fireEvent 的差异会导致哪些常见的漏测？
  - 要点：userEvent 会模拟完整的指针与键盘序列（focus、keydown、keypress、input、change），fireEvent 只派发单个事件；只 fireEvent 一次 click 测不出焦点变化、输入未失焦、事件顺序错误这类真实交互路径的问题。
- 一个可访问的表单，在 DOM 结构上必须满足哪几条最小要求？
  - 要点：能用 button 就不用 div 加 onClick；表单控件必须有 label 关联（htmlFor/id 或用 label 包裹）；ARIA 只在语义不足时补，不要给原生元素加错 role，也不要用 aria-hidden 藏掉可聚焦元素；键盘可达顺序与可见焦点样式要保留。

---

### Q06-025. 类组件和函数组件到底差在哪？React 19 之后还需要类组件吗？

**考察点**：类组件与函数组件差异，生命周期映射关系，错误边界，getDerivedStateFromProps，实例 ref，React 19 下类组件的处境

**参考答案**

先给结论：日常业务代码一律用函数组件。类组件在当前稳定版本（React 19.2）里没有被废弃、官方仍支持和修复，但价值已经收缩到三个不可替代的能力——错误边界、指向组件实例的 ref、以及渲染期从 props 派生状态的 getDerivedStateFromProps，其余都有 Hooks 等价物。所以「还需要类组件吗」的诚实答案是：需要，但只在这三种场景主动写；其余场景看到类组件，那是历史遗留，不是推荐写法。

机制差异在于：函数组件是普通函数，每次渲染被调用一次，返回一份 React 元素描述，没有实例、没有 this，生命周期靠 Hooks 表达；类组件是 ES class 的实例，实例在整个挂载期存活，React 把 state 挂在实例上、通过 `this.setState` 触发更新。这套对应关系要能当场列出来：constructor 对应 `useState` 的初始值与 `useRef`；componentDidMount 对应 `useEffect(fn, [])`；componentDidUpdate 对应 `useEffect(fn, [deps])`；componentWillUnmount 对应 effect 的清理函数；shouldComponentUpdate 对应 `React.memo`；getSnapshotBeforeUpdate 对应 `useLayoutEffect` 里读 DOM 的那一步；static contextType 对应 `useContext`。而 componentDidCatch 与 getDerivedStateFromError 没有 Hooks 对应物——**错误边界目前只能用类组件实现**，官方文档至今标注这是类组件专属能力。

类组件真正不可替代的就是三件事。一是错误边界：渲染期抛出的错误只会被最近的上层边界接住，函数组件无法自己兜住自己子树的渲染错误，这是「用一个类组件包住一片功能区」的唯一合理理由。二是实例 ref：`useRef` 拿到的是 DOM 节点或自己往里塞东西的可变容器，拿不到实例、调不到实例方法；类组件的 ref 指向实例，可以直接 `ref.current.doSomething()`。这里有个 React 19 的变化要说准：React 19 起 `ref` 可以作为普通 prop 传给函数组件，`forwardRef` 不再是必需、官方也说明它将来会被废弃，但项目若还要兼容 React 18 或要包装类组件，仍得保留它。三是渲染期派生状态：getDerivedStateFromProps 能在渲染期间根据新 props 计算 state，Hooks 没有等价物；官方推荐「完全受控」或「渲染期调整 state」（用 prevProps ref 比对后 setState）两个替代，但都不如它简洁，这正是它留到今天的原因。

React 19 之后的位置可以从两个方向看。往上，它没被废弃，官方明确表示会继续支持。往新特性，方向全在另一边：`useEffectEvent`、`use`、`useOptimistic`、`<Activity>`、Server Components、React Compiler 的编译期自动 memoization 全都只面向函数组件，类组件既吃不到 Compiler 的优化也无法参与 RSC；生态也在单向收敛，UI、表单、查询库基本都是 Hooks 形态，类组件越来越难与之组合。

选型判据：新业务组件用函数组件；要兜住子树渲染错误，就写一个错误边界类组件包住它；要命令式句柄（聚焦、滚动）用 `useImperativeHandle`；确需渲染期派生状态又不愿把状态提到父层，用 getDerivedStateFromProps；遗留类组件保持原样，别为「统一风格」重写——收益接近零、回归风险却很高。

坑要说清几个：错误边界只捕获渲染期和生命周期里的同步错误，捕获不到事件处理器、异步回调、SSR 阶段的异常，也捕获不到它自己内部抛出的错，所以边界要分层；`this.setState` 异步批处理，componentDidUpdate 里读 `this.state` 拿到的是旧值；类组件里不能用 Hooks；componentWillMount、componentWillReceiveProps 早已移除。

```tsx
// 错误边界：目前只能用类组件实现
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  fallback?: (error: Error) => ReactNode;
}
interface State {
  error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };                                  // 渲染期兜底，展示 fallback
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('render error', error, info.componentStack);   // 上报
  }

  render() {
    if (this.state.error) {
      return this.props.fallback?.(this.state.error) ?? <p>页面出错了</p>;
    }
    return this.props.children;
  }
}
```

**面试官追问**
- 类组件的 setState 为什么是异步批处理的，这和函数组件里 setState 的语义差别到底在哪？
  - 要点：this.setState 是异步批处理的，componentDidUpdate 里读 this.state 拿到的还是旧值；函数组件的 setState 同样被批处理，但可以用函数式更新基于最新状态计算，也不存在读实例字段读到旧值的问题。类组件多出来的坑是 this 的绑定与实例生命周期。
- React 19 允许 ref 作为 prop 传给函数组件之后，forwardRef 还剩哪些必须使用的场景？
  - 要点：项目还要兼容 React 18、或要包装类组件时仍得保留 forwardRef，因为类组件的 ref 指向实例、需要 forwardRef 才能从函数组件转发过去；官方已说明 forwardRef 将来会废弃，新代码可以统一走 ref 作 prop。
- 什么情况下 getDerivedStateFromProps 属于过度设计，应该改成受控组件？
  - 要点：当这个派生状态其实由父组件算好就能传下来时，getDerivedStateFromProps 就是把本该显式的数据流绕了一圈；应该改成完全受控——把值提到父层或由父组件直接传 props，必要时用渲染期调整 state 的替代方案。

---

### Q06-026. 高阶组件（HOC）是什么？它解决了什么问题，又有哪些坑？

**考察点**：高阶组件定义，横切关注点复用，静态属性与 ref 透传，displayName，组合优于包装，custom hook 替代方案，React Compiler 的影响

**参考答案**

先给结论：HOC 就是一个「接收组件、返回新组件」的函数，本质是函数组合——它不修改原组件，而是包一层，返回一个渲染时调用原组件、同时注入额外 props 或行为的新组件。它诞生于类组件时代，用来把与业务无关的横切逻辑（日志、埋点、权限、样式注入、缓存）从组件里抽出来复用。今天它仍是合法手段，但地位已被「组合 + custom hook」取代；React Compiler 之后，连它最主要的历史价值——包一层 memo 跳过渲染——也基本失效了。

为什么会出现：React 早期没有 Hooks，也没有可用的 mixin（mixin 虽存在过，但官方不推荐并最终放弃，它隐式把行为注入类、依赖顺序脆弱、来源难追）。那时跨组件复用只有继承（耦合强、单一继承）和复制粘贴两条路，HOC 是第三种答案：把横切逻辑收敛到一处，被复用的组件完全不知道自己被增强了。这既是它流行的原因，也是它今天只剩边缘地位的原因。

原理上容易漏掉一点：HOC 返回的是一个组件，逻辑跑在包装组件里，它的 state 和 Hooks 属于包装组件——`withXxx(Component)` 里的 `useEffect` 在包装组件挂载时执行、卸载时清理，不是内层组件的生命周期。反过来说，若 HOC 注入一个每次渲染新建的对象，内层每次都拿到新引用，memo 全部失效。

坑按严重程度排。**静态属性丢失**：被包装组件的 `static` 成员、propTypes、defaultProps 不会自动传出去，需要 hoist-non-react-statics 这类库手动搬运。**ref 转发**：函数组件没有实例，要靠 `forwardRef`；多层 HOC 叠加时 ref 必须逐层转发，断一层就静默失效（React 19 起 ref 可直接作 prop 传入，老写法迁移时要统一）。**displayName**：不手动设置，DevTools 里就是包装函数名或 Unknown，叠加几层就没法调试。此外 HOC 的调用必须放在模块顶层，写在 render 里每次渲染都产生新的组件类型，整棵子树被卸载重挂、状态全丢；注入 props 与外部传入 props 的优先级也要明确，通常外部优先，否则调用方无法覆盖。

现代替代方案有三条，按优先级选。第一是 **custom hook**：把逻辑抽成 hook 由调用方自己组合，不增加组件层级、不影响 ref 与静态属性、DevTools 干净、没有 props 覆盖的歧义，是目前首选。第二是**组合优于包装**：复用的是「渲染结构」而非「逻辑」时，把内容通过 children 或 render prop 传进去，让被包装组件保持纯净；但 render prop 每次渲染都会产生新函数，子组件失去 memo 能力，这是它后来被 custom hook 取代的原因。第三是 React Compiler：它能在编译期自动插入 memoization、让依赖引用保持稳定，HOC 最常见的两个用途——「包一层 memo 以跳过渲染」和「包一层 useMemo 以稳定引用」——不再需要手写，HOC 的性能叙事随之瓦解。

选型判据：给第三方组件做增强且对方没有 hook 版本、需要在不改动被包装组件源码的前提下注入 props（i18n、主题、权限）、需要在路由或页面级别做统一门禁与埋点注入时用 HOC，这是它现在最站得住的场景。反过来，只想抽一段可复用逻辑就写 custom hook；只想复用一段 UI 结构就写普通子组件；只想「加个缓存」直接用现成的查询库。判断很简单：去掉这层包装、改为在组件内部调用一个 hook，业务代码会不会更短更清楚？会，就该用 hook。

```tsx
import { useRef, type ComponentType } from 'react';

type Injected = { track: (event: string) => void };

// HOC：注入埋点能力，并保留被包装组件的名字
export function withTracking<P extends object>(
  Component: ComponentType<P & Injected>
): ComponentType<Omit<P, keyof Injected>> {
  function WithTracking(props: Omit<P, keyof Injected>) {
    const seq = useRef(0);                       // 状态属于包装组件，不是内层组件
    const track = (event: string) => {
      seq.current += 1;
      console.log('[track]', event, seq.current);
    };
    return <Component {...(props as P)} track={track} />;
  }
  WithTracking.displayName = `withTracking(${Component.displayName || Component.name || 'Anonymous'})`;
  return WithTracking;
}

// 等价的 custom hook 写法：没有额外层级，没有 ref 与静态属性问题
export function useTracking() {
  const seq = useRef(0);
  return (event: string) => {
    seq.current += 1;
    console.log('[track]', event, seq.current);
  };
}
```

上面这个 HOC 的 `track` 每次渲染都是新函数，内层组件即使包了 `React.memo` 也会每次重渲染；要么把它 `useCallback` 稳定住，要么改用 hook 方案由调用方自己 `useCallback`。

**面试官追问**
- 为什么 HOC 包装出来的组件上的 `React.memo` 常常会失效？
  - 要点：HOC 注入的 props 常常每次渲染都是新对象或新函数——注入一个每次新建的对象，内层每次都拿到新引用，浅比较必然不等，memo 形同虚设；要么把注入的东西稳定住，要么改用 custom hook。
- hoist-non-react-statics 到底要搬运哪些属性？哪些绝对不能搬？
  - 要点：要搬的是被包装组件上的自定义 static 成员与 propTypes、defaultProps 这类静态属性，让外层包装组件保留它们；不能搬的是 React 自己消费的那些（如 displayName、propTypes、defaultProps、contextType 等）以及 name、length、prototype 这类内建属性。
- React Compiler 自动 memo 之后，HOC 还剩哪些不可替代的价值？
  - 要点：HOC 最常见的两个用途——包一层 memo 跳过渲染、包一层 useMemo 稳定引用——都被编译器的自动记忆化取代了；剩下仍站得住的是给第三方组件做增强、在不改动被包装组件源码的前提下注入 props，以及在路由或页面级别做统一门禁与埋点注入。

---

### Q06-027. React 里组件之间有哪些通信方式？各自适合什么场景？

**考察点**：props 透传，state 提升，Context，ref 命令式句柄，外部 store 订阅，事件订阅，URL 作为状态，通信方式选型判据

**参考答案**

先给结论：组件通信没有「最好的方式」，只有一条选型主线——按耦合半径从近到远排：越近用越轻越显式的机制，越远越要把状态放到组件树之外（URL 或 store），让传递路径不经过中间组件。

第一层是 **props 透传**：显式、可测、没有魔法，代价是「祖父给孙辈传值」就出现 props drilling，中间层被迫变成纯管道；适用一到两层、路径明确时，别过度设计。第二层是 **state 提升**：共享状态放到最近的共同祖先，由祖先持有并通过 props 分发；代价是共同祖先的层级会随组件树演进上移，祖先自身一旦高频更新就带着所有子分支重渲染，组件也被绑死在具体祖先结构上；适用表单、面板、标签页这类有天然共同祖先的场景。第三层是 **ref 命令式句柄**：`useImperativeHandle` 或类组件实例 ref，父组件拿到句柄去调聚焦、滚动、展开；特点是不传数据只传操作能力，但绕开了数据流、时序脆弱、可读性差，只适合命令式、一次性、与渲染结果无关的交互。第四层是 **Context**：跨层传递一份依赖（主题、语言、当前用户、表单实例）；优点是调用方不用知道中间隔了几层，缺点有两个，一是**性能陷阱**——value 一变所有消费者都重渲染，而且这个重渲染是穿透式的，中间层 `memo` 拦不住，因为消费者订阅的是 context 而不是 prop，二是**隐式依赖**——组件读了哪个 context 只能靠约定和文档得知；补救手段是按更新频率拆成多个 context、value 用 `useMemo` 稳定、消费者组件自身 memo，或者把高频变化的部分挪到外部 store。第五层是**外部 store**（Zustand、Redux Toolkit、自研订阅配 `useSyncExternalStore`）：应用级的可写共享状态，用选择器做到「谁关心谁重渲染」；代价是多一套心智模型与依赖，追踪一次更新的来源比 props 链路费劲；适用跨模块、跨路由、跨层级的状态。第六层是**事件订阅**（EventEmitter、自定义事件、浏览器 CustomEvent）：跨框架、跨微前端、跨 DOM 树；代价是完全隐式、时序不确定、调试只能靠日志；适用插件系统与埋点这类解耦优先于可读性的场景。第七层是**URL 作为状态**（path、query、hash）：可分享、可刷新、可前进后退的状态一律放 URL；边界是敏感信息、大体积临时状态、复杂对象都不适合序列化进地址栏。最后是跨服务端边界那一类（Server Components 的 props、Server Actions），只适用于服务端渲染场景。

选型判据一句话：**一层用 props；有共同祖先且低频用 state 提升；跨层只读依赖用 Context；应用级可写状态用外部 store；需要分享和后退用 URL；命令式动作用 ref；跨系统边界才用事件订阅。** 反模式同样明确：把每秒都变的进度塞进 Context；用 Context 承担全应用状态管理，它会变成隐式全局变量，重构时没人知道谁在写；用事件订阅传业务数据，把数据流变成事件流，追踪成本极高；把所有状态塞 URL，地址栏会变成数据库，页面一长就不可用。

```tsx
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

const ThemeCtx = createContext<'light' | 'dark'>('light');
const CartCountCtx = createContext(0);

// 关键：按更新频率拆成两个 context，避免高频值拖垮低频消费者
function AppProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [cartCount, setCartCount] = useState(0);

  const themeValue = useMemo(() => theme, [theme]);
  const cartValue = useMemo(() => cartCount, [cartCount]);

  return (
    <ThemeCtx.Provider value={themeValue}>
      <CartCountCtx.Provider value={cartValue}>{children}</CartCountCtx.Provider>
    </ThemeCtx.Provider>
  );
}

function useTheme() {
  return useContext(ThemeCtx);
}

function useCartCount() {
  return useContext(CartCountCtx);
}
```

**面试官追问**
- 为什么 Context 引起的消费者重渲染无法用 `React.memo` 在中间层拦下来？
  - 要点：React.memo 比较的是 props，Context 更新是一条绕过 props 的独立通道——消费者订阅的是 context 而不是 prop，所以中间层包不包 memo 都拦不住 Provider value 变化带来的重渲染。
- 什么情况下你会选择把状态放进 URL，而不是放进 store？
  - 要点：可分享、可刷新、可前进后退的状态一律放 URL，比如分页、筛选条件、标签页；放 store 会导致刷新丢失、无法分享链接。边界是敏感信息、大体积临时状态与复杂对象不适合序列化进地址栏。
- 「Context 能穿透多层」这句话为什么既是优点也是陷阱？
  - 要点：优点是调用方不用知道中间隔了几层，跨层传一份共享依赖很省事；陷阱是它把依赖变成隐式的——组件读了哪个 context 只能靠约定和文档得知，而且 value 一变所有消费者一起重渲染，中间层的 memo 也拦不住。

---

### Q06-028. immutable（不可变更新）在 React 里到底怎么用？为什么这么重要？

**考察点**：引用相等与 Object.is，状态不可变约束，展开运算符，immer 与结构共享，Proxy 适用边界，数组原地修改的坑

**参考答案**

先给结论：React 判断「状态变没变」用的是引用相等（内部是 `Object.is`）。所以 immutable 在 React 里的准确含义不是「数据不能改」，而是「**改动时必须产生新的引用，旧引用指向的内容保持不变**」。写错了通常不报错，只会「不更新」或者「在某个无关的时刻突然更新」，属于最难查的一类 bug。

为什么必须这样，有四层原因。其一，bail-out 机制：`setState(next)` 时 React 比较新旧值，`Object.is` 为真就直接跳过这次更新，组件根本不重新渲染，DOM 也就不会变。其二，`React.memo`、shouldComponentUpdate 以及 React Compiler 自动插入的 memoization，全都建立在「props 引用相同即视为未变」这个前提上；状态如果原地改，引用永远相同，memo 等于没开。其三，并发渲染的正确性：React 要求渲染阶段是纯函数、读到自洽的旧树，组件在渲染期间直接改 state 对象会污染正在显示的那棵树，下一次渲染看到被改脏的数据，表现为莫名其妙的串数据。其四，调试与时间旅行：Redux DevTools 的时间旅行、Immer 的结构共享，都靠「旧快照永不变形」才成立。

三种主流写法。第一种**手写展开**，零依赖、性能可预测、意图最清楚：一层用 `{ ...state, name: 'x' }`，数组追加用 `[...list, item]`，数组更新用 `list.map(x => x.id === id ? { ...x, done: true } : x)`；缺点是深层嵌套要一层层展开，漏掉某一层的拷贝就是静默失效。第二种是 **Immer**：`produce(base, draft => { draft.user.profile.name = 'Ada' })` 返回一个结构共享的新对象，你能在 draft 上像可变对象一样随便改，深嵌套表单与树形结构写起来很顺手；代价有三条，别只说「它更快」——每次 produce 都要创建 Proxy 并做结构共享，有真实开销，表单里每次按键全量 produce 一个大对象就是热路径；Immer 默认开启 auto-freeze，会把你传进去的 base 对象冻结，之后再对它做可变操作会静默失败或抛错；Immer 只适用于 plain object 与数组这类可代理对象，DOM 节点、class 实例、第三方可变对象放进 state 后用 Immer 处理会出怪问题，而这些东西本来就不该进 state。第三种是**结构共享数据结构**（Immutable.js 这类持久化结构），Immer 内部用的就是「结构共享加 Proxy」的思路，适合超大列表与深层树，配合 patch 可以只把差异传给服务端。

坑的清单要背下来。最经典的是**直接改数组长度**：`state.items.length = 0` 后 `setItems(state.items)`，引用没变，React 认为什么都没发生，界面保持旧样，但数据已经被改了，于是下一次任何无关的 setState 会让界面突然显示被改过的数据，这种「幽灵状态」极难排查；同类的还有 push、splice、`arr[i] = x` 原地改元素，以及改嵌套对象后传同一个引用。另外几个常见错法：只拷贝了顶层忘了嵌套层；把 Immer 的 draft 泄漏出去（传给子组件保存、在异步回调里再用，函数结束后 draft 即失效）；在渲染阶段直接改 state 对象违反纯函数约束；把 `useMemo` 当成 immutable 的替代品——memo 只稳定引用，不会帮你生成新的 state 对象。

选型判据：状态只有一两层浅结构，用手写展开，最快最直白；状态深（多步表单、嵌套配置、树），Immer 值得引入，或用 reducer 把更新收敛成领域函数；超大列表或深层树且更新频繁，用结构共享库或 patch 机制，避免每次全量拷贝；热路径（每次按键、拖拽）不要用 Immer 全量 produce，改成细粒度 reducer 或局部状态。与 React Compiler 的关系也要讲一句：Compiler 会在编译期自动 memo 依赖，也专门识别 Immer 的 `produce`，但「状态更新要产生新值」这条铁律与 Compiler 无关——它不会帮你把一个被原地修改的对象变成新的。

```tsx
// ❌ 直接改长度：引用未变，React 认为状态没变化 → 界面不更新，数据却已改
items.length = 0;
setItems(items);

// ❌ 改了嵌套对象却传同一个引用
state.user.profile.name = 'Ada';
setState(state);

// ✅ 手写展开：一层
setItems([...items]);
setState({ ...state, count: state.count + 1 });

// ✅ 手写展开：数组里更新某一项
setItems(items.map(it => (it.id === id ? { ...it, done: true } : it)));

// ✅ Immer：深层嵌套
import { produce } from 'immer';
const next = produce(form, draft => {
  draft.user.profile.name = 'Ada';
  draft.tags.push('react');
});
setForm(next);
```

**面试官追问**
- 为什么 Immer 生成的 state 一定能通过 `Object.is` 比较，而手写 `{ ...state }` 不一定？
  - 要点：Immer 做结构共享，没有实际修改时直接返回原引用，Object.is 判定为「没变」，组件不会白白重渲染；手写 `{ ...state }` 无论改没改都产生新的顶层引用，Object.is 永远判定为「已变」。
- Immer 的 auto-freeze 冻结了传入的 base 对象，会在什么场景引发难以定位的问题？
  - 要点：auto-freeze 默认开启，会把传进 produce 的 base 对象冻结，之后再对它做可变操作会静默失败或抛错；典型是拿同一份 state 去更新外部可变结构，或把 DOM 节点、class 实例、第三方可变对象放进 state 后再用 Immer 处理，失败点离原因很远。
- React Compiler 自动 memo 之后，手写 immutable 更新还需要坚持吗？
  - 要点：需要。Compiler 会自动缓存依赖、也专门识别 Immer 的 produce，但「状态更新要产生新值」这条铁律与 Compiler 无关——它不会帮你把被原地修改的对象变成新的；直接改数组长度这类写法依然会导致引用不变、界面不更新。

---

### Q06-029. React Router 有哪几种模式？它们的实现原理和取舍是什么？

**考察点**：BrowserRouter，HashRouter，MemoryRouter，history 抽象与 popstate，数据路由 loader/action，服务端渲染静态路由

**参考答案**

先给结论：React Router 的内核只有一件事——把 URL 变成一棵可渲染的路由树，并把交互写回 URL。所谓不同模式，只是三个变量的不同取值：URL 存在哪（浏览器地址栏还是内存）、历史栈存在哪（浏览器 history 还是内存）、渲染发生在哪（浏览器还是服务端）。

浏览器环境里的三种路由器。**BrowserRouter** 基于 HTML5 History API，URL 干净（`/users/1`），是绝大多数应用的默认选择；代价是与服务器耦合——服务器必须把所有前端路由 fallback 到入口 HTML，否则用户直接访问 `/users/1` 或刷新页面就是 404，部署到子路径还要正确设置 basename。**HashRouter** 把路由放在 `#` 后面（`/app#/users/1`），hash 变化不发请求，静态托管（对象存储、CDN、GitHub Pages 这类没有 rewrite 能力的托管）零配置可用；代价是 SEO 很差、hash 后面的路径通常不会被分析工具采集、部分服务器与代理对 fragment 的处理不一致、分享链接必须带 hash。**MemoryRouter** 完全不碰浏览器的 URL 和 history，路由历史只存在内存对象里，地址栏始终不变，它是为服务端渲染、组件测试、非浏览器环境准备的。判据很清晰：有后端、能配置 rewrite 用 BrowserRouter；纯静态托管且没有 rewrite 能力用 HashRouter；SSR、Storybook、单测、非浏览器环境用 MemoryRouter。

实现原理分三层。第一层是 history 抽象：内部有 createBrowserHistory、createHashHistory、createMemoryHistory 三个工厂，产出同一套接口的对象（push / replace / go / back / forward / location / listen），差别只在底层读写的是 `window.history`、`location.hash` 还是内存数组。第二层是双向同步：`pushState` 和 `replaceState` **不会**触发 popstate，所以程序化跳转时由 history 对象自己更新内部 location 并通知所有 listen 回调；用户点前进或后退时 popstate 触发，history 监听到它、把新的 location 推给订阅者，Router 收到后 setState 重新解析；HashRouter 监听的是 hashchange。理解「popstate 只管前进后退、不管 pushState」这一点，就能解释绝大多数「手动改地址栏后组件没反应」「连续 push 之后后退步数不对」的问题。第三层是路由匹配：Router 把 `<Route>` 声明编译成一棵带分支的匹配树，用 pathname 逐段匹配，`:param` 提取动态段，`*` 兜底，匹配结果决定渲染哪个元素以及嵌套路由的 `<Outlet />` 内容。

第四层是数据路由（loader / action），这是近年的主线演进。传统做法是在组件里 `useEffect` 发请求、数据回来再 setState，于是有瀑布请求、竞态、闪烁；数据路由把取数提前到「导航期间」：路由匹配时先执行 loader，拿数据期间渲染 pending 或 fallback，数据就绪后再渲染真正的路由；action 负责表单提交这类写操作，配套 useNavigation、useFetcher、useLoaderData 消费。取舍是数据与路由声明绑定、嵌套关系清晰，但缓存与失效策略要自己管；判据是页面级数据加提交加 pending/错误态这一整类需求，数据路由非常合适，高频细粒度跨页面复用的数据则用专门的查询库。

SSR 的坑必须讲，这是实际项目里最容易踩的：服务端没有 `window` 和 history，直接用 BrowserRouter 会报错或渲染不出路由。标准做法是服务端用静态路由（StaticRouter）并把当前请求的 URL 作为初始位置传进去，客户端再用 BrowserRouter 接管并 hydration：

```tsx
// 服务端
import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';

const html = renderToString(
  <StaticRouter location={req.url}>
    <App />
  </StaticRouter>
);

// 客户端
import { hydrateRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

hydrateRoot(
  document.getElementById('root')!,
  <BrowserRouter>
    <App />
  </BrowserRouter>
);
```

同一段逻辑要在两端解析出**同一个路由**，否则会出现 hydration 不匹配的报错。另外如果项目已经用了自带路由的框架（如 Next.js 的 App Router），就不要在其上再叠一层 React Router——两套路由各管一段路径，是路由冲突和 hydration 报错的常见来源。

**面试官追问**
- 为什么 `pushState` 不会触发 `popstate`？这会导致哪些具体的路由 bug？
  - 要点：popstate 只在用户前进后退时触发，程序化调用 pushState 与 replaceState 不触发。所以 history 对象要自己更新内部 location 并通知订阅者，漏掉这一步就会出现「手动改地址栏后组件没反应」「连续 push 之后后退步数不对」。
- SSR 时服务端与客户端必须解析出同一个路由，不匹配会出现什么现象？
  - 要点：不匹配会出现 hydration 报错——服务端渲染的 DOM 与客户端首帧解析出的路由树不同，React 接管时发现对不上；服务端要用静态路由并把请求 URL 作为初始位置传进去，客户端再由 BrowserRouter 接管。
- 什么时候你会选 HashRouter，而不是给服务器配一条 rewrite 规则？
  - 要点：纯静态托管、拿不到 rewrite 能力时用 HashRouter——hash 变化不发请求，对象存储、CDN 这类托管零配置可用；代价是 SEO 很差、分析工具通常不采集 hash 后面的路径，分享链接必须带 hash。

---

> 本章部分题干参考自 [febobo/web-interview](https://github.com/febobo/web-interview)（JS每日一题 社群维护的前端面试题库，其声明允许注明出处后转载）；答案、追问与取舍分析为本库原创重写。

---

