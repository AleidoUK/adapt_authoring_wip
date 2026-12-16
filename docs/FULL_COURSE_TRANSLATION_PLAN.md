# Full Course translation implementation plan

## Goal

Add a shared translation workflow for Full Courses:

1. Export translatable content as XLIFF, CSV or JSON, or translate it using Azure AI Translator.
2. Validate the translation and create a linked, independently editable course copy.
3. Review the translated copy in the Full Course Editor.
4. Publish or export selected linked translations together as a multilingual course.

The original course remains unchanged. Both manual and AI translation use the same ordered field
inventory, validation and copy-creation pipeline.

## Current starting points

- [Full Course storyboard traversal](../lib/storyboard.js) walks the saved course structure in
  display order, but deliberately omits some content and is not a complete translation export.
- [Schema-driven field walking](../lib/lightcoursewordcount.js) identifies fields marked as
  translatable. Plugin schemas need to be resolved for each relevant location.
- [Full Course copy](../lib/fullCourseCopy.js) creates independent records, remaps supported page
  and menu references and returns an ID mapping.
- [Light Course Word import](../lib/lightcourse/documentImport.js) demonstrates validating mapped
  fields before applying changes; it is not an existing Full Course translation importer.
- [Grunt translation tools](../grunt-AI-Translations/README.md) and their Azure integration are
  reference material, not production-ready Authoring Tool services.
- The repository includes Adapt's Language Picker. The existing output pipeline writes one
  language at a time, and the [source import check](../plugins/output/adapt/importsourcecheck.js)
  currently selects the first language folder.

## Stage 1: Translation field inventory

Build a shared, schema-driven representation of a course's translatable content.

- Traverse course, menus, submenus, pages, articles, blocks, components and nested items in saved
  display order, following the ordering principles of Content preview.
- Include applicable course, component, extension, menu and theme fields, including translatable
  accessibility text and settings that Content preview does not show.
- Associate each field with a stable identifier, its original value, course location and field
  path. Record sufficient snapshot information to detect source or structural changes.
- Preserve rich-text formatting and protect IDs, URLs, variables and other non-translatable
  content. Do not treat structural labels or metadata as course text.
- Identify missing or unsupported schemas explicitly; do not silently claim an incomplete
  inventory is complete.
- Define how disabled content and empty fields are included, and document any exclusions.

**Acceptance:** Representative courses produce a complete, deterministic field list in the
expected order without changing saved course data.

### Stage 1 foundation

The backend inventory service is [fullCourseTranslationInventory.js](../lib/fullCourseTranslationInventory.js).
It is not yet exposed in the editor or as an export. Call `build(course, tenantDb, schemaDb,
baseSchemas)` with a saved course and the Authoring Tool's base content schemas. It returns:

- `fields`, in course/tree order, with an opaque stable `id`, `recordType`, `recordId`, ancestor
  `location`, stored `path` (an array of property names and array indices), and exact source `value`.
- A versioned SHA-256 `snapshot` of the saved course, configuration, content records and schemas.
  Record and plugin retrieval order does not change the snapshot. Changes to content, structure,
  configuration or schemas invalidate it, even when they concern excluded fields. Array indices
  are only safe to reuse when the snapshot still matches.
- `warnings` identifying stored plugin data not described by its schema. These may include
  non-translatable plugin metadata; they must be reviewed rather than treated as proof that the
  inventory is complete.
- `inactiveExtensionFields` identifies global fields omitted from new translation exports when all
  saved instances of their extension are explicitly disabled and course data contains no direct
  reference to those globals. Active or uncertain extensions are retained.

Course and configuration fields precede the tree; siblings use saved sort order with ID as a
deterministic tie-breaker. Selected extension, menu and theme schemas and component and plugin
globals are included alongside the base schemas. Fields use schema property order, with array
items in saved order. Disabled content (`_isAvailable: false` or `_isEnabled: false`, including
schema defaults and disabled ancestors) and absent, empty or whitespace-only strings are excluded.
Visually empty rich-text markup is also excluded unless it has an accessibility/title attribute.
Plugin globals are evaluated separately from individual plugin instances. Rich text is returned
unchanged; asset fields are excluded. Values such as HTML attributes and embedded placeholders
are not separately extracted or validated at this stage.

