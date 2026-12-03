// Shared source patch for the VitePress `renderPage` HTML cache hook.
//
// Both the single-process build (which already patches a copy of the bundle
// for parallel client/server work) and the legacy shard worker use this so the
// hook behaviour cannot drift between paths.

export function patchHtmlCacheSource(source) {
  if (!source.includes('async function renderPage(')) {
    throw new Error('[vitepress-fast] renderPage layout changed; HTML cache not applied')
  }
  let patched = source.replace('async function renderPage(', 'async function __vpOriginalRenderPage(')
  patched += `
async function renderPage(...args) {
  const config = args[1]
  const page = args[2]
  const cache = config && config.__vpFastHtmlCache
  if (cache) {
    const hit = cache.apply(page, config, {
      result: args[3],
      appChunk: args[4],
      cssChunk: args[5],
      pageToHashMap: args[7],
      metadataScript: args[8],
      additionalHeadTags: args[9],
      usedIcons: args[10]
    })
    if (hit) return
  }
  await __vpOriginalRenderPage(...args)
  if (cache) cache.save(page, config)
}
`
  return patched
}
