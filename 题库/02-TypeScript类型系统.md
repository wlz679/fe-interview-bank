# 第 02 章 TypeScript 类型系统

> 本章共 20 题，覆盖：泛型与约束、条件类型与 infer、映射类型/索引访问类型/模板字面量类型、keyof 与 typeof、泛型变型、any/unknown/never、类型收窄与判别联合、satisfies、as const 与 const 断言、装饰器与 metadata、tsconfig 严格家族选项、类型体操的边界与可维护性代价、.d.ts 声明文件编写、模块解析模式、类型与运行时不一致、TypeScript 6.0/7.0 演进方向、类型层面的性能问题、工具链与类型错误调试。建议投入 6~7 小时，其中 Q02-012 与 Q02-013 两题建议放慢，先想清楚"该不该写"再动手。

---

### Q02-001. 泛型上的 extends 到底约束了什么？它和面向对象的继承有关系吗？

**考察点**：泛型约束 extends、keyof 约束、索引访问约束、默认类型参数、泛型擦除

**参考答案**

extends 写在类型参数位置时表达的是"类型约束"，和面向对象的继承没有任何关系。编译器用这个约束去校验所有实际传入的类型参数：只要实际类型满足约束，泛型函数体内部就可以安全地访问约束所声明的成员。它是泛型体与外部类型世界之间唯一的契约。

最常见的三种约束写法放在一起看最清楚：

```ts
interface Named {
  name: string;
}

// 1) 结构约束：类型参数必须至少具备这些成员
function greet<T extends Named>(entity: T): string {
  return `hello ${entity.name}`;
}

// 2) 键约束：类型参数必须是另一个类型的键的联合
function pluck<T, K extends keyof T>(obj: T, key: K): T[K] {
  return obj[key];
}

// 3) 索引访问约束：把 T[K] 本身当作约束，常与默认值搭配
type PathOf<T, P extends keyof T = keyof T> = P;
```

第一行 `T extends Named` 只声明"凡是 T 都必须有 name"，它并不禁止实际传入的类型比 Named 更宽。把 `greet({ name: 'a', age: 3 })` 传进去完全合法，因为编译器把 T 推断成 `{ name: string; age: number }`，这个类型满足 extends Named。所以约束是**下限而不是上限**——它保证"至少有什么"，不保证"只能有什么"。想禁止多余成员，要靠 satisfies（Q02-008）或手写精确性校验，而不是靠 extends。

`K extends keyof T` 是另一维度的约束：它把 K 限制在 T 真正拥有的键里，因此 `obj[key]` 才有意义，返回类型 `T[K]` 才有精确性。传 "name" 时返回 string，传 "age" 时返回 number，而不是被抹平成 `T[keyof T]`。这是泛型最常见的价值来源：让调用方的实参参与类型计算。

第三种写法里的 `P extends keyof T = keyof T` 说明两件常被忽略的事：约束与默认值可以共存，但**默认值必须满足约束**，否则编译期直接报错；默认值只在调用方没有显式提供类型参数、且编译器也没能推断出更具体类型时才生效。

还有一个必须点明的边界：泛型参数在编译后被擦除，运行时不存在。`class Box<T>` 的实例在运行时只知道自己来自 Box 这个构造函数，类型参数的信息已经丢失。所以你不能靠泛型参数实现运行时多态——想按类型分派，只能用联合类型加判别联合（Q02-007）、用重载表达多态，或者用一张以类型为键的映射表把类型参数映射到运行时值：

```ts
type HandlerMap = {
  click: (e: MouseEvent) => void;
  keydown: (e: KeyboardEvent) => void;
};

function bind<K extends keyof HandlerMap>(event: K, handler: HandlerMap[K]) {
  // 类型系统保证 event 一定是映射表里的键，运行时才能安全查表
  return { event, handler };
}
```

这是"类型体操"与"运行时"唯一可靠的衔接方式：类型系统负责保证查表不会漏项并且 handler 的形参类型与事件名严格对应，运行时负责真正执行。这也是 React 事件处理、路由匹配、状态机这类场景里类型最值钱的地方。

**面试官追问**
- 约束只能保证"有这些成员"，那怎么表达"只能有这些成员"？T 实际类型比约束多了 age 时，泛型体内如何感知？
  - 要点：`extends` 只写下限，"精确性"要靠 `satisfies` 或手写校验。更严格的泛型可以引入第二个类型参数把多余键暴露成 `never`，让多出来的 `age` 在类型层面直接报错。
- `pluck<T, K extends keyof T>` 中如果 K 是联合类型 `"name" | "age"`，`T[K]` 的返回类型是什么？为什么这个答案常常不理想？
  - 要点：返回的是对应成员类型的联合，即 `string | number`，而不是按 K 逐个保留结构。因为联合在这里被抹平了，调用方拿到的精度下降，常需要再写一层条件类型或重载把联合拆回来。
- 泛型被擦除后，如何在运行时保留类型信息用于调试或日志？
  - 要点：运行时不存在类型参数，只能显式带上：把类型当键的映射表把类型参数映射到运行时值，或用 `class Box<T>` 这类带类型实参的容器间接保留，配合日志把映射结果打出来。

---

### Q02-002. 条件类型和 infer 分别解决了什么问题？infer 的能力边界在哪里？

**考察点**：条件类型、infer 推导、分布式条件类型、递归条件类型、infer 的位置限制

**参考答案**

条件类型让类型本身变成可以"分支"的计算单元：`T extends U ? X : Y` 相当于类型层面的一次三元表达式，根据 T 是否满足 U 在 X 与 Y 之间选择。infer 则是条件类型里的"占位绑定"，在 extends 的位置上声明一个待推断的类型变量，编译器在检查时把匹配到的具体类型填进去。这两件事合起来，才让 TypeScript 具备"从值的类型反推结构"的能力。

下面这组代码是条件类型与 infer 最常见的四种用法，逐行拆开看：

```ts
// 1) 解包一层 Promise
type UnwrapPromise<T> = T extends Promise<infer U> ? U : never;

// 2) 逐层解包：递归地要求 T 是 Promise
type DeepUnwrap<T> = T extends Promise<infer U> ? DeepUnwrap<U> : T;

// 3) 取数组元素类型
type ElementOf<T> = T extends readonly (infer E)[] ? E : never;

// 4) 按点分路径字符串取值
type PathValue<T, P extends string> = P extends `${infer Head}.${infer Tail}`
  ? Head extends keyof T
    ? PathValue<T[Head], Tail>
    : never
  : P extends keyof T
    ? T[P]
    : never;
```

第一行里 `T extends Promise<infer U>` 的含义是"尝试把 T 匹配成一个 Promise<某类型> 的结构，若匹配成功则把那个某类型绑定到 U"。真分支返回 U，失败分支返回 never，所以 `UnwrapPromise<Promise<string>` 是 string，而 `UnwrapPromise<string>` 是 never。

第二行是递归：真分支里再次调用 `DeepUnwrap<U>`，只要 U 还是 Promise 就继续剥。递归条件类型是类型体操的核心手段，代价是编译期实例化次数会暴涨（见 Q02-018）。

第三行用 `readonly (infer E)[]` 而不是 `(infer E)[]`，是为了让 readonly 数组也能匹配——写法上的一个细节，却决定了工具类型好不好用。

第四行把 infer 放进模板字面量类型里：`P extends `${infer Head}.${infer Tail}`` 会在字符串里找到第一个点，把点前后的两段分别绑定给 Head 和 Tail，于是"按路径取值"这种本该手写函数体的需求变成了纯类型计算。注意这里 infer 出现在模板字面量的类型位置，是 infer 少数几个合法用法之一。

接下来是必须讲清的能力边界。**第一，infer 只能出现在条件类型的 extends 位置上**，也就是它只存在于"用来做匹配的模板"里。你不能在函数体里写 `infer`，也不能在类型别名顶层声明 infer 变量。

**第二，条件类型在类型参数是裸类型参数时会对联合类型分发**。`UnwrapPromise<T>` 当 T 是 `Promise<string> | Promise<number>` 时，结果不是 `string | number | never` 之外的任何奇怪东西，而是分发后每个成员单独求值再取并集，即 `string | number`。这个"分发"是特性也是陷阱：它意味着条件类型的结果往往比直觉更宽，想阻止分发可以用 `[T] extends [U]` 的元组包裹技巧。

**第三，infer 推不出"结构里没有的东西"**。你无法 infer 出一个联合类型里"剩下的部分"（except 运算），也无法 infer 出类型参数的默认值。要做"取 A 不取 B"只能显式写 `Exclude`。

**第四，官方内置的 `Awaited<T>` 就是这套机制的成品**：它处理 Promise 递归解包、thenable 兼容、联合分发，是一个可以直接引用而不必手写的例子。面试里如果能说出"Awaited 内部就是递归条件类型加 infer"，比背 20 行实现更有说服力。

**面试官追问**
- 为什么 `UnwrapPromise<string>` 是 never 而不是 string？把真分支改成 T 会怎样？
  - 要点：条件类型只在 T 匹配 `Promise<infer U>` 时才取真分支；`string` 匹配不上，走的假分支是 never。把真分支改成 T 会让结果恒等于 T，`infer` 也就失去意义。
- 联合类型上的条件类型为什么会"分发"？用 `[T] extends [U]` 包装能解决什么问题，代价是什么？
  - 要点：裸类型参数在条件类型里会被当成联合逐个求值再取并集，这就是分发。元组包裹能阻止分发、把整个联合当成一个整体判断；代价是失去逐成员求值的能力，需要自己再展开。
- infer 能不能实现"从联合类型里排除某个成员"？如果不能，标准做法是什么？
  - 要点：不能。`infer` 只在 extends 位置上做结构匹配，推不出"剩下的部分"，也拿不到成员默认值；标准做法是用内置的 `Exclude`，或用 `T extends any ? ... : never` 配合 `infer` 手写过滤。

---

### Q02-003. 映射类型、索引访问类型、模板字面量类型分别用来解决什么场景？

**考察点**：索引访问类型、映射类型、同态映射、as 子句重映射、模板字面量类型、内置字符串工具类型

**参考答案**

这三种类型是前端工程里"从已有类型派生新类型"的主力工具。索引访问类型负责"按 key 取值"，映射类型负责"按 key 批量改写"，模板字面量类型负责"按字符串模式生成新字符串"。

先看一段把它们串起来的代码：

```ts
// 索引访问类型：把 T 当成对象，用键取类型
type ValueOf<T> = T[keyof T];

// 同态映射类型：保留 readonly 与 ? 修饰符，as 子句重映射键
type Getters<T> = {
  [K in keyof T as `get${Capitalize<string & K>}`]: () => T[K];
};

// 提取必填键（去掉可选键）
type RequiredKeys<T> = {
  [K in keyof T]-?: {} extends Pick<T, K> ? never : K;
}[keyof T];

// 事件名模板字面量类型
type EventName<T extends string> = `on${Capitalize<T>}`;
```

第一行 `T[keyof T]` 是索引访问类型：先把 T 的键取并集，再用这个并集逐个取出值，结果就是"所有属性值的联合"。它的价值在于对泛型容器做整体操作，比如把一个接口的所有字段抽成联合类型喂给某个选择器。

