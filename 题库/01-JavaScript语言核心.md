# 第 01 章 JavaScript 语言核心与运行时

> 本章共 28 题，覆盖：近年新增语言特性（Iterator Helpers、Promise.try、Set 运算方法、RegExp.escape、Array.fromAsync、显式资源管理）、作用域与闭包、this 的四种绑定规则、事件循环与任务队列（宏任务/微任务/rAF/requestIdleCallback、Node 与浏览器的差异）、模块系统（ESM 与 CJS、动态 import、import.meta、顶层 await、循环依赖、Tree-shaking 可行性）、Proxy 与 Reflect、Symbol 与迭代协议、生成器与异步迭代器、解构与参数默认值、尾调用优化与栈溢出、原型链与 class、垃圾回收与内存泄漏、类型转换与相等性陷阱、Number 浮点精度、正则安全与 ReDoS、structuredClone 与深拷贝的取舍。建议投入 6~8 小时，其中第 07/08/09/21 题是执行顺序类陷阱题，建议先自己推一遍再对照答案。

---

### Q01-001. Iterator Helpers 到底解决了什么问题？为什么它和数组的 map 行为不一样？

**考察点**：Iterator Helpers，惰性求值，无限迭代器，Symbol.iterator，Iterator.from

**参考答案**

先给结论：Iterator Helpers 是近两年进入标准的迭代器增强能力，它给"迭代器"补齐了 map、filter、take、drop 这类链式 API，但和数组方法有一个根本差别——**全部是惰性的**，返回的是新迭代器而不是数组，因此可以作用在无限序列上。

机制上要分两层看。第一层是协议：迭代协议由两部分组成，对象实现 `next()` 方法（迭代器协议），并在 `Symbol.iterator` 上返回自身（可迭代对象协议）。数组、Map、Set、字符串都是可迭代对象，`for...of`、解构、展开运算符都通过 `Symbol.iterator` 拿到迭代器。第二层是新增的 helper：`map`、`filter`、`take`、`drop`、`flatMap`、`reduce`、`toArray`、`forEach`、`some`、`every`、`find` 定义在迭代器原型上。因为它们返回的仍然是迭代器，所以可以继续链式调用。

惰性带来的直接收益是无限迭代器可用：

```js
function naturals() {
  let n = 0;
  return { next: () => ({ value: n++, done: false }) };
}

const first5 = naturals().map(n => n * 2).filter(n => n % 3 === 0).take(5);
console.log(first5.toArray()); // [0, 6, 12, 18, 24]
```

数组的 `map` 会立刻遍历到底并物化出一个新数组，如果源是无限的，它永远不会返回；迭代器 helper 则只在消费时才向底层要下一个值。`take(5)` 在拿到第 5 个值后就不再拉取，`drop(3)` 则先跳过 3 个。另一个细节是 `take` 的参数必须是非负整数，否则抛 RangeError。

边界与坑比 API 本身更值得追问。第一，**迭代器是一次性的**：消费完就空了，不能像数组那样重复遍历；如果要多次使用，先 `toArray()` 或用 `Iterator.from()` 重新包一层。第二，helper 不是自动挂到任意对象上的：自定义对象只有实现了 `next()` 并不够，它的原型链需要包含迭代器原型才能用 helper，`Iterator.from(obj)` 正是做这个归一化的。第三，`reduce`、`forEach`、`some`、`every`、`find` 这几个是"终止型"的，它们会消费迭代器并返回普通值而不是迭代器，链式语义在这里断掉。第四，惰性意味着错误会被推迟到消费时才抛出，写单测时要主动 `toArray()` 触发。

工程上什么时候用它：数据量未知、需要流式处理、可能无限的场景（分页游标、日志流、传感器读数）用迭代器 helper；数据量小、需要随机访问、可能要遍历多次时用数组更省事，别为了"新"而把 `[...arr]` 改写成 helper 链。

**面试官追问**
- 如果我给一个只有 `next()` 的自定义对象加上 `Symbol.iterator`，它能用 `map` 吗？还需要做什么？
  - 要点：不能直接用——helper 只认完整协议，对象的原型链必须包含迭代器原型；用 `Iterator.from(obj)` 做一次归一化，之后就能直接链式调用 helper。
- 惰性迭代器在 `take(5)` 之后，底层数据源会被完全读取吗？下游不消费时上游的压力如何控制？
  - 要点：不会，helper 全部惰性，`take(5)` 拿到第 5 个值就不再向上游拉取；下游停止消费时上游不会被读取，压力只由实际消费速度决定。
- 迭代器 helper 和异步迭代器（`for await`）会不会有一套对应的异步版本？
  - 要点：异步迭代靠 `for await...of` 与 `Symbol.asyncIterator` 实现，与同步 helper 是两套协议；目前没有完全对称的异步 helper 版本，异步侧靠异步生成器逐个产出。

---

### Q01-002. Promise.try 和 Array.fromAsync 分别解决了什么老问题？和手写包装有什么区别？

**考察点**：Promise.try，Array.fromAsync，同步执行语义，for await，顺序 await 与并发

**参考答案**

先给结论：`Promise.try(callbackfn, ...args)` 把"把一个可能抛错、也可能返回 Promise 的函数安全地包成 Promise"这件事标准化了，语义是**同步调用**回调；`Array.fromAsync(items, mapFn, thisArg)` 是 `Array.from` 的异步版本，等价于"用 `for await...of` 把数据收集成数组"，两者都进入标准不久，但解决的痛点都很具体。

关于 `Promise.try`。老代码里同一个需求有三种写法，各有毛病。`Promise.resolve().then(f)` 正确但会把 `f` 推迟到下一个微任务，调用者拿不到同步副作用；`new Promise(resolve => resolve(f()))` 语义正确且同步执行，但写法反直觉、容易被 reviewer 误读；`(async () => f())()` 同样同步执行，但多包一层异步函数。`Promise.try` 给出了明确的规范写法：

```js
const result = Promise.try(() => JSON.parse(raw));        // 同步抛错 -> reject
const p = Promise.try(fetchJson, '/api/user');             // 变参直接传参
```

它的判定规则是：回调**同步返回普通值**时，返回的 Promise 已经是 fulfilled 状态；同步抛错时已经是 rejected；返回 Promise 或 thenable 时按其决议异步完成。关键点是回调是在当前这一 tick 内同步调用的，这正好对齐 `async` 函数在第一个 `await` 之前的语义，也让它成为 `try/catch` 与 Promise 世界之间的桥。另外注意最终规范的形式是 `Promise.try(callbackfn, ...args)`，是**变参**形式而不是"第二个参数是错误回调"，这点常被搞混。

关于 `Array.fromAsync`。它是 `Array.from` 的异步对应物：`Array.from` 是"for 的数组版"，`Array.fromAsync` 就是"for await 的数组版"。它接受异步可迭代对象，也接受同步可迭代对象和类数组对象；传 `mapFn` 时，映射函数的返回值在放入数组前会被 await。两个输入类型的差别很关键：输入是同步可迭代对象时，元素会先被逐个 await，所以传给 `mapFn` 的元素一定不是 thenable；输入是异步可迭代对象时，每个 yield 出来的值原样传入。

最需要讲清楚的取舍是**顺序还是并发**。`Array.fromAsync` 的 await 是顺序的，和 `for await...of` 完全一致：如果元素是十个各自独立的接口请求，总耗时会叠加成十倍。所以正确做法是先并发化再交给它：

```js
// 错误：串行，耗时叠加
const rows = await Array.fromAsync(ids, id => fetchRow(id));

// 正确：并发发起，按 ids 顺序收集
const rows = await Promise.all(ids.map(id => fetchRow(id)));
```

反过来，如果元素天然有顺序依赖（比如游标分页必须拿上一个游标才能请求下一个），那 `Array.fromAsync` 的顺序语义正是你要的，用 `Promise.all` 反而会破坏顺序或直接请求失败。另一个边界是错误传播：任意一个元素 reject，整个 `Array.fromAsync` 就 reject（fail fast）；如果要"全部尝试再汇总失败项"，得在外层用 `Promise.allSettled`，或者自己在 `mapFn` 里兜底。

**面试官追问**
- `Promise.try(fn)` 和 `Promise.resolve().then(fn)` 在"副作用发生的时刻"上差一个微任务，这会带来哪些实际影响？
  - 要点：`Promise.try` 同步执行回调，调用后能立刻拿到同步副作用；`Promise.resolve().then(fn)` 推迟到下一个微任务，因此读不到同步副作用，还多一次错误传播路径。
- 如果我既要并发又要保证结果顺序，有哪些写法？`Promise.all` 之外还有别的选择吗？
  - 要点：`Promise.all` 本身就能同时满足并发发起与按输入顺序收集结果；`Promise.allSettled` 同样保序且不会 fail fast，需要"全部尝试再汇总失败项"时用它。
- `Array.fromAsync` 的 `mapFn` 里如果又返回了一个 Promise，外层还会再 await 一次吗？
  - 要点：会。`mapFn` 的返回值在放入数组前会被 await，所以它返回 Promise 时外层必然再等一次；而同步输入的元素已被逐个 await，传给 `mapFn` 的不会是 thenable。

---

### Q01-003. Set 的集合运算方法：difference 和 symmetricDifference 到底差在哪？

**考察点**：Set.prototype.union/intersection/difference/symmetricDifference/isSubsetOf/isSupersetOf/isDisjointFrom，set-like 对象，复杂度

**参考答案**

先给结论：近两年进入标准的这组 Set 方法，核心价值不是"少写几行 for 循环"，而是把**集合运算的语义一次性定义清楚**，尤其是把初学者最容易搞混的"单向差集"和"对称差集"用两个不同的方法名分开。完整的一组是七个：`union`、`intersection`、`difference`、`symmetricDifference`、`isSubsetOf`、`isSupersetOf`、`isDisjointFrom`，它们都返回新的 Set，不修改参与运算的任何一个集合。

语义逐条说清楚。`union(other)` 是并集，`intersection(other)` 是交集，这两个最直观。`difference(other)` 是**单向**差集，返回"在 this 里但不在 other 里"的元素，结果保留 this 的插入顺序。`symmetricDifference(other)` 是**双向**差集（对称差），返回"只在其中一边出现"的元素，等价于 `difference(other)` 加上 `other.difference(this)`，顺序上先按 this 的顺序，再追加 other 独有的元素。剩下三个是谓词：`isSubsetOf(other)` 判断 this 的元素是否全部包含于 other，`isSupersetOf(other)` 反之，`isDisjointFrom(other)` 判断两者是否没有交集。

最容易踩的坑就是 difference 与 symmetricDifference 的混淆。举个例子：

```js
const a = new Set([1, 2, 3]);
const b = new Set([3, 4]);

a.difference(b);            // Set { 1, 2 }    —— 去掉 b 里有的
b.difference(a);            // Set { 4 }      —— 单向，反过来结果不同
a.symmetricDifference(b);   // Set { 1, 2, 4 } —— 两边各去掉交集
```

第二个值得讲的机制是**参数不要求是真正的 Set**，而是所谓的 set-like 对象：只要同时提供 `size`、`has`、`keys` 三个能力就能参与运算。这让自定义的"类集合"对象可以直接参与运算，不需要先转成 Set。要注意数组并不满足这个约定——数组提供的是 `length` 而不是 `size`，也没有 `has`，所以传数组前一般先 `new Set(arr)` 归一化。

复杂度上，这组方法都是 O(n + m) 级别（n、m 为两个集合大小），因为每个元素都只做常数次哈希查询。手写实现通常是 `[...a].filter(x => !b.has(x))`，单看性能未必更差；真正的收益是语义明确、可读性好，以及能避免"用数组存、用 Set 去重、再转回数组"这种中间态反复横跳。

边界与坑：Set 判断成员必须用 `has` 而不是 `includes`，后者对数组是线性扫描，大数据量下差出几个数量级；Set 的元素相等性用的是 SameValueZero，对象元素是**引用相等**，两个字段相同但不同引用的对象会被当成两个元素；`isSubsetOf` 的方向别搞反（`a.isSubsetOf(b)` 是"a 是 b 的子集"）；最后，这组方法返回的都是 Set，要恢复成数组还得再展开一次，没有任何隐式转换。

**面试官追问**
- 我有一个自定义对象只有 `has` 和 `size`，没有 `keys`，能直接参与 `union` 吗？会报什么错？
  - 要点：不能。参与集合运算的 set-like 对象必须同时提供 `size`、`has`、`keys` 三个能力，缺 `keys` 会在调用时抛 TypeError；补齐 `keys` 之后就能直接参与 `union`，不需要先转成 Set。
- 如果两个集合里的元素是对象，`intersection` 的结果符合预期吗？该怎么改？
  - 要点：不符合。Set 判断成员用 SameValueZero，对象按引用相等，两个字段相同但引用不同的对象会被当成两个元素；想按字段匹配，需先映射成稳定键（如 id）再运算。
- 这组方法的复杂度真的是 O(n+m) 吗？如果集合退化成大量字符串拼接会怎样？
  - 要点：是 O(n+m)，每个元素只做常数次哈希查询；退化场景是元素本身变成大字符串或拼接产物时，哈希与比较成本随字符串长度上升，线性保证就不再成立。

---

### Q01-004. 用 RegExp.escape 拼接用户输入之前，你必须知道它到底转义了什么？

**考察点**：RegExp.escape，动态正则构造，元字符集合，v flag，ReDoS

**参考答案**

先给结论：`RegExp.escape` 解决的是**一个具体且容易被忽略的环节**——把任意字符串安全地变成正则表达式里的"字面量"。它不能防 ReDoS，也不能用来转义"用户想表达的正则语法"，把它当成万能清洗函数是最典型的误用。

规范定义的转义规则一共四条，面试里能说清前两条就超过多数人。第一条：**首字符如果是十进制数字或 ASCII 字母，会被转义成 \x 形式**。例如 `RegExp.escape("foo")` 返回 `"\\x66oo"`。为什么要这么反直觉？因为如果把转义结果拼进一个更大的模式里，而它前面恰好是 `\1`、`\x0`、`\u000` 这类序列，转义后的首字符会被吞进前一个转义序列，改变语义。第二条：**正则语法字符会被加反斜杠**，包括 `^`、`$`、反斜杠本身、`.`、`*`、`+`、`?`、`(`、`)`、`[`、`]`、`{`、`}`、`|`，以及分隔符 `/`。例如 `RegExp.escape("foo.bar")` 得到 `"\\x66oo\\.bar"`，`RegExp.escape("(foo)")` 得到 `"\\(foo\\)"`。第三条：其他标点符号（逗号、连字符、等号、尖括号、井号、与号、感叹号、百分号、冒号、分号、at 号、波浪号、单引号、反引号、双引号）也走 \x 转义。第四条：落单的代理项（lone surrogate）会被转义，避免在正则里形成非法码点。

为什么不用手写 `replace`？因为"哪些字符在正则里有特殊含义"是一个会随标志位变化的集合：`u`/`v` 标志下的 Unicode 模式引入了集合运算、属性转义等新语法，手写的元字符清单永远追不上标准演进；而且上面那条"首字符"规则几乎没人会自己想到，它防的是反向引用与十六进制转义的歧义。手写转义最常见的实际错误是漏掉斜杠——如果你把结果直接塞进正则字面量源码里，就必须转义它。

但更重要的边界是：**RegExp.escape 解决的是"字面量注入"，不是"正则注入"**。如果用户输入的是一段正则表达式本身（想让你按正则去匹配），就不能转义，而应该做语法白名单校验、长度限制，并在服务端用支持线性时间正则的引擎或加超时保护。否则典型的 ReDoS 模式——嵌套量词，例如 `/(a+)+$/` 遇到长串重复的 a，或者把星号套在分组里再跟一个字符这类组合——会让回溯复杂度呈指数级膨胀，单个请求就能打满一个 CPU 核。

```js
// 安全：用户输入只当字面量
const safe = new RegExp(RegExp.escape(userInput), 'gi');

// 危险：用户输入当模式，嵌套量词 + 无边界
const unsafe = new RegExp(userInput);   // 可能被 (a+)+ 这类模式拖入灾难性回溯
```

工程建议：凡是"用户输入 → 正则"的链路，第一步先判断业务语义到底要字面量还是要模式；能字面化就一律 `RegExp.escape`；必须允许模式时，限制长度、限制嵌套层数、禁止反向引用、放到 Worker 里跑并加超时。类型上，这个 API 需要较新的 lib（TypeScript 6.0 已把 `RegExp.escape` 纳入 es2025 lib），旧工程需要自己补声明或用 polyfill。

**面试官追问**
- 如果用户输入包含十六进制转义这样的字符串，直接拼进正则会发生什么？RegExp.escape 能防住吗？
  - 要点：会出问题——形如 `\1`、`\x0`、`\u000` 的片段可能被前一个转义序列吞掉，语义被悄悄改变；`RegExp.escape` 能防住，它会把首字符转成 `\x` 形式。
- ReDoS 除了嵌套量词，还有哪些典型触发模式？在服务端怎么兜底？
  - 要点：还有"量词套分组再跟一个字符"这类组合，以及交替匹配、缺少锚点或长度限制的输入；服务端兜底靠白名单校验、长度与嵌套层数限制、放 Worker 加超时。
- 我想在 Node 服务端校验一段用户提交的正则是否合法，用什么方案比直接 `new RegExp` 更安全？
  - 要点：直接 `new RegExp` 只解决语法是否成立，不解决执行是否安全；应先把输入当字面量用 `RegExp.escape` 处理，或做白名单语法校验后限制长度、禁止反向引用，并在隔离环境加超时。

### Q01-005. 显式资源管理（using / await using）解决了什么问题？和 try/finally 差在哪？

