/**
 * The privacy policy (/privacy) and the terms of use (/terms), open to everyone.
 *
 * The texts (i18n/en/legal.ts) describe what the code does. The figures that the administrator
 * can change (how long sessions and tokens last) are read from the server settings, and the
 * cookie names from the cookies this server really sets.
 */

import express, { type Router } from "express";
import { page, type WebContext } from "./context.js";
import { html, type SafeHtml } from "./html.js";
import { HTML_LANG, locale, t, th, tn, type MessageKey } from "./i18n/index.js";
import { CONTACT_EMAIL, LEGAL_UPDATED, OPERATOR_NAME } from "./operator.js";
import { LANGUAGE_COOKIE_DAYS, locals, PRE_CSRF_HOURS } from "./session.js";
import { GRACE_DAYS, NOTICE_DAYS, REMINDER_DAYS } from "./unused-accounts.js";

/** Suunto's website (the terms of use point to it). */
const SUUNTO_URL = "https://www.suunto.com";

interface Section {
  id: string;
  title: MessageKey;
  body: SafeHtml;
}

type Params = Record<string, string | number | SafeHtml>;

/** The date of the last change, written out in the page's language (8 November 2026, ...). */
export function legalDate(iso = LEGAL_UPDATED): string {
  return new Intl.DateTimeFormat(HTML_LANG[locale()], { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
}

export function legalRoutes(ctx: WebContext): Router {
  const r = express.Router();

  /** Values every legal text may use. */
  const common = (): Params => ({
    app: t("common.appName"),
    operator: OPERATOR_NAME,
    site: ctx.publicUrl.host,
    email: html`<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>`,
    url: SUUNTO_URL,
  });

  const render = (req: express.Request, res: express.Response, title: MessageKey, intro: MessageKey, sections: Section[], end: SafeHtml) => {
    const params = common();
    page(
      req,
      res,
      { title: t(title), track: title === "legal.privacy.title" ? "/privacy" : "/terms" },
      html`<article class="legal">
        <div class="page-title">
          <h1>${t(title)}</h1>
          <p>${t("legal.updated", { date: legalDate() })}</p>
        </div>
        <div class="card">
          <p>${th(intro, params)}</p>
        </div>
        <nav class="card legal-toc" aria-labelledby="legal-toc-title">
          <h2 id="legal-toc-title">${t("legal.onThisPage")}</h2>
          <ol>${sections.map((s) => html`<li><a href="#${s.id}">${t(s.title)}</a></li>`)}</ol>
        </nav>
        ${sections.map(
          (s) => html`<section class="card" id="${s.id}" aria-labelledby="${s.id}-title">
            <h2 id="${s.id}-title">${t(s.title)}</h2>
            ${s.body}
          </section>`,
        )}
        <p class="fine legal-end">${end}</p>
        <p class="fine legal-end">${t("legal.englishPrevails")}</p>
      </article>`,
    );
  };

  r.get("/privacy", (req, res) => {
    const params = common();
    const p = (key: MessageKey, extra: Params = {}) => html`<p>${th(key, { ...params, ...extra })}</p>`;
    const ul = (...items: (MessageKey | [MessageKey, Params])[]) =>
      html`<ul>${items.map((item) => (Array.isArray(item) ? html`<li>${th(item[0], { ...params, ...item[1] })}</li>` : html`<li>${th(item, params)}</li>`))}</ul>`;
    const settings = ctx.store.getSettings();
    const cookie = (name: string) => html`<code>${name}</code>`;
    // With web analytics on, the texts that say there is none give way to ones that describe it.
    const matomo = locals(res).analytics?.matomo;
    const mcp = matomo?.trackMcp === true;
    const sendsIp = mcp && matomo?.token !== undefined;
    const uid = matomo?.userId === true;
    const basis: MessageKey = mcp
      ? uid ? "legal.privacy.bases.analyticsMcpUserId" : "legal.privacy.bases.analyticsMcp"
      : uid ? "legal.privacy.bases.analyticsUserId" : "legal.privacy.bases.analytics";

    const sections: Section[] = [
      { id: "controller", title: "legal.privacy.controller.title", body: html`${p("legal.privacy.controller.text")}${p("legal.privacy.controller.contact")}` },
      {
        id: "data",
        title: "legal.privacy.data.title",
        body: html`${p(matomo ? "legal.privacy.data.leadAnalytics" : "legal.privacy.data.lead")}${ul(
          "legal.privacy.data.account",
          "legal.privacy.data.request",
          "legal.privacy.data.throwaway",
          "legal.privacy.data.invite",
          "legal.privacy.data.suunto",
          "legal.privacy.data.apps",
          "legal.privacy.data.activity",
          "legal.privacy.data.sessions",
          "legal.privacy.data.resets",
          sendsIp ? "legal.privacy.data.ipMcp" : "legal.privacy.data.ip",
          "legal.privacy.data.log",
        )}`,
      },
      { id: "content", title: "legal.privacy.content.title", body: html`${p("legal.privacy.content.text")}${p("legal.privacy.content.sent")}${ctx.events ? p("legal.privacy.content.events") : ""}` },
      {
        id: "legal-bases",
        title: "legal.privacy.bases.title",
        body: html`${p("legal.privacy.bases.lead")}${ul("legal.privacy.bases.contract", "legal.privacy.bases.health", "legal.privacy.bases.interest", ...(matomo ? [basis] : []), "legal.privacy.bases.law")}`,
      },
      {
        id: "retention",
        title: "legal.privacy.retention.title",
        body: ul(
          "legal.privacy.retention.account",
          ["legal.privacy.retention.unused", { reminder: REMINDER_DAYS, notice: NOTICE_DAYS, grace: GRACE_DAYS }],
          "legal.privacy.retention.suunto",
          "legal.privacy.retention.request",
          ["legal.privacy.retention.sessions", { lifetime: tn("legal.duration.days", settings.sessionTtlDays) }],
          "legal.privacy.retention.resets",
          [
            "legal.privacy.retention.tokens",
            { access: tn("legal.duration.minutes", settings.accessTokenTtlMinutes), refresh: tn("legal.duration.days", settings.refreshTokenTtlDays) },
          ],
          "legal.privacy.retention.clients",
          "legal.privacy.retention.activity",
          "legal.privacy.retention.invites",
          "legal.privacy.retention.log",
          "legal.privacy.retention.backups",
        ),
      },
      {
        id: "recipients",
        title: "legal.privacy.recipients.title",
        body: html`${p("legal.privacy.recipients.lead")}${ul(
          "legal.privacy.recipients.suunto",
          "legal.privacy.recipients.apps",
          "legal.privacy.recipients.hosting",
          "legal.privacy.recipients.admin",
          ...(matomo ? [["legal.privacy.recipients.matomo", { host: new URL(matomo.url).host }] as [MessageKey, Params]] : []),
          "legal.privacy.recipients.authorities",
        )}${p(matomo ? "legal.privacy.recipients.analytics" : "legal.privacy.recipients.noTracking")}`,
      },
      { id: "transfers", title: "legal.privacy.transfers.title", body: p("legal.privacy.transfers.text") },
      {
        id: "security",
        title: "legal.privacy.security.title",
        body: html`${ul(
          "legal.privacy.security.encryption",
          "legal.privacy.security.transport",
          "legal.privacy.security.web",
          "legal.privacy.security.server",
        )}${p("legal.privacy.security.token")}${p("legal.privacy.security.report")}`,
      },
      {
        id: "rights",
        title: "legal.privacy.rights.title",
        body: html`${p("legal.privacy.rights.lead")}${ul("legal.privacy.rights.suunto", "legal.privacy.rights.apps", "legal.privacy.rights.delete")}${p(
          "legal.privacy.rights.email",
        )}${p("legal.privacy.rights.complaint")}`,
      },
      {
        id: "cookies",
        title: "legal.privacy.cookies.title",
        body: html`${p(matomo ? "legal.privacy.cookies.leadAnalytics" : "legal.privacy.cookies.lead")}${ul(
          ["legal.privacy.cookies.session", { name: cookie(ctx.cookies.session), lifetime: tn("legal.duration.days", settings.sessionTtlDays) }],
          ["legal.privacy.cookies.pre", { name: cookie(ctx.cookies.pre), lifetime: tn("legal.duration.hours", PRE_CSRF_HOURS) }],
          ["legal.privacy.cookies.lang", { name: cookie(ctx.cookies.lang), lifetime: tn("legal.duration.days", LANGUAGE_COOKIE_DAYS) }],
        )}`,
      },
      ...(matomo
        ? [
            {
              id: "analytics",
              title: "legal.privacy.analytics.title" as const,
              body: html`${p(mcp ? "legal.privacy.analytics.textMcp" : "legal.privacy.analytics.text", { host: new URL(matomo.url).host })}${uid ? p("legal.privacy.analytics.userId") : ""}${p("legal.privacy.analytics.cookies")}${mcp ? html`${p(uid ? "legal.privacy.analytics.mcpUserId" : "legal.privacy.analytics.mcp")}${p(sendsIp ? "legal.privacy.analytics.mcpIp" : "legal.privacy.analytics.mcpNoIp")}` : ""}`,
            },
          ]
        : []),
      { id: "children", title: "legal.privacy.children.title", body: p("legal.privacy.children.text") },
      { id: "changes", title: "legal.privacy.changes.title", body: p("legal.privacy.changes.text") },
    ];
    render(req, res, "legal.privacy.title", matomo ? "legal.privacy.introAnalytics" : "legal.privacy.intro", sections, th("legal.seeTerms"));
  });

  r.get("/terms", (req, res) => {
    const params = common();
    const p = (key: MessageKey) => html`<p>${th(key, params)}</p>`;
    const ul = (...items: MessageKey[]) => html`<ul>${items.map((key) => html`<li>${th(key, params)}</li>`)}</ul>`;

    const sections: Section[] = [
      { id: "service", title: "legal.terms.service.title", body: p("legal.terms.service.text") },
      { id: "affiliation", title: "legal.terms.affiliation.title", body: p("legal.terms.affiliation.text") },
      { id: "account", title: "legal.terms.account.title", body: ul("legal.terms.account.age", "legal.terms.account.secret", "legal.terms.account.approval") },
      { id: "suunto", title: "legal.terms.suunto.title", body: p("legal.terms.suunto.text") },
      { id: "health", title: "legal.terms.health.title", body: p("legal.terms.health.text") },
      { id: "safety", title: "legal.terms.safety.title", body: p("legal.terms.safety.text") },
      { id: "ai-apps", title: "legal.terms.ai.title", body: html`${p("legal.terms.ai.access")}${p("legal.terms.ai.responsible")}` },
      {
        id: "use",
        title: "legal.terms.use.title",
        body: html`${p("legal.terms.use.lead")}${ul("legal.terms.use.content", "legal.terms.use.law", "legal.terms.use.others", "legal.terms.use.harm")}${p("legal.terms.use.report")}`,
      },
      { id: "availability", title: "legal.terms.availability.title", body: p("legal.terms.availability.text") },
      { id: "administrator", title: "legal.terms.admin.title", body: p("legal.terms.admin.text") },
      { id: "ending", title: "legal.terms.end.title", body: html`${p("legal.terms.end.text")}${p("legal.terms.end.unused")}` },
      { id: "liability", title: "legal.terms.liability.title", body: p("legal.terms.liability.text") },
      { id: "privacy", title: "legal.terms.privacy.title", body: p("legal.terms.privacy.text") },
      { id: "changes", title: "legal.terms.changes.title", body: p("legal.terms.changes.text") },
      { id: "law", title: "legal.terms.law.title", body: p("legal.terms.law.text") },
      { id: "contact", title: "legal.terms.contact.title", body: p("legal.terms.contact.text") },
    ];
    render(req, res, "legal.terms.title", "legal.terms.intro", sections, th("legal.seePrivacy"));
  });

  return r;
}
