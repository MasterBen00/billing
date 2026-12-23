<script setup lang="ts">
import { computed, onMounted, provide } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../lib/api'
import { clock, ended, refresh, useData } from '../lib/state'
import ClockBar from '../components/ClockBar.vue'
import LogoMark from '../components/LogoMark.vue'
import ThemeToggle from '../components/ThemeToggle.vue'

const router = useRouter()
const links = [['/app', 'Overview'], ['/app/customers', 'Customers'], ['/app/plans', 'Plans'], ['/app/invoices', 'Invoices'], ['/app/ledger', 'Ledger'], ['/app/developers', 'Developers']] as const
const { data: customers } = useData(api.customers)
const names = computed(() => new Map((customers.value ?? []).map((c) => [c.id, c.name])))
provide('names', names)
onMounted(refresh)

const hoursLeft = computed(() => (clock.value ? Math.max(1, Math.round((clock.value.expiresAt - Date.now()) / 3_600_000)) : null))
const used = computed(() => (clock.value ? Math.min(100, Math.round((clock.value.rowsUsed / clock.value.rowsLimit) * 100)) : 0))
</script>

<template>
  <div class="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
    <header class="flex items-center justify-between gap-4 py-5">
      <RouterLink to="/" class="flex items-center gap-3"><LogoMark /><span class="font-display text-lg font-semibold">Ledgerline</span></RouterLink>
      <div class="flex items-center gap-4">
        <p v-if="hoursLeft" class="hidden text-xs text-muted sm:block">Demo, deleted in {{ hoursLeft }}h · {{ used }}% of its size used</p>
        <ThemeToggle />
      </div>
    </header>

    <main v-if="ended" class="card mx-auto mt-16 max-w-md p-8 text-center">
      <h1 class="text-2xl font-semibold">This demo has ended</h1>
      <p class="mt-2 text-muted">Demos are deleted after a day. You can start a new one with fresh sample data.</p>
      <button class="btn btn-primary mt-6" @click="router.push('/')">Go to the start</button>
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
