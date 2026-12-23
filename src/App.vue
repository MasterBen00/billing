<script setup lang="ts">
import { toast } from './lib/toast'
</script>

<template>
  <RouterView />
  <div class="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4" role="status">
    <p v-if="toast" :key="toast.id" class="card max-w-md px-4 py-3 text-sm font-medium shadow-xl" :class="toast.kind === 'error' ? 'text-danger' : 'text-fg'">{{ toast.text }}</p>
  </div>
</template>
