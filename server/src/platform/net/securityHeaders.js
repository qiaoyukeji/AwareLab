/**
 * 管理面壳页与信标面的统一响应头基线：CSP default-src 'self'、frame-ancestors 'none'、nosniff、no-referrer，TLS 下再加 HSTS；x-powered-by 在 app 创建处关掉。
 * 采集面的仿冒页由站点自己的监听端口出页，不经过这里，给它们套后台安全头反而是破绽。
 */
import { rumConfig, RUM_SCRIPT_ORIGIN, RUM_COLLECT_ORIGINS } from '../rum.js';

/**
 * script-src 保留 'unsafe-inline'：壳页要用一段内联脚本把随机后台路径注入 window.__ALAB_PANEL__，
 * 这个值不能编译进构建产物。素材预览走 iframe srcdoc，继承父页策略，而预览的假登录页与教学页本身就是内联脚本。
 * CSP 只规定浏览器在哪里执行脚本，注入执行由渲染前的净化拦截，净化挡得住脚本注入，挡不住外链引用。
 * 随机后台路径等于入口地址，不写进任何头值，也不进日志。
 *
 * 前端性能上报（腾讯云 RUM）开启时才把它的 SDK 域名与上报域名加进来：关闭时 CSP 与没接这个功能时完全一致，
 * 这样"关掉"是真的关掉，而不是只在页面上不加载脚本、CSP 却还留着外部白名单。
 */
const BASE = {
  'default-src': ["'self'"],
  'script-src': ["'self'", "'unsafe-inline'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'font-src': ["'self'", 'data:'],
  'connect-src': ["'self'"],
  'frame-src': ["'self'", 'data:', 'blob:'],
  'frame-ancestors': ["'none'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
};

/** 按当前上报开关生成 CSP 字符串；每请求算一次，读库有 5 秒缓存，开销可忽略。 */
function buildCsp() {
  const sources = {};
  for (const [key, list] of Object.entries(BASE)) sources[key] = [...list];
  if (rumConfig().enabled) {
    sources['script-src'].push(RUM_SCRIPT_ORIGIN);
    // 上报走 fetch/sendBeacon 到 rumt-zh.com；SDK 自身还会拉 tam.cdn-go.cn 上的配置与懒加载包
    sources['connect-src'].push(...RUM_COLLECT_ORIGINS);
    // 上报兜底通道是 1x1 图片信标
    sources['img-src'].push(RUM_COLLECT_ORIGINS[0]);
  }
  return Object.entries(sources)
    .map(([key, list]) => `${key} ${list.join(' ')}`)
    .join('; ');
}

// 每一条都会被浏览器强制执行，收紧之前先想清楚前端哪块会当场死掉：CSP 写漏一条的表现是请求静默失败、界面空白，没有明确报错。
// img/font/frame 放开 data: 与 blob: 是因为素材预览和图标走 base64、Object URL，收掉就看不见图。
// connect-src 'self' 让 XHR/fetch 只能打本进程，form-action 'self' 让表单只能提交回本进程，
// 后台页面里渲染的假登录页素材与教学页交出的内容就出不了本机（RUM 是唯一的例外，且可一键关闭）。
// frame-ancestors 'none' 与下面的 X-Frame-Options 是同一件事的新旧写法，两条都要留。
// 分隔符由 join('; ') 统一生成，单项里再写分号会变成双分号策略。

/**
 * 当前请求是否走 https，只有为真才下发 HSTS：http 下发会把浏览器锁死在 https，本地调试直接打不开。
 * 只看 x-forwarded-proto 第一跳，链尾那条是上一跳给的协议，可能已被降级终止。
 * 该头可被客户端伪造，伪造它只会让浏览器多收到一份 HSTS 或让 Cookie 少个 Secure，拿不到权限，所以没设 trust_proxy 闸门。
 */
function isTls(req) {
  return Boolean(req.secure) || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

/** 只写头、不发体、无条件放行，没有拒绝路径。这些头是发出去的声明，改了要重启才对新请求生效。 */
export function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', buildCsp());
  // DENY：任何站点包括同源都不许内嵌后台页面，防的是把管理面塞进诱饵页里点击劫持
  res.setHeader('X-Frame-Options', 'DENY');
  // 信标面回的内容多，这条挡住老浏览器把 JSON 和文本嗅成脚本或 HTML
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // 管理面跳出去或被外部资源引用时不带来源
  res.setHeader('Referrer-Policy', 'no-referrer');
  // 15552000 秒即 180 天，includeSubDomains 是因为后台可能挂在子域上，只锁精确主机不够
  if (isTls(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
}
