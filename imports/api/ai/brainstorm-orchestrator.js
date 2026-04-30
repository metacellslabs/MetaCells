const DEFAULT_ROUNDS = 2;
const MAX_ROUNDS = 5;
const DEFAULT_GUIDANCE_SCALE = 2;
const MAX_GUIDANCE_SCALE = 5;
const MAX_PARTICIPANTS = 12;
const MAX_MATERIALS = 20;
const MAX_FIELD_CHARS = 4000;
const MAX_CONTEXT_CHARS = 18000;
const MAX_SHARED_ITEMS = 3;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function clampText(value, maxChars = MAX_FIELD_CHARS) {
  const text = String(value == null ? '' : value);
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 20)).trimEnd() + '\n[truncated]';
}

function normalizeItems(items, limit, fallbackPrefix) {
  return (Array.isArray(items) ? items : [])
    .map((item, index) => {
      const source = item && typeof item === 'object' ? item : {};
      const value = normalizeText(source.value || item);
      if (!value) return null;
      return {
        id: normalizeText(source.id) || `${fallbackPrefix}-${index + 1}`,
        label: normalizeText(source.label || source.ref || source.name) ||
          `${fallbackPrefix} ${index + 1}`,
        value: clampText(value),
      };
    })
    .filter(Boolean)
    .slice(0, limit);
}

function normalizeRounds(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_ROUNDS;
  return Math.min(MAX_ROUNDS, parsed);
}

function normalizeGuidanceScale(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_GUIDANCE_SCALE;
  return Math.min(MAX_GUIDANCE_SCALE, parsed);
}

export function normalizeBrainstormSessionInput(input) {
  const source = input && typeof input === 'object' ? input : {};
  const config = source.config && typeof source.config === 'object'
    ? source.config
    : {};
  return {
    goal: clampText(normalizeText(source.goal)),
    configText: clampText(normalizeText(source.configText)),
    rounds: normalizeRounds(config.rounds || source.rounds),
    guidanceScale: normalizeGuidanceScale(
      config.guidanceScale ||
        config.guidance ||
        source.guidanceScale ||
        source.guidance,
    ),
    materials: normalizeItems(source.materials, MAX_MATERIALS, 'material'),
    participants: normalizeItems(
      source.participants,
      MAX_PARTICIPANTS,
      'participant',
    ),
  };
}

function formatList(title, items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return `${title}:\n- none`;
  return (
    `${title}:\n` +
    list
      .map((item, index) => `${index + 1}. ${item.label}: ${item.value}`)
      .join('\n')
  );
}

function formatTranscript(transcript) {
  const items = Array.isArray(transcript) ? transcript : [];
  if (!items.length) return 'Transcript so far:\n- none';
  return clampText(
    'Transcript so far:\n' +
      items
        .map((entry) => {
          const round = entry.round ? `R${entry.round} ` : '';
          const speaker = normalizeText(entry.speaker) || 'unknown';
          return `- ${round}${speaker}: ${normalizeText(entry.text)}`;
        })
        .join('\n'),
    MAX_CONTEXT_CHARS,
  );
}

function normalizeShortList(value, limit = MAX_SHARED_ITEMS) {
  if (Array.isArray(value)) {
    return value
      .map((item) => clampText(normalizeText(item), 600))
      .filter(Boolean)
      .slice(0, limit);
  }
  const text = normalizeText(value);
  return text ? [clampText(text, 600)].slice(0, limit) : [];
}

