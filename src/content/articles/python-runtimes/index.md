---
title: "Python Ran 19x Faster Without Rust"
description: "A pricing job in Python takes 4 seconds, and the usual answer is to rewrite the hot path in Rust. That means a second language in the repository and a new build step in every deploy."
pubDate: "2026-12-07"
pillar: "under-the-hood"
cover: "./cover.png"
coverDark: "./cover-dark.png"
coverAlt: "Python and Rust logos. Python is slow. Rewrite it in Rust? Still Python: 19 times faster. Full rewrite: 53 times. Four bars to scale for one job of 100,000 priced orders on an AWS EC2 t3.small: CPython 3.12 as first written 4.0 s; still Python, on PyPy 3.11 with one loop fixed, 0.20 s; one function rewritten in Rust 0.17 s; everything rewritten in Rust 0.07 s."
linkedin: "https://www.linkedin.com/pulse/python-ran-19x-faster-without-rust-javlon-tulkinov-dcyjf"
labs: "https://github.com/archemist-dev/labs/tree/main/10-python-runtimes"
draft: false
---

A pricing job in Python takes 4 seconds, and the usual answer is to rewrite the hot path in Rust. That means a second language in the repository and a new build step in every deploy.

The belief behind it: Python is slow, so speed needs another language. I tested it by running one job ten ways on the same type of server. The same Python on PyPy, with one loop fixed, ran 19 times faster. The hot function rewritten in Rust and called from Python ran 23 times faster. The whole job rewritten in Rust, with no Python left, ran 53 times faster. And the newest option, Python without the GIL, could not keep up with 1,000 requests a second on a small server.

## The test

The job prices 100,000 orders. Each order has about three items with prices in pence, a promo code, a delivery fee by distance and 20% VAT. For the fee, the code finds the nearest of 50 stores to the delivery address. It is plain Python: loops, dictionaries and some trigonometry. Every version below returns the same 100,000 totals, checked with a checksum.

The server is an AWS EC2 t3.small. The start is CPython 3.12, the standard Python most services run: 3.90 to 4.04 s across two runs.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/python-runtimes/1-ladder.png">
<img src="/articles/python-runtimes/1-ladder-light.png" alt="One job, ten ways to run it: 100,000 orders priced, average of two EC2 runs, in four steps. Step 1, same code, another runtime: CPython 3.12 4.0 s (the start); CPython 3.14 4.1 s; 3.14 with the JIT 3.6 s, 1.1 times faster; PyPy 3.11 0.60 s, 6.6 times. Step 2, one loop fixed, still Python: CPython 3.12 2.0 s, 1.9 times; compiled with Cython 1.8 s, 2.2 times; compiled with mypyc 1.2 s, 3.4 times; PyPy 0.20 s, 19 times, the fastest Python. Step 3, one function in Rust, called from Python: 0.17 s, 23 times. Step 4, everything in Rust, no Python left: 0.07 s, 53 times, the fastest.">
</picture>

## Step 1: same code, another runtime

Upgrading to Python 3.14 changed nothing: 4.06 to 4.09 s.

The JIT in 3.14 gave 1.1x. A JIT (just-in-time compiler) turns the code that runs most often into machine code while the program runs. CPython's JIT is new and still marked experimental, and you turn it on with one environment variable. On the fixed loop below it gave nothing.

PyPy gave 6.6x: 0.56 to 0.64 s. PyPy is a different Python runtime, built around a JIT that has been tuned for many years. The code was not changed by one character. A JIT needs time to warm up: with the fixed loop below, the first run took 0.25 s and the later ones 0.21 s. So a script that lives for a second gains less.

## Step 2: one loop fixed

The first version of the job had a common problem. For every order it computed the full distance to each of the 50 stores, with all the trigonometry, and then kept the smallest.

The fix is small. Convert the store coordinates once, before the loop. Compare the stores by a cheaper middle value of the same formula. Compute one real distance per order, for the store that won. The results are identical, and the job takes 2.04 to 2.05 s on CPython 3.12. That is 1.9x, and it carries over to every step after it.

With the loop fixed, the same file can be compiled:

- mypyc compiles Python that has type hints into a C extension. It is the compiler behind mypy, the type checker. The job took 1.15 to 1.17 s, 3.4x faster than the start, and it still runs on normal CPython with every package you already use.
- Cython compiled the same file with no Cython-specific types added: 1.82 to 1.83 s, 1.1x over the fixed loop. Cython is built to be used with its own type declarations. I didn't add them, because the point here was one unchanged file.
- PyPy ran the fixed loop in 0.20 to 0.21 s. That is 19 times faster than the start, and no line of the job left Python.

## Step 3: one function in Rust

This is what rewriting the hot path means in practice. Only the pricing function moves into a Rust module that Python imports like any other. PyO3 is the library that connects Rust and Python, and maturin builds the module. The service stays in Python.

