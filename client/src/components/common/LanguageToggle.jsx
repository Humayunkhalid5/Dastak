import { useTranslation } from 'react-i18next';
import { setLanguage } from '../../i18n';

/** Switches the interface between English and Urdu (right to left). */
export default function LanguageToggle() {
  const { t, i18n } = useTranslation();
  const urdu = i18n.language === 'ur';
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      lang={urdu ? 'en' : 'ur'}
      translate="no"
      title={t('language.switch')}
      aria-label={urdu ? t('language.toEnglish') : t('language.toUrdu')}
      onClick={() => setLanguage(urdu ? 'en' : 'ur')}
    >
      {urdu ? 'English' : 'اردو'}
    </button>
  );
}
