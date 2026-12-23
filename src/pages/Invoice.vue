<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import type { CreditMethod } from '../../shared/types'
import { useRoute } from 'vue-router'
import { api } from '../lib/api'
import { formatDate, formatDateTime, money, readAmount } from '../lib/format'
import { act, canEdit, useData } from '../lib/state'
import { notify } from '../lib/toast'
import InvoiceLines from '../components/InvoiceLines.vue'
import LedgerTable from '../components/LedgerTable.vue'
import Modal from '../components/Modal.vue'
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
const METHODS: Record<CreditMethod, string> = { reduce: 'Take it off this invoice', refund: 'Refund the card', credit: 'Keep it as credit for later invoices' }
const DONE: Record<CreditMethod, string> = { reduce: 'taken off this invoice', refund: 'refunded', credit: 'kept as credit' }
const methods = computed(() => (Object.keys(METHODS) as CreditMethod[]).filter((m) => data.value?.creditable[m]))
const modal = ref<InstanceType<typeof Modal>>()
const note = reactive({ method: 'refund' as CreditMethod, amount: '', reason: '' })
const problem = ref('')
function openNote() { note.method = methods.value[0]!; note.amount = (data.value!.creditable[note.method] / 100).toFixed(2); problem.value = ''; modal.value?.open() }
async function addNote() {
  const amount = readAmount(note.amount)
  if (!amount) { problem.value = 'Enter an amount such as 29 or 29.50.'; return }
  problem.value = ''
  busy.value = true
  if (await act(() => api.credit({ invoiceId: id, amount, method: note.method, reason: note.reason }), 'Credit note issued')) { modal.value?.close(); note.reason = '' }
  busy.value = false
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
        <p v-if="data.status === 'open'" class="mt-4 text-sm text-muted">{{ money(data.amountOpen, data.currency) }} is still to be paid. {{ data.nextRetryAt ? `It is tried again automatically on ${formatDate(data.nextRetryAt)}.` : 'There are no automatic retries left.' }}</p>
        <div v-if="canEdit" class="mt-4 flex flex-wrap gap-2">
          <button v-if="data.status === 'open'" class="btn btn-primary" :disabled="busy" @click="pay">Try payment</button>
          <button v-if="methods.length" class="btn btn-ghost" :disabled="busy" @click="openNote">Issue credit note</button>
        </div>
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
        <section v-if="data.creditNotes.length">
          <h2 class="mb-3 text-lg font-semibold">Credit notes</h2>
          <ul class="card px-5">
            <li v-for="n in data.creditNotes" :key="n.id" class="border-t border-line py-3 text-sm first:border-t-0">
              <span class="money">{{ money(n.amount, data.currency) }}</span> {{ DONE[n.method] }}<span class="mt-0.5 block text-xs text-muted">{{ n.number }} · {{ formatDate(n.createdAt) }} · {{ n.reason }}</span>
            </li>
          </ul>
        </section>
        <section><h2 class="mb-3 text-lg font-semibold">In the ledger</h2><LedgerTable v-if="data.ledger.length" :entries="data.ledger" compact /><p v-else class="card p-5 text-sm text-muted">Nothing to record for a zero invoice.</p></section>
      </div>
    </div>
    <Modal ref="modal" title="Issue a credit note">
      <form class="grid gap-4" @submit.prevent="addNote">
        <p class="text-sm text-muted">The invoice itself never changes. A credit note corrects it and is recorded in the ledger.</p>
        <label><span class="label">What to do with the money</span><select v-model="note.method" class="field"><option v-for="m in methods" :key="m" :value="m">{{ METHODS[m] }}, up to {{ money(data.creditable[m], data.currency) }}</option></select></label>
        <label><span class="label">Amount in {{ data.currency }}</span><input v-model="note.amount" class="field" inputmode="decimal" required /></label>
        <label><span class="label">Reason</span><input v-model="note.reason" class="field" required maxlength="120" /></label>
        <p v-if="problem" class="text-sm text-danger" role="alert">{{ problem }}</p>
        <button class="btn btn-primary" :disabled="busy">Issue credit note</button>
      </form>
    </Modal>
  </template>
</template>
