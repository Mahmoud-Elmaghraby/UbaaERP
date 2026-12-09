# Ubaa ERP: project handover

**As of 2026-12-01, repo HEAD `a55bd09` + uncommitted light fleet part 3 (rent, cost per vehicle, trips), last tenant migration `0163_fleet_trips`.**

Read this folder first in any new Claude account or session, or when a new developer joins. It replaces the Claude Project "ERPplatform" on the old account. That project's docs do not move to a new account, so everything that matters from them is written down here. The repo alone is enough to continue the work.

## Reading order
| # | File | What it covers |
|---|---|---|
| 1 | this README | Current state, the next step, where things are |
| 2 | [`/CLAUDE.md`](../../CLAUDE.md) | Binding engineering rules (architecture, outbox, money, permissions, i18n…) |
| 3 | [01-product-clients-commercial.md](01-product-clients-commercial.md) | The product, the owner, the customers, the quote, the delivery plan |
| 4 | [02-architecture-and-conventions.md](02-architecture-and-conventions.md) | How the code is built, and the shared pieces to reuse |
| 5 | [03-modules-and-features.md](03-modules-and-features.md) | What each module does today |
| 6 | [04-accounting-postings.md](04-accounting-postings.md) | Every automatic journal entry, and how corrections and reversals work |
| 7 | [05-migrations.md](05-migrations.md) | All 159 tenant migrations, one line each (0001 → 0160, 0033 skipped) |
| 8 | [06-gap-tracker.md](06-gap-tracker.md) | The 111-finding pre-go-live audit, with the status of each finding |
| 9 | [07-decisions-log.md](07-decisions-log.md) | The user's decisions, with dates |
| 10 | [08-dev-ops-delivery.md](08-dev-ops-delivery.md) | Dev setup, demo server, desktop installer, cloud test harness, how changes reach the PC |
| 11 | [09-roadmap-backlog.md](09-roadmap-backlog.md) | What comes next, the backlog, open questions |
| 12 | [10-simulation-report.md](10-simulation-report.md) | Two-month whole-program simulation of Alomda: defects fixed, weak points, numbers |
| 13 | [11-security-review.md](11-security-review.md) | Go-live security review 2026-12-09: findings, fixes, owner decisions, dependency upgrades |
| 14 | [12-accounting-review.md](12-accounting-review.md) | Accounting review 2026-12-09: integration gaps, vs competitors, account-mapping flexibility, proposal |
| 12 | [`../claude-context/`](../claude-context/) | Older history, Aug to Nov 12: module research and status docs, plus a copy of the old project docs |

## Current state (2026-11-28)
- **Repo:** `M:\Projects\erp-platform` on the owner's Windows PC, GitHub `Mahmoud-Elmaghraby/UbaaERP`, branch `master`.
  - Gaps #97 / #101–104 and #46 are committed as `d99b552`. Reps' commissions (0157) are committed as `7970ea4`.
  - Local master is about 6 commits ahead of `origin/master`. Only the owner pushes.
- **Product:** **Ubaa**, an Egyptian Arabic-first ERP.
  - Web: multi-tenant SaaS, schema per tenant.
  - Windows desktop: Electron with its own PostgreSQL, fully offline.
- **Customers:** none on real data yet (owner, 2026-11-29: Alomda is not live and nobody uses the program yet — skip back-fills / old-data compatibility). Earlier note: a clothing brand, on desktop. Release 1.0.0 was built on 2026-11-18. Migrations 0129–0156 have not been released to them yet; an upgrade rehearsal with data is needed first.
- **Main prospect:** the candy and chocolate distributor **"العمدة"** (Alomda).
  - Quote TC-2026-001: 150,000 EGP. The user is reviewing the contract with a lawyer.
  - Demo: https://ubaa.tcronix.com, company `alomda`, login `owner@alomda.demo` / `Demo@2026`.
  - Target: stage A go-live. The plan said 2026-11-30, and the date is slipping.
