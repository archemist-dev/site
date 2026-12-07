---
title: "One Edit Empties Your Redis Cache: Reads Go From 2 ms to a 5-Second Timeout"
description: "At a food-delivery company, the menu sat behind a Redis cache, and the slow path behind it was ignored: cache misses were rare. Then menu edits went from once a month to twice a day. After every edit, the p95 line on the minute-level dashboard jumped. No code had changed. Only the calendar had."
pubDate: "2026-11-30"
pillar: "system-design"
cover: "./cover.png"
coverDark: "./cover-dark.png"
coverAlt: "Redis and PostgreSQL logos. One edit empties your Redis cache. Reads: 2 ms to a 5 s timeout. A timeline of the slowest 1% of reads per second at 200 reads a second: about 4 ms before one edit; right after it, reads fail for 4 seconds; then the database is busy and reads stay slow near 1 s; normal again after 11 s."
linkedin: "https://www.linkedin.com/pulse/one-edit-empties-your-redis-cache-reads-go-from-2-ms-timeout-javlon-yi1ef"
labs: "https://github.com/archemist-dev/labs/tree/main/09-cold-cache"
draft: false
---

At a food-delivery company, the menu sat behind a Redis cache, and the slow path behind it was ignored: cache misses were rare. Then menu edits went from once a month to twice a day. After every edit, the [p95](https://archemist.dev/articles/response-time/) line on the minute-level dashboard jumped. No code had changed. Only the calendar had.

The belief this piece tests: misses are rare, so the uncached path doesn't matter. I rebuilt the setup and edited one price while the menu was read 200 times a second. 41 requests rebuilt the same menu, every database connection was busy, and about 700 readers (685 to 748 across two runs) failed within ten seconds.

## What an edit does to a cache

The common setup is the cache-aside pattern. The app asks Redis for the menu first. If the key is there, the answer takes a couple of milliseconds. If it's missing, the app builds the menu from the database, stores it in Redis and returns it.

When the menu changes, the usual step is to delete the key, so the next read builds a fresh copy. The problem: the next reader pays for the build. And it's rarely one reader. If 200 readers arrive every second and a build takes 0.3 s, dozens of them find the key empty before the first build finishes, and each starts its own. This is a cache stampede, also known as the thundering herd problem.

## The test

The menu belongs to one store: 14 categories, 220 items with sizes and prices, and 60 groups of options (sides, sauces, drinks). As JSON it's 356 KB, 23 KB [gzipped](https://archemist.dev/articles/payload-encoding/). The app is a small Python API with 4 worker processes and 20 database connections in total, in front of PostgreSQL 18 and Redis 8. Reads from the cache took 2.2 ms.

The uncached build is written the way an ORM does it by default: one query for an item's sizes, one for its option groups, one for each group's options, item after item. That's the N+1 query problem, and here it takes 296 ms.

Staff edit one price every 20 seconds, five times per run. Here is one edit, second by second:

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/cold-cache/1-stampede.png">
<img src="/articles/cold-cache/1-stampede-light.png" alt="Ten seconds after one edit, at 200 reads a second with a 296 ms build. Menu edited, one price. The key was deleted, so the cache is empty. 41 readers each build the same menu. The database has 20 of 20 connections busy. Everyone else waits 5 s, 685 to 748 readers failed, and the menu is back after 10.4 to 10.6 s.">
</picture>

Only about 10 queries could run in PostgreSQL at once (it had one CPU), so most rebuilds held a connection while they waited their turn, and everyone behind them waited for a connection that never came free in time. That is connection pool exhaustion.

## Why a tiny share still hurts

At two edits a day, and 200 reads a second all day, these readers are under 0.01% of all menu reads in a month. A daily average hides that completely. The cost arrives in one block: for ten seconds after each edit, nearly everyone who opens the menu waits or gets an error, and the database is busy rebuilding the same answer. A minute-level p95 shows it; a daily one doesn't. If other endpoints share that database, they wait too (the test didn't measure that). A [Bulkhead](https://jawlon.medium.com/8-distributed-system-patterns-every-backend-engineer-will-eventually-need-2fb34eea42e7), here a small separate connection pool for menu rebuilds, keeps checkout out of it.

How often this happens is set by whoever edits the menu, not by the code:

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/cold-cache/2-calendar.png">
<img src="/articles/cold-cache/2-calendar-light.png" alt="Only the calendar changed. One month, delete on edit, 296 ms build, 200 reads a second during each edit. 1 edit a month: 725 to 789 readers waited or failed. 2 edits a day: 43,500 to 47,340. Same code, 60 times the edits, 60 times the readers.">
</picture>

## The cheap fix first: make the build cheaper

Before touching the cache, look at the build. The same menu with one query per table, joined in the app, takes 35 ms instead of 296.

That alone removed every failure. It didn't remove the stampede: each edit still caused about 39 rebuilds (32 to 77 depending on the edit), with all 20 connections building at the same moment and readers waiting about 0.9 s. When rebuilds slow each other down, more readers arrive to an empty cache, so on some edits the pile-up grows by itself.

Dropping the cache once the build is fast doesn't work at this load: 200 reads a second times 35 ms is 7 seconds of build work every second, on 2 CPUs.

## Four ways to handle the edit

The next question is who rebuilds: a reader, or something else.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/cold-cache/3-who-pays.png">
<img src="/articles/cold-cache/3-who-pays-light.png" alt="Who pays for one edit, at 200 reads a second with a 296 ms build. Delete the key (cache-aside): 41 to 42 readers each build the menu, 725 to 789 waited or failed. Delete plus one rebuilder (single-flight): 1 reader builds, 81 to 84 waited. Mark the menu old (stale-while-revalidate): a background job builds, readers get the old menu, 0 waited. Write the new menu (write-through): the edit builds it and fills the cache, 0 waited.">
</picture>

1. **Cache-aside with delete.** The edit deletes the key, and every reader that finds it empty rebuilds. That's the stampede above.
2. **Single-flight**, also called request coalescing. The edit still deletes the key, but the first reader takes a lock in Redis and rebuilds; the others wait for its result instead of starting their own. The lock picks exactly one rebuilder, a small case of [Leader Election](https://jawlon.medium.com/8-underrated-distributed-system-patterns-that-quietly-save-projects-4f6c4854e3b0). One rebuild per edit, so the database builds the menu once. Readers still wait, about 0.2 s with the slow build and about 50 ms with the fast one. This is what was shipped in the story. It was the smallest change: it stayed inside the menu service, and the tool for editing menus belonged to another team. After it, the remaining wait was small enough.
3. **Stale-while-revalidate.** The edit flags the cached menu as outdated. Readers keep getting the old menu while one background job builds the new one. Nobody waited; readers saw the old menu for about 0.44 s.
4. **Write-through**, here "rebuild on publish". The edit itself builds the new menu and writes it over the old one, so the cache is never empty. Nobody waited; readers saw the old menu for about the same time, and the edit took 0.44 s instead of a few milliseconds.

In this test, 3 and 4 tie. I'd still pick write-through when you own the edit flow. With stale-while-revalidate, a reader still starts the refresh, so a menu nobody opens stays old until someone does. And a key that drops out of Redis (memory pressure, a restart) is still rebuilt by readers. With write-through, the one person who made the change waits about half a second, and nobody else does.

Four more options readers often ask about, which I didn't test:

- **Versioned keys.** Build `menu:v2` next to `menu:v1`, then switch a pointer. It's write-through with an atomic switch.
- **Refreshing early before a TTL runs out.** It helps when entries expire on a timer, not when an edit clears them.
- **A CDN's stale-while-revalidate.** The same trade-off as option 3, at the edge.
- **A [Circuit Breaker](https://jawlon.medium.com/8-distributed-system-patterns-every-backend-engineer-will-eventually-need-2fb34eea42e7) or a shorter timeout.** Readers fail in milliseconds instead of after 5 seconds, and the database gets room to finish. The menu isn't rebuilt any sooner.

One more: with delete, a reader that started building before the edit can write the old menu back right after the delete. The test saw it at most once per edit, and it never stuck. Write-through doesn't have that race.

## Decision

If you own the edit flow, use write-through: the edit builds the new menu and writes it, and readers never rebuild. Keep single-flight on the read path for the cases write-through can't cover, like a restart or an evicted key. If the edit flow belongs to someone else, single-flight is the smallest change that stops the stampede. Either way, make the build cheaper first.

## Trade-off

The edit gets slower, and it now writes to two places, the database and the cache. That's a dual write, and the two can fail apart, the same shape as [a payment that succeeds while the order fails](https://archemist.dev/articles/saga-compensation/). Here the fix is small: the edit needs a retry and the entry needs a fallback expiry. If the edit tool belongs to another team, a [Transactional Outbox](https://jawlon.medium.com/8-distributed-system-patterns-every-backend-engineer-will-eventually-need-2fb34eea42e7) fits better: the edit records a "menu changed" event together with its own write, and your service rebuilds the cache when the event arrives. Readers see the old menu for a moment. And the edit flow needs a hook, which is often another team's code; that's why the story shipped single-flight. With one menu per store, publishing means rebuilding many menus, so it becomes a background job.

## Principle

Readers should never pay for a rebuild.

Who rebuilds your cache after an edit: a reader, or the edit itself?

## How I tested

- Python 3.14.4, PostgreSQL 18.7 and Redis 8.12 in Docker on an AWS EC2 t3.small (eu-central-1, Intel Xeon Platinum 8259CL, 2 vCPU), Ubuntu 26.04. PostgreSQL was limited to 1 CPU. The load is open-loop: requests go out on schedule even when earlier ones haven't returned, and latency counts from the scheduled time.
- Every setup ran twice, with five edits per run (ten for the fast build with delete). Rebuild counts matched within 3% between runs; failures differed by up to 9%, so they're given as ranges. Times depend on the machine and the language; compare the ratios, not the milliseconds.
- A first run was thrown out: in my single-flight code, every waiting request checked Redis every 25 ms, and on 2 CPUs about 2,000 of them starved the one rebuild. Now the requests inside each worker process wait on one shared result, the way libraries like Go's singleflight work.

## What the test doesn't cover

- **Other stacks.** A Go or Java service runs builds in parallel differently; the counts depend mostly on the read rate and the build time, but that wasn't measured.
- **A shared database.** Here only the menu used it. In a real app, checkout and orders would compete for the same connections.
- **Many keys per edit.** One edit cleared one menu. An edit that clears every store's menu multiplies all of this.
- **Real traffic.** The read rate was steady at 200 a second. An edit at lunchtime meets more readers than one at night.

## Words used here

- **Cache-aside.** The app reads the cache first. On a miss it builds the answer from the database and stores it in the cache.
- **Cache miss, cold cache.** A miss is a read that finds nothing in the cache. A cold cache is one that is empty for the data being asked for.
- **Invalidation.** Telling the cache that an entry is out of date, most often by deleting it.
- **Cache stampede (thundering herd).** Many requests miss the same entry at the same moment, and each one rebuilds it.
- **N+1 queries.** One query for a list, then one more query for each item in it.
- **Connection pool.** The fixed set of database connections an app keeps open. When all are in use, the next request waits; that is pool exhaustion.
- **Single-flight (request coalescing).** Only one request does the work; the others wait for its result.
- **Stale-while-revalidate.** Serve the old entry while a new one is built in the background.
- **Write-through.** The cache is written at the moment the data changes, not at the next read.
- **Dual write.** One change written to two systems, with no guarantee that both writes succeed.
- **Transactional outbox.** The change and an event about it are saved in one database transaction; the event is delivered afterwards, so it can't be lost.
- **Bulkhead.** Separate resources (here, connection pools) for separate work, so one overload doesn't take everything down.
- **Circuit breaker.** After repeated failures, stop calling the failing part for a while and fail fast instead.
- **p95.** 95% of requests are faster than this value.

Code and full results: https://github.com/archemist-dev/labs/tree/main/09-cold-cache

Credit: Redis documentation, RFC 5861 (stale-while-revalidate), PostgreSQL documentation. The test, words and numbers are mine.
