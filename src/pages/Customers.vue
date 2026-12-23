<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Currency } from '../../shared/money'
import type { Card } from '../../shared/types'
import { api } from '../lib/api'
import { money, seats } from '../lib/format'
import { act, canEdit, useData } from '../lib/state'
import Modal from '../components/Modal.vue'
import StatusPill from '../components/StatusPill.vue'

const router = useRouter()
const { data, error } = useData(async () => {
  const [customers, subscriptions] = await Promise.all([api.customers(), api.subscriptions()])
  return customers.map((c) => ({ ...c, subscription: subscriptions.find((s) => s.customerId === c.id && (s.status === 'past_due' || s.status === 'unpaid')) ?? subscriptions.find((s) => s.customerId === c.id && s.status !== 'canceled') ?? subscriptions.find((s) => s.customerId === c.id) }))
})
const modal = ref<InstanceType<typeof Modal>>()
const form = reactive({ name: '', email: '', currency: 'USD' as Currency, card: 'ok' as Card })
const busy = ref(false)
const rows = computed(() => data.value ?? [])
async function create() {
  busy.value = true
  const created = await act(() => api.createCustomer(form))
  busy.value = false
  if (created) router.push(`/app/customers/${created.id}`)
}
</script>

<template>
  <div class="flex items-center justify-between gap-4">
    <h1 class="text-3xl font-semibold">Customers</h1>
    <button v-if="canEdit" class="btn btn-primary" @click="modal?.open()">Add customer</button>
  </div>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
  <div v-if="data" class="card mt-5 overflow-x-auto">
    <table class="table">
      <thead><tr><th>Name</th><th>Plan</th><th>Status</th><th class="right">Credit</th></tr></thead>
      <tbody>
        <tr v-for="c in rows" :key="c.id">
          <td><RouterLink :to="`/app/customers/${c.id}`" class="font-medium hover:underline">{{ c.name }}</RouterLink><span class="block text-xs text-muted">{{ c.email }}</span></td>
          <td class="whitespace-nowrap">{{ c.subscription ? c.subscription.price.productName + (c.subscription.price.kind === 'seat' ? `, ${seats(c.subscription.quantity)}` : '') : 'None' }}</td>
          <td><StatusPill v-if="c.subscription" :status="c.subscription.status" /></td>
          <td class="right money">{{ c.credit ? money(c.credit, c.currency) : '' }}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <Modal ref="modal" title="Add a customer">
    <form class="grid gap-4" @submit.prevent="create">
      <label><span class="label">Name</span><input v-model="form.name" class="field" required maxlength="80" /></label>
      <label><span class="label">Email</span><input v-model="form.email" class="field" type="email" required maxlength="200" placeholder="name@company.example" /></label>
      <div class="grid gap-4 sm:grid-cols-2">
        <label><span class="label">Currency</span><select v-model="form.currency" class="field"><option value="USD">US dollar</option><option value="BDT">Bangladeshi taka</option></select></label>
        <label><span class="label">Test card</span><select v-model="form.card" class="field"><option value="ok">Works</option><option value="declined">Declined</option><option value="insufficient_funds">Insufficient funds</option></select></label>
      </div>
      <button class="btn btn-primary" :disabled="busy">Add customer</button>
    </form>
  </Modal>
</template>
