<script setup lang="ts">
import { reactive, ref } from 'vue'
import type { Currency } from '../../shared/money'
import type { Interval } from '../../shared/time'
import type { PriceKind } from '../../shared/types'
import { api } from '../lib/api'
import { discountText, priceText, readAmount } from '../lib/format'
import { act, canEdit, useData } from '../lib/state'
import Modal from '../components/Modal.vue'

const { data, error } = useData(async () => {
  const [products, prices, coupons] = await Promise.all([api.products(), api.prices(), api.coupons()])
  return { products: products.map((p) => ({ ...p, prices: prices.filter((x) => x.productId === p.id) })), coupons }
})
const productModal = ref<InstanceType<typeof Modal>>()
const priceModal = ref<InstanceType<typeof Modal>>()
const product = reactive({ name: '', description: '' })
const price = reactive({ productId: '', currency: 'USD' as Currency, amount: '', interval: 'month' as Interval, kind: 'flat' as PriceKind, trialDays: 0, perUnits: 1000, includedUnits: 0 })
const couponModal = ref<InstanceType<typeof Modal>>()
const coupon = reactive({ code: '', kind: 'percent' as 'percent' | 'amount', percentOff: 20, amount: '', currency: 'USD' as Currency, limited: true, invoices: 3 })
const problem = ref('')
const busy = ref(false)

async function addProduct() {
  busy.value = true
  if (await act(() => api.createProduct(product), 'Plan added')) { productModal.value?.close(); Object.assign(product, { name: '', description: '' }) }
  busy.value = false
}
function openPrice(id: string) { Object.assign(price, { productId: id, amount: '' }); problem.value = ''; priceModal.value?.open() }
async function addPrice() {
  const amount = readAmount(price.amount)
  if (!amount) { problem.value = 'Enter an amount such as 29 or 29.50.'; return }
  problem.value = ''
  busy.value = true
  const { perUnits, includedUnits, ...rest } = price
  if (await act(() => api.createPrice({ ...rest, amount, ...(price.kind === 'usage' ? { perUnits, includedUnits } : {}) }), 'Price added')) priceModal.value?.close()
  busy.value = false
}
async function addCoupon() {
  const amountOff = coupon.kind === 'amount' ? readAmount(coupon.amount) : null
  if (coupon.kind === 'amount' && !amountOff) { problem.value = 'Enter an amount such as 5 or 5.50.'; return }
  problem.value = ''
  busy.value = true
  const discount = amountOff ? { amountOff, currency: coupon.currency } : { percentOff: coupon.percentOff }
  if (await act(() => api.createCoupon({ code: coupon.code, ...discount, invoices: coupon.limited ? coupon.invoices : null }), 'Coupon added')) { couponModal.value?.close(); coupon.code = '' }
  busy.value = false
}
</script>

