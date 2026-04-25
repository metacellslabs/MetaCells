import { buildChannelHelpSection } from '../../api/channels/connectors/index.js';
import { buildFormulaHelpSection } from '../../engine/formulas/index.js';

export function buildHelpSections(settings = {}) {
  const configuredChannels =
    settings && Array.isArray(settings.communicationChannels)
      ? settings.communicationChannels
      : [];

  return [
    {
      title: 'Shortcuts',
      items: [
        '`Enter` commits edit',
        '`Shift+Enter` commits and moves right',
        '`Cmd/Ctrl+C` copy selection',
        '`Cmd/Ctrl+V` paste selection',
        '`Cmd/Ctrl+Z` undo committed workbook changes',
        '`Cmd/Ctrl+Shift+Z` or `Ctrl+Y` redo committed workbook changes',
        '`Cmd/Ctrl+?` toggles between `Values` and `Formulas` display mode',
        '`Cmd/Ctrl+A` selects region, then full sheet on second press',
        '`Arrow keys` move active cell, `Shift+Arrow` extends selection',
        '`Report View` supports `Input:@cell` and `File:@cell` controls directly inside the report',
      ],
    },
    {
      title: 'Cell Types',
      items: [
        '`=formula` for calculations',
        '`Prompt mode: None` keeps the cell as regular text with no AI shortcut',
        '`Prompt mode: Value` returns one generated value in the current cell',
        '`Prompt mode: List` returns generated items and spills them downward',
        '`Prompt mode: Table` returns generated rows and spills them into a grid',
        '`...Waiting for...` means the cell is queued or waiting on AI/channel work before a result is ready',
        '`...Asking...` means the cell is actively sending or processing a request right now',
        '`File cell` stores an uploaded file, shows its filename in the sheet, and uses extracted content in formulas and AI prompts',
      ],
    },
    {
      title: 'Commands',
      items: [
        '`recalc(condition, cellRef)` forces a target cell to run again when a condition becomes true. Example: `=B1>5 && recalc(B1>5, @target)`',
        '`update(cellRef, newValue)` changes another cell from a formula, useful for workflows and chained actions',
        '`append(cellRef, text)` appends text to the end of a regular text cell or AI prompt cell',
        '`VECSEARCH(region, value)` returns the closest semantic match from a region using the search service embeddings',
        '`VECLOOKUPS(region, value, columnToReturn, [numberOfResults])` ranks rows by semantic similarity and spills the selected return column',
      ],
    },
    {
      title: 'Debugging',
      items: [
        '`await app.getClientCellDebugSnapshotAsync(["D1", "D7"])` returns the client-side internal state for selected cells from current workbook storage and rendered runtime',
        '`app.getWebSocketDebugSnapshot()` returns the current websocket state, subscriptions, listener counts, reconnect flags, and last seen event sequences',
        '`rpc("sheets.debugCellState", sheetDocumentId, activeSheetId, ["D1", "D7"])` returns the raw server runtime cell record, runtime snapshot, and effective state without relying on rendered UI output',
        '`Cmd/Ctrl+C` on a selection still copies the combined CLIENT SERVER DIFF debug bundle for quick comparison',
      ],
    },
    buildFormulaHelpSection(),
    buildChannelHelpSection(configuredChannels),
    {
      title: 'Mentioning',
      items: [
        '`A1`, `Sheet 1!A1`, `A1:B5`, `Sheet 1!A1:B5` are direct cell and region references for formulas',
        '`@A1`, `@Sheet 1!A1`, `@A1:B5`, `@Sheet 1!A1:B5` insert cell or region values into AI prompts and report content',
        '`@idea` inserts the value of the named cell `idea`',
        '`@@idea` inserts the named cell as hidden AI context, useful for tone, instructions, or persona',
        '`_@A1`, `_@Sheet 1!A1`, `_@idea` insert the raw source instead of the computed value',
        '`!@idea` creates an internal report link to the named cell',
        '`@fileCell` inserts extracted file content when the referenced cell is a file cell',
        '`Input:@cell:[Placeholder]` renders a report text input bound to a cell',
        '`File:@cell:[Hint]` renders a report file picker bound to a cell',
      ],
    },
    {
      title: 'Examples',
      items: [
      'Title: AI answer in one cell\nFormula: `Use prompt mode Value with @idea`\nValue: `returns one generated answer in the active cell`',
      'Title: AI list spill\nFormula: `Use prompt mode List with @idea`\nValue: `spills generated items downward for the active prompt`',
      'Title: AI table spill\nFormula: `Use prompt mode Table with @idea`\nValue: `spills generated rows and columns into the grid`',
      'Title: Region mention\nFormula: `Summarise @C1:B10`\nValue: `passes the full region values into the AI prompt and returns one summary for that block when the cell result type is AI value`',
      'Title: Workflow update\nFormula: `=update(@target, "new prompt")`\nValue: `rewrites the target cell so the updated prompt runs on next compute using that cell selected Prompt mode`',
      'Title: Append prompt text\nFormula: `=append(@target, " in 3 bullets")`\nValue: `adds text to the end of a regular text cell or AI prompt cell source`',
      'Title: Conditional recalc\nFormula: `=B1>5 && recalc(B1>5, @target)`\nValue: `reruns the target formula only after B1 becomes greater than 5`',
      'Title: Semantic search\nFormula: `=VECSEARCH(B10:B17, "best friends")`\nValue: `returns the closest semantic match from the region using E5 embeddings`',
      'Title: Semantic ranked spill\nFormula: `=VECLOOKUPS(B10:C17, "enterprise security", 2, 3)`\nValue: `returns the best row match in the formula cell and spills the next 2 values from column 2 below`',
      'Title: Hidden AI context\nFormula: `Write with @@brief and @idea`\nValue: `uses the brief as hidden AI context and the idea in the visible prompt when the cell result type is AI value`',
      'Title: Raw source mention\nFormula: `Audit _@A1`\nValue: `sends the raw source from A1, including its formula or source text, to the AI when the cell result type is AI value`',
      'Title: Basic report input\nFormula: `Input:@case`\nValue: `renders an editable report input bound to the @case cell`',
      'Title: Report input placeholder\nFormula: `Input:@case:[Enter your business case]`\nValue: `renders a report input with custom placeholder text and writes the typed value into @case`',
      'Title: Report file picker\nFormula: `File:@policy:[Upload policy PDF]`\nValue: `renders a report file picker with hint text; after upload it shows the filename and stores extracted content in @policy`',
      'Title: File content in AI\nFormula: `Summarise @policy`\nValue: `if @policy is a file cell, sends the extracted file content to AI rather than the filename when the cell result type is AI value`',
      'Title: Confirm before publish\nFormula: `=CONFIRM("Publish this post?", @media, INSTAGRAM_POST(@media, @caption))`\nValue: `creates an approval request first and only publishes to Instagram after Confirm; Instagram posts need a photo or video attachment, and PNG image cells are converted to JPEG before publish`',
      'Title: Re-run confirmed publish\nFormula: `edit the CONFIRM source and confirm again`\nValue: `confirmed deferred actions are not retried automatically, so changing the formula or its effective inputs creates a fresh approval request`',
      'Title: Inline report input\nFormula: `Enter your business case: Input:@case`\nValue: `shows a report input; typing there updates the cell named case`',
      'Title: Report link\nFormula: `!@idea`\nValue: `renders a clickable report link that jumps to the idea cell`',
      'Title: Named reference formula\nFormula: `=@idea`\nValue: `pulls the current computed value from the named cell into this cell`',
      ],
    },
  ];
}

export const HELP_SECTIONS = buildHelpSections();
