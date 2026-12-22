import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Brew } from '../types'
import {
  asAutoAt,
  asEvery,
  asIdle,
  asText,
  asTtl,
  clock,
  DEFAULT_IDLE,
  DEFAULT_MESSAGE,
  defaultEvery,
  dollars,
  equivalents,
  isSent,
  MAX_TEXT,
  MIN_EVERY,
  MIN_IDLE,
  nextPokeAt,
  overLine,
  parseClock,
  parseDuration,
  paysOffFor,
  pokeGuess,
  pokeWasCold,
  readTiming,
  readRate,
  sized,
  span,
  TTL_1H,
  TTL_5M,
  ttlByPlan,
  ttlFromCost,
  warmth,
  writeRate,
} from './brew'
import type { Limit, Usage, Warmth } from './brew'
import {
  asKeptWake,
  blocking,
  DEFAULT_TIMER_WAKE,
  DEFAULT_WAKE,
  isNear,
  isWakeKey,
  MARK,
  MAX_AUTO_WAKES,
  MAX_WAKE,
  parseWake,
  wakeAfter,
  wakeKey,
} from './wake'
import type { Block, KeptWake } from './wake'

// The session's switch, kept by the host so a reload of the mod finds it.
const brew = atom({ plugin: 'cache-caffeine', key: 'brew' } as const, {
  isOn: false,
  until: 0,
  lastAt: 0,
  activeAt: 0,
  isAutoDeclined: false,
  isAutoWaiting: false,
  isForever: false,
  isWakeLit: false,
  autoWakes: 0,
})

// A booked wake: when it fires, what it waits out, what Claude is told (settled
// when it is booked), the session it belongs to, and whether `wake auto` booked it.
type Armed = { at: number; label: string; text: string; session: string; isAuto: boolean }

type Caffeine = Brew & {
  // a main-thread turn is running; its own requests keep the cache warm
  isBusy: boolean
  // the running turn is the person's own, or they sent a prompt while it ran
  isOwnTurn: boolean
  // a poke submitted, then running in its own turn
  poke: 'none' | 'sent' | 'running'
  pokeTurnId: string
  sentAt: number
  // no poke before this: set when one failed, so an outage is not poked every tick
  retryAt: number
  pokes: number
  // what the pokes cost this session, in input-token equivalents
  spent: number
  lastPoke: Usage | null
  // whether the last poke found the cache still warm
  lastWarm: boolean | null
  limits: Limit[]
  context: number
  model: string
  // the TTL sources, in ttlOf's order: the person's override, a 1h cost
  // reading, request timing; else Claude Code's choice by plan
  ttl: number | null
  // only ever 1h (a 1.25x cost cannot tell 5m from 1h); cleared by a cache found cold
  // inside the hour, unless that request priced at 1h itself
  measuredTtl: number | null
  // the running turn's last request priced at 1h: its cold cache was a prefix change, not an expiry
  isPriced: boolean
  // what request timing says, for models caffeine has no price for
  timedTtl: number | null
  // what emptied the cache (compaction, /clear); pokes wait for the next request to rewrite it
  heldBy: string
  // the running poke was a first request (after a compaction or on another model),
  // so its write says nothing about the pokes before it
  isPokeExempt: boolean
  // caffeine sent the poke itself, in this conversation: found cold, it tells auto to leave
  // caffeine off (one the person asked for, or still running at a /clear or /resume, does not)
  isPokeOwn: boolean
  // the last time a request found the cache cold, and the gap before it
  coldAt: number
  coldGap: number
  // settings kept across sessions
  message: string
  every: number | null
  isBanded: boolean
  idle: number
  // turn on by itself once the context passes this many tokens; 0 is never
  autoAt: number
  // the band's message field is open
  isEditing: boolean
  // the steam's shimmer
  frame: number
  bandId: string
  // the wake
  armed: Armed | null
  // the last reply failed on the usage limit
  isHit: boolean
  // the reset someone said "not now" to; the wake row stays down until it passes
  dismissed: number
  // counts the conversations: a /clear starts another, and what was under way for the last one stops
  talk: number
  // the wake prompt submitted and waiting for its turn, then that turn: a wake
  // is not a turn of the person's own
  wakeSent: string
  wakeTurnId: string
  // said once that `wake auto` stopped booking, until the person's next turn
  isCapTold: boolean
  // `wake auto` is booking a wake
  isBooking: boolean
  // the reset `wake auto` said it could not book for
  unbookable: number
  // what the person last sent, until its turn starts: theirs, whatever it says
  typed: string
}

const MINUTE = 60_000
// where a prompt comes from when a person sent it: the prompt box, Remote Control, an SDK host, Slack
const PERSON = new Set(['composer', 'bridge', 'sdk', 'slack-ping'])
// `/caffeine warm` alone
const WARM = 60 * MINUTE

// a 1h-priced request, then timing, then the plan
const ttlOf = (c: Caffeine) => c.ttl ?? c.measuredTtl ?? c.timedTtl ?? ttlByPlan(c.limits)

// Where the TTL comes from, for /caffeine status.
function ttlSource(c: Caffeine): string {
  if (c.ttl !== null) return 'set with /caffeine ttl'
  if (c.measuredTtl !== null) return 'measured from what requests cost'
  if (c.timedTtl !== null) return 'measured from request timing'
  if (c.limits.length) return 'the subscription default'
  return c.lastAt ? 'the API-key default' : 'a guess until the first reply shows the plan'
}
const everyOf = (c: Caffeine) => c.every ?? defaultEvery(ttlOf(c))
const ttlLabel = (ms: number) => (ms >= TTL_1H ? '1h' : '5m')

// Says how it went: a toast, and a line in the transcript that outlasts it.
function tell($: EngineInterface, text: string): void {
  $.ui.toast(`caffeine: ${text}`)
  $.ui.log(`caffeine: ${text}`)
}

async function setting<T>($: EngineInterface, key: string, fallback: T): Promise<T> {
  try {
    const value = await $.store.get(key)
    return value === undefined || value === null ? fallback : (value as T)
  } catch {
    return fallback
  }
}

async function load($: EngineInterface, c: Caffeine): Promise<void> {
  c.message = asText(await setting<unknown>($, 'message', null)) ?? DEFAULT_MESSAGE
  c.every = asEvery(await setting<unknown>($, 'every', null))
  c.isBanded = (await setting<unknown>($, 'band', true)) !== false
  c.idle = asIdle(await setting<unknown>($, 'idle', null))
  c.ttl = asTtl(await setting<unknown>($, 'ttl', null))
  c.autoAt = asAutoAt(await setting<unknown>($, 'autoAt', 0))
}

