import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import {
  asKeptWake,
  blocking,
  DEFAULT_TIMER_WAKE,
  DEFAULT_WAKE,
  isNear,
  MARK,
  MAX_WAKE,
  parseWake,
  parseWhen,
  wakeAfter,
} from '../hooks/wake'
import {
  asAutoAt,
  asEvery,
  asIdle,
  asText,
  asTtl,
  DEFAULT_IDLE,
  isSent,
  MAX_TEXT,
  paysOffFor,
  pokeWasCold,
  readTiming,
  warmth,
} from '../hooks/brew'
import {
  clock,
  defaultEvery,
  dollars,
  equivalents,
  readRate,
  sized,
  nextPokeAt,
  overLine,
  parseClock,
  parseDuration,
  span,
  TTL_1H,
  TTL_5M,
  ttlByPlan,
  ttlFromCost,
  wasWarm,
} from '../hooks/brew'

const PROPS = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 20,
  bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 19 },
  view: {},
}

const MIN = 60_000
const at = (h: number, m: number, day = 4) => new Date(2026, 9, day, h, m).getTime()

test('durations, times and the cadence', () => {
  expect(parseDuration('2h')).toBe(120 * MIN)
  expect(parseDuration('90m')).toBe(90 * MIN)
  expect(parseDuration('1h30m')).toBe(90 * MIN)
  expect(parseDuration('2.5m')).toBe(150_000)
  expect(parseDuration('150s')).toBe(150_000)
  expect(parseDuration('soon')).toBeNull()
  expect(parseDuration('')).toBeNull()
  expect(parseDuration('1 min')).toBe(MIN)
  expect(parseDuration('1min')).toBe(MIN)
  expect(parseDuration('in 5 minutes')).toBe(5 * MIN)
  expect(parseDuration('2 hours')).toBe(120 * MIN)
  expect(parseDuration('1 hour 30 min')).toBe(90 * MIN)
  expect(parseDuration('1h, 30m')).toBe(90 * MIN)
  expect(parseDuration('+90m')).toBe(90 * MIN)
  expect(parseDuration('45 secs')).toBe(45_000)
  expect(parseDuration('5')).toBeNull()
  expect(parseDuration('5 mangoes')).toBeNull()
  expect(parseDuration('monday')).toBeNull()
  expect(parseClock('18:00', at(9, 0))).toBe(at(18, 0))
  expect(parseClock('6pm', at(9, 0))).toBe(at(18, 0))
  expect(parseClock('8:00', at(9, 0))).toBe(at(8, 0, 5))
  expect(parseClock('18', at(9, 0))).toBeNull()
  expect(parseClock('at 3pm', at(9, 0))).toBe(at(15, 0))
  expect(parseClock('6:30 p.m.', at(9, 0))).toBe(at(18, 30))
  expect(parseClock('noon', at(9, 0))).toBe(at(12, 0))
  expect(parseClock('midnight', at(9, 0))).toBe(at(0, 0, 5))
  expect(clock(at(14, 12), at(9, 0))).toBe('14:12')
  expect(span(125 * MIN)).toBe('2h 05m')
  expect(span(12 * MIN)).toBe('12m')
  expect(span(150_000)).toBe('2m 30s')
  expect(span(45_000)).toBe('45s')
  expect(defaultEvery(TTL_1H)).toBe(48 * MIN)
  expect(defaultEvery(TTL_5M)).toBe(4 * MIN)
  expect(ttlByPlan([{ kind: 'five_hour', percentUsed: 19 }])).toBe(TTL_1H)
  expect(ttlByPlan([{ kind: 'five_hour', percentUsed: 100 }])).toBe(TTL_5M)
  expect(ttlByPlan([])).toBe(TTL_5M)
  // two Haiku 1h writes (2x), too large for a web search's $0.01 to explain
  const haiku = 'claude-haiku-4-5-20251001'
  expect(
    ttlFromCost(
      0.242322,
      { input_tokens: 10, output_tokens: 51, cache_read_input_tokens: 20570, cache_creation_input_tokens: 120_000 },
      haiku,
    ),
  ).toBe(TTL_1H)
  expect(
    ttlFromCost(
      0.303015,
      { input_tokens: 10, output_tokens: 74, cache_read_input_tokens: 26348, cache_creation_input_tokens: 150_000 },
      haiku,
    ),
  ).toBe(TTL_1H)
  // 1.25x is a 5m write, or a 1h one priced at the 5m rate: proves nothing
  expect(
    ttlFromCost(
      0.152267,
      { input_tokens: 10, output_tokens: 40, cache_read_input_tokens: 20570, cache_creation_input_tokens: 120_000 },
      haiku,
    ),
  ).toBeNull()
  // a real Haiku 2x, but a 5.8k write: one web search moves its rate by 1.7, so proves nothing
  expect(
    ttlFromCost(
      0.013878,
      { input_tokens: 10, output_tokens: 51, cache_read_input_tokens: 20570, cache_creation_input_tokens: 5778 },
      haiku,
    ),
  ).toBeNull()
  // too little written to tell, an unknown price, a subagent's cost mixed in
  expect(
    ttlFromCost(
      0.002,
      { input_tokens: 10, output_tokens: 40, cache_read_input_tokens: 20570, cache_creation_input_tokens: 200 },
      haiku,
    ),
  ).toBeNull()
  expect(
    ttlFromCost(
      0.2423,
      { input_tokens: 10, output_tokens: 51, cache_read_input_tokens: 20570, cache_creation_input_tokens: 120_000 },
      'other',
    ),
  ).toBeNull()
  expect(
    ttlFromCost(
      0.3,
      { input_tokens: 10, output_tokens: 51, cache_read_input_tokens: 20570, cache_creation_input_tokens: 120_000 },
      haiku,
    ),
  ).toBeNull()
  // US requests cost x1.1, unseen by the hook (no inference_geo): a 1h write (0.2470, US 0.2717)
  // proves 1h either way, a 5m one (0.1570, US 0.1727) proves nothing
  const sonnet = 'claude-sonnet-5-5'
  const us = {
    input_tokens: 10,
    output_tokens: 300,
    cache_read_input_tokens: 40_000,
    cache_creation_input_tokens: 60_000,
  }
  expect(ttlFromCost(0.24702, us, sonnet)).toBe(TTL_1H)
  expect(ttlFromCost(0.271722, us, sonnet)).toBe(TTL_1H)
  expect(ttlFromCost(0.15702, us, sonnet)).toBeNull()
  expect(ttlFromCost(0.172722, us, sonnet)).toBeNull()
  // Fable 5.2 at $8: a 100k write is $1.60 at 1h, $1.00 at 5m
  const fable = {
    input_tokens: 10,
    output_tokens: 50,
    cache_read_input_tokens: 20_000,
    cache_creation_input_tokens: 100_000,
  }
  expect(ttlFromCost(1.60608, fable, 'claude-fable-5-2')).toBe(TTL_1H)
  expect(ttlFromCost(1.00608, fable, 'claude-fable-5-2')).toBeNull()
  // 100k written at 2x ($0.80) and at 1.25x ($0.50) on Opus 5.6, at $4
  const opus = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 100_000 }
  expect(ttlFromCost(0.8, opus, 'claude-opus-5-6')).toBe(TTL_1H)
  expect(ttlFromCost(0.5, opus, 'claude-opus-5-6')).toBeNull()
  // a write small against the read says nothing even at 2x: the x1.1 on the read alone could explain it
  expect(
    ttlFromCost(
      0.104,
      { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 400_000, cache_creation_input_tokens: 3000 },
      'claude-opus-5-5',
    ),
  ).toBeNull()
  expect(nextPokeAt(0, MIN)).toBeNull()
  expect(nextPokeAt(1000, MIN)).toBe(1000 + MIN)
  expect(wasWarm({ cache_read_input_tokens: 90_000, cache_creation_input_tokens: 200 })).toBe(true)
  expect(wasWarm({ cache_read_input_tokens: 0, cache_creation_input_tokens: 90_000 })).toBe(false)
  expect(wasWarm(undefined)).toBeNull()
  expect(overLine([{ kind: 'five_hour', percentUsed: 89 }])).toBeNull()
  expect(overLine([{ kind: 'five_hour', percentUsed: 91.4 }])).toEqual({ label: '5h', percent: 91 })
  expect(overLine([{ kind: 'seven_day', percentUsed: 95 }])?.label).toBe('weekly')
})

