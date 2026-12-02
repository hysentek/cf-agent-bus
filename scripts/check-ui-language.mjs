#!/usr/bin/env node
/**
 * Fails when a user-visible string literal in the dashboard/worker still contains Vietnamese
 * diacritics (issue #69). Comments and tests are ignored: translate the comment or the test
 * expectation instead of relaxing this check.
 *
 * Run by `pnpm test`; also usable directly: `node scripts/check-ui-language.mjs`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOTS = ["apps/dashboard/src", "apps/worker/src"];
const EXTRA = ["apps/dashboard/index.html"];
const EXCLUDE = [/\/test\//, /\.test\.tsx?$/, /\/node_modules\//];
const VIET = /[ăâđêôơưĂÂĐÊÔƠƯáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵÁÀẢÃẠẮẰẲẴẶẤẦẨẪẬÉÈẺẼẸẾỀỂỄỆÍÌỈĨỊÓÒỎÕỌỐỒỔỖỘỚỜỞỠỢÚÙỦŨỤỨỪỬỮỰÝỲỶỸỴ]/;

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (EXCLUDE.some((re) => re.test(path))) continue;
    const info = statSync(path);
    if (info.isDirectory()) walk(path, out);
    else if (/\.(ts|tsx|html)$/.test(entry)) out.push(path);
  }
}

/** Strip // line comments and /* block comments *\/ so only code/JSX text remains. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line) => {
      // A URL inside a string ("https://…") must survive; only cut a // that follows whitespace.
      const index = line.search(/\s\/\//);
      return index === -1 ? line : line.slice(0, index);
    })
    .join("\n");
}

const files = [];
for (const root of ROOTS) walk(root, files);
files.push(...EXTRA);

const problems = [];
for (const file of files) {
  const text = stripComments(readFileSync(file, "utf8"));
  text.split("\n").forEach((line, index) => {
    if (VIET.test(line)) problems.push(`${relative(process.cwd(), file)}:${index + 1}: ${line.trim().slice(0, 140)}`);
  });
}

if (problems.length > 0) {
  console.error(`\nFound ${problems.length} Vietnamese string(s) in user-visible code (#69 wants English only):\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error("\nTranslate the text, or if it is not user-visible, move it out of the scanned paths.\n");
  process.exit(1);
}

console.log(`UI language check passed (${files.length} files scanned; English only).`);
