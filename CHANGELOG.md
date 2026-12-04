# Changelog

All notable changes to this project will be documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
semantic versioning.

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

