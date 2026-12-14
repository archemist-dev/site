---
title: "CloudFront Made a Far User 3x Faster. One Default Undid It."
description: "A server in Frankfurt answers an order request in 4.8 ms. A user in Sydney waits 790 ms for that answer, and the server's dashboard shows only the 4.8 ms."
pubDate: "2026-12-14"
pillar: "under-the-hood"
cover: "./cover.png"
coverDark: "./cover-dark.png"
coverAlt: "Amazon CloudFront and Cloudflare logos. The server answers in 4.8 ms. The user waits 790 ms: 3 round trips across the planet. Through CloudFront 260 ms; at its 5 s default 760 ms. On the right, a dotted globe seen from the south, with three paths arching from a user in Sydney to a server in Frankfurt, labelled TCP, TLS and request."
linkedin: "https://www.linkedin.com/pulse/cloudfront-made-far-user-3x-faster-one-default-undid-javlon-tulkinov-i7q1f"
labs: "https://github.com/archemist-dev/labs/tree/main/11-edge-handshake"
draft: false
---

A server in Frankfurt answers an order request in 4.8 ms. A user in Sydney waits 790 ms for that answer, and the server's dashboard shows only the 4.8 ms.

The usual advice is to put an edge in front of the server, Cloudflare or AWS CloudFront, so the connection is set up close to the user. I tested it from Sydney and from London, with the free steps first. CloudFront cut the Sydney request from 790 ms to 260 ms. Then I sent one request every 10 seconds, and the same CloudFront took 760 ms, because of one default timeout. A second test shows the same kind of timeout one layer further in, where it turns into 502 errors that the app never logs.

## The test

One HTTPS endpoint runs on an AWS EC2 t3.micro in Frankfurt. It returns the same 462-byte order after 4.8 ms of fixed work. Two clients of the same size call it, one from Sydney and one from London, and time every stage: the DNS lookup, the TCP connection, the TLS handshake and the wait for the first byte.