Missing selected schemas, unsupported schema constructs, invalid field data, duplicate IDs and
detached records raise errors. Unknown stored fields within described plugin data produce warnings;
schema metadata that incorrectly omits a translatable flag cannot be detected automatically.
Only saved values are inventoried, not translatable defaults absent from stored records. Schema
references in the root Authoring Tool models are outside the field walk; nested references and
schema composition constructs are rejected when encountered in stored data. The database reads
are not an atomic snapshot: later export/import work must recheck the snapshot before applying a
translation and protect rich text, URLs, IDs and placeholders during translation.

## Stage 2: Linked course copies

Refactor the existing Full Course copy operation into a reusable service.

- Create an independent copy with new content IDs, asset associations and appropriate permissions.
- Persist the relationship between the parent course and each translation, including the target
  language, source snapshot and original-to-copy content ID mappings.
- Preserve the existing page and menu reference remapping, extending it where other reference
  forms are needed for translation and multilingual publishing.
- Mark completed copies as ready while retaining explicit incomplete/failure states.
- Surface copy and remapping failures and handle incomplete copies explicitly.

**Acceptance:** The copied course can be edited independently, its supported internal links work,
and its relationship and mappings remain available after the copy completes.

### Stage 2 foundation

The existing duplicate action and the translation-copy foundation share
[fullCourseCopy.js](../lib/fullCourseCopy.js). The internal `CourseContent.createTranslationCopy`
service checks access to the source, verifies the Stage 1 snapshot and rejects inventory warnings
before copying. It rechecks the source after copying, sets the target language and direction, and
stores the source ID, snapshot, target language, completion status and complete content ID mapping on
the translated course. Metadata is editor-only and cannot be set through ordinary course create
or update requests. The translated copy starts private to its creator (administrators retain
their normal access); an ordinary duplicate is not automatically linked as a translation.

The copy has its own course records and asset associations but refers to the same asset-library
files as the source. Replacing a shared library asset can therefore affect both courses. Supported
page and menu references are remapped using the existing copy rules. Stage 4 additionally handles
the quoted rich-text links described below; other link forms require further work before publishing.

An incomplete translation copy is kept private and marked `failed` with the mappings created so
far; the error identifies the copy. If marking it fails, that failure is reported too. An
administrator or the creator may need to remove the incomplete copy manually. A failed
permission grant is reported rather than silently treated as success. The snapshot checks are not
an atomic database transaction; import and publishing must continue to verify the source and
provide appropriate concurrency protection. Stage 2 alone did not expose a translation action,
management screen, import or export; later stages add these.

## Stage 3: Translation export

Add **Translation export** to the [Manage translations overlay](../frontend/src/modules/editor/global/templates/editorTranslationManagement.hbs).
Offer a choice of:

- **XLIFF**, for translation software.
- **CSV**, for spreadsheet-based translation and review.
- **JSON**, for automated translation workflows.

All formats must represent the same ordered field inventory. They need enough identifiers and
snapshot information for reliable import. CSV can expose identifiers and context columns alongside
source and target text; those columns are metadata, not content to translate. XLIFF and JSON should
carry equivalent mapping data.

Preserve formatting safely and support text containing commas, line breaks and special characters.
Do not add storyboard labels to the translatable field values.

**Acceptance:** The three formats export the same content in the same order and open correctly in
their intended tools.

### Stage 3 implementation

