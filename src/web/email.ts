/**
 * The check for email addresses people type to sign up.
 *
 * Stricter than the standards on purpose: an address is shown to administrators (on the admin
 * page and in e-mails about access requests), so it may not contain spaces, line breaks,
 * invisible, control, combining or direction-changing characters, or the characters that make
 * text look like a link or markup (: / ? # < > ( ) [ ] , ; " \). The domain is made of letters,
 * digits and hyphens, with at least two characters after the last dot.
 */

import { domainToASCII } from "node:url";
import { isDisposableEmailDomain } from "disposable-email-domains-js";

const SHAPE = /^[^@]{1,64}@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}][\p{L}\p{N}-]*[\p{L}\p{N}]$/u;
const UNSAFE = /[\s"(),:;<>[\]\\/?#\p{C}\p{Z}\p{M}\p{Default_Ignorable_Code_Point}]/u;

export function isEmail(value: string): boolean {
  return value.length <= 254 && SHAPE.test(value) && !UNSAFE.test(value);
}

/**
 * Whether an address is at a throwaway e-mail service (or a subdomain of one), by the community
 * list in disposable-email-domains-js. The domain is compared in its ASCII form, because mail is
 * delivered there: "ｍａｉｌｉｎａｔｏｒ.com" reaches mailinator.com.
 */
export function isThrowawayEmail(value: string): boolean {
  const at = value.lastIndexOf("@");
  if (at <= 0) return false;
  return isDisposableEmailDomain(asciiDomain(value.slice(at + 1)));
}

/**
 * One key per mailbox, for limits on e-mail sent to typed addresses: the domain as mail is
 * delivered to it, the local part folded and without a "+tag" (most services deliver "a+x@" to
 * "a@"), so other spellings of one address share a limit.
 */
export function mailboxKey(address: string): string {
  const at = address.lastIndexOf("@");
  if (at < 0) return address;
  const local = address.slice(0, at).normalize("NFKC").toLowerCase().split("+")[0];
  return `${local}@${asciiDomain(address.slice(at + 1))}`;
}

/** The domain in the ASCII form mail is delivered to (UTS-46, as nodemailer sends it). */
function asciiDomain(domain: string): string {
  return domainToASCII(domain) || domain;
}
