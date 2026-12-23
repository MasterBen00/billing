<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ROLES, type Role } from '../../shared/types'
import { api, chooseWorkspace, current } from '../lib/api'
import { formatDate, ROLE_NAMES } from '../lib/format'
import { act, clock, loadMe, role, useData } from '../lib/state'
import CopyButton from '../components/CopyButton.vue'
import Modal from '../components/Modal.vue'

const router = useRouter()
const { data, error } = useData(async () => (current ? api.team() : null))
const owner = computed(() => role.value === 'owner')
const inviteRole = ref<Role>('developer')
const link = ref('')
const name = ref('')
const busy = ref(false)
const modal = ref<InstanceType<typeof Modal>>()
async function run<T>(work: () => Promise<T>, done?: string) { busy.value = true; const result = await act(work, done); busy.value = false; return result }
async function invite() {
  const result = await run(() => api.invite(inviteRole.value))
  // After the #, so it is never sent to a server as part of an address.
  if (result) link.value = `${location.origin}/join#${result.token}`
}
async function setRole(id: string, select: HTMLSelectElement, was: Role) {
  if (!await run(() => api.setRole(id, select.value as Role), 'Role changed')) select.value = was
  await loadMe()
}
async function remove(id: string, you: boolean) {
  if (await run(() => api.removeMember(id), you ? 'You left the team' : 'Removed from the team') && you) leave()
}
async function rename() { if (await run(() => api.renameWorkspace(name.value), 'Name changed')) { name.value = ''; await loadMe() } }
async function destroy() { if (await run(api.deleteWorkspace, 'Workspace deleted')) leave() }
function leave() { chooseWorkspace(null); router.push('/account') }
const CAN: Record<Role, string> = { owner: 'Everything, including the team', developer: 'Billing, API keys and webhooks', viewer: 'Look, but change nothing' }
</script>

<template>
  <h1 class="text-3xl font-semibold">Team</h1>
  <template v-if="!current">
    <p class="card mt-5 max-w-2xl p-6 text-muted">A demo is private to this browser. <RouterLink to="/account" class="link">Create an account</RouterLink> to keep a workspace, invite people and choose what each of them may do.</p>
  </template>
  <template v-else>
    <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
    <div v-if="data" class="mt-5 grid grid-cols-1 gap-8 lg:grid-cols-[1.35fr_1fr]">
      <section class="min-w-0">
        <h2 class="mb-3 text-lg font-semibold">People</h2>
        <ul class="card px-5">
          <li v-for="m in data.members" :key="m.id" class="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3 text-sm first:border-t-0">
            <span class="font-medium">{{ m.username }}<span v-if="m.you" class="font-normal text-muted"> (you)</span></span>
            <span class="flex items-center gap-2">
              <select v-if="owner" class="field btn-sm !w-auto" :aria-label="`Role of ${m.username}`" :value="m.role" :disabled="busy" @change="setRole(m.id, $event.target as HTMLSelectElement, m.role)"><option v-for="r in ROLES" :key="r" :value="r">{{ ROLE_NAMES[r] }}</option></select>
              <span v-else class="text-muted">{{ ROLE_NAMES[m.role] }}</span>
              <button v-if="owner || m.you" class="btn btn-danger btn-sm" :aria-label="m.you ? 'Leave the team' : `Remove ${m.username}`" :disabled="busy" @click="remove(m.id, m.you)">{{ m.you ? 'Leave' : 'Remove' }}</button>
            </span>
          </li>
        </ul>
        <dl class="mt-4 grid gap-1 text-sm text-muted"><div v-for="r in ROLES" :key="r" class="flex gap-2"><dt class="font-medium text-fg">{{ ROLE_NAMES[r] }}:</dt><dd>{{ CAN[r] }}</dd></div></dl>
      </section>
      <div v-if="owner" class="grid min-w-0 grid-cols-1 content-start gap-8">
        <section>
          <h2 class="mb-3 text-lg font-semibold">Invite someone</h2>
          <div class="card p-5">
            <form class="flex items-end gap-2" @submit.prevent="invite"><label class="flex-1"><span class="label">Role</span><select v-model="inviteRole" class="field"><option v-for="r in ROLES" :key="r" :value="r">{{ ROLE_NAMES[r] }}</option></select></label><button class="btn btn-primary" :disabled="busy">Create link</button></form>
            <div v-if="link" class="mt-4 rounded-xl bg-raised p-4"><p class="text-sm font-medium">Send this link yourself. It works once, for 7 days, and is not shown again.</p><p class="mt-2 font-mono text-xs break-all">{{ link }}</p><CopyButton class="mt-3" :text="link" label="Copy link" /></div>
            <ul v-if="data.invites.length" class="mt-4"><li v-for="i in data.invites" :key="i.id" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm"><span>{{ ROLE_NAMES[i.role] }}<span class="block text-xs text-muted">open until {{ formatDate(i.expiresAt) }}</span></span><button class="btn btn-ghost btn-sm" :disabled="busy" @click="run(() => api.removeInvite(i.id), 'Invitation withdrawn')">Withdraw</button></li></ul>
          </div>
        </section>
        <section>
          <h2 class="mb-3 text-lg font-semibold">Workspace</h2>
          <div class="card p-5">
            <form class="flex items-end gap-2" @submit.prevent="rename"><label class="flex-1"><span class="label">Name</span><input v-model="name" class="field" required maxlength="40" :placeholder="clock?.name" /></label><button class="btn btn-ghost" :disabled="busy">Rename</button></form>
            <div class="mt-5 flex items-center justify-between gap-4 border-t border-line pt-5"><p class="text-sm text-muted">It is deleted after 90 days without use.</p><button class="btn btn-danger btn-sm" :disabled="busy" @click="modal?.open()">Delete it</button></div>
          </div>
        </section>
      </div>
    </div>
    <Modal ref="modal" title="Delete this workspace?"><p class="text-sm text-muted">Everything in {{ clock?.name }} is deleted for the whole team. This cannot be undone.</p><button class="btn btn-danger mt-5" :disabled="busy" @click="destroy">Delete {{ clock?.name }}</button></Modal>
  </template>
</template>
