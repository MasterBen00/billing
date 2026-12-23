<script setup lang="ts">
import { reactive, ref } from 'vue'
import type { Currency } from '../../shared/money'
import type { Interval } from '../../shared/time'
import type { PriceKind } from '../../shared/types'
import { api } from '../lib/api'
import { priceText } from '../lib/format'
import { act, useData } from '../lib/state'
import Modal from '../components/Modal.vue'

const { data, error } = useData(async () => {
  const [products, prices] = await Promise.all([api.products(), api.prices()])
  return products.map((p) => ({ ...p, prices: prices.filter((x) => x.productId === p.id) }))
})
const productModal = ref<InstanceType<typeof Modal>>()
const priceModal = ref<InstanceType<typeof Modal>>()
const product = reactive({ name: '', description: '' })
const price = reactive({ productId: '', currency: 'USD' as Currency, amount: '', interval: 'month' as Interval, kind: 'flat' as PriceKind, trialDays: 0 })
const problem = ref('')
const busy = ref(false)

async function addProduct() {
  busy.value = true
  if (await act(() => api.createProduct(product), 'Plan added')) { productModal.value?.close(); Object.assign(product, { name: '', description: '' }) }
  busy.value = false
}
function openPrice(id: string) { Object.assign(price, { productId: id, amount: '' }); problem.value = ''; priceModal.value?.open() }
async function addPrice() {
  // Read the text directly: going through a decimal number could change the amount.
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(price.amount.trim())
  if (!match) { problem.value = 'Enter an amount such as 29 or 29.50.'; return }
  problem.value = ''
  busy.value = true
  const amount = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  if (await act(() => api.createPrice({ ...price, amount }), 'Price added')) priceModal.value?.close()
  busy.value = false
}
</script>

<template>
  <div class="flex items-center justify-between gap-4"><h1 class="text-3xl font-semibold">Plans</h1><button class="btn btn-primary" @click="productModal?.open()">Add plan</button></div>
  <p class="mt-2 max-w-2xl text-sm text-muted">A price never changes once created. To charge something else, add a new price and archive the old one. Existing subscribers keep what they signed up for.</p>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
  <div v-if="data" class="mt-5 grid gap-4 md:grid-cols-2">
    <section v-for="p in data" :key="p.id" class="card p-5">
      <div class="flex items-start justify-between gap-4"><div><h2 class="text-lg font-semibold">{{ p.name }}</h2><p class="mt-1 text-sm text-muted">{{ p.description }}</p></div><button class="btn btn-ghost btn-sm" @click="openPrice(p.id)">Add price</button></div>
      <ul class="mt-4">
        <li v-for="x in p.prices" :key="x.id" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm">
          <span :class="{ 'text-muted': !x.active }">{{ priceText(x) }}<span v-if="x.trialDays" class="text-muted"> · {{ x.trialDays }}-day trial</span></span>
          <span v-if="!x.active" class="text-xs text-muted">Archived</span>
          <button v-else class="btn btn-ghost btn-sm" :aria-label="`Archive ${p.name}, ${priceText(x)}`" @click="act(() => api.archivePrice(x.id), 'Price archived')">Archive</button>
        </li>
        <li v-if="!p.prices.length" class="border-t border-line py-3 text-sm text-muted">No prices yet.</li>
      </ul>
    </section>
  </div>
  <Modal ref="productModal" title="Add a plan">
    <form class="grid gap-4" @submit.prevent="addProduct">
      <label><span class="label">Name</span><input v-model="product.name" class="field" required maxlength="80" /></label>
      <label><span class="label">Description (optional)</span><input v-model="product.description" class="field" maxlength="300" /></label>
      <button class="btn btn-primary" :disabled="busy">Add plan</button>
    </form>
  </Modal>
  <Modal ref="priceModal" title="Add a price">
    <form class="grid gap-4" @submit.prevent="addPrice">
      <div class="grid gap-4 sm:grid-cols-2">
        <label><span class="label">Amount</span><input v-model="price.amount" class="field" inputmode="decimal" required placeholder="29.00" /></label>
        <label><span class="label">Currency</span><select v-model="price.currency" class="field"><option value="USD">US dollar</option><option value="BDT">Bangladeshi taka</option></select></label>
        <label><span class="label">Charged</span><select v-model="price.interval" class="field"><option value="month">Every month</option><option value="year">Every year</option></select></label>
        <label><span class="label">Type</span><select v-model="price.kind" class="field"><option value="flat">One fixed price</option><option value="seat">Per seat</option></select></label>
        <label><span class="label">Trial days</span><input v-model.number="price.trialDays" class="field" type="number" min="0" max="90" required /></label>
      </div>
      <p v-if="problem" class="text-sm text-danger" role="alert">{{ problem }}</p>
      <button class="btn btn-primary" :disabled="busy">Add price</button>
    </form>
  </Modal>
</template>
