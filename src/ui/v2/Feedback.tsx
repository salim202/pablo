import { useState } from 'react';
import { isApp, serverUrl } from './config';
import { t, tErr, useLang } from './i18n';

export const FEEDBACK_MAX = 1000;
const KINDS = [
  { id: 'bug', label: 'fb.kind.bug' },
  { id: 'idea', label: 'fb.kind.idea' },
  { id: 'other', label: 'fb.kind.other' },
] as const;

/** Device and game details that help to reproduce a bug. No account data, nothing the player did not already see. */
function context(room?: string): string {
  const bits = [isApp() ? 'Android app' : 'browser', `${window.innerWidth}x${window.innerHeight}`];
  if (room) bits.push(`room ${room}`);
  const ua = navigator.userAgent.match(/(Android [\d.]+|iPhone OS [\d_]+|iPad|Windows NT [\d.]+|Mac OS X [\d_]+|Linux|CrOS)/);
  if (ua) bits.push(ua[1].replace(/_/g, '.'));
  const br = navigator.userAgent.match(/(Firefox|Edg|OPR|Chrome|Safari)\/[\d.]+/);
  if (br) bits.push(br[0]);
  return `${bits.join(', ')}, beta`;
}

export function FeedbackDialog({ room, name, onClose }: { room?: string; name?: string; onClose: () => void }) {
  useLang();
  const [kind, setKind] = useState<(typeof KINDS)[number]['id']>('bug');
  const [message, setMessage] = useState('');
  const [contact, setContact] = useState(name ?? '');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');

  const send = async () => {
    setState('sending');
    setError('');
    try {
      const r = await fetch(`${serverUrl() ?? ''}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, message, contact, context: context(room) }),
      });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (r.ok && j?.ok) setState('sent');
      else {
        setError(j?.error ? tErr(j.error) : t('fb.errSend'));
        setState('idle');
      }
    } catch {
      setError(t('fb.errReach'));
      setState('idle');
    }
  };

  return (
    <div className="veil" role="dialog" aria-modal="true" aria-label={t('fb.title')}>
      <div className="result confirm feedback">
        {state === 'sent' ? (
          <>
            <h2 className="why">{t('fb.thanks')}</h2>
            <p className="hint">{t('fb.sent')}</p>
            <div className="controls">
              <button type="button" className="btn primary" onClick={onClose}>
                {t('common.close')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 className="why">{t('fb.title')}</h2>
            <div className="chips" role="radiogroup" aria-label={t('fb.kindAria')}>
              {KINDS.map((k) => (
                <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} className={`chip choice${kind === k.id ? ' on' : ''}`} onClick={() => setKind(k.id)}>
                  {t(k.label)}
                </button>
              ))}
            </div>
            <label className="field">
              <span>{t('fb.what')}</span>
              <textarea id="feedback-text" rows={5} maxLength={FEEDBACK_MAX} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t('fb.placeholder')} />
              <small className="muted">{message.length}/{FEEDBACK_MAX}</small>
            </label>
            <label className="field">
              <span>{t('fb.contact')}</span>
              <input id="feedback-contact" type="text" maxLength={80} value={contact} onChange={(e) => setContact(e.target.value)} />
            </label>
            <p className="hint small">{t('fb.hint')}</p>
            {error && (
              <p className="coach-oops" role="alert">
                {error}
              </p>
            )}
            <div className="controls">
              <button type="button" className="btn primary" disabled={state === 'sending' || message.trim().length < 3} onClick={send}>
                {state === 'sending' ? t('fb.sending') : t('fb.send')}
              </button>
              <button type="button" className="btn ghost" onClick={onClose}>
                {t('common.cancel')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** A text button that opens the feedback dialog. */
export function FeedbackButton({ room, name, className = 'btn ghost' }: { room?: string; name?: string; className?: string }) {
  useLang();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {t('fb.btn')}
      </button>
      {open && <FeedbackDialog room={room} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}
