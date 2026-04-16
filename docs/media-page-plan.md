# Media Page Plan

## Goal

Add a top-level `Media` page to the app that aggregates user media across all owned workbooks and all sheets.

The page is a searchable media library, not a workbook-local tab.

## Product shape

### Navigation

- Add `Media` to the top-level app navigation.
- Place it after `Marketplace`.
- Introduce a dedicated route:
  - `/media`

### Scope

The page aggregates media across:

- all user workbooks
- all sheet tabs inside those workbooks

The first version does not limit the view to one workbook.

## UX requirements

### Main layout

The page should have:

- a search input
- an origin filter
- a file-type filter
- a gallery/grid of media cards

### Search

Search must match:

- indexed media content
- file name

Indexed media content means:

- for `uploaded` media: extracted document/file text
- for `generated` media: the content used to create the file

For `PDF`, this means the source content passed into PDF generation.

### Filters

#### Origin filter

Values:

- `All`
- `Uploaded`
- `Generated`

#### Type filter

Values:

- `All`
- `Images`
- `Video`
- `PDF`
- `Documents`
- `Other`

`Documents` includes at least:

- `doc`
- `docx`
- `xls`
- `xlsx`
- `csv`
- `txt`
- `rtf`

### Sorting

- Newest first

This requires durable creation timestamps on indexed media records.

### Cards

Cards should stay visually light.

Show only:

- preview
- sheet/cell label

Do not overload cards with workbook names, metadata blocks, or verbose captions in the first version.

### Card click behavior

Clicking a card opens a larger preview surface with:

- large preview
- `Download` button

Future actions such as "apply formula" are intentionally out of scope for this phase.

### Preview strategy

Keep the first implementation simple and dependency-free.

- `image/*`: render image preview directly
- `video/*`: render video preview directly
- `application/pdf`: use existing browser-native preview approach already used elsewhere in the app
- document formats without native preview: show a simple document card/placeholder and allow download

No extra preview packages or thumbnail generators are required for v1.

## Classification rules

Each media record must be classified by:

- origin
- file type bucket

### Origin

Use:

- `uploaded`
- `generated`

`generated` covers all file-producing formulas, not only AI-native image/video generation.

This includes attachment outputs produced through formulas such as:

- `IMAGE`
- `VIDEO`
- `PDF`
- `FILE`
- other file-producing formula flows

### Type buckets

Suggested grouping logic:

- `Images`: MIME starts with `image/`
- `Video`: MIME starts with `video/`
- `PDF`: MIME is `application/pdf`
- `Documents`: known office/text document MIME types or matching filename extensions
- `Other`: everything else

## Data model

The page should not scan workbook documents ad hoc on every request.

Introduce a normalized media index record.

Suggested record shape:

```js
{
  _id: string,
  ownerUserId: string,
  workbookId: string,
  workbookName: string,
  sheetId: string,
  sheetName: string,
  cellId: string,
  fileName: string,
  mimeType: string,
  origin: 'uploaded' | 'generated',
  typeBucket: 'image' | 'video' | 'pdf' | 'document' | 'other',
  createdAt: string,
  updatedAt: string,
  previewUrl: string,
  downloadUrl: string,
  binaryArtifactId: string,
  contentArtifactId: string,
  searchText: string
}
```

### Required fields

These fields are required for v1 behavior:

- `ownerUserId`
- `workbookId`
- `sheetId`
- `cellId`
- `fileName`
- `mimeType`
- `origin`
- `typeBucket`
- `createdAt`
- `previewUrl`
- `downloadUrl`
- `binaryArtifactId`
- `searchText`

### Search text rules

`searchText` should be the normalized indexed text used by page search.

For `uploaded` media:

- extracted text content
- plus file name

For `generated` media:

- source content used to create the generated file
- plus file name

Do not block v1 on AI summarization.

Future enhancement:

- optional AI-generated short summary for long generated prompts/content
- store that summary separately, then merge it into indexed search behavior

## Attachment metadata additions

Attachment payloads should carry enough metadata to support indexing and stable sorting.

Add or normalize attachment-level metadata:

- `createdAt`
- `origin`
- `generated`
- `generatedAs`
- `sourceContent` or equivalent normalized content field for generated files

Notes:

- `generated` and `generatedAs` already exist in some flows and should be reused where possible.
- `origin` should be normalized explicitly instead of inferring from mixed attachment shapes at query time.
- `createdAt` must be present for reliable newest-first ordering across all workbooks.

## Indexing strategy

### Why indexing is required

The page scope is cross-workbook and cross-sheet.

Reading every workbook document, parsing all cells, and resolving attachment metadata on each page load will become slow and fragile.

The media page needs a server-maintained index.

### Recommended indexing flow

Maintain a media index record whenever an attachment-bearing cell is:

- created
- updated
- replaced
- deleted

Primary update sources:

- user file upload flows
- generated file formula results
- workbook save paths that replace attachment cell sources
- cleanup/delete flows for removed attachments

### Backfill

Add a one-time rebuild path for existing workbook data:

- scan all workbook documents
- parse attachment cells
- emit normalized media index records

This can be implemented as:

- an internal rebuild method
- a migration utility
- or an admin/dev script

## Server API

Add a dedicated RPC surface for the page.

Suggested methods:

- `media.list`
- `media.fetch`
- `media.rebuildIndex` for backfill/admin/dev use

### `media.list`

Returns paginated media items for the current authenticated user.

Suggested inputs:

```js
{
  query: string,
  origin: 'all' | 'uploaded' | 'generated',
  type: 'all' | 'images' | 'video' | 'pdf' | 'documents' | 'other',
  limit: number,
  cursor: string
}
```

Behavior:

- filter by authenticated owner
- search against `searchText` and `fileName`
- sort newest first
- return enough preview metadata for gallery rendering

### `media.fetch`

Returns one fully resolved media item for modal/detail usage if the list payload is intentionally kept lightweight.

This can be skipped if `media.list` already returns everything needed for the modal.

### `media.rebuildIndex`

Dev/admin utility for:

- backfill
- repair
- migration validation

## Client page

Add a new page module:

- `imports/ui/app/pages/MediaPage.jsx`

Add a new route in the app router:

- `/media`

Add nav entry after `Marketplace`.

### Page behavior

On first render:

- load the first media page for the authenticated user
- show newest-first gallery

Search/filter behavior:

- debounce search input
- refetch or server-filter via RPC
- keep the UI simple and responsive

### Empty states

Need explicit empty states for:

- no media yet
- no matches for current search/filter combination

## Gallery item payload

The gallery page should receive enough data to render without extra lookups:

```js
{
  id: string,
  workbookId: string,
  sheetId: string,
  sheetName: string,
  cellId: string,
  fileName: string,
  mimeType: string,
  origin: string,
  typeBucket: string,
  previewUrl: string,
  downloadUrl: string,
  createdAt: string
}
```

Minimal card label:

- `${sheetName}!${cellId}`

## Modal/detail preview

The modal should reuse the same preview-kind logic already present in workbook attachment preview behavior where possible.

Expected modal fields:

- preview
- file name
- `Download`

Keep the detail UI intentionally sparse in v1.

## Implementation slices

### Slice 1: data normalization

- normalize attachment metadata for `origin` and `createdAt`
- preserve generated-file source content for indexing
- define type bucket helpers

### Slice 2: server index

- create media index storage
- write index upsert/delete logic
- backfill existing attachments

### Slice 3: media RPC

- implement `media.list`
- implement optional `media.fetch`
- add index rebuild utility

### Slice 4: client page

- add `MediaPage.jsx`
- wire route `/media`
- add navigation item after `Marketplace`
- render search, filters, gallery, modal

### Slice 5: verification

Verify at least:

- uploaded image appears in media page
- uploaded PDF appears in media page
- generated PDF appears in media page
- generated image/video attachment appears in media page
- search by file name works
- search by uploaded extracted text works
- search by generated source content works
- newest-first ordering is stable

## Non-goals for v1

Do not include these in the first delivery:

- workbook-local media tab
- formula-application shortcuts from the modal
- AI-generated summaries as a hard dependency
- advanced faceted filtering beyond origin/type/search
- heavy document preview infrastructure

## Future extensions

Planned follow-ups:

- "Apply formula" action from media preview
- AI-generated short summaries for long generated prompts/content
- richer card metadata on demand
- workbook/worksheet filters
- multi-select and batch actions
- stronger document previews and thumbnails