function extractJsonObject(text) {
  const source = String(text == null ? '' : text).trim();
  if (!source) return null;
  try {
    const parsed = JSON.parse(source);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch (_error) {}
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(source.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch (_error) {
    return null;
  }
}

function parsePrepOutput(text) {
  const parsed = extractJsonObject(text);
  if (!parsed) {
    return {
      thinkingSummary: clampText(normalizeText(text), 1200),
      plan: '',
      assumptions: [],
      risks: [],
    };
  }
  return {
    thinkingSummary: clampText(normalizeText(parsed.thinkingSummary || parsed.summary), 1200),
    plan: clampText(normalizeText(parsed.plan), 1200),
    assumptions: normalizeShortList(parsed.assumptions, 5),
    risks: normalizeShortList(parsed.risks, 5),
  };
}

function parseParticipantOutput(text) {
  const parsed = extractJsonObject(text);
  if (!parsed) {
    return {
      answer: clampText(normalizeText(text), MAX_FIELD_CHARS),
      sharedNotes: [],
      questionsForAll: [],
      privateSummary: '',
    };
  }
  return {
    answer: clampText(normalizeText(parsed.answer || parsed.text), MAX_FIELD_CHARS),
    sharedNotes: normalizeShortList(parsed.sharedNotes || parsed.notes),
    questionsForAll: normalizeShortList(parsed.questionsForAll || parsed.questions),
    privateSummary: clampText(normalizeText(parsed.privateSummary || parsed.summary), 1200),
  };
}

function formatPrepNotes(prepByParticipantId, participants) {
  const items = Array.isArray(participants) ? participants : [];
  const lines = [];
  items.forEach((participant) => {
    const prep = prepByParticipantId[participant.id] || {};
    const text = [
      prep.thinkingSummary ? `thinking: ${prep.thinkingSummary}` : '',
      prep.plan ? `plan: ${prep.plan}` : '',
      prep.assumptions && prep.assumptions.length
        ? `assumptions: ${prep.assumptions.join('; ')}`
        : '',
      prep.risks && prep.risks.length ? `risks: ${prep.risks.join('; ')}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    if (text) lines.push(`- ${participant.label}: ${text}`);
  });
  return lines.length
    ? clampText('Participant prep notes:\n' + lines.join('\n'), MAX_CONTEXT_CHARS)
    : 'Participant prep notes:\n- none';
}

function buildMeetingMinutesSummary(session, transcript, prepByParticipantId) {
  const tasks = [];
  const contributions = [];
  const notes = [];
  (Array.isArray(transcript) ? transcript : []).forEach((entry) => {
    const phase = normalizeText(entry && entry.phase);
    if (entry && entry.role === 'facilitator' && phase !== 'final') {
      tasks.push(`R${entry.round || '?'} ${normalizeText(entry.text)}`);
    } else if (phase === 'round') {
      contributions.push(
        `${normalizeText(entry.speaker)} R${entry.round || '?'}: ${normalizeText(entry.text)}`,
      );
    } else if (phase === 'shared_note' || phase === 'question') {
      notes.push(`${normalizeText(entry.speaker)}: ${normalizeText(entry.text)}`);
    }
  });
  return clampText(
    [
      `Goal: ${session.goal}`,
      `Guidance scale: ${session.guidanceScale}`,
      tasks.length ? `Coordinator cycles:\n- ${tasks.slice(0, 6).join('\n- ')}` : '',
      contributions.length
        ? `Participant contributions:\n- ${contributions.slice(0, 8).join('\n- ')}`
        : '',
      notes.length ? `Shared notes/questions:\n- ${notes.slice(0, 8).join('\n- ')}` : '',
      Object.keys(prepByParticipantId || {}).length
        ? formatPrepNotes(prepByParticipantId, session.participants)
        : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    MAX_CONTEXT_CHARS,
  );
}

function escapeMarkdownText(value) {
  return String(value == null ? '' : value).replace(/\r\n/g, '\n');
}

export function buildBrainstormTranscriptMarkdown(input, result) {
  const session = normalizeBrainstormSessionInput(input);
  const output = result && typeof result === 'object' ? result : {};
  const transcript = Array.isArray(output.transcript) ? output.transcript : [];
  const lines = [
    '# BRAINSTORM Transcript',
    '',
    '## Goal',
    '',
    escapeMarkdownText(session.goal || '(empty goal)'),
    '',
    '## Participants',
    '',
  ];

  if (session.participants.length) {
    session.participants.forEach((participant, index) => {
      lines.push(`${index + 1}. **${escapeMarkdownText(participant.label)}**`);
      lines.push('');
      lines.push(escapeMarkdownText(participant.value));
      lines.push('');
    });
  } else {
    lines.push('- none', '');
  }

  lines.push('## Materials', '');
  if (session.materials.length) {
    session.materials.forEach((material, index) => {
      lines.push(`${index + 1}. **${escapeMarkdownText(material.label)}**`);
      lines.push('');
      lines.push(escapeMarkdownText(material.value));
      lines.push('');
    });
  } else {
    lines.push('- none', '');
  }

  if (session.configText) {
    lines.push('## Config', '', escapeMarkdownText(session.configText), '');
  }
  lines.push('Guidance scale: ' + session.guidanceScale, '');

  const prepByParticipantId =
    output.prepByParticipantId && typeof output.prepByParticipantId === 'object'
      ? output.prepByParticipantId
      : {};
  lines.push('## Participant Prep', '');
  if (Object.keys(prepByParticipantId).length) {
    session.participants.forEach((participant) => {
      const prep = prepByParticipantId[participant.id];
      if (!prep) return;
      lines.push(`### ${escapeMarkdownText(participant.label)}`, '');
      if (prep.thinkingSummary) {
        lines.push('Thinking summary:', '', escapeMarkdownText(prep.thinkingSummary), '');
      }
      if (prep.plan) lines.push('Plan:', '', escapeMarkdownText(prep.plan), '');
      if (Array.isArray(prep.assumptions) && prep.assumptions.length) {
        lines.push('Assumptions:', '', ...prep.assumptions.map((item) => `- ${escapeMarkdownText(item)}`), '');
      }
      if (Array.isArray(prep.risks) && prep.risks.length) {
        lines.push('Risks:', '', ...prep.risks.map((item) => `- ${escapeMarkdownText(item)}`), '');
      }
    });
  } else {
    lines.push('- none', '');
  }

  lines.push('## Transcript', '');
  if (transcript.length) {
    transcript.forEach((entry) => {
      const round = entry && entry.round ? `Round ${entry.round}` : 'Round ?';
      const speaker = normalizeText(entry && entry.speaker) || 'Unknown';
      const phase = normalizeText(entry && entry.phase) || 'message';
      lines.push(`### ${round} - ${escapeMarkdownText(speaker)} (${phase})`);
      lines.push('');
      lines.push(escapeMarkdownText(entry && entry.text ? entry.text : ''));
      lines.push('');
    });
  } else {
    lines.push('- none', '');
  }

  lines.push('## Final', '');
  lines.push(escapeMarkdownText(output.finalText || ''));
  lines.push('');
  lines.push('## Meeting Minutes Summary', '');
  lines.push(escapeMarkdownText(output.meetingMinutesSummary || ''));
  lines.push('');
  return lines.join('\n');
}

function formatParticipantOwnHistory(history) {
  const items = Array.isArray(history) ? history : [];
  if (!items.length) return 'Your previous messages in this brainstorm:\n- none';
  return clampText(
    'Your previous messages in this brainstorm:\n' +
      items
        .map((entry) => `- R${entry.round}: ${normalizeText(entry.text)}`)
        .join('\n'),
    MAX_CONTEXT_CHARS,
  );
}

function buildFacilitatorMessages(session, transcript, mode, instruction) {
  const systemPrompt =
    'You are the MetaCells internal brainstorm facilitator. Coordinate bounded participant rounds, keep participant roles distinct, and return concise operational instructions or the final synthesis.';
  const userPrompt = [
    `Goal:\n${session.goal}`,
    formatList('Materials', session.materials),
    formatList('Participants', session.participants),
    session.configText ? `Config:\n${session.configText}` : '',
    `Guidance scale: ${session.guidanceScale} (1 focused/coordinator-directed, 5 open/exploratory).`,
    instruction ? `Current instruction:\n${instruction}` : '',
    formatTranscript(transcript),
    mode === 'final'
      ? 'Return the final plain-text outcome for the workbook cell. Do not include hidden reasoning.'
      : 'Return only the next concrete task or common question for all participants.',
  ]
    .filter(Boolean)
    .join('\n\n');
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: clampText(userPrompt, MAX_CONTEXT_CHARS) },
  ];
}

