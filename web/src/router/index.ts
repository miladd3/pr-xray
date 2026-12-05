import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import HomeView from '@/views/HomeView.vue'
import { staticKey } from '@/lib/http'

export default createRouter({
  // A saved copy is opened from a file:// URL, where only hash routes work.
  history: staticKey ? createWebHashHistory() : createWebHistory(),
  routes: [
    staticKey ? { path: '/', redirect: `/review/${staticKey}` } : { path: '/', name: 'home', component: HomeView },
    { path: '/review/:key', name: 'review', component: () => import('@/views/ReviewView.vue') },
  ],
})