The Full Course **Manage translations** overlay offers **Export translation** in XLIFF 1.2, JSON or
CSV. It uses saved content and checks both course and tenant access. The source language comes
from the saved course configuration. All formats use the same Stage 1 ordering, IDs, stored paths,
source language and snapshot; target fields start empty. Missing schemas, inventory warnings,
invalid language and courses with no translatable fields block the export with an error.
Empty plugin-location placeholders and saved empty-string defaults for object fields are accepted;
any runtime fallback text not present in the saved course is not included and may need separate
translation review.
Fields containing only protected placeholders or links are omitted from file export formats;
they remain unchanged in the copy. Embedded placeholders remain in exported text. Existing exports
that include standalone protected fields are still accepted. Extension globals identified as inactive
are omitted from file and AI translation, but older files containing them remain importable.
New translation baselines omit these fields unless the import actually translated them; they are
reported as added if the extension later becomes active.

JSON stores the metadata and an ordered `fields` array. XLIFF 1.2 uses one `trans-unit` per field,
with the snapshot in the file header and record/path context on each unit. Rich text is XML-escaped
and remains source text, rather than being converted to XLIFF inline codes. XML-incompatible
characters cause an explicit error. CSV uses UTF-8 with a BOM, quoted fields and a header row;
metadata is repeated per field. To prevent spreadsheet formula execution, a source beginning with
formula-like content or a leading tab/newline is prefixed with an apostrophe and marked
`source_escaped=1`. The importer reverses that encoding and validates the original source and
snapshot, rather than treating the prefix as course content.

Keep the original file and metadata intact. External translation tools and spreadsheets may alter
markup, whitespace or metadata, so import validates the complete file and protected content before
creating a copy.

## Stage 4: Translation import

Add a translation import action for the exported formats.

- Select the target language and text direction.
- Validate the entire file, identifiers, source snapshot, field types and protected content before
  creating a course copy.
- Report missing, duplicated, unexpected, malformed or stale fields clearly; do not guess mappings.
- Use the shared copy service, apply validated translations to the mapped copied records, remap
  applicable internal references and update language settings.
- Leave the original course unchanged. Surface failures and ensure incomplete output is handled
  explicitly.

**Acceptance:** Each supported format can be exported, translated and imported into a correctly
linked copy; invalid imports do not modify the source.

### Stage 4 implementation

The Manage translations overlay also accepts a translated XLIFF 1.2, JSON or CSV file, a target language code
and direction. Before creating a copy, import checks tenant and course access, course creation
permission, the fresh inventory and snapshot, every field ID, original source, location and path.
Blank targets, missing translatable or duplicated fields, modified markup, links or protected placeholders are
rejected by default. The import screen lists each protected-content issue with the original and supplied
text and expected and actual protected content. If the only problems are missing protected content,
an administrator can explicitly confirm an import of the supplied text. For this override, markup must
either be unchanged or completely removed, and protected tokens may only be removed, not added or
changed. Unsafe or partially modified markup, invalid metadata and blank targets remain blocked.
The translated course may malfunction until the issues are fixed. A historical CSV report containing
source and translated record IDs, field paths and values at import is saved with the linked translation;
download it from Manage translations on the original course. Its contents do not update as fields are fixed.
The markup check allows translated `alt`, `title` and `aria-label` text. XLIFF import currently accepts the exported
single ungrouped file with plain-text source and target elements; inline XML and restructurings by
CAT tools are explicitly unsupported and have not been tested with individual CAT products.

After validation, the copy service remaps the inventory to the copied records, applies the targets,
sets language and direction, rechecks the source, then marks the private copy `ready`.
Older `awaiting_review` and `reviewed` copies remain editable without a review step.
Quoted rich-text `<a href="#/id/PAGE_ID">` references are remapped; other rich-text link forms are
not. A failed operation identifies the incomplete private copy, which may require manual cleanup.
The original course and shared asset-library files are not modified. Source checks are not an atomic
database transaction, so concurrent edits remain a limitation.

Copies created before the course schema persisted translation metadata may lack their link and
content ID mapping, even if a baseline was saved. After updating and restarting the server,
re-import the translation to create a linked copy. Existing copies are not changed; preserve any
subsequent edits before replacing them.

## Stage 5: Azure AI translation

Add an **AI Translate Course** button beneath **Export document** in the Full Course Editor.

- Provide source and target language selection, an approved Azure configuration and optional
  glossary selection.
