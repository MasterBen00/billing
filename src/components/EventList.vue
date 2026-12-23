<script setup lang="ts">
import type { BillingEvent } from '../../shared/types'
import { formatDateTime } from '../lib/format'

defineProps<{ events: BillingEvent[]; names?: Map<string, string> }>()
const bad = new Set(['payment.failed', 'subscription.past_due', 'subscription.unpaid'])
const good = new Set(['payment.succeeded', 'subscription.recovered'])
const tone = (type: string) => (bad.has(type) ? 'bg-danger' : good.has(type) ? 'bg-ok' : 'bg-muted')
const link = (e: BillingEvent) => (e.objectId.startsWith('inv_') ? `/app/invoices/${e.objectId}` : e.customerId ? `/app/customers/${e.customerId}` : '/app')
</script>

<template>
  <ol>
    <li v-for="e in events" :key="e.id" class="flex gap-3 border-t border-line py-3 first:border-t-0">
      <span class="mt-1.5 size-2 shrink-0 rounded-full" :class="tone(e.type)" aria-hidden="true" />
      <div class="min-w-0 text-sm">
        <RouterLink :to="link(e)" class="font-medium hover:underline">
          <template v-if="names && e.customerId">{{ names.get(e.customerId) }}: </template>{{ e.summary }}
        </RouterLink>
        <p class="mt-0.5 text-xs text-muted">{{ formatDateTime(e.createdAt) }} · <span class="font-mono">{{ e.type }}</span></p>
      </div>
    </li>
  </ol>
</template>