**考察点**：using 声明，await using，Disposable 协议，Symbol.dispose，DisposableStack，释放顺序与异常语义

**参考答案**

先给结论：`using` 把"资源的生命周期"绑定到**块作用域**上，离开块就自动释放，而且按声明的逆序释放；它相对 `try/finally` 的核心改进不是"少写几行"，而是把清理动作变成**语言级保证**，引擎在作用域退出（含抛异常、提前 return、break）时都会触发，不再依赖人肉记得写 finally。

机制上，`using` 声明要求右侧的值实现 **Disposable 协议**——即对象上有一个 `Symbol.dispose` 方法，返回一个可选的清理函数（或 undefined）。`await using` 是异步版本，要求实现 `Symbol.asyncDispose`，引擎会在释放时 await 它。两者的差别不是风格问题：`using` 的释放是同步的，如果清理逻辑是异步的（关闭网络连接、flush 写缓冲、释放 GPU 资源），必须用 `await using`，否则引擎不会等你，清理会被截断。

```js
function readConfig() {
  using handle = openFile('config.json');   // 离开函数时自动 handle.close()
  return handle.read();
}

async function request() {
  await using conn = await pool.acquire();  // 自动 await conn.release()
  return conn.query('select 1');
}
```

第二个配套能力是 `DisposableStack` 与 `AsyncDisposableStack`：它们是栈式的容器，把多个资源集中登记，释放时按**后进先出**的顺序执行，每个 `use()` 把资源压栈、`adopt()` 接管一个已有对象的清理、`defer()` 登记一段任意清理回调。这解决的是"我要在作用域结束前释放一串东西，但它们的获取顺序和释放顺序相反"的场景。

```js
using stack = new DisposableStack();
stack.use(acquireLock());     // 后释放
stack.use(openSocket());      // 先释放
stack.defer(() => metrics.inc('done'));
```

异常语义是最值得追问的细节。如果块体抛错、同时释放过程也抛错，规范的处理是：**块体的原始错误优先抛出**，释放过程的错误被挂载为 suppressed error，可以通过错误的 `suppressed` 属性拿到。这样既不丢业务错误，也不静默吞掉清理错误——而手写 `try { ... } finally { cleanup() }` 时，如果 finally 里再抛错，原始错误会被彻底覆盖掉，这是线上排查时极难还原的故障模式。

和 try/finally 的关系可以这样定位：`try/finally` 是通用机制，`using` 是它的一个特化形式——只管"释放资源"，且释放顺序和异常合并规则被规范固定了。另外，生成器的 `return()` 方法本质上就是"提前结束生成器并触发其 finally 块"，`using` 与之配合得很好：在 `using` 块里持有生成器，离开块时生成器的 finally 会被执行。

边界与坑：`using` 声明的变量是块级 const 语义，不能重新赋值；`using` 要求运行时支持这套语法，较老的浏览器和 Node 版本需要 polyfill 或退回 try/finally；不要把"还需要长期存活的对象"登记进去（比如放进缓存的对象）；释放是同步的这一点决定了异步清理必须用 `await using`；最后，`using` 解决的是"作用域退出时释放"，它替代不了那些生命周期与作用域无关的资源（全局单例、进程级连接），那些仍然要交给显式的生命周期管理。

**面试官追问**
- 如果 `await using` 的 `Symbol.asyncDispose` 返回的是一个 rejected Promise，会发生什么？
  - 要点：释放过程抛错会被规范合并处理：块体自身的原始错误优先抛出，释放错误作为 suppressed error 挂载，可用错误的 `suppressed` 属性取到。
- `DisposableStack` 和 `try/finally` 组合多个资源的场景相比，好在哪？什么情况下反而更难读？
  - 要点：好在释放顺序由规范固定为后进先出、异常按 suppressed 规则合并，不用手写嵌套；资源少且获取释放逻辑简单时，`try/finally` 其实更直白。
- 在 React 组件里，`using` 能替代 effect 的清理函数吗？
  - 要点：不能直接替代。`using` 绑定在块作用域，组件函数每次渲染都是新作用域，清理时机对不上 effect 的卸载时机；它只能清理块内同步创建的资源，订阅仍应写在 effect 清理里。

---

### Q01-006. 闭包到底闭住了什么？为什么循环里的闭包是个坑？

**考察点**：词法环境，作用域链，var 与 let 的差异，TDZ，IIFE，模块作用域，闭包与内存驻留

**参考答案**

先给结论：闭包不是"把某个时刻的值拷一份"，而是**函数带着它创建时的词法环境引用一起存活**。所以闭包读到的是变量**绑定**的当前值，而不是定义那一刻的快照。所有"循环里闭包取到最后一个值"的现象，都是因为循环变量只有一个绑定。

先看作用域的层次。JavaScript 有全局作用域、函数作用域、块级作用域（`let`/`const`/`class`）和模块作用域（ESM 顶层是模块作用域，不是全局对象的属性，`this` 为 undefined）。作用域链是"从当前执行上下文往外找标识符"的结构，查找沿这条链路逐层向外。

循环里的经典对比：

```js
const fns = [];
for (var i = 0; i < 3; i++) fns.push(() => i);
console.log(fns.map(f => f()));   // [3, 3, 3]

const fns2 = [];
for (let i = 0; i < 3; i++) fns2.push(() => i);
console.log(fns2.map(f => f()));  // [0, 1, 2]
```

原因是 `var i` 只有**一个**绑定，三轮循环只是反复给同一个绑定赋值，闭包捕获的是这个绑定的引用，等循环结束时它已经被写成 3。而 `let i` 在每次迭代开始时都会创建一个**新的绑定**（规范上叫 per-iteration binding），把上一轮的值复制过来再自增，三个闭包各自持有自己的环境，所以看到 0、1、2。用 `var` 时常见的修法是 IIFE 包一层或者改用 `let`，本质都是"造一个新的绑定"。

另一个高频坑是**暂时性死区（TDZ）**。`let`/`const` 在声明之前处于 TDZ，访问会抛 ReferenceError，而不是像 `var` 那样返回 undefined。特别注意 `typeof` 的"安全网"在这里不成立：

```js
console.log(typeof q);   // ReferenceError: Cannot access 'q' before initialization
let q = 1;
```

对**未声明**的标识符，`typeof` 返回 "undefined"；但对处于 TDZ 的 `let`/`const`，`typeof` 同样会抛错。这条差异是判断一个变量究竟是"没声明"还是"声明了但还没到"的关键。

闭包本身不是坏事，它是一等公民工具：私有变量、函数工厂、事件回调、模块的私有状态、React/Vue 里"记住上次渲染值"的实现，全靠它。真正要警惕的是**闭包导致的对象无法回收**：闭包持有词法环境，环境又引用着外层作用域里的大对象（一张大表格、一整份 DOM 列表），只要闭包还活着（比如挂在全局事件监听或长生命周期定时器上），那些对象就一直驻留。典型治理手段是：把大对象放进 `WeakMap`（键是对象时不会阻止回收）、把闭包所持有的引用显式置空、缩短监听器与定时器的生命周期、在 React 里用依赖数组或 ref 避免"每次渲染都新建闭包并捕获旧 state"。

性能上，闭包创建本身有成本（引擎要分配环境对象），所以不要在循环里为每个元素都创建一份闭包；数据量大时，把状态挂到同一个对象或数组上、只创建一个处理函数通常更快。同时要意识到 V8 的逃逸分析与上下文内联会优化掉一部分开销，但"为每个元素创建闭包"这种模式的分配压力是实打实的，量级上十万级就会明显。

**面试官追问**
- `var` 和 `let` 在 `for...of`、`for...in`、`forEach` 里分别有几次绑定？
  - 要点：`for...of` 里 `let` 每轮都新建绑定，`var` 只有一个绑定所以闭包取到最后值；`for...in` 同理；`forEach` 的回调参数每次调用是新参数绑定，坑在回调是异步的。
- 闭包导致的内存驻留，怎么在 Chrome DevTools 里定位到具体的引用链？
  - 要点：用 Memory 面板的 Heap Snapshot 连拍多张，按 Detached 过滤游离节点，在 Retainers 视图从可疑对象往回看引用链，通常一眼看到是哪个闭包或数组持有它。
- 为什么 `typeof` 对 TDZ 变量会抛错？这个行为是规范强制还是引擎实现？
  - 要点：规范强制的。`let`/`const` 在进入块时绑定就已创建但处于未初始化状态，访问抛 ReferenceError，`typeof` 不是它的豁免通道；完全未声明的标识符才返回 undefined。

---

### Q01-007. 这段代码里 this 到底指向谁？请按四种绑定规则逐行推导。

**考察点**：this 绑定优先级，默认绑定，隐式绑定，显式绑定，new 绑定，箭头函数，严格模式

**参考答案**

先给结论：`this` 的绑定规则只有四条，但优先级是面试官真正想考的——**new 绑定 > 显式绑定（call/apply/bind）> 隐式绑定（obj.fn()）> 默认绑定（独立调用）**，箭头函数不参与这套规则，它在定义时就捕获了外层的 `this`（词法 this），无法被 call/apply/bind 改变。

先看一段需要逐行推导的代码：

```js
function strictFn() {
  'use strict';
  return this;
}
function sloppyFn() {
  return this;
}

const obj = {
  name: 'obj',
  method() {
    console.log('1', this === undefined ? 'undefined' : this.name);
    const arrow = () => console.log('2', this.name);
    arrow();
    return this;
  },
};

const detached = obj.method;
detached();
console.log('3', strictFn() === undefined ? 'undefined' : 'not-undefined');
console.log('4', sloppyFn() === globalThis ? 'globalThis' : 'other');
obj.method.call(null);
obj.method.apply({ name: 'fake' });
obj.method.bind({ name: 'bound' })();
```

逐行推导（整体按严格模式考虑，在 CommonJS 或 ESM 中同样成立）：

第 1 行 `detached()`：这是默认绑定。`detached` 被赋值后作为独立函数调用，`this` 为 undefined，输出 `1 undefined`。如果换成非严格模式则 `this` 指向全局对象。

第 2 行 `arrow()`：箭头函数的 `this` 是词法的，定义在 `method` 内部，捕获的是 `method` 被调用时的 `this`。但此刻 `method` 是以 `detached()` 形式调用的，默认绑定下 `this` 是 undefined，所以会走到 `this.name` 这一分支而在严格模式下抛 TypeError——这正是要点：箭头函数捕获的是"当时的 this"，而那个 this 本身可能是 undefined。

第 3 行 `strictFn()`：严格模式函数中 `this` 保持 undefined，输出 `3 undefined`。

第 4 行 `sloppyFn()`：非严格模式下 `this` 被替换为全局对象，输出 `4 globalThis`。这是默认绑定唯一的两种结果，差别只在严格与否。

`obj.method.call(null)`：显式绑定，`this` 被指定为 null。严格模式下 `this` 就是 null（不会回退到全局对象），而方法体里读取 `this.name` 会抛 TypeError。`obj.method.apply({ name: 'fake' })`：显式绑定生效，输出 `1 fake`。`bind` 版本同理，输出 `1 bound`，并且 bind 后的函数永久记住第一次绑定的 this。

还要补充几条面试常追问的边界。第一，**`new` 绑定优先级最高**：`new obj.method()` 时 `this` 指向新创建的实例（原型为 `obj.prototype`），而不是 `obj`；而且构造函数如果显式返回对象，那个对象会取代实例作为结果。第二，**class 方法是严格模式的**，脱离对象调用会得到 undefined，`const m = obj.method; m()` 直接报错。第三，**箭头函数没有自己的 this**，既不能用 call/apply/bind 改，也不能被 new 调用；它在定义作用域的 this 恒定。第四，**ESM 顶层 this 与 class 字段中的 this 要分清**：class 的实例字段初始化函数里 `this` 是实例，静态字段里 `this` 是类本身。第五，浏览器里 `window.addEventListener` 的回调中 `this` 是 window，但 React 的事件处理函数里 `this` 是 undefined（React 17 之后不再自动绑定）。

实践建议是：能用箭头函数就用箭头函数，需要动态 this 才用 function 加显式绑定；不要依赖"非严格模式下 this 指向全局对象"这种行为，因为模块系统、class、严格指令都会改变它，跨环境极不稳定。

**面试官追问**
- `new` 一个 `bind` 过的函数，`this` 是什么？两者谁赢？
  - 要点：`new` 赢。`new` 绑定优先级最高，会创建新实例并把实例作为 `this`，`bind` 绑定的 `this` 被忽略；不过 `bind` 固定的其它参数仍然会照常传入。
- class 里的箭头函数字段和普通方法字段，在 `this` 绑定上有什么区别？
  - 要点：箭头函数字段在实例初始化时创建，捕获定义处的词法 `this`（即实例），无法被 `call`/`apply`/`bind` 改变；普通方法是原型上的方法，`this` 按四种绑定规则在调用时决定。
- 为什么 React 事件处理函数里 `this` 是 undefined，而 Vue 的方法里不是？
  - 要点：React 17 之后不再自动绑定组件实例，事件处理函数以普通函数形式调用，类组件里 `this` 是 undefined；Vue 的方法默认被绑定到组件实例上，所以 `this` 指向实例。

---

### Q01-008. 【执行顺序陷阱题】下面这段代码在浏览器里按什么顺序输出？请逐行推导。

**考察点**：宏任务，微任务，queueMicrotask，Promise 回调，检查点，渲染时机

**参考答案**

先给结论：输出顺序是 `1, 6, 9, 4, 5, 7, 8, 2, 3`。规律是：**同步代码先跑完，然后清空整条微任务队列，最后才回到下一个宏任务**。

```js
console.log('1');

setTimeout(() => {
  console.log('2');
  Promise.resolve().then(() => console.log('3'));
}, 0);

queueMicrotask(() => {
  console.log('4');
  console.log('5');
});

(async () => {
  console.log('6');
  await null;
  console.log('7');
})();

Promise.resolve().then(() => console.log('8'));

console.log('9');
```

逐行推导。第一阶段是同步执行，当前执行上下文里能跑的都先跑完：`console.log('1')` 输出 1；`setTimeout` 只是注册回调，不执行；`queueMicrotask` 把回调放进微任务队列；异步 IIFE 立即开始同步执行到第一个 await，输出 6，`await null` 挂起并把它的后续注册成一个微任务；`Promise.resolve().then(...)` 把输出 8 的回调放进微任务队列；最后 `console.log('9')` 输出 9。此刻同步输出是 `1, 6, 9`，微任务队列按入队顺序是 `[4/5 的回调, async 续体的 7, then 的 8]`。

第二阶段是**微任务检查点**：脚本执行完毕后，事件循环会先把微任务队列清空。依次执行 queueMicrotask 的回调，输出 4、5；再执行 async 函数的续体，输出 7；最后执行 `then` 回调，输出 8。所以微任务部分输出 `4, 5, 7, 8`。

第三阶段回到宏任务：`setTimeout` 的回调终于执行，输出 2；它内部又创建了一个微任务（输出 3），而微任务具有"插队"特权——当前宏任务结束后会立刻清空微任务，于是输出 3。注意 3 一定在下一个宏任务之前。

几个容易答错的点。第一，`await null` 里的 `null` 不是 Promise，但 `await` 一样会挂起当前 async 函数并把续体排进微任务队列，所以 7 属于微任务而不是同步输出。第二，`queueMicrotask`、Promise 的 `then`、`await` 的续体属于同一个微任务队列，FIFO，没有优先级差异。第三，`setTimeout(fn, 0)` 的 0 只是最小延迟，不保证立刻执行；浏览器对嵌套层数超过 5 的 setTimeout 有 4ms 钳制，而顶层定时器通常还有 1ms 左右的最小间隔。第四，**微任务可以饿死渲染**：在微任务里递归 `queueMicrotask` 会让检查点永远无法结束，页面一直白屏，所以微任务里不能做重活。

浏览器还有两个和本例相关的位置：`requestAnimationFrame` 的回调在**微任务清空之后、样式计算与绘制之前**执行；而本例的宏任务队列跑完之后，事件循环才有机会进入渲染阶段。这就是为什么"把 DOM 变更放在微任务里"能保证在同一帧内完成布局读取，而"放在 setTimeout 里"就要等到下一帧。

**面试官追问**
- 如果把 `await null` 改成 `await Promise.resolve()`，输出顺序会变吗？各引擎的行为一样吗？
  - 要点：顺序不变。现代引擎里 await 一个非 Promise 值与 await 一个已决议的原生 Promise 都只消耗一个微任务，续体都排在微任务队列尾部。
- 微任务里不断 `queueMicrotask` 会有什么后果？怎么避免"微任务饿死"？
  - 要点：检查点永远无法结束，页面一直白屏，渲染被彻底饿死。避免办法是不在微任务里递归排队重活，把批量工作拆到下一个宏任务或用 `requestAnimationFrame` 分帧执行。
- `setTimeout` 的 4ms 钳制在什么条件下生效？`MessageChannel` 为什么能绕开它？
  - 要点：4ms 钳制针对嵌套超过 5 层的定时器；`MessageChannel` 的消息回调属于宏任务但不是定时器，不受嵌套层级钳制，所以比 `setTimeout(fn, 0)` 更早执行。

### Q01-009. 【执行顺序陷阱题】async/await 的精确时序：await 到底消耗几个微任务？

**考察点**：await 的续体调度，forEach(async)，Promise.all 内部时序，微任务队列 FIFO

**参考答案**

先给结论：现代引擎里，`await` 一个**原生 Promise** 或**非 Promise 值**，其续体都在**下一个微任务**里恢复（早期 V8 需要 3 个微任务，现在已被优化到 1 个）。另外 `forEach` 完全不等待 `async` 回调，这是最容易写出"看起来串行、实际并发"的地方。