// The next request's usage, for the turn.step stand-in.
let stepResult: object | null = null
// Claude Code's running cost estimate, if a test sets one; each request adds `stepCost`
let sessionCost: number | undefined
let stepCost = 0
// how the next requests fail, if a test says so: thrown, or ended with no response
// the engine refuses every prompt, if a test says so
let drops = false
let stepFails: 'throws' | 'empty' | 'cut short' | null = null
// the session's id, which its kept wake goes under
let sessionId = 's1'
// run once, the next time the session's id is asked for
let whenAsked: (() => Promise<void>) | null = null

// The engine beneath caffeine: the UI ops, the prompts it submits, the turns.
function world(on: On, submitted: string[], crons: { cron: string; prompt: string }[] = [], pushed: string[] = []) {
  on('tool.call', ($, e) => {
    if (e.tool === 'CronCreate') {
      crons.push({ cron: String(e.cron), prompt: String(e.prompt) })
      return {
        result: { id: ['job1', 'job2', 'job3'][crons.length - 1] ?? 'job', humanSchedule: 'once', recurring: false },
      }
    }
    if (e.tool === 'CronDelete') return { result: { id: String(e.id) } }
    if (e.tool === 'CronList') return { result: { jobs: [] } }
    if (e.tool === 'PushNotification') {
      pushed.push(String(e.message))
      return { result: { message: String(e.message) } }
    }
    return { deny: 'unexpected' }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('command.register', () => ({ value: undefined }) as never)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  sessionCost = undefined
  stepCost = 0
  stepFails = null
  drops = false
  sessionId = 's1'
  whenAsked = null
  on('session.id', async () => {
    const then = whenAsked
    whenAsked = null
    await then?.()
    return { value: sessionId } as never
  })
  on(
    'session.usage',
    () =>
      ({ value: { rateLimits: [], ...(sessionCost === undefined ? {} : { cost: { usd: sessionCost } }) } }) as never,
  )
  on('session.measure', ($, e) => ({ changed: e.changed }) as never)
  on('prompt.submit', ($, e) => {
    submitted.push(e.text)
    return drops ? { drop: 'stopped' } : { text: e.text }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('session.compact', ($, e) => ({ messages: e.messages }) as never)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('turn.step', async function* ($, e) {
    if (stepFails === 'cut short') yield { kind: 'thinking', index: 0, text: 'hm' } as never
    if (stepFails === 'throws') throw new Error('overloaded')
    if (stepFails === 'empty' || stepFails === 'cut short') {
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null } as never
    }
    if (sessionCost !== undefined) sessionCost += stepCost
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'okay',
      toolUses: [],
      stopReason: 'end_turn',
      usage: stepResult,
    } as never
  })
  // what another mod (clawd-buddy) or the engine draws in the band beneath caffeine
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="beneath" />
  })
}

const ENDED = { answer: 'okay', durationMs: 900, isAborted: false, reason: 'answer' }

// `$.store` over a map the test reads and writes itself, as another session would.
function sharedStore(on: On, kept: Map<string, unknown>) {
  on('store.get', ($, e) => ({ value: kept.get(e.key) }) as never)
  on('store.set', ($, e) => {
    kept.set(e.key, e.value)
    return { value: undefined } as never
  })
  on('store.delete', ($, e) => {
    kept.delete(e.key)
    return { value: undefined } as never
  })
  on('store.keys', () => ({ value: [...kept.keys()] }) as never)
}

// One main-thread turn: its start, one request, its end.
async function turn(
  $: Engine,
  id: string,
  text: string,
  usage?: object,
  stepUsage?: object,
  model = 'claude-opus-5-5',
) {
  await $.turn.start({ text, turnId: id })
  stepResult = stepUsage ?? null
  for await (const _ of $.turn.step({ turnId: id, index: 0, model, messageCount: 3 } as never)) {
    // nothing streams
  }
  await $.turn.complete({
    answer: 'okay',
    durationMs: 900,
    isAborted: false,
    turnId: id,
    reason: 'answer',
    usage,
  } as never)
}

// The person sends a prompt: the engine's own call for one typed at the prompt.
const typed = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' } } as never)

const run = ($: Engine, args: string) =>
  $.command.run({
    command: 'caffeine',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })

test('on, it pokes 48 minutes after the last request on a 1h cache, and not on a cold one', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })

  expect((await run($, 'on')).text).toContain('until you turn it off, poking 48m after the last request (1h cache)')
  await turn($, 't1', 'fix the tests')
  await time.advance(47 * MIN)
  expect(submitted).toEqual([])
  await time.advance(1 * MIN + 5_000)
  expect(submitted).toEqual(['poke, just say okay'])

  // the poke's own turn: warm, counted, and the next one 48 minutes after it
  await turn($, 't2', 'poke, just say okay', {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 90_000,
    cache_creation_input_tokens: 40,
    model: 'claude-opus-5-5',
  })
  expect((await run($, 'status')).text).toContain('1 poke')
  expect((await run($, 'status')).text).toContain('found the cache warm')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(2)
  await turn($, 't3', 'poke, just say okay')

  // turned on again after the TTL ran out: no poke into a cold cache
  await run($, 'off')
  await time.advance(70 * MIN)
  await run($, 'on')
  await time.advance(10_000)
  expect(submitted.length).toBe(2)
  expect((await run($, 'status')).text).toContain('cache went cold')

  expect((await run($, 'off')).text).toBe('Caffeine off.')
})

test('a background subagent still running does not hold the pokes', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await $.turn.start({ text: 'look into it', turnId: 'a1', agentId: 'agent-1' })
  await time.advance(48 * MIN + 5_000)
  expect(submitted).toEqual(['poke, just say okay'])
})

test("a subagent told the poke's words is not taken for the poke", async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(1)
  await $.turn.start({ text: 'poke, just say okay', turnId: 'a1', agentId: 'agent-1' })
  await turn($, 't2', 'poke, just say okay')
  expect((await run($, 'status')).text).toContain('1 poke')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(2)
})

test("a subagent's turn does not put off the idle stop", async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'idle 40m')
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(30 * MIN)
  expect((await run($, 'status')).text).toContain('caffeine on')
  await $.turn.start({ text: 'look into it', turnId: 'a1', agentId: 'agent-1' })
  await time.advance(10 * MIN + 5_000)
  expect((await run($, 'status')).text).toContain('caffeine off')
})

test('a turn longer than the idle stop does not turn it off; the idle time counts from its end', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  world(on, [])
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'idle 40m')
  await run($, 'on')
  await $.turn.start({ text: 'a long job', turnId: 't1' })
  await time.advance(30 * MIN)
  // a subagent's end does not end the main turn
  await $.turn.start({ text: 'look into it', turnId: 'a1', agentId: 'agent-1' })
  await $.turn.complete({ ...ENDED, turnId: 'a1', agentId: 'agent-1' } as never)
  await time.advance(15 * MIN)
  expect((await run($, 'status')).text).toContain('caffeine on')
  await $.turn.complete({ ...ENDED, turnId: 't1' } as never)
  await time.advance(39 * MIN)
  expect((await run($, 'status')).text).toContain('caffeine on')
  await time.advance(1 * MIN + 5_000)
  expect((await run($, 'status')).text).toContain('caffeine off')
})

// A main-thread turn whose one request gets no response.
async function failedTurn(
  $: Engine,
  id: string,
  text: string,
  how: 'throws' | 'empty' | 'cut short',
  reason = 'error',
) {
  await $.turn.start({ text, turnId: id })
  stepFails = how
  try {
    for await (const _ of $.turn.step({
      turnId: id,
      index: 0,
      model: 'claude-opus-5-5',
      messageCount: 3,
    } as never)) {
      // nothing streams
    }
  } catch {
    // the request failed
  }
  stepFails = null
  await $.turn.complete({ ...ENDED, answer: '', reason, turnId: id } as never)
}

for (const how of ['throws', 'empty'] as const) {
  test(`a failed request (${how}) does not restart the cache clock`, async ($, on) => {
    const time = mock.clock(on, { now: at(9, 0) })
    mock.store(on, { ttl: TTL_1H })
    const submitted: string[] = []
    world(on, submitted)
    await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
    await run($, 'on')
    await turn($, 't1', 'fix the tests')
    await time.advance(47 * MIN)
    await failedTurn($, 't2', 'go on', how)
    await time.advance(1 * MIN + 5_000)
    expect(submitted).toEqual(['poke, just say okay'])
  })
}

test('a failed poke is not counted, and is tried again every 3 minutes until the cache is cold', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(47 * MIN)
  const tries: number[] = []
  for (let s = 47 * 60 + 5; s < 65 * 60; s += 5) {
    await time.advance(5_000)
    if (submitted.length > tries.length) {
      tries.push(Math.floor(s / 60))
      await failedTurn($, `p${s}`, 'poke, just say okay', 'empty')
      expect((await run($, 'status')).text).not.toMatch(/\d pokes?\b/)
    }
  }
  expect(tries).toEqual([48, 51, 54, 57])
  expect((await run($, 'status')).text).toContain('cache went cold')
})

