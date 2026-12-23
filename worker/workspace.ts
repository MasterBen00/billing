import { DurableObject } from 'cloudflare:workers'
import { DAY, HOUR, LIMITS } from '../shared/limits'
import type { AuditEntry, InvoiceDetail, ListPage, PortalInvoice, Role } from '../shared/types'
import { Billing, BillingError } from './billing'
import { PORTAL_TABLE, SCHEMA, type Db } from './db'
import { Portal } from './portal'
import { changes, failure, route, type ApiRequest, type ApiResult } from './routes'
import { seed, SEED_DAYS } from './seed'
import { deliver, Webhooks } from './webhooks'

/** An API key or demo session is checked here. A team member was already checked by `Accounts`. */
export type Caller = { via: 'secret'; hash: string } | { via: 'member'; username: string; role: Role }
export interface Call extends ApiRequest {
  caller: Caller
  /** Hash of the whole request, sent with an Idempotency-Key. */
  idempotency?: { key: string; requestHash: string }
}
export type Action =
  | { type: 'keys' } | { type: 'add-key'; name: string; hash: string; lastFour: string } | { type: 'remove-key'; id: string }
  | { type: 'audit'; before?: string } | { type: 'rename'; name: string } | { type: 'delete' }

/** Webhooks sent each time the alarm runs, and how many at once. */
const SEND_BATCH = 20
const SEND_TOGETHER = 5
interface Person { name: string; role: Role; key: boolean }
const utcDay = () => Math.floor(Date.now() / DAY)