```js
async function withAwait() {
  console.log('A');
  await Promise.resolve();
  console.log('B');
}

async function main() {
  console.log('C');
  [1, 2].forEach(async (n) => {
    console.log('D' + n);
    await Promise.resolve();
    console.log('E' + n);
  });
  console.log('F');
  await Promise.all([Promise.resolve('x'), 'y']);
  console.log('G');
}

console.log('1');
withAwait();
main();
Promise.resolve().then(() => console.log('2'));
console.log('3');
```

逐行推导。同步阶段：`console.log('1')` 输出 1；`withAwait()` 立即执行到 await 前，输出 A，挂起并把续体 B 排进微任务队列；`main()` 输出 C，`forEach` 同步调用两个 async 回调，第一个输出 D1 后挂起、续体 E1 入队，第二个输出 D2 后挂起、续体 E2 入队，forEach 本身不等待任何回调，继续输出 F，然后 `await Promise.all(...)` 挂起 main；接着 `Promise.resolve().then(...)` 把输出 2 的回调入队；最后输出 3。此刻同步输出为 `1, A, C, D1, D2, F, 3`，微任务队列依次是 `[B, E1, E2, 输出 2 的回调, Promise.all 决议后 main 的续体]`。

微任务阶段：B 输出 B；E1 输出 E1；E2 输出 E2；then 回调输出 2；最后 `Promise.all` 拿到全部结果后，main 的续体执行，输出 G。总输出：

```
1 A C D1 D2 F 3 B E1 E2 2 G
```

这里能读出四个结论。其一，`forEach(async ...)` 里的多个回调是**并发**启动的，D1、D2 在同一轮同步阶段就都打印了；如果要串行必须用 `for...of` 加 `await`，或者用 `reduce` 串成 Promise 链。其二，`await` 的续体永远排在微任务队列的**尾部**，不会插到已经排队的微任务前面。其三，`Promise.all` 的续体要等所有子 Promise 决议后才会被排进队列，所以在有多个 await 的情况下，谁先决议谁先入队，决定了最终顺序。其四，`await` 一个非 Promise 值（例如 `await null`）和 `await` 一个已决议的原生 Promise，在现代引擎里都只消耗一个微任务；只有 await **thenable**（非原生 Promise 的带 then 对象）时会多花几个微任务，因为引擎要先把它转成真正的 Promise。

边界与坑：`forEach` 不支持 `break`、不返回 Promise、无法 await；`forEach` 对稀疏数组会跳过空位；如果只是要串行，用 `for...of` 或 `Array.prototype.reduce` 串 Promise 链更直白。另一个常见误解是"async 函数一定慢一拍"——实际上 async 函数在第一个 await 之前是同步执行的，`withAwait()` 里的 A 就是同步打印的；只有 await 之后的代码才是异步的。另外 `await` 出现在 `try` 块里而 catch 又抛错时，错误会以 rejected Promise 的形式冒泡，`try/catch` 仍然能捕获，这一点和同步 throw 一致，但要注意 `catch` 里的 `await` 会让外层的 finally 延后执行。

**面试官追问**
- 为什么老版本 V8 里 `await` 要花 3 个微任务？现在优化成 1 个是怎么做到的？
  - 要点：早期 V8 实现里 `await` 一个原生 Promise 也要先把它按 thenable 走一遍"转换成真正 Promise"的流程，多排了两次微任务；优化后直接复用原生 Promise 的决议路径，续体只需一次调度。
- `for (const x of arr)` 配合 async 函数和 `forEach(async)` 有什么本质差别？各自的适用场景？
  - 要点：`forEach` 完全不等待 async 回调，多个回调并发启动；`for...of` 配合 `await` 是严格串行，逐个等待完成。要串行用 `for...of`，要并发收集结果用 `Promise.all`。
- `Promise.all` 和 `Promise.allSettled` 在错误传播和时序上分别有什么差别？
  - 要点：`Promise.all` 在任意一个 reject 时立刻整体 reject（fail fast），其余仍在跑但结果被丢弃；`Promise.allSettled` 等全部落定后统一返回每个成员的 fulfilled/rejected 状态，不会因单个失败中断整批。

---

### Q01-010. 事件循环全景：rAF、requestIdleCallback、MessageChannel 分别在哪个时刻执行？和 Node 有什么不同？

**考察点**：浏览器事件循环，requestAnimationFrame，requestIdleCallback，MessageChannel，Node 事件循环阶段，process.nextTick

**参考答案**

先给结论：浏览器的每一轮是"取一个宏任务 → 清空微任务 → 必要时渲染（rAF 回调 → 样式 → 布局 → 绘制）→ 有空闲就跑 requestIdleCallback"。Node 则是分阶段的循环（timers → pending callbacks → idle/prepare → poll → check → close），并且 `process.nextTick` 队列在 Promise 微任务之前执行——这是浏览器里完全不存在的概念。

浏览器的关键位置如下。**宏任务**的来源包括：定时器、事件回调（click、input）、`MessageChannel` 的 port.postMessage、`postMessage`、以及脚本本身的求值。**微任务**来源包括：Promise 的 then/catch/finally、`queueMicrotask`、`await` 的续体、`MutationObserver` 回调（它作为微任务在检查点触发，所以比 setTimeout 更早，但也早于渲染）。**requestAnimationFrame** 的回调在微任务清空之后、渲染步骤之前执行，且只有文档可见时才会运行；后台标签页里 rAF 会被暂停或节流，这正是"切到后台就掉帧、切回来就卡一下"的来源。**requestIdleCallback** 在浏览器判断当前帧还有剩余时间时执行，参数里有 `deadline.timeRemaining()` 和 `didTimeout`；如果主线程一直忙，它可能永远不执行，只能靠 `timeout` 选项兜底——所以它适合"预加载、埋点上报、预热缓存"这类可延后的工作，绝不能放关键路径。

**MessageChannel** 是一个容易被忽略的实用技巧：用它新建两个端口，把消息回调注册在其中一个端口上，然后向另一个端口发消息，它的回调属于宏任务，但**没有 setTimeout 的最小延迟和嵌套钳制**，比 `setTimeout(fn, 0)` 更早执行。React 内部调度、Vue 的 nextTick 兜底等场景都会用它来做"下一个宏任务"。

和 Node 的差异是面试里的高频对比。Node 的事件循环有明确的阶段：timers（执行到期的 setTimeout/setInterval）→ pending callbacks（被推迟到下一轮的部分 I/O 回调）→ idle、prepare（内部使用）→ poll（接收新的 I/O 事件，Node 在这里是执行 I/O 回调的地方）→ check（执行 setImmediate 的回调）→ close callbacks。关键点有三：第一，`setImmediate` 的回调在 poll 阶段之后执行，因此在 I/O 回调内部用 `setImmediate` 比 `setTimeout(fn, 0)` 更确定、更早——这是 Node 官方文档反复强调的"I/O 之后用 setImmediate"。第二，`process.nextTick` 拥有**独立于微任务队列的高优先级队列**，它总是在当前操作结束后、Promise 微任务之前执行，因此 `process.nextTick` 回调里再 `process.nextTick` 会把后面的 Promise 全部饿死。第三，微任务队列在 Node 里会在**每个阶段的回调之间**被清空，而不是只在整轮结束时清空。

工程含义：依赖"当前宏任务结束后立刻执行"的地方用微任务（`queueMicrotask`、`Promise.resolve().then`）；依赖"让出主线程、下一帧再画"的地方用 rAF；依赖"不阻塞当前帧、但要有上限"的地方用 rIC 并设置 timeout；Node 里做 I/O 后的收尾用 `setImmediate` 而不是 `setTimeout(fn, 0)`；跨环境写库时，优先用 Promise/microtask 这套语义，因为它在两端行为一致。

还要提两个调试抓手：一是浏览器 DevTools 的 Performance 面板里，紫色区域是 Layout/Paint、绿色是 Script 任务，Long task（超过 50ms）会被标红，这是判断"是不是主线程被长任务堵住"的第一现场；二是用 `PerformanceObserver` 监听 `longtask` 自行埋点。

**面试官追问**
- 为什么 `requestAnimationFrame` 在后台标签页不执行？业务上该怎么兜底？
  - 要点：浏览器只在文档可见时跑 rAF，后台标签页会暂停或节流它，因为此时没有绘制需求。业务上要兜底可见性：用 `visibilitychange` 监听，切回前台时重新触发更新。
- `requestIdleCallback` 一直不触发时，`deadline.didTimeout` 和 `timeout` 选项分别起什么作用？
  - 要点：主线程一直忙时它可能永远不执行，`timeout` 选项是兜底上限，到期后回调会被强制安排执行并把 `deadline.didTimeout` 置为 true，此时应直接降级执行，不要再等空闲窗口。
- Node 里 `process.nextTick` 和 Promise 微任务的顺序为什么被特意设计成这样？
  - 要点：`process.nextTick` 拥有独立于微任务队列的高优先级队列，总在当前操作结束后、Promise 微任务之前执行，这样回调里再排 nextTick 也能尽快拿到结果。

---

### Q01-011. 【手写方案】实现一个可控的任务调度器：微任务优先、宏任务并发受限、可预测。

**考察点**：调度器实现，微任务与宏任务队列，并发限制，任务取消，可测试性

**参考答案**

先给结论：面试里被问"手写一个调度器"时，考察点不是能不能写出定时器，而是你能否把**微任务优先、宏任务串行/受限并发、任务可取消、执行结果可等待**这四件事表达清楚。下面这份实现已经在本地 Node 环境跑通，输出为 `micro-1 | A-start | B-start | B-end | A-end | micro-2`。

```js
function createScheduler(concurrency = 2) {
  const microQueue = [];
  const macroQueue = [];
  let running = 0;

  // 检查点：把微任务队列清空（对应浏览器事件循环的 microtask checkpoint）
  const flushMicro = () => {
    while (microQueue.length) {
      const task = microQueue.shift();
      try {
        const ret = task.fn();
        if (ret && typeof ret.then === 'function') ret.then(task.resolve, task.reject);
        else task.resolve(ret);
      } catch (err) {
        task.reject(err);
      }
    }
  };

  const pump = () => {
    flushMicro();                       // 宏任务开始前，先清微任务
    while (macroQueue.length && running < concurrency) {
      const task = macroQueue.shift();
      running += 1;
      Promise.resolve().then(task.fn).then(
        (v) => { running -= 1; task.resolve(v); pump(); },
        (e) => { running -= 1; task.reject(e); pump(); }
      );
    }
  };

  const enqueue = (queue, fn) => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    queue.push({ fn, resolve, reject });
    return promise;
  };

  return {
    micro: (fn) => enqueue(microQueue, fn),
    macro: (fn) => { const p = enqueue(macroQueue, fn); pump(); return p; },
    idle: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
}

(async () => {
  const s = createScheduler(2);
  const log = [];
  s.micro(() => log.push('micro-1'));                        // 微任务：下一个检查点执行
  const p1 = s.macro(async () => {                            // 宏任务：并发上限 2
    log.push('A-start');
    await Promise.resolve();
    log.push('A-end');
  });
  const p2 = s.macro(async () => {
    log.push('B-start');
    log.push('B-end');
  });
  s.micro(() => log.push('micro-2'));                        // 在 A 执行期间注册的微任务
  await Promise.all([p1, p2]);
  await s.idle();
  console.log(log.join(' | '));
})();
```

读懂输出需要理解三个语义。第一，`micro-1` 排在所有宏任务之前，因为第一个 `macro()` 调用会触发 `pump()`，而 `pump()` 的第一步就是清微任务队列。第二，`micro-2` 是在 A 执行**期间**注册的，所以它要等到"下一个检查点"——即 A 或 B 完成、`pump()` 再次被调用时才执行，这与浏览器事件循环一致。第三，A 和 B 并发启动（并发数未满），A 内部 await 挂起时，B 得以开始，B 先结束（没有 await），A 最后结束。

面试官通常会在这份实现上继续追问三个点，怎么答决定层次。**并发限制的必要性**：如果并发度无限，一千个请求会同时发出，服务端被打爆、浏览器也可能在同一个连接上排队；限制并发是前端限流的标准做法（p-limit 这类库的核心逻辑），配合重试与超时才是完整的请求治理。**任务取消**：生产级实现要支持 `AbortController`——每个任务持有一个 signal，在真正执行前检查 `signal.aborted`，已开始的则靠 `signal` 通知底层请求中断。**可测试性**：真实计时器会让单测变慢且不稳定，调度器把"什么时候执行"变成可注入的接口，测试里换成虚拟时钟就能断言精确顺序。

还要说清边界：这个调度器是**协作式**的，它不抢占正在执行的任务，也不真的阻塞线程；它模拟的是事件循环的排队语义，不是并发原语。什么时候不该用它：如果需求是"CPU 密集计算要并行"，需要的是 Web Worker 或 `Atomics` + SharedArrayBuffer，而不是在主线程排队。

**面试官追问**
- 如果并发上限是 1，`micro` 任务还会在宏任务之间插队吗？
  - 要点：会。`pump()` 的第一步就是清空微任务队列，无论并发上限是多少，宏任务开始前都会先 flush 微任务；上限只限制同时运行的宏任务数量。
- 要给这个调度器加上"超时 + 重试 + 指数退避"，你会怎么改造错误处理这一层？
  - 要点：在 `enqueue` 外面包一层执行器，给每次尝试套超时定时器并用 `Promise.race` 裁决；失败后按指数退避重试，达到上限再把错误 reject 给调用方。
- 真实业务里限流和"防抖节流"是什么关系？什么时候用哪个？
  - 要点：限流是"同时进行的任务数有上限"，防抖节流是"按时间窗口合并或限频"，前者控并发量，后者控触发频率。上传、搜索请求用节流或防抖，批量拉取、爬取用并发限流。

---

### Q01-012. ESM 和 CommonJS 的本质差异到底是什么？动态 import、import.meta、顶层 await 又怎么用？

**考察点**：ESM 与 CJS，静态链接，live bindings，import.meta，动态 import，顶层 await，模块缓存

**参考答案**

先给结论：ESM 与 CJS 的差别不是语法糖，而是**链接模型**不同。CommonJS 是运行时求值的"函数调用式"加载，ESM 是编译期静态分析的"链接式"加载。这一条差异衍生出后面所有区别：静态 import、live bindings、顶层 await、Tree-shaking 可能性、循环依赖的不同表现。

**加载与求值时机**。`require('a')` 在运行到这一行时才执行 a 的模块体，返回的是 `module.exports` 这个对象的**快照引用**；而 ESM 的 `import` 声明会被提升到模块顶部，在模块体执行前，依赖图就已经完成实例化（instantiate）与链接（link）。所以 ESM 的依赖是编译期可见的——打包器能据此做静态分析，这正是 Tree-shaking 的前提。

**绑定语义**。CJS 导出的是值拷贝：`module.exports.count = 1;` 之后在别处改 `exports.count` 不会同步过去（导出的是那个对象的引用，但如果导出的是基本值就是快照）。ESM 导出的是**实时绑定（live binding）**：`export let count = 1;` 之后在模块内部改变 `count`，导入方读到的是新值。这带来一个实践差异：ESM 的导入绑定是只读的，不能给导入的变量赋值（`import { count } from './a'; count = 2;` 直接是语法错误）；CJS 则可以随便改 `require` 回来的对象的属性。

**顶层 this 与严格模式**。CJS 模块顶层 `this` 是 `module.exports`；ESM 顶层 `this` 是 `undefined`，模块代码始终是严格模式。

**import.meta**。它是 ESM 独有的、指向当前模块元信息的对象，常用成员有 `import.meta.url`（当前模块的完整 URL）、`import.meta.resolve(specifier)`（解析为绝对 URL，构建工具里会被改写）、以及构建工具注入的 `import.meta.env`（如 Vite 注入的 `MODE`、`BASE_URL`、`SSR` 等）。它只能出现在模块顶层（不能出现在普通函数里，也不能出现在 CJS 里）。

**动态 import()**。`import('./x.js')` 返回一个 Promise，模块按需加载，是代码分割的基础。它的解析相对于**当前模块**而不是调用位置；失败时 Promise 会 reject，需要 try/catch。它还有一个细节：动态 import 的模块在同一个模块图中只会被求值一次，和静态 import 共用同一份模块缓存。

**顶层 await**。ESM 允许在模块顶层 `await`，这让模块本身可以是异步的，但代价是：**所有依赖它的模块都必须等待它求值完成**，等于把依赖边变成了异步边。顶层 await 不能出现在 CommonJS 里（Node 里可以用 `import()` 包装成异步入口）。CJS 侧的等价做法是导出一个 Promise 或用 `exports.ready = init()` 这种"导出一个 promise"的约定。

**模块缓存与副作用**。CJS 的缓存键是解析后的绝对路径，ESM 的缓存键是解析后的 URL（`file:///a/b.js` 与 `file:///a/./b.js` 视为不同模块，`file:///a/b.js?x=1` 也是不同模块）。ESM 的模块记录里有 `import.meta`、`import()` 等字段，且默认严格模式 + 顶层作用域隔离。

**什么时候用哪个**。新项目、应用代码优先 ESM：静态分析友好、原生支持顶层 await、浏览器可直接用 module 脚本（自动 defer、强制 CORS、严格模式）。需要被老工具链同步 `require` 的库，可以给 CJS 入口 + ESM 产物双导出（package.json 的 `exports` 字段做条件导出）。混用时注意：CJS 里用 `import()` 加载 ESM 是允许的，但反过来在 ESM 里 `require` CJS 需要 `createRequire`。Node 侧 `cjs-module-lexer` 能识别一部分 CJS 的静态导出模式，让部分 CJS 依赖也能被摇树，但不确定的写法仍会被当成有副作用。

