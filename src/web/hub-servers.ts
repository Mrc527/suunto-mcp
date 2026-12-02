/**
 * The other MCP servers of this operator that the hub page lists after MCP for Suunto.
 *
 * They are separate projects with their own deployment and address, so the hub only links to
 * them: their address and logo are fixed here, and nothing is fetched from them.
 */

/** The logo of MCP for iCloud (assets/brand/logo.svg in github.com/Mrc527/icloud-mcp). */
export const ICLOUD_LOGO_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\">\n<title>MCP for iCloud</title>\n<defs><linearGradient id=\"bg\" x1=\"96\" y1=\"0\" x2=\"416\" y2=\"512\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#33adff\"/><stop offset=\".5\" stop-color=\"#4f72fb\"/><stop offset=\"1\" stop-color=\"#8250f6\"/></linearGradient><linearGradient id=\"sheen\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"512\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#fff\" stop-opacity=\".12\"/><stop offset=\".55\" stop-color=\"#fff\" stop-opacity=\"0\"/></linearGradient><linearGradient id=\"ink\" x1=\"0\" y1=\"88\" x2=\"0\" y2=\"416\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#fff\"/><stop offset=\"1\" stop-color=\"#eef1ff\"/></linearGradient></defs>\n<path d=\"M328.8 0c64.13 0 96.19 0 120.68 12.48a114.5 114.5 0 0 1 50.04 50.04c12.48 24.49 12.48 56.56 12.48 120.68L512 328.8c0 64.13 0 96.19 -12.48 120.68a114.5 114.5 0 0 1 -50.04 50.04c-24.49 12.48 -56.56 12.48 -120.68 12.48L183.2 512c-64.13 0 -96.19 0 -120.68 -12.48a114.5 114.5 0 0 1 -50.04 -50.04c-12.48 -24.49 -12.48 -56.56 -12.48 -120.68L0 183.2c0 -64.13 0 -96.19 12.48 -120.68a114.5 114.5 0 0 1 50.04 -50.04c24.49 -12.48 56.56 -12.48 120.68 -12.48Z\" fill=\"url(#bg)\"/>\n<path d=\"M328.8 0c64.13 0 96.19 0 120.68 12.48a114.5 114.5 0 0 1 50.04 50.04c12.48 24.49 12.48 56.56 12.48 120.68L512 328.8c0 64.13 0 96.19 -12.48 120.68a114.5 114.5 0 0 1 -50.04 50.04c-24.49 12.48 -56.56 12.48 -120.68 12.48L183.2 512c-64.13 0 -96.19 0 -120.68 -12.48a114.5 114.5 0 0 1 -50.04 -50.04c-12.48 -24.49 -12.48 -56.56 -12.48 -120.68L0 183.2c0 -64.13 0 -96.19 12.48 -120.68a114.5 114.5 0 0 1 50.04 -50.04c24.49 -12.48 56.56 -12.48 120.68 -12.48Z\" fill=\"url(#sheen)\"/>\n<path d=\"M130 256L176 256A80 80 0 0 1 179.89 256.09A48 48 0 0 0 216.17 242.09L257.13 201.13A44 44 0 0 0 270.01 169.27A74 74 0 1 1 342.73 241.99A44 44 0 0 0 310.87 254.87L269.91 295.83A48 48 0 0 0 255.91 332.11A80 80 0 0 1 256 336L256 382A34 34 0 0 1 222 416L130 416A34 34 0 0 1 96 382L96 290A34 34 0 0 1 130 256Z\" fill=\"url(#ink)\"/>\n</svg>";

