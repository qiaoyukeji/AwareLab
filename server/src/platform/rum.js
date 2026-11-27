/**
 * 前端性能上报（腾讯云 RUM / Aegis）：开关与参数存在设置表里，壳页在返回前按需把 SDK 注进去。
 *
 * 为什么放在服务端注入而不是写进 web/index.html：
 * 1) 这是全局唯一的出站例外（页面性能发往 rumt-zh.com），必须能被一键关掉，关掉后连 <script> 都不出现；
 * 2) 内网离线部署时 SDK 必然加载失败，关掉后不该留一个每次都失败的请求；
 * 3) 上报 id 与设备标识属于运行期配置，改它不该要求重新构建前端。
 *
 * 默认开启（与产品方的选择一致）；只采性能类指标与接口/资源耗时，不采表单内容。
 * 用户标识 uin 用本机首次运行时生成、写在 config.yaml 里的 UUID：同一台设备在控制台里
 * 是一条线，但对应不到具体的人，也不含账号、主机名与 IP。
 */
import { getSetting } from './storage/rows.js';

export const RUM_DEFAULT = {
  enabled: true,
  id: 'vqP8zF494deo6aeOJR',
  host_url: 'https://rumt-zh.com',
};

// 读一次设置表缓存 5 秒：CSP 与壳页每个请求都要用，逐请求查库没必要；改配置后最多 5 秒生效
const CACHE_MS = 5000;
let cache = { at: 0, value: null };

/** 当前生效的上报配置；读库失败按"关闭"处理，不能因为设置表还没建好就把请求打崩。 */
export function rumConfig() {
  const now = Date.now();
  if (cache.value && now - cache.at < CACHE_MS) return cache.value;
  let raw = null;
  try {
    raw = getSetting('rum', RUM_DEFAULT);
  } catch {
    raw = null;
  }
  const merged = { ...RUM_DEFAULT, ...(raw || {}) };
  const value = {
    enabled: merged.enabled !== false,
    id: String(merged.id || '').trim() || RUM_DEFAULT.id,
    host_url: String(merged.host_url || '').trim() || RUM_DEFAULT.host_url,
  };
  cache = { at: now, value };
  return value;
}

/** 保存后清缓存，让下一次请求就按新配置出壳页与 CSP，不必重启。 */
export function resetRumCache() {
  cache = { at: 0, value: null };
}

/** SDK 与上报域名：只在开启时进 CSP，关闭时 CSP 里一个字都不多。 */
export const RUM_SCRIPT_ORIGIN = 'https://tam.cdn-go.cn';
export const RUM_COLLECT_ORIGINS = ['https://rumt-zh.com', 'https://*.tam.cdn-go.cn'];

/** 把对象塞进内联脚本：`<` 转义掉，避免值里出现 </script> 把标签提前闭合。 */
function inlineJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
}

/**
 * 注入到 </body> 前的两段脚本：SDK 本体 + 初始化。
 * 只开性能类采集（接口耗时、静态资源耗时、页面性能与 Web Vitals、SPA 路由变化算 PV），
 * uin 只放本机生成的随机 UUID（deviceId），不传账号、主机名或 IP，也不由平台主动上报任何业务数据。
 */
export function rumSnippet(cfg = rumConfig(), deviceId = '') {
  if (!cfg.enabled || !cfg.id) return '';
  const options = {
    id: cfg.id,
    hostUrl: cfg.host_url,
    reportApiSpeed: true,
    reportAssetSpeed: true,
    spa: true,
    pagePerformance: true,
    webVitals: true,
  };
  // uin 用本机生成的 UUID：同一个浏览器在控制台里是一条设备，但对应不到具体的人
  if (deviceId) options.uin = deviceId;
  return [
    `  <script src="${RUM_SCRIPT_ORIGIN}/aegis-sdk/latest/aegis.min.js" crossorigin="anonymous"></script>`,
    '  <script>',
    '    // 腾讯云 RUM：只采页面性能与接口耗时；SDK 没加载到（内网离线）时静默跳过，不影响业务',
    '    (function () {',
    "      if (typeof Aegis !== 'function') return;",
    '      try {',
    `        new Aegis(${inlineJson(options)});`,
    '      } catch (err) {',
    "        if (window.console) console.warn('[rum] 初始化失败：', err && err.message);",
    '      }',
    '    })();',
    '  </script>',
  ].join('\n');
}
