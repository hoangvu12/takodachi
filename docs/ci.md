# CI

- `ready.yml` runs on a push to `ready/<name>`: guards, languages, lint, types, the rule tests and the tests nearest to
  what the branch changed (`scripts/testing/nearest-tests.ts`): every changed test, then those at most three imports away,
  nearest and quickest first, up to 800 recorded seconds. A test that starts the whole server as its own program imports
  nothing, so for each changed server file the five end-to-end tests that most often changed together with it
  (`scripts/testing/changed-together.mjs`) count as one import away. What this leaves out runs on `main` after the merge. The `static and rules` job picks the tests and cuts them into one, two, four or eight
  parts by their recorded seconds (`scripts/testing/ready-parts.ts`), so a small change takes one machine for its tests
  and a change with nothing to test takes none. When a guard, language, lint, type or rule check is red, the tests are not
  started and the `ready` job says so. `main.yml` covers the rest and runs its tests either way. To run every check and every test on another
  branch, without a build: `gh workflow run ready.yml --ref <branch>`.
- `main.yml` runs the same checks and every test, in eight parts, on every push to `main`. Pushes that arrive during a
  run wait, and only the newest of them is checked next.
- `check.yml` runs one command on one branch or commit, started by hand.
- `release.yml` runs every check, builds every package and, when asked to, publishes the release.
  It also runs a few linked-device suites on the server as people install it (`TAKO_TEST_SERVER_ENTRY` names the file to
  start), because every other test starts the server from its source and can't see a fault that only the built one has.

## Checking main locally: `pnpm test:main`

While GitHub Actions is off, `pnpm test:main` (scripts/test-main.mjs) is how an agent or the coordinator checks main's
health: the locale check, lint, `pnpm typecheck:tsc`, `check:electron`, the dashboard's and phone app's typechecks and page
tests, the whole root vitest suite (`TAKO_VITEST_WORKERS`, default half the cores up to 6), the broker's workerd tests
and the node --test suites (electron and deploy). Every step runs even after one fails; logs go to
`.tako-scratch/test-main/<step>.log` and the end lists each step and the failing test names. `--only=lint,vitest`,
`--skip=vitest` and `--list` pick steps. It leaves out the production builds, packaging and the e2e smokes. Run it in a
worktree with its own `pnpm install`, never one that links the owner's node_modules (the suite's Vite servers keep their
own caches, but vitest's cache still lives there).

## Vitest shards

The slowest shard sets how long a release waits. `release.yml` runs the suite
on Linux in sixteen shards.

**Files at once.** A Linux shard runs four files at a time
(`TAKO_VITEST_WORKERS`), one for each of the runner's vCPUs.
Most of a shard's time is waiting on real servers and fake engines: one file at
a time it took 16 minutes with the machine 70% idle, and four at a time 5.
Without `TAKO_VITEST_WORKERS`, a run on Linux takes up to four files at a time, by
its core count; Windows and macOS shards still run one file at a time. So
that files side by side never share a port, each worker picks from its own
(`apps/server/testing/worker-port.ts`); a test that picks a port some other way can
meet another file's. Files side by side share the CPU, so test and hook
timeouts double then, as on Windows (`apps/server/testing/host-timeout.ts`).

**Which files run where.** Linux runs every file. The packaged-server, browser
identity and browser driver jobs are separate.

**Balance.** Vitest's own `--shard` deals out equal numbers of files, and in
October 2026 that put three of the four slowest e2e files in one shard.
`scripts/testing/duration-sequencer.ts` deals the files out by recorded time
instead, slowest first, each to the shard with the least time so far. The
times are `scripts/testing/vitest-shard-weights.json`: each file's median
seconds on the runners, for every file over five seconds and every e2e file. A file not in it
counts one second, or the median e2e time if it is an e2e file. Every file
still runs exactly once, and each shard job logs a `duration-sequencer:` line
with its share.

Refresh the times from a few recent release runs whose vitest shards all
passed when shards drift apart:

```sh
node scripts/testing/update-shard-weights.mjs --run <run id> --run <run id> --run <run id>
```

To reproduce a failing Vitest job locally:

1. Use the checkout revision shown in that job's log and install its locked
   dependencies with `pnpm install --frozen-lockfile`. A PR's CI checkout may
   be a merge commit rather than the branch tip.
2. Use Linux, as the runners do.
3. Copy the expanded command from **Run tests**, including any file filters
   and the complete `--shard=n/count` fraction. Copy its `TAKO_VITEST_SUBSET` and `TAKO_VITEST_WORKERS` environment values too. On a CI VM, the static job
   contains each shard's output in a `vitest (ubuntu-latest, ...)` lane's
   log group; the lane uses the same matrix values.

For example, shard 3/8:

