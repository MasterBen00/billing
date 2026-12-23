<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Role } from '../../shared/types'
import { api, ApiError, chooseWorkspace } from '../lib/api'
import { ROLE_NAMES } from '../lib/format'
import { loadMe, me, reset } from '../lib/state'
import LoginForm from '../components/LoginForm.vue'
import Page from '../components/Page.vue'

const router = useRouter()
const token = location.hash.slice(1)
const invite = ref<{ name: string; role: Role } | null>(null)
const problem = ref('')
const busy = ref(false)
const say = (error: unknown) => { problem.value = error instanceof ApiError ? error.message : 'Something went wrong. Please try again.' }
onMounted(async () => {
  loadMe()
  try { invite.value = await api.readInvite(token) } catch (error) { say(error) }
})
async function join() {
  busy.value = true
  problem.value = ''
  try {
    const { id } = await api.acceptInvite(token)
    chooseWorkspace(id)
    reset()
    router.replace('/app')
  } catch (error) { say(error) }
  busy.value = false
}
</script>

<template>
  <Page>
    <LoginForm v-if="invite && me && !me.account" @done="loadMe"><p class="text-sm text-muted">You are invited to <strong class="text-fg">{{ invite.name }}</strong> with the {{ ROLE_NAMES[invite.role].toLowerCase() }} role. Sign in or create an account to join.</p></LoginForm>
    <div v-else-if="invite && me?.account" class="card mx-auto max-w-md p-8 text-center">
      <h1 class="text-2xl font-semibold">Join {{ invite.name }}</h1>
      <p class="mt-2 text-muted">You are signed in as {{ me.account.username }} and will have the {{ ROLE_NAMES[invite.role].toLowerCase() }} role.</p>
      <p v-if="problem" class="mt-4 text-sm text-danger" role="alert">{{ problem }}</p>
      <button class="btn btn-primary mt-6" :disabled="busy" @click="join">Join the team</button>
    </div>
    <div v-else-if="problem" class="card mx-auto max-w-md p-8 text-center"><h1 class="text-2xl font-semibold">This link does not work</h1><p class="mt-2 text-muted">{{ problem }}</p></div>
  </Page>
</template>
