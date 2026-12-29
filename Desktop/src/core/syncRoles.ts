// Port of SyncRoles.swift.

/** What a side understands beyond protocol v2 (`SyncHello.features`, `SyncWelcome.features`). */
export const SyncFeature = {
  /** `SyncState.controllerID`: with several iPhones linked, one marks the exits and the others only watch. */
  roles: 'roles',
  /** The host understands the message `leaving`. */
  leaving: 'leaving',
} as const

export interface LinkedPhone {
  id: string
  /** Its build knows `SyncFeature.roles`; an older one can't be told to only watch. */
  knowsRoles: boolean
}

/**
 * Which of the iPhones linked to this computer runs the training: the main one marks the exits, the others only watch.
 * The main one is the earliest linked, or the one chosen here («Сделать основным»). It stays the main one while its link
 * is down: the others keep watching, and it runs the training again once it is back. The role is free again when that
 * iPhone left by itself («Отключиться»), was forgotten, or, with no training running, stayed away for `idleHold`.
 */
export class SyncRoles {
  /** How long an iPhone that dropped off keeps the role with no training running, ms; a running training has no limit. */
  static readonly idleHold = 600_000

  /** The iPhone that runs the training, linked or not; null until one links. */
  mainID: string | null = null
  /** What the iPhones are told (`SyncState.controllerID`): null while every one of them may run the training. */
  controllerID: string | null = null
  private awaySince: number | null = null
  private mainKnowsRoles = false

  /** The main iPhone's link is down and the others wait for it. */
  get isMainAway(): boolean {
    return this.controllerID !== null && this.awaySince !== null
  }

  /** After every change of the links and before every state sent. `linked`: earliest first. */
  update(linked: readonly LinkedPhone[], trainingRuns: boolean, now: number = Date.now()): void {
    const main = linked.find((phone) => phone.id === this.mainID)
    if (main) {
      this.awaySince = null
      this.mainKnowsRoles = main.knowsRoles
    } else if (this.mainID !== null) {
      this.awaySince ??= now
      // An older build never shared the training by roles: nothing to keep for it.
      if (!this.mainKnowsRoles || (!trainingRuns && now - this.awaySince >= SyncRoles.idleHold)) this.release()
    }
    if (this.mainID === null && linked.length > 0) {
      this.mainID = linked[0].id
      this.mainKnowsRoles = linked[0].knowsRoles
    }
    const others = linked.some((phone) => phone.id !== this.mainID)
    this.controllerID = others && this.mainKnowsRoles && linked.every((phone) => phone.knowsRoles) ? this.mainID : null
  }

  /** «Сделать основным»; `update` follows. */
  choose(id: string): void {
    this.mainID = id
    this.awaySince = null
  }

  /** That iPhone left by itself («Отключиться») or was forgotten: the role is free. `update` follows. */
  leave(id: string): void {
    if (this.mainID === id) this.release()
  }

  private release(): void {
    this.mainID = null
    this.awaySince = null
    this.mainKnowsRoles = false
  }
}