/** All billing data of one workspace. Every change is one SQLite transaction. */
export class Workspace extends DurableObject<Env> {
  private db: Db
  private billing: Billing
  private webhooks: Webhooks
  private portal: Portal
  private upgraded = false
  /** When the one alarm is set for, if known. Setting it costs a written row. */
  private alarmAt: number | null = null
  /** Rows this workspace may still write today, reserved from the shared allowance. Losing it only wastes a little. */
  private lease = { day: 0, rows: 0 }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql } = ctx.storage
    let written = 0
    this.db = {
      all: <T>(query: string, ...args: (string | number | null)[]) => {
        const cursor = sql.exec(query, ...args)
        const rows = cursor.toArray() as T[]
        written += cursor.rowsWritten
        return rows
      },
      transaction: (work) => ctx.storage.transactionSync(work),
      takeWritten: () => { const n = written; written = 0; return n },
    }
    this.webhooks = new Webhooks(this.db)
    this.billing = new Billing(this.db, (id, type) => this.webhooks.enqueue(id, type))
    this.portal = new Portal(this.db, this.billing)
  }

  async create(input: { kind: 'demo'; sessionHash: string } | { kind: 'saved'; id: string; name: string; sample: boolean }): Promise<{ expiresAt: number }> {
    if (this.exists()) throw new Error('This workspace already exists.')
    // Whole minutes keep the times on screen readable.
    const today = Math.floor(Date.now() / 60_000) * 60_000
    const demo = input.kind === 'demo'
    const sample = demo || input.sample
    const expiresAt = Date.now() + (demo ? LIMITS.demoHours * HOUR : LIMITS.idleDays * DAY)
    await this.setAlarm(expiresAt)
    this.change(() => {
      this.ctx.storage.sql.exec(SCHEMA)
      this.db.all('INSERT INTO workspace (id, kind, ref, name, session_hash, clock, expires_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
        input.kind, demo ? '' : input.id, demo ? 'Demo' : input.name, demo ? input.sessionHash : '', sample ? today - SEED_DAYS * DAY : today, expiresAt)
      if (sample) seed(this.billing)
    })
    return { expiresAt }
  }

  async call(req: Call): Promise<ApiResult> {
    return this.answer(req.caller, async (person) => {
      const action = changes(req)
      if (action === null) return this.route(req)
      if (person.role === 'viewer') throw new BillingError(403, 'read_only', 'Your role can look at this workspace but not change it.')
      return this.write(req, person.name, action)
    })
  }

  /** For a customer holding a portal link. */
  async visit(secretHash: string, req: ApiRequest): Promise<ApiResult> {
    const visitor = this.exists() ? this.portal.visitor(secretHash) : null
    if (!visitor) return { status: 401, body: failure('link_expired', 'This link has expired. Go back and open the page again.') }
    this.touch()
    return this.guard(async () => {
      if (req.method === 'GET' && req.path === '') return { status: 200, body: this.portal.home(visitor) }
      const inner = this.portal.translate(req, visitor)
      const action = changes(inner)
      const result = action === null ? this.route(inner) : await this.write(inner, `Customer ${this.billing.customer(visitor.customerId).name}`, action)
      if (!inner.path.startsWith('/invoices/')) return result
      const { ledger: _ledger, creditable: _creditable, ...invoice } = result.body as InvoiceDetail
      return { status: result.status, body: invoice satisfies PortalInvoice }
    })
  }

  /** Keys, the audit log and the workspace itself. These need a person, never an API key. */
  async manage(caller: Caller, action: Action): Promise<ApiResult> {
    return this.answer(caller, async (person) => {
      if (person.key) throw new BillingError(403, 'person_needed', 'An API key cannot do this. Use the Ledgerline site.')
      if (action.type === 'keys') return { status: 200, body: { data: this.billing.apiKeys() } }
      if (action.type === 'audit') return { status: 200, body: this.audit(action.before) }
      if (person.role === 'viewer') throw new BillingError(403, 'read_only', 'Your role can look at this workspace but not change it.')
      if (person.role !== 'owner' && (action.type === 'delete' || action.type === 'rename')) throw new BillingError(403, 'owner_needed', 'Only an owner can do this.')
      if (action.type === 'delete') {
        await this.erase()
        return { status: 200, body: { ok: true } }
      }
      await this.reserve()
      return this.change(() => {
        if (action.type === 'add-key') {
          const key = this.billing.addApiKey(action.name, action.hash, action.lastFour, Date.now())
          this.log(person.name, `Created the API key ${action.name}`, key.id)
          return { status: 201, body: key }
        }
        if (action.type === 'rename') {
          this.db.all('UPDATE workspace SET name = ?', action.name)
          this.log(person.name, `Renamed the workspace to ${action.name}`, null)
        } else {
          this.billing.removeApiKey(action.id)
          this.log(person.name, 'Removed an API key', action.id)
        }
        return { status: 200, body: { ok: true } }
      })
    })
  }

  /** Team changes happen in `Accounts` and are written down here. */
  async record(actor: string, action: string, objectId: string | null): Promise<void> {
    if (this.exists()) this.change(() => this.log(actor, action, objectId))
  }

  async alarm(): Promise<void> {
    this.alarmAt = null
    // Also clears demos made by an earlier version.
    if (!this.exists()) return this.erase()
    const { expiresAt, target } = this.billing.clock()
    if (Date.now() >= expiresAt) return this.erase()
    if (target !== null) await this.moveClock()
    const paused = await this.sendWebhooks()
    if (this.exists()) await this.schedule(paused ? (utcDay() + 1) * DAY : 0)
  }

  private async answer(caller: Caller, work: (person: Person) => Promise<ApiResult>): Promise<ApiResult> {
    const person = this.exists() ? this.person(caller) : null
    if (!person) return { status: 401, body: failure('unauthorized', 'This workspace no longer exists or the key is not valid.') }
    this.touch()
    return this.guard(() => work(person))
  }

  private async guard(work: () => Promise<ApiResult>): Promise<ApiResult> {
    try {
      return await work()
    } catch (error) {
      if (error instanceof BillingError) return { status: error.status, body: failure(error.code, error.message) }
      throw error
    }
  }

  /** Sends what is due. True when it had to stop because a limit was reached. */
  private async sendWebhooks(): Promise<boolean> {
    const due = this.webhooks.due(SEND_BATCH)
    for (let i = 0; i < due.length; i += SEND_TOGETHER) {
      try {
        await this.reserve()
      } catch (error) {
        if (error instanceof BillingError) return true
        throw error
      }
      const group = due.slice(i, i + SEND_TOGETHER)
      const attempts = await Promise.all(group.map(deliver))
      // It may have been deleted while the requests were on their way.
      if (!this.exists()) return false
      // If this is lost, the webhook goes out again, so receivers may see the same event id twice.
      group.forEach((d, n) => this.change(() => this.webhooks.finish(d.id, attempts[n]!)))
    }
    return false
  }

  /** The one alarm goes to whatever is next: the clock, a webhook or the end of the workspace. */
  private async schedule(webhooksFrom = 0): Promise<void> {
    const { expiresAt, target } = this.billing.clock()
    const webhook = this.webhooks.nextAt()
    await this.setAlarm(target !== null ? Date.now() : webhook === null ? expiresAt : Math.min(expiresAt, Math.max(webhook, webhooksFrom)))
  }
  private async setAlarm(at: number): Promise<void> {
    if (this.alarmAt === at) return
    this.alarmAt = at
    await this.ctx.storage.setAlarm(at)
  }

  private route(req: ApiRequest): ApiResult { return route({ billing: this.billing, webhooks: this.webhooks, portal: this.portal }, req) }

  private async write(req: ApiRequest & Pick<Call, 'idempotency'>, actor: string, action: string): Promise<ApiResult> {
    await this.reserve()
    const result = this.change((): ApiResult => {
      if (req.idempotency) {
        const [saved] = this.db.all<{ request_hash: string; status: number; body: string }>('SELECT request_hash, status, body FROM idempotency WHERE key = ?', req.idempotency.key)
        if (saved) {
          if (saved.request_hash !== req.idempotency.requestHash) throw new BillingError(409, 'idempotency_mismatch', 'This Idempotency-Key was already used for a different request.')
          return { status: saved.status, body: JSON.parse(saved.body) }
        }
      }
      if (this.billing.clock().target !== null) throw new BillingError(409, 'clock_moving', 'The clock is still moving. Try again in a moment.')
      const answer = this.route(req)
      const { id, customerId } = (answer.body ?? {}) as { id?: unknown; customerId?: unknown }
      const object = id ?? customerId
      this.log(actor, action, typeof object === 'string' ? object : null)
      if (req.idempotency && answer.status < 300) {
        this.db.all('INSERT INTO idempotency (key, request_hash, status, body) VALUES (?, ?, ?, ?)', req.idempotency.key, req.idempotency.requestHash, answer.status, JSON.stringify(answer.body))
      }
      return answer
    })
    const moving = this.billing.clock().target !== null
    if (moving) await this.moveClock()
    await this.schedule()
    if (!moving) return result
    // A saved answer stays as it was; a fresh one shows where the clock got to.
    return req.idempotency ? result : { status: result.status, body: this.billing.clock() }
  }

  /** Handles a batch of renewals and retries, one transaction each. The alarm carries on if more are left. */
  private async moveClock(): Promise<void> {
    try {
      for (let i = 0; i < LIMITS.renewalsPerStep; i++) {
        await this.reserve()
        if (!this.change(() => this.billing.stepClock())) return
      }
    } catch (error) {
      if (!(error instanceof BillingError)) throw error
      // Out of allowance: stay at the last renewal handled instead of hanging halfway.
      this.change(() => this.billing.stopClock())
    }
  }

  private change<T>(work: () => T): T {
    this.db.takeWritten()
    const result = this.db.transaction(() => {
      const value = work()
      const rows = this.db.takeWritten()
      // A demo has one limit for its whole life. A saved workspace starts again each day.
      if (rows) this.db.all("UPDATE workspace SET rows_used = CASE WHEN kind = 'saved' AND rows_day <> ? THEN 0 ELSE rows_used END + ?, rows_day = ?", utcDay(), rows + 1, utcDay())
      this.lease.rows -= rows + 1
      return value
    })
    return result
  }

  /** Makes sure the next change fits both this workspace's own limit and today's shared allowance. */
  private async reserve(): Promise<void> {
    const { rowsUsed, rowsLimit, saved } = this.billing.clock()
    if (rowsUsed + LIMITS.reserveRows > rowsLimit) {
      throw saved ? new BillingError(429, 'workspace_limit', 'This workspace has made all the changes it can today. It works again after midnight UTC.')
        : new BillingError(429, 'demo_full', 'This demo has reached its size limit. Start a new one to keep going.')
    }
    const day = utcDay()
    if (this.lease.day === day && this.lease.rows >= LIMITS.reserveRows) return
    if (!await this.env.ALLOWANCE.getByName('all').reserve(day, LIMITS.leaseRows)) {
      throw new BillingError(429, 'daily_limit', "Today's free allowance is used up. You can still look around, and changes work again after midnight UTC.")
    }
    this.lease = { day, rows: (this.lease.day === day ? Math.max(0, this.lease.rows) : 0) + LIMITS.leaseRows }
  }

  /** A demo made before the current tables counts as ended. It would be deleted within a day anyway. */
  private exists(): boolean {
    const found = this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'workspace' AND sql LIKE '%schema_version%'").toArray().length > 0
    if (found && !this.upgraded) {
      this.ctx.storage.sql.exec(PORTAL_TABLE)
      this.upgraded = true
    }
    return found
  }

  private person(caller: Caller): Person | null {
    const saved = this.billing.clock().saved
    if (caller.via === 'member') return saved ? { name: caller.username, role: caller.role, key: false } : null
    if (!saved && this.db.all("SELECT 1 FROM workspace WHERE session_hash = ?", caller.hash).length) return { name: 'Demo visitor', role: 'owner', key: false }
    const [key] = this.db.all<{ name: string }>('SELECT name FROM api_keys WHERE hash = ?', caller.hash)
    return key ? { name: `API key ${key.name}`, role: 'developer', key: true } : null
  }

  /** Using a saved workspace keeps it. Written at most once a day. */
  private touch(): void {
    const { saved, expiresAt } = this.billing.clock()
    const until = Date.now() + LIMITS.idleDays * DAY
    if (saved && expiresAt < until - DAY) this.db.all('UPDATE workspace SET expires_at = ?', until)
  }

  private log(actor: string, action: string, objectId: string | null): void {
    this.db.all('INSERT INTO audit_log (actor, action, object_id, at, clock) SELECT ?, ?, ?, ?, clock FROM workspace', actor, action, objectId, Date.now())
  }

  private audit(before?: string): ListPage<AuditEntry> {
    const id = before === undefined ? Number.MAX_SAFE_INTEGER : Number(/^log_(\d{1,15})$/.exec(before)?.[1] ?? 0)
    const rows = this.db.all<{ id: number; actor: string; action: string; object_id: string | null; at: number; clock: number }>(`SELECT * FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ${LIMITS.pageSize + 1}`, id)
    return {
      data: rows.slice(0, LIMITS.pageSize).map((r) => ({ id: `log_${r.id}`, actor: r.actor, action: r.action, objectId: r.object_id, at: r.at, clock: r.clock })),
      hasMore: rows.length > LIMITS.pageSize,
    }
  }

  private async erase(): Promise<void> {
    const [w] = this.exists() ? this.db.all<{ ref: string }>('SELECT ref FROM workspace') : []
    if (w?.ref) await this.env.ACCOUNTS.getByName('all').removeWorkspace(w.ref)
    this.alarmAt = null
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }
}

/** One object that keeps all workspaces together inside Cloudflare's free daily write limit. */
export class Allowance extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS days (day INTEGER PRIMARY KEY, rows INTEGER NOT NULL)')
  }

  async reserve(day: number, rows: number): Promise<boolean> {
    return this.ctx.storage.sql.exec(`
      INSERT INTO days (day, rows) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET rows = rows + excluded.rows
      WHERE rows + excluded.rows <= ? RETURNING rows
    `, day, rows, LIMITS.dailyRows).toArray().length === 1
  }
}
