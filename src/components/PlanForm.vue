<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type { ChangePreview, Coupon, Customer, Price, Subscription } from '../../shared/types'
import { api, ApiError } from '../lib/api'
import { discountText, formatDate, priceText } from '../lib/format'
import { act, clock } from '../lib/state'
import InvoiceLines from './InvoiceLines.vue'

/** Starts a subscription, or changes one with the exact cost shown first. */
const props = defineProps<{ customer: Customer; prices: Price[]; coupons: Coupon[]; subscription?: Subscription }>()
const emit = defineEmits<{ done: [] }>()
const options = computed(() => props.prices.filter((p) => p.currency === props.customer.currency && (p.active || p.id === props.subscription?.price.id)))
const form = reactive({ priceId: props.subscription?.price.id ?? options.value[0]?.id ?? '', quantity: props.subscription?.quantity ?? 1, coupon: '' })
const usable = computed(() => props.coupons.filter((c) => c.active && (c.currency === null || c.currency === props.customer.currency)))
const price = computed(() => options.value.find((p) => p.id === form.priceId))
const plan = computed(() => ({ priceId: form.priceId, quantity: price.value?.kind === 'seat' ? Math.floor(Number(form.quantity)) || 1 : 1 }))
const same = computed(() => props.subscription?.price.id === plan.value.priceId && props.subscription.quantity === plan.value.quantity)
const preview = ref<ChangePreview | null>(null)
const problem = ref('')
const busy = ref(false)

let turn = 0
watch([() => plan.value.priceId, () => plan.value.quantity, () => clock.value?.now], async () => {
  const mine = ++turn
  preview.value = null
  problem.value = ''
  if (!props.subscription || same.value) return
  await new Promise((resolve) => setTimeout(resolve, 200))
  if (mine !== turn) return
  try {
    const result = await api.preview(props.subscription.id, plan.value)
    if (mine === turn) preview.value = result
  } catch (error) { if (mine === turn) problem.value = error instanceof ApiError ? error.message : 'The cost could not be worked out.' }
}, { immediate: true })

async function save() {
  busy.value = true
  const { subscription, customer } = props
  const result = await act(() => (subscription ? api.change(subscription.id, plan.value) : api.subscribe({ customerId: customer.id, ...plan.value, ...(form.coupon ? { coupon: form.coupon } : {}) })), subscription ? 'Plan changed' : 'Subscription started')
  busy.value = false
  if (result) emit('done')
}
</script>

<template>
  <p v-if="!options.length" class="text-sm text-muted">There is no {{ customer.currency }} price yet. <RouterLink to="/app/plans" class="link">Add one in Plans</RouterLink></p>
  <form v-else class="grid gap-4" @submit.prevent="save">
    <label><span class="label">Plan</span>
      <select v-model="form.priceId" class="field"><option v-for="p in options" :key="p.id" :value="p.id">{{ p.productName }}, {{ priceText(p) }}</option></select>
    </label>
    <label v-if="price?.kind === 'seat'"><span class="label">Seats</span><input v-model.number="form.quantity" class="field" type="number" min="1" max="10000" step="1" required /></label>
    <label v-if="!subscription && usable.length"><span class="label">Coupon</span>
      <select v-model="form.coupon" class="field"><option value="">None</option><option v-for="c in usable" :key="c.id" :value="c.code">{{ c.code }}, {{ discountText(c, customer.currency) }}</option></select>
    </label>
    <p v-if="price?.kind === 'usage'" class="text-sm text-muted">Nothing is charged now. Usage is added up and billed when each period ends.</p>
    <p v-if="!subscription && price?.trialDays" class="text-sm text-muted">Starts with a {{ price.trialDays }}-day trial. Nothing is charged until it ends.</p>
    <div v-if="preview" class="rounded-xl bg-raised p-4">
      <p v-if="!preview.lines.length" class="text-sm">No charge now. The {{ subscription?.status === 'trialing' ? 'trial still' : 'period' }} ends on {{ formatDate(preview.periodEnd) }}.</p>
      <InvoiceLines v-else :lines="preview.lines" :currency="preview.currency" :total="preview.total" :credit-applied="preview.creditApplied" :amount-due="preview.amountDue" />
    </div>
    <p v-if="problem" class="text-sm text-danger" role="alert">{{ problem }}</p>
    <button class="btn btn-primary" :disabled="busy || same || (subscription && !preview)">{{ subscription ? (same ? 'Choose a different plan or quantity' : 'Confirm change') : 'Start subscription' }}</button>
  </form>
</template>
