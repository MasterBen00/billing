// Runs the real Worker and Durable Object classes on in-memory SQLite.
import { DatabaseSync } from 'node:sqlite'
import { expect, vi } from 'vitest'
import { createHash } from 'node:crypto'

vi.mock('cloudflare:workers', () => ({ DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} } }))
// The Worker is type-checked by its own tsconfig; these paths keep its global types out of this one.
const workspaceModule: string = '../worker/workspace'
const indexModule: string = '../worker/index'
export const { Workspace, Allowance } = await import(/* @vite-ignore */ workspaceModule)
const { default: app, Accounts, PasswordHasher } = await import(/* @vite-ignore */ indexModule)
export { PasswordHasher }

export const SITE = 'https://ledgerline.test'
export let env: Record<string, unknown>
export let objects: Map<string, { object: any; alarm: number | null; wipe(): void }>

/** Real classes on in-memory SQLite, created on first use like Durable Objects. */
function namespace(Class: any) {
  return {
    getByName(name: string) {
      const id = `${Class.name}:${name}`
      if (!objects.has(id)) {
        let sqlite = new DatabaseSync(':memory:')
        const entry = { object: null as any, alarm: null as number | null, wipe() { sqlite = new DatabaseSync(':memory:') } }
        const exec = (query: string, ...args: (string | number | null)[]) => {
          if (query.trim().split(';').length > 2) { sqlite.exec(query); return { toArray: () => [], rowsWritten: 0 } }
          const rows = sqlite.prepare(query).all(...args)
          return { toArray: () => rows, rowsWritten: /^\s*(INSERT|UPDATE|DELETE)/.test(query) ? 1 : 0 }
        }
        const storage = {
          sql: { exec },
          setAlarm: async (at: number) => { entry.alarm = at }, deleteAlarm: async () => { entry.alarm = null }, deleteAll: async () => entry.wipe(),
          transactionSync(work: () => unknown) {
            sqlite.exec('BEGIN')
            try { const v = work(); sqlite.exec('COMMIT'); return v } catch (e) { sqlite.exec('ROLLBACK'); throw e }
          },
        }
        entry.object = new Class({ storage }, env)
        objects.set(id, entry)
      }
      return objects.get(id)!.object
    },
  }
}

export function start() {
  objects = new Map()
  env = { DEMO_LIMITER: { limit: async () => ({ success: true }) }, API_LIMITER: { limit: async () => ({ success: true }) }, AUTH_LIMITER: { limit: async () => ({ success: true }) } }
  env.WORKSPACE = namespace(Workspace)
  env.ALLOWANCE = namespace(Allowance)
  env.ACCOUNTS = namespace(Accounts)
  // The real one is slow on purpose. It has its own test.
  env.PASSWORD_HASHER = { getByName: () => ({ hash: async (password: string, salt: string) => createHash('sha256').update(salt + password).digest('hex') }) }
}

export type Headers = Record<string, string>
export const request = async (method: string, path: string, headers: Headers = {}, body?: unknown) => {
  const res: Response = await app.request(SITE + path, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }, env)
  return { status: res.status, body: await res.json() as any, cookie: res.headers.get('Set-Cookie') }
}
export async function demo() {
  const { cookie, status } = await request('POST', '/api/demo', { Origin: SITE })
  expect(status).toBe(201)
  expect(cookie).toMatch(/^__Host-ledgerline=.*HttpOnly; SameSite=Lax; Secure$/)
  const session = { Cookie: cookie!.split(';')[0]!, Origin: SITE }
  const { body } = await request('POST', '/api/keys', session, { name: 'Test' })
  return { session, key: { Authorization: `Bearer ${body.key}` }, secret: body.key as string }
}
export const person = { name: 'New', email: 'new@example.com', currency: 'USD' }
export const workspaceEntry = (n = -1) => [...objects.values()].filter((o) => o.object instanceof Workspace).at(n)!
