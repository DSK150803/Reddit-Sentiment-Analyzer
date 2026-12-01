/* Small, deterministic English lexicon. Nothing leaves the browser. */
(() => {
  "use strict";

  const positive = `amazing awesome beautiful best better brilliant calm celebrate celebrated cheerful clear comfort comfortable delight delighted delightful enjoy enjoyed enjoying excellent exciting excited fantastic favorite favourable favorable fun glad good great happy helpful hope hopeful impressed impressive improve improved improvement inspiring interesting kind like liked love loved lovely nice optimistic perfect pleased positive recommend recommended refreshing relief relieved reliable safe satisfied smooth solid success successful supportive thankful thanks thoughtful thrilled useful valuable welcome win wonderful worth`.split(" ");
  const negative = `angry annoying awful bad broken confusing corrupt creepy crisis cruel dangerous deceive deceptive delay delayed disappointing disappointed disaster disgusting dislike disliked distress dreadful embarrassing error fail failed failing failure fear fearful frustrating frustrated grief gross harm harmful hate hated horrible hopeless hurt issue irritating lie lost miserable misleading negative nightmare painful poor problem regret sad scary shame shocking sick slow stressful terrible toxic trash trouble ugly unfair unhappy unsafe useless waste weak worse worst worry worried wrong`.split(" ");
  const lexicon = new Map([
    ...positive.map((word) => [word, 1]),
    ...negative.map((word) => [word, -1])
  ]);
  const negations = new Set(["no", "not", "never", "neither", "nor", "nothing", "hardly", "barely", "isn't", "wasn't", "aren't", "weren't", "don't", "doesn't", "didn't", "can't", "cannot", "couldn't", "won't", "wouldn't", "shouldn't"]);
  const intensifiers = new Set(["very", "really", "extremely", "super", "incredibly", "absolutely", "so"]);
  const weakComments = new Set(["thanks", "thank you", "okay", "ok", "lol", "lmao", "yes", "no", "same", "this", "agreed", "nice", "great", "good", "bad", "wow"]);

  function scoreText(value) {
    const text = String(value || "").normalize("NFKC").toLowerCase();
    const words = text.match(/[\p{L}]+(?:['’][\p{L}]+)?/gu) || [];
    let total = 0;
    let evidence = 0;

    for (let index = 0; index < words.length; index += 1) {
      const word = words[index].replace("’", "'");
      const valence = lexicon.get(word);
      if (!valence) continue;

      const context = words.slice(Math.max(0, index - 3), index).map((item) => item.replace("’", "'"));
      const contrast = Math.max(context.lastIndexOf("but"), context.lastIndexOf("however"), context.lastIndexOf("though"), context.lastIndexOf("yet"));
      if (contrast >= 0) context.splice(0, contrast + 1);
      const negated = context.filter((item) => negations.has(item)).length % 2 === 1;
      const emphasis = context.some((item) => intensifiers.has(item)) ? 1.25 : 1;
      total += valence * (negated ? -0.85 : 1) * emphasis;
      evidence += emphasis;
    }

    // Emoji are useful in short titles and comments, while remaining low weight.
    for (const match of text.matchAll(/[😀😃😄😁😊😍👍❤️😢😭😡👎]/gu)) {
      total += /[😀😃😄😁😊😍👍❤️]/u.test(match[0]) ? 0.75 : -0.75;
      evidence += 0.75;
    }

    return { score: evidence ? total / evidence : 0, evidence, words: words.length };
  }

  function isMeaningfulComment(text) {
    const normalized = String(text || "").trim().toLowerCase().replace(/[.!?\s]+$/g, "");
    if (!normalized || weakComments.has(normalized)) return false;
    return (normalized.match(/[\p{L}]+/gu) || []).length >= 5;
  }

  function classify(score) {
    if (score > 0.18) return "Positive";
    if (score < -0.18) return "Negative";
    return "Neutral";
  }

  function analyzePost({ title = "", body = "" } = {}) {
    const titleResult = scoreText(title);
    const bodyResult = scoreText(body);
    const score = (titleResult.score * 2.5 + bodyResult.score * 1.5) / 4;
    return { label: classify(score), score };
  }

  function analyzeComments(comments = []) {
    let weightedScore = 0;
    let commentWeight = 0;
    let commentsUsed = 0;

    for (const comment of comments.slice(0, 60)) {
      if (!isMeaningfulComment(comment)) continue;
      const result = scoreText(comment);
      if (!result.evidence) continue;
      const weight = Math.min(1.4, 0.55 + result.words / 35);
      weightedScore += result.score * weight;
      commentWeight += weight;
      commentsUsed += 1;
    }

    const score = commentWeight ? weightedScore / commentWeight : 0;
    return { label: classify(score), score, commentsUsed };
  }

  const api = { analyze: analyzePost, analyzePost, analyzeComments, classify, isMeaningfulComment, scoreText };
  globalThis.RedditSentiment = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
