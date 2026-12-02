'use strict'
/**
 * tests/mock-e2e 统一路径解析（全部相对化）
 *
 * 套件目录结构：<项目根>/tests/mock-e2e/
 *   lib/paths.js  ->  mock-e2e/  ->  tests/  ->  <项目根>
 * 因此 ROOT = resolve(__dirname, '..', '..')，套件搬到任何位置都不会失效，
 * 且不依赖系统临时目录 / 任何绝对路径。
 */
const path = require('path')

// lib/ -> mock-e2e/ -> tests/ -> 项目根
const SUITE_DIR = path.resolve(__dirname, '..')
const PROJECT_ROOT = path.resolve(SUITE_DIR, '..', '..')

module.exports = {
  SUITE_DIR: SUITE_DIR,           // <项目根>/tests/mock-e2e
  PROJECT_ROOT: PROJECT_ROOT,     // <项目根>
  CF_DIR: path.join(PROJECT_ROOT, 'cloudfunctions', 'getSchedule'),
  SYNC_FILE: path.join(PROJECT_ROOT, 'miniprogram', 'utils', 'sync.js'),
  MP_BUILD: path.join(PROJECT_ROOT, 'miniprogram', 'utils', 'build.js'),
  SNAPSHOT_FILE: path.join(PROJECT_ROOT, 'miniprogram', 'data', 'snapshot.js'),
  PAGES_DIR: path.join(PROJECT_ROOT, 'miniprogram', 'pages'),
  MOCKDATA: path.join(SUITE_DIR, 'mockenv', 'mockdata'),
  NODE_MODULES: path.join(SUITE_DIR, 'mockenv', 'node_modules'),
  OUT_DIR: path.join(SUITE_DIR, 'out'),
}