test('a request that succeeds ends the wait after a failed poke', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'every 1m')
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(1 * MIN + 5_000)
  expect(submitted.length).toBe(1)
  await failedTurn($, 'p1', 'poke, just say okay', 'empty')
  await turn($, 't2', 'go on')
  await time.advance(1 * MIN + 5_000)
  expect(submitted.length).toBe(2)
})

test('a poke the engine drops is tried again after a wait', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  drops = true
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(1)
  await time.advance(2 * MIN)
  expect(submitted.length).toBe(1)
  await time.advance(1 * MIN + 10_000)
  expect(submitted.length).toBe(2)
})

test('/clear cancels a booked wake, and turns off the caffeine it lit', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await turn($, 't1', 'fix the tests')
  await run($, '20 min check the build')
  await time.advance(1_000)
  expect((await run($, 'status')).text).toContain('caffeine on')
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  expect((await run($, 'status')).text).toContain('Wake: none booked')
  expect((await run($, 'status')).text).toContain('caffeine off')
  await time.advance(21 * MIN)
  expect(submitted).toEqual([])
})

test('a response cut short still restarted the cache clock', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await run($, 'off')
  await time.advance(70 * MIN)
  await run($, 'on')
  await failedTurn($, 't2', 'go on', 'cut short', 'aborted')
  await time.advance(48 * MIN + 5_000)
  expect(submitted).toEqual(['poke, just say okay'])
})

test('a poke the person stops is not sent again before their next turn', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(48 * MIN + 5_000)
  await failedTurn($, 'p1', 'poke, just say okay', 'empty', 'aborted')
  expect((await run($, 'status')).text).toContain('poke stopped, waits for your next turn')
  await time.advance(11 * MIN)
  expect(submitted.length).toBe(1)
  await turn($, 't2', 'go on')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(2)
})

test('/resume holds the pokes and stops the wake, but keeps it for its own session', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const kept = new Map<string, unknown>([['ttl', TTL_1H]])
  sharedStore(on, kept)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await run($, '55 min check the build')
  await time.advance(1_000)
  await $.session.end({ reason: 'resume', sessionId: 's1' } as never)
  expect((await run($, 'status')).text).toContain('waits for your next message after the /resume')
  expect((await run($, 'status')).text).toContain('Wake: none booked')
  expect(kept.get('wake:s1')).toMatchObject({ session: 's1', text: 'check the build' })
  await time.advance(56 * MIN)
  expect(submitted).toEqual([])
})

test('/clear stops a wake still being booked', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await turn($, 't1', 'fix the tests')
  await run($, '20 min check the build')
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  await time.advance(21 * MIN)
  expect((await run($, 'status')).text).toContain('Wake: none booked')
  expect(submitted).toEqual([])
})

test("/clear leaves another session's kept wake alone", async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const kept = new Map<string, unknown>([['ttl', TTL_1H]])
  sharedStore(on, kept)
  world(on, [])
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, '20 min check the build')
  await time.advance(1_000)
  expect(kept.get('wake:s1')).toMatchObject({ session: 's1', text: 'check the build' })
  // another session books one: under its own key, so neither is in the other's way
  const other = { session: 'other', at: at(12, 0), label: '', text: 'theirs' }
  kept.set('wake:other', other)
  await run($, '30 min check it again')
  await time.advance(1_000)
  expect(kept.get('wake:s1')).toMatchObject({ text: 'check it again' })
  expect(kept.get('wake:other')).toEqual(other)
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  expect((await run($, 'status')).text).toContain('Wake: none booked')
  expect(kept.has('wake:s1')).toBe(false)
  expect(kept.get('wake:other')).toEqual(other)
})

test('the band toggles it, edits the message, and draws what is beneath', async ($, on) => {
  mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  world(on, [])
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const mount = () => $.ui.mount({ plugin: 'cache-caffeine', surface, component: 'AbovePrompt', props: PROPS })
    let ui = await mount()
    expect(JSON.stringify(await ui.drawn())).toContain('caffeine off')
    expect(await ui.find({ key: 'beneath' })).toBeDefined()
    await ui.press({ key: 'caffeine-toggle' })
    await ui.unmount()
    ui = await mount()
    expect(JSON.stringify(await ui.drawn())).toContain('waits for the first reply')

    await ui.press({ key: 'caffeine-edit' })
    await ui.unmount()
    ui = await mount()
    expect(await ui.find({ key: 'caffeine-message' })).toBeDefined()
    await ui.input({ key: 'caffeine-message', text: `still there? (${surface})` })
    expect((await run($, 'message')).text).toBe(`The poke says: still there? (${surface})`)
    await ui.unmount()
    ui = await mount()
    expect(await ui.find({ key: 'caffeine-message' })).toBeUndefined()
    await ui.press({ key: 'caffeine-toggle' })
    await ui.unmount()
  }
  expect((await run($, 'message reset')).text).toBe('The poke now says: poke, just say okay')

  // bandless: the row steps aside for the other mods' rows
  expect((await run($, 'band off')).text).toContain('status line')
  const ui = await $.ui.mount({ plugin: 'cache-caffeine', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(JSON.stringify(await ui.drawn())).not.toContain('caffeine')
  expect(await ui.find({ key: 'beneath' })).toBeDefined()
})

test('it wears off, turns itself off when idle, and pauses near the usage limit', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })

  expect((await run($, 'warm 1h')).text).toBe('Caffeine on, keeping the cache warm until 10:00.')
  await turn($, 't1', 'hello')
  await time.advance(4 * MIN + 5_000)
  expect(submitted.length).toBe(1)
  await turn($, 't2', 'poke, just say okay')
  await time.advance(61 * MIN)
  expect((await run($, 'status')).text).toContain('caffeine off')

  // idle: off after 20 minutes with only pokes
  expect((await run($, 'idle 20m')).text).toContain('after 20m')
  await run($, 'on')
  for (let i = 0; i < 10; i++) {
    await time.advance(4 * MIN + 5_000)
    if (submitted.length > i + 1) await turn($, `p${i}`, 'poke, just say okay')
  }
  expect((await run($, 'status')).text).toContain('caffeine off')
  const sent = submitted.length

  // no end: asked first (no dialog here, so it says how to confirm); a yes removes the stop
  expect((await run($, 'forever')).text).toContain('/caffeine forever yes confirms it')
  expect((await run($, 'status')).text).toContain('Off by itself after 20m idle')
  expect((await run($, 'idle off yes')).text).toContain('Caffeine on with no end')
  expect((await run($, 'status')).text).toContain('until you turn it off\nCache TTL')
  expect((await run($, 'status')).text).toContain('No idle stop this time: on until you turn it off')
  // off, then on again: the idle stop is back
  await run($, 'off')
  await run($, 'on')
  expect((await run($, 'status')).text).toContain('until you turn it off (or 20m idle)')
  expect((await run($, 'status')).text).toContain('Off by itself after 20m idle')

  // near the 5-hour line: paused, no pokes
  await run($, 'idle off yes')
  await run($, 'on')
  await turn($, 't3', 'more work')
  await $.session.measure({
    changed: ['rateLimits'],
    context: { tokens: 1000, max: 200000, percent: 0.5 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 93, resetsAt: new Date(at(14, 0)).toISOString() }],
  } as never)
  await time.advance(4 * MIN)
  expect(submitted.length).toBe(sent)
  expect((await run($, 'status')).text).toContain('paused · 5h limit 93%')

  // a subscription (it has rate-limit windows) defaults to the 1h cache
  expect((await run($, 'status')).text).toContain('Cache TTL 1h (the subscription default)')
  expect((await run($, 'ttl 5m')).text).toContain('Cache TTL 5m')
  expect((await run($, 'every 10m')).text).toContain('past the 5m cache')
  expect((await run($, 'ttl 1h')).text).toContain('Cache TTL 1h')
  expect((await run($, 'every 10m')).text).toBe('Poking 10m after the last request.')
  expect((await run($, 'nonsense')).text).toContain('Not a caffeine command')
})

