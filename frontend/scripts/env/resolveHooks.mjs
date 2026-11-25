// Module resolve hook for player tests: lets node load src/ files that import without extensions.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function resolve(spec, ctx, next) {
  if ((spec.startsWith('.') || spec.startsWith('/')) && !/\.[cm]?[jt]sx?$/.test(spec) && ctx.parentURL) {
    for (const ext of ['.ts', '.tsx', '/index.ts']) {
      const u = new URL(spec + ext, ctx.parentURL);
      if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
    }
  }
  if (/\.(css|svg|png)$/.test(spec)) return { url: 'data:text/javascript,export default ""', shortCircuit: true };
  return next(spec, ctx);
}
