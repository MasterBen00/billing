import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import type { BillingEvent, Clock, Me, Role } from '../../shared/types'
import { api, ApiError, current } from './api'
import { notify } from './toast'

export const clock = ref<Clock | null>(null)
export const ended = ref(false)
export const me = ref<Me | null>(null)
/** A demo visitor owns their demo. */
export const role = computed<Role | null>(() => (current ? me.value?.workspaces.find((w) => w.id === current)?.role ?? null : 'owner'))
export const canEdit = computed(() => role.value !== null && role.value !== 'viewer')
export async function loadMe() { try { me.value = await api.me() } catch (error) { fail(error) } }
/** What the last clock move did, newest first. Null when there is nothing to show. */
export const happened = shallowRef<{ from: number; to: number; events: BillingEvent[]; more: boolean } | null>(null)
/** Goes up whenever data may have changed, so open screens load again. */
const revision = ref(0)

export function reset() { clock.value = null; ended.value = false; happened.value = null }

function fail(error: unknown) {
  if (error instanceof ApiError && error.status === 401) ended.value = true
  else notify(error instanceof ApiError ? error.message : 'Something went wrong. Please try again.', 'error')
}

export async function refresh() {
  try { clock.value = await api.clock() } catch (error) { fail(error) }
  revision.value++
}

/** Runs a change, then refreshes every open screen. Returns null after showing the reason if it failed. */
export async function act<T>(work: () => Promise<T>, done?: string): Promise<T | null> {
  try {
    const result = await work()
    if (done) notify(done)
    return result
  } catch (error) {
    fail(error)
    return null
  } finally { if (!ended.value) await refresh() }
}

export async function moveClock(move: { by: 'day' | 'week' | 'month' } | { to: number }) {
  const from = clock.value
  if (!from) return
  await act(async () => {
    const last = (await api.events()).data[0]?.id
    let now = await api.advance(move)
    clock.value = now
    const target = now.target
    while (now.target !== null) {
      await new Promise((resolve) => setTimeout(resolve, 400))
      clock.value = now = await api.clock()
    }
    const events = await api.events({ after: last })
    happened.value = { from: from.now, to: now.now, events: events.data, more: events.hasMore }
    if (target !== null && now.now < target) notify('The clock stopped early because this workspace reached a limit.', 'error')
  })
}

/** Loads now and again after every change. An older answer never replaces a newer one. */
export function useData<T>(load: () => Promise<T>, also?: () => unknown): { data: Ref<T | null>; error: Ref<string> } {
  const data = shallowRef<T | null>(null)
  const error = ref('')
  let turn = 0
  watch([revision, () => also?.()], async () => {
    const mine = ++turn
    try {
      const value = await load()
      if (mine === turn) { data.value = value; error.value = '' }
    } catch (e) {
      if (mine !== turn) return
      if (e instanceof ApiError && e.status === 401) ended.value = true
      else error.value = e instanceof ApiError ? e.message : 'This could not be loaded.'
    }
  }, { immediate: true })
  onBeforeUnmount(() => { turn++ })
  return { data, error }
}