- Translate the Stage 1 inventory using server-side requests, batching where appropriate and
  observing service limits. Show progress and actionable failures.
- Preserve and validate rich text, glossary markers, placeholders and protected values.
- Pass completed results through the same validation and copy-creation process as manual imports.
- Keep credentials and glossary terms server-side; restrict access by tenant and role.
  Validate configured endpoints and avoid logging credentials or course text.
- Clearly indicate that course content is sent to Azure and may incur charges.
- Review the existing Grunt and demo approaches for reuse, but harden error handling, logging,
  glossary processing and request efficiency rather than integrating them unchanged.

**Acceptance:** Successful translations create a linked copy. Failed or incomplete
jobs do not report success or change the original course.

### Stage 5 progress

The independent [credential store](../lib/translationCredentialStore.js) encrypts each tenant and
client configuration with AES-256-GCM and authenticates its tenant/client identity. The server
encryption key must be supplied separately as the 64-hex-character
`ADAPT_TRANSLATION_CONFIG_KEY` environment variable from a secure deployment secret manager; do
not add it to source files or a public build. Files live under the git-ignored
`data/translation-credentials` directory. They and their tenant directories are restricted to the
server account; decryption rejects tampering. HTTPS, server access controls, protected backups and
secure key storage are still required. Anyone controlling the application process or its key can
read the credentials. Losing the key makes stored credentials unreadable; key rotation and
recovery tooling have not yet been implemented.

An operator can perform a one-time import of a single client from an example `.env`, using the
server account and its encryption-key environment:

```
node scripts/import-translation-credentials.js TENANT_ID CLIENT PATH_TO_EXAMPLE_ENV
```

The client corresponds to `AZURE_CLIENT_KEY`, `AZURE_CLIENT_ENDPOINT` and
`AZURE_CLIENT_LOCATION` (with `CLIENT` replaced by the selected name, in uppercase). The import
does not modify the example file or overwrite an existing client. Repeat it for each tenant/client
pair; preserve the spelling of client identifiers. Only the Translator key, endpoint and region
are imported—not glossary or storage URLs. The example repository is not required afterwards.
Azure public Translator and resource-specific Cognitive Services HTTPS endpoints are supported;
private/custom endpoint domains are not yet supported.

The standalone [Azure request client](../lib/azureTranslator.js) sends server-side Text
Translation API v3 requests to approved Azure HTTPS endpoints, batching up to 1,000 strings and
50,000 UTF-16 code units per request. It checks response counts, language and nonblank results,
limits response size, times out and reports failures without logging request or response content.
It does not automatically retry potentially billable requests.

The internal [course translation service](../lib/azureCourseTranslation.js) masks markup,
entities, links and placeholders with protected HTML markers, translates text and accessible
attributes, and rejects altered or missing markers. It validates the complete result using the
manual-import checks. The copy service checks creation and source access before Azure, rechecks
the source after translation and again while creating the private copy. Failures before
copying leave no copy. Tests use synthetic Azure responses; marker behaviour and the complete
workflow have not yet been tested with a live Azure resource.

The **AI Translate Course** action is enabled by default for **Super Admins** beneath **Export
document**. Set `enableAITranslation` to `false` in `conf/config.json` to disable it, and restart
the server after changing the setting. If the server loads configuration from environment variables
instead (when `serverPort` is set), use `enableAITranslation=n` to disable it. The encryption key
must be supplied separately as described above before configuring clients or translating. Super
Admins need course creation and source access to translate; clients are scoped to the current
tenant. Stored keys are never returned to the browser. The overlay requires acknowledgement that
content is sent to Azure and may incur charges.

Super Admins can create, edit and delete named glossaries per tenant and client, edit individual
terms, and import terms from a CSV before saving. Choose a matching source and target language
pair when creating the glossary. CSV files must be UTF-8, at most 2 MB and contain 1 to 1,000
unique plain-text rows. The columns are `source,target` and an optional
`keep_capitalization` (`true` or `false`, default `true` when omitted). Imported terms are
editable before saving. For example:

```csv
source,target,keep_capitalization
apple,Pomme,false
brand,MyBrand,true
```