第二行是同态映射类型。`[K in keyof T]` 这种"键来源正好是 `keyof T`"的写法会保留原类型的修饰符：如果源属性是 readonly，结果也是 readonly；源属性可选，结果仍可选。这就是"同态"二字的含义，也是 `Partial`、`Readonly`、`Pick` 这些内置工具的实现骨架。`as` 子句则允许在映射过程中改名或筛键：`as `get${Capitalize<string & K>}`` 把每个键改写成 get 开头的形式，于是 `{ name: string; age: number }` 变成 `{ getName: () => string; getAge: () => number }`。注意 `string & K` 这一步很关键——`Capitalize<K>` 在 K 是泛型时约束不满足，`string & K` 是官方工具类型里普遍使用的取交集惯用法，把泛型键变成"某种 string 的子集"，让模板字面量能接住。

第三行演示了 `-?` 修饰符和条件类型在映射类型里的组合，作用是筛出必填键。原理是：把可选键用 `Pick` 摘出来，如果结果是 `{}`（说明该键是可选的、可以被缺失），就把它映射成 never；然后对结果索引 `[keyof T]` 得到键的联合。

第四行是模板字面量类型：``on${Capitalize<T>}`` 把字符串提升为类型，凡是符合"on + 某个首字母大写单词"的字符串都会匹配上。它的价值在于把"命名约定"编码进类型系统——事件名、路由路径、枚举值、CSS 变量名这类强约定场景收益最大。

这里有一个必须点明的性能陷阱：**模板字面量类型尤其是包含 `${string}` 这类宽模式的模板，会迫使编译器对大量字符串做分配与匹配**。``on${string}`` 会匹配任意前缀，一旦用在泛型上并被大量实例化，会显著推高类型实例化数量。所以模板字面量类型应当精确控制在确有必要的地方，而不是随手拿来做字符串拼接（Q02-018 会展开讲）。

最后是内置的字符串工具类型：`Uppercase`、`Lowercase`、`Capitalize`、`Uncapitalize`。它们是编译器内建的能力，在类型层面把字符串转成对应大小写形态，常见于把后端返回的 snake_case 字段名映射到前端 camelCase 组件属性上。

**面试官追问**
- 什么是"同态"映射类型？`Partial` 和 `Record` 的行为差别在哪里体现同态性？
  - 要点：同态是指键来源正好是 `keyof T` 时自动保留原属性的 readonly 与可选修饰符。`Partial` 是同态映射，所以可选性被保留；`Record` 用 `K` 作键源、不是 `keyof T`，所有属性一律必填。
- `Capitalize<K>` 为什么不能直接写？`string & K` 解决了什么问题，还有别的写法吗？
  - 要点：K 是泛型时编译器不知道它是字符串，`Capitalize` 要求参数为字符串字面量类型，约束不满足。`string & K` 取交集把它变成"某种 string 的子集"；也可以自己写条件类型来判首字母。
- 模板字面量类型 ``on${string}`` 匹配的是"包含"还是"相等"？这种语义会带来什么类型层面的性能问题？
  - 要点：匹配的是"相等"而非包含，`on${string}` 要求整个串以 on 开头。性能上宽模式会让编译器为大量字符串组合做分配与匹配，用在泛型上并被多次实例化时代价迅速放大。

---

### Q02-004. keyof 和 typeof 到底取到了什么？keyof 一个 interface 和 keyof 一个 type 别名有什么不同？

**考察点**：typeof 的值位置限制、keyof 的键联合语义、索引签名与隐式索引签名、类实例的 keyof

**参考答案**

typeof 是类型运算符，取的是"某个值表达式的类型"；keyof 也是类型运算符，取的是"某个类型所有键的联合"。两者经常一起出现——`typeof state` 拿到 state 的类型，`keyof typeof state` 拿到它的键——但它们作用的对象层次完全不同。

```ts
const state = {
  user: { id: 1, name: 'ada' },
  loading: false,
} as const;

type State = typeof state;          // { readonly user: { readonly id: 1; readonly name: 'ada' }; readonly loading: false }
type StateKey = keyof State;         // 'user' | 'loading'
type LoadingType = State['loading']; // false
type UserId = State['user']['id'];   // 1
```

先说 typeof 的硬性限制：它只能作用于"值的标识符或属性访问链"，也就是 `typeof state`、`typeof obj.prop`、`typeof this` 这类，不能作用于任意表达式。写 `typeof (a + b)` 是语法错误。这条限制源于 typeof 是编译期静态分析，没有对应的运行时求值。也正因为如此，typeof 的结果依赖的是"该变量在声明处的类型"，而不是运行时最新的值。

keyof 的语义是"所有**公开且非索引签名**的键的联合"。三个容易踩的点：

第一，keyof 一个数组类型不会得到 `number | string`，而是得到 `number` 加上数组原型上的方法名（`length`、`map`、`push` 等）；keyof `string` 得到的是字符串原型上的方法名。数组请用 `T[number]` 取元素类型，不要用 keyof。

第二，keyof 不会包含索引签名。对 `type Bag = { [k: string]: string }`，`keyof Bag` 是 `string | number`，而不是某个具体键。

第三，也是这一题真正的区分点：**interface 声明的对象类型没有隐式索引签名，type 别名声明的对象字面量类型有**。

```ts
interface User {
  name: string;
}
type UserAlias = {
  name: string;
};

type Bag = { [k: string]: string };
declare function put(bag: Bag): void;

const u: User = { name: 'ada' };
const ua: UserAlias = { name: 'ada' };

put(u);  // Error: Index signature for type 'string' is missing in type 'User'
put(ua); // OK
```

原因在于 TypeScript 只会为"像对象字面量那样直接推断出来的类型"补上隐式索引签名，而 interface 是声明合并、有独立身份的类型，不参与这个推断。所以同一个结构，interface 和 type 别名在需要满足 `Record<string, string>` 或 `{[k: string]: unknown}` 这类约束时行为不同。这个坑在真实项目里通常以"某个第三方库的泛型约束接不住我的 interface"的形式出现。

还有一类值得知道的边界：class 实例的 keyof 只包含公有实例成员，不包含静态成员，也不包含 private 修饰的成员——后者对外部代码等价于不存在。静态成员要用 `typeof MyClass` 再 keyof。

**面试官追问**
- 为什么 `typeof (a + b)` 是语法错误？有没有办法得到表达式结果的类型？
  - 要点：`typeof` 是编译期静态分析，只能作用于值的标识符或属性访问链，不能求任意表达式。折中办法是先把表达式结果赋给一个带显式类型标注的变量，再对它用 `typeof`。
- interface 和 type 别名在"隐式索引签名"上的差异，会在什么真实场景里咬人？
  - 要点：当接口被传进要求 `Record<string, unknown>` 或带索引签名约束的泛型时，interface 没有隐式索引签名会直接报错，同结构的 type 别名却能通过——第三方库泛型约束接不住你的 interface 就是这个原因。
- `keyof` 一个可选属性会得到什么？如果想让某个键不出现在 keyof 结果里，该怎么写？
  - 要点：可选属性的键照常出现在 `keyof` 结果里，键本身不受可选性影响。要排除某个键，可用映射类型的 `as` 子句加条件过滤，或在类型层面用 `Omit` 去掉它。

---

### Q02-005. 泛型的协变和逆变在 TypeScript 里是怎么体现的？strictFunctionTypes 到底改了哪一处行为？

**考察点**：协变与逆变、返回值位置与参数位置、strictFunctionTypes、方法双变性、readonly 数组

**参考答案**

泛型参数在类型系统里的"变型"（variance）描述的是：当实际类型参数变大时，包含它的泛型类型与原类型之间是什么关系。TypeScript 并不像 Java 那样用 `? extends` / `? super` 显式标注变型，但概念完整存在，并且通过结构化比较规则实现。

先看一段代码：

```ts
type Animal = { name: string };
type Dog = Animal & { breed: string };

declare const dog: Dog;

// 协变位置：返回值
declare function identity<T>(x: T): T;
const animal: Animal = identity(dog); // OK

// 逆变位置：函数参数
declare function consume(fn: (a: Animal) => void): void;
consume((d: Dog) => { console.log(d.breed); }); // Error

// 属性式函数类型：严格逆变
interface StrictHandler {
  handle: (a: Animal) => void;
}

// 方法式声明：双变
interface BivariantHandler {
  handle(a: Animal): void;
}
```

第一段体现协变：`identity(dog)` 的返回类型被推导成 Dog，Dog 是 Animal 的子类型，所以结果可以赋给 Animal。这就是"返回位置是协变的"——把类型参数变大，结果类型也跟着变大。日常里 `Promise<Dog>` 能当 `Promise<Animal>` 用，`readonly Animal[]` 能接住 `Dog[]`，都属于协变。

第二段体现逆变：函数参数位置是逆变的，因为要求的是"能接受更宽输入的函数"。传入 `(d: Dog) => void` 意味着这个函数只会处理 Dog，交给一个承诺传 Animal 的调用方，一旦真的传入 Animal 就会运行时出错，所以类型系统拒绝。

第三、四段是这一题最能拉开差距的地方，也是 strictFunctionTypes 唯一真正改变行为的地方。开启严格函数类型检查后，**函数类型属性的参数**是严格逆变的，而**方法声明的参数保持双变**——也就是说既接受 Animal 也接受 Dog。这不是疏漏，而是为了兼容类方法覆写这一历史模式（子类方法参数必须与父类兼容，双变才能让子类用更窄的参数覆写）。直接后果是：

```ts
declare function run(h: StrictHandler): void;
declare function runB(h: BivariantHandler): void;

run({ handle: (d: Dog) => { console.log(d.breed); } });  // Error
runB({ handle: (d: Dog) => { console.log(d.breed); } }); // OK
```

strictFunctionTypes 属于 strict 家族，默认随 strict 打开；它不影响方法声明，只影响写成属性形态的函数类型。

数组是另一个常被问的点。`Animal[]` 不能赋给 `Dog[]`（缺少 breed，逆变方向不成立），但 `Dog[]` 可以赋给 `readonly Animal[]`——因为 readonly 数组不提供修改元素的方法（没有 push），无法被用来把 Animal 塞进 Dog 的位置，所以它在类型上是协变的。这解释了为什么"只读集合接受更具体的元素类型"是安全的。

面试里把这一题答好的标准是：能说清"返回位置协变、参数位置逆变、方法双变、strictFunctionTypes 只改属性式函数"这四句，并且能立刻举出 readonly 数组为什么是协变的。

**面试官追问**
- 为什么 strictFunctionTypes 不影响方法声明？双变性是为兼容哪种历史写法？
  - 要点：为了兼容类方法覆写这一历史模式——子类方法参数必须与父类兼容，双变才允许子类用更窄的参数覆写父类方法。函数类型属性没有这个覆写压力，所以走严格逆变。
- `Animal[]` 赋给 `Dog[]` 报错的深层原因是什么？如果 `Dog[]` 没有 push 方法，结论会变吗？
  - 要点：数组是可变容器，`Animal[]` 允许把 Animal 写进去，赋给 `Dog[]` 就等于承诺能装下缺失 `breed` 的 Animal，运行时可能出错所以拒绝。没有 push 等修改方法时数组就是只读的，结论会变成可以赋值。
