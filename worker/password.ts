import { DurableObject } from 'cloudflare:workers'
import { pbkdf2 } from '@noble/hashes/pbkdf2.js'
import { sha256 } from '@noble/hashes/sha2.js'

const ITERATIONS = 600_000
export const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const bytes = (value: string) => Uint8Array.from(value.match(/../g) ?? [], (pair) => parseInt(pair, 16))

/**
 * Hashing a password takes far longer than a free Worker request may run, so it happens here.
 * This object stores nothing. Workers' own PBKDF2 stops at 100,000 rounds, which is too few.
 */
export class PasswordHasher extends DurableObject<Env> {
  async hash(password: string, salt: string): Promise<string> {
    return hex(pbkdf2(sha256, new TextEncoder().encode(password), bytes(salt), { c: ITERATIONS, dkLen: 32 }))
  }
}
