/**
 * Browser error monitoring (go-live gate item 7), the web side of apps/api's shared/monitoring/error-monitoring.ts.
 * Off unless the build sets VITE_SENTRY_DSN (the desktop build never does: it runs offline); then @sentry/react is
 * loaded on its own, after start-up, so a build without a DSN carries none of it. Nothing personal is sent: no
 * user details, cookies, headers, query strings or bodies, and no session replay or tracing.
 */
type Reporter = (error: unknown) => void;

let reporter: Reporter | null = null;

export function startErrorMonitoring(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  void import('@sentry/react').then((Sentry) => {
    Sentry.init({
      dsn,
      environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE,
      tracesSampleRate: 0,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
      beforeSend(event) {
        delete event.user;
        if (event.request) {
          delete event.request.cookies;
          delete event.request.headers;
          delete event.request.query_string;
          delete event.request.data;
          // A share link's token or a reset link's code stays out of the URL that is sent.
          if (event.request.url) event.request.url = event.request.url.split('?')[0].split('#')[0];
        }
        return event;
      },
    });
    reporter = (error) => Sentry.captureException(error);
  });
}

/** A crash react-router caught (it never reaches window.onerror): sent when monitoring is on. */
export function reportClientError(error: unknown): void {
  reporter?.(error);
}
