<script setup lang="ts">
import { computed, ref } from 'vue'
import { canEdit, clock, happened, moveClock } from '../lib/state'
import { formatDate, formatDateTime } from '../lib/format'
import EventList from './EventList.vue'

defineProps<{ names: Map<string, string> }>()
const busy = ref(false)
const moving = computed(() => busy.value || clock.value?.target != null)
const stuck = computed(() => moving.value || !canEdit.value)
async function move(to: Parameters<typeof moveClock>[0]) {
  busy.value = true
  await moveClock(to)
  busy.value = false
}
</script>

<template>
  <section class="card" aria-label="Test clock">
    <div class="flex flex-wrap items-center gap-x-6 gap-y-3 p-4 sm:px-5">
      <div class="mr-auto">
        <p class="text-xs text-muted">Test clock</p>
        <p class="font-display text-xl font-semibold" aria-live="polite">{{ clock ? formatDateTime(clock.now) : '…' }} <span class="text-sm font-normal text-muted">UTC</span></p>
      </div>
      <div class="flex flex-wrap gap-2" role="group" aria-label="Move the clock forward">
        <button class="btn btn-ghost btn-sm" :disabled="stuck" @click="move({ by: 'day' })">+1 day</button>
        <button class="btn btn-ghost btn-sm" :disabled="stuck" @click="move({ by: 'week' })">+1 week</button>
        <button class="btn btn-ghost btn-sm" :disabled="stuck" @click="move({ by: 'month' })">+1 month</button>
        <button class="btn btn-primary btn-sm" :disabled="stuck || !clock?.nextDue" @click="clock?.nextDue && move({ to: clock.nextDue })">
          {{ moving ? 'Moving…' : clock?.nextDue ? `To next event, ${formatDate(clock.nextDue)}` : 'Nothing is due' }}
        </button>
      </div>
    </div>
    <div v-if="happened" class="border-t border-line px-4 py-4 sm:px-5">
      <div class="flex items-center justify-between gap-4">
        <h2 class="font-semibold">{{ happened.events.length ? `What happened by ${formatDate(happened.to)}` : `Nothing was due by ${formatDate(happened.to)}` }}</h2>
        <button class="btn btn-ghost btn-sm" @click="happened = null">Hide</button>
      </div>
      <div v-if="happened.events.length" class="mt-2 max-h-72 overflow-auto"><EventList :events="happened.events" :names="names" /></div>
      <p v-if="happened.more" class="mt-2 text-xs text-muted">Showing the latest 100 events.</p>
    </div>
  </section>
</template>
