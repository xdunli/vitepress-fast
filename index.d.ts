import type { Plugin, UserConfig } from 'vite'
import type { SiteConfig } from 'vitepress'

export interface VitepressFastOptions {
  /** Master switch for the build-time optimizations. Default true. */
  fast?: boolean
  /** 'shiki' (VitePress default), 'hljs' or 'none'. */
  highlight?: 'shiki' | 'hljs' | 'none'
  /** Legacy alias for `highlight: 'hljs'`. */
  fastHighlight?: boolean
  /** Cache Markdown->Vue transforms between builds. Default true. */
  cacheTransforms?: boolean
  /** Hard cap on cached transform entries. Default 50000. */
  cacheMaxEntries?: number
  /** Write only this worker's new entries (shard mode). Default false. */
  cacheDelta?: boolean
  /** Explicit transform-cache file (defaults to node_modules/.cache). */
  cacheFile?: string
  /** Warm the Shiki cache from disk. Default true. */
  shikiCache?: boolean
  /** Write the Shiki cache for the next build. Default false. */
  saveShikiCache?: boolean
  /** Use the Git timestamp map instead of `lastUpdated: true`. Default true. */
  fastGit?: boolean
  /** Split client chunks by app/theme/framework. Default true. */
  fastChunks?: boolean
  /** Reuse Rollup's cache between builds. Default false. */
  rollupCache?: boolean
  /** Disable the gzip size report. Default true. */
  noCompressedSize?: boolean
  /** Minify CSS with esbuild instead of lightningcss. Default true. */
  cssMinify?: boolean
  /** Hard-link `public/` instead of copying. Default true. */
  hardlinkPublic?: boolean
  /** Enable Rollup tree-shaking. Default true; false skips it. */
  treeshake?: boolean
  /** Keep client chunk names stable across builds. Default false. */
  stableChunks?: boolean
  /** Fast static replacement for the default theme. Default false. */
  fastStatic?: boolean
  /** Extra SSR packages to bundle (rarely needed). */
  ssrNoExternal?: string[]
  /** SSR render concurrency (VitePress default when 0). */
  concurrency?: number
  /** Print per-hook timings. Default false. */
  profile?: boolean
}

export declare function vitepressFast(options?: VitepressFastOptions): Plugin
export declare function applyToSiteConfig(
  siteConfig: SiteConfig,
  options?: VitepressFastOptions
): void
export declare function linkPublicDir(
  src: string,
  dest: string
): Promise<{ linked: number; copied: number }>

export default vitepressFast

export type { Plugin, UserConfig }
