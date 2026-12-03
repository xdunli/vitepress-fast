import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'Fixture',
  description: 'A small site used by the vitepress-fast integration tests.',
  locales: {
    root: { label: 'English', lang: 'en' },
    zh: { label: '中文', lang: 'zh-CN', link: '/zh/' }
  },
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'Guide', link: '/guide/getting-started' },
      { text: '中文', link: '/zh/' }
    ],
    sidebar: {
      '/guide/': [{ text: 'Guide', items: [{ text: 'Getting started', link: '/guide/getting-started' }] }]
    }
  }
})