const isWakeAuto = async ($: EngineInterface) => (await setting<unknown>($, 'wakeAuto', false)) === true
const wakePrompt = async ($: EngineInterface) => asText(await setting<unknown>($, 'wakePrompt', null))

async function keep($: EngineInterface, c: Caffeine): Promise<void> {
  const kept: Brew = {
    isOn: c.isOn,
    until: c.until,
    lastAt: c.lastAt,
    activeAt: c.activeAt,
    isAutoDeclined: c.isAutoDeclined,
    isAutoWaiting: c.isAutoWaiting,
    isForever: c.isForever,
    isWakeLit: c.isWakeLit,
    autoWakes: c.autoWakes,
  }
  await update($, brew, () => kept).catch(() => undefined)
}

// How long caffeine stays on: to a set time, or until turned off.
function howLong(c: Caffeine, now: number): string {
  if (c.until) {
    return `until ${clock(c.until, now)} (${span(c.until - now)} left)`
  }
  return c.isForever || c.armed
    ? 'until you turn it off'
    : `until you turn it off (or ${span(c.idle).replace(' 00m', '')} idle)`
}

// One line for the band, the status line and /caffeine status.
function describe(c: Caffeine, now: number): { text: string; color?: string; isDim?: boolean } {
  if (!c.isOn) {
    return { text: 'caffeine off', isDim: true }
  }
  const tail = [c.pokes ? `${c.pokes} poke${c.pokes === 1 ? '' : 's'}` : '', howLong(c, now)]
    .filter(Boolean)
    .map((t) => ` · ${t}`)
    .join('')
  const over = overLine(c.limits)
  if (over) {
    return { text: `caffeine paused · ${over.label} limit ${over.percent}%${tail}`, color: 'yellow' }
  }
  if (c.lastAt === 0) {
    const why = c.heldBy ? `waits for your next message after the ${c.heldBy}` : 'waits for the first reply'
    return { text: `caffeine on · ${why}${tail}`, color: 'green' }
  }
  if (c.isBusy || c.poke !== 'none') {
    return { text: `caffeine on · cache warm${tail}`, color: 'green' }
  }
  if (now - c.lastAt >= ttlOf(c)) {
    return { text: `caffeine on · cache went cold, waits for your next turn${tail}`, color: 'yellow' }
  }
  if (c.retryAt >= c.lastAt + ttlOf(c)) {
    return { text: `caffeine on · poke stopped, waits for your next turn${tail}`, color: 'yellow' }
  }
  const at = Math.max(nextPokeAt(c.lastAt, everyOf(c))!, c.retryAt)
  return { text: `caffeine on · poke at ${clock(at, now)} (in ${span(at - now)})${tail}`, color: 'green' }
}

async function costNow($: EngineInterface): Promise<number | null> {
  try {
    const usd = (await $.session.usage()).cost?.usd
    return typeof usd === 'number' ? usd : null
  } catch {
    return null
  }
}

function cup(c: Caffeine, now: number): Warmth | null {
  return c.lastAt ? warmth(c.lastAt + ttlOf(c) - now, ttlOf(c), c.frame) : null
}

async function refresh($: EngineInterface, c: Caffeine): Promise<void> {
  if (c.isBanded || !c.isOn) {
    $.ui.status(undefined)
  } else {
    const now = await $.clock.now()
    const w = cup(c, now)
    $.ui.status(`${w ? `${w.degrees}°F ` : ''}${describe(c, now).text}`)
  }
  $.ui.invalidate('ui.render')
}

// `isWakeLit`: a booked wake turns it on, so it comes off with the wake.
async function switchOn($: EngineInterface, c: Caffeine, isOn: boolean, until = 0, isWakeLit = false): Promise<void> {
  c.isOn = isOn
  c.until = isOn ? until : 0
  c.isWakeLit = isOn && isWakeLit
  c.isForever = false
  if (!isOn && c.poke === 'sent') {
    c.poke = 'none'
  }
  await keep($, c)
  await refresh($, c)
}

// The person turns it on: they are there, and nothing holds auto back any more.
async function turnOn($: EngineInterface, c: Caffeine, until = 0): Promise<void> {
  c.activeAt = await $.clock.now()
  c.isAutoDeclined = false
  c.isAutoWaiting = false
  await switchOn($, c, true, until)
}

// The person turns it off: auto leaves it off.
async function turnOff($: EngineInterface, c: Caffeine): Promise<void> {
  c.isAutoDeclined = true
  await switchOn($, c, false)
}

// Sends the poke: a prompt of its own, run once the session is idle.
function poke($: EngineInterface, c: Caffeine, now: number, isOwn: boolean): void {
  c.poke = 'sent'
  c.isPokeOwn = isOwn
  c.sentAt = now
  const refused = async () => {
    if (c.poke !== 'sent' || c.sentAt !== now) return
    c.poke = 'none'
    c.retryAt = (await $.clock.now()) + retryGap(c)
  }
  void $.prompt.submit({ text: c.message }).then((sent) => (sent.drop === undefined ? undefined : refused()), refused)
}

// Between tries after a failed poke: at most four in what is left of the TTL.
function retryGap(c: Caffeine): number {
  return Math.max(0, ttlOf(c) - everyOf(c)) / 4
}

async function tick($: EngineInterface, c: Caffeine): Promise<void> {
  const now = await $.clock.now()
  if (c.armed && now >= c.armed.at) {
    await fire($, c, c.armed)
  }
  if (!c.isOn) {
    return
  }
  if (c.until && now >= c.until) {
    const wasWake = c.isWakeLit
    // in a turn of the person's own they are there: nothing to wait for
    if (!wasWake && !(c.isBusy && c.isOwnTurn)) c.isAutoWaiting = true
    await switchOn($, c, false)
    if (!wasWake) tell($, 'wore off.')
    return
  }
  // a long turn is not idle: the time counts from its end
  if (!c.isBusy && !c.isForever && !c.armed && now - c.activeAt >= c.idle) {
    c.isAutoWaiting = true
    await switchOn($, c, false)
    tell($, `turned off after ${span(c.idle)} without a turn of your own.`)
    return
  }
  if (c.poke !== 'none') {
    // a poke that never got its turn (a dialog, a closed prompt) stops blocking the rest
    if (c.poke === 'sent' && now - c.sentAt > 10 * MINUTE) c.poke = 'none'
    return
  }
  // a poke into a cold cache would only write it again
  if (c.isBusy || c.lastAt === 0 || overLine(c.limits) || now - c.lastAt >= ttlOf(c)) {
    return
  }
  const due = nextPokeAt(c.lastAt, everyOf(c))
  if (due !== null && now >= due && now >= c.retryAt) {
    poke($, c, now, true)
  }
}

