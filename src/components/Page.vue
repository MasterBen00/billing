<script setup lang="ts">
import LogoMark from './LogoMark.vue'
import ThemeToggle from './ThemeToggle.vue'
</script>

<template>
  <div class="mx-auto max-w-4xl px-4 pb-16 sm:px-6">
    <header class="flex items-center justify-between gap-4 py-5"><RouterLink to="/" class="flex items-center gap-3"><LogoMark /><span class="font-display text-lg font-semibold">Ledgerline</span></RouterLink><ThemeToggle /></header>
    <main class="mt-8"><slot /></main>
  </div>
</template>
