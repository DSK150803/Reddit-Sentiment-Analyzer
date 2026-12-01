/* Bounded, retryable Jev work queue for Reddit content scripts. */
(() => {
  "use strict";

  function create({
    request,
    onSuccess,
    onStart = () => {},
    onFailure = () => {},
    isCurrent,
    maxConcurrent = 2,
    minIntervalMs = 500,
    settleMs = 400,
    retryDelays = [3000, 15000, 60000, 300000],
    now = Date.now
  }) {
    const jobs = new Map();
    let active = 0;
    let lastStarted = -Infinity;
    let pausedUntil = 0;
    let timer = null;
    let wakeAt = Infinity;

    function scheduleAt(time) {
      if (!Number.isFinite(time) || (timer && wakeAt <= time)) return;
      if (timer) clearTimeout(timer);
      wakeAt = time;
      timer = setTimeout(() => {
        timer = null;
        wakeAt = Infinity;
        pump();
      }, Math.max(0, time - now()));
    }

    function retry(job, reason) {
      const currentTime = now();
      job.attempts += 1;
      job.status = "retry";
      if (reason === "daily-limit") {
        const date = new Date(currentTime);
        pausedUntil = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1) + 1000;
        job.readyAt = pausedUntil;
      } else if (reason === "auth") {
        pausedUntil = Infinity;
        job.readyAt = Infinity;
      } else {
        const delay = retryDelays[Math.min(job.attempts - 1, retryDelays.length - 1)];
        job.readyAt = currentTime + delay;
        pausedUntil = Math.max(pausedUntil, currentTime + Math.min(delay, 5000));
      }
    }

    function finish(job, reply) {
      active -= 1;
      if (jobs.get(job.key) !== job) {
        scheduleAt(now());
        return;
      }
      if (!isCurrent(job)) {
        jobs.delete(job.key);
      } else if (reply?.ok) {
        job.status = "succeeded";
        onSuccess(job, reply.result);
      } else {
        retry(job, reply?.reason);
        onFailure(job, reply?.reason || "temporary");
      }
      scheduleAt(now());
    }

    function start(job) {
      job.status = "inflight";
      active += 1;
      lastStarted = now();
      onStart(job);
      Promise.resolve()
        .then(() => request(job.payload))
        .then((reply) => finish(job, reply), () => finish(job, { ok: false }));
    }

    function pump() {
      if (active >= maxConcurrent) return;
      const currentTime = now();
      if (pausedUntil > currentTime) {
        scheduleAt(pausedUntil);
        return;
      }

      while (active < maxConcurrent) {
        let ready = null;
        let earliest = Infinity;
        for (const job of jobs.values()) {
          if (job.status !== "queued" && job.status !== "retry") continue;
          if (!isCurrent(job)) {
            jobs.delete(job.key);
            continue;
          }
          if (job.readyAt <= now()) {
            ready = job;
            break;
          }
          earliest = Math.min(earliest, job.readyAt);
        }
        if (!ready) {
          scheduleAt(earliest);
          return;
        }
        if (now() - lastStarted < minIntervalMs) {
          scheduleAt(lastStarted + minIntervalMs);
          return;
        }
        start(ready);
      }
    }

    function enqueue(key, signature, payload, context) {
      const contextKey = JSON.stringify(context);
      const previous = jobs.get(key);
      if (previous?.signature === signature && previous.contextKey === contextKey) return;
      const job = {
        key, signature, payload, context, contextKey,
        status: "queued", attempts: 0, readyAt: now() + settleMs
      };
      jobs.set(key, job);
      scheduleAt(job.readyAt);
    }

    function prune() {
      for (const job of jobs.values()) {
        if (!isCurrent(job)) jobs.delete(job.key);
      }
    }

    function clear() {
      jobs.clear();
      pausedUntil = 0;
      if (timer) clearTimeout(timer);
      timer = null;
      wakeAt = Infinity;
    }

    return { enqueue, prune, clear, statusFor: (key) => jobs.get(key)?.status };
  }

  const api = { create };
  globalThis.RedditJevQueue = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
