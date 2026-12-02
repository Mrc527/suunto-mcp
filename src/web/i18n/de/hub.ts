import type en from "../en/hub.js";

/** Translations (de): hub. Every key of ../en/hub.ts, the same placeholders and markup. */
export default {
  "hub.title": "MCP-Server von Marco Visin",
  "hub.description": "MCP-Server von Marco Visin: Verbinde Claude, ChatGPT und andere KI-Apps mit den Diensten, die du jeden Tag nutzt.",
  "hub.heading": "MCP-Server",
  "hub.intro": "Verbinde Claude, ChatGPT und andere KI-Apps, die MCP unterstützen, mit den Diensten, die du jeden Tag nutzt. Jeder Server ist ein eigenes Projekt mit einer eigenen Adresse.",
  "hub.mcpAddress": "MCP-Serveradresse",
  "hub.open": "Mehr erfahren und verbinden",
  "hub.icloud.about": "MCP for iCloud verbindet deinen KI-Assistenten (Claude, ChatGPT, Gemini, Cursor, VS Code und andere) mit iCloud Mail und Kalender.",
  "hub.padi.about": "Dein PADI-Tauchlogbuch in KI-Apps: Tauchgänge anzeigen, eintragen und ändern und deine Statistik sehen. Ein unabhängiges Projekt, nicht mit PADI verbunden.",
  "hub.telegram.about": "Dein Telegram in KI-Apps: Chats lesen und durchsuchen, Nachrichten und Medien senden, reagieren, bearbeiten und löschen. Ein unabhängiges Projekt, das die offizielle MTProto-API nutzt, nicht von Telegram.",
  "hub.more": "Weitere MCP-Server folgen bald.",
  "hub.home": "Zur Startseite",
} satisfies Record<keyof typeof en, string>;
