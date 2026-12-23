<script setup lang="ts">
import { computed, onMounted, provide } from 'vue'
import { useRouter } from 'vue-router'
import { api, chooseWorkspace, current } from '../lib/api'
import { clock, ended, loadMe, me, refresh, role, useData } from '../lib/state'
import { ROLE_NAMES } from '../lib/format'
import ClockBar from '../components/ClockBar.vue'
import LogoMark from '../components/LogoMark.vue'
import TourPanel from '../components/TourPanel.vue'
import { tour } from '../lib/tour'
import ThemeToggle from '../components/ThemeToggle.vue'

const router = useRouter()
const links = [['/app', 'Overview'], ['/app/customers', 'Customers'], ['/app/plans', 'Plans'], ['/app/invoices', 'Invoices'], ['/app/ledger', 'Ledger'], ['/app/developers', 'Developers'], ['/app/webhooks', 'Webhooks'], ['/app/team', 'Team'], ['/app/audit', 'Audit log']] as const
const { data: customers } = useData(api.customers)
const names = computed(() => new Map((customers.value ?? []).map((c) => [c.id, c.name])))
provide('names', names)
onMounted(() => { refresh(); loadMe() })
/** A full load, so nothing from the previous workspace stays on screen. */
function open(id: string) {
  if (id === 'account') return router.push('/account')
  chooseWorkspace(id || null)
  location.assign('/app')
}

const hoursLeft = computed(() => (clock.value ? Math.max(1, Math.round((clock.value.expiresAt - Date.now()) / 3_600_000)) : null))
const touring = computed(() => tour.value !== null && !current)
const used = computed(() => (clock.value ? Math.min(100, Math.round((clock.value.rowsUsed / clock.value.rowsLimit) * 100)) : 0))
</script>

<template>
  <div class="mx-auto max-w-6xl px-4 pb-16 sm:px-6" :class="{ 'pb-80!': touring }">
    <TourPanel v-if="touring && !ended" />
    <header class="flex items-center justify-between gap-4 py-5">
      <RouterLink to="/" class="flex items-center gap-3"><LogoMark /><span class="font-display text-lg font-semibold" :class="{ 'max-sm:sr-only': me?.account }">Ledgerline</span></RouterLink>
      <div class="flex items-center gap-4">
        <p v-if="clock?.saved" class="hidden text-xs text-muted md:block">{{ role ? ROLE_NAMES[role] : '' }} · {{ used }}% of today's changes used</p>
        <p v-else-if="hoursLeft" class="hidden text-xs text-muted md:block">Demo, deleted in {{ hoursLeft }}h · {{ used }}% of its size used</p>
        <button v-if="!current && !touring" class="link text-sm" @click="tour = 0">Tour</button>
        <select v-if="me?.account" class="field btn-sm !w-auto max-w-40" aria-label="Workspace" :value="current ?? ''" @change="open(($event.target as HTMLSelectElement).value)">
          <option v-if="!current || me.demo" value="">Demo</option>
          <option v-for="w in me.workspaces" :key="w.id" :value="w.id">{{ w.name }}</option>
          <option value="account">Account and workspaces…</option>
        </select>
        <RouterLink v-else-if="me" to="/account" class="link text-sm">Sign in</RouterLink>
        <ThemeToggle />
      </div>
    </header>

    <main v-if="ended" class="card mx-auto mt-16 max-w-md p-8 text-center">
      <template v-if="current">
        <h1 class="text-2xl font-semibold">You are not in this workspace</h1>
        <p class="mt-2 text-muted">You may be signed out, or it was deleted or you were removed from its team.</p>
        <button class="btn btn-primary mt-6" @click="router.push('/account')">Go to your account</button>
      </template>
      <template v-else>
        <h1 class="text-2xl font-semibold">This demo has ended</h1>
        <p class="mt-2 text-muted">Demos are deleted after a day. You can start a new one with fresh sample data.</p>
        <button class="btn btn-primary mt-6" @click="router.push('/')">Go to the start</button>
      </template>
    </main>
    <template v-else>
      <nav class="-mx-4 mb-5 flex gap-1 overflow-x-auto [scrollbar-width:none] border-b border-line px-4 sm:mx-0 sm:px-0" aria-label="Sections">
        <RouterLink v-for="[to, label] in links" :key="to" v-slot="{ href, navigate, isActive, isExactActive }" :to="to" custom>
          <a :href="href" class="border-b-2 px-3 py-3 text-sm font-medium whitespace-nowrap" :aria-current="isExactActive ? 'page' : undefined"
            :class="(to === '/app' ? isExactActive : isActive || $route.path.startsWith(to + '/')) ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'" @click="navigate">{{ label }}</a>
        </RouterLink>
      </nav>
      <ClockBar :names="names" />
      <main class="mt-8"><RouterView :key="$route.path" /></main>
    </template>
  </div>
</template>
