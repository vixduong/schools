# The CI check: from 45 minutes to 6

Measured on 2026-12-25 on GitHub's own runners (`ubuntu-latest`, 4 processors) and on a laptop (Apple M1 Pro, 8 processors, 16 GB, Postgres in Docker Desktop).

**Answer:** from push to green the check took 44 min 51 s and now takes 5 min 59 s, 5 min 57 s and 5 min 59 s (three runs of one commit, all given). `make check` on the laptop took 26 min 05 s and takes 8 min 24 s to 10 min 31 s. Every test that ran still runs, and the workflow fails when one does not. No product code was changed.

Two things did it. The tests themselves were made about four times cheaper, which also helps the laptop, and what is left runs in four parts at once.

## Before and after on CI

| | Before | After, 1 | After, 2 | After, 3 |
|---|---|---|---|---|
| Run | [51759420780](../../../../actions/runs/51759420780) | [51793005787](../../../../actions/runs/51793005787), attempt 2 | the same, attempt 3 | the same, attempt 4 |
| Commit | `f0f6da1` | `c086758` | `c086758` | `c086758` |
| **From the run's creation to green** | **44 min 51 s** | **5 min 59 s** | **5 min 57 s** | **5 min 59 s** |
| Backend tests (pytest's own time) | 40 min 01 s | 3:34, 2:32, 4:04 | 4:27, 3:33, 4:05 | 3:55, 3:18, 4:32 |
| Frontend tests (vitest's own time) | 3 min 18 s | 4 min 13 s | 4 min 08 s | 4 min 06 s |
| Smoke run | 23 s | 42 s | 40 s | 39 s |
| Set-up before `make` | 37 s | 25 to 67 s a part | 24 to 52 s | 33 to 57 s |
| The final job `check` | none | 9 s | 11 s | 9 s |
| Backend tests | 5722 passed, 6 skipped | 5726 passed, 6 skipped | the same | the same |
| Frontend tests | 2057 passed | 2057 passed | the same | the same |

- `c086758` is a merge on the branch `ci-speed` with the same tree as `0ef528f`; after it came this document and one fix from the review (a role switch at the start of a transaction is refused, with its test): `6902e96`, green in 6 min 39 s, 5733 tests once each: [51799767783](../../../../actions/runs/51799767783).
- Attempt 1 of that run was cancelled by a mistake of ours: a repeat of an older run took its place in the workflow's concurrency group. It never ran to its end and says nothing about the time.
- The commit before it (only the teardown's own tests and a comment differ) was green in 7 min 01 s: [51789646658](../../../../actions/runs/51789646658), attempt 1. That is the slowest green run of the new shape.
- Runners differ. The same work, making a test database, took from 32 to 44 s on the machines below, so expect 6 to 7 minutes and now and then more.

## Where the time went

A pytest plugin outside the repository timed the hasher, the teardown, connections, SQL and migrations, by test file. Seconds are summed over the workers. On a runner, for the old commit ([51785277571](../../../../actions/runs/51785277571), job `s0-before`; 13 585 s in all):

| Cause | Seconds | Share | How it was shown |
|---|---|---|---|
| Password hashing | 8728 | 64% | 36 896 hashes of 0.24 s. The tests used the production hasher, and a `world` makes about twenty Accounts |
| The teardown of 3251 tests that commit | 1621 | 12% | 0.5 s each. Django's flush TRUNCATEs 116 tables, which makes about a thousand files anew (1028 s), then makes the content types and permissions again (517 s) |
| Connections | 766 | 6% | 57 199 of them, two thirds from `make_account`: it goes to the owner role and back, and each way closed the connection |
| Tests that migrate back and forth | 678 | 5% | 41 migrations of 17 s. Nearly all of it is Django drawing its models again (47 213 times in one test), in Python |
| One database for each worker | 170 | 1% | 43 s each, at the same time |

The slowest files before, in seconds over the workers, and what of it was hashing:

| File | Tests | Seconds | Hashing |
|---|---|---|---|
| `online_tests/tests/test_question_api.py` | 120 | 596 | 473 |
| `online_tests/tests/test_attempt_api.py` | 94 | 489 | 375 |
| `online_tests/tests/test_online_test_rules.py` | 111 | 466 | 368 |
| `grades/tests/test_semester_locks.py` | 62 | 424 | 251 |
| `activities/tests/test_activity_rules.py` | 132 | 403 | 260 |
| `online_tests/tests/test_online_test_api.py` | 75 | 373 | 290 |
| `report_cards/tests/test_transfer.py` | 40 | 357 | 230 |
| `report_cards/tests/test_signing.py` | 69 | 356 | 211 |

The fixtures behind it are `world` (online tests, notices, lessons) and `staff` (grades), by way of `make_account` and `sign_in`. The slowest single tests are `test_the_migrations_reverse` in `grades/tests/test_conduct.py` (110 s) and in `grades/tests/test_traits.py` (104 s).

This is also why the first 8% was quick: pytest-django runs the tests that roll back first, then those that commit.

## What each change saved

One at a time on the laptop, the whole backend suite with 8 workers, on one machine with nothing else of ours running:

| Change | pytest | Saved |
|---|---|---|
| Before | 1390 s | |
| Tests hash with MD5 (`config/test_settings.py`) | 748 s | 642 s |
| The teardown keeps the content types and permissions | 661 s, again 652 s | 87 s |
| A role keeps its connection open within a test: 57 076 connections became 9576 | 550 s | 111 s |
| The teardown deletes the rows as the superuser in place of TRUNCATE | 338 s, again 339 s | 212 s |

On runners the same steps, unsharded ([51785277571](../../../../actions/runs/51785277571)). Each job had a machine of its own and they were not equally fast, so the last column, the same work in every job, has to be read beside the time; single steps cannot be told apart here. The first and the last had equally slow machines and compare fairly: 4.1 times.

| Commit | pytest | Making one database |
|---|---|---|
| Before, `f0f6da1` | 57 min 49 s | 42.6 s |
| MD5, `eb80139` | 15 min 45 s | 32.6 s |
| Content types kept, `c81508b` | 18 min 19 s | 32.3 s |
| Connections kept, `0e22062` | 18 min 16 s | 42.6 s |
| DELETE, `3bf4ade` | 14 min 11 s | 44.0 s |

So the cheaper tests alone would miss the aim of 12 minutes on a slow machine. The split does the rest.

## The workflow

Five jobs: three shards of the backend tests, the frontend with the smoke run, and `check`. Three shards take about as long as the frontend, so a fourth would gain nothing. A shard takes every third test in the order of their ids (`backend/shard.py`), which needs no table of durations to be kept up to date. `make check` still names the same targets and stays the local gate.

`check` is green only when

1. every part succeeded. It runs whatever happened (`if: always()`), as GitHub counts a skipped job as passed; and
2. `scripts/ci-parts.sh` finds that the parts ran every target of `make check`, and that the ids the shards **ran** are those they collected, each once.

Shown red:

- With the files of attempt 4, and shard 2's left out on purpose: exit 1, 1911 tests missing by name. Put back: "3 shards ran each of the 5732 backend tests once".
- `scripts/ci-parts-test.sh` (in `make lock-test`) does the same for a missing shard, a test that ran twice, shards that collected different tests, a missing target and no shard at all.
- On CI, `check` was red when one part failed ([51785277328](../../../../actions/runs/51785277328)). That was a failing test, not the comparison of ids.

## The tests are the same

- 5728 test ids were collected at `f0f6da1`. The shards of attempt 4 ran 5732: the same, and the four new ones in `config/tests/test_teardown.py`. None is missing and none ran twice.
- The six skipped tests are the same six, for the same reasons. `REPORT_CARD_PDF_REQUIRED` and `PANDOC_REQUIRED` are set as before.
- MD5 is the tests' alone. No other settings module names a hasher, so production keeps Django's default, and the smoke run activates an Account with it.

**Isolation.** The new teardown was tried in random order, within pytest-django's groups (it runs the tests that commit last, as they delete what the migrations seeded). Six shuffled runs, three of them with the teardown in its final form: no test of the suite failed for its order. After every teardown the superuser looked at every table for rows and for file size. With autovacuum off all 3250 teardowns left neither. With it on, 1 of 3250 and 4 of 3250 left file size (the last section says why), and the tables that the reports name had no rows.

Two faults came up on the way:

- **Order.** After a plain DELETE a later test's rows may land in space that autovacuum freed, and a query without an order then answers in another one. It failed one test in one full run of two; some twenty more read the audit log without an order. The teardown therefore gives the files back with VACUUM, and the tables are empty files again, as after TRUNCATE.
- **An id of 999.** `test_enrollment_rules_through_the_api` sent 999 as another student's id and failed on CI when the student's own was 999. It fails at `f0f6da1` too with the sequence at 999. It now sends a real other student's id.

## The laptop

| `make check` | Total | pytest | vitest |
|---|---|---|---|
| Before | 26 min 05 s | 23 min 10 s | 2 min 19 s |
| After, three times | 8 min 24 s, 8 min 52 s, 9 min 48 s | 5:35, 6:02, 6:48 | 2:16, 2:15, 2:23 |

The run before carried the timing plugin, which costs nothing that shows (338 s with it, 335 s without). The three after are the pre-push hook's, with the seconds of the push itself. An earlier run of the old state took 22 min 46 s. `scripts/gate.sh` on the finished branch, in the evening, took 10 min 31 s (pytest 7 min 14 s). By then the laptop itself was slower, with a browser and other programs open: making one database took 32.1 s, in the afternoon 22.3 s, before and after the change alike. The laptop has no Pandoc, so 31 tests are skipped there, before and after.

## Tried and given up

- **Python's garbage collector off.** It saves a fifth of the migrations' time but a worker then takes 1.4 GB in place of 0.3.
- **Postgres's JIT off.** No difference (94 s and 93 s for the report card files).
- **vitest without isolation.** By its own estimate 12 s, for tests that could then disturb each other.
- **DELETE without VACUUM.** As above.

Not tried, as the aim was reached: Postgres on tmpfs, one migrated database copied to every worker (at most some 10 to 20 s a part), another `--dist` of xdist, shards of vitest.

## What could still be slow, or red

- The frontend is now as slow as the slowest shard. To go below 6 minutes it is the one to split, with the sixth job.
- The tests that migrate grow with every migration, and one test cannot be split. The longest took 110 s on a slow runner.
- Some 1 to 4 teardowns in 3250 leave a table's file unshrunk, with no rows in it, when autovacuum looks at the same database at that moment (none with autovacuum off). The next teardown shrinks it. Rows are still written in order, so a test would notice only if a vacuum came in the middle of it.
- The teardown deletes what is committed at that moment. A thread that a test leaves running and that commits later would leave rows, where TRUNCATE would have waited for it. No test does that today.
- The teardown needs `DB_SUPERUSER_PASSWORD`, which `.env.example` has. Without it every test that commits fails.
