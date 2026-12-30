import { createMemoryHistory, createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import StartView from '@/views/StartView.vue'
import { staticKey } from '@/lib/http'

/** A saved copy is opened from a file:// URL, where only hash routes work. A file preview may show it in a page without
 *  an address of its own (about:srcdoc, about:blank), where the browser refuses those too: keep the route in memory. */
function savedCopyHistory() {
  try {
    history.replaceState(history.state, '', location.hash || '#/')
    return createWebHashHistory()
  } catch {
    return createMemoryHistory()
  }
}

export default createRouter({
  history: staticKey ? savedCopyHistory() : createWebHistory(),
  routes: [
    staticKey ? { path: '/', redirect: `/review/${staticKey}` } : { path: '/', name: 'start', component: StartView },
    { path: '/review/:key', name: 'review', component: () => import('@/views/ReviewView.vue') },
  ],
})
