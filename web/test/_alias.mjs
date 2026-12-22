// node --import ./test/_alias.mjs: the browser loads /engine/*.mjs, which the server serves from the canonical
// zhh/engine/ folder. In node, web/js/bridge/live.js imports '../../engine/x.mjs' (= web/engine/x.mjs, which does
// not exist on purpose); this hook points those imports at zhh/engine/ so there is exactly one engine source.
import { register } from 'node:module';
register('./_alias-hooks.mjs', import.meta.url);