**面试官追问**
- ESM 的 live binding 为什么不允许给导入的变量赋值？CJS 的 `module.exports` 快照和这个差别在什么场景会咬人？
  - 要点：ESM 导出的是只读的实时绑定，赋值是语法错误，写入必须回到源模块；CJS 导出的是 `module.exports` 对象引用，调用方改属性源模块看不到，常在"以为改的是同一份状态"时咬人。
- 顶层 await 会怎样影响依赖它的模块的求值顺序？打包器要做什么额外工作？
  - 要点：顶层 await 把依赖边变成异步边，所有依赖它的模块都必须等它求值完成才能继续，打包器要处理这种异步依赖顺序，不能简单按静态顺序串联。
- 一个库同时提供 ESM 和 CJS 入口时，`exports` 字段该怎么配？双包风险（dual package hazard）指的是什么？
  - 要点：`exports` 用条件导出区分 `import` 与 `require` 两个入口。双包风险指同一份库同时被两种模块系统加载出两个实例，单例状态和 `instanceof` 判断会失效。

### Q01-013. 【手写方案】模块循环依赖到底怎么坏的？给出三种可落地的解法。

**考察点**：ESM 三阶段（instantiate/link/evaluate），TDZ，CJS 部分导出，依赖注入，发布订阅，动态 import 打断环

**参考答案**

先给结论：循环依赖在 ESM 里会**在求值阶段抛 ReferenceError**（访问尚未初始化的 `const`/`let` 绑定），在 CommonJS 里则**不报错但读到 undefined**（拿到的是尚未填充完成的 `module.exports` 部分导出）。前者更早暴露问题，后者更隐蔽，更容易在运行时才炸。

先看机制。ESM 处理一个模块图分三步：**实例化**——为每个模块创建模块记录，解析它的依赖并建立绑定关系（此时只有绑定，没有值）；**链接**——把依赖图连起来并检查语法与绑定是否存在；**求值**——按依赖后序顺序执行模块体。循环依赖里，链接阶段能成功（绑定都存在），但求值阶段会出问题：一个模块在**自己被求值之前**就去读另一个尚未求值的模块的 `const` 导出，那个绑定处于暂时性死区。

```js
// a.js
import { valueB } from './b.js';
export const valueA = 'A';
console.log('a 读到 b =', valueB);

// b.js
import { valueA } from './a.js';
export const valueB = 'B';
console.log('b 读到 a =', valueA);
```

实测行为是抛出 `ReferenceError: Cannot access 'a' before initialization`——注意错误里出现的是 **a**：求值顺序是先 b（因为 a 依赖 b），b 求值时它的依赖 a 已经处于"正在求值"状态，b 读取 a 的绑定就会踩到 TDZ。关键结论是：**循环依赖不是"能不能写"的问题，而是"求值顺序 + 读取时机"的问题**——如果互相访问的时机都推迟到所有模块求值完成之后（比如放进函数里在运行时才读），ESM 的循环依赖是可以正常工作的。

CJS 的表现不同：

```js
// a.js
const b = require('./b.js');
console.log('a 读到 b =', b.valueB);
module.exports = { valueA: 'A' };

// b.js
const a = require('./a.js');
console.log('b 读到 a =', a.valueA);   // undefined
module.exports = { valueB: 'B' };
```

实测输出是 `b 读到 a = undefined`，随后 `a 读到 b = B`。原因很简单：`require` 是同步的函数调用，b 先执行到一半，此时 a 的 `module.exports` 还是空对象，所以 `a.valueA` 是 undefined；等 a 执行完把 `module.exports` 整个替换掉，b 手里的那个引用也不会更新（因为 b 拿到的是替换前的旧对象）。Node 运行时还会打印一条循环依赖警告。ESM 用"报错"，CJS 用"给你一个假值"，这才是两者真正的差别。

三种可落地的解法，按推荐顺序：

**解法一：提取共享模块（最常用）**。把双方都要用的东西放进第三个模块，两边都依赖它，环自然被打破：

```js
// constants.js
export const VERSION = '1.0.0';
// a.js / b.js 都只 import { VERSION } from './constants.js'
```

**解法二：依赖倒置，把"谁需要谁"变成运行时传入**。核心模块不 import 业务模块，而是由外层把实现注入进来：

```js
// core.js —— 不依赖任何业务模块
export function createService({ fetchUser, logger }) {
  return { async load(id) { logger('loading'); return fetchUser(id); } };
}

// app.js —— 组合根，唯一允许互相认识的地方
import { createService } from './core.js';
import { fetchUser } from './api.js';
export const service = createService({ fetchUser, logger: console.log });
```

**解法三：用发布订阅把"求值期依赖"改成"运行期依赖"**。适合事件总线、插件注册这类天然异步的场景：模块之间只约定事件名，不直接 import：

```js
// bus.js
const handlers = new Map();
export const on = (evt, fn) => {
  if (!handlers.has(evt)) handlers.set(evt, []);
  handlers.get(evt).push(fn);
};
export const emit = (evt, payload) => (handlers.get(evt) || []).forEach((fn) => fn(payload));
```

第四种"取巧"做法是把静态 import 改成动态 `import()`，用异步边界打断同步的求值环——但它会把依赖变成运行时行为，失去了静态分析能力（也影响 Tree-shaking 和执行顺序），只适合确实需要动态加载的场景，不要当万能解法。

**面试官追问**
- 为什么 ESM 的循环依赖报的是"a"未初始化而不是"b"？求值顺序是怎么定的？
  - 要点：求值按依赖后序顺序进行，a 依赖 b 所以 b 先求值；b 读 a 的绑定时 a 已被标记为"正在求值"但尚未初始化，于是踩到 TDZ，错误里出现的是 a。
- 如果把 `export const valueA` 改成 `export var valueA`，循环依赖还会报错吗？为什么？
  - 要点：不会抛 TDZ 错误。`var` 声明的绑定在实例化阶段就被创建并初始化为 undefined，b 读到的是 undefined 而不是"访问未初始化绑定"；但拿到的仍是假值。
- 什么情况下循环依赖是"可以接受"的？判据是什么？
  - 要点：判据是读取时机：若互相访问都推迟到所有模块求值完成之后（比如放进函数在运行时才读），环可以正常工作；求值期直接读对方导出则不可接受。

---

### Q01-014. Tree-shaking 到底能不能摇？哪些写法会让它失效？

**考察点**：Tree-shaking，sideEffects，静态分析，CJS 可摇性，re-export，副作用检测

**参考答案**

先给结论：Tree-shaking 能不能生效，取决于三件事同时成立——**模块是 ESM**（有静态结构）、**打包器能做静态分析**、**包的作者声明了副作用**。任何一条不满足，摇树就变成"不敢摇"，宁可多打几 KB 也不冒险。

第一条是 ESM。CommonJS 的导出是运行时的属性赋值，打包器只能靠启发式分析（比如 Node 的 `cjs-module-lexer` 能识别 `exports.foo = ...`、`module.exports = { ... }` 这类简单模式），一旦出现 `module.exports = someFunction`、动态拼接键、条件导出，就只能保守处理——因为 CommonJS 模块被 require 时**可能产生副作用**（注册全局、连接数据库、改环境变量），删掉就等于删掉了这些副作用。这正是 `package.json` 里 `"sideEffects"` 字段存在的理由：它是一份由包作者给出的、经过人工审核的"哪些文件是纯的"清单。打包器据此跳过那些标记为有副作用的文件，同时对被标记为纯的模块放心地做死代码消除。

第二条是写法层面的"可静态分析性"。常见的破坏方式有这些：

```js
// 1. 动态属性访问：打包器无法知道会取哪个属性
export * as utils from './utils.js';
console.log(utils[someKey]);          // 整个模块必须保留

// 2. 导出整个命名空间后又当对象用
import * as ns from './ns.js';
export { ns };                        // 保留 ns.js 的全部导出

// 3. re-export 的两种写法差别很大
export { Button, Input } from './components.js';   // 可摇：未用到的会被去掉
export * from './components.js';                   // 需静态分析整个命名空间，摇得比较保守

// 4. 模块顶层有副作用语句
console.log('init');                  // 顶层语句 -> 模块不能被删
window.__APP__ = window.__APP__ || {};  // 顶层赋值，同样是副作用

// 5. IIFE / UMD 包装
(function(){ /* ... */ })();          // 顶层调用，无法证明无副作用
```

第三条是打包器的能力。基线里 Vite 8 已经把默认打包器换成 Rolldown（Rust 实现）并移除了 esbuild 与 Rollup，转换器换成 Oxc，压缩交给 Lightning CSS——新一代工具在摇树和作用域提升（scope hoisting）上更激进，但**前提条件没变**：可静态分析的 ESM 结构 + 准确的副作用声明。换句话说，工具升级能多摇掉一些边角代码，但"我把 CommonJS 写成动态导出"这类问题不会因为换了打包器就自动解决。

实践上怎么验证和治理。第一，**验证**：构建产物里 grep 一下某个已知没用到的模块名还在不在；或用打包器的可视化分析（bundle analyzer 类插件）看体积构成；也可以对比"引入了这个包前后"的产物大小差值。第二，**治理**：在 CI 里加产物体积预算（超过阈值就卡住），对新增依赖做体积评审；库作者在 `sideEffects` 里精确标注文件而不是一刀切写成 false（标错会导致运行期行为丢失）；应用代码里避免"导入命名空间后动态取属性"，改成具名导入；把有副作用的初始化（埋点、polyfill）与业务代码分文件，让 polyfill 单独声明为有副作用。

最后必须说清边界：**摇树只能删掉"没有被引用"的代码，删不掉"被引用但执行代价高"的代码**，也不能改变运行时语义；如果一个模块被 `import` 了但只用了其中一个导出，未使用的其他导出能被去掉，但该模块自身的顶层副作用仍然保留。所以"我明明没用这个包为什么产物体积没降"这类问题的答案通常是：包是 CJS、或者该文件被标记为有副作用、或者你用的是命名空间动态访问。

**面试官追问**
- `sideEffects` 字段标错了会导致什么运行时问题？举一个具体例子。
  - 要点：标成"无副作用"但实际有副作用时，该模块会被摇掉，副作用随之消失。典型例子是某个 polyfill 文件里注册了全局对象或打初始化埋点，被标记为纯模块后就整体丢失。
- 为什么 `export * from` 比具名 re-export 更难摇树？
  - 要点：`export * from` 需要静态分析整个命名空间才能知道哪些导出被用到，导出是运行时才知道的全集，打包器只能保守保留；具名 re-export 的键集合是静态的，未被引用的能直接去掉。
- 一个库作者想让自己的 ESM 包能被摇树，应该做哪些事？哪些事做不到？
  - 要点：能做的是提供纯 ESM 入口、用具名导出、在 `sideEffects` 里精确标注文件、把有副作用的初始化拆到单独文件；做不到的是让 CJS 依赖自动变可摇，也删不掉"被引用但执行代价高"的代码。

---

### Q01-015. Proxy 与 Reflect：怎样写才不违反引擎的不变量？什么时候根本不该用 Proxy？

**考察点**：Proxy 陷阱，Reflect，不变量约束，receiver 语义，响应式实现，私有字段与 Proxy

**参考答案**

先给结论：Proxy 的陷阱函数看似可以"随便返回任何值"，但引擎为了保证代理与目标对象语义一致，规定了**不变量（invariant）**；违反不变量时不是静默失败，而是抛 TypeError。正确写法是"用 Reflect 把默认行为转发出去"，而不是自己复刻语义。

结构上，`Proxy(target, handler)` 的 handler 可以实现十三个陷阱（`get`、`set`、`has`、`deleteProperty`、`ownKeys`、`getOwnPropertyDescriptor`、`defineProperty`、`getPrototypeOf`、`setPrototypeOf`、`isExtensible`、`preventExtensions`、`apply`、`construct`），每个陷阱都有对应的 `Reflect` 方法，签名一一对应。`Reflect` 的定位是"把默认行为原样转发"的工具箱：`Reflect.get(target, key, receiver)` 等价于直接读 `target[key]`，但多了一个 `receiver` 参数，这个参数才是关键。

`receiver` 的意义是"谁在接收这次属性访问"。在 `get` 陷阱里写 `return target[key]` 和写 `return Reflect.get(target, key, receiver)` 差别很大：前者会在 target 上求值 getter（`this` 是 target），后者会把 receiver 一路传下去，getter 里的 `this` 是 receiver。对普通对象两者等价，但对**继承链上的 getter** 和**私有字段**差别是致命的：

```js
class P {
  #v = 1;
  get v() { return this.#v; }        // 私有字段有品牌检查
}

const p = new P();
const proxy = new Proxy(p, {
  get(target, key, receiver) {
    return Reflect.get(target, key, receiver);   // getter 的 this 是 proxy
  },
});

proxy.v;   // TypeError: Cannot read private member #v from an object whose class did not declare it
```

如果陷阱里写 `return target[key]`，getter 的 `this` 就是 target（原始实例），品牌检查通过，不会报错。也就是说，**同一个代理对象，getter 的取法不同，一个能用一个不能用**——这是面试里区分"用过 Proxy"和"理解 Proxy"的好问题。

常见的不变量约束有这几条，违反了会抛 TypeError：目标上不可写且不可配置的数据属性，`set` 陷阱不能返回 true（哪怕你真的想拦截）；目标不可扩展时，`getPrototypeOf` 必须返回真实原型、`ownKeys` 不能漏掉不可配置的自有键、`has` 不能隐藏非自有属性、`getOwnPropertyDescriptor` 不能把不可配置属性报成不可配置之外的样子。这些约束的用意是防止代理"说谎"导致引擎内部状态不一致。

`ownKeys` 的结果顺序也有讲究：整数索引样式的键按数值升序在前，然后是字符串键按插入顺序，最后是 Symbol 键按插入顺序——和 `Reflect.ownKeys`、`Object.keys` 的规则一致。

性能与适用边界。Proxy 相比普通属性访问有明显开销（每次属性读写都要过一遍陷阱），V8 有优化但不会优化成零成本；所以不要为了"统一处理"给所有对象套 Proxy。Proxy 真正适合的场景有三类：一是**响应式/变更侦测**（Vue 3 的核心就是 Proxy 拦截 get/set/deleteProperty）；二是**埋点与拦截层**（统一记录所有属性访问、校验输入）；三是**API 形态适配**（把回调风格包装成 Promise、把数组包装成带额外方法的对象）。

反例是：把 Proxy 当性能优化手段（以为能缓存属性访问就更快，实际上 Proxy 更慢）；用 Proxy 包装 DOM 节点或原生对象（大量属性访问直接被拦截）；在代理里返回和目标不一致的原始值（破坏不变量）；以及用 Proxy 实现"只读保护"却忘了 `set` 陷阱必须把 `Reflect.set(...)` 的结果原样返回，否则会静默吞掉写入。

**面试官追问**
- `get` 陷阱里缓存属性值来实现"响应式"，会带来什么问题？现代实现是怎么避免的？
  - 要点：缓存会把属性读取与写入解耦，写入后缓存不失效就返回旧值，响应式直接失效；现代实现不缓存每次读取，而是靠 `set`/`deleteProperty` 陷阱触发依赖更新。
- Proxy 包装的对象还能用 `instanceof` 判断吗？`Array.isArray` 对 Proxy 数组返回什么？
  - 要点：可以。`instanceof` 会沿代理的原型链查找，`Array.isArray` 对 Proxy 数组同样返回 true——它们都作用在目标的类型信息上，不受 `get` 陷阱返回值影响。
- 除了 Proxy，实现只读保护还有哪些手段？各自的代价是什么？
  - 要点：还有 `Object.freeze`（浅冻结、嵌套仍可改）、`Object.defineProperty` 逐个定义不可写属性（啰嗦）、以及用 `#` 私有字段或闭包把状态藏起来（不暴露任何属性）。

---

### Q01-016. Symbol、迭代协议与生成器：为什么 for...of 能吃下任何可迭代对象？

**考察点**：Symbol.iterator，Symbol.toPrimitive，Symbol.hasInstance，Symbol.for，生成器，yield 委托，异步迭代器

**参考答案**

先给结论：`Symbol` 的作用不是"造一串不会冲突的键"，而是**给语言内置行为提供扩展点**——语言在某个位置规定"如果对象实现了以某个 Symbol 为键的方法，就按那个方法执行"。迭代协议、类型转换、`instanceof`、字符串标签、资源释放，全都是这样定义的。理解了这一点，生成器和异步迭代器就不是"语法糖"，而是这套扩展点最典型的使用者。

迭代协议有两层。可迭代对象协议：对象上有一个 `Symbol.iterator` 方法，返回一个**迭代器**。迭代器协议：迭代器上有一个 `next()` 方法，返回 `{ value, done }`。`for...of`、解构、展开、`Array.from`、`Promise.all` 都通过 `Symbol.iterator` 拿到迭代器并消费它。

```js
const range = {
  from: 1, to: 5,
  [Symbol.iterator]() {
    let cur = this.from;
    const to = this.to;
    return { next: () => (cur <= to ? { value: cur++, done: false } : { done: true, value: undefined }) };
  },
};

for (const n of range) console.log(n);      // 1 2 3 4 5
console.log(Math.max(...range));            // 5
```

注意两个易错点。其一，数组之所以可以被重复遍历，是因为 `for...of` 每次都会调用 `Symbol.iterator` **新建**一个迭代器；而上面这个对象返回的是同一个迭代器，遍历一次就耗尽了，第二次遍历会直接结束。要区分"可迭代对象（Iterable）"和"迭代器（Iterator）"。其二，解构只取第一个值（`const [first] = range;` 会消费掉第一个元素），同一个迭代器对象不能被解构两次。

