// Transparent, explainable feed ranking.
//
// Every big platform ranks your feed with a black-box model and never tells
// you why a post is on your screen. This is the opposite: a small, readable
// scoring function whose factors are returned alongside every post so the
// UI can show the user exactly why they're seeing it.
//
// Score = recency + engagement + affinity, each independently capped so no
// single factor can dominate, then summed. This is intentionally simple
// (logistic-style weighted sum) so it's auditable — and it's a natural spot
// to later swap in a trained model (e.g. logistic regression over the same
// features) without changing the explanation UI at all.

const HOUR = 1000 * 60 * 60;

function recencyScore(createdAt, now) {
  const ageHours = (now - createdAt) / HOUR;
  // Exponential decay, halves roughly every 12 hours.
  const score = Math.exp(-ageHours / 12);
  return Math.round(score * 100) / 100;
}

function engagementScore(likeCount, commentCount) {
  // Diminishing returns via log so viral posts don't totally dominate.
  const raw = Math.log2(1 + likeCount * 1 + commentCount * 2);
  const score = Math.min(raw / 6, 1); // normalize, cap at 1
  return Math.round(score * 100) / 100;
}

function affinityScore({ isFollowing, isSelf, authorReplyCountToViewer }) {
  if (isSelf) return 1;
  let score = 0;
  if (isFollowing) score += 0.6;
  if (authorReplyCountToViewer > 0) score += Math.min(authorReplyCountToViewer * 0.1, 0.4);
  return Math.round(Math.min(score, 1) * 100) / 100;
}

const WEIGHTS = { recency: 0.4, engagement: 0.3, affinity: 0.3 };

function scorePost(post, ctx) {
  const now = ctx.now || Date.now();
  const recency = recencyScore(post.created_at, now);
  const engagement = engagementScore(post.like_count, post.comment_count);
  const affinity = affinityScore(ctx);

  const total =
    recency * WEIGHTS.recency + engagement * WEIGHTS.engagement + affinity * WEIGHTS.affinity;

  const factors = [];
  if (recency > 0.5) factors.push({ label: 'Recent', weight: recency });
  if (engagement > 0.4) factors.push({ label: 'Popular right now', weight: engagement });
  if (affinity >= 0.6 && !ctx.isSelf) factors.push({ label: 'From someone you follow', weight: affinity });
  if (ctx.isSelf) factors.push({ label: 'Your post', weight: 1 });
  if (factors.length === 0) factors.push({ label: 'New', weight: recency });

  return {
    score: Math.round(total * 1000) / 1000,
    explain: { recency, engagement, affinity, weights: WEIGHTS, factors },
  };
}

module.exports = { scorePost };
