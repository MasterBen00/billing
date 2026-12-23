<script setup lang="ts">
import { reactive, ref } from 'vue'
import { api, ApiError } from '../lib/api'

const emit = defineEmits<{ done: [] }>()
const create = ref(false)
const form = reactive({ username: '', password: '' })
const problem = ref('')
const busy = ref(false)
async function submit() {
  busy.value = true
  problem.value = ''
  try {
    await (create.value ? api.signUp(form) : api.signIn(form))
    form.password = ''
    emit('done')
  } catch (error) { problem.value = error instanceof ApiError ? error.message : 'Something went wrong. Please try again.' }
  busy.value = false
}
</script>

<template>
  <form class="card mx-auto grid max-w-md gap-4 p-6 sm:p-8" @submit.prevent="submit">
    <h1 class="text-2xl font-semibold">{{ create ? 'Create an account' : 'Sign in' }}</h1>
    <slot />
    <label><span class="label">Username</span><input v-model="form.username" class="field" autocomplete="username" autocapitalize="none" spellcheck="false" required minlength="3" maxlength="32" pattern="[A-Za-z0-9_\-]+" title="Letters, numbers, hyphens and underscores" /></label>
    <label><span class="label">Password</span><input v-model="form.password" class="field" type="password" :autocomplete="create ? 'new-password' : 'current-password'" required :minlength="create ? 15 : undefined" maxlength="128" /></label>
    <p v-if="create" class="text-sm text-muted">Use at least 15 characters. A few random words work well. No email is collected, so a forgotten password cannot be reset. Keep it in a password manager.</p>
    <p v-if="problem" class="text-sm text-danger" role="alert">{{ problem }}</p>
    <button class="btn btn-primary" :disabled="busy">{{ busy ? 'One moment…' : create ? 'Create account' : 'Sign in' }}</button>
    <p class="text-sm text-muted">{{ create ? 'Already have an account?' : 'New here?' }} <button type="button" class="link" @click="create = !create; problem = ''">{{ create ? 'Sign in' : 'Create an account' }}</button></p>
  </form>
</template>