<template>
  <div class="flex items-center justify-between gap-4"><h1 class="text-3xl font-semibold">Plans</h1><button v-if="canEdit" class="btn btn-primary" @click="productModal?.open()">Add plan</button></div>
  <p class="mt-2 max-w-2xl text-sm text-muted">A price never changes once created. To charge something else, add a new price and archive the old one. Existing subscribers keep what they signed up for.</p>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
  <div v-if="data" class="mt-5 grid gap-4 md:grid-cols-2">
    <section v-for="p in data.products" :key="p.id" class="card p-5">
      <div class="flex items-start justify-between gap-4"><div><h2 class="text-lg font-semibold">{{ p.name }}</h2><p class="mt-1 text-sm text-muted">{{ p.description }}</p></div><button v-if="canEdit" class="btn btn-ghost btn-sm" @click="openPrice(p.id)">Add price</button></div>
      <ul class="mt-4">
        <li v-for="x in p.prices" :key="x.id" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm">
          <span :class="{ 'text-muted': !x.active }">{{ priceText(x) }}<span v-if="x.trialDays" class="text-muted"> · {{ x.trialDays }}-day trial</span></span>
          <span v-if="!x.active" class="text-xs text-muted">Archived</span>
          <button v-else-if="canEdit" class="btn btn-ghost btn-sm" :aria-label="`Archive ${p.name}, ${priceText(x)}`" @click="act(() => api.archivePrice(x.id), 'Price archived')">Archive</button>
        </li>
        <li v-if="!p.prices.length" class="border-t border-line py-3 text-sm text-muted">No prices yet.</li>
      </ul>
    </section>
  </div>
  <section v-if="data" class="mt-10">
    <div class="flex items-center justify-between gap-4"><h2 class="text-xl font-semibold">Coupons</h2><button v-if="canEdit" class="btn btn-ghost btn-sm" @click="problem = ''; couponModal?.open()">Add coupon</button></div>
    <ul class="card mt-3 px-5">
      <li v-for="c in data.coupons" :key="c.id" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm first:border-t-0">
        <span :class="{ 'text-muted': !c.active }"><span class="font-mono font-medium">{{ c.code }}</span><span class="block text-xs text-muted">{{ discountText(c, c.currency ?? 'USD') }}, {{ c.invoices === null ? 'every invoice' : c.invoices === 1 ? 'first invoice' : `first ${c.invoices} invoices` }}</span></span>
        <span v-if="!c.active" class="text-xs text-muted">Archived</span>
        <button v-else-if="canEdit" class="btn btn-ghost btn-sm" :aria-label="`Archive ${c.code}`" @click="act(() => api.archiveCoupon(c.id), 'Coupon archived. Subscriptions that have it keep it.')">Archive</button>
      </li>
      <li v-if="!data.coupons.length" class="py-5 text-sm text-muted">No coupons yet.</li>
    </ul>
  </section>
  <Modal ref="couponModal" title="Add a coupon">
    <form class="grid gap-4" @submit.prevent="addCoupon">
      <label><span class="label">Code</span><input v-model="coupon.code" class="field font-mono uppercase" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_\-]+" placeholder="SPRING25" /></label>
      <div class="grid gap-4 sm:grid-cols-2">
        <label><span class="label">Discount</span><select v-model="coupon.kind" class="field"><option value="percent">Percentage</option><option value="amount">Fixed amount</option></select></label>
        <label v-if="coupon.kind === 'percent'"><span class="label">Percent off</span><input v-model.number="coupon.percentOff" class="field" type="number" min="1" max="100" required /></label>
        <template v-else>
          <label><span class="label">Amount off</span><input v-model="coupon.amount" class="field" inputmode="decimal" required placeholder="5.00" /></label>
          <label><span class="label">Currency</span><select v-model="coupon.currency" class="field"><option value="USD">US dollar</option><option value="BDT">Bangladeshi taka</option></select></label>
        </template>
        <label><span class="label">Lasts for</span><select v-model="coupon.limited" class="field"><option :value="true">Some invoices</option><option :value="false">Every invoice</option></select></label>
        <label v-if="coupon.limited"><span class="label">Number of invoices</span><input v-model.number="coupon.invoices" class="field" type="number" min="1" max="120" required /></label>
      </div>
      <p v-if="problem" class="text-sm text-danger" role="alert">{{ problem }}</p>
      <button class="btn btn-primary" :disabled="busy">Add coupon</button>
    </form>
  </Modal>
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
        <label><span class="label">Type</span><select v-model="price.kind" class="field"><option value="flat">One fixed price</option><option value="seat">Per seat</option><option value="usage">By usage</option></select></label>
        <template v-if="price.kind === 'usage'">
          <label><span class="label">Amount is for this many units</span><input v-model.number="price.perUnits" class="field" type="number" min="1" max="1000000" required /></label>
          <label><span class="label">Units included for free</span><input v-model.number="price.includedUnits" class="field" type="number" min="0" max="1000000000" required /></label>
        </template>
        <label><span class="label">Trial days</span><input v-model.number="price.trialDays" class="field" type="number" min="0" max="90" required /></label>
      </div>
      <p v-if="problem" class="text-sm text-danger" role="alert">{{ problem }}</p>
      <button class="btn btn-primary" :disabled="busy">Add price</button>
    </form>
  </Modal>
</template>
