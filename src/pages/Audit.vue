<script setup lang="ts">
import { ref } from 'vue'
import type { AuditEntry } from '../../shared/types'
import { api } from '../lib/api'
import { formatDate, formatDateTime } from '../lib/format'
import { act, useData } from '../lib/state'

const older = ref<AuditEntry[]>([])
const more = ref(false)
const { data, error } = useData(async () => {
  const page = await api.audit()
  older.value = []
  more.value = page.hasMore
  return page.data
})
async function loadMore() {
  try {
    const page = await api.audit((older.value.at(-1) ?? data.value?.at(-1))?.id)
    older.value = [...older.value, ...page.data]
    more.value = page.hasMore
  } catch (e) { await act(() => Promise.reject(e)) }
}
const link = (id: string) => (id.startsWith('inv_') ? `/app/invoices/${id}` : id.startsWith('cus_') ? `/app/customers/${id}` : null)
</script>

<template>
  <h1 class="text-3xl font-semibold">Audit log</h1>
  <p class="mt-2 max-w-2xl text-sm text-muted">Who changed what, on this site or through the API.</p>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
  <div v-if="data?.length" class="card mt-5 overflow-x-auto">
    <table class="table">
      <thead><tr><th>When (UTC)</th><th>Who</th><th>What</th><th>Record</th><th>Test clock</th></tr></thead>
      <tbody><tr v-for="e in [...data, ...older]" :key="e.id">
        <td class="whitespace-nowrap">{{ formatDateTime(e.at) }}</td><td class="whitespace-nowrap">{{ e.actor }}</td><td class="min-w-40">{{ e.action }}</td>
        <td class="font-mono text-xs"><RouterLink v-if="e.objectId && link(e.objectId)" :to="link(e.objectId)!" class="link">{{ e.objectId }}</RouterLink><template v-else>{{ e.objectId }}</template></td>
        <td class="whitespace-nowrap text-muted">{{ formatDate(e.clock) }}</td>
      </tr></tbody>
    </table>
  </div>
  <p v-else-if="data" class="card mt-5 p-8 text-center text-muted">No changes yet.</p>
  <button v-if="more" class="btn btn-ghost mt-4" @click="loadMore">Show older</button>
</template>
