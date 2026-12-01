const test = require("node:test");
const assert = require("node:assert/strict");
const sentiment = require("../sentiment.js");

test("classifies clear positive, negative, and mixed posts", () => {
  assert.equal(sentiment.analyze({ title: "This is amazing and wonderful" }).label, "Positive");
  assert.equal(sentiment.analyze({ title: "Awful broken service" }).label, "Negative");
  assert.equal(sentiment.analyze({ title: "A question about the update" }).label, "Neutral");
  assert.equal(sentiment.analyze({ title: "Good and bad news" }).label, "Neutral");
});

test("handles negation and contrast", () => {
  assert.equal(sentiment.analyze({ title: "This is not good" }).label, "Negative");
  assert.equal(sentiment.analyze({ title: "This is not bad" }).label, "Positive");
  assert.equal(sentiment.analyze({ title: "Not good but amazing" }).label, "Neutral");
});

test("post sentiment ignores comments and comment sentiment ignores the post", () => {
  const title = "Awful broken update";
  const comments = [
    "The update is excellent and genuinely helpful for my workflow.",
    "I love how smooth and reliable this feels now."
  ];
  assert.equal(sentiment.analyzePost({ title }).label, "Negative");
  assert.equal(sentiment.analyzePost({ title, comments }).label, "Negative");
  const result = sentiment.analyzeComments(comments);
  assert.equal(result.label, "Positive");
  assert.equal(result.commentsUsed, 2);
  assert.equal(sentiment.analyzeComments(["Thanks", "LOL", "Okay"]).label, "Neutral");
  assert.equal(sentiment.analyzeComments(comments).label,
    sentiment.analyzeComments(comments, { title }).label);
});

test("works when body or comments are missing", () => {
  assert.equal(sentiment.analyze({ title: "Great news" }).label, "Positive");
  assert.equal(sentiment.analyze().label, "Neutral");
});
