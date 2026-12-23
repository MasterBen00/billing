import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import './style.css'
import App from './App.vue'
import Landing from './pages/Landing.vue'

const title = (text: string) => ({ title: text })
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: Landing },
    {
      path: '/app',
      component: () => import('./pages/Shell.vue'),
      children: [
        { path: '', component: () => import('./pages/Overview.vue'), meta: title('Overview') },
        { path: 'customers', component: () => import('./pages/Customers.vue'), meta: title('Customers') },
        { path: 'customers/:id', component: () => import('./pages/Customer.vue'), meta: title('Customer') },
        { path: 'plans', component: () => import('./pages/Plans.vue'), meta: title('Plans') },
        { path: 'invoices', component: () => import('./pages/Invoices.vue'), meta: title('Invoices') },
        { path: 'invoices/:id', component: () => import('./pages/Invoice.vue'), meta: title('Invoice') },
        { path: 'ledger', component: () => import('./pages/Ledger.vue'), meta: title('Ledger') },
        { path: 'webhooks', component: () => import('./pages/Webhooks.vue'), meta: title('Webhooks') },
        { path: 'team', component: () => import('./pages/Team.vue'), meta: title('Team') },
        { path: 'audit', component: () => import('./pages/Audit.vue'), meta: title('Audit log') },
        { path: 'developers', component: () => import('./pages/Developers.vue'), meta: title('Developers') },
      ],
    },
    { path: '/account', component: () => import('./pages/Account.vue'), meta: title('Account') },
    { path: '/docs', component: () => import('./pages/Docs.vue'), meta: title('API documentation') },
    { path: '/portal', component: () => import('./pages/Portal.vue'), meta: title('Your billing') },
    { path: '/join', component: () => import('./pages/Join.vue'), meta: title('Join a team') },
    { path: '/:path(.*)*', redirect: '/' },
  ],
  scrollBehavior: (to, from, saved) => saved ?? (to.hash && to.path !== '/portal' && to.path !== '/join' ? { el: to.hash } : to.path === from.path ? undefined : { top: 0 }),
})
router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title as string} · Ledgerline` : 'Ledgerline · Subscription billing you can fast-forward'
})
// After a deploy, a tab that was already open asks for page files that are gone. A full load gets the new ones.
// Not on the first page, where trying again would never end.
router.onError((_error, to) => { if (router.currentRoute.value.matched.length) location.assign(to.fullPath) })
createApp(App).use(router).mount('#app')
