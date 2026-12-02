/** English texts: common (layout, menus, messages shown after a redirect, error pages). Keys start with "common.". */
export default {
  // The product name: the same in every language (do not translate it). Page titles are shown as
  // "<title> · MCP for Suunto".
  "common.appName": "MCP for Suunto",

  // Top bar
  "common.nav.main": "Main",
  "common.nav.account": "Suunto account",
  "common.nav.accountShort": "Suunto",
  "common.nav.connections": "Connected apps",
  "common.nav.connectionsShort": "Apps",
  "common.nav.security": "Security",
  "common.nav.admin": "Admin",
  "common.nav.requestsWaiting": "Access requests waiting",
  "common.nav.signedInAs": "Signed in as {email}",
  "common.nav.signOut": "Sign out",
  "common.nav.signIn": "Sign in",

  // Footer
  "common.footer.author": "Author: <a href=\"https://marco.visin.ch\" target=\"_blank\" rel=\"noopener noreferrer\">Marco Visin</a>",
  "common.footer.servers": "MCP servers: <a href=\"https://mcp.visin.ch\" target=\"_blank\" rel=\"noopener noreferrer\">mcp.visin.ch</a>",
  "common.footer.about": "MCP for Suunto connects your AI assistant (Claude, ChatGPT, Gemini, Cursor, VS Code and others) to your Suunto workouts, sleep, recovery and routes.",
  "common.footer.disclaimer": "MCP for Suunto is an independent open-source project. It uses the official Suunto Cloud API, but it is not made by, affiliated with, or endorsed by Suunto. Suunto is a registered trademark of Suunto Oy.",
  "common.footer.language": "Language",
  // The links at the bottom of every page (the menu's label is read by screen readers)
  "common.footer.legal": "Legal and contact",
  "common.footer.privacy": "Privacy",
  "common.footer.terms": "Terms",
  "common.footer.contact": "Contact",

  // Dates
  "common.never": "never",

  // Messages shown after a redirect
  "common.flash.saved": "Saved.",
  "common.flash.removed": "Your Suunto connection was removed.",
  "common.flash.revoked": "Access revoked.",
  "common.flash.password": "Password changed.",
  "common.flash.sessions": "Signed out of all other browsers.",
  "common.flash.settings": "Server settings saved.",
  "common.flash.user": "User updated.",
  "common.flash.rejected": "Request rejected and deleted.",
  "common.flash.deleted": "Deleted.",
  "common.flash.passwordreset": "Password updated. Please sign in.",
  "common.flash.welcome": "Welcome! Connect your Suunto account below, then connect your AI app.",
  "common.flash.denied": "Access was denied.",
  "common.flash.csrf": "Your form expired. Please try again.",
  "common.flash.lastadmin": "You cannot remove the last administrator.",

  // Errors
  "common.error.tooManyAttempts": "Too many attempts. Wait a few minutes and try again.",
  "common.error.forbidden": "You do not have access to this page.",
  "common.error.notFoundTitle": "Page not found",
  "common.error.notFoundText": "This address does not exist on this server.",
  "common.error.goHome": "Go to the start page",
  "common.error.title": "Error",
  "common.error.somethingWrong": "Something went wrong",
  "common.error.tryAgain": "Please try again in a moment.",
  "common.error.badRequestTitle": "This request could not be read",
  "common.error.tooLarge": "What you sent is too large. Go back, shorten it and try again.",
  "common.error.badRequest": "Your browser sent something this server cannot read. Go back, reload the page and try again.",

  // Buttons used on several pages
  "common.copy": "Copy",

  // Texts for the page script (keys "common.js.*" are sent to the browser)
  "common.js.copied": "Copied",
  "common.js.live": "Live",
  "common.js.paused": "Paused",
  "common.js.reconnecting": "Reconnecting",
  "common.js.signedOut": "Signed out, reload the page",
  "common.js.ok": "ok",
  "common.js.error": "error",
};
