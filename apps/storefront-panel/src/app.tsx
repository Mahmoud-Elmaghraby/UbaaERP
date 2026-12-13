import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, Navigate, NavLink, Outlet, RouterProvider } from 'react-router';
import { Boxes, LogOut, PlugZap, ShoppingBag, Store, Users } from 'lucide-react';
import { Button, DirectionProvider, Toaster, cn } from '@erp-platform/ui';
import { useSession } from './lib/session';
import { LoginPage } from './pages/login-page';
import { OrdersPage } from './pages/orders-page';
import { CustomersPage } from './pages/customers-page';
import { CatalogPage } from './pages/catalog-page';
import { SettingsPage } from './pages/settings-page';
import { ShopProfilePage } from './pages/shop-profile-page';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

const NAV = [
  { to: '/orders', key: 'orders', icon: ShoppingBag },
  { to: '/customers', key: 'customers', icon: Users },
  { to: '/catalog', key: 'catalog', icon: Boxes },
  { to: '/shop', key: 'shop', icon: Store },
  { to: '/settings', key: 'settings', icon: PlugZap },
] as const;

/**
 * The client's staff panel (storefront plan §6). Every staff account can do everything here: there is one staff
 * role in phase 1, so there is no permission matrix (and no <Can>) yet; the API checks the staff token on every route.
 */
function Shell() {
  const { t } = useTranslation();
  const { token, staffName, store, signOut } = useSession();
  if (!token) return <Navigate to="/login" replace />;
  return (
    <div className="flex min-h-screen bg-background">
      <aside className="flex w-56 shrink-0 flex-col bg-sidebar text-sidebar-foreground">
        <div className="px-5 py-5">
          <div className="text-lg font-bold">{t('app.name')}</div>
          <div className="text-xs text-sidebar-mutedForeground">{t('app.title')}</div>
          <div dir="ltr" className="mt-1 text-end text-xs text-sidebar-mutedForeground">
            {store}
          </div>
        </div>
        <nav className="flex flex-1 flex-col gap-1 px-3">
          {NAV.map(({ to, key, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn('flex items-center gap-2 rounded-md px-3 py-2 text-sm', isActive ? 'bg-sidebar-accent text-sidebar-accentForeground' : 'hover:bg-sidebar-accent/60')
              }
            >
              <Icon className="size-4" />
              {t(`nav.${key}`)}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-sidebar-border p-3 text-sm">
          <div className="mb-2 truncate px-2">{staffName}</div>
          <Button variant="ghost" size="sm" className="w-full justify-start text-sidebar-foreground" onClick={signOut}>
            <LogOut className="size-4" />
            {t('app.logout')}
          </Button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-6">
        <Outlet />
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  {
    element: <Shell />,
    children: [
      { index: true, element: <Navigate to="/orders" replace /> },
      { path: '/orders', element: <OrdersPage /> },
      { path: '/customers', element: <CustomersPage /> },
      { path: '/catalog', element: <CatalogPage /> },
      { path: '/shop', element: <ShopProfilePage /> },
      { path: '/settings', element: <SettingsPage /> },
      { path: '*', element: <Navigate to="/orders" replace /> },
    ],
  },
]);

export function App() {
  return (
    <DirectionProvider dir="rtl">
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <Toaster />
      </QueryClientProvider>
    </DirectionProvider>
  );
}
