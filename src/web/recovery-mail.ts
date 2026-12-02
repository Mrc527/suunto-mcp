/**
 * The password-recovery e-mail (sent by request-notices.ts): a plain-text part and an HTML part
 * with a button, in the person's language, with the logo as an image inside the e-mail (cid:).
 * Nothing a stranger typed is in it: only the site's address and the reset link.
 */

import { ICON_PNG } from "./brand-assets.js";
import { escapeHtml } from "../util/text.js";
import { HTML_LANG, t, type Locale } from "./i18n/index.js";
import { LOGO_CID } from "./welcome-mail.js";

export interface RecoveryMail {
  subject: string;
  text: string;
  html: string;
  /** Images the HTML shows (cid:), attached inline. */
  inline: { cid: string; filename: string; contentType: string; content: Buffer }[];
}

/** Single quotes only: it goes into style="..." attributes. */
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif";
const ACCENT = "#0071e3";

export function recoveryMail(lang: Locale, resetUrl: string, publicUrl: URL): RecoveryMail {
  const app = t("common.appName", undefined, lang);
  const subject = t("admin.recoveryMail.subject", { app }, lang);
  const texts = {
    hello: t("admin.recoveryMail.hello", undefined, lang),
    asked: t("admin.recoveryMail.asked", { app }, lang),
    expiry: t("admin.recoveryMail.expiry", undefined, lang),
    ignore: t("admin.recoveryMail.ignore", undefined, lang),
    button: t("admin.recoveryMail.button", undefined, lang),
  };

  const text = [
    texts.hello,
    "",
    texts.asked,
    resetUrl,
    "",
    texts.expiry,
    "",
    texts.ignore,
    "",
    "-- ",
    app,
    publicUrl.href,
  ].join("\n");

  const p = (inner: string, extra = "") =>
    `<p class="text" style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:1.55;color:#1d1d1f;${extra}">${inner}</p>`;

  const html = `<!doctype html>
<html lang="${HTML_LANG[lang]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<style>
  @media (prefers-color-scheme: dark) {
    .bg { background:#000000 !important; }
    .card { background:#1c1c1e !important; }
    .text, .brand { color:#f5f5f7 !important; }
    .link { color:#2997ff !important; }
    .footer, .footer a { color:#8e8e93 !important; }
  }
  @media (max-width: 600px) {
    .pad { padding:28px 22px !important; }
    h1.text { font-size:23px !important; }
  }
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:#f5f5f7;font-family:${FONT};-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(texts.asked)} ${escapeHtml(resetUrl)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" style="background:#f5f5f7;font-family:${FONT};">
    <tr>
      <td align="center" style="padding:32px 12px 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
          <tr>
            <td style="padding:0 6px 18px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
                <td style="padding-right:12px;"><img src="cid:${LOGO_CID}" width="40" height="40" alt="" style="display:block;border:0;border-radius:10px;"></td>
                <td class="brand" style="font-family:${FONT};font-size:17px;font-weight:600;color:#1d1d1f;">${escapeHtml(app)}</td>
              </tr></table>
            </td>
          </tr>
          <tr>
            <td class="card pad" style="background:#ffffff;border-radius:20px;padding:40px 44px;">
              <h1 class="text" style="margin:0 0 20px;font-family:${FONT};font-size:26px;line-height:1.25;font-weight:700;letter-spacing:-0.01em;color:#1d1d1f;">${escapeHtml(subject)}</h1>
              ${p(escapeHtml(texts.hello))}
              ${p(escapeHtml(texts.asked), "margin-bottom:24px;")}
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px;">
                <tr>
                  <td align="center" style="border-radius:999px;background:${ACCENT};">
                    <a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:13px 30px;font-family:${FONT};font-size:16px;font-weight:600;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:999px;">${escapeHtml(texts.button)}</a>
                  </td>
                </tr>
              </table>
              ${p(escapeHtml(texts.expiry))}
              ${p(escapeHtml(texts.ignore), "margin:0;")}
            </td>
          </tr>
          <tr>
            <td class="footer" align="center" style="padding:22px 6px 0;font-family:${FONT};font-size:12px;line-height:1.5;color:#86868b;">
              ${escapeHtml(app)} &middot; <a href="${escapeHtml(publicUrl.href)}" style="color:#86868b;text-decoration:underline;">${escapeHtml(publicUrl.host)}</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return {
    subject,
    text,
    html,
    inline: [{ cid: LOGO_CID, filename: "logo.png", contentType: "image/png", content: ICON_PNG[180]! }],
  };
}
