/**
 * Password recovery for people who forgot the password of their account: a request for a link
 * (POST /forgot-password, by e-mail address) and the link's page (GET/POST /reset-password).
 *
 * The answer to a request never depends on whether the address has an account, so it tells no
 * stranger which addresses are registered. The e-mail carries a single-use link, valid for an
 * hour; using it signs the account out everywhere and revokes its app connections.
 */

import express, { type Router } from "express";
import { rateLimit } from "express-rate-limit";
import { page, str, type WebContext } from "./context.js";
import { hashPassword } from "./crypto.js";
import { html } from "./html.js";
import { brandMark, glyph } from "./icons.js";
import { isEmail } from "./email.js";
import { t, tn } from "./i18n/index.js";
import { MIN_PASSWORD, passwordProblem } from "./routes-auth.js";
import { csrfOk, formBody, ipKey, locals, preCsrf } from "./session.js";

/** How long a reset link stays valid (one hour; the e-mail says so). */
export const RESET_TTL_MS = 60 * 60_000;

/** A reset link's token, as it comes from a form or a URL. */
const isToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v);

export function recoveryRoutes(ctx: WebContext, opts: { ttlMs?: number } = {}): Router {
  const r = express.Router();
  const ttlMs = opts.ttlMs ?? RESET_TTL_MS;
  const form = formBody();
  // The same per-IP limit as the sign-in form.
  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: () => t("auth.error.tooManyAttempts"),
  });
  // Reset requests per e-mail address, per hour: the link is valid for an hour, so a few are
  // enough; this is what keeps a flooded mailbox quiet.
  const perEmail = rateLimit({
    windowMs: 60 * 60_000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const email = str(req.body?.email, 320).trim().toLowerCase();
      return isEmail(email) ? `email:${email}` : ipKey(req);
    },
    message: () => t("auth.error.tooManyAttempts"),
  });

  const forgotPage = (req: express.Request, res: express.Response, error?: string, email = "", status = 200) => {
    // A signed-in visitor (helping someone else, or between sign-ins) validates against the session.
    const csrf = locals(res).session?.csrf ?? preCsrf(res, ctx.cookies);
    page(
      req,
      res,
      { title: t("auth.forgot.title"), hideSignIn: true, track: "/forgot-password", ...(error ? { flash: { kind: "error", text: error } } : {}) },
      html`<div class="sheet">
        <div class="sheet-head">
          ${brandMark("lg")}
          <h1>${t("auth.forgot.title")}</h1>
          <p>${t("auth.forgot.intro")}</p>
        </div>
        <div class="card">
        <form method="post" action="/forgot-password">
          <input type="hidden" name="_csrf" value="${csrf}">
          <label for="email">${t("auth.field.email")}</label>
          <input id="email" name="email" type="email" autocomplete="username" required value="${email}">
          <div class="stack"><button type="submit" class="block">${t("auth.forgot.button")}</button></div>
        </form>
        </div>
        ${ctx.notices.recoveryAvailable ? "" : html`<p class="muted">${t("auth.forgot.noChannel")}</p>`}
      </div>`,
      status,
    );
  };

  /** The answer after a request: the same words whether or not the address has an account. */
  const sentPage = (req: express.Request, res: express.Response, email: string) =>
    page(
      req,
      res,
      { title: t("auth.forgotSent.title"), hideSignIn: true },
      html`<div class="sheet">
        <div class="sheet-head">
          <span class="mark mark-lg">${glyph("check")}</span>
          <h1>${t("auth.forgotSent.title")}</h1>
          <p>${t("auth.forgotSent.sent", { email })}</p>
        </div>
        <div class="card">
          <p>${ctx.notices.recoveryAvailable ? t("auth.forgotSent.expires") : t("auth.forgot.noChannel")}</p>
          ${ctx.notices.recoveryAvailable ? html`<p class="fine">${t("auth.forgotSent.spam")}</p>` : ""}
          <div class="stack"><a class="button secondary block" href="/login">${t("auth.requestSent.goToSignIn")}</a></div>
        </div>
      </div>`,
    );

  const resetPage = (req: express.Request, res: express.Response, token: string, error?: string, status = 200) => {
    // A signed-in visitor (their own link: the security page needs the old password, so the
    // link is their way) validates against the session.
    const csrf = locals(res).session?.csrf ?? preCsrf(res, ctx.cookies);
    page(
      req,
      res,
      { title: t("auth.reset.title"), hideSignIn: true, ...(error ? { flash: { kind: "error", text: error } } : {}) },
      html`<div class="sheet">
        <div class="sheet-head">
          ${brandMark("lg")}
          <h1>${t("auth.reset.title")}</h1>
          <p>${t("auth.reset.intro")}</p>
        </div>
        <div class="card">
        <form method="post" action="/reset-password">
          <input type="hidden" name="_csrf" value="${csrf}">
          <input type="hidden" name="token" value="${token}">
          <label for="password">${t("auth.reset.newPassword")}<span class="hint">${tn("auth.signUp.passwordHint", MIN_PASSWORD)}</span></label>
          <input id="password" name="password" type="password" autocomplete="new-password" required minlength="${MIN_PASSWORD}">
          <label for="password2">${t("auth.reset.repeatPassword")}</label>
          <input id="password2" name="password2" type="password" autocomplete="new-password" required>
          <div class="stack"><button type="submit" class="block">${t("auth.reset.button")}</button></div>
        </form>
        </div>
      </div>`,
      status,
    );
  };

  const resetInvalid = (req: express.Request, res: express.Response) =>
    page(
      req,
      res,
      { title: t("auth.reset.invalidTitle"), hideSignIn: true },
      html`<div class="sheet">
        <div class="sheet-head">
          ${brandMark("lg")}
          <h1>${t("auth.reset.invalidTitle")}</h1>
          <p>${t("auth.reset.invalidText")}</p>
        </div>
        <div class="card">
          <div class="stack"><a class="button block" href="/forgot-password">${t("auth.reset.invalidButton")}</a></div>
        </div>
      </div>`,
      400,
    );

  // The per-address limit counts only requests that already proved their CSRF token, so a failed
  // form (or a cross-site attempt) cannot spend an address's recovery quota for the hour.
  const csrfGate = (req: express.Request, res: express.Response, next: express.NextFunction) =>
    csrfOk(req, res, ctx.cookies) ? perEmail(req, res, next) : next();

  r.get("/forgot-password", (req, res) => forgotPage(req, res));

  r.post("/forgot-password", limiter, form, csrfGate, (req, res) => {
    if (!csrfOk(req, res, ctx.cookies)) return forgotPage(req, res, t("auth.error.formExpired"), str(req.body.email, 320), 400);
    const email = str(req.body.email, 320).trim().toLowerCase();
    if (!isEmail(email)) return forgotPage(req, res, t("auth.error.invalidEmail"), email, 400);
    // Without an e-mail channel no link can reach anyone: say so (it is the same for every
    // address, so it tells no stranger which addresses are registered) and do not create a token.
    if (!ctx.notices.recoveryAvailable) return sentPage(req, res, email);
    const user = ctx.store.getUserByEmail(email);
    // Demo accounts are shared sample accounts: nobody owns their mailbox. Disabled accounts
    // (a pending request is disabled too) cannot sign in, so a link would only confuse their
    // mailbox owner. The administrator can still send one, knowing the state.
    if (user && !user.demo && !user.disabled) {
      // After the answer: the token write (a disk flush) and the e-mail must not stretch it, or
      // the time it takes would show which addresses have an account. The answer is the same
      // whatever happens.
      ctx.log("Password recovery requested");
      setImmediate(() => {
        try {
          const token = ctx.store.createPasswordReset(user.id, ttlMs);
          const resetUrl = `${new URL("reset-password", ctx.publicUrl).href}?token=${token}`;
          void ctx.notices.recovery(user, resetUrl).catch(() => ctx.log("Password-recovery e-mail failed (uncaught)"));
        } catch {
          ctx.log("Password recovery could not be started");
        }
      });
    }
    return sentPage(req, res, email);
  });

  /**
   * A link belongs to one account: a signed-in visitor who opens another account's link gets the
   * invalid page, so a stolen link cannot be spent while signed in as someone else.
   */
  const foreign = (token: string, res: express.Response): boolean => {
    const s = locals(res).session;
    return !!s && s.user.id !== ctx.store.passwordResetOwner(token);
  };

  r.get("/reset-password", (req, res) => {
    const token = isToken(req.query.token) ? req.query.token : "";
    if (!token || !ctx.store.passwordResetValid(token) || foreign(token, res)) return void resetInvalid(req, res);
    resetPage(req, res, token);
  });

  // The link's form gets its own bucket: a person who has asked for a link several times must
  // still be able to use the one that arrived, and the form sends no e-mail.
  const resetLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: () => t("auth.error.tooManyAttempts"),
  });

  r.post("/reset-password", resetLimiter, form, async (req, res) => {
    const s = locals(res).session;
    if (!csrfOk(req, res, ctx.cookies)) {
      const token = isToken(req.body.token) ? req.body.token : "";
      return token && ctx.store.passwordResetValid(token) && !foreign(token, res)
        ? resetPage(req, res, token, t("auth.error.formExpired"), 400)
        : resetInvalid(req, res);
    }
    const token = isToken(req.body.token) ? req.body.token : "";
    const password = str(req.body.password, 500);
    const problem = passwordProblem(password) ?? (password !== str(req.body.password2, 500) ? t("auth.error.passwordsDiffer") : undefined);
    if (problem) {
      // The form is shown again when the token is still live, otherwise the invalid page.
      return token && ctx.store.passwordResetValid(token) && !foreign(token, res) ? resetPage(req, res, token, problem, 400) : resetInvalid(req, res);
    }
    // The ownership check happens before the token is spent: a spent token has no owner to compare.
    const owner = token ? ctx.store.passwordResetOwner(token) : undefined;
    if (!owner || (s && s.user.id !== owner)) return void resetInvalid(req, res);
    const userId = ctx.store.consumePasswordReset(token);
    if (!userId) return void resetInvalid(req, res);
    ctx.store.setPassword(userId, await hashPassword(password));
    // A recovered password is not proof the account is safe: sign it out everywhere and revoke
    // its app connections (the user signs in again with the new password).
    ctx.store.deleteUserSessions(userId);
    ctx.store.revokeUserTokens(userId);
    await ctx.pool.invalidate(userId);
    ctx.log("Password changed through a recovery link");
    // Always the "password updated" message: when a session cookie was present, the
    // session middleware's sessionEnded flag already marks the new Matomo visit.
    res.redirect(303, "/login?m=passwordreset");
  });

  return r;
}
