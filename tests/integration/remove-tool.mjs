import assert from 'node:assert/strict'

// Callers explicitly choose the installation to remove. A stale browser must
// never fetch and submit a replacement review on a failed confirmation.
export async function reviewRemoval(api, id) {
  const review = await api('reviewToolRemoval', { id })
  assert.deepEqual(Object.keys(review).sort(), ['generation', 'id', 'reports'])
  assert.equal(review.id, id)
  assert.match(review.generation, /^[a-f0-9]{32}$/)
  assert.match(review.reports, /^(?:local-[a-f0-9]{32}(?:,local-[a-f0-9]{32}){0,63})?$/)
  return review
}

export async function removeTool(api, id) {
  const review = await reviewRemoval(api, id)
  await api('deleteTool', { ...review, decision: 'delete' })
}