其他关键 Symbol：`Symbol.toPrimitive` 接管类型转换（提示是 "default"、"number" 还是 "string"），它比 `valueOf`/`toString` 的优先级更高；`Symbol.hasInstance` 接管 `instanceof`（定义一个带静态 hasInstance 的类之后，可以对任意值判定为实例）；`Symbol.toStringTag` 影响 `Object.prototype.toString` 的输出；`Symbol.species` 决定子类化方法（如 `Array.prototype.map`）返回什么类型的实例；`Symbol.dispose`/`Symbol.asyncDispose` 是显式资源管理协议的入口；`Symbol.for`/`Symbol.keyFor` 是全局注册表（同一个 key 在任何模块拿到的都是同一个 Symbol），而直接调用 `Symbol('x')` 每次都是全新且唯一的。判断一个对象是不是可迭代，直接检查 `typeof obj[Symbol.iterator] === 'function'`。

生成器是这套协议的直接产物。生成器函数返回一个生成器对象，它实现了迭代器协议：内部是一个状态机（挂起开始、挂起 yield、执行中、完成），对外暴露 `next()`、`return()`、`throw()` 三个方法。`next()` 把状态往前推一步并返回 `{ value, done }`；`return()` 相当于提前结束，会触发生成器函数里的 `finally`；`throw()` 相当于在生成器内部抛异常。`yield` 表达式求值后暂停并交出值。`yield*` 是**委托**：把外层迭代器的后续产出全部转交给内层可迭代对象，且内层的 `return()` 也会被传递过去（所以 `yield*` 提前结束会正确触发内层的清理）。

`for await...of` 是异步版：它优先取 `Symbol.asyncIterator`，没有则退化到 `Symbol.iterator`（此时每轮会多一个 await）；对于异步可迭代对象，每一步都 await。配合异步生成器函数就能写出流式分页：

```js
async function* paginate(fetchPage) {
  let cursor = null;
  while (true) {
    const { items, next } = await fetchPage(cursor);
    for (const item of items) yield item;      // 逐个吐出，调用方按需消费
    if (!next) return;
    cursor = next;
  }
}

for await (const item of paginate(fetchPage)) {
  if (item.id === 7) break;                   // 提前 break 会触发生成器的 finally
}
```

边界：生成器是惰性的，不调用 `next()` 就一行都不执行；异步生成器在 await 期间如果被并发调用 `next()`，请求会排队而不是并行（这既是保护也是限制，做高吞吐流式读取时要留意）；生成器只消费一次，要重复遍历得重新调用生成器函数。选型上，**需要"逐个产出、调用方按需消费"时用生成器**，需要"一次性拿到全部结果"时用 `Promise.all` + 数组，后者更简单也更容易并发。

**面试官追问**
- `yield*` 委托时，内层生成器的 `finally` 一定会在外层提前 return 时执行吗？
  - 要点：会执行。`yield*` 是委托，外层提前结束（return 或 break）时会把 `return()` 传递给内层，内层生成器的 `finally` 块随之执行，清理不会被跳过，这是委托语义保证的。
- 异步生成器被并发调用 `next()` 时的排队行为，会不会成为性能瓶颈？怎么绕开？
  - 要点：会。异步生成器在 await 期间被并发 `next()` 时请求会排队而不是并行，高吞吐场景会成为瓶颈；可以改用自己维护缓冲区的生产者模式或直接用 `Promise.all` 并发收集。
- `Symbol.toPrimitive`、`valueOf`、`toString` 三者的优先级和调用时机分别是什么？
  - 要点：`Symbol.toPrimitive` 优先级最高，命中就直接用它的返回值；没有它才走 `valueOf` 再 `toString`，且只有前者的结果不是原始值时才继续试后者。

### Q01-017. 解构与参数默认值：四个必考的边界分别在什么时候生效？

**考察点**：解构默认值，参数默认值求值时机，TDZ，null 与 undefined 的区别，嵌套解构

**参考答案**

先给结论：解构和默认值的核心规则只有一句——**默认值只在对应值为 undefined 时才生效，而且是在求值的那一刻才计算**。其余的坑几乎都从这句话派生出来。

**规则一：只有 undefined 触发默认值，null 不触发。**

```js
const { p = 1 } = { p: null };
console.log(p);        // null —— null 不是 undefined
const { q = 1 } = {};
console.log(q);        // 1
const [r = 2] = [];
console.log(r);        // 2
```

**规则二：默认值是调用时求值，不是定义时求值。** 每次调用函数都会重新计算一遍默认值表达式，所以默认值里引用可变状态是有意义的：

```js
function makeDefault(now) {
  return { now };
}
function f(time = makeDefault(Date.now())) { return time; }
const t = f();
const t2 = f();       // 两次调用拿到不同的 now
```

这与"变量声明时求值"的直觉相反，也是为什么在模块顶层写 `const opts = { timeout: getTimeout() }` 和把它作为参数默认值 `function f(opts = { timeout: getTimeout() })` 行为不同。

**规则三：默认值表达式里不能引用尚未初始化的参数。** 参数是按顺序初始化的：

```js
function g(a = b, b = 2) { return [a, b]; }
g();    // ReferenceError: Cannot access 'b' before initialization
```

因为求 `a` 的默认值时，`b` 还没被初始化，处于 TDZ。反过来，前面参数引用后面参数也不行（同样是 TDZ）：

```js
function h(a, b = a + 1) { return [a, b]; }
h(1);   // [1, 2] —— 合法，b 的默认值可以引用已经初始化的 a
```

需要"互相依赖"的默认值，只能在函数体内部做校验与重排，不要指望参数默认值解决。

**规则四：解构源为 null/undefined 会抛 TypeError，而缺失属性只是取到 undefined。**

```js
const { a: { x = 5 } = {} } = {};
console.log(x);        // 5 —— 嵌套缺失用 = {} 兜底
const { a } = { a: null };
console.log(a);        // null（不报错），但继续解构 a 的属性就会 TypeError
```

另外几个细节值得记：数组解构的默认值同样只在 undefined 时生效（把 null 放进数组不会触发默认值）；计算属性键按书写顺序求值（解构带计算键时，键表达式先执行）；对象解构会读取属性并触发 getter，所以它不是"零成本"操作；解构赋值必须加括号（写成 `({ a } = obj)`），因为开头的花括号会被解析成块语句。

工程上的选型建议：解构适合表达"我要这个对象里的某几个字段"，能让参数签名自解释；但在**热路径**（每帧调用、每条消息处理）上要注意它会创建绑定并触发 getter，高频路径下直接用属性访问可能更划算；解构也会让"参数缺省时的行为"变得隐含，API 设计上建议在文档或类型里写清楚哪些字段可选。

**面试官追问**
- 为什么 `function g(a = b, b = 2)` 会报 TDZ 错误？如果 b 在函数体里而不是默认值里，还能引用吗？
  - 要点：参数按顺序初始化，求 `a` 的默认值时 `b` 还没初始化，处于暂时性死区。若把 `b` 放到函数体里再引用则合法，因为那时两个参数都已完成初始化。
- 解构会触发 getter 吗？如果对象有副作用的 getter，解构会带来什么风险？
  - 要点：会触发。对象解构会读取属性，因而执行 getter 描述符；若 getter 有副作用（计数、请求、惰性初始化），解构就会意外触发它，热路径上还会带来额外开销。
- 参数默认值里的 `this` 指向什么？在箭头函数默认值里又是什么？
  - 要点：普通函数里默认值的 `this` 与函数体里的 `this` 一致，按调用方式决定；箭头函数没有自己的 `this`，它捕获的是定义处外层的 `this`。

---

### Q01-018. 尾调用优化：规范要求了，主流引擎实现了吗？递归爆栈该怎么改？

**考察点**：Proper Tail Calls，栈溢出 RangeError，递归改写，trampoline，显式栈

**参考答案**

先给结论：**规范里有，但主流引擎基本没实现**。ES2015 的规范引入了 Proper Tail Calls（Proper Tail Call），要求在严格模式下，位于尾位置的函数调用不会增长调用栈；然而 V8、SpiderMonkey、JavaScriptCore 都没有做完整的尾调用优化，Node 与浏览器里的深度递归照样会抛 `RangeError: Maximum call stack size exceeded`。面试里能说清"规范要求 vs 引擎现实"这个落差，基本就过了这一关。

为什么会爆栈。JavaScript 函数调用有调用帧开销（返回地址、参数、局部变量、上下文指针），每次调用都往调用栈上压一帧。栈空间有限，递归太深就溢出了。这台机器上用 Node 实测，无限递归大约在 **13950 层**触发 RangeError——注意这个数字不是硬性上限，它随引擎版本、函数帧大小、是否被优化、是否处于严格模式而变化，可以把它理解成"一万量级"的感受，而不是一个可以依赖的常数。`arguments`、大对象字面量、try/catch 都会让每帧更大，从而更早溢出。

判断递归是否安全的三条实用准则：一是**递归深度有明确上界**（树的结构深度、集合规模），并且这个上界远小于栈容量；二是**每帧占用可控**，不在栈帧里放大对象、闭包或大数组；三是**有兜底**——真的可能超深时，用 try/catch 捕获 RangeError 做降级（注意：捕获后栈可能已经接近耗尽，不能在 catch 里继续做深递归）。

改造方案按推荐顺序：

**方案一：改写成迭代**（首选）。这是最干净的，因为大多数"递归遍历"的本质是深度优先的循环：

```js
// 递归版
function sumTree(node) {
  if (!node) return 0;
  return node.value + sumTree(node.left) + sumTree(node.right);
}

// 迭代版（显式栈，无栈溢出风险）
function sumTreeIter(node) {
  let total = 0;
  const stack = [node];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur) continue;
    total += cur.value;
    if (cur.left) stack.push(cur.left);
    if (cur.right) stack.push(cur.right);
  }
  return total;
}
```

**方案二：尾递归 + trampoline**。适合那些"递归结构本身就是尾递归"的场景（比如编译器、状态机、树的累加）：

```js
// 尾递归 + trampoline：栈深度恒为 1
const sum = (node, acc = 0) =>
  node ? sum(node.left, acc + node.value) : acc;

function trampoline(f, arg) {
  let v = f(arg);
  while (typeof v === 'function') v = v();
  return v;
}
```

**方案三：用生成器承载显式栈**，把递归逻辑保留在"看起来像递归"的写法里，同时把栈转移到堆上的数组里：

```js
function* walk(node) {
  if (!node) return;
  yield* walk(node.left);
  yield node.value;
  yield* walk(node.right);
}
for (const v of walk(root)) { /* 消费 */ }
```

另外还有两个工程判断：其一，如果递归深度可预期且不大（几十层），直接递归最清晰，不必改造——过度改造反而损害可读性；其二，如果确实需要处理极深结构且数据量大，可以把计算搬到 Web Worker 里做，主线程不受栈限制影响（但 Worker 的栈同样有限，只是不阻塞 UI），或者用分治 + 显式栈的迭代版本。

最后提醒一句：**不要用 try/catch 捕获 RangeError 当作正常的业务分支**，这会让"真的爆栈"和"业务异常"混在一起，排查时非常痛苦；正确做法是把深度作为显式参数传给递归函数，在接近上界时主动抛一个自定义错误。

**面试官追问**
- 为什么规范要求的尾调用优化这么久都没被主流引擎实现？实现它会带来什么代价？
  - 要点：主流引擎都没做完整的 Proper Tail Call。实现它需要精确追踪尾位置并把栈帧复用，调试器的调用栈与错误栈会变得不完整，收益（只在深递归场景）不足以抵掉这些代价。
- 递归改成迭代后，性能一定更好吗？什么情况下反而更差？
  - 要点：不一定。深树上迭代版要显式维护栈数组，有额外内存分配和 push/pop 开销；树很浅或几乎全命中缓存时，递归的直线路径反而略快，改写只是换来了栈安全。
- 怎么在开发阶段就发现代码里存在潜在的超深递归？
  - 要点：靠工具和约定而不是等线上爆栈：把递归深度作为显式参数传进去、接近上界时主动抛自定义错误，也可用调用栈采样或静态分析找出无终止条件的自递归函数。

---

### Q01-019. 原型链与 class：class 到底是不是"语法糖"？和函数式写法差在哪？

**考察点**：class 语义，原型链，私有字段，super 与 HomeObject，类字段初始化顺序，TDZ，Symbol.hasInstance

**参考答案**

先给结论：class 在**原型结构**上确实是函数加原型的封装，但在**语义**上它比原型写法严格得多，这些严格之处正是它存在的价值：方法默认不可枚举、类体始终严格模式、必须用 new 调用、私有字段是真正的私有、`super` 有确定的语义。这些差异在继承、重构和多人协作时会直接决定 bug 的多少。

从继承机制说起。子类通过 extends 继承父类时，会做三件事：建立原型链（子类原型对象的内部原型指向父类原型对象）、在构造函数里用 `super(...)` 调用父类构造函数、以及为实例绑定静态成员继承。查找属性时沿内部原型链向上，直到 null 为止——注意这条链和那个历史遗留的 `__proto__` 访问器不是一回事，后者早已被废弃并有性能问题。

class 与函数式写法的语义差异，逐条都能被追问：

```js
class Counter {
  static registry = [];          // 静态字段
  #count = 0;                    // 私有字段
  label = 'counter';             // 实例字段

  constructor(start = 0) {
    this.#count = start;
    Counter.registry.push(this);
  }

  get value() { return this.#count; }
  increment() { return ++this.#count; }
}

const c = new Counter(5);
console.log(c.value);            // 5
console.log(Object.keys(c));     // ["label"] —— #count 不在可枚举自有属性里
```

第一，**方法不可枚举**。函数式写法 `Counter.prototype.increment = function() {...}` 创建的是可枚举属性，会被 `for...in` 枚举到，破坏"只枚举数据属性"的常见假设；class 方法天然不可枚举。第二，**类体始终严格模式**，不需要写 `'use strict'`。第三，**必须用 new 调用**：`Counter()` 会抛 TypeError；而函数式构造函数不加 new 调用时，`this` 会变成 undefined（严格模式）或全局对象（非严格模式）。第四，**类声明存在 TDZ**：`new Counter()` 写在类声明之前会抛 ReferenceError，而函数声明会提升为 undefined。第五，**私有字段 `#count`** 是真正的私有：它不是普通的可枚举属性，不出现在 `Object.keys`、`JSON.stringify`、`Object.getOwnPropertyNames` 里，也不能通过方括号取属性访问；它的访问靠品牌检查（brand check），所以通过 Proxy 访问会抛 TypeError——这一点上一题已经演示过。私有字段的好处是彻底杜绝了"外部不小心改掉内部状态"，代价是：不能用 `Object.assign`、`JSON.parse` 直接克隆带私有字段的实例（`structuredClone` 会静默丢掉私有字段，实测结果是只剩普通字段）。

第六，**`super` 与内部槽机制**。`super.x` 不是"父类的 x"，而是"**方法定义所在对象的原型链上**的 x"，并且调用时 `this` 仍然是当前实例。规范上，每个方法都带一个内部槽指向它被定义时的原型对象。这样做的好处是即使方法被"借"给别的对象调用，`super` 的语义依然稳定。

第七，**实例字段的初始化顺序**：实例字段（`label`、`#count`）在构造函数体执行前、`super()` 之后按声明顺序初始化；静态字段在类定义求值时初始化，按声明顺序执行，且静态初始化块（`static {}`）也在类求值期间同步执行——这也是静态字段能引用类自身的原因。

第八，**`instanceof` 走 `Symbol.hasInstance`**：可以自定义（静态方法里返回自定义判定），也可以用它实现"鸭子类型"。

选型建议：写业务代码用 class，它是默认值；只有在写框架、需要控制原型链细节或做元编程时才回到原型写法。另外几条纪律值得强调：不要在 class 外部给原型对象添加可枚举属性（用 `Object.defineProperty` 保持不可枚举）；不要在子类构造函数里忘记调用 `super()`（调用前访问 `this` 会抛 ReferenceError）；继承内置类（如 `Array`、`Error`）时，构造函数的返回值语义不同（返回对象会覆盖实例）。

**面试官追问**
- 私有字段和用 Symbol 键或下划线前缀约定的"私有"，在编译产物、调试和运行时检查上有什么区别？
  - 要点：`#` 私有字段由引擎实现，不出现在编译产物的属性列表里，也不出现在 `Object.keys` 等反射 API 中，访问靠品牌检查；Symbol 键和下划线前缀都只是普通属性，运行时可见可枚举。
- 类字段会被编译成什么？它和构造函数里赋值有什么区别？
  - 要点：类字段在构造阶段按声明顺序初始化，语义上相当于构造函数体里（`super()` 之后）依次赋值，但它是语言级声明；放在构造函数里赋值则完全由你控制顺序与条件。
- 继承内置类（比如继承 Error）时，`instanceof` 和 `message` 为什么可能出问题？
  - 要点：内置类有内部槽，`instanceof` 依赖原型链能正常工作，但 `message` 这类属性要显式赋给 `this` 才存在；构造内置子类时若没设原型链或忘了传消息，行为就跟原生不一致。

---

### Q01-020. 垃圾回收与内存泄漏：前端内存问题到底出在哪，怎么定位？

**考察点**：GC 算法，标记清除，分代回收，内存泄漏类型，Detached DOM，WeakMap，FinalizationRegistry，堆快照

**参考答案**

先给结论：前端绝大多数"内存泄漏"不是 GC 不工作，而是**你的代码仍然持有引用**——对象本来可以被回收，但某个闭包、监听器、定时器、缓存还指着它。定位思路因此是固定的：**先证明对象没被回收，再找到谁在引用它**。