A direct port of the first version took 0.25 to 0.27 s, 15x faster than the start. With the same loop fix applied in Rust, it took 0.17 s, 23x.

Compare that with the last bar of step 2. PyPy with the fixed loop is at 0.20 s, about 20% behind, with no second language and no build step.

Rust and PyPy don't combine. The same Rust module called from PyPy took 1.3 to 1.5 s and about 760 MB of memory, because PyPy has to imitate CPython's interface for compiled extensions.

## Step 4: everything in Rust

To see where the Rust function's 0.17 s goes, I wrote the whole job as a standalone Rust program: the same 100,000 orders held as Rust structs, the same loop fix, no Python in the process. It returns the same totals.

It took 0.07 s. That is 53 times faster than the start and 2.3 times faster than the same Rust code called from Python. So about 0.10 s of the function's 0.17 s is spent on the border between the two languages: reading 100,000 Python dictionaries and building the Python list of results. The pricing is the smaller part.

A hot function in Rust is limited by the data it has to read from Python, so moving one function gave 23x where the language can give 53x. The full gain needs the data to live in Rust too, and that means rewriting the service around the function.

The loop fix matters in Rust as well. The Rust program without it took 0.16 s, 24x. So a full rewrite of the slow version gives 24x, against 19x for the fixed Python on PyPy.

## The API did not get faster

A CPU job is the best case for a faster runtime. Most Python services are not that. They read a request, call a database and return JSON.

So the second test is one endpoint: read an order, price it, wait 5 ms for a simulated database call, return JSON. The load goes from 100 to 1,000 requests a second.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/python-runtimes/2-api.png">
<img src="/articles/python-runtimes/2-api-light.png" alt="The API did not get faster. One JSON endpoint at 1,000 requests a second with a 5 ms database call. Median response time: CPython 3.12 6.6 ms, CPython 3.14 7.0 ms, 3.14 with the JIT 6.8 ms, PyPy 6.5 ms, 3.12 with orjson 6.7 ms, Rust with no Python 6.3 ms; 5 ms of each is waiting. Server CPU: 60%, 70 to 75%, 65 to 70%, 35 to 40%, 60 to 65%, 20%.">
</picture>

