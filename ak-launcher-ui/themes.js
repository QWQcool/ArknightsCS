/* ============================================================================
 * ArknightsCS Terra Luminous Glass Launcher — Built-in Theme & Terra Registry
 * 100% Offline: Pure local theme assets with zero external dependencies.
 * ============================================================================ */

(function attachLauncherThemes(global) {
  "use strict";

  const BUILTIN_THEMES = [
    {
      id: "sky_academy",
      name: "晴空学园",
      enName: "SKY ACADEMY",
      badge: "默认",
      tagline: "晴空蓝 · 浅云玻璃 · 阳光微粒",
      bgPath: "assets/themes/sky_academy/bg.webp",
      heroPath: "assets/themes/sky_academy/hero.png",
      particlePreset: "sky_motes",
      isDark: false,
      defaultHeroAnchor: { x: 0, y: 0, scale: 1 },
      previewGradient:
        "linear-gradient(145deg, #0284c7 0%, #38bdf8 40%, #dff4ff 78%, #f8fbff 100%)",
      stageGradient:
        "radial-gradient(circle at 22% 16%, rgba(255, 255, 255, 0.72) 0%, rgba(255, 255, 255, 0) 44%), radial-gradient(circle at 80% 82%, rgba(217, 119, 6, 0.16) 0%, rgba(217, 119, 6, 0) 46%), linear-gradient(155deg, #0ea5e9 0%, #38bdf8 30%, #bae6fd 66%, #eef7ff 92%, #f8fafc 100%)",
      quotes: [
        "晴空万里！今天也要稳步启航哦，博士！",
        "本地终端与模组通道已就绪，随时准备出击。",
        "选择本机 Arknights.exe 即可解锁官方动态 Spine 与干员语音。"
      ]
    },
    {
      id: "sakura_breeze",
      name: "樱吹雪",
      enName: "SAKURA BREEZE",
      badge: "暖春",
      tagline: "樱花粉 · 奶油玻璃 · 花瓣飞舞",
      bgPath: "assets/themes/sakura_breeze/bg.webp",
      heroPath: "assets/themes/sakura_breeze/hero.png",
      particlePreset: "sakura",
      isDark: false,
      defaultHeroAnchor: { x: 0, y: 0, scale: 1 },
      previewGradient:
        "linear-gradient(145deg, #fda4af 0%, #fbcfe8 40%, #fff1f2 74%, #ffedd5 100%)",
      stageGradient:
        "radial-gradient(circle at 24% 18%, rgba(255, 255, 255, 0.76) 0%, rgba(255, 255, 255, 0) 44%), radial-gradient(circle at 80% 78%, rgba(251, 146, 60, 0.22) 0%, rgba(251, 146, 60, 0) 46%), linear-gradient(152deg, #f472b6 0%, #fbcfe8 36%, #ffe4ec 68%, #fff7ed 92%, #fed7aa 100%)",
      quotes: [
        "春风把樱花瓣吹进指挥室啦，博士今天想去哪一关？",
        "樱吹雪的午后，存档与配置都已经整理妥当。",
        "微调立绘位置与破框视角，让看板娘更加灵动吧！"
      ]
    },
    {
      id: "starlight_harbor",
      name: "星夜晴港",
      enName: "STARLIGHT HARBOR",
      badge: "暮星",
      tagline: "暮蓝星海 · 深烟玻璃 · 星芒流萤",
      bgPath: "assets/themes/starlight_harbor/bg.webp",
      heroPath: "assets/themes/starlight_harbor/hero.png",
      particlePreset: "starlight",
      isDark: true,
      defaultHeroAnchor: { x: 0, y: 0, scale: 1 },
      previewGradient:
        "linear-gradient(145deg, #0f172a 0%, #1e3a8a 44%, #0284c7 78%, #38bdf8 100%)",
      stageGradient:
        "radial-gradient(circle at 24% 18%, rgba(56, 189, 248, 0.32) 0%, rgba(56, 189, 248, 0) 46%), radial-gradient(circle at 76% 84%, rgba(251, 191, 36, 0.18) 0%, rgba(251, 191, 36, 0) 46%), linear-gradient(155deg, #0b1120 0%, #162344 36%, #1e3562 66%, #1e4d7b 88%, #0f172a 100%)",
      quotes: [
        "港湾星灯亮起啦，夜航模式随时准备启程，博士。",
        "星光与海风作伴，今晚来挑战肉鸽无尽深渊吗？",
        "点击右上角「立绘 / 场景」，随时切换官方 Spine 与泰拉背景。"
      ]
    }
  ];

  const TERRA_STAGE_GRADIENTS = {
    light:
      "radial-gradient(circle at 24% 20%, rgba(255, 255, 255, 0.80) 0%, rgba(255, 255, 255, 0) 46%), radial-gradient(circle at 78% 82%, rgba(245, 158, 11, 0.14) 0%, rgba(245, 158, 11, 0) 44%), linear-gradient(152deg, #bae6fd 0%, #dbeafe 34%, #eef6ff 68%, #f8fafc 100%)",
    dark:
      "radial-gradient(circle at 26% 18%, rgba(56, 189, 248, 0.24) 0%, rgba(56, 189, 248, 0) 46%), radial-gradient(circle at 78% 84%, rgba(251, 191, 36, 0.14) 0%, rgba(251, 191, 36, 0) 44%), linear-gradient(155deg, #0b1120 0%, #131c31 42%, #1a2942 76%, #0f172a 100%)"
  };

  const TERRA_DEFAULT_QUOTES = [
    "博士，欢迎回到罗德岛舰桥。今天也请多多关照。",
    "点击人物可触发互动动作与官方语音，随时准备出击。",
    "所有动态立绘、场景与语音均由本机客户端即时解包，全程离线运行。"
  ];

  const THEME_MAP = Object.create(null);
  for (let i = 0; i < BUILTIN_THEMES.length; i += 1) {
    THEME_MAP[BUILTIN_THEMES[i].id] = BUILTIN_THEMES[i];
  }

  function getTheme(id) {
    return THEME_MAP[id] || BUILTIN_THEMES[0];
  }

  global.AK_THEMES = {
    list: BUILTIN_THEMES,
    map: THEME_MAP,
    get: getTheme,
    terraGradients: TERRA_STAGE_GRADIENTS,
    terraDefaultQuotes: TERRA_DEFAULT_QUOTES
  };
})(window);