先补机制。现代引擎主要用**可达性**（reachability）而不是引用计数来判断存活：从根对象（全局对象、栈上的变量、活跃的闭包环境）出发能到达的对象存活，到不了的回收。主流实现是**分代 + 增量/并发**的组合：新生代用 Scavenge（复制算法，代价与存活对象量成正比而不是与总量成正比，所以"少存活"回收很快），老年代用标记清除加压缩（Mark-Sweep-Compact），并配合增量标记与并发标记减少停顿。所以 GC 的开销主要由"**存活对象量**"和"**分配速率**"决定：频繁创建短命对象会造成分配压力引发频繁 GC，而积累大量长期存活对象会让老年代回收变慢。

常见的泄漏类型要能一个个认出来。第一类是**游离 DOM（Detached DOM）**：节点从文档里删掉了，但 JS 变量、数组缓存或第三方库的引用还指着它，内存不会回收。典型场景是单页应用切页时用变量保存了旧页面的 DOM 引用，或者把大表格的行放进了一个模块级数组。第二类是**未清理的事件监听**：`addEventListener` 在组件卸载时不 remove，闭包连带捕获整个组件状态。第三类是**未清理的定时器与观察器**：定时器、`IntersectionObserver`、`ResizeObserver`、`MutationObserver` 忘了 disconnect。第四类是**无限增长的缓存**：用普通 `Map`/`Set`/对象做"无限滚动"的已加载数据缓存、无限增长的日志数组、无限累积的请求去重表。第五类是**闭包持有大对象**：回调里引用了大数组或整个 store，闭包存活期比数据需要的长。第六类是 **WebSocket / SSE / 事件总线** 的订阅没有退订。

治理手段分两层。**结构上**，优先用自动释放的容器：定时器、监听器、订阅都要有明确的 owner 和 destroy 路径；在 React 里用 effect 的清理函数、在 Vue 里用 `onUnmounted`、在原生里用 `AbortController`（`addEventListener` 的 `{ signal }` 选项可以让一批监听器一起取消）统一收口。**数据上**，用 `WeakMap`/`WeakSet` 代替 `Map`/`Set` 存放"以对象为键"的附加数据（DOM 节点做键、元数据表），因为它们不会阻止键对象被回收；`WeakRef` 与 `FinalizationRegistry` 可以做"对象被回收后做清理"的场景，但 `WeakRef` 的 deref 结果随时可能变 null，必须重新判空，所以只适合缓存这类可丢失的数据。

定位方法要给出可操作步骤。一，Chrome DevTools 的 Memory 面板做 **Heap Snapshot**，连拍三到五张，观察对象数量趋势；快照里按 "Detached" 过滤就能看到游离节点。二，看 **Retainers** 视图，从可疑对象往回找引用链，通常一眼就能看到是哪个闭包或数组在持有它。三，用 **Allocation instrumentation / allocation timeline** 看分配热点，频繁分配是 GC 抖动的元凶。四，在 Performance 面板看 **JS Heap** 曲线是否呈锯齿且整体趋势不回落——锯齿是正常的 GC，趋势不回落才是泄漏。五，线上用 `PerformanceObserver` 监听 `longtask` 配合内存采样做 RUM。

面试里容易被追问的两个点：其一，**为什么不能靠"手动释放"来治泄漏**？因为 JS 没有 `free()` 这种操作，唯一的手段是解除引用，GC 是异步的、时机不可控，强行同步回收既做不到也没有意义。其二，**泄漏一定会导致崩溃吗**？不一定，泄漏的常见后果先是页面越用越卡、GC 变频繁、内存曲线持续上涨，在长会话（IM、编辑器、后台管理系统）里才会演变成崩溃。判断阈值上，移动端和低端机上单个页面的 JS 堆占用超过几百 MB 就该警惕。

**面试官追问**
- `WeakMap` 和 `Map` 在"键被回收"这件事上的区别具体是什么？为什么 `WeakMap` 不能遍历？
  - 要点：`WeakMap` 的键是弱引用，键对象不可达时会被回收、对应条目一起消失，所以不能遍历也没法知道当前有哪些键；`Map` 强引用键，条目永远留着。
- 怎么区分"内存泄漏"和"正常的缓存增长"？有没有可量化的判断标准？
  - 要点：看曲线形态：正常缓存是先涨后稳或有上限，泄漏是单调上升且从不回落；可量化的判据是多次进出同一页面后 JS Heap 的基线不降、对象数量持续增加。
- `FinalizationRegistry` 的回调能保证在对象不可达时立刻执行吗？它适合做什么、不适合做什么？
  - 要点：不保证立刻执行。GC 时机由引擎决定，回调是"对象已被回收后"的通知，还可能延迟或根本不触发；适合做可丢失的清理提示，绝不能承担关键资源释放或正确性保证。

---

### Q01-021. 类型转换与相等性：为什么空数组和取反后的空数组相等，而两个空数组不相等？

**考察点**：抽象相等比较，ToPrimitive，ToNumber，类型转换表，Object.is，+ 号的特殊性

**参考答案**

先给结论：`==` 是一套有明确规则的"抽象相等比较"，不是"宽松到没规矩"。它的规则可以背下来：**对象与对象比较永远走引用相等（不转换）**；对象与原始值比较时，先把对象转成原始值再比；两边都是原始值时才做类型转换。所以空数组和取反后的空数组比较是 true（两边最终都变成了 0），而两个空数组比较是 false（两个不同的引用）。

先把取反那一步算出来：空数组是对象，truthy，所以取反后是 `false`；`false` 在比较时按 `ToNumber` 变成 0。于是表达式变成"空数组和 0 比较"；左边是对象，与数字比较要 `ToPrimitive`，空数组的 `valueOf` 返回自身（对象，不算原始值就放弃），`toString` 返回空字符串，最终原始值是空字符串；空字符串再 `ToNumber` 得到 0；两边都是数字 0，结果为 true。

而两个空数组走的是"对象与对象比较"这条分支，引擎比较的是两个引用是否相同，它们是两个不同的数组对象，所以 false。关键分界线是：**什么时候需要把对象转成原始值**。

完整的转换规则可以这样记：

```js
null == undefined        // true（两者在比较时特殊处理）
null == 0               // false（null 只与 undefined 相等）
undefined == 0          // false（undefined 转成 NaN）
NaN == NaN              // false（NaN 不等于任何值，包括自己）
0 == ''                 // true
0 == []                 // true
0 == false              // true
'' == false             // true
'0' == 0                // true
'0.0' == 0              // true
' \t\r\n' == 0          // true（纯空白字符串转数字是 0）
'abc' == 0              // false（NaN）
'1' == 1                // true
[1] == 1                // true
[1,2] == '1,2'          // true
null >= 0               // true
null > 0                // false
undefined >= 0          // false
```

`null >= 0` 为 true 而 `null > 0` 为 false，这组对比最能说明抽象关系比较（relational）的特殊规则：`null` 在关系比较中被当作 0，但在相等比较中只等价于 `undefined`。`undefined` 在关系比较里转成 `NaN`，所以任何比较都是 false。

对象转原始值的顺序是：先看有没有 `Symbol.toPrimitive`（有就调用它，提示可能是 "default"/"number"/"string"）；没有的话，普通对象先用 `valueOf`（对象本身不算原始值就放弃），再用 `toString`；Date 对象例外，`valueOf` 返回时间戳，所以两个不同时间创建的 Date 相比较同样是 false。两个都是对象时 `valueOf` 先于 `toString`，这决定了"重写了 valueOf 返回数字的对象和数字比较"为 true。

实操建议非常明确：**业务代码里除了和 null 比较，其他一律用严格相等**。`x == null` 是有价值的写法，因为它一次性覆盖 `null` 和 `undefined` 两种"没有值"的语义。其他场景用 `==` 只是在制造可读性灾难。另外要知道严格相等也不是"绝对相等"：它对 `NaN` 返回 false，对 `+0` 和 `-0` 则返回 true。如果需要区分 `+0`/`-0`（比如方向计算）或把 `NaN` 视为相等，用 `Object.is`。

`+` 号的转换规则也值得单独记：加号是唯一会做**字符串拼接**的算术运算符，两个操作数里只要有一个是字符串，就都转成字符串再拼接。所以 `1 + '1' === '11'`，而 `1 - '1' === 0`、`'3' * '4' === 12`（乘除强制转数字）。这就是"类型转换"最容易咬人的地方——同一个字符串参与不同的运算符，结果类型完全不同。

两个历史遗留的怪癖也要知道：`typeof null === 'object'`（这是最初实现用 0 标签表示对象、null 又共享同一标签导致的 bug，出于兼容性保留至今），以及浏览器里 `document.all` 是唯一一个 `typeof` 返回 'undefined' 的对象，同时它和 `null`、`undefined` 宽松相等（因为它有内部的 HTMLDDA 标记）。写通用库代码时，用 `== null` 判断"空值"是安全的，但用 `typeof x === 'undefined'` 判断"未定义"会漏掉 `document.all` 这种边缘情况。

**面试官追问**
- 空对象和空数组比较会怎样？为什么它们的转换结果不同？
  - 要点：空对象与空数组比较是 false。两者都是对象，比较时走 `ToPrimitive`：`[]` 的 `toString` 返回空字符串再转成 0，而 `{}` 转成 "[object Object]" 再转数字得 NaN，NaN 不等于任何值。
- `Symbol` 参与 `+` 运算会发生什么？为什么？
  - 要点：会抛 TypeError。加号只要有一个操作数是字符串就做拼接、否则做数值加法，而 Symbol 没有原始值也无法被隐式转换，任何混合运算都会直接报错。
- `typeof` 对 TDZ 变量抛错、对未声明变量返回 "undefined"，这个差异在写工具函数时有什么实际影响？
  - 要点：写"判断变量是否存在"的工具函数时不能一律用 `typeof x !== 'undefined'`，它会把 TDZ 的引用错误吞成假阴性；正确做法是用 `in` 或 try/catch 捕获 ReferenceError。

---

### Q01-022. Number 浮点精度：金额为什么不能用浮点？以及深拷贝到底该用哪种方案？

**考察点**：IEEE 754 双精度，Number.EPSILON，toFixed 与四舍五入，MAX_SAFE_INTEGER，structuredClone，深拷贝取舍

**参考答案**

先给结论：JS 的 number 是 **IEEE 754 双精度浮点**，它无法精确表示绝大多数十进制小数，所以 `0.1 + 0.2 !== 0.3`；金额必须用整数分或十进制定点库。至于深拷贝，优先用 `structuredClone`（原生、循环引用安全、保留内置类型），只有在需要保留原型、getter/setter 或函数引用时，才考虑手写方案，而手写方案的边界必须说清楚。

先讲精度。所有 Number 都用二进制浮点表示，十进制小数 0.1 在二进制里是无限循环小数，只能截断到最近的可表示值，于是 `0.1 + 0.2` 的结果是 0.30000000000000004。`Number.EPSILON`（约 2.22e-16）定义为 1 与大于 1 的最小可表示 double 之间的差值，也就是在 1 附近衡量误差的尺度。

判断两个数是否"应当相等"，常用做法是看差值是否落在误差范围内：`Math.abs(a - b) <= Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b))`。注意不能直接用严格相等，也不要用固定的 1e-6 阈值——阈值太大时会把真正不同的值判成相等。

格式化同样有坑。`toFixed` 并不是"按十进制四舍五入"，它先把二进制值缩放再取整，因此会遇到这类反直觉结果：`(1.005).toFixed(2)` 得到 '1.00'（因为 1.005 在二进制里实际略小于 1.005），而 `(0.1 + 0.2).toFixed(2)` 得到 '0.30'。如果只需要展示两位小数，`Math.round((0.1 + 0.2) * 100) / 100` 得到 0.3 这样的结果是稳的（因为先乘 100 变整数再除）。另外要注意 `toFixed` 返回的是**字符串**，参与运算前要 `Number()`。

整数也有上限：超过 `Number.MAX_SAFE_INTEGER`（2^53-1）之后无法精确表示，`2 ** 53 === 2 ** 53 + 1` 为 true。雪花 ID、订单号这类必须用字符串或 BigInt 承载。`BigInt` 不能与普通 Number 混算（会抛 TypeError），这是它的另一个边界。

金额的处理原则：后端传"分"（整数），前端展示时除以 100 并做四舍五入格式化；确实需要小数运算的场景用十进制定点库，把乘法转换成移位而不是浮点乘。绝不要用浮点比较做金额校验。

再讲深拷贝。`structuredClone(value)` 走的是结构化克隆算法，原生支持循环引用、`Map`/`Set`/`Date`/`RegExp`/`ArrayBuffer`/TypedArray/`Error`，还能配合 transfer 选项转移所有权。但它的边界很明确：函数会抛 DataCloneError；**类的实例会被拍平成普通对象，原型丢失**（实测克隆一个只有普通字段的类实例，得到的对象原型是 Object.prototype）；**私有字段被静默丢弃**；**Symbol 键的属性被丢弃**；**Proxy 无法克隆**（抛 DataCloneError）；getter 会被调用并把结果物化成数据属性。实测结论：`structuredClone` 会调用 getter，所以对带副作用的 getter 要小心。

`JSON.parse(JSON.stringify(x))` 是最常见的"伪深拷贝"，问题也最多：丢失 `undefined`、函数、Symbol；Date 变字符串；Map/Set 变空对象；RegExp 变空对象；循环引用直接抛错；BigInt 抛错。而且它会**调用 toJSON**，对某些类型产生非预期结果。

如果确实需要手写方案（比如要保留原型、保留 getter/setter 描述符、支持函数引用），下面这份实现覆盖了常见类型，并且用 `WeakMap` 处理循环引用：

```js
function deepClone(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value;   // 基本类型与函数按引用返回
  if (seen.has(value)) return seen.get(value);                    // 循环引用

  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [k, v] of value) out.set(deepClone(k, seen), deepClone(v, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    for (const v of value) out.add(deepClone(v, seen));
    return out;
  }
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (ArrayBuffer.isView(value)) {
    const buf = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    return new value.constructor(buf);
  }

  const out = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
  seen.set(value, out);
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc) continue;
    if ('value' in desc) desc.value = deepClone(desc.value, seen);
    Object.defineProperty(out, key, desc);     // 保留 getter/setter 的描述符语义
  }
  return out;
}
```

注意这份实现保留原型与属性描述符，但**函数仍然按引用共享**（函数不可克隆），getter 也不会被求值成数据（这与 `structuredClone` 相反，是两者取舍的核心差异）。

选型建议：跨线程传输、`postMessage`、Worker 通信、写 IndexedDB 或缓存——一律 `structuredClone`；需要保留类原型或访问器语义——手写克隆（注意函数与私有字段的坑）；只要纯 JSON 数据且确定没有 Date/Map/循环引用——JSON 序列化往返足够且最快，但要在代码评审里明确这是"仅限 JSON 数据"的约定。面试里如果被追问"深拷贝有没有完美的方案"，正确回答是：**没有**，因为函数引用、原型链、私有字段这三类东西要么无法复制，要么复制后语义会变，能做的只是明确声明"我支持哪些类型"。

**面试官追问**
- 为什么 `(1.005).toFixed(2)` 得到 '1.00'？要正确地保留两位小数应该怎么写？
  - 要点：`toFixed` 不是按十进制四舍五入，而是先把二进制值缩放再取整，1.005 实际略小于 1.005。稳妥写法是 `Math.round((1.005) * 100) / 100`，先乘 100 变整数再除。
- `structuredClone` 和手写深拷贝在 getter、Symbol 键、私有字段上的行为分别是什么？
  - 要点：`structuredClone` 会调用 getter 并把结果物化成数据属性，Symbol 键属性和私有字段都被丢弃；手写方案保留属性描述符与原型，getter 不被求值，但函数仍按引用共享。
- 后端返回的金额是元还是分？在前端做加减和展示时，你会怎么设计这一层？
  - 要点：先和后端约定用整数"分"传输，前端只在展示层除以 100 并做格式化，计算层用整数加减避免浮点误差；接口层做一次单位转换，组件只接收格式化后的字符串或整数分。

### Q01-023. 函数式编程在前端到底解决了什么问题？什么时候它反而是负收益？

**考察点**：不可变数据，纯函数，副作用隔离，引用相等与结构共享，函数式的心智成本与选型边界

**参考答案**

先给结论：函数式在前端的主要价值不是「函数是一等公民」（那早就成立了），而是三条纪律——**数据不可变、函数无副作用、副作用集中在边界**。这三条真正换来的东西只有两个：渲染结果可预测，计算结果可缓存。少了这两条，写成 `map`/`filter` 链也只是换了个语法皮。

第一条纪律是不可变数据，它带来的不是「安全」，而是一套**以引用相等为变化检测依据**的机制。React 的 `useState` 在 setter 传入新值时用 `Object.is` 与旧值比较，相等就跳过重渲染；`React.memo`、`useMemo`、`useCallback` 的依赖比较同样按引用。所以「不修改原对象」不是洁癖，它是让这一整套优化真正生效的前提。

```js
// 反例：直接改 state 再 setState，引用没变 → React 直接跳过重渲染，界面不更新
const [state, setState] = useState({ count: 0, list: [1, 2, 3] });
state.count += 1;
setState(state);

// 正例：产出新对象，未变化的分支复用旧引用（结构共享）
setState((prev) => ({ ...prev, count: prev.count + 1, list: prev.list }));
```