- 在 API 设计里，什么时候你希望参数是逆变的？用泛型函数和用普通函数签名表达这个意图，效果有区别吗？
  - 要点：当你要的是"能处理更宽输入"的函数时，参数天然逆变，`(a: Animal) => void` 就能安全接 `(d: Dog) => void` 的调用位置。泛型写法能同时保留调用方的具体类型，普通签名会把它擦成基类。

---

### Q02-006. any、unknown、never 三者分别该在什么时候用？它们的传染性有什么不同？

**考察点**：any 的传染性、unknown 的安全边界、never 的空集语义、穷尽性检查、noImplicitAny

**参考答案**

一句话区分：any 是"关闭类型检查的逃生舱"，unknown 是"未知但必须先收窄才能用"，never 是"不可能存在的值"。实际工程里的选择往往就是这三者之间的取舍。

any 的关键特征是**双向传染**。把 any 赋给任何类型都合法，把任何值赋给 any 也合法；更麻烦的是，any 进入泛型后会把整个推导结果污染成 any——`const x: any = 1; const y = x.foo.bar.baz;` 的 y 是 any，编译器彻底放弃检查。同时，any 也会污染数组与对象字面量：`const list: any[] = []` 之后 push 什么都行。所以 any 的危害不是"单个值不安全"，而是"安全区被静默扩大"。工程上的规则是：any 只允许出现在与外部边界交互的极小范围，并且必须伴随注释说明为何绕过检查。

unknown 只有一个方向：它是所有类型的子类型，所以任何值都能赋给它；但反过来不行——在把它赋给别的类型之前必须先收窄。关键差别在于收窄的位置：`const x: unknown = await res.json()` 之后，编译器会强制你用 typeof、instanceof、类型守卫或者自定义谓词把它变成具体类型，否则无法使用。这正是"外部数据进来必须先证明"想要的语义。unknown 的传染性是有方向的：`unknown[]` 是安全数组，元素都需要收窄；但 `unknown` 不会像 any 那样把别的类型也变成 any。

never 表示空集，即"没有任何值属于这个类型"。它有三个实用用途。第一是做穷尽性检查：

```ts
type Status = 'idle' | 'loading' | 'done';

function assertNever(x: never): never {
  throw new Error(`unreachable: ${String(x)}`);
}

function label(s: Status): string {
  switch (s) {
    case 'idle': return 'idle';
    case 'loading': return 'loading';
    case 'done': return 'done';
    default: return assertNever(s);
  }
}
```

当联合类型新增一个成员却没有补上分支时，switch 分支里的 s 会被收窄成 never，调用 assertNever(s) 立刻编译报错。这比在运行时打日志发现漏处理要好得多，是 TypeScript 里投入产出比最高的一个技巧。

第二是标记"永不返回"的函数，签名写 `(): never`，这样编译器知道它之后的代码不可达。

第三是表达"这个函数不返回任何值但也不该继续往下走"这类语义。

另外要注意 **never 与 undefined、void 的区别**：`void` 表示"返回值不被关心"，`undefined` 是一个具体值，`never` 是空集。把函数声明成 `(): never` 和 `(): void` 在调用点上行为差别很大——前者之后的代码被认为不可达。

还有一处常见混淆：`noImplicitAny` 报的是**隐式** any（比如函数参数没标注类型且无法推断），跟显式写 `any` 无关。团队规约里应该禁的是显式 any，因为显式 any 是主动放弃检查。

**面试官追问**
- 为什么 `any` 会让泛型推导结果整体变成 any，而 `unknown` 不会？试着用 `const x = json as unknown` 举例说明。
  - 要点：`any` 双向传染，一旦进入泛型推导就把结果整体变成 any，检查彻底关闭；`unknown` 只能单向赋给别的类型，作为 `json as unknown` 后仍必须先收窄才能用，检查还在。
- never 和 void、undefined 的区别分别是什么？为什么穷尽性检查要用 never 而不是 void？
  - 要点：`never` 是空集，没有任何值属于它；`void` 表示返回值不被关心，`undefined` 是一个具体值。穷尽检查要用 never，因为联合被穷尽后剩下的分支恰好是 never，能触发 `assertNever` 的编译报错。
- `unknown` 收窄成具体类型时，除了 typeof 和 instanceof 还有哪些手段？各自的适用场景？
  - 要点：还有自定义类型谓词 `x is T`（适合类实例）、`asserts x is T` 断言签名（适合入口校验）、以及判别联合的 switch 与 `in` 收窄（适合形状互斥的对象），还能靠可选链与 `??` 做兜底。

---

### Q02-007. 判别联合是什么？为什么把判别字段改成可选就会让收窄失效？

**考察点**：判别联合、switch 收窄、in 收窄、类型守卫、穷尽性检查、asserts

**参考答案**

判别联合（discriminated union）是把一组"同构但互斥"的对象类型，用一个字面量类型的公共字段标记区分开来，然后让类型系统依据这个字段的取值收窄出具体分支。它是前端处理异步状态、多态数据、服务端返回的联合载荷的标准建模方式。

```ts
type Result<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error };

function render<T>(r: Result<T>): string {
  switch (r.status) {
    case 'loading':
      return 'loading...';
    case 'success':
      return r.data.toString();  // 此分支内 r 是 success 分支
    case 'error':
      return r.error.message;    // 此分支内 r 是 error 分支
  }
}
```

其工作原理是：switch 的 case 里，编译器拿 `r.status` 与每个字面量做比较，凡是与当前 case 字面量类型不相容的分支都被排除，剩余分支的类型就是当前 case 里 r 的类型。所以 `r.data` 在 success 分支里可见，在 error 分支里则访问不到——不是靠注释或断言，而是靠类型本身。

判别字段必须满足几个条件才能成立：**类型是字面量或字面量联合**，各分支的取值互不重叠，而且该字段必须是必填的。把 `status` 改成可选（`status?: 'loading'`）就会出问题：可选属性的实际类型包含 undefined，而 undefined 不属于任何具体 case，于是收窄时无法排除其他分支——`r.data` 在所有分支里都报错，因为 r 可能整个是 undefined 的形态。这是判别联合最常见的翻车点，修复方式是把判别字段改成必填，再用可选字段表达"还没有进入任何状态"，比如 `{ status: 'idle' }` 单独作为一支。

除了 switch，还有两种收窄方式。**in 操作符**适合对象形状不一致的联合：

```ts
type Shape =
  | { kind: 'circle'; radius: number }
  | { kind: 'square'; side: number };

function area(s: Shape): number {
  if ('radius' in s) return Math.PI * s.radius ** 2;
  return s.side ** 2;
}
```

注意这里 `kind` 不必要求唯一，`in` 依据的是"哪个分支声明了这个属性"。较新的 TypeScript 对未在任何分支声明的属性也能收窄（收窄为 `Record<该键, unknown>`），但显式声明判别字段永远更清晰。

**自定义类型守卫**适合类实例这类没有公共字面量字段的场景：

```ts
interface Bird { fly(): void }
interface Fish { swim(): void }

function isBird(x: Bird | Fish): x is Bird {
  return 'fly' in x;
}
```

类型谓词 `x is Bird` 告诉编译器"为真时 x 一定是 Bird"，从而在分支里开启收窄。断言签名 `asserts x is Bird` 更进一步：调用后如果为假就抛错，为真则后续代码里 x 被收窄，特别适合在函数入口做一次校验。

工程上还有两个推论。第一，判别联合天然支持穷尽性检查（Q02-006 的 assertNever），这让"新增一个状态但忘了处理"在编译期暴露。第二，服务端返回的数据如果用判别联合建模，前端的 switch 分支就完整对应了后端可能返回的所有形态，比"到处 if (data.error)"更可靠。

**面试官追问**
- 判别字段改成可选后，具体是哪一步让收窄失效了？给出编译器视角的解释。
  - 要点：可选属性的实际类型包含 `undefined`，而 `undefined` 不属于任何具体 case，编译器无法排除任何分支，switch 里 `r` 只能保持联合类型，`r.data` 在所有分支都报错。
- 联合类型的成员结构完全相同、只有字段名不同时，能用判别联合吗？替代方案是什么？
  - 要点：不能，判别字段要求各分支的字面量取值互不重叠。替代方案是用 `in` 收窄——它依据"哪个分支声明了这个属性"来区分，适合字段名不同但形状互斥的联合。
- 类型守卫函数 `isBird` 的实现里为什么要写 `'fly' in x`？写成 `(x as Bird).fly !== undefined` 有什么问题？
  - 要点：`in` 检查的是属性是否存在，不需要先断言类型，也就不会因为断言把本不存在的成员读成 undefined 而误判。`as Bird` 只是压掉检查，运行时若 Bird 没有 `fly` 属性，判定结果就不可靠。

---

### Q02-008. satisfies 解决了什么问题？它和类型注解、as 断言到底差在哪？

**考察点**：satisfies 运算符、类型注解、as 断言、多余属性检查、精确类型保留

**参考答案**

satisfies 解决的是一个很具体的痛点：**既想要一个宽的、面向使用者的类型，又要让编译器校验字面量确实满足这个类型**。类型注解和 as 断言都做不到这一点。

三者对字面量的处理各不相同：

```ts
type Config = {
  endpoint: string;
  retries: number;
};

const literal = {
  endpoint: '/api',
  retries: 3,
};

// 1) 类型注解：变量类型被拓宽成 Config，额外属性被报错
const a: Config = {
  endpoint: '/api',
  retries: 3,
  timeout: 5000, // Error: Object literal may only specify known properties
};

// 2) as 断言：双向压制检查，timeout 静默通过
const b = {
  endpoint: '/api',
  retries: 3,
  timeout: 5000,
} as Config;

// 3) satisfies：校验通过（多余属性仍然会报错），但类型保留字面量精度
const c = {
  endpoint: '/api',
  retries: 3,
} satisfies Config;

c.retries; // number，而不是 3
c.endpoint; // string，而不是 '/api'
```

注解的问题是它**拓宽**了类型：写 `const a: Config = {...}` 之后，a 的类型就是 Config，retries 是 number 而不是 3；而且注解会触发多余属性检查，写一个业务上需要的额外字段就直接报错。

as 断言的问题是它**完全压制**检查：写错了类型也照过，timeout 这种多余属性静默通过，等于把编译器的保护关掉了。

satisfies 是这两者之间的第三种语义：**左侧保留表达式推断出来的精确类型，右侧只做一次"这个值满足目标类型"的校验**。所以 c 的 retries 仍然是 number 而不是 3，同时任何不满足 Config 的地方都会报错。关键细节是 satisfies **依然会做多余属性检查**——`{ endpoint: '/api', retries: 3, timeout: 5000 } satisfies Config` 会报"Object literal may only specify known properties"。如果确实需要多余字段，办法是把它们在 Config 里声明为可选，或者显式声明扩展类型。

satisfies 最典型的用途是配置文件、路由表、主题定义、schema 定义这类"既想限制形状、又想让取值保持字面量精度"的对象：

```ts
const routes = {
  home: '/',
  user: '/users/:id',
} satisfies Record<string, `/${string}`>;

type RouteKey = keyof typeof routes; // 'home' | 'user'
```

