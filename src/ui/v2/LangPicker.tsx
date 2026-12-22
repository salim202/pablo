import { LANGS, setLang, t, useLang, type Lang } from './i18n';

/** Language chooser. Each language is written in its own language, so it can be found even when the page is in one you can not read. */
export function LangPicker({ className = 'langpick' }: { className?: string }) {
  const lang = useLang();
  return (
    <label className={className}>
      <span className="sr">{t('lang.label')}</span>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.6 2.6 3.9 5.6 3.9 9s-1.3 6.4-3.9 9c-2.6-2.6-3.9-5.6-3.9-9S9.4 5.6 12 3Z" />
      </svg>
      <select id="lang-select" value={lang} aria-label={t('lang.label')} onChange={(e) => setLang(e.target.value as Lang)}>
        {LANGS.map((l) => (
          <option key={l.id} value={l.id}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
}
