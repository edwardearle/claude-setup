import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(process.argv[2] ?? new URL('../plugin/status/template.html', import.meta.url), 'utf8');
const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'))
  .replace('/*STATUS_DATA*/null', JSON.stringify({ repo: { nameWithOwner: 'o/r' } }))
  .replace(/\nrender\(\);\s*$/, '\n');
const context = { window: { addEventListener() {} }, document: {}, location: { hash: '' } };
vm.createContext(context);
vm.runInContext(script + '\nthis.markdown = markdown; this.inline = inline;', context);
const { markdown, inline } = context;

const cases = [
  ['javascript link is text', inline('[x](javascript:alert(1))'), h => !h.includes('<a') && h.includes('x')],
  ['data link is text', inline('[x](data:text/html,hi)'), h => !h.includes('<a')],
  ['https link kept', inline('[x](https://a.b/c?d=1&e=2)'), h => h.includes('href="https://a.b/c?d=1&amp;e=2"')],
  ['relative link kept', inline('[x](docs/a.md)'), h => h.includes('href="docs/a.md"')],
  ['issue ref in link text not nested', inline('[see #12](https://a.b)'), h => (h.match(/<a /g) || []).length === 1],
  ['code span keeps * and #', inline('`a*b #3`'), h => h.includes('<code>a*b #3</code>')],
  ['issue ref linked', inline('fixes #12'), h => h.includes('issues/12')],
  ['mixed nested list', markdown('1. parent\n   - child\n2. next', 'x-'), h => /<ol><li>parent<ul><li>child<\/li><\/ul><\/li><li>next<\/li><\/ol>/.test(h)],
  ['loose numbered list', markdown('1. a\n\n2. b', 'x-'), h => (h.match(/<ol/g) || []).length === 1],
  ['ordered start', markdown('3. c\n4. d', 'x-'), h => h.includes('start="3"')],
  ['tasks', markdown('- [x] done\n- [ ] todo', 'x-'), h => h.includes('checked') && (h.match(/checkbox/g) || []).length === 2],
  ['table without outer pipes', markdown('a | b\n--- | ---\n1 | 2', 'x-'), h => h.includes('<table>') && h.includes('<td>2</td>')],
  ['escaped pipe in cell', markdown('| a | b |\n|---|---|\n| x \\| y | z |', 'x-'), h => h.includes('<td>x | y</td>')],
  ['duplicate headings', markdown('## Checks\n## Checks', 'p-'), h => h.includes('id="p-checks"') && h.includes('id="p-checks-2"')],
  ['section id reserved', markdown('## Plan', ''), h => !h.includes('id="plan"')],
  ['blockquote', markdown('> quoted', 'x-'), h => h.includes('<blockquote>')],
  ['rule', markdown('a\n\n---\n\nb', 'x-'), h => h.includes('<hr>')],
  ['tilde fence', markdown('~~~\n<b>x</b>\n~~~', 'x-'), h => h.includes('<pre><code>&lt;b&gt;')],
  ['raw html escaped', markdown('<img src=x onerror=alert(1)>', 'x-'), h => !h.includes('<img')],
  ['gate line after list stays a paragraph', markdown('- [ ] a\n- [ ] b\nGate: commit `x`', 'x-'), h => /<\/ul>\s*<p>Gate:/.test(h)],
  ['indented continuation joins item', markdown('- a\n  more', 'x-'), h => h.includes('<li>a more</li>')],
  ['empty header field keeps line breaks', markdown('Specs: a\nBranch:\nIssue: #1', 'x-'), h => (h.match(/<br>/g) || []).length === 2],
  ['quote in link url escaped', inline('[x](https://a.b/"onmouseover=alert(1))'), h => !/href="[^"]*"onmouseover/.test(h)],
];

let failed = 0;
for (const [name, output, ok] of cases) {
  const pass = ok(output);
  if (!pass) failed++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${pass ? '' : `\n     ${output}`}`);
}
process.exit(failed ? 1 : 0);
