import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import StartView from '@/views/StartView.vue'
import { staticKey } from '@/lib/http'

export default createRouter({
  // A saved copy is opened from a file:// URL, where only hash routes work.
  history: staticKey ? createWebHashHistory() : createWebHistory(),
  routes: [
    staticKey ? { path: '/', redirect: `/review/${staticKey}` } : { path: '/', name: 'start', component: StartView },
    { path: '/review/:key', name: 'review', component: () => import('@/views/ReviewView.vue') },
  ],
})
