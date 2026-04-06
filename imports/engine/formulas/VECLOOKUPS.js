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
  name: 'VECLOOKUPS',
  signature: 'VECLOOKUPS(region, value, columnToReturn, [numberOfResults])',
  summary:
    'Ranks rows in a region by semantic similarity and spills values from the requested return column.',
  examples: [
    '`=VECLOOKUPS(@plans, "best for finance teams", 2, 5)`',
    '`=VECLOOKUPS(B2:D20, "enterprise security", 3)`',
  ],
  execute: ({ args, helpers, engine, options }) => {
    const region = helpers.toMatrix(args[0]);
    const query = String(firstScalar(args[1]) == null ? '' : firstScalar(args[1])).trim();
    const returnColumn = Math.max(1, Math.floor(helpers.toNumber(args[2] || 1)));
    const resultCount = Math.max(
      1,
      Math.min(
        100,
        Math.floor(
          helpers.toNumber(typeof args[3] === 'undefined' ? 5 : args[3]),
        ) || 5,
      ),
    );

    if (!region.length || !query) {
      if (options && options.runtimeMeta && typeof options.runtimeMeta === 'object') {
        options.runtimeMeta.spillMatrix = [];
      }
      return '';
    }

    const queryEmbedding = getCachedTextEmbedding(
      engine && engine.storageService,
      query,
      'query',
    );
    if (!queryEmbedding || !queryEmbedding.length) {
      throw new Error('#VECTOR_EMBEDDING_MISSING');
    }

    const ranked = [];

    for (let rowIndex = 0; rowIndex < region.length; rowIndex += 1) {
      const row = Array.isArray(region[rowIndex])
        ? region[rowIndex]
        : [region[rowIndex]];
      let bestScore = -Infinity;
      let hasCandidate = false;

      for (let colIndex = 0; colIndex < row.length; colIndex += 1) {
        const candidate = String(row[colIndex] == null ? '' : row[colIndex]).trim();
        if (!candidate) continue;
        hasCandidate = true;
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
        if (score > bestScore) bestScore = score;
      }

      if (!hasCandidate) continue;
      ranked.push({
        rowIndex,
        row,
        score: bestScore,
      });
    }

    ranked.sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return left.rowIndex - right.rowIndex;
    });

    const values = ranked.slice(0, resultCount).map((entry) => {
      const row = entry.row || [];
      const value =
        typeof row[returnColumn - 1] === 'undefined' ? '' : row[returnColumn - 1];
      return helpers.coerceScalar(value);
    });

    if (options && options.runtimeMeta && typeof options.runtimeMeta === 'object') {
      options.runtimeMeta.spillMatrix = values.slice(1).map((value) => [value]);
    }

    return values.length ? values[0] : '';
  },
});
