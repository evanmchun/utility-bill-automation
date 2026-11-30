import fs from 'node:fs/promises';
export async function enhanceWaterReport(html) {
  const [css, js] = await Promise.all([
    fs.readFile(new URL('./water-report.css', import.meta.url), 'utf8'),
    fs.readFile(new URL('./water-report.js', import.meta.url), 'utf8')
  ]);
  return html.replace('</head>', `<style>${css}</style></head>`).replace('</body>', `<script>${js}</script></body>`);
}
