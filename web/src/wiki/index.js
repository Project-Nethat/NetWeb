/**
 * wiki/index.js — Modular Readwire Wiki article registry.
 *
 * If the user opts out of installing the Wiki module in `readwire-installer`,
 * this directory can be omitted cleanly without affecting the rest of Readwire.
 */
import { WIKI_START_ARTICLES } from './articles_start.js';
import { WIKI_LAYERS_ARTICLES } from './articles_layers.js';
import { WIKI_WIFI_ARTICLES } from './articles_wifi.js';
import { WIKI_TRAIL_ARTICLES } from './articles_trail.js';
import { WIKI_OPS_ARTICLES } from './articles_ops.js';

export const WIKI_ARTICLES = [
  ...WIKI_START_ARTICLES,
  ...WIKI_LAYERS_ARTICLES,
  ...WIKI_WIFI_ARTICLES,
  ...WIKI_TRAIL_ARTICLES,
  ...WIKI_OPS_ARTICLES,
];
