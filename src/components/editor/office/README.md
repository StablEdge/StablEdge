# Office editor modules

`OfficeEditorBody.tsx` is the office-tab container and lifecycle boundary.

- `pptx/`: PPTX subsystem, split by responsibility:
  - `constants.ts` / `pptxStyleOptions.ts`: cross-cutting constants and style option lists (single source, zero magic values).
  - `model/`: pure OOXML parsing and derived selectors (`pptxModel`, `pptxModelSelectors`, `pptxLayout`, `pptxTheme`, `pptxOoxmlStyle`, `pptxGraphicShapes`, `pptxMedia`, `pptxZip`). No React.
  - `render/`: pure shape-tree / paragraph-run renderers that map `PptxModel` to layout boxes and CSS (`pptxShapeTreeRenderer`, `pptxTextRenderer`, preview HTML/CSS).
  - `editing/`: selection model and manual ChangeSet diffing (`pptxSelection`, `pptxChangeSet`).
  - `ui/`: React components that consume render output and host overlays (`HumanOfficePptxEditor`, `OfficeRibbon`, `PptxParagraphRow`, `PptxSlideThumb`).
  - `tests/`: Vitest specs for the pure layers.
- `docx/`: reserved for Word/DOCX editor integration.
- `xlsx/`: reserved for Excel/XLSX editor integration.
- `common/`: reserved for shared Office tab primitives once more than one engine needs them.

Keep file-format-specific OOXML logic inside its format folder. The top-level office folder should stay thin. Complex OOXML layout rules belong in `render/` pure functions, not in React components.
