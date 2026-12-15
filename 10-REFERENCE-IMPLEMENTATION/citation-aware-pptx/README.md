# Citation-aware PPTX starter

This is a small reference implementation for the toolkit's native-editable PPTX lane. It accepts a JSON slide plan with a source ledger, checks that each claim points to a source and is used by a slide, then exports editable PowerPoint text and rectangle shapes. It is a deterministic adapter, not an AI model, web research service, document parser, full application, or replacement for an Office-compatible renderer.

## Requirements and quick start

- Node.js 18 or later
- Node.js standard library only; no package installation or network access

From the repository root in PowerShell:

```powershell
node .\10-REFERENCE-IMPLEMENTATION\citation-aware-pptx\build_deck.mjs validate .\10-REFERENCE-IMPLEMENTATION\citation-aware-pptx\examples\demo-deck.json
node .\10-REFERENCE-IMPLEMENTATION\citation-aware-pptx\build_deck.mjs build .\10-REFERENCE-IMPLEMENTATION\citation-aware-pptx\examples\demo-deck.json --output .\demo.pptx
```

The demo cites this repository's architecture and design guidance. Its citations are example inputs; the tool does not fetch URLs, verify source contents, or decide whether a claim is supported.

## Input contract

The JSON plan has `title`, `audience`, `sources`, `claims`, `slides`, and an optional `theme`. Each claim has a stable `claim_id`, text, and one `source_id`; each source has a title, HTTPS URL, access date, and support note. Slides have stable IDs, action titles, takeaways, and claim IDs. The first slide is `title`; the last is `closing` for multi-slide plans. Intermediate layouts are `statement` or `evidence`.

The validator rejects duplicate or dangling IDs, orphan claims, unsupported slide types, non-HTTPS source links, invalid theme colors, and oversized text fields. Validation is structural only: it does not fact-check the source ledger.

## Output contract and limits

- Native editable text boxes and simple shapes in a 16:9 `.pptx`.
- Citations are printed as selectable text on slides; URLs are not converted to hyperlinks.
- No charts, images, speaker notes, font embedding, web ingestion, AI calls, or claims of Office compatibility testing are included.
- The output has not been visually inspected in PowerPoint/LibreOffice by this reference implementation. Run the repository's deck QA workflow in a target renderer before using exported files as final presentations.
- The PPTX package is written with Python's standard `zipfile` and XML libraries. This avoids adding PptxGenJS or its transitive dependencies, including the `image-size` path flagged in the prior starter's audit report.

## Tests and package

Run focused tests:

```powershell
node --test .\10-REFERENCE-IMPLEMENTATION\citation-aware-pptx\tests\build_deck.test.mjs
```

Create the repository deliverable ZIP (the package contains only this starter's source, example, tests, README, and notice):

```powershell
node .\10-REFERENCE-IMPLEMENTATION\citation-aware-pptx\build_deck.mjs package --output .\release\canvas-repo-Git-comp.zip
```
