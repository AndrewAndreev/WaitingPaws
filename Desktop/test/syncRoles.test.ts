// Port of SyncRolesTests.swift.
import { describe, expect, it } from 'vitest'
import { SyncRoles } from '@core/syncRoles'

const anna = { id: 'anna', knowsRoles: true }
const mark = { id: 'mark', knowsRoles: true }
const old = { id: 'old', knowsRoles: false }
const start = 1_800_000_000_000

describe('SyncRoles', () => {
  it('keeps the role through a drop, however long, while a training runs', () => {
    const roles = new SyncRoles()
    roles.update([anna], true, start)
    expect(roles.controllerID).toBeNull()
    roles.update([anna, mark], true, start)
    expect(roles.controllerID).toBe('anna')
    roles.update([mark], true, start + 5000)
    roles.update([mark], true, start + 7_200_000)
    expect([roles.controllerID, roles.isMainAway]).toEqual(['anna', true])
    roles.update([mark, anna], true, start + 7_201_000)
    expect([roles.controllerID, roles.isMainAway]).toEqual(['anna', false])
  })

  it('keeps the second iPhone watching when it is back first', () => {
    const roles = new SyncRoles()
    roles.update([anna, mark], true, start)
    roles.update([], true, start + 1000)
    roles.update([mark], true, start + 3000)
    expect(roles.controllerID).toBe('anna')
  })

  it('takes a choice made here while the main one is away', () => {
    const roles = new SyncRoles()
    roles.update([anna, mark], true, start)
    roles.update([mark], true, start + 5000)
    roles.choose('mark')
    roles.update([mark], true, start + 6000)
    expect(roles.controllerID).toBeNull()
    roles.update([mark, anna], true, start + 20_000)
    expect(roles.controllerID).toBe('mark')
  })

  it('frees the role when its iPhone leaves, and after a while without a training', () => {
    const roles = new SyncRoles()
    roles.update([anna, mark], true, start)
    roles.leave('mark')
    roles.update([anna, mark], true, start)
    expect(roles.controllerID).toBe('anna')
    roles.leave('anna')
    roles.update([mark], true, start + 1000)
    expect([roles.controllerID, roles.mainID]).toEqual([null, 'mark'])

    const idle = new SyncRoles()
    idle.update([anna, mark], false, start)
    idle.update([mark], false, start + 1000)
    idle.update([mark], false, start + SyncRoles.idleHold - 1000)
    expect(idle.controllerID).toBe('anna')
    idle.update([mark], false, start + 1000 + SyncRoles.idleHold)
    expect([idle.controllerID, idle.mainID]).toEqual([null, 'mark'])
  })

  it('names nobody while an older iPhone is linked', () => {
    const roles = new SyncRoles()
    roles.update([old, mark], true, start)
    expect(roles.controllerID).toBeNull()
    roles.update([mark], true, start + 1000)
    expect([roles.controllerID, roles.mainID]).toEqual([null, 'mark'])
  })
})
