<div align="center">

<img src="assets/logo.svg" width="150" alt="vitepress-fast logo">

# vitepress-fast

**Faster VitePress builds, pages generated in parallel.**

<a href="./README.zh-CN.md">简体中文</a> · **English**

VitePress renders a whole documentation site in one Node process. `vitepress-fast` splits page rendering across worker processes, keeps one complete search index, and merges the result into an ordinary `dist/`. Your Markdown, theme and config are not touched.

[![npm](https://img.shields.io/npm/v/vitepress-fast?style=for-the-badge&color=CB3837&labelColor=000000&logo=npm&logoColor=white)](https://www.npmjs.com/package/vitepress-fast)
![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=node.js&logoColor=white&labelColor=000000)
![VitePress](https://img.shields.io/badge/VitePress-1.6-5C73E7?style=for-the-badge&logo=vite&logoColor=white&labelColor=000000)
![License](https://img.shields.io/badge/License-MIT-3DA639?style=for-the-badge&labelColor=000000)

</div>

| Reference site | Pages | Cold build |
| --- | ---: | ---: |
| Stock VitePress | 1300+ | 330 s |
| **vitepress-fast** (shared bundle, SPA-safe) | 1300+ | **~141 s** |

Every run starts from an empty cache and a clean output directory, the same way a CI job does.

## Contents

- [Why it is fast](#why-it-is-fast)
- [Install](#install)
- [CI](#ci)
- [Measured results](#measured-results)
- [Compatibility](#compatibility)
- [Usage](#usage)
- [Syntax highlighting](#syntax-highlighting)
- [HTML cache](#html-cache)
- [Transform cache](#transform-cache)
- [How sharding works](#how-sharding-works)
- [How many workers](#how-many-workers)
- [The search index](#the-search-index)
- [What stays the same](#what-stays-the-same)
- [Verifying a build](#verifying-a-build)
- [FAQ](#faq)
- [Programmatic use](#programmatic-use)
- [License](#license)

## Why it is fast

<img src="assets/architecture.svg" alt="Stock VitePress runs every step on one core; vitepress-fast runs page rendering in four workers and merges their output" width="880">

A stock build spends most of its time in one place: rendering pages. Bundling the client and server is expensive but fixed, and it happens once. Page rendering scales with the number of pages, and that is what the shards divide.

The build therefore runs in three phases:

1. **Setup (once)** — resolve the site config, make sure the search index exists.
2. **Fan-out** — N worker processes each bundle the app shell and render their own slice of the page list.
3. **Merge** — hard-link every file into one `dist/`, union the page hashes, rewrite the metadata chunk.

The merge is measured in seconds because it moves directory entries, not file contents.

Pages are assigned to shards in round-robin order on the first build. Each worker records how long its pages took — the gap between consecutive HTML finalizations, which is that page's render cost — and the parent merges those timings into `page-costs.json` in the cache directory. Later builds use those measured costs to balance shards with a longest-processing-time-first assignment, so a few heavy pages no longer leave one worker trailing the others; pages the previous build never measured count as a unit cost. Set `VITEPRESS_FAST_ROUND_ROBIN=1` to force the old order; `VITEPRESS_FAST_BALANCE=1` balances by file size when no measured data exists.

## Install

```bash
npm install -D vitepress-fast
```

Point a script at the CLI:

```json
{
  "scripts": {
    "docs:build": "vitepress-fast",
    "docs:build:raw": "vitepress build docs"
  }
}
```

The CLI looks for the site in `./docs` and reads `vitepress` from the project, so it always uses the version you already have. Use `--root <dir>` if your site lives elsewhere.

> **Requirements:** Node 18+ (Node 20+ for VitePress 2), VitePress 1.6.x or 2.0.0-alpha, Vite 5–8. Works on Windows, macOS and Linux.

## CI

`vitepress-fast` is a drop-in replacement for `vitepress build`, so CI needs the same install and build steps. For large sites, set a heap limit through the environment rather than only on the CLI command: the shared bundle and render workers are child processes, and they inherit `NODE_OPTIONS`, not the parent's command-line flags.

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

Replace `docs/.vitepress/dist` with your `outDir`. If you deploy somewhere else, replace the two Pages steps with your upload/deploy action. To reuse warm caches, add `actions/cache@v4` for `node_modules/.cache/vitepress-fast`; keep the HTML cache disabled if your CI always starts from a clean checkout.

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

Set `NODE_OPTIONS` at the job (or pipeline) level. `node --max-old-space-size=8192 node_modules/vitepress-fast/cli.mjs` only changes the CLI parent; the shared bundle and render workers are spawned by the CLI and would still start with Node's default heap. With the environment variable they all inherit the limit. On a 16 GB runner, `8192` is a good starting point; if a very large site still runs out of memory, reduce `--workers` or fall back to `--shard` (at the cost of cross-shard SPA navigation).

## Measured results

<img src="assets/timings.svg" alt="Cold build times: 330 seconds for stock VitePress, 294 for single-process vitepress-fast, 84 with four workers and Shiki, 62 to 89 with four workers and highlight.js" width="880">

| Configuration | Cold build | Speed-up |
| --- | ---: | ---: |
| Stock VitePress, one process | 330 s | 1× |
| `--no-shard` (parallel client/server) | 294 s | 1.1× |
| **shared bundle + 4 render workers, Shiki (default)** | **~141 s** | **2.3×** |
| legacy `--shard`, 4 workers, highlight.js | 62–89 s | 3.7–5.3× |

The default uses one shared client bundle (SPA-safe). The legacy per-shard path is still available via `--shard` / `--no-shared`; its older timings are listed below for reference.

Default configuration, repeated clean builds on the same 8-core / 24 GB machine:

- Idle machine: 62–67 s
- Normal desktop load: 72–78 s
- Machine saturated by other CPU-heavy programs: 85–97 s

On a slower shared runner the same site took about 830 s with a stock build; the sharded build lands far below that whenever the machine is not already saturated.

`--no-highlight` is not meaningfully faster than `--hljs`: the bottleneck is Vue SSR and Markdown processing across 1300+ pages, not tokenising code. Only Shiki adds a measurable ~20 s on top.

The first cold build derives the search index from the rendered Markdown HTML instead of rendering every page a second time. Paired runs, full site, 4 workers, cold index each time:

| Round | HTML-derived index | Separate precompute |
| --- | ---: | ---: |
| 1 | 73 s | 76 s |
| 2 | 75 s | 78 s |
| Worker CPU sum | 260+ s | 290+ s |

Both modes produce identical HTML (`bodyDiff 0`, `codeBlockDiff 0`). The HTML-derived path removes the separate render (~20 s CPU) and the 10 MB index injection into every worker; the resulting index has the same document counts (6000+ root / 5000+ en sections).

Post-build overhead is now under a second: the latest full run took 77 s end-to-end vs 76 s for the shards. The shard merge is incremental (each shard is linked as it finishes), the transform-cache parts are merged once after every worker exits, and the ~1.6 GB temp tree is deleted by a detached process. Clearing the previous `dist/` overlaps with the workers' startup rather than blocking it.

### App-shell cost

A shell-dominated build (20 pages) shows the floor directly:

| Workers | Wall | Worker CPU sum |
| --- | ---: | ---: |
| 1 | 19 s | 26 s |
| 2 | 22 s | 59 s |
| 4 | 31 s | 134 s |

Each shard rebuilds the app/theme shell: more workers mean more total CPU and a slower shell phase, not a faster one. On the full site the shell costs ~33 s CPU per shard.

Sharing it is blocked by Rollup's chunk bindings. A prototype built the shell alone (`minifyInternalExports: false`) and one page with the shell externalized:

- the shell builds in **15 s** (60 chunks, 1000+ modules, 370+ exports);
- a page builds in **0.37 s** and its imports are rewritten through a binding→chunk map to the shell theme chunk: `import { openBlock, createElementBlock } from "./shell/theme.<hash>.js"`;
- a batch of 400 pages externalized took **22 s** (0.05 s/page).

The shell must be built in the same Rollup build as the pages, so ~33 s is the floor; only a two-phase pipeline could overlap it.

A full externalized pipeline (client shell once + per-shard page chunks + SSR + render/merge) is available behind `--externalize` (env alias `VITEPRESS_FAST_EXTERNALIZED=1`). It produces identical HTML (`bodyDiff 0`, `codeBlockDiff 0`, `missingRefs 0`) at **130 s vs 76 s** for the default on the reference site: the shell and the all-page SSR build are serial there, while the default shards both client and server bundles in parallel.

## Compatibility

| VitePress | Bundler | Status |
| --- | --- | --- |
| 1.6.x | Vite 5 / 6 (Rollup) | fully supported |
| 2.0.0-alpha.x | Vite 8 (Rolldown) | supported, verified end-to-end |

The sharding pipeline is identical on both. Rolldown rejects Rollup-only options, so `fastChunks`, `rollupCache` and the cross-build transform cache are skipped automatically on 2.x; each shard's bundle builds faster there. The Shiki cache is keyed by the resolved VitePress and Shiki versions, so a 1.x cache is never served to 2.x, or the reverse.

VitePress 2 is still alpha. Sites whose theme imports APIs removed in 2.x (for example `useSidebar` from `vitepress/theme`) need a small compatibility shim in the site itself; that is independent of this package.

Measured on the reference site (1300+ pages, 8 logical cores / 24 GB):

| | Stock | 4 workers |
| --- | ---: | ---: |
| VitePress 1.6.4, Shiki | 330 s | 62–89 s |
| VitePress 2.0.0-alpha.21, Shiki | 311 s | 89–103 s |

The 2.x renderer is asynchronous and its Shiki integration is slower per page, so absolute times are higher; the speed-up still holds. On 2.x the remaining fixed cost is the per-shard Rolldown bundle, which is now roughly half of the wall clock.

### VitePress 2 (alpha)

| Configuration | Cold build | Speed-up |
| --- | ---: | ---: |
| Stock VitePress 2.0.0-alpha.21 | 311 s | 1× |
| **4 workers, Shiki (default)** | **89–103 s** | **3.0–3.5×** |
| 4 workers, highlight.js | 111 s | 2.8× |

`--hljs` is not automatically faster on 2.x: whether highlight.js or Shiki 4 wins depends on the languages a site actually uses.

## Usage

```bash
vitepress-fast [options]
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-h, --help` / `-v, --version` | — | Print help or version and exit (does not load VitePress) |
| `--root <dir>` | `./docs` | VitePress site root (the directory containing `.vitepress`) |
| `--workers <n>` | auto | Number of render processes |
| `--hljs` | off | Render code with highlight.js instead of Shiki |
| `--no-highlight` | off | Escape fenced code as plain text |
| `--no-shard` | off | Single-process path with parallel client/server bundling |
| `--shard` / `--no-shared` | off | Legacy per-shard bundling (faster, but cross-shard SPA navigation is unsafe) |
| `--save-shiki-cache` | off | Persist rendered Shiki blocks for later builds |
| `--cache-transforms` / `--no-cache-transforms` | on | Cache Markdown→Vue transforms between builds (see [Transform cache](#transform-cache)) |
| `--html-cache` | off | Reuse rendered HTML for pages whose source is unchanged |
| `--cache-dir <dir>` | `node_modules/.cache/vitepress-fast` | Where transform, Shiki, HTML and search caches live |
| `--cache-max-entries <n>` | `50000` | Hard cap on transform-cache entries |
| `--cache-max-html-generations <n>` | `0` | Keep at most N HTML cache generations after a build (0 disables pruning; the current generation is always kept) |
| `--shared` | on | Bundle once and render shards from it (default; keeps a single client runtime so SPA navigation works) |
| `--externalize` | off | Experimental: client shell once + per-shard page chunks + SSR (implies `--shared`) |
| `--no-parallel` | off | Disable the parallel client/server patch |
| `--no-fast` | off | Disable plugin build-time optimizations (cache wrappers, tree-shaking tweaks, fast Git timestamps) |
| `--no-treeshake` | off | Skip Rollup tree-shaking (faster shell bundle; may enlarge JS on some sites) |
| `--concurrency <n>` | VitePress default | SSR render concurrency |
| `--profile` | off | Print per-hook timings |
| `--report <file>` | — | Write a machine-readable JSON build summary |
| `--check-links` | off | Fail the build when a page links to a missing page |
| `--check-anchors` | off | Also validate `#fragment` targets (implies `--check-links`) |
| `--check-assets` | off | Also validate local `img` / `script` / asset `link` targets |
| `--limit <n>` | `0` | Build only the first N pages (smoke tests) |
| `--keep` | off | Keep the per-shard directories |
| `--no-merge` | off | Stop after the shards finish |
| `--search-index <file>` | — | Reuse a specific search index file |
| `--out-dir <dir>` | site config | Write the merged result somewhere else (A/B comparisons) |
| `--repo <dir>` | cwd | Repository root used for snapshots |
| `--snapshot` / `--no-snapshot` | off | Restore or ignore a local build snapshot |
| `--save-snapshot` | off | Save the current `dist/` as a snapshot |
| `--snapshot-dir <dir>` | `<package>/snapshot` | Snapshot location |
| `--force` | off | Ignore an existing snapshot |

Snapshots are keyed by the build variant: `--limit`, the highlighter,
tree-shaking, `--no-fast`, `--no-parallel`, single/shared/sharded/externalized
mode, and a custom `--search-index` all invalidate a snapshot produced by a
different variant. A snapshot directory must be empty or contain a valid
snapshot; otherwise `--save-snapshot` refuses to replace it. Saving and restoring take a sibling `<snapshot-dir>.lock` so two builds cannot interleave their copies; a lock older than ten minutes is treated as stale. Snapshot hits still
run `--check-links` / `--check-anchors` / `--check-assets` when requested.

Environment variables:

| Variable | Effect |
| --- | --- |
| `VITEPRESS_FAST_WORKERS` | Worker count when `--workers` is absent |
| `VITEPRESS_FAST_CACHE_DIR` | Cache location (same as `--cache-dir`) |
| `VITEPRESS_FAST_CACHE_MAX_ENTRIES` | Transform-cache entry cap |
| `VITEPRESS_FAST_DEBUG` | Print cache hit/miss counters and hook details |
| `VITEPRESS_FAST_SHIKI_CACHE_SAVE=1` | Same as `--save-shiki-cache` |
| `VITEPRESS_FAST_SHIKI_CACHE_OUT` | Where a worker writes its cache part (internal) |
| `VITEPRESS_FAST_TMP` | Directory for shard temp trees (default `<cwd>/.build-tmp`) |
| `VITEPRESS_FAST_SERIAL_INDEX=1` | Serialize the precompute fallback (only with `PRECOMPUTE_INDEX`) |
| `VITEPRESS_FAST_PRECOMPUTE_INDEX=1` | Use the old render-based search precompute instead of deriving it from the rendered HTML |
| `VITEPRESS_FAST_EXTERNALIZED=1` | Alias for `--externalize` |
| `VITEPRESS_FAST_BALANCE=1` | Fall back to balancing shards by page size when no measured cost data exists |
| `VITEPRESS_FAST_ROUND_ROBIN=1` | Force round-robin page assignment (ignore measured costs) |

## Syntax highlighting

**The default is VitePress' own Shiki output, untouched.** VitePress creates a Shiki highlighter in `resolveConfig` with `github-light` / `github-dark` themes and a set of `@shikijs/transformers` (notation diff, focus, highlight, error levels). `vitepress-fast` leaves that path exactly as it is, so the generated code blocks are byte-identical to a stock build, including `[!code focus]` and `[!code ++]` line effects.

<img src="assets/highlight-modes.svg" alt="Three highlighting modes: Shiki by default, highlight.js with --hljs, and plain text with --no-highlight" width="880">

| Mode | Flag | Output | When to use |
| --- | --- | --- | --- |
| Shiki | *(default)* | `class="shiki ... vp-code"`, `--shiki-light/dark` variables | Always, unless you need the last few seconds |
| highlight.js | `--hljs` | `class="hljs-*"` spans, global CSS file | Large sites where build time matters more than the exact palette |
| Plain | `--no-highlight` | `<pre><code class="language-*">` | Constrained CI, or sites with no code samples |

`--hljs` requires `highlight.js` to be installed in the project:

```bash
npm install -D highlight.js
```

It removes the `[!code ...]` marker comments correctly (they never leak into the output) but cannot reproduce line-level focus/diff styling, because that is a Shiki transformer feature.

Shiki is the slow part of a large build: tokenising every fence through TextMate grammars costs roughly 20 seconds on the reference site. If your snippets change rarely, `--save-shiki-cache` records the rendered HTML in `node_modules/.cache/vitepress-fast/shiki-cache.json.gz` and later builds reuse it:

```bash
vitepress-fast --save-shiki-cache   # authoring run, refreshes the cache
vitepress-fast                      # normal run, reads the cache
```

The cache is keyed by `(code, language, attributes, VitePress version, Shiki version, theme)`, so editing a snippet simply misses. Delete the file to start over.

## HTML cache

`--html-cache` stores each page's rendered HTML under `<cache-dir>/html/` and skips SSR when the page source and every output-affecting input are unchanged. It works on the default shared bundle, the legacy `--shard` path and `--no-shard` (the single-process path combines it with the parallel client/server patch); on VitePress 2 / Rolldown it prints `html cache: disabled` and falls back to a normal build.

A cache hit is not a blind file copy. The cached page is keyed by:

- the page's Markdown source;
- VitePress, plugin, Git HEAD and `package.json` versions;
- `base`, `cleanUrls`, `assetsDir`, `mpa` and `srcDir`;
- the highlight mode (`shiki` / `hljs` / `none`) and tree-shaking setting;
- the complete `.vitepress` config/theme tree and any `configDeps` imported from outside it.

On a hit the build rewrites the app/style/font URLs, the `modulepreload` list, the inline page hash map, the metadata script and the footer Build Time, and restores social icons from the stored markup so `vp-icons.css` stays complete. Everything else is byte-identical to a fresh render (the test suite compares a fresh build, the first cache write and a second cache hit). Pages without a source file, such as the synthetic `404.html`, are always rendered normally.

The cache is opt-in because it skips VitePress' SSR hooks. If your theme injects request-specific or time-specific HTML in `transformHtml` / `postRender`, leave it off. Internal link and anchor checks still read the final `dist/`, so `--check-links --check-anchors` work with cached pages.

Old cache generations are not deleted automatically unless you opt in with `--cache-max-html-generations <n>`: after a successful build the plugin keeps the current generation plus the newest remaining ones, and never touches transform, Shiki or search-index caches. `cache prune` provides the same policy as a standalone command. Inspect and clean them with the built-in cache commands:

```bash
vitepress-fast cache info                 # files, bytes, HTML generations, sizes and ages
vitepress-fast cache info --json          # machine-readable
vitepress-fast cache prune --html-keep 3  # keep the 3 newest HTML generations
vitepress-fast cache prune --html-keep 0 --dry-run  # show what would be removed
vitepress-fast cache prune --html-keep 1 --current-fp <hash>  # never remove this generation
vitepress-fast cache clean --html-only    # drop only html/ (other files are left alone)
vitepress-fast cache clean                # drop the whole vitepress-fast cache
```

All three commands accept `--cache-dir <dir>`; `cache info` exits 0 even when the directory does not exist yet and lists unknown entries inside `html/` so a stale or hand-made directory is visible in both text and `--json` output. `cache clean` refuses a directory that contains non-cache files unless you add `--force`, so a mistyped cache path cannot delete a project folder; it also refuses a symlinked cache root or `html/` directory rather than following it out of the cache. `--html-only` only touches `html/`, so unrelated files in the cache root do not block it, while unknown entries inside `html/` are refused unless you pass `--force`. `cache prune` applies the same guard before deleting HTML generations, so point it at a real cache directory (or pass `--force` deliberately); it uses the file modification times to keep the newest generations and leaves transform, Shiki and search-index caches untouched. `--html-keep 0` removes every HTML generation, while `--dry-run` previews the deletions without touching the disk. When another process may still use a cache generation, pass its fingerprint (or 16-character prefix) as `--current-fp <hash>`; that generation is never removed.

Every build with `--html-cache` logs `hit`/`miss`/`saved` counts, aggregated across render workers on the parallel paths. `--report <file>` also records them as `htmlCacheStats: {hits, misses, saves, hitRate}`, so CI can track cache effectiveness without parsing logs; `htmlCacheActive` distinguishes a requested cache from one that was actually applied after patching.

## Transform cache

VitePress transforms every Markdown page into a Vue SFC twice per shard: once for the client bundle and once for the server bundle. The transform cache keeps that result keyed by `(page path, source, config fingerprint, highlighter)`:

- the server build reuses the client build's Markdown/Vue output **in the same process**, so even a cold build skips half of the page transforms;
- later builds reuse the gzipped file in `node_modules/.cache/vitepress-fast/transform-cache.json.gz`, so a warm build skips them entirely.

Each shard writes its own cache part (flagged dirty); the parent unions all parts in a single read/write once every worker has exited, so four workers never clobber a single file and the whole cache is gunzipped and re-gzipped only once instead of once per shard. The fingerprint includes the highlighter mode, so switching `--shiki` / `--hljs` / `--no-highlight` can never serve stale HTML. The cache is capped at 50 000 entries by default (`--cache-max-entries` / `VITEPRESS_FAST_CACHE_MAX_ENTRIES`) so a very large site cannot grow it without bound.

The cache lives outside the installed package, so `npm ci` and package upgrades no longer wipe it. Point it elsewhere with `--cache-dir` or `VITEPRESS_FAST_CACHE_DIR`; an existing `node_modules/vitepress-fast/cache` is still read once after upgrading.

Measured on a 400-page subset with one worker:

| Cache | Cold build |
| --- | ---: |
| off (`--no-cache-transforms`) | 157 s |
| on, empty file | 86 s |
| on, warm file | 49 s |

On the full site with four workers, a warm cache cuts about a third of the CPU per shard (66–77 s vs 102–116 s); a cold cache saves a smaller amount by reusing the client build's transforms in the server build. The output is byte-identical with and without the cache (`bodyDiff 0`, `codeBlockDiff 0`).

In CI, restore `node_modules/.cache/vitepress-fast/transform-cache.json.gz` between runs to get the warm behaviour; it is keyed by the resolved config and theme, so a stale cache is ignored rather than reused incorrectly.

Disable it with `--no-cache-transforms` when debugging a transform.

## How sharding works

1. `shard-build.mjs` resolves the site config once and reads the full page list.
2. Pages go to the lightest shard first: the first build is round-robin, later builds use measured per-page cost (LPT). Set `VITEPRESS_FAST_ROUND_ROBIN=1` to force the old order.
3. Each worker calls VitePress' own `build()` with a filtered `pages` array. It bundles the client and server for its subset and writes to its own directory.
4. The search index is produced once for the whole site (see below) and injected into every worker, so search covers all pages even though no worker sees all pages.
5. `shard-merge.mjs` hard-links the shard trees into `dist/`, unions `hashmap.json`, rewrites the metadata chunk, and rewrites each page's inline `window.__VP_HASH_MAP__` so client-side navigation can resolve every page even on the legacy path.
6. Shard directories are deleted in a detached process after the timer stops, so cleanup never shows up in the measured build time.

Pass `--check-links` to validate internal links after the build: it scans the `<main>` region of every page (so language switchers and theme navigation do not produce false positives), understands `base`, `cleanUrls`, anchors and relative links, and exits non-zero on the first dead page link. Add `--check-anchors` to resolve `#fragment` targets against the generated HTML as well; it reports broken links and broken anchors separately in the `links` section. Add `--check-assets` to verify local `<img src>`, `<img srcset>`, `<script src>`, media `src`, image `<input src>`, `<embed>`, `<object data>` and asset `<link href>` (stylesheet, icon, preload, manifest) references across the whole document, including the head; external, `data:` and other scheme URLs are skipped. `verify-shard.mjs` runs the same check and supports `--check-anchors` and `--check-assets` (`--no-links` skips it).

Public files are linked into `dist/` once, in the parent, while the workers render; the shards themselves do not copy or link `public/`.

## How many workers

The worker count is derived from the machine, not hard-coded:

```
workers = clamp( floor(logical cores / 2), 1, 6 )
workers = min(workers, floor(available RAM in GB / 3))   # VitePress 1.x
workers = min(workers, floor(available RAM in GB / 4))   # VitePress 2.x
```

Half the cores are left for the parent process, the merge, the OS and whatever else is running. The cap of 6 exists because each shard is a full Node process that re-bundles the app shell; past a certain point the fixed per-shard cost dominates. Measured on 8 cores: 4 workers was the fastest, 5 was slower.

Inside containers the count follows the **cgroup** CPU and memory limits (v2 `cpu.max`/`memory.max`, v1 equivalents), not the host's core count. A CI pod limited to 2 cores on a 64-core runner now picks 2 workers instead of 6 and does not get OOM-killed; the startup line says `cgroup 2` when a limit was applied.

| Machine | Auto workers |
| --- | ---: |
| 2 cores / 8 GB | 1 |
| 4 cores / 16 GB | 2 |
| 8 cores / 24 GB | 4 |
| 16 cores / 32 GB | 6 |

Override order: `--workers N` > `VITEPRESS_FAST_WORKERS` > auto. The startup log always says where the number came from:

```
[vitepress-fast] sharded build: 4 workers — auto: 8 cores, 24 GB RAM, highlight shiki (default)
```

On a 2-core CI container the build degrades to the single-process path automatically; there is nothing to configure.

## The search index

A shard only sees its own pages, so it cannot build a complete local-search index. Instead:

- Every page is already rendered to Markdown HTML while the shard bundles it. A separate process builds the index from those captures **while the workers are still bundling SSR data and rendering**, so the index build is off the critical path.
- The client bundle is built with a tiny placeholder (one key per locale); after the shards finish, the real index replaces those `@localSearchIndex*` chunks in `dist/` and is saved to `node_modules/.cache/vitepress-fast/search-index.json`.
- A SHA-256 fingerprint of every `.md` file, the resolved config and the theme directory is stored next to it in `search-index.meta.json`. Later builds reuse the packaged index while none of those inputs changed.
- If anything changed, the index is rebuilt from the new rendered HTML. It is always complete, so search never returns partial results.

`VITEPRESS_FAST_PRECOMPUTE_INDEX=1` falls back to the older render-based precompute (useful for comparison); add `VITEPRESS_FAST_SERIAL_INDEX=1` to make that fallback generate the index before the workers start.

The index file is a cache, not a shipped artifact: it lives under `node_modules/.cache`, so `npm pack` never sees it, and a fresh install simply generates it on first use.

## What stays the same

- **Page content.** Rendered body text is identical to a stock build. In the default Shiki mode, the `<pre>` blocks are byte-identical too.
- **Search.** One index covering every page and locale, same fields and same results.
- **Navigation.** `hashmap.json` contains every page, so client-side routing works across shard boundaries.
- **Assets.** Every `src`/`href` that points into `assets/` resolves; public files are hard-linked, not copied.
- **Markdown and theme.** No source file is rewritten. The plugin only changes build-time behavior.

## Verifying a build

The repository ships a checker that compares a built `dist/` against a reference build:

```bash
# 1. reference: stock build, then move the result aside
npx vitepress build docs
mv docs/.vitepress/dist .reference

# 2. the build you want to check
npx vitepress-fast

# 3. compare
node node_modules/vitepress-fast/verify-shard.mjs \
  --out docs/.vitepress/dist \
  --baseline .reference
```

It reports:

| Check | Meaning |
| --- | --- |
| `html`, `pages` | Output file count and `hashmap.json` entry count |
| `bodyDiff` | Pages whose visible text differs from the reference |
| `codeBlockDiff` | Pages whose `<pre>` markup differs |
| `missingRefs` | HTML asset references with no file behind them |
| `links` | Internal links checked, and how many were broken; with `--check-anchors`, anchor targets are counted separately; with `--check-assets`, asset references are too |
| `searchChunks` | Size of the per-locale search chunks |
| `pagesWithShiki` / `pagesWithHljs` | Which highlighter actually produced the markup |

On the reference site: 1300+ HTML files, 1300+ pages, 0 text diffs, 0 code-block diffs, 66000+ asset references and 0 missing.

### Looking at a build

The package includes a tiny dependency-free static server, so you can inspect a build without installing anything:

```bash
npx vitepress-fast serve --dir docs/.vitepress/dist --port 4173
```

It serves `HEAD` without a body, honours single-range `Range` requests (`206` / `416` with `Content-Range`) for video and font previews, returns a weak `ETag`, `Last-Modified`, and `304` for matching `If-None-Match` or `If-Modified-Since` requests, redirects `/dir` to `/dir/` while keeping the query string and the configured base prefix, rejects methods other than `GET` / `HEAD` with `405` and `Allow: GET, HEAD`, and never treats `/documents` as a prefixed `/docs` path.

To compare two highlighters side by side, build them into separate directories and serve both:

```bash
npx vitepress-fast --out-dir .compare/shiki
npx vitepress-fast --hljs --out-dir .compare/hljs
npx vitepress-fast serve --dir .compare/shiki --port 4173
npx vitepress-fast serve --dir .compare/hljs --port 4174
```

`list-code-pages.mjs` prints every page that contains fenced code, which is handy for spot-checking:

```bash
node node_modules/vitepress-fast/list-code-pages.mjs --root docs --out code-pages.txt
node node_modules/vitepress-fast/list-code-pages.mjs --root docs --json
```

The JSON form adds block counts, languages and `[!code ...]` marker counts per page.

## FAQ

**Do I have to change my VitePress config?**
No. The CLI resolves your existing config and applies its hooks after resolution. If you prefer the plugin form, see [Programmatic use](#programmatic-use).

**Does it work with locales, `base`, `cleanUrls` and `rewrites`?**
Yes. Page splitting uses the resolved page list, and the search index is built from the resolved config, so rewrites and locales are already applied.

**Why is the first build slower than the second?**
The first build generates the search index and, if you passed `--save-shiki-cache`, fills the Shiki cache. Both are one-time costs.

**Why not one worker per core?**
Because a shard is a full Node process with its own bundle and V8 heap. Beyond roughly half the cores, memory pressure and garbage collection cost more than the extra parallelism buys.

**Why not VitePress 2 / Rolldown?**
We do support it — see [Compatibility](#compatibility). Rolldown makes bundling faster, but page rendering is still single-threaded, so the speed-up still comes from sharding. On 2.x each worker's bundle step is faster, which trims the fixed cost that currently limits the worker count.

**Can I use it on a site with a custom `markdown.highlight`?**
Yes. In Shiki mode the custom function is left alone. `--hljs` replaces it with highlight.js; `--no-highlight` replaces it with an escape-only function.

**Does the output work with any static host?**
Yes. The result is a normal VitePress `dist/` — same files, same routing, same assets.

## Programmatic use

The CLI is the supported path, but the plugin can be registered directly:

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

Options:

| Option | Default | Meaning |
| --- | --- | --- |
| `fast` | `true` | Master switch; `false` disables every build-time shortcut (an explicit `highlight` / `treeshake` still applies) |
| `highlight` | `'shiki'` | `'shiki'`, `'hljs'` or `'none'` |
| `fastChunks` | `true` | Faster manual-chunks graph traversal |
| `noCompressedSize` | `true` | Skip gzip size reporting |
| `fastGit` | `true` | One `git log` call for all `lastUpdated` values |
| `treeshake` | `true` | Enable Rollup tree-shaking; `false` skips it |
| `shikiCache` | `true` | In-memory + optional file cache for Shiki output |
| `saveShikiCache` | `false` | Write the Shiki cache to disk |
| `hardlinkPublic` | `true` | Hard-link `public/` instead of copying |
| `cacheTransforms` | `true` | Reuse Vite transform results between builds |
| `concurrency` | `0` | `buildConcurrency` override |

For a sharded build from your own script, call `applyToSiteConfig(siteConfig, options)` inside `onAfterConfigResolve`, or just spawn the CLI. TypeScript declarations ship in `index.d.ts` and cover every option.

## License

[MIT](LICENSE)