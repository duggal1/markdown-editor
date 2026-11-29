# Architecture preview design failure

## Observed failure (November 30, 2026)

The supplied screenshots show square corners, hard linear connectors, flat arrowheads and blue-dominant sketch borders. The diagram rendered, but the visual finish was not the intended sketch language. The inline renderer had a fixed palette and its cache did not include the current accent; the separate architecture view defaulted to monochrome blue and hard-coded blue arrows. Both were independent styling systems.

## Rules for the correction

- Use the actual selected Flow accent for approximately 30% of node strokes and edge strokes, independently. Allocate the remaining marks to distinct solid Tailwind 600-family colors. No gradients or forced blue.
- Keep source text and graph semantics intact. Rounded corners around 12px, curved connections, round joins and caps. Dotted hierarchy in the architecture view; preserve Mermaid's authored dotted edges and use a continuous underlay for decorative pencil texture on selected solid edges.
- Arrowhead ink matches its connection. Sketch outline is deterministic, restrained and softly curved, not a rigid rectangle or aggressive hatch.
- Clean mode shares the palette and rounded geometry without the pencil pass. Neutral surfaces and readable labels remain appropriate to the document theme.
- Never alter source Markdown, force an inferred dependency or execute Mermaid content in the application origin as an interactive SVG. Preserve fallback and bounded caches.

## Acceptance checks

Change every accent, including orange and rose, without reloading; inspect both Sketch and Clean modes in split and preview, light and dark. Verify the supplied runtime graph has all 11 nodes and 11 directed connections, and inspect branch routes, arrowheads, node corner radii and the absence of stale blue. Test malformed and non-flowchart Mermaid input, source fallback, hierarchy cycles and long documents. Palette-count and connector-endpoint tests belong in CI. A successful merge is not proof of visual fidelity; compare actual browser screenshots before declaring that complete.
