import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import Layout from './Layout.vue'
import Landing from './components/Landing.vue'

import './tokens.css'
import './site.css'
import './landing.css'

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app, router }) {
    app.component('Landing', Landing)
    if (typeof document === 'undefined') return
    const bar = document.createElement('div')
    bar.className = 'route-progress'
    document.body.appendChild(bar)
    router.onBeforeRouteChange = () => {
      bar.className = 'route-progress'
      void bar.offsetWidth
      bar.classList.add('is-loading')
    }
    router.onAfterRouteChange = () => {
      bar.className = 'route-progress is-done'
    }
  },
} satisfies Theme