function buildParticipantPrepMessages(session, participant) {
  const userPrompt = [
    `Goal:\n${session.goal}`,
    formatList('Materials', session.materials),
    `Guidance scale: ${session.guidanceScale}`,
    'Before the shared session starts, privately study the goal and materials.',
    'Return strict JSON with keys: thinkingSummary, plan, assumptions, risks.',
    'Keep values concise. Do not include hidden chain-of-thought; summarize useful preparation only.',
  ].join('\n\n');
  return [
    { role: 'system', content: participant.value },
    { role: 'user', content: clampText(userPrompt, MAX_CONTEXT_CHARS) },
  ];
}

function buildParticipantMessages(
  session,
  participant,
  history,
  transcript,
  instruction,
  round,
  prepByParticipantId,
) {
  const userPrompt = [
    `Goal:\n${session.goal}`,
    formatList('Materials', session.materials),
    `Round: ${round}`,
    `Coordinator task/question:\n${instruction}`,
    `Guidance scale: ${session.guidanceScale}`,
    formatPrepNotes(prepByParticipantId || {}, session.participants),
    formatParticipantOwnHistory(history),
    formatTranscript(transcript),
    'Answer as this participant only. Do not directly answer other participant questions unless the coordinator task asks you to.',
    'Return strict JSON with keys: answer, sharedNotes, questionsForAll, privateSummary. Keep sharedNotes and questionsForAll concise because they are shown in the common live chat.',
  ].join('\n\n');
  return [
    { role: 'system', content: participant.value },
    { role: 'user', content: clampText(userPrompt, MAX_CONTEXT_CHARS) },
  ];
}

