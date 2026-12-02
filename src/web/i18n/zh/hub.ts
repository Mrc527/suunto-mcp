import type en from "../en/hub.js";

/** Translations (zh): hub. Every key of ../en/hub.ts, the same placeholders and markup. */
export default {
  "hub.title": "Marco Visin 的 MCP 服务器",
  "hub.description": "Marco Visin 的 MCP 服务器：将 Claude、ChatGPT 和其他 AI 应用连接到你每天使用的服务。",
  "hub.heading": "MCP 服务器",
  "hub.intro": "将 Claude、ChatGPT 和其他支持 MCP 的 AI 应用连接到你每天使用的服务。每个服务器都是一个独立的项目，拥有自己的地址。",
  "hub.mcpAddress": "MCP 服务器地址",
  "hub.open": "了解详情并连接",
  "hub.icloud.about": "MCP for iCloud 可将你的 AI 助手（Claude、ChatGPT、Gemini、Cursor、VS Code 等）连接到你的 iCloud 邮件和日历。",
  "hub.padi.about": "在 AI 应用中使用你的 PADI 潜水日志：查看、记录和修改潜水，并查看你的统计数据。这是一个独立项目，与 PADI 无关联。",
  "hub.telegram.about": "在 AI 应用中使用你的 Telegram：阅读和搜索聊天，发送消息和媒体，添加表情回应，编辑和删除。这是一个使用官方 MTProto API 的独立项目，并非 Telegram 出品。",
  "hub.more": "更多 MCP 服务器即将推出。",
  "hub.home": "前往首页",
} satisfies Record<keyof typeof en, string>;
