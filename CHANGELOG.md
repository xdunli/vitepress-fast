# Changelog

All notable changes to this project will be documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
semantic versioning.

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

