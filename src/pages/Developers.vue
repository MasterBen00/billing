<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../lib/api'
import { formatDate } from '../lib/format'
import { act, canEdit, clock, ended, useData } from '../lib/state'
import CopyButton from '../components/CopyButton.vue'

const router = useRouter()
const { data: keys, error } = useData(api.keys)
const name = ref('My app')
const created = ref('')
const busy = ref(false)
async function add() {
  busy.value = true
  const key = await act(() => api.addKey(name.value))
  if (key) created.value = key.key
  busy.value = false
}
async function endDemo() {
  if (!confirm('Delete this demo and everything in it now?')) return
  busy.value = true
  if (await act(() => api.endDemo())) router.push('/')
  busy.value = false
  ended.value = false
}
const example = computed(() => `curl ${location.origin}/v1/customers \\
  -H "Authorization: Bearer ${created.value || 'sk_test_your_key'}" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: signup-1042" \\
  -d '{"name":"Blue Kite","email":"pay@bluekite.example","currency":"USD"}'`)
const routes = [
  ['GET', '/v1/overview', 'Revenue, statuses and what is due next'], ['POST', '/v1/customers', 'Add a customer'], ['POST', '/v1/subscriptions', 'Start a subscription'],
  ['POST', '/v1/subscriptions/:id/preview', 'See what a plan change would cost'], ['POST', '/v1/subscriptions/:id/change', 'Change plan or seats'], ['POST', '/v1/subscriptions/:id/cancel', 'Cancel now or at the period end'],
  ['GET', '/v1/invoices', 'List invoices'], ['POST', '/v1/invoices/:id/pay', 'Try an open invoice again'], ['POST', '/v1/usage', 'Report usage, up to 100 at a time'], ['POST', '/v1/credit-notes', 'Correct an invoice'], ['POST', '/v1/webhook-endpoints', 'Add a webhook'], ['POST', '/v1/deliveries/:id/resend', 'Send a webhook again'],
  ['POST', '/v1/clock/advance', 'Move the test clock'], ['GET', '/v1/ledger', 'Read the ledger'], ['GET', '/v1/events', 'Read what happened'],
]
</script>

<template>
  <h1 class="text-3xl font-semibold">Developers</h1>
  <p class="mt-2 max-w-2xl text-sm text-muted">Everything on these screens goes through the same API. Create a key and call it from your own code.</p>
  <div class="mt-6 grid gap-8 lg:grid-cols-2">
    <section>
      <h2 class="mb-3 text-lg font-semibold">API keys</h2>
      <div class="card p-5">
        <p v-if="error" class="text-danger">{{ error }}</p>
        <div v-if="created" class="mb-5 rounded-xl bg-raised p-4"><p class="text-sm font-medium">Copy this key now. It is not shown again.</p><p class="mt-2 font-mono text-xs break-all">{{ created }}</p><CopyButton class="mt-3" :text="created" label="Copy key" /></div>
        <ul><li v-for="k in keys ?? []" :key="k.id" class="flex items-center justify-between gap-4 border-b border-line py-3 text-sm">
          <span>{{ k.name }}<span class="block text-xs text-muted">ends in <span class="font-mono">{{ k.lastFour }}</span> · {{ formatDate(k.createdAt) }}</span></span>
          <button v-if="canEdit" class="btn btn-danger btn-sm" :aria-label="`Remove ${k.name}`" @click="act(() => api.removeKey(k.id), 'Key removed')">Remove</button>
        </li>
        <li v-if="keys && !keys.length" class="py-1 text-sm text-muted">No keys yet.</li></ul>
        <form v-if="canEdit" class="mt-4 flex items-end gap-2" @submit.prevent="add"><label class="flex-1"><span class="label">Name</span><input v-model="name" class="field" required maxlength="40" /></label><button class="btn btn-primary" :disabled="busy">Create key</button></form>
      </div>
      <template v-if="clock && !clock.saved"><h2 class="mt-8 mb-3 text-lg font-semibold">End this demo</h2>
      <div class="card flex flex-wrap items-center justify-between gap-4 p-5"><p class="text-sm text-muted">It is deleted automatically after a day.</p><button class="btn btn-danger btn-sm" :disabled="busy" @click="endDemo">Delete it now</button></div></template>
    </section>
    <section class="min-w-0">
      <div class="mb-3 flex items-center justify-between gap-4"><h2 class="text-lg font-semibold">Try it</h2><CopyButton :text="example" label="Copy command" /></div>
      <pre class="code" tabindex="0">{{ example }}</pre>
      <p class="mt-3 text-sm text-muted">Send the same <code class="font-mono text-fg">Idempotency-Key</code> twice and you get the first answer back, not a second customer.</p>
      <ul class="card mt-6 px-5"><li v-for="[method, path, text] in routes" :key="path" class="border-t border-line py-3 text-sm first:border-t-0"><p class="font-mono text-xs break-all"><span class="font-semibold text-accent">{{ method }}</span> {{ path }}</p><p class="mt-1 text-muted">{{ text }}</p></li></ul>
    </section>
  </div>
</template>
