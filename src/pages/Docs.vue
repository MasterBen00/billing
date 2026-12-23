<script setup lang="ts">
import { onMounted } from 'vue'
import { LIMITS, WEBHOOK_RETRY_MINUTES } from '../../shared/limits'
import { ERRORS, GROUPS, type Endpoint } from '../../shared/docs'
import { EVENT_TYPES } from '../../shared/types'
import examples from '../lib/examples.json'
import { LIBRARY, SPRING_CODE, SPRING_POM, VERIFY_NODE } from '../lib/samples'
import CopyButton from '../components/CopyButton.vue'
import LogoMark from '../components/LogoMark.vue'
import ThemeToggle from '../components/ThemeToggle.vue'

const answers = examples as Record<string, unknown>
const answer = (e: Endpoint) => JSON.stringify(answers[`${e.method} ${e.path}`], null, 2)
const curl = (e: Endpoint) => [
  `curl ${e.method === 'GET' ? '' : `-X ${e.method} `}${location.origin}/v1${e.path.replace(':id', e.id ?? '')}`,
  '-H "Authorization: Bearer $LEDGERLINE_KEY"',
  ...(e.method === 'POST' ? ['-H "Content-Type: application/json"', `-d '${JSON.stringify(e.body ?? {})}'`] : []),
].join(' \\\n  ')
const start = `curl ${location.origin}/v1/customers \\
  -H "Authorization: Bearer $LEDGERLINE_KEY"`
const wait = (minutes: number) => (minutes < 60 ? `${minutes} minutes`.replace(/^1 minutes/, '1 minute') : `${minutes / 60} hours`)
const guides = [['start', 'Getting started'], ['errors', 'Errors'], ['repeat', 'Safe repeats'], ['lists', 'Lists, money and time'], ['receive', 'Receiving webhooks'], ['spring', 'Spring Boot']] as const
// The page is loaded on demand, after the browser has already looked for the #place.
// Fonts change the height of the page, so they come first.
onMounted(async () => { await document.fonts.ready; if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView() })
</script>