async function setMessage($: EngineInterface, c: Caffeine, text: string): Promise<string> {
  c.message = text.trim().slice(0, MAX_TEXT) || DEFAULT_MESSAGE
  c.isEditing = false
  await $.store.set('message', c.message)
  await refresh($, c)
  return c.message
}

async function editInBand($: EngineInterface, c: Caffeine): Promise<void> {
  c.isEditing = true
  $.ui.invalidate('ui.render')
  if (c.bandId) {
    await $.ui.focus({ requestId: c.bandId, key: 'caffeine-message' }).catch(() => undefined)
  }
}

// What the pokes cost against one cache rewrite.
function costLines(c: Caffeine): string[] {
  const ttl = ttlOf(c)
  const model = c.model
  if (!model || c.context === 0) {
    return ['No reply yet this session: the cost comes with the first one.']
  }
  const poked = c.lastPoke ?? pokeGuess(c.context)
  const each = equivalents(poked, model, ttl)
  const rewrite = c.context * writeRate(ttl)
  const ratio = rewrite / each
  const usd = (n: number) => {
    const d = dollars(n, model)
    return d ? `, ${d}` : ''
  }
  return [
    `Context ${sized(c.context)} tokens on ${model}, ${ttlLabel(ttl)} cache, a poke ${span(everyOf(c))} after the last request.`,
    `One poke: ${sized(each)} input-token equivalents${usd(each)}${c.lastPoke ? ' (the last one, measured)' : ` (cache read at ${readRate(model)}x)`}.`,
    `One cache rewrite: ${sized(rewrite)} (written again at ${writeRate(ttl)}x)${usd(rewrite)}.`,
    `A rewrite costs about ${Math.round(ratio)} pokes: caffeine pays off if you are back within ${span(ratio * everyOf(c))}.`,
    c.pokes ? `This session: ${c.pokes} poke${c.pokes === 1 ? '' : 's'}, ${sized(c.spent)}${usd(c.spent)}.` : '',
    'At API list prices; on a Pro or Max plan the same tokens count against your usage limits instead.',
  ].filter(Boolean)
}

// The wake: caffeine's own timer submits the wake prompt at a set time (once
// the session is idle), like a poke. Stored under a key of the session's own,
// so `--resume` picks it up again and no other session's wake is in its way.

// How long keeping the cache warm stays cheaper than writing it again.
function paysOff(c: Caffeine): number {
  return paysOffFor(c.context, c.model, ttlOf(c), everyOf(c), c.lastPoke)
}

// What Claude is told: the wake's own text, else the set wake prompt, else the
// default for its kind (after a limit reset, or at a time). Settled when the
// wake is booked, so nothing set later, here or in another session, changes it.
async function wakeText($: EngineInterface, text: string, label: string): Promise<string> {
  return text || (await wakePrompt($)) || (label ? DEFAULT_WAKE : DEFAULT_TIMER_WAKE)
}

async function arm(
  $: EngineInterface,
  c: Caffeine,
  at: number,
  label: string,
  text = '',
  isAuto = false,
): Promise<void> {
  const talk = c.talk
  await disarm($, c)
  const session = await sessionKey($)
  const said = await wakeText($, text, label)
  if (c.talk !== talk) return
  const armed: Armed = { at, label, text: said, session, isAuto }
  c.armed = armed
  // with no session id there is nothing to keep it under: it lasts while this run does
  if (session) {
    const kept: KeptWake = { session, at, label, text: said, isAuto }
    await $.store.set(wakeKey(session), kept).catch(() => undefined)
  }
  if (c.armed !== armed) {
    // cancelled while it was being kept (a later booking keeps its own)
    if (!c.armed) await forget($, session)
    return
  }
  const now = await $.clock.now()
  if (c.armed !== armed) return
  // the cache stays warm until Claude picks the work back up, while that is
  // cheaper than writing it again
  const isWorthIt = at - now <= paysOff(c)
  if (!c.isOn && isWorthIt) {
    // marked the wake's own at once, so a cancel in the meantime turns it off again
    await switchOn($, c, true, at, true)
    if (c.armed !== armed) return
  }
  tell(
    $,
    `Claude continues at ${clock(at, now)} (in ${span(at - now)})${label ? `, after the ${label} reset` : ''}, told: ${said}. Keep this session open.${
      c.isOn || isWorthIt
        ? ''
        : ' The cache is left to go cold: keeping it warm that long costs more than writing it again (/caffeine on keeps it warm anyway).'
    }`,
  )
  $.ui.invalidate('ui.render')
}

// Drops the session's kept wake.
async function forget($: EngineInterface, session: string): Promise<void> {
  if (session) await $.store.delete(wakeKey(session)).catch(() => undefined)
}

// Runs `fn` once the command's answer is drawn, unless a /clear came first.
function soon($: EngineInterface, c: Caffeine, fn: () => unknown): void {
  const talk = c.talk
  $.clock.after(50, () => {
    if (c.talk === talk) void fn()
  })
}

// `isKept` leaves it in the store, for when its session is resumed.
async function disarm($: EngineInterface, c: Caffeine, isKept = false): Promise<boolean> {
  const armed = c.armed
  c.armed = null
  if (armed && !isKept) await forget($, armed.session)
  if (c.isWakeLit) {
    await switchOn($, c, false)
  }
  $.ui.invalidate('ui.render')
  return armed !== null
}

// The session's id, which a kept wake belongs to; '' where there is none.
async function sessionKey($: EngineInterface): Promise<string> {
  try {
    const id = await $.session.id()
    return typeof id === 'string' ? id : ''
  } catch {
    return ''
  }
}

// Sends the wake prompt: the wake is spent.
async function fire($: EngineInterface, c: Caffeine, armed: Armed): Promise<void> {
  const talk = c.talk
  c.armed = null
  c.isHit = false
  $.ui.invalidate('ui.render')
  // only ever into the conversation it was booked for; kept, it waits for its
  // own. An id that cannot be read says nothing: /clear and /resume are caught
  // by `talk` either way.
  const session = await sessionKey($)
  if (c.talk !== talk) return
  if (session && armed.session && session !== armed.session) {
    tell($, 'wake not sent: this is no longer the conversation it was booked in.')
    return
  }
  await forget($, armed.session)
  if (c.talk !== talk) return
  const prompt = `${MARK} ${armed.text}`
  c.wakeSent = prompt
  if (armed.isAuto) c.autoWakes += 1
  const unsent = () => {
    if (c.wakeSent === prompt) c.wakeSent = ''
  }
  // nothing awaited between the check above and the prompt going out
  void $.prompt.submit({ text: prompt }).then((sent) => (sent.drop === undefined ? undefined : unsent()), unsent)
  if (armed.isAuto) await keep($, c)
}