这里如果用注解 `const routes: Record<string, string>`，就丢掉了每个键的具体路径，`keyof typeof routes` 退化成 string，键名级别的类型安全随之消失。

satisfies 也有它的边界。一，它只能用在表达式位置，不能替代类型注解声明变量类型；二，它不做类型拓宽，所以当你确实想要"这个变量就是宽类型 Config"时，注解才是对的工具；三，它对联合类型目标的行为有时反直觉——当目标是一个联合时，satisfies 检查的是"至少满足其中一支"，并且结果类型是原始的推断类型，不会被收窄到某一支。

实践中一个常见组合是 `as const satisfies Schema`：先拿字面量精度与只读性，再用 schema 校验形状。但顺序不能颠倒——`satisfies ... as const` 语法上不成立，因为 as const 要求操作数是字面量表达式。

**面试官追问**
- satisfies 会报"多余属性"错误吗？为什么它和类型注解在这点上一致？
  - 要点：会报。`satisfies` 的右侧仍是目标对象类型，对字面量做的多余属性检查与类型注解一致；差别在左侧，它不拓宽字面量推断出来的类型，保留精确取值。
- 在配置对象上写 `as const satisfies Schema` 相比直接 `: Schema` 具体多了什么能力？
  - 要点：多了两层能力：`as const` 保留字面量精度与深层只读，`satisfies` 做形状校验又不拓宽类型。结果是键名与取值都保持具体字面量，`keyof typeof obj` 还能得到精确的键联合。
- satisfies 遇到目标是联合类型时，检查逻辑是什么？结果类型会收窄吗？
  - 要点：它检查的是"至少满足联合中的其中一支"，不要求唯一匹配；结果类型是原始的推断类型，不会被收窄到某一支，这一点与类型注解不同。

---

### Q02-009. as const 到底做了什么？它和 const 声明、和 const 泛型参数有什么区别？

**考察点**：as const 的深层只读、const 声明的字面量拓宽、const 泛型参数、as const 的作用对象限制

**参考答案**

as const 做的是"把表达式置于 const 上下文"：所有字面量都保留最窄的类型（字符串保持字面量而不是 string，数字保持 3 而不是 number，布尔同理），对象与数组的所有属性都变成 readonly，数组变成只读元组。它是**深层**的，这一点常被误解——不是只有顶层属性变 readonly。

```ts
const config = {
  endpoint: '/api',
  retries: 3,
  nested: { debug: true },
  list: ['a', 'b'],
} as const;

config.endpoint;  // '/api'
config.retries;   // 3
config.nested.debug; // true —— 深层也是字面量
config.list;      // readonly ['a', 'b'] —— 只读元组
config.list[0];   // 'a'
```

对比 const 声明：`const x = '/api'` 会把类型拓宽成 string，因为变量可以被重新赋值（即使写成 const，TS 仍按"可重新赋值的变量的值"来推断，除非用 as const 明确要求不拓宽）。所以 `const` 关键字控制的是"绑定不可变"，`as const` 控制的是"类型不可拓宽"，两件事互相独立。

第三种是 const 泛型参数——把类型参数声明为 const 泛型，函数在接收实参时会以 const 上下文去推导，从而保留字面量：

```ts
function identity<const T>(x: T): T {
  return x;
}

const r = identity('/api');   // '/api' 而不是 string
const t = identity({ a: 1 });  // { readonly a: 1 }
```

这解决了普通泛型"字面量被拓宽"的老问题，而且不需要调用方写 as const，是现代 TS 库（比如那些提供"字面量感知"的构建工具 API）常用的手法。

必须讲清的边界是 **as const 只能作用于字面量表达式**：枚举成员、字符串/数字/布尔字面量、数组字面量、对象字面量。所以 `obj.foo as const` 是编译错误——obj.foo 是属性访问，不是字面量表达式。同样 `(a + b) as const` 也非法。想保留某个属性值的字面量精度，正确做法是把这个值放进字面量上下文（传进 const 泛型参数函数、或用 as const 包住整个对象字面量），而不是给属性访问加断言。

还有一个容易踩的点：as const 产生的 readonly 是**类型层面的**，不是运行时冻结。要真正冻结对象需要 `Object.freeze`，两者的作用完全不同，别混为一谈。此外，as const 得到的只读元组在传给期望可变数组的 API（比如 `Array.prototype.push`）时会报错，这是好事——它恰好暴露了"这个数组我以为是可变的"这种误解。

工程上的定位是：as const 适合用在常量表、配置、状态机定义、路径表这些"值永远不变且希望类型精确"的地方；不适合大面积撒在业务数据对象上，因为深层只读会一路传染到下游 API，制造大量 readonly 摩擦。

**面试官追问**
- 为什么 `obj.foo as const` 会报错？在这个场景下想要字面量精度应该怎么写？
  - 要点：`as const` 只能作用于字面量表达式，`obj.foo` 是属性访问不是字面量，所以非法。想保留字面量精度，就把值放进字面量上下文：传进 const 泛型参数函数，或用 `as const` 包住整个对象字面量。
- as const 产生的只读是运行时行为还是类型行为？和 Object.freeze 的区别是什么？
  - 要点：纯类型行为，编译后没有任何运行时冻结，值依然可改。`Object.freeze` 是运行时真冻结，但只冻结一层；两者作用完全不同，别混为一谈。
- const 泛型参数和 `as const` 都能保留字面量，在什么场景下该选哪个？
  - 要点：`as const` 适合你自己写死的常量表、配置与状态机定义；const 泛型参数适合库函数接收调用方实参并保留字面量，调用方不用写 `as const`，也便于透传类型。

---

### Q02-010. 装饰器在 TypeScript 里有两套写法吗？metadata 是靠什么实现的？

**考察点**：标准装饰器与 legacy 装饰器、experimentalDecorators、emitDecoratorMetadata、reflect-metadata、装饰器上下文

**参考答案**

TypeScript 里确实存在两套装饰器语义，它们签名不同、启用方式不同、能不能配合 metadata 也不同。面试里能把这三者讲清楚，基本就过了这题。

**标准装饰器**（TC39 规范的一部分）签名是"接收原值 + 接收一个上下文对象"：

```ts
class Greeter {
  @logged
  greet(name: string): string {
    return `hi ${name}`;
  }
}

function logged(
  original: (name: string) => string,
  context: ClassMethodDecoratorContext,
) {
  return function (this: Greeter, name: string) {
    console.log('call', context.name);
    return original.call(this, name);
  };
}
```

上下文对象提供了 `kind`（method / getter / setter / field / class / accessor）、`name`、`static`、`private`、`addInitializer`（字段装饰器用它在实例化阶段执行逻辑）等信息。标准装饰器的关键特点有两个：一是返回值直接替换原成员，装饰器本身不需要依赖 reflect-metadata；二是**标准装饰器不支持 metadata**——design:paramtypes 那一套是 legacy 时代的产物，规范侧并没有对应的 metadata 提案落地。

**legacy 装饰器**（通过 tsconfig 的 `experimentalDecorators` 开启）签名是"target + 属性名 + 描述符"：

```ts
function Injectable(): ClassDecorator {
  return function (target: Function) {
    // 旧写法里可以在 target 上挂 metadata
  };
}
```

而 **metadata** 依赖另外两个开关：`emitDecoratorMetadata` 让编译器在装饰器调用点额外发射类型信息（最常见的是 `design:paramtypes`，即构造函数参数的类型数组），以及运行时引入 reflect-metadata 提供的 `Reflect.getMetadata` / `Reflect.defineMetadata`。这两者必须配齐才能工作：emitDecoratorMetadata 只发射类型信息，不提供读取 API；reflect-metadata 只提供 API，不发射数据。

工程影响很直接：Angular 的依赖注入、各类 ORM 的实体映射、基于装饰器的路由与校验库，几乎都建立在 legacy 装饰器加 metadata 之上，因为它们需要在运行时读取参数类型列表——而标准装饰器的上下文里根本没有这个信息。所以只要项目依赖这类生态，就必须保持 legacy 模式；反之，纯业务里做日志、埋点、性能计时这类横切逻辑，新写的独立代码更倾向用标准装饰器，因为签名更干净、不需要 polyfill。

必须点明的几个坑：

第一，emitDecoratorMetadata 只对**显式标注了装饰器**的声明生效，而且只发射它能静态确定的那几种信息（design:type 是类的名字字符串，design:paramtypes 是参数类型数组，design:returntype 是返回类型）。对没有装饰器的类不会有任何发射。

第二，legacy 装饰器在成员上不生效，必须落在类上、方法上、属性上；写在属性上时第三个参数描述符是 undefined。

第三，两套语义混用会有隐蔽问题：同一个文件里如果一部分代码依赖 legacy 的 target 形态（例如用 target.constructor 拿类），换成标准装饰器上下文后这段逻辑会静默失效，因为两者的第一个参数含义完全不同。

第四，装饰器与 class 字段初始化顺序相关：legacy 装饰器先于实例字段初始化执行，标准装饰器里字段的初始化时机由 addInitializer 控制，这会影响"装饰器里读实例字段"是否拿到值。

**面试官追问**
- 为什么 emitDecoratorMetadata 和 reflect-metadata 必须成对出现？只开一个会发生什么？
  - 要点：一个负责发射类型信息，一个提供读取 API，缺一不可。只开 emitDecoratorMetadata 没有任何 API 能读到 `design:paramtypes`；只引入 reflect-metadata 则没有数据可读，两个开关必须同时开启。
- 标准装饰器为什么拿不到 design:paramtypes？它有没有等价的信息来源？
  - 要点：metadata 是 legacy 时代的产物，规范侧没有对应的 metadata 提案落地，标准装饰器的上下文里根本不含参数类型信息。标准装饰器靠上下文里的 `kind`、`name`、`static`、`addInitializer` 等元信息，不提供等价来源。
- 在一个用 legacy 装饰器的老项目里新增标准装饰器代码，会在什么情况下出问题？
  - 要点：两套语义混用时第一个参数含义完全不同，依赖 `target` 形态的 legacy 逻辑（比如用 `target.constructor` 拿类）换成标准上下文后会静默失效；另外 legacy 在成员上不生效，写在属性上时描述符是 undefined。

---

### Q02-011. strict 家族到底包含哪些选项？工程上应该用哪些组合？

**考察点**：strict 子选项、noImplicitThis、strictPropertyInitialization、noUncheckedIndexedAccess、exactOptionalPropertyTypes、skipLibCheck

**参考答案**

strict 不是一个单独的检查，而是一组开关的总开关。打开 strict，等价于同时打开这些：noImplicitAny、strictNullChecks、strictFunctionTypes、strictBindCallApply、strictPropertyInitialization、noImplicitThis、alwaysStrict、useUnknownInCatchVariables。其中 strictNullChecks 是基石——它没开，null 和 undefined 会被从所有类型里抹掉，整个类型系统的价值会塌掉一大半。strictFunctionTypes 与 strictPropertyInitialization 也各自有独立的工程影响，前者见 Q02-005，后者是最常在第一天就卡住新人的一个。

