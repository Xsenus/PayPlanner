// Writes the offline, synthetic demonstration to stdout. No project server, .env or CRM entry point.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

export async function writePilot(pilot, title, description = 'примера') {
  const output = await build({
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'silent',
    root: fileURLToPath(pilot),
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      minify: true,
      lib: { entry: fileURLToPath(new URL('main.tsx', pilot)), name: 'PayPlannerDemo', formats: ['iife'] },
    },
  });
  const files = [output].flat().flatMap(bundle => bundle.output);
  if (files.length !== 1 || files[0].type !== 'chunk' || files[0].imports.length || files[0].dynamicImports.length)
    throw new Error('Expected one standalone JavaScript bundle.');
  const script = files[0].code.replace(/<\/script/gi, '<\\/script').replaceAll('\r\n', '\n');
  const style = (await readFile(new URL('pilot.css', pilot), 'utf8')).replaceAll('\r\n', '\n');
  const hash = value => "'sha256-" + createHash('sha256').update(value).digest('base64') + "'";
  process.stdout.write(`<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; script-src ${hash(script)}; style-src ${hash(style)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PayPlanner · ${title}</title>
<style>${style}</style>
</head>
<body>
<div id="root"></div>
<noscript>Для работы ${description} включите JavaScript.</noscript>
<script>${script}</script>
</body>
</html>\n`);
}