test('the wake: windows and times', () => {
  const five = { kind: 'five_hour', percentUsed: 100, resetsAt: new Date(at(14, 10)).toISOString() }
  const week = { kind: 'seven_day', percentUsed: 40, resetsAt: new Date(at(9, 0, 8)).toISOString() }
  expect(blocking([five, week])?.label).toBe('5h')
  expect(blocking([five, { ...week, percentUsed: 100 }])?.label).toBe('weekly')
  expect(isNear([{ ...five, percentUsed: 89 }])).toBe(false)
  expect(isNear([{ ...five, percentUsed: 90 }])).toBe(true)
  expect(new Date(wakeAfter(at(14, 10))).getMinutes()).toBe(12)
  expect(new Date(wakeAfter(at(14, 28))).getMinutes()).toBe(31)
  expect(parseWhen('+1h30m', at(9, 0))).toBe(at(10, 30))
  expect(parseWhen('2:30pm', at(9, 0))).toBe(at(14, 30))
  expect(parseWhen('soon', at(9, 0))).toBeNull()
  expect(parseWhen('1 min', at(9, 0))).toBe(at(9, 1))
  expect(parseWhen('in 20 minutes', at(9, 0))).toBe(at(9, 20))
  expect(parseWhen('at 3pm', at(9, 0))).toBe(at(15, 0))
  expect(parseWake('20 min check the build', at(9, 0))).toEqual({ at: at(9, 20), text: 'check the build' })
  expect(parseWake('1 hour 30 min', at(9, 0))).toEqual({ at: at(10, 30), text: '' })
  expect(parseWake('at 3pm run the tests', at(9, 0))).toEqual({ at: at(15, 0), text: 'run the tests' })
  expect(parseWake('20 min 5 things', at(9, 0))).toEqual({ at: at(9, 20), text: '5 things' })
  expect(parseWake('check the build', at(9, 0))).toBeNull()
})

test('cost: per-model cache read rates and the poke against a rewrite', () => {
  expect(readRate('claude-opus-5-6')).toBe(0.05)
  expect(readRate('claude-opus-5-5')).toBe(0.05)
  expect(readRate('claude-opus-5')).toBe(0.1)
  expect(readRate('claude-fable-5-1')).toBe(0.025)
  expect(readRate('claude-fable-5-2')).toBe(0.025)
  expect(readRate('claude-mythos-5-2')).toBe(0.025)
  expect(readRate('claude-fable-5')).toBe(0.1)
  expect(readRate('claude-sonnet-5-6')).toBe(0.05)
  expect(readRate('claude-sonnet-5-5')).toBe(0.05)
  expect(readRate('claude-sonnet-5')).toBe(0.1)
  expect(dollars(1_000_000, 'claude-fable-5-2')).toBe('about $8.00')
  expect(dollars(1_000_000, 'claude-fable-5-1')).toBe('about $10.00')
  expect(dollars(1_000_000, 'claude-haiku-5-5')).toBe('')
  const poke = {
    input_tokens: 40,
    output_tokens: 10,
    cache_read_input_tokens: 100_000,
    cache_creation_input_tokens: 60,
  }
  expect(equivalents(poke, 'claude-opus-5-5', 3_600_000)).toBe(40 + 50 + 5000 + 120)
  expect(sized(284_000)).toBe('284k')
  expect(sized(7300)).toBe('7.3k')
  expect(dollars(1_000_000, 'claude-opus-5-6')).toBe('about $4.00')
  expect(dollars(1_000_000, 'claude-opus-5-5')).toBe('about $4.00')
  expect(dollars(1_000_000, 'claude-opus-5')).toBe('about $5.00')
  expect(dollars(1_000_000, 'claude-sonnet-5-6')).toBe('about $2.00')
  expect(dollars(100, 'claude-opus-5-5')).toBe('under $0.01')
  expect(dollars(100, 'some-other-model')).toBe('')
})

test('near the limit the band offers a wake; a press books it and keeps the cache warm until it fires', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const resetsAt = at(11, 0)
  await $.session.measure({
    changed: ['rateLimits'],
    context: { tokens: 1000, max: 200000, percent: 0.5 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 96, resetsAt: new Date(resetsAt).toISOString() }],
  } as never)

  const mount = () =>
    $.ui.mount({ plugin: 'cache-caffeine', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  let ui = await mount()
  expect(JSON.stringify(await ui.drawn())).toContain('5h limit 96%')
  expect(await ui.find({ key: 'beneath' })).toBeDefined()
  await ui.press({ key: 'caffeine-wake' })
  await time.advance(100)
  // caffeine came on with the wake, until it
  expect((await run($, 'status')).text).toContain(`until ${clock(wakeAfter(resetsAt), at(9, 0))}`)
  expect((await run($, 'status')).text).toContain(`Wake: Claude continues at ${clock(wakeAfter(resetsAt), at(9, 0))}`)
  await ui.unmount()
  ui = await mount()
  expect(JSON.stringify(await ui.drawn())).toContain('Claude continues at')

  // cancelling the wake turns off what it turned on
  await ui.press({ key: 'caffeine-wake-cancel' })
  expect((await run($, 'status')).text).toContain('caffeine off')
  expect((await run($, 'status')).text).toContain('Wake: none booked.')
  await ui.unmount()

  // a wake at a time: nothing before it, the wake prompt at it
  expect((await run($, 'wake prompt run the tests again')).text).toContain('run the tests again')
  expect((await run($, '90 minutes')).text).toContain('Booking the wake for 10:30 (in 1h 30m)')
  await time.advance(100)
  await time.advance(89 * MIN)
  expect(submitted.filter((t) => t.startsWith(MARK))).toEqual([])
  await time.advance(1 * MIN + 5_000)
  expect(submitted.filter((t) => t.startsWith(MARK))).toEqual([`${MARK} run the tests again`])
  expect((await run($, 'status')).text).toContain('Wake: none booked.')
  expect((await run($, 'wake auto on')).text).toContain('on.')
  expect((await run($, 'wake nonsense')).text).toContain('Not a time I know')
  expect((await run($, 'nonsense')).text).toContain('Not a caffeine command')
  expect((await run($, 'wake 1 min')).text).toContain('(in 1m)')
  expect((await run($, 'in 2 hours')).text).toContain('(in 2h 00m)')
})

test('a booked wake survives a reload of the mod', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { 'wake:s1': { session: 's1', at: at(12, 0), label: '5h', text: DEFAULT_WAKE } })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await time.advance(100)
  expect((await run($, 'status')).text).toContain('Wake: Claude continues at 12:00')
  // a limit wake says the limit reset
  for (let i = 0; i < 18; i++) await time.advance(10 * MIN)
  expect(submitted.filter((t) => t.startsWith(MARK))).toEqual([`${MARK} ${DEFAULT_WAKE}`])
})

test('a wake at a time says so, unless it was given words of its own', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  expect((await run($, '1 min')).text).toContain('(in 1m)')
  await time.advance(100)
  await time.advance(1 * MIN)
  expect(submitted.filter((t) => t.startsWith(MARK))).toEqual([`${MARK} ${DEFAULT_TIMER_WAKE}`])
  // the wake's own turn runs before the next prompt can go out
  await turn($, 'w1', submitted.at(-1)!)
  expect((await run($, '2 min check the build')).text).toContain('(in 2m), to say: check the build')
  await time.advance(100)
  expect((await run($, 'status')).text).toContain('told: check the build')
  // the 5s tick that comes after the wake time sends it
  await time.advance(2 * MIN + 5_000)
  expect(submitted.filter((t) => t.startsWith(MARK))).toEqual([
    `${MARK} ${DEFAULT_TIMER_WAKE}`,
    `${MARK} check the build`,
  ])
  expect((await run($, 'wake prompt be brief')).text).toContain('be brief')
  expect((await run($, 'wake prompt default')).text).toContain('Back to the defaults')
})

