/**
 * 管理面装配：操作员侧的静态壳 + API 挂载 + 统一错误出口，与信标面共用 boot/main.js 的应用和端口。
 * 默认绑定 config.panel.bind（只听 127.0.0.1），入口路径 config.panel.path 随机生成。
 * 管理面文案是给操作员看的，可以说演练、授权；访客可见文案在 capture 那边，不能串台。
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config } from '../platform/settings.js';
import { apiRoot } from '../api/index.js';
import { rumConfig, rumSnippet } from '../platform/rum.js';

// 前端构建时埋下的占位符，运行时才换成真值
const PANEL_PLACEHOLDER = '__ALAB_PANEL_VALUE__';

/**
 * 读 web/dist/index.html、换掉占位符，并按当前设置决定要不要把「用户体验改善计划」（腾讯云 RUM）的 SDK 注进壳页。
 * 壳页缓存一份即可，缓存键是"是否开启 + 上报 id/上报域名 + 本机设备标识"：改配置后下一次请求就换新壳，不用重启。
 * 产物缺失由调用方的 hasShell 分支避开，不让它抛穿进程。
 */
let shellCache = null;
let shellKey = null;

function getShell() {
  const rum = rumConfig();
  // 设备标识常驻 config.yaml（首次运行生成），既进 uin 也进缓存键：换一台机器或删配置就换一套
  const deviceId = String(config.panel?.device_id || '');
  const key = rum.enabled ? `${rum.id}|${rum.host_url}|${deviceId}` : '';
  if (shellCache && shellKey === key) return shellCache;
  const shell = fs.readFileSync(path.join(config.paths.webDist, 'index.html'), 'utf8').replaceAll(PANEL_PLACEHOLDER, config.panel.path);
  const snippet = rumSnippet(rum, deviceId);
  shellCache = snippet ? shell.replace('</body>', `${snippet}\n</body>`) : shell;
  shellKey = key;
  return shellCache;
}

/**
 * 依次挂出：`/` 回中性 404（不暴露随机入口）、`<panel>/api` 管理接口（鉴权在 api 层）、静态产物、壳页面兜底、错误中间件。
 * 随机路径就是入口地址，只在运行时注入；没有构建产物时给 503 中文提示，接口写错由 api/index.js 的 404 兜住，不能让壳页面返回 200 + HTML。
 */
export function mountAdminPlane(app) {
  const panel = `/${config.panel.path}`;
  // 根路径不再 302 到随机后台路径：那等于把入口直接告诉任何扫端口的人。这里回一句中性 404，
  // 入口只在启动横幅、启动信息窗口与本机配置文件里出现
  app.get('/', (_req, res) => res.status(404).type('text/plain').send('Not Found'));
  app.use(`${panel}/api`, apiRoot);

  const hasShell = fs.existsSync(path.join(config.paths.webDist, 'index.html'));
  if (hasShell) {
    // 指名要 index.html 时先回入口：静态目录里那份带的是未替换占位符，前端据此会把接口前缀退成 /api，整页查不到数据还显示成"没有记录"
    app.get(`${panel}/index.html`, (_req, res) => res.redirect(`${panel}/`));
    // index:false：静态目录里的 index.html 带着未替换的占位符，直接发出去前端拿不到后台路径
    app.use(panel, express.static(config.paths.webDist, { index: false }));
    // SPA 兜底：深链接也回壳页面，由前端路由自己解析；getShell 自己按配置缓存，改上报开关不用重启
    app.get(`${panel}/*`, (_req, res) => res.type('html').send(getShell()));
  } else {
    app.get(`${panel}/*`, (_req, res) =>
      res.status(503).type('text/plain').send('管理端尚未构建：请在 web 目录执行 npm run build 后重试。')
    );
  }

  /**
   * 统一失败信封，形状同 platform/net/envelope.js 的 fail；413 是请求体超 express.json 的 8MB 或 multer 超限，400 是 JSON 不合法，其余 500。
   * 必须挂在所有路由之后并保留四个参数，Express 按参数个数识别错误中间件。
   */
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.too.large') {
      console.warn('[error] 请求体超限', err.message);
      return res.status(413).json({ code: 413, message: '请求体超过 8MB 上限，请精简内容或改用附件上传。' });
    }
    if (err instanceof SyntaxError) {
      console.warn('[error] 请求体解析失败', err.message);
      return res.status(400).json({ code: 400, message: '请求体不是合法的 JSON，请检查内容是否被截断。' });
    }
    // multer 的超限也算 413，不透出英文原文
    if (err?.code === 'LIMIT_FILE_SIZE' || err?.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(413).json({ code: 413, message: '上传文件超出大小限制，请压缩后重试。' });
    }
    // 回显 err.message 会把模块路径、SQL 片段交给调用方，原文只落日志
    console.error('[error]', err);
    res.status(500).json({ code: 500, message: '服务内部错误，请稍后重试；如需排查请看服务端日志。' });
  });

  // 返回后台路径给启动横幅：口令不进日志，入口路径只在本机可见
  return panel;
}
