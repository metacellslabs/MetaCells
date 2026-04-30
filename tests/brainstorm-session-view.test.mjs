import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeBrainstormSessionJob } from '../imports/api/ai/brainstorm-session-view.js';
import { isBrainstormFormulaSource } from '../imports/ui/metacell/runtime/cell-actions-runtime.js';

test('normalizes persisted brainstorm job into session view payload', () => {
  const session = normalizeBrainstormSessionJob({
    _id: 'job-1',
    status: 'completed',
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    updatedAt: new Date('2026-01-01T10:01:00.000Z'),
    completedAt: new Date('2026-01-01T10:02:00.000Z'),
    payload: {
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'e5',
        formulaKind: 'brainstorm',
      },
    },
    resultMeta: {
      brainstorm: {
        rounds: 2,
        guidanceScale: 3,
        participantCount: 2,
        materialCount: 1,
        meetingMinutesSummary: '**Decision** made.',
        transcriptArtifactId: 'artifact-1',
        transcriptArtifactPath: '/api/artifacts/artifact-1',
        prepByParticipantId: {
          participant_1: {
            thinkingSummary: 'Review goal.',
            plan: 'Answer from role.',
            assumptions: ['A'],
            risks: ['R'],
          },
        },
        transcript: [
          {
            role: 'participant',
            speaker: 'Director',
            participantId: 'participant_1',
            phase: 'round',
            round: 1,
            text: 'Use **one** location.',
          },
        ],
      },
    },
  });

  assert.equal(session.jobId, 'job-1');
  assert.equal(session.sourceCellId, 'E5');
  assert.equal(session.status, 'completed');
  assert.equal(session.rounds, 2);
  assert.equal(session.transcript.length, 1);
  assert.equal(session.transcript[0].speaker, 'Director');
  assert.equal(session.prepByParticipantId.participant_1.assumptions[0], 'A');
  assert.equal(session.meetingMinutesSummary, '**Decision** made.');
});

test('detects BRAINSTORM formulas for context menu actions', () => {
  assert.equal(isBrainstormFormulaSource('=BRAINSTORM("goal",@A1)'), true);
  assert.equal(isBrainstormFormulaSource('= brainstorm ( "goal" )'), true);
  assert.equal(isBrainstormFormulaSource('=AI("goal")'), false);
  assert.equal(isBrainstormFormulaSource('plain text'), false);
});