第二，**结构共享**才是不可变更新的收益点：它不是「全部复制」，而是只复制变化路径上的节点、共享未变分支，所以 `list` 那一行沿用旧引用时，包裹它的 memo 化子组件不会重渲染。Redux Toolkit 走的就是这条路线，用 Immer 的 `produce` 把「写起来像在改」的代码编译成「产出新对象」的结果。Vue 走的是另一条路：它的响应式基于 Proxy 做细粒度依赖收集（Vue 3.6 已把 `@vue/reactivity` 重构到 alien-signals 之上），**并不要求数据不可变**。这两条路线不冲突，因为它们回答的是不同问题：React 需要「怎么知道该重渲染」，Vue 需要「怎么知道该触发哪些更新」。

第三条纪律是副作用隔离。渲染函数保持纯、副作用集中在 effect 与事件回调里，带来两个具体好处：服务端渲染时不会出现「渲染期间顺手发了个请求」这种不确定性；单元测试不需要去 mock 一堆浏览器 API。纯函数还额外买到了可缓存与可重放——memoize、reselect 这类工具能存在，前提就是输入相同必然输出相同。

代价必须讲清楚，不然就是宣传稿。第一是**样板与心智成本**：嵌套更新要写多层展开，reducer 与 action 链有学习曲线，「纯函数」在团队里很容易退化成「到处 spread 但业务逻辑仍是过程式」。第二是**性能**：不可变更新天然是 O(n) 拷贝，`[...arr, item]`、`{...obj, k: v}` 每调一次都新建对象；高频更新场景（拖拽、输入法逐字校验、动画每帧、虚拟列表滚动）下，分配速率和 GC 压力是真实瓶颈，不是理论问题。第三是**调试成本**：值变了但引用没变、或者引用变了但值没变，这两类 bug 在时序里很难定位。第四是**库的限制**：`Object.freeze` 只冻结一层，嵌套对象照样能改；把冻结对象塞进 Vue 3 的 `reactive` 还会让 Proxy 的写入拦截失败，属于典型混用踩坑。

什么时候不该上函数式？我的判据是看**变更频率与状态形状**。状态少、变更可枚举、需要重放/持久化/时间旅行的领域收益最高：编辑器、协同、交易流水、状态机、规则引擎。每帧都在改的连续量领域收益最低：动画进度、拖拽坐标、渲染性能瓶颈上的热路径、Canvas 与 WebGL 的缓冲区、输入框的受控值——这些场景用局部可变状态加命令式更新更直接，用不可变拷贝换来的「可预测」根本没人要。中间地带最容易出错：一个大列表每改一项就整体重建，是把 O(n) 拷贝塞进了本该 O(1) 的地方。

最后一条现实约束是团队：没人愿意维护时，强行上不可变只会得到「一半不可变一半原地改」的混合体，比全过程式更难排查。所以实际落地顺序往往是：先在纯函数与 reducer 这一层建立纪律，再逐步扩大，而不是一开始就把整个状态树冻结。

**面试官追问**
- React 用 `Object.is` 比较 state，如果你的 reducer 里 mutate 了原对象又返回同一个引用，界面会发生什么？该怎么在测试里抓出这类错误？
  - 要点：界面不会更新——`Object.is` 判定新旧引用相同，React 直接跳过重渲染。测试里用冻结对象（`Object.freeze`）让 mutation 抛错，或在断言后检查引用是否变化。
- Immer 的 draft 和 Vue 3 的 reactive 分别站在「可变」与「不可变」的哪一边，为什么这两套方案能在同一个生态里共存？
  - 要点：Immer 站在"可变"一侧——你写原地修改的代码，由它产出新对象；Vue 的 `reactive` 站在"不可变"一侧，靠 Proxy 做细粒度依赖收集。两套回答的是不同问题：React 需要知道何时重渲染，Vue 需要知道触发哪些更新。
- 什么情况下「不可变 + 结构共享」反而比原地修改更慢？给一个具体的量级判断方法。
  - 要点：结构共享仍要复制变化路径上的节点，高频更新下拷贝与分配速率会压过省下的渲染成本。量级判断看被更新集合规模：列表每次改一项就整体重建时，O(n) 拷贝远超原地的 O(1)。

---

### Q01-024. 手写一个 memoize：缓存键怎么设计、什么时候必须失效、内存怎么不炸？

**考察点**：memoize，缓存键设计与序列化陷阱，TTL 与 LRU 失效策略，内存增长，SSR 下的请求级作用域与数据泄漏

**参考答案**

先给结论：memoize 本质是「用一次键构造的代价，换一次函数调用的代价」，只有当三个条件同时成立才划算——相同输入大概率重复出现、计算确实昂贵、结果在有效期内语义不变。三个条件缺一个，缓存就只是「更慢的调用」。

缓存键是手写 memoize 翻车最多的地方。原始值（number/string/boolean/null/undefined）可以直接用；对象、数组、函数就必须序列化，而序列化本身就是一堆坑：`JSON.stringify` 对键的插入顺序敏感，`{a:1,b:2}` 与 `{b:2,a:1}` 会得到不同字符串，缓存直接穿透；`JSON.stringify` 会忽略值为 `undefined` 的属性、函数和 Symbol，`Date` 变成字符串，`Map`/`Set` 变成 `{}`，`BigInt` 直接抛 TypeError，遇到循环引用也抛 TypeError。

```js
function memoize(fn, options = {}) {
  const { keyResolver = (...args) => stableKey(args), max = 500, ttl = Infinity } = options;
  const cache = new Map(); // Map 保持插入序，可直接做 LRU 淘汰

  function stableKey(args) {
    return JSON.stringify(args, (key, value) => {
      if (value instanceof Date) return { __t: 'date', v: value.getTime() };
      if (value instanceof Map) return { __t: 'map', v: [...value.entries()] };
      if (value instanceof Set) return { __t: 'set', v: [...value.values()] };
      if (typeof value === 'bigint') return { __t: 'bigint', v: String(value) };
      if (typeof value === 'function') return { __t: 'fn', v: value.name };
      if (value && typeof value === 'object') {
        // 排序键，保证 {a:1,b:2} 与 {b:2,a:1} 命中同一条目
        return Object.keys(value).sort().reduce((acc, k) => ((acc[k] = value[k]), acc), {});
      }
      return value;
    });
  }

  return function memoized(...args) {
    const key = keyResolver(...args);
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && (hit.expire === Infinity || hit.expire > now)) {
      cache.delete(key);
      cache.set(key, hit);          // 重新插入，标记为最近使用
      return hit.value;
    }
    const value = fn.apply(this, args);
    cache.set(key, { value, expire: now + ttl });
    if (cache.size > max) cache.delete(cache.keys().next().value); // 淘汰最久未使用
    return value;
  };
}
```

要根治对象参数的问题，有三条路：给 memoize 开放 `keyResolver` 让调用方自己定义业务键（类似 reselect 的 inputSelectors，这是最可控的做法）；写一个处理循环引用与特殊类型的自定义序列化器；或者对需要按对象身份缓存的场景用 `WeakMap`。但 `WeakMap` 有个致命限制：它按引用做键，React 每次渲染都新建对象参数，等于永远 miss，缓存形同虚设——这是 memoize 在组件里「看起来没生效」最常见的原因。

失效策略至少有四种，通常要叠加使用：TTL（按时间过期，适合有新鲜度要求的数据）、容量上限加 LRU/FIFO 淘汰（控制内存）、手动 `invalidate`/`clear`/按前缀批量删除（响应用户登出、数据变更）、以及**依赖变化时的失效**——缓存结果是「由某些输入推导出来的」，输入变了结果就必须重算，这要求所有影响结果的输入都进键。

内存增长是默认行为，不做上限的缓存只增不减。量级感受：一条缓存条目连同键字符串大概几十到几百字节；缓存十万条就是几 MB 到几十 MB；长会话型应用（在线编辑器、后台管理系统、长时间挂着的标签页）里能一路涨到几十上百 MB，看起来没泄漏但内存单调上升。更糟的情况是缓存的闭包持有大对象，导致那些对象无法被 GC 回收。排查顺序：先看条目数与命中率计数，再在 DevTools 的 Memory 面板做 Heap snapshot 看 retained size，最后确认有没有把 DOM 节点或大数组塞进了缓存的值。

**SSR 下还有一个更严重的坑：作用域**。模块级缓存（`const cache = new Map()`）在 Node 服务端是**进程全局**的，会跨请求共享。如果缓存内容依赖当前用户——用户 A 的数据被缓存后，用户 B 命中同一个键就拿到了 A 的数据，这是数据泄漏事故；如果缓存的是「含权限判断的结果」，还会直接导致越权。正确做法是把缓存放进请求作用域（每个请求新建一份），或者把用户维度编进缓存键。框架层面 React 服务端组件提供了请求级缓存工具 `cache`（只在单次渲染请求内有效），Next.js 16 的 Cache Components 与 `use cache` 则是跨请求缓存，需要显式的缓存键与失效标签——两者的失效模型完全不同，别混用。React 19.2 的特性列表里新增了 `cacheSignal`，也说明「缓存可失效」正在从应用层技巧变成框架的一等能力。

最后说什么时候不该缓存：参数几乎不重复（命中率低，纯白占内存）；函数本身很便宜（键构造加 Map 查找可能比计算还贵）；结果依赖时间、随机数或网络（除非这些都进了键或被显式失效）；**函数有副作用**——memoize 会把「每次调用执行一次」变成「命中时不执行」，这是行为变更，比性能问题严重得多；需要实时性的数据（行情、库存）要按业务定 TTL，还要考虑后台标签页里定时器被节流导致失效不准。

**面试官追问**
- 你的 memoize 用 `JSON.stringify` 做键，遇到 `Map`、`Date`、循环引用分别会发生什么？各自的修法是什么？
  - 要点：`Map`/`Set` 序列化成 `{}` 导致键冲突、`Date` 变成字符串、循环引用直接抛 TypeError。修法是用自定义 replacer 处理 `Map`/`Set`/`Date`/`BigInt`，或干脆开放 `keyResolver` 让调用方自己定业务键。
- 一个模块级缓存被 Node 服务端多个用户共享，最坏会发生什么？你会在架构上怎么避免？
  - 要点：最坏是数据泄漏与越权——用户 A 的数据被缓存后，用户 B 命中同一个键就拿到 A 的内容。架构上把缓存放进请求作用域，或把用户维度编进缓存键。
- 缓存命中率很高但服务内存持续上涨，你会按什么顺序排查？分别看哪几个指标？
  - 要点：先看条目数与命中率，确认是不是缓存本身在膨胀；再做 Heap snapshot 看 retained size 与引用链；最后检查缓存值里是否塞了 DOM 节点或大数组，以及闭包是否持有了大对象。

---

### Q01-025. JavaScript 有哪些实现继承的方式？现代前端为什么越来越少用继承？

**考察点**：原型链继承，Object.create，class 与 extends，组合与 mixin，私有字段与 brand check，组合优于继承

**参考答案**

先给结论：JavaScript 里真正的继承机制**只有一个**——原型链，其余全是围绕它的封装。构造函数加 `prototype`、`Object.create`、`class` 的 `extends`、mixin 组合，本质都在操作内部的 `[[Prototype]]` 槽。现代前端更少用继承，是因为继承表达的是「is-a」这种固定关系，而组件复用真正需要的是「把若干能力装配起来」，后者是组合的语义。

四种方式要横向比。**构造函数加 prototype** 是经典写法，坑在 `Child.prototype = new Parent()` 这一行会真的执行父构造函数，父构造里的副作用被提前触发一次，且父构造写死的实例属性被所有子类实例共享污染；正确写法是 `Object.create(Parent.prototype)`，它只建对象不执行父构造。**`Object.create(proto, descriptors)`** 直接指定原型并可用属性描述符批量定义，不产生任何副作用，也支持 `Object.create(null)` 得到无原型对象——它没有 `toString`、`hasOwnProperty`，也不能被隐式转字符串，适合做纯字典（配置表、缓存键空间）；同时要记住 `__proto__` 是历史遗留的访问器属性，和 `Object.getPrototypeOf`/`setPrototypeOf` 操作的虽然是同一个内部槽，但走的是不同路径。

**class** 提供了更严格的语义：类声明有暂时性死区，不能像函数声明那样提前使用；派生构造函数在 `this` 可用之前必须调用 `super()`，否则抛 ReferenceError；`super.method()` 的 `this` 按 home object 静态解析，行为与「拷贝继承」不同；类体天然是严格模式；类方法不可枚举。而 `#私有字段` 是真正的运行时私有——语法强制加上 brand check，接收者不是该类的实例就抛 TypeError，这是 `_underscore` 约定永远做不到的。

```js
function Parent(value) { this.value = value; }
Parent.prototype.describe = function () { return 'Parent(' + this.value + ')'; };

// 1) 经典原型链继承：父构造被真的执行了一次，且 constructor 指向错了
function BadChild(value) { Parent.call(this, value); }
BadChild.prototype = new Parent();

// 2) Object.create：不执行父构造，但要手动修正 constructor
function GoodChild(value) { Parent.call(this, value); }
GoodChild.prototype = Object.create(Parent.prototype, {
  constructor: { value: GoodChild, writable: true, configurable: true },
});

// 3) class extends：super() 之前不能碰 this；#secret 是真正私有
class ClassChild extends Parent {
  #secret = 0;
  constructor(value) {
    super(value);
    this.extra = value * 2;
  }
  describe() { return 'Child(' + this.value + ') ' + super.describe(); }
}
```

**组合与 mixin** 是另一条路：浅拷贝用 `Object.assign`，链式组合用 `class X extends mixin(Base)`。两个坑很实在——`Object.assign` 是浅拷贝，嵌套对象仍是共享引用，改一处会串到别处；多个 mixin 定义同名方法时**后者静默覆盖前者**，没有任何警告，排查成本极高，而混入的来源在调用栈里往往已经看不出来了。另外注意实例字段与原型方法的内存差别：类字段（含箭头函数字段）是每实例一份，箭头函数字段意味着每个实例创建一个闭包函数；原型上的方法所有实例共享。批量创建成千上万个小对象时，这个差别是可测量的。

现代前端为什么转向组合：React 的官方思路就是「组件由组合而来」，Hooks 本身就是复用机制——组件需要什么行为就调用哪个 Hook，而不是继承某个基类；Vue 的 mixin 正是被组合式 API 取代的，理由与上面那条「命名冲突、来源不可追踪」完全一致；Vue 3 的插件体系也是组合思路（给能力、做配置），而不是让使用者去继承框架基类。库与 SDK 场景的结论更硬：给别人的东西加能力，组合的侵入性远小于要求对方继承你的基类——`provide`/`inject`、依赖注入、插件式配置都是这个模式。

JavaScript 的继承当然没有 C++ 那种虚函数表带来的菱形歧义，但问题换了个形式出现：基类一改，所有子类被动跟着变；「is-a」被滥用后层次会僵化（而组合的自由度不受单继承限制）；mixin 链越长，`super` 调用链越深，调试栈越难读。

我的选型判据是一句话：**基类会不会继续由你控制并持续演进？会，可以考虑继承；不会被你控制，或者需要多方能力自由装配，一律用组合。** 公共库、SDK、插件一律组合；业务内部那些契约稳定、确实是 is-a 的领域模型（比如自定义错误类型、框架基类），继承仍然合适。

**面试官追问**
- `Object.create(Parent.prototype)` 和 `new Parent()` 在子类实例上具体差别在哪？什么场景下必须用前者？
  - 要点：`new Parent()` 会真正执行父构造函数，父构造里的副作用被提前触发一次，且父构造写死的实例属性被子类实例共享污染；`Object.create` 只建对象不执行父构造，建立继承关系时必须用它。
- class 的 `#private` 字段和 `_underscore` 约定在运行时行为上差在哪？brand check 抛的是哪一类错误？
  - 要点：`#private` 是运行时真正私有，靠 brand check 校验接收者是否由该类构造，接收者不对时抛 TypeError；`_underscore` 只是普通属性，外部可读可写，没有任何运行时保护。
- 你有 mixin 链 A、B、C 都定义了 `render`，怎么让冲突在开发期暴露而不是静默覆盖？
  - 要点：显式在类里声明一个 `render` 覆盖链上的实现，并在其中断言各 mixin 行为都生效；或给 mixin 声明统一签名（同名方法签名不一致时类型系统会报错），把冲突交给编译器拦。

---

### Q01-026. 作用域链是怎么建立的？它和执行上下文、闭包、暂时性死区分别是什么关系？

**考察点**：词法作用域与动态作用域，作用域链与 [[Scope]]，全局对象属性与全局声明环境记录，块级作用域，暂时性死区，with 与严格模式

**参考答案**

先给结论：作用域链是**函数或块被创建时冻结下来的一条「变量查找路径」**，查找时由内向外逐层走，命中即停。它在**定义时**确定，不是在调用时确定——所以 JavaScript 是词法作用域（静态作用域），不是动态作用域。闭包只是「这条链在函数返回后仍然活着」的另一种说法：闭包是作用域链被保留的结果，不是另一套机制。

机制上分三块。第一，函数对象创建时带一份内部槽 `[[Scope]]`，指向它定义位置的词法环境（环境记录链）；调用时创建执行上下文，里面有 `this` 绑定、变量环境与调用栈信息；查找变量时沿 `[[Scope]]` 链向外走。动态作用域只在两种机制里近似出现：`with` 语句把对象的属性插进查找链，直接 `eval` 把 eval 的变量环境插进链。`with` 在严格模式与 ES 模块代码里都是语法错误（模块天然是严格模式），而且它让变量名解析结果依赖运行时对象属性，引擎很难再对这段代码做静态作用域分析，通常会退到更慢的执行路径；`with` 块内也不允许 `let`/`const` 声明。