`strictPropertyInitialization` 要求类属性在构造阶段被确定赋值，否则报"属性 'x' 没有确定初始化"。三个常见解法：一是构造函数里赋值，编译器能识别；二是声明时加确定赋值断言 `x!: number`，表示"我保证会在别处初始化"；三是给默认值 `x = 0`，但这会把类型从 `number` 变成 `number`（有默认值时类型仍是 number，但运行时确实有值），这是最干净的做法。需要留意的是：构造函数里通过参数属性（`constructor(private x: number)`）赋值是能被识别的，但在构造函数里调用某个函数来赋值则**不**能被识别——因为编译器无法分析函数副作用。这时用确定赋值断言加注释说明是合理的。

`noImplicitThis` 处理的是在函数里使用 this 却无法确定 this 指向的情况，比如没有 this 参数的普通函数被当作回调传递。它会强制你显式声明 `this: void`（表示不需要 this）或 `this: SomeType`。这个选项经常揭示了真实的作用域问题，而不只是类型问题。

`useUnknownInCatchVariables` 让 catch 块里的变量类型是 unknown 而不是 any，必须收窄才能使用。对应地，从 catch 里拿错误信息要做 instanceof Error 或自己写守卫。

strict 之外，有三个开关同样值得进基线配置：

`noUncheckedIndexedAccess` 让数组下标和索引访问的结果带上 undefined：`arr[0]` 的类型是 `T | undefined`。这解决了"越界访问返回 undefined 却被当成有值"的经典 bug，代价是所有下标访问都要处理 undefined。

`exactOptionalPropertyTypes` 区分"属性不存在"和"属性存在但值是 undefined"。开启前 `{ a?: string }` 允许显式赋值 `a: undefined`，开启后不允许。这消除了"可选字段传出 undefined 与字段缺失不等价"的一类序列化问题。

`skipLibCheck` 跳过对 .d.ts 声明文件的检查。它会隐藏第三方库自身的类型错误，但能避免大量与业务无关的类型报错拖慢构建，绝大多数应用项目都开。

一份常见基线：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "noImplicitReturns": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true
  }
}
```

其中 `isolatedModules` 要求每个文件都能被单独转译（约束 `export type` 必须用 type 关键字、不能用 `const enum` 之外的形式），这是给打包器和转译器用的约束；`verbatimModuleSyntax` 让 import 语句按写法保留，消除"类型导入被 elide 掉"带来的运行时分歧。

要提醒的是，这些开关是**逐步引入**的，不是开关一次到位。一次性全开会让老项目爆出海量错误，合理路径是先开 strictNullChecks（收益最大），再开 noUncheckedIndexedAccess、exactOptionalPropertyTypes，最后收 noImplicitReturns 之类的风格类开关。

**面试官追问**
- strictNullChecks 关掉之后，strict 家族里还有哪几项失去了意义？为什么它是基石？
  - 要点：`strictNullChecks` 一关，null 和 undefined 会被从所有类型里抹掉，`strictFunctionTypes` 的严格逆变、`noImplicitThis` 的 this 推断、`useUnknownInCatchVariables` 就没有意义了，因为可选性检查本身已经失效。
- strictPropertyInitialization 报错时，构造函数里调用一个初始化函数能通过检查吗？为什么？
  - 要点：不能通过。编译器只能识别它能直接看见的赋值，无法分析函数副作用，所以把初始化挪进函数里会被当成"没赋值"。要么在构造函数里直接赋值，要么用确定赋值断言 `x!` 并注释说明。
- noUncheckedIndexedAccess 会带来大量报错，在什么情况下它带来的噪音大于收益？
  - 要点：当索引访问本来就稀疏或不可靠、代码又大量依赖"取不到就是 undefined"的旧假设时，收益有限而报错成堆；尤其是数组下标被当作有值直接使用的热路径，改造成本会超过它挡住的 bug。

---

### Q02-012. 你怎么判断一次类型体操已经是过度设计了？有哪些反面判据？

**考察点**：类型体操的过度设计信号、可读性成本、编译期成本、报错信息质量、团队可维护性

**参考答案**

判断标准不是"类型体操复杂不复杂"，而是"这次复杂化换来的类型安全，是否值得它带来的维护与编译代价"。下面是几条实操判据，命中任意两条以上，就该停下来重新设计。

**判据一：类型本身不可读。** 一个成熟的类型定义，读起来应该像一句英文句子加上类型标注。如果一个类型要展开七八层才能看懂，或者必须打开类型定义面板逐层跳转才知道它最终是什么，那它已经越界了。可读性不是审美问题——它直接决定了下一个人 review 这段代码时能不能发现逻辑错误。

**判据二：编译代价已经能被感知。** 类型体操的成本不在运行时，而在编译期。递归条件类型、深层映射类型、大联合上的分发都会成倍放大类型实例化数量。当你发现改一行类型定义能让整个项目的 tsc 慢上十几秒，或者 CI 里类型检查成为流水线里最慢的一步，这条成本就已经付过了（Q02-018 给出测量方法）。

**判据三：错误信息变得无法阅读。** 过度设计最典型的症状是：类型报错时你看到的是 `Type 'X' is not assignable to type 'Y'`，而 Y 是一个几百字符的展开类型，编辑器里的提示完全看不出哪里不匹配。这时类型系统事实上已经失效了——它能挡住错误，但挡不住之后你看不懂它挡了什么。

**判据四：收益是假想的。** 典型例子是给一个只有三四个固定字段的后台表单写一套 200 行的 DeepPartial / DeepReadonly / DeepRequired 递归工具类型。字段列表是写死的、不会动态变化、也没有第三方消费方，那么这套类型并没有防住任何真实存在的错误——它防住的只有"未来某天有人给这个表单加一个嵌套对象"这种假设性场景。这属于为假想需求付费。

**判据五：只有一个作者能维护。** 高级前端和资深前端在这里的分水岭之一：能写出复杂类型不等于能对复杂类型负责。如果一个类型需要口头向同事解释才能维护，它迟早会被人用 `as any` 绕过去，届时前面的投入全部作废。

**判据六：业务需求其实不需要那么精确的类型。** 常见的真实需求是"这个字段要么是字符串要么是空"，用 `string | null` 就够了；写成 ``${string} | null`` 并不会带来任何额外保证，反而让调用方更难受。

判据之外，还有几个实践上的止损手段。一是**类型复杂度预算**：给单个类型定义设行数上限（比如 30 行），超过就要求在注释里说明为什么必须这么复杂。二是**把类型定义集中在 `types/` 目录并与业务代码隔离**，这样类型体操的复杂度不会渗透进每个业务文件。三是**先写运行时实现，再补类型**：如果一个类型需要运行时值才能确定，先用普通类型写清楚意图，别一上来就堆递归。

最后一条判断原则：**类型的价值来自它拦住真实发生的错误**。如果你能说出这个类型曾经（或将要）拦住哪一类具体 bug，它大概率是值得的；如果你说不出具体的 bug 场景，它大概率是在为优雅买单。

**面试官追问**
- "类型体操是过度设计"这个判断，你有没有一个可以量化的指标？比如行数上限或者编译耗时阈值？
  - 要点：可以有。实践上是设复杂度预算：单个类型定义超过约 30 行就要求注释说明为什么必须这么复杂，并用 `tsc --diagnostics` 的 Instantiation time 设阈值，类型检查变慢就回头砍。
- 类型体操导致的报错信息不可读，有没有工程手段能缓解？
  - 要点：有。给复杂类型包一层人话接口，对外只暴露简单的类型别名；报错时用临时显式标注把错误固定在调用点；实在复杂就先用显式手写类型替换中间类型，让报错指向具体成员。
- 一个团队里只有一个人会写复杂类型时，应该怎么组织代码来降低风险？
  - 要点：把类型定义集中到独立目录隔离，业务代码只 import 结果类型、不接触推导过程；再配类型测试（`expectTypeOf` 或故意写错的断言）让第二个人也能验证推导是否符合预期。

---

### Q02-013. 什么场景下类型体操是值得投入的？它的边界和代价应该怎么评估？

**考察点**：类型体操的适用场景、类型安全的 API 边界、DSL 与库类型、渐进式引入策略、类型复杂度隔离

**参考答案**

与上一题讲"什么时候别写"相对，这一题讲"什么时候值得写"，以及值得写的时候怎么控制代价。类型体操真正划算的场景有一个共同特征：**它把一类错误从"运行时暴露"提前到了"编译期暴露"，并且这类错误的爆发频率足够高**。

第一类是**面向外部消费者的库和 SDK**。库作者无法控制调用方写了什么代码，只能在类型层把边界收紧。一条典型的链路是"配置对象 → 泛型 → 推导出的实例类型"，调用方写 `const client = createClient({ endpoint: '...' })` 之后，`client.get` 的参数类型和返回值类型全部由配置推导出来。这类场景里，类型体操是产品功能而不是炫技——它直接替代了大量运行时文档。

第二类是**强约定的 DSL 与状态机**。比如表单字段定义、路由表、状态机的事件与状态映射、表格列配置。这些场景的共同点是"字符串之间的映射关系很多，且映射错了必然出错"。模板字面量类型、映射类型、条件类型在这里把约定编码进编译器，是最划算的用法（Q02-002、Q02-003 的 PathValue 就是这个形状）。

第三类是**跨层数据流转的建模**。后端接口返回的类型、前端缓存里的类型、组件 props 的类型如果分散在多处手写，漂移是必然的。用判别联合加映射类型从单一来源派生，可以消除这类漂移。

第四类是**编辑器体验本身就是产品要求**的场景。组件库的 props 类型如果写得精确，IDE 的补全、自动导入提示、跳转定义都会直接变好。这种收益是用户可感知的。

反过来，不值得投入的场景特征也很清楚：需求本身很稳定、类型精度的收益已经被简单类型覆盖、团队没有专门的人维护类型层、或者这个类型不进入任何公共边界。

代价必须被诚实评估，至少包含四项：**可读性成本**（读懂并修改需要额外时间）、**编译期成本**（类型实例化数量上升，可能拖慢全量检查）、**报错可读性成本**（类型出错时的提示可能难以定位）、**人才成本**（需要一个能持续维护的人）。判断一个类型体操是否值得，标准是"这些成本之和 < 它长期拦截的 bug 的排查成本之和"。

控制代价的实践有四条。第一，**复杂度隔离**：把复杂的类型定义放进独立的 `types/` 或 `types/utils/` 目录，业务代码只 import 结果类型，不接触推导过程。理想状态是业务开发者完全不需要理解推导链。第二，**渐进引入**：先写朴素类型保证可用，再用 `satisfies` 之类手段逐步加严，而不是一次性写出完美类型。第三，**优先用内置工具类型**：`Pick`、`Omit`、`Partial`、`Record`、`ReturnType`、`Parameters` 能解决大部分需求，自研之前先确认内置的做不到。第四，**给复杂类型写测试**：把类型当作代码对待，用 `expectTypeOf` 这类工具或"故意写错的断言"来验证推导结果确实符合预期。类型定义一旦被当作生产代码维护，它就有资格被测试。

最后一个提醒：类型层的复杂度最终会外溢到调用方的报错信息里。所以一个真正成熟的设计，会在复杂类型之上再包一层"人话"接口——复杂推导留在内部，对外暴露的是简单的、语义清晰的类型签名。

**面试官追问**
- 你怎么为"类型体操值得"这件事定一个可验证的标准？拿一个具体项目举例说明。
  - 要点：标准是"这类错误的爆发频率足够高，且类型能提前拦住"。比如对外的 SDK 让调用方从配置推导实例类型，配上类型测试，就能把配置写错这类高频错误挡在编译期，值得写。
- 把复杂类型隔离在独立目录，能解决哪些问题、不能解决哪些问题？
  - 要点：能解决类型实例化重复与复杂度外溢，让业务代码只面对结果类型；不能解决报错信息本身的不可读，也不能消除类型本身的编译期成本，更挡不住公共 API 边界上的类型错误。
- 如果一个库的推导链有五层深，但对外只暴露一个类型别名，这个设计对报错体验有多大改善？
  - 要点：改善明显。报错时展开的是内部五层推导链，不读懂它就不知道错在哪；对外只暴露一个别名后，调用方看到的是稳定的签名，报错更贴近自己传入的实参。

---

### Q02-014. 怎么为没有类型的 JavaScript 库写一份 .d.ts？写声明文件有哪些坑？

**考察点**：.d.ts 声明语法、declare module、declare global、export = 与 export default、类型声明合并、类型产物与源码

**参考答案**

写 .d.ts 的前提是先判断值不值得写。现代顺序是：优先让上游提供类型，或者直接把库的 JS 源码纳入 TS 项目用 allowJs 加 checkJs 兜底，只有当库是外部依赖、没有源码控制权、或需要发布给别人用时，才手写声明文件。手写声明最容易出的问题是"声明比实现松"，它给了使用者一种类型安全的错觉，实际运行时行为却不一样。

声明文件的基本语法是"只写形状，不写实现"：

```ts
export declare function formatDate(date: Date, pattern?: string): string;
export declare class HttpClient {
  constructor(baseUrl: string, options?: { timeout?: number });
  get<T>(path: string): Promise<T>;
  readonly status: number;
}
export declare const VERSION: string;
export interface HttpClientOptions {
  timeout?: number;
  headers?: Record<string, string>;
}
```

关键点：**函数没有函数体，变量没有初始值，类没有方法实现**，只有类型层面需要的东西。导出形式上，`export declare` 是 ESM 风格；如果被声明的库是 CommonJS 且使用 `module.exports = X`，声明文件应写成 `export = X`，并且不能再同时出现 `export default`——这两者互斥，混用会直接报错。`export = X` 在消费端需要 `import X = require('lib')` 或配合 esModuleInterop 用默认导入。

给一个没有类型的全局库做增强，用 `declare module 'lib-name'` 块：

```ts
declare module 'legacy-chart' {
  export interface ChartOptions {
    width: number;
    height: number;
  }
  export default function createChart(el: HTMLElement, options: ChartOptions): { destroy(): void };
}
```

这个文件本身若是某个模块文件的一部分，`declare module` 是"模块增强"；如果放在没有顶层 import/export 的全局脚本式 .d.ts 里，它表示"声明一个不存在的模块"，是给缺失的类型做补充的标准做法。

扩展全局作用域（比如给 window 加属性）要用 `declare global`，且这个文件必须是一个模块（有顶层 import 或 export），否则 declare global 不合法：

```ts
export {};

