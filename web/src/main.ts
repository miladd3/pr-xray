import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { staticKey, unpackStatic } from './lib/http'
import '@fontsource-variable/atkinson-hyperlegible-next'
import '@fontsource-variable/atkinson-hyperlegible-mono'
import './assets/tokens.css'
import './assets/base.css'

async function start() {
  await unpackStatic()
  const app = createApp(App).use(router)
  await router.isReady()
  app.mount('#app')
}

start().catch((e) => {
  if (!staticKey) throw e
  // Mounting replaces the plain version of a saved copy, so when something fails before it, that version stays.
  console.warn('pr-xray: showing the version without code:', e)
})
