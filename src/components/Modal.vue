<script setup lang="ts">
import { ref } from 'vue'
defineProps<{ title: string }>()
const dialog = ref<HTMLDialogElement>()
defineExpose({ open: () => dialog.value?.showModal(), close: () => dialog.value?.close() })
</script>

<template>
  <dialog ref="dialog" class="card m-auto w-[min(32rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] overflow-auto p-6 text-fg" :aria-label="title" @click.self="dialog?.close()">
    <div class="mb-5 flex items-start justify-between gap-4">
      <h2 class="text-xl font-semibold">{{ title }}</h2>
      <button type="button" class="btn btn-ghost btn-sm" @click="dialog?.close()">Close</button>
    </div>
    <slot />
  </dialog>
</template>
