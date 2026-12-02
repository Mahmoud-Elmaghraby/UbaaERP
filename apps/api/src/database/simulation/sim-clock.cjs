/* eslint-disable */
/**
 * Simulation clock (preload, simulation API only — never in production). Loaded with
 *   NODE_OPTIONS="--require <this file>"  and  SIM_CLOCK_FILE=<json file>
 * it moves the process's clock to the simulated business day the generator writes into that file:
 *   { "fakeAt": <ms of the simulated moment>, "realAt": <ms of the real moment it was written> }
 * so "today" inside the API (documents without a date field: van loads, settlements, trips…) is the simulated day.
 * Time keeps flowing from that moment. Without SIM_CLOCK_FILE nothing changes.
 * Postgres' own CURRENT_DATE / now() are not affected (used for lot expiry checks and created_at only).
 */
const fs = require('fs');

const FILE = process.env.SIM_CLOCK_FILE;
if (FILE) {
  const RealDate = Date;
  let offset = 0;
  let lastRead = 0;
  const refresh = () => {
    const t = RealDate.now();
    if (t - lastRead < 200) return;
    lastRead = t;
    try {
      const { fakeAt, realAt } = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (typeof fakeAt === 'number' && typeof realAt === 'number') offset = fakeAt - realAt;
    } catch {
      // No file yet / mid-write: keep the last offset.
    }
  };
  const now = () => {
    refresh();
    return RealDate.now() + offset;
  };
  class SimDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(now());
      else super(...args);
    }
    static now() {
      return now();
    }
  }
  SimDate.parse = RealDate.parse;
  SimDate.UTC = RealDate.UTC;
  globalThis.Date = SimDate;
  console.log(`[sim-clock] simulated clock from ${FILE}`);
}