export const PADI_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<title>MCP for PADI</title>
<defs><linearGradient id="pdm-sea" x1="80" y1="0" x2="432" y2="512" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#22c1e8"/><stop offset=".55" stop-color="#0f7fc9"/><stop offset="1" stop-color="#0a3f8c"/></linearGradient><linearGradient id="pdm-sheen" x1="0" y1="0" x2="0" y2="512" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity=".14"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/></linearGradient><linearGradient id="pdm-page" x1="0" y1="150" x2="0" y2="420" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#e8f4fc"/></linearGradient></defs>
<path d="M328.8 0c64.13 0 96.19 0 120.68 12.48a114.5 114.5 0 0 1 50.04 50.04c12.48 24.49 12.48 56.56 12.48 120.68L512 328.8c0 64.13 0 96.19 -12.48 120.68a114.5 114.5 0 0 1 -50.04 50.04c-24.49 12.48 -56.56 12.48 -120.68 12.48L183.2 512c-64.13 0 -96.19 0 -120.68 -12.48a114.5 114.5 0 0 1 -50.04 -50.04c-12.48 -24.49 -12.48 -56.56 -12.48 -120.68L0 183.2c0 -64.13 0 -96.19 12.48 -120.68a114.5 114.5 0 0 1 50.04 -50.04c24.49 -12.48 56.56 -12.48 120.68 -12.48Z" fill="url(#pdm-sea)"/>
<path d="M328.8 0c64.13 0 96.19 0 120.68 12.48a114.5 114.5 0 0 1 50.04 50.04c12.48 24.49 12.48 56.56 12.48 120.68L512 328.8c0 64.13 0 96.19 -12.48 120.68a114.5 114.5 0 0 1 -50.04 50.04c-24.49 12.48 -56.56 12.48 -120.68 12.48L183.2 512c-64.13 0 -96.19 0 -120.68 -12.48a114.5 114.5 0 0 1 -50.04 -50.04c-12.48 -24.49 -12.48 -56.56 -12.48 -120.68L0 183.2c0 -64.13 0 -96.19 12.48 -120.68a114.5 114.5 0 0 1 50.04 -50.04c24.49 -12.48 56.56 -12.48 120.68 -12.48Z" fill="url(#pdm-sheen)"/>
<path d="M250 214C212 188 162 180 100 186A12 12 0 0 0 89 198V390A12 12 0 0 0 102 402C162 397 210 405 250 430Z" fill="url(#pdm-page)"/>
<path d="M262 214C300 188 350 180 412 186A12 12 0 0 1 423 198V390A12 12 0 0 1 410 402C350 397 302 405 262 430Z" fill="url(#pdm-page)"/>
<path d="M126 240C160 236 196 240 226 252M126 274C160 270 196 274 226 286" fill="none" stroke="#9fd2f0" stroke-width="12" stroke-linecap="round"/>
<path d="M116 344C139 316 162 316 186 344S233 372 256 344S303 316 326 344S373 372 396 344" fill="none" stroke="#0f7fc9" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="350" cy="138" r="20" fill="none" stroke="#fff" stroke-width="11"/>
<circle cx="386" cy="92" r="13" fill="none" stroke="#fff" stroke-width="9"/>
<circle cx="410" cy="58" r="7" fill="#fff"/>
</svg>
`;

export const TELEGRAM_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <title>MCP for Telegram</title>
  <defs>
    <linearGradient id="tg-sea" x1="80" y1="0" x2="432" y2="512" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#2ba6f0"/>
      <stop offset=".55" stop-color="#1080cf"/>
      <stop offset="1" stop-color="#0a53a8"/>
    </linearGradient>
  </defs>
  <path d="M328.8 0c64.13 0 96.19 0 120.68 12.48a114.5 114.5 0 0 1 50.04 50.04c12.48 24.49 12.48 56.56 12.48 120.68L512 328.8c0 64.13 0 96.19 -12.48 120.68a114.5 114.5 0 0 1 -50.04 50.04c-24.49 12.48 -56.56 12.48 -120.68 12.48L183.2 512c-64.13 0 -96.19 0 -120.68 -12.48a114.5 114.5 0 0 1 -50.04 -50.04c-12.48 -24.49 -12.48 -56.56 -12.48 -120.68L0 183.2c0 -64.13 0 -96.19 12.48 -120.68a114.5 114.5 0 0 1 50.04 -50.04c24.49 -12.48 56.56 -12.48 120.68 -12.48Z" fill="url(#tg-sea)"/>
  <path d="M146 116H366C399.2 116 426 142.8 426 176V276C426 309.2 399.2 336 366 336H256L176 404V336H146C112.8 336 86 309.2 86 276V176C86 142.8 112.8 116 146 116Z" fill="#fff"/>
  <circle cx="186" cy="226" r="24" fill="#0d6cc0"/>
  <circle cx="256" cy="226" r="24" fill="#0d6cc0"/>
  <circle cx="326" cy="226" r="24" fill="#0d6cc0"/>
</svg>
`;

/**
 * Proof for the MCP Registry (registry.modelcontextprotocol.io) that the operator controls
 * mcp.visin.ch: the registry reads it at https://<hub>/.well-known/mcp-registry-auth before it lets
 * the operator publish servers under the namespace ch.visin.mcp/* (for example ch.visin.mcp/suunto).
 * It is the PUBLIC half of an Ed25519 key; the private half is a GitHub secret of the servers'
 * repositories (MCP_REGISTRY_PRIVATE_KEY), used only by their "MCP Registry" workflows.
 */
export const MCP_REGISTRY_AUTH = "v=MCPv1; k=ed25519; p=xh/NhUr6HgIkr2CkTNNv3aUE9S0pA38P1IoKo3GLEV0=";

export interface HubServer {
  /** Short id: the logo is served at /<id>.svg and the copy box is mcp-<id>. */
  id: string;
  /** Product name (not translated). */
  name: string;
  /** Translated one-line description. */
  aboutKey: "hub.icloud.about" | "hub.padi.about" | "hub.telegram.about";
  publicUrl: URL;
  mcpUrl: URL;
  logoSvg: string;
}

export const OTHER_SERVERS: readonly HubServer[] = [
  {
    id: "icloud",
    name: "MCP for iCloud",
    aboutKey: "hub.icloud.about",
    publicUrl: new URL("https://icloud.mcp.visin.ch/"),
    mcpUrl: new URL("https://icloud.mcp.visin.ch/mcp"),
    logoSvg: ICLOUD_LOGO_SVG,
  },
  {
    id: "padi",
    name: "MCP for PADI",
    aboutKey: "hub.padi.about",
    publicUrl: new URL("https://padi.mcp.visin.ch/"),
    mcpUrl: new URL("https://padi.mcp.visin.ch/mcp"),
    logoSvg: PADI_LOGO_SVG,
  },
  {
    id: "telegram",
    name: "MCP for Telegram",
    aboutKey: "hub.telegram.about",
    publicUrl: new URL("https://telegram.mcp.visin.ch/"),
    mcpUrl: new URL("https://telegram.mcp.visin.ch/mcp"),
    logoSvg: TELEGRAM_LOGO_SVG,
  },
];
