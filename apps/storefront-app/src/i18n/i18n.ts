import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { ar } from './locales/ar';

void i18n.use(initReactI18next).init({
  lng: 'ar',
  fallbackLng: 'ar',
  resources: { ar: { translation: ar } },
  interpolation: { escapeValue: false },
});

/** The translation key for an error code, falling back to a generic message for codes without one. */
export function errorKey(code: string): string {
  return i18n.exists(`errors.${code}`) ? `errors.${code}` : 'errors.generic';
}

export default i18n;