- **Current work:** wave A of the gap tracker, the fixes needed before go-live.
  - Done: accounting (#1–14, #24, #56, #98–100), the phase-1 fixes (#15, #16, #28–30, #32, #33, #42, #84, #89), corrections and reversals (#69, #70, #86, #87), HR reversals (#17, #18), the stock branch bypass (#31), sales role separation / reps' own records (#57, #61), the field-level, append-only audit trail (#58), large-data lists and paging (#59, #60, #82, #83), purchase discounts (#71), editing draft purchase invoices with numbers at posting (#73), flexible purchase returns (#72), FEFO lots on the delivery (#85), damaged / expired returns (#88) treasury access and branches (#97, #101–104), cheque corrections (#46) and the purchase invoice list (#74, confirmed).

## The very next step
Next per 09: **light fleet** (item 4) — design agreed 2026-11-30 (07); **part 1, the vehicle file (0160, `0c3b308`)**: vehicles with their own cost centre, drivers, renewals, odometer, maintenance plans and log, live alerts; **part 2, the money side (0161, `93c814b`)**: the fuel log from the driver's custody or on a station's account, stations' bills on the station's supplier account, paying maintenance and renewals (treasury / supplier), accounts 5296 / 5297 / 5298 (owner's pick), `fleet.cost.*` outbox events for Accounting. **part 3 (0162 rent contracts and months + cost per vehicle, 0163 trips with delivery notes and a manifest), built 2026-12-01, not committed yet** — the rent mechanism and the trip rules were decided by Claude inside the agreed design and confirmed by the owner on 2026-12-02 (07). Next: the whole-program simulation of the client's workflow. The rep's van is done: part 1 (0158, `61786af`), part 2 (`b3edb34`) and **part 3, the rep's settlement (0159, VS-, `d2a30b2`)** — the count snapshot of the van's stock and the rep's box, hand-over, unload, shortage on the rep (one loan) / expense / paid now, one entry, void by mirror (owner's picks in 07, built and committed 2026-11-30). Tests (2026-12-01): all 49 integration suites and all 23 E2E files pass. Closed 2026-11-29: **reps' commissions** (0157: plans fixed / tiered on the monthly target, invoiced or collected basis, monthly targets, the monthly sheet with drill-down and hand adjustments, approval entry Dr 5295 / Cr 2111, payroll for employee reps and treasury payments for outside agents — owner's picks in 07), **#46 cheque corrections** (0156: undo collection / clearing, re-present, issued-cheque bounce, editable details, cheque history), **#74** confirmed, **#97 / #101–104 treasury access and branches** (0155: deposit / withdraw per user and treasury, branch and personal default boxes, cash to HQ, received-cheque actions branch-checked, POS change from the shift's branch with a supervisor), **#88 damaged / expired returns** (0154), **#85 FEFO lots on the delivery**, **#72 flexible purchase returns** (0153), **#73 draft purchase invoices numbered at posting** (0152) — all approved by the owner (see 07). E2E files that switch modules use `test/e2e/module-toggle-lock.ts` (they share one tenant and run in parallel).
  - Closed on 2026-11-28: **#59 / #60 / #82 / #83, large-data lists and paging** (0148–0150). Stored document totals; every large list is server-paged with tabs and counts, date / branch / party filters, search, whole-result totals and Excel export, scoped by branch and reps' own records in SQL; customer / supplier pickers search the server. How it is built: [02-architecture-and-conventions.md](02-architecture-and-conventions.md), "Server-paged lists". Left over: the RFQ supplier checklist still loads every supplier; cheque actions by id are not branch-checked yet (#103).

How each step is done:
1. Benchmark against Odoo / Daftra / Qoyod / Wafeq.
2. Propose the design and discuss it with the user.
3. Build it, test it, deliver it.

The rest of wave A, in order, is in [09-roadmap-backlog.md](09-roadmap-backlog.md).

## Working agreement with the owner (binding)
- **Owner:** Eng. Mahmoud Elmaghraby (Tcronix / TEG). Claude acts as the software company: it audits, benchmarks, proposes, builds, tests and delivers.
- **Language:** Claude **replies in Egyptian Arabic** and keeps replies lean. Code, comments, commits and these docs are in English. All UI text goes through i18n keys in `apps/web/src/i18n/locales/ar.json`.
- **Goal (2026-11-23):** a platform for **large companies** and a top competitor, not a one-client system. Benchmark every financial flow against Odoo / Wafeq / Qoyod / Daftra and say how we compare.
- **Discuss first:** big designs, new modules and new financial flows are discussed before they are built. Use multiple-choice questions with a recommended option.
- **Commits and pushes:** only the owner commits and pushes, on his PC. Claude delivers files and gives the exact commands. Every command starts with `cd /d M:\Projects\erp-platform`; he runs cmd from `C:\Users\fawzy`.
- **Destructive operations:** no deletes, resets or destructive DB operations without approval.
- **No parallel agents and no workflows** (decided 2026-11-22, to save tokens). Work solo, step by step.
- **Never run prettier** on existing web files.
- **Generic features:** anything business-specific (POS, reps, cheques, marketplaces, installments, HR…) is an on/off switch. No customer-specific hacks.
