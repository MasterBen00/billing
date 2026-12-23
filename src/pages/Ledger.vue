<script setup lang="ts">
import { computed, ref } from 'vue'
import type { LedgerEntry } from '../../shared/types'
import { api } from '../lib/api'
import { money } from '../lib/format'
import { act, useData } from '../lib/state'
import LedgerTable from '../components/LedgerTable.vue'

const older = ref<LedgerEntry[]>([])
const more = ref(false)
const { data, error } = useData(async () => {
  const [page, overview] = await Promise.all([api.ledger(), api.overview()])
  older.value = []
  more.value = page.hasMore
  return { entries: page.data, balances: overview.balances }
})
const currencies = computed(() => [...new Set(data.value?.balances.map((b) => b.currency))].map((currency) => {
  const rows = data.value!.balances.filter((b) => b.currency === currency)
  const of = (account: string) => rows.find((r) => r.account === account)?.amount ?? 0
  return { currency, sum: rows.reduce((n, r) => n + r.amount, 0), lines: [['Cash', of('cash')], ['Customers owe us', of('receivable')], ['Revenue', -of('revenue')], ['Credit we owe', -of('customer_credit')]] as const }
}))
async function loadMore() {
  const last = older.value.at(-1) ?? data.value?.entries.at(-1)
  try {
    const page = await api.ledger(last?.id)
    older.value = [...older.value, ...page.data]
    more.value = page.hasMore
  } catch (e) { await act(() => Promise.reject(e)) }
}
</script>

<template>
  <h1 class="text-3xl font-semibold">Ledger</h1>
  <p class="mt-2 max-w-2xl text-sm text-muted">Every amount is recorded twice, once as a debit and once as a credit, so the books always add up to zero. Entries are never edited. Revenue is recorded when an invoice is issued, not spread over the period.</p>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
  <template v-if="data">
    <div class="mt-5 grid gap-4 md:grid-cols-2">
      <section v-for="c in currencies" :key="c.currency" class="card p-5">
        <div class="flex items-center justify-between gap-4"><h2 class="font-semibold">{{ c.currency }}</h2><span class="pill" :style="{ '--tone': c.sum ? 'var(--c-danger)' : 'var(--c-ok)' }">{{ c.sum ? 'Does not balance' : 'Balanced' }}</span></div>
        <dl class="mt-3 text-sm"><div v-for="[label, amount] in c.lines" :key="label" class="flex justify-between gap-4 py-1.5"><dt class="text-muted">{{ label }}</dt><dd class="money">{{ money(amount, c.currency) }}</dd></div></dl>
      </section>
    </div>
    <LedgerTable v-if="data.entries.length" class="mt-6" :entries="[...data.entries, ...older]" />
    <button v-if="more" class="btn btn-ghost mt-4" @click="loadMore">Show older</button>
  </template>
</template>