test('auto turns it on past the context size, once; away 1h; cost reads the session', async ($, on) => {
  mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  world(on, [])
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const measure = (n: number) =>
    $.session.measure({
      changed: ['context'],
      context: { tokens: n, max: 1_000_000, percent: n / 1e4 },
      rateLimits: [],
    } as never)

  expect((await run($, 'cost')).text).toContain('No reply yet')
  expect((await run($, 'auto 100k')).text).toContain('passes 100k tokens')
  await measure(90_000)
  expect((await run($, 'status')).text).toContain('caffeine off')
  await turn($, 't1', 'read the whole repo')
  await measure(120_000)
  expect((await run($, 'status')).text).toContain('caffeine on')
  // turned off by hand: auto leaves it off for the session
  await run($, 'off')
  await measure(130_000)
  expect((await run($, 'status')).text).toContain('caffeine off')

  const cost = (await run($, 'cost')).text
  expect(cost).toContain('Context 130k tokens on claude-opus-5-5, 1h cache')
  expect(cost).toContain('cache read at 0.05x')
  expect(cost).toContain('written again at 2x')
  expect(cost).toContain('A rewrite costs about 39 pokes')

  // on with no end the row says so; a set length says when it ends
  await run($, 'on')
  const ui = await $.ui.mount({ plugin: 'cache-caffeine', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(JSON.stringify(await ui.drawn())).toContain('until you turn it off (or 8h idle)')
  expect(await ui.find({ key: 'caffeine-away' })).toBeUndefined()
  await ui.unmount()
  expect((await run($, 'warm')).text).toBe('Caffeine on, keeping the cache warm until 10:00.')
  expect((await run($, 'warm 30m')).text).toBe('Caffeine on, keeping the cache warm until 09:30.')
  expect((await run($, 'status')).text).toContain('until 09:30 (30m left)')
})

test('a 5m-rate cost leaves the subscription at 1h; a 1h-rate cost proves it', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  const submitted: string[] = []
  world(on, submitted)
  sessionCost = 0
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await $.session.measure({
    changed: ['rateLimits'],
    context: { tokens: 30_000, max: 200_000, percent: 15 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 3, resetsAt: new Date(at(13, 0)).toISOString() }],
  } as never)
  const haiku = 'claude-haiku-4-5-20251001'
  const request = async (id: string, cost: number, usage: object) => {
    stepCost = cost
    await turn($, id, 'work', undefined, { ...usage, model: haiku }, haiku)
  }

  // a 1.25x write: the cost cannot tell, so the subscription's 1h stands
  await request('t1', 0.009781, {
    input_tokens: 10,
    output_tokens: 40,
    cache_read_input_tokens: 20570,
    cache_creation_input_tokens: 6011,
  })
  expect((await run($, 'status')).text).toContain('Cache TTL 1h (the subscription default)')
  await run($, 'on')
  await time.advance(4 * MIN + 5_000)
  expect(submitted.length).toBe(0)
  await time.advance(44 * MIN)
  expect(submitted.length).toBe(1)

  // a write priced at 2x proves 1h, whatever the plan says
  await run($, 'off')
  await request('t2', 0.290265, {
    input_tokens: 10,
    output_tokens: 51,
    cache_read_input_tokens: 500_000,
    cache_creation_input_tokens: 120_000,
  })
  expect((await run($, 'status')).text).toContain('Cache TTL 1h (measured from what requests cost)')
})

// A Haiku session with a 1h reading (a 120k write at 2x), 20 minutes before the next request.
async function measured1h($: Engine, on: On, time: ReturnType<typeof mock.clock>, submitted: string[]) {
  mock.store(on)
  world(on, submitted)
  sessionCost = 0
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await $.session.measure({
    changed: ['rateLimits'],
    context: { tokens: 30_000, max: 200_000, percent: 15 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 3, resetsAt: new Date(at(13, 0)).toISOString() }],
  } as never)
  const haiku = 'claude-haiku-4-5-20251001'
  const request = async (id: string, text: string, cost: number, usage: object) => {
    stepCost = cost
    await turn($, id, text, { ...usage, model: haiku }, { ...usage, model: haiku }, haiku)
  }
  await request('t1', 'work', 0.242322, {
    input_tokens: 10,
    output_tokens: 51,
    cache_read_input_tokens: 20570,
    cache_creation_input_tokens: 120_000,
  })
  expect((await run($, 'status')).text).toContain('Cache TTL 1h (measured from what requests cost)')
  await time.advance(20 * MIN)
  return request
}

test('a turn that finds the cache cold inside the hour, with no 1h reading of its own, takes the reading back', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const request = await measured1h($, on, time, [])
  // rewritten 20 minutes in, at no cost caffeine can read: timing's 5m stands
  await request('t2', 'more', 0, {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 1_000,
    cache_creation_input_tokens: 89_000,
  })
  const status = (await run($, 'status')).text
  expect(status).toContain('Cache TTL 5m (measured from request timing)')
  expect(status).not.toContain('measured from what requests cost')
})

test('a rewrite inside the hour at the 1h rate keeps the reading: a prefix change, not an expiry', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const request = await measured1h($, on, time, [])
  // an MCP reconnect changed the prefix: the rewrite prices at 2x again (0.240125), so 1h holds over timing's 5m
  await request('t2', 'more', 0.240125, {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 1_000,
    cache_creation_input_tokens: 120_000,
  })
  expect((await run($, 'status')).text).toContain('Cache TTL 1h (measured from what requests cost)')
})

test('a chance 1h cost reading is taken back by a cold cache inside the hour; pokes go back to 4 minutes', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  const submitted: string[] = []
  world(on, submitted)
  sessionCost = 0
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await $.session.measure({
    changed: ['rateLimits'],
    context: { tokens: 30_000, max: 200_000, percent: 15 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 3, resetsAt: new Date(at(13, 0)).toISOString() }],
  } as never)
  const haiku = 'claude-haiku-4-5-20251001'
  const request = async (id: string, text: string, cost: number, usage: object) => {
    stepCost = cost
    await turn($, id, text, { ...usage, model: haiku }, { ...usage, model: haiku }, haiku)
  }

  // a 5m write (0.139767) plus a subagent's $0.0825 in the same delta (indistinguishable to the hook) reads as 1h
  await request('t1', 'work', 0.222267, {
    input_tokens: 10,
    output_tokens: 40,
    cache_read_input_tokens: 20570,
    cache_creation_input_tokens: 110_000,
  })
  expect((await run($, 'status')).text).toContain('Cache TTL 1h (measured from what requests cost)')
  await run($, 'on')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(1)

  // the poke finds the cache cold 48 minutes in: the reading is gone, timing says 5m, and caffeine is off
  await request('p1', 'poke, just say okay', 0, {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 1_000,
    cache_creation_input_tokens: 89_000,
  })
  const status = (await run($, 'status')).text
  expect(status).toContain('caffeine off')
  expect(status).toContain('Cache TTL 5m (measured from request timing)')
  expect(status).not.toContain('measured from what requests cost')

  // on again: the next request's poke comes 4 minutes after it
  await run($, 'on')
  await request('t2', 'back', 0, {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 90_000,
    cache_creation_input_tokens: 40,
  })
  await time.advance(4 * MIN + 5_000)
  expect(submitted.length).toBe(2)
})

test('a pinned TTL outranks a cost reading', async ($, on) => {
  mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_5M })
  world(on, [])
  sessionCost = 0
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const haiku = 'claude-haiku-4-5-20251001'
  stepCost = 0.242322
  await turn(
    $,
    't1',
    'work',
    undefined,
    {
      input_tokens: 10,
      output_tokens: 51,
      cache_read_input_tokens: 20570,
      cache_creation_input_tokens: 120_000,
      model: haiku,
    },
    haiku,
  )
  expect((await run($, 'status')).text).toContain('Cache TTL 5m (set with /caffeine ttl)')
  expect((await run($, 'on')).text).toContain('poking 4m after the last request (5m cache)')
})

test('timing: a read after 5.5 minutes proves 1h, a rewrite under an hour means 5m, exempt after a compaction', () => {
  const read = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 300 }
  const wrote = {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 2_000,
    cache_creation_input_tokens: 88_000,
  }
  expect(readTiming(20 * MIN, read, false)).toEqual({ isCold: false, ttl: TTL_1H })
  expect(readTiming(4 * MIN, read, false)).toEqual({ isCold: false, ttl: null })
  expect(readTiming(20 * MIN, wrote, false)).toEqual({ isCold: true, ttl: TTL_5M })
  expect(readTiming(90 * MIN, wrote, false)).toEqual({ isCold: true, ttl: null })
  expect(readTiming(20 * MIN, wrote, true)).toEqual({ isCold: false, ttl: null })
  expect(readTiming(20 * MIN, { ...wrote, cache_creation_input_tokens: 8_000 }, false)).toEqual({
    isCold: false,
    ttl: null,
  })
  expect(pokeWasCold(read)).toBe(false)
  expect(pokeWasCold(wrote)).toBe(true)
})

test('a poke that finds the cache cold turns caffeine off; timing sets the TTL where cost cannot', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const big = {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 90_000,
    cache_creation_input_tokens: 300,
    model: 'some-new-model',
  }

  // a request read the cache after 20 minutes: the TTL is 1h, measured from timing
  await turn($, 't1', 'hello', undefined, big)
  await time.advance(20 * MIN)
  await turn($, 't2', 'more', undefined, big)
  expect((await run($, 'status')).text).toContain('Cache TTL 1h (measured from request timing)')

  await run($, 'on')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(1)
  const cold = {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 1_000,
    cache_creation_input_tokens: 89_000,
    model: 'some-new-model',
  }
  await turn($, 'p1', 'poke, just say okay', cold, cold)
  const status = (await run($, 'status')).text
  expect(status).toContain('caffeine off')
  expect(status).toContain('The last poke found the cache cold.')
  expect(status).toContain('The cache last went cold before 10:08, after 48m idle.')
})