// The one key every session's wake used to share: whoever it belongs to gets it
// under a key of their own.
async function migrate($: EngineInterface, now: number): Promise<void> {
  const old = await $.store.get('wake')
  if (old === undefined || old === null) return
  const kept = asKeptWake(old, now)
  if (kept && kept.at > now && (await $.store.get(wakeKey(kept.session))) == null) {
    await $.store.set(wakeKey(kept.session), kept)
  }
  await $.store.delete('wake')
}

// After `--resume` or a mod reload, take back this session's wake if still ahead.
async function adopt($: EngineInterface, c: Caffeine): Promise<void> {
  const now = await $.clock.now()
  const mine = await sessionKey($)
  try {
    await migrate($, now)
    const raw = mine && !c.armed ? await $.store.get(wakeKey(mine)) : null
    if (raw !== undefined && raw !== null) {
      const kept = asKeptWake(raw, now)
      if (kept && kept.session === mine && kept.at > now) {
        const text = await wakeText($, kept.text, kept.label)
        if (!c.armed) {
          c.armed = { at: kept.at, label: kept.label, text, session: mine, isAuto: kept.isAuto === true }
          $.ui.invalidate('ui.render')
        }
      } else if (!c.armed) {
        await $.store.delete(wakeKey(mine))
      }
    }
  } catch {
    // nothing kept; nothing booked
  }
  try {
    // wakes whose time passed with their session closed, or that are no wake at all
    for (const key of await $.store.keys()) {
      if (!isWakeKey(key) || key === wakeKey(mine)) continue
      const kept = asKeptWake(await $.store.get(key), now)
      if (!kept || kept.at <= now) await $.store.delete(key)
    }
  } catch {
    // left for the next session to clear
  }
}

// Books the wake at the reset of the window in the way.
async function armAtReset($: EngineInterface, c: Caffeine, isAuto = false): Promise<void> {
  const block = blocking(c.limits)
  if (!block) {
    tell($, 'no reset time yet: it comes with the first reply on a Pro or Max plan. /caffeine wake 14:30 picks a time.')
    return
  }
  const at = wakeAfter(block.resetsAt)
  const now = await $.clock.now()
  // a reset already past (the figures are stale) would wake at once, and again on
  // each limit signal: said once per reset when booking by itself
  if (at <= now || at - now > MAX_WAKE) {
    if (!isAuto || c.unbookable !== block.resetsAt) {
      c.unbookable = block.resetsAt
      tell(
        $,
        `no wake booked: the ${block.label} reset time on record ${at <= now ? 'has passed' : 'is too far ahead'}; the next reply brings a new one. /caffeine wake 14:30 picks a time.`,
      )
    }
    return
  }
  await arm($, c, at, block.label, '', isAuto)
}

// `wake auto`: books the wake by itself, but not for ever. After a few in a row
// with no turn of the person's own, nobody is there to want another.
async function autoWake($: EngineInterface, c: Caffeine): Promise<void> {
  // one limit hit is seen twice, as figures and as a failed reply: one booking
  if (c.isBooking) return
  c.isBooking = true
  try {
    await autoWakeOnce($, c)
  } finally {
    c.isBooking = false
  }
}

async function autoWakeOnce($: EngineInterface, c: Caffeine): Promise<void> {
  if (c.armed) return
  if (c.autoWakes >= MAX_AUTO_WAKES) {
    if (!c.isCapTold) {
      c.isCapTold = true
      tell(
        $,
        `wake auto stopped after ${MAX_AUTO_WAKES} wakes in a row with no turn of your own. /caffeine wake books another.`,
      )
    }
    return
  }
  await armAtReset($, c, true)
}

const TOO_LONG = `Too long: up to ${MAX_TEXT} characters.`

const NO_RESET =
  'No reset time yet: it comes with the first reply on a Pro or Max plan. /caffeine wake 14:30 picks a time.'

async function wakeCommand($: EngineInterface, c: Caffeine, args: string): Promise<{ text: string }> {
  const [word = '', ...rest] = args.split(/\s+/)
  const arg = word.toLowerCase()
  const value = rest.join(' ').trim()
  const now = await $.clock.now()
  const flip = async (key: string, name: string, fallback: boolean) => {
    const v = value.toLowerCase()
    const next = v === 'on' ? true : v === 'off' ? false : !(await setting($, key, fallback))
    await $.store.set(key, next)
    return { text: `${name} ${next ? 'on' : 'off'}.` }
  }
  switch (arg) {
    case '': {
      if (!blocking(c.limits)) return { text: NO_RESET }
      soon($, c, () => armAtReset($, c))
      return { text: 'Booking the wake…' }
    }
    case 'off':
    case 'cancel':
      soon($, c, () => disarm($, c).then((was) => tell($, was ? 'wake cancelled.' : 'no wake was booked.')))
      return { text: 'Cancelling the wake…' }
    case 'prompt': {
      if (value.length > MAX_TEXT) return { text: TOO_LONG }
      if (value.toLowerCase() === 'default') {
        await $.store.delete('wakePrompt')
        return {
          text: `Back to the defaults: "${DEFAULT_WAKE}" after a limit reset, "${DEFAULT_TIMER_WAKE}" at a time.`,
        }
      }
      if (!value) {
        const mine = await wakePrompt($)
        return {
          text: mine
            ? `On waking Claude is told: ${mine} (prompt default goes back to the defaults)`
            : `On waking Claude is told "${DEFAULT_WAKE}" after a limit reset, "${DEFAULT_TIMER_WAKE}" at a time.`,
        }
      }
      await $.store.set('wakePrompt', value)
      return { text: `On waking Claude will be told: ${value}${c.armed ? ' (from the next wake you book)' : ''}` }
    }
    case 'auto':
      return flip('wakeAuto', 'Booking a wake whenever the limit hits:', false)
    default: {
      const wake = parseWake(args, now)
      if (wake === null) return { text: `Not a time I know: ${args}. Try 1 min, in 20 minutes, 14:30 or 3pm.` }
      const { at, text } = wake
      if (!(at - now <= MAX_WAKE)) return { text: 'Too far ahead: a wake is booked up to 8 days out.' }
      if (text.length > MAX_TEXT) return { text: TOO_LONG }
      soon($, c, () => arm($, c, at, '', text))
      return {
        text: `Booking the wake for ${clock(at, now)} (in ${span(at - now)})${text ? `, to say: ${text}` : ''}…`,
      }
    }
  }
}

