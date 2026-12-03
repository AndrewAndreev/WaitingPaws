import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { PartsRecoveryNotice } from '@shared/api'
import { ui, useStore, type Route } from '../store'
import { HistoryFilledIcon, HistoryIcon, SettingsFilledIcon, SettingsIcon, TimerFilledIcon, TimerIcon } from '../ui/icons'
import { Popover, PopoverAnchor, PopoverContent, ProgressRing, Tooltip } from '../ui/kit'
import { recoveryHelp, useRecoveries } from '../history/recovery'
import { dismissPartsRecovery, PartsRecoveryNote } from './PartsRecoveryNote'

/// Left navigation rail (Teams / Discord / VS Code): the Mac app's separate windows — training, history,
/// settings — are pages of one window here.
export function NavRail() {
  const route = useStore((store) => store.route)
  const recording = useStore((store) => store.app?.recording.since !== null || store.app?.recording.resuming)
  const sessionRunning = useStore((store) => store.app?.session !== null)
  // A crash's parts going back into their video: a ring fills up in the icon's place, and the outcome is told once by
  // the button the video is behind (lab Design/parts-recovery-lab, B).
  const [recovery] = useRecoveries().values()
  const notice = useStore((store) => store.app?.partsRecovery ?? null)
  const ring = recovery ? <ProgressRing fraction={recovery.fraction} size={18} label={recoveryHelp(recovery)} /> : null
  return (
    <nav className="rail" aria-label={t('Navigation')}>
      <RailItem route="training" current={route} label={t('Training')} shortcut="Ctrl+1" icon={<TimerIcon />} activeIcon={<TimerFilledIcon />} badge={route !== 'training' && (recording || sessionRunning)} />
      <RailItem
        route="history"
        current={route}
        label={t('History')}
        shortcut="Ctrl+H"
        icon={ring ?? <HistoryIcon />}
        activeIcon={ring ?? <HistoryFilledIcon />}
        help={recovery ? recoveryHelp(recovery) : undefined}
        note={notice}
      />
      <div className="rail__spacer" />
      <RailItem route="settings" current={route} label={t('Settings')} shortcut="Ctrl+," icon={<SettingsIcon />} activeIcon={<SettingsFilledIcon />} />
    </nav>
  )
}

function RailItem({
  route,
  current,
  label,
  shortcut,
  icon,
  activeIcon,
  badge,
  help,
  note,
}: {
  route: Route
  current: Route
  label: string
  shortcut: string
  icon: ReactNode
  activeIcon: ReactNode
  badge?: boolean
  /// The tooltip instead of «История (Ctrl+H)».
  help?: string
  /// What the recovery of a crash's parts came to, by this button.
  note?: PartsRecoveryNotice | null
}) {
  const active = route === current
  const button = (
    <button className="rail__item" aria-current={active ? 'page' : undefined} onClick={() => ui.set({ route })}>
      {active ? activeIcon : icon}
      <span>{label}</span>
      {badge && <span className="rail__badge" aria-label={t('A training or a recording is running')} />}
    </button>
  )
  if (note === undefined) {
    return (
      <Tooltip content={help ?? `${label} (${shortcut})`} side="right">
        {button}
      </Tooltip>
    )
  }
  return (
    // Opened by the app, not by a click: a click elsewhere (this button too) or Esc closes it.
    <Popover open={note !== null} onOpenChange={(open) => !open && note && dismissPartsRecovery(note.id)}>
      <Tooltip content={note ? null : help ?? `${label} (${shortcut})`} side="right">
        <PopoverAnchor asChild>{button}</PopoverAnchor>
      </Tooltip>
      {note && (
        <PopoverContent side="right" align="start" width={360} takesFocus={false} label={t('History')}>
          <PartsRecoveryNote notice={note} />
        </PopoverContent>
      )}
    </Popover>
  )
}
