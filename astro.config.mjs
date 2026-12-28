import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import { readdirSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

/**
 * Every build gives the stylesheet a new file name, and the old file disappears. A page a browser (or Google) saved
 * before an update still asks for the old name, gets nothing, and shows with no styling at all. So after each build a copy
 * of every stylesheet is kept under a name that never changes; the site answers requests for old names with that copy
 * (see src/middleware.ts).
 */
const keepStylesReachable = () => ({
  name: 'keep-styles-reachable',
  hooks: {
    'astro:build:done': ({ dir }) => {
      const out = fileURLToPath(dir);
      const src = join(out, '_astro');
      const dest = join(out, 'css-current');
      mkdirSync(dest, { recursive: true });
      let main = '', mainSize = 0;
      for (const f of readdirSync(src).filter((x) => x.endsWith('.css'))) {
        copyFileSync(join(src, f), join(dest, `${f.replace(/\.[A-Za-z0-9_-]{8}\.css$/, '')}.css`));
        const size = statSync(join(src, f)).size;
        if (size > mainSize) { main = f; mainSize = size; }
      }
      // The site-wide stylesheet, for an old name that no longer matches any current file.
      if (main) copyFileSync(join(src, main), join(dest, '_main.css'));
    },
  },
});

export default defineConfig({
  site: 'https://browardspotlight.com',
  output: 'server',
  adapter: cloudflare({ platformProxy: { enabled: true } }),
  security: { checkOrigin: true },
  integrations: [keepStylesReachable()],
});