Download the glossary CSV template in the overlay and replace its example rows with your terms.
Choose an existing glossary and select **Load glossary** to edit it, or choose **New glossary**
to prepare the fields for a new one; save after editing or importing terms.

The tool stores glossary terms in the tenant database, not in Azure Blob Storage. Existing
Azure-linked glossaries must be imported again; their old encrypted link files are not deleted.
Protect database access and backups as glossary terms are stored alongside other authoring data,
not encrypted by the translation credential key. A revision check prevents concurrent editors
from silently overwriting one another. Each translation uses the saved glossary snapshot loaded
when the job starts, even if a glossary is subsequently changed or deleted.

Matching is case-insensitive, longest first, and uses Unicode word boundaries. Terms cannot span
markup, entities or placeholders; text in supported accessible attributes is included. When
`keep_capitalization` is `true`, the target is kept exactly as entered. When `false`, its first
cased letter is made uppercase or lowercase to match the first cased letter of the matched
source; the rest of the target is unchanged. This does not adjust grammatical inflection or
sentence context. Matched terms are protected from Azure and substituted by the authoring tool.
Empty, invalid or mismatched selected glossaries stop the translation before an Azure request.
The full translation is validated before copying.

The translation runs independently of the browser request. Its latest job state is stored per
course in the tenant MongoDB database, with an atomic course-level guard shared across server
processes. The editor can reopen and poll the current job, showing its phase and completed Azure
batches. Only the initiating author receives the private result or incomplete-copy ID; source
course access is required to see any job status. The stored record contains the job, owner, course,
target language, timing, progress and result metadata, but not credentials, glossary terms or
course content. Starting another job replaces the previous record; this is not a job history.

There are no automatic retries or resumption after a restart. A job that has not sent a heartbeat
for two minutes is shown as potentially interrupted, but remains locked because the old worker
could still be running. A Super Admin with source access must confirm the worker is stopped on
**all** servers and check for an incomplete copy before manually releasing it. A stopped worker
may already have sent billable requests, and a crash between creating a course and saving its ID
can leave a private incomplete copy that is not identified in the job. A failed state write also
leaves the job locked for investigation. Server clocks must be synchronized across processes.
Manual release does not cancel an in-flight worker; releasing without confirming it has stopped
can cause duplicate charges or copies. Review the course list and Azure charges before retrying.

### Standalone Translator beside Data import

The course editor's left menu provides a separate **Azure Translator** editor directly beneath
**Data import**. It does not create or modify a course. Users with access to the open course can
choose a configured Azure client and a saved glossary, translate plain text or formatted HTML, and
translate supported DOCX, PPTX, XLSX, PDF, TXT and HTML files. The source language defaults to the open course language; the target
language and consent to send content to Azure are required. Glossaries are only selectable when
their saved source/target pair matches the selected languages. Client credentials and glossary
management remain restricted to Super Admins.

Document translation additionally requires separate Azure Blob input and output container SAS URLs
on the Azure client. A Super Admin can enter them in the existing client configuration form or
update both URLs for the selected client in the Azure Translator editor without re-entering the
Translator key, endpoint or region. Both values are encrypted with the other client credentials
and are never returned to the browser. The
input SAS must allow read, write, create, list and delete; the output SAS must allow read, write,
create, list and delete. Both must remain valid for at least ten minutes. Use separate containers
and time-limited SAS tokens, and configure Azure Storage lifecycle cleanup as a backstop. A selected
glossary is uploaded temporarily to the input
container for Azure Document Translation. Uploaded and translated blobs are removed after the
download; if cleanup fails, the utility warns the user to contact an administrator. Documents are
limited to 20 MB. Expired storage SAS credentials disable document translation but do not prevent
text translation; a Super Admin must replace them to restore document support.

Client credential writes use a per-client lock to avoid overwriting concurrent changes. If a
server crashes during an update, a stale `.CLIENT.lock` file may remain in that tenant's private
translation-credentials directory. An administrator should remove that specific lock only after
confirming no server is updating that client.