The median response time was 6.5 to 7.2 ms on every runtime, and 5 ms of it is the wait. A faster runtime can only shrink the part that is left. I compare medians only: [p95](https://archemist.dev/articles/response-time/) jumped at random on every runtime on this small server.

What did change is the CPU the server needed. At 1,000 requests a second, CPython 3.12 used 60% of one CPU and PyPy 35 to 40%. That is headroom, or a smaller server. The response is not faster.

orjson, a JSON library written in Rust, changed nothing here. With a three-item order, [encoding the JSON](https://archemist.dev/articles/payload-encoding/) is too small a part of the request. A large payload would be a different test.

The same API written in Rust, with no Python at all, answered in 6.2 to 6.3 ms and used 20% of one CPU. In the same run CPython 3.12 answered in 6.5 ms with 55%. The language that ran the CPU job 53 times faster saved 0.2 ms here, because 5 ms of every request is the wait.

## Python without the GIL

The GIL (global interpreter lock) lets only one thread run Python code at a time. Python 3.14 has an official build without it, called free-threaded, so threads can use several cores at once.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/python-runtimes/3-no-gil.png">
<img src="/articles/python-runtimes/3-no-gil-light.png" alt="No GIL on one physical core. Server CPU for the same API on a t3.small. At 100 requests a second: CPython 3.12 10%, CPython 3.14t (free-threaded) 15 to 20%, Rust under 5%. At 500: 30%, 70 to 75%, 10%. At 1,000: 55%, 145 to 150%, 20%. At 1,000 requests a second the free-threaded build's median response was 0.1 to 1.1 s; normal Python: 6.5 ms.">
</picture>

In the same API test, this build needed about twice the CPU for the same work, and at 1,000 requests a second it could not keep up. On the first server 8 to 10% of requests failed and the median went above one second. On a second server of the same type, five days later, no request failed, but the median was 0.12 to 0.16 s against 6.5 ms for normal Python. The Rust API handled the same load with 20% of one CPU.

This result needs its limits stated. The server has 2 vCPUs on one physical core, so the build had no real second core to win on. The test server starts a thread per request, which is the hardest case for it. And on the CPU job, one thread was 12 to 17% slower than normal 3.14. What the test shows is the price of removing the lock: more CPU per request. On a small instance you pay it and get nothing back. On a machine with real cores the result may be the opposite, and I didn't measure that.

## The price

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/python-runtimes/4-packages.png">
<img src="/articles/python-runtimes/4-packages-light.png" alt="The price: what still installs, from prebuilt wheels on Linux x86-64. Packages: numpy, pandas, pydantic, orjson, psycopg, uvloop, cryptography, lxml. CPython 3.12: 8 of 8. CPython 3.14: 8 of 8. CPython 3.14t: 6 of 8, no orjson and no psycopg. PyPy 3.11: 1 of 8, only pydantic.">
</picture>

I tried to install eight common packages on each runtime, using only prebuilt packages (wheels), the way most deploys work. CPython 3.12 and 3.14 installed all eight. The free-threaded build had no wheel for orjson or psycopg's binary package. PyPy installed one, pydantic. Some of the others can be built from source on PyPy, but then they go through the same slow interface as the Rust module.

PyPy also used 314 to 325 MB of memory for this job against 135 to 142 MB on CPython, and it implements Python 3.11.

Three options I didn't test, because each changes more than the runtime:

- numpy or Polars. If the job can be written as operations on whole columns, the loop moves into compiled code. It is a rewrite of the logic in the same language.
- Numba, a JIT for numeric functions. It fits loops over numbers, less so loops over dictionaries.
- More processes. Running the job in several processes uses several cores today, with the GIL. It multiplies memory.

## Decision

Find where the time goes first. If the request mostly waits, stop there: no runtime and no language changed the response time. If the time is in your own Python, fix the loop, then compile the hot module with mypyc and stay on CPython. Use PyPy when the job is pure Python and runs as its own process, like a batch worker, and its packages install. Move the hot function to Rust when you have to stay on CPython and need more than mypyc gives: 23x against 3.4x. Against PyPy it gained only 0.03 s here, because the function still reads Python objects. Consider the Rust migration only if PyPy is clearly not enough and you can show it with numbers, not because Rust is trendy. A slow app does not depend only on the programming language, and switching to PyPy covers most cases. Leave the free-threaded build until you can test it on real cores.

## Trade-off

mypyc needs type hints and a compile step for each Python version. PyPy gives the biggest gain inside Python and takes the most away: most compiled packages, more than twice the memory, and the newest Python features. Rust adds a second language and a build for every platform you deploy to, and it rules PyPy out. A full rewrite gives the most and costs the most: every line of the service, and the Python libraries it uses. None of these helps a request that spends its time waiting.

## Principle

Find where the time goes before you change the runtime.

Where does your slowest Python path spend its time: computing, or waiting?

## How I tested

- AWS EC2 t3.small in eu-central-1, Intel Xeon Platinum 8259CL, 2 vCPU on one physical core, 2 GB, Ubuntu 26.04. CPython 3.12.13, 3.14.5 and 3.14.5t, PyPy 3.11 (PyPy 8.0.1), Rust 1.100 with PyO3 0.30, mypy 2.4, Cython 3.3, orjson 3.13.
- The CPU job: one cold run, then five runs, and the median of the five. Everything ran twice, and the ranges are the two runs. The fixed-loop Rust number comes from a second server of the same type five days later, compared with its own start (3.83 to 3.86 s). The standalone Rust program ran on a third one the same day, also against its own start (3.86 to 4.08 s). It has no dependencies and builds its orders with the same generator as the Python code. The Rust API ran on a fourth server, next to CPython 3.12 and the free-threaded build in the same run; it is built like the Python one, with a thread per request, and returns the same bytes. Times depend on the machine; compare the ratios, not the seconds.
- The API: Python's built-in threaded HTTP server, so it runs on every runtime. The load is open-loop: requests go out on schedule even when earlier ones haven't returned, and response time counts from the scheduled moment. Each level ran for 20 seconds after a warm-up.

## What the test doesn't cover

- More than one physical core. The free-threaded build needs real cores to show a gain.
- A real database and an async framework. The wait was simulated, and the server was thread per request.
- Packages built from source on PyPy. Only prebuilt wheels were tried.
- A different data layout for the Rust function. It reads Python dictionaries. Passing the orders as arrays would cut the border cost, and it would change the calling code too.
- A Rust service with a real framework. The Rust API in this test uses only the standard library, like the Python one.
- Why the free-threaded build failed requests on one server and only slowed down on the other. Both were the same instance type with the same versions.

## Words used here

- **CPython.** The standard Python from python.org. When people say Python, they usually mean this.
- **Runtime.** The program that runs your Python code: CPython, PyPy.
- **JIT.** A compiler that turns the busiest code into machine code while the program runs.
- **GIL.** The lock in CPython that lets one thread run Python code at a time.
- **Free-threaded build.** CPython without the GIL, written 3.14t.
- **Wheel.** A prebuilt package that installs without compiling.
- **C extension.** A package part written in C, or in Rust, that CPython loads directly.
- **Median.** Half of the requests were faster than this value.

Code and full results: https://github.com/archemist-dev/labs/tree/main/10-python-runtimes

Credit: Python documentation (PEP 703 and PEP 744), PyPy, mypyc, Cython, PyO3 and orjson documentation. The test, words and numbers are mine.
