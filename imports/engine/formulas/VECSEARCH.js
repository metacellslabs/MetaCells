import { defineFormula } from './definition.js';
import { cosineSimilarity, getCachedTextEmbedding } from '../vector-search.js';

function firstScalar(value) {
  if (Array.isArray(value)) {
    if (!value.length) return '';
    return Array.isArray(value[0]) ? value[0][0] || '' : value[0] || '';
  }
  return value;
}

export default defineFormula({
  name: 'VECSEARCH',
  signature: 'VECSEARCH(region, value)',
  summary:
    'Returns the closest semantic match from a region using E5 embeddings and cosine similarity.',
  examples: [
    '`=VECSEARCH(@plans, "finance teams")`',
    '`=VECSEARCH(B2:C20, "hello")`',
  ],
  execute: ({ args, helpers, engine }) => {
    const matrix = helpers.toMatrix(args[0]);
    const query = String(firstScalar(args[1]) == null ? '' : firstScalar(args[1])).trim();

    if (!matrix.length || !query) return '';

    const queryEmbedding = getCachedTextEmbedding(
      engine && engine.storageService,
      query,
      'query',
    );
    if (!queryEmbedding || !queryEmbedding.length) {
      throw new Error('#VECTOR_EMBEDDING_MISSING');
    }

    let bestValue = '';
    let bestScore = -Infinity;

    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
      const row = Array.isArray(matrix[rowIndex])
        ? matrix[rowIndex]
        : [matrix[rowIndex]];
      for (let colIndex = 0; colIndex < row.length; colIndex += 1) {
        const candidate = String(row[colIndex] == null ? '' : row[colIndex]).trim();
        if (!candidate) continue;
        const candidateEmbedding = getCachedTextEmbedding(
          engine && engine.storageService,
          candidate,
          'passage',
        );
        if (!candidateEmbedding || !candidateEmbedding.length) {
          throw new Error('#VECTOR_EMBEDDING_MISSING');
        }
        const score = cosineSimilarity(
          queryEmbedding,
          candidateEmbedding,
        );
        if (score > bestScore) {
          bestScore = score;
          bestValue = candidate;
        }
      }
    }

    return bestValue;
  },
});