Document translation uses a synchronous request and polls Azure for up to six minutes; keep the
page open, and ensure the deployment's proxy timeout allows the request to finish. A timeout does
not cancel an Azure job, so check Azure status and charges before retrying. This path requires
live Azure and storage verification before production use.

**Still outstanding:** Live Azure and real-course end-to-end verification, including service
access and the background/recovery workflow. Disable the feature until deployment security
and these limitations have been reviewed.

## Stage 6: Translation management

- Show linked translations on the parent course with their language.
- Allow permitted authors to open and review each translated copy.
- Detect when the parent has changed since translation and mark affected copies as potentially
  out of date.
- Define a refresh workflow that identifies changes without silently overwriting translation
  reviewers' edits.

**Acceptance:** Authors can identify linked translations and detect source changes.

### Stage 6 progress

The chosen refresh approach is to review individual source changes and selectively update the
existing translation, without automatically overwriting reviewers' work. New manual and AI
translation copies now retain their original source-field inventory in the tenant database
(`course_translation_baselines`). The stored baseline contains the original translatable text,
field locations and source snapshot; it is not encrypted separately from the database. Database
access controls, backups and retention must therefore protect it like the course content.
Baselines are stored separately from course data and are not included in exported courses. The
application database account needs permission to create, read, write and delete records in this
collection.

The [baseline service](../lib/fullCourseTranslationBaseline.js) detects changed, added, removed
and potentially moved fields; it verifies stored bytes before use. Source changes unrelated to
translatable fields or plugin/schema changes may not produce individual field differences and
still need separate attention. A failed baseline write fails the translation copy and attempts
cleanup. Deleting a translation copy through the course deletion service removes its baseline;
if cleanup fails after deletion, an explicit error is returned and an administrator must remove
the orphaned baseline. Crashes or direct database deletion may also leave orphaned records.

Translations created before baseline storage have no recoverable original text in their snapshot
hash. They must be reported as baseline-unavailable; the current course must not be silently
treated as their original.

The Full Course editor now has a **Manage translations** overlay. It lists linked copies that
the current user can read, shows each copy's current configured language,
and compares the saved source snapshot with the translation's original snapshot. A
changed snapshot indicates a potentially outdated translation, not necessarily changed text.
Source changes are unknown when the inventory reports unmapped plugin data. Missing historical
baselines are shown explicitly; a matching baseline manifest is checked for integrity when the
comparison is opened. Database, schema and corrupt-baseline errors are reported rather than
treated as unchanged.

The comparison displays previous and current text for added, changed, removed and
potentially moved fields, with record IDs and field paths for locating them. Where a changed
field can be safely located in the original-to-copy mapping, it also displays the current saved
translation. Array-based fields, additions, removals and potentially moved fields must be
reviewed manually; missing or invalid mappings are reported rather than guessed. The displayed
translation is a point-in-time read, not evidence that it is unedited or approved. Where a
matching editor screen can be determined, authors can open that translated record from the
comparison and edit it using the existing course editor. This does not mark the source change as
resolved. Inventories are not atomic snapshots; changes made
while a comparison is being assembled may require refreshing it. Plugin/schema changes and shared
asset changes may need separate review even if no field differences are listed. Saved source and
translation access are checked independently; inaccessible copies are not listed, and comparison
requests recheck both permissions.

The user selected all three methods for selective field updates: direct manual editing, Azure AI
and XLIFF/JSON/CSV exchange. Added, removed or moved pages and components are flagged for manual
handling rather than changed automatically. Authors can now save individual safely mapped,
changed fields from the comparison if they have update access. The saved source snapshot,
translation relationship, target language and direction are rechecked; the saved target value
and its containing top-level property are guarded atomically against concurrent edits. Formatting
and protected tokens are validated as for manual translation import. Normal content update and
audit hooks are run. Array items, structural changes and fields containing page links must still
be edited in the course editor.

