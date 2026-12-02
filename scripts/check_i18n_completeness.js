/**
 * MRS SOLAR — Automated i18next Translation Completeness & Reference Check
 *
 * Audits:
 * 1. Exact symmetric key parity between en.json and ta.json.
 * 2. Zero empty / missing translations across either language.
 * 3. Exact interpolation variable parity ({{var}} and {var}).
 * 4. Proper Tamil Unicode presence across Tamil dictionary values.
 * 5. Static scan of all frontend components using i18next `t('...')` / `i18t('...')` / `i18n.t('...')`
 *    to guarantee every referenced translation key exists in BOTH en.json and ta.json.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  evaluateTranslationCompleteness,
  flattenTranslationKeys
} from '../frontend/src/i18n/completeness.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, '..');
const frontendSrcDir = path.join(projectRoot, 'frontend', 'src');

const enPath = path.join(frontendSrcDir, 'i18n', 'locales', 'en.json');
const taPath = path.join(frontendSrcDir, 'i18n', 'locales', 'ta.json');

const enJson = JSON.parse(fs.readFileSync(enPath, 'utf8'));
const taJson = JSON.parse(fs.readFileSync(taPath, 'utf8'));

const report = evaluateTranslationCompleteness(enJson, taJson);
const enFlat = flattenTranslationKeys(enJson);
const taFlat = flattenTranslationKeys(taJson);

function walkSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (/\.(js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles = walkSourceFiles(frontendSrcDir);
const referencedKeyErrors = [];
let totalStaticReferences = 0;

// Match clean static calls: t('key'), i18t('key'), i18n.t('key') (ignoring dynamic template strings or API URLs)
const KEY_CALL_RE = /(?:^|[^a-zA-Z0-9_$.])(?:i18t|i18n\.t|\bt)\(\s*['"]([a-zA-Z][a-zA-Z0-9_.]*)['"]/g;

for (const filePath of sourceFiles) {
  const rel = path.relative(frontendSrcDir, filePath);
  const src = fs.readFileSync(filePath, 'utf8');
  let match;
  while ((match = KEY_CALL_RE.exec(src)) !== null) {
    const key = match[1];
    // Skip single-character false positives or DOM/URL/MIME strings if any
    if (key.length < 3 || ['div', 'img', 'pre'].includes(key)) continue;
    totalStaticReferences += 1;
    if (!(key in enFlat) || !(key in taFlat)) {
      referencedKeyErrors.push({
        file: rel,
        key,
        missingInEn: !(key in enFlat),
        missingInTa: !(key in taFlat)
      });
    }
  }
}

console.log('\n=======================================================');
console.log('🌐 MRS SOLAR — i18next Translation Completeness Report');
console.log('=======================================================');
console.log(`Total English Keys        : ${report.totalEnKeys}`);
console.log(`Total Tamil Keys          : ${report.totalTaKeys}`);
console.log(`Coverage %                : ${report.completenessPct}%`);
console.log(`Static Component Key Refs : ${totalStaticReferences}`);
console.log(`Missing in Tamil          : ${report.missingInTamil.length}`);
console.log(`Missing in English        : ${report.missingInEnglish.length}`);
console.log(`Empty EN Values           : ${report.emptyInEnglish.length}`);
console.log(`Empty TA Values           : ${report.emptyInTamil.length}`);
console.log(`Placeholder Mismatches    : ${report.placeholderMismatches.length}`);
console.log(`Untranslated TA Values    : ${report.untranslatedTamilKeys.length}`);
console.log(`Unresolved Component Keys : ${referencedKeyErrors.length}`);

if (report.missingInTamil.length > 0) console.error('Missing in TA:', report.missingInTamil);
if (report.missingInEnglish.length > 0) console.error('Missing in EN:', report.missingInEnglish);
if (report.emptyInEnglish.length > 0) console.error('Empty EN:', report.emptyInEnglish);
if (report.emptyInTamil.length > 0) console.error('Empty TA:', report.emptyInTamil);
if (report.placeholderMismatches.length > 0) console.error('Placeholder mismatches:', report.placeholderMismatches);
if (report.untranslatedTamilKeys.length > 0) console.error('Untranslated TA:', report.untranslatedTamilKeys);
if (referencedKeyErrors.length > 0) console.error('Unresolved component keys:', referencedKeyErrors);

const ok = report.isComplete && referencedKeyErrors.length === 0;
console.log(`\nStatus: ${ok ? '✅ 100% COMPLETE & VERIFIED' : '❌ INCOMPLETE / ERRORS FOUND'}\n`);

process.exit(ok ? 0 : 1);
