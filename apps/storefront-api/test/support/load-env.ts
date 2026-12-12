// Same .env as `pnpm start:dev`; in CI the variables come from the workflow env instead.
import 'dotenv/config';

// The notifications worker stays off in tests: they call NotificationDispatchService themselves, and a timer would race.
process.env.STOREFRONT_NOTIFY_INTERVAL_SECONDS ??= '0';
