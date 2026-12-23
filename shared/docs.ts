// The API documentation. A test checks that it covers every address and runs each example against the real code.
export interface Endpoint {
  method: 'GET' | 'POST' | 'DELETE'
  /** Under /v1, with `:id` where an id goes. */
  path: string
  text: string
  /** The id used in the example. */
  id?: string
  query?: [name: string, text: string][]
  fields?: [name: string, type: string, text: string][]
  body?: unknown
}
export interface Group { id: string; title: string; text: string; endpoints: Endpoint[] }

const optional = (text: string) => `Optional. ${text}`
const plan: Endpoint['fields'] = [['priceId', 'text', 'The price to move to.'], ['quantity', 'whole number', optional('Number of seats. Always 1 unless the price is per seat.')]]

export const GROUPS: Group[] = [
  { id: 'customers', title: 'Customers', text: 'Someone you bill. A test card decides what happens when they are charged, so no real card number is ever needed.', endpoints: [
    { method: 'POST', path: '/customers', text: 'Add a customer.', fields: [['name', 'text', 'Up to 80 characters.'], ['email', 'text', 'Shown only. Ledgerline sends no email.'], ['currency', 'USD or BDT', 'Every price they subscribe to must use it.'], ['card', 'ok, declined or insufficient_funds', optional('Starts as ok.')]], body: { name: 'Blue Kite', email: 'pay@bluekite.example', currency: 'USD' } },
    { method: 'GET', path: '/customers', text: 'List every customer.' },
    { method: 'GET', path: '/customers/:id', id: 'cus_6', text: 'Read one customer. `credit` is money you owe them, used by later invoices.' },
    { method: 'POST', path: '/customers/:id/card', id: 'cus_6', text: 'Change what happens when they are charged.', fields: [['card', 'ok, declined or insufficient_funds', '']], body: { card: 'ok' } },
  ] },
  { id: 'plans', title: 'Plans and prices', text: 'A plan has one or more prices. A price never changes: add a new one and archive the old one. Amounts are whole cents or poisha.', endpoints: [
    { method: 'POST', path: '/products', text: 'Add a plan.', fields: [['name', 'text', 'Up to 80 characters.'], ['description', 'text', optional('Up to 300 characters.')]], body: { name: 'Studio', description: 'For small design teams.' } },
    { method: 'GET', path: '/products', text: 'List every plan.' },
    { method: 'POST', path: '/prices', text: 'Add a price to a plan.', fields: [['productId', 'text', 'The plan.'], ['currency', 'USD or BDT', ''], ['amount', 'whole number', 'In cents or poisha. 2900 is $29.00.'], ['interval', 'month or year', ''], ['kind', 'flat, seat or usage', optional('Starts as flat.')], ['trialDays', 'whole number', optional('0 to 90.')], ['perUnits', 'whole number', optional('Usage prices only. The amount buys this many units.')], ['includedUnits', 'whole number', optional('Usage prices only. Free units in each period.')]], body: { productId: 'prod_5', currency: 'USD', amount: 2900, interval: 'month', kind: 'seat', trialDays: 7 } },
    { method: 'GET', path: '/prices', text: 'List every price, including archived ones.' },
    { method: 'POST', path: '/prices/:id/archive', id: 'price_5', text: 'Stop new subscriptions to a price. Existing ones keep it.' },
  ] },
  { id: 'coupons', title: 'Coupons', text: 'A percentage or a fixed amount off, for some or all invoices.', endpoints: [
    { method: 'POST', path: '/coupons', text: 'Add a coupon.', fields: [['code', 'text', '3 to 20 letters, numbers, hyphens or underscores.'], ['percentOff', 'whole number', '1 to 100. Send this or amountOff.'], ['amountOff', 'whole number', 'In cents or poisha.'], ['currency', 'USD or BDT', 'Needed with amountOff.'], ['invoices', 'whole number', optional('How many invoices it applies to. Leave it out for every invoice.')]], body: { code: 'SPRING25', percentOff: 25, invoices: 3 } },
    { method: 'GET', path: '/coupons', text: 'List every coupon.' },
    { method: 'POST', path: '/coupons/:id/archive', id: 'cpn_1', text: 'Stop new use. Subscriptions that already have it keep it.' },
  ] },
  { id: 'subscriptions', title: 'Subscriptions', text: 'A subscription is trialing, active, past_due while a payment is being retried, unpaid once the retries are used up, or canceled.', endpoints: [
    { method: 'POST', path: '/subscriptions', text: 'Start a subscription. The first invoice is charged at once unless there is a trial or the price is by usage.', fields: [['customerId', 'text', ''], ['priceId', 'text', ''], ['quantity', 'whole number', optional('Number of seats for a per-seat price.')], ['trialDays', 'whole number', optional('Replaces the trial of the price.')], ['coupon', 'text', optional('A coupon code.')]], body: { customerId: 'cus_6', priceId: 'price_7', quantity: 3, trialDays: 0, coupon: 'SPRING25' } },
    { method: 'GET', path: '/subscriptions', text: 'List subscriptions.', query: [['customerId', 'Only this customer.']] },
    { method: 'GET', path: '/subscriptions/:id', id: 'sub_7', text: 'Read one subscription. `nextAmount` is what the next invoice would come to today.' },
    { method: 'POST', path: '/subscriptions/:id/preview', id: 'sub_7', text: 'See the exact cost of a change without making it.', fields: plan, body: { priceId: 'price_7', quantity: 5 } },
    { method: 'POST', path: '/subscriptions/:id/change', id: 'sub_7', text: 'Change the plan or number of seats. The difference for the rest of the period is invoiced now.', fields: plan, body: { priceId: 'price_7', quantity: 5 } },
    { method: 'POST', path: '/subscriptions/:id/coupon', id: 'sub_7', text: 'Set the coupon from the next invoice on. Send null to remove it.', fields: [['code', 'text or null', '']], body: { code: null } },
    { method: 'POST', path: '/subscriptions/:id/cancel', id: 'sub_7', text: 'Cancel a subscription.', fields: [['when', 'period_end or now', optional('Starts as period_end.')]], body: { when: 'period_end' } },
    { method: 'POST', path: '/subscriptions/:id/resume', id: 'sub_7', text: 'Take back a cancellation at the period end.' },
  ] },
  { id: 'usage', title: 'Usage', text: 'For prices by usage. Give each report an id of your own. If you send it again, it is counted once.', endpoints: [
    { method: 'POST', path: '/usage', text: 'Report up to 100 amounts at a time. All of them are saved or none.', fields: [['data[].id', 'text', 'Your id for this report, up to 100 characters.'], ['data[].subscriptionId', 'text', ''], ['data[].quantity', 'whole number', 'Units used since the last report.']], body: { data: [{ id: 'calls-2027-01-20', subscriptionId: 'sub_4', quantity: 1250 }] } },
  ] },
  { id: 'invoices', title: 'Invoices and credit notes', text: 'An invoice never changes once issued. A credit note corrects it. A failed payment is tried again after 1, 3 and 7 days.', endpoints: [
    { method: 'GET', path: '/invoices', text: 'List invoices, newest first.', query: [['status', 'open, paid or void.'], ['customerId', 'Only this customer.'], ['before', 'Continue after this invoice id.']] },
    { method: 'GET', path: '/invoices/:id', id: 'inv_11', text: 'Read one invoice with its payments, credit notes and ledger entries. Each line has the numbers it was worked out from.' },
    { method: 'POST', path: '/invoices/:id/pay', id: 'inv_11', text: 'Try an open invoice again now. Look at `status` for the result: a declined card is not an API error.' },
    { method: 'POST', path: '/credit-notes', text: 'Correct an invoice.', fields: [['invoiceId', 'text', ''], ['amount', 'whole number', 'In cents or poisha.'], ['method', 'reduce, refund or credit', 'reduce lowers an open invoice. refund returns a card payment. credit keeps it for later invoices.'], ['reason', 'text', 'Up to 120 characters.']], body: { invoiceId: 'inv_11', amount: 2000, method: 'reduce', reason: 'Agreed discount' } },
    { method: 'GET', path: '/credit-notes', text: 'List the latest 100 credit notes.' },
  ] },
  { id: 'portal', title: 'Customer portal', text: 'A page where your customer can change their plan, update their test card, see invoices and cancel. Create a link when they ask for it and send them there.', endpoints: [
    { method: 'POST', path: '/portal-sessions', text: 'Create a link for one customer. It works for an hour.', fields: [['customerId', 'text', ''], ['returnUrl', 'text', optional('An https address, or http://localhost, for the link back to your app.')]], body: { customerId: 'cus_6', returnUrl: 'https://bluekite.example/account' } },
  ] },
  { id: 'webhooks', title: 'Webhook settings', text: 'Tell Ledgerline where to send events. The section on receiving webhooks shows how to check them.', endpoints: [
    { method: 'POST', path: '/webhook-endpoints', text: 'Add an address. The answer is the only time you see the signing secret.', fields: [['url', 'text', 'A public https address.'], ['types', 'list of text', optional('The events to send. Leave it out for all.')]], body: { url: 'https://bluekite.example/webhooks/ledgerline', types: ['payment.failed', 'subscription.canceled'] } },
    { method: 'GET', path: '/webhook-endpoints', text: 'List your addresses.' },
    { method: 'POST', path: '/webhook-endpoints/:id/disable', id: 'we_1', text: 'Stop sending for now. Nothing is recorded for it while it is off.' },
    { method: 'POST', path: '/webhook-endpoints/:id/enable', id: 'we_1', text: 'Start sending again.' },
    { method: 'GET', path: '/deliveries', text: 'List deliveries with every attempt, newest first.', query: [['endpointId', 'Only this address.'], ['before', 'Continue after this delivery id.']] },
    { method: 'POST', path: '/deliveries/:id/resend', id: 'dlv_1', text: 'Send one again now, with a new set of retries.' },
    { method: 'DELETE', path: '/webhook-endpoints/:id', id: 'we_1', text: 'Remove an address.' },
  ] },
  { id: 'reports', title: 'Events, ledger and overview', text: 'What happened, and where the money stands.', endpoints: [
    { method: 'GET', path: '/events', text: 'List events, newest first.', query: [['customerId', 'Only this customer.'], ['after', 'Only events after this event id.'], ['before', 'Continue after this event id.']] },
    { method: 'GET', path: '/ledger', text: 'List ledger entries. Positive amounts are debits and negative ones are credits. Each transaction adds up to zero.', query: [['before', 'Continue after this entry id.']] },
    { method: 'GET', path: '/overview', text: 'Recurring revenue, subscriptions by status, open invoices, what is due next and account balances.' },
  ] },
  { id: 'clock', title: 'Test clock', text: 'Each workspace has its own time. Move it forward to see renewals and retries happen in order.', endpoints: [
    { method: 'GET', path: '/clock', text: 'Read the time. `target` is set while a long move is still running.' },
    { method: 'POST', path: '/clock/advance', text: 'Move the time forward, up to 366 days. Send `by` or `to`.', fields: [['by', 'day, week or month', ''], ['to', 'UTC time', 'Such as 2027-01-31T00:00:00Z.']], body: { by: 'day' } },
  ] },
]

export const ERRORS: [status: string, meaning: string][] = [
  ['400', 'Something in the request is not valid. The message says what.'],
  ['401', 'The key is missing, wrong or was removed, or the workspace no longer exists.'],
  ['404', 'There is no such record or address.'],
  ['409', 'The request is fine but not possible now, such as paying a paid invoice. Read error.code.'],
  ['413', 'The request is larger than 16 KB.'],
  ['429', 'Too many requests in a minute (200), or a daily or demo limit was reached.'],
]
