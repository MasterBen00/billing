import { DurableObject } from 'cloudflare:workers'
import { DAY, HOUR, LIMITS } from '../shared/limits'
import { Billing, BillingError } from './billing'
import { SCHEMA, type Db } from './db'
import { failure, route, type ApiRequest, type ApiResult } from './routes'
import { seed, SEED_DAYS } from './seed'

export interface Call extends ApiRequest {
  secretHash: string
  /** Hash of the whole request, sent with an Idempotency-Key. */
  idempotency?: { key: string; requestHash: string }
}

const utcDay = () => Math.floor(Date.now() / DAY)

/** All billing data of one workspace. Every change is one SQLite transaction. */
export class Workspace extends DurableObject<Env> {
  private db: Db
  private billing: Billing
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
    this.billing = new Billing(this.db)
  }

  async create(sessionHash: string): Promise<{ expiresAt: number }> {
    if (this.exists()) throw new Error('This workspace already exists.')
    // Whole minutes keep the times on screen readable.
    const today = Math.floor(Date.now() / 60_000) * 60_000
    const expiresAt = Date.now() + LIMITS.demoHours * HOUR
    await this.ctx.storage.setAlarm(expiresAt)
    this.change(() => {
      this.ctx.storage.sql.exec(SCHEMA)
      this.db.all('INSERT INTO workspace (id, session_hash, clock, expires_at) VALUES (1, ?, ?, ?)', sessionHash, today - SEED_DAYS * DAY, expiresAt)
      seed(this.billing)
    })
    return { expiresAt }
  }

  async call(req: Call): Promise<ApiResult> {
    if (!this.exists() || !this.access(req.secretHash)) return { status: 401, body: failure('unauthorized', 'This demo has ended or the key is not valid.') }
    try {
      if (req.method === 'GET') return route(this.billing, req)
      return await this.write(req)
    } catch (error) {
      if (error instanceof BillingError) return { status: error.status, body: failure(error.code, error.message) }
      throw error
    }
  }

  /** Managing keys and deleting the workspace need the browser session, not an API key. */
  async manage(secretHash: string, action: { type: 'keys' } | { type: 'add-key'; name: string; hash: string; lastFour: string } | { type: 'remove-key'; id: string } | { type: 'delete' }): Promise<ApiResult> {
    if (!this.exists() || this.access(secretHash) !== 'session') return { status: 401, body: failure('unauthorized', 'This demo has ended.') }
    try {
      if (action.type === 'keys') return { status: 200, body: { data: this.billing.apiKeys() } }
      if (action.type === 'delete') {
        await this.erase()
        return { status: 200, body: { ok: true } }
      }
      await this.reserve()
      return this.change(() => {
        if (action.type === 'add-key') return { status: 201, body: this.billing.addApiKey(action.name, action.hash, action.lastFour, Date.now()) }
        this.billing.removeApiKey(action.id)
        return { status: 200, body: { ok: true } }
      })
    } catch (error) {
      if (error instanceof BillingError) return { status: error.status, body: failure(error.code, error.message) }
      throw error
    }
  }

  async alarm(): Promise<void> {
    if (!this.exists()) return
    const { expiresAt, target } = this.billing.clock()
    if (Date.now() >= expiresAt) return this.erase()
    if (target !== null) await this.moveClock()
    else await this.ctx.storage.setAlarm(expiresAt)
  }

  private async write(req: Call): Promise<ApiResult> {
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
      const answer = route(this.billing, req)
      if (req.idempotency && answer.status < 300) {
        this.db.all('INSERT INTO idempotency (key, request_hash, status, body) VALUES (?, ?, ?, ?)', req.idempotency.key, req.idempotency.requestHash, answer.status, JSON.stringify(answer.body))
      }
      return answer
    })
    if (this.billing.clock().target === null) return result
    await this.moveClock()
    // A saved answer stays as it was; a fresh one shows where the clock got to.
    return req.idempotency ? result : { status: result.status, body: this.billing.clock() }
  }

  /** Handles a batch of renewals, one transaction each, and carries on through the alarm if more are left. */
  private async moveClock(): Promise<void> {
    try {
      for (let i = 0; i < LIMITS.renewalsPerStep; i++) {
        await this.reserve()
        if (!this.change(() => this.billing.stepClock())) return await this.ctx.storage.setAlarm(this.billing.clock().expiresAt)
      }
      await this.ctx.storage.setAlarm(Date.now())
    } catch (error) {
      if (!(error instanceof BillingError)) throw error
      // Out of allowance: stay at the last renewal handled instead of hanging halfway.
      this.change(() => this.billing.stopClock())
      await this.ctx.storage.setAlarm(this.billing.clock().expiresAt)
    }
  }

  private change<T>(work: () => T): T {
    this.db.takeWritten()
    const result = this.db.transaction(() => {
      const value = work()
      const rows = this.db.takeWritten()
      if (rows) this.db.all('UPDATE workspace SET rows_used = rows_used + ?', rows + 1)
      this.lease.rows -= rows + 1
      return value
    })
    return result
  }

  /** Makes sure the next change fits both this demo's own limit and today's shared allowance. */
  private async reserve(): Promise<void> {
    const { rowsUsed, rowsLimit } = this.billing.clock()
    if (rowsUsed + LIMITS.reserveRows > rowsLimit) throw new BillingError(429, 'demo_full', 'This demo has reached its size limit. Start a new one to keep going.')
    const day = utcDay()
    if (this.lease.day === day && this.lease.rows >= LIMITS.reserveRows) return
    if (!await this.env.ALLOWANCE.getByName('all').reserve(day, LIMITS.leaseRows)) {
      throw new BillingError(429, 'daily_limit', "Today's free demo allowance is used up. You can still look around, and changes work again after midnight UTC.")
    }
    this.lease = { day, rows: (this.lease.day === day ? Math.max(0, this.lease.rows) : 0) + LIMITS.leaseRows }
  }

  private exists(): boolean {
    return this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'workspace'").toArray().length > 0
  }

  private access(hash: string): 'session' | 'key' | null {
    if (this.db.all('SELECT 1 FROM workspace WHERE session_hash = ?', hash).length) return 'session'
    return this.db.all('SELECT 1 FROM api_keys WHERE hash = ?', hash).length ? 'key' : null
  }

  private async erase(): Promise<void> {
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }
}

/** One object that keeps all demos together inside Cloudflare's free daily write limit. */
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
