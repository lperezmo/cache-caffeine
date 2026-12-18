// Session state a reload of the mod finds again: on or off, when it wears off
// (0 for never), the last main-thread request, the last non-poke turn, whether
// the person turned off what auto turned on, whether this run has no idle stop
// (`/caffeine forever`, cleared when caffeine turns off), and whether a booked
// wake turned caffeine on, so it comes off with the wake, and how many wakes
// `wake auto` has fired in a row with no turn of the person's own.
export type Brew = {
  isOn: boolean
  until: number
  lastAt: number
  activeAt: number
  isAutoDeclined: boolean
  isForever: boolean
  isWakeLit: boolean
  autoWakes: number
}

declare module 'claude-code' {
  interface PluginState {
    'cache-caffeine': { brew: Brew }
  }
}