const SUMMARY = [{ role: 'user', text: 'the summary', toolUses: [] }]

test('a compaction or a /clear holds the pokes until the next message, and its rewrite is not a cold poke', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const wrote = {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 1_000,
    cache_creation_input_tokens: 57_000,
    model: 'claude-opus-5-5',
  }
  const read = {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 57_000,
    cache_creation_input_tokens: 40,
    model: 'claude-opus-5-5',
  }

  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(10 * MIN)

  // a precompute and a subagent's compaction leave the cache alone
  await $.session.compact({ trigger: 'precompute', messages: SUMMARY } as never)
  await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: SUMMARY } as never)
  expect((await run($, 'status')).text).toContain('poke at 09:48')

  // /compact: no poke pays for the rewrite
  await $.session.compact({ trigger: 'manual', messages: SUMMARY } as never)
  expect((await run($, 'status')).text).toContain('waits for your next message after the compaction')
  await time.advance(60 * MIN)
  expect(submitted).toEqual([])

  // the person's next message writes it, unremarked, and the pokes start again from there
  await turn($, 't2', 'where were we', wrote, wrote)
  await time.advance(48 * MIN + 5_000)
  expect(submitted).toEqual(['poke, just say okay'])
  await turn($, 'p1', 'poke, just say okay', read, read)
  expect((await run($, 'status')).text).toContain('found the cache warm')

  // /clear holds them the same way
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  expect((await run($, 'status')).text).toContain('waits for your next message after the /clear')
  await time.advance(60 * MIN)
  expect(submitted.length).toBe(1)
})

test('a poke that is the first request on another model writes the cache without turning off', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const wrote = {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 1_000,
    cache_creation_input_tokens: 57_000,
    model: 'claude-sonnet-5-5',
  }

  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  // /model while idle: no hook fires, so the poke is the first request on the new model
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(1)
  await turn($, 'p1', 'poke, just say okay', wrote, wrote, 'claude-sonnet-5-5')
  const status = (await run($, 'status')).text
  expect(status).toContain('caffeine on')
  expect(status).not.toContain('found the cache cold')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(2)
})

test('the cup cools from 100F with steam to 40F without', () => {
  const ttl = 60 * MIN
  expect(warmth(ttl, ttl)).toEqual({ degrees: 100, steam: '≋≋≋', color: '#ff5a36' })
  expect(warmth(ttl, ttl, 1).steam).toBe('≈≋≈')
  expect(warmth(ttl / 2, ttl)).toEqual({ degrees: 70, steam: '≈ ≈', color: '#ff9a3c' })
  expect(warmth(ttl * 0.2, ttl).degrees).toBe(52)
  expect(warmth(ttl * 0.2, ttl).steam).toBe(' ~ ')
  expect(warmth(0, ttl)).toEqual({ degrees: 40, steam: '   ', color: '#5b8fd9' })
  expect(warmth(-5 * MIN, ttl).degrees).toBe(40)
})

test('the band draws the cup: --F before a reply, then the temperature, cooling', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  world(on, [])
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const mount = () =>
    $.ui.mount({ plugin: 'cache-caffeine', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  let ui = await mount()
  let drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('c[_]')
  expect(drawn).toContain('--°F')
  await ui.unmount()
  await turn($, 't1', 'hello')
  ui = await mount()
  drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('100°F')
  expect(drawn).toContain('≋≋≋')
  await ui.unmount()
  await time.advance(30 * MIN)
  ui = await mount()
  drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('70°F')
  expect(drawn).not.toContain('≋')
  await ui.unmount()
})

const FULL = (resetsAt: number) =>
  ({
    changed: ['rateLimits'],
    context: { tokens: 1000, max: 200000, percent: 0.5 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 100, resetsAt: new Date(resetsAt).toISOString() }],
  }) as never

test('what the store holds is checked before it is used', () => {
  expect(asText('hello')).toBe('hello')
  expect(asText('  ')).toBeNull()
  expect(asText(7)).toBeNull()
  expect(asText('x'.repeat(MAX_TEXT + 50))?.length).toBe(MAX_TEXT)
  expect(asEvery(10 * MIN)).toBe(10 * MIN)
  expect(asEvery(0)).toBeNull()
  expect(asEvery(5_000)).toBeNull()
  expect(asEvery('10m')).toBeNull()
  expect(asEvery(Number.NaN)).toBeNull()
  expect(asIdle(40 * MIN)).toBe(40 * MIN)
  expect(asIdle(0)).toBe(DEFAULT_IDLE)
  expect(asIdle(500)).toBe(DEFAULT_IDLE)
  expect(asIdle('8h')).toBe(DEFAULT_IDLE)
  expect(asTtl(TTL_1H)).toBe(TTL_1H)
  expect(asTtl(TTL_5M)).toBe(TTL_5M)
  expect(asTtl(1)).toBeNull()
  expect(asAutoAt(100_000)).toBe(100_000)
  expect(asAutoAt(-5)).toBe(0)
  expect(asAutoAt('100k')).toBe(0)

  const now = at(9, 0)
  const wake = { session: 's1', at: at(12, 0), label: '5h', text: 'go on' }
  expect(asKeptWake(wake, now)).toEqual({ ...wake, isAuto: false })
  // one from before a wake kept its words
  expect(asKeptWake({ session: 's1', at: at(12, 0), label: '' }, now)?.text).toBe('')
  expect(asKeptWake({ ...wake, text: '   ' }, now)?.text).toBe('')
  expect(asKeptWake(null, now)).toBeNull()
  expect(asKeptWake('wake', now)).toBeNull()
  expect(asKeptWake({ ...wake, session: '' }, now)).toBeNull()
  expect(asKeptWake({ ...wake, session: 5 }, now)).toBeNull()
  expect(asKeptWake({ ...wake, at: '12:00' }, now)).toBeNull()
  expect(asKeptWake({ ...wake, at: Number.NaN }, now)).toBeNull()
  expect(asKeptWake({ ...wake, at: now + MAX_WAKE + MIN }, now)).toBeNull()
  expect(asKeptWake({ ...wake, label: 'monthly' }, now)).toBeNull()
  expect(asKeptWake({ ...wake, text: { run: 'this' } }, now)).toBeNull()
  expect(asKeptWake({ ...wake, text: 'x'.repeat(MAX_TEXT + 1) }, now)).toBeNull()

  // the poke itself, dressed or not; never a longer message that quotes it
  expect(isSent('poke, just say okay', 'poke, just say okay')).toBe(true)
  expect(isSent('<from plugin="cache-caffeine">poke, just say okay</from>', 'poke, just say okay')).toBe(true)
  expect(isSent(`what does "poke, just say okay" mean? ${'and more '.repeat(30)}`, 'poke, just say okay')).toBe(false)
  expect(isSent('anything', '')).toBe(false)

  // a 100k context on a 1h cache: one rewrite pays for about 38 pokes, 48 minutes apart
  const hours = paysOffFor(100_000, 'claude-opus-5-5', TTL_1H, 48 * MIN, null) / (60 * MIN)
  expect(hours).toBeGreaterThan(29)
  expect(hours).toBeLessThan(32)
  // before the first reply a typical context stands in
  expect(paysOffFor(0, 'claude-opus-5-5', TTL_1H, 48 * MIN, null)).toBe(
    paysOffFor(100_000, 'claude-opus-5-5', TTL_1H, 48 * MIN, null),
  )
})

test('bad settings in the store read as unset, and no poke goes out every tick', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H, every: 0, idle: 'never', message: 42, autoAt: 'lots', band: 'yes' })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(10 * MIN)
  expect(submitted).toEqual([])
  const status = (await run($, 'status')).text
  expect(status).toContain('poke 48m after the last request (auto)')
  expect(status).toContain('Off by itself after 8h 00m idle')
  expect(status).toContain('The poke says: poke, just say okay')
  await time.advance(38 * MIN + 5_000)
  expect(submitted).toEqual(['poke, just say okay'])
})

test('a wake too far ahead or with too many words is not booked', async ($, on) => {
  mock.clock(on, { now: at(9, 0) })
  mock.store(on)
  world(on, [])
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  expect((await run($, '99999999999h')).text).toContain('Too far ahead')
  expect((await run($, 'wake 200 hours')).text).toContain('Too far ahead')
  expect((await run($, `1 min ${'x'.repeat(MAX_TEXT + 1)}`)).text).toContain('Too long')
  expect((await run($, `wake prompt ${'x'.repeat(MAX_TEXT + 1)}`)).text).toContain('Too long')
  expect((await run($, `message ${'x'.repeat(MAX_TEXT + 1)}`)).text).toContain('Too long')
  expect((await run($, 'status')).text).toContain('Wake: none booked')
})

