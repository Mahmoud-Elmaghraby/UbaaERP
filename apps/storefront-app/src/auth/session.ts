import { sfLoginSchema, sfAcceptInviteSchema, sfDeleteAccountSchema, sfResetPasswordSchema, sfSessionSchema } from '@erp-platform/contracts';
import { create } from 'zustand';
import { z } from 'zod';
import { api, onSessionExpired, tokenStore } from '../api/api';
import { ApiError } from '../api/api-error';
import { useCart } from '../cart/cart-store';
import { getDeviceId } from './secure-token-store';

export type SessionStatus = 'loading' | 'signed_out' | 'signed_in';

export const useSession = create<{ status: SessionStatus }>(() => ({ status: 'loading' }));

const setStatus = (status: SessionStatus) => useSession.setState({ status });

onSessionExpired(() => setStatus('signed_out'));

/** `/app/v1/me` (app-auth.controller); not in the shared contracts. */
export const meSchema = z.object({
  id: z.guid(),
  phone: z.string(),
  name: z.string(),
  shopName: z.string().nullable(),
  status: z.string(),
});

/** On launch: a stored session counts as signed in; the first request refreshes it or sends the user to sign-in. */
export async function bootstrapSession(): Promise<void> {
  setStatus((await tokenStore.load()) ? 'signed_in' : 'signed_out');
}

export async function login(phone: string, password: string): Promise<void> {
  const body = sfLoginSchema.parse({ phone, password, deviceId: await getDeviceId() });
  const session = await api.post('/app/v1/auth/login', { auth: false, body, schema: sfSessionSchema });
  await api.startSession(session);
  setStatus('signed_in');
}

export async function acceptInvite(phone: string, inviteCode: string, password: string): Promise<void> {
  const body = sfAcceptInviteSchema.parse({ phone, inviteCode, password, deviceId: await getDeviceId() });
  const session = await api.post('/app/v1/auth/accept-invite', { auth: false, body, schema: sfSessionSchema });
  await api.startSession(session);
  setStatus('signed_in');
}

/** Forgot password: the one-time code the shop issued sets a new password and signs in (other phones are signed out). */
export async function resetPassword(phone: string, resetCode: string, password: string): Promise<void> {
  const body = sfResetPasswordSchema.parse({ phone, resetCode, password, deviceId: await getDeviceId() });
  const session = await api.post('/app/v1/auth/reset-password', { auth: false, body, schema: sfSessionSchema });
  await api.startSession(session);
  setStatus('signed_in');
}

/** Deletes the account on the server (password again), then forgets it on this phone, the cart included. */
export async function deleteAccount(password: string): Promise<void> {
  await api.post('/app/v1/me/delete', { body: sfDeleteAccountSchema.parse({ password }) });
  await api.endSession();
  useCart.getState().clear();
  setStatus('signed_out');
}

export async function logout(): Promise<void> {
  try {
    await api.post('/app/v1/me/logout');
  } catch (err) {
    // Signing out locally must work offline too; the server session then expires on its own.
    if (!(err instanceof ApiError)) throw err;
  }
  await api.endSession();
  useCart.getState().clear();
  setStatus('signed_out');
}
