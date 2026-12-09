// 原文 ja.ts から訳した時点のハッシュ。docs-lint が訳の置き去りを検出する (#1145)
// sourceHash: 4bb4ec1e717c

import type { Messages } from './ja'

const en: Messages = {
  nav: {
    docs: 'Docs',
    why: 'Why',
    features: 'Features',
    download: 'Download',
    menu: 'Menu',
    colorMode: 'Toggle color mode',
    language: 'Language',
    top: 'Back to top',
  },
  release: {
    latest: 'See the latest release',
    released: (tag: string) => `${tag} is out`,
  },
  hero: {
    desc: 'The deck your Misskey lives in.',
    download: 'Download',
    tryGuest: 'Try without logging in',
    screenshotAlt: 'The NoteDeck deck — columns laid out side by side',
    screenshotMobileAlt: 'NoteDeck on a phone — one column at a time',
    columns: [
      'Home',
      'Local',
      'Social',
      'Global',
      'Notifications',
      'Mentions',
      'Search',
      'Lists',
      'Antennas',
      'Channels',
      'Chat',
      'Clips',
      'Favorites',
      'Roles',
      'Drive',
      'Gallery',
      'Emoji',
      'Federation',
      'Charts',
      'AI',
      'Widgets',
      'Play',
      'Pages',
      'API console',
      'Stream',
      'Plugins',
      'Themes',
      'Queries',
      'Memos',
      'Achievements',
    ],
  },
  keyFeatures: [
    {
      title: 'Every server, one screen',
      lead: 'Notifications, timelines and search, ',
      leadStrong: 'merged across accounts.',
    },
    {
      title: 'Notes you have seen stay with you',
      lead: 'Every note that scrolls past, ',
      leadStrong: 'the app remembers for you.',
    },
    {
      title: 'Light and fast',
      lead: 'Not a browser — ',
      leadStrong: 'a native app built with Rust.',
    },
  ],
  getStarted: {
    title: 'Get started with NoteDeck',
    download: { title: 'Install it', button: 'Download' },
    docs: { title: 'Learn how it works', button: 'Docs' },
    store: { title: 'Restyle and extend', button: 'Store' },
    dev: { title: 'Join development', button: 'GitHub' },
  },
  notFound: {
    title: 'Page not found',
    desc: 'The URL may have changed, or the page does not exist yet.',
    home: 'Back to home',
    report: 'Report an issue',
  },
  intro: {
    prev: 'Previous screenshot',
    next: 'Next screenshot',
    title: 'It is actually an “IDE”',
    descHtml:
      'Under the hood, NoteDeck is a <strong>Misskey Integrated Deck Environment</strong>. Not just a “client” for watching timelines: an environment that brings your servers together, keeps the notes that scroll by, and grows into your own tool through extensions and AI.',
  },
  useCases: {
    title: 'Ways to use it',
    items: [
      { label: 'Multi', title: 'Juggle several servers and follow their notifications and timelines together' },
      { label: 'Keep', title: 'Keep the notes that scrolled by and dig them up later with full-text search' },
      { label: 'Watch', title: 'Browse public timelines and custom emoji without logging in' },
      { label: 'Hack', title: 'Peek at the API and grow the deck into your own tool with plugins and AI' },
    ],
  },
  free: {
    title: 'NoteDeck stays free and open',
    desc: 'NoteDeck is open source software released under AGPL-3.0. Anyone can use it for free, read the source and change it. It uses Vue 3 + TypeScript like upstream Misskey, so if you can read the Misskey codebase, you can read this one.',
    github: 'View GitHub',
    sponsor: 'Sponsor',
  },
  features: {
    title: 'Features',
    desc: 'The basics of a deck, plus tools only a desktop app can offer.',
    deck: {
      chip: 'Deck UI',
      title: 'Your own layout, arranged your way',
      body: 'Home, local, notifications, search, lists, antennas, channels, chat — line up any column side by side. Drag to resize, then save the arrangement as a “profile” and switch with one click.',
      list: [
        'More than 40 column types',
        'Unified notifications and search across accounts',
        'Pop a column out into its own window',
        'Picture-in-picture (always on top) for multi-monitor setups',
      ],
    },
    offline: {
      chip: 'Works offline',
      title: 'Notes that scrolled by stay here',
      body: 'Notes from your timelines are stored in a local SQLite database automatically. Even if a note is deleted on the server or federation breaks, your copy stays.',
      list: [
        'Find past notes instantly with full-text search',
        'Offline mode to save battery',
        'Back up everything by copying one DB file',
        'Your posts stay with you even if the server goes away',
      ],
    },
    security: {
      chip: 'Peace of mind',
      title: 'Your OS guards your login',
      body: 'Access tokens are not kept in browser storage but encrypted in your OS keychain (macOS Keychain, Windows Credential Manager and so on). Nothing is stored in plain text inside the app.',
      list: [
        'Encrypted in the OS keychain',
        'Tokens are wiped from memory after use',
        'The local API blocks requests from websites',
      ],
      policyHtml:
        'Details are public in <a href="https://github.com/notedeck-dev/notedeck/blob/main/SECURITY.md">SECURITY</a>',
    },
  },
  more: {
    keyboard: {
      title: 'Keyboard first',
      body: 'Search and run more than 30 commands from the command palette (Ctrl+K). Every keybinding can be customized.',
    },
    forks: {
      title: 'Works with forks',
      body: 'Supports upstream Misskey and forks that still call themselves Misskey. The server type is detected automatically and fork-specific timelines just work.',
    },
    appearance: {
      title: 'Make it look like yours',
      body: 'Use Misskey themes as they are and set a deck wallpaper. Automatic dark/light switching, gestures and native OS notifications included.',
    },
  },
  ide: {
    title: 'The IDE side',
    desc: 'An open box, not a closed one. It does not stop at what ships: it grows in the hands of the people who use it.',
    store: {
      title: 'Restyle and extend from the store',
      strong: 'Plugins, themes and widgets in one click. ',
      bodyHtml:
        'Install them straight from <a href="https://store.notedeck.io">MisStore</a>, the dedicated store, and turn each one on or off per account. A built-in AiScript editor with live preview runs what you write on the spot.',
    },
    ai: {
      title: 'AI that lives in your deck',
      strong: 'A partner for summaries, posts and reactions. ',
      body: 'A dedicated AI chat column plus AI actions right from the note menu. It always asks before writing anything, so it never acts on its own, and it can check in periodically while you are away. Pick from Anthropic, OpenAI, xAI, Google, OpenRouter and more. Entirely optional — it only turns on when you connect your own API key, and everything else works without it.',
    },
    extend: {
      title: 'Extend it yourself',
      strong: 'Write a new command and it becomes part of your deck. ',
      body: 'Commands written in AiScript show up in the command palette right away and double as tools for the AI. Bring in outside services like translation, weather or GitHub. Services that need a key can be registered safely, and their secrets are never shown to the AI.',
    },
  },
  download: {
    title: 'Download',
    desc: 'Install it for your platform',
    comingSoon: 'Coming soon',
    unsigned:
      'The Windows and macOS installers are not code-signed yet, so you will see an “unknown publisher” warning on first launch. On Windows, installing from the Microsoft Store avoids the warning.',
    unsignedLink: 'Help us get rid of the warning',
    packageManagers: 'Package managers',
    copied: 'copied!',
    clickToCopy: 'click to copy',
    storeTitle: 'Toward warning-free store releases',
    storeLead:
      'Removing the signing warnings and shipping through the stores are both down to paperwork now. We would love your help.',
    star: {
      title: 'Star us on GitHub',
      body:
        'Our application for free Windows code signing was turned down for lack of recognition. With more stars, we can apply again.',
      button: 'Star on GitHub',
    },
    beta: {
      title: 'Beta testers wanted',
      body:
        'Publishing on Google Play requires a closed test with at least 12 testers taking part for 14 days in a row.',
      button: 'Apply as a tester',
    },
    sponsor: {
      title: 'Support development',
      body:
        'Covers the Google Play and Apple developer account fees. The Apple one is also needed to remove the macOS warning.',
      button: 'GitHub Sponsor',
    },
  },
}

export default en
