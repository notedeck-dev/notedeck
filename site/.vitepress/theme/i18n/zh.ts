// 原文 ja.ts から訳した時点のハッシュ。docs-lint が訳の置き去りを検出する (#1145)
// sourceHash: 4bb4ec1e717c

import type { Messages } from './ja'

const zh: Messages = {
  nav: {
    docs: '文档',
    why: '特色',
    features: '功能',
    download: '下载',
    menu: '菜单',
    colorMode: '切换颜色模式',
    language: '语言',
    top: '返回顶部',
  },
  release: {
    latest: '查看最新版本',
    released: (tag: string) => `${tag} 已发布`,
  },
  hero: {
    desc: '你的 Misskey 栖身的 Deck。',
    download: '下载',
    tryGuest: '不登录试用',
    screenshotAlt: 'NoteDeck 的 Deck 界面 — 多个列横向排列的布局',
    screenshotMobileAlt: '手机版 NoteDeck — 每次显示一个列',
    columns: [
      '首页',
      '本地',
      '社交',
      '全局',
      '通知',
      '提及',
      '搜索',
      '列表',
      '天线',
      '频道',
      '聊天',
      '便签',
      '收藏',
      '角色',
      '网盘',
      '图集',
      '表情符号',
      '联合',
      '图表',
      'AI',
      '小工具',
      'Play',
      '页面',
      'API 控制台',
      '流',
      '插件',
      '主题',
      '查询',
      '备忘',
      '成就',
    ],
  },
  keyFeatures: [
    {
      title: '所有服务器，尽在一屏',
      lead: '通知、时间线与搜索，',
      leadStrong: '跨账户汇总一览。',
    },
    {
      title: '看过的帖子，留在手边',
      lead: '刷过去的每一条帖子，',
      leadStrong: '应用都会自动记住。',
    },
    {
      title: '轻量，快速',
      lead: '不是浏览器，',
      leadStrong: '而是用 Rust 打造的原生应用。',
    },
  ],
  getStarted: {
    title: '开始使用 NoteDeck',
    download: { title: '安装', button: '下载' },
    docs: { title: '了解用法', button: '文档' },
    store: { title: '换装与扩展', button: '商店' },
    dev: { title: '参与开发', button: 'GitHub' },
  },
  notFound: {
    title: '找不到页面',
    desc: '网址可能已更改，或者该页面尚不存在。',
    home: '返回首页',
    report: '报告问题',
  },
  intro: {
    prev: '上一张截图',
    next: '下一张截图',
    title: '其实，它是一个“IDE”',
    descHtml:
      'NoteDeck 的真面目是 <strong>Misskey 集成 Deck 环境</strong> (Integrated Deck Environment)。它不只是用来看时间线的“客户端”，而是把多个服务器汇聚起来、把刷过的帖子留在手边、并通过扩展和 AI 培育成专属工具的环境。',
  },
  useCases: {
    title: '可以这样使用',
    items: [
      { label: 'Multi', title: '同时使用多个服务器，把通知和时间线汇总起来追踪' },
      { label: 'Keep', title: '把刷过的帖子留在手边，日后用全文搜索翻出来' },
      { label: 'Watch', title: '不登录，浏览公开时间线和自定义表情符号' },
      { label: 'Hack', title: '窥探 API，用插件和 AI 把 Deck 培育成专属工具' },
    ],
  },
  free: {
    title: 'NoteDeck 永远免费开源',
    desc: 'NoteDeck 是以 AGPL-3.0 发布的开源软件。任何人都可以免费使用、阅读源代码并修改。与 Misskey 官方一样使用 Vue 3 + TypeScript，能读懂 Misskey 代码的人也能直接读懂它。',
    github: 'View GitHub',
    sponsor: 'Sponsor',
  },
  features: {
    title: '功能',
    desc: 'Deck 的基本功能，加上桌面应用才有的工具。',
    deck: {
      chip: 'Deck UI',
      title: '自由排列，专属于你的布局',
      body: '首页、本地、通知、搜索、列表、天线、频道、聊天 — 任意列都能横向排开一览。拖动即可调整宽度，排列方式可保存为“配置文件”，一键切换。',
      list: [
        '40 种以上的列类型',
        '统一显示多个账户的通知与搜索',
        '将列弹出为独立窗口',
        '画中画（始终置顶的小窗口），善用多显示器',
      ],
    },
    offline: {
      chip: '离线也能用',
      title: '刷过的帖子，也会留在这里',
      body: '时间线上出现的帖子会自动存入本地 SQLite。即使帖子从服务器上删除，或联合中断，本地的数据也会一直保留。',
      list: [
        '用全文搜索瞬间找到过去的帖子',
        '切换离线模式以节省电量',
        '复制一个数据库文件即可完整备份',
        '即使服务器消失，你的帖子也留在手边',
      ],
    },
    security: {
      chip: '安心',
      title: '登录信息，由操作系统守护',
      body: '作为账户钥匙的令牌不保存在浏览器存储中，而是加密保管在操作系统的钥匙串（macOS 钥匙串、Windows 凭据管理器等）里。应用内不以明文存放。',
      list: [
        '在操作系统钥匙串中加密保管',
        '用完的令牌也会从内存中清除',
        '本地 API 拦截来自外部网站的访问',
      ],
      policyHtml:
        '防护措施的详情公开在 <a href="https://github.com/notedeck-dev/notedeck/blob/main/SECURITY.md">SECURITY</a>',
    },
  },
  more: {
    keyboard: {
      title: '键盘全搞定',
      body: '在命令面板（Ctrl+K）中搜索并执行 30 个以上的命令。所有快捷键都可以自定义。',
    },
    forks: {
      title: '也支持分支',
      body: '支持 Misskey 官方版本，以及仍以 Misskey 为名的分支。自动识别服务器类型，分支特有的时间线也能直接使用。',
    },
    appearance: {
      title: '外观随心定制',
      body: '可以直接使用 Misskey 的主题，还能设置 Deck 壁纸。支持深色/浅色自动切换、手势操作以及操作系统原生通知。',
    },
  },
  ide: {
    title: '作为 IDE 的一面',
    desc: '不是封闭的盒子，而是敞开的盒子。不止于出厂时的功能，而是在使用者手中不断拓展。',
    store: {
      title: '在商店里换装和扩展',
      strong: '插件、主题、小工具一键安装。',
      bodyHtml:
        '直接从专用商店 <a href="https://store.notedeck.io">MisStore</a> 安装，并按账户分别开关。内置带实时预览的 AiScript 编辑器，自己写的东西当场就能运行。',
    },
    ai: {
      title: 'AI，住在你的 Deck 里',
      strong: '摘要、发帖、回应，都能托付的搭档。',
      body: '除了专用的 AI 聊天列，还能直接从帖子菜单调用 AI 操作。写入之前一定会向你确认，所以不会擅自行动；你不在时也能定期巡查。可以从 Anthropic、OpenAI、xAI、Google、OpenRouter 等中自由选择。是否使用完全由你决定 — 只有接入你自己的 API 密钥时才会启用，没有它其他功能也都能正常使用。',
    },
    extend: {
      title: '可以自己扩展',
      strong: '写出新命令，它当场就成为 Deck 的功能。',
      body: '用 AiScript 写的命令会立即出现在命令面板中，也能作为 AI 的工具使用。还能接入翻译、天气、GitHub 等外部服务。需要密钥的服务也能安全登记，密钥内容绝不会被 AI 看到。',
    },
  },
  download: {
    title: '下载',
    desc: '根据你的平台进行安装',
    comingSoon: 'Coming soon',
    unsigned:
      'Windows / macOS 版的安装程序目前尚未进行代码签名，首次启动时会出现“未知发布者”的警告。Windows 从 Microsoft Store 安装则不会出现警告。',
    unsignedLink: '为了消除警告，我们正在寻求帮助',
    packageManagers: '包管理器',
    copied: 'copied!',
    clickToCopy: 'click to copy',
    storeTitle: '为了无警告地从商店发布',
    storeLead:
      '消除签名警告、上架应用商店，剩下的都只是手续。请助我们一臂之力。',
    star: {
      title: '在 GitHub 上点 Star',
      body:
        'Windows 的免费代码签名因知名度不足而未获通过。Star 多了，就可以重新申请。',
      button: '在 GitHub 上 Star',
    },
    beta: {
      title: '招募 Beta 测试者',
      body:
        '在 Google Play 上架，需要至少 12 人连续 14 天参与的封闭测试。',
      button: '报名成为测试者',
    },
    sponsor: {
      title: '支持开发',
      body:
        '用于 Google Play 和 Apple 的开发者账号费用。消除 macOS 的警告也需要它。',
      button: 'GitHub Sponsor',
    },
  },
}

export default zh
