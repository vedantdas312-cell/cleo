import { defineConfig } from '@trigger.dev/sdk';
if (!process.env.TRIGGER_PROJECT_REF) throw Error('TRIGGER_PROJECT_REF required.');
export default defineConfig({project:process.env.TRIGGER_PROJECT_REF,dirs:['./jobs'],runtime:'node',maxDuration:900});
