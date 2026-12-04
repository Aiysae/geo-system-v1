# image-text-campaign attribution

The controlled image-text templates in `src/lib/image-text/template.ts` adapt the
single-company and top-three editorial layouts from **image-text-campaign**.

- Upstream: https://github.com/jonesgertrude63-ship-it/image-text-campaign
- Reviewed revision: `1f5b97a4ea891a2947b050f9b4139fba9ca0bc8a`
- Copyright (c) 2026 Ethan
- License: MIT, reproduced in `LICENSE`
- Original templates: `original/template_single.html` and `original/template_top3.html`

The adaptation preserves the paper/blue/amber editorial palette, photo fades,
data cards, split photograph layouts, and the three-brand cover/comparison.
It replaces placeholder replacement and fixed text coordinates with escaped
structured fields, wrapping layouts, local fonts and measured overflow checks.
The original files are retained for attribution/reference and are never served
or rendered by the application. Upstream prompts and scripts are not executed.
