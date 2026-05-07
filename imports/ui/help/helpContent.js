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
        '`Enter` commits edit and moves down; `Shift+Enter` commits edit and moves up',
        '`Tab` commits edit and moves right; `Shift+Tab` commits edit and moves left',
        '`F2` starts editing the active cell; `Ctrl+E` is the Mac-friendly fallback when function keys control brightness or media',
        '`Esc` cancels edit or closes transient overlays',
        '`Alt/Option+Enter` inserts a line break while editing',
        '`Cmd/Ctrl+C` copies the active cell or selected range and marks the source with a blue dashed border until paste or `Esc`',
        '`Cmd/Ctrl+X` cut selection',
        '`Cmd/Ctrl+V` pastes clipboard text into the active cell or selected range',
        '`Delete` or `Backspace` clears selected cells',
        '`Cmd/Ctrl+Z` undo committed workbook changes',
        '`Cmd/Ctrl+Shift+Z` or `Ctrl+Y` redo committed workbook changes',
        '`Cmd/Ctrl+?` or `Ctrl+Backquote` toggles between `Values` and `Formulas` display mode',
        '`Cmd/Ctrl+0` captures an active-cell debug ticket with related client state for troubleshooting',
        '`Cmd/Ctrl+A` selects region, then full sheet on second press',
        '`Shift+Space` selects the active row; `Cmd/Ctrl+Space` selects the active column',
        '`Home` and `End` move to the start or end of the current row; `Cmd/Ctrl+Home` and `Cmd/Ctrl+End` move to the first or last grid cell',
        '`Arrow keys` move active cell, `Shift+Arrow` extends selection',
        '`Cmd/Ctrl+Arrow` jumps to the next filled cell or grid edge; `Cmd/Ctrl+Shift+Arrow` extends selection to that jump target',
        '`Cmd/Ctrl+D` fills selected cells down from the top row; `Ctrl+R` fills selected cells right from the left column',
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
      title: 'AI Workflows',
      items: [
        '`PERSON(description, [materials])` creates a reusable assistant profile/system prompt from a role description and optional notes, ranges, or named cells',
        '`BRAINSTORM(goal, [materials], participants, [config])` runs a bounded AI session with participant profiles, optional source material, and config such as `rounds=2` or `guidanceScale=3`',
        '`BRAINSTORM` materials and participants can come from ranges, named cells, direct text, or arrays such as `[@marketNotes, "skeptical CFO"]`',
        '`View session` on a `BRAINSTORM` cell opens the latest recorded session transcript when a job has run for that cell',
        '`Live BRAINSTORM progress` appears in the AI assistant chat while the queued session is running',
        '`Completed BRAINSTORM sessions` can create a markdown transcript artifact linked to the source cell job metadata',
        '`Prompt mode` AI cells are still best for one-off ask/list/table generation; use workflow formulas when you need reusable participants, materials, approvals, schedules, or channel actions',
      ],
    },
    {
      title: 'Media',
      items: [
        '`File:@cell:[Hint]` in Report View creates a file picker bound to the referenced cell',
        '`File cell` media is stored as an attachment; images, video, audio, PDFs, documents, and text files keep their filename plus extracted or generated content when available',
        '`Image attachment` cells are recognized by media type such as `image/png`, `image/jpeg`, or `image/webp` and by an attachment preview/download artifact URL',
        '`Video attachment` cells are recognized by media type such as `video/mp4` and can be previewed or passed to channel actions that accept video',
        '`Document attachment` cells use extracted text in normal formulas and AI prompts when extraction is available; otherwise the filename is only display metadata',
        '`@mediaCell` in a formula resolves according to the formula: regular formulas usually receive the attachment text/display value, while media-aware actions such as `CONFIRM(..., @mediaCell, ...)` and channel publish formulas can use the attachment metadata',
        '`@imageCell` inside an AI prompt is passed as an image part to the AI provider when the selected provider/model supports vision input',
        '`@fileCell` inside an AI prompt is passed as attached text content when extracted text is available',
        '`@@mediaCell` is hidden AI context and is treated as text context; use single `@mediaCell` when the AI should see the image itself',
        '`_@mediaCell` sends the raw attachment source metadata instead of the computed value or image content',
        '`@A1:B5` region mentions serialize values as table-like text; they do not attach every media cell in the region as separate image inputs',
        '`Vision model required` means image mentions are only sent as images when the selected AI provider/model supports image input; otherwise the request keeps the text parts and omits image parts',
        '`Local and hosted artifacts` are read server-side before AI calls, so MetaCells image attachments work from local development and hosted deployments without exposing private artifact URLs to the provider',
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
      title: 'Billing',
      items: [
        '`Billing` shows prepaid balance, top-up status, and server-side AI usage accounting for managed AI providers',
        '`Top up` opens Stripe Checkout to add AI credits when managed-provider billing is enabled',
        '`Balance low` in a workbook cell or assistant message means the managed AI call was blocked until the account is topped up',
        '`Auto top-up` can be enabled from Billing settings to charge a saved payment method when balance drops below the configured threshold',
        '`Usage` lists per-call AI provider accounting so managed-provider costs can be audited after AI jobs run',
        '`BYO or local providers` may be outside managed billing depending on operator configuration; managed providers are controlled by the deployment billing settings',
      ],
    },
    {
      title: 'Debugging',
      items: [
        '`await app.getClientCellDebugSnapshotAsync(["D1", "D7"])` returns the client-side internal state for selected cells from current workbook storage and rendered runtime',
        '`app.getWebSocketDebugSnapshot()` returns the current websocket state, subscriptions, listener counts, reconnect flags, and last seen event sequences',
        '`rpc("sheets.debugCellState", sheetDocumentId, activeSheetId, ["D1", "D7"])` returns the raw server runtime cell record, runtime snapshot, and effective state without relying on rendered UI output',
        '`Cmd/Ctrl+0` captures a local debug ticket for the active workbook cell, including mentioned and dependent cell state',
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
        '`@imageCell` in AI prompts attaches the image itself when the chosen AI model supports vision input',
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
      'Title: Image in AI\nFormula: `Compare @beforePhoto and @afterPhoto in a table`\nValue: `if the mentioned cells are image attachments and the selected model supports vision, sends both images as image inputs plus the prompt text`',
      'Title: Hidden media context\nFormula: `Write a caption using @@brandGuide and @productPhoto`\nValue: `uses the brand guide as hidden text context while sending the product photo as an image input to a vision-capable AI model`',
      'Title: Raw attachment metadata\nFormula: `Audit _@productPhoto`\nValue: `sends the raw attachment source metadata such as name, type, and artifact ids instead of the image bytes`',
      'Title: Reusable AI participant\nFormula: `=PERSON("Skeptical CFO", B1:B5)`\nValue: `creates a profile prompt that can be reused as a BRAINSTORM participant or AI context`',
      'Title: Guided brainstorm\nFormula: `=BRAINSTORM(@goal, B1:B4, A1:A3, "rounds=2; guidanceScale=2; outcome=decision memo")`\nValue: `runs a bounded AI session over the goal, materials, and participant cells, then returns the final synthesis`',
      'Title: Low balance\nFormula: `Run any managed-provider AI cell with insufficient balance`\nValue: `shows Balance low with a Top up link instead of a raw provider error`',
      'Title: Confirm before publish\nFormula: `=CONFIRM("Publish this post?", @media, INSTAGRAM_POST(@media, @caption))`\nValue: `creates an approval request first and only publishes to Instagram after Confirm; Instagram posts need a photo or video attachment, and PNG image cells are converted to JPEG before publish`',
      'Title: LinkedIn company post\nFormula: `=LINKEDIN_PAGES()` then `=LINKEDIN_POST(@postText, @page)`\nValue: `lists company pages you can post from, then publishes the post text using the selected page as the LinkedIn author`',
      'Title: Re-run confirmed publish\nFormula: `edit the CONFIRM source and confirm again`\nValue: `confirmed deferred actions are not retried automatically, so changing the formula or its effective inputs creates a fresh approval request`',
      'Title: Inline report input\nFormula: `Enter your business case: Input:@case`\nValue: `shows a report input; typing there updates the cell named case`',
      'Title: Report link\nFormula: `!@idea`\nValue: `renders a clickable report link that jumps to the idea cell`',
      'Title: Named reference formula\nFormula: `=@idea`\nValue: `pulls the current computed value from the named cell into this cell`',
      ],
    },
  ];
}

export const HELP_SECTIONS = buildHelpSections();