const FOREVER = 'Yes, no end'
const KEEP_STOP = 'Keep the idle stop'

// No end, but only once confirmed: the dialog spells out the cost; with no one
// to ask, a trailing "yes" confirms.
async function forever($: EngineInterface, c: Caffeine, isSure: boolean): Promise<{ text: string }> {
  const perDay = Math.round((24 * 60 * MINUTE) / everyOf(c))
  if (!isSure) {
    let answer: string
    try {
      answer = await $.ui.ask(
        `Keep the cache warm with no end this time? Caffeine pokes ${span(everyOf(c))} after the last request until you turn it off: about ${perDay} pokes a day while you are away, each using your plan's usage. Turning it off brings the idle stop back.`,
        { header: 'caffeine', options: [FOREVER, KEEP_STOP] },
      )
    } catch {
      return { text: 'No one to ask here. /caffeine forever yes confirms it.' }
    }
    if (answer !== FOREVER) {
      return { text: `Kept: caffeine still turns itself off after ${span(c.idle)} without a turn of your own.` }
    }
  }
  if (!c.isOn || c.until) {
    await turnOn($, c)
  }
  c.isForever = true
  await keep($, c)
  await refresh($, c)
  return {
    text: `Caffeine on with no end, until you turn it off. Next time you turn it on, the ${span(c.idle)} idle stop is back.`,
  }
}

const help = [
  '/caffeine              turn it on or off for this session',
  '/caffeine on | off',
  '/caffeine warm 1h      keep the cache warm for 1h, then off (90m, 1h30m; alone: 1h)',
  '/caffeine until 18:00  on, and off again at 18:00 (6pm)',
  '/caffeine poke         poke now',
  '/caffeine message …    what the poke says (alone: show it; "reset": the default)',
  '/caffeine auto 100k    turn on by itself once the context passes 100k tokens (off: never)',
  '/caffeine cost         what the pokes cost against one cache rewrite',
  '/caffeine every 10m    poke this long after the last request (alone: back to auto)',
  '/caffeine ttl 1h|5m    pin the cache TTL (auto: back to detecting it)',
  '/caffeine forever      on with no end this time, once confirmed (also: idle off); off restores the idle stop',
  '/caffeine idle 8h      turn off after this long without a turn of your own',
  '/caffeine band on|off  the row above the prompt; off moves it to the status line',
  '/caffeine wake         wake Claude just after the usage limit resets',
  '/caffeine 1 min        wake Claude at a time: in 20 minutes, 2 hours, 14:30, 3pm (also: wake 1 min); wake off cancels',
  '/caffeine 20 min check the build   a wake that tells Claude exactly that',
  '/caffeine wake prompt …  what Claude is told on every wake; wake prompt default goes back',
  '/caffeine wake auto     book the wake by itself whenever the limit hits (on/off); two in a row, then it waits for you',
  '/caffeine status       what it is doing',
].join('\n')

async function hold($: EngineInterface, c: Caffeine, by: string): Promise<void> {
  c.lastAt = 0
  c.retryAt = 0
  c.heldBy = by
  await keep($, c)
  await refresh($, c)
}

