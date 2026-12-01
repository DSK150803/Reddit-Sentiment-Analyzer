const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { create } = require("../jev-queue.js");

function waitFor(predicate, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    function check() {
      if (predicate()) resolve();
      else if (Date.now() >= deadline) reject(new Error("Timed out waiting for queue"));
      else setTimeout(check, 5);
    }
    check();
  });
}

test("processes more than ten feed posts with bounded concurrency", async () => {
  let active = 0;
  let peak = 0;
  const completed = [];
  const queue = create({
    minIntervalMs: 0,
    settleMs: 0,
    isCurrent: () => true,
    onSuccess: (job) => completed.push(job.payload.id),
    request: async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { ok: true, result: { label: "Neutral", confidence: 0.9 } };
    }
  });
  try {
    for (let id = 0; id < 15; id += 1) queue.enqueue({ id }, String(id), { id }, { pageUrl: "feed" });
    await waitFor(() => completed.length === 15);
    assert.equal(new Set(completed).size, 15);
    assert.ok(peak <= 2);
  } finally {
    queue.clear();
  }
});

test("deduplicates repeated scans and marks Jev success only after a reply", async () => {
  const post = {};
  let calls = 0;
  const queue = create({
    minIntervalMs: 0,
    settleMs: 0,
    retryDelays: [20],
    isCurrent: () => true,
    onSuccess: () => {},
    request: async () => {
      calls += 1;
      return calls === 1 ? { ok: false, reason: "temporary" } :
        { ok: true, result: { label: "Negative", confidence: 0.8 } };
    }
  });
  try {
    queue.enqueue(post, "same", { title: "Post" }, { pageUrl: "feed" });
    queue.enqueue(post, "same", { title: "Post" }, { pageUrl: "feed" });
    await waitFor(() => calls === 1 && queue.statusFor(post) === "retry");
    assert.notEqual(queue.statusFor(post), "succeeded");
    await waitFor(() => queue.statusFor(post) === "succeeded");
    queue.enqueue(post, "same", { title: "Post" }, { pageUrl: "feed" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls, 2);
  } finally {
    queue.clear();
  }
});

test("ignores an outdated result when a post changes before Jev replies", async () => {
  const post = {};
  let resolveOld;
  const results = [];
  const queue = create({
    maxConcurrent: 1,
    minIntervalMs: 0,
    settleMs: 0,
    isCurrent: () => true,
    onSuccess: (job) => results.push(job.signature),
    request: (payload) => payload.version === "old"
      ? new Promise((resolve) => { resolveOld = resolve; })
      : Promise.resolve({ ok: true, result: { label: "Positive", confidence: 0.9 } })
  });
  try {
    queue.enqueue(post, "old", { version: "old" }, { pageUrl: "feed" });
    await waitFor(() => Boolean(resolveOld));
    queue.enqueue(post, "new", { version: "new" }, { pageUrl: "feed" });
    resolveOld({ ok: true, result: { label: "Negative", confidence: 0.9 } });
    await waitFor(() => results.length === 1);
    assert.deepEqual(results, ["new"]);
  } finally {
    queue.clear();
  }
});

test("a daily-limit response pauses queued posts instead of repeatedly calling the backend", async () => {
  let calls = 0;
  const first = {};
  const second = {};
  const queue = create({
    maxConcurrent: 1,
    minIntervalMs: 0,
    settleMs: 0,
    isCurrent: () => true,
    onSuccess: () => {},
    request: async () => {
      calls += 1;
      return { ok: false, reason: "daily-limit" };
    }
  });
  try {
    queue.enqueue(first, "first", {}, { pageUrl: "feed" });
    queue.enqueue(second, "second", {}, { pageUrl: "feed" });
    await waitFor(() => queue.statusFor(first) === "retry");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls, 1);
    assert.equal(queue.statusFor(second), "queued");
  } finally {
    queue.clear();
  }
});

