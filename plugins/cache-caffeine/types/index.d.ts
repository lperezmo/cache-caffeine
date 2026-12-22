// Session state a reload of the mod finds again: on or off, when it wears off
// (0 for never), the last main-thread request, the last non-poke turn (or the
// person turning caffeine or auto on), whether auto is to leave it off (the
// person turned it off, or one of caffeine's own pokes found the cache cold)
// until the person turns caffeine on or sets `/caffeine auto` again, whether
// auto waits for the person's next prompt (caffeine stopped when idle, or
// `warm` or `until` ran out with no turn of theirs running), whether this run has no idle stop
// (`/caffeine forever`, cleared when caffeine turns off), and whether a booked
// wake turned caffeine on, so it comes off with the wake, and how many wakes
// `wake auto` has fired in a row with no turn of the person's own.
export type Brew = {
  isOn: boolean
  until: number
  lastAt: number
  activeAt: number
  isAutoDeclined: boolean
  isAutoWaiting: boolean
  isForever: boolean
  isWakeLit: boolean
  autoWakes: number
}

declare module 'claude-code' {
  interface PluginState {
    'cache-caffeine': { brew: Brew }
  }
}