```sh
TAKO_VITEST_SUBSET= TAKO_VITEST_WORKERS=4 pnpm exec vp test run --shard=3/8
```

A run of a chosen few files sets `TAKO_VITEST_SUBSET`, which suppresses the
warning about missing weighted files; the command's file filters select the
tests. With `changed` the rule tests in `scripts/testing/rule-tests.ts` are
left out, because `ready.yml` runs those in a job of their own.

Deleting or renaming a test file in the weights fails
`scripts/testing/duration-sequencer.test.ts` until its entry is removed or
refreshed. A refresh moves some files to other shards; a failure that appears
only after one is a real ordering dependency between test files.

## Real Chrome suites

`apps/server/box-login-page.e2e.test.ts`, `apps/server/host/site-block-ladder.e2e.test.ts` and
`apps/server/x-providers/session-engines.e2e.test.ts` start a real Chrome. They run when
`TAKO_CDP_CHROME` names a Chrome executable, or with `TAKO_CDP_E2E=1` for the
installed Google Chrome; without either they skip. `TAKO_CDP_TEST_TMP` moves
the throwaway profiles.

## App-in-a-browser suites

The suites that read `TAKO_UI_E2E`, such as `scripts/testing/right-side.e2e.test.ts`, open the real app in a browser.
`main.yml` runs them after a push to `main` that changes the app, once the other tests are green, one suite at a time on
each machine.
`scripts/testing/browser-suites.ts` finds them by following each test's imports to the file that reads the switch, and
divides them over five machines by their time.
`dead-clicks.e2e.test.ts`, which presses every button, has four more, one for the app and three for the chat cards, and
`chat-gallery.e2e.test.ts`, which draws every chat card, has three: `TAKO_GALLERY_PART=2/3` takes every third chat to
press or picture to draw, from the second on.
`scripts/testing/browser-suites.test.ts` fails when a test that opens a browser is in none of these jobs.
`ready.yml` skips the suites, so a green one says nothing about them. Run the ones around a change by hand, on GitHub:

```sh
gh workflow run check.yml -f ref=<branch> -f command='TAKO_UI_E2E=1 pnpm exec vp test run scripts/testing/right-side.e2e.test.ts'
```

A suite that drives the app through agent-browser starts a Chrome that Ubuntu keeps from its sandbox; put
`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0;` in front of its command.

## Flaky tests and Windows timeouts

Known flaky tests are listed in `scripts/testing/ci-retry-list.json`: file,
full test name (describe blocks and test joined with ` > `), owner, the
evidence, the date it was listed and the date it expires. In CI only (`CI=true`), the repo's
vitest runner (`scripts/testing/ci-retry-runner.ts`) gives each listed test
two retries; nothing else is retried, and local runs never retry. Retries
are bounded per file: once a listed test fails all three attempts, that is a
real failure, and the file's later listed tests get no retry. Otherwise a
regression that breaks a whole fixture (six listed tests share
`apps/server/delta-context.e2e.test.ts`) would triple their wall time and push the
Linux shard past its 25-minute cap, and a timed-out job loses the failing
tests' annotations and this summary. The cost: a real flake listed after a
broken test in the same file is not retried in that run. A listed
test that needed a retry is written to the job's summary as SHAKY with its
first error and raised as a warning annotation
(`scripts/testing/ci-retry-summary.mjs`), so a flake that passed is still seen.
An expired entry gives no retry. Fix the test, then delete its entry;
`scripts/testing/ci-retry-list.test.ts` fails on an entry whose test no longer
exists, and on an entry past its `expires` date, so the list cannot grow
forever: fix the test, or renew the entry with new evidence and new dates.
New entries get 14 days.

A red test that is not listed keeps its job red. The job runs what was red once
more (`vp test run --last-failed`) and says SHAKY in its summary when that is
green: a sign to look for the cause, never a pass. Once a day the `shaky`
workflow runs every listed test 20 times on main without retries and writes
how often each was red.

To find candidates, run
`node scripts/testing/ci-retry-candidates.mjs --repo <owner/repo> --since <date> --until <date>`
(read-only, through `gh api`): it reads every rerun's earlier attempts and
lists the tests that failed and then passed on a later attempt of the same
commit, apart from cancelled runs, summary gates and setup failures, and
proposes entries for the unlisted ones seen on at least two commits.

Windows runners run the suite about 1.45x slower than Linux. Every test and
hook timeout doubles there (`apps/server/testing/host-timeout.ts`): the defaults in
`vite.config.ts`, and a test's own timeout written as `hostTimeout(ms)`. Linux
and macOS keep the strict numbers, such as the 120 s budget for the
3,000-file checkpoints test.

The packaged-server smoke asks the OS for free ports (listen on port 0)
instead of picking them at random: a random pick inside a range Windows
reserves failed with `listen EACCES 127.0.0.1:497xx`.