<template>
  <div class="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
    <header class="flex items-center justify-between gap-4 py-5">
      <RouterLink to="/" class="flex items-center gap-3"><LogoMark /><span class="font-display text-lg font-semibold">Ledgerline</span></RouterLink>
      <div class="flex items-center gap-4"><RouterLink to="/app" class="link text-sm">Open the app</RouterLink><ThemeToggle /></div>
    </header>
    <div class="mt-6 grid grid-cols-1 gap-10 lg:grid-cols-[13rem_1fr]">
      <nav aria-label="On this page" class="text-sm lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:self-start lg:overflow-auto">
        <p class="mb-2 font-medium">Guides</p>
        <ul class="flex flex-wrap gap-x-4 gap-y-2 lg:block lg:space-y-2"><li v-for="[id, title] in guides" :key="id"><a :href="`#${id}`" class="text-muted hover:text-fg">{{ title }}</a></li></ul>
        <p class="mt-5 mb-2 font-medium">Reference</p>
        <ul class="flex flex-wrap gap-x-4 gap-y-2 lg:block lg:space-y-2"><li v-for="g in GROUPS" :key="g.id"><a :href="`#${g.id}`" class="text-muted hover:text-fg">{{ g.title }}</a></li></ul>
      </nav>

      <main class="min-w-0 [&_section]:scroll-mt-6 [&_article]:scroll-mt-6">
        <h1 class="text-4xl font-semibold">API documentation</h1>
        <p class="mt-3 max-w-2xl leading-relaxed text-muted">A JSON API for plans, subscriptions, usage and invoices, always in test mode. The answers on this page come from running each example against the real code.</p>

        <section id="start" class="mt-12">
          <h2 class="text-2xl font-semibold">Getting started</h2>
          <ol class="mt-4 max-w-2xl list-decimal space-y-2 pl-5 leading-relaxed text-muted">
            <li><RouterLink to="/account" class="link">Create an account</RouterLink> and a workspace. A demo works too, but it is deleted after a day.</li>
            <li>Create a key under Developers. It is shown once and only reaches that workspace. Keep it on your server.</li>
            <li>Send it with every request, as below.</li>
          </ol>
          <div class="mt-4 flex items-start gap-3"><pre class="code flex-1" tabindex="0">{{ start }}</pre><CopyButton :text="start" label="Copy command" icon-only /></div>
        </section>

        <section id="errors" class="mt-12">
          <h2 class="text-2xl font-semibold">Errors</h2>
          <p class="mt-3 max-w-2xl leading-relaxed text-muted">Every error looks like <code class="font-mono text-sm text-fg">{"error":{"code":"not_found","message":"This customer does not exist."}}</code>. Use the code in your program and the message for people. Nothing is saved when a request fails.</p>
          <dl class="card mt-4 px-5 text-sm"><div v-for="[status, meaning] in ERRORS" :key="status" class="flex gap-5 border-t border-line py-3 first:border-t-0"><dt class="font-mono font-medium">{{ status }}</dt><dd class="text-muted">{{ meaning }}</dd></div></dl>
        </section>

        <section id="repeat" class="mt-12">
          <h2 class="text-2xl font-semibold">Safe repeats</h2>
          <p class="mt-3 max-w-2xl leading-relaxed text-muted">When a request times out you cannot know whether it worked. Send an <code class="font-mono text-sm text-fg">Idempotency-Key</code> header with each POST that changes something, and send the same key when you try again. You get the first answer back and nothing happens twice. The same key with a different request is refused with 409.</p>
        </section>

        <section id="lists" class="mt-12">
          <h2 class="text-2xl font-semibold">Lists, money and time</h2>
          <ul class="mt-3 max-w-2xl list-disc space-y-2 pl-5 leading-relaxed text-muted">
            <li>Lists answer with <code class="font-mono text-sm text-fg">data</code>. Long ones hold {{ LIMITS.pageSize }} and say <code class="font-mono text-sm text-fg">hasMore</code>. Send the last id as <code class="font-mono text-sm text-fg">before</code> for the next page.</li>
            <li>Money is a whole number of cents or poisha, so 2900 is $29.00.</li>
            <li>Times in answers are milliseconds since 1970 in UTC. Billing times follow the test clock. Deliveries, keys and portal links use real time.</li>
          </ul>
        </section>

        <section id="receive" class="mt-12">
          <h2 class="text-2xl font-semibold">Receiving webhooks</h2>
          <p class="mt-3 max-w-2xl leading-relaxed text-muted">Answer with any 2xx status within {{ LIMITS.webhookTimeout / 1000 }} seconds. Otherwise the event is sent again after {{ WEBHOOK_RETRY_MINUTES.map(wait).join(', ') }}. Events can arrive twice or out of order, so remember the <code class="font-mono text-sm text-fg">Ledgerline-Event-Id</code> of each one and read the current record from the API when the order matters.</p>
          <p class="mt-3 max-w-2xl leading-relaxed text-muted">Check <code class="font-mono text-sm text-fg">Ledgerline-Signature</code> before trusting one. It is <code class="font-mono text-sm text-fg">t=seconds,v1=signature</code>, where the signature is the HMAC-SHA256 of the time, a dot and the exact body, using your signing secret.</p>
          <div class="mt-4 flex items-start gap-3"><pre class="code flex-1" tabindex="0">{{ VERIFY_NODE }}</pre><CopyButton :text="VERIFY_NODE" label="Copy code" icon-only /></div>
          <h3 class="mt-6 font-semibold">Event types</h3>
          <ul class="mt-2 grid gap-1 font-mono text-xs text-muted sm:grid-cols-2"><li v-for="t in EVENT_TYPES" :key="t">{{ t }}</li></ul>
        </section>

        <section id="spring" class="mt-12">
          <h2 class="text-2xl font-semibold">Spring Boot</h2>
          <p class="mt-3 max-w-2xl leading-relaxed text-muted">The <a :href="LIBRARY" class="link" target="_blank" rel="noopener">Ledgerline library for Spring Boot</a> has a client that repeats failed requests safely, and checks webhooks for you. It needs Java 17 or newer and Spring Boot 4.2. Add both parts to your <code class="font-mono text-sm text-fg">pom.xml</code>, the first inside <code class="font-mono text-sm text-fg">repositories</code> and the second inside <code class="font-mono text-sm text-fg">dependencies</code>:</p>
          <div class="mt-4 flex items-start gap-3"><pre class="code flex-1" tabindex="0">{{ SPRING_POM }}</pre><CopyButton :text="SPRING_POM" label="Copy dependency" icon-only /></div>
          <p class="mt-4 max-w-2xl leading-relaxed text-muted">Set <code class="font-mono text-sm text-fg">LEDGERLINE_API_KEY</code> and, for webhooks, <code class="font-mono text-sm text-fg">LEDGERLINE_WEBHOOK_SECRET</code>. Then use it like this:</p>
          <div class="mt-4 flex items-start gap-3"><pre class="code flex-1" tabindex="0">{{ SPRING_CODE }}</pre><CopyButton :text="SPRING_CODE" label="Copy code" icon-only /></div>
          <p class="mt-4 max-w-2xl leading-relaxed text-muted">The library comes with a sample app and steps to run it.</p>
        </section>

        <section v-for="g in GROUPS" :id="g.id" :key="g.id" class="mt-16 border-t border-line pt-10">
          <h2 class="text-2xl font-semibold">{{ g.title }}</h2>
          <p class="mt-3 max-w-2xl leading-relaxed text-muted">{{ g.text }}</p>
          <article v-for="e in g.endpoints" :key="e.method + e.path" class="mt-9">
            <h3 class="font-mono text-sm font-semibold break-all"><span class="text-accent">{{ e.method }}</span> /v1{{ e.path }}</h3>
            <p class="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{{ e.text }}</p>
            <dl v-if="e.fields || e.query" class="mt-3 max-w-2xl text-sm">
              <div v-for="[name, type, text] in e.fields" :key="name" class="border-t border-line py-2"><dt class="inline"><code class="font-mono text-xs font-medium">{{ name }}</code> <span class="text-xs text-muted">{{ type }}</span></dt><dd v-if="text" class="text-muted">{{ text }}</dd></div>
              <div v-for="[name, text] in e.query" :key="name" class="border-t border-line py-2"><dt class="inline"><code class="font-mono text-xs font-medium">?{{ name }}</code></dt><dd class="text-muted">{{ text }}</dd></div>
            </dl>
            <div class="mt-3 flex items-start gap-3"><pre class="code flex-1" tabindex="0">{{ curl(e) }}</pre><CopyButton :text="curl(e)" label="Copy command" icon-only /></div>
            <details class="mt-2"><summary class="cursor-pointer text-sm text-muted hover:text-fg">Example answer</summary><pre class="code mt-2 max-h-96" tabindex="0">{{ answer(e) }}</pre></details>
          </article>
        </section>
      </main>
    </div>
  </div>
</template>
