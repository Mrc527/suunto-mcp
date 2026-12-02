import type en from "../en/hub.js";

/** Translations (fr): hub. Every key of ../en/hub.ts, the same placeholders and markup. */
export default {
  "hub.title": "Serveurs MCP de Marco Visin",
  "hub.description": "Serveurs MCP de Marco Visin : connectez Claude, ChatGPT et d'autres apps d'IA aux services que vous utilisez tous les jours.",
  "hub.heading": "Serveurs MCP",
  "hub.intro": "Connectez Claude, ChatGPT et d'autres apps d'IA compatibles avec MCP aux services que vous utilisez tous les jours. Chaque serveur est un projet distinct, avec sa propre adresse.",
  "hub.mcpAddress": "Adresse du serveur MCP",
  "hub.open": "En savoir plus et le connecter",
  "hub.icloud.about": "MCP for iCloud connecte votre assistant IA (Claude, ChatGPT, Gemini, Cursor, VS Code et d'autres) à Mail iCloud et Calendrier.",
  "hub.padi.about": "Votre carnet de plongée PADI dans les apps d'IA : consultez, enregistrez et modifiez vos plongées et voyez vos statistiques. Un projet indépendant, sans lien avec PADI.",
  "hub.telegram.about": "Votre Telegram dans les apps d'IA : lisez et recherchez vos discussions, envoyez messages et médias, réagissez, modifiez et supprimez. Un projet indépendant qui utilise l'API officielle MTProto, non réalisé par Telegram.",
  "hub.more": "D'autres serveurs MCP arrivent bientôt.",
  "hub.home": "Aller à la page d'accueil",
} satisfies Record<keyof typeof en, string>;
