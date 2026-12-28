# Step types

The `@eigenpal/automations` SDK offers **24 step types**. Built-in steps have one-word names
(`code`, `review`, `wait`, `fail`). Platform services use `family.verb` in camelCase
(`ai.extract`, `file.fillTemplate`, `http.request`).

Set the options for each step in its `input` callback. Use `file`, `files` or `archive` for files,
`document` for the output of `ai.parse` and `text` for a string.

```ts
.step({
  id: 'extract', // a plain name: steps.extract is this step's output
  type: 'ai.extract',
  description: 'Read the header fields', // optional
  timeout: minutes(2), // optional, milliseconds
  retry: 'never', // optional: 'automatic' | 'never' | { maxAttempts: 1..10 }; left out, a step runs once
  env: ['ERP_TOKEN'], // optional: the variables this step uses
  input: ({ input, steps, env }) => ({ text: steps.parse.text, schema: Invoice }),
})
```

Settings are typed: hover `input` in the editor for every setting, its default and its description; a setting
a type does not have is a type error on that setting. Flow control is not a step type: `.if`, `.branch`,
`.forEach` (with `concurrency`), `.parallel`, `.invoke` (workflows and agents) and `.output` are chain methods.
`chunkText` and `regexExtract` from `@eigenpal/automations/helpers` replace the chunker and regex steps inside
a `code` step.

## Choose a step

| Use case | Step |
| --- | --- |
| Read a PDF, DOCX or image | `ai.parse` (`{ file }`); `policy.native` and `policy.imageReading.order` restrict how |
| Pull a typed object from text | `ai.extract` (`{ text, schema }`); output typed by the schema (grounding stays with the step) |
| Pick one label from a fixed set | `ai.classify` (`{ text, labels }`); `label` is typed as the union of names |
| Label every page | `ai.labelPages` (`{ document, labels }`); `byLabel` feeds `ai.inspect` `pageIndices` |
| Known sections of one document | `ai.split`; a batch of unknown documents: `ai.segment` |
| Conclusions in the pixels (signed, stamped) | `ai.inspect` (`{ file, schema, pageIndices? }`) |
| Reject bad inputs with a 4xx code | `fail` inside `.if` |
| A person checks fields | `review` (`{ data, metadataFrom: 'ai.extract', selection }`) |
| Sum, filter, reshape, regex, dates | `code` (`execute`), never an AI step |
| Fill a DOCX or XLSX template | `file.fillTemplate` (`{ template: offerLetter, data }`: `import offerLetter from './offer-letter.docx'`) |
| Spreadsheet to rows, rows to XLSX | `file.readSheet`, `file.writeSheet` |
| Several uploads as one PDF | `file.merge`, then `ai.parse` on `steps.<id>.file` (every file step gives `file`) |
| ZIP archives | `file.listArchive`, then `file.extractArchive` inside `.forEach`; questions: `ai.searchFiles` |
| External HTTP call | `http.request`, secrets through `env` (references, filled in by the worker) |
| Send an email | `email.send` (`{ server, to, subject, text, attachments? }`) |
| Read a web page | `web.read` |
| Wait | `wait` (`{ duration: days(1) }` or `{ until }`) |
| Another workflow or an agent | `.invoke({ id, workflow \| agent, input })`; a workflow gives `{ output, files }` |

<!-- GENERATED:STEP_CATALOG START -->
## SDK step catalog

<!-- Generated from packages/automations/scripts/step-catalog.generated.json (the SDK registry). Do not hand-edit between the GENERATED fences: run `bun run --cwd packages/cli generate:skill`. -->

### `code`: Code

Your TypeScript, run in the sandbox: `execute: (ctx) => value`, async allowed, `ctx` has `input`, `steps`, `env` (real values), `runId`, `path`, `attempt`, `idempotencyKey`, `signal`. Runs at most once unless it declares `retry`. Was `transform.script` (and the glue steps `transform.set`, `remove`, `combine`, `split`, `merge`, `custom`).