test("Jev mode queues every feed post without calling the local scorer", async () => {
  const posts = Array.from({ length: 15 }, (_, index) => ({
    title: `Post ${index}`,
    badge: null,
    isConnected: true,
    parentElement: null,
    closest: () => null,
    getClientRects: () => [1],
    getAttribute(name) { return name === "post-title" ? this.title : null; },
    querySelectorAll: () => [],
    querySelector(selector) { return selector === ".rsa-sentiment-badge" ? this.badge : null; },
    insertAdjacentElement(_position, badge) { this.badge = badge; badge.isConnected = true; }
  }));
  const enqueued = [];
  let queueOptions;
  let localCalls = 0;
  const listeners = {};
  const context = {
    location: { href: "https://www.reddit.com/", pathname: "/" },
    window: { addEventListener(type, callback) { listeners[type] = callback; } },
    document: {
      documentElement: {},
      querySelectorAll(selector) { return selector.includes("shreddit-post") ? posts : []; },
      createElement() {
        return {
          dataset: {},
          classList: { toggle() {} },
          setAttribute() {},
          isConnected: false
        };
      }
    },
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class { observe() {} },
    RedditSentiment: { analyzePost: () => { localCalls += 1; return { label: "Neutral" }; } },
    RedditJevQueue: {
      create(options) {
        queueOptions = options;
        return {
          enqueue: (...args) => enqueued.push(args),
          prune() {},
          clear() {}
        };
      }
    },
    chrome: {
      runtime: { sendMessage() {} },
      storage: {
        sync: { get(_defaults, callback) { callback({ enabled: true, analysisMode: "jev" }); } },
        onChanged: { addListener() {} }
      }
    },
    setTimeout: (callback) => setTimeout(callback, 0),
    setInterval() {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../content.js"), "utf8"), context);
  await waitFor(() => enqueued.length === 15);
  assert.equal(localCalls, 0);
  assert.equal(posts[14].badge.textContent, "Pending | Jev AI");
  assert.equal(posts[14].badge.dataset.source, "jev");

  queueOptions.onFailure({ key: posts[13], context: { thread: false } }, "temporary");
  assert.equal(posts[13].badge.textContent, "Error | Jev AI");
  assert.equal(posts[13].badge.dataset.sentiment, "error");
  assert.equal(localCalls, 0);
  queueOptions.onSuccess({ key: posts[13], context: { thread: false } }, { post: { label: "Positive", confidence: 0.7 }, comments: null });
  assert.equal(posts[13].badge.textContent, "Positive | Jev AI");

  queueOptions.onSuccess({ key: posts[14], context: { thread: false } }, { post: { label: "Negative", confidence: 0.2 }, comments: null });
  assert.equal(posts[14].badge.textContent, "Negative | Jev AI");
  assert.match(posts[14].badge.title, /Source: Jev AI/);
  assert.equal(localCalls, 0);

  posts[14].badge.isConnected = false;
  posts[14].badge = null;
  listeners.popstate();
  await waitFor(() => posts[14].badge?.isConnected);
  assert.equal(posts[14].badge.textContent, "Negative | Jev AI");
  assert.equal(enqueued.filter(([post]) => post === posts[14]).length, 1);
  assert.equal(localCalls, 0);
});

test("switching between Local and Jev replaces the badge with the selected provider", async () => {
  let localCalls = 0;
  let queued = 0;
  let storageChanged;
  const post = {
    isConnected: true,
    parentElement: null,
    closest: () => null,
    getClientRects: () => [1],
    getAttribute: () => "A post",
    querySelectorAll: () => [],
    querySelector(selector) { return selector === ".rsa-sentiment-badge" ? this.badge : null; },
    insertAdjacentElement(_position, badge) { this.badge = badge; badge.isConnected = true; }
  };
  const context = {
    location: { href: "https://www.reddit.com/", pathname: "/" },
    window: { addEventListener() {} },
    document: {
      documentElement: {},
      querySelectorAll(selector) { return selector.includes("shreddit-post") ? [post] : []; },
      createElement() { return { dataset: {}, classList: { toggle() {} }, setAttribute() {}, isConnected: false }; }
    },
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class { observe() {} },
    RedditSentiment: { analyzePost: () => { localCalls += 1; return { label: "Neutral" }; } },
    RedditJevQueue: { create: () => ({ enqueue() { queued += 1; }, prune() {}, clear() {} }) },
    chrome: {
      runtime: { sendMessage() {} },
      storage: {
        sync: { get(_defaults, callback) { callback({ enabled: true, analysisMode: "local" }); } },
        onChanged: { addListener(callback) { storageChanged = callback; } }
      }
    },
    setTimeout: (callback) => setTimeout(callback, 0),
    setInterval() {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../content.js"), "utf8"), context);
  await waitFor(() => Boolean(post.badge));
  assert.equal(localCalls, 1);
  assert.equal(queued, 0);
  assert.equal(post.badge.textContent, "Neutral | Local");

  storageChanged({ analysisMode: { newValue: "jev" }, modeRevision: { newValue: 1 } }, "sync");
  await waitFor(() => post.badge.textContent === "Pending | Jev AI");
  assert.equal(localCalls, 1);
  assert.equal(queued, 1);

  storageChanged({ analysisMode: { newValue: "local" }, modeRevision: { newValue: 2 } }, "sync");
  await waitFor(() => post.badge.textContent === "Neutral | Local");
  assert.equal(localCalls, 2);
});
