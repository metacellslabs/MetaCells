import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBrainstormTranscriptMarkdown,
  runBrainstormSession,
} from '../imports/api/ai/brainstorm-orchestrator.js';

test('brainstorm orchestrator runs facilitator and participant rounds with participant history', async () => {
  const calls = [];
  const result = await runBrainstormSession(
    {
      goal: 'Choose launch plan',
      rounds: 2,
      materials: [{ label: 'Brief', value: 'Budget is capped.' }],
      participants: [
        { id: 'cost', label: 'Cost reviewer', value: 'Prioritize cost.' },
        { id: 'product', label: 'Product reviewer', value: 'Prioritize product.' },
      ],
    },
    async (messages, meta) => {
      calls.push({ messages, meta });
      if (meta.phase === 'prep') {
        return JSON.stringify({
          thinkingSummary: `${meta.participantLabel} prep.`,
          plan: `${meta.participantLabel} plan.`,
          assumptions: ['Assumption'],
          risks: ['Risk'],
        });
      }
      if (meta.phase === 'opening') return 'Round 1: give first view.';
      if (meta.phase === 'instruction') return 'Round 2: respond to disagreements.';
      if (meta.phase === 'final') return 'Final decision memo.';
      return JSON.stringify({
        answer: `${meta.participantLabel} answer for round ${meta.round}`,
        sharedNotes: [`${meta.participantLabel} shared note ${meta.round}`],
        questionsForAll: [],
        privateSummary: `${meta.participantLabel} private summary ${meta.round}`,
      });
    },
  );

  assert.equal(result.finalText, 'Final decision memo.');
  assert.equal(result.rounds, 2);
  assert.equal(result.participantCount, 2);
  assert.equal(calls.length, 9);
  assert.deepEqual(
    calls.map((call) => [call.meta.role, call.meta.phase, call.meta.round]),
    [
      ['participant', 'prep', 0],
      ['participant', 'prep', 0],
      ['facilitator', 'opening', 1],
      ['participant', 'round', 1],
      ['participant', 'round', 1],
      ['facilitator', 'instruction', 2],
      ['participant', 'round', 2],
      ['participant', 'round', 2],
      ['facilitator', 'final', 2],
    ],
  );

  const costRoundTwo = calls.find(
    (call) =>
      call.meta.participantId === 'cost' &&
      call.meta.phase === 'round' &&
      call.meta.round === 2,
  );
  assert.ok(costRoundTwo, 'expected second cost reviewer call');
  const costPrompt = String(costRoundTwo.messages[1].content || '');
  assert.match(costPrompt, /Your previous messages/);
  assert.match(costPrompt, /Participant prep notes/);
  assert.match(costPrompt, /Cost reviewer answer for round 1/);
  assert.match(costPrompt, /Product reviewer answer for round 1/);

  assert.equal(result.guidanceScale, 2);
  assert.match(result.meetingMinutesSummary, /Participant contributions/);
  assert.equal(result.transcript.at(-1).phase, 'final');
  assert.equal(result.transcript.at(-1).text, 'Final decision memo.');
});

test('brainstorm orchestrator bounds transcript entries from long provider output', async () => {
  const longText = 'x'.repeat(10000);
  const result = await runBrainstormSession(
    {
      goal: 'Keep context bounded',
      rounds: 1,
      participants: [{ id: 'one', label: 'One', value: 'Respond.' }],
    },
    async (_messages, meta) => {
      if (meta.phase === 'final') return 'final';
      return longText;
    },
  );

  const participantEntry = result.transcript.find(
    (entry) => entry.role === 'participant' && entry.phase === 'round',
  );
  assert.ok(participantEntry.text.length < 5000);
  assert.match(participantEntry.text, /\[truncated\]$/);
});

test('brainstorm orchestrator emits progress for visible transcript entries', async () => {
  const progress = [];
  await runBrainstormSession(
    {
      goal: 'Show live progress',
      rounds: 1,
      participants: [{ id: 'one', label: 'One', value: 'Respond.' }],
    },
    async (_messages, meta) => {
      if (meta.phase === 'prep') return '{"thinkingSummary":"Ready","plan":"Plan"}';
      if (meta.phase === 'opening') return 'Start.';
      if (meta.phase === 'final') return 'Done.';
      return JSON.stringify({
        answer: 'Participant answer.',
        sharedNotes: ['Shared note.'],
        questionsForAll: ['Shared question?'],
      });
    },
    {
      onProgress(event) {
        progress.push(event);
      },
    },
  );

  assert.deepEqual(
    progress.map((item) => [
      item.entry && item.entry.speaker,
      item.entry && item.entry.phase,
      item.transcriptLength,
    ]),
    [
      ['One', 'prep', 1],
      ['Facilitator', 'opening', 2],
      ['One', 'round', 3],
      ['One', 'shared_note', 4],
      ['One', 'question', 5],
      ['Facilitator', 'final', 6],
    ],
  );
});

test('brainstorm transcript markdown includes session inputs and final transcript', () => {
  const markdown = buildBrainstormTranscriptMarkdown(
    {
      goal: 'Choose launch plan',
      configText: 'rounds=1',
      materials: [{ label: 'Brief', value: 'Budget is capped.' }],
      participants: [{ id: 'cost', label: 'Cost reviewer', value: 'Prioritize cost.' }],
    },
    {
      finalText: 'Final memo.',
      prepByParticipantId: {
        cost: {
          thinkingSummary: 'Study budget.',
          plan: 'Keep spend low.',
          assumptions: ['May launch'],
          risks: ['Overrun'],
        },
      },
      meetingMinutesSummary: 'Short meeting minutes.',
      transcript: [
        {
          role: 'facilitator',
          speaker: 'Facilitator',
          phase: 'opening',
          round: 1,
          text: 'Start.',
        },
        {
          role: 'participant',
          speaker: 'Cost reviewer',
          phase: 'round',
          round: 1,
          text: 'Keep spend low.',
        },
      ],
    },
  );

  assert.match(markdown, /^# BRAINSTORM Transcript/);
  assert.match(markdown, /## Goal\s+Choose launch plan/s);
  assert.match(markdown, /## Participants[\s\S]*Cost reviewer[\s\S]*Prioritize cost\./);
  assert.match(markdown, /## Materials[\s\S]*Brief[\s\S]*Budget is capped\./);
  assert.match(markdown, /## Participant Prep[\s\S]*Study budget\./);
  assert.match(markdown, /### Round 1 - Facilitator \(opening\)/);
  assert.match(markdown, /### Round 1 - Cost reviewer \(round\)/);
  assert.match(markdown, /## Final\s+Final memo\./s);
  assert.match(markdown, /## Meeting Minutes Summary\s+Short meeting minutes\./s);
});