declare global {
  interface Window {
    __APP_VERSION__: string;
  }
}
```

接口与命名空间可以合并，这是给同一个库分多次补类型的标准手法：

```ts
declare module 'legacy-chart' {
  interface Chart { focus(): void }
}
declare module 'legacy-chart' {
  interface Chart { zoom(level: number): void }
}
```

真正的坑有这些。第一，**声明不会做运行时校验**——声明写错了，TypeScript 不会报错，错误只会在运行时爆出来，所以手写声明必须对照真实的运行时行为，甚至配合 `satisfies` 与真实值做一次交叉验证。第二，**默认导入与命名导入的互操作**是报错重灾区：第三方库是 `module.exports = fn` 还是 `module.exports.default = fn` 决定了你在 esModuleInterop 下该用哪种导入写法，声明文件必须和实际导出一致，否则要么类型对不上，要么运行时拿到 undefined。第三，**声明里的可选性和默认值**要跟实现一致，实现有默认值而声明成必填会让调用方多写一堆参数。第四，**声明合并会悄悄扩大类型**：多次给同一个库补声明，最后没人说得清这个类型到底由哪些部分组成。

最后是现代工程里更推荐的做法：**用源码代替手写声明**。monorepo 里共享类型，直接把类型放在独立的 `types` 包里用源码发布；需要给第三方库补类型时，优先在项目内建一个 `types/vendor/` 目录统一放补丁，而不是散落各处。真正需要发布 .d.ts 的场景（比如自研组件库对外发布），应该开 `declaration: true` 让编译器自动生成，而不是手写——手写的声明一定会和实现漂移，自动生成的声明则不会。

**面试官追问**
- `export = X` 和 `export default X` 在什么情况下必须二选一？写错会报什么错？
  - 要点：二者互斥，同一个声明文件里不能同时出现。第三方库是 `module.exports = X` 就写 `export = X`，是 `module.exports.default = X` 才用 `export default`；混用时编译器会直接报错，消费端也要用对应的导入写法。
- 为什么 `declare global` 要求文件本身是模块？不加 `export {}` 会怎样？
  - 要点：`declare global` 只能扩展模块文件里的全局作用域，所以文件必须有顶层 import/export 才被识别为模块。不加 `export {}` 时它就是全局脚本，`declare global` 不合法，编译器直接报错。
- 手写 .d.ts 和用 declaration 自动生成，各自的适用场景和主要风险是什么？
  - 要点：自动生成适合自研组件库对外发布，声明与实现不会漂移；手写适合给没有源码控制权的第三方库补类型。风险是手写声明不做运行时校验，声明比实现松会给出虚假的安全感。

---

### Q02-015. moduleResolution 的 node16、nodenext、bundler 有什么区别？迁移时为什么一堆代码突然报错？

**考察点**：模块解析模式、ESM 强制扩展名、package.json exports、type module、bundler 模式的放宽、迁移路径

**参考答案**

模块解析模式决定了编译器按什么规则去找模块、去哪个文件、把导入当成什么语义。node16、nodenext、bundler 这三者都支持 package.json 的 exports 与 imports 字段，但其它行为差异很大。

**node16** 按 Node.js 16 的规则工作：模块格式由最近的 package.json 的 `type` 字段决定，`type: module` 的文件是 ESM，`type: commonjs`（或缺省）的是 CJS；ESM 文件里的相对导入必须写完整扩展名；`exports` 字段的条件匹配区分 `import` 与 `require`。**nodenext** 在此基础上继续跟踪 Node.js 的演进，行为与最新的 Node 对齐，是"未来正确"的选择。

**bundler** 面向打包器场景：允许省略相对导入的扩展名，允许使用 package.json 的 exports 字段，支持 `paths` 别名，并且不要求 package.json 声明 `type: module`。它不强制 ESM/CJS 的区分，导入类型与导入值在语法上更宽松（前提是开了 `verbatimModuleSyntax` 时要显式区分 `import type`）。

迁移时"一堆代码突然报错"通常来自三处。第一处是**ESM 下相对导入必须带扩展名**。在 CJS 项目里写 `import { a } from './utils'` 一直是合法的，切到 node16/nodenext 且文件被判定为 ESM 后，编译器会要求写 `./utils.js`——注意是 `.js` 而不是 `.ts`，因为运行时真正存在的是编译产物。这条规则在大量教程里被跳过，是迁移踩坑重灾区。

第二处是**类型导入必须显式标记**。在 ESM 语义下，`import { SomeType } from './types'` 会被当成运行时导入，实际运行时那个模块会被加载并可能报错。正确写法是 `import type { SomeType } from './types'`。开启 `verbatimModuleSyntax` 后这条从提示变成硬性要求。

第三处是**package.json 的 exports 字段裁剪了可访问路径**。一个库可能只导出 `./main` 和 `./types`，你却从 `lib/internal/helper` 深层路径导入——在 bundler 模式或 node10 下能解析，node16 之后会被拦下。修复方式是用库公开的入口，或者对确实需要深导入的包做 paths 映射。

选型上的实践建议是分层看：**要被别人安装的库**（组件库、工具库），应该用 node16 或 nodenext，因为你要保证消费方在 Node ESM 环境下能正确加载你的产物，而且 exports 字段能帮你定义清晰的入口。**纯浏览器应用**（Vite/webpack 打包），用 bundler 最省事，扩展名别名这些细节都由打包器兜住。**Node 端服务**（BFF、构建脚本），用 nodenext 跟住 Node 的演进。

还有两点容易忽略：一是 `moduleResolution: bundler` 要求 `module` 为 `esnext` 或 `preserve`，否则配置非法；二是 `paths` 别名在 node16/nodenext 下虽然能用，但它属于编译期魔法，产物里的路径不会自动改写，仍需要打包器或运行时的额外处理。库项目用别名要格外小心，因为它会破坏消费者的解析。

**面试官追问**
- ESM 下为什么相对导入要写 `.js` 而不是 `.ts`？这个约定是怎么和 Node 的运行时对齐的？
  - 要点：因为运行时真正存在的是编译产物。源码是 `.ts`，编译后变成 `.js`，Node 的 ESM 解析器只认磁盘上的真实文件，所以导入必须指向 `.js` 才能与运行时对齐。
- 把项目从 node10 切到 nodenext，你会按什么顺序处理报错？
  - 要点：先修 ESM 相对导入缺扩展名，再把类型导入改成 `import type` 显式标注，然后处理被 `exports` 裁剪掉的深层导入路径。每修完一类就重跑类型检查，避免一次改完难以定位。
- 一个库同时提供 `import` 和 `require` 两种导出时，package.json 的 exports 应该怎么写？
  - 要点：用 `exports` 的条件导出把 `import` 与 `require` 指向各自的产物，同时用 `types` 字段或条件下的 `types` 给出类型入口；还要确认两条入口指向的实例是同一份，以免出现双包风险。

---

### Q02-016. TypeScript 的类型在运行时是不存在的，怎么保证类型和运行时数据一致？Zod 和 Valibot 怎么选？

**考察点**：类型擦除、运行时校验、schema 单一来源、Zod、Valibot、边界校验、流式数据校验

**参考答案**

必须先承认一个事实：**TypeScript 的类型在编译后被完全擦除，运行时没有任何东西在验证数据**。任何 `as` 断言、`any` 污染、后端字段改名，都会让类型系统悄悄失效，而代码照常运行、照常出错。等到线上报"undefined is not a function"，你才发现在三个接口层之外还有一个后端改了字段名。

解法是把"数据的形状"从类型标注升级成**运行时可执行的 schema**，并让类型从 schema 推导出来，这样形状只有一份来源。

Zod 的典型写法：

```ts
import { z } from 'zod';

const UserSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  role: z.enum(['admin', 'member']),
  tags: z.array(z.string()).default([]),
});

type User = z.infer<typeof UserSchema>;

