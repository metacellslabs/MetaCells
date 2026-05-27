# MetaCells Repo-First Memory

This directory is the curated, git-tracked memory layer for durable project knowledge.

Use repo-first memory before external/vector memory:

1. Search these docs directly with `rg`.
2. Read the relevant source note.
3. Use Qdrant semantic memory only as a discovery index for curated notes, not as the source of truth.
4. Add or update a repo note when a session creates durable knowledge.

## Canonical Locations

- `docs/postmortems/` - failures, root causes, fixes, verification, and future search terms.
- `docs/architecture/` - architecture decisions, invariants, tradeoffs, migration notes.
- `docs/memory/project-index.md` - high-signal index of durable project facts and where to find them.

## Do Not Store

- Secrets, tokens, credentials, or private env values.
- Raw full logs unless redacted and necessary.
- Temporary chat narration or speculative notes that were not validated.
- User data or production data samples.

## Qdrant Policy

Qdrant may index curated summaries and source paths from these docs for semantic search. The Markdown files remain authoritative.
