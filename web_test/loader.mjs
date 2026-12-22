// Lets node resolve the browser's absolute module paths ('/chartmath.js') to files in web/.
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

const web = new URL('../web', import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (/^\/[\w-]+\.js$/.test(spec) && existsSync(new URL(`${web}${spec}`))) return { url: `${web}${spec}`, format: 'module', shortCircuit: true };
    return next(spec, ctx);
  },
});