test('a wake says what it was booked to say, whatever the wake prompt is set to afterwards', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const kept = new Map<string, unknown>([['wakePrompt', 'run the tests']])
  sharedStore(on, kept)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, '20 min')
  await time.advance(1_000)
  expect(kept.get('wake:s1')).toMatchObject({ text: 'run the tests' })
  // another session, or this one, sets another
  kept.set('wakePrompt', 'something else entirely')
  expect((await run($, 'status')).text).toContain('told: run the tests.')
  await time.advance(21 * MIN)
  expect(submitted).toEqual([`${MARK} run the tests`])
})

test('a wake kept under the old shared key moves to its session; dead ones are cleared', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const kept = new Map<string, unknown>([
    ['wake', { session: 's1', at: at(12, 0), label: '5h' }],
    ['wake:gone', { session: 'gone', at: at(8, 0), label: '', text: 'too late' }],
    ['wake:junk', 'not a wake'],
    ['wake:open', { session: 'open', at: at(10, 0), label: '', text: 'theirs' }],
    ['wakePrompt', 'mine'],
  ])
  sharedStore(on, kept)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await time.advance(100)
  expect((await run($, 'status')).text).toContain('Wake: Claude continues at 12:00')
  expect([...kept.keys()].sort()).toEqual(['wake:open', 'wake:s1', 'wakePrompt'])
  // an old one for another session goes under that session's key
  kept.set('wake', { session: 'other', at: at(13, 0), label: '' })
  sessionId = 's2'
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await time.advance(100)
  expect(kept.has('wake')).toBe(false)
  expect(kept.get('wake:other')).toMatchObject({ session: 'other', at: at(13, 0) })
})

test('a wake is not sent into another session than the one it was booked in', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const kept = new Map<string, unknown>()
  sharedStore(on, kept)
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, '20 min check the build')
  await time.advance(1_000)
  sessionId = 's2'
  await time.advance(21 * MIN)
  expect(submitted).toEqual([])
  expect((await run($, 'status')).text).toContain('Wake: none booked')
  expect(kept.get('wake:s1')).toMatchObject({ text: 'check the build' })
})

test('a reset time already past books no wake, by itself or by hand', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { wakeAuto: true })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 6; i++) {
    await $.session.measure(FULL(at(8, 0)))
    await time.advance(6_000)
  }
  expect(submitted).toEqual([])
  await run($, 'wake')
  await time.advance(1_000)
  expect((await run($, 'status')).text).toContain('Wake: none booked')
  const ui = await $.ui.mount({ plugin: 'cache-caffeine', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(JSON.stringify(await ui.drawn())).not.toContain('wake Claude at')
  await ui.unmount()
})

test('wake auto books two wakes in a row, then waits for a turn of your own', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { wakeAuto: true })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await turn($, 't1', 'fix the tests')
  const wakes = () => submitted.filter((t) => t.startsWith(MARK)).length
  for (let i = 1; i <= 3; i++) {
    // the limit hits; the window resets ten minutes on
    const now = at(9, 0) + (i - 1) * 15 * MIN
    await $.session.measure(FULL(now + 10 * MIN))
    await time.advance(100)
    await time.advance(15 * MIN - 100)
    expect(wakes()).toBe(Math.min(i, 2))
    if (i <= 2) await turn($, `w${i}`, submitted.at(-1)!)
  }
  expect((await run($, 'status')).text).toContain('Wake auto stopped after 2 wakes')
  // a turn that is not yours (a background task reporting back) changes nothing
  await turn($, 'n1', '')
  await $.session.measure(FULL(at(10, 0)))
  await time.advance(100)
  expect((await run($, 'status')).text).toContain('Wake: none booked')
  // back at the keyboard: it books again
  await typed($, 'go on')
  await turn($, 't2', 'go on')
  await $.session.measure(FULL(at(10, 0)))
  await time.advance(100)
  expect((await run($, 'status')).text).toContain('Wake: Claude continues at')
})

test("a wake's turn does not put off the idle stop", async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'idle 40m')
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await run($, '30 min check the build')
  await time.advance(30 * MIN + 5_000)
  expect(submitted).toEqual([`${MARK} check the build`])
  await turn($, 'w1', submitted[0]!)
  expect((await run($, 'status')).text).toContain('caffeine on')
  await time.advance(10 * MIN)
  expect((await run($, 'status')).text).toContain('caffeine off')
})

test('a message of your own that reads like the poke is yours all the same', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H, message: 'continue' })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'idle 60m')
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(48 * MIN + 5_000)
  expect(submitted).toEqual(['continue'])
  // the poke is still waiting for its turn when you type
  await typed($, 'continue with the refactor')
  await turn($, 't2', 'continue with the refactor')
  await time.advance(20 * MIN)
  const status = (await run($, 'status')).text
  expect(status).toContain('caffeine on')
  expect(status).not.toContain('1 poke')
})

test('with no session id a wake still fires, and nothing is kept for a resume', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  const kept = new Map<string, unknown>()
  sharedStore(on, kept)
  const submitted: string[] = []
  world(on, submitted)
  sessionId = ''
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, '20 min check the build')
  await time.advance(1_000)
  expect([...kept.keys()].filter((k) => k.startsWith('wake'))).toEqual([])
  await time.advance(20 * MIN)
  expect(submitted).toEqual([`${MARK} check the build`])
})

test('a /clear as a wake goes out stops it; an idle stop under a minute is refused', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { wakeAuto: true })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  expect((await run($, 'idle 0.0001s')).text).toContain('1 minute or more')
  await $.session.measure(FULL(at(9, 10)))
  await time.advance(100)
  expect((await run($, 'status')).text).toContain('Wake: Claude continues at')
  // the conversation ends while the wake is on its way out
  whenAsked = async () => {
    await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
    sessionId = 's9'
  }
  await time.advance(15 * MIN)
  expect(submitted).toEqual([])
})

test('a message of your own that quotes the poke is not taken for the poke', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await run($, 'idle 60m')
  await run($, 'on')
  await turn($, 't1', 'fix the tests')
  await time.advance(48 * MIN + 5_000)
  expect(submitted.length).toBe(1)
  await turn($, 't2', `why does it say "poke, just say okay"? ${'tell me more '.repeat(20)}`)
  // it counted as a turn of your own: 20 minutes later caffeine is still on, with no poke counted
  await time.advance(20 * MIN)
  const status = (await run($, 'status')).text
  expect(status).toContain('caffeine on')
  expect(status).not.toContain('1 poke')
})

test('a wake too far off to be worth the pokes leaves the cache to go cold', async ($, on) => {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_1H })
  world(on, [])
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  await turn($, 't1', 'fix the tests')
  // a 1h cache pays for about 31 hours of pokes: a wake 2 hours off lights it
  await run($, '2 hours')
  await time.advance(1_000)
  expect((await run($, 'status')).text).toContain('caffeine on')
  await run($, 'wake off')
  await time.advance(1_000)
  expect((await run($, 'status')).text).toContain('caffeine off')
  // two days off does not, but the wake is booked all the same
  await run($, '48 hours')
  await time.advance(1_000)
  const status = (await run($, 'status')).text
  expect(status).toContain('caffeine off')
  expect(status).toContain('Wake: Claude continues at')
})

const reading = ($: Engine, tokens: number, limits: object[] = []) =>
  $.session.measure({ changed: ['context'], context: { tokens }, rateLimits: limits } as never)

const COLD = {
  input_tokens: 10,
  output_tokens: 3,
  cache_read_input_tokens: 1_000,
  cache_creation_input_tokens: 149_000,
  model: 'some-new-model',
}

// Auto past 100k tokens, and what the tests of when it holds back look at.
async function autoWorld($: Engine, on: On, settings: Record<string, unknown> = {}) {
  const time = mock.clock(on, { now: at(9, 0) })
  mock.store(on, { ttl: TTL_5M, autoAt: 100_000, ...settings })
  const submitted: string[] = []
  world(on, submitted)
  await $.session.start({ cwd: 'D:\\work', surface: 'terminal', isInteractive: true })
  const status = async () => (await run($, 'status')).text
  // your turn, then the poke it brings, which finds the cache cold
  const coldPoke = async (id: string) => {
    await turn($, id, 'hello')
    const before = submitted.length
    await time.advance(4 * MIN + 5_000)
    expect(submitted.length).toBe(before + 1)
    await turn($, `${id}-poke`, 'poke, just say okay', COLD, COLD)
    expect(await status()).toContain('caffeine off')
  }
  return { time, submitted, status, coldPoke }
}

