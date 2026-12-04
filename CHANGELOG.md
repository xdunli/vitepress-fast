# Changelog

All notable changes to this project will be documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
semantic versioning.

## [0.8.0] - 2026-12-04

### Changes

- fix: do not fail a successful build when the shiki cache cannot be merged
- fix: never clean cache through a symlink
- fix: refuse a symlinked HTML cache generation
- fix: reject the empty bytes range instead of serving one byte
- fix: reject a serve root that is not a directory
- fix: normalise HTML cache fingerprints to lowercase
- feat: protect a specific HTML generation in cache prune
- feat: check local asset references with --check-assets
- fix: honor explicit highlight, treeshake and concurrency under --no-fast
- feat: check video poster references as assets
- feat: send X-Content-Type-Options from the preview server
- docs: mention asset counts in the report table
- fix: never wipe a cached hash map with an empty renderer map
- refactor: centralize the link-check request predicate
- feat: follow link imagesrcset candidates when checking assets
- fix: serialise snapshot saves with a sibling lock
- fix: serialise snapshot restores with the same lock
- feat: surface unknown html cache entries in cache info
- fix: clean up snapshot lock when writing its owner fails
- test: cover stale snapshot lock reclamation
- feat: enable asset checks in verify-shard
- fix: replace symlinked dirs while linking public files
- fix: do not follow symlinked destinations in linkTree
- fix: refuse a symlinked HTML cache root
- fix: keep served files inside the real root after symlinks
- fix: refuse filesystem roots in snapshot paths
- fix: retry snapshot lock when the owner releases it
- feat: check image inputs, embeds and object data assets

## [0.7.0] - 2026-12-04

### Changes

- fix: keep shard hash maps safe from __proto__ keys
- fix: keep the first 404 emitted by any shard
- fix: remove transform cache temp files after a failed save
- fix: treat shard cache dirty markers as known cache entries
- fix: harden shard cache merges and temp writes
- fix: write the shared search index atomically
- fix: copy externalized page outputs from their own shard
- fix: check unquoted href attributes
- docs: clarify the treeshake option
- fix: clean up Shiki cache temp files on write failure
- fix: reject overlapping snapshot and output paths
- fix: protect the snapshot from an overlapping restore output
- fix: refuse to link public files into their own tree
- fix: include --no-merge in the snapshot variant key
- fix: report HTML cache as off under --no-fast
- fix: keep dollar sequences in merged page hash maps
- fix: clean up search index temp files and page maps
- fix: skip missing pages during search precompute
- fix: tolerate concurrent HTML cache patch creation
- fix: clean up worker capture and page-cost temp files
- fix: normalize a base without a leading slash in link checks
- fix: refuse to prune an HTML cache with unknown entries
- fix: only mark shard transform caches as dirty
- fix: match unquoted anchor ids in link checks
- fix: never prune HTML generations through a symlink
- fix: refresh the inline page hash map on an HTML cache hit
- docs: note inline hash map refresh in HTML cache hits

## [0.6.0] - 2026-12-04

### Changes

- fix: remove temporary HTML cache files after a failed save
- refactor: keep all cache-clean guards in one place
- fix: skip anchor validation for non-HTML targets
- test: cover a base without a trailing slash
- fix: honor the fast option as a master switch
- fix: keep shard workers fast unless --no-fast is requested
- fix: stamp a restored snapshot with the current build time
- docs: document the programmatic fast switch
- fix: resolve a bare base URL and duplicate slashes in links
- fix: encode pathname characters in serve redirects
- fix: cap worker counts from the environment
- fix: decode HTML entities before splitting link separators
- fix: remove temporary stats files after a failed write
- fix: replace stale public entries instead of failing the build
- fix: replace stale public files that block a directory
- fix: keep snapshot pages when a build-time rewrite fails
- fix: normalize a serve base without a leading slash
- fix: make parallel build work directories unique per process
- fix: reject invalid HTML cache fingerprints
- fix: run link checks on snapshot hits and saves
- fix: normalize a current HTML fingerprint with a trailing slash
- test: cover link checks on a snapshot hit
- fix: key snapshots by the CLI build variant
- fix: report the limited page count for smoke builds
- test: assert the limited page count on a snapshot hit
- fix: refuse to overwrite a non-snapshot directory
- fix: write build reports atomically
- fix: warn when the build report cannot be written
- fix: distinguish single-process snapshots from shared ones
- fix: include a custom search index in the snapshot key
- docs: document snapshot variants and latest safety fixes

## [0.5.0] - 2026-12-04

### Changes

- fix: evict superseded HTML cache entries for changed pages
- fix: report whether the HTML cache actually became active
- fix: keep builds running when the HTML cache is unavailable
- fix: make HTML fingerprint input order deterministic
- fix: check single-quoted anchors in link validation
- fix: narrow cache cleaning to known cache files
- fix: refuse to prune a non-cache directory without --force
- fix: do not report an inactive HTML cache as active
- fix: treat build time replacement text literally
- fix: avoid replacement-pattern expansion in cached HTML rewrites
- fix: skip automatic pruning when the HTML cache did not run
- docs: document cache prune --force
- fix: only rewrite the footer when restoring snapshot build time
- fix: detect build time only inside the footer
- docs: list prune safety flags in the short help
- fix: evict stale HTML revisions when a cache hit is served
- fix: refuse unknown entries inside the HTML cache on clean
- fix: treat only fingerprint-named directories as HTML generations
- fix: pass one build time to every parallel HTML cache
- test: use a fingerprint-shaped stale HTML generation
- fix: rewrite HTML cache URLs for custom assets directories
- fix: split link query and fragment before decoding
- fix: avoid prototype pollution from cache entry names
- fix: refuse unknown empty directories when cleaning the cache
- fix: scope cached app and style URL rewrites to the assets directory
- fix: make serve path containment work at filesystem roots
- fix: normalize cached base URLs and complete preview MIME types