export const register: Register = (on) => {
  const c: Caffeine = {
    isOn: false,
    until: 0,
    lastAt: 0,
    activeAt: 0,
    isAutoDeclined: false,
    isAutoWaiting: false,
    isForever: false,
    isBusy: false,
    isOwnTurn: false,
    poke: 'none',
    pokeTurnId: '',
    sentAt: 0,
    retryAt: 0,
    pokes: 0,
    spent: 0,
    lastPoke: null,
    lastWarm: null,
    limits: [],
    context: 0,
    model: '',
    ttl: null,
    measuredTtl: null,
    isPriced: false,
    timedTtl: null,
    heldBy: '',
    isPokeExempt: false,
    isPokeOwn: false,
    coldAt: 0,
    coldGap: 0,
    message: DEFAULT_MESSAGE,
    every: null,
    isBanded: true,
    idle: DEFAULT_IDLE,
    autoAt: 0,
    isEditing: false,
    frame: 0,
    bandId: '',
    armed: null,
    isHit: false,
    dismissed: 0,
    talk: 0,
    isWakeLit: false,
    autoWakes: 0,
    wakeSent: '',
    wakeTurnId: '',
    isCapTold: false,
    isBooking: false,
    unbookable: 0,
    typed: '',
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'caffeine',
      description: 'Keep the prompt cache warm while you step away, and wake Claude when the usage limit resets',
      argumentHint: '[on|off|status|warm|until|wake|ttl|every|idle|auto|cost|poke|message|band|forever|help]',
    })
    const started = await next(e)
    await load($, c)
    try {
      Object.assign(c, await read($, brew))
    } catch {
      // a fresh session: off
    }
    try {
      const usage = await $.session.usage()
      c.limits = [...usage.rateLimits]
    } catch {
      // the first reply brings them
    }
    soon($, c, () => adopt($, c))
    $.clock.every(5_000, () => void tick($, c))
    // the countdowns, and the cup cooling
    $.clock.every(30_000, () => {
      if (c.isOn || c.armed || isNear(c.limits) || c.lastAt) void refresh($, c)
    })
    $.clock.every(1_200, () => {
      if (!c.isBanded || c.isEditing || !c.lastAt) return
      void $.clock.now().then((now) => {
        if (cup(c, now)?.steam.trim()) {
          c.frame += 1
          $.ui.invalidate('ui.render')
        }
      })
    })
    await refresh($, c)
    return started
  })

  on('session.measure', async ($, e, next) => {
    const wasNear = isNear(c.limits)
    c.limits = [...e.rateLimits]
    c.context = e.context?.tokens ?? c.context
    const isHeldBack = c.isAutoDeclined || c.isAutoWaiting
    const isPastAuto = c.autoAt > 0 && !c.isOn && !isHeldBack && c.context >= c.autoAt
    // nor with no one there: a usage window moving or a wake's turn is not the person coming back
    if (isPastAuto && ((c.isBusy && c.isOwnTurn) || (await $.clock.now()) - c.activeAt < c.idle)) {
      await switchOn($, c, true)
      tell($, `on: the context passed ${sized(c.autoAt)} tokens. /caffeine off turns it off for this session.`)
    }
    const block = blocking(c.limits)
    if (block && block.percent >= 100 && !c.armed && (await isWakeAuto($))) {
      await autoWake($, c)
    } else if (!wasNear && isNear(c.limits) && block) {
      $.ui.toast(
        `caffeine: ${block.label} limit at ${block.percent}%, resets ${clock(block.resetsAt, await $.clock.now())}. /caffeine wake books a wake.`,
      )
    }
    $.ui.invalidate('ui.render')
    return next(e)
  })

  on('classic.StopFailure', async ($, e, next) => {
    if (e.error === 'rate_limit') {
      c.isHit = true
      if (!c.armed && (await isWakeAuto($))) {
        await autoWake($, c)
      }
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  // Each main-thread request reads the cache and restarts its TTL. Its cost can
  // prove a 1h write; a cache found cold inside the believed TTL takes that
  // back, unless the rewrite priced at 1h itself: then the prefix changed (a
  // tool list, an MCP reconnect, a resume), the cache did not expire.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) {
      return yield* next(e)
    }
    const at = await $.clock.now()
    const gap = c.lastAt ? at - c.lastAt : 0
    const believed = ttlOf(c)
    // a first request (lastAt is 0 after a compaction or /clear) or another model
    // writes the cache whatever the TTL
    const isExempt = c.lastAt === 0 || (c.model !== '' && c.model !== e.model)
    if (isExempt && c.poke === 'running') c.isPokeExempt = true
    const was = { model: c.model, lastAt: c.lastAt, heldBy: c.heldBy }
    c.model = e.model
    c.lastAt = at
    c.heldBy = ''
    // a request with no response read no cache: its TTL still runs from the one
    // before (unless a compaction or /clear emptied the cache meanwhile)
    const undo = () => {
      if (c.lastAt === at) Object.assign(c, was)
      void keep($, c)
    }
    const before = await costNow($)
    // any of a response, even one cut short, means the request read the cache
    let hasBegun = false
    let result
    try {
      const stream = next(e)
      for await (const chunk of stream) {
        if (chunk.kind !== 'engine') hasBegun = true
        yield chunk
      }
      result = await stream.result
    } catch (error) {
      if (!hasBegun) undo()
      throw error
    }
    if (!hasBegun && result.stopReason === null && !result.usage && !result.answer) {
      undo()
      return result
    }
    c.retryAt = 0
    void keep($, c)
    const after = await costNow($)
    if (result.usage) {
      const priced =
        before !== null && after !== null
          ? ttlFromCost(after - before, result.usage, result.usage.model || e.model)
          : null
      c.isPriced = priced !== null
      if (priced !== null) c.measuredTtl = priced
      const timing = readTiming(gap, result.usage, isExempt)
      // a rewrite priced at 1h was no expiry, so it says nothing about a 5m TTL
      if (timing.ttl !== null && !(timing.isCold && priced !== null)) c.timedTtl = timing.ttl
      if (timing.isCold) {
        c.coldAt = at
        c.coldGap = gap
        // cold inside the believed TTL with no 1h reading of its own: an earlier 1h reading was wrong
        if (gap < believed && priced === null) c.measuredTtl = null
        if (c.isOn && c.poke !== 'running') {
          tell($, `the cache had gone cold after ${span(gap)} idle; this request wrote it again.`)
        }
      }
      if (priced !== null || timing.ttl !== null || timing.isCold) void refresh($, c)
    }
    return result
  })

  // The main loop alone: a subagent's turn neither holds the pokes nor counts as
  // the person's own, and its end would not clear `isBusy`.
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }
    c.isBusy = true
    // what the person just sent is theirs, even where it reads like the poke
    const isTyped = c.typed !== '' && e.text === c.typed
    if (isTyped) c.typed = ''
    if (!isTyped && c.poke === 'sent' && isSent(e.text, c.message)) {
      c.poke = 'running'
      c.pokeTurnId = e.turnId
      c.isPokeExempt = false
      c.isOwnTurn = false
    } else if (!isTyped && isSent(e.text, c.wakeSent)) {
      // a wake is caffeine's turn, not the person's: it does not put off the idle stop
      c.wakeSent = ''
      c.wakeTurnId = e.turnId
      c.isOwnTurn = false
    } else {
      if (isTyped) c.isOwnTurn = true
      // their prompt was queued when `warm` or `until` ran out
      if (c.isOwnTurn) c.isAutoWaiting = false
      c.activeAt = await $.clock.now()
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      c.isBusy = false
      c.isOwnTurn = false
      if (c.poke === 'running' && e.turnId === c.pokeTurnId) {
        c.poke = 'none'
        const hasFailed = e.reason !== 'answer' && !e.usage
        // one the person stopped is not sent again before their next turn
        if (hasFailed) c.retryAt = e.reason === 'aborted' ? c.lastAt + ttlOf(c) : now + retryGap(c)
        if (!hasFailed) c.pokes += 1
        if (e.usage) {
          c.lastPoke = e.usage
          c.spent += equivalents(e.usage, e.usage.model || c.model, ttlOf(c))
        }
        const isExempt = c.isPokeExempt
        c.isPokeExempt = false
        // a poke that had to write the cache anyway says nothing about the pokes before it
        if (e.usage && !isExempt && pokeWasCold(e.usage)) {
          c.lastWarm = false
          // a poke inside the TTL found it cold: not 1h, unless the poke's own cost says so
          if (!c.isPriced) c.measuredTtl = null
          // auto would turn it on again at the next measure, for another cold poke
          if (c.isPokeOwn) c.isAutoDeclined = true
          await switchOn($, c, false)
          tell(
            $,
            `turned off: its poke found the cache cold (rewrote ${sized(e.usage.cache_creation_input_tokens)} tokens), so pokes were not keeping it warm. /caffeine status may say why; turn it on again to retry.`,
          )
        } else if (e.usage && !isExempt) {
          c.lastWarm = true
        }
      } else if (c.wakeTurnId !== '' && e.turnId === c.wakeTurnId) {
        c.wakeTurnId = ''
      } else {
        c.activeAt = now
      }
      await keep($, c)
      await refresh($, c)
    }
    return next(e)
  })

  // A prompt the person sent themselves is the one sure sign they are there:
  // `wake auto` counts its wakes from it, and auto waits for it after caffeine
  // stopped by itself. Not a turn that merely is not
  // caffeine's (a background task reporting back, a schedule, another session).
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind !== 'plugin') {
      c.isHit = false
    }
    if (PERSON.has(e.origin.kind)) {
      c.typed = e.text
      c.isOwnTurn = true
      c.activeAt = await $.clock.now()
      if (c.autoWakes !== 0 || c.isCapTold || c.isAutoWaiting) {
        c.autoWakes = 0
        c.isCapTold = false
        c.isAutoWaiting = false
        await keep($, c)
      }
    }
    const sent = await next(e)
    // refused: no turn of theirs is coming
    if (sent.drop !== undefined && !c.isBusy) c.isOwnTurn = false
    return sent
  })

  // A compaction or /clear empties the cache, and a /resume brings another
  // conversation with a cache of its own: no pokes until the person's next
  // request (or the turn carrying on) writes it again.
  on('session.compact', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && !('skip' in done && done.skip)) {
      await hold($, c, 'compaction')
    }
    return done
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      const by = `/${e.reason}`
      c.talk += 1
      c.wakeSent = ''
      c.typed = ''
      c.isOwnTurn = false
      c.isPokeOwn = false
      await hold($, c, by)
      // the wake was for the conversation that just ended
      if (c.armed) {
        await disarm($, c, e.reason === 'resume')
        tell($, `wake cancelled: ${by} ended the conversation it was booked for.`)
      }
    }
    return next(e)
  })

  on('command.run', { command: 'caffeine' }, async ($, e) => {
    const args = e.args.trim()
    const [word = '', ...rest] = args.split(/\s+/)
    const arg = word.toLowerCase()
    const value = rest.join(' ').trim()
    const now = await $.clock.now()
    switch (arg) {
      case 'help':
        return { text: help }
      case '':
        await (c.isOn ? turnOff($, c) : turnOn($, c))
        return {
          text: c.isOn ? `Caffeine on: ${describe(c, now).text.replace(/^caffeine on · /, '')}.` : 'Caffeine off.',
        }
      case 'on':
        await turnOn($, c)
        return {
          text: `Caffeine on until you turn it off, poking ${span(everyOf(c))} after the last request (${ttlLabel(ttlOf(c))} cache).`,
        }
      case 'off':
        await turnOff($, c)
        return { text: 'Caffeine off.' }
      case 'for':
      case 'warm': {
        const ms = value ? parseDuration(value) : WARM
        if (ms === null) return { text: `Not a duration I know: ${value}. Try 2h, 90m or 1h30m.` }
        await turnOn($, c, now + ms)
        return { text: `Caffeine on, keeping the cache warm until ${clock(now + ms, now)}.` }
      }
      case 'until': {
        const at = parseClock(value, now)
        if (at === null) return { text: `Not a time I know: ${value || '(none)'}. Try 18:00 or 6pm.` }
        await turnOn($, c, at)
        return { text: `Caffeine on, keeping the cache warm until ${clock(at, now)}.` }
      }
      case 'poke':
        if (c.poke !== 'none') return { text: 'A poke is already on its way.' }
        // a prompt submitted from inside this command would wait on the turn it holds
        $.clock.after(50, () => void $.clock.now().then((t) => poke($, c, t, false)))
        return { text: `Poking: ${c.message}` }
      case 'message':
      case 'say': {
        if (!value) return { text: `The poke says: ${c.message}` }
        if (value.length > MAX_TEXT) return { text: TOO_LONG }
        const saved = await setMessage($, c, value.toLowerCase() === 'reset' ? '' : value)
        return { text: `The poke now says: ${saved}` }
      }
      case 'auto': {
        const v = value.toLowerCase()
        if (!v)
          return {
            text: c.autoAt
              ? `Caffeine turns on by itself past ${sized(c.autoAt)} tokens of context.`
              : 'Auto is off. /caffeine auto 100k turns it on.',
          }
        const n =
          v === 'off'
            ? 0
            : v === 'on'
              ? 100_000
              : /^(\d+(?:\.\d+)?)(k|m)?$/.test(v)
                ? Math.round(Number.parseFloat(v) * (v.endsWith('m') ? 1e6 : v.endsWith('k') ? 1e3 : 1))
                : null
        if (n === null || (n > 0 && n < 1000)) return { text: `Not a token count I know: ${value}. Try 100k, or off.` }
        c.autoAt = n
        await $.store.set('autoAt', n)
        // asked for by name, by someone there: no earlier stop holds it back
        if (n) {
          c.activeAt = now
          c.isAutoDeclined = false
          c.isAutoWaiting = false
          await keep($, c)
        }
        return {
          text: n
            ? `Caffeine turns on by itself once the context passes ${sized(n)} tokens (now ${sized(c.context)}).`
            : 'Auto off.',
        }
      }
      case 'cost':
        return { text: costLines(c).join('\n') }
      case 'every': {
        if (!value || value === 'auto') {
          c.every = null
          await $.store.set('every', null)
          await refresh($, c)
          return { text: `Poking ${span(everyOf(c))} after the last request (auto, ${ttlLabel(ttlOf(c))} cache).` }
        }
        const ms = parseDuration(value)
        if (ms === null || ms < MIN_EVERY) return { text: `Not a duration I know (30s or more): ${value}.` }
        if (ms >= ttlOf(c))
          return { text: `${span(ms)} is past the ${ttlLabel(ttlOf(c))} cache: it would be cold by then.` }
        c.every = ms
        await $.store.set('every', ms)
        await refresh($, c)
        return { text: `Poking ${span(ms)} after the last request.` }
      }
      case 'ttl': {
        const v = value.toLowerCase()
        const ttl = v === '1h' ? TTL_1H : v === '5m' ? TTL_5M : null
        if (ttl === null && v && v !== 'auto') return { text: 'The TTL is 1h, 5m or auto.' }
        c.ttl = ttl
        await $.store.set('ttl', ttl)
        await refresh($, c)
        return {
          text: `Cache TTL ${ttlLabel(ttlOf(c))} (${ttlSource(c)}); poking ${span(everyOf(c))} after the last request.`,
        }
      }
      case 'forever':
        return forever($, c, value.toLowerCase() === 'yes')
      case 'idle': {
        const [first = '', second = ''] = value.toLowerCase().split(/\s+/)
        if (first === 'off' || first === 'never') {
          return forever($, c, second === 'yes')
        }
        const ms = parseDuration(value)
        if (ms === null || ms < MIN_IDLE)
          return {
            text: `Not a duration I know (1 minute or more): ${value || '(none)'}. Try 8h, or off for no end this time.`,
          }
        c.idle = ms
        await $.store.set('idle', ms)
        return { text: `Caffeine turns itself off after ${span(ms)} without a turn of your own.` }
      }
      case 'band': {
        const v = value.toLowerCase()
        c.isBanded = v === 'on' ? true : v === 'off' ? false : !c.isBanded
        await $.store.set('band', c.isBanded)
        await refresh($, c)
        return {
          text: c.isBanded
            ? 'Caffeine shows in its row above the prompt.'
            : 'Caffeine shows in the status line while on; no row above the prompt.',
        }
      }
      case 'wake':
        return wakeCommand($, c, value)
      case 'status': {
        const block = blocking(c.limits)
        const lines = [
          describe(c, now).text,
          `Cache TTL ${ttlLabel(ttlOf(c))} (${ttlSource(c)}) · poke ${span(everyOf(c))} after the last request${c.every === null ? ' (auto)' : ''}`,
          `${c.isForever ? 'No idle stop this time: on until you turn it off' : `Off by itself after ${span(c.idle)} idle`} · auto ${c.autoAt ? `past ${sized(c.autoAt)}` : 'off'} · band ${c.isBanded ? 'on' : 'off'}`,
          c.lastWarm === null ? '' : `The last poke found the cache ${c.lastWarm ? 'warm' : 'cold'}.`,
          c.coldAt ? `The cache last went cold before ${clock(c.coldAt, now)}, after ${span(c.coldGap)} idle.` : '',
          `The poke says: ${c.message}`,
          c.armed
            ? `Wake: Claude continues at ${clock(c.armed.at, now)} (in ${span(c.armed.at - now)}), told: ${c.armed.text}.`
            : 'Wake: none booked.',
          c.autoWakes >= MAX_AUTO_WAKES
            ? `Wake auto stopped after ${MAX_AUTO_WAKES} wakes in a row with no turn of your own.`
            : '',
          block ? `${block.label} limit ${block.percent}%, resets ${clock(block.resetsAt, now)}.` : '',
        ]
        return { text: lines.filter(Boolean).join('\n') }
      }
      default: {
        // a bare time is a wake: /caffeine 1 min, /caffeine at 3pm
        if (parseWake(args, now) !== null) {
          return wakeCommand($, c, args)
        }
        return { text: `Not a caffeine command: ${word}\n${help}` }
      }
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if ((e.surface !== 'terminal' && e.surface !== 'desktop') || e.props.hasSurvey) {
      return next(e)
    }
    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    c.bandId = e.requestId

    // the wake row: near the limit an offer, once booked a countdown
    const block: Block | null = blocking(c.limits)
    const isOffered =
      !c.armed &&
      block !== null &&
      (isNear(c.limits) || c.isHit) &&
      c.dismissed !== block.resetsAt &&
      wakeAfter(block.resetsAt) > now
    const armed = c.armed
    const wakeRow = armed ? (
      <Box key="caffeine-wake-row" flexDirection="row" columnGap={2}>
        <Text key="wake-text" color="cyan" wrap="truncate-end">
          {`caffeine · Claude continues at ${clock(armed.at, now)} (in ${span(armed.at - now)})`}
        </Text>
        <Button
          key="caffeine-wake-cancel"
          plain
          dimColor
          hotkey="n"
          onPress={() => void disarm($, c).then(() => tell($, 'wake cancelled.'))}
        >
          cancel
        </Button>
      </Box>
    ) : isOffered ? (
      <Box key="caffeine-wake-row" flexDirection="row" columnGap={2}>
        <Text key="wake-text" color={block!.percent >= 100 ? 'red' : 'yellow'} wrap="truncate-end">
          {`${block!.label} limit ${block!.percent}% · resets ${clock(block!.resetsAt, now)} (in ${span(block!.resetsAt - now)})`}
        </Text>
        <Button key="caffeine-wake" plain hotkey="u" onPress={() => void armAtReset($, c)}>
          {`wake Claude at ${clock(wakeAfter(block!.resetsAt), now)}`}
        </Button>
        <Button
          key="caffeine-wake-dismiss"
          plain
          dimColor
          hotkey="n"
          onPress={() => {
            c.dismissed = block!.resetsAt
            $.ui.invalidate('ui.render')
          }}
        >
          not now
        </Button>
      </Box>
    ) : null

    // the switch row, under its cup
    const line = describe(c, now)
    const warm = cup(c, now)
    const row = !c.isBanded ? null : c.isEditing ? (
      <Box key="caffeine" flexDirection="row" columnGap={2}>
        <Input
          key="caffeine-message"
          label="caffeine says: "
          value={c.message}
          placeholder={DEFAULT_MESSAGE}
          submitLabel="save"
          autoFocus
          onSubmit={(text) => void setMessage($, c, text).then((saved) => tell($, `the poke now says: ${saved}`))}
        />
        <Button
          key="caffeine-cancel"
          plain
          dimColor
          hotkey="q"
          onPress={() => {
            c.isEditing = false
            $.ui.invalidate('ui.render')
          }}
        >
          cancel
        </Button>
      </Box>
    ) : (
      <Box key="caffeine" flexDirection="column">
        <Text key="steam" color={warm?.color} dimColor={!warm}>
          {` ${warm?.steam ?? '   '}`}
        </Text>
        <Box key="caffeine-row" flexDirection="row" columnGap={2}>
          <Box key="caffeine-cup" flexDirection="row" columnGap={1} flexShrink={0}>
            <Text key="cup" color={warm?.color} dimColor={!warm}>
              c[_]
            </Text>
            <Text key="degrees" color={warm?.color} dimColor={!warm}>
              {warm ? `${warm.degrees}°F` : '--°F'}
            </Text>
          </Box>
          <Box key="caffeine-line" flexShrink={1} minWidth={0}>
            <Text key="text" color={line.color} dimColor={line.isDim} wrap="truncate-end">
              {line.text}
            </Text>
          </Box>
          <Box key="caffeine-buttons" flexDirection="row" columnGap={2} flexShrink={0}>
            <Button key="caffeine-toggle" plain hotkey="t" onPress={() => void (c.isOn ? turnOff($, c) : turnOn($, c))}>
              {c.isOn ? 'turn off' : 'turn on'}
            </Button>
            <Button key="caffeine-edit" plain dimColor hotkey="e" onPress={() => void editInBand($, c)}>
              message
            </Button>
          </Box>
        </Box>
      </Box>
    )

    if (!wakeRow && !row) {
      return next(e)
    }
    const below = await next(e)
    return (
      <Box flexDirection="column">
        {wakeRow}
        {row}
        {below}
      </Box>
    )
  })
}
