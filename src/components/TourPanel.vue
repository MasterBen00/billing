<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { STEPS, tour } from '../lib/tour'

const router = useRouter()
const busy = ref(false)
const step = computed(() => STEPS[tour.value ?? 0]!)
const last = computed(() => tour.value === STEPS.length - 1)
async function next() {
  if (!step.value.run) { tour.value = null; return }
  busy.value = true
  const here = tour.value
  const done = await step.value.run(router)
  // Someone may have closed the tour meanwhile.
  if (done && here !== null && tour.value === here) tour.value = here + 1
  busy.value = false
}
</script>

<template>
  <aside class="card fixed inset-x-3 bottom-3 z-40 border-accent! p-5 shadow-2xl sm:left-auto sm:w-96" aria-label="Guided tour">
    <div class="flex items-start justify-between gap-4">
      <div aria-live="polite"><p class="text-xs text-muted">Step {{ (tour ?? 0) + 1 }} of {{ STEPS.length }}</p><h2 class="mt-1 text-lg font-semibold">{{ step.title }}</h2></div>
      <button class="btn btn-ghost btn-sm" @click="tour = null">Close</button>
    </div>
    <p class="mt-2 text-sm leading-relaxed text-muted">{{ step.text }}</p>
    <div class="mt-4 flex flex-wrap gap-2">
      <button class="btn btn-primary btn-sm" :disabled="busy" @click="next">{{ busy ? 'One moment…' : step.button }}</button>
      <template v-if="last"><RouterLink to="/docs" class="btn btn-ghost btn-sm" @click="tour = null">Read the API docs</RouterLink></template>
      <button v-else-if="!busy" class="btn btn-ghost btn-sm" @click="tour = (tour ?? 0) + 1">Skip</button>
    </div>
  </aside>
</template>