### `review`: Review

A person checks and corrects `data`. The run waits until they finish. Was `control.human_review`.

| Setting | Type | Notes |
| --- | --- | --- |
| `data` | `object \| readonly unknown[]` | **required**; What the person sees and may correct: an object or a list. |
| `schema` | `zod type \| JSON Schema` | Validates the person's edits. Left out, the extract step's schema is reused when data is a whole extract output. |
| `metadataFrom` | `"ai.extract"` | 'ai.extract': the field confidence comes from the grounding of the ai.extract step whose output `data` is, and numeric grounding scores are shown beside the fields. |
| `lineageFrom` | `string` | The ai.extract step whose source boxes are drawn in the review. Only needed when the engine cannot tell, for example when data passes through a code step that changes field paths. |
| `fieldMetadata` | `object` | default `{}`; RFC 6901 pointer map of producer facts (labels, confidence, display). Selection policy belongs under selection.fields. |
| `selection` | `one of several shapes` | Which fields the person must confirm one by one. Default ({ mode: "explicit" } naming nothing): none; the person reads the whole record, corrects what is wrong and approves or rejects it. Use { mode: "all" } to make every field need a confirmation, or include, fields and confidence to pick the ones that need a person. |
| `files` | `object` | default `{"includeRunInputs":true,"attachments":[]}`; Run input files and more files of this run for the person: `attachments` takes files steps made (`steps.sheet.file`) or their file ids. |
| `instructions` | `string` | Free-form guidance shown above the review workspace |
| `queue` | `string` | The verification queue of this project the task goes to, by name (the folder of its queue.ts). The schema, selection and instructions it sets replace those of this step. |

### `wait`: Wait

Wait without holding a worker: for a duration, or until a time. Was `control.wait`.

| Setting | Type | Notes |
| --- | --- | --- |
| `duration` | `number` | Duration in milliseconds |
| `until` | `string \| Date` | An ISO 8601 time or a Date. A time in the past does not wait. |

### `fail`: Fail

End the run as failed with a business code. It is never retried; put it inside .if to make it conditional. Was `control.fail`.

| Setting | Type | Notes |
| --- | --- | --- |
| `statusCode` | `integer` | default `422`; Shown as error.statusCode on the run. Default: 422. |
| `message` | `string` | **required**; Why the run failed, shown on the run. |
| `reason` | `Uppercase<string>` | A code for why, agreed with whoever reads the run, for example WRONG_DOCUMENT_TYPE. Shown as error.reason. Capital letters, digits and underscores, at most 64 characters. |
| `details` | `Record<string, unknown>` | Small data that explains the reason, shown as error.details: at most 4 KB as JSON. Kept with the run and never logged, but it is returned to everyone who may read the run. |

### `ai.parse`: Parse a document

Read a document: text, layout and pages. Was `ai.parse-v2`.

| Setting | Type | Notes |
| --- | --- | --- |
| `policy` | `object` | default `{}` |
| `models` | `object` | default `{}`; was `providers`; The models that read pages: `ocr` and `vision`, each an exact configured model id. |
| `output` | `object` | default `{}` |
| `enrichment` | `object` | default `{}` |
| `advanced` | `object` | default `{}` |
| `file` | `FileRef` | **required**; was `input`; The file to read. |

### `ai.extract`: Extract data

Pull structured data out of text with a model, at temperature 0 and a fixed seed where the model accepts them. Was `ai.extract`.

