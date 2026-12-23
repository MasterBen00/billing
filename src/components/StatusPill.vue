<script setup lang="ts">
import { computed } from 'vue'
import type { InvoiceStatus, SubscriptionStatus } from '../../shared/types'

const props = defineProps<{ status: SubscriptionStatus | InvoiceStatus | 'succeeded' | 'failed' }>()
const STATUS: Record<typeof props.status, [label: string, tone: string]> = {
  trialing: ['In trial', 'var(--c-text)'], active: ['Active', 'var(--c-ok)'], past_due: ['Overdue', 'var(--c-danger)'], unpaid: ['Unpaid, stopped', 'var(--c-danger)'],
  canceled: ['Cancelled', 'var(--c-muted)'], open: ['Not paid', 'var(--c-danger)'], paid: ['Paid', 'var(--c-ok)'], succeeded: ['Succeeded', 'var(--c-ok)'], failed: ['Failed', 'var(--c-danger)'],
}
const look = computed(() => STATUS[props.status])
</script>

<template><span class="pill" :style="{ '--tone': look[1] }">{{ look[0] }}</span></template>
