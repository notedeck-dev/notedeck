---
sourceHash: cff80627c372
---

# What is the AI assistant

NoteDeck comes with an AI assistant that helps with your Misskey life. It takes requests in chat, watches your notifications and timelines while you are away, and learns your preferences as you use it. It runs on your own device, and your account keys are never handed to a cloud service. Using it is optional: nothing runs unless you connect an AI.

How to connect it, what it can do and how permissions work are covered in [Connect and use AI](/en/docs/ai/guide); how to grow it is in [Grow your environment with AI](/en/docs/ai/grow). This page sums up what the assistant is and where it is heading.

## What the assistant does

- **Acts when asked**: in the AI column, or from a note's menu. Summaries, translations and drafts, as well as app operations such as adding a column or making a theme
- **Keeps watch**: with HEARTBEAT on, it makes its rounds at the interval you set and reports only when there is something to tell you. Otherwise it stays quiet
- **Remembers**: it has a persona and remembers things about you, and carries them into the next conversation. You can read and edit both in the agent settings

## It does not write on its own

- Before anything that affects the outside, such as posting or reacting, a confirmation always appears
- While running unattended, it does not perform operations that need confirmation. They are left as "confirm, then run" cards and run only after you press them
- What it may do is set in the permission settings. The default is mostly read-only, and chat and HEARTBEAT are configured separately

## It runs in a separate process

The assistant is a separate process from the app, **notemaid**. Fetching timelines, archiving, subscriptions and the deck run inside the app; notemaid holds only the AI (the agent loop and HEARTBEAT). Normally you never notice it. When it is awake, how to keep it running after the app is closed, and where its files live are covered in [Keep the AI resident](/en/docs/ai/resident).

## What comes next

Personal assistants you can hand errands to without opening an app, such as Meta's Muse and OpenAI's dots, have arrived. We are considering whether NoteDeck's AI can move from "a tool you open the deck to read" toward "a companion you can leave your Misskey life to without opening it". What follows is a direction; the shape is not decided.

What will not change:

- **Nothing is handed over**: keys stay in the OS keychain and everything runs locally. We will not build a form that runs in the cloud or on another device
- **It does not write on its own**: operations that need confirmation do not run until you press them
- **No hooks**: we do not build notifications meant to make you use it
- **Misskey only**: we do not pursue general errands such as bookings, payments or phone calls

What we are considering:

- Ways to ask without opening the app, and ways to receive reports
- Letting outside AI assistants that run on your device (CLIs and MCP-capable apps) call NoteDeck as a tool. This extends the existing [MCP](/en/docs/ai/guide) support
- Tools for the AI to read the records archived on your device

The discussion is in [#1445](https://github.com/notedeck-dev/notedeck/issues/1445) (in Japanese).
