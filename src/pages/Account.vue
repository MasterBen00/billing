<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { LIMITS } from '../../shared/limits'
import { api, ApiError, chooseWorkspace } from '../lib/api'
import { ROLE_NAMES } from '../lib/format'
import { loadMe, me, reset } from '../lib/state'
import { notify } from '../lib/toast'
import LoginForm from '../components/LoginForm.vue'
import Modal from '../components/Modal.vue'
import Page from '../components/Page.vue'

const router = useRouter()
onMounted(loadMe)
const busy = ref(false)
const create = reactive({ name: '', sample: true })
const password = reactive({ current: '', next: '' })
const goodbye = ref('')
const modal = ref<InstanceType<typeof Modal>>()
/** `act` would reload the open workspace, and there is none here. */
async function run(work: () => Promise<unknown>, done?: string): Promise<boolean> {
  busy.value = true
  try {
    await work()
    if (done) notify(done)
    return true
  } catch (error) {
    notify(error instanceof ApiError ? error.message : 'Something went wrong. Please try again.', 'error')
    return false
  } finally {
    await loadMe()
    busy.value = false
  }
}
function open(id: string | null) { chooseWorkspace(id); reset(); router.push('/app') }
async function add() {
  let id = ''
  if (await run(async () => { id = (await api.createWorkspace(create.name, create.sample)).id })) open(id)
}
async function signOut() { if (await run(api.signOut, 'Signed out')) chooseWorkspace(null) }
async function change() { if (await run(() => api.changePassword(password.current, password.next), 'Password changed. Other browsers were signed out.')) Object.assign(password, { current: '', next: '' }) }
async function destroy() {
  const done = await run(() => api.deleteAccount(goodbye.value), 'Account deleted')
  goodbye.value = ''
  if (done) { chooseWorkspace(null); modal.value?.close() }
}
</script>

<template>
  <Page>
    <LoginForm v-if="me && !me.account" @done="loadMe"><p class="text-sm text-muted">An account keeps your workspaces and lets you share them with a team. The demo works without one.</p></LoginForm>
    <template v-else-if="me?.account">
      <div class="flex items-center justify-between gap-4"><h1 class="text-3xl font-semibold">{{ me.account.username }}</h1><button class="btn btn-ghost btn-sm" :disabled="busy" @click="signOut">Sign out</button></div>
      <div class="mt-8 grid grid-cols-1 gap-8 md:grid-cols-2">
        <section>
          <h2 class="mb-3 text-lg font-semibold">Workspaces</h2>
          <ul class="card px-5">
            <li v-for="w in me.workspaces" :key="w.id" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm first:border-t-0"><span class="min-w-0 font-medium break-words">{{ w.name }}<span class="block text-xs font-normal text-muted">{{ ROLE_NAMES[w.role] }}</span></span><button class="btn btn-primary btn-sm" :aria-label="`Open ${w.name}`" @click="open(w.id)">Open</button></li>
            <li v-if="!me.workspaces.length" class="py-5 text-sm text-muted">None yet. Create one to start.</li>
          </ul>
          <button v-if="me.demo" class="btn btn-ghost btn-sm mt-3" @click="open(null)">Back to the demo</button>
        </section>
        <section>
          <h2 class="mb-3 text-lg font-semibold">New workspace</h2>
          <form class="card grid gap-4 p-5" @submit.prevent="add">
            <label><span class="label">Name</span><input v-model="create.name" class="field" required maxlength="40" /></label>
            <label class="flex items-center gap-2 text-sm"><input v-model="create.sample" type="checkbox" />Start with sample customers</label>
            <button class="btn btn-primary" :disabled="busy">Create workspace</button>
            <p class="text-xs text-muted">You can own {{ LIMITS.workspacesPerAccount }}. It stays in test mode and is deleted after {{ LIMITS.idleDays }} days without use.</p>
          </form>
        </section>
        <section>
          <h2 class="mb-3 text-lg font-semibold">Change password</h2>
          <form class="card grid gap-4 p-5" @submit.prevent="change">
            <input class="hidden" autocomplete="username" :value="me.account.username" readonly aria-hidden="true" tabindex="-1" />
            <label><span class="label">Current password</span><input v-model="password.current" class="field" type="password" autocomplete="current-password" required maxlength="128" /></label>
            <label><span class="label">New password, at least 15 characters</span><input v-model="password.next" class="field" type="password" autocomplete="new-password" required minlength="15" maxlength="128" /></label>
            <button class="btn btn-ghost" :disabled="busy">Change password</button>
          </form>
        </section>
        <section>
          <h2 class="mb-3 text-lg font-semibold">Delete account</h2>
          <div class="card p-5"><p class="text-sm text-muted">Delete the workspaces you own alone first.</p><button class="btn btn-danger btn-sm mt-4" @click="modal?.open()">Delete account</button></div>
        </section>
      </div>
      <Modal ref="modal" title="Delete your account?"><form class="grid gap-4" @submit.prevent="destroy"><p class="text-sm text-muted">You leave every team and cannot sign in again. This cannot be undone.</p><label><span class="label">Password</span><input v-model="goodbye" class="field" type="password" autocomplete="current-password" required maxlength="128" /></label><button class="btn btn-danger" :disabled="busy">Delete account</button></form></Modal>
    </template>
  </Page>
</template>
