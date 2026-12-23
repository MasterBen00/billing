import { DurableObject } from 'cloudflare:workers'
import { DAY, LIMITS } from '../shared/limits'
import type { Me, Role, Team, WorkspaceSummary } from '../shared/types'
import { hex } from './password'
import { failure, type ApiResult } from './routes'

const SESSION_DAYS = 30
const INVITE_DAYS = 7
const WINDOW = 15 * 60_000
const ok = (body: unknown = { ok: true }, status = 200): ApiResult => ({ status, body })
const fail = (status: number, code: string, message: string): ApiResult => ({ status, body: failure(code, message) })
const SIGNED_OUT = fail(401, 'signed_out', 'Sign in to continue.')

interface Account { id: string; username: string; salt: string; hash: string }
export interface Access { workspace: string; account: string; username: string; role: Role }

/** Accounts, sessions, and who belongs to which workspace. Billing data is never here. */
export class Accounts extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, username TEXT NOT NULL, username_key TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS members (workspace_id TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (workspace_id, account_id)) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS invites (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL, expires_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, resets_at INTEGER NOT NULL, count INTEGER NOT NULL) STRICT, WITHOUT ROWID;
    `)
  }

  // ---- Signing in ---------------------------------------------------------

  async register(username: string, password: string, ip: string, tokenHash: string): Promise<ApiResult> {
    const key = username.toLowerCase()
    if (!this.attempt(`ip:${ip}`, 30) || !this.attempt(`new:${ip}`, 5)) return TOO_MANY
    if (this.one<{ n: number }>('SELECT COUNT(*) AS n FROM accounts')!.n >= LIMITS.accounts) return fail(409, 'full', 'No more accounts can be created right now. The demo still works without one.')
    const taken = () => (this.one('SELECT 1 AS found FROM accounts WHERE username_key = ?', key) ? fail(409, 'username_taken', 'That username is taken.') : null)
    const early = taken()
    if (early) return early
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)))
    const hash = await this.hash(key, password, salt)
    // Someone may have taken it while the password was being hashed.
    const late = taken()
    if (late) return late
    const id = `acc_${hex(crypto.getRandomValues(new Uint8Array(8)))}`
    this.run('INSERT INTO accounts (id, username, username_key, salt, hash, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, username, key, salt, hash, Date.now())
    this.openSession(id, tokenHash)
    return ok({ account: { id, username } }, 201)
  }

  async signIn(username: string, password: string, ip: string, tokenHash: string): Promise<ApiResult> {
    const key = username.toLowerCase()
    if (!this.attempt(`ip:${ip}`, 30) || !this.attempt(`name:${key}`, 10)) return TOO_MANY
    const account = this.one<Account>('SELECT * FROM accounts WHERE username_key = ?', key)
    // An unknown name takes as long as a wrong password, so names cannot be discovered by timing.
    const hash = await this.hash(key, password, account?.salt ?? '00'.repeat(16))
    if (!account || !same(hash, account.hash)) return fail(401, 'wrong_login', 'The username or password is incorrect.')
    this.openSession(account.id, tokenHash)
    return ok({ account: { id: account.id, username: account.username } })
  }

  async signOut(tokenHash: string): Promise<void> { this.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash) }

  /** Signs out every other browser as well. */
  async changePassword(tokenHash: string, current: string, next: string): Promise<ApiResult> {
    const account = this.account(tokenHash)
    if (!account) return SIGNED_OUT
    if (!await this.verify(account, current)) return fail(403, 'wrong_password', 'The current password is incorrect.')
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)))
    const hash = await this.hash(account.username.toLowerCase(), next, salt)
    this.run('UPDATE accounts SET salt = ?, hash = ? WHERE id = ?', salt, hash, account.id)
    this.run('DELETE FROM sessions WHERE account_id = ? AND token_hash <> ?', account.id, tokenHash)
    return ok()
  }

  async deleteAccount(tokenHash: string, password: string): Promise<ApiResult> {
    const account = this.account(tokenHash)
    if (!account) return SIGNED_OUT
    if (!await this.verify(account, password)) return fail(403, 'wrong_password', 'The password is incorrect.')
    const alone = this.workspaces(account.id).find((w) => w.role === 'owner' && this.owners(w.id) === 1)
    if (alone) return fail(409, 'last_owner', `Delete ${alone.name} first, or make someone else its owner.`)
    this.ctx.storage.transactionSync(() => {
      for (const table of ['members', 'sessions']) this.run(`DELETE FROM ${table} WHERE account_id = ?`, account.id)
      this.run('DELETE FROM accounts WHERE id = ?', account.id)
    })
    return ok()
  }

  async me(tokenHash: string): Promise<Omit<Me, 'demo'>> {
    const account = this.account(tokenHash)
    return { account: account ? { id: account.id, username: account.username } : null, workspaces: account ? this.workspaces(account.id) : [] }
  }

  /** The one check behind every request to a saved workspace. */
  async access(tokenHash: string, workspace: string): Promise<Access | null> {
    const account = this.account(tokenHash)
    const member = account && this.one<{ role: Role }>('SELECT role FROM members WHERE workspace_id = ? AND account_id = ?', workspace, account.id)
    return account && member ? { workspace, account: account.id, username: account.username, role: member.role } : null
  }

  // ---- Workspaces and teams -----------------------------------------------

  async addWorkspace(tokenHash: string, id: string, name: string): Promise<ApiResult> {
    const account = this.account(tokenHash)
    if (!account) return SIGNED_OUT
    if (this.workspaces(account.id).filter((w) => w.role === 'owner').length >= LIMITS.workspacesPerAccount) return fail(409, 'limit_reached', `You can own ${LIMITS.workspacesPerAccount} workspaces.`)
    this.ctx.storage.transactionSync(() => {
      this.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', id, name, Date.now())
      this.run("INSERT INTO members (workspace_id, account_id, role) VALUES (?, ?, 'owner')", id, account.id)
    })
    return ok({ id, name, role: 'owner' } satisfies WorkspaceSummary, 201)
  }

  async renameWorkspace(id: string, name: string): Promise<void> { this.run('UPDATE workspaces SET name = ? WHERE id = ?', name, id) }

  async removeWorkspace(id: string): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      for (const table of ['members', 'invites']) this.run(`DELETE FROM ${table} WHERE workspace_id = ?`, id)
      this.run('DELETE FROM workspaces WHERE id = ?', id)
    })
  }

  async team({ workspace, account, role }: Access): Promise<Team> {
    return {
      members: this.all<{ id: string; username: string; role: Role }>('SELECT accounts.id, username, role FROM members JOIN accounts ON accounts.id = account_id WHERE workspace_id = ? ORDER BY username_key', workspace)
        .map((m) => ({ ...m, you: m.id === account })),
      invites: role === 'owner'
        ? this.all<{ id: string; role: Role; expires_at: number }>('SELECT id, role, expires_at FROM invites WHERE workspace_id = ? AND expires_at > ? ORDER BY expires_at', workspace, Date.now()).map((i) => ({ id: i.id, role: i.role, expiresAt: i.expires_at }))
        : [],
    }
  }

  async invite(workspace: string, role: Role, tokenHash: string): Promise<ApiResult> {
    this.run('DELETE FROM invites WHERE expires_at <= ?', Date.now())
    const { n } = this.one<{ n: number }>('SELECT (SELECT COUNT(*) FROM members WHERE workspace_id = ?1) + (SELECT COUNT(*) FROM invites WHERE workspace_id = ?1) AS n', workspace)!
    if (n >= LIMITS.members) return fail(409, 'limit_reached', `A team can have ${LIMITS.members} people, counting open invitations.`)
    const id = `ivt_${hex(crypto.getRandomValues(new Uint8Array(6)))}`
    const expiresAt = Date.now() + INVITE_DAYS * DAY
    this.run('INSERT INTO invites (id, workspace_id, token_hash, role, expires_at) VALUES (?, ?, ?, ?, ?)', id, workspace, tokenHash, role, expiresAt)
    return ok({ id, role, expiresAt }, 201)
  }

  async removeInvite(workspace: string, id: string): Promise<ApiResult> {
    return this.all('DELETE FROM invites WHERE id = ? AND workspace_id = ? RETURNING id', id, workspace).length ? ok() : fail(404, 'not_found', 'This invitation no longer exists.')
  }

  async readInvite(tokenHash: string): Promise<ApiResult> {
    const invite = this.findInvite(tokenHash)
    return invite ? ok({ name: invite.name, role: invite.role }) : INVITE_GONE
  }

  /** Works once. */
  async acceptInvite(session: string, tokenHash: string): Promise<ApiResult> {
    const account = this.account(session)
    if (!account) return SIGNED_OUT
    const invite = this.findInvite(tokenHash)
    if (!invite) return INVITE_GONE
    if (this.one('SELECT 1 AS found FROM members WHERE workspace_id = ? AND account_id = ?', invite.workspace_id, account.id)) return fail(409, 'already_member', `You are already in ${invite.name}.`)
    this.ctx.storage.transactionSync(() => {
      this.run('INSERT INTO members (workspace_id, account_id, role) VALUES (?, ?, ?)', invite.workspace_id, account.id, invite.role)
      this.run('DELETE FROM invites WHERE token_hash = ?', tokenHash)
    })
    return ok({ id: invite.workspace_id, name: invite.name, role: invite.role } satisfies WorkspaceSummary)
  }

  /** A null role removes the member. */
  async setRole(workspace: string, member: string, role: Role | null): Promise<ApiResult> {
    const current = this.one<{ role: Role; username: string }>('SELECT role, username FROM members JOIN accounts ON accounts.id = account_id WHERE workspace_id = ? AND account_id = ?', workspace, member)
    if (!current) return fail(404, 'not_found', 'This person is not in the team.')
    if (current.role === 'owner' && role !== 'owner' && this.owners(workspace) === 1) return fail(409, 'last_owner', 'A workspace needs at least one owner. Make someone else an owner first.')
    if (role === null) this.run('DELETE FROM members WHERE workspace_id = ? AND account_id = ?', workspace, member)
    else this.run('UPDATE members SET role = ? WHERE workspace_id = ? AND account_id = ?', role, workspace, member)
    return ok({ username: current.username })
  }

  // ---- Internals ----------------------------------------------------------

  private all<T>(query: string, ...args: (string | number)[]): T[] { return this.ctx.storage.sql.exec(query, ...args).toArray() as T[] }
  private one<T>(query: string, ...args: (string | number)[]): T | undefined { return this.all<T>(query, ...args)[0] }
  private run(query: string, ...args: (string | number)[]): void { this.all(query, ...args) }

  private account(tokenHash: string): Account | undefined {
    return this.one<Account>('SELECT accounts.* FROM sessions JOIN accounts ON accounts.id = account_id WHERE token_hash = ? AND expires_at > ?', tokenHash, Date.now())
  }
  private workspaces(account: string): WorkspaceSummary[] {
    return this.all<WorkspaceSummary>('SELECT workspaces.id, name, role FROM members JOIN workspaces ON workspaces.id = workspace_id WHERE account_id = ? ORDER BY created_at', account)
  }
  private owners(workspace: string): number { return this.one<{ n: number }>("SELECT COUNT(*) AS n FROM members WHERE workspace_id = ? AND role = 'owner'", workspace)!.n }
  private findInvite(tokenHash: string) {
    return this.one<{ workspace_id: string; name: string; role: Role }>('SELECT workspace_id, name, role FROM invites JOIN workspaces ON workspaces.id = workspace_id WHERE token_hash = ? AND expires_at > ?', tokenHash, Date.now())
  }

  private openSession(account: string, tokenHash: string): void {
    const now = Date.now()
    this.run('DELETE FROM sessions WHERE expires_at <= ?', now)
    this.run('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)', tokenHash, account, now + SESSION_DAYS * DAY)
  }

  /** Counts one try. False once there have been too many in 15 minutes. */
  private attempt(key: string, most: number): boolean {
    const now = Date.now()
    this.run('DELETE FROM attempts WHERE resets_at <= ?', now)
    const count = this.one<{ count: number }>('SELECT count FROM attempts WHERE key = ?', key)?.count ?? 0
    if (count >= most) return false
    this.run('INSERT INTO attempts (key, resets_at, count) VALUES (?, ?, 1) ON CONFLICT (key) DO UPDATE SET count = count + 1', key, now + WINDOW)
    return true
  }
  private async verify(account: Account, password: string): Promise<boolean> {
    const key = account.username.toLowerCase()
    return this.attempt(`name:${key}`, 10) && same(await this.hash(key, password, account.salt), account.hash)
  }
  /** Spread over 16 objects, so one slow sign-in does not hold up everyone. */
  private hash(username: string, password: string, salt: string): Promise<string> {
    let shard = 0
    for (const c of username) shard = (shard * 31 + c.charCodeAt(0)) % 16
    return this.env.PASSWORD_HASHER.getByName(String(shard)).hash(password, salt)
  }
}

const TOO_MANY = fail(429, 'too_many_attempts', 'Too many attempts. Wait 15 minutes and try again.')
const INVITE_GONE = fail(404, 'invite_gone', 'This invitation was already used, withdrawn or has expired. Ask for a new one.')
function same(a: string, b: string): boolean {
  let different = a.length ^ b.length
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return different === 0
}
