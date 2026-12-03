// 原文 ja.ts から訳した時点のハッシュ。docs-lint が訳の置き去りを検出する (#1145)
// sourceHash: 4c6e0dffaf6c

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
      icon: '🗂️',
      title: 'Every server, one screen',
      lead: 'Notifications, timelines and search, ',
      leadStrong: 'merged across accounts.',
      body: 'misskey.io, nijimiss, sushi.ski — however many servers you are on, keep track of them in a single deck. Assigning a different account to each column is something the deck in Misskey Web cannot do.',
    },
    {
      icon: '💾',
      title: 'Notes you have seen stay with you',
      lead: 'Every note that scrolls past, ',
      leadStrong: 'the app remembers for you.',
      body: 'Timelines are saved to a local database automatically, so "where was that note?" is one full-text search away. Read them again offline, and keep them even after they disappear from the server.',
    },
    {
      icon: '⚡',
      title: 'Light and fast',
      lead: 'Not a browser — ',
      leadStrong: 'a native app built with Rust.',
      body: 'Cold start in under a second, instant resume from the tray, smooth scrolling and easy on the battery. No browser tab left open, no heavy runtime.',
    },
  ],
  getStarted: {
    title: 'Get started with NoteDeck',
    download: { title: 'Install it', button: 'Download' },
    docs: { title: 'Learn how it works', button: 'Docs' },
    store: { title: 'Restyle and extend', button: 'Store' },
    dev: { title: 'Join development', button: 'GitHub' },
  },
  intro: {
    title: 'It is actually an “IDE”',
    descHtml:
      'Under the hood, NoteDeck is a <strong>Misskey Integrated Deck Environment</strong>. Not just a “client” for watching timelines: an environment that brings your servers together, keeps the notes that scroll by, and grows into your own tool through extensions and AI.',
    tip: 'NoteDeck is a “client” — it does not run a server. You create your account on a Misskey server such as misskey.io and log in to NoteDeck with it. The only thing you install is the app on your device.',
  },
  guest: {
    title: 'Try it without logging in',
    lead: 'Add a guest account to browse public content without signing up anywhere.',
    canLabel: 'You can',
    cannotLabel: 'You cannot',
    can: [
      'Read public timelines (local, global and more)',
      'Browse public channels, gallery posts and pages',
      'Look at server info, custom emoji and federation charts',
      'Use local tools such as themes and widgets',
    ],
    cannot: [
      'Post, react or follow',
      'Receive notifications',
      'Manage drive, lists, antennas or clips',
    ],
    foot: 'What you can see depends on each server’s visibility settings. To stop, just “Remove guest” — no sign-up, no email address.',
  },
  servers: {
    title: 'Upstream or fork, any server',
    desc: 'Works with upstream Misskey and with forks that still call themselves Misskey. The server type is detected automatically and fork-specific timelines just work. Accounts from several servers sit side by side in one deck, so moving to a new server or adding another never changes where you look.',
    forkTitle: 'Bring your server’s features to NoteDeck',
    forkBodyHtml:
      'Differences between forks are handled by <strong>adapters</strong>. Tell us about features that do not work yet (forks that still call themselves Misskey).',
    forkButton: 'Request support',
    forkDocsButton: 'See what is supported',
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
    bossKey: {
      title: 'Boss Key & Quick Note',
      body: 'Ctrl+Shift+B hides the window instantly. Ctrl+Alt+N posts from anywhere. Global hotkeys only a desktop app can offer.',
    },
    mfm: {
      title: 'MFM and math',
      body: 'Full support for MFM, Misskey’s markup syntax, plus clean rendering of math (KaTeX) and highlighted code.',
    },
    preview: {
      title: 'Paste a URL, get a preview',
      body: 'Dedicated previews for 16 sites including YouTube, Spotify, Niconico, Pixiv and Amazon. Just paste the link.',
    },
    forks: {
      title: 'Works with forks',
      body: 'Supports upstream Misskey and forks that still call themselves Misskey. The server type is detected automatically and fork-specific timelines just work.',
    },
    appearance: {
      title: 'Make it look like yours',
      body: 'Use Misskey themes as they are and set a deck wallpaper. Automatic dark/light switching, gestures and native OS notifications included.',
    },
    ads: {
      title: 'Good to your server',
      body: 'One of the few third-party clients that shows server ads properly, at the frequency the server configures.',
    },
    data: {
      title: 'Your data is yours',
      body: 'Back up everything by copying the DB file. Export and import your settings, and choose to keep your data after logging out.',
    },
    perf: {
      title: 'Choose how light it runs',
      body: 'Switch presets from low-memory to high-performance. The frame rate adapts to your device automatically.',
    },
  },
  ide: {
    title: 'The IDE side',
    desc: 'An open box, not a closed one. It does not stop at what ships: it grows in the hands of the people who use it.',
    store: {
      title: 'Restyle and extend from the store',
      strong: 'Plugins, themes and widgets in one click. ',
      bodyHtml:
        'Install them straight from <a href="https://store.notedeck.io">misstore</a>, the dedicated store, and turn each one on or off per account. A built-in AiScript editor with live preview runs what you write on the spot.',
    },
    ai: {
      title: 'AI that lives in your deck',
      strong: 'A partner for summaries, posts and reactions. ',
      body: 'A dedicated AI chat column plus AI actions right from the note menu. It always asks before writing anything, so it never acts on its own, and it can check in periodically while you are away. Pick from Anthropic, OpenAI, xAI, Google, OpenRouter and more. Entirely optional — it only turns on when you connect your own API key, and everything else works without it.',
    },
    inspect: {
      title: 'See everything inside',
      strong: 'Watch how Misskey works behind the scenes. ',
      body: 'Built-in inspectors show traffic with the server in real time, and a raw JSON view shows each note as data. Sensitive fields are masked automatically. The fastest way to learn how Misskey works.',
    },
    extend: {
      title: 'Extend it yourself',
      strong: 'Write a new command and it becomes part of your deck. ',
      body: 'Commands written in AiScript show up in the command palette right away and double as tools for the AI. Bring in outside services like translation, weather or GitHub. Services that need a key can be registered safely, and their secrets are never shown to the AI.',
    },
    grow: {
      title: 'Grows with your AI',
      strong: 'The more you use it, the more it becomes your own tool. ',
      body: 'From themes and keybindings to the AI’s own persona, the AI edits them straight from the conversation. It also operates the UI for you — adding columns, switching accounts — and highlights where it acted. What it learns carries over to the next conversation.',
    },
    api: {
      title: 'Drive it from outside',
      strong: 'Hardware buttons, CLIs and AI, all through one entrance. ',
      body: 'Control the whole deck through the local API — posting, fetching timelines, managing columns. Write it once and call it from your browser, Raycast, Obsidian, Stream Deck or an AI agent.',
    },
  },
  developers: {
    title: 'For developers',
    desc: 'NoteDeck is open source (AGPL-3.0). It uses Vue 3 + TypeScript like upstream Misskey, so if you can read the Misskey codebase, you can read this one.',
    device: {
      label: 'Your device',
      desc: 'OS integration and the client layer: windows, tray, OS notifications, keychain, auto-update. The WebView only ever talks to the local Rust side, which hands data calls to notecore and AI calls to notemaid.',
    },
    frontend: {
      label: 'Frontend',
      desc: 'The deck UI. It does not know where the core is running.',
      vaporTag: 'Vapor-ready',
    },
    remote: {
      label: 'The AI process',
      desc: 'The AI (agent loop, HEARTBEAT) is always a separate process. By default the app starts it and it exits with the app. Run it as a login task and HEARTBEAT keeps going after you quit the app. Your data stays on the device; notemaid never opens the notes database.',
    },
    core: {
      label: 'Core',
      desc: 'The data side that does not depend on Tauri: cache database, query runtime, vault, settings, authorization. It only holds work that makes sense with no device connected, and it knows nothing about AI. notemaid borrows only the vault, authorization and settings from it.',
    },
    client: {
      label: 'Misskey client',
      desc: 'Misskey API, WebSocket streaming, SQLite (FTS5). It knows nothing about NoteDeck and runs on its own as a library or a CLI.',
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
      'Both the “unknown publisher” warning on desktop and official releases on Google Play and the App Store are blocked by paperwork, not technology: the project needs to be known, and developer accounts cost money. We would like to get over these with the community.',
    star: {
      title: 'Star us on GitHub',
      body: 'We applied to SignPath Foundation, which offers free code signing for open source on Windows, in November 2026, and were turned down because the project is not yet visible enough. What the review looks at is GitHub stars and forks and independent mentions elsewhere, and we can reapply once the project is better known. A star is the easiest boost, one click away.',
      button: 'Star on GitHub',
    },
    beta: {
      title: 'Beta testers wanted',
      body: 'For personal developer accounts created on or after November 13, 2023, Google Play requires a closed test with at least 12 testers opted in for 14 consecutive days before granting production access. We are looking for people who can try it on real devices and share feedback.',
      button: 'Apply as a tester',
    },
    sponsor: {
      title: 'Support development',
      body: 'Funds go to the Google Play ($25 registration) and Apple Developer Program ($99/year) accounts, test devices, and keeping releases going. The same Apple Developer Program is required for notarization, which removes the macOS Gatekeeper warning.',
      button: 'GitHub Sponsor',
    },
  },
}

export default en
