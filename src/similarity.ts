/**
 * Cosine similarity: how closely two vectors point in the same direction.
 * 1 = same direction, 0 = unrelated, -1 = opposite. LanceDB computes the same
 * number inside the database; this plain version is the reference the tests
 * compare it against.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new Error("vectors must have the same length");
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** LanceDB reports cosine *distance* (0 = identical); the app shows similarity. */
export function distanceToScore(distance: number): number {
  return 1 - distance;
}
