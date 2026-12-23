export const VERIFY_NODE = `import { createHmac, timingSafeEqual } from 'node:crypto'

// body is the raw text of the request, before parsing it as JSON
export function verify(secret, signature, body) {
  const [, time, sent] = /^t=(\\d+),v1=([0-9a-f]{64})$/.exec(signature) ?? []
  if (!time || Math.abs(Date.now() / 1000 - time) > 300) return false
  const expected = createHmac('sha256', secret).update(time + '.' + body).digest()
  return timingSafeEqual(expected, Buffer.from(sent, 'hex'))
}`
