function toIsoString(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function normalizeTranscriptEntry(entry, index) {
  const source = entry && typeof entry === 'object' ? entry : {};
  return {
    id:
      String(source.id || '').trim() ||
      [
        'entry',
        String(index + 1),
        String(source.phase || ''),
        String(source.round || ''),
        String(source.participantId || source.speaker || ''),
      ].join(':'),
    role: String(source.role || '').trim().toLowerCase(),
    speaker: String(source.speaker || source.participantLabel || '').trim(),
    participantId: String(source.participantId || '').trim(),
    phase: String(source.phase || '').trim().toLowerCase(),
    round: Number(source.round || 0),
    text: String(source.text == null ? '' : source.text),
  };
}

function normalizePrepMap(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.keys(source).reduce((memo, key) => {
    const prep = source[key] && typeof source[key] === 'object' ? source[key] : {};
    memo[key] = {
      thinkingSummary: String(prep.thinkingSummary || ''),
      plan: String(prep.plan || ''),
      assumptions: Array.isArray(prep.assumptions)
        ? prep.assumptions.map((item) => String(item || '')).filter(Boolean)
        : [],
      risks: Array.isArray(prep.risks)
        ? prep.risks.map((item) => String(item || '')).filter(Boolean)
        : [],
    };
    return memo;
  }, {});
}

export function normalizeBrainstormSessionJob(job) {
  const row = job && typeof job === 'object' ? job : null;
  if (!row) return null;
  const resultMeta =
    row.resultMeta && typeof row.resultMeta === 'object' ? row.resultMeta : {};
  const brainstorm =
    resultMeta.brainstorm && typeof resultMeta.brainstorm === 'object'
      ? resultMeta.brainstorm
      : {};
  const queueMeta =
    row.payload &&
    row.payload.queueMeta &&
    typeof row.payload.queueMeta === 'object'
      ? row.payload.queueMeta
      : {};
  const transcript = Array.isArray(brainstorm.transcript)
    ? brainstorm.transcript.map(normalizeTranscriptEntry)
    : [];
  const lastError =
    row.lastError && typeof row.lastError === 'object'
      ? row.lastError
      : row.error && typeof row.error === 'object'
        ? row.error
        : null;

  return {
    jobId: String(row._id || ''),
    status: String(row.status || '').trim().toLowerCase(),
    sheetDocumentId: String(queueMeta.sheetDocumentId || ''),
    sheetId: String(queueMeta.activeSheetId || ''),
    sourceCellId: String(queueMeta.sourceCellId || '').toUpperCase(),
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
    completedAt: toIsoString(row.completedAt),
    rounds: Number(brainstorm.rounds || 0),
    guidanceScale: Number(brainstorm.guidanceScale || 0),
    participantCount: Number(brainstorm.participantCount || 0),
    materialCount: Number(brainstorm.materialCount || 0),
    prepByParticipantId: normalizePrepMap(brainstorm.prepByParticipantId),
    transcript,
    meetingMinutesSummary: String(brainstorm.meetingMinutesSummary || ''),
    transcriptArtifactId: String(brainstorm.transcriptArtifactId || ''),
    transcriptArtifactPath: String(brainstorm.transcriptArtifactPath || ''),
    error:
      lastError && (lastError.reason || lastError.message)
        ? String(lastError.reason || lastError.message)
        : '',
  };
}
