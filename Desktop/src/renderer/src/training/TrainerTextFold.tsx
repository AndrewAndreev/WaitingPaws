import { useSyncExternalStore } from 'react'
import { t } from '@shared/i18n'
import { ChevronDownIcon, SourceTextIcon } from '../ui/icons'

/// «Текст тренера ⌃» over the trainer's text, before the start and during the training: a quiet header that folds it;
/// the choice is kept, the same for both.
const KEY = 'wp.trainerTextOpen'
const listeners = new Set<() => void>()

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0'
  } catch {
    return true
  }
}

export function useTrainerTextOpen(): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, read)
  return [
    open,
    (next) => {
      try {
        localStorage.setItem(KEY, next ? '1' : '0')
      } catch {
        // Remembering the fold is a nicety.
      }
      listeners.forEach((listener) => listener())
    },
  ]
}

export function TrainerTextFold({ open, onChange }: { open: boolean; onChange: (open: boolean) => void }) {
  return (
    <button type="button" className={'trainer-fold' + (open ? ' is-open' : '')} aria-expanded={open} onClick={() => onChange(!open)}>
      <SourceTextIcon />
      {t('Trainer’s Text')}
      <ChevronDownIcon className="trainer-fold__chevron" />
    </button>
  )
}
