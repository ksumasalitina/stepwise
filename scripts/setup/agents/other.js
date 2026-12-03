// Any other agent: basic mode. Stepwise watches the project's files and groups changes
// into requests itself, so no hooks are needed.
import fs from 'node:fs';
import path from 'node:path';
import { ensureStepwiseConfig, mergeJsonHooks, registerWatch } from '../common.js';

export default {
  id: 'other',
  label: 'Other agents (basic mode)',
  needsForwarder: false,
  install(ctx) {
    ensureStepwiseConfig(ctx, { watch: true });
    registerWatch(ctx, true);
  },
  uninstall(ctx) {
    const cfg = path.join(ctx.project, '.stepwise.json');
    if (fs.existsSync(cfg) && /"watch"\s*:/.test(fs.readFileSync(cfg, 'utf8'))) {
      mergeJsonHooks(cfg, (c) => { delete c.watch; });
      ctx.log('Turned off basic mode in .stepwise.json');
    }
    registerWatch(ctx, false);
  },
  nextSteps(ctx) {
    return [`use any coding agent in ${ctx.project}; Stepwise watches file changes (basic mode).`];
  }
};
