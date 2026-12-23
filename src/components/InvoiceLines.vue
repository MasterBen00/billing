<script setup lang="ts">
import type { InvoiceLine } from '../../shared/types'
import { explain, formatDate, money } from '../lib/format'
defineProps<{ lines: InvoiceLine[]; currency: string; total: number; creditApplied: number; amountDue: number }>()
</script>

<template>
  <dl class="text-sm">
    <div v-for="(line, i) in lines" :key="i" class="flex items-start justify-between gap-6 border-t border-line py-3 first:border-t-0">
      <dt>
        <span class="font-medium">{{ line.description }}</span>
        <span class="mt-1 block text-xs text-muted">{{ formatDate(line.periodStart) }} to {{ formatDate(line.periodEnd) }}</span>
        <span class="mt-1 block text-xs leading-relaxed text-muted">{{ explain(line, currency) }}</span>
      </dt>
      <dd class="money">{{ money(line.amount, currency) }}</dd>
    </div>
    <div class="flex justify-between gap-6 border-t border-line-strong py-3"><dt>Total</dt><dd class="money">{{ money(total, currency) }}</dd></div>
    <div v-if="creditApplied" class="flex justify-between gap-6 pb-3"><dt>Paid from credit</dt><dd class="money">{{ money(-creditApplied, currency) }}</dd></div>
    <div class="flex justify-between gap-6 pb-1 text-base font-semibold">
      <dt>{{ total < 0 ? 'Added as credit' : 'Amount due' }}</dt><dd class="money">{{ money(total < 0 ? -total : amountDue, currency) }}</dd>
    </div>
  </dl>
</template>
