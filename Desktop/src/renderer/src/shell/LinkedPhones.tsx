import { t } from '@shared/i18n'
import { call, useStore } from '../store'
import { PhoneIcon } from '../ui/icons'
import { Button, Popover, PopoverContent, PopoverTrigger, Tooltip } from '../ui/kit'

/// The linked iPhones in the title bar and, from there, who runs the training (the Mac's `MacLinkedPhones`): the ones
/// that only watch carry «Только просмотр» and can be made the main one.
export function LinkedPhonesButton() {
  const sync = useStore((store) => store.app)!.sync
  if (!sync.linked.length) return null
  const names = sync.linked.map((device) => device.name).join(', ')
  return (
    <Popover>
      <Tooltip content={sync.linked.length === 1 ? t('An iPhone sees the camera and is running this training') : t('Seeing the camera and running the training: %@', names)}>
        <PopoverTrigger asChild>
          <button className="tb-btn tb-btn--link">
            <PhoneIcon />
            <span className="ellipsis">{names}</span>
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent width={340} label={t('iPhones in This Training')}>
        <div className="linked">
          <div className="h3">{t('iPhones in This Training')}</div>
          {sync.linked.map((device) => (
            <div key={device.id} className="linked__row">
              <PhoneIcon />
              <div className="grow">
                <div className="ellipsis">{device.name}</div>
                <div className="linked__model ellipsis">{[device.model !== device.name && device.model, device.viewOnly && t('View-only')].filter(Boolean).join(' · ')}</div>
              </div>
              {device.viewOnly && (
                <Button size="sm" onClick={() => void call('sync.makeMain', device.id)}>
                  {t('Make Main')}
                </Button>
              )}
            </div>
          ))}
          {sync.awayMain && <p className="linked__away">{t('%@ is the main iPhone and is offline. It marks the exits again once it is back.', sync.awayMain)}</p>}
          <p className="linked__note">
            {sync.linked.some((device) => device.viewOnly)
              ? t('One iPhone marks the exits; the others see the camera and the timer. A new iPhone joins view-only.')
              : sync.linked.length > 1
                ? t('Every iPhone here can mark the exits (one of them is from an older Waiting Paws).')
                : t('A new iPhone joins view-only.')}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  )
}
