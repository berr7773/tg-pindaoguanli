import { build } from 'esbuild';

const entries = ['api', 'ai-worker', 'scheduler', 'migrate', 'import-d1'];

await Promise.all(entries.map((entry) => build({
  entryPoints: [`src/${entry}.ts`],
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outfile: `dist/${entry}.js`,
})));