## [0.4.0] - 2026-12-04

### Changes

- fix: run test files without shell globs on Node 20
- perf: move build caches out of the package and honour cgroup limits
- feat(cli): add help, reports and link checks; serve HEAD and Range
- fix: hard-link snapshot restores, fingerprint theme config and complete inline hash maps
- test: add fixtures, type declarations, CI matrix and refreshed docs
- feat: extend the HTML cache to every build path
- fix: create the public output directory before linking
- feat: fingerprint config dependencies and generated HTML head
- fix: keep --no-treeshake when --no-fast is used
- feat: report HTML cache generations and allow html-only cleanup
- docs: describe cache generation sizes and html-only cleanup
- fix: refuse to clean a cache path that is a file
- test: make the public linker check portable
- perf: ignore public assets in the HTML cache fingerprint
- feat: add cache prune for old HTML generations
- feat: support ETag revalidation in the preview server
- chore: pluralize cache prune output
- feat: prune old HTML generations after builds
- feat: honour If-Modified-Since in the preview server
- feat: add a dry-run mode to cache prune
- test: cover cache prune dry-run
- fix: keep builds successful when automatic cache pruning fails
- feat: send Last-Modified and show cache generation ages
- feat: track and log HTML cache hit, miss and save counts
- feat: report HTML cache statistics across parallel workers
- fix: only rewrite the footer Build Time on HTML cache hits
- fix: decode numeric HTML entities when checking anchors
- fix: invalidate HTML cache when local source components change
- feat: include HTML cache hit rate in build reports
- fix: protect the current HTML generation during automatic pruning

## [0.3.0] - 2026-12-03

### Changes

- fix(build): default to shared bundle to keep SPA navigation working
- fix(build): abort capture polling when a shard worker fails
- fix(merge): merge sitemap entries from all shards
- fix(cli): honor --out-dir in the single-process build path
- fix(serve): handle stream errors when a static file disappears
- fix(search): surface missing captures instead of silently indexing
- fix(cache): include all files when srcDir is repo root
- perf(cache): write only delta entries from shard workers
- fix(cache): derive plugin cache tag from package version
- fix(serve): require path boundary when stripping base prefix
- fix(cache): hash full internal chunk source and write atomically
- fix(verify): fail on missing baseline and guard malformed output
- fix(search): never cache a partial rebuilt index
- fix(build): stop sibling workers on first failure
- fix(search): index heading-only sections and correct breadcrumbs
- fix(build): clean shared temp dir on early pipeline failures
- fix(profile): only wrap hooks the plugin actually defines
- fix(build): scope cacheDir patch to resolveViteConfig
- docs: describe shared-bundle default and legacy shard flags
- fix(search): include site config in index cache fingerprint
- fix(build): preserve chunk code for MPA render workers
- fix(cli): forward --root to sharded build children
- fix(build): carry hljs stylesheet link into shared render workers
- fix(search): skip search:false pages in capture index
- fix(workers): respect cgroup memory limit when sizing auto workers
- fix(build): stop sibling render workers when one fails
- fix(verify): discover footer page instead of hardcoded sample path
- fix(verify): strip site.base from asset refs before existence check
- fix(cli): validate numeric flags and reject flag-like values

## [0.2.0] - 2026-12-03

### Changes

- fix(build): merge theme chunks into framework to avoid circular chunk dependency
- perf(build): balance shards by measured page cost
- perf(build): memoize source fingerprint per build
- perf(cache): write transform cache at gzip level 6
- fix(build): retry dist cleanup on transient Windows lock errors
- docs: document adaptive shard balancing
- fix(build): resolve page cost keys through VitePress rewrite mappings
- perf(build): parallelize source fingerprint file reads
- perf(build): parallelize snapshot fingerprint file reads
- perf(build): parallelize html cache fingerprint file reads
- perf(search): parallelize source file reads in collectDocs
- perf(build): parallelize source fingerprint file reads in shared mode
- perf(build): parallelize sequential shard file reads in merge phase
- perf(snapshot): parallelize rewriteBuildTime file reads
- perf(cache): parallelize shiki cache part reads
- perf(build): merge transform cache parts once after all workers
- perf(build): parallelize public dir hardlinking
- perf(build): deduplicate mkdir calls in shard merge
- perf(build): clear previous dist while shard workers start
- docs: describe deferred cache merge and overlapped dist cleanup
- fix(cache): write merged caches atomically
- perf(cache): skip redundant target read in deferred merge
- perf(build): async remove in public dir linking
- fix(cache): write search index cache atomically
- fix(cache): write page costs atomically
- fix(release): stage npm publish and fix bin path

## [0.1.0] - 2026-12-03

### Changes

- chore: initial commit
- feat(chunks): cheaper manual chunk graph
- feat(profile): build profiling tools
- feat(git): one git log call for lastUpdated
- feat(cache): transform and html page caches
- feat(verify): verify shard output
- feat(search): extract and precompute the search index
- feat(list): list code pages and serve
- feat(build): compatibility layer and workers
- feat(parallel): shard pages across workers
- feat(search): precompute the search index
- feat(build): shared build pipeline
- feat(parallel): shard build and merge
- feat(build): main entry point
- feat(cli): command line interface
- docs: README in English and Chinese
- chore: package metadata
- ci: smoke build and release workflows
- fix(release): look up CI runs without the head_sha filter

