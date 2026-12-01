const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const sentiment = require("../sentiment.js");

test("thread shows separate lines under the body and refreshes only comment sentiment", async () => {
  class Element {
    constructor(className = "", text = "") {
      this.className = className;
      this.textContent = text;
      this.children = [];
      this.dataset = {};
      this.isConnected = true;
      this.classList = { toggle() {} };
    }
    appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
    insertAdjacentElement(_where, child) { return this.parentElement.appendChild(child); }
    getClientRects() { return [1]; }
    getAttribute(name) { return name === "post-title" ? this.title : null; }
    setAttribute() {}
    closest(selector) {
      if (selector === ".rsa-thread-results") {
        for (let parent = this.parentElement; parent; parent = parent.parentElement) {
          if (parent.className === "rsa-thread-results") return parent;
        }
      }
      return null;
    }
    querySelectorAll(selector) {
      if (selector.includes('[slot="text-body"]')) return this.body ? [this.body] : [];
      if (selector.includes('[slot="comment"]')) return this.commentBody ? [this.commentBody] : [];
      const descendants = this.children.flatMap((child) => [child, ...child.querySelectorAll("*")]);
      if (selector === "*") return descendants;
      if (selector === ".rsa-thread-results" || selector === ".rsa-sentiment-badge") {
        return descendants.filter((child) => child.className === selector.slice(1));
      }
      const kind = selector.match(/^\[data-kind="(post|comments)"\]$/)?.[1];
      return kind ? descendants.filter((child) => child.dataset.kind === kind) : [];
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  const post = new Element();
  post.title = "Awful broken update";
  post.body = post.appendChild(new Element("body", "The service is terrible."));
  const comments = [];
  let observerCallback;
  let postCalls = 0;
  const context = {
    location: { href: "https://www.reddit.com/r/example/comments/abc123/topic/", pathname: "/r/example/comments/abc123/topic/" },
    window: { addEventListener() {} },
    document: {
      documentElement: {},
      querySelectorAll(selector) {
        if (selector.includes("shreddit-post")) return [post];
        if (selector.includes("shreddit-comment")) return comments;
        return [];
      },
      createElement: (tag) => new Element(tag)
    },
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class { constructor(callback) { observerCallback = callback; } observe() {} },
    RedditSentiment: {
      analyzePost(input) { postCalls += 1; return sentiment.analyzePost(input); },
      analyzeComments: sentiment.analyzeComments
    },
    RedditJevQueue: { create: () => ({ enqueue() {}, prune() {}, clear() {} }) },
    chrome: { storage: {
      sync: { get(_defaults, callback) { callback({ enabled: true, analysisMode: "local" }); } },
      onChanged: { addListener() {} }
    } },
    setTimeout: (callback) => setTimeout(callback, 0),
    setInterval() {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../content.js"), "utf8"), context);
  await new Promise((resolve) => setTimeout(resolve, 25));
  const results = post.querySelector(".rsa-thread-results");
  assert.ok(results);
  assert.equal(results.parentElement, post);
  assert.match(results.querySelector('[data-kind="post"]').textContent, /Post Sentiment: Negative/);
  assert.match(results.querySelector('[data-kind="comments"]').textContent, /Comment Sentiment: No comments yet/);

  const comment = new Element();
  comment.commentBody = comment.appendChild(new Element("comment-body", "I love the excellent and helpful new experience."));
  comments.push(comment);
  observerCallback([{ type: "childList", target: post, addedNodes: [comment], removedNodes: [] }]);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.match(results.querySelector('[data-kind="post"]').textContent, /Post Sentiment: Negative/);
  assert.match(results.querySelector('[data-kind="comments"]').textContent, /Comment Sentiment: Positive/);
  assert.equal(postCalls, 1);
});
