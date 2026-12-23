<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { WEBHOOK_RETRY_MINUTES } from '../../shared/limits'
import { EVENT_TYPES, type Delivery, type EventType } from '../../shared/types'
import { api } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { act, canEdit, useData } from '../lib/state'
import CopyButton from '../components/CopyButton.vue'
import Modal from '../components/Modal.vue'
import StatusPill from '../components/StatusPill.vue'

const tick = ref(0)
const { data: hooks, error } = useData(api.webhooks)
const older = ref<Delivery[]>([])
const more = ref(false)
const { data: deliveries } = useData(async () => {
  const page = await api.deliveries()
  // Keep the older ones on screen while this list refreshes itself.
  if (!older.value.length) more.value = page.hasMore
  return page.data
}, () => tick.value)
const shown = computed(() => {
  const latest = deliveries.value ?? []
  const last = latest.at(-1)
  return [...latest, ...older.value.filter((d) => !last || Number(d.id.slice(4)) < Number(last.id.slice(4)))]
})
// Only looks again while something is about to be sent.
const timer = setInterval(() => { if (!document.hidden && deliveries.value?.some((d) => d.nextAt !== null && d.nextAt < Date.now() + 5000)) tick.value++ }, 3000)
onBeforeUnmount(() => clearInterval(timer))
async function loadMore() {
  const last = shown.value.at(-1)
  try {
    const page = await api.deliveries(last?.id)
    older.value = [...older.value, ...page.data]
    more.value = page.hasMore
  } catch (e) { await act(() => Promise.reject(e)) }
}

const modal = ref<InstanceType<typeof Modal>>()
const form = reactive({ url: '', all: true, types: [] as EventType[] })
const secret = ref('')
const busy = ref(false)
async function add() {
  busy.value = true
  const hook = await act(() => api.addWebhook(form.url, form.all ? [] : form.types), 'Webhook added')
  busy.value = false
  if (hook) { secret.value = hook.secret; form.url = ''; modal.value?.close() }
}
const wait = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${minutes / 60} h`)
const example = `import { createHmac, timingSafeEqual } from 'node:crypto'

// body is the raw text of the request, before parsing it as JSON
export function verify(secret, signature, body) {
  const [, time, sent] = /^t=(\\d+),v1=([0-9a-f]{64})$/.exec(signature) ?? []
  if (!time || Math.abs(Date.now() / 1000 - time) > 300) return false
  const expected = createHmac('sha256', secret).update(time + '.' + body).digest()
  return timingSafeEqual(expected, Buffer.from(sent, 'hex'))
}`
</script>

<template>
  <div class="flex items-center justify-between gap-4"><h1 class="text-3xl font-semibold">Webhooks</h1><button v-if="canEdit" class="btn btn-primary" @click="modal?.open()">Add webhook</button></div>
  <p class="mt-2 max-w-2xl text-sm text-muted">Ledgerline tells your app what happened. If your app does not answer, it tries again after {{ WEBHOOK_RETRY_MINUTES.map(wait).join(', ') }}. This is real time, not the test clock.</p>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>

  <div v-if="secret" class="card mt-5 p-5"><p class="text-sm font-medium">Copy this signing secret now. It is not shown again.</p><p class="mt-2 font-mono text-xs break-all">{{ secret }}</p><CopyButton class="mt-3" :text="secret" label="Copy secret" /></div>

  <ul v-if="hooks?.length" class="card mt-5 px-5">
    <li v-for="h in hooks" :key="h.id" class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line py-4 first:border-t-0">
      <div class="min-w-0"><p class="font-mono text-sm break-all">{{ h.url }}</p><p class="mt-1 text-xs text-muted">{{ h.enabled ? '' : 'Off. ' }}{{ h.types.length ? h.types.join(', ') : 'Every event' }}</p></div>
      <div v-if="canEdit" class="flex gap-2">
        <button class="btn btn-ghost btn-sm" @click="act(() => api.setWebhook(h.id, !h.enabled), h.enabled ? 'Webhook turned off' : 'Webhook turned on')">{{ h.enabled ? 'Turn off' : 'Turn on' }}</button>
        <button class="btn btn-danger btn-sm" :aria-label="`Remove ${h.url}`" @click="act(() => api.removeWebhook(h.id), 'Webhook removed')">Remove</button>
      </div>
    </li>
  </ul>
  <p v-else-if="hooks" class="card mt-5 p-6 text-sm text-muted">No webhooks yet. To watch them arrive without writing code, create a free test address at <a href="https://hook.baniamin.com" target="_blank" rel="noopener" class="link">Endpoints</a> and add it here.</p>

  <section v-if="shown.length" class="mt-10">
    <h2 class="mb-3 text-lg font-semibold">Deliveries</h2>
    <ul class="card px-5">
      <li v-for="d in shown" :key="d.id" class="border-t border-line py-3 text-sm first:border-t-0">
        <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div class="min-w-0"><p class="font-mono text-xs font-medium">{{ d.event.type }}</p><p class="mt-1">{{ d.event.summary }}</p></div>
          <div class="flex items-center gap-3"><StatusPill :status="d.status" /><button v-if="canEdit && d.attempts.length" class="btn btn-ghost btn-sm" :aria-label="`Send ${d.event.type} again`" @click="act(() => api.resend(d.id), 'Sending it again')">Resend</button></div>
        </div>
        <details v-if="d.attempts.length" class="mt-2 text-xs text-muted">
          <summary class="cursor-pointer">{{ d.attempts.length === 1 ? '1 attempt' : `${d.attempts.length} attempts` }}{{ d.nextAt ? `, next at ${formatDateTime(d.nextAt)} UTC` : '' }}</summary>
          <ol class="mt-2 grid gap-1"><li v-for="(a, i) in d.attempts" :key="i">{{ formatDateTime(a.at) }} UTC: {{ a.status === null ? '' : `answered ${a.status} in ${a.ms} ms. ` }}{{ a.error }}</li></ol>
          <p class="mt-2 break-all">To {{ d.url }}</p>
        </details>
      </li>
    </ul>
    <button v-if="more" class="btn btn-ghost mt-4" @click="loadMore">Show older</button>
  </section>

  <section class="mt-10">
    <div class="mb-3 flex items-center justify-between gap-4"><h2 class="text-lg font-semibold">Check the signature</h2><CopyButton :text="example" label="Copy code" /></div>
    <p class="mb-3 max-w-2xl text-sm text-muted">Compare the <code class="font-mono text-fg">Ledgerline-Signature</code> header before trusting a request. An event can arrive twice, so remember each <code class="font-mono text-fg">Ledgerline-Event-Id</code> you have handled.</p>
    <pre class="code" tabindex="0">{{ example }}</pre>
  </section>

  <Modal ref="modal" title="Add a webhook">
    <form class="grid gap-4" @submit.prevent="add">
      <label><span class="label">Address</span><input v-model="form.url" class="field" type="url" required maxlength="500" placeholder="https://example.com/webhooks" /></label>
      <label><span class="label">Events</span><select v-model="form.all" class="field"><option :value="true">Every event</option><option :value="false">Only some</option></select></label>
      <fieldset v-if="!form.all" class="grid gap-2 sm:grid-cols-2"><legend class="sr-only">Events to send</legend>
        <label v-for="t in EVENT_TYPES" :key="t" class="flex items-center gap-2 font-mono text-xs"><input v-model="form.types" type="checkbox" :value="t" />{{ t }}</label>
      </fieldset>
      <button class="btn btn-primary" :disabled="busy || (!form.all && !form.types.length)">Add webhook</button>
    </form>
  </Modal>
</template>