async function emitProgress(options, entry, transcript) {
  const onProgress =
    options && typeof options.onProgress === 'function'
      ? options.onProgress
      : null;
  if (!onProgress) return;
  await onProgress({
    entry,
    transcriptLength: Array.isArray(transcript) ? transcript.length : 0,
  });
}

export async function runBrainstormSession(input, callText, options = {}) {
  if (typeof callText !== 'function') {
    throw new Error('runBrainstormSession requires callText');
  }
  const session = normalizeBrainstormSessionInput(input);
  if (!session.goal) throw new Error('Brainstorm goal is required');
  if (!session.participants.length) {
    throw new Error('Brainstorm participants are required');
  }

  const transcript = [];
  const prepByParticipantId = {};
  const historiesByParticipantId = {};
  session.participants.forEach((participant) => {
    historiesByParticipantId[participant.id] = [];
  });

  for (let index = 0; index < session.participants.length; index += 1) {
    const participant = session.participants[index];
    const prep = parsePrepOutput(
      await callText(buildParticipantPrepMessages(session, participant), {
        role: 'participant',
        participantId: participant.id,
        participantLabel: participant.label,
        phase: 'prep',
        round: 0,
      }),
    );
    prepByParticipantId[participant.id] = prep;
    const prepEntry = {
      role: 'participant',
      participantId: participant.id,
      speaker: participant.label,
      phase: 'prep',
      round: 0,
      text: prep.plan || prep.thinkingSummary || 'Prepared for the session.',
      prep,
    };
    transcript.push(prepEntry);
    await emitProgress(options, prepEntry, transcript);
  }

  let instruction = await callText(
    buildFacilitatorMessages(session, transcript, 'instruction', ''),
    {
      role: 'facilitator',
      phase: 'opening',
      round: 1,
    },
  );
  instruction =
    clampText(normalizeText(instruction), MAX_FIELD_CHARS) ||
    'Share your strongest perspective on the goal, grounded in the materials.';
  transcript.push({
    role: 'facilitator',
    speaker: 'Facilitator',
    phase: 'opening',
    round: 1,
    text: instruction,
  });
  await emitProgress(options, transcript[transcript.length - 1], transcript);

  for (let round = 1; round <= session.rounds; round += 1) {
    for (let index = 0; index < session.participants.length; index += 1) {
      const participant = session.participants[index];
      const history = historiesByParticipantId[participant.id] || [];
      const rawAnswer = normalizeText(
        await callText(
          buildParticipantMessages(
            session,
            participant,
            history,
            transcript,
            instruction,
            round,
            prepByParticipantId,
          ),
          {
            role: 'participant',
            participantId: participant.id,
            participantLabel: participant.label,
            phase: 'round',
            round,
          },
        ),
      );
      const contribution = parseParticipantOutput(rawAnswer);
      const entry = {
        role: 'participant',
        participantId: participant.id,
        speaker: participant.label,
        phase: 'round',
        round,
        text: contribution.answer || '(empty response)',
        sharedNotes: contribution.sharedNotes,
        questionsForAll: contribution.questionsForAll,
        privateSummary: contribution.privateSummary,
      };
      history.push(entry);
      transcript.push(entry);
      await emitProgress(options, entry, transcript);
      for (let noteIndex = 0; noteIndex < contribution.sharedNotes.length; noteIndex += 1) {
        const note = contribution.sharedNotes[noteIndex];
        const noteEntry = {
          role: 'participant',
          participantId: participant.id,
          speaker: participant.label,
          phase: 'shared_note',
          round,
          text: note,
          noteIndex,
        };
        transcript.push(noteEntry);
        await emitProgress(options, noteEntry, transcript);
      }
      for (let questionIndex = 0; questionIndex < contribution.questionsForAll.length; questionIndex += 1) {
        const question = contribution.questionsForAll[questionIndex];
        const questionEntry = {
          role: 'participant',
          participantId: participant.id,
          speaker: participant.label,
          phase: 'question',
          round,
          text: question,
          questionIndex,
        };
        transcript.push(questionEntry);
        await emitProgress(options, questionEntry, transcript);
      }
    }

    if (round < session.rounds) {
      instruction = clampText(
        normalizeText(
          await callText(
            buildFacilitatorMessages(session, transcript, 'instruction', instruction),
            {
              role: 'facilitator',
              phase: 'instruction',
              round: round + 1,
            },
          ),
        ),
        MAX_FIELD_CHARS,
      );
      if (!instruction) {
        instruction = 'Compare the strongest disagreements and move toward a decision.';
      }
      transcript.push({
        role: 'facilitator',
        speaker: 'Facilitator',
        phase: 'instruction',
        round: round + 1,
        text: instruction,
      });
      await emitProgress(options, transcript[transcript.length - 1], transcript);
    }
  }

  const finalText = clampText(
    normalizeText(
      await callText(
        buildFacilitatorMessages(session, transcript, 'final', instruction),
        {
          role: 'facilitator',
          phase: 'final',
          round: session.rounds,
        },
      ),
    ),
    MAX_CONTEXT_CHARS,
  );
  transcript.push({
    role: 'facilitator',
    speaker: 'Facilitator',
    phase: 'final',
    round: session.rounds,
    text: finalText || '(empty response)',
  });
  await emitProgress(options, transcript[transcript.length - 1], transcript);

  return {
    finalText,
    transcript,
    prepByParticipantId,
    meetingMinutesSummary: buildMeetingMinutesSummary(
      session,
      transcript,
      prepByParticipantId,
    ),
    rounds: session.rounds,
    guidanceScale: session.guidanceScale,
    participantCount: session.participants.length,
    materialCount: session.materials.length,
  };
}
