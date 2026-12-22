import { t } from './i18n';
import { setMuted, sfx, useMuted } from './sound';

/** Speaker button: sound on or off. */
export function SoundToggle() {
  const muted = useMuted();
  return (
    <button
      type="button"
      className="btn ghost soundbtn"
      aria-label={muted ? t('snd.offAria') : t('snd.onAria')}
      aria-pressed={!muted}
      title={muted ? t('snd.offTitle') : t('snd.onTitle')}
      onClick={() => {
        setMuted(!muted);
        if (muted) setTimeout(() => sfx('turn'), 30);
      }}
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 9.5v5h3.6L13 19V5L7.6 9.5H4Z" fill="currentColor" stroke="none" />
        {muted ? <path d="M16.5 9.5l5 5m0-5l-5 5" /> : <path d="M16.5 9a4.2 4.2 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11" />}
      </svg>
    </button>
  );
}
