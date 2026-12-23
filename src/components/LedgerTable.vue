<script setup lang="ts">
import { computed } from 'vue'
import type { LedgerAccount, LedgerEntry } from '../../shared/types'
import { formatDate, money } from '../lib/format'

const props = defineProps<{ entries: LedgerEntry[]; compact?: boolean }>()
const ACCOUNTS: Record<LedgerAccount, string> = { receivable: 'Customers owe us', cash: 'Cash', revenue: 'Revenue', customer_credit: 'Credit we owe' }
const groups = computed(() => {
  const map = new Map<string, LedgerEntry[]>()
  for (const e of props.entries) map.set(e.transaction, [...(map.get(e.transaction) ?? []), e])
  return [...map.values()].map((g) => g.sort((a, b) => b.amount - a.amount))
})
</script>

<template>
  <div class="card overflow-x-auto">
    <table class="table">
      <thead><tr><th>What</th><th>Account</th><th class="right">Debit</th><th class="right">Credit</th></tr></thead>
      <tbody v-for="g in groups" :key="g[0]!.transaction">
        <tr v-for="(e, i) in g" :key="e.id" :class="{ '[&>td]:border-t-0 [&>td]:pt-0': i }">
          <td><template v-if="!i">{{ e.memo }}<span v-if="!compact" class="block text-xs whitespace-nowrap text-muted">{{ formatDate(e.createdAt) }} · <RouterLink :to="`/app/invoices/${e.invoiceId}`" class="link">invoice</RouterLink></span></template></td>
          <td class="whitespace-nowrap">{{ ACCOUNTS[e.account] }}</td>
          <td class="right money">{{ e.amount > 0 ? money(e.amount, e.currency) : '' }}</td><td class="right money">{{ e.amount < 0 ? money(-e.amount, e.currency) : '' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
