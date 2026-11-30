import type { Store } from '../../persistence/loading-store/store'

type BotTurnSlot = (label: string) => Promise<() => void>

const slots = new WeakMap<Store, BotTurnSlot>()

/** Host capacity for the automations this store schedules: resolves once a bot-turn slot frees. */
export function setAutomationBotTurnSlot(store: Store, slot: BotTurnSlot): void {
  slots.set(store, slot)
}

export function automationBotTurnSlot(store: Store): BotTurnSlot | undefined {
  return slots.get(store)
}
