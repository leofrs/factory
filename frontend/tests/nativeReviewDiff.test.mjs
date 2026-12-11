import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Exercise the actual backend conversion and React diff component with the reported format.
const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));
const { tsImport } = backendRequire('tsx/esm/api');
const { parseNativeAdaptation, includeNativeFindingContext } = await tsImport(new URL('../../backend/src/services/claudeCodeReviewService.ts', import.meta.url).href, import.meta.url);
const { createReviewSnapshot } = await tsImport(new URL('../../backend/src/services/reviewContextService.ts', import.meta.url).href, import.meta.url);
const { DiffViewer } = await tsImport(new URL('../src/components/DiffViewer.tsx', import.meta.url).href, import.meta.url);
const { partitionFileFindings } = await tsImport(new URL('../src/utils/diffFindings.ts', import.meta.url).href, import.meta.url);

test('the six findings from the fenced native JSON report render inside the real diff at their cited lines', async () => {
  const original = await readFile(new URL('../../backend/src/services/fixtures/claude-code-review-array.json', import.meta.url), 'utf8');
  const records = JSON.parse(original);
  const sources = Object.fromEntries([...new Set(records.map(record => record.file))].map(file => [file,
    Array.from({ length: 1800 }, (_, index) => `// preserved line ${index + 1}`).join('\n')]));
  const snapshot = createReviewSnapshot({ oldRevision: 'base', newRevision: 'target', sources, oldSources: {}, rulesText: '' });
  const files = [{ filePath: 'modules/api/appcenterapi.js', status: 'modified', additions: 1, deletions: 0,
    lines: [{ type: 'add', newLineNumber: 10, content: '// preserved line 10' }] }];
  const adapted = { plainLanguageSummary: 'Seis pontos da revisão', nativeFindingCount: 6, layers: [], contextUnits: [],
    findings: records.map((record, index) => ({ id: `F${index + 1}`, nativeFindingId: `N${index + 1}`, filePath: record.file,
      lineNumber: record.line, lineSide: 'new', severity: 'medium', category: 'bug', confidence: 'medium',
      title: `Achado original ${index + 1}`, explanation: record.summary, suggestion: 'Confirmar o cenário e aplicar a solução descrita.' })) };
  const analysis = parseNativeAdaptation(JSON.stringify(adapted), `\`\`\`json\n${original}\n\`\`\``, files, snapshot);
  includeNativeFindingContext(files, analysis.findings, snapshot);
  let renderedCount = 0;
  for (const file of files) {
    const findings = analysis.findings.filter(finding => finding.filePath === file.filePath);
    const { byLineIndex, unanchored } = partitionFileFindings(file, findings);
    assert.deepEqual(unanchored, []);
    const html = renderToStaticMarkup(React.createElement(DiffViewer, { file, files, findings,
      highlightedLine: null, onSelectFindingForChat() {}, onInspectInBlastRadius() {} }));
    for (const finding of findings) {
      assert.ok(html.includes(`data-finding-id="${finding.id}"`), `${finding.id} must render a real finding card`);
      assert.ok(html.includes(`preserved line ${finding.lineNumber}`));
      const anchor = [...byLineIndex.entries()].find(([, items]) => items.some(item => item.id === finding.id));
      assert.equal(file.lines[anchor[0]].newLineNumber, finding.lineNumber);
      renderedCount++;
    }
  }
  assert.equal(renderedCount, 6);
  assert.equal(analysis.findings.filter(finding => finding.severity === 'high').length, 2);
  assert.equal(analysis.findings.filter(finding => finding.severity === 'low').length, 4);
});
