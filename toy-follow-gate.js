/*!
 * toy-follow-gate.js — Bilibili Toy 关注门禁组件
 * ---------------------------------------------------------------------------
 * 在「附加体验」（保存图片 / 解锁皮肤 / 领取称号等）前校验用户是否已关注作者。
 *
 * 设计原则（对齐平台合规要求）：
 *   1. 只拦「附加体验」，绝不阻断核心玩法与浏览 —— FAQ 明确「不得以锁死基础
 *      功能为条件提供附加体验」「Toy 内须保留无需交互即可见的内容」。
 *   2. 判定不确定时一律放行 —— 端外浏览器、未登录、网络异常都不拦，避免误伤。
 *   3. 必须给用户退路 —— 浮层始终提供「先不关注」的关闭入口。
 *
 * 用法：
 *   <script src="./toy-follow-gate.js"></script>
 *   <script>
 *     var gate = ToyFollowGate.create({
 *       action: '保存',                        // 附加体验的名字，用于默认文案
 *       onAllow: function () { doSave(); },    // 校验通过后执行
 *       authorName: '鸢苑-',                   // 拿不到 mid 时用于文案提示
 *       authorMid: '486499841'                 // 可选，用于跳转作者主页
 *     });
 *     gate.warmup();                           // 进入页面预热（可选，推荐）
 *   </script>
 *
 * 依赖：Toy JS SDK（window.toy）。若页面未引入，本组件会自动注入。
 * 许可：MIT
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ToyFollowGate = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var SDK_URL = '//s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js';
  var CSS_ID = 'toy-follow-gate-style';

  // SDK 尚未加载完成时的内部信号（区别于「已判定为无法获取」的 'unknown'）
  var NOT_READY = Symbol ? Symbol('notReady') : '@@notReady';

  /* -------------------------------------------------------------------------
     默认配置
     ------------------------------------------------------------------------- */
  var DEFAULTS = {
    // 附加体验名称，插入默认文案（如「保存」「解锁皮肤」）
    action: '保存',

    // 文案
    emoji: '🎨',
    title: '喜欢这个作品吗？',
    desc: '',                        // 留空则按 action 自动生成
    allowText: '关注并{action}',     // {action} 会被替换
    skipText: '先不关注，继续体验',
    retryText: '我已关注，继续{action}',
    tipJumped: '关注后回到这里，点下面的按钮继续',
    tipManual: '请到 B站 App 搜索「{author}」关注，然后点下面继续',
    tipNotYet: '还没检测到关注，关注后稍等几秒再试',

    // 作者信息
    authorName: '',
    authorMid: '',                   // 有则可直接跳转作者主页

    // 回调
    onAllow: null,                   // 校验通过（已关注 / 无法判定）时执行 —— 放行真正的业务动作
    onBlocked: null,                 // 明确未关注、浮层弹出时执行 —— 适合恢复按钮状态、埋点

    // SDK 等待策略（避免「SDK 还没加载完」被误判成「无法获取」而绕过门禁）
    sdkTimeout: 4000,                // 最多等多久（ms）
    sdkPollInterval: 200,            // 轮询间隔（ms）
    autoInjectSDK: true,             // 页面未引入 SDK 时自动注入

    // 主题（默认取 B站粉）
    theme: {
      primary: '#FB7299',
      primaryActive: '#e8628a',
      text: '#111',
      subText: '#666',
      cardBg: '#fff',
      mask: 'rgba(0,0,0,.38)',
      tip: '#FB7299'
    },

    zIndex: 9999,
    autoInjectSDK: true,             // 页面未引 SDK 时自动注入
    sdkWaitMs: 3000,                 // 等待 SDK 就绪的上限
    debug: false
  };

  /* -------------------------------------------------------------------------
     工具
     ------------------------------------------------------------------------- */
  function assign(target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k];
    }
    return target;
  }

  function fmt(str, vars) {
    return String(str).replace(/\{(\w+)\}/g, function (m, k) {
      return vars[k] != null ? vars[k] : m;
    });
  }

  /* -------------------------------------------------------------------------
     样式（一次性注入）
     ------------------------------------------------------------------------- */
  function injectStyle(theme, zIndex) {
    if (document.getElementById(CSS_ID)) {
      // 已注入过：只更新主题变量
      var el = document.getElementById(CSS_ID);
      el.textContent = buildCSS(theme, zIndex);
      return;
    }
    var style = document.createElement('style');
    style.id = CSS_ID;
    style.textContent = buildCSS(theme, zIndex);
    document.head.appendChild(style);
  }

  function buildCSS(t, zIndex) {
    return [
      '.tfg-mask{position:fixed;inset:0;z-index:' + zIndex + ';display:flex;',
      'align-items:center;justify-content:center;padding:24px;',
      'background:' + t.mask + ';-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);',
      'animation:tfgIn .22s ease;}',
      '.tfg-mask[hidden]{display:none;}',
      '@keyframes tfgIn{from{opacity:0}to{opacity:1}}',
      '@keyframes tfgCard{from{opacity:0;transform:translateY(14px) scale(.96)}to{opacity:1;transform:none}}',
      '.tfg-card{width:100%;max-width:320px;padding:28px 22px 20px;border-radius:22px;',
      'background:' + t.cardBg + ';text-align:center;',
      'box-shadow:0 20px 60px rgba(0,0,0,.28);animation:tfgCard .28s cubic-bezier(.2,.9,.3,1.2);',
      'font-family:"PingFang SC","Microsoft YaHei",-apple-system,"Segoe UI",sans-serif;}',
      '.tfg-emoji{font-size:40px;line-height:1;margin-bottom:10px;}',
      '.tfg-title{font-size:20px;font-weight:700;line-height:1.35;color:' + t.text + ';margin:0 0 8px;}',
      '.tfg-desc{font-size:14px;line-height:1.6;color:' + t.subText + ';margin:0 0 20px;}',
      '.tfg-btn{display:block;width:100%;height:48px;border:0;border-radius:999px;',
      'cursor:pointer;font-size:15px;font-weight:600;',
      'font-family:inherit;transition:transform .1s,background .16s,opacity .16s;}',
      '.tfg-btn:active{transform:scale(.97);}',
      '.tfg-main{background:' + t.primary + ';color:#fff;margin-bottom:10px;}',
      '.tfg-main:active{background:' + t.primaryActive + ';}',
      '.tfg-main[disabled]{opacity:.55;cursor:default;transform:none;}',
      '.tfg-skip{background:transparent;color:#999;font-weight:500;}',
      '.tfg-skip:active{background:#f4f4f6;}',
      '.tfg-tip{min-height:17px;margin:10px 0 0;font-size:12px;line-height:1.5;color:' + t.tip + ';}'
    ].join('');
  }

  /* -------------------------------------------------------------------------
     组件
     ------------------------------------------------------------------------- */
  function create(options) {
    var cfg = assign({}, DEFAULTS, options || {});
    cfg.theme = assign({}, DEFAULTS.theme, (options && options.theme) || {});

    var vars = { action: cfg.action, author: cfg.authorName || '作者' };

    /* ---- 状态 ---- */
    // null=未查 / true=已关注（或作者本人）/ false=明确未关注 / 'unknown'=无法判定
    var state = null;
    var pending = null;
    var mid = cfg.authorMid || null;
    var step = 'ask';          // ask → retry
    var warned = false;

    function log() {
      if (cfg.debug && typeof console !== 'undefined') {
        console.log.apply(console, ['[ToyFollowGate]'].concat([].slice.call(arguments)));
      }
    }

    /* ---- SDK ---- */
    function sdkReady() {
      return !!(window.toy && typeof window.toy.getAuthorRelation === 'function');
    }

    function ensureSDK() {
      if (!cfg.autoInjectSDK || sdkReady()) return;
      if (document.querySelector('script[data-toy-sdk]')) return;
      var s = document.createElement('script');
      s.src = SDK_URL;
      s.setAttribute('data-toy-sdk', '1');
      s.async = true;
      document.head.appendChild(s);
      log('SDK 未检测到，已自动注入');
    }

    /* ---- 查询关注状态 ---- */
    function query() {
      if (state !== null) return Promise.resolve(state);  // 已判定，会话内复用
      if (pending) return pending;                        // 并发去重

      if (!sdkReady()) {
        // 关键：SDK 尚未加载完成 ≠ 无法判定。
        // 此时绝不能缓存 'unknown'，否则门禁会被永久绕过。
        // 交给调用方等待（waitSDK），这里只返回一个「未就绪」信号。
        log('SDK 未就绪 → 等待');
        return Promise.resolve(NOT_READY);
      }

      pending = window.toy.getAuthorRelation()
        .then(function (resp) {
          // 数据类能力不抛错，用 status 表达结果，必须先判 ok 再读 data
          if (!resp || resp.status !== 'ok' || !resp.data) {
            // unsupported: 端外浏览器 / unauthorized: 未登录 / 其他：服务端异常
            state = 'unknown';
            log('status=' + (resp && resp.status) + ' → 放行');
            return state;
          }
          if (resp.data.isAuthor === true) {   // 作者本人不打扰
            state = true;
            log('作者本人 → 放行');
            return state;
          }
          state = resp.data.isFollowing === true;
          log('isFollowing=' + resp.data.isFollowing);
          return state;
        })
        .catch(function (err) {
          state = 'unknown';                   // 网络/异常一律放行，不拦用户
          log('查询异常 → 放行', err && err.message);
          return state;
        })
        .then(function (s) { pending = null; return s; });

      return pending;
    }

    /* ---- DOM ---- */
    var mask = null, els = {};

    function build() {
      if (mask) return;
      injectStyle(cfg.theme, cfg.zIndex);

      mask = document.createElement('div');
      mask.className = 'tfg-mask';
      mask.hidden = true;
      mask.innerHTML =
        '<div class="tfg-card" role="dialog" aria-modal="true">' +
          '<div class="tfg-emoji"></div>' +
          '<h2 class="tfg-title"></h2>' +
          '<p class="tfg-desc"></p>' +
          '<button type="button" class="tfg-btn tfg-main"></button>' +
          '<button type="button" class="tfg-btn tfg-skip"></button>' +
          '<p class="tfg-tip"></p>' +
        '</div>';

      els.card = mask.querySelector('.tfg-card');
      els.emoji = mask.querySelector('.tfg-emoji');
      els.title = mask.querySelector('.tfg-title');
      els.desc = mask.querySelector('.tfg-desc');
      els.main = mask.querySelector('.tfg-main');
      els.skip = mask.querySelector('.tfg-skip');
      els.tip = mask.querySelector('.tfg-tip');

      els.emoji.textContent = cfg.emoji;
      els.title.textContent = cfg.title;
      els.desc.textContent = cfg.desc || fmt('关注后就能{action}啦', vars);
      els.skip.textContent = cfg.skipText;

      els.skip.addEventListener('click', function (e) {
        e.stopPropagation();
        close();
      });
      els.main.addEventListener('click', function (e) {
        e.stopPropagation();
        onMainClick();
      });
      // 点遮罩空白处关闭（给用户退路）
      mask.addEventListener('click', function (e) {
        if (e.target === mask) close();
      });

      document.body.appendChild(mask);
    }

    function open() {
      build();
      step = 'ask';
      els.tip.textContent = '';
      els.main.disabled = false;
      els.main.textContent = fmt(cfg.allowText, vars);
      mask.hidden = false;
    }

    function close() { if (mask) mask.hidden = true; }

    /* ---- 引导跳转 ---- */
    function gotoAuthor() {
      if (!sdkReady() || typeof window.toy.navigate !== 'function') return false;
      if (!mid) return false;
      try {
        // navigate 必须在用户手势中同步调用（SDK 会检查 navigator.userActivation）
        window.toy.navigate({ type: 'space', id: String(mid) });
        return true;
      } catch (e) {
        log('navigate 失败', e && e.message);
        return false;
      }
    }

    /* ---- 主按钮：两段式 ---- */
    function onMainClick() {
      els.main.disabled = true;

      // 第一段：引导去关注
      if (step === 'ask') {
        els.main.textContent = '正在打开…';
        var jumped = gotoAuthor();
        els.tip.textContent = jumped
          ? cfg.tipJumped
          : fmt(cfg.tipManual, vars);
        setTimeout(function () {
          step = 'retry';
          els.main.disabled = false;
          els.main.textContent = fmt(cfg.retryText, vars);
        }, 800);
        return;
      }

      // 第二段：清缓存重新校验
      els.main.textContent = '校验中…';
      recheck().then(function (s) {
        if (s === true || s === 'unknown') {
          close();
          fire();
        } else {
          els.tip.textContent = cfg.tipNotYet;
          els.main.disabled = false;
          els.main.textContent = fmt(cfg.retryText, vars);
        }
      });
    }

    function fire() {
      if (typeof cfg.onAllow === 'function') {
        try { cfg.onAllow(); }
        catch (e) { log('onAllow 抛错', e && e.message); }
      }
    }

    function fireBlocked() {
      if (typeof cfg.onBlocked === 'function') {
        try { cfg.onBlocked(); }
        catch (e) { log('onBlocked 抛错', e && e.message); }
      }
    }

    function recheck() {
      state = null; pending = null;
      return resolveState();   // 同样等待 SDK，避免未就绪时误判
    }

    /* ---- 状态解析：等待 SDK 就绪后再判定 ----
       区分两种情况，避免「SDK 还没加载完」被误判成「无法获取」而绕过门禁：
         - SDK 就绪 → 查询（结果缓存）
         - 超时仍未就绪 → 判定 'unknown'（放行，但仅在超时后）
    */
    function resolveState() {
      ensureSDK();

      var deadline = Date.now() + cfg.sdkTimeout;
      var tries = 0;

      function attempt() {
        return query().then(function (s) {
          if (s !== NOT_READY) return s;                 // 已判定
          if (Date.now() >= deadline) {                  // 等超时了才放行
            state = 'unknown';
            log('SDK 等待超时（' + cfg.sdkTimeout + 'ms）→ 放行');
            return state;
          }
          tries++;
          return new Promise(function (res) {
            setTimeout(function () { res(attempt()); }, cfg.sdkPollInterval);
          });
        });
      }

      return attempt();
    }

    /* ---- 对外 API ---- */
    var api = {
      /** 预热：进入页面后台静默查一次，点按钮时无需等网络 */
      warmup: function () {
        ensureSDK();
        // 后台预热：等 SDK 就绪后查一次并缓存，点按钮时无需再等网络
        resolveState();

        // 顺带尝试取作者 mid（SDK 未暴露 mid 时静默跳过）
        if (mid) return api;
        var tries = 0;
        (function grabMid() {
          if (window.toy && typeof window.toy.getAuthorProfile === 'function') {
            window.toy.getAuthorProfile().then(function (r) {
              if (r && r.status === 'ok' && r.data && r.data.mid) mid = r.data.mid;
            }).catch(function () {});
            return;
          }
          if (++tries <= 20) setTimeout(grabMid, cfg.sdkPollInterval);
        })();
        return api;
      },

      /**
       * 校验并执行。
       * - 已关注 / 无法判定 → 执行 onAllow（真正落盘）
       * - 明确未关注     → 弹引导浮层，并执行 onBlocked（用于恢复按钮等收尾）
       *
       * 两种签名都支持：
       *   gate.guard(fn)                    // fn 作为 onAllow
       *   gate.guard(onAllow, onBlocked)    // 两个回调
       *
       * 返回值：Promise<true|false|'unknown'>（当前关注状态）
       */
      guard: function (onAllow, onBlocked) {
        var allow = onAllow || cfg.onAllow;
        var blocked = onBlocked || cfg.onBlocked;

        return resolveState().then(function (s) {
          if (s === true || s === 'unknown') {
            if (typeof allow === 'function') {
              try { allow(); }
              catch (e) { log('onAllow 抛错', e && e.message); }
            }
          } else {
            open();
            if (typeof blocked === 'function') {
              try { blocked(); }
              catch (e) { log('onBlocked 抛错', e && e.message); }
            }
          }
          return s;
        });
      },

      /** 重新校验（清缓存） */
      recheck: recheck,

      /** 手动打开引导浮层 */
      open: open,

      /** 关闭浮层 */
      close: close,

      /** 当前关注状态：true / false / 'unknown' / null(未查) */
      getState: function () { return state; },

      /** 设置作者 mid（用于跳转） */
      setAuthorMid: function (v) { mid = v; return api; },

      /** 更新文案（如运行中换主题） */
      setText: function (texts) {
        assign(cfg, texts || {});
        if (mask) {
          els.emoji.textContent = cfg.emoji;
          els.title.textContent = cfg.title;
          els.desc.textContent = cfg.desc || fmt('关注后就能{action}啦', vars);
          els.skip.textContent = cfg.skipText;
          if (step === 'ask') els.main.textContent = fmt(cfg.allowText, vars);
        }
        return api;
      },

      /** 销毁：移除 DOM 与样式 */
      destroy: function () {
        if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
        mask = null; els = {};
        state = null; pending = null;
        var st = document.getElementById(CSS_ID);
        if (st && st.parentNode) st.parentNode.removeChild(st);
      },

      /** 配置只读副本 */
      config: cfg
    };

    return api;
  }

  return {
    create: create,
    version: '1.0.0',
    /** 便捷方法：一步完成 create + warmup + guard */
    run: function (options, onAllow) {
      var g = create(assign({}, options, { onAllow: onAllow || (options && options.onAllow) }));
      g.warmup();
      g.guard();
      return g;
    }
  };
});
