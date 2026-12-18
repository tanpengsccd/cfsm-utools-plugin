#!/usr/bin/env node
/**
 * uTools 发行产物 dist/ 静态合规自检脚本
 *
 * 覆盖 uTools-Labs/utools-plugin-selfcheck-skill 与官方 plugin.json 关键红线：
 * 1. plugin.json 合法性与允许字段校验
 * 2. logo.png 合法性（非 uTools 默认图标哈希）
 * 3. preload.js 明文可读性、零外部 require、最小 window 暴露、零危险执行
 * 4. dist/ 发行目录卫生（零 .map / 测试 / 开发文档 / 隐藏目录 / 原生二进制）
 * 5. 前端构建产物无外部脚本与无 utools.db 滥用
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { builtinModules } from 'node:module';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DEFAULT_UTOOLS_LOGO_SHA256 =
  'c4a8ac6e06310f40e2512d44f5eace46376351f769ac689519a8ff486c18fe62';

const ALLOWED_PLUGIN_KEYS = new Set([
  'main',
  'logo',
  'preload',
  'development',
  'pluginSetting',
  'features',
  'tools',
  'platform',
]);

const ALLOWED_FEATURE_KEYS = new Set([
  'code',
  'explain',
  'description',
  'icon',
  'platform',
  'mainPush',
  'mainHide',
  'cmds',
]);

const EXPECTED_FEATURE_CODES = ['cfsm-search', 'cfsm-quick-search', 'cfsm-settings'];

const ALLOWED_PRELOAD_NODE16_BUILTINS = new Set([
  'fs',
  'path',
  'os',
  'http',
  'https',
  'net',
  'tls',
  'zlib',
  'url',
  'child_process',
]);

const ALLOWED_NODE_BUILTINS = new Set(
  builtinModules.filter((mod) => !mod.startsWith('node:') && ALLOWED_PRELOAD_NODE16_BUILTINS.has(mod)),
);

const FORBIDDEN_DIRS = new Set([
  '.git',
  '.github',
  '.vscode',
  '.idea',
  'node_modules',
  'tests',
  'scripts',
  'coverage',
  '.vite',
  'output',
]);

const FORBIDDEN_EXTENSIONS = new Set([
  '.map',
  '.md',
  '.upx',
  '.log',
  '.node',
  '.dylib',
  '.so',
  '.dll',
  '.exe',
  '.jsc',
  '.ts',
  '.tsx',
]);

const errors = [];
const passed = [];

function pass(label) {
  passed.push(label);
}

function fail(label) {
  errors.push(label);
}

function walkFiles(dir, baseDir = dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (FORBIDDEN_DIRS.has(entry.name)) {
        fail(`dist/ 包含禁止目录：${relPath}`);
        continue;
      }
      results.push(...walkFiles(fullPath, baseDir));
    } else {
      results.push({ fullPath, relPath, name: entry.name });
    }
  }
  return results;
}

if (!fs.existsSync(DIST_DIR) || !fs.statSync(DIST_DIR).isDirectory()) {
  console.error('❌ 未找到 dist/ 目录，请先执行 npm run build');
  process.exit(1);
}

// 1. 校验 plugin.json
const pluginJsonPath = path.join(DIST_DIR, 'plugin.json');
let pluginJson = null;
if (!fs.existsSync(pluginJsonPath)) {
  fail('缺少 dist/plugin.json');
} else {
  try {
    pluginJson = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
    if (!pluginJson || typeof pluginJson !== 'object' || Array.isArray(pluginJson)) {
      fail('dist/plugin.json 必须是 JSON 对象');
    } else {
      if ('development' in pluginJson) {
        fail('发行清单禁止 development 字段，包括指向 localhost/127.0.0.1 的 development.main');
      } else {
        pass('发行清单无 development.main，离线加载本地入口');
      }
      for (const key of Object.keys(pluginJson)) {
        if (!ALLOWED_PLUGIN_KEYS.has(key)) {
          fail(`dist/plugin.json 包含非官方定义根字段：${key}`);
        }
      }

      if (typeof pluginJson.main !== 'string' || !pluginJson.main.endsWith('.html') || path.isAbsolute(pluginJson.main)) {
        fail('plugin.json 的 main 必须是相对路径 .html 文件');
      } else if (!fs.existsSync(path.join(DIST_DIR, pluginJson.main))) {
        fail(`plugin.json 指定的 main 文件不存在：dist/${pluginJson.main}`);
      } else {
        pass(`plugin.json main 入口存在（${pluginJson.main}）`);
      }

      if (typeof pluginJson.logo !== 'string' || path.isAbsolute(pluginJson.logo)) {
        fail('plugin.json 的 logo 必须是相对路径');
      } else if (!fs.existsSync(path.join(DIST_DIR, pluginJson.logo))) {
        fail(`plugin.json 指定的 logo 文件不存在：dist/${pluginJson.logo}`);
      }

      if (typeof pluginJson.preload !== 'string' || !pluginJson.preload.endsWith('.js') || path.isAbsolute(pluginJson.preload)) {
        fail('plugin.json 的 preload 必须是相对路径 .js 文件');
      } else if (!fs.existsSync(path.join(DIST_DIR, pluginJson.preload))) {
        fail(`plugin.json 指定的 preload 文件不存在：dist/${pluginJson.preload}`);
      }

      if (!Array.isArray(pluginJson.features) || pluginJson.features.length !== EXPECTED_FEATURE_CODES.length) {
        fail(`plugin.json 必须包含 ${EXPECTED_FEATURE_CODES.length} 个拆分 feature（当前 ${Array.isArray(pluginJson.features) ? pluginJson.features.length : 0} 个）`);
      } else {
        const seenCodes = new Set();
        let mainPushFeatureCount = 0;
        for (const feat of pluginJson.features) {
          for (const fk of Object.keys(feat || {})) {
            if (!ALLOWED_FEATURE_KEYS.has(fk)) {
              fail(`feature "${feat?.code || '?'}" 包含非官方定义字段：${fk}`);
            }
          }
          if (!feat?.code || typeof feat.code !== 'string') {
            fail('存在缺少 code 的 feature');
          } else if (seenCodes.has(feat.code)) {
            fail(`存在重复 feature.code：${feat.code}`);
          } else {
            seenCodes.add(feat.code);
          }

          if (typeof feat?.explain !== 'string' || !feat.explain.trim()) {
            fail(`feature "${feat?.code}" 缺少 uTools 7.x 规范的 explain 字段`);
          }
          if (typeof feat?.description !== 'string' || !feat.description.trim()) {
            fail(`feature "${feat?.code}" 缺少 uTools 8.x 规范的 description 字段`);
          }

          if (!Array.isArray(feat?.cmds) || feat.cmds.length === 0) {
            fail(`feature "${feat?.code}" 缺少 cmds`);
          } else {
            const stringCmds = feat.cmds.filter((c) => typeof c === 'string');
            if (stringCmds.length > 5) {
              fail(`feature "${feat.code}" 功能指令超过 5 个上限（当前 ${stringCmds.length}）`);
            }
            const allRegexCmds = feat.cmds.every((c) => typeof c === 'object' && c !== null && c.type === 'regex');
            if (feat.mainPush === true) {
              mainPushFeatureCount += 1;
              if (!allRegexCmds) {
                fail(`feature "${feat.code}" 开启 mainPush 时 cmds 只能包含 regex 指令，禁止混用普通关键词`);
              }
            }
            for (const cmd of feat.cmds) {
              if (typeof cmd === 'object' && cmd !== null && cmd.type === 'regex') {
                if (typeof cmd.match !== 'string' || !cmd.match.startsWith('/')) {
                  fail(`feature "${feat.code}" 的 regex match 格式不合法`);
                } else if (/^\/\.\*\/[a-z]*$|^\/\(\.\)\+\/[a-z]*$/i.test(cmd.match)) {
                  fail(`feature "${feat.code}" 的 regex 不得匹配任意文本：${cmd.match}`);
                }
              }
            }
          }
        }
        for (const expectedCode of EXPECTED_FEATURE_CODES) {
          if (!seenCodes.has(expectedCode)) {
            fail(`plugin.json 缺少必需 feature：${expectedCode}`);
          }
        }
        if (mainPushFeatureCount !== 1) {
          fail(`plugin.json 应且仅应有 1 个 regex mainPush feature（当前 ${mainPushFeatureCount} 个）`);
        }
        pass(`plugin.json 结构与 ${pluginJson.features.length} 个 feature（含 explain/description 与独立 mainPush）校验通过`);
      }
    }
  } catch (err) {
    fail(`dist/plugin.json JSON 解析失败：${err.message}`);
  }
}

// 2. 校验 logo.png
const logoPath = path.join(DIST_DIR, pluginJson?.logo || 'logo.png');
if (fs.existsSync(logoPath)) {
  const buf = fs.readFileSync(logoPath);
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(pngSig)) {
    fail(`logo 文件不是合法 PNG：${logoPath}`);
  } else {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha256 === DEFAULT_UTOOLS_LOGO_SHA256) {
      fail('logo.png 与 uTools 默认图标哈希一致，必须更换为原创图标');
    } else if (width < 64 || height < 64) {
      fail(`logo.png 分辨率过低（${width}x${height}）`);
    } else {
      pass(`logo.png 为原创 ${width}x${height} PNG（SHA-256: ${sha256.slice(0, 12)}...）`);
    }
  }
}

// 3. 校验 preload.js 明文可读性与安全边界
const preloadPath = path.join(DIST_DIR, pluginJson?.preload || 'preload.js');
if (fs.existsSync(preloadPath)) {
  const scope = path.join(DIST_DIR, 'package.json');
  if (!fs.existsSync(scope) || JSON.parse(fs.readFileSync(scope, 'utf8')).type !== 'commonjs') {
    fail('缺少 dist/package.json 的 CommonJS 声明，旧版宿主可能拒绝加载 preload.js');
  } else {
    pass('preload.js 使用独立 CommonJS 包作用域');
  }
  const preloadCode = fs.readFileSync(preloadPath, 'utf8');
  const lines = preloadCode.split(/\r?\n/);
  const maxLineLen = Math.max(...lines.map((l) => l.length));
  const avgLineLen = preloadCode.length / Math.max(1, lines.length);

  if (lines.length < 30 || maxLineLen > 240 || avgLineLen > 100) {
    fail(`preload.js 疑似被压缩或混淆（lines=${lines.length}, maxLine=${maxLineLen}, avg=${avgLineLen.toFixed(1)}）`);
  } else if (/_0x[a-f0-9]{4,}/i.test(preloadCode)) {
    fail('preload.js 命中混淆器标识符（_0x...）');
  } else {
    pass(`preload.js 为明文可读源码（${lines.length} 行，最长行 ${maxLineLen} 字符）`);
  }

  // 检查 require(...) 仅允许无 node: 前缀的 Node 16 内置模块（含 net/tls）
  const requireMatches = [...preloadCode.matchAll(/\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g)];
  const invalidRequires = requireMatches
    .map((m) => m[1])
    .filter((mod) => !ALLOWED_NODE_BUILTINS.has(mod));
  if (invalidRequires.length > 0) {
    fail(`preload.js 引用了不允许的模块（仅限无 node: 前缀的 Node 16 内置模块）：${invalidRequires.join(', ')}`);
  } else {
    pass(`preload.js 仅依赖 Node 16 内置模块（共 ${requireMatches.length} 处，含 net/tls）`);
  }

  // 检查动态 require
  if (/\brequire\s*\(\s*[^'"`\s)]/.test(preloadCode)) {
    fail('preload.js 存在动态 require 调用');
  }

  // 检查挂载在 window 上的命名空间（仅允许桥接对象、一次性主框选择及初始化失败信息）
  const windowAssigns = [...preloadCode.matchAll(/\bwindow\.([A-Za-z0-9_$]+)\s*=(?!=)/g)].map((m) => m[1]);
  const forbiddenWindowAssigns = windowAssigns.filter((prop) => prop !== 'cfsmBridge' && prop !== '__cfsmPreloadError' && prop !== '__cfsmPendingMainPushSelection');
  if (forbiddenWindowAssigns.length > 0) {
    fail(`preload.js 在 window 上挂载了未授权属性：${forbiddenWindowAssigns.join(', ')}`);
  } else if (!windowAssigns.includes('cfsmBridge')) {
    fail('preload.js 未挂载 window.cfsmBridge');
  } else {
    pass('preload.js 遵守最小暴露原则，仅暴露桥接对象、一次性主框选择及失败诊断');
  }

  // 检查禁用模式
  const forbiddenPreloadPatterns = [
    { re: /\beval\s*\(/, desc: 'eval()' },
    { re: /\bnew\s+Function\s*\(/, desc: 'new Function()' },
    { re: /\bsetInterval\s*\(/, desc: 'setInterval 后台轮询' },
    { re: /\butools\s*\.\s*db(?:Storage)?\b/, desc: 'utools.db / utools.dbStorage 滥用' },
    { re: /\bshell\s*:\s*true\b/, desc: 'child_process shell: true' },
    { re: /\bchildProcess\s*\.\s*exec(?:Sync)?\s*\(/, desc: 'childProcess.exec/execSync' },
    { re: /\bAbortSignal\s*\.\s*timeout\s*\(/, desc: 'Node 18+ AbortSignal.timeout' },
    { re: /\.(?:findLast|toSorted)\s*\(/, desc: 'Node 18+ Array.prototype.findLast/toSorted' },
  ];
  let forbiddenPreloadHit = false;
  for (const item of forbiddenPreloadPatterns) {
    if (item.re.test(preloadCode)) {
      forbiddenPreloadHit = true;
      fail(`preload.js 命中禁用模式：${item.desc}`);
    }
  }
  if (!forbiddenPreloadHit) {
    pass('preload.js 零危险 API（无 eval / setInterval / utools.db / shell 执行）');
  }
}

// 4. 发行目录卫生与前端产物检查
const distFiles = walkFiles(DIST_DIR);
for (const file of distFiles) {
  const ext = path.extname(file.name).toLowerCase();
  if (file.name.startsWith('.env') || file.name === '.DS_Store') {
    fail(`dist/ 包含环境或系统隐藏文件：${file.relPath}`);
  }
  if (FORBIDDEN_EXTENSIONS.has(ext)) {
    fail(`dist/ 包含禁止后缀文件：${file.relPath}`);
  }
  if (/\.test\.|\.spec\./i.test(file.name)) {
    fail(`dist/ 包含测试文件：${file.relPath}`);
  }
}

const indexHtmlPath = path.join(DIST_DIR, pluginJson?.main || 'index.html');
if (fs.existsSync(indexHtmlPath)) {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  if (/<(?:script|link)\b[^>]*(?:\bcrossorigin\b|(?:type|rel)\s*=\s*['"]?module(?:preload)?\b)/i.test(html)) {
    fail('file:// 入口禁止 module、modulepreload 和 crossorigin');
  }
  if (/<script[^>]+src\s*=\s*['"](?:https?:)?\/\//i.test(html)) {
    fail('dist/index.html 加载了外部远程 JS 脚本');
  } else {
    pass('dist/index.html 无外部远程脚本加载');
  }
}

for (const file of distFiles) {
  if (file.relPath.startsWith('assets/') && file.name.endsWith('.js')) {
    const content = fs.readFileSync(file.fullPath, 'utf8');
    if (/\butools\s*\.\s*db(?:Storage)?\b/.test(content)) {
      fail(`前端产物 ${file.relPath} 出现 utools.db / utools.dbStorage 调用`);
    }
    if (/\bsetInterval\s*\(/.test(content)) {
      fail(`前端产物 ${file.relPath} 出现 setInterval 调用`);
    }
  }
}
pass(`dist/ 目录卫生校验完成（共检查 ${distFiles.length} 个文件，零 .map / 测试 / 二进制残留）`);

console.log('\n=== CFSM uTools 插件 dist/ 合规自检报告 ===');
for (const item of passed) {
  console.log(`  ✅ ${item}`);
}
if (errors.length > 0) {
  console.error('\n必须整改项：');
  for (const err of errors) {
    console.error(`  ❌ ${err}`);
  }
  process.exit(1);
}

console.log('\n🎉 全部自检门禁通过，dist/ 满足 uTools 发行合规要求。\n');
