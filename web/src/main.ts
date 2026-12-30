import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { unpackStatic } from './lib/http'
import '@fontsource-variable/atkinson-hyperlegible-next'
import '@fontsource-variable/atkinson-hyperlegible-mono'
import './assets/tokens.css'
import './assets/base.css'

// If a saved copy can't be unpacked (an old browser), its plain version stays on the page.
unpackStatic().then(() => createApp(App).use(router).mount('#app'))