| Setting | Type | Notes |
| --- | --- | --- |
| `text` | `string` | **required**; was `input`; The text to read, for example steps.parse.text. |
| `schema` | `zod object \| JSON Schema` | **required**; The shape of the result: a zod object (or a JSON Schema object) with at least one field. Optional fields come back null when the document does not have them; a required field it does not have fails the step. |
| `instructions` | `string \| ProjectFile \| readonly (string \| ProjectFile)[]` | was `prompt`; Guidance the model always reads. Text, an imported text file of the project, or a list of both, joined in the order written (import style from './style.md'; instructions: ['Dates are day first.', style]). Markdown .md, text .txt or CSV .csv files; at most 200,000 characters in all. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `maxInputTokens` | `integer` | Max input tokens. A longer text is cut at this limit, and the step keeps a warning that says how much of it the model read. Omit for no limit. |
| `grounding` | `'auto' \| 'required' \| 'off'` | default `"auto"`; was `grounded`; Whether each field is traced back to the text (its source span and a confidence of high, medium or low), so that a review can show where a value came from and ask about the fields it could not find. "auto" (default): traced with the grounding model, or by plain text alignment when no grounding model is available. "required": the step fails when the grounding model cannot be found. "off": not traced. The grounding is kept with the step, not in its output. |
| `groundingModel` | `string` | The model of the grounding pass, as `provider/model`. Default: the organization's default model. |
| `groundingReasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `groundingExamples` | `array` | Optional few-shot examples pinning grounding to verbatim source text per field. |
| `reviewOn` | `"medium_or_low" \\| "low_only"` | Which confidences mark a field for review. "low_only" (default): only fields whose value was not found in the text. "medium_or_low": also approximate and derived matches. |

### `ai.classify`: Classify

Pick one label for a text. Was `ai.classify`.

| Setting | Type | Notes |
| --- | --- | --- |
| `text` | `string` | **required**; was `input`; The text to classify. |
| `labels` | `readonly (string \| { name: string; description?: string })[]` | **required**; Two or more labels: a name, or { name, description }. |
| `instructions` | `string \| ProjectFile \| readonly (string \| ProjectFile)[]` | was `prompt`; Guidance the model always reads. Text, an imported text file of the project, or a list of both, joined in the order written (import style from './style.md'; instructions: ['Dates are day first.', style]). Markdown .md, text .txt or CSV .csv files; at most 200,000 characters in all. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `maxInputTokens` | `integer` | Max input tokens. A longer text is cut at this limit, and the step keeps a warning that says how much of it the model read. Omit for no limit. |

### `ai.labelPages`: Label pages

Give every page of a parsed document zero or more labels. Was `ai.classify-pages`.

| Setting | Type | Notes |
| --- | --- | --- |
| `document` | `ParsedDocument \| readonly ParsedPage[]` | **required**; was `input`; The output of ai.parse, or its pages. |
| `labels` | `readonly (string \| { name: string; description?: string })[]` | **required**; One or more labels: a name, or { name, description }. |
| `instructions` | `string \| ProjectFile \| readonly (string \| ProjectFile)[]` | was `prompt`; Guidance the model always reads. Text, an imported text file of the project, or a list of both, joined in the order written (import style from './style.md'; instructions: ['Dates are day first.', style]). Markdown .md, text .txt or CSV .csv files; at most 200,000 characters in all. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `windowTokenBudget` | `integer` | Per-window token ceiling. Pages are packed into windows under this budget; one LLM call per window. Defaults to env SPLIT_WINDOW_TOKEN_BUDGET (20000). |

### `ai.split`: Split into sections

Find known, named sections inside one document. Was `ai.split`.

| Setting | Type | Notes |
| --- | --- | --- |
| `document` | `ParsedDocument \| readonly ParsedPage[]` | **required**; was `input`; The output of ai.parse, or its pages. |
| `sections` | `array` | **required**; Named sections to find in the document |
| `instructions` | `string \| ProjectFile \| readonly (string \| ProjectFile)[]` | was `rules`; Rules the model always reads, for example what closes a section. Text, an imported text file of the project, or a list of both, joined in the order written (import style from './style.md'; instructions: ['Dates are day first.', style]). Markdown .md, text .txt or CSV .csv files; at most 200,000 characters in all. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `windowTokenBudget` | `integer` | Override the estimated per-window token ceiling. Oversized pages are subdivided with overlap while retaining their original page index. Defaults to env SPLIT_WINDOW_TOKEN_BUDGET or 20000. Inputs requiring more than 64 LLM windows are rejected before calls begin. |

### `ai.segment`: Separate documents

Separate one big scan into an unknown number of typed documents. Was `ai.segment`.

| Setting | Type | Notes |
| --- | --- | --- |
| `document` | `ParsedDocument \| readonly ParsedPage[]` | **required**; was `input`; The output of ai.parse, or its pages. |
| `documentTypes` | `array` | **required**; The document-type taxonomy. The LLM tags each detected document with one of these names, or the reserved "unknown" type when none fit. |
| `instructions` | `string \| ProjectFile \| readonly (string \| ProjectFile)[]` | was `rules`; Rules the model always reads, for example what closes a section. Text, an imported text file of the project, or a list of both, joined in the order written (import style from './style.md'; instructions: ['Dates are day first.', style]). Markdown .md, text .txt or CSV .csv files; at most 200,000 characters in all. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `windowTokenBudget` | `integer` | Override the per-window token ceiling. Defaults to env SPLIT_WINDOW_TOKEN_BUDGET or 20000. |

### `ai.inspect`: Inspect pages

Look at rendered page images and answer with data that fits a schema. Was `ai.vision`.

| Setting | Type | Notes |
| --- | --- | --- |
| `file` | `FileRef` | **required**; was `document`; The file whose pages are looked at. |
| `pageFrom` | `one of several shapes` | First page to inspect (0-based, inclusive). Optional. When omitted, starts from the first page. |
| `pageTo` | `one of several shapes` | Last page to inspect (0-based, inclusive). Optional. When omitted, runs to the last page. When BOTH pageFrom and pageTo are omitted, the whole document is inspected in chunks of maxPages (divide-and-conquer, results merged). |
| `pageIndices` | `readonly number[]` | The 0-based pages to look at, for example steps.pageKinds.byLabel.signature. |
| `schema` | `zod object \| JSON Schema` | **required**; The shape of the answer: a zod object or a JSON Schema object. |
| `instructions` | `string \| ProjectFile \| readonly (string \| ProjectFile)[]` | was `prompt`; What to look for: guidance the model always reads. Text, an imported text file of the project, or a list of both, joined in the order written (import style from './style.md'; instructions: ['Dates are day first.', style]). Markdown .md, text .txt or CSV .csv files; at most 200,000 characters in all. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. It must read images. |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `renderScale` | `number` | PDF render scale (1.0 = 72 DPI). Raise for small text or weak VLM OCR. Capped at 6 to avoid oversized page rasters. |
| `imageQuality` | `integer` | JPEG quality for rendered pages (default 85). |
| `maxPages` | `integer` | Chunk size: the maximum pages sent to the vision model in a single call. When the inspected range (or the whole document) is larger, it is split into chunks of this size and the per-chunk results are merged by a reduce pass. The reduce follows each field's DESCRIPTION: a boolean described as "present on any page" is OR-ed, one described as "true for every page" is AND-ed, and list fields are concatenated. The merge is most reliable for boolean/scalar claims; for schemas that AGGREGATE long lists across chunks it can still drop or reorder items, so prefer a bounded page range for large list extraction. Default 20, capped at 100. |

### `ai.searchFiles`: Search files

Answer a question from the files of a ZIP archive, with citations. Was `ai.search-files`.

| Setting | Type | Notes |
| --- | --- | --- |
| `archive` | `FileRef` | **required**; The ZIP archive or ASiC container (.asice, .sce, .asics, .scs) to search. |
| `query` | `string` | **required**; Natural-language question to answer from files inside the archive. |
| `root` | `string` | Optional folder prefix inside the archive. When set, only files under this path are in scope. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | Reasoning effort for models that support it. Omit to use the selected model's default. |
| `maxIterations` | `integer` | default `12`; Maximum investigation turns. Default 12, capped at 50. |
| `maxFiles` | `integer` | default `50`; Maximum files the step may open. Default 50, capped at 200. |

### `ai.describeFigures`: Describe figures

Crop every figure of a parsed PDF and describe each crop with a vision model. Was `ai.figure-crops`.

| Setting | Type | Notes |
| --- | --- | --- |
| `file` | `FileRef` | **required**; was `input`; The PDF. |
| `document` | `ParsedDocument` | **required**; was `parseOutput`; The output of ai.parse for the same file. |
| `model` | `string` | was `provider`; The model, as `provider/model`: an id that `eigenpal models list` shows (the models this installation offers), the same id as the workflow's `model`. Left out, the workflow's model, then the organization's default. It must read images. |
| `instructions` | `string` | was `figureInstructions`; How to describe a figure. |
| `maxFigures` | `integer` | default `40`; Cap on figures processed per document |
| `minAreaFrac` | `number` | default `0`; Skip figures below this page-area fraction (logos/decorations) |
| `includeCrops` | `boolean` | default `false`; Include base64 JPEG crops in output (heavy; default off, captions + bboxes only) |
| `renderScale` | `number` | default `1`; Scale factor for rendering PDF pages before cropping |
| `imageQuality` | `integer` | default `85`; JPEG quality for crops |
| `reasoningEffort` | `"none" \\| "minimal" \\| "low" \\| "medium" \\| "high" \\| "xhigh" \\| "max"` | was `llmReasoningEffort`; Reasoning effort for models that support it. Omit to use the selected model's default. |

### `file.fillTemplate`: Fill a template

Fill a Word or Excel File template of the project with data and store the result as a file. Was `transform.template`.

| Setting | Type | Notes |
| --- | --- | --- |
| `template` | `ProjectFile \| string` | **required**; The File template: a Word .docx or Excel .xlsx file of the project, imported (import offerLetter from './offer-letter.docx'; template: offerLetter). A run fills the file as its own build has it. Deprecated: an id of the old templates table ('tmpl_...'). It still runs; a later release will remove it. |
| `data` | `object` | **required**; The values the template refers to, by placeholder name. Word (.docx, docxtemplater): {field} for a value; {#items}...{/items} repeats for each item of a list, with the item's fields inside ({#items}{name}{/items}); {#flag}...{/flag} shows when flag is set and {^flag}...{/flag} when it is not; an object's fields go inside its section ({#client}{name}{/client}), dotted names such as {client.name} are not read. Excel (.xlsx, xlsx-template): {field} or {client.name} in a cell for a value; {table:items.field} in a row repeats that row for each item of items. One pair of braces, as in Word. |
| `filename` | `string` | was `outputFilename`; The name of the file it produces. |
| `highlightNotFound` | `boolean` | default `true`; Highlight missing variables with red-colored text in the output document (DOCX only; ignored for XLSX) |
| `notFoundText` | `string` | default `"NOT FOUND"`; Text to display for missing variables when highlightNotFound is enabled (DOCX only; ignored for XLSX) |

### `file.embedText`: Make searchable

Write the recognised text into a scanned PDF or image, so that it can be searched. Was `transform.pdf-embed`.

| Setting | Type | Notes |
| --- | --- | --- |
| `file` | `FileRef` | **required**; was `input`; The scanned PDF or image. |
| `document` | `ParsedDocument` | **required**; was `parseResult`; The output of ai.parse with word coordinates. |
| `filename` | `string` | was `outputFilename`; The name of the file it produces. |
| `confidenceThreshold` | `number` | default `0.7`; Minimum OCR confidence (0-1) to include a word |

### `file.crop`: Crop regions

Cut regions out of the pages of a file as JPEG images. Was `transform.crop-regions`.

| Setting | Type | Notes |
| --- | --- | --- |
| `file` | `FileRef` | **required**; was `input`; The PDF or image to crop. |
| `regions` | `array` | **required**; Regions to crop, pageIndex + normalized bbox per entry |
| `renderScale` | `number` | default `1`; Scale factor when rasterizing PDF pages before cropping |
| `imageQuality` | `integer` | default `85`; JPEG quality for cropped outputs |
| `paddingFrac` | `number` | default `0.02`; Padding around each bbox as a fraction of the shorter page edge |
| `minCropPx` | `integer` | default `8`; Minimum crop width/height in pixels; smaller crops fall back to the full page |
| `maxRegions` | `integer` | default `100`; Maximum regions processed per invocation |

### `file.readSheet`: Read a spreadsheet

Read the rows of an XLS or XLSX sheet. Was `transform.xlsx-to-json`.

| Setting | Type | Notes |
| --- | --- | --- |
| `file` | `FileRef` | **required**; was `input`; The XLS or XLSX file. |
| `sheet` | `one of several shapes` | Sheet to read: 0-based index or exact sheet name. Omit for the first sheet. |
| `outputCsv` | `boolean` | default `false`; If true, also write CSV to storage and include fileId. Zero-config uses SheetJS CSV of the effective sheet extent, excluding empty trailing rows and columns. When columns, range, headerRow, valueMode, blankCells, or blankRows are set, CSV matches that projection. |
| `includeCellMetadata` | `boolean` | default `false`; Include original cell address, type, raw/displayed value, number format and date rendering. Also includes sheet metadata with the workbook date system. Does not classify identifiers or clean names. |
| `includeMetadata` | `boolean` | default `false`; If true, include sheet metadata and diagnostics in the step output. includeCellMetadata also enables these. Omit to keep output as rows (and fileId when outputCsv is true). Warnings are still logged when this is false. |
| `filename` | `string` | was `outputFilename`; The name of the CSV file, when outputCsv is on. |
| `headerRow` | `one of several shapes` | Header row: a positive 1-based Excel row, or false to keep the first effective row as data. Omit to use the first effective row as the header. When range is set and this is omitted, the first range row is the header. |
| `columns` | `array` | Ordered output columns. Each item needs a key and exactly one source: index (0-based absolute column) or header (exact displayed header text). Named header sources require a header row. Omit to keep every column in the effective range. |
| `valueMode` | `"raw" \\| "displayed"` | default `"raw"`; raw (default) returns typed cached cell values. displayed returns formatted cell text (dates, leading zeros, punctuation, diacritics, embedded newlines). Formulas are never calculated. |
| `range` | `string` | Optional rectangular A1 range without a sheet qualifier, e.g. A1:D20. Disjoint ranges are rejected. |
| `blankCells` | `"empty_string" \\| "null" \\| "omit"` | default `"empty_string"`; How truly empty cells appear in each row object. Default empty_string. 0, false, and a formula that cached an empty string are not empty cells. |
| `blankRows` | `"skip" \\| "keep"` | default `"skip"`; skip (default) drops rows whose projected columns are all truly empty. keep retains them. Detection uses projected columns only. |
| `limits` | `object` | Optional workload caps that can only lower the server defaults. Omitted fields use the server defaults. |

### `file.writeSheet`: Write a spreadsheet

Write rows into an XLSX file: one sheet (rows and columns) or several (sheets). Was `transform.json-to-xlsx`.

| Setting | Type | Notes |
| --- | --- | --- |
| `filename` | `string` | Output filename; .xlsx is added if omitted |
| `columns` | `array` | Ordered columns for a single-sheet workbook. Use sheets for multiple sheets. |
| `rows` | `readonly object[]` | Array of row objects |
| `sheets` | `array` | Multiple sheets. Do not combine with top-level columns/rows. |
| `limits` | `object` | Optional workload caps that can only lower the server defaults. Omitted fields use the server defaults. |

### `file.listArchive`: List an archive

List the entries of a ZIP archive. Was `transform.archive-list`.

| Setting | Type | Notes |
| --- | --- | --- |
| `archive` | `FileRef` | **required**; The ZIP archive or ASiC container (.asice, .sce, .asics, .scs). |
| `prefix` | `string` | Optional folder prefix inside the archive after path normalization (for example invoices or invoices/). |
| `search` | `string` | Optional case-insensitive substring match on the normalized archive path. |
| `offset` | `integer` | Number of matching entries to skip after sorting. Default 0. |
| `limit` | `integer` | Maximum matching entries to return after sorting. Capped at 10000. Omit to return every matching entry up to that cap. |

### `file.extractArchive`: Extract from an archive

Take exactly one file out of a ZIP archive. Was `transform.archive-extract`.

| Setting | Type | Notes |
| --- | --- | --- |
| `archive` | `FileRef` | **required**; The ZIP archive or ASiC container (.asice, .sce, .asics, .scs). |
| `path` | `string` | **required**; The path of the one file to take out, for example entry.path of a file.listArchive entry. |

### `file.merge`: Merge files

Merge PDFs, images and Office documents into one PDF, in order. Was `transform.merge-documents`.

| Setting | Type | Notes |
| --- | --- | --- |
| `files` | `readonly FileRef[]` | **required**; The files, in order. |
| `filename` | `string` | Filename of the merged PDF. Defaults to merged.pdf; .pdf is appended when missing. |

### `http.request`: HTTP request

Make an HTTP request from the worker. Client certificates and secret variables stay with the worker. Was `action.http`.

| Setting | Type | Notes |
| --- | --- | --- |
| `url` | `string` | **required**; Request URL |
| `method` | `"GET" \\| "HEAD" \\| "POST" \\| "PUT" \\| "PATCH" \\| "DELETE"` | default `"GET"` |
| `headers` | `Record<string, string>` | HTTP headers |
| `body` | `unknown` | Request body (JSON or string) |
| `timeout` | `number` | default `30000`; The request's own limit in milliseconds. Default: 30000. |
| `insecureSkipTlsVerify` | `boolean` | default `false`; If true, skip TLS certificate verification (use only for read-only public endpoints with bad/expired certs) |
| `clientCertificate` | `env.NAME` | A variable that holds the client certificate: env.NAME, listed in the step's env. |
| `clientCertificatePem` | `env.NAME` | A variable that holds the client certificate as PEM: env.NAME, listed in the step's env. |
| `clientPrivateKey` | `env.NAME` | A variable that holds the private key: env.NAME, listed in the step's env. |

### `email.send`: Send an email

Send an email through one of the organization's email servers. Was `action.email`.

| Setting | Type | Notes |
| --- | --- | --- |
| `server` | `string` | **required**; Name or id (`ems_…`) of an email server of the organization |
| `to` | `one of several shapes` | **required**; Primary recipient(s). String, comma-separated list, or nonempty string array. Combined with cc and bcc, at most 10 recipients. |
| `cc` | `one of several shapes` | Carbon-copy recipient(s). String, comma-separated list, or string array. Combined with to and bcc, at most 10 recipients. |
| `bcc` | `one of several shapes` | Blind carbon-copy recipient(s). String, comma-separated list, or string array. Combined with to and cc, at most 10 recipients. |
| `replyTo` | `string` | Reply-To address |
| `subject` | `string` | **required**; Email subject |
| `text` | `string` | **required**; Plain-text email body (max 50KiB) |
| `attachments` | `readonly (FileRef \| { fileId: string; filename?: string })[]` | Optional same-run attachments as { fileId, filename? } or a bare fileId string (12MiB combined) |

### `web.read`: Read a web page

Read a web page as Markdown. Was `action.website-reader`.

| Setting | Type | Notes |
| --- | --- | --- |
| `url` | `string` | **required**; Website URL to fetch |
| `timeout` | `number` | default `30000`; Timeout in milliseconds |
| `encoding` | `"auto" \\| "utf-8" \\| "latin1" \\| "windows-1250" \\| "windows-1252" \\| "iso-8859-2"` | default `"auto"`; Response encoding. Auto detects from Content-Type header and HTML meta tags. |
<!-- GENERATED:STEP_CATALOG END -->