test('auto leaves caffeine off after a cold poke, until you set auto again', async ($, on) => {
  const { time, submitted, status, coldPoke } = await autoWorld($, on)
  await run($, 'on')
  await coldPoke('t1')
  await reading($, 150_000)
  expect(await status()).toContain('caffeine off')
  await typed($, 'carry on')
  await turn($, 't2', 'carry on')
  await reading($, 160_000)
  expect(await status()).toContain('caffeine off')
  await time.advance(10 * MIN)
  expect(submitted.filter((t) => t === 'poke, just say okay').length).toBe(1)

  await run($, 'auto 100k')
  await reading($, 160_000)
  expect(await status()).toContain('caffeine on')
})

for (const way of ['on', '', 'warm 1h', 'until 18:00', 'forever yes', 'the band'])
  test(`turning caffeine on by hand (${way || 'alone'}) lets auto back in after a cold poke`, async ($, on) => {
    const { time, status, coldPoke } = await autoWorld($, on)
    await run($, 'on')
    await coldPoke('t1')
    if (way === 'the band') {
      const ui = await $.ui.mount({
        plugin: 'cache-caffeine',
        surface: 'terminal',
        component: 'AbovePrompt',
        props: PROPS,
      })
      await ui.press({ key: 'caffeine-toggle' })
      await ui.unmount()
    } else await run($, way)
    expect(await status()).toContain('caffeine on')
    // off with no word from you or a poke of caffeine's own
    await run($, 'poke')
    await time.advance(100)
    await turn($, 'p2', 'poke, just say okay', COLD, COLD)
    expect(await status()).toContain('caffeine off')
    await reading($, 150_000)
    expect(await status()).toContain('caffeine on')

    // the next cold poke holds it back again, and so does turning it off
    await coldPoke('t3')
    await reading($, 150_000)
    expect(await status()).toContain('caffeine off')
    await run($, 'on')
    await run($, 'off')
    await reading($, 150_000)
    expect(await status()).toContain('caffeine off')
  })

test('a poke you asked for that finds the cache cold does not hold auto back', async ($, on) => {
  const { time, status } = await autoWorld($, on)
  await turn($, 't1', 'hello')
  await run($, 'poke')
  await time.advance(100)
  await turn($, 'p1', 'poke, just say okay', COLD, COLD)
  expect(await status()).toContain('The last poke found the cache cold')
  await reading($, 150_000)
  expect(await status()).toContain('caffeine on')
})

for (const reason of ['clear', 'resume'])
  test(`a cold poke still running at a /${reason} does not hold auto back in the next conversation`, async ($, on) => {
    const { time, submitted, status } = await autoWorld($, on)
    await run($, 'on')
    await turn($, 't1', 'hello')
    await time.advance(4 * MIN + 5_000)
    expect(submitted.length).toBe(1)
    // the conversation ends between the poke's request and the end of its turn
    await $.turn.start({ text: 'poke, just say okay', turnId: 'p1' })
    for await (const _ of $.turn.step({
      turnId: 'p1',
      index: 0,
      model: 'claude-opus-5-5',
      messageCount: 3,
    } as never)) {
      // nothing streams
    }
    await $.session.end({ reason, sessionId: 's1' } as never)
    await $.turn.complete({ ...ENDED, turnId: 'p1', usage: COLD } as never)
    expect(await status()).toContain('caffeine off')
    await typed($, 'hello again')
    await turn($, 't2', 'hello again')
    await reading($, 150_000)
    expect(await status()).toContain('caffeine on')
  })

test('auto leaves caffeine off after the idle stop until your next prompt, whatever else runs', async ($, on) => {
  const { time, submitted, status } = await autoWorld($, on, { ttl: TTL_1H, idle: 60 * MIN, wakeAuto: true })
  await typed($, 'hello')
  await turn($, 't1', 'hello')
  await reading($, 150_000)
  expect(await status()).toContain('caffeine on')
  await time.advance(61 * MIN)
  expect(await status()).toContain('caffeine off')
  // a usage window moved: nobody is back yet
  await reading($, 150_000)
  expect(await status()).toContain('caffeine off')

  // the limit hits: wake auto turns caffeine on for the wait, and off with the wake
  const full = { kind: 'five_hour', percentUsed: 100, resetsAt: new Date(at(10, 10)).toISOString() }
  await reading($, 150_000, [full])
  await time.advance(100)
  expect(await status()).toContain('caffeine paused')
  await time.advance(12 * MIN)
  expect(submitted.at(-1)).toContain(MARK)
  await turn($, 'w1', submitted.at(-1)!)
  await reading($, 151_000)
  expect(await status()).toContain('caffeine off')
  // a background task reporting back is not you either
  await turn($, 'n1', '')
  await reading($, 151_000)
  expect(await status()).toContain('caffeine off')

  await typed($, 'I am back')
  await turn($, 't2', 'I am back')
  await reading($, 151_000)
  expect(await status()).toContain('caffeine on')
})

test("a wake's turn that takes the context past auto's line does not turn caffeine on with nobody there", async ($, on) => {
  const { time, submitted, status } = await autoWorld($, on, { ttl: TTL_1H, idle: 60 * MIN, wakeAuto: true })
  await typed($, 'hello')
  await turn($, 't1', 'hello')
  await reading($, 90_000)
  // the limit hits 50 minutes on, and wake auto turns caffeine on for the wait
  await time.advance(50 * MIN)
  const full = { kind: 'five_hour', percentUsed: 100, resetsAt: new Date(at(10, 10)).toISOString() }
  await reading($, 90_000, [full])
  await time.advance(100)
  expect(await status()).toContain('caffeine paused')
  await time.advance(22 * MIN)
  expect(submitted.at(-1)).toContain(MARK)
  await turn($, 'w1', submitted.at(-1)!)
  await reading($, 120_000)
  expect(await status()).toContain('caffeine off')
})

for (const way of ['warm 30m', 'until 9:30'])
  test(`once "${way}" runs out auto waits for your next prompt`, async ($, on) => {
    const { time, status } = await autoWorld($, on, { ttl: TTL_1H })
    await turn($, 't1', 'hello')
    await run($, way)
    await time.advance(31 * MIN)
    await reading($, 150_000)
    expect(await status()).toContain('caffeine off')
    await typed($, 'I am back')
    await turn($, 't2', 'I am back')
    await reading($, 151_000)
    expect(await status()).toContain('caffeine on')
  })

const begin = ($: Engine, id: string, text: string) => $.turn.start({ text, turnId: id })
const finish = ($: Engine, id: string) => $.turn.complete({ ...ENDED, turnId: id } as never)

test('"warm" running out in a turn of your own does not make auto wait', async ($, on) => {
  const { time, status } = await autoWorld($, on, { ttl: TTL_1H })
  await run($, 'warm 30m')
  await typed($, 'a long job')
  await begin($, 't1', 'a long job')
  await time.advance(31 * MIN)
  expect(await status()).toContain('caffeine off')
  await finish($, 't1')
  await reading($, 150_000)
  expect(await status()).toContain('caffeine on')
})

test('"warm" running out with a prompt of yours queued does not make auto wait', async ($, on) => {
  const { time, status } = await autoWorld($, on, { ttl: TTL_1H })
  await run($, 'warm 30m')
  // queued behind a background task's turn, and still queued when that turn ends
  await begin($, 'n1', 'a task finished')
  await typed($, 'and now this')
  await finish($, 'n1')
  await time.advance(31 * MIN)
  expect(await status()).toContain('caffeine off')
  await begin($, 't1', 'and now this')
  await finish($, 't1')
  await reading($, 150_000)
  expect(await status()).toContain('caffeine on')
})

test('"warm" running out in a turn that is not yours makes auto wait, also after a refused prompt', async ($, on) => {
  const { time, status } = await autoWorld($, on, { ttl: TTL_1H })
  await run($, 'warm 30m')
  drops = true
  await typed($, 'refused')
  await begin($, 'n1', 'a task finished')
  await time.advance(31 * MIN)
  await finish($, 'n1')
  await reading($, 150_000)
  expect(await status()).toContain('caffeine off')
})

test('auto turns on in a turn of your own longer than the idle stop, not in one that is not yours', async ($, on) => {
  const { time, status } = await autoWorld($, on, { ttl: TTL_1H, idle: 20 * MIN })
  await begin($, 'n1', 'a task finished')
  await time.advance(30 * MIN)
  await reading($, 150_000)
  expect(await status()).toContain('caffeine off')
  await finish($, 'n1')
  await typed($, 'a long job')
  await begin($, 't1', 'a long job')
  await time.advance(30 * MIN)
  await reading($, 150_000)
  expect(await status()).toContain('caffeine on')
})
