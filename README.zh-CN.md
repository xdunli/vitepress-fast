<div align="center">

<img src="assets/logo.svg" width="150" alt="vitepress-fast logo">

# vitepress-fast

**让 VitePress 构建更快，页面并行生成。**

**简体中文** · <a href="./README.md">English</a>

VitePress 默认在单个 Node 进程里渲染整站。`vitepress-fast` 把页面渲染拆给多个 worker 进程，保留一份完整的搜索索引，再把结果合并成普通的 `dist/`。Markdown、主题和配置都不需要改。

[![npm](https://img.shields.io/npm/v/vitepress-fast?style=for-the-badge&color=CB3837&labelColor=000000&logo=npm&logoColor=white)](https://www.npmjs.com/package/vitepress-fast)
![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=node.js&logoColor=white&labelColor=000000)
![VitePress](https://img.shields.io/badge/VitePress-1.6-5C73E7?style=for-the-badge&logo=vite&logoColor=white&labelColor=000000)
![License](https://img.shields.io/badge/License-MIT-3DA639?style=for-the-badge&labelColor=000000)

</div>

| 参考站点 | 页面数 | 冷构建 |
| --- | ---: | ---: |
| 原生 VitePress | 1300+ | 330 s |
| **vitepress-fast**（共享 bundle，SPA 安全） | 1300+ | **~141 s** |

每次测量都从空缓存、空输出目录开始，和 CI 干净 checkout 的条件一致。

## 目录

- [为什么快](#为什么快)
- [安装](#安装)
- [CI](#ci)
- [实测数据](#实测数据)
- [版本兼容](#版本兼容)
- [用法](#用法)
- [代码高亮](#代码高亮)
- [HTML 缓存](#html-缓存)
- [转换缓存](#转换缓存)
- [分片是怎么做的](#分片是怎么做的)
- [分片数怎么定](#分片数怎么定)
- [搜索索引](#搜索索引)
- [哪些东西没变](#哪些东西没变)
- [校验构建](#校验构建)
- [常见问题](#常见问题)
- [编程式接入](#编程式接入)
- [许可证](#许可证)

## 为什么快

<img src="assets/architecture.svg" alt="原生 VitePress 所有步骤都在一个核上；vitepress-fast 把页面渲染分给四个 worker 再合并" width="880">

原生构建的时间大头在渲染页面。打包 client 和 server 很贵，但它是固定成本，只做一次；页面渲染随页面数线性增长，这才是分片要切的部分。

所以构建分成三段：

1. **准备（一次）** — 解析站点配置，确认搜索索引可用。
2. **展开** — N 个 worker 进程各自打包应用外壳，渲染自己那一份页面。
3. **合并** — 用硬链接把文件并进同一个 `dist/`，合并页面哈希，重写 metadata chunk。

合并只需要几秒，因为它搬的是目录项，不是文件内容。

## 安装

```bash
npm install -D vitepress-fast
```

在脚本里指向 CLI：

```json
{
  "scripts": {
    "docs:build": "vitepress-fast",
    "docs:build:raw": "vitepress build docs"
  }
}
```

CLI 默认在 `./docs` 找站点，并从项目里解析 `vitepress`，所以用的永远是你已经装好的版本。站点不在默认位置时加 `--root <dir>`。

> **环境要求：** Node 18+（VitePress 2 需要 Node 20+），VitePress 1.6.x 或 2.0.0-alpha，Vite 5–8。Windows、macOS、Linux 都可以。

## CI

`vitepress-fast` 可以直接替换 `vitepress build`，CI 里的安装和构建步骤与本地一致。大站点不要把堆上限只写在 CLI 命令上：共享 bundle 和渲染 worker 是 CLI 拉起的子进程，它们继承的是 `NODE_OPTIONS`，不是父进程的命令行参数。

### GitHub Actions

```yaml
name: Docs
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
concurrency:
  group: pages
  cancel-in-progress: false
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run docs:build
      - uses: actions/upload-pages-artifact@v3
        with:
          path: docs/.vitepress/dist
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

把 `path` 换成你的 `outDir`。如果部署到别处，把两个 Pages step 换成自己的上传/部署 action。要复用热缓存，可以给 `node_modules/.cache/vitepress-fast` 加 `actions/cache@v4`；如果 CI 每次都从干净 checkout 开始，HTML cache 保持关闭更简单。

### CNB

```yaml
main:
  push:
    - name: docs
      docker:
        image: node:22
      env:
        NODE_OPTIONS: --max-old-space-size=8192
      stages:
        - name: build
          script: |
            npm ci
            npm run docs:build
```

把 `NODE_OPTIONS` 放在 job（或 pipeline）级。`node --max-old-space-size=8192 node_modules/vitepress-fast/cli.mjs` 只改 CLI 父进程；共享 bundle 和渲染 worker 由 CLI 再 spawn，仍会按 Node 默认堆启动。放进环境变量后它们才会一起继承。16 GB runner 上 8192 是合适起点；如果超大站点仍然 OOM，降低 `--workers` 或退回 `--shard`（代价是跨分片 SPA 导航不再安全）。

## 实测数据

<img src="assets/timings.svg" alt="冷构建耗时：原生 VitePress 330 秒，单进程 294 秒，四 worker + Shiki 84 秒，四 worker + highlight.js 62 到 89 秒" width="880">

| 配置 | 冷构建 | 加速 |
| --- | ---: | ---: |
| 原生 VitePress，单进程 | 330 s | 1× |
| `--no-shard`（并行 client/server） | 294 s | 1.1× |
| **共享 bundle + 4 渲染 worker，Shiki（默认）** | **~141 s** | **2.3×** |
| 旧版 `--shard`，4 worker，highlight.js | 62–89 s | 3.7–5.3× |

默认使用单一共享客户端 bundle（SPA 安全）。旧的按分片打包路径仍可通过 `--shard` / `--no-shared` 启用；下面列出的旧耗时仅供参考。

默认配置，同一台 8 核 / 24 GB 机器上的多次干净构建：

- 机器空闲：62–67 s
- 正常桌面负载：72–78 s
- 被其他 CPU 密集程序占满：85–97 s

在更慢的共享 runner 上，同一个站点原生构建大约要 830 秒；分片构建只要机器没有被别的程序占满，耗时远低于这个数。

`--no-highlight` 并不比 `--hljs` 快多少：瓶颈是 1300+ 页的 Vue SSR 和 Markdown 处理，不是代码着色。只有 Shiki 会明显多花约 20 秒。

第一次冷构建现在直接从已经渲染好的 Markdown HTML 里派生搜索索引，不再把整站渲染第二遍。全站、4 worker、每次冷索引的成对实验：

| 轮次 | HTML 派生索引 | 单独预计算 |
| --- | ---: | ---: |
| 1 | 73 s | 76 s |
| 2 | 75 s | 78 s |
| worker CPU 总和 | 260+ s | 290+ s |

两种方式产物逐页一致（`bodyDiff 0`、`codeBlockDiff 0`）。HTML 派生路径去掉了单独渲染（约 20 秒 CPU）以及把 10 MB 索引注入每个 worker 的成本；索引文档数相同（root 6000+ / en 5000+ 段）。

构建后的收尾开销现在不到 1 秒：最近一次全量 77 秒端到端，分片本身 76 秒。分片合并是增量的（每个分片退出即硬链接），转换缓存在全部分片退出后一次性合并，清理旧 `dist/` 与 worker 启动并行，约 1.6 GB 的临时目录由后台进程删除。

### 应用外壳成本

用“外壳占主导”的 20 页构建可以直接看到下限：

| worker 数 | 墙钟 | worker CPU 总和 |
| --- | ---: | ---: |
| 1 | 19 s | 26 s |
| 2 | 22 s | 59 s |
| 4 | 31 s | 134 s |

每个分片都会重新构建 app/theme 外壳：worker 越多，总 CPU 越大、外壳阶段越慢，而不是越快。全站上外壳约 33 秒 CPU/分片。

共享它被 Rollup 的 chunk 绑定挡住了。原型把外壳单独构建（`minifyInternalExports: false`），再单独构建一个 page 并外部化外壳：

- 外壳构建 **15 秒**（60 个 chunk，1000+ 个模块，370+ 个导出）；
- 单个 page 构建 **0.37 秒**，通过 binding→chunk 映射把 import 改写到外壳 theme chunk：`import { openBlock, createElementBlock } from "./shell/theme.<hash>.js"`；
- 400 页批量外部化构建 **22 秒**（0.05 秒/页）。

外壳必须和页面在同一次 Rollup 构建里，33 秒就是下限；只有两阶段流水线能重叠。

完整的“外部化两阶段流水线”（外壳一次 + 每分片 page chunk + SSR + render/merge）已经实现在 `--externalize`（环境变量别名 `VITEPRESS_FAST_EXTERNALIZED=1`）后面。它能产出完全一致的 HTML（`bodyDiff 0`、`codeBlockDiff 0`、`missingRefs 0`），实测 **130 秒 vs 默认 76 秒**：那里外壳和“整站一次 SSR”是串行的，而默认分片把 client 和 server 打包都并行了。

## 版本兼容

| VitePress | 打包器 | 状态 |
| --- | --- | --- |
| 1.6.x | Vite 5 / 6（Rollup） | 完整支持 |
| 2.0.0-alpha.x | Vite 8（Rolldown） | 支持，已端到端验证 |

两个版本的分片流程完全一样。Rolldown 不接受 Rollup 专属选项，所以在 2.x 上会自动跳过 `fastChunks`、`rollupCache` 和跨构建 transform 缓存；2.x 上每个分片的打包本身用时更短。Shiki 缓存按实际解析到的 VitePress / Shiki 版本做键，1.x 的缓存不会被 2.x 复用，反之亦然。

VitePress 2 仍是 alpha。如果站点主题用了 2.x 移除的 API（例如 `vitepress/theme` 的 `useSidebar`），需要在站点侧加一个小的兼容 shim，这和本包无关。

参考站点实测（1300+ 页，8 逻辑核 / 24 GB）：

| | 原生 | 4 分片 |
| --- | ---: | ---: |
| VitePress 1.6.4，Shiki | 330 s | 62–89 s |
| VitePress 2.0.0-alpha.21，Shiki | 311 s | 89–103 s |

2.x 的渲染是异步的，Shiki 集成每页也更慢，所以绝对耗时更高，但加速比仍然成立。2.x 上剩下的固定成本是每个分片的 Rolldown 打包，现在大约占一半墙钟时间。

### VitePress 2（alpha）实测

| 配置 | 冷构建 | 加速 |
| --- | ---: | ---: |
| 原生 VitePress 2.0.0-alpha.21 | 311 s | 1× |
| **4 分片，Shiki（默认）** | **89–103 s** | **3.0–3.5×** |
| 4 分片，highlight.js | 111 s | 2.8× |

`--hljs` 在 2.x 上不一定更快：highlight.js 和 Shiki 4 谁快取决于站点实际用到的语言。

## 用法

```bash
vitepress-fast [选项]
```

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `-h, --help` / `-v, --version` | — | 打印帮助或版本后退出（不加载 VitePress） |
| `--root <dir>` | `./docs` | VitePress 站点根目录（含 `.vitepress` 的那一层） |
| `--workers <n>` | 自动 | 渲染进程数 |
| `--hljs` | 关 | 改用 highlight.js 渲染代码 |
| `--no-highlight` | 关 | 代码块只转义、不上色 |
| `--no-shard` | 关 | 单进程路径，只并行打包 client/server |
| `--shard` / `--no-shared` | 关 | 旧版按分片打包（更快，但跨分片 SPA 跳转不安全） |
| `--save-shiki-cache` | 关 | 把 Shiki 渲染结果落盘，供后续构建复用 |
| `--cache-transforms` / `--no-cache-transforms` | 开 | 缓存 Markdown→Vue 转换（见[转换缓存](#转换缓存)） |
| `--html-cache` | 关 | 源文件未变的页面直接复用已渲染 HTML |
| `--cache-dir <dir>` | `node_modules/.cache/vitepress-fast` | 转换、Shiki、HTML、搜索缓存的位置 |
| `--cache-max-entries <n>` | `50000` | 转换缓存条目上限 |
| `--cache-max-html-generations <n>` | `0` | 构建成功后最多保留 N 代 HTML 缓存（0 关闭自动清理；当前代次始终保留） |
| `--shared` | 开 | 只打包一次再分片渲染（默认；只保留一份客户端 runtime，SPA 跳转才正常） |
| `--externalize` | 关 | 实验功能：外壳一次 + 每分片 page chunk + SSR（隐含 `--shared`） |
| `--no-parallel` | 关 | 关闭 client/server 并行补丁 |
| `--no-fast` | 关 | 关闭插件的构建期优化（缓存包装、tree-shaking 调整、快速 Git 时间戳） |
| `--no-treeshake` | 关 | 关闭 Rollup tree-shaking（外壳打包更快；部分站点 JS 会变大） |
| `--concurrency <n>` | VitePress 默认 | SSR 渲染并发数 |
| `--profile` | 关 | 打印各 Vite hook 耗时 |
| `--report <file>` | — | 输出机器可读的 JSON 构建报告 |
| `--check-links` | 关 | 正文里有死链时让构建失败 |
| `--check-anchors` | 关 | 同时校验 `#fragment` 锚点（隐含 `--check-links`） |
| `--check-assets` | 关 | 同时校验本地 `img` / `script` / 资源 `link` 目标 |
| `--limit <n>` | `0` | 只构建前 N 页，用于冒烟测试 |
| `--keep` | 关 | 保留各分片目录 |
| `--no-merge` | 关 | 分片跑完就停，不合并 |
| `--search-index <file>` | — | 指定一个现成的搜索索引 |
| `--out-dir <dir>` | 站点配置 | 把合并结果写到别处（用于 A/B 对比） |
| `--repo <dir>` | 当前目录 | 快照使用的仓库根目录 |
| `--snapshot` / `--no-snapshot` | 关 | 恢复或忽略本机快照 |
| `--save-snapshot` | 关 | 把当前 `dist/` 保存为快照 |
| `--snapshot-dir <dir>` | `<package>/snapshot` | 快照位置 |
| `--force` | 关 | 忽略已有快照，强制重建 |

快照按构建变体区分：`--limit`、高亮模式、tree-shaking、`--no-fast`、
`--no-parallel`、单进程/共享/分片/externalize 模式以及自定义
`--search-index` 都会让不同变体的快照失效。快照目录必须是空目录或有效的
vitepress-fast 快照，否则 `--save-snapshot` 会拒绝覆盖。保存和恢复时会占用同级的 `<snapshot-dir>.lock`，避免两个构建交错复制；超过十分钟的锁按陈旧锁回收。命中快照时如果传了
`--check-links` / `--check-anchors` / `--check-assets`，仍会执行对应检查。

环境变量：

| 变量 | 作用 |
| --- | --- |
| `VITEPRESS_FAST_WORKERS` | 没有 `--workers` 时的分片数 |
| `VITEPRESS_FAST_CACHE_DIR` | 缓存位置（同 `--cache-dir`） |
| `VITEPRESS_FAST_CACHE_MAX_ENTRIES` | 转换缓存条目上限 |
| `VITEPRESS_FAST_DEBUG` | 打印缓存命中/未命中计数和钩子细节 |
| `VITEPRESS_FAST_SHIKI_CACHE_SAVE=1` | 等价于 `--save-shiki-cache` |
| `VITEPRESS_FAST_SHIKI_CACHE_OUT` | worker 写缓存分片的位置（内部用） |
| `VITEPRESS_FAST_TMP` | 分片临时目录（默认 `<cwd>/.build-tmp`） |
| `VITEPRESS_FAST_SERIAL_INDEX=1` | 让预计算回退路径串行执行（需配合 `PRECOMPUTE_INDEX`） |
| `VITEPRESS_FAST_PRECOMPUTE_INDEX=1` | 使用旧的“单独渲染整站”搜索预计算，而不是从渲染好的 HTML 派生 |
| `VITEPRESS_FAST_EXTERNALIZED=1` | `--externalize` 的等价环境变量 |
| `VITEPRESS_FAST_BALANCE=1` | 没有实测成本数据时，按页面大小均衡分片的回退策略 |
| `VITEPRESS_FAST_ROUND_ROBIN=1` | 强制按轮询顺序分配页面，忽略实测成本数据 |

## 代码高亮

**默认就是 VitePress 自带的 Shiki，完全不动。** VitePress 在 `resolveConfig` 里创建 Shiki 高亮器，主题是 `github-light` / `github-dark`，并挂了一组 `@shikijs/transformers`（行级 diff、focus、highlight、error 级别）。`vitepress-fast` 原样保留这条路径，所以代码块和原生构建逐字节一致，`[!code focus]`、`[!code ++]` 这些行级效果也照常生效。

<img src="assets/highlight-modes.svg" alt="三种高亮模式：默认 Shiki、--hljs 的 highlight.js、--no-highlight 的纯文本" width="880">

| 模式 | 参数 | 产物 | 什么时候用 |
| --- | --- | --- | --- |
| Shiki | *（默认）* | `class="shiki ... vp-code"`，`--shiki-light/dark` 变量 | 默认就用它 |
| highlight.js | `--hljs` | `class="hljs-*"` 的 span，外加一个全局 CSS | 页面很多、更在意构建时间而不是配色细节 |
| 纯文本 | `--no-highlight` | `<pre><code class="language-*">` | CI 资源吃紧，或站点几乎没有代码 |

`--hljs` 需要项目里装了 `highlight.js`：

```bash
npm install -D highlight.js
```

它会把 `[!code ...]` 标记注释正确去掉（不会漏进产物），但没法复现行级 focus/diff 样式，因为那是 Shiki transformer 的能力。

Shiki 是大站构建里最慢的一环：每个代码块都要过 TextMate 语法，参考站点上大约要 20 秒。如果代码片段很少变，用 `--save-shiki-cache` 把渲染结果存进 `node_modules/.cache/vitepress-fast/shiki-cache.json.gz`：

```bash
vitepress-fast --save-shiki-cache   # 写代码的时候跑，刷新缓存
vitepress-fast                      # 平时跑，直接读缓存
```

缓存以 `(代码, 语言, 属性, VitePress 版本, Shiki 版本, 主题)` 为键，改了片段自然就未命中。想重来就删掉这个文件。

## HTML 缓存

`--html-cache` 把每页渲染好的 HTML 存到 `<cache-dir>/html/`，页面源码和所有会影响输出的输入都没变时直接跳过 SSR。默认共享 bundle、旧 `--shard` 路径和 `--no-shard` 单进程路径都支持（单进程会把它和 client/server 并行补丁合在同一个 VitePress 副本里）；VitePress 2 / Rolldown 下会打印 `html cache: disabled` 并回退到普通构建。

命中不是简单拷文件。缓存键包含：

- 页面 Markdown 源码；
- VitePress、插件、Git HEAD 和 `package.json` 版本；
- `base`、`cleanUrls`、`assetsDir`、`mpa`、`srcDir`；
- 高亮模式（`shiki` / `hljs` / `none`）和 tree-shaking 开关；
- 完整的 `.vitepress` 配置/主题目录，以及从目录外导入的 `configDeps`。

命中时会重写 app/style/font URL、`modulepreload` 列表、内联页面哈希表、metadata 脚本和页脚 Build Time，并从缓存 HTML 里恢复社交图标，保证 `vp-icons.css` 不缺图标。其余内容和重新渲染逐字节一致（测试会对比“全新构建 / 首次写缓存 / 第二次命中”三份输出）。没有源文件的页面（例如合成的 `404.html`）始终正常渲染。

这个缓存默认关闭，因为它会跳过 VitePress 的 SSR 钩子。如果主题在 `transformHtml` / `postRender` 里注入请求相关或时间相关的 HTML，就不要开。构建后的链接和锚点检查仍然读取最终 `dist/`，所以 `--check-links --check-anchors` 可以和缓存一起用。

旧缓存代次默认不会自动删除；显式加 `--cache-max-html-generations <n>` 后，成功构建会保留当前代次加上最新的若干代，并且不会动转换、Shiki 和搜索索引缓存。`cache prune` 用同样的策略提供独立命令。也可以用内置命令查看和清理：

```bash
vitepress-fast cache info                 # 文件数、字节数、HTML 代次及每代大小/年龄
vitepress-fast cache info --json          # 机器可读
vitepress-fast cache prune --html-keep 3  # 保留最新的 3 代 HTML 缓存
vitepress-fast cache prune --html-keep 0 --dry-run  # 只预览将要删除的内容
vitepress-fast cache prune --html-keep 1 --current-fp <hash>  # 永不删除这一代
vitepress-fast cache clean --html-only    # 只清 html/，其他文件不动
vitepress-fast cache clean                # 清空整个 vitepress-fast 缓存
```

三个命令都支持 `--cache-dir <dir>`；目录还不存在时 `cache info` 也会正常退出（退出码 0）。`cache clean` 发现目录里有非缓存文件会拒绝删除，除非显式加 `--force`，避免手误写错缓存路径删掉项目目录；如果缓存根或 `html/` 本身是符号链接，也会直接拒绝，不会跟随到缓存目录之外。`--html-only` 只动 `html/`，缓存根目录里的其他文件不会阻止清理，但 `html/` 内部的未知条目同样会被拒绝，除非显式加 `--force`。`cache prune` 在删除 HTML 代次前也会做同样的保护检查，因此要指向真正的缓存目录（或明确加 `--force`）；它按文件修改时间保留最新的若干代，转换、Shiki 和搜索索引缓存不受影响。`--html-keep 0` 会清掉全部 HTML 代次，`--dry-run` 只预览、不写盘。如果有其他进程仍在使用某一代缓存，把它的指纹（或 16 位目录前缀）传给 `--current-fp <hash>`，这一代就永远不会被删除。

每次带 `--html-cache` 的构建都会打印 `hit`/`miss`/`saved` 计数，并行路径会汇总各渲染 worker；`--report <file>` 还会把它们写成 `htmlCacheStats: {hits, misses, saves, hitRate}`，CI 不用解析日志就能跟踪缓存命中效果；`htmlCacheActive` 用来区分“请求了缓存”和“补丁实际生效”。

## 转换缓存

VitePress 在每个分片里会把每个 Markdown 页面转换成 Vue SFC **两次**：一次给 client bundle，一次给 server bundle。转换缓存按 `(页面路径, 源码, 配置指纹, 高亮模式)` 保存结果：

- 同一次构建里，server 构建直接复用 client 构建的 Markdown/Vue 结果，所以**冷构建**也能省掉一半页面转换；
- 后续构建复用 `node_modules/.cache/vitepress-fast/transform-cache.json.gz`，热构建直接跳过转换。

每个分片写自己的缓存分片（带 dirty 标记），父进程在全部 worker 退出后一次性合并所有分片，4 个 worker 不会互相覆盖同一个文件，整个缓存只解压/压缩一次，而不是每个分片各来一次。指纹里包含高亮模式，所以 `--shiki` / `--hljs` / `--no-highlight` 之间切换不会读到过期 HTML。缓存默认最多保留 50000 条（`--cache-max-entries` / `VITEPRESS_FAST_CACHE_MAX_ENTRIES`），超大站点不会无限增长。

缓存放在已安装包之外，`npm ci` 和升级插件都不会再把它清掉。用 `--cache-dir` 或 `VITEPRESS_FAST_CACHE_DIR` 改位置；旧的 `node_modules/vitepress-fast/cache` 会在升级后读取一次。

400 页子集、单 worker 实测：

| 缓存 | 冷构建 |
| --- | ---: |
| 关闭（`--no-cache-transforms`） | 157 s |
| 开启，空文件 | 86 s |
| 开启，热文件 | 49 s |

全站 4 个 worker 下，热缓存每个分片少用约三分之一 CPU（66–77 s vs 102–116 s）；冷缓存收益较小，来自 server 构建复用 client 构建的转换结果。开不开缓存产物逐字节一致（`bodyDiff 0`、`codeBlockDiff 0`）。

CI 里可以把 `node_modules/.cache/vitepress-fast/transform-cache.json.gz` 作为缓存保留下来，下次构建就是热缓存。缓存指纹包含解析后的配置和主题，过期缓存会被忽略而不是误用。

调试转换问题时用 `--no-cache-transforms` 关闭。

## 分片是怎么做的

1. `shard-build.mjs` 只解析一次站点配置，拿到完整页面列表。
2. 页面优先进最轻的分片：首次构建轮询，之后用实测的单页成本做 LPT 均衡。设置 `VITEPRESS_FAST_ROUND_ROBIN=1` 可强制回到轮询；`VITEPRESS_FAST_BALANCE=1` 在没有实测数据时回退到按页面大小均衡。
3. 每个 worker 调用 VitePress 自己的 `build()`，只传它那部分 `pages`。它为自己这批页面打包 client/server，输出到独立目录。
4. 搜索索引只针对整站生成一次（见下节），再注入每个 worker，所以尽管没有 worker 看得到全部页面，搜索仍然是完整的。
5. `shard-merge.mjs` 把各分片目录硬链接进 `dist/`，合并 `hashmap.json`，重写 metadata chunk，并重写每页内联的 `window.__VP_HASH_MAP__`，旧版分片路径下客户端也能跳到所有页面。
6. 计时结束后，分片目录由独立进程清理，不会算进构建耗时。

分片模式下 VitePress 自带的 dead-link 检查会被关闭（worker 只认识自己的页面），构建完成后用 `--check-links` 校验正文内链：只扫每页 `<main>`，支持 `base`、`cleanUrls`、锚点和相对链接，发现死链以非零码退出。再加 `--check-anchors` 会把 `#fragment` 锚点也解析到生成的 HTML 上，报告里分别统计死链和坏锚点。加 `--check-assets` 会额外校验整份文档（含 head）里的本地 `<img src>`、`<img srcset>`、`<script src>`、媒体 `src`、图片型 `<input src>`、`<embed>`、`<object data>` 以及资源型 `<link href>`（stylesheet、icon、preload、manifest）；外链、`data:` 等协议会跳过。`verify-shard.mjs` 也会跑同一套检查并支持 `--check-anchors`、`--check-assets`（`--no-links` 可关闭）。

public 文件只在父进程里链接一次（在 worker 渲染的同时），分片本身不再复制或链接 `public/`。

## 分片数怎么定

分片数是按机器算的，不是写死的：

```
workers = clamp( floor(逻辑核数 / 2), 1, 6 )
workers = min(workers, floor(可用内存GB / 3))   # VitePress 1.x，每个 worker 约 3 GB
workers = min(workers, floor(可用内存GB / 4))   # VitePress 2.x，每个 worker 约 4 GB
```

留一半核给父进程、合并、操作系统和你自己正在跑的程序。上限 6 是因为每个分片都是一个完整 Node 进程，要重新打包应用外壳；超过某个点，固定成本会盖过并行收益。8 核实测：4 分片最快，5 分片反而更慢。

容器里分片数按 **cgroup** 的 CPU 和内存上限算（v2 的 `cpu.max`/`memory.max`，以及 v1 对应文件），不看宿主机核数。CI 里 2 核限额的 Pod 跑在 64 核机器上会选 2 个 worker，而不是 6 个后被 OOM；生效时启动日志会带 `cgroup 2`。

| 机器 | 自动分片数 |
| --- | ---: |
| 2 核 / 8 GB | 1 |
| 4 核 / 16 GB | 2 |
| 8 核 / 24 GB | 4 |
| 16 核 / 32 GB | 6 |

优先级：`--workers N` > `VITEPRESS_FAST_WORKERS` > 自动。启动日志会说明来源：

```
[vitepress-fast] sharded build: 4 workers — auto: 8 cores, 24 GB RAM, highlight shiki (default)
```

2 核的 CI 容器会自动退化到单进程路径，不需要额外配置。

## 搜索索引

分片只能看到自己的页面，拼不出完整的本地搜索索引。做法是：

- 每个分片在打包时本来就会把页面渲染成 Markdown HTML。独立进程在 worker 打包 SSR、渲染页面的同时，从这些捕获里构建索引，索引构建不在关键路径上。
- client bundle 先用一个极小的占位索引（每个语言一个键）；分片跑完后，真正的索引会替换 `dist/` 里的 `@localSearchIndex*` chunk，并保存到 `node_modules/.cache/vitepress-fast/search-index.json`。
- 所有 `.md`、解析后的配置和主题目录的 SHA-256 指纹写进同目录的 `search-index.meta.json`；这些输入都没变时后续构建直接复用。
- 有任何改动就重新从新渲染的 HTML 构建索引。索引永远是完整的。

`VITEPRESS_FAST_PRECOMPUTE_INDEX=1` 可以退回旧的“单独渲染整站”预计算（用于对照）；再加 `VITEPRESS_FAST_SERIAL_INDEX=1` 会让这个回退路径在 worker 启动前串行生成索引。

索引文件是缓存而不是发布物：它放在 `node_modules/.cache` 下，`npm pack` 本来就不会带上，新装的环境第一次构建时自动生成。

## 哪些东西没变

- **页面内容。** 渲染出的正文和原生构建一致；默认 Shiki 模式下，`<pre>` 代码块也逐字节一致。
- **搜索。** 一份覆盖所有页面和语言的索引，字段和结果都不变。
- **导航。** `hashmap.json` 包含全部页面，客户端跨分片跳转正常。
- **资源。** HTML 里指向 `assets/` 的每个 `src`/`href` 都能找到文件；public 目录是硬链接而不是复制。
- **Markdown 和主题。** 不重写任何源文件，插件只改构建期行为。

## 校验构建

仓库里带了一个对照检查脚本：

```bash
# 1. 先生成参考构建，再挪到一边
npx vitepress build docs
mv docs/.vitepress/dist .reference

# 2. 跑要检查的构建
npx vitepress-fast

# 3. 对比
node node_modules/vitepress-fast/verify-shard.mjs \
  --out docs/.vitepress/dist \
  --baseline .reference
```

它会报告：

| 字段 | 含义 |
| --- | --- |
| `html`、`pages` | 输出文件数、`hashmap.json` 条目数 |
| `bodyDiff` | 可见正文与参考构建不同的页面数 |
| `codeBlockDiff` | `<pre>` 标记不同的页面数 |
| `missingRefs` | HTML 引用但磁盘上不存在的资源 |
| `links` | 检查的正文内链数与死链数；加 `--check-anchors` 时另外统计锚点目标；加 `--check-assets` 时还统计资源引用 |
| `searchChunks` | 各语言搜索 chunk 的大小 |
| `pagesWithShiki` / `pagesWithHljs` | 实际由哪种高亮器生成的标记 |

参考站点上的结果：1300+ 个 HTML，1300+ 页，正文差异 0，代码块差异 0，66000+ 个资源引用，缺失 0。

### 直接看产物

包里带了一个零依赖的静态服务器，不用装别的东西就能预览构建结果：

```bash
npx vitepress-fast serve --dir docs/.vitepress/dist --port 4173
```

它支持无 body 的 `HEAD`、单段 `Range` 请求（视频/字体预览返回 `206`/`416` 和 `Content-Range`），对匹配 `If-None-Match` 或 `If-Modified-Since` 的请求返回弱 `ETag`、`Last-Modified` 和 `304`；`/dir` 到 `/dir/` 的 301 跳转会保留 query 和配置的 base 前缀；`GET`/`HEAD` 以外的方法返回 `405` 和 `Allow: GET, HEAD`，也不会把 `/documents` 当成 `/docs` 前缀。

想并排对比两种高亮，就分别构建到不同目录，再各起一个服务：

```bash
npx vitepress-fast --out-dir .compare/shiki
npx vitepress-fast --hljs --out-dir .compare/hljs
npx vitepress-fast serve --dir .compare/shiki --port 4173
npx vitepress-fast serve --dir .compare/hljs --port 4174
```

`list-code-pages.mjs` 会列出所有含围栏代码块的页面，适合抽查：

```bash
node node_modules/vitepress-fast/list-code-pages.mjs --root docs --out code-pages.txt
node node_modules/vitepress-fast/list-code-pages.mjs --root docs --json
```

JSON 形式还会给出每页的代码块数量、语言和 `[!code ...]` 标记数量。

## 常见问题

**需要改 VitePress 配置吗？**
不需要。CLI 会解析你现有的配置，在配置解析完成后再挂钩子。更喜欢插件形式的话，见[编程式接入](#编程式接入)。

**支持 locales、`base`、`cleanUrls` 和 `rewrites` 吗？**
支持。页面拆分用的是解析后的页面列表，搜索索引也按解析后的配置构建，rewrites 和 locales 都已经生效。

**为什么第一次构建比第二次慢？**
第一次构建要生成搜索索引；如果传了 `--save-shiki-cache`，还要填 Shiki 缓存。这些都是一次性成本。

**为什么不每个核一个 worker？**
因为一个分片是一个完整的 Node 进程，有自己的 bundle 和 V8 堆。超过大约一半的核之后，内存压力和 GC 的代价会超过多出来的并行收益。

**为什么不用 VitePress 2 / Rolldown？**
支持，见[版本兼容](#版本兼容)。Rolldown 让打包更快，但页面渲染仍然是单线程的，加速还是要靠分片。2.x 上每个 worker 打包用时更短，能省下现在限制分片数的固定开销。

**能用自定义的 `markdown.highlight` 吗？**
可以。Shiki 模式下自定义函数原样保留；`--hljs` 会换成 highlight.js，`--no-highlight` 会换成纯转义函数。

**产物能放到任何静态托管上吗？**
可以。结果就是一个普通的 VitePress `dist/`，文件、路由、资源都一样。

## 编程式接入

CLI 是主要用法，但插件也可以直接注册：

```ts
// docs/.vitepress/config.mts
import { defineConfig } from 'vitepress'
import { vitepressFast } from 'vitepress-fast'

export default defineConfig({
  vite: {
    plugins: [vitepressFast()]
  }
})
```

选项：

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `fast` | `true` | 总开关；`false` 关闭全部构建期加速（显式 `highlight` / `treeshake` 仍生效） |
| `highlight` | `'shiki'` | `'shiki'`、`'hljs'` 或 `'none'` |
| `fastChunks` | `true` | manual-chunks 图遍历更快 |
| `noCompressedSize` | `true` | 跳过 gzip 体积统计 |
| `fastGit` | `true` | 一次 `git log` 拿所有 `lastUpdated` 值 |
| `treeshake` | `true` | 启用 Rollup tree-shaking；`false` 跳过 |
| `shikiCache` | `true` | Shiki 输出的内存缓存 + 可选文件缓存 |
| `saveShikiCache` | `false` | 把 Shiki 缓存写到磁盘 |
| `hardlinkPublic` | `true` | `public/` 用硬链接而不是复制 |
| `cacheTransforms` | `true` | 跨构建复用 Vite transform 结果 |
| `concurrency` | `0` | `buildConcurrency` 覆盖值 |

自己写脚本做分片构建时，在 `onAfterConfigResolve` 里调用 `applyToSiteConfig(siteConfig, options)`，或者直接起 CLI。TypeScript 声明随包发布在 `index.d.ts`，覆盖全部选项。

## 许可证

[MIT](LICENSE)