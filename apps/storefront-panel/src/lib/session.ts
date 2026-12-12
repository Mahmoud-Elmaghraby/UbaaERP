import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface PanelSession {
  /** The client's storefront code (sf_tenants.slug), sent as x-storefront-tenant. */
  store: string | null;
  token: string | null;
  staffName: string | null;
  signIn: (store: string, token: string, staffName: string) => void;
  signOut: () => void;
}

/** The staff session. The token is short-lived (8 h); a 401 signs out. */
export const useSession = create<PanelSession>()(
  persist(
    (set) => ({
      store: null,
      token: null,
      staffName: null,
      signIn: (store, token, staffName) => set({ store, token, staffName }),
      signOut: () => set((s) => ({ store: s.store, token: null, staffName: null })),
    }),
    { name: 'storefront-panel-session' },
  ),
);