The original baseline remains immutable. Before saving, an update attempt is recorded for the
field. A successful manual update records the source field, its language and location, the mapped
target record, target language and direction, and a digest of the saved translation in the same
tenant collection. This record includes source text and is not separately encrypted. The
comparison shows updated fields and flags later source, translation or mapping changes; the
previous source shown for a subsequently changed field is the last recorded update. If the
source reverts to its original snapshot after an update attempt, the copy-level freshness is unknown
until the comparison is examined. An attempt without a recorded update remains visible for manual
review even if the source reverts. Corrupt records cause an explicit error. Removing a copy through
the course deletion service removes these records with its baseline.

An updated field is not an approved translation and does not establish that the copy is current.
The content save, source checks and status recording span multiple documents and are not atomic.
If recording fails after a save, the error says the field was saved but its status was not recorded;
refresh and review it. Out-of-order records can leave a field needing review, and comparisons
are point-in-time reads. Existing ordinary editor saves do not participate in the atomic guard,
and shared asset changes are not covered. Azure and file-based selective updates are
**not implemented yet**. There is no translation approval step.

## Stage 7: Multilingual publishing and source export

**In progress:** Publishing and source export offer a language selector when accessible linked
translations exist. Authors can select the original and/or translations and choose a combined
package or separate packages. The selector warns when translations may be outdated. Each selected
course is authorised and checked again before the package is delivered; jobs use isolated working
directories. Combined packages reject duplicate languages, incompatible shared settings and
configuration assets that cannot safely be localised. Language Picker warns learners that switching
languages resets progress. Framework production build and language metadata have been tested with
isolated fixtures; learner interaction and LMS/SCORM behaviour still need end-to-end testing.
Combined source packages cannot be re-imported into the Authoring Tool.
Downloads use the opened course name with `_langs` appended. In combined packages containing
English (`en`), identical assets with matching file extensions may be shared from the English folder;
assets potentially referenced by other asset files remain in their language folders. Without English,
assets remain separate.

Show **Publish multi-language** and **Export multi-language source** on the parent course when
linked translations exist. Allow authors to select the versions to include.

- Validate access, language codes, translation status, structure, plugin compatibility and
  original-to-copy mappings.
- Assemble the base and selected language folders with their assets and configure Language Picker.
- Reconcile the identities and internal references needed for navigation and tracking across
  language versions. Preserve each translated course's own editable IDs.
- Test language switching, right-to-left languages, assets, deep links and SCORM progress.
- The source importer rejects packages containing multiple language folders rather than silently
  importing only one. Recreating linked translations from such packages is not supported.

**Acceptance:** The selected languages work in the published package and exported source.
Incompatible or incomplete versions are blocked with an explanation; potentially stale versions
are flagged for review rather than blocked.

## Stage 8: Testing, documentation and rollout

- Test representative courses containing Splash, Help, Submenu, Footer, glossary, resources,
  nested items, rich text and accessibility fields.
- Cover malformed imports, stale source snapshots, missing schemas, permission failures,
  interrupted jobs, Azure failures and ID/reference remapping.
- Test multilingual output with the supported framework and LMS/SCORM configurations.
- Update author and administrator documentation, including privacy, glossary and review guidance.
- Roll out behind a feature flag: manual translation first, then Azure and multilingual publishing.

**Acceptance:** The supported workflows are documented, tested end to end and can be enabled
without changing existing single-language export and publishing behaviour.

## Decisions to confirm before implementation

1. Should blank translated fields be rejected or retain their source text?
2. Should Azure credentials be configured by administrators per tenant, entered per job, or both?
3. Refresh choice: review individual changes and selectively update the existing translation.
4. Is importing a multilingual source package back into the Authoring Tool required for the first
   multilingual release?

## Known limitations and risks

- Machine translation requires human review. Images, audio, video and text embedded in graphics
  need separate localisation.
- Fields missing correct translatable schema metadata may be missed until the affected plugin
  schemas are corrected.
- External translation tools must preserve the exported mapping and protected formatting.
- Keeping learner progress while switching languages depends on compatible content structure,
  IDs, Language Picker settings and LMS behaviour; it requires end-to-end testing.
