export const VERIFY_NODE = `import { createHmac, timingSafeEqual } from 'node:crypto'

// body is the raw text of the request, before parsing it as JSON
export function verify(secret, signature, body) {
  const [, time, sent] = /^t=(\\d+),v1=([0-9a-f]{64})$/.exec(signature) ?? []
  if (!time || Math.abs(Date.now() / 1000 - time) > 300) return false
  const expected = createHmac('sha256', secret).update(time + '.' + body).digest()
  return timingSafeEqual(expected, Buffer.from(sent, 'hex'))
}`

export const LIBRARY = 'https://github.com/MasterBen00/ledgerline-spring-boot-starter'
export const SPRING_POM = `<repository>
  <id>jitpack.io</id>
  <url>https://jitpack.io</url>
</repository>

<dependency>
  <groupId>com.github.masterben00</groupId>
  <artifactId>ledgerline-spring-boot-starter</artifactId>
  <version>v0.1.0</version>
</dependency>`
export const SPRING_CODE = `var customer = ledgerline.createCustomer("Blue Kite", "pay@bluekite.example", "USD");
ledgerline.createSubscription(new NewSubscription(customer.id(), "price_7"));

@EventListener
void on(LedgerlineEvent event) {
    // Only webhooks with a valid signature arrive here.
}`
