<script setup lang="ts">
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../lib/api'
import { formatDate, formatDateTime, money } from '../lib/format'
import { act, useData } from '../lib/state'
import { notify } from '../lib/toast'
import InvoiceLines from '../components/InvoiceLines.vue'
import LedgerTable from '../components/LedgerTable.vue'
import StatusPill from '../components/StatusPill.vue'

const id = useRoute().params.id as string
const { data, error } = useData(() => api.invoice(id))
const busy = ref(false)
async function pay() {
  busy.value = true
  const invoice = await act(() => api.pay(id))
  busy.value = false
  if (invoice) notify(invoice.status === 'paid' ? 'Invoice paid' : `Payment failed. ${invoice.payments.at(-1)?.failure ?? ''}`, invoice.status === 'paid' ? 'ok' : 'error')
}
</script>

<template>
  <p v-if="error" class="text-danger">{{ error }}</p>
  <template v-if="data">
    <RouterLink to="/app/invoices" class="link text-sm">All invoices</RouterLink>
    <div class="mt-2 flex flex-wrap items-center gap-3"><h1 class="text-3xl font-semibold">{{ data.number }}</h1><StatusPill :status="data.status" /></div>
    <p class="mt-1 text-sm text-muted"><RouterLink :to="`/app/customers/${data.customerId}`" class="link">{{ data.customerName }}</RouterLink> · issued {{ formatDate(data.createdAt) }}</p>
    <div class="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-2">
      <section>
        <h2 class="mb-3 text-lg font-semibold">How it was calculated</h2>
        <div class="card p-5"><InvoiceLines :lines="data.lines" :currency="data.currency" :total="data.total" :credit-applied="data.creditApplied" :amount-due="data.amountDue" /></div>
        <button v-if="data.status === 'open'" class="btn btn-primary mt-4" :disabled="busy" @click="pay">Try payment</button>
      </section>
      <div class="grid min-w-0 grid-cols-1 content-start gap-8">
        <section>
          <h2 class="mb-3 text-lg font-semibold">Payments</h2>
          <ul v-if="data.payments.length" class="card px-5">
            <li v-for="p in data.payments" :key="p.id" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm first:border-t-0">
              <span>{{ money(p.amount, data.currency) }}<span class="block text-xs text-muted">{{ formatDateTime(p.createdAt) }}<template v-if="p.failure"> · {{ p.failure }}</template></span></span><StatusPill :status="p.status" />
            </li>
          </ul>
          <p v-else class="card p-5 text-sm text-muted">No payment was needed.</p>
        </section>
        <section><h2 class="mb-3 text-lg font-semibold">In the ledger</h2><LedgerTable v-if="data.ledger.length" :entries="data.ledger" compact /><p v-else class="card p-5 text-sm text-muted">Nothing to record for a zero invoice.</p></section>
      </div>
    </div>
  </template>
</template>
