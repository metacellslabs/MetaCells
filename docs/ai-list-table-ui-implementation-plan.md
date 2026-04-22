# AI List/Table UI Implementation Plan

Product target:
- by default, `ai list/table` should place only real result rows under the prompt cell
- no inline `search/filter/sort/reset` controls in the default state
- `Adjust List/Table` in `...` menu will come in a later step

## Plan

- [x] Phase 1: remove presentation-only rows from `list/table` spill output so generated rows start immediately under the prompt cell
- [x] Phase 1: disable current inline spill controls runtime so sheet shows only data rows
- [ ] Phase 2: add `Adjust List/Table` to `...` cell actions menu
- [ ] Phase 2: render adjust controls on demand instead of by default
- [ ] Phase 3: restore search/sort/filter/reset only inside the explicit adjust mode

## Notes

- Implemented in:
  - [ai-methods.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formula-engine/ai-methods.js)
  - [ai-spill-controls-runtime.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/ui/metacell/runtime/ai-spill-controls-runtime.js)
  - [ai-list-spill-runtime.test.mjs](/Users/zentelechia/projects/MetaCells/apps/app/tests/ai-list-spill-runtime.test.mjs)