Every row is 100 requests, and every row ran twice. The numbers are the [p50](https://archemist.dev/articles/response-time/), the time that half of the requests beat. Caching is off at both edges. An order is personal and can't be served from a cache, so every request has to reach the server in Frankfurt. A file that can be cached is the easy case for an edge, and it is not what this test is about.

## Where 790 ms goes

One round trip between Sydney and Frankfurt takes about 261 ms. A new HTTPS connection needs three of them before the answer arrives. The TCP connection took 261 ms. The TLS 1.3 handshake, which agrees on the encryption, took 265 ms. The request and its answer took 266 ms, and the server's 4.8 ms of work is inside that last number. These three are from the first run, which took 793 ms in total; the second run took 790 ms.

So the code is under 1% of what the user waits for.

## Step 1: keep the connection

A connection that is already open skips the first two round trips. On a reused connection the same request from Sydney took 254 to 267 ms.

This step costs nothing. A browser reuses connections for you. A backend client often does not: in Python, `requests.get()` opens a new connection on every call, and a `Session` or one shared client with a [connection pool](https://archemist.dev/articles/cold-cache/) keeps it open.

## Step 2: TLS 1.3

TLS 1.2 needs two round trips for its handshake and TLS 1.3 needs one. With the server limited to TLS 1.2, a new connection from Sydney took 1,053 ms. With TLS 1.3 it took 790 ms. That is 263 ms for one line of server configuration.

## Step 3: an edge near the user

An edge is a server of the provider that sits close to the user. The user's TCP and TLS setup ends there, and the edge passes the request to your server over a connection it keeps open.

From Sydney both providers answered from a Sydney location, and the setup that took 526 ms direct took under 10 ms. Through CloudFront a new connection took 260 ms in both runs. Through Cloudflare's free plan it took 348 to 358 ms.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/edge-handshake/1-ladder.png">
<img src="/articles/edge-handshake/1-ladder-light.png" alt="Sydney to Frankfurt, one request: p50 of the whole request, two runs, server work 4.8 ms. On the server, new connection: direct with TLS 1.2 1,053 ms; direct with TLS 1.3 790 ms. An edge near the user, new connection: Cloudflare free plan 348 to 358 ms; CloudFront 260 ms. Connection already open, no setup at all: direct, reused 254 to 267 ms.">
</picture>

Neither edge beat the reused direct connection from step 1. A request that can't be cached still has to travel to Frankfurt and back once, and an edge does not remove that trip. What the edge removes is the setup, for every user who arrives without a connection, such as a first page load or a mobile app that was just opened.

Cloudflare was slower than CloudFront between the edge and the server, 345 ms against 256 ms. Two things favor CloudFront here and neither is a verdict on the providers. The server runs on AWS, so CloudFront reaches it over AWS's own network. And Cloudflare was on its free plan, without its paid route optimization (Argo Smart Routing), which I did not test. Cloudflare's slow requests were also slower. The p99, the time that 99 of 100 requests beat, was 1,333 and 1,685 ms through Cloudflare and 363 and 294 ms through CloudFront.

## Near users get little

From London a round trip to Frankfurt is about 12 ms, so there is little setup to remove. A new direct connection took 47 ms. CloudFront took 23 to 25 ms. Cloudflare's free plan took 60 to 79 ms, which is slower than no edge at all.

On a reused connection the direct path took 17 ms, CloudFront 18 to 19 ms and Cloudflare 27 to 44 ms.

## HTTP/3 had nothing left to save at the edge

HTTP/3 does the TCP and TLS setup in one round trip. Once that round trip goes to an edge 1 ms away, there is almost nothing left to save. From Sydney a new HTTP/3 connection took 272 ms through CloudFront and 359 to 372 ms through Cloudflare, no faster than the HTTP/1.1 numbers in step 3. The HTTP/3 client in this test is written in Python and spends about 15 ms of its own on each handshake, so HTTP/3 may be level with HTTP/1.1 here, and it is not ahead.

0-RTT lets a returning client send its request in the first packet. Cloudflare accepted it on all 100 requests, and they took 344 to 351 ms, 16 to 21 ms less than a new HTTP/3 connection. CloudFront accepted none. A request sent this way can be recorded and sent again by an attacker, so it is for requests that are safe to repeat.

On the direct path HTTP/3 would save a full 261 ms round trip. My server speaks HTTP/1.1 only, so that case is not tested.

## The default that gives it back

The numbers so far come from busy traffic: each request was sent 100 ms after the answer to the one before. Then I sent one request every 10 seconds.

Through CloudFront the Sydney request now took 760 ms on a new connection and 753 ms on a connection the client had kept open. The edge has its own connection to the server, and CloudFront closes it after 5 seconds without traffic. This is its origin keep-alive timeout, and 5 seconds is the default. After that the edge has to connect to Frankfurt again, and the user waits for those round trips whatever the user's own connection looks like.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/edge-handshake/2-round-trips.png">
<img src="/articles/edge-handshake/2-round-trips-light.png" alt="Where the round trips go. One round trip from Sydney to Frankfurt is about 261 ms. Direct, new connection, 790 ms: three long round trips from the user to the server, for TCP, TLS and the request. Through an edge whose connection is open, 260 ms: two short round trips to the edge in Sydney for TCP and TLS, then one long trip for the request. Quiet traffic at the edge default, connection closed after 5 s idle, 760 ms: two short trips to the edge, then three long trips from the edge to the server.">
</picture>

I raised the timeout to 60 seconds and ran it again. Quiet traffic from Sydney took 273 ms, and busy traffic in the same run took 273 ms too (this run was later in the day, and CloudFront's path was 12 ms slower than in step 3). From London it went from 50 ms to 23 to 25 ms. Cloudflare needed no change: it stayed at 347 to 353 ms from Sydney with a request every 10 seconds.

I tested one gap, 10 seconds, from two locations, so I can't say at which gap the slow path starts. My assumption is that each edge location keeps its own connections to your server. If that holds, a service with steady traffic overall can still send one location a request every few seconds, and those users get the slow path.

One warning before you raise it. The server has to keep idle connections longer than the edge does. If CloudFront holds a connection for 60 seconds and your server closes it after 5, you have built the mismatch from the next section. My test server never closes an idle connection, so this is reasoning from the second test, not a measurement.

## The same mismatch, one layer in

This part is a second test, on the Frankfurt server alone.

502 errors were seen at nginx at peak hours. The app's own logs showed nothing wrong. More resources were added, the errors went away, and the cause was never found. A 502 from a proxy means the app closed or refused a connection, and the test found three ways to get there. Each one leaves a different line in nginx's error log.

The first is an idle connection, and it has the same shape as the CloudFront default. nginx can keep connections to the app open and reuse them, and it keeps an idle one for 60 seconds. The app server in the test, uvicorn, closes an idle connection after 5 seconds. A request that nginx sends at the moment the app closes its side is lost.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/articles/edge-handshake/3-who-closes-first.png">
<img src="/articles/edge-handshake/3-who-closes-first-light.png" alt="Who closes the connection first: one idle connection, two timeouts, 123 request pairs around 5 s, two runs. Left, the app closes first: the proxy keeps the connection 60 s (keepalive_timeout), the app closes it at 5 s (--timeout-keep-alive); a request at 5.000 s gets a 502 and the app saw nothing. Through nginx 2 of 123 POSTs returned 502, through an AWS load balancer 9 of 123. Right, the proxy closes first: proxy 60 s, app 75 s; every request answered with 201; 0 of 123 through nginx and through the load balancer.">
</picture>

I sent 123 pairs of requests with a pause between them, and moved the pause in steps of half a millisecond around 5 seconds. In both runs 2 of the 123 POST requests came back as 502, at a pause of 5,000 to 5,001 ms. The app counted 244 of the 246 requests. It never saw the two that failed, so its logs had nothing to show.

No GET failed. nginx sends a failed GET again on a new connection. It does not repeat a POST, because a POST may not be [safe to send twice](https://archemist.dev/articles/saga-compensation/). An AWS load balancer in front of the same app, with its idle timeout at 60 seconds, returned 502 for 9 of 123 POSTs in both runs and for 4 to 7 of 123 GETs.

With the app's keep-alive timeout at 75 seconds, above the proxy's 60, there were no 502s in any run at the same pauses, through nginx or the load balancer. The proxy now closes the connection first, at 60 seconds, and the side that closes is the side that sends, so it does not send into a closed connection. I did not sweep the pause around 60 seconds to confirm that. nginx as installed does not reuse connections to the app at all, and it had none either.

The pause was aimed at the timeout on purpose. The test shows the window exists, about 1 ms wide with nginx on the same machine and a few milliseconds wide through the load balancer. It does not show how often real traffic lands in it.

The second cause is load. 3,000 clients sent requests for 20 seconds to one app process, with the clients on the same small server. That is far more than it can answer, and the setup is there to show the log line, not how much a tuned server can take. In 4 of 7 attempts nginx returned 502s, and in three of those between 78% and 81% of all requests failed. In the other three attempts every request was answered. The settings were the same each time, and I can't say what makes it start failing.

The third is a dead process. I killed the app twice under the same load and restarted it a second later, as a supervisor does after the kernel ends a process that ran out of memory. 12,046 of 17,710 requests returned 502 in the first run and 12,127 of 17,920 in the second.

The error log tells the three apart:

- `upstream prematurely closed connection` or `recv() failed (104: Connection reset by peer)`, a few at a time and at any hour: an idle connection the app had closed.
- `connect() failed (11: Resource temporarily unavailable)`, in thousands: the app's queue for new connections is full.
- `connect() failed (111: Connection refused)`, in thousands: the app process is not there.

## Decision

Reuse connections and turn on TLS 1.3 first. Both are free and add no vendor.

Put an edge in front when users far from the server open new connections. On CloudFront, set the origin keep-alive timeout to 60 seconds on the same day, with the server's own timeout above it, or quiet traffic gets the slow path back.

Behind any proxy that reuses connections, set the app's keep-alive timeout above the proxy's idle timeout. And before adding resources for a 502, read the proxy's error line.

## Trade-off

The edge decrypts your traffic, and it is one more vendor and one more bill. It does nothing for a connection that is already open, a slow query or slow code. Near users gained little, and through Cloudflare's free plan they were slower than direct.

At 100 requests a second, which is about 259 million requests a month, CloudFront's pay-as-you-go list price for HTTPS requests comes to about $260 a month, or about $3,100 a year, before data transfer. That assumes every request is billed at about $0.01 per 10,000, the US and Europe rate; requests from other regions cost more, and the first 10 million a month are free. Cloudflare's free plan, which took Sydney from 790 ms to about 350 ms, costs nothing.

Longer keep-alive timeouts hold more idle connections open on the server. A second copy of the server in the far region would remove the last long round trip as well. It costs far more to run, and I did not test it.

## Principle

A reused connection is only as good as the shortest timeout on its path.

## How I tested

The server and both clients are AWS EC2 t3.micro instances: Frankfurt (eu-central-1), Sydney (ap-southeast-2) and London (eu-west-2), Intel Xeon Platinum 8259CL and 8175M, Ubuntu 26.04. Cloudflare is the free plan with HTTP/3 on; CloudFront has caching off and all edge locations. The 502 test uses nginx 1.28.3 and uvicorn 0.56.0. The client speaks HTTP/1.1 on every path except the HTTP/3 rows; HTTP/2 needs the same setup round trips. Every row ran twice and both runs are in the repository.

## What the test doesn't cover

- How often the idle-connection 502 happens under real traffic.
- HTTP/3 and 0-RTT without an edge.
- Paid Cloudflare plans and Argo Smart Routing.
- AWS Global Accelerator, the AWS product for requests that can't be cached.
- More than two client locations, and a second server region.
- Gaps other than 10 seconds between requests, and the 502 sweep around 60 seconds after the fix.
- Why the same peak load gave 502s in 4 attempts and none in 3.

## Words used here

- **Round trip.** One packet to the server and its answer back.
- **TLS handshake.** The exchange that sets up the encryption before any request is sent.
- **Edge.** A provider's server close to the user that takes the connection and passes the request on.
- **Origin.** Your own server, as the edge sees it.
- **Keep-alive timeout.** How long one side keeps an idle connection open before closing it.
- **502.** The proxy's answer when the app behind it closed or refused the connection.

Which proxy sits in front of your app, and do you know both of its timeouts?

Code and full results: https://github.com/archemist-dev/labs/tree/main/11-edge-handshake

Credit: Cloudflare, AWS CloudFront, AWS Elastic Load Balancing, nginx, uvicorn and Python requests documentation. The test, words and numbers are mine.
