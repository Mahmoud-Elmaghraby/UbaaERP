/**
 * The customer's own account basics (review batch 2, owner 2026-12-13): checks for the profile, password, reset and
 * delete forms, and the links that reach the shop. Pure: no React, no network — the screens call these.
 */
import { sfPasswordSchema, sfPhoneSchema } from '@erp-platform/contracts';

/** An i18n key for the first problem, or null when the form can be sent. */
export type FormProblem = string | null;

export function profileProblem(name: string, shopName: string): FormProblem {
  if (name.trim().length < 2) return 'auth.nameRequired';
  if (shopName.trim().length < 2) return 'auth.shopRequired';
  return null;
}

export function newPasswordProblem(password: string, confirm: string): FormProblem {
  if (!sfPasswordSchema.safeParse(password).success) return 'auth.passwordTooShort';
  if (password !== confirm) return 'auth.passwordsDiffer';
  return null;
}

export function changePasswordProblem(current: string, next: string, confirm: string): FormProblem {
  if (!current) return 'profile.currentRequired';
  if (current === next) return 'profile.samePassword';
  return newPasswordProblem(next, confirm);
}

export function resetProblem(phone: string, code: string, password: string, confirm: string): FormProblem {
  if (!sfPhoneSchema.safeParse(phone).success) return 'auth.invalidPhone';
  if (code.trim().length < 6) return 'auth.codeTooShort';
  return newPasswordProblem(password, confirm);
}

/** A number for the phone's dialler: digits and a leading + only. */
export function telUrl(phone: string): string {
  const trimmed = phone.trim();
  return `tel:${trimmed.startsWith('+') ? '+' : ''}${trimmed.replace(/\D/g, '')}`;
}

/** WhatsApp's own link, which opens the app (or the web page) on the chat: international form, no + or zeros. */
export function whatsappUrl(phone: string): string | null {
  const parsed = sfPhoneSchema.safeParse(phone);
  if (!parsed.success) return null;
  return `https://wa.me/2${parsed.data}`;
}

/** "1.2.0" or "1.2.0 (14)" when the store build number is known. */
export function versionLabel(version: string | null | undefined, build?: string | number | null): string {
  if (!version) return '—';
  return build ? `${version} (${build})` : version;
}
