import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const runtime = readFileSync(new URL('../../content.js', import.meta.url), 'utf8');
const source = runtime.slice(runtime.indexOf('  function pgNormalCdf('), runtime.indexOf('  function pgSourceText('));
const ctx = vm.createContext({Math, Number});
vm.runInContext(source + '\nglobalThis.math = {pgNormalCdf, pgNetDistribution};', ctx);
export const {pgNormalCdf, pgNetDistribution} = ctx.math;