第二块是最容易被追问的分叉：**全局对象属性 vs 全局声明环境记录**。顶层 `var x = 1` 会在全局对象上创建属性（`window.x === 1`，且该属性不可配置）；顶层 `function f(){}` 同样如此。而顶层 `let`/`const`/`class` 只在全局声明环境记录里创建绑定，**不会**挂到 `window` 上——`window.x === undefined`，全局标识符 `x` 却照样能访问。推论一：顶层 `for (var i of list)` 循环完 `i` 会残留在 `window` 上（经典污染坑），`let` 不会。推论二：顶层先 `let x` 再 `var x` 会直接抛 SyntaxError（同一全局声明环境记录里重复声明），而两次 `var` 是允许的。跨环境引用全局对象用 `globalThis`（浏览器里等于 `window`，Worker 里等于 `self`，Node 里等于 `global`），比硬编码 `window` 更稳。

```js
var viaVar = 1;   // window.viaVar === 1（全局对象属性，不可配置）
let viaLet = 2;   // window.viaLet === undefined（全局声明记录里的绑定）

function scopeDemo() {
  if (true) {
    var inFunctionScope = 1;  // 函数作用域
    let inBlockScope = 2;     // 块作用域
  }
  return [typeof inFunctionScope, typeof inBlockScope]; // ['number', 'undefined']
}

console.log(typeof undeclaredName); // 'undefined'，完全未声明不报错
console.log(typeof probe);          // ReferenceError：probe 还在暂时性死区
let probe = 1;
```

第三块是块级作用域与暂时性死区。`var` 是**函数作用域**（函数体最外层），`let`/`const`/`class` 是**块作用域**。一个真实陷阱：函数声明写在块里，严格模式下是块级绑定，非严格模式下浏览器还保留 Annex B 的兼容行为（把块内函数声明也挂到函数作用域），同一段代码在严格与非严格下行为不同——写库时这是能让人抓狂的问题。暂时性死区的语义要记准：`let`/`const`/`class` 的绑定在进入块时就被创建，但处于「未初始化」状态，访问抛 **ReferenceError**，不是返回 `undefined`；`var` 则先创建、值为 `undefined`，所以提前访问不报错。而 `typeof` 对完全未声明的标识符返回 `'undefined'`，对处于暂时性死区的标识符仍然抛 ReferenceError——这个差异是判断「某个标识符到底属于哪个作用域」的实用工具。

三者的关系用三句话收住：执行上下文是「一次调用」的运行时快照（`this`、局部变量、调用栈）；作用域链是「创建时」确定的环境链，属于函数对象而不属于某次调用；闭包 = 函数 + 它捕获的那条链，链被延长到调用结束之后。

工程判据也清楚：库代码一律用 ES 模块（天然严格、顶层不污染全局），不要往 `window` 挂东西；需要「私有」就用闭包或 `#` 私有字段，而不是靠命名约定；JS 没有真正的动态作用域，`with` 是唯一近似却被禁，真需要「运行时决定上下文」的语义，就显式把上下文对象作为参数传下去——这也正是 React context 和依赖注入在做的事。`eval` 里，直接调用在当前作用域执行，间接调用在全局作用域执行，几乎总是应该换成 `JSON.parse` 或显式解析。

**面试官追问**
- 顶层 `let x = 1` 和 `var x = 1` 在 `window` 上分别表现为什么？`delete window.x` 的结果有什么差别？
  - 要点：`var` 会在全局对象上创建不可配置属性，`delete` 返回 false；`let`/`const` 只在全局声明环境记录里建绑定，`window.x` 是 undefined，但这个绑定不可通过 `delete` 移除。
- `typeof` 一个未声明的变量不报错，但 `typeof` 一个处于暂时性死区的变量会抛错，为什么？这个特性能用来做什么？
  - 要点：`typeof` 只对完全未声明的标识符豁免；TDZ 里的 `let`/`const` 绑定已存在但未初始化，访问它就是非法引用。这能用来判断某标识符是"根本没声明"还是"声明了但还没到"。
- 除了严格模式和技术债之外，`with` 对引擎优化有什么具体影响？
  - 要点：它让变量名解析结果依赖运行时对象属性，引擎无法静态确定标识符指向哪条作用域链，只能放弃优化、退到更慢的执行路径；同时它还禁止在块内声明 `let`/`const`。

---

### Q01-027. BOM 提供了哪些对象？在真实业务里怎么用？跨域与安全边界在哪？

**考察点**：window，location，history，navigator，screen，localStorage，postMessage 与 origin 校验，noopener 与存储安全边界

**参考答案**

先给结论：BOM 不是「一堆能用的 API」，而是**浏览器把运行环境暴露成 JS 对象**的一层封装。它同时是能力入口（剪贴板、分享、地理位置、定时器、滚动）和**跨信任边界的主要攻击面**（跨窗口通信、存储、导航）。面试里答这题只列 API 一定丢分，每一类对象都要带一句「典型用途 + 一个安全边界」。

**window** 是全局对象（等于 `globalThis`）。典型用途：`window.self`/`top`/`parent` 区分当前窗口、顶层窗口与父框架；`window.innerWidth`/`innerHeight` 是视口尺寸（别用 `screen.width`）；`window.scrollX`/`scrollY` 是滚动偏移；`devicePixelRatio` 挂在 `window` 上；`matchMedia` 监听媒体查询，用来替代 resize 轮询；`window.open` 打开新窗口。

**location** 有「读 URL」和「导航」两套语义。读：`href`/`origin`/`protocol`/`host`/`hostname`/`port`/`pathname`/`search`/`hash`。导航：`location.href = url` 会产生历史记录，`location.assign(url)` 同样，`location.replace(url)` **不产生**历史记录（适合「重定向后不让用户退回来」），`location.reload()` 重载。想改 URL 又不刷新页面，用的是 `history.pushState`，不是 `location`。

**history** 的坑最多，值得背下来。`history.length`、`back()`、`forward()`、`go(n)` 是基础；`pushState(state, title, url)` 与 `replaceState` 改 URL 不刷新，是 SPA 路由的基石。第一，`pushState` **不会**触发 `popstate`，只有前进后退才触发，所以路由实现必须在 push 之后自己同步一次渲染，漏了就会「点了没反应」；第二，`pushState` 的 URL 必须与当前同源，否则抛 SecurityError，且只能改路径与查询串；第三，`state` 必须能被结构化克隆（不能放 DOM 节点、函数），浏览器对它的体积也有上限。

```js
// 跨窗口通信：发送指定精确 origin，接收同时校验 origin 与 source
const iframe = document.querySelector('iframe');
iframe.contentWindow.postMessage({ type: 'ping' }, 'https://app.example.com');

window.addEventListener('message', (event) => {
  if (event.origin !== 'https://trusted.example.com') return; // 必须精确比较，不要用 includes
  if (event.source !== iframe.contentWindow) return;         // 防止别的窗口冒充
  if (event.data?.type === 'ping') {
    event.source.postMessage({ type: 'pong' }, event.origin);
  }
});
```

**navigator** 的实用面很宽：`navigator.userAgent` 用于 UA 嗅探已经不可靠，现代做法是用 UA Client Hints 提供的 `navigator.userAgentData` 做特性分级；`navigator.onLine` 只反映网络接口状态，不等于「真能访问外网」；`navigator.clipboard` 需要安全上下文（HTTPS）加权限再加用户手势；`navigator.share` 是移动端原生分享；`navigator.geolocation` 需要 HTTPS 与授权，耗电且涉及隐私；`navigator.permissions.query` 做权限状态查询；`navigator.sendBeacon` 在页面卸载时上报埋点，比 `fetch` 配合 `keepalive` 更可靠；`navigator.hardwareConcurrency` 与 `navigator.deviceMemory` 只能当粗略档位参考，不能当精确值。

**screen** 是最容易用错的一组。`screen.width`/`height` 是**显示器**物理尺寸，`availWidth`/`availHeight` 减去了任务栏等占位；`screen.colorDepth` 是色彩深度。响应式布局必须基于**视口**（`window.innerWidth` 或 `document.documentElement.clientWidth`），不是 `screen.width`——多显示器下 `screen.width` 指的是主屏，拖到副屏会出现布局跳变；移动端还要考虑 `visualViewport`，地址栏收起时 `window.innerHeight` 并不等于实际可视高度。

**localStorage 与 sessionStorage** 按**源（origin）**隔离，只存字符串（对象要自己 `JSON.stringify`），常见配额约 5MB（各浏览器略有差异），而且是**同步 API**，读写都发生在主线程，几百 KB 的数据就能造成可感知的卡顿。`sessionStorage` 按标签页隔离。`storage` 事件只在**其他**同源标签页触发，本页改完不会收到自己触发的事件。隐私模式或用户禁用 cookie 的环境下写入可能直接抛异常，不 try/catch 兜底就会连带崩掉整条业务流程。

安全边界是本题的分水岭。同源策略下跨源 iframe 的 DOM 读不到，但**引用本身拿得到**，所以能 `postMessage` 通信——规则是发送时必须给精确的 `targetOrigin`，绝不能用 `'*'` 承载敏感数据；接收时必须校验 `event.origin`（精确比较，`includes` 会被 `https://evil.com.trust.example` 这类构造绕过），必要时还要校验 `event.source`。反向标签劫持方面，用 `window.open` 打开的页面能拿到 `window.opener` 并改写它的地址，现代做法是 `target="_blank"` 配 `rel="noopener"`。存储边界上，`localStorage` 不可跨源共享，同源任意页面都能读，所以 XSS 一旦发生，存里面的 token 等于泄露；需要服务端读到的凭证应当放在带 `HttpOnly` 属性的 Cookie 里（JS 读不到），`SameSite` 与 `Secure` 也要设。

选型判据：路由改 URL 不刷新用 `history.pushState` 配手动处理 `popstate`；页面卸载时的埋点用 `navigator.sendBeacon`，不要用同步 XHR；复制用 `navigator.clipboard.writeText` 并准备降级；持久化只放可重建、非敏感的数据（草稿、偏好），关键数据走服务端。

**面试官追问**
- `history.pushState` 之后 `popstate` 会触发吗？SPA 路由要怎么处理才不会漏渲染？
  - 要点：不会触发。`pushState` 只改 URL 与 `state`，只有前进后退才触发 `popstate`；路由实现必须在 push 之后自己同步一次渲染，否则会出现"点了没反应"。
- 用 `postMessage` 和 iframe 通信时，`targetOrigin` 与 `event.origin` 分别防住了什么？只校验其中一个行不行？
  - 要点：`targetOrigin` 约束消息能被送往哪个源，防信息泄露；`event.origin` 校验收到的消息来自谁，防伪造注入。只校验一个不够，两个都要用且要精确比较，不能用 `includes`。
- `localStorage` 在隐私模式下为什么可能抛异常？你会怎么封装这层存储？
  - 要点：隐私模式或用户禁用 cookie 时写入可能被浏览器直接拒绝，抛异常。封装时要 try/catch 兜底、提供内存降级实现、并把同步读写的数据量控制在小规模。

---

### Q01-028. 判断一个元素是否进入可视区域，你该选哪种方案？

**考察点**：getBoundingClientRect，IntersectionObserver，root/rootMargin/threshold，requestAnimationFrame 节流，布局抖动与曝光埋点

**参考答案**

先给结论：**默认答案是 `IntersectionObserver`**。它的定位就是「异步、批量、由浏览器在布局阶段统一计算」的可见性观察 API，既不用你在滚动事件里自己算几何，也避开了「scroll 回调里强制同步布局」这个经典性能陷阱。`getBoundingClientRect` 依然必要，但它的正确用途是**一次性精确测量**——拖拽、碰撞检测、吸附、精确坐标计算，而不是持续观察可见性。

方案 A 是 scroll/resize 监听加 `getBoundingClientRect()`：每次滚动回调里取 `rect.top`/`rect.bottom` 与视口高度比较。它看起来简单，坑在于：读取 `getBoundingClientRect()` 会**强制浏览器同步计算样式与布局**，如果此前刚写过 DOM，就会发生 layout thrashing（一写一读反复重排）；还要注意它返回的是**相对视口**的矩形，要拿到文档坐标得加 `window.scrollX`/`scrollY`；移动端地址栏收放会让 `window.innerHeight` 变化，`resize` 事件的触发时机又不一致。量级感受：几百个元素时每帧可能触发多次布局，长列表滚动会肉眼可见地掉帧，而且这是**随 DOM 规模线性增长**的成本。

方案 B 是 `IntersectionObserver`。`new IntersectionObserver(callback, { root, rootMargin, threshold })`，回调**异步**触发，浏览器会把同一批观察目标的变化合并成一次回调，一次拿到多条 `IntersectionObserverEntry`：`isIntersecting`（是否相交）、`intersectionRatio`（相交面积占目标面积的比例）、`boundingClientRect`（目标矩形）、`intersectionRect`（相交部分矩形）、`rootBounds`（根的矩形）、`time`（时间戳）。几何计算由浏览器在布局阶段统一完成并在合成层之外批量派发，回调里通常不触发额外的同步布局。

```js
const targets = new WeakMap();
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const meta = targets.get(entry.target);
      if (entry.isIntersecting) meta.onEnter?.(entry.intersectionRatio);
      else meta.onLeave?.();
    }
  },
  { root: null, rootMargin: '200px 0px', threshold: [0, 0.5, 1] }
);

const el = document.querySelector('#lazy-img');
targets.set(el, { onEnter: () => { el.src = el.dataset.src; } });
observer.observe(el);
// 组件卸载时必须清理，否则闭包持有 DOM 引用造成内存泄漏
// observer.unobserve(el); observer.disconnect();
```

三个选项怎么用是重点。`root` 默认为 `null` 表示视口；也可以指定某个祖先元素，表示「在这个滚动容器内可见」，但它必须是目标的祖先，否则会被忽略退回视口。`rootMargin` 相当于给根的矩形加外边距，**正值扩大、负值收缩**：`rootMargin: '200px'` 的典型用途是图片预取与懒加载，元素接近视口 200px 就开始加载，等到真正滚进去才加载会让用户看到一片空白。`threshold` 是数字或数组，表示相交比例的阈值线：`0` 表示「哪怕 1 像素相交也算」，`1` 表示完全可见才触发，数组形式 `[0, 0.5, 1]` 表示跨过任意一条线都回调——做「露出 50% 才算曝光」就要用数组。

有三个坑必须提。第一，`observe()` 之后浏览器会**异步回调一次初始状态**，所以代码必须能处理「第一次回调就是不相交」，很多懒加载库就漏了这一步导致首屏图片不加载。第二，`isIntersecting` 和 `intersectionRatio` 回答的是两个问题：`isIntersecting` 是「有没有相交」，`intersectionRatio` 是「露出的面积占比」；目标本身尺寸极小时这个比例没有可比性，要判断露了多少得结合绝对面积。第三，`IntersectionObserver` 只反映与根的**裁剪相交**，它不告诉你元素**被什么挡住了**——要判断遮挡得用 `document.elementFromPoint`；而 `display:none` 的元素根本没有盒子，永远不会相交，所以懒加载前要确保元素有尺寸。

方案 C 是 scroll 监听加 `requestAnimationFrame` 节流加几何量缓存：把测量合并到下一帧执行，避免一帧内多次布局，再用 `ResizeObserver` 观察尺寸变化、缓存矩形，只在尺寸或滚动时重算。它适合需要**连续位置数据**的场景（视差、吸附、拖拽跟随），因为 `IntersectionObserver` 只给「相交与否」，不给你精确滚动位置。

```js
let rafId = 0;
function onScroll() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    const rect = el.getBoundingClientRect();
    const visible = rect.bottom > 0 && rect.top < window.innerHeight;
    if (visible) {
      el.src = el.dataset.src;
      window.removeEventListener('scroll', onScroll);
    }
  });
}
window.addEventListener('scroll', onScroll, { passive: true });
```

选型判据：需要「进入/离开」布尔信号或曝光比例，用 `IntersectionObserver`；需要「此刻元素距视口顶部多少像素」这类精确位置，用 `getBoundingClientRect`；需要判断遮挡，用 `elementFromPoint`；极端情况下才用 scroll 加 rAF 节流兜底，且绝不要在 scroll 回调里直接读写布局。工程上元素上千时，用**一个** observer 观察多个目标，用 `WeakMap` 把 `entry.target` 映射回业务数据，不要给每个元素建一个 observer。曝光埋点还要额外去重——元素来回滚动会反复相交，通常配一个「已上报」集合，或按业务阈值只记一次。SSR 环境下要在组件里判断有没有 DOM 再初始化。

**面试官追问**
- 判断「元素露头」时你为什么用 `isIntersecting` 而不是 `intersectionRatio > 0`？两种写法在什么情况下结果不同？
  - 要点：`isIntersecting` 直接回答"有没有相交"，不受目标尺寸影响；`intersectionRatio` 是相交面积占比，目标本身极小时比例没有可比性，甚至会出现相交却比值不可用的情形。
- `rootMargin: '200px'` 用来解决什么问题？和 `threshold` 搭配使用时要注意什么？
  - 要点：给根矩形加 200px 外边距，让元素接近视口就提前触发，解决图片预取与懒加载要等滚进才开始的空白问题。搭配 `threshold` 时要注意数组里每条线都会触发回调，曝光埋点要自行去重。
- 懒加载图片在首屏 `observe()` 之后一直没加载，你会按什么顺序排查？
  - 要点：先确认元素有没有盒子（`display:none` 的元素没有尺寸，永远不相交）；再确认 `root` 是否是目标的祖先、是否被忽略退回视口；然后检查回调里是不是只处理了相交状态、以及 `src` 是否被正确赋值。

---

> 本章部分题干参考自 [febobo/web-interview](https://github.com/febobo/web-interview)（JS每日一题 社群维护的前端面试题库，其声明允许注明出处后转载）；答案、追问与取舍分析为本库原创重写。

---