async function loadUser(id: number): Promise<User> {
  const res = await fetch(`/api/users/${id}`);
  const raw: unknown = await res.json();
  return UserSchema.parse(raw);
}
```

这里的关键设计有三处。第一，`res.json()` 的结果被显式标成 `unknown`，这条类型标注和运行时校验形成闭环：编译期用 unknown 表达"我还没证明它是什么"，运行期用 schema 证明它确实是什么。第二，`z.infer` 从 schema 反推出类型，类型与校验规则不可能漂移——加一个字段时只改 schema 一处，类型自动跟着变。第三，校验发生在边界：网络响应、用户输入、localStorage 读取、URL 参数解析这些"外部数据进入系统"的点，进来即验证。

Valibot 是另一个选择，API 形状类似但实现理念不同：

```ts
import * as v from 'valibot';

const UserSchema = v.object({
  id: v.number(),
  name: v.string(),
});

type User = v.InferOutput<typeof UserSchema>;
```

两者的差别主要在实现机制与体量：Zod 走的是更"运行时友好"的路线，能做更复杂的推断与错误定制；Valibot 的 schema 是纯函数式的模块设计，不依赖类实例，tree-shaking 友好，在浏览器端 bundle 体积明显更小。选型建议是：**后端或 Node 侧、以及需要复杂 transform/refine 的场景，Zod 更顺手；前端浏览器包、对 bundle 体积敏感的场景，Valibot 更合适**。如果项目已经在用某个方案，就不要同时引入两个。

除了选型，还有几个实践要点值得讲。其一，**校验位置要选在信任边界**，而不是散布在业务代码里。一个请求的 body、一次接口返回、一次缓存读取，各校验一次；校验通过后在内部系统里就当作已验证数据传递。其二，**校验失败要有统一的错误处理**，把 schema 错误转成可展示的表单错误或可观测的结构化日志，而不是让异常直接冒到用户面前。其三，**流式数据需要特殊处理**：SSE 这类增量数据在到达时往往不完整，无法对半截 JSON 做完整校验，常见做法是先用宽松的 schema 校验每个已完成的事件块，累积到一定量后再做整体校验。其四，**不要用运行时校验替代类型**——校验是给外部数据用的，内部模块之间传数据依然应该用类型表达意图，校验会带来不必要的运行时开销。

最后是边界判断：不是所有数据都需要校验。完全由你自己的纯函数产生的数据不需要校验；经过一次边界校验的内部数据不需要重复校验。给每个变量都套 schema 会让代码噪音盖过收益。

**面试官追问**
- 为什么边界上要先把数据标成 unknown，再 parse，而不是直接 `UserSchema.parse(data as User)`？
  - 要点：`as User` 只是压掉编译检查，运行时该失败还是会失败，报错还更难定位；先标 `unknown` 表示"我还没证明它是什么"，再交给 schema 校验，能拿到具体的字段级错误。
- Zod 和 Valibot 在打包体积和推断能力上的差别，会怎么影响你的选型？
  - 要点：Zod 走运行时友好的路线，能做更复杂的推断与错误定制；Valibot 是纯函数式模块设计、不依赖类实例，tree-shaking 友好、浏览器端体积更小。前端包对体积敏感选 Valibot，Node 侧或需要复杂 transform/refine 选 Zod。
- SSE 流式数据不完整时，校验应该放在什么位置？半截 JSON 怎么处理？
  - 要点：校验放在事件块的边界上，而不是整条流结束时。先用宽松的 schema 校验每个已完成的单个事件块，累积到一定量后再做整体校验；半截 JSON 等块完整再解析。

---

### Q02-017. TypeScript 6.0 和 7.0 分别会带来什么？Go 原生编译器对大型仓库意味着什么？

**考察点**：TS 6.0 的定位、TS 7.0 的 Go 原生实现、上下文敏感性、编译与语言服务性能、迁移策略

**参考答案**

先把基线说准。**TypeScript 6.0 目前处于 beta 阶段，它是基于现有 JavaScript 代码库的最后一版**，定位是 5.9 与 7.0 之间的过渡桥梁；**TypeScript 7.0 将换用 Go 重写的编译器与语言服务**，目标是原生速度与共享内存的多线程并行。6.0 已经在做的事情包括减少上下文敏感性（让类型检查对编辑位置的依赖更少，从而让增量体验更稳定）、把 `RegExp.escape` 纳入 es2025 lib、以及让 dom lib 纳入 dom.iterable 与 dom.asynciterable。

这里要注意一个容易被误读的点：6.0 是"基于 JavaScript 代码库的最后一版"，意味着**用 JS 实现的编译器不再是主线开发对象**，后续演进的主体是 Go 版本。这不是"JavaScript 实现的编译器要立刻消失"的恐慌，而是官方在给一条已经跑了十年的实现路线收尾，把新特性与新架构都放到新实现上去。

对前端团队来说，最直接的含义是**类型检查不再是流水线上的瓶颈**。当编译器和语言服务由 Go 实现、具备原生启动速度和共享内存多线程能力之后，几万行到几十万行的仓库里，`tsc --noEmit` 的全量检查与编辑时的实时反馈都会有量级上的改善。对 monorepo 尤其重要：以前一个中型 monorepo 的类型检查可能要几分钟，是 CI 里最慢的一环；Go 实现把这块的时间预算大幅压缩之后，pre-commit 钩子跑全量类型检查、CI 里做严格门禁这类做法才真正可行。语言服务侧的影响是编辑体验——大文件里的跳转定义、悬停显示推导类型、批量重命名这些操作，在多线程下可以并行处理，响应更跟手。

第二层含义是**类型工程的性价比上升**。当类型检查便宜了，把更多不变量写进类型层的边际成本下降，以前因为"太慢所以不敢写"的复杂类型可以更放心地用；反过来，"用 as any 绕过检查"的诱惑也会变小。

第三层含义是**工程配置需要为切换做准备**。Go 实现不可能与 JS 实现在每一个边缘行为上都完全一致，官方在 6.0 这个桥梁版本上做的准备性工作，就是让依赖者在升级前把配置和代码调整到位。实践上应该做的事有三条：一是保持 tsconfig 干净，少用那些依赖实现细节的行为；二是把类型检查纳入 CI，但用缓存与增量策略降低单次成本，让未来换实现时不必为速度让步；三是不要在项目里锁死"必须用某个版本的 TS 才能过"，把 TS 作为可快速替换的工具链，而不是业务代码的一部分依赖。

还有一个务实的提醒：不要把"7.0 更快"当成现在就应当重构代码的理由。生态（vue-tsc、各种 transformer、类型层面的 lint 规则、以及大量依赖 TS 内部 API 的工具）在过渡期会有适配期。合理的节奏是：等工具链跟上，等生态给出明确的迁移说明，再评估替换。在此之前，把类型定义写清楚、把类型体操收敛到少数几个文件，本身就是最好的准备。

**面试官追问**
- 6.0 被称为"基于现有 JavaScript 代码库的最后一版"，这对依赖 TS 内部 API 的工具链意味着什么？
  - 要点：意味着 JS 实现的编译器不再是主线开发对象，依赖 TS 内部 API 的工具（vue-tsc、各种 transformer、类型层 lint 规则）要准备适配新的 Go 实现，过渡期会有兼容性问题。
- Go 原生实现如果快了 10 倍，你的团队的工程实践会改哪几条？
  - 要点：可以放心把类型检查纳入 CI 做严格门禁、在 pre-commit 钩子里跑全量类型检查、把更多不变量写进类型层来降低 `as any` 的诱惑；同时仍应等生态给出明确迁移说明再替换。
- 减少上下文敏感性对编辑器体验有什么直接影响？
  - 要点：直接效果是检查结果更稳定、增量反馈更可靠，不再因为编辑位置不同而给出不同结果；编辑器里的悬停类型、跳转定义与实时报错会更跟手，也更少出现"在这行没错、在别行报错"。

---

### Q02-018. 类型检查很慢的时候怎么排查？哪些写法会显著拖慢编译？

**考察点**：类型检查性能、Instantiation 数量、递归类型、generateTrace、类型定义隔离、增量编译

**参考答案**

先给判断方法，再给优化手段。类型检查慢不是一个模糊的"感觉"，它是可以被测量的。`tsc --diagnostics` 会在输出里给出 Check time、Instantiation time、Total time 和 Memory used 四个关键指标，其中 **Instantiation time（类型实例化耗时）** 是排查类型体操问题的第一落点：如果总检查时间长而实例化耗时占比明显偏高，说明瓶颈在类型推导而不是文件解析。进一步地，`tsc --generateTrace <目录>` 会产出 trace 文件，其中包含类型层面的调用关系记录，可以定位到"哪个类型定义被实例化得最多"。

先说结论：绝大多数"类型检查慢"的项目，问题不出在业务代码，而出在**少数几个被反复实例化的类型定义**上。典型的放大器有五类。

第一类是**递归类型在大联合上的分发**。条件类型在裸类型参数上对联合分发，于是 `type Deep<T> = T extends object ? { [K in keyof T]: Deep<T[K]> } : T` 这种递归映射一旦作用在几十个成员的大联合上，实例化数量会呈乘法级增长。修复手段是先用 `[T] extends [U]` 阻止分发，或者把递归限制在必要的深度。

第二类是**模板字面量类型中的宽模式**。``on${string}``、``/${string}/${string}`` 这类模式会让编译器为大量字符串组合做分配；一旦它们出现在泛型参数上并被多次实例化，代价迅速放大。修复手段是尽量用具体的字面量联合替代宽模式。

第三类是**在热路径上重复实例化泛型**。一个被调用上万次的泛型工具类型，每次调用都是一次独立实例化。把结果缓存成具体类型别名（让推导结果被复用）通常比优化工具类型本身更有效。

第四类是**过度泛型化的公共 API**。一个接受十个泛型参数的工厂函数，在每个调用点都要展开十个参数的推导链。

第五类是**声明合并产生的超大联合**，以及第三方类型库把大量类型塞进同一个命名空间导致的交叉推导。

优化手段按投入产出排序：**第一，把重的类型隔离**。把复杂类型定义放进独立的文件甚至独立的 tsconfig 项目（配合 project references，见 Q02-019），让大部分业务代码的检查路径不经过它们。这是收益最大的一招，也是把"类型体操的复杂度"从全仓库问题降级为局部问题的手段。**第二，给复杂类型做 memo 化**——定义具体的中间别名，避免同一个工具类型在不同位置被反复推导。**第三，缩短类型链条**，减少无谓的中间别名与多层条件类型嵌套。**第四，配置层面**开启 `skipLibCheck`、使用 `incremental` 或 `tsBuildInfoFile` 做增量检查、在 CI 上缓存构建产物而不是每次从零开始。**第五，调整编辑期与 CI 的分工**：编辑期只检查受影响的项目（编辑器本身做的是按需检查），CI 上用项目引用做拓扑顺序的增量构建。

一个容易被忽略的点是**类型检查的性能问题会在重构时被放大**。一次全局重命名会瞬间实例化大量泛型，如果此时类型定义里塞满了深层条件类型，重命名可能要几十秒甚至触发编辑器卡顿。所以"类型体操收敛到少数文件"不只是可读性考量，也是重构友好性的保障。

最后提醒一个测量上的陷阱：**不要用开发机的冷启动耗时来横向比较**。要看的是同一台机器上、同一份代码、同样的增量状态下，优化前后的差值；并且把类型检查与打包、lint 分开计时，因为很多"构建慢"的抱怨其实是类型检查与打包串行叠加的结果。

**面试官追问**
- `--diagnostics` 里 Check time 和 Instantiation time 分别说明什么？哪个更能定位类型体操问题？
  - 要点：Check time 是整个类型检查耗时，Instantiation time 是类型实例化耗时。瓶颈在类型体操时后者占明显比重，所以看 Instantiation time 更能定位问题。
- 递归类型作用在大联合上为什么会乘法级放大？阻止分发有哪几种写法？
  - 要点：条件类型在裸类型参数上对联合逐成员分发，每展开一层就是一次乘法，几十个成员叠几层就爆炸。阻止分发的写法有 `[T] extends [U]` 元组包裹、把类型参数收敛成单个对象再映射、或限制递归深度。
- 你会怎么给团队立一条"类型性能"的规矩，让它在 code review 里可执行？
  - 要点：定硬指标而非口号：单个类型定义不超过约 30 行、复杂类型必须放独立目录并配类型测试、在 CI 里用 `tsc --diagnostics` 盯 Instantiation time，超阈值就阻止合并。

---

### Q02-019. vue-tsc 是什么？monorepo 里怎么做类型共享和 project references？

**考察点**：vue-tsc 与 Volar、TypeScript 项目引用、composite、增量构建、paths 与产物引用、monorepo 类型包

**参考答案**

先说 vue-tsc 解决什么问题。Vue 单文件组件里的 `<script setup lang="ts">` 是一整段模板字符串，tsc 本身无法把它当成 TypeScript 源码解析，所以**单独跑 tsc 时，SFC 里的类型错误完全不会被发现**。vue-tsc 的做法是借由 Volar 把每个 .vue 文件转换成等价的 TypeScript 源码喂给 tsc，再把报错位置映射回源文件。于是类型检查的命令从 `tsc --noEmit` 换成 `vue-tsc --noEmit`，SFC 内的类型错误才会被拦下。注意它只是把 SFC 转译后交给 tsc，检查逻辑仍然是 tsc 的，所以 `tsconfig` 里的严格度设置对 SFC 一样生效。React 项目没有这个问题，因为 JSX 是合法 TypeScript 语法，tsc 直接就能检查。

monorepo 里的类型共享有三条路线，选错了都会付出代价。

**路线一：共享一个 types 包，路径别名指向源码。** 用 `paths` 把 `@shared/*` 指到 `packages/shared/src/*`。写法最简单，但每个引用方都会把 shared 的源码拉进自己的检查范围，同一份类型在多个项目里被重复实例化——项目一多，类型检查时间线性增长，而且一旦 shared 用了复杂的条件类型，重复实例化的代价会被放大。

**路线二：共享一个 types 包，让它产出 .d.ts，引用方指向产物。** shared 开启 `declaration` 编译出类型产物，引用方通过 `paths` 或包名指向产物目录。类型只被检查一次，引用方消费的是稳定的 .d.ts。代价是引入了构建顺序依赖：shared 没构建出来，引用方就报"找不到模块"。

**路线三：project references，把构建顺序交给 TypeScript 自己管。** 这是在 monorepo 里最正统的做法：

```json
{
  "compilerOptions": {
    "composite": true,
    "declaration": true,
    "declarationMap": true,
    "rootDir": "src",
    "outDir": "dist/types"
  },
  "include": ["src/**/*.ts"],
  "references": [{ "path": "../shared" }]
}
```

在根目录用 `tsc -b` 构建，它会按引用关系做拓扑排序，自动只重建受影响的项，并把构建信息（tsbuildinfo）缓存下来以支持增量。项目引用要求被引用项目开启 `composite: true`（隐含开启 declaration），并且根项目通常也要开 `composite` 或至少能被 `tsc -b` 识别。这样一来，"共享类型只检查一次"和"无需手工维护构建顺序"两个目标同时达成。

实践上要注意的坑：其一，被引用的项目如果同时被 `paths` 指向源码又通过 references 引用，会出现类型被重复计算甚至身份不一致的问题（同一个类型来自两个路径，assignability 判断会失败）。其二，references 只处理项目间依赖，不处理 npm 依赖，构建产物仍然要在 CI 里确保先安装依赖。其三，编辑器里 project references 的表现和命令行构建有时不一致，尤其是引用方 `paths` 指向产物但产物还没生成时，编辑器会报模块找不到——解决办法是让它指向源码并接受重复检查，或者在编辑器配置里做好产物缓存。

关于"Go 原生编译器"这条线，值得留意的是：TypeScript 7.0 将换用 Go 重写的编译器与语言服务，因此也提供了以 `tsgo` 形式分发的原生实现预览。它与 project references 的增量构建理念是同向的——都指向"检查不必每次从零开始"。在评估替换时，建议先在 CI 上用真实仓库做一次对比测量：全量检查耗时、增量检查耗时、内存占用、以及最关键的一条——**报错信息的质量**。原生实现如果报错定位不如现有实现精确，那对日常开发的伤害可能大于它带来的速度收益。

**面试官追问**
- 为什么 Vue 项目必须用 vue-tsc 而不是 tsc？换成 tsc 会漏掉哪些错误？
  - 要点：SFC 的 `<script setup lang="ts">` 在 tsc 眼里只是模板字符串，不是 TypeScript 源码，所以 tsc 完全不检查 SFC 内部。vue-tsc 借 Volar 把每个 .vue 转成等价 TS 源码再交给 tsc，并把报错位置映射回源文件。
- project references 相比 `paths` 指向源码，解决了什么额外问题？引入了什么新问题？
  - 要点：解决了两点：共享类型只被检查一次，不必在每个引用方重复实例化；构建顺序由 `tsc -b` 按引用关系拓扑排序自动处理。新问题是引入了构建产物依赖，引用方必须等被引用项目先产出 .d.ts。
- 迁移到原生 Go 编译器的预览版时，你会用什么指标来判断值不值得切？
  - 要点：看四个指标：全量检查耗时、增量检查耗时、内存占用，以及最关键的报错信息质量。再用真实仓库在 CI 上做前后对比，如果报错定位不如现有实现精确，速度收益未必抵得上日常开发体验的损失。

---

### Q02-020. TypeScript 的报错信息很长很丑，怎么读、怎么调试？

**考察点**：常见错误码含义、重载不匹配的读法、报错定位方法、ts-expect-error、satisfies 提升报错质量

**参考答案**

TypeScript 报错难看是事实，但它其实是高度结构化的，学会了读法就能大幅提速。先建立几个高频错误码的直觉：

**TS2322**（类型 X 不能赋给类型 Y）是最常见的赋值错误。看它报错时，先看两边各自的类型：如果两边都是联合类型，TS 往往只显示联合中的一个成员，真正的信息是"X 的所有成员都不在 Y 里"，需要自己展开联合再看。**TS2345**（实参不能赋给形参）本质是同一个检查，只是发生在函数调用位置。**TS2339**（属性不存在）说明类型里确实没这个成员，通常是写错了名字、或者拿到的类型比预期的窄。**TS2353**（对象字面量的属性在目标类型里不存在）就是多余属性检查，指向 satisfies 和对象字面量赋值。**TS2769**（没有匹配的重载）最值得单独说：它会列出所有候选重载签名，把它们一次全列出来，看起来很吓人，但规律是——**列表里最后一个签名通常是当前最相关的那一个**，因为 TypeScript 是按候选数量从少到多依次尝试的，前面失败的尝试只是被淘汰的过程。前面的签名失败往往说明"你传的参数对不上更精确的那个重载"，这比盯着最后一行有用得多。

另一个高频陷阱是**联合类型实参的报错**。函数签名要求 `A | B`，你传了 `C`，报错会显示成"C 不能赋给 A | B"，但 TS 常常不会告诉你 C 到底该长什么样。可靠的做法是把实参先提取成带类型的中间变量，让错误信息把实参类型显式写出来。

调试方法上，有几条是真正有效的：

**第一，用 hover 看推导类型。** 把鼠标停在变量上，编辑器会显示推导出来的完整类型。这是最快的"我以为它是 X 但它是 Y"的定位手段，也是理解泛型推导结果的基本功。

**第二，用一个临时的显式标注把类型固定住。** 写 `const x: Expected = value`，编译器会在这个位置直接告诉你 value 的实际类型与 Expected 差在哪，这比在深层调用里找问题快得多。标注完再删掉。

**第三，二分定位。** 类型错误经常是"上游给错了，下游炸了"。从一个报错点往上游追，看哪个函数的返回值类型就已经不对了，而不是在报错的那一行改。改上游一次可能同时消掉十几个下游报错。

**第四，把复杂类型拆开。** 如果一个中间类型是条件类型或映射类型，先把它替换成一个显式的手写类型，让报错指向具体成员。

**第五，用 satisfies 替代 as 来提升报错质量。** `as` 会把错误藏起来，等到运行时才爆；`satisfies` 会在出错的那一刻给出精确的位置与差异说明。

**第六，`// @ts-expect-error` 是最后手段而不是常规手段。** 它的正确用法是"这里确实应该报错，且我确认过报的是我想报的那个错"——因为一旦上游修好了这个问题，这条注释本身就会变成"这条指令多余"的报错，提示你删掉它。这是它比 `@ts-ignore` 好用的地方：它不会永久掩盖问题。

还有一类特殊情况值得单独说：**报错位置落在 node_modules 的 .d.ts 里**。这通常不是库的 bug，而是你传入的类型与库的泛型约束不兼容，但错误被展开到了声明文件的深处。处理办法是让编译器给出更贴近调用点的信息——把实参显式标注成库的参数类型，或用 `Parameters<typeof fn>[0]` 取出库的形参类型来标注，把错误拉回自己的代码里。

最后是心态上的建议：类型错误不是洪水猛兽，它是编译器在告诉你"这里有 12 种可能的解释"。读报错的顺序应该是：先看错误码确定检查类别，再看两边的类型，再看中间那行"Types of property ... are incompatible"里指出的具体不兼容成员，最后才去看上下文。

**面试官追问**
- TS2769 列出的候选重载里，为什么最后一条通常最相关？前面几条失败说明了什么？
  - 要点：TypeScript 按候选数量从少到多依次尝试重载，失败的前几条只是被淘汰的过程，所以列表里最后一个通常最接近你的调用。前面的失败说明你传的实参更接近某个更精确的重载。
- 报错落在 node_modules 的 .d.ts 里时，你会怎么把它拉回自己的代码？
  - 要点：把实参显式标注成库的参数类型，或用 `Parameters<typeof fn>[0]` 取出库的形参类型来标注，让错误落在自己的调用点而不是声明文件深处；必要时先用临时显式标注固定类型。
- @ts-expect-error 和 @ts-ignore 的差别是什么？为什么前者更安全？
  - 要点：`@ts-ignore` 无条件压制该行的所有错误，问题修好后也不提醒；`@ts-expect-error` 断言这里应该报错，一旦上游修好，它会变成"这条指令多余"的报错，提示你删掉。
